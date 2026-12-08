import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { cpus, release, totalmem } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { completeNativeFileDialog, nativeWindowCommand } from "./native-windows.mjs";

const args = process.argv.slice(2);
const [executableArg, outputArg, mode, previousArg, phasesArg] = args;
const usage = "Usage: node scripts\\native-m3-acceptance.mjs <M3 acceptance exe> <unused evidence directory> " +
  "[--reopen <prior JSON> | --extend <prior JSON> <phase[,phase...]>]";
if (!executableArg || !outputArg || args.length > 5 ||
    (mode !== undefined && (!["--reopen", "--extend"].includes(mode) || !previousArg)) ||
    (mode === "--extend") !== (phasesArg !== undefined)) {
  throw new Error(usage);
}
const phases = phasesArg === undefined ? [] : phasesArg.split(",");
const closure = mode === "--extend" ? await import("./native-m3-arm64.mjs") : null;
if (closure && (phases.length === 0 || phases.some(phase => !closure.phaseNames.includes(phase)) || new Set(phases).size !== phases.length)) {
  throw new Error(`${usage}\nKnown phases: ${closure.phaseNames.join(", ")}`);
}
const executable = resolve(executableArg);
const verified = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
  "$ErrorActionPreference='Stop'; (Get-Item -LiteralPath $env:CUE_ACCEPTANCE_EXECUTABLE).VersionInfo.ProductName"],
{ env: { ...process.env, CUE_ACCEPTANCE_EXECUTABLE: executable }, encoding: "utf8", timeout: 15000 });
if (verified.error) throw verified.error;
if (verified.status !== 0) throw new Error("Couldn't verify the native M3 acceptance identity");
if (verified.stdout.trim() !== "Cue (Acceptance M3)") throw new Error("Refusing to launch a non-M3-acceptance executable");
if (!process.env.LOCALAPPDATA) throw new Error("Windows local application-data location is unavailable");
const root = join(process.env.LOCALAPPDATA, "local.cue.desktop.acceptance.m3");
const previous = mode ? JSON.parse(readFileSync(resolve(previousArg), "utf8")) : null;
if (mode && (!previous || previous.identity !== "local.cue.desktop.acceptance.m3" ||
    typeof previous.dataRoot !== "string" || resolve(previous.dataRoot) !== root ||
    previous.failure || !/^[0-9a-f]{64}$/.test(previous.finalDataSha256))) {
  throw new Error(`${mode === "--extend" ? "Extend" : "Reopen"} requires successful evidence for the exact M3 acceptance identity`);
}
if (!previous && existsSync(root)) throw new Error("Refusing to change existing M3 acceptance data; preserve it or use a verified --reopen");
if (previous && !existsSync(root)) throw new Error("Reopen requires the existing M3 acceptance dataset");
const output = resolve(outputArg);
if (existsSync(output)) throw new Error("Refusing to overwrite an existing evidence directory");
const image = readFileSync(executable);
if (image.length < 64 || image.toString("ascii", 0, 2) !== "MZ") throw new Error("Expected a Windows native executable");
const peOffset = image.readUInt32LE(60);
if (peOffset > image.length - 6 || image.readUInt32LE(peOffset) !== 0x00004550) throw new Error("Invalid native executable header");
const machine = image.readUInt16LE(peOffset + 4);
const architecture = ({ 0x8664: "x64", 0xaa64: "arm64", 0x14c: "x86" })[machine];
if (!architecture) throw new Error("Unsupported native executable architecture");
const evidence = {
  identity: "local.cue.desktop.acceptance.m3", runId: randomUUID(), dataRoot: root,
  architecture, hostArchitecture: process.arch, os: release(), cpu: cpus()[0]?.model,
  memoryGiB: totalmem() / 1024 ** 3, baselineMatchesX64: architecture === "x64",
  executable, executableSha256: createHash("sha256").update(image).digest("hex"),
  build: "optimized bundled M3 acceptance", checks: {}, timings: {}, externalRequests: [],
  manualChecksPassed: false,
};
const port = 9433;
const delay = ms => new Promise(done => setTimeout(done, ms));
let app, session, legacy, launchFailure, ownsOutput = false;

async function assertInspectionPortFree() {
  const server = createServer();
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port, exclusive: true }, done);
  });
  await new Promise((done, reject) => server.close(error => error ? reject(error) : done()));
}
function launch() {
  launchFailure = null;
  const child = spawn(executable, [], { cwd: output,
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1` },
    stdio: ["ignore", "pipe", "pipe"] });
  (evidence.nativeProcessIds ??= []).push(child.pid);
  child.stdout.resume();
  child.once("error", error => { launchFailure = error; });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", text => {
    const accumulated = (evidence.nativeStderr || "") + text;
    if (accumulated.length > 65536) evidence.nativeStderrTruncated = true;
    evidence.nativeStderr = accumulated.slice(-65536);
  });
  return child;
}
async function attach() {
  let target, startupError;
  for (let attempt = 0; attempt < 150; attempt++) {
    if (launchFailure) throw launchFailure;
    if (app.exitCode !== null || app.signalCode !== null) throw new Error("Native application exited before inspection");
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { headers: { connection: "close" }, signal: AbortSignal.timeout(1500) });
      if (!response.ok) throw new Error(`Inspection endpoint returned HTTP ${response.status}`);
      const targets = await response.json();
      target = targets.find(value => value.type === "page" && URL.canParse(value.url) && new URL(value.url).hostname === "tauri.localhost");
    } catch (error) {
      if (!["ECONNREFUSED", "ECONNRESET", "UND_ERR_SOCKET"].includes(error.cause?.code) && error.name !== "TimeoutError") throw error;
      startupError = error.cause?.code || error.name;
      const retries = evidence.inspectionRetries ??= {};
      retries[startupError] = (retries[startupError] || 0) + 1;
    }
    if (target) break;
    await delay(200);
  }
  if (!target) throw new Error(`Native WebView2 inspection target unavailable (${startupError || "no matching page"})`);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      socket.removeEventListener("open", opened);
      socket.removeEventListener("error", failed);
      socket.removeEventListener("close", closed);
    };
    const opened = () => { cleanup(); done(); };
    const failed = () => { cleanup(); reject(new Error("Native inspection WebSocket failed to connect")); };
    const closed = () => { cleanup(); reject(new Error("Native inspection WebSocket closed before connecting")); };
    const timer = setTimeout(() => {
      cleanup();
      socket.close();
      reject(new Error("Native inspection WebSocket connection timed out"));
    }, 15000);
    socket.addEventListener("open", opened);
    socket.addEventListener("error", failed);
    socket.addEventListener("close", closed);
  });
  let serial = 0, observerFailure;
  const pending = new Map();
  const call = (method, params = {}) => new Promise((done, reject) => {
    if (socket.readyState !== WebSocket.OPEN) { reject(new Error("Native inspection channel is closed")); return; }
    const id = ++serial;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 90000);
    pending.set(id, { done, reject, timer });
    try { socket.send(JSON.stringify({ id, method, params })); }
    catch (error) {
      clearTimeout(timer);
      pending.delete(id);
      reject(error);
    }
  });
  socket.addEventListener("message", event => {
    const response = JSON.parse(event.data);
    if (response.id) {
      const request = pending.get(response.id);
      if (request) {
        clearTimeout(request.timer);
        pending.delete(response.id);
        if (response.error) request.reject(new Error(JSON.stringify(response.error)));
        else request.done(response.result);
      }
    }
    if (response.method === "Fetch.requestPaused") {
      const { requestId, request } = response.params;
      const url = new URL(request.url);
      const external = ["http:", "https:"].includes(url.protocol) &&
        !["tauri.localhost", "ipc.localhost", "asset.localhost", "127.0.0.1", "localhost"].includes(url.hostname);
      if (external) evidence.externalRequests.push(url.hostname);
      void call(external ? "Fetch.failRequest" : "Fetch.continueRequest",
        external ? { requestId, errorReason: "InternetDisconnected" } : { requestId })
        .catch(error => { observerFailure = error; });
    }
  });
  socket.addEventListener("close", () => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error("Native WebView2 closed"));
    }
    pending.clear();
  });
  const evaluate = async expression => {
    if (observerFailure) throw observerFailure;
    const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  await call("Runtime.enable");
  await call("Page.enable");
  await call("Fetch.enable", { patterns: [{ urlPattern: "http://*" }, { urlPattern: "https://*" }] });
  return { socket, call, evaluate };
}
async function waitFor(expression, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await session.evaluate(`Boolean(${expression})`)) return;
    await delay(30);
  }
  throw new Error(`Native UI condition timed out: ${expression}`);
}
async function ipc(command, request = {}) {
  const outcome = await session.evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},${JSON.stringify({ request })})
    .then(value=>({ok:true,value}),error=>({ok:false,error}))`);
  if (!outcome.ok) {
    const error = new Error(`${command}: ${JSON.stringify(outcome.error)}`);
    error.native = outcome.error;
    throw error;
  }
  return outcome.value;
}
const native = script => nativeWindowCommand(app.pid, script);
const dialogFile = (path, cancel = false) => completeNativeFileDialog(app.pid, path, cancel);

async function closeClean() {
  await native("[void][CueAcceptanceWindow]::PostMessage($p.MainWindowHandle,0x0010,[IntPtr]::Zero,[IntPtr]::Zero)");
  for (let attempt = 0; attempt < 150 && app.exitCode === null; attempt++) await delay(50);
  assert.notEqual(app.exitCode, null, "Clean native close must exit");
  session.socket.close();
  session = null;
}
async function fill(selector, text) {
  await waitFor(`document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).matches(':disabled')`);
  await session.evaluate(`(()=>{
    const element=document.querySelector(${JSON.stringify(selector)});
    if(element.readOnly)throw Error('Input is read-only');
    element.focus();
    if(document.activeElement!==element)throw Error('Input could not receive focus');
  })()`);
  for (const type of ["keyDown", "keyUp"]) await session.call("Input.dispatchKeyEvent", { type, key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65 });
  for (const type of ["keyDown", "keyUp"]) await session.call("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  if (text) await session.call("Input.insertText", { text });
}
async function click(label) {
  const expression = `Array.from((document.querySelector('dialog[open]')||document).querySelectorAll('button')).find(button=>button.textContent.trim()===${JSON.stringify(label)})`;
  await clickExpression(expression);
}
async function trustedClick(selector) {
  await clickExpression(`document.querySelector(${JSON.stringify(selector)})`);
}
async function clickExpression(expression) {
  await waitFor(`(${expression}) && !(${expression}).matches(':disabled')`);
  const point = await session.evaluate(`(()=>{
    const element=(${expression});
    element.scrollIntoView({block:'center'});
    const rect=element.getBoundingClientRect();
    const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
    if(!element.contains(document.elementFromPoint(x,y)))throw Error('Control is hidden or occluded');
    return {x,y};
  })()`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await session.call("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
  }
}
async function screenshot(name, width = 1024) {
  await session.call("Emulation.setDeviceMetricsOverride", { width, height: 768, deviceScaleFactor: 1, mobile: false });
  assert.equal(await session.evaluate("document.documentElement.scrollWidth<=window.innerWidth"), true, "No horizontal page overflow");
  const image = await session.call("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(output, name), Buffer.from(image.data, "base64"));
}
async function reloadUi() {
  await session.call("Page.reload");
  await waitFor("document.querySelector('#task-title') && !document.querySelector('#task-title').disabled", 60000);
}
async function view(label) {
  const expression = `Array.from(document.querySelectorAll('.sidebar nav button')).find(button=>button.textContent.trim().startsWith(${JSON.stringify(label)}))`;
  await clickExpression(expression);
}
async function select(selector, value) {
  await session.evaluate(`(()=>{
    const element=document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(element,${JSON.stringify(value)});
    element.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}
const dataDigest = data => createHash("sha256").update(JSON.stringify(canonical(data))).digest("hex");
const fixtureId = number => `00000000-0000-4000-8000-${number.toString(16).padStart(12, "0")}`;
function shifted(date, days) {
  const value = new Date(`${date}T12:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
function benchmarkFixture(size, today) {
  const timestamp = `${today}T12:00:00.000Z`;
  const createdAt = `${shifted(today, -30)}T12:00:00.000Z`;
  const groups = (count, offset, prefix) => Array.from({ length: count }, (_, index) => ({
    id: fixtureId(offset + index), name: `${prefix} ${index + 1}`, revision: 1, createdAt, updatedAt: timestamp,
  }));
  const projects = groups(4, 100000, "Synthetic project");
  const tags = groups(2, 200000, "Synthetic tag");
  const tasks = Array.from({ length: size }, (_, index) => {
    const workMode = index % 5 === 0 ? "waiting" : index % 5 === 1 ? "someday" : "active";
    const status = index % 6 === 0 ? "done" : index % 6 === 1 && workMode !== "someday" ? "in_progress" : "todo";
    return {
      id: fixtureId(index + 1), captureOrder: index + 1, title: `Synthetic planning task ${index + 1}`, notes: "n".repeat(256),
      status, importance: ["none", "low", "medium", "high"][index % 4],
      dueOn: index % 3 === 0 ? shifted(today, index % 11 - 5) : null,
      projectId: index % 4 === 3 ? null : projects[index % 3].id,
      tagIds: tags.map(tag => tag.id),
      subtasks: [0, 1].map(child => ({ id: fixtureId(300000 + index * 2 + child), title: `Checklist item ${child + 1}`, completed: status === "done" })),
      createdAt, updatedAt: timestamp, completedAt: status === "done" ? timestamp : null,
      archivedAt: index % 17 === 0 ? timestamp : null, trashedAt: index % 23 === 0 ? timestamp : null, revision: 1,
      workMode, waitingReason: workMode === "waiting" ? "Synthetic blocker awaiting a deliberate check-in" : null,
      followUpOn: workMode === "waiting" && index % 10 === 0 ? shifted(today, index % 9 - 3) : null,
      estimateMinutes: index % 7 === 0 ? null : (index % 8 + 1) * 15,
      lastProgressAt: status === "done" ? timestamp : `${shifted(today, -(index % 20))}T12:00:00.000Z`, lastReviewedAt: null,
    };
  });
  const dayPlans = Array.from({ length: 100 }, (_, index) => ({
    date: shifted(today, index - 49), budgetMinutes: index % 10 === 0 ? null : 240, entries: [],
    createdAt, updatedAt: timestamp, revision: 1,
  }));
  const current = dayPlans.find(plan => plan.date === today);
  const remaining = dayPlans.filter(plan => plan !== current);
  const planned = tasks.filter(task => task.workMode !== "someday");
  // Keep the last date empty, while today's full vector spans more than ten pages.
  planned.forEach((task, index) => {
    const plan = index < 1001 ? current : remaining[(index - 1001) % (remaining.length - 1)];
    plan.entries.push({ taskId: task.id, focus: index % 19 === 0 });
  });
  return {
    format: "cue.backup", formatVersion: 2, exportedAt: timestamp,
    source: { appVersion: "m3-native-acceptance-fixture", schemaVersion: 3 },
    data: { projects, tags, tasks, dayPlans,
      planningSettings: { focusTarget: 3, wipLimit: 3, staleAfterDays: 7, revision: 1, updatedAt: timestamp } },
  };
}
async function seedLegacyFixture(today) {
  const { DatabaseSync } = await import("node:sqlite");
  const path = join(root, "data", "cue.sqlite3");
  assert.equal(existsSync(path), false, "Legacy fixture must never replace a database");
  mkdirSync(join(root, "data"));
  const db = new DatabaseSync(path);
  const epoch = fixtureId(900100);
  const timestamp = `${today}T12:00:00.000Z`;
  const createdAt = `${shifted(today, -30)}T12:00:00.000Z`;
  const projectId = fixtureId(900200), tagId = fixtureId(900300);
  const tasks = [
    { id: fixtureId(900001), captureOrder: 1, title: "Native v2 migration \u{1f600} e\u0301", notes: "Preserved legacy notes\nSecond line", status: "todo", importance: "high", dueOn: shifted(today, 10), projectId, tagIds: [tagId], subtasks: [], createdAt, updatedAt: timestamp, completedAt: null, archivedAt: null, trashedAt: null, revision: 3 },
    { id: fixtureId(900002), captureOrder: 5, title: "Legacy archived Done task in Trash", notes: "", status: "done", importance: "none", dueOn: shifted(today, -2), projectId, tagIds: [tagId], subtasks: [{ id: fixtureId(900400), title: "Preserved completed checklist", completed: true }], createdAt, updatedAt: timestamp, completedAt: timestamp, archivedAt: timestamp, trashedAt: timestamp, revision: 4 },
    { id: fixtureId(900003), captureOrder: 9, title: "Legacy started task", notes: "", status: "in_progress", importance: "none", dueOn: null, projectId: null, tagIds: [], subtasks: [], createdAt, updatedAt: timestamp, completedAt: null, archivedAt: null, trashedAt: null, revision: 2 },
  ];
  const request = { operationId: tasks[0].id, requestEpoch: epoch, title: "Original capture before M3" };
  const ack = { operationId: request.operationId, requestEpoch: epoch, resultEpoch: epoch, committedGeneration: 3,
    replayed: false, effect: { kind: "task", taskId: tasks[0].id, revision: 1, changed: true } };
  const hash = createHash("sha256").update(JSON.stringify(["cue.operation.v1", "create_task", request])).digest();
  const receipt = JSON.stringify(ack, null, 2);
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;");
    db.exec(readFileSync(join(import.meta.dirname, "fixtures", "schema-v2.sql"), "utf8"));
    db.exec("BEGIN IMMEDIATE");
    db.prepare("INSERT INTO projects VALUES(?,?,?,?,?,?)").run(projectId, "Native migration project", "native migration project", createdAt, timestamp, 2);
    db.prepare("INSERT INTO tags VALUES(?,?,?,?,?,?)").run(tagId, "Native migration tag", "native migration tag", createdAt, timestamp, 2);
    const insert = db.prepare("INSERT INTO tasks(sequence,id,title,notes,status,importance,due_on,project_id,created_at,updated_at,completed_at,archived_at,trashed_at,revision) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    for (const task of tasks) {
      insert.run(task.captureOrder, task.id, task.title, task.notes, task.status, task.importance, task.dueOn, task.projectId, task.createdAt, task.updatedAt, task.completedAt, task.archivedAt, task.trashedAt, task.revision);
      for (const tag of task.tagIds) db.prepare("INSERT INTO task_tags VALUES(?,?)").run(task.id, tag);
      task.subtasks.forEach((child, position) => db.prepare("INSERT INTO subtasks VALUES(?,?,?,?,?)").run(task.id, child.id, position, child.title, Number(child.completed)));
    }
    db.prepare("INSERT INTO dataset_meta VALUES(1,?,7)").run(epoch);
    db.prepare("INSERT INTO operation_receipts VALUES(?,?,?,?,?)").run(epoch, request.operationId, "create_task", hash, receipt);
    db.exec("UPDATE sqlite_sequence SET seq=25 WHERE name='tasks'; COMMIT");
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  } finally { db.close(); }
  const bytes = readFileSync(path);
  writeFileSync(join(output, "legacy-before.sqlite3"), bytes);
  return { epoch, generation: 7, tasks, request, ack, receipt, requestHash: hash.toString("hex"),
    fileSha256: createHash("sha256").update(bytes).digest("hex") };
}
async function withFileDialog(command, request, path, cancel = false) {
  const result = ipc(command, request).then(value => ({ value }), error => ({ error }));
  try { await dialogFile(path, cancel); }
  catch (dialogError) {
    const outcome = await Promise.race([result, delay(50).then(() => null)]);
    if (outcome?.error) throw outcome.error;
    throw dialogError;
  }
  const outcome = await result;
  if (outcome.error) throw outcome.error;
  return outcome.value;
}
async function exportFull(name) {
  const path = join(output, name);
  const result = await withFileDialog("export_backup", {}, path);
  assert.equal(result.status, "saved");
  assert.equal(resolve(result.path), path);
  const bytes = readFileSync(path);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), result.digest);
  const backup = JSON.parse(bytes.toString("utf8"));
  assert.equal(backup.format, "cue.backup");
  assert.equal(backup.formatVersion, 2);
  assert.equal(backup.source.schemaVersion, 3);
  assert.ok(Array.isArray(backup.data.dayPlans));
  assert.ok(backup.data.planningSettings);
  assert.equal(Object.hasOwn(backup.data, "reviewRuns"), false);
  assert.equal(Object.hasOwn(backup.data, "operationReceipts"), false);
  assert.ok(backup.data.tasks.every(task => !Object.hasOwn(task, "plannedOn") && !Object.hasOwn(task, "planRevision")));
  return backup;
}

const filters = {
  statuses: [], importances: [], projectIds: [], noProject: false, tagIds: [], due: "any",
  workModes: [], planned: { kind: "any" }, followUp: "any",
};
const query = { view: "all", projectId: null, query: "", filters, sort: "oldest", cursor: null };
const todayReady = "document.querySelector('[aria-label=\"Today plan\"]')?.getAttribute('aria-busy')==='false' && !!document.querySelector('[aria-label=\"Today plan\"] .planning-summary')";
const context = snapshot => ({ operationId: randomUUID(), requestEpoch: snapshot.epoch });
const vector = plan => ({ date: plan.date, budgetMinutes: plan.budgetMinutes, entries: plan.entries });
const guard = plan => ({ date: plan.date, expectedRevision: plan.revision });
const editable = task => Object.fromEntries([
  "title", "notes", "status", "importance", "dueOn", "projectId", "tagIds", "subtasks",
  "workMode", "waitingReason", "followUpOn", "estimateMinutes",
].map(key => [key, task[key]]));
async function allTasks(view = "all") {
  const tasks = [];
  let cursor = null, snapshot;
  do {
    const page = await ipc("query_tasks", { ...query, view, cursor });
    if (snapshot) {
      assert.equal(page.epoch, snapshot.epoch);
      assert.equal(page.generation, snapshot.generation);
    }
    snapshot = page;
    tasks.push(...page.tasks);
    cursor = page.nextCursor;
  } while (cursor !== null);
  assert.equal(tasks.length, snapshot.total);
  assert.equal(new Set(tasks.map(task => task.id)).size, tasks.length);
  return { ...snapshot, tasks };
}
async function capture(title) {
  await fill("#task-title", title);
  await trustedClick(".capture button[type=submit]");
  await waitFor("document.querySelector('#task-title')?.value==='' && !document.querySelector('.capture button[type=submit]')?.disabled");
  const found = (await allTasks()).tasks.filter(task => task.title === title);
  assert.equal(found.length, 1);
  assert.equal(found[0].plannedOn, null, "Capture must not automatically plan a task");
  return found[0];
}
async function updateTask(id, changes) {
  const current = await ipc("get_task", { id });
  return ipc("update_task", {
    ...context(current), id, expectedRevision: current.task.revision, expectedCatalogGeneration: current.generation,
    task: { ...editable(current.task), ...changes }, completeRemainingSubtasks: false, reopenForChecklist: false,
    confirmStopWork: false, confirmUnplan: false, planGuard: null,
  });
}
async function lifecycle(id, action) {
  const current = await ipc("get_task", { id });
  return ipc("set_task_lifecycle", { ...context(current), id, expectedRevision: current.task.revision, action });
}
async function overview(date, section) {
  return ipc("get_planning_overview", { date, section, query: "", filters, cursor: null });
}
async function moveTask(id, destination) {
  const detail = await ipc("get_task", { id });
  const source = await ipc("get_day_plan", { date: detail.task.plannedOn });
  const target = await ipc("get_day_plan", { date: destination });
  assert.equal(source.epoch, target.epoch);
  assert.equal(source.generation, target.generation);
  const entry = source.plan.entries.find(entry => entry.taskId === id);
  assert.ok(entry);
  return ipc("save_day_plan", { ...context(target), expectedGeneration: target.generation,
    guards: [guard(source.plan), guard(target.plan)],
    plans: [{ ...vector(source.plan), entries: source.plan.entries.filter(entry => entry.taskId !== id) },
      { ...vector(target.plan), entries: [...target.plan.entries, entry] }],
    moves: [{ taskId: id, fromDate: source.plan.date, toDate: destination }], activations: [],
  });
}
async function checkLegacyMigration(today) {
  const snapshot = await ipc("get_day_plan", { date: today });
  assert.equal(snapshot.epoch, legacy.epoch);
  assert.equal(snapshot.generation, legacy.generation);
  assert.equal(snapshot.migrationDisclosure, true);
  assert.equal(snapshot.settings.staleAfterDays, 7);
  assert.equal(snapshot.settings.focusTarget, 3);
  assert.equal(snapshot.settings.wipLimit, 3);
  assert.equal(snapshot.plan.revision, null);
  for (const original of legacy.tasks) {
    const current = (await ipc("get_task", { id: original.id })).task;
    for (const [key, value] of Object.entries(original)) assert.deepEqual(current[key], value, `Migrated task field ${key}`);
    assert.equal(current.workMode, "active");
    assert.equal(current.estimateMinutes, null);
    assert.equal(current.waitingReason, null);
    assert.equal(current.followUpOn, null);
    assert.equal(current.lastProgressAt, original.completedAt || original.createdAt);
    assert.equal(current.lastReviewedAt, null);
    assert.equal(current.plannedOn, null);
  }
  const replay = await ipc("create_task_v2", legacy.request);
  assert.deepEqual(replay, { ...legacy.ack, replayed: true });
  assert.equal((await ipc("get_task", { id: legacy.tasks[0].id })).task.title, legacy.tasks[0].title);
  const copies = (await ipc("list_recovery_copies")).copies.filter(copy => copy.reason === "pre_migration");
  assert.equal(copies.length, 1);
  assert.equal(copies[0].outcome, "preserved");
  const preserved = readFileSync(copies[0].path);
  assert.equal(createHash("sha256").update(preserved).digest("hex"), copies[0].digest);
  const { DatabaseSync } = await import("node:sqlite");
  const currentDb = new DatabaseSync(join(root, "data", "cue.sqlite3"), { readOnly: true });
  try {
    currentDb.exec("PRAGMA busy_timeout=3000");
    assert.equal(currentDb.prepare("PRAGMA user_version").get().user_version, 3);
    const stored = currentDb.prepare("SELECT hex(request_hash) AS hash,result_json FROM operation_receipts WHERE request_epoch=? AND operation_id=?")
      .get(legacy.epoch, legacy.request.operationId);
    assert.equal(stored.hash.toLowerCase(), legacy.requestHash);
    assert.equal(stored.result_json, legacy.receipt, "Migration must preserve legacy receipt bytes, including formatting");
  } finally { currentDb.close(); }
  const recovery = new DatabaseSync(copies[0].path, { readOnly: true });
  try {
    assert.equal(recovery.prepare("PRAGMA user_version").get().user_version, 2);
    assert.equal(recovery.prepare("SELECT seq FROM sqlite_sequence WHERE name='tasks'").get().seq, 25);
    const oldReceipt = recovery.prepare("SELECT hex(request_hash) AS hash,result_json FROM operation_receipts").get();
    assert.equal(oldReceipt.hash.toLowerCase(), legacy.requestHash);
    assert.equal(oldReceipt.result_json, legacy.receipt);
    assert.equal(recovery.prepare("SELECT count(*) AS count FROM tasks").get().count, legacy.tasks.length);
    assert.deepEqual(recovery.prepare("PRAGMA foreign_key_check").all(), []);
    for (const original of legacy.tasks) {
      const task = recovery.prepare("SELECT title,notes,status,created_at,updated_at,completed_at,archived_at,trashed_at,revision FROM tasks WHERE id=?").get(original.id);
      assert.equal(task.title, original.title);
      assert.equal(task.notes, original.notes);
      assert.equal(task.status, original.status);
      assert.equal(task.revision, original.revision);
      for (const [column, field] of [["created_at", "createdAt"], ["updated_at", "updatedAt"], ["completed_at", "completedAt"], ["archived_at", "archivedAt"], ["trashed_at", "trashedAt"]]) {
        assert.equal(task[column], original[field]);
      }
    }
  } finally { recovery.close(); }
  evidence.checks.nativeV2MigrationPreservesContentMetadataHighWaterAndLegacyReceipt = true;
  evidence.legacyMigration = { sourceVersion: 2, recoveryCopyId: copies[0].id, epoch: legacy.epoch };
}
async function planningAndReviewFlow(today) {
  const ready = await capture("Synthetic M3 ready task");
  assert.equal(ready.captureOrder, 26, "Migration must retain the old capture-order high-water");
  const waiting = await capture("Synthetic M3 waiting task");
  const unknown = await capture("Synthetic M3 unknown effort");
  const completed = await capture("Synthetic M3 completed reservation");
  await updateTask(ready.id, { estimateMinutes: 90, status: "in_progress", dueOn: shifted(today, 2) });
  await updateTask(waiting.id, { estimateMinutes: 45, status: "in_progress", dueOn: shifted(today, 3) });
  await updateTask(completed.id, { estimateMinutes: 30 });
  let detail = await ipc("get_task", { id: waiting.id });
  await ipc("set_task_work_mode", { ...context(detail), expectedGeneration: detail.generation, id: waiting.id,
    expectedRevision: detail.task.revision, workMode: "waiting", waitingReason: "Synthetic awaiting review",
    followUpOn: today, confirmStopWork: false, confirmUnplan: false, planGuard: null });
  let snapshot = await ipc("get_day_plan", { date: today });
  const planned = { date: today, budgetMinutes: 150,
    entries: [ready, waiting, unknown, completed].map(task => ({ taskId: task.id, focus: true })) };
  const planRequest = { ...context(snapshot), expectedGeneration: snapshot.generation,
    guards: [guard(snapshot.plan)], plans: [planned], moves: [], activations: [] };
  const acknowledgement = await ipc("save_day_plan", planRequest);
  snapshot = await ipc("get_day_plan", { date: today });
  assert.equal(snapshot.capacity.knownMinutes, 165);
  assert.equal(snapshot.capacity.unknownCount, 1);
  assert.equal(snapshot.capacity.overMinutes, 15);
  assert.equal(snapshot.capacity.unallocatedMinutes, null);
  assert.equal(snapshot.capacity.focusCount, 4);
  assert.equal(snapshot.wip.count, 3);
  assert.equal(snapshot.wip.waitingCount, 1);
  assert.equal((await overview(today, "waiting")).tasks[0].id, waiting.id);
  const replay = await ipc("save_day_plan", planRequest);
  assert.deepEqual(replay, { ...acknowledgement, replayed: true });
  assert.equal((await ipc("get_day_plan", { date: today })).generation, snapshot.generation);
  detail = await ipc("get_task", { id: completed.id });
  await ipc("set_task_status", { ...context(detail), id: completed.id,
    expectedRevision: detail.task.revision, status: "done", completeRemainingSubtasks: false });
  snapshot = await ipc("get_day_plan", { date: today });
  assert.equal(snapshot.capacity.knownMinutes, 165);
  assert.equal(snapshot.capacity.completedMinutes, 30);
  assert.equal(snapshot.capacity.focusCount, 3);
  await ipc("save_planning_settings", { ...context(snapshot), expectedGeneration: snapshot.generation,
    expectedRevision: snapshot.settings.revision, focusTarget: 3, wipLimit: 1, staleAfterDays: 7 });
  snapshot = await ipc("get_day_plan", { date: today });
  assert.equal(snapshot.wip.overLimit, true);
  assert.equal(snapshot.wip.count, 3);
  evidence.checks.nativeFullDayCapacityUnknownEffortAdvisoryFocusAndStartedWaitingWip = true;

  const deadline = (await ipc("get_task", { id: unknown.id })).task.dueOn;
  const yesterday = shifted(today, -1);
  await moveTask(unknown.id, yesterday);
  assert.equal((await overview(today, "carryovers")).tasks.some(task => task.id === unknown.id), true);
  assert.equal((await ipc("get_day_plan", { date: today })).plan.entries.some(entry => entry.taskId === unknown.id), false);
  await moveTask(unknown.id, today);
  assert.equal((await ipc("get_day_plan", { date: yesterday })).plan.entries.length, 0);
  assert.equal((await ipc("get_task", { id: unknown.id })).task.dueOn, deadline);
  evidence.checks.nativeAtomicMovesCarryoversAndIndependentDates = true;

  await lifecycle(completed.id, "archive");
  await lifecycle(completed.id, "trash");
  detail = await ipc("get_task", { id: completed.id });
  const trashRevision = detail.task.revision;
  snapshot = await ipc("get_day_plan", { date: today });
  assert.equal(snapshot.capacity.knownMinutes, 165);
  assert.equal(snapshot.capacity.unavailableCount, 1);
  assert.equal((await overview(today, "unavailable")).tasks[0].id, completed.id);
  await ipc("save_day_plan", { ...context(snapshot), expectedGeneration: snapshot.generation,
    guards: [guard(snapshot.plan)], plans: [{ ...vector(snapshot.plan),
      entries: snapshot.plan.entries.filter(entry => entry.taskId !== completed.id) }], moves: [], activations: [] });
  detail = await ipc("get_task", { id: completed.id });
  assert.equal(detail.task.revision, trashRevision);
  assert.equal(detail.task.plannedOn, null);
  await lifecycle(completed.id, "restore");
  await lifecycle(completed.id, "unarchive");
  detail = await ipc("get_task", { id: completed.id });
  assert.equal(detail.task.status, "done");
  assert.equal(detail.task.plannedOn, null);
  evidence.checks.nativeLifecycleReservationsAndIndependentPlanRemoval = true;

  detail = await ipc("get_task", { id: waiting.id });
  snapshot = await ipc("get_day_plan", { date: today });
  const defer = { ...context(snapshot), expectedGeneration: snapshot.generation,
    id: waiting.id, expectedRevision: detail.task.revision, workMode: "someday", waitingReason: null, followUpOn: null,
    confirmStopWork: false, confirmUnplan: false, planGuard: guard(snapshot.plan) };
  await assert.rejects(ipc("set_task_work_mode", defer), error => error.native?.code === "WORK_MODE_CONFIRMATION_REQUIRED");
  assert.deepEqual((await ipc("get_task", { id: waiting.id })).task, detail.task);
  await ipc("set_task_work_mode", { ...defer, operationId: randomUUID(), confirmStopWork: true, confirmUnplan: true });
  let deferred = (await ipc("get_task", { id: waiting.id })).task;
  assert.equal(deferred.workMode, "someday");
  assert.equal(deferred.status, "todo");
  assert.equal(deferred.plannedOn, null);
  assert.equal(deferred.waitingReason, null);
  assert.equal(deferred.followUpOn, null);
  assert.equal(deferred.dueOn, detail.task.dueOn);
  assert.equal(deferred.lastProgressAt, detail.task.lastProgressAt);
  snapshot = await ipc("get_day_plan", { date: today });
  await ipc("save_day_plan", { ...context(snapshot), expectedGeneration: snapshot.generation,
    guards: [guard(snapshot.plan)], plans: [{ ...vector(snapshot.plan),
      entries: [...snapshot.plan.entries, { taskId: waiting.id, focus: true }] }],
    moves: [], activations: [{ taskId: waiting.id, expectedTaskRevision: deferred.revision }] });
  deferred = (await ipc("get_task", { id: waiting.id })).task;
  assert.equal(deferred.workMode, "active");
  assert.equal(deferred.status, "todo");
  assert.equal(deferred.plannedOn, today);
  evidence.checks.nativeSomedayConsentAndExplicitActivationWithPlanning = true;

  snapshot = await ipc("get_day_plan", { date: today });
  const projectId = randomUUID();
  await ipc("save_project", { ...context(snapshot), id: projectId, name: "Synthetic project without a next action", expectedRevision: null });
  snapshot = await ipc("get_day_plan", { date: today });
  const started = await ipc("start_review", { ...context(snapshot), expectedGeneration: snapshot.generation,
    kind: "weekly", anchorOn: today, priorRun: null, confirmRestart: false });
  const runId = started.effect.runId;
  let review = await ipc("get_review", { runId, step: 0, query: "", cursor: null });
  await ipc("advance_review", { ...context(review), expectedGeneration: review.generation,
    runId, expectedRevision: review.run.revision, step: 3 });
  review = await ipc("get_review", { runId, step: 3, query: "", cursor: null });
  const project = review.candidates.find(candidate => candidate.entityId === projectId);
  assert.ok(project);
  assert.ok(project.reasons.some(reason => reason.kind === "missing_next_action"));
  await ipc("apply_review_action", { ...context(review), expectedGeneration: review.generation,
    runId, expectedRevision: review.run.revision, step: 3, entityKind: "project", entityId: projectId,
    expectedEntityRevision: project.revision, signature: project.signature, action: { kind: "review_project" } });
  review = await ipc("get_review", { runId, step: 3, query: "", cursor: null });
  assert.equal(review.counts.reviewed, 1);
  await ipc("advance_review", { ...context(review), expectedGeneration: review.generation,
    runId, expectedRevision: review.run.revision, step: 0 });
  review = await ipc("get_review", { runId, step: 0, query: "", cursor: null });
  const candidate = review.candidates.find(candidate => candidate.entityId === ready.id);
  assert.ok(candidate);
  const before = (await ipc("get_task", { id: ready.id })).task;
  await ipc("apply_review_action", { ...context(review), expectedGeneration: review.generation,
    runId, expectedRevision: review.run.revision, step: 0, entityKind: "task", entityId: ready.id,
    expectedEntityRevision: candidate.revision, signature: candidate.signature, action: { kind: "keep" } });
  const after = (await ipc("get_task", { id: ready.id })).task;
  assert.equal(after.lastProgressAt, before.lastProgressAt);
  assert.notEqual(after.lastReviewedAt, null);
  review = await ipc("get_review", { runId, step: 0, query: "", cursor: null });
  assert.ok(review.counts.reviewed >= 1);
  const stale = await ipc("get_review", { runId, step: 1, query: "", cursor: null });
  assert.ok(stale.candidates.some(candidate => candidate.entityId === legacy.tasks[0].id &&
    candidate.reasons.some(reason => reason.kind === "stale" && reason.threshold === 7)));
  evidence.checks.nativeWeeklyNextActionReviewKeepAndSevenDayStaleness = true;
  evidence.reviewCheckpoint = { runId, run: review.run, counts: review.counts, localDate: review.localDate };
  return { ready: ready.id, waiting: waiting.id, unknown: unknown.id, completed: completed.id };
}
async function nativeUiFlow(today, ids) {
  await reloadUi();
  await view("Today");
  await waitFor(todayReady);
  assert.match(await session.evaluate("document.querySelector('.planning-summary').textContent"), /At least 135 of 150 min planned/);
  await click("Plan day");
  await waitFor("document.querySelector('.planner')?.getAttribute('aria-busy')==='false' && document.querySelector('#plan-budget')?.value==='150'");
  await fill("#plan-budget", "160");
  await click("Save plan");
  await waitFor("document.querySelector('.planner')?.getAttribute('aria-busy')==='false' && Array.from(document.querySelectorAll('.planner [role=status]')).some(e=>e.textContent.includes('Plan saved for'))");
  assert.equal((await ipc("get_day_plan", { date: today })).plan.budgetMinutes, 160);
  await click("Close planner");
  await view("Weekly review");
  await waitFor("document.querySelector('[aria-label=\"weekly review\"]')?.getAttribute('aria-busy')==='false' && document.querySelector('.review-steps')");
  await trustedClick(".review-steps button:nth-child(2)");
  await waitFor("document.querySelector('.review-steps button[aria-current=step]')?.textContent.trim().startsWith('2.') && document.querySelector('[aria-label=\"weekly review\"]')?.getAttribute('aria-busy')==='false'");
  const review = await ipc("get_review", { runId: evidence.reviewCheckpoint.runId, step: 1, query: "", cursor: null });
  assert.equal(review.run.step, 1);
  await screenshot("weekly-review.png");
  await click("Continue later");
  await view("Planning settings");
  await waitFor("document.querySelector('#settings-wip') && !document.querySelector('#settings-wip').disabled");
  await fill("#settings-wip", "4");
  await click("Save planning settings");
  await waitFor("Array.from(document.querySelectorAll('[role=status]')).some(e=>e.textContent.includes('Planning settings saved on this device.'))");
  const settings = (await ipc("get_day_plan", { date: today })).settings;
  assert.equal(settings.wipLimit, 4);
  assert.equal(settings.staleAfterDays, 7);
  await click("Cancel settings");
  await view("All tasks");
  await waitFor(`document.querySelector('.browse')?.getAttribute('aria-busy')==='false' && document.querySelector('[data-task-id="${ids.unknown}"] .title-button')`);
  await trustedClick(`[data-task-id="${ids.unknown}"] .title-button`);
  await waitFor("document.querySelector('#edit-estimate') && !document.querySelector('.editor fieldset').disabled");
  await fill("#edit-estimate", "20");
  await select("#edit-mode", "waiting");
  await fill("#edit-reason", "Synthetic UI blocker");
  await fill("#edit-follow-up", today);
  const oldRevision = (await ipc("get_task", { id: ids.unknown })).task.revision;
  await click("Save changes");
  await waitFor(`document.querySelector('.editor')?.getAttribute('aria-busy')==='false' && !document.querySelector('.editor fieldset')?.disabled &&
    Array.from(document.querySelectorAll('.editor .metadata dt')).some(element=>element.textContent==='Revision'&&element.nextElementSibling?.textContent===${JSON.stringify(String(oldRevision + 1))})`);
  const saved = (await ipc("get_task", { id: ids.unknown })).task;
  assert.equal(saved.workMode, "waiting");
  assert.equal(saved.waitingReason, "Synthetic UI blocker");
  assert.equal(saved.followUpOn, today);
  assert.equal(saved.estimateMinutes, 20);
  assert.equal(saved.dueOn, null);
  assert.equal(saved.plannedOn, today);
  await click("Back to tasks");
  await view("Waiting");
  await waitFor("document.querySelector('.browse')?.getAttribute('aria-busy')==='false'");
  assert.match(await session.evaluate("document.querySelector('.browse').textContent"), /Synthetic UI blocker/);
  await screenshot("waiting.png");
  await view("Today");
  await waitFor(todayReady);
  assert.match(await session.evaluate("document.querySelector('.planning-summary').textContent"), /155 of 160 min planned/);
  await screenshot("today-light.png");
  await session.call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await screenshot("today-dark.png");
  await screenshot("today-320.png", 320);
  await session.call("Emulation.setEmulatedMedia", { features: [] });
  await session.call("Emulation.setDeviceMetricsOverride", { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false });
  evidence.checks.nativeUiPlanSaveSettingsWaitingEditorAndReviewNavigation = true;
  evidence.checks.webviewReflow320AndEmulatedThemes = true;
}
function ownedRecovery(copy) {
  const path = resolve(copy.path);
  const within = relative(join(root, "backups"), path);
  assert.ok(within && !isAbsolute(within) && within.split(sep)[0] !== "..", "Recovery reads must stay inside the isolated app root");
  return path;
}
const resolutions = () => ({ tasks: [], projects: [], tags: [], plans: [], assignments: [], settings: null });
async function chooseBackup(backup, name) {
  const path = join(output, name);
  writeFileSync(path, JSON.stringify(backup));
  const selected = await withFileDialog("choose_import_file", {}, path);
  assert.equal(selected.status, "selected");
  assert.equal(selected.formatVersion, backup.formatVersion);
  return selected;
}
async function applyPreview(preview, before) {
  assert.equal(preview.canApply, true);
  const request = { ...context(preview), planId: preview.planId, expectedGeneration: preview.generation,
    replaceConfirmation: preview.mode === "replace" ? "REPLACE" : null };
  const acknowledgement = await ipc("apply_import", request);
  const copy = (await ipc("list_recovery_copies")).copies.find(copy => copy.id === acknowledgement.recoveryCopyId);
  assert.ok(copy);
  assert.equal(copy.outcome, "committed");
  assert.equal(copy.formatVersion, 2);
  assert.equal(copy.schemaVersion, 3);
  const recovered = JSON.parse(readFileSync(ownedRecovery(copy), "utf8"));
  assert.deepEqual(recovered.data, before.data);
  assert.deepEqual(await ipc("apply_import", request), { ...acknowledgement, replayed: true });
  const receipt = await ipc("get_operation_status", { requestEpoch: request.requestEpoch, operationId: request.operationId });
  assert.equal(receipt.status, "committed");
  assert.equal(receipt.ack.recoveryCopyId, copy.id);
  return { request, acknowledgement, copy };
}
async function portableFlow(today, ids) {
  const before = await exportFull("before-legacy-merge.cue.json");
  const v1Keys = ["id", "captureOrder", "title", "notes", "status", "importance", "dueOn", "projectId", "tagIds",
    "subtasks", "createdAt", "updatedAt", "completedAt", "archivedAt", "trashedAt", "revision"];
  const current = before.data.tasks.find(task => task.id === ids.ready);
  const incomingTask = Object.fromEntries(v1Keys.map(key => [key, current[key]]));
  incomingTask.notes = "Native v1 merge changed only legacy content";
  const old = { ...before, formatVersion: 1, source: { appVersion: "m2-compatibility-fixture", schemaVersion: 2 },
    data: { projects: before.data.projects, tags: before.data.tags, tasks: [incomingTask] } };
  const selected = await chooseBackup(old, "legacy-merge.cue.json");
  let choices = resolutions();
  let preview = await ipc("preview_import", { token: selected.token, mode: "merge", resolutions: choices });
  assert.equal(preview.canApply, false);
  assert.ok(preview.conflicts.some(conflict => conflict.kind === "task" && conflict.id === ids.ready));
  choices.tasks.push({ id: ids.ready, choice: "use_backup" });
  preview = await ipc("preview_import", { token: selected.token, mode: "merge", resolutions: choices });
  assert.equal(preview.formatVersion, 1);
  assert.ok(preview.compatibility);
  assert.equal(preview.planning.settingsChanged, false);
  await applyPreview(preview, before);
  const after = await exportFull("after-legacy-merge.cue.json");
  const merged = after.data.tasks.find(task => task.id === ids.ready);
  assert.equal(merged.notes, incomingTask.notes);
  for (const key of ["workMode", "waitingReason", "followUpOn", "estimateMinutes", "lastProgressAt", "lastReviewedAt"]) {
    assert.deepEqual(merged[key], current[key], `v1 Merge must preserve ${key}`);
  }
  assert.deepEqual(after.data.dayPlans, before.data.dayPlans);
  assert.deepEqual(after.data.planningSettings, before.data.planningSettings);
  assert.equal(after.data.tasks.length, before.data.tasks.length);
  evidence.checks.nativeV1MergePreservesAbsentM3FieldsPlansAndSettings = true;

  const tomorrow = shifted(today, 1);
  const incoming = structuredClone(after);
  incoming.data.tasks.find(task => task.id === ids.ready).estimateMinutes = 120;
  const incomingToday = incoming.data.dayPlans.find(plan => plan.date === today);
  incomingToday.budgetMinutes = 180;
  incomingToday.entries = incomingToday.entries.filter(entry => entry.taskId !== ids.waiting);
  assert.equal(incoming.data.dayPlans.some(plan => plan.date === tomorrow), false);
  incoming.data.dayPlans.push({ date: tomorrow, budgetMinutes: 60, entries: [{ taskId: ids.waiting, focus: true }],
    createdAt: incoming.exportedAt, updatedAt: incoming.exportedAt, revision: 1 });
  incoming.data.planningSettings.wipLimit = 9;
  incoming.data.planningSettings.staleAfterDays = 14;
  const path = join(output, "planning-conflicts.cue.json");
  writeFileSync(path, JSON.stringify(incoming));
  const copiesBefore = new Set((await ipc("list_recovery_copies")).copies.map(copy => copy.id));
  const snapshotBefore = await ipc("get_day_plan", { date: today });
  await reloadUi();
  await click("Backup & restore");
  await click("Choose backup");
  await dialogFile(path);
  const conflict = kind => `Array.from(document.querySelectorAll('.import-preview fieldset')).find(field=>field.querySelector('legend')?.textContent.trim().startsWith('${kind}:'))`;
  await waitFor(`${conflict("task")} && !document.querySelector('#import-mode').disabled`, 60000);
  await clickExpression(`${conflict("task")}.querySelectorAll('input[type=radio]')[1]`);
  await waitFor(`${conflict("plan")} && !document.querySelector('#import-mode').disabled`, 60000);
  await click("Keep local plan");
  await waitFor(`${conflict("settings")} && !document.querySelector('#import-mode').disabled`, 60000);
  await click("Keep local settings");
  await waitFor(`${conflict("assignment")} && !document.querySelector('#import-mode').disabled`, 60000);
  await screenshot("import-assignment-conflict.png");
  await click(`Keep on ${tomorrow}`);
  await waitFor("Array.from(document.querySelectorAll('button')).some(button=>button.textContent==='Create recovery copy and merge'&&!button.disabled)", 60000);
  assert.equal((await ipc("get_task", { id: ids.ready })).task.estimateMinutes, current.estimateMinutes);
  assert.deepEqual((await ipc("get_day_plan", { date: today })).plan, snapshotBefore.plan);
  await click("Create recovery copy and merge");
  await waitFor("document.querySelector('.backup-result')?.textContent.includes('Restore committed')", 60000);
  const latest = (await ipc("list_recovery_copies")).copies.filter(copy => copy.reason === "pre_import" && !copiesBefore.has(copy.id));
  assert.equal(latest.length, 1);
  assert.deepEqual(JSON.parse(readFileSync(ownedRecovery(latest[0]), "utf8")).data, after.data);
  const final = await exportFull("after-planning-merge.cue.json");
  assert.equal(final.data.tasks.find(task => task.id === ids.ready).estimateMinutes, 120);
  assert.equal(final.data.dayPlans.find(plan => plan.date === today).budgetMinutes, snapshotBefore.plan.budgetMinutes);
  assert.equal(final.data.dayPlans.find(plan => plan.date === today).entries.some(entry => entry.taskId === ids.waiting), false);
  assert.equal(final.data.dayPlans.find(plan => plan.date === tomorrow).entries[0].taskId, ids.waiting);
  assert.deepEqual(final.data.planningSettings, after.data.planningSettings);
  evidence.checks.nativeUiV2TaskPlanAssignmentAndSettingsConflictMerge = true;
  const cancelledPath = join(output, "cancelled.cue.json");
  const cancelled = await withFileDialog("export_backup", {}, cancelledPath, true);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(existsSync(cancelledPath), false);
  evidence.checks.nativeSaveDialogCancellation = true;
  return final;
}
async function scaleAndRestoreFlow(today, before) {
  const fixture = benchmarkFixture(10000, today);
  const bytes = Buffer.byteLength(JSON.stringify(fixture));
  assert.ok(bytes < 25 * 1024 * 1024);
  evidence.benchmark = { tasks: 10000, plans: 100, currentPlanEntries: 1001, bytes };
  const selected = await chooseBackup(fixture, "10000-task-fixture.cue.json");
  const preview = await ipc("preview_import", { token: selected.token, mode: "replace", resolutions: resolutions() });
  assert.equal(preview.canApply, true);
  const start = performance.now();
  const imported = await applyPreview(preview, before);
  evidence.timings.replace10000IncludingRecoveryAndVerificationMs = performance.now() - start;
  const snapshot = await ipc("get_day_plan", { date: today });
  assert.notEqual(snapshot.epoch, preview.epoch);
  assert.equal(snapshot.plan.entries.length, 1001);
  assert.equal(snapshot.reviewRuns.length, 0);
  const startedExport = performance.now();
  const exported = await exportFull("10000-task-roundtrip.cue.json");
  evidence.timings.export10000IncludingDialogAutomationMs = performance.now() - startedExport;
  assert.deepEqual(canonical(exported.data), canonical(fixture.data));
  const paged = [];
  for (const scope of ["all", "archived", "trash"]) paged.push(...(await allTasks(scope)).tasks);
  assert.equal(paged.length, 10000);
  assert.equal(new Set(paged.map(task => task.id)).size, 10000);
  evidence.checks.native10000TaskFullGraphRoundtripAndCompleteLifecyclePagination = true;
  const samples = [];
  for (let index = 0; index < 105; index++) {
    const started = performance.now();
    const page = await overview(today, "ready");
    assert.equal(page.plan.entries.length, 1001);
    assert.ok(page.tasks.length <= 100);
    if (index >= 5) samples.push(performance.now() - started);
  }
  evidence.measurementSamples = { planningOverviewIpcMs: samples };
  evidence.timings.planningOverviewIpc10000P95Ms = [...samples].sort((a, b) => a - b)[94];
  evidence.timingMethod = "Optimized native ARM64/x64 architecture is recorded from the executable. Planning overview: 100 IPC round trips after five warmups at 10000 tasks and a 1001-entry selected plan; includes CDP/native IPC/serialization, excludes trusted input and usable render. Restore timing includes recovery verification/replay/receipt reads; export includes real Windows dialog automation. These are not input-to-usable-render or x64-baseline acceptance.";
  await reloadUi();
  await view("Today");
  await waitFor(todayReady, 60000);
  await click("Plan day");
  await waitFor("document.querySelector('.planner')?.getAttribute('aria-busy')==='false' && document.querySelector('#plan-budget')", 60000);
  assert.match(await session.evaluate("document.querySelector('.planner').textContent"), /complete ordered vector \(1001\)/);
  assert.equal(await session.evaluate("document.querySelectorAll('.plan-entries > li').length"), 100);
  const original = await ipc("get_day_plan", { date: today });
  await fill("#plan-budget", "301");
  await click("Save plan");
  await waitFor("document.querySelector('.planner')?.getAttribute('aria-busy')==='false' && Array.from(document.querySelectorAll('.planner [role=status]')).some(e=>e.textContent.includes('Plan saved for'))", 60000);
  const changed = await ipc("get_day_plan", { date: today });
  assert.equal(changed.plan.budgetMinutes, 301);
  assert.deepEqual(changed.plan.entries, original.plan.entries);
  await screenshot("large-plan.png");
  await click("Close planner");
  evidence.checks.nativeUiSavePreservesAll1001ReservationsBeyondVisiblePage = true;
  const historical = await ipc("get_operation_status", { requestEpoch: legacy.epoch, operationId: legacy.request.operationId });
  assert.equal(historical.status, "committed");
  assert.equal(historical.currentEpoch, imported.acknowledgement.resultEpoch);
  const generation = changed.generation;
  assert.deepEqual(await ipc("create_task_v2", legacy.request), { ...legacy.ack, replayed: true });
  assert.equal((await ipc("get_day_plan", { date: today })).generation, generation);
  evidence.checks.nativeLegacyReceiptReplayAfterReplaceDoesNotResurrectOldTask = true;
  const final = await exportFull("final-state.cue.json");
  evidence.finalDataSha256 = dataDigest(final.data);
  evidence.finalTaskCount = final.data.tasks.length;
  evidence.reviewCheckpoint = null;
}
async function extendFlow(today) {
  evidence.mode = "extend";
  evidence.priorRun = { path: resolve(previousArg), runId: previous.runId, finalDataSha256: previous.finalDataSha256,
    executableSha256: previous.executableSha256, architecture: previous.architecture };
  evidence.phases = phases;
  const harness = {
    evidence, output, root, executable, today, phases, port,
    get session() { return session; },
    get app() { return app; },
    delay, ipc, waitFor, fill, click, clickExpression, trustedClick, view, select, screenshot, reloadUi, native, dialogFile,
    exportFull, allTasks, capture, updateTask, lifecycle, overview, moveTask, context, guard, vector, shifted, filters, query,
    todayReady, chooseBackup, resolutions, applyPreview, withFileDialog, dataDigest, canonical, benchmarkFixture,
    async restart() {
      await closeClean();
      app = launch();
      session = await attach();
      assert.equal(await native("$p.MainWindowTitle"), "Cue (Acceptance M3)");
      await waitFor("document.querySelector('#task-title') && !document.querySelector('#task-title').disabled");
    },
  };
  await closure.runClosure(harness, phases);
  const final = await exportFull("final-state.cue.json");
  evidence.finalDataSha256 = dataDigest(final.data);
  evidence.finalTaskCount = final.data.tasks.length;
}
async function runScenarios() {
  const page = await allTasks();
  const today = page.localDate;
  if (previous) {
    const restored = await exportFull("reopened.cue.json");
    assert.equal(dataDigest(restored.data), previous.finalDataSha256);
    evidence.finalDataSha256 = dataDigest(restored.data);
    evidence.finalTaskCount = restored.data.tasks.length;
    evidence.checks.nativeReopenFullGraph = true;
    if (closure) await extendFlow(today);
    return;
  }
  await checkLegacyMigration(today);
  evidence.taskIds = await planningAndReviewFlow(today);
  await nativeUiFlow(today, evidence.taskIds);
  const small = await exportFull("before-native-restart.cue.json");
  const checkpoint = await ipc("get_review", { runId: evidence.reviewCheckpoint.runId, step: 1, query: "", cursor: null });
  await closeClean();
  app = launch();
  session = await attach();
  assert.equal(await native("$p.MainWindowTitle"), "Cue (Acceptance M3)");
  await waitFor("document.querySelector('#task-title') && !document.querySelector('#task-title').disabled");
  assert.equal((await ipc("get_task", { id: evidence.taskIds.ready })).task.id, evidence.taskIds.ready);
  const reopened = await exportFull("after-native-restart.cue.json");
  assert.equal(dataDigest(reopened.data), dataDigest(small.data));
  const resumed = await ipc("get_review", { runId: checkpoint.run.id, step: 1, query: "", cursor: null });
  assert.deepEqual(resumed.run, checkpoint.run);
  if (resumed.localDate === checkpoint.localDate) assert.deepEqual(resumed.counts, checkpoint.counts);
  evidence.checks.nativeRestartPreservesFullGraphAndReviewCheckpoint = true;
  const beforeScale = await portableFlow(today, evidence.taskIds);
  await scaleAndRestoreFlow(today, beforeScale);
}

try {
  await assertInspectionPortFree();
  mkdirSync(dirname(output), { recursive: true });
  mkdirSync(output);
  ownsOutput = true;
  if (!previous) {
    mkdirSync(root);
    const clock = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "(Get-Date).ToString('yyyy-MM-dd',[Globalization.CultureInfo]::InvariantCulture)"],
      { encoding: "utf8", timeout: 15000 });
    if (clock.error || clock.status !== 0 || !/^\d{4}-\d{2}-\d{2}$/.test(clock.stdout.trim())) throw new Error("Couldn't determine the native local date");
    legacy = await seedLegacyFixture(clock.stdout.trim());
  }
  app = launch();
  session = await attach();
  assert.equal(await native("$p.MainWindowTitle"), "Cue (Acceptance M3)");
  await waitFor("document.querySelector('#task-title') && !document.querySelector('#task-title').disabled");
  assert.ok(existsSync(join(root, "data", "cue.sqlite3")), "The expected isolated database must exist before any test writes");
  evidence.checks.isolatedNativeIdentity = true;
  await runScenarios();
  await closeClean();
  assert.equal(evidence.externalRequests.length, 0);
  evidence.checks.noExternalRequestsDuringCoveredFlows = true;
} catch (error) {
  evidence.failure = String(error.stack || error);
  if (session) {
    try {
      const image = await session.call("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(output, "failure.png"), Buffer.from(image.data, "base64"));
      evidence.visibleFailureState = await session.evaluate("document.body.innerText");
    } catch (inspectionError) { evidence.inspectionError = String(inspectionError); }
  }
  throw error;
} finally {
  session?.socket.close();
  if (app && app.exitCode === null && app.signalCode === null) {
    const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      `Stop-Process -Id ${app.pid} -ErrorAction Stop`], { encoding: "utf8" });
    if (result.error || result.status !== 0) evidence.cleanupError = result.error?.message || result.stderr;
  }
  if (ownsOutput) writeFileSync(join(output, "native-m3-acceptance.json"), JSON.stringify(evidence, null, 2));
}

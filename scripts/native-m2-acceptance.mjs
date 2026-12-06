import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { cpus, totalmem, release } from "node:os";
import { createHash } from "node:crypto";

const [executableArg, outputArg, mode, previousArg] = process.argv.slice(2);
if (!executableArg || !outputArg || (mode && (!["--reopen", "--review-gaps", "--resume-measurement"].includes(mode) || !previousArg))) {
  throw new Error("Usage: node scripts\\native-m2-acceptance.mjs <M2 acceptance exe> <unused evidence directory> [--reopen|--review-gaps|--resume-measurement <prior JSON>]");
}
const executable = resolve(executableArg);
const verified = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
  "$ErrorActionPreference='Stop'; (Get-Item -LiteralPath $env:CUE_ACCEPTANCE_EXECUTABLE).VersionInfo.ProductName"],
{ env: { ...process.env, CUE_ACCEPTANCE_EXECUTABLE: executable }, encoding: "utf8", timeout: 15000 });
if (verified.error) throw verified.error;
if (verified.status !== 0) throw new Error("Couldn't verify the native M2 acceptance identity");
if (verified.stdout.trim() !== "Cue (Acceptance M2)") throw new Error("Refusing to launch a non-M2-acceptance executable");
const root = join(process.env.LOCALAPPDATA, "local.cue.desktop.acceptance.m2");
const previous = mode ? JSON.parse(readFileSync(resolve(previousArg), "utf8")) : null;
const resumeMeasurement = mode === "--resume-measurement";
if (resumeMeasurement && (!previous.failure || previous.lastMeasurement?.write?.command !== "set_task_status" ||
  previous.lastMeasurement.write.request.status !== "done" ||
  ["captureMs", "editMs", "submittedSearchMs"].some(key => previous.measurementSamples?.[key]?.length !== 100))) {
  throw new Error("Measurement continuation requires the preserved completed capture/edit/search run and its first completion acknowledgement");
}
if (!previous && existsSync(root)) throw new Error("Refusing to change existing M2 acceptance data; use --reopen or explicitly preserve it first");
if (previous && !existsSync(root)) throw new Error("Reopen requires the existing M2 acceptance dataset");
const output = resolve(outputArg);
if (existsSync(output)) throw new Error("Refusing to overwrite an existing evidence directory");
mkdirSync(output, { recursive: true });
const evidence = { architecture: process.arch, os: release(), cpu: cpus()[0]?.model, memoryGiB: totalmem() / 1024 ** 3,
  baselineMatchesX64: process.arch === "x64", build: "optimized bundled M2 acceptance", executable,
  checks: {}, timings: {}, externalRequests: [], manualChecksPassed: false };
const port = 9432;
const delay = ms => new Promise(done => setTimeout(done, ms));
let app, session;
const launch = () => spawn(executable, [], { cwd: output,
  env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1` },
  stdio: ["ignore", "pipe", "pipe"] });
async function attach() {
  let target;
  for (let i = 0; i < 150; i++) {
    if (app.exitCode !== null) throw new Error("Native application exited before inspection");
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      target = (await response.json()).find(t => t.type === "page" && /tauri\.localhost/.test(t.url));
    } catch {}
    if (target) break; await delay(200);
  }
  if (!target) throw new Error("Native WebView2 inspection target unavailable");
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, "open");
  let serial = 0; const pending = new Map();
  let observerFailure;
  const observePause = async params => {
    try {
      const result = await call("Debugger.evaluateOnCallFrame", {
        callFrameId: params.callFrames[0].callFrameId,
        expression: "window.__m2ObserveCurrent={command:arguments[0],args:arguments[1]||{},start:performance.now(),registered:0};void 0",
        returnByValue: true,
      });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    } finally { await call("Debugger.resume"); }
  };
  const call = (method, params = {}) => new Promise((done, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout ${method}`)); }, 90000);
    pending.set(id, { done, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
  socket.addEventListener("message", event => {
    const response = JSON.parse(event.data);
    if (response.id) {
      const request = pending.get(response.id);
      if (request) {
        clearTimeout(request.timer); pending.delete(response.id);
        if (response.error) request.reject(new Error(JSON.stringify(response.error))); else request.done(response.result);
      }
    }
    if (response.method === "Fetch.requestPaused") {
      const { requestId, request } = response.params;
      const url = new URL(request.url);
      if (["http:", "https:"].includes(url.protocol) && !["tauri.localhost", "ipc.localhost", "asset.localhost", "127.0.0.1", "localhost"].includes(url.hostname)) {
        evidence.externalRequests.push(url.hostname); void call("Fetch.failRequest", { requestId, errorReason: "InternetDisconnected" });
      } else void call("Fetch.continueRequest", { requestId });
    }
    if (response.method === "Debugger.paused") {
      void observePause(response.params).catch(error => { observerFailure = error; });
    }
  });
  socket.addEventListener("close", () => {
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error("Native webview closed")); }
    pending.clear();
  });
  const evaluate = async expression => {
    if (observerFailure) throw observerFailure;
    const r = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  await call("Runtime.enable"); await call("Page.enable");
  await call("Fetch.enable", { patterns: [{ urlPattern: "http://*" }, { urlPattern: "https://*" }] });
  return { socket, call, evaluate };
}
async function waitFor(expression, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await session.evaluate(`Boolean(${expression})`)) return;
    await delay(30);
  }
  throw new Error(`UI condition timed out: ${expression}`);
}
const native = async script => {
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `
    $ErrorActionPreference='Stop'
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    Add-Type -TypeDefinition 'using System; using System.Text; using System.Runtime.InteropServices; public class CueM2Window {
      [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
      public delegate bool ChildCallback(IntPtr h,IntPtr p);
      [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h,ChildCallback c,IntPtr p);
      [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr h);
      [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
      [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h,StringBuilder s,int n);
      [DllImport("user32.dll",EntryPoint="SendMessageW")] public static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
      public static void TypeText(IntPtr h,string s) {
        SendMessage(h,0x00B1,IntPtr.Zero,new IntPtr(-1));
        SendMessage(h,0x0102,new IntPtr(8),new IntPtr(1));
        foreach(char c in s) SendMessage(h,0x0102,new IntPtr(c),new IntPtr(1));
      }
    }'
    $p=Get-Process -Id ${app.pid}; ${script}
  `], { env: process.env, timeout: 20000 });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
  child.stdout.on("data", value => { stdout += value; });
  child.stderr.on("data", value => { stderr += value; });
  const [code, signal] = await once(child, "close");
  if (code !== 0) throw new Error(`Native automation failed (${signal || code}): ${stderr}`);
  return stdout.trim();
};
const closeClean = async () => {
  await native("[void][CueM2Window]::PostMessage($p.MainWindowHandle,0x0010,[IntPtr]::Zero,[IntPtr]::Zero)");
  for (let i = 0; i < 150 && app.exitCode === null; i++) await delay(50);
  assert.notEqual(app.exitCode, null, "Clean native close must exit");
  session.socket.close();
};
const ipc = (command, request = {}) => session.evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},${JSON.stringify({ request })})`);
const query = { view: "all", projectId: null, query: "",
  filters: { statuses: [], importances: [], projectIds: [], noProject: false, tagIds: [], due: "any" },
  sort: "oldest", cursor: null };
async function allTasks() {
  let cursor = null; const result = []; let snapshot;
  do {
    const page = await ipc("query_tasks", { ...query, cursor });
    if (snapshot) { assert.equal(page.generation, snapshot.generation); assert.equal(page.epoch, snapshot.epoch); }
    snapshot = page; result.push(...page.tasks); cursor = page.nextCursor;
  } while (cursor !== null);
  assert.equal(result.length, snapshot.total); assert.equal(new Set(result.map(t => t.id)).size, result.length);
  return { ...snapshot, tasks: result };
}
async function fill(selector, text) {
  await session.evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
  for (const type of ["keyDown", "keyUp"]) await session.call("Input.dispatchKeyEvent", { type, key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65 });
  for (const type of ["keyDown", "keyUp"]) await session.call("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  if (text) await session.call("Input.insertText", { text });
}
const click = async label => {
  const button = `Array.from((document.querySelector('dialog[open]')||document).querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(label)})`;
  await waitFor(`(${button}) && !(${button}).matches(':disabled')`);
  await session.evaluate(`(${button}).click()`);
};
async function trustedClick(selector, measured = false) {
  await waitFor(`document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).matches(':disabled')`);
  const point = await session.evaluate(`(()=>{
    const element=document.querySelector(${JSON.stringify(selector)});
    element.scrollIntoView({block:'center'});
    const rect=element.getBoundingClientRect();
    const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
    if(!element.contains(document.elementFromPoint(x,y))) throw Error('Task action is hidden or occluded');
    ${measured ? "window.__m2IntentStart=null;window.__m2IntentTarget=element;" : ""}
    return {x,y};
  })()`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await session.call("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
  }
  if (measured) await waitFor("Number.isFinite(window.__m2IntentStart)");
}
const intentRenderTime = () => session.evaluate(`new Promise(resolve=>{
  requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(performance.now()-window.__m2IntentStart)));
})`);
const canonicalWrite = `window.__m2Write?.start>=window.__m2IntentStart &&
  window.__m2Query?.start>=window.__m2Write.start &&
  window.__m2Query.page.epoch===window.__m2Write.ack.resultEpoch &&
  window.__m2Query.page.generation===window.__m2Write.ack.committedGeneration &&
  document.querySelector('.browse')?.getAttribute('aria-busy')==='false' &&
  document.querySelector('.browse .list-heading h2')?.textContent===window.__m2Query.page.total+' matching tasks'`;
const canonicalEditor = `document.querySelector('.editor')?.getAttribute('aria-busy')==='false' &&
  window.__m2Query?.detail?.id===window.__m2Write.ack.effect.taskId &&
  window.__m2Query.detail.revision===window.__m2Write.ack.effect.revision &&
  Array.from(document.querySelectorAll('.editor .metadata dt')).some(e=>
    e.textContent==='Revision' && e.nextElementSibling?.textContent===String(window.__m2Query.detail.revision)) &&
  !document.querySelector('.editor button[type=submit]')?.disabled`;
const clickView = label => session.evaluate(`Array.from(document.querySelectorAll('nav[aria-label="Task views"] button')).find(b=>b.textContent.trim().startsWith(${JSON.stringify(label)})).click()`);
const select = (selector, value) => session.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;setter.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
async function capture(title) {
  await fill("#task-title", title); await click("Add to Inbox");
  await waitFor(`document.querySelector('#task-title').value==='' && !document.querySelector('button[type=submit]').disabled`);
}
async function dialogFile(path, cancel = false) {
  const literal = path.replace(/'/g, "''");
  return native(`
    $root=[System.Windows.Automation.AutomationElement]::RootElement
    $condition=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty,${app.pid})
    $edit=$null; $dialog=$null
    for($i=0;$i -lt 100;$i++){
      $windows=$root.FindAll([System.Windows.Automation.TreeScope]::Children,$condition)
      foreach($w in $windows){
        if($w.Current.ClassName -ne '#32770'){continue}
        foreach($id in @('FileNameControlHost','1148','1001')){
          $candidate=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,
            (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty,$id)))
          if($candidate -ne $null){$edit=$candidate;$dialog=$w;break}
        }
        if($dialog -ne $null){break}
      }
      if($dialog -ne $null){break};Start-Sleep -Milliseconds 100
    }
    if($dialog -eq $null){
      $inventory=@()
      foreach($w in $windows){
        $controls=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
        foreach($c in $controls){if($c.Current.AutomationId){$inventory+=($c.Current.ControlType.ProgrammaticName+':'+$c.Current.AutomationId)}}
      }
      throw ('Native file dialog not found; control IDs: '+($inventory -join ','))
    }
    $dialogHandle=[IntPtr]$dialog.Current.NativeWindowHandle
    $owner=0
    [void][CueM2Window]::GetWindowThreadProcessId($dialogHandle,[ref]$owner)
    if($owner -ne ${app.pid}){throw 'File dialog ownership changed'}
    ${cancel ? "" : `
    $script:fileEdit=[IntPtr]::Zero
    $script:fileEditCount=0
    $findEdit=[CueM2Window+ChildCallback]{param($h,$unused)
      $class=New-Object System.Text.StringBuilder 256
      [void][CueM2Window]::GetClassName($h,$class,256)
      if($class.ToString() -eq 'Edit' -and [CueM2Window]::GetDlgCtrlID($h) -in @(1001,1148)){$script:fileEdit=$h;$script:fileEditCount++}
      return $true
    }
    [void][CueM2Window]::EnumChildWindows($dialogHandle,$findEdit,[IntPtr]::Zero)
    if($script:fileEditCount -ne 1){throw 'A unique native file-name edit was not found within the owned dialog'}
    [CueM2Window]::TypeText($script:fileEdit,'${literal}')
    `}
    $script:action=[IntPtr]::Zero
    $findAction=[CueM2Window+ChildCallback]{param($h,$unused)
      $class=New-Object System.Text.StringBuilder 256
      [void][CueM2Window]::GetClassName($h,$class,256)
      if($class.ToString() -eq 'Button' -and [CueM2Window]::GetDlgCtrlID($h) -eq ${cancel ? "2" : "1"}){$script:action=$h}
      return $true
    }
    [void][CueM2Window]::EnumChildWindows($dialogHandle,$findAction,[IntPtr]::Zero)
    if($script:action -eq [IntPtr]::Zero){throw 'Native file dialog action not found'}
    [void][CueM2Window]::SendMessage($script:action,0x00F5,[IntPtr]::Zero,[IntPtr]::Zero)
  `);
}
const p95 = values => [...values].sort((a, b) => a - b)[Math.ceil(values.length * .95) - 1];
const fixtureId = n => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
async function measureCompletion(id, values) {
  const selector = `.task-row[data-task-id="${id}"] .complete-control`;
  const canonicalRow = `window.__m2Query?.page.tasks.some(t=>
    t.id===${JSON.stringify(id)} && t.revision===window.__m2Write.ack.effect.revision &&
    t.status===window.__m2Write.request.status)`;
  for (let i = 0; i < 105; i++) {
    if (i > 0) {
      await trustedClick(selector);
      await waitFor(`${canonicalWrite} && ${canonicalRow} &&
        window.__m2Write.command==='set_task_status' && window.__m2Write.request.status==='todo' &&
        document.querySelector(${JSON.stringify(selector)})?.textContent==='Complete'`);
    }
    await trustedClick(selector, true);
    await waitFor(`${canonicalWrite} && ${canonicalRow} &&
      window.__m2Write.command==='set_task_status' && window.__m2Write.request.status==='done' &&
      window.__m2Query.page.tasks.some(t=>t.id===${JSON.stringify(id)} && !!t.completedAt) &&
      window.__m2Query.detail===null &&
      document.querySelector(${JSON.stringify(selector)})?.textContent==='Done' &&
      document.querySelector(${JSON.stringify(selector)})?.getAttribute('aria-label')?.startsWith('Reopen ')`);
    const elapsed = await intentRenderTime();
    if (i >= 5) values.push(elapsed);
  }
  evidence.timings.completeInputRender10000P95Ms = p95(values);
}
async function recordFinalGraph(originalTasks) {
  assert.equal((await allTasks()).total, 10105);
  await click("Backup & restore");
  const finalExport = join(output, "final-state.cue.json");
  await session.evaluate("window.__m2Export=null");
  await click("Export all data"); await dialogFile(finalExport); await waitFor("window.__m2Export!==null", 60000);
  assert.equal((await session.evaluate("window.__m2Export")).status, "saved");
  const finalData = JSON.parse(readFileSync(finalExport, "utf8")).data;
  assert.equal(finalData.tasks.length, 10105);
  assert.deepEqual(finalData.tasks.slice(0, 10000), originalTasks);
  evidence.checks.original10000RecordsUnchanged = true;
  evidence.finalDataSha256 = createHash("sha256").update(JSON.stringify(finalData)).digest("hex");
  evidence.finalRecords = (await allTasks()).tasks;
}
function fixture(size) {
  const timestamp = "2026-12-06T12:00:00.000Z";
  const tags = [1, 2].map(n => ({ id: fixtureId(100000 + n), name: `Tag ${n}`, createdAt: timestamp, updatedAt: timestamp, revision: 1 }));
  return { format: "cue.backup", formatVersion: 1, exportedAt: timestamp, source: { appVersion: "acceptance-fixture", schemaVersion: 2 },
    data: { projects: [], tags, tasks: Array.from({ length: size }, (_, i) => ({
      id: fixtureId(i + 1), captureOrder: i + 1, title: `Synthetic benchmark ${i + 1}`, notes: "n".repeat(256),
      status: "todo", importance: "none", dueOn: null, projectId: null, tagIds: tags.map(t => t.id),
      subtasks: [1, 2].map(n => ({ id: fixtureId(200000 + i * 2 + n), title: `Item ${n}`, completed: false })),
      createdAt: timestamp, updatedAt: timestamp, completedAt: null, archivedAt: null, trashedAt: null, revision: 1,
    })) } };
}
async function screenshot(name, width = 1024) {
  await session.call("Emulation.setDeviceMetricsOverride", { width, height: 768, deviceScaleFactor: 1, mobile: false });
  assert.equal(await session.evaluate("document.documentElement.scrollWidth<=window.innerWidth"), true, "No horizontal page overflow");
  const image = await session.call("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(output, name), Buffer.from(image.data, "base64"));
}
try {
  try { await fetch(`http://127.0.0.1:${port}/json/list`); throw new Error("Inspection port already in use"); }
  catch (e) { if (e.message === "Inspection port already in use") throw e; }
  if (!previous) mkdirSync(root);
  app = launch(); session = await attach();
  assert.equal(await native("$p.MainWindowTitle"), "Cue (Acceptance M2)");
  await waitFor("document.querySelector('#task-title') && !document.querySelector('#task-title').disabled");
  const observeFiles = async () => {
    await session.evaluate(`(()=>{
      const callbacks=window.__TAURI_INTERNALS__.callbacks;
      if(!(callbacks instanceof Map)) throw Error('Unsupported native callback registry');
      const set=callbacks.set;
      callbacks.set=function(id,entry){
        const observed=window.__m2ObserveCurrent;
        if(!observed) return set.call(this,id,entry);
        const rejected=observed.registered++===1;
        if(observed.registered===2) window.__m2ObserveCurrent=null;
        const original=typeof entry==='function'?entry:entry?.callback;
        if(typeof original!=='function') throw Error('Unsupported native callback entry');
        const callback=function(value){
          const {command,args,start}=observed;
          if(rejected){
            if(command==='apply_import') window.__m2Applied={error:value};
            if(command==='export_backup') window.__m2Export={error:value};
          }else{
            if(command==='query_tasks') window.__m2Query={request:args.request,page:value,start};
            if(command==='browse_tasks') window.__m2Query={request:args.request.query,page:value.page,detail:value.detail,start};
            if(command==='create_task_v2') window.__m2Capture={request:args.request,ack:value,start};
            if(['create_task_v2','update_task','set_task_status'].includes(command))
              window.__m2Write={command,request:args.request,ack:value,start};
            if(command==='apply_import') window.__m2Applied={request:args.request,ack:value,elapsed:performance.now()-start};
            if(command==='export_backup') window.__m2Export=value;
          }
          return original.call(this,value);
        };
        document.addEventListener('pointerdown',event=>{
          if(event.isTrusted && window.__m2IntentTarget?.contains(event.target)){
            window.__m2IntentStart=performance.now();
            window.__m2IntentTarget=null;
          }
        },true);
        return set.call(this,id,typeof entry==='function'?callback:{...entry,callback});
      };
    })()`);
    await session.call("Debugger.enable");
    const { result } = await session.call("Runtime.evaluate", { expression: "window.__TAURI_INTERNALS__.invoke" });
    assert.ok(result.objectId, "Native invoke must be inspectable");
    await session.call("Debugger.setBreakpointOnFunctionCall", {
      objectId: result.objectId,
      condition: "['query_tasks','browse_tasks','create_task_v2','update_task','set_task_status','apply_import','export_backup'].includes(arguments[0])",
    });
  };
  await observeFiles();
  evidence.checks.isolatedNativeIdentity = true;
  if (resumeMeasurement) {
    evidence.priorRun = { path: resolve(previousArg), checks: previous.checks, failure: previous.failure };
    evidence.timings = { ...previous.timings };
    evidence.measurementSamples = { ...previous.measurementSamples, completeMs: [] };
    evidence.timingMethod = previous.timingMethod + " Completion continuation retains prior measurement provenance and starts with five new warmups; it verifies the exact synthetic task before normal UI writes.";
    const id = previous.lastMeasurement.write.ack.effect.taskId;
    const detail = await ipc("get_task", { id });
    assert.equal(detail.epoch, previous.lastMeasurement.write.ack.resultEpoch);
    assert.equal(detail.generation, previous.lastMeasurement.write.ack.committedGeneration);
    assert.equal(detail.task.revision, previous.lastMeasurement.write.ack.effect.revision);
    assert.equal(detail.task.title, "Synthetic timed capture 104");
    assert.equal(detail.task.notes, "Synthetic timed edit 104");
    assert.equal(detail.task.status, "done");
    evidence.checks.exactSyntheticContinuationTaskVerified = true;
    await clickView("All tasks");
    await waitFor("window.__m2Query?.request.view==='all' && document.querySelector('.browse')?.getAttribute('aria-busy')==='false'");
    assert.ok(await session.evaluate("document.querySelectorAll('.filters .tag-options input').length>=2"), "Read-only tag review requires two preserved tags");
    await session.evaluate("window.__m2IntentStart=0");
    await trustedClick(`.task-row[data-task-id="${id}"] .complete-control`);
    await waitFor(`${canonicalWrite} && window.__m2Write.command==='set_task_status' &&
      window.__m2Write.request.status==='todo' && window.__m2Query.page.tasks.some(t=>t.id===${JSON.stringify(id)} && t.status==='todo')`);
    await measureCompletion(id, evidence.measurementSamples.completeMs);
    await recordFinalGraph(fixture(10000).data.tasks);
  } else if (previous) {
    const snapshot = await allTasks();
    assert.deepEqual(snapshot.tasks, previous.finalRecords);
    evidence.checks.nativeReopenExactSnapshot = true; evidence.finalRecords = snapshot.tasks;
    if (mode === "--review-gaps") {
      await clickView("Completed");
      await waitFor("window.__m2Query?.request.view==='completed' && document.querySelector('.browse')?.getAttribute('aria-busy')==='false'");
      const controls = await session.evaluate(`(()=>{
        const select=label=>Array.from(document.querySelectorAll('.filters > label')).find(e=>e.textContent.startsWith(label)).querySelector('select');
        return {statusDisabled:select('Status').disabled,status:Array.from(select('Status').options).map(o=>o.textContent),
          deadlines:Array.from(select('Deadline').options).map(o=>o.value)};
      })()`);
      assert.equal(controls.statusDisabled, true);
      assert.deepEqual(controls.status, ["Done only"]);
      assert.ok(controls.deadlines.includes("past") && controls.deadlines.includes("future") && !controls.deadlines.includes("overdue"));
      evidence.checks.nativeHistoricalFilterControls = true;
      assert.ok(snapshot.tasks.some(t => t.status === "done"), "Read-only checklist review requires a preserved Done task");
      await trustedClick(".task-row .title-button");
      await waitFor("document.querySelector('.editor')?.getAttribute('aria-busy')==='false'");
      await trustedClick(".editor #checklist > button");
      await fill(".checklist li:last-child input:not([type=checkbox])", "Read-only review draft - never saved");
      await select("#edit-status", "done");
      await trustedClick(".editor button[type=submit]");
      await waitFor("document.querySelector('dialog')?.textContent.includes('Reopen this task to change its checklist?')");
      await click("Cancel");
      await click("Back to tasks");
      await waitFor("document.querySelector('dialog')?.textContent.includes('Save your changes before leaving?')");
      await click("Discard changes");
      await waitFor("!document.querySelector('.editor') && !document.querySelector('dialog')");
      evidence.checks.nativeChecklistConsentAndDiscard = true;
      await clickView("All tasks");
      await waitFor("window.__m2Query?.request.view==='all' && document.querySelector('.browse')?.getAttribute('aria-busy')==='false'");
      await trustedClick(".filters .tag-options label:nth-of-type(1) input");
      await waitFor("window.__m2Query?.request.filters.tagIds.length===1 && document.querySelector('.browse')?.getAttribute('aria-busy')==='false'");
      await trustedClick(".filters .tag-options label:nth-of-type(2) input");
      await waitFor("window.__m2Query?.request.filters.tagIds.length===2 && document.querySelector('.browse')?.getAttribute('aria-busy')==='false'");
      evidence.checks.nativeMultipleTagPayload = true;
      await click("Clear filters");
      await waitFor("window.__m2Query?.request.filters.tagIds.length===0 && document.querySelector('.browse')?.getAttribute('aria-busy')==='false'");
    }
    await click("Backup & restore");
    const destination = join(output, "reopened.cue.json");
    await click("Export all data"); await dialogFile(destination);
    await waitFor("window.__m2Export!==undefined");
    assert.equal((await session.evaluate("window.__m2Export")).status, "saved");
    const data = JSON.parse(readFileSync(destination, "utf8")).data;
    evidence.finalDataSha256 = createHash("sha256").update(JSON.stringify(data)).digest("hex");
    assert.equal(evidence.finalDataSha256, previous.finalDataSha256);
    evidence.checks.nativeReopenFullGraph = true;
  } else {
    assert.equal((await allTasks()).total, 0);
    await capture("Literal 😀 e\u0301 العربية <script> % _");
    await capture("Duplicate"); await capture("Duplicate");
    const first = await allTasks(); assert.equal(first.total, 3);
    assert.equal(new Set(first.tasks.map(t => t.id)).size, 3);
    evidence.checks.offlineCaptureDuplicateUnicode = true;
    await click("Manage groups");
    for (const kind of ["project", "tag"]) {
      await click(`Create ${kind}`); await waitFor("document.querySelector('#group-name') && !document.querySelector('#group-name').disabled");
      await fill("#group-name", `Acceptance ${kind}`); await click(`Save ${kind}`);
      await waitFor("!document.querySelector('#group-name') && Array.from(document.querySelectorAll('.group-section button')).every(b=>!b.disabled)");
    }
    await click("Rename Acceptance tag"); await fill("#group-name", "Acceptance renamed tag"); await click("Save tag");
    await waitFor("!document.querySelector('#group-name') && Array.from(document.querySelectorAll('.group-section button')).every(b=>!b.disabled)");
    const groups = await ipc("list_catalog");
    assert.equal(groups.projects.length, 1); assert.equal(groups.tags[0].name, "Acceptance renamed tag");
    assert.equal(groups.tags[0].revision, 2);
    await clickView("All tasks"); await waitFor("document.querySelector('.browse')?.getAttribute('aria-busy')==='false'");
    const task = first.tasks[0];
    await session.evaluate(`document.querySelector('[data-task-id="${task.id}"] .title-button').click()`);
    await waitFor("document.querySelector('#edit-title')");
    await fill("#edit-notes", "Plain notes\nSecond line");
    await fill("#edit-due", "2026-12-31"); await select("#edit-importance", "high");
    await select("#edit-project", groups.projects[0].id);
    await session.evaluate("document.querySelector('.editor .tag-options input[type=checkbox]').click()");
    await click("Add checklist item"); await fill(".checklist input:not([type=checkbox])", "Child");
    await click("Save changes");
    await waitFor("document.querySelector('.metadata dd') && !document.querySelector('.editor fieldset').disabled");
    let saved = (await ipc("get_task", { id: task.id })).task;
    assert.equal(saved.notes, "Plain notes\nSecond line"); assert.equal(saved.dueOn, "2026-12-31");
    assert.equal(saved.importance, "high"); assert.equal(saved.subtasks.length, 1);
    assert.equal(saved.projectId, groups.projects[0].id); assert.deepEqual(saved.tagIds, [groups.tags[0].id]);
    await select("#edit-status", "done"); await click("Save changes");
    await waitFor("document.querySelector('dialog[open]')");
    assert.match(await session.evaluate("document.querySelector('dialog').textContent"), /Complete task and 1 remaining subtasks/);
    await click("Complete task and subtasks");
    await waitFor("!document.querySelector('dialog[open]') && !document.querySelector('.editor fieldset').disabled");
    saved = (await ipc("get_task", { id: task.id })).task;
    assert.equal(saved.status, "done"); assert.equal(saved.subtasks[0].completed, true);
    await click("Archive"); await waitFor("document.querySelector('.lifecycle-label')?.textContent==='Archived'");
    await click("Delete to Trash"); await waitFor("document.querySelector('dialog[open]')");
    await session.evaluate("document.querySelector('dialog .danger').click()");
    await waitFor("document.querySelector('.editor')?.textContent.includes('In Trash')");
    await click("Undo delete");
    await waitFor("!document.querySelector('.editor')?.textContent.includes('In Trash')");
    saved = (await ipc("get_task", { id: task.id })).task;
    assert.equal(saved.trashedAt, null); assert.notEqual(saved.archivedAt, null); assert.equal(saved.status, "done");
    await click("Unarchive"); await waitFor("!document.querySelector('.lifecycle-label') && !document.querySelector('.editor fieldset').disabled");
    saved = (await ipc("get_task", { id: task.id })).task; assert.equal(saved.archivedAt, null);
    await click("Back to tasks");
    await waitFor("!document.querySelector('.editor')");
    evidence.checks.nativeEditChecklistCompletionArchiveTrashUndo = true;
    await screenshot("browse-light.png");
    await session.call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await screenshot("browse-dark.png"); await screenshot("browse-320.png", 320);
    evidence.checks.webviewReflow320 = true;
    await session.call("Emulation.setDeviceMetricsOverride", { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false });
    await closeClean(); app = launch(); session = await attach();
    await waitFor("document.querySelector('#task-title') && !document.querySelector('#task-title').disabled");
    const reopened = await allTasks();
    assert.deepEqual((await ipc("get_task", { id: task.id })).task, saved);
    assert.equal(reopened.total, 3); evidence.checks.nativeLifecycleRestart = true;
    await observeFiles();

    await click("Backup & restore");
    const mergeBasePath = join(output, "merge-base.cue.json");
    await click("Export all data"); await dialogFile(mergeBasePath); await waitFor("window.__m2Export!==undefined");
    assert.equal((await session.evaluate("window.__m2Export")).status, "saved");
    const mergeSource = JSON.parse(readFileSync(mergeBasePath, "utf8"));
    const incoming = structuredClone(mergeSource);
    const changed = incoming.data.tasks.find(t => t.id === task.id);
    changed.title = "Incoming reviewed task";
    incoming.data.tags[0].name = "Incoming tag name";
    const added = { ...structuredClone(changed), id: fixtureId(900000), captureOrder: 4, revision: 1,
      title: "Merged addition", notes: "", status: "todo", completedAt: null, importance: "none", dueOn: null,
      projectId: null, tagIds: [], subtasks: [] };
    incoming.data.tasks = [changed, added];
    const mergePath = join(output, "merge-conflicts.cue.json");
    writeFileSync(mergePath, JSON.stringify(incoming));
    const beforeMerge = await allTasks(), beforeGroups = await ipc("list_catalog");
    await click("Choose backup"); await dialogFile(mergePath);
    await waitFor("Array.from(document.querySelectorAll('.import-preview fieldset legend')).some(l=>l.textContent.startsWith('tag:'))", 60000);
    const comparedGroup = await session.evaluate("JSON.parse(Array.from(document.querySelectorAll('.import-preview fieldset')).find(f=>f.querySelector('legend')?.textContent.startsWith('tag:')).querySelector('pre').textContent)");
    assert.equal(comparedGroup.id, groups.tags[0].id); assert.equal(comparedGroup.revision, 2);
    await session.evaluate("Array.from(document.querySelectorAll('.import-preview fieldset')).find(f=>f.querySelector('legend')?.textContent.startsWith('tag:')).querySelectorAll('input[type=radio]')[1].click()");
    await waitFor("Array.from(document.querySelectorAll('.import-preview fieldset legend')).some(l=>l.textContent.startsWith('task:')) && !document.querySelector('#import-mode').disabled", 60000);
    await session.evaluate("Array.from(document.querySelectorAll('.import-preview fieldset')).find(f=>f.querySelector('legend')?.textContent.startsWith('task:')).querySelectorAll('input[type=radio]')[1].click()");
    await waitFor("Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Create recovery copy and merge' && !b.disabled)", 60000);
    assert.deepEqual((await allTasks()).tasks, beforeMerge.tasks);
    assert.deepEqual(await ipc("list_catalog"), beforeGroups);
    await session.evaluate("window.__m2Applied=null");
    await click("Create recovery copy and merge");
    await waitFor("document.querySelector('.backup-result')?.textContent.includes('Restore committed')", 60000);
    const mergedAck = (await session.evaluate("window.__m2Applied")).ack;
    assert.equal(mergedAck.effect.added, 1); assert.equal(mergedAck.effect.updated, 1);
    const merged = await allTasks();
    assert.equal(merged.total, 4); assert.equal(merged.generation, beforeMerge.generation + 1);
    assert.equal((await ipc("get_task", { id: task.id })).task.title, changed.title);
    const mergeCopies = await ipc("list_recovery_copies");
    const preserved = mergeCopies.copies.find(c => c.id === mergedAck.recoveryCopyId);
    assert.ok(preserved); assert.equal(preserved.outcome, "committed");
    assert.deepEqual(JSON.parse(readFileSync(preserved.path, "utf8")).data, mergeSource.data);
    evidence.checks.nativeMergeExplicitTaxonomyTaskConflictsAbsentLocalPreservation = true;
    await click("Manage groups");
    for (const name of ["Acceptance project", "Incoming tag name"]) {
      await click(`Remove ${name}`); await waitFor("document.querySelector('dialog[open]')");
      await session.evaluate("document.querySelector('dialog .danger').click()");
      await waitFor("!document.querySelector('dialog[open]') && Array.from(document.querySelectorAll('.group-section button')).every(b=>!b.disabled)");
    }
    const cleared = (await ipc("get_task", { id: task.id })).task;
    assert.equal(cleared.projectId, null); assert.deepEqual(cleared.tagIds, []);
    assert.equal((await allTasks()).total, 4);
    evidence.checks.nativeGroupCreateRenameAssignmentRemovalWithoutTaskDeletion = true;

    await clickView("All tasks");
    await waitFor("document.querySelector('.browse')?.getAttribute('aria-busy')==='false'");
    await session.evaluate(`document.querySelector('[data-task-id="${task.id}"] .title-button').click()`);
    await waitFor("document.querySelector('#edit-title') && !document.querySelector('.editor fieldset').disabled");
    await click("Archive");
    await waitFor("document.querySelector('.lifecycle-label')?.textContent==='Archived' && !document.querySelector('.editor fieldset').disabled");
    await click("Back to tasks");
    await waitFor("!document.querySelector('.editor') && document.querySelector('.browse')?.getAttribute('aria-busy')==='false'");
    const trashedId = first.tasks[1].id;
    await session.evaluate(`document.querySelector('[data-task-id="${trashedId}"] .title-button').click()`);
    await waitFor("document.querySelector('#edit-title') && !document.querySelector('.editor fieldset').disabled");
    await click("Delete to Trash"); await waitFor("document.querySelector('dialog[open]')");
    await session.evaluate("document.querySelector('dialog .danger').click()");
    await waitFor("document.querySelector('.editor')?.textContent.includes('In Trash')");
    await click("Back to tasks");
    await waitFor("!document.querySelector('.editor') && document.querySelector('.browse')?.getAttribute('aria-busy')==='false'");
    assert.equal((await allTasks()).total, 2);
    await click("Backup & restore");
    const lifecyclePath = join(output, "lifecycle.cue.json");
    await session.evaluate("window.__m2Export=null");
    await click("Export all data"); await dialogFile(lifecyclePath);
    await waitFor("window.__m2Export!==null");
    assert.equal((await session.evaluate("window.__m2Export")).status, "saved");
    const lifecycleSource = JSON.parse(readFileSync(lifecyclePath, "utf8"));
    assert.equal(lifecycleSource.data.tasks.length, 4);
    const archivedExport = lifecycleSource.data.tasks.find(t => t.id === task.id);
    assert.notEqual(archivedExport.archivedAt, null); assert.equal(archivedExport.status, "done");
    assert.equal(archivedExport.notes, cleared.notes); assert.deepEqual(archivedExport.subtasks, cleared.subtasks);
    assert.notEqual(lifecycleSource.data.tasks.find(t => t.id === trashedId).trashedAt, null);
    evidence.checks.nativeExportIncludesArchivedCompletedTrashAndChecklist = true;

    const data = fixture(10000);
    const fixturePath = join(output, "benchmark.cue.json");
    const serialized = JSON.stringify(data); assert.ok(Buffer.byteLength(serialized) < 26214400);
    writeFileSync(fixturePath, serialized); evidence.fixtureBytes = Buffer.byteLength(serialized);
    await click("Choose backup"); await dialogFile(fixturePath);
    await waitFor("document.querySelector('#import-mode') && !document.querySelector('#import-mode').disabled", 60000);
    await select("#import-mode", "replace");
    await waitFor("document.querySelector('#replace-confirmation') && !document.querySelector('#replace-confirmation').disabled", 60000);
    assert.match(await session.evaluate("document.querySelector('.import-preview').textContent"), /with 10000 backup tasks/);
    await fill("#replace-confirmation", "REPLACE"); await click("Create recovery copy and replace");
    await waitFor("document.querySelector('.backup-result')?.textContent.includes('Restore committed')", 60000);
    const applied = await session.evaluate("window.__m2Applied");
    assert.ok(!applied.error, JSON.stringify(applied.error));
    const { ack } = applied, context = { operationId: applied.request.operationId, requestEpoch: applied.request.requestEpoch };
    evidence.timings.import10000Ms = applied.elapsed;
    assert.equal(ack.effect.kind, "import");
    const complete = await allTasks(); assert.equal(complete.total, 10000);
    const receipts = await ipc("get_operation_status", context); assert.equal(receipts.status, "committed");
    const copies = await ipc("list_recovery_copies"); assert.ok(copies.copies.some(c => c.operationId === context.operationId));
    const replaceCopy = copies.copies.find(c => c.id === ack.recoveryCopyId);
    assert.ok(replaceCopy);
    assert.deepEqual(JSON.parse(readFileSync(replaceCopy.path, "utf8")).data, lifecycleSource.data);
    evidence.checks.nativeSelectedFileReplaceRecoveryReceiptPagination = true;
    const searches = [];
    for (let i = 0; i < 105; i++) {
      const t = performance.now(); const results = await ipc("query_tasks", { ...query, query: `benchmark ${i % 10 + 1}` });
      assert.ok(results.total > 0); if (i >= 5) searches.push(performance.now() - t);
    }
    evidence.timings.queryIpc10000P95Ms = p95(searches);
    const exported = join(output, "exported.cue.json");
    const exportStart = performance.now();
    await session.evaluate("window.__m2Export=null");
    await click("Export all data"); await dialogFile(exported); await waitFor("window.__m2Export!==null", 60000);
    const exportResult = await session.evaluate("window.__m2Export");
    assert.equal(exportResult.status, "saved", JSON.stringify(exportResult));
    evidence.timings.export10000Ms = performance.now() - exportStart;
    const bytes = readFileSync(exported);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), exportResult.digest);
    const parsed = JSON.parse(bytes); assert.deepEqual(parsed.data, data.data);
    evidence.finalDataSha256 = createHash("sha256").update(JSON.stringify(parsed.data)).digest("hex");
    evidence.checks.nativeFileExportFullRoundTrip = true;
    await waitFor("Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Export all data' && !b.disabled)");
    await session.evaluate("window.__m2Export=null");
    await click("Export all data"); await dialogFile("", true); await waitFor("window.__m2Export!==null");
    assert.equal((await session.evaluate("window.__m2Export")).status, "cancelled");
    evidence.checks.nativeExportCancellation = true;
    await session.evaluate("Array.from(document.querySelectorAll('nav[aria-label=\"Task views\"] button')).find(b=>b.textContent.startsWith('Inbox')).click()");
    await waitFor("document.querySelector('.browse')?.getAttribute('aria-busy')==='false'");
    const renderSearches = [], captureTimes = [], editTimes = [], completeTimes = [];
    evidence.measurementSamples = { warmupsPerOperation: 5, measuredPerOperation: 100,
      captureMs: captureTimes, editMs: editTimes, completeMs: completeTimes, submittedSearchMs: renderSearches };
    evidence.timingMethod = "100 samples after 5 warmups per operation. Trusted CDP pointerdown on a verified visible/hit-testable control, captured before React action, through acknowledged same-epoch/generation canonical page/editor DOM, enabled controls and two animation frames. Capture title/edit draft preparation and completion reopen resets are outside timed intervals. Edits include canonical editor refresh; completion uses the visible task list after closing the clean editor. Search submission is distinct from its 150 ms input debounce and requires a post-intent response. Native debugger pause/resume, callback observation, CDP/30 ms DOM polling and animation-frame observation overhead are included, not subtracted. ARM64 observations, not x64 baseline acceptance.";
    for (let i = 0; i < 105; i++) {
      const text = `benchmark ${i % 10 + 1}`;
      await fill("#task-search", text);
      await trustedClick(".search-form button[type=submit]", true);
      await waitFor(`window.__m2Query?.start>=window.__m2IntentStart && window.__m2Query.request.query===${JSON.stringify(text)} &&
        document.querySelector('.browse')?.getAttribute('aria-busy')==='false' &&
        document.querySelector('.browse .list-heading h2')?.textContent===window.__m2Query.page.total+' matching tasks' &&
        document.querySelector('.task-row')?.dataset.taskId===window.__m2Query.page.tasks[0]?.id`);
      const elapsed = await intentRenderTime();
      if (i >= 5) renderSearches.push(elapsed);
    }
    evidence.timings.searchSubmitRender10000P95Ms = p95(renderSearches);
    await session.evaluate("Array.from(document.querySelectorAll('nav[aria-label=\"Task views\"] button')).find(b=>b.textContent.startsWith('Inbox')).click()");
    await waitFor("document.querySelector('.browse')?.getAttribute('aria-busy')==='false' && document.querySelector('#task-search')?.value===''");
    for (let i = 0; i < 105; i++) {
      const title = `Synthetic timed capture ${i}`;
      await fill("#task-title", title);
      await trustedClick(".capture button[type=submit]", true);
      await waitFor(`${canonicalWrite} &&
        window.__m2Write.command==='create_task_v2' && window.__m2Write.request.title===${JSON.stringify(title)} &&
        document.querySelector('#task-title')?.value==='' && !document.querySelector('.capture button[type=submit]')?.disabled &&
        Array.from(document.querySelectorAll('.task-row')).some(e=>
          e.dataset.taskId===window.__m2Write.ack.effect.taskId &&
          e.querySelector('.task-title')?.textContent===${JSON.stringify(title)})`);
      const elapsed = await intentRenderTime();
      if (i >= 5) captureTimes.push(elapsed);
    }
    evidence.timings.captureInputRender10000P95Ms = p95(captureTimes);
    const editedId = await session.evaluate("window.__m2Write.ack.effect.taskId");
    const rowSelector = `.task-row[data-task-id="${editedId}"]`;
    await clickView("All tasks");
    await waitFor("window.__m2Query?.request.view==='all' && document.querySelector('.browse')?.getAttribute('aria-busy')==='false'");
    await trustedClick(`${rowSelector} .task-title`);
    await waitFor("document.querySelector('#edit-notes') && !document.querySelector('#edit-notes').disabled");
    for (let i = 0; i < 105; i++) {
      const notes = `Synthetic timed edit ${i}`;
      await fill("#edit-notes", notes);
      await trustedClick(".editor button[type=submit]", true);
      await waitFor(`${canonicalWrite} && ${canonicalEditor} &&
        window.__m2Write.command==='update_task' && window.__m2Query.detail.notes===${JSON.stringify(notes)} &&
        document.querySelector('#edit-notes')?.value===${JSON.stringify(notes)}`);
      const elapsed = await intentRenderTime();
      if (i >= 5) editTimes.push(elapsed);
    }
    evidence.timings.editInputRender10000P95Ms = p95(editTimes);
    await click("Back to tasks");
    await waitFor("!document.querySelector('.editor') && document.querySelector('.browse')?.getAttribute('aria-busy')==='false'");
    await measureCompletion(editedId, completeTimes);
    await recordFinalGraph(data.data.tasks);
  }
  await closeClean();
  assert.equal(evidence.externalRequests.length, 0);
  evidence.checks.noExternalRequestsDuringCoveredFlows = true;
} catch (e) {
  evidence.failure = String(e.stack ?? e);
  if (session) {
    try { evidence.lastFileResult = await session.evaluate("window.__m2Export ?? null"); }
    catch (inspectionError) { evidence.inspectionError = String(inspectionError); }
    try {
      evidence.lastMeasurement = await session.evaluate(`({
        intentStart:window.__m2IntentStart??null,write:window.__m2Write??null,
        viewport:{width:innerWidth,height:innerHeight},active:{tag:document.activeElement?.tagName,id:document.activeElement?.id},
        intentTarget:window.__m2IntentTarget?.outerHTML??null
      })`);
      const image = await session.call("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(output, "failure.png"), Buffer.from(image.data, "base64"));
    } catch (inspectionError) { evidence.measurementInspectionError = String(inspectionError); }
  }
  throw e;
} finally {
  session?.socket.close();
  if (app && app.exitCode === null) {
    const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Stop-Process -Id ${app.pid} -ErrorAction Stop`], { encoding: "utf8" });
    if (result.status !== 0) evidence.cleanupError = result.stderr;
  }
  writeFileSync(join(output, "native-m2-acceptance.json"), JSON.stringify(evidence, null, 2));
}

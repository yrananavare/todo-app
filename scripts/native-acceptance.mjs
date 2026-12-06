import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { cpus, totalmem, release } from "node:os";

// External Windows/WebView2 harness: no test commands or instrumentation in Cue.
const [executableArg, outputArg, mode, previousArg] = process.argv.slice(2);
if (!executableArg || !outputArg) throw new Error("Usage: node scripts\\native-acceptance.mjs <acceptance exe> <evidence directory>");
if (mode !== undefined && (mode !== "--reopen" || !previousArg)) throw new Error("Reopen mode requires --reopen <previous evidence JSON>");
const executable = resolve(executableArg);
const identity = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
  "$ErrorActionPreference = 'Stop'; (Get-Item -LiteralPath $env:CUE_ACCEPTANCE_EXECUTABLE).VersionInfo.ProductName",
], {
  env: { ...process.env, CUE_ACCEPTANCE_EXECUTABLE: executable },
  encoding: "utf8",
  timeout: 15000,
});
if (identity.error) throw identity.error;
if (identity.status !== 0) throw new Error(`Couldn't verify the native build identity: ${identity.stderr.trim()}`);
if (identity.stdout.trim() !== "Cue (Acceptance)") {
  throw new Error("Refusing to launch a non-acceptance executable. Build it with npm.cmd run native:test-build first.");
}
const previous = mode === "--reopen" ? JSON.parse(readFileSync(resolve(previousArg), "utf8")) : null;
if (previous && !Array.isArray(previous.finalRecords)) throw new Error("Previous evidence must contain the complete final snapshot");
const output = resolve(outputArg);
const root = join(process.env.LOCALAPPDATA, "local.cue.desktop.acceptance");
const port = 9431;
if (!previous && existsSync(root)) throw new Error(`Refusing to use existing acceptance data: ${root}. Preserve or move it before a fresh run.`);
if (previous && !existsSync(root)) throw new Error("Reopen verification requires the existing acceptance database");
mkdirSync(output, { recursive: true });
const delay = ms => new Promise(done => setTimeout(done, ms));
const evidence = {
  platform: process.platform, architecture: process.arch, os: release(),
  cpu: cpus()[0]?.model, memoryGiB: totalmem() / 1024 ** 3,
  build: "optimized native, bundled assets, acceptance identity",
  baselineMatchesX64: process.arch === "x64",
  executable, databaseRoot: root, checks: {}, externalRequests: [],
};
let app;
let session;
let locker;
const launch = cwd => {
  const child = spawn(executable, [], {
    cwd,
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.on("data", data => { evidence.nativeDiagnostics = (evidence.nativeDiagnostics ?? "") + data.toString(); });
  return child;
};
async function targets() {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  return response.json();
}
async function attach() {
  let target;
  for (let i = 0; i < 150; i++) {
    if (app.exitCode !== null) throw new Error(`Native application exited early: ${app.exitCode}`);
    try { target = (await targets()).find(item => item.type === "page" && /tauri\.localhost/.test(item.url)); } catch {}
    if (target) break;
    await delay(200);
  }
  if (!target) throw new Error("Native WebView2 inspection target not available");
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, "open");
  let id = 0;
  const pending = new Map();
  const call = (method, params = {}) => new Promise((done, reject) => {
    const requestId = ++id;
    const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`CDP timeout: ${method}`)); }, 60000);
    pending.set(requestId, { done, reject, timer });
    socket.send(JSON.stringify({ id: requestId, method, params }));
  });
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const request = pending.get(message.id);
      if (!request) return;
      clearTimeout(request.timer); pending.delete(message.id);
      if (message.error) request.reject(new Error(JSON.stringify(message.error)));
      else request.done(message.result);
    }
    if (message.method === "Fetch.requestPaused") {
      const { requestId, request } = message.params;
      const url = new URL(request.url);
      const local = ["tauri.localhost", "ipc.localhost", "asset.localhost", "127.0.0.1", "localhost"].includes(url.hostname);
      if (!local && ["http:", "https:"].includes(url.protocol)) {
        evidence.externalRequests.push(request.url);
        void call("Fetch.failRequest", { requestId, errorReason: "InternetDisconnected" });
      } else void call("Fetch.continueRequest", { requestId });
    }
  });
  socket.addEventListener("close", () => {
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error("Native webview closed")); }
    pending.clear();
  });
  const evaluate = async expression => {
    const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  await call("Runtime.enable");
  await call("Page.enable");
  await call("Fetch.enable", { patterns: [{ urlPattern: "http://*" }, { urlPattern: "https://*" }] });
  return { call, evaluate, socket };
}
const rows = () => session.evaluate(`Array.from(document.querySelectorAll('[data-task-id]')).map(row => ({id:row.dataset.taskId,title:row.querySelector('.task-title').textContent,time:row.querySelector('time').dateTime}))`);
const list = () => session.evaluate(`window.__TAURI_INTERNALS__.invoke('list_tasks')`);
const setDraft = async title => {
  await session.evaluate(`document.querySelector('#task-title').focus()`);
  await session.call("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65 });
  await session.call("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65 });
  await session.call("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await session.call("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  if (title) await session.call("Input.insertText", { text: title });
};
async function waitFor(expression, timeout = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await session.evaluate(expression)) return;
    await delay(30);
  }
  throw new Error(`Native UI condition timed out: ${expression}`);
}
async function capture(title, enter = false) {
  const count = (await rows()).length;
  await setDraft(title);
  if (enter) {
    await session.call("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", unmodifiedText: "\r", windowsVirtualKeyCode: 13 });
    await session.call("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  } else await session.evaluate(`document.querySelector('button[type=submit]').click()`);
  await waitFor(`document.querySelectorAll('[data-task-id]').length === ${count + 1} && document.querySelector('#task-title').value === ''`);
}
const nativeWindow = script => {
  const result = spawnSync("powershell.exe", ["-NoProfile", "-Command", `
    Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class CueWindowTest {
      [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
      [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
      [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
      [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    }';
    $p = Get-Process -Id ${app.pid}; $h = $p.MainWindowHandle; if ($h -eq 0) { throw 'No native window handle' };
    ${script}
  `], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
};
const requestClose = () => nativeWindow("[void][CueWindowTest]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)");
async function closeClean() {
  requestClose();
  for (let i = 0; i < 100 && app.exitCode === null; i++) await delay(50);
  assert.notEqual(app.exitCode, null, "Native clean close must terminate the process");
  session.socket.close();
}

try {
  try { await targets(); throw new Error("Inspection port is already in use"); }
  catch (error) { if (error.message === "Inspection port is already in use") throw error; }
  app = launch(resolve("."));
  session = await attach();
  assert.equal(nativeWindow("$p.MainWindowTitle"), "Cue (Acceptance)", "The running window must have the acceptance identity");
  evidence.checks.acceptanceBuildVerifiedBeforeCapture = true;
  if (previous) {
    await waitFor(`document.querySelectorAll('[data-task-id]').length === ${previous.finalRecords.length}`);
    assert.deepEqual((await list()).tasks, previous.finalRecords);
    assert.deepEqual((await rows()).map(row => row.id), previous.finalRecords.map(task => task.id));
    evidence.checks.rebuiltSameIdentityPreservesEntireSnapshot = true;
    evidence.recordCount = previous.finalRecords.length;
    await closeClean();
  } else {
  await waitFor(`document.querySelector('.empty') && !document.querySelector('#task-title').disabled && !document.querySelector('button[type=submit]').disabled`);
  assert.equal(existsSync(join(root, "data", "cue.sqlite3")), true, "The acceptance database must exist before any captures");
  assert.equal(await session.evaluate(`document.activeElement.id`), "task-title", "Capture must receive initial focus");
  evidence.checks.nativeInitialCaptureFocus = true;
  evidence.checks.freshEmptyNativeInbox = true;
  await capture("Native restart 📝 é مرحبا  <script>literal</script>", true);
  await capture("Native second capture");
  await capture("Native second capture");
  const original = (await list()).tasks;
  assert.equal(original.length, 3);
  assert.notEqual(original[0].id, original[1].id);
  evidence.checks.nativeEnterButtonAndDeliberateDuplicates = true;
  evidence.checks.literalUnicodeContent = original[2].title;
  await setDraft("Unsaved close guard");
  requestClose();
  await waitFor(`document.querySelector('dialog')?.open`);
  assert.match(await session.evaluate(`document.querySelector('dialog').textContent`), /Discard this draft/);
  await session.evaluate(`document.querySelector('.dialog-actions button').click()`);
  await waitFor(`!document.querySelector('dialog')`);
  assert.equal(await session.evaluate(`document.querySelector('#task-title').value`), "Unsaved close guard");
  evidence.checks.nativeDirtyCloseGuard = true;
  await setDraft("");
  await closeClean();
  evidence.firstPid = app.pid;
  app = launch(output);
  session = await attach();
  await waitFor(`document.querySelectorAll('[data-task-id]').length === 3`);
  assert.deepEqual((await list()).tasks, original);
  assert.deepEqual((await rows()).map(row => row.id), original.map(task => task.id));
  evidence.checks.nativeRestartFromDifferentWorkingDirectory = true;
  evidence.restartedPid = app.pid;
  evidence.restartRecords = original;

  nativeWindow("[void][CueWindowTest]::ShowWindow($h, 6)");
  await delay(300);
  const minimized = nativeWindow("[CueWindowTest]::IsIconic($h)") === "True";
  evidence.checks.nativeMinimizationObserved = minimized;
  const second = launch(output);
  for (let i = 0; i < 100 && second.exitCode === null; i++) await delay(50);
  if (second.exitCode === null) { second.kill(); throw new Error("Second launch did not exit"); }
  const restored = nativeWindow("[CueWindowTest]::IsIconic($h)") === "False";
  assert.equal(restored, true);
  evidence.checks.singleInstanceRestoresMinimizedWindow = minimized && restored;
  evidence.checks.singleInstanceSecondProcessExits = true;
  evidence.checks.secondLaunchExitCode = second.exitCode;

  const unauthorized = await session.evaluate(`(async () => {
    const errors=[];
    for(const [command,args] of [
      ['create_task',{request:{captureId:crypto.randomUUID(),title:'bad fields',revision:999}}],
      ['create_task',{request:{captureId:'00000000-0000-4000-0000-000000000001',title:'Invalid UUID variant'}}],
      ['plugin:window|set_title',{label:'main',title:'Unauthorized'}],
      ['execute_sql',{sql:'DELETE FROM tasks'}]
    ]) { try { await window.__TAURI_INTERNALS__.invoke(command,args); errors.push(false); } catch { errors.push(true); } }
    return errors;
  })()`);
  assert.deepEqual(unauthorized, [true, true, true, true]);
  evidence.checks.nativeUnexpectedFieldsAndUnpermittedCommandsRejected = true;
  evidence.checks.nativeNonRfcCaptureIdRejected = true;

  const lockExecutable = resolve(import.meta.dirname, "..", "src-tauri", "target", "debug", "examples", "lock-database.exe");
  if (!existsSync(lockExecutable)) throw new Error("Build the lock-database example before native acceptance");
  locker = spawn(lockExecutable, [join(root, "data", "cue.sqlite3")], { stdio: ["ignore", "pipe", "pipe"] });
  await once(locker.stdout, "data");
  await setDraft("Native locked capture");
  await session.evaluate(`(() => {
    window.cueTestFrames=0;
    const frame=()=>{window.cueTestFrames++;window.cueTestFrame=requestAnimationFrame(frame)};
    frame();
    document.querySelector('button[type=submit]').click();
  })()`);
  requestClose();
  await waitFor(`document.querySelector('dialog')?.open`);
  assert.match(await session.evaluate(`document.querySelector('dialog').textContent`), /A save is still in progress/);
  await session.evaluate(`document.querySelector('.dialog-actions button').click()`);
  await waitFor(`document.querySelector('[role=alert]')?.textContent.includes("data is busy")`);
  const paintFrames = await session.evaluate(`(() => {cancelAnimationFrame(window.cueTestFrame);return window.cueTestFrames})()`);
  assert.ok(paintFrames > 30, "Native window must continue painting during SQLite lock waits");
  assert.equal(await session.evaluate(`document.querySelector('#task-title').value`), "Native locked capture");
  assert.equal((await list()).tasks.length, 3);
  if (locker.exitCode === null) await once(locker, "exit");
  await session.evaluate(`document.querySelector('button[type=submit]').click()`);
  await waitFor(`document.querySelectorAll('[data-task-id]').length===4 && document.querySelector('#task-title').value===''`);
  evidence.checks.nativeBusyDraftPreservedSameCaptureRetried = true;
  evidence.checks.nativePendingCloseGuard = true;
  evidence.lockWaitPaintFrames = paintFrames;

  await setDraft("x".repeat(241));
  await session.evaluate(`document.querySelector('button[type=submit]').click()`);
  await waitFor(`document.querySelector('#field-error').textContent.includes('240')`);
  assert.equal((await list()).tasks.length, 4);
  assert.equal(await session.evaluate(`document.querySelector('#task-title').value.length`), 241);
  await capture("x".repeat(240));
  evidence.checks.nativeLongTitleBoundaryAndLiteralReflow = true;
  evidence.themeContrast = {};
  for (const theme of ["light", "dark"]) {
    await session.call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
    const contrast = await session.evaluate(`(() => {
      const style=getComputedStyle(document.documentElement);
      const luminance=name=>{
        const hex=style.getPropertyValue('--'+name).trim().slice(1);
        const full=hex.length===3?Array.from(hex).map(c=>c+c).join(''):hex;
        const rgb=[0,2,4].map(i=>parseInt(full.slice(i,i+2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
        return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;
      };
      const ratio=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)};
      return {
        textCanvas:ratio('text','canvas'),textSurface:ratio('text','surface'),
        mutedCanvas:ratio('muted','canvas'),mutedSurface:ratio('muted','surface'),
        primaryText:ratio('on-accent','accent'),error:ratio('error','error-surface'),
        warning:ratio('warning','warning-surface'),status:ratio('accent','canvas'),
        control:ratio('control','surface'),focus:ratio('focus','canvas')
      };
    })()`);
    for (const [name, value] of Object.entries(contrast)) assert.ok(value >= (["control", "focus"].includes(name) ? 3 : 4.5), `${theme} ${name} contrast ${value}`);
    evidence.themeContrast[theme] = contrast;
    const image = await session.call("Page.captureScreenshot");
    writeFileSync(join(output, `cue-native-${theme}.png`), Buffer.from(image.data, "base64"));
  }
  await session.call("Emulation.setDeviceMetricsOverride", { width: 320, height: 760, deviceScaleFactor: 1, mobile: false });
  await session.call("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }, { name: "prefers-reduced-motion", value: "reduce" }] });
  assert.equal(await session.evaluate(`document.documentElement.scrollWidth <= window.innerWidth`), true);
  const narrow = await session.call("Page.captureScreenshot");
  writeFileSync(join(output, "cue-native-narrow-forced-colors.png"), Buffer.from(narrow.data, "base64"));
  evidence.checks.webview320pxReflowAndEmulatedForcedColors = true;
  await session.call("Emulation.clearDeviceMetricsOverride");
  await session.call("Emulation.setEmulatedMedia", { features: [] });

  await session.evaluate(`(async () => {
    for(let i=5;i<1000;i++) await window.__TAURI_INTERNALS__.invoke('create_task',{request:{captureId:crypto.randomUUID(),title:'Benchmark fixture '+i}});
  })()`);
  const listTiming = await session.evaluate(`(async () => {
    const start=performance.now();
    Array.from(document.querySelectorAll('button')).find(button=>button.textContent==='Refresh').click();
    while(document.querySelectorAll('[data-task-id]').length!==1000) await new Promise(done=>setTimeout(done,0));
    await new Promise(requestAnimationFrame);
    return performance.now()-start;
  })()`);
  assert.equal((await rows()).length, 1000);
  evidence.list1000AfterInitializationMs = listTiming;
  evidence.captureVisibleCommitMs = [];
  for (let i = 0; i < 105; i++) {
    const title = `Timed capture ${i}`;
    await setDraft(title);
    const timing = await session.evaluate(`(async () => {
      const start=performance.now();
      document.querySelector('button[type=submit]').click();
      while(document.querySelector('[data-task-id] .task-title')?.textContent!==${JSON.stringify(title)}) await new Promise(done=>setTimeout(done,0));
      await new Promise(requestAnimationFrame);
      return performance.now()-start;
    })()`);
    if (i >= 5) evidence.captureVisibleCommitMs.push(timing);
  }
  const sorted = [...evidence.captureVisibleCommitMs].sort((a,b) => a-b);
  evidence.captureP95Ms = sorted[Math.ceil(sorted.length * .95) - 1];
  evidence.measuredTargetsMetOnThisMachine = listTiming <= 1000 && evidence.captureP95Ms <= 300;
  assert.equal(evidence.measuredTargetsMetOnThisMachine, true);
  evidence.finalRecords = (await list()).tasks;
  assert.equal(evidence.externalRequests.length, 0);
  evidence.checks.noExternalHttpRequestsDuringNativeCoverage = true;
  const diagnosticLogPath = join(root, "logs", "diagnostics.log");
  assert.equal(existsSync(diagnosticLogPath), true, "Diagnostic log file must record native failures");
  const diagnosticLog = readFileSync(diagnosticLogPath, "utf8");
  assert.match(diagnosticLog, /operation=create_task code=DATABASE_BUSY writeOutcome=notCommitted diagnosticId=[0-9a-f-]+ durationMs=\d+/);
  assert.doesNotMatch(diagnosticLog, /Native locked capture|Invalid UUID variant|cue\.sqlite3/);
  evidence.checks.diagnosticLogPrivacyAndTimingVerified = true;
  await closeClean();
  }
  evidence.finishedAt = new Date().toISOString();
  writeFileSync(join(output, "native-acceptance.json"), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify({
    checks: evidence.checks, list1000Ms: evidence.list1000AfterInitializationMs, captureP95Ms: evidence.captureP95Ms,
    targetMet: evidence.measuredTargetsMetOnThisMachine, architecture: evidence.architecture,
    evidence: join(output, "native-acceptance.json"),
  }, null, 2));
} catch (error) {
  evidence.failure = String(error.stack ?? error);
  if (session) {
    try {
      evidence.failureUi = await session.evaluate(`({text:document.body.innerText,draft:document.querySelector('#task-title')?.value})`);
    } catch (inspectionError) { evidence.failureInspection = String(inspectionError); }
  }
  writeFileSync(join(output, "native-acceptance.json"), JSON.stringify(evidence, null, 2));
  throw error;
} finally {
  session?.socket.close();
  if (locker && locker.exitCode === null) locker.kill();
  if (app && app.exitCode === null) app.kill();
}

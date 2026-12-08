// Extension phases for scripts\native-m3-acceptance.mjs (`--extend <prior JSON> <phase,...>`).
// External WebView2 harness: it adds no test commands or instrumentation to Cue. Page-side observers are
// installed through the inspection channel only and never persist. Everything runs against the isolated
// M3 acceptance profile that the prior evidence verified, and every phase starts from that verified graph.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";

export const phaseNames = ["measure", "lock", "keyboard", "daily", "weekly", "replace-v1"];

const BUDGET_MS = 300;
const WARMUPS = Number(process.env.CUE_M3_WARMUPS ?? 5);
const SAMPLES = Number(process.env.CUE_M3_SAMPLES ?? 100);
const overridden = process.env.CUE_M3_WARMUPS !== undefined || process.env.CUE_M3_SAMPLES !== undefined;
// Debug aid: CUE_M3_ONLY=planSaveTypical,reviewKeep runs just those series (evidence is then not a complete measure phase).
const only = process.env.CUE_M3_ONLY ? new Set(process.env.CUE_M3_ONLY.split(",")) : null;
const want = name => !only || only.has(name);

const percentile = (values, fraction) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
};
const round = value => value === null || value === undefined ? value : Math.round(value * 100) / 100;
function summarize(samples, budget = BUDGET_MS) {
  const sorted = [...samples].sort((a, b) => a - b);
  const p95 = percentile(samples, 0.95);
  return {
    count: samples.length, minMs: round(sorted[0]), medianMs: round(percentile(samples, 0.5)), p95Ms: round(p95),
    maxMs: round(sorted.at(-1)), budgetMs: budget, withinBudget: budget === null ? null : p95 <= budget,
    samplesMs: samples.map(round),
  };
}

// Page-side probe. A trusted pointerdown/keydown after arming is the intent time; the condition is then watched by a
// MutationObserver plus a frame loop (no CDP polling in the measured interval) and the interval ends two frames
// after the canonical condition holds. The probe adds a capture listener and one observer; nothing is sent to the app.
const PROBE = `(() => {
  if (window.__m3Probe) return true;
  const probe = window.__m3Probe = { start: null, listening: false, armed: false, preempted: null, preempt: null, lastInput: null };
  const intent = event => {
    if (!event.isTrusted || !probe.listening) return;
    probe.start = performance.now();
    probe.listening = false;
    if (probe.preempt) { try { probe.preempted = !!probe.preempt(); } catch { probe.preempted = null; } }
  };
  document.addEventListener('pointerdown', intent, true);
  document.addEventListener('keydown', intent, true);
  document.addEventListener('input', () => { probe.lastInput = performance.now(); }, true);
  window.__m3Wait = (predicate, pending, timeoutMs) => new Promise((resolve, reject) => {
    const deadline = performance.now() + timeoutMs;
    let finished = false, pendingAt = null, pendingPaintedAt = null, observer;
    const done = action => { if (finished) return; finished = true; observer.disconnect(); action(); };
    const check = () => {
      if (finished) return;
      if (probe.start !== null) {
        if (pendingAt === null && pending && pending()) {
          pendingAt = performance.now();
          requestAnimationFrame(() => requestAnimationFrame(() => { pendingPaintedAt = performance.now(); }));
        }
        if (predicate()) {
          const observedAt = performance.now();
          done(() => requestAnimationFrame(() => requestAnimationFrame(() => {
            const paintedAt = performance.now();
            resolve({ elapsedMs: paintedAt - probe.start, conditionMs: observedAt - probe.start, startedAt: probe.start, observedAt, paintedAt,
              pendingObservedMs: pendingAt === null ? null : pendingAt - probe.start,
              pendingPaintedMs: pendingPaintedAt === null ? null : pendingPaintedAt - probe.start,
              preempted: probe.preempted });
          })));
          return;
        }
      }
      if (performance.now() > deadline) done(() => reject(new Error('Measured condition timed out')));
    };
    observer = new MutationObserver(check);
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    const tick = () => { if (!finished) { check(); requestAnimationFrame(tick); } };
    requestAnimationFrame(tick);
    probe.armed = true;
  });
  return true;
})()`;

async function measureAction(h, trigger, predicate, { pending = null, preempt = null, timeoutMs = 20000 } = {}) {
  const { session } = h;
  await session.evaluate(PROBE);
  await session.evaluate(`(() => {
    const p = window.__m3Probe;
    p.start = null; p.armed = false; p.listening = true; p.preempted = null;
    p.preempt = ${preempt ? `() => (${preempt})` : "null"};
  })()`);
  const outcome = session.evaluate(`window.__m3Wait(() => (${predicate}), ${pending ? `() => (${pending})` : "null"}, ${timeoutMs})`)
    .then(value => ({ ok: true, value }), error => ({ ok: false, error }));
  assert.equal(await session.evaluate("window.__m3Probe.armed"), true, "The observer must be armed before input");
  await trigger();
  const result = await outcome;
  if (!result.ok) {
    const state = await session.evaluate(`(() => ({
      now: Math.round(performance.now()), start: window.__m3Probe.start === null ? null : Math.round(window.__m3Probe.start), listening: window.__m3Probe.listening,
      busyRegions: Array.from(document.querySelectorAll('[aria-busy="true"]')).map(element => element.getAttribute('aria-label') || element.className),
      saveStatus: document.querySelector('.save-status')?.textContent ?? null,
      active: document.activeElement ? document.activeElement.tagName + ':' + (document.activeElement.id || document.activeElement.textContent.slice(0, 30)) : null,
      ipc: performance.getEntriesByType('resource').filter(entry => /ipc\\.localhost/.test(entry.name)).slice(-8).map(entry => new URL(entry.name).pathname.slice(1) + '@' + Math.round(entry.startTime) + '+' + Math.round(entry.duration)),
    }))()`).catch(() => null);
    result.error.message += `\nState at timeout: ${JSON.stringify(state)}`;
    throw result.error;
  }
  return result.value;
}
// A debounced preview or picker result can arrive after typing and move the control, so the measured input must only
// be sent once its position has been identical across two checks (the wait is outside the measured interval).
const pointOf = expression => `(async () => {
  const element = (${expression});
  if (!element || element.matches(':disabled')) throw Error('Control is unavailable');
  element.scrollIntoView({ block: 'center' });
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const rect = element.getBoundingClientRect();
  const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  if (!element.contains(document.elementFromPoint(x, y))) throw Error('Control is hidden or occluded');
  return { x, y };
})()`;
async function clickPoint(h, expression) {
  await h.waitFor(`(${expression}) && !(${expression}).matches(':disabled')`);
  let point = await h.session.evaluate(pointOf(expression));
  for (let attempt = 0; attempt < 20; attempt++) {
    await h.delay(120);
    const next = await h.session.evaluate(pointOf(expression));
    const moved = Math.abs(next.x - point.x) > 0.5 || Math.abs(next.y - point.y) > 0.5;
    point = next;
    if (!moved) return point;
  }
  throw new Error("The control kept moving; refusing to send a measured click into a shifting layout");
}
const dispatchClick = (h, point) => async () => {
  for (const type of ["mousePressed", "mouseReleased"]) {
    await h.session.call("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
  }
};
async function measureClick(h, expression, predicate, options) {
  const point = await clickPoint(h, expression);
  return measureAction(h, dispatchClick(h, point), predicate, options);
}

const keys = {
  Tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Space: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
  Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  Home: { key: "Home", code: "Home", windowsVirtualKeyCode: 36 },
  s: { key: "s", code: "KeyS", windowsVirtualKeyCode: 83 },
};
const SHIFT = 8, CTRL = 2;
async function press(h, name, modifiers = 0) {
  const definition = keys[name];
  assert.ok(definition, `Unknown key ${name}`);
  const { text, ...rest } = definition;
  await h.session.call("Input.dispatchKeyEvent", { type: text && !modifiers ? "keyDown" : "rawKeyDown", modifiers, ...rest, ...(text && !modifiers ? { text, unmodifiedText: text } : {}) });
  await h.session.call("Input.dispatchKeyEvent", { type: "keyUp", modifiers, ...rest });
}

async function settleUi(h) {
  await h.waitFor(`!document.querySelector('[aria-busy="true"]') && !/^(Saving|Refreshing|Opening)/.test(document.querySelector('.save-status')?.textContent ?? '')`, 30000);
  await h.delay(100);
}
async function resourceHosts(h) {
  const hosts = await h.session.evaluate(`[...new Set(performance.getEntriesByType('resource').map(entry => new URL(entry.name).hostname))]`);
  const internal = ["tauri.localhost", "ipc.localhost", "asset.localhost", "127.0.0.1", "localhost"];
  for (const host of hosts) if (!internal.includes(host)) h.evidence.externalRequests.push(host);
}
const quote = value => JSON.stringify(value);
const attention = `[aria-label="Today plan"]`;
const todayReadyRows = `document.querySelector('${attention}')?.getAttribute('aria-busy')==='false' && !!document.querySelector('${attention} .planning-summary') && !!document.querySelector('${attention} .task-row')`;
const buttonText = (scope, label) => `Array.from(document.querySelector(${quote(scope)}).querySelectorAll('button')).find(button => button.textContent.trim()===${quote(label)})`;
const status = (scope, text) => `Array.from(document.querySelectorAll(${quote(scope)})).some(element => element.textContent.includes(${quote(text)}))`;

const cpuTimes = () => cpus().reduce((sum, cpu) => {
  const t = cpu.times;
  sum.idle += t.idle; sum.total += t.user + t.nice + t.sys + t.idle + t.irq;
  return sum;
}, { idle: 0, total: 0 });
// Other build/test tooling running on the same machine would inflate the measurements, so each series records it.
function competing() {
  const listing = spawnSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
  const counts = {};
  for (const line of (listing.stdout ?? "").split(/\r?\n/)) {
    const name = line.match(/^"([^"]+)"/)?.[1]?.toLowerCase();
    if (name && ["node.exe", "cargo.exe", "rustc.exe", "link.exe", "cl.exe", "npm.exe", "esbuild.exe"].includes(name)) counts[name] = (counts[name] ?? 0) + 1;
  }
  if (counts["node.exe"]) counts["node.exe"]--; // this harness
  return Object.fromEntries(Object.entries(counts).filter(([, count]) => count > 0));
}
async function ambient(h) {
  const first = cpuTimes();
  await h.delay(1000);
  const second = cpuTimes();
  return { idleBusyPercent: round(100 * (1 - (second.idle - first.idle) / Math.max(1, second.total - first.total))), competing: competing() };
}
async function ipcTimeline(h, sinceMs) {
  return h.session.evaluate(`performance.getEntriesByType('resource')
    .filter(entry => entry.startTime >= ${sinceMs} - 2 && /ipc\\.localhost/.test(entry.name))
    .map(entry => ({ command: new URL(entry.name).pathname.slice(1), atMs: Math.round((entry.startTime - ${sinceMs}) * 10) / 10,
      waitMs: Math.round((entry.responseStart - entry.requestStart) * 10) / 10, durationMs: Math.round(entry.duration * 10) / 10 }))
    .sort((a, b) => a.atMs - b.atMs)`);
}
async function runSeries(h, name, sample, { warmups = WARMUPS, count = SAMPLES, ...meta } = {}) {
  if (!want(name)) return null;
  const elapsed = [], conditions = [], feedback = [], painted = [];
  let discarded = 0;
  const timelines = [];
  await h.session.evaluate("performance.clearResourceTimings(); performance.setResourceTimingBufferSize(100000)");
  const quietBefore = await ambient(h);
  for (let index = -warmups; index < count;) {
    const result = await sample(index);
    await settleUi(h);
    if (result.preempted) {
      if (++discarded > count) throw new Error(`${name}: too many samples were preempted before the measured input`);
      continue;
    }
    if (index >= 0 && index < 3) timelines.push(await ipcTimeline(h, result.startedAt));
    if (index >= 0) {
      elapsed.push(result.elapsedMs);
      conditions.push(result.conditionMs);
      if (result.pendingObservedMs !== null) feedback.push(result.pendingObservedMs);
      if (result.pendingPaintedMs !== null) painted.push(result.pendingPaintedMs);
    }
    index++;
  }
  const stats = { ...meta, ...summarize(elapsed), warmups, discardedBeforeInput: discarded,
    conditionBeforePaintFrames: summarize(conditions, null), firstSamplesIpcTimelines: timelines,
    ambient: { before: quietBefore, competingAfter: competing() },
    pendingFeedback: feedback.length ? { observed: summarize(feedback, 100), painted: painted.length ? summarize(painted, 100) : null } : null };
  h.evidence.arm64.series[name] = stats;
  h.evidence.checks[`arm64SupplementaryP95Within300ms_${name}`] = stats.withinBudget;
  const contested = Object.keys(stats.ambient.before.competing).length + Object.keys(stats.ambient.competingAfter).length > 0;
  console.log(`${name}: n=${stats.count} median=${stats.medianMs} p95=${stats.p95Ms} max=${stats.maxMs} ms (condition p95 ${stats.conditionBeforePaintFrames.p95Ms}; idle cpu ${quietBefore.idleBusyPercent}%${contested ? "; COMPETING PROCESSES " + JSON.stringify([stats.ambient.before.competing, stats.ambient.competingAfter]) : ""})${stats.withinBudget ? "" : "  over 300 ms"}`);
  return stats;
}
const pendingSaving = `/Saving changes/.test(document.querySelector('.save-status')?.textContent ?? '')`;

async function coldStart(h, count) {
  if (!want("coldStartUsable")) return;
  const { session } = h;
  const source = `(() => {
    const check = () => {
      if (window.__m3Usable !== undefined) return;
      const input = document.querySelector('#task-title');
      if (input && !input.disabled && document.querySelector('.browse .task-row')) window.__m3Usable = performance.now();
    };
    new MutationObserver(check).observe(document, { subtree: true, childList: true, attributes: true });
  })()`;
  const { identifier } = await session.call("Page.addScriptToEvaluateOnNewDocument", { source });
  const samples = [];
  try {
    for (let index = -WARMUPS; index < count; index++) {
      const origin = await session.evaluate("performance.timeOrigin");
      await session.call("Page.reload");
      await h.waitFor(`performance.timeOrigin !== ${origin} && Number.isFinite(window.__m3Usable)`, 60000);
      const elapsed = await session.evaluate("window.__m3Usable");
      await settleUi(h);
      if (index >= 0) samples.push(elapsed);
    }
  } finally { await session.call("Page.removeScriptToEvaluateOnNewDocument", { identifier }); }
  const stats = { ...summarize(samples, 1000), warmups: WARMUPS,
    definition: "Page reload (navigation start) to enabled capture input plus the first rendered Inbox row at 10,000 tasks; includes WebView navigation, app boot and the first browse query." };
  h.evidence.arm64.series.coldStartUsable = stats;
  h.evidence.checks.arm64SupplementaryColdStartUsableWithin1000msP95 = stats.withinBudget;
  console.log(`coldStartUsable: n=${stats.count} median=${stats.medianMs} p95=${stats.p95Ms} max=${stats.maxMs} ms`);
}

async function pingPong(h, name, targets, count) {
  if (!want(name)) return;
  const collected = Object.fromEntries(targets.map(target => [target.label, []]));
  const conditions = Object.fromEntries(targets.map(target => [target.label, []]));
  for (let index = -WARMUPS; index < count; index++) {
    for (const target of targets) {
      const expression = `Array.from(document.querySelectorAll('.sidebar nav button')).find(button => button.textContent.trim().startsWith(${quote(target.label)}))`;
      const result = await measureClick(h, expression, target.ready);
      await settleUi(h);
      if (index >= 0) { collected[target.label].push(result.elapsedMs); conditions[target.label].push(result.conditionMs); }
    }
  }
  for (const target of targets) {
    const stats = { ...summarize(collected[target.label], 1000), warmups: WARMUPS, conditionBeforePaintFrames: summarize(conditions[target.label], null),
      definition: `Trusted click on the ${target.label} navigation button to its first usable, canonical, painted page at 10,000 tasks (1,001 reservations today).` };
    h.evidence.arm64.series[`${name}_${target.label.replaceAll(" ", "")}`] = stats;
    h.evidence.checks[`arm64SupplementaryNavigationP95Within1000ms_${target.label.replaceAll(" ", "")}`] = stats.withinBudget;
    console.log(`${name} ${target.label}: n=${stats.count} median=${stats.medianMs} p95=${stats.p95Ms} max=${stats.maxMs} ms (condition p95 ${stats.conditionBeforePaintFrames.p95Ms})`);
  }
}

async function measurePhase(h) {
  const { evidence, session } = h;
  const tag = `ARM64 ${evidence.runId.slice(0, 8)}`;
  evidence.arm64 = {
    tag, budgetMs: BUDGET_MS, warmups: WARMUPS, samples: SAMPLES, sampleCountOverridden: overridden,
    dataset: "10,000-task synthetic acceptance graph (1,001 reservations today, about 70 on other planned dates), restored by run 7 and verified by full-graph hash before this phase",
    method: "Trusted CDP Input.dispatchMouseEvent (and Input.dispatchKeyEvent where stated). The intent is the first trusted pointerdown/keydown after the observer is armed, captured in the page before any React handler. The interval ends two animation frames after an acknowledged-and-canonical DOM condition that cannot hold before the action completes (new unique title/revision, cleared dirty marker, removed candidate, new section heading). A page-side MutationObserver plus frame loop evaluates the condition; no CDP polling or debugger pause is inside the interval, and CDP request interception is disabled during the phase (passive Resource Timing records hosts instead). Untimed preparation (typing, navigation, element lookup) and post-sample quiescence are outside the interval. ARM64 observations, not x64 baseline acceptance.",
    series: {},
  };
  await session.call("Fetch.disable");
  await session.call("Emulation.clearDeviceMetricsOverride");
  await session.call("Emulation.setEmulatedMedia", { features: [] });
  await session.call("Page.bringToFront");
  await session.evaluate("performance.setResourceTimingBufferSize(100000)");
  try {
    evidence.arm64.environment = await session.evaluate(`new Promise(resolve => {
      const stamps = [];
      const frame = time => { stamps.push(time); if (stamps.length < 61) requestAnimationFrame(frame); else resolve({
        frameIntervalMedianMs: [...stamps.slice(1).map((value, index) => value - stamps[index])].sort((a, b) => a - b)[30],
        devicePixelRatio: window.devicePixelRatio, inner: [window.innerWidth, window.innerHeight],
        visibility: document.visibilityState, focused: document.hasFocus() }); };
      requestAnimationFrame(frame);
    })`);
    console.log("environment", JSON.stringify(evidence.arm64.environment));
    evidence.arm64.ambientAtStart = await ambient(h);
    console.log("ambient", JSON.stringify(evidence.arm64.ambientAtStart));
    await measureSeries(h, tag);
    evidence.arm64.competingAtEnd = competing();
    await resourceHosts(h);
  } finally {
    await session.call("Fetch.enable", { patterns: [{ urlPattern: "http://*" }, { urlPattern: "https://*" }] }).catch(() => {});
  }
}

async function captureViaUi(h, title) {
  await h.fill("#task-title", title);
  await h.trustedClick(".capture button[type=submit]");
  await h.waitFor("document.querySelector('#task-title')?.value==='' && !document.querySelector('.capture button[type=submit]')?.disabled");
  const found = await h.ipc("query_tasks", { ...h.query, view: "all", query: title });
  const task = found.tasks.find(candidate => candidate.title === title);
  assert.ok(task, "The captured task must exist");
  assert.equal(task.plannedOn, null, "Capture must not automatically plan a task");
  return task;
}
const reviewScope = `[aria-label="weekly review"]`;
const reviewIdle = `document.querySelector('${reviewScope}')?.getAttribute('aria-busy')==='false'`;
const browseIdle = "document.querySelector('.browse')?.getAttribute('aria-busy')==='false'";
const todayIdle = `document.querySelector('${attention}')?.getAttribute('aria-busy')==='false'`;
const todaySections = `${attention} [role=group][aria-label="Today sections"]`;
const sectionLabels = ["Waiting", "Completed", "Unavailable reservations", "Carryovers", "Deadline attention", "Due follow-ups", "Ready"];
const weeklyStepLabels = ["Inbox", "Deadlines and stale work", "Waiting", "Projects", "Someday", "Plan and finish"];

async function openPlannerForDate(h, date) {
  const { session } = h;
  await h.view("Today");
  await h.waitFor(todayReadyRows, 60000);
  await h.click("Plan day");
  await h.waitFor("document.querySelector('.planner')?.getAttribute('aria-busy')==='false' && document.querySelector('#plan-budget')", 60000);
  const before = await h.ipc("get_day_plan", { date });
  if (date !== h.today) {
    await h.fill("#plan-date", date);
    await h.click("Review date");
  }
  await h.waitFor(`document.querySelector('.planner h2')?.textContent.includes(${quote(date)}) && document.querySelector('.planner')?.getAttribute('aria-busy')==='false' && document.querySelector('#plan-budget') && document.querySelector('#plan-chosen-heading')?.textContent.includes(${quote(`(${before.plan.entries.length})`)})`, 60000);
  const reservations = Number(await session.evaluate("(document.querySelector('#plan-chosen-heading')?.textContent.match(/\\((\\d+)\\)/) ?? [])[1]"));
  assert.equal(reservations, before.plan.entries.length);
  return { before, reservations };
}
const plannerSaved = budget => `document.querySelector('.planner')?.getAttribute('aria-busy')==='false' && /^Saved plan loaded/.test(document.querySelector('.planner .draft-state')?.textContent ?? '') && document.querySelector('#plan-budget')?.value===${quote(String(budget))} && ${status(".planner [role=status]", "Plan saved for")}`;
// Every draft change clears the native draft preview and refetches it after a 150-ms debounce, which swaps a one-line
// placeholder for a multi-line block. A measured click must not race that layout shift, so wait for the preview first.
async function previewSettled(h) {
  await h.delay(300);
  await h.waitFor("(() => { const text = document.querySelector('.planner')?.textContent ?? ''; return !text.includes('Waiting for native draft validation') && /Draft: |Draft preview unavailable/.test(text); })()", 15000);
}

async function planSaveSeries(h, tag, name, date, { warmups, count, ...meta }) {
  if (!want(name)) return;
  const { before, reservations } = await openPlannerForDate(h, date);
  let budget = (before.plan.budgetMinutes ?? 240) + 100;
  const startingRevision = before.plan.revision ?? 0;
  const stats = await runSeries(h, name, async () => {
    budget++;
    await h.fill("#plan-budget", String(budget));
    await previewSettled(h);
    return measureClick(h, buttonText(".planner", "Save plan"), plannerSaved(budget), { pending: pendingSaving });
  }, { warmups, count, reservations, date, ...meta });
  const after = await h.ipc("get_day_plan", { date });
  assert.equal(after.plan.budgetMinutes, budget);
  assert.equal(after.plan.revision, startingRevision + warmups + stats.count, "Every sampled Save must have committed exactly once");
  assert.equal(after.plan.entries.length, reservations, "Saving must preserve every reservation");
  await h.click("Close planner");
  await settleUi(h);
}

// A budget-only save leaves every entry row alone; this series changes the entry order on every sample, so the
// incremental row writes are what is measured. The first reservation alternates Move down / Move up.
async function planReorderSeries(h, name, date, { warmups, count, ...meta }) {
  if (!want(name)) return;
  const { before, reservations } = await openPlannerForDate(h, date);
  assert.ok(reservations >= 3, "A reorder series needs at least three reservations");
  const first = before.plan.entries[0].taskId;
  const second = before.plan.entries[1].taskId;
  const startingRevision = before.plan.revision ?? 0;
  let down = true;
  const savedClean = "document.querySelector('.planner')?.getAttribute('aria-busy')==='false' && /^Saved plan loaded/.test(document.querySelector('.planner .draft-state')?.textContent ?? '') && " + status(".planner [role=status]", "Plan saved for");
  const stats = await runSeries(h, name, async () => {
    await h.trustedClick(`#${down ? "plan-down-" : "plan-up-"}${first}`);
    await h.waitFor("/Not saved/.test(document.querySelector('.planner .draft-state')?.textContent ?? '')");
    down = !down;
    await previewSettled(h);
    return measureClick(h, buttonText(".planner", "Save plan"), savedClean, { pending: pendingSaving });
  }, { warmups, count, reservations, date, ...meta });
  const after = await h.ipc("get_day_plan", { date });
  const total = warmups + stats.count;
  assert.equal(after.plan.revision, startingRevision + total, "Every sampled reorder Save must have committed exactly once");
  assert.equal(after.plan.entries.length, reservations, "Reordering must preserve every reservation");
  assert.deepEqual(after.plan.entries.slice(0, 2).map(entry => entry.taskId), total % 2 === 0 ? [first, second] : [second, first], "The reorder must alternate between the two orders");
  await h.click("Close planner");
  await settleUi(h);
}

async function searchSeries(h, scope) {
  if (!want(scope === "today" ? "todaySearchSubmit" : "reviewSearchSubmit")) return null;
  const { session, today } = h;
  const search = scope === "today"
    ? { input: "#plan-search", button: buttonText(attention, "Search section"), clear: buttonText(attention, "Clear search"),
        busy: `document.querySelector('${attention}')?.getAttribute('aria-busy')==='true'`,
        expected: async text => {
          const page = await h.ipc("get_planning_overview", { date: today, section: "ready", query: text, filters: h.filters, cursor: null });
          return { total: page.total, first: page.tasks[0]?.title ?? null };
        },
        ready: expected => `${todayIdle} && (document.querySelector('${attention} h3')?.textContent ?? '')==='Ready (${expected.total})' && (document.querySelector('${attention} .task-row .title-button')?.textContent ?? null)===${quote(expected.first)}` }
    : { input: "#review-search", button: buttonText(reviewScope, "Search review"), clear: buttonText(reviewScope, "Clear review search"),
        busy: `document.querySelector('${reviewScope}')?.getAttribute('aria-busy')==='true'`,
        expected: async text => {
          const open = (await h.ipc("get_day_plan", { date: today })).reviewRuns.find(run => run.kind === "weekly" && run.state === "open");
          const page = await h.ipc("get_review", { runId: open.id, step: open.step, query: text, cursor: null });
          const first = page.candidates[0];
          return { total: page.total, first: first ? first.task?.title ?? first.project?.name : null };
        },
        ready: expected => `${reviewIdle} && (document.querySelector('${reviewScope} ul.task-list > li.task-row h4')?.textContent ?? null)===${quote(expected.first)}` };
  const queries = ["task 1", "task 2"];
  const [first, second] = await Promise.all(queries.map(search.expected));
  assert.ok(first.total !== second.total || first.first !== second.first, "The two search terms must produce visibly different results");
  const name = scope === "today" ? "todaySearchSubmit" : "reviewSearchSubmit";
  let turn = 0;
  const stats = await runSeries(h, name, async () => {
    const text = queries[turn++ % 2];
    const expected = await search.expected(text);
    const point = await clickPoint(h, search.button);
    await h.fill(search.input, text);
    return measureAction(h, dispatchClick(h, point), search.ready(expected), {
      pending: search.busy,
      // A sample is discarded when the 150 ms input debounce (not the measured submission) already started the query.
      preempt: `${search.busy} || (${search.ready(expected)}) || performance.now() - window.__m3Probe.lastInput >= 140`,
    });
  }, { definition: "Typed text, then a trusted click on the search submit button within the 150 ms debounce window; the interval is that submission to the first painted matching result. Samples where the debounce had already started the query are discarded and repeated.", dataset: "10,000 tasks" });
  await h.click(scope === "today" ? "Clear search" : "Clear review search");
  await settleUi(h);
  return stats;
}

async function measureSeries(h, tag) {
  const { session, evidence, today } = h;
  const smallCount = Math.min(SAMPLES, 30);
  await coldStart(h, smallCount);

  await pingPong(h, "navigation", [
    { label: "Today", ready: todayReadyRows },
    { label: "Waiting", ready: `${browseIdle} && !!document.querySelector('#waiting-sort-help') && !!document.querySelector('.browse .task-row')` },
  ], SAMPLES);

  await h.view("Today");
  await h.waitFor(todayReadyRows, 60000);
  let turn = 0;
  await runSeries(h, "todaySectionSwitch", async () => {
    const label = sectionLabels[turn++ % sectionLabels.length];
    return measureClick(h, buttonText(todaySections, label),
      `${todayIdle} && ${buttonText(todaySections, label)}?.getAttribute('aria-pressed')==='true' && (document.querySelector('${attention} h3')?.textContent ?? '').startsWith(${quote(label + " (")}) && (document.querySelector('${attention} h3')?.textContent ?? '').endsWith(')')`);
  }, { definition: "Trusted click on a Today section button (read query at 10,000 tasks) to the painted section heading with its total." });

  await h.view("Inbox");
  await h.waitFor(`${browseIdle} && !!document.querySelector('.browse .task-row')`, 60000);
  await runSeries(h, "capture", async index => {
    const title = `${tag} capture ${index + WARMUPS}`;
    await h.fill("#task-title", title);
    return measureClick(h, "document.querySelector('.capture button[type=submit]')",
      `document.querySelector('#task-title')?.value==='' && !document.querySelector('.capture button[type=submit]')?.disabled && ${browseIdle} && Array.from(document.querySelectorAll('.browse .task-row .task-title')).some(element => element.textContent===${quote(title)})`,
      { pending: pendingSaving });
  }, { definition: "Add to Inbox: unique title, trusted click, acknowledged create, refreshed Inbox showing the new row, empty capture field." });
  const captured = await h.ipc("query_tasks", { ...h.query, view: "all", query: `${tag} capture` });
  if (want("capture")) {
    assert.equal(captured.total, WARMUPS + SAMPLES, "Every sampled capture must have committed exactly once");
    assert.ok(captured.tasks.every(task => task.plannedOn === null));
  }

  await runSeries(h, "statusComplete", async () => {
    await h.waitFor(`${browseIdle} && !!document.querySelector('.browse .task-row .task-title')`);
    const id = await session.evaluate("document.querySelector('.browse .task-row').dataset.taskId");
    const title = await session.evaluate("document.querySelector('.browse .task-row .task-title').textContent");
    assert.ok(title.startsWith(`${tag} capture `), "The top Inbox row must be a sampled capture");
    return measureClick(h, "document.querySelector('.browse .task-row .complete-control')",
      `!document.querySelector('[data-task-id="${id}"]') && ${browseIdle}`, { pending: pendingSaving });
  }, { definition: "Complete from the open Inbox list: trusted click, acknowledged status change, refreshed list without the completed row." });
  const completed = await h.ipc("query_tasks", { ...h.query, view: "completed", query: `${tag} capture` });
  if (want("statusComplete")) assert.equal(completed.total, WARMUPS + SAMPLES, "Every sampled completion must have committed exactly once");

  const target = await captureViaUi(h, `${tag} edit target`);
  await h.waitFor(`${browseIdle} && !!document.querySelector('[data-task-id="${target.id}"] .title-button')`);
  await h.trustedClick(`[data-task-id="${target.id}"] .title-button`);
  await h.waitFor("document.querySelector('#edit-notes') && !document.querySelector('.editor fieldset')?.disabled");
  let revision = (await h.ipc("get_task", { id: target.id })).task.revision;
  const startRevision = revision;
  await runSeries(h, "editSave", async index => {
    const notes = `${tag} note ${index + WARMUPS}`;
    await h.fill("#edit-notes", notes);
    const expected = revision + 1;
    const result = await measureClick(h, buttonText(".editor", "Save changes"),
      `document.querySelector('.editor')?.getAttribute('aria-busy')==='false' && !document.querySelector('.editor fieldset')?.disabled && document.querySelector('#edit-notes')?.value===${quote(notes)} && Array.from(document.querySelectorAll('.editor .metadata dt')).some(element => element.textContent==='Revision' && element.nextElementSibling?.textContent===${quote(String(expected))})`,
      { pending: pendingSaving });
    revision = expected;
    return result;
  }, { definition: "Task editor Save changes: notes edit, trusted click, acknowledged update, editor showing the next saved revision." });
  const edited = (await h.ipc("get_task", { id: target.id })).task;
  if (want("editSave")) assert.equal(edited.revision, startRevision + WARMUPS + SAMPLES, "Every sampled edit must have committed exactly once");
  await h.click("Back to tasks");
  await settleUi(h);

  await planSaveSeries(h, tag, "planSaveTypical", h.shifted(today, 1), { warmups: WARMUPS, count: SAMPLES,
    definition: "Planner Save plan for a fixture date plan (complete ordered vector, about 70 reservations) after a budget edit: trusted click, one guarded atomic save, planner reloaded and clean." });
  await planReorderSeries(h, "planReorderSave", h.shifted(today, 1), { warmups: WARMUPS, count: SAMPLES,
    definition: "Planner Save plan after reordering the first reservation (Move down / Move up alternately, about 70 reservations): trusted click, one guarded atomic save that changes the entry order, planner reloaded and clean." });

  await h.view("Planning settings");
  await h.waitFor("document.querySelector('#settings-wip') && !document.querySelector('#settings-wip').disabled");
  let wip = Number(await session.evaluate("document.querySelector('#settings-wip').value")) || 3;
  const settingsRevision = (await h.ipc("get_day_plan", { date: today })).settings.revision;
  await runSeries(h, "settingsSave", async () => {
    wip = wip >= 90 ? 4 : wip + 1;
    await h.fill("#settings-wip", String(wip));
    return measureClick(h, buttonText('section[aria-label="Planning settings"]', "Save planning settings"),
      `document.querySelector('section[aria-label="Planning settings"] fieldset')?.disabled===false && !document.querySelector('section[aria-label="Planning settings"]').textContent.includes('● Not saved') && document.querySelector('#settings-wip')?.value===${quote(String(wip))} && ${status("[role=status]", "Planning settings saved on this device.")}`,
      { pending: pendingSaving });
  }, { definition: "Planning settings Save: WIP edit, trusted click, acknowledged save, clean form." });
  if (want("settingsSave")) assert.equal((await h.ipc("get_day_plan", { date: today })).settings.revision, settingsRevision + WARMUPS + SAMPLES);
  await h.click("Cancel settings");
  await settleUi(h);

  await h.view("Weekly review");
  await h.waitFor(`${reviewIdle}`, 60000);
  if (!await session.evaluate("!!document.querySelector('.review-steps')")) {
    await h.click("Start weekly review");
    await h.waitFor(`${reviewIdle} && !!document.querySelector('.review-steps')`, 60000);
  }
  await h.trustedClick(".review-steps button:nth-child(2)");
  await h.waitFor(`document.querySelectorAll('.review-steps button')[1]?.getAttribute('aria-current')==='step' && ${reviewIdle}`, 60000);
  await runSeries(h, "reviewKeep", async () => {
    await h.waitFor(`${reviewIdle} && !!document.querySelector('${reviewScope} ul.task-list > li.task-row h4')`);
    const id = await session.evaluate(`document.querySelector('${reviewScope} ul.task-list > li.task-row h4').id`);
    return measureClick(h, buttonText(`${reviewScope} ul.task-list > li.task-row`, "Keep / acknowledge"),
      `!document.getElementById(${quote(id)}) && ${reviewIdle} && ${status("[role=status]", "Reviewed")}`, { pending: pendingSaving });
  }, { definition: "Weekly review Keep on the first stale/deadline candidate at 10,000 tasks: trusted click, acknowledged action, re-read step without that candidate." });
  let stepTurn = 0;
  await runSeries(h, "reviewCategorySwitch", async () => {
    const step = stepTurn++ % 2 === 0 ? 2 : 1;
    return measureClick(h, `document.querySelectorAll('.review-steps button')[${step}]`,
      `document.querySelectorAll('.review-steps button')[${step}]?.getAttribute('aria-current')==='step' && ${reviewIdle} && document.getElementById('review-step-heading')?.textContent===${quote(weeklyStepLabels[step])}`,
      { pending: pendingSaving });
  }, { definition: "Review step (category) switch: trusted click, acknowledged checkpoint advance, re-read category, painted heading." });
  await h.trustedClick(".review-steps button:nth-child(2)");
  await h.waitFor(`document.querySelectorAll('.review-steps button')[1]?.getAttribute('aria-current')==='step' && ${reviewIdle}`, 60000);
  await searchSeries(h, "review");

  await pingPong(h, "navigationReview", [
    { label: "Today", ready: todayReadyRows },
    { label: "Weekly review", ready: `${reviewIdle} && !!document.querySelector('.review-steps') && !!document.getElementById('review-step-heading')` },
  ], SAMPLES);

  await h.view("Today");
  await h.waitFor(todayReadyRows, 60000);
  await searchSeries(h, "today");

  await planSaveSeries(h, tag, "planSaveLargest", today, { warmups: WARMUPS, count: Math.min(SAMPLES, 20),
    definition: "Supplementary worst case: Save plan for today's 1,001-reservation plan (display shows 100 rows); the planner reloads every section page." });

  const snapshot = await h.ipc("get_day_plan", { date: today });
  const open = snapshot.reviewRuns.find(run => run.kind === "weekly" && run.state === "open");
  if (open) {
    const page = await h.ipc("get_review", { runId: open.id, step: open.step, query: "", cursor: null });
    await h.ipc("finish_review", { ...h.context(page), expectedGeneration: page.generation, runId: open.id,
      expectedRevision: page.run.revision, confirmRemaining: true });
  }
  evidence.checks.arm64SupplementaryTrustedInputSeriesRecorded = true;
}
// A page-side recorder of animation-frame timestamps; frame stats come from these stamps (at least two frames are needed).
const FRAMES = `(() => {
  const state = window.__m3Frames = { stamps: [], running: true };
  const tick = () => { if (!state.running) return; state.stamps.push(performance.now()); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  return true;
})()`;
// An in-flight request has no Resource Timing entry yet, so submissions are counted where the page issues them.
const INVOKE_LOG = `(() => {
  window.__m3Invocations = [];
  if (!window.__m3Fetch) {
    const original = window.fetch;
    window.__m3Fetch = true;
    window.fetch = function (input, init) {
      try {
        const url = new URL(typeof input === 'string' ? input : input.url);
        if (url.hostname === 'ipc.localhost') {
          let operationId = null;
          if (typeof init?.body === 'string') {
            try { const request = JSON.parse(init.body).request; operationId = request?.context?.operationId ?? request?.operationId ?? null; } catch { operationId = null; }
          }
          window.__m3Invocations.push({ command: url.pathname.slice(1), operationId, at: performance.now() });
        }
      } catch { /* never affect the application's request */ }
      return original.apply(this, arguments);
    };
  }
  return true;
})()`;
const invocations = (h, command) => h.session.evaluate(`window.__m3Invocations.filter(entry => entry.command === ${quote(command)}).map(entry => entry.operationId)`);
const stopFrames = h => h.session.evaluate("(() => { window.__m3Frames.running = false; return window.__m3Frames.stamps; })()");
function frameStats(stamps, from, to) {
  const inside = stamps.filter(stamp => stamp >= from && stamp <= to);
  const gaps = inside.slice(1).map((stamp, index) => stamp - inside[index]);
  return { frames: inside.length, intervalMs: round(to - from), maxGapMs: gaps.length ? round(Math.max(...gaps)) : null,
    medianGapMs: gaps.length ? round(percentile(gaps, 0.5)) : null, p99GapMs: gaps.length ? round(percentile(gaps, 0.99)) : null };
}
const MAX_FRAME_GAP_MS = 250;
const navButton = label => `Array.from(document.querySelectorAll('.sidebar nav button')).find(button => button.textContent.trim().startsWith(${quote(label)}))`;
const failureAlert = `Array.from(document.querySelectorAll('section.notice[role=alert]')).find(element => element.textContent.includes("This action couldn't finish. Your draft is still here."))`;
const retryButton = `Array.from(document.querySelectorAll('.work-area > .actions button')).find(button => button.textContent.trim() === 'Retry same operation')`;

async function holdWriteLock(databasePath) {
  const { DatabaseSync } = await import("node:sqlite");
  const database = new DatabaseSync(databasePath);
  database.exec("PRAGMA busy_timeout = 0");
  database.exec("BEGIN IMMEDIATE");
  let open = true;
  return { release() { if (!open) return; open = false; try { database.exec("ROLLBACK"); } finally { database.close(); } } };
}
function windowsIdentity() {
  const result = spawnSync("whoami", ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true });
  const sid = result.stdout?.match(/"(S-1-[0-9-]+)"/)?.[1];
  assert.ok(result.status === 0 && sid, "whoami must identify the current account");
  return `*${sid}`;
}
function icacls(directory, ...args) {
  const result = spawnSync("icacls", [directory, ...args], { encoding: "utf8", windowsHide: true });
  assert.equal(result.status, 0, `icacls ${args.join(" ")} failed: ${result.stdout}${result.stderr}`);
  return result.stdout;
}
// The exact access-control list (including inheritance flags) is captured and put back, not just the deny entry removed.
function aclScript(script, directory, sddl = "") {
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", windowsHide: true, env: { ...process.env, CUE_ACL_TARGET: directory, CUE_ACL_SDDL: sddl } });
  assert.equal(result.status, 0, `ACL command failed: ${result.stdout}${result.stderr}`);
  return result.stdout.trim();
}
const captureAcl = directory => aclScript("(Get-Acl -LiteralPath $env:CUE_ACL_TARGET).GetSecurityDescriptorSddlForm('Access')", directory);
const restoreAcl = (directory, sddl) => aclScript(
  "$acl = Get-Acl -LiteralPath $env:CUE_ACL_TARGET; $acl.SetSecurityDescriptorSddlForm($env:CUE_ACL_SDDL, [System.Security.AccessControl.AccessControlSections]::Access); Set-Acl -LiteralPath $env:CUE_ACL_TARGET -AclObject $acl",
  directory, sddl);
function diagnosticLines(h, operation, code) {
  const path = join(h.root, "logs", "diagnostics.log");
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  return { text, lines: text.split(/\r?\n/).filter(line => line.includes(`operation=${operation} code=${code} `)) };
}
// The review screen reports idle before its first load starts, so wait until it shows either a run or the start button.
const reviewSettled = kind => `document.querySelector('[aria-label="${kind} review"]')?.getAttribute('aria-busy')==='false' && (!!document.querySelector('[aria-label="${kind} review"] .review-steps') || Array.from(document.querySelectorAll('[aria-label="${kind} review"] button')).some(button => button.textContent.trim() === 'Start ${kind} review'))`;
async function ensureWeeklyReview(h, step) {
  await h.view("Weekly review");
  await h.waitFor(reviewSettled("weekly"), 60000);
  if (!await h.session.evaluate("!!document.querySelector('.review-steps')")) {
    await h.click("Start weekly review");
    await h.waitFor(`${reviewIdle} && !!document.querySelector('.review-steps')`, 60000);
  }
  await h.trustedClick(`.review-steps button:nth-child(${step + 1})`);
  await h.waitFor(`document.querySelectorAll('.review-steps button')[${step}]?.getAttribute('aria-current')==='step' && ${reviewIdle}`, 60000);
}

// While a write is pending the shell is frozen: other navigation and a second submit must be impossible.
async function pendingChecks(h, spec) {
  await h.waitFor(pendingSaving, 5000);
  await h.delay(600);
  const state = await h.session.evaluate(`(() => ({
    navigationDisabled: Array.from(document.querySelectorAll('.sidebar nav button')).every(button => button.disabled),
    navigationButtons: document.querySelectorAll('.sidebar nav button').length,
    saveDisabled: !!(${spec.saveButton})?.disabled,
    captureReadOnly: !!document.querySelector('#task-title')?.readOnly,
    draftRetained: !!(${spec.draftRetained()}),
    status: document.querySelector('.save-status')?.textContent ?? '',
    heading: document.querySelector('.page-heading h1')?.textContent ?? '' }))()`);
  const point = await h.session.evaluate(`(() => { const rect = (${navButton("Inbox")}).getBoundingClientRect(); return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }; })()`);
  await dispatchClick(h, point)();
  await press(h, "s", CTRL);
  await h.delay(400);
  const after = await h.session.evaluate(`({ heading: document.querySelector('.page-heading h1')?.textContent ?? '',
    stillPending: /Saving changes/.test(document.querySelector('.save-status')?.textContent ?? ''),
    extra: ${spec.pendingExtra ? `!!(${spec.pendingExtra})` : "null"} })`);
  const submissions = await invocations(h, spec.command);
  return { ...state, headingAfterNavigationAndCtrlS: after.heading, submissionsWhilePending: submissions.length, stillPendingAfterAttempts: after.stillPending,
    ...(spec.pendingExtra ? { extraBlockedWhilePending: after.extra } : {}) };
}

function planSaveCase(h) {
  const date = h.shifted(h.today, 1);
  let budget;
  return {
    name: "planSave", command: "save_day_plan", surface: `Planner, ${date} plan (budget edit, atomic vector save)`,
    async prepare() {
      const { before } = await openPlannerForDate(h, date);
      budget = (before.plan.budgetMinutes ?? 240) + 11;
      await h.fill("#plan-budget", String(budget));
      await previewSettled(h);
    },
    saveButton: buttonText(".planner", "Save plan"),
    pendingExtra: "Array.from(document.querySelectorAll('.planner .actions button')).length >= 2 && Array.from(document.querySelectorAll('.planner .actions button')).every(button => button.disabled)",
    draftRetained: () => `document.querySelector('#plan-budget')?.value===${quote(String(budget))} && /Not saved/.test(document.querySelector('.planner .draft-state')?.textContent ?? '')`,
    async persisted() {
      const plan = (await h.ipc("get_day_plan", { date })).plan;
      return { revision: plan.revision ?? 0, budgetMinutes: plan.budgetMinutes, entries: plan.entries.length };
    },
    success: () => plannerSaved(budget),
    committed: (before, after) => after.revision === before.revision + 1 && after.budgetMinutes === budget && after.entries === before.entries,
    async cleanup() { await h.click("Close planner"); },
  };
}
function settingsCase(h) {
  let wip;
  const scope = 'section[aria-label="Planning settings"]';
  return {
    name: "settingsSave", command: "save_planning_settings", surface: "Planning settings (WIP limit edit)",
    async prepare() {
      await h.view("Planning settings");
      await h.waitFor("document.querySelector('#settings-wip') && !document.querySelector('#settings-wip').disabled");
      wip = (Number(await h.session.evaluate("document.querySelector('#settings-wip').value")) || 3) + 1;
      await h.fill("#settings-wip", String(wip));
    },
    saveButton: buttonText(scope, "Save planning settings"),
    pendingExtra: `Array.from(document.querySelectorAll('${scope} button')).length >= 2 && Array.from(document.querySelectorAll('${scope} button')).every(button => button.disabled)`,
    draftRetained: () => `document.querySelector('#settings-wip')?.value===${quote(String(wip))} && document.querySelector('${scope}').textContent.includes('● Not saved')`,
    async persisted() {
      const settings = (await h.ipc("get_day_plan", { date: h.today })).settings;
      return { revision: settings.revision, wipLimit: settings.wipLimit };
    },
    success: () => `document.querySelector('${scope} fieldset')?.disabled===false && !document.querySelector('${scope}').textContent.includes('● Not saved') && document.querySelector('#settings-wip')?.value===${quote(String(wip))} && ${status("[role=status]", "Planning settings saved on this device.")}`,
    committed: (before, after) => after.revision === before.revision + 1 && after.wipLimit === wip,
    async cleanup() { await h.click("Cancel settings"); },
  };
}
function reviewKeepCase(h) {
  const step = 1;
  let id;
  return {
    name: "reviewKeep", command: "apply_review_action", surface: "Weekly review, Keep on the first stale/deadline candidate at 10,000 tasks",
    async prepare() {
      await ensureWeeklyReview(h, step);
      await h.waitFor(`${reviewIdle} && !!document.querySelector('${reviewScope} ul.task-list > li.task-row h4')`);
      id = await h.session.evaluate(`document.querySelector('${reviewScope} ul.task-list > li.task-row h4').id`);
    },
    saveButton: buttonText(`${reviewScope} ul.task-list > li.task-row`, "Keep / acknowledge"),
    pendingExtra: `Array.from(document.querySelectorAll('${reviewScope} .review-steps button, ${reviewScope} .review-finish button, ${reviewScope} ul.task-list button')).length > 6 && Array.from(document.querySelectorAll('${reviewScope} .review-steps button, ${reviewScope} .review-finish button, ${reviewScope} ul.task-list button')).every(button => button.disabled)`,
    draftRetained: () => `!!document.getElementById(${quote(id)})`,
    async persisted() {
      const open = (await h.ipc("get_day_plan", { date: h.today })).reviewRuns.find(run => run.kind === "weekly" && run.state === "open");
      const page = await h.ipc("get_review", { runId: open.id, step, query: "", cursor: null });
      return { runRevision: page.run.revision, remaining: page.counts.remaining,
        first: page.candidates[0] ? `${page.candidates[0].entityKind}:${page.candidates[0].entityId}` : null };
    },
    success: () => `!document.getElementById(${quote(id)}) && ${reviewIdle} && ${status("[role=status]", "Reviewed")}`,
    committed: (before, after) => after.runRevision === before.runRevision + 1 && after.remaining === before.remaining - 1 && after.first !== before.first,
    async cleanup() {},
  };
}

const lockFault = databasePath => ({
  name: "sqliteLock", code: "DATABASE_BUSY", message: "Cue's data is busy", minMs: 2900, maxMs: 5000, holdsPending: true,
  description: "A second connection holds an uncommitted BEGIN IMMEDIATE write lock on the live database for the whole 3,000 ms busy window",
  async acquire() { const lock = await holdWriteLock(databasePath); return () => lock.release(); },
});
const denyFault = dataDirectory => ({
  name: "journalDenied", code: "DATABASE_UNAVAILABLE", message: "Cue couldn't access its local data", minMs: 0, maxMs: 3000, holdsPending: false,
  description: "The account is denied creating files in the database folder, so SQLite cannot create its rollback journal (an injected write failure)",
  async acquire() {
    const identity = windowsIdentity();
    assert.doesNotMatch(icacls(dataDirectory), /\(DENY\)|\(N\)/, "The profile must start without a deny entry");
    const original = captureAcl(dataDirectory);
    icacls(dataDirectory, "/deny", `${identity}:(WD)`);
    return () => {
      restoreAcl(dataDirectory, original);
      const entries = sddl => sddl.replace(/^D:[A-Z]*/, "");
      assert.equal(entries(captureAcl(dataDirectory)), entries(original), "The folder's access entries must be restored exactly");
    };
  },
});

async function faultedWrite(h, spec, fault) {
  const key = `${spec.name}_${fault.name}`;
  if (!want(key)) return;
  const record = h.evidence.lock.cases[key] = { surface: spec.surface, fault: fault.description, expectedCode: fault.code };
  await freshUi(h);
  await spec.prepare();
  await settleUi(h);
  await h.session.evaluate("performance.clearResourceTimings(); performance.setResourceTimingBufferSize(100000)");
  const before = await spec.persisted();
  const logBefore = diagnosticLines(h, spec.command, fault.code).lines.length;
  await h.session.evaluate("window.__m3Invocations = []");
  await h.session.evaluate(FRAMES);
  const release = await fault.acquire();
  let released = false;
  const releaseOnce = () => { if (!released) { released = true; release(); } };
  let failure, during;
  try {
    const point = await clickPoint(h, spec.saveButton);
    failure = await measureAction(h, async () => {
      await dispatchClick(h, point)();
      if (fault.holdsPending) during = pendingChecks(h, spec).then(value => ({ ok: true, value }), error => ({ ok: false, error }));
    }, `!!(${failureAlert})`, { pending: pendingSaving, timeoutMs: 20000 });
    if (during) { const settled = await during; if (!settled.ok) throw settled.error; record.whilePending = settled.value; }
    await h.delay(500);
    const stamps = await stopFrames(h);
    record.frames = frameStats(stamps, failure.startedAt, failure.observedAt + 500);
    record.clickToFailureNoticeMs = round(failure.conditionMs);
    record.clickToFailureNoticePaintedMs = round(failure.elapsedMs);
    record.pendingObservedMs = round(failure.pendingObservedMs);
    record.pendingPaintedMs = round(failure.pendingPaintedMs);
    record.notice = await h.session.evaluate(`(() => { const alert = ${failureAlert}; return alert ? {
      text: alert.textContent.replace(/\\s+/g, ' ').trim(),
      details: Object.fromEntries(Array.from(alert.querySelectorAll('dt')).map(dt => [dt.textContent, dt.nextElementSibling?.textContent])),
      actions: Array.from(document.querySelectorAll('.work-area > .actions button')).map(button => button.textContent.trim()).sort() } : null; })()`);
    record.draftRetained = await h.session.evaluate(`!!(${spec.draftRetained()})`);
    record.persistedWhileFaulted = await spec.persisted();

    assert.ok(record.notice, `${key}: a visible failure notice is required`);
    assert.ok(record.notice.text.includes(fault.message), `${key}: notice must say what happened (${record.notice.text})`);
    assert.equal(record.notice.details.Code, fault.code);
    assert.equal(record.notice.details["Write outcome"], "notCommitted");
    assert.deepEqual(record.notice.actions, ["Check operation", "Keep editing", "Retry same operation"]);
    assert.equal(record.draftRetained, true, `${key}: the draft must stay on screen`);
    assert.deepEqual(record.persistedWhileFaulted, before, `${key}: nothing may commit while the fault is active`);
    assert.ok(record.clickToFailureNoticeMs >= fault.minMs && record.clickToFailureNoticeMs <= fault.maxMs, `${key}: failure surfaced at ${record.clickToFailureNoticeMs} ms`);
    assert.ok(record.frames.maxGapMs !== null && record.frames.maxGapMs <= MAX_FRAME_GAP_MS, `${key}: painting stalled for ${record.frames.maxGapMs} ms`);
    if (fault.holdsPending) {
      assert.ok(record.frames.frames > 30, `${key}: the window must keep painting through the wait (${record.frames.frames} frames)`);
      assert.ok(record.pendingObservedMs !== null && record.pendingObservedMs <= 100, `${key}: pending feedback took ${record.pendingObservedMs} ms`);
      assert.equal(record.whilePending.navigationDisabled, true, `${key}: navigation must be frozen while a write is pending`);
      assert.equal(record.whilePending.saveDisabled, true);
      assert.equal(record.whilePending.draftRetained, true);
      assert.equal(record.whilePending.headingAfterNavigationAndCtrlS, record.whilePending.heading, `${key}: pending write must not be bypassed by navigation`);
      assert.equal(record.whilePending.submissionsWhilePending, 1, `${key}: a second submission must not be sent while pending`);
      if (spec.pendingExtra) assert.equal(record.whilePending.extraBlockedWhilePending, true, `${key}: related controls must stay blocked while pending`);
    }
    const log = diagnosticLines(h, spec.command, fault.code);
    assert.equal(log.lines.length, logBefore + 1, `${key}: exactly one diagnostic line is expected`);
    const line = log.lines.at(-1);
    const match = line.match(/writeOutcome=notCommitted diagnosticId=([0-9a-f-]{36}) durationMs=(\d+)/);
    assert.ok(match, `${key}: diagnostic line shape (${line})`);
    record.diagnostic = { durationMs: Number(match[2]), writeOutcome: "notCommitted" };
    assert.doesNotMatch(log.text, /cue\.sqlite3|[A-Za-z]:\\Users/i, `${key}: diagnostics must not leak paths`);

    releaseOnce();
    const retryPoint = await clickPoint(h, retryButton);
    const retry = await measureAction(h, dispatchClick(h, retryPoint), spec.success(), { pending: pendingSaving, timeoutMs: 20000 });
    await settleUi(h);
    record.retry = { elapsedMs: round(retry.elapsedMs), conditionMs: round(retry.conditionMs) };
    record.persistedAfterRetry = await spec.persisted();
    assert.ok(spec.committed(before, record.persistedAfterRetry), `${key}: retry must commit exactly once (${JSON.stringify([before, record.persistedAfterRetry])})`);
    record.operationIds = await invocations(h, spec.command);
    assert.equal(record.operationIds.length, 2, `${key}: exactly the original submission and one retry are expected`);
    assert.ok(record.operationIds[0] && record.operationIds[0] === record.operationIds[1], `${key}: the retry must resend the same operation (${record.operationIds})`);
    assert.equal(await h.session.evaluate(`!(${failureAlert})`), true, `${key}: the notice must clear after the retry commits`);
    await spec.cleanup();
    await settleUi(h);
    record.passed = true;
  } finally {
    releaseOnce();
    await h.session.evaluate("if (window.__m3Frames) window.__m3Frames.running = false").catch(() => {});
  }
  h.evidence.checks[`nativeFault_${key}`] = true;
  console.log(`${key}: notice after ${record.clickToFailureNoticeMs} ms (pending ${record.pendingObservedMs} ms, ${record.frames.frames} frames, max gap ${record.frames.maxGapMs} ms); retry committed once in ${record.retry.elapsedMs} ms`);
}

async function readsUnderLock(h, databasePath) {
  await ensureWeeklyReview(h, 1);
  await h.view("Today");
  await h.waitFor(todayReadyRows, 60000);
  await settleUi(h);
  await h.session.evaluate(FRAMES);
  const lock = await holdWriteLock(databasePath);
  const record = h.evidence.lock.readsWhileLocked = { navigation: {} };
  try {
    for (const [label, ready] of [
      ["Waiting", `${browseIdle} && !!document.querySelector('#waiting-sort-help') && !!document.querySelector('.browse .task-row')`],
      ["Weekly review", `${reviewIdle} && !!document.querySelector('.review-steps') && !!document.getElementById('review-step-heading')`],
      ["Today", todayReadyRows],
    ]) {
      const result = await measureClick(h, navButton(label), ready, { timeoutMs: 20000 });
      await settleUi(h);
      record.navigation[label] = { elapsedMs: round(result.elapsedMs), conditionMs: round(result.conditionMs) };
      assert.ok(result.elapsedMs < 1000, `${label} must stay usable while another connection holds the write lock (${round(result.elapsedMs)} ms)`);
    }
    const started = performance.now();
    const plan = await h.ipc("get_day_plan", { date: h.today });
    record.ipcReadMs = round(performance.now() - started);
    assert.ok(plan.plan.entries.length >= 1001);
  } finally { lock.release(); }
  const stamps = await stopFrames(h);
  record.frames = frameStats(stamps, stamps[0], stamps.at(-1));
  assert.ok(record.frames.maxGapMs <= MAX_FRAME_GAP_MS, `Reads under a lock must keep painting (${record.frames.maxGapMs} ms gap)`);
  h.evidence.checks.nativeReadsAndNavigationContinueWhileWriteLockHeld = true;
  console.log(`reads under lock: ${JSON.stringify(record.navigation)} max frame gap ${record.frames.maxGapMs} ms`);
}

async function lockPhase(h) {
  const { evidence, session, root } = h;
  const databasePath = join(root, "data", "cue.sqlite3");
  const dataDirectory = join(root, "data");
  evidence.lock = { busyTimeoutMs: 3000, maxFrameGapMs: MAX_FRAME_GAP_MS, cases: {},
    method: "A second SQLite connection (node:sqlite) holds BEGIN IMMEDIATE on the live acceptance database, then a trusted pointer click saves. A page-side requestAnimationFrame recorder proves painting, the pending status/frozen shell is sampled while the write waits, nothing is committed while the fault is active, and the retry button sends the same operation after the fault ends. A second fault denies the account permission to create files in the database folder. Reads while the lock is held are measured separately." };
  await session.call("Fetch.disable");
  await session.call("Emulation.clearDeviceMetricsOverride");
  await session.call("Emulation.setEmulatedMedia", { features: [] });
  await session.call("Page.bringToFront");
  await session.evaluate(INVOKE_LOG);
  try {
    if (want("readsUnderLock")) await readsUnderLock(h, databasePath);
    for (const spec of [planSaveCase(h), settingsCase(h), reviewKeepCase(h)]) await faultedWrite(h, spec, lockFault(databasePath));
    for (const spec of [planSaveCase(h), settingsCase(h)]) await faultedWrite(h, spec, denyFault(dataDirectory));
    assert.doesNotMatch(icacls(dataDirectory), /\(DENY\)/, "The deny entry must be removed");
    evidence.checks.nativeBoundedLockAndInjectedWriteFailurePreservePaintingDraftsAndRetry = true;
  } finally {
    await session.call("Fetch.enable", { patterns: [{ urlPattern: "http://*" }, { urlPattern: "https://*" }] }).catch(() => {});
  }
}
// Keyboard and focus journeys (planner, settings, review).
const activeExpression = body => `(() => { const e = document.activeElement; return !!e && e !== document.body && (${body}); })()`;
const activeButton = label => activeExpression(`e.tagName === 'BUTTON' && e.textContent.trim() === ${quote(label)}`);
const activeDialogButton = label => activeExpression(`e.tagName === 'BUTTON' && !!e.closest('dialog[open]') && e.textContent.trim() === ${quote(label)}`);
const activeId = id => activeExpression(`e.id === ${quote(id)}`);
const describeActive = `(() => { const e = document.activeElement; return e ? { tag: e.tagName, id: e.id, text: (e.textContent || '').trim().slice(0, 60), inDialog: !!e.closest('dialog[open]') } : null; })()`;
async function tabTo(h, predicate, { shift = false, max = 200, label = "the target control" } = {}) {
  for (let presses = 0; presses <= max; presses++) {
    if (await h.session.evaluate(predicate)) return presses;
    await press(h, "Tab", shift ? SHIFT : 0);
  }
  throw new Error(`Keyboard order never reached ${label} in ${max} Tab presses; focus is on ${JSON.stringify(await h.session.evaluate(describeActive))}`);
}
const focusHeading = h => h.session.evaluate("(() => { const heading = document.querySelector('.page-heading h1'); heading.focus(); return document.activeElement === heading; })()");
async function typeInFocused(h, text) {
  for (const type of ["keyDown", "keyUp"]) await h.session.call("Input.dispatchKeyEvent", { type, key: "a", code: "KeyA", modifiers: CTRL, windowsVirtualKeyCode: 65 });
  for (const type of ["keyDown", "keyUp"]) await h.session.call("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  if (text) await h.session.call("Input.insertText", { text });
}
const uniqueToken = prefix => `${prefix}${randomUUID().slice(0, 6).toUpperCase()}`;
const plannerStatus = text => status(".planner [role=status]", text);
const plannerSettled = "document.querySelector('.planner')?.getAttribute('aria-busy')==='false' && /^Saved plan loaded/.test(document.querySelector('.planner .draft-state')?.textContent ?? '')";
async function createTask(h, title, changes = {}) {
  const snapshot = await h.ipc("get_day_plan", { date: h.today });
  await h.ipc("create_task_v2", { operationId: randomUUID(), requestEpoch: snapshot.epoch, title });
  const found = await h.ipc("query_tasks", { ...h.query, view: "all", query: title });
  const task = found.tasks.find(candidate => candidate.title === title);
  assert.ok(task, `Synthetic task ${title} must exist`);
  if (Object.keys(changes).length) await h.updateTask(task.id, changes);
  return task;
}
async function planOn(h, date, taskIds) {
  const snapshot = await h.ipc("get_day_plan", { date });
  await h.ipc("save_day_plan", { ...h.context(snapshot), expectedGeneration: snapshot.generation, guards: [h.guard(snapshot.plan)],
    plans: [{ ...h.vector(snapshot.plan), entries: [...snapshot.plan.entries, ...taskIds.map(taskId => ({ taskId, focus: false }))] }], moves: [], activations: [] });
}
// Synthetic work is taken out of every plan and archived afterwards so the 10,000-task fixture keeps its shape.
async function retire(h, ids) {
  for (const id of ids) {
    let detail = await h.ipc("get_task", { id });
    if (detail.task.trashedAt) continue;
    if (detail.task.plannedOn) {
      const snapshot = await h.ipc("get_day_plan", { date: detail.task.plannedOn });
      await h.ipc("save_day_plan", { ...h.context(snapshot), expectedGeneration: snapshot.generation, guards: [h.guard(snapshot.plan)],
        plans: [{ ...h.vector(snapshot.plan), entries: snapshot.plan.entries.filter(entry => entry.taskId !== id) }], moves: [], activations: [] });
      detail = await h.ipc("get_task", { id });
    }
    if (!detail.task.archivedAt) await h.lifecycle(id, "archive");
  }
}
async function withQuietSession(h, work) {
  await h.session.call("Fetch.disable");
  try { return await work(); }
  finally { await h.session.call("Fetch.enable", { patterns: [{ urlPattern: "http://*" }, { urlPattern: "https://*" }] }).catch(() => {}); }
}
// Fixture setup and cleanup use out-of-band IPC, which moves the dataset behind the page. Starting each scenario from a freshly
// loaded UI keeps it on the current generation, as a user who just opened the app would be.
async function freshUi(h) {
  await h.reloadUi();
  await h.session.evaluate(INVOKE_LOG);
}
async function recordJourney(group, name, run) {
  const record = group[name] = {};
  const started = performance.now();
  await run(record);
  record.durationMs = round(performance.now() - started);
  console.log(`${name}: passed in ${record.durationMs} ms`);
}
async function waitForSettings(h, predicate, label) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const settings = (await h.ipc("get_day_plan", { date: h.today })).settings;
    if (predicate(settings)) return settings;
    await h.delay(100);
  }
  throw new Error(`Planning settings never reached ${label}`);
}

async function openPlannerByKeyboard(h, record, date) {
  const { session } = h;
  await h.view("Today");
  await h.waitFor(todayReadyRows, 60000);
  await settleUi(h);
  await focusHeading(h);
  record.tabsToPlanDay = await tabTo(h, activeButton("Plan day"), { label: "Plan day" });
  await press(h, "Enter");
  await h.waitFor("document.querySelector('.planner')?.getAttribute('aria-busy')==='false' && !!document.querySelector('#plan-budget')", 60000);
  record.focusAfterOpening = await session.evaluate(describeActive);
  assert.ok(["H1", "H2"].includes(record.focusAfterOpening.tag), `Opening the planner must leave focus on its heading (${JSON.stringify(record.focusAfterOpening)})`);
  record.tabsToPlannedDate = await tabTo(h, activeId("plan-date"), { label: "the planned date field" });
  await typeInFocused(h, date);
  await press(h, "Enter");
  await h.waitFor(`document.querySelector('.planner h2')?.textContent.includes(${quote(date)}) && document.querySelector('.planner')?.getAttribute('aria-busy')==='false' && !!document.querySelector('#plan-budget')`, 60000);
}

async function plannerKeyboardJourney(h, record) {
  const { session } = h;
  const date = h.shifted(h.today, 60);
  const token = uniqueToken("KBP");
  const created = [];
  for (const letter of ["A", "B", "C"]) created.push(await createTask(h, `${token} ${letter}`));
  const ids = created.map(task => task.id);
  try {
    const original = (await h.ipc("get_day_plan", { date })).plan;
    assert.equal(original.entries.length, 0, "The keyboard journey date must start without reservations");
    await openPlannerByKeyboard(h, record, date);

    record.tabsToPicker = await tabTo(h, activeId("picker-search"), { label: "the picker search" });
    await typeInFocused(h, token);
    await press(h, "Enter");
    await h.waitFor(`document.querySelectorAll('[aria-label="Plan task picker"] .task-row').length === 3`, 30000);
    for (let count = 1; count <= 3; count++) {
      await tabTo(h, activeButton("Add to plan"), { label: "Add to plan" });
      await press(h, "Enter");
      await h.waitFor(`document.querySelectorAll('.plan-entries > li').length === ${count}`, 30000);
    }
    assert.match(await session.evaluate("document.querySelector('.planner > [role=status]')?.textContent ?? ''"), /^Added “.+” to the draft plan at position 3\. Not saved\.$/);

    const order = await session.evaluate(`Array.from(document.querySelectorAll('.plan-entries > li button[id^="plan-up-"]')).map(button => button.id.slice(${"plan-up-".length}))`);
    assert.deepEqual([...order].sort(), [...ids].sort());
    const mover = order[2];
    record.tabsToMoveUp = await tabTo(h, activeId(`plan-up-${mover}`), { label: "Move up" });
    await press(h, "Space");
    await h.waitFor(`/^Moved .+ to position 2 of 3\\. Not saved\\.$/.test(document.querySelector('.planner > [role=status]')?.textContent ?? '')`, 10000);
    await h.waitFor(activeId(`plan-up-${mover}`), 10000);
    await press(h, "Space");
    await h.waitFor(`/^Moved .+ to position 1 of 3\\. Not saved\\.$/.test(document.querySelector('.planner > [role=status]')?.textContent ?? '')`, 10000);
    await h.waitFor(activeId(`plan-down-${mover}`), 10000);
    record.focusAfterMovingToTop = await session.evaluate(describeActive);
    record.shiftTabsToFocusPick = await tabTo(h, activeExpression(`e.type === 'checkbox' && !!e.closest('li')?.querySelector('#plan-down-${mover}')`), { shift: true, label: "the Focus pick checkbox" });
    await press(h, "Space");
    assert.equal(await session.evaluate("document.activeElement.checked"), true);
    assert.match(await session.evaluate("document.querySelector('.planner .draft-state')?.textContent ?? ''"), /Not saved/);

    const expected = [mover, ...order.filter(id => id !== mover)];
    await press(h, "s", CTRL);
    await h.waitFor(`${plannerSettled} && ${plannerStatus("Plan saved for")}`, 60000);
    const saved = (await h.ipc("get_day_plan", { date })).plan;
    assert.deepEqual(saved.entries.map(entry => entry.taskId), expected);
    assert.deepEqual(saved.entries.map(entry => entry.focus), [true, false, false]);
    assert.equal(saved.revision, (original.revision ?? 0) + 1);
    record.saved = { revision: saved.revision, focusPicks: 1, entries: saved.entries.length };

    // A dirty planner asks before discarding, traps focus in the modal dialog and returns it afterwards.
    await focusHeading(h);
    await tabTo(h, activeId("plan-budget"), { label: "the capacity field" });
    await typeInFocused(h, "317");
    await press(h, "Escape");
    await h.waitFor("!!document.querySelector('dialog[open]')", 10000);
    const dialog = record.discardDialog = { title: await session.evaluate("document.querySelector('dialog[open] h2')?.textContent"), initialFocus: await session.evaluate(describeActive) };
    assert.equal(dialog.title, "Discard unsaved plan?");
    assert.deepEqual([dialog.initialFocus.text, dialog.initialFocus.inDialog], ["Cancel", true], "The safe Cancel control must receive focus");
    const cycle = [];
    for (let index = 0; index < 4; index++) { await press(h, "Tab"); cycle.push(await session.evaluate(describeActive)); }
    dialog.tabCycle = cycle.map(item => item.text || item.tag);
    assert.ok(cycle.every(item => item.inDialog || item.tag === "BODY"), `Focus must stay inside the modal dialog: ${JSON.stringify(cycle)}`);
    await press(h, "Escape");
    await h.waitFor("!document.querySelector('dialog[open]')", 10000);
    await h.waitFor(activeId("plan-budget"), 10000);
    assert.equal(await session.evaluate("document.querySelector('#plan-budget').value"), "317");
    assert.match(await session.evaluate("document.querySelector('.planner .draft-state')?.textContent ?? ''"), /Not saved/);
    await press(h, "Escape");
    await h.waitFor("!!document.querySelector('dialog[open]')", 10000);
    await tabTo(h, activeDialogButton("Discard plan draft"), { label: "Discard plan draft" });
    await press(h, "Enter");
    await h.waitFor("!document.querySelector('.planner')", 30000);
    assert.deepEqual((await h.ipc("get_day_plan", { date })).plan, saved, "Discarding the draft must leave the saved plan untouched");
    record.dialogsAndFocusReturn = true;

    // Concurrent change: a dirty draft is never overwritten silently; the reviewed draft is reapplied explicitly.
    const conflict = record.conflictRecovery = {};
    await openPlannerByKeyboard(h, conflict, date);
    const first = expected[0];
    await tabTo(h, activeId(`plan-down-${first}`), { label: "Move down" });
    await press(h, "Space");
    await h.waitFor("/Not saved/.test(document.querySelector('.planner .draft-state')?.textContent ?? '')", 10000);
    const draftOrder = [expected[1], expected[0], expected[2]];
    const concurrent = await h.ipc("get_day_plan", { date });
    await h.ipc("save_day_plan", { ...h.context(concurrent), expectedGeneration: concurrent.generation, guards: [h.guard(concurrent.plan)],
      plans: [{ ...h.vector(concurrent.plan), budgetMinutes: 205 }], moves: [], activations: [] });
    await session.evaluate("window.__m3Invocations = []; window.dispatchEvent(new Event('focus'))");
    await h.waitFor(`!!document.querySelector('section[aria-label="Plan conflict"]')`, 30000);
    conflict.saveDisabledWhileConflicted = await session.evaluate(`!!(${buttonText(".planner", "Save plan")})?.disabled`);
    assert.equal(conflict.saveDisabledWhileConflicted, true);
    await press(h, "s", CTRL);
    await h.delay(500);
    assert.equal((await invocations(h, "save_day_plan")).length, 0, "Ctrl+S must not overwrite while the conflict is unresolved");
    conflict.focusAfterCtrlS = await session.evaluate(describeActive);
    assert.equal(conflict.focusAfterCtrlS.id, "plan-conflict-heading", "Ctrl+S while conflicted must land on the conflict comparison");
    conflict.tabsToCompare = await tabTo(h, activeButton("Compare latest plans and task eligibility"), { label: "the comparison button" });
    await press(h, "Enter");
    await h.waitFor(plannerStatus("Fresh comparison loaded"), 60000);
    conflict.tabsToReapply = await tabTo(h, activeButton("Review and reapply draft"), { label: "Review and reapply draft" });
    await press(h, "Enter");
    await h.waitFor("!!document.querySelector('dialog[open]')", 10000);
    conflict.dialogFocus = await session.evaluate(describeActive);
    assert.deepEqual([conflict.dialogFocus.text, conflict.dialogFocus.inDialog], ["Cancel", true]);
    await tabTo(h, activeDialogButton("Use reviewed current plan versions"), { label: "the reapply confirmation" });
    await press(h, "Enter");
    await h.waitFor(plannerStatus("Reviewed current versions accepted"), 30000);
    await session.evaluate("window.__m3Invocations = []");
    await press(h, "s", CTRL);
    await h.waitFor(`${plannerSettled} && ${plannerStatus("Plan saved for")}`, 60000);
    const resolved = (await h.ipc("get_day_plan", { date })).plan;
    assert.deepEqual(resolved.entries.map(entry => entry.taskId), draftOrder);
    assert.equal(resolved.budgetMinutes, saved.budgetMinutes, "The reviewed draft's budget is applied only by the explicit save");
    assert.equal(resolved.revision, concurrent.plan.revision + 2, "One concurrent revision plus the explicit reviewed save");
    conflict.explicitSaves = (await invocations(h, "save_day_plan")).length;
    assert.equal(conflict.explicitSaves, 1);
    conflict.resolvedRevision = resolved.revision;
    await press(h, "Escape");
    await h.waitFor("!document.querySelector('.planner')", 30000);
  } finally {
    await retire(h, ids);
  }
}

async function settingsKeyboardJourney(h, record) {
  const { session } = h;
  await h.view("Planning settings");
  await h.waitFor("document.querySelector('#settings-wip') && !document.querySelector('#settings-wip').disabled", 30000);
  const before = (await h.ipc("get_day_plan", { date: h.today })).settings;
  await focusHeading(h);
  record.tabsToWipLimit = await tabTo(h, activeId("settings-wip"), { label: "the WIP limit" });
  await typeInFocused(h, "100");
  record.tabsToStaleThreshold = await tabTo(h, activeId("settings-stale"), { label: "the stale threshold" });
  await press(h, "s", CTRL);
  await h.waitFor(activeId("settings-wip"), 10000);
  record.invalidField = await session.evaluate(`({ invalid: document.querySelector('#settings-wip').getAttribute('aria-invalid'),
    described: document.querySelector('#settings-wip').getAttribute('aria-describedby'),
    message: document.querySelector('#settings-error')?.textContent ?? '', role: document.querySelector('#settings-error')?.getAttribute('role') })`);
  assert.deepEqual([record.invalidField.invalid, record.invalidField.described, record.invalidField.role], ["true", "settings-error", "alert"]);
  assert.match(record.invalidField.message, /^Enter focus 1–99, optional WIP 1–99/);
  assert.equal((await h.ipc("get_day_plan", { date: h.today })).settings.revision, before.revision, "An invalid draft must not be saved");
  const wip = before.wipLimit === 5 ? 6 : 5;
  await typeInFocused(h, String(wip));
  await press(h, "s", CTRL);
  const changed = await waitForSettings(h, settings => settings.revision === before.revision + 1, "the saved revision");
  assert.equal(changed.wipLimit, wip);
  await h.waitFor(`!document.querySelector('section[aria-label="Planning settings"] fieldset').disabled && ${status("[role=status]", "Planning settings saved on this device.")}`, 30000);
  record.tabsToWipLimitAfterSave = await tabTo(h, activeId("settings-wip"), { label: "the WIP limit after saving" });
  await typeInFocused(h, before.wipLimit === null ? "" : String(before.wipLimit));
  await press(h, "s", CTRL);
  const restored = await waitForSettings(h, settings => settings.revision === before.revision + 2, "the restored revision");
  assert.equal(restored.wipLimit, before.wipLimit);
  await h.waitFor(`!document.querySelector('section[aria-label="Planning settings"] fieldset').disabled`, 30000);
  await press(h, "Escape");
  await h.waitFor("!document.querySelector('section[aria-label=\"Planning settings\"]')", 30000);
  assert.equal(await session.evaluate("!!document.querySelector('dialog[open]')"), false, "A clean settings form closes without a prompt");
  record.cleanEscapeClosesWithoutDialog = true;
}

async function reviewKeyboardJourney(h, record) {
  const { session } = h;
  await ensureWeeklyReview(h, 1);
  await h.waitFor(`${reviewIdle} && !!document.querySelector('${reviewScope} ul.task-list > li.task-row h4')`, 60000);
  await settleUi(h);
  await focusHeading(h);
  const keep = activeExpression("e.tagName === 'BUTTON' && e.textContent.trim() === 'Keep / acknowledge' && !!e.closest('li.task-row')");
  record.tabsToFirstKeep = await tabTo(h, keep, { label: "the first Keep button" });
  const heading = await session.evaluate("document.activeElement.closest('li.task-row').querySelector('h4').id");
  const taskId = heading.replace(/^review-item-task-/, "");
  const before = (await h.ipc("get_task", { id: taskId })).task;
  await press(h, "Enter");
  await h.waitFor(`!document.getElementById(${quote(heading)}) && ${reviewIdle}`, 60000);
  await h.waitFor(activeExpression("/^review-item-/.test(e.id)"), 10000);
  record.focusAfterKeep = await session.evaluate(describeActive);
  record.announcement = await session.evaluate(`document.querySelector('${reviewScope} > [role=status]')?.textContent ?? ''`);
  assert.match(record.announcement, /^Reviewed “.+”\. \d+ remaining in this step\.$/);
  const after = (await h.ipc("get_task", { id: taskId })).task;
  assert.notEqual(after.lastReviewedAt, null);
  assert.equal(after.lastProgressAt, before.lastProgressAt, "Keep must not count as progress");
}

async function keyboardPhase(h) {
  const { evidence } = h;
  evidence.keyboard = { method: "Trusted CDP key events (Tab, Shift+Tab, Enter, Space, Escape, Ctrl+S and text insertion); after a screen is entered no pointer input is used, and every control is reached by walking the real Tab order.", journeys: {} };
  await withQuietSession(h, async () => {
    await h.session.evaluate(INVOKE_LOG);
    if (want("keyboardPlanner")) {
      await freshUi(h);
      await recordJourney(evidence.keyboard.journeys, "plannerDateFieldPickerReorderFocusPicksDialogsAndConflictRecovery", record => plannerKeyboardJourney(h, record));
      evidence.checks.nativeKeyboardPlannerDateFieldReorderFocusPicksDialogsAndConflictRecovery = true;
    }
    if (want("keyboardSettings")) {
      await freshUi(h);
      await recordJourney(evidence.keyboard.journeys, "settingsInvalidFieldFocusAndSave", record => settingsKeyboardJourney(h, record));
      evidence.checks.nativeKeyboardSettingsValidationFocusAndSave = true;
    }
    if (want("keyboardReview")) {
      await freshUi(h);
      await recordJourney(evidence.keyboard.journeys, "reviewKeepFocusMovesAndAnnounces", record => reviewKeyboardJourney(h, record));
      evidence.checks.nativeKeyboardReviewKeepMovesFocusAndAnnounces = true;
    }
  });
}
// Daily review (T13) and every weekly-review action (T14) through the real UI.
const kindScope = kind => `[aria-label="${kind} review"]`;
const kindIdle = kind => `document.querySelector('${kindScope(kind)}')?.getAttribute('aria-busy')==='false'`;
const candidateRow = (entity, id) => `document.getElementById(${quote(`review-item-${entity}-${id}`)})?.closest('li')`;
const candidateAction = (entity, id, label) => `Array.from((${candidateRow(entity, id)})?.querySelectorAll('button') ?? []).find(button => button.textContent.trim() === ${quote(label)})`;
const candidateReasons = (entity, id) => `Array.from((${candidateRow(entity, id)})?.querySelectorAll(':scope > ul:first-of-type > li') ?? []).map(item => item.textContent.trim())`;
const reviewBlockedWhilePending = kind => `(() => { const buttons = Array.from(document.querySelectorAll('${kindScope(kind)} .review-steps button, ${kindScope(kind)} .review-finish button, ${kindScope(kind)} ul.task-list button')); return buttons.length > 4 && buttons.every(button => button.disabled); })()`;
async function openReview(h, kind) {
  await h.view(kind === "weekly" ? "Weekly review" : "Daily review");
  await h.waitFor(reviewSettled(kind), 60000);
}
async function startFreshReview(h, kind) {
  await openReview(h, kind);
  if (await h.session.evaluate("!!document.querySelector('.review-steps')")) {
    await h.click("Start fresh");
    await h.click("Start fresh review");
  } else await h.click(`Start ${kind} review`);
  await h.waitFor(`${kindIdle(kind)} && !!document.querySelector('.review-steps')`, 60000);
  await settleUi(h);
}
async function goToReviewStep(h, kind, step) {
  await h.trustedClick(`.review-steps button:nth-child(${step + 1})`);
  await h.waitFor(`document.querySelectorAll('.review-steps button')[${step}]?.getAttribute('aria-current')==='step' && ${kindIdle(kind)}`, 60000);
}
async function searchReviewStep(h, kind, text) {
  await h.fill("#review-search", text);
  await h.click("Search review");
  await h.waitFor(`${kindIdle(kind)} && document.querySelectorAll('${kindScope(kind)} ul.task-list > li.task-row').length === 1`, 60000);
}
const openRun = async (h, kind) => (await h.ipc("get_day_plan", { date: h.today })).reviewRuns.find(run => run.kind === kind && run.state === "open");
async function finishReviewWithRemaining(h, kind, step) {
  await goToReviewStep(h, kind, step);
  const label = await h.session.evaluate(`document.querySelector('${kindScope(kind)} .review-finish button.primary').textContent.trim()`);
  const match = label.match(/^Finish with (\d+) items left to review$/);
  assert.ok(match, `The finish button must state the unfinished count (${label})`);
  const remaining = Number(match[1]);
  const run = await openRun(h, kind);
  const page = await h.ipc("get_review", { runId: run.id, step, query: "", cursor: null });
  assert.equal(page.remainingEntities, remaining, "The button count must be the distinct count the native layer reports");
  await h.click(label);
  await h.waitFor("!!document.querySelector('dialog[open]')", 10000);
  const dialog = await h.session.evaluate("({ title: document.querySelector('dialog[open] h2').textContent, body: document.querySelector('dialog[open] p').textContent })");
  assert.equal(dialog.title, `Finish with ${remaining} items left to review?`);
  assert.match(dialog.body, /distinct count.*No skipped task is changed or acknowledged\./);
  await h.click("Finish with remaining items");
  await h.waitFor(status(`${kindScope(kind)} [role=status]`, `Review finished with ${remaining} distinct items still left. Earlier acknowledged changes remain saved; skipped work was not changed.`), 60000);
  const finished = (await h.ipc("get_day_plan", { date: h.today })).reviewRuns.find(candidate => candidate.id === run.id);
  assert.equal(finished.state, "finished");
  return { remainingEntities: remaining, dialogTitle: dialog.title };
}

function dailyKeepCase(h, id, token) {
  return {
    name: "dailyReviewKeep", command: "apply_review_action", surface: "Daily review, Keep on a synthetic carryover (step navigation and Finish must stay blocked while it saves)",
    async prepare() {
      await openReview(h, "daily");
      await goToReviewStep(h, "daily", 0);
      await searchReviewStep(h, "daily", token);
    },
    saveButton: candidateAction("task", id, "Keep / acknowledge"),
    pendingExtra: reviewBlockedWhilePending("daily"),
    draftRetained: () => `!!(${candidateRow("task", id)})`,
    async persisted() {
      const run = await openRun(h, "daily");
      const page = await h.ipc("get_review", { runId: run.id, step: 0, query: token, cursor: null });
      return { runRevision: page.run.revision, remaining: page.counts.remaining };
    },
    success: () => `!(${candidateRow("task", id)}) && ${kindIdle("daily")} && ${status("[role=status]", "Reviewed")}`,
    committed: (before, after) => after.runRevision === before.runRevision + 1 && after.remaining === before.remaining - 1,
    async cleanup() {},
  };
}

async function dailyPhase(h) {
  const { evidence, session } = h;
  const record = evidence.daily = { steps: {} };
  const token = uniqueToken("DRV");
  const yesterday = h.shifted(h.today, -1);
  const databasePath = join(h.root, "data", "cue.sqlite3");
  evidence.lock ??= { busyTimeoutMs: 3000, maxFrameGapMs: MAX_FRAME_GAP_MS, cases: {} };
  await withQuietSession(h, async () => {
    await freshUi(h);
    const carryover = await createTask(h, `${token} carryover`);
    const overdue = await createTask(h, `${token} overdue`, { dueOn: yesterday });
    await planOn(h, yesterday, [carryover.id]);
    const ids = [carryover.id, overdue.id];
    try {
      const todayBefore = (await h.ipc("get_day_plan", { date: h.today })).plan;
      const carryoverBefore = (await h.ipc("get_task", { id: carryover.id })).task;
      const overdueBefore = (await h.ipc("get_task", { id: overdue.id })).task;
      await startFreshReview(h, "daily");

      await searchReviewStep(h, "daily", token);
      record.steps.carryovers = { reasons: await session.evaluate(candidateReasons("task", carryover.id)) };
      assert.ok(record.steps.carryovers.reasons.some(reason => reason.startsWith("Unfinished on an earlier plan")), JSON.stringify(record.steps.carryovers));
      await goToReviewStep(h, "daily", 1);
      await searchReviewStep(h, "daily", token);
      record.steps.attention = { reasons: await session.evaluate(candidateReasons("task", overdue.id)) };
      assert.ok(record.steps.attention.reasons.some(reason => reason.startsWith("Overdue deadline")), JSON.stringify(record.steps.attention));
      assert.deepEqual((await h.ipc("get_day_plan", { date: h.today })).plan, todayBefore, "Showing carryovers and overdue work must not select anything for today");
      assert.equal((await h.ipc("get_task", { id: overdue.id })).task.plannedOn, null);
      record.steps.nothingSelectedAutomatically = true;

      await goToReviewStep(h, "daily", 2);
      await h.click("Open normal planner");
      await h.waitFor("document.querySelector('.planner')?.getAttribute('aria-busy')==='false' && !!document.querySelector('#plan-budget')", 120000);
      await h.fill("#plan-budget", "333");
      assert.match(await session.evaluate("document.querySelector('.planner .draft-state')?.textContent ?? ''"), /Not saved/);
      await h.click("Cancel plan");
      await h.click("Discard plan draft");
      await h.waitFor(`!document.querySelector('.planner') && ${kindIdle("daily")} && !!document.querySelector('.review-steps')`, 60000);
      assert.deepEqual((await h.ipc("get_day_plan", { date: h.today })).plan, todayBefore, "Cancelling a planner draft must change nothing");
      record.steps.draftChangeThenCancel = true;

      record.finish = await finishReviewWithRemaining(h, "daily", 3);
      assert.deepEqual((await h.ipc("get_task", { id: carryover.id })).task, carryoverBefore, "Skipped work must not be changed");
      assert.deepEqual((await h.ipc("get_task", { id: overdue.id })).task, overdueBefore, "Skipped work must not be changed");
      assert.deepEqual((await h.ipc("get_day_plan", { date: h.today })).plan, todayBefore);
      evidence.checks.nativeDailyReviewNoAutoSelectionDraftCancelAndExplicitUnfinishedCount = true;

      await startFreshReview(h, "daily");
      await faultedWrite(h, dailyKeepCase(h, carryover.id, token), lockFault(databasePath));
      evidence.checks.nativeDailyReviewKeepBlocksStepsAndFinishWhilePendingThenRetriesOnce = true;
    } finally {
      await retire(h, ids);
    }
  });
}

// One review action through the real UI: find the isolated candidate, press the control, confirm if asked, wait for it to leave the step.
async function weeklyAction(h, { kind = "weekly", step, entity = "task", id, search, label, confirm = null }) {
  await goToReviewStep(h, kind, step);
  await searchReviewStep(h, kind, search);
  await h.waitFor(`!!(${candidateRow(entity, id)})`, 30000);
  const reasons = await h.session.evaluate(candidateReasons(entity, id));
  await h.clickExpression(candidateAction(entity, id, label));
  if (confirm) await h.click(confirm);
  await h.waitFor(`!(${candidateRow(entity, id)}) && ${kindIdle(kind)} && !/Saving changes/.test(document.querySelector('.save-status')?.textContent ?? '')`, 120000);
  await settleUi(h);
  return { step, label, reasons };
}

async function weeklyPhase(h) {
  const { evidence } = h;
  const record = evidence.weekly = { actions: {} };
  const token = uniqueToken("WRV");
  const today = h.today;
  const made = {};
  await withQuietSession(h, async () => {
    await freshUi(h);
    for (const [key, changes] of [
      ["keep", {}], ["clarify", {}], ["deferSomeday", {}], ["archive", {}], ["complete", {}], ["progress", {}], ["planDeliberately", {}], ["removeFromPlan", {}],
      ["resolveWaiting", { workMode: "waiting", waitingReason: "Synthetic blocker" }],
      ["followUp", { workMode: "waiting", waitingReason: "Synthetic follow-up", followUpOn: h.shifted(today, 3) }],
      ["deferWaitingPlanned", { workMode: "waiting", waitingReason: "Synthetic planned blocker" }],
      ["activate", { workMode: "someday" }],
    ]) made[key] = await createTask(h, `${token} ${key}`, changes);
    const projectId = randomUUID();
    const projectName = `${token} project`;
    await h.ipc("save_project", { ...h.context(await h.ipc("get_day_plan", { date: today })), id: projectId, name: projectName, expectedRevision: null });
    await planOn(h, today, [made.removeFromPlan.id, made.deferWaitingPlanned.id]);
    const task = async key => (await h.ipc("get_task", { id: made[key].id })).task;
    const before = {};
    for (const key of Object.keys(made)) before[key] = await task(key);
    const act = async (name, spec) => {
      const started = performance.now();
      record.actions[name] = { ...await weeklyAction(h, spec), elapsedMs: 0 };
      record.actions[name].elapsedMs = round(performance.now() - started);
      console.log(`weekly ${name}: ${record.actions[name].elapsedMs} ms`);
    };
    try {
      await startFreshReview(h, "weekly");

      await act("keep", { step: 0, id: made.keep.id, search: `${token} keep`, label: "Keep / acknowledge" });
      let now = await task("keep");
      assert.notEqual(now.lastReviewedAt, null);
      assert.equal(now.lastProgressAt, before.keep.lastProgressAt, "Keep is not progress");

      await goToReviewStep(h, "weekly", 0);
      await searchReviewStep(h, "weekly", `${token} clarify`);
      await h.clickExpression(candidateAction("task", made.clarify.id, "Clarify"));
      await h.waitFor("!!document.querySelector('#edit-estimate') && !document.querySelector('.editor fieldset')?.disabled", 60000);
      await h.fill("#edit-estimate", "25");
      await h.click("Save changes");
      await h.waitFor(`!document.querySelector('.editor') && ${kindIdle("weekly")} && !!document.querySelector('.review-steps')`, 60000);
      await settleUi(h);
      now = await task("clarify");
      assert.equal(now.estimateMinutes, 25);
      assert.notEqual(now.lastReviewedAt, null, "Clarify acknowledges the candidate in the same save");
      record.actions.clarify = { step: 0, label: "Clarify", editedEstimate: 25 };

      await act("deferToSomeday", { step: 0, id: made.deferSomeday.id, search: `${token} deferSomeday`, label: "Defer to Someday", confirm: "Defer to Someday" });
      now = await task("deferSomeday");
      assert.deepEqual([now.workMode, now.status, now.plannedOn], ["someday", "todo", null]);

      await act("archive", { step: 0, id: made.archive.id, search: `${token} archive`, label: "Archive" });
      assert.notEqual((await task("archive")).archivedAt, null);

      await act("complete", { step: 0, id: made.complete.id, search: `${token} complete`, label: "Complete" });
      now = await task("complete");
      assert.deepEqual([now.status, now.completedAt === null], ["done", false]);

      await act("markProgress", { step: 0, id: made.progress.id, search: `${token} progress`, label: "Mark progress" });
      now = await task("progress");
      assert.ok(now.lastProgressAt > before.progress.lastProgressAt, "Mark progress must record progress");

      await act("removeFromPlan", { step: 0, id: made.removeFromPlan.id, search: `${token} removeFromPlan`, label: "Remove from plan" });
      now = await task("removeFromPlan");
      assert.equal(now.plannedOn, null);
      assert.equal(now.workMode, "active");

      await goToReviewStep(h, "weekly", 0);
      await searchReviewStep(h, "weekly", `${token} planDeliberately`);
      await h.clickExpression(candidateAction("task", made.planDeliberately.id, "Plan deliberately"));
      await h.waitFor("document.querySelector('.planner')?.getAttribute('aria-busy')==='false' && !!document.querySelector('#plan-budget')", 120000);
      await h.waitFor(plannerStatus(`Added “${made.planDeliberately.title}” to the draft plan`), 60000);
      await h.click("Save plan");
      await h.waitFor(`!document.querySelector('.planner') && ${kindIdle("weekly")} && ${status(`${kindScope("weekly")} [role=status]`, "Plan saved and review candidate acknowledged.")}`, 120000);
      await settleUi(h);
      now = await task("planDeliberately");
      assert.equal(now.plannedOn, today);
      record.actions.planDeliberately = { step: 0, label: "Plan deliberately", plannedOn: now.plannedOn };

      await act("resolveWaiting", { step: 2, id: made.resolveWaiting.id, search: `${token} resolveWaiting`, label: "Resolve waiting", confirm: "Resolve waiting" });
      now = await task("resolveWaiting");
      assert.deepEqual([now.workMode, now.waitingReason, now.followUpOn], ["active", null, null]);

      await goToReviewStep(h, "weekly", 2);
      await searchReviewStep(h, "weekly", `${token} followUp`);
      const nextFollowUp = h.shifted(today, 9);
      await h.fill(`#follow-${made.followUp.id}`, nextFollowUp);
      await h.clickExpression(candidateAction("task", made.followUp.id, "Save follow-up and acknowledge"));
      await h.waitFor(`!(${candidateRow("task", made.followUp.id)}) && ${kindIdle("weekly")} && !/Saving changes/.test(document.querySelector('.save-status')?.textContent ?? '')`, 60000);
      await settleUi(h);
      now = await task("followUp");
      assert.deepEqual([now.workMode, now.followUpOn], ["waiting", nextFollowUp]);
      record.actions.deferFollowUp = { step: 2, label: "Save follow-up and acknowledge", followUpOn: nextFollowUp };

      await act("deferWaitingAndUnplan", { step: 2, id: made.deferWaitingPlanned.id, search: `${token} deferWaitingPlanned`, label: "Defer to Someday", confirm: "Defer to Someday" });
      now = await task("deferWaitingPlanned");
      assert.deepEqual([now.workMode, now.plannedOn, now.waitingReason, now.followUpOn], ["someday", null, null, null]);

      await act("reviewProject", { step: 3, entity: "project", id: projectId, search: projectName, label: "Keep / acknowledge" });

      await act("activate", { step: 4, id: made.activate.id, search: `${token} activate`, label: "Activate (without planning)" });
      now = await task("activate");
      assert.deepEqual([now.workMode, now.plannedOn], ["active", null]);
      evidence.checks.nativeWeeklyReviewEveryActionThroughTheUi = true;

      // Pause, restart the application and resume: only acknowledged progress and saved task changes remain.
      const run = await openRun(h, "weekly");
      const pageBefore = await h.ipc("get_review", { runId: run.id, step: run.step, query: "", cursor: null });
      assert.ok(pageBefore.acknowledgedEntities >= 11, `Acknowledged entities: ${pageBefore.acknowledgedEntities}`);
      await h.click("Continue later");
      await h.waitFor(todayReadyRows, 60000);
      await h.restart();
      await h.session.call("Fetch.disable");
      await openReview(h, "weekly");
      const resumed = await openRun(h, "weekly");
      assert.equal(resumed.id, run.id);
      assert.equal(resumed.step, run.step);
      const pageAfter = await h.ipc("get_review", { runId: resumed.id, step: resumed.step, query: "", cursor: null });
      assert.equal(pageAfter.acknowledgedEntities, pageBefore.acknowledgedEntities);
      assert.ok((await h.session.evaluate(`document.querySelector('${kindScope("weekly")}').textContent`)).includes(`${pageAfter.acknowledgedEntities} distinct entities have an acknowledged action in this run.`));
      record.resume = { runId: run.id, step: resumed.step, acknowledgedEntities: pageAfter.acknowledgedEntities, afterApplicationRestart: true };
      for (const key of ["keep", "clarify", "deferSomeday", "complete", "progress", "removeFromPlan", "planDeliberately", "resolveWaiting", "followUp", "deferWaitingPlanned", "activate"]) {
        assert.notDeepEqual(await task(key), before[key], `${key} must stay changed after the restart`);
      }
      record.finish = await finishReviewWithRemaining(h, "weekly", 5);
      evidence.checks.nativeWeeklyReviewPauseRestartResumeAndExplicitFinish = true;
    } finally {
      await retire(h, Object.values(made).map(item => item.id));
    }
  });
}
// v1 Replace through the UI (T25).
const V1_REPLACE_WARNING = "This v1 backup has no planning, Waiting or Someday metadata. Replace clears all plans, resets settings to 3/3/7, converts tasks to active and clears local review checkpoints.";
// Chooses a backup file through the real Windows dialog, switches to Replace, proves the exact-word gate and applies it.
async function replaceThroughUi(h, file, { currentTasks, backupTasks, expectV1Warning }) {
  const { session } = h;
  await h.view("Backup & restore");
  await h.waitFor("Array.from(document.querySelectorAll('button')).some(button => button.textContent.trim() === 'Choose backup' && !button.disabled)", 60000);
  await h.click("Choose backup");
  await h.dialogFile(file);
  await h.waitFor("!!document.querySelector('.import-preview') && !document.querySelector('#import-mode').disabled", 180000);
  await h.select("#import-mode", "replace");
  await h.waitFor("!document.querySelector('#import-mode').disabled && !!document.querySelector('#replace-confirmation')", 180000);
  const warnings = await session.evaluate("Array.from(document.querySelectorAll('.import-preview .notice.warning')).map(element => element.textContent.replace(/\\s+/g, ' ').trim())");
  assert.ok(warnings.some(text => text.startsWith(`Replace ${currentTasks} current tasks with ${backupTasks} backup tasks.`)), JSON.stringify(warnings));
  if (expectV1Warning) assert.ok(warnings.includes(V1_REPLACE_WARNING), `The v1 reset warning must be shown before Apply: ${JSON.stringify(warnings)}`);
  else assert.ok(!warnings.some(text => text.includes("This v1 backup")), "A v2 backup must not show the v1 warning");
  const apply = buttonText(".import-preview", "Create recovery copy and replace");
  const gate = {};
  for (const [typed, enabled] of [["", false], ["replace", false], ["REPLAC", false], ["REPLACE ", false], ["REPLACE", true]]) {
    await h.fill("#replace-confirmation", typed);
    gate[typed || "(empty)"] = await session.evaluate(`!(${apply}).disabled`);
    assert.equal(gate[typed || "(empty)"], enabled, `Apply must ${enabled ? "unlock only for" : "stay locked for"} "${typed}"`);
  }
  await session.evaluate(FRAMES);
  const point = await clickPoint(h, apply);
  const applied = await measureAction(h, dispatchClick(h, point),
    "!!document.querySelector('.backup-result')?.textContent.includes('Restore committed')",
    { pending: "/Creating a verified recovery copy/.test(document.querySelector('.save-status')?.textContent ?? '')", timeoutMs: 240000 });
  const frames = frameStats(await stopFrames(h), applied.startedAt, applied.observedAt);
  const result = await session.evaluate("document.querySelector('.backup-result').textContent");
  await settleUi(h);
  assert.ok(frames.maxGapMs === null || frames.maxGapMs <= MAX_FRAME_GAP_MS, `The window must keep painting while a restore is applied (${frames.maxGapMs} ms gap)`);
  const copyId = result.match(/Recovery copy: ([0-9a-f-]{36})\./)?.[1];
  assert.ok(copyId, result);
  return { warnings, exactWordGate: gate, applyMs: round(applied.conditionMs), applyPaintedMs: round(applied.elapsedMs),
    pendingObservedMs: round(applied.pendingObservedMs), pendingPaintedMs: round(applied.pendingPaintedMs), frames, result, recoveryCopyId: copyId };
}

async function replaceV1Phase(h) {
  const { evidence, session } = h;
  const record = evidence.replaceV1 = {};
  await withQuietSession(h, async () => {
    await session.call("Emulation.clearDeviceMetricsOverride");
    await freshUi(h);
    if ((await h.ipc("get_day_plan", { date: h.today })).reviewRuns.length === 0) {
      // Replace must visibly clear a local review checkpoint, so leave one open when the profile has none.
      await startFreshReview(h, "daily");
      await h.click("Continue later");
      await h.waitFor(todayReadyRows, 60000);
    }
    const before = await h.exportFull("before-v1-replace.cue.json");
    const fixturePath = join(h.output, "before-v1-replace.cue.json");
    const snapshotBefore = await h.ipc("get_day_plan", { date: h.today });
    record.before = { tasks: before.data.tasks.length, plans: before.data.dayPlans.length, settings: before.data.planningSettings, reviewRuns: snapshotBefore.reviewRuns.length };
    assert.ok(record.before.plans > 0 && snapshotBefore.reviewRuns.length > 0, "The reset only means something when plans and review checkpoints exist");

    const planned = new Set(before.data.dayPlans.flatMap(plan => plan.entries.map(entry => entry.taskId)));
    const live = task => !task.archivedAt && !task.trashedAt && task.status !== "done";
    const plannedActive = before.data.tasks.find(task => live(task) && task.workMode === "active" && planned.has(task.id) && task.estimateMinutes !== null);
    const sample = [
      before.data.tasks.find(task => live(task) && task.workMode === "waiting" && task.waitingReason),
      before.data.tasks.find(task => live(task) && task.workMode === "someday"),
      plannedActive,
      before.data.tasks.find(task => live(task) && task.workMode === "active" && task.status === "in_progress" && task.id !== plannedActive?.id),
    ];
    assert.ok(sample.every(Boolean), "The 10,000-task fixture must contain waiting, someday, planned and in-progress tasks");
    const v1Keys = ["id", "captureOrder", "title", "notes", "status", "importance", "dueOn", "projectId", "tagIds",
      "subtasks", "createdAt", "updatedAt", "completedAt", "archivedAt", "trashedAt", "revision"];
    const v1 = { ...before, formatVersion: 1, source: { appVersion: "m2-compatibility-fixture", schemaVersion: 2 },
      data: { projects: before.data.projects, tags: before.data.tags, tasks: sample.map(task => Object.fromEntries(v1Keys.map(key => [key, task[key]]))) } };
    const v1Path = join(h.output, "v1-replace.cue.json");
    writeFileSync(v1Path, JSON.stringify(v1));

    record.v1Replace = await replaceThroughUi(h, v1Path, { currentTasks: before.data.tasks.length, backupTasks: sample.length, expectV1Warning: true });
    const snapshotAfter = await h.ipc("get_day_plan", { date: h.today });
    assert.notEqual(snapshotAfter.epoch, snapshotBefore.epoch, "Replace starts a new dataset epoch");
    assert.equal(snapshotAfter.reviewRuns.length, 0, "Replace clears local review checkpoints");
    assert.deepEqual([snapshotAfter.settings.focusTarget, snapshotAfter.settings.wipLimit, snapshotAfter.settings.staleAfterDays], [3, 3, 7]);
    const after = await h.exportFull("after-v1-replace.cue.json");
    assert.deepEqual(after.data.dayPlans, [], "Replace clears every plan");
    assert.equal(after.data.tasks.length, sample.length);
    for (const task of after.data.tasks) {
      assert.deepEqual([task.workMode, task.waitingReason, task.followUpOn, task.estimateMinutes, task.lastReviewedAt], ["active", null, null, null, null], `${task.id} must be converted to plain active work`);
    }
    const copy = (await h.ipc("list_recovery_copies")).copies.find(candidate => candidate.id === record.v1Replace.recoveryCopyId);
    assert.ok(copy && copy.outcome === "committed");
    const recoveryPath = resolve(copy.path);
    assert.ok(recoveryPath.startsWith(join(h.root, "backups")), "Recovery reads must stay inside the isolated app root");
    assert.deepEqual(JSON.parse(readFileSync(recoveryPath, "utf8")).data, before.data, "The recovery copy must hold the exact pre-replace graph");
    record.v1Replace.after = { tasks: after.data.tasks.length, plans: after.data.dayPlans.length, settings: after.data.planningSettings, reviewRuns: snapshotAfter.reviewRuns.length, recoveryCopyEqualsPriorGraph: true };
    evidence.checks.nativeV1ReplaceWarnsRequiresExactWordResetsPlansSettingsAndReviewsAndKeepsRecoveryCopy = true;

    record.fixtureRestore = await replaceThroughUi(h, fixturePath, { currentTasks: sample.length, backupTasks: before.data.tasks.length, expectV1Warning: false });
    const restored = await h.exportFull("after-fixture-restore.cue.json");
    assert.deepEqual(h.canonical(restored.data), h.canonical(before.data), "Restoring the exported 10,000-task graph must reproduce it exactly");
    evidence.checks.nativeReplaceRestoresThe10000TaskFixtureThroughTheUiWithoutPaintingStalls = true;
  });
}

const phases = { measure: measurePhase, lock: lockPhase, keyboard: keyboardPhase, daily: dailyPhase, weekly: weeklyPhase, "replace-v1": replaceV1Phase };
export async function runClosure(h, selected) {
  for (const phase of selected) {
    const started = performance.now();
    await phases[phase](h);
    h.evidence.timings[`phase_${phase.replace("-", "_")}Ms`] = round(performance.now() - started);
  }
}

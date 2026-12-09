import { useEffect, useRef, useState } from "react";
import { m2Api, statusLabel, validDate, type Ack, type Mutation, type Query, type TaskSummary } from "../lib/m2";
import { capacityText, emptyFilters, m3Api, type DraftPreview, type Overview, type PlanChange, type PlanningSnapshot, type PlanVector, type Section } from "../lib/m3";
import { messages, safeError } from "../lib/tasks";
import { PlanDifferences, PlanList, titlesOf } from "./PlanView";
import { Chip } from "./ui/Chip";
import { Select } from "./ui/Select";

export type M3Props = {
  frozen: boolean; generation: number; active?: boolean; onDirty: (dirty: boolean) => void;
  onEditDraft?: () => void;
  onMutation: (intent: Mutation, done: (ack: Ack) => void) => void;
  confirm: (title: string, body: string, action: string, commit: () => void) => void;
  onEdit: (id: string) => void;
};
const queryBase: Query = { view: "all", projectId: null, search: "", status: null, importance: null, filterProjectId: null, tagIds: [], due: "any", sort: "newest", cursor: null };
export function PlanningSummary({ snapshot }: { snapshot: PlanningSnapshot }) {
  const c = snapshot.capacity, w = snapshot.wip;
  return <section className="planning-summary card" aria-label="Whole-plan and global totals">
    <p className="summary-note">{c.entryCount} saved reservations across all plan sections; filters do not change these totals.</p>
    <div className="summary-capacity">
      {c.budgetMinutes !== null && <meter className="capacity-meter" min={0} max={Math.max(c.budgetMinutes, c.knownMinutes, 1)} low={c.budgetMinutes} high={Math.max(c.budgetMinutes, c.knownMinutes, 1)} optimum={0}
        value={c.knownMinutes} aria-label="Planned minutes against capacity" />}
      <p className={c.overMinutes || c.unknownCount ? "warning-text" : ""}>{capacityText(c)}</p>
    </div>
    <p className="summary-note">{c.completedMinutes} completed planned minutes (still included). {c.unavailableCount} archived/trashed reservations included.</p>
    <p className={c.focusCount > snapshot.settings.focusTarget ? "warning-text" : "summary-note"}>{c.focusCount} focus picks; target {snapshot.settings.focusTarget}. Additional picks are allowed.</p>
    <p className={w.overLimit ? "warning-text" : "summary-note"}>Global WIP: {w.count} started, including {w.waitingCount} waiting{w.limit === null ? "; warning off" : `; advisory limit ${w.limit}`}. Never a task limit.</p>
  </section>;
}
export function TaskFacts({ task, date, selectedDate }: { task: TaskSummary; date: string; selectedDate?: string }) {
  return <div className="task-meta">
    <p>{statusLabel[task.status]} · {task.workMode} · {task.estimateMinutes === null ? "Estimate unknown" : `${task.estimateMinutes} min`}
      {task.plannedOn && ` · Already planned ${task.plannedOn}`}
      {task.dueOn && ` · Deadline ${task.dueOn}${task.dueOn < date && task.status !== "done" && !task.archivedAt && !task.trashedAt ? " (overdue)" : selectedDate && selectedDate > date && task.dueOn <= selectedDate ? " (due by selected day)" : ""}`}</p>
    {task.workMode === "waiting" && <><p>{task.status === "done" || task.archivedAt || task.trashedAt ? "Historical blocker" : "Blocked"}: <bdi>{task.waitingReason}</bdi></p>
      <p>{task.status === "done" || task.archivedAt || task.trashedAt ? "Historical follow-up" : "Follow-up"}: {task.followUpOn ?? "No date"} (not a deadline or reminder)</p></>}
  </div>;
}
const labels: Record<Section, string> = { ready: "Ready", waiting: "Waiting", completed: "Completed", unavailable: "Unavailable reservations",
  carryovers: "Carryovers", deadlines: "Deadline attention", followups: "Due follow-ups" };
export function Today({ date, frozen, generation, onEdit, onPlan }: {
  date: string; frozen: boolean; generation: number; onEdit: (id: string) => void; onPlan: (date: string, taskId?: string | null) => void;
}) {
  const [section, setSection] = useState<Section>("ready");
  const [page, setPage] = useState<Overview | null>(null);
  const [query, setQuery] = useState("");
  const [composing, setComposing] = useState(false);
  const [submitted, setSubmitted] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeDate, setActiveDate] = useState(date);
  const serial = useRef(0);
  const current = useRef({ page, section, submitted, activeDate }); current.current = { page, section, submitted, activeDate };
  useEffect(() => { setActiveDate(date); }, [date]);
  const load = async (append = false, targetDate = current.current.activeDate) => {
    const token = ++serial.current; setBusy(true); setError(null);
    const prior = current.current.page;
    try {
      const next = await m3Api.overview(targetDate, current.current.section, current.current.submitted, emptyFilters, append ? prior?.nextCursor : null);
      if (token !== serial.current) return;
      if (next.localDate !== targetDate) {
        setActiveDate(next.localDate);
        void load(false, next.localDate);
        return;
      }
      if (append && prior && (next.epoch !== prior.epoch || next.generation !== prior.generation || next.localDate !== prior.localDate ||
        next.tasks.some(t => prior.tasks.some(p => p.id === t.id)))) { void load(false, targetDate); return; }
      setPage(append && prior ? { ...next, tasks: [...prior.tasks, ...next.tasks] } : next); setBusy(false);
    } catch (e) { if (token === serial.current) { setBusy(false); setError(messages[safeError(e, false).code]); } }
  };
  useEffect(() => { void load(false, activeDate); return () => { serial.current++; }; }, [activeDate, section, submitted, generation]);
  useEffect(() => {
    if (composing) return;
    const handle = window.setTimeout(() => setSubmitted(query), 150);
    return () => window.clearTimeout(handle);
  }, [query, composing]);
  useEffect(() => {
    const refresh = (timerOnly: boolean) => {
      if (frozen || document.visibilityState !== "visible") return;
      const now = new Date();
      const local = `${String(now.getFullYear()).padStart(4, "0")}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const dateChanged = !!current.current.page && local !== current.current.page.localDate;
      if (timerOnly && !dateChanged) return;
      if (!dateChanged && (current.current.page?.tasks.length ?? 0) > 100) return;
      void load(false, current.current.activeDate);
    };
    const onTimer = () => refresh(true);
    const onFocus = () => refresh(false);
    const timer = window.setInterval(onTimer, 60000); window.addEventListener("focus", onFocus); document.addEventListener("visibilitychange", onFocus);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", onFocus); document.removeEventListener("visibilitychange", onFocus); };
  }, [frozen, activeDate]);
  const active = page?.localDate ?? activeDate;
  return <section className="today" aria-label="Today plan" aria-busy={busy}>
    <div className="list-heading"><h2>Chosen for {active}</h2><button className="primary" disabled={frozen} onClick={() => onPlan(active)}>Plan day</button></div>
    {page && <PlanningSummary snapshot={page} />}
    {page && <p className="helper">Separate attention lists: {page.attention.carryovers} carryovers, {page.attention.deadlines} deadline items, {page.attention.followups} due follow-ups;
      {" "}{page.attention.distinctTasks} distinct tasks. Categories can overlap each other and chosen work.</p>}
    {!page && <p className="helper">{busy ? "Loading your plan..." : "Plan not available."}</p>}
    {page?.plan.entries.length === 0 && <p className="helper">Nothing chosen for today. Your Inbox and overdue work are still available.</p>}
    {error && <div role="alert" className="notice warning"><p>{error} {page ? "Showing earlier results." : ""}</p><button disabled={busy || frozen} onClick={() => void load()}>Retry plan read</button></div>}
    <div className="actions segmented" role="group" aria-label="Today sections">{(Object.keys(labels) as Section[]).map(s =>
      <button key={s} disabled={frozen} aria-pressed={section === s} onClick={() => setSection(s)}>{labels[s]}</button>)}</div>
    <p className="helper">Carryovers, deadlines and follow-ups are separate attention lists. None is automatically selected for Today.</p>
    <form className="inline-form" onSubmit={e => { e.preventDefault(); if (!composing) setSubmitted(query); }}>
      <label htmlFor="plan-search">Search title or notes in this section</label>
      <div className="inline-fields">
        <input id="plan-search" value={query} disabled={frozen} onChange={e => setQuery(e.target.value)}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
          onKeyDown={e => { if (e.key === "Enter" && (composing || e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }} />
        <button disabled={frozen}>Search section</button><button type="button" disabled={frozen} onClick={() => { setQuery(""); setSubmitted(""); }}>Clear search</button>
      </div>
    </form>
    <h3 className="section-title">{labels[section]}{page && page.section === section && ` (${page.total})`}</h3>
    {page && page.tasks.length === 0 && <p className="helper">{submitted ? `No matches in ${labels[section]}.` : `No items in ${labels[section]}.`}</p>}
    <ul className="task-list">{page?.tasks.map(t => <li className="task-row" key={t.id}>
      <button className="title-button" disabled={frozen || busy || !!error} onClick={() => onEdit(t.id)}><bdi>{t.title}</bdi></button>
      {page.plan.entries.find(e => e.taskId === t.id)?.focus && <Chip tone="accent" icon="focus">Focus pick</Chip>}
      {(t.archivedAt || t.trashedAt) && <p>{t.trashedAt ? "In Trash" : "Archived"} · reservation still counts; content is not active work.</p>}
      <TaskFacts task={t} date={active} />
      <div className="actions">
        {t.plannedOn && <button disabled={frozen} onClick={() => onPlan(t.plannedOn!)}>Inspect or remove from plan</button>}
        {!t.archivedAt && !t.trashedAt && t.status !== "done" && t.plannedOn !== active && (section === "carryovers" || section === "deadlines" || section === "followups") &&
          <button disabled={frozen} onClick={() => onPlan(active, t.id)}>{t.plannedOn ? "Move to today" : t.workMode === "someday" ? "Activate and plan for today" : "Choose for today"}</button>}
      </div>
    </li>)}</ul>
    {page?.nextCursor && <button disabled={frozen || busy || !!error} onClick={() => void load(true)}>Load more {labels[section].toLowerCase()}</button>}
  </section>;
}

export function Planner(p: M3Props & { date: string; initialTaskId?: string | null; onCancel: () => void; submitPlan?: (change: PlanChange, snapshot: PlanningSnapshot) => Promise<string | null> }) {
  const [date, setDate] = useState(p.date);
  const [dateInput, setDateInput] = useState(p.date);
  const [base, setBase] = useState<PlanningSnapshot | null>(null);
  const [draft, setDraft] = useState<PlanVector | null>(null);
  const [budget, setBudget] = useState("");
  const [sources, setSources] = useState<Record<string, PlanningSnapshot>>({});
  const [details, setDetails] = useState<Record<string, TaskSummary>>({});
  const [picker, setPicker] = useState<Awaited<ReturnType<typeof m2Api.query>> | null>(null);
  const [search, setSearch] = useState("");
  const [composing, setComposing] = useState(false);
  const [submitted, setSubmitted] = useState("");
  const [mode, setMode] = useState<"any" | "active" | "waiting" | "someday">("any");
  const [visible, setVisible] = useState(100);
  const [busy, setBusy] = useState(false);
  const [initialBusy, setInitialBusy] = useState(false);
  const [initialChoice, setInitialChoice] = useState<TaskSummary | null>(null);
  const initialStaged = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [latest, setLatest] = useState<PlanningSnapshot | null>(null);
  const [comparison, setComparison] = useState<{ target: PlanningSnapshot; sources: Record<string, PlanningSnapshot>; details: Record<string, TaskSummary>; missing: string[] } | null>(null);
  const [preview, setPreview] = useState<DraftPreview | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [nativeDate, setNativeDate] = useState("");
  const [dismissedDate, setDismissedDate] = useState("");
  const [validation, setValidation] = useState<{ field: "plan-date" | "plan-budget"; message: string } | null>(null);
  const [pickerError, setPickerError] = useState("");
  const [pickerNonce, setPickerNonce] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfter = useRef<{ kind: "move"; taskId: string; direction: "up" | "down" } | { kind: "remove"; index: number } | null>(null);
  const serial = useRef(0), pickerSerial = useRef(0);
  const budgetValue = budget === "" ? null : Number(budget);
  const validBudget = budget === "" || (/^\d+$/.test(budget) && Number.isInteger(budgetValue) && budgetValue! <= 1440);
  const dirty = !!base && !!draft && (budget !== (base.plan.budgetMinutes?.toString() ?? "") ||
    JSON.stringify(draft.entries) !== JSON.stringify(base.plan.entries));
  const ref = useRef({ base, draft, sources, details, budget, busy, frozen: p.frozen, dirty }); ref.current = { base, draft, sources, details, budget, busy: busy || initialBusy, frozen: p.frozen, dirty };
  const install = async (snap: PlanningSnapshot, preserve = false) => {
    // The four sections are independent reads of one generation, so request them together.
    const sections = await Promise.all((["ready", "waiting", "completed", "unavailable"] as const).map(async section => {
      const tasks: TaskSummary[] = [];
      let cursor: string | null = null;
      do {
        const page = await m3Api.overview(snap.plan.date, section, "", emptyFilters, cursor);
        if (page.epoch !== snap.epoch || page.generation !== snap.generation || page.localDate !== snap.localDate) throw { code: "STALE_QUERY", diagnosticId: crypto.randomUUID(), writeOutcome: "notApplicable" };
        tasks.push(...page.tasks); cursor = page.nextCursor;
      } while (cursor);
      return tasks;
    }));
    const loaded: Record<string, TaskSummary> = {};
    sections.flat().forEach(t => { loaded[t.id] = t; });
    if (preserve) {
      setDetails(old => ({ ...old, ...loaded })); setLatest(snap); return;
    }
    setBase(snap); setDraft({ date: snap.plan.date, budgetMinutes: snap.plan.budgetMinutes, entries: snap.plan.entries.map(e => ({ ...e })) });
    setBudget(snap.plan.budgetMinutes?.toString() ?? ""); setSources({}); setDetails(loaded); setLatest(null); setComparison(null); setNativeDate(snap.localDate); setVisible(100);
    p.onDirty(false);
  };
  const load = async () => {
    const token = ++serial.current; setBusy(true); setError(null);
    try { const snap = await m3Api.day(date); if (token !== serial.current) return; await install(snap); if (token === serial.current) setBusy(false); }
    catch (e) { if (token === serial.current) { setBusy(false); setError(messages[safeError(e, false).code]); } }
  };
  useEffect(() => { void load(); return () => { serial.current++; pickerSerial.current++; }; }, [date]);
  useEffect(() => { const active = document.activeElement; if (!active || active === document.body) heading.current?.focus(); }, []);
  useEffect(() => { p.onDirty(dirty); }, [dirty]);
  useEffect(() => { p.onEditDraft?.(); }, [draft, budget]);
  useEffect(() => {
    const target = focusAfter.current; focusAfter.current = null;
    if (!target || !draft) return;
    if (target.kind === "move") {
      const same = document.getElementById(`plan-${target.direction}-${target.taskId}`) as HTMLButtonElement | null;
      (same && !same.disabled ? same : document.getElementById(`plan-${target.direction === "up" ? "down" : "up"}-${target.taskId}`))?.focus();
      return;
    }
    const rows = document.querySelectorAll<HTMLElement>(".plan-entries > li");
    (rows[Math.min(target.index, rows.length - 1)]?.querySelector<HTMLElement>("button:not(:disabled), input:not(:disabled)") ?? document.getElementById("plan-chosen-heading"))?.focus();
  }, [draft?.entries]);
  useEffect(() => {
    if (composing) return;
    const timer = window.setTimeout(() => setSubmitted(search), 150); return () => window.clearTimeout(timer);
  }, [search, composing]);
  const loadPicker = async (append = false) => {
    const token = ++pickerSerial.current;
    try {
      const result = await m2Api.query({ ...queryBase, search: submitted, workModes: mode === "any" ? [] : [mode], cursor: append ? picker?.nextCursor ?? null : null });
      if (token !== pickerSerial.current) return;
      if (append && picker && (result.epoch !== picker.epoch || result.generation !== picker.generation || result.localDate !== picker.localDate)) { void loadPicker(); return; }
      setPicker(append && picker ? { ...result, tasks: [...picker.tasks, ...result.tasks] } : result); setPickerError("");
      setDetails(old => ({ ...Object.fromEntries(result.tasks.map(t => [t.id, t])), ...old }));
    } catch (e) { if (token === pickerSerial.current) setPickerError(messages[safeError(e, false).code]); }
  };
  useEffect(() => { if (base) void loadPicker(); return () => { pickerSerial.current++; }; }, [submitted, mode, base?.generation, p.generation, pickerNonce]);
  useEffect(() => {
    const check = async () => {
      const state = ref.current;
      if (!state.base || state.frozen || state.busy || document.visibilityState !== "visible") return;
      try {
        const fresh = await m3Api.day(state.base.plan.date); setNativeDate(fresh.localDate);
        if (fresh.generation !== state.base.generation || fresh.epoch !== state.base.epoch) {
          if (!ref.current.dirty) void load();
          else {
            setLatest(fresh);
            // The conflict panel sits above the draft and takes no focus, so the always-present live region announces it.
            setStatus("The plan changed while you were editing. Your draft is unchanged and Save is blocked until you compare the current plan.");
          }
        }
      } catch (e) { setError(messages[safeError(e, false).code]); }
    };
    void check();
    const timer = window.setInterval(() => void check(), 60000);
    window.addEventListener("focus", check); document.addEventListener("visibilitychange", check);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", check); document.removeEventListener("visibilitychange", check); };
  }, [p.generation, date, p.frozen]);
  const change = (): PlanChange | null => {
    const s = ref.current;
    if (!s.base || !s.draft) return null;
    const moves = s.draft.entries.flatMap(e => {
      const source = s.details[e.taskId]?.plannedOn;
      return source && source !== s.base!.plan.date ? [{ taskId: e.taskId, fromDate: source, toDate: s.base!.plan.date }] : [];
    });
    const sourceDates = [...new Set(moves.map(m => m.fromDate))];
    if (sourceDates.some(d => !s.sources[d])) return null;
    const plans = [{ ...s.draft, budgetMinutes: s.budget === "" ? null : Number(s.budget) },
      ...sourceDates.map(d => ({ date: d, budgetMinutes: s.sources[d].plan.budgetMinutes,
        entries: s.sources[d].plan.entries.filter(e => !moves.some(m => m.taskId === e.taskId)) }))];
    return { plans, guards: [{ date: s.base.plan.date, expectedRevision: s.base.plan.revision },
      ...sourceDates.map(d => ({ date: d, expectedRevision: s.sources[d].plan.revision }))], moves,
      activations: s.draft.entries.flatMap(e => s.details[e.taskId]?.workMode === "someday" ? [{ taskId: e.taskId, expectedTaskRevision: s.details[e.taskId].revision }] : []) };
  };
  useEffect(() => {
    let active = true;
    setPreview(null); setPreviewError("");
    if (!base || !draft || !validBudget || latest || p.frozen) return;
    const timer = window.setTimeout(() => {
      const request = change(); if (!request) return;
      void m3Api.preview(base.plan.date, base.epoch, base.generation, request).then(result => { if (active) setPreview(result); })
        .catch(e => { if (active) setPreviewError(messages[safeError(e, false).code]); });
    }, 150);
    return () => { active = false; window.clearTimeout(timer); };
  }, [base, draft, budget, sources, p.frozen, latest]);
  const save = () => {
    const s = ref.current;
    if (!s.base || !s.draft || s.frozen || s.busy) return;
    // Save stays blocked while a newer plan exists; the explicit keystroke lands on the comparison instead of failing silently.
    if (latest) { document.getElementById("plan-conflict-heading")?.focus(); return; }
    if (!validBudget) { setValidation({ field: "plan-budget", message: messages.CAPACITY_INVALID }); document.getElementById("plan-budget")?.focus(); return; }
    const c = change(); if (!c) { setError(messages.PLAN_SOURCE_REQUIRED); return; }
    const sourceDates = [...new Set(c.moves.map(m => m.fromDate))];
    const done = () => { setStatus(`Plan saved for ${s.base!.plan.date}${sourceDates.length ? `; source ${sourceDates.length === 1 ? "plan" : "plans"} ${sourceDates.join(", ")} updated atomically` : ""}.`); void load(); };
    if (p.submitPlan) { void p.submitPlan(c, s.base).then(failure => { if (failure) setError(failure); }, e => setError(messages[safeError(e, false).code])); return; }
    p.onMutation({ command: "save_day_plan", request: { context: { operationId: crypto.randomUUID(), requestEpoch: s.base.epoch }, expectedGeneration: s.base.generation, ...c } }, done);
  };
  const saveRef = useRef(save); saveRef.current = save;
  const cancel = () => {
    if (p.frozen || busy) return;
    if (dirty) p.confirm("Discard unsaved plan?", "The source and target plans remain unchanged.", "Discard plan draft", () => {
      if (base) {
        setDraft({ date: base.plan.date, budgetMinutes: base.plan.budgetMinutes, entries: base.plan.entries.map(e => ({ ...e })) });
        setBudget(base.plan.budgetMinutes?.toString() ?? "");
      }
      p.onDirty(false); p.onCancel();
    });
    else p.onCancel();
  };
  const cancelRef = useRef(cancel); cancelRef.current = cancel;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (p.active === false || e.isComposing || document.querySelector('dialog[open], [role="dialog"]')) return;
      if (e.ctrlKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === "s") { e.preventDefault(); saveRef.current(); }
      if (e.key === "Escape") { e.preventDefault(); cancelRef.current(); }
    };
    document.addEventListener("keydown", key); return () => document.removeEventListener("keydown", key);
  }, [p.active]);
  const add = async (task: TaskSummary) => {
    if (!base || !draft || busy || p.frozen || draft.entries.some(e => e.taskId === task.id)) return;
    if ((task.status === "done" || task.archivedAt || task.trashedAt) && !base.plan.entries.some(e => e.taskId === task.id)) {
      setError(messages.PLAN_TASK_UNAVAILABLE); return;
    }
    setError(null);
    const commit = async () => {
      setBusy(true);
      try {
        let focus = base.plan.entries.find(e => e.taskId === task.id)?.focus ?? false;
        if (task.plannedOn && task.plannedOn !== base.plan.date) {
          const source = await m3Api.day(task.plannedOn);
          if (source.epoch !== base.epoch || source.generation !== base.generation) { setLatest(source); throw { code: "PLAN_CONFLICT", diagnosticId: crypto.randomUUID(), writeOutcome: "notApplicable" }; }
          focus = source.plan.entries.find(e => e.taskId === task.id)?.focus ?? false;
          setSources(old => ({ ...old, [task.plannedOn!]: source }));
        }
        setDetails(old => ({ ...old, [task.id]: task }));
        setDraft(old => old && ({ ...old, entries: [...old.entries, { taskId: task.id, focus }] })); setBusy(false);
        setStatus(`Added “${task.title}” to the draft plan at position ${draft.entries.length + 1}. Not saved.`);
      } catch (e) { setBusy(false); setError(messages[safeError(e, false).code]); }
    };
    if (task.plannedOn && task.plannedOn !== base.plan.date || task.workMode === "someday") p.confirm("Review plan consequences",
      `${task.plannedOn ? `Move from ${task.plannedOn} to ${base.plan.date}. The source and target only change together when you Save plan. ` : ""}${task.workMode === "someday" ? "Activate this Someday task and add it to the plan in that same save. " : ""}Deadline and follow-up stay unchanged.`,
      task.workMode === "someday" ? "Activate and add to draft" : "Move into draft", () => void commit());
    else void commit();
  };
  useEffect(() => {
    if (!p.initialTaskId || !base || initialStaged.current) return;
    let active = true;
    setInitialBusy(true);
    void m2Api.detail(p.initialTaskId).then(detail => {
      if (!active) return;
      if (detail.epoch !== base.epoch || detail.generation !== base.generation) {
        setError("The chosen task changed while the plan was opening. Compare the latest plan before adding it.");
        void m3Api.day(base.plan.date).then(fresh => { if (active) setLatest(fresh); })
          .catch(e => { if (active) setError(messages[safeError(e, false).code]); });
        return;
      }
      const { notes: _, subtasks, ...fields } = detail.task;
      setInitialChoice({ ...fields, subtaskCount: subtasks.length, completedSubtaskCount: subtasks.filter(s => s.completed).length });
    }).catch(e => { if (active) setError(messages[safeError(e, false).code]); })
      .finally(() => { if (active) setInitialBusy(false); });
    return () => { active = false; };
  }, [p.initialTaskId, base?.epoch, base?.generation]);
  useEffect(() => {
    if (!initialChoice || !base || busy || initialBusy || p.frozen || initialStaged.current) return;
    initialStaged.current = true;
    if (!draft?.entries.some(e => e.taskId === initialChoice.id)) void add(initialChoice);
    setInitialChoice(null);
  }, [initialChoice, base, busy, initialBusy, p.frozen]);
  const reconcile = async () => {
    if (!base || !draft) return;
    setBusy(true); setError(null);
    try {
      const fresh = await m3Api.day(date);
      const newSources: Record<string, PlanningSnapshot> = {};
      const ids = [...new Set([...draft.entries.map(e => e.taskId), ...base.plan.entries.map(e => e.taskId)])];
      const newDetails: Record<string, TaskSummary> = {};
      const missing: string[] = [];
      for (const section of ["ready", "waiting", "completed", "unavailable"] as const) {
        let cursor: string | null = null;
        do {
          const page = await m3Api.overview(fresh.plan.date, section, "", emptyFilters, cursor);
          if (page.epoch !== fresh.epoch || page.generation !== fresh.generation || page.localDate !== fresh.localDate) throw { code: "STALE_QUERY", diagnosticId: crypto.randomUUID(), writeOutcome: "notApplicable" };
          page.tasks.forEach(t => { newDetails[t.id] = t; }); cursor = page.nextCursor;
        } while (cursor);
      }
      for (const id of ids) {
        if (newDetails[id]) continue;
        let d;
        try { d = await m2Api.detail(id); }
        catch (e) { if (safeError(e, false).code === "TASK_NOT_FOUND") { missing.push(id); continue; } throw e; }
        if (d.epoch !== fresh.epoch || d.generation !== fresh.generation) throw { code: "STALE_QUERY", diagnosticId: crypto.randomUUID(), writeOutcome: "notApplicable" };
        const { notes: _, subtasks, ...fields } = d.task;
        newDetails[id] = { ...fields, subtaskCount: subtasks.length, completedSubtaskCount: subtasks.filter(s => s.completed).length };
        if (d.task.plannedOn && d.task.plannedOn !== date && !newSources[d.task.plannedOn]) {
          const source = await m3Api.day(d.task.plannedOn);
          if (source.generation !== fresh.generation || source.epoch !== fresh.epoch) throw { code: "STALE_QUERY", diagnosticId: crypto.randomUUID(), writeOutcome: "notApplicable" };
          newSources[source.plan.date] = source;
        }
      }
      setLatest(fresh); setComparison({ target: fresh, sources: newSources, details: newDetails, missing }); setBusy(false);
      setStatus("Fresh comparison loaded. Inspect every affected source and target before accepting these versions; nothing has been written.");
    } catch (e) { setBusy(false); setError(messages[safeError(e, false).code]); }
  };
  const disabled = p.frozen || busy || initialBusy;
  const pendingChange = draft ? change() : null;
  const titles = titlesOf({ ...details, ...(comparison?.details ?? {}) });
  const proposedTarget = (v: PlanVector) => ({ ...v, budgetMinutes: validBudget ? budgetValue : v.budgetMinutes });
  return <section className="planner" aria-label="Plan day editor" aria-busy={busy}>
    <h2 ref={heading} tabIndex={-1}>Plan day — {date}</h2>
    {p.submitPlan && <p>This Save also acknowledges the selected review item. Include that item in the plan or explicitly remove its existing reservation; no unrelated task is silently acknowledged.</p>}
    <form onSubmit={e => { e.preventDefault(); if (!validDate(dateInput)) { setValidation({ field: "plan-date", message: messages.DATE_INVALID }); document.getElementById("plan-date")?.focus(); return; }
      setValidation(null);
      const go = () => { setDate(dateInput); setStatus(""); };
      if (dirty) p.confirm("Discard this unsaved plan?", "Changing the date does not move tasks. Only saved plans persist.", "Discard and change date", go); else go();
    }}><label htmlFor="plan-date">Planned date (not a deadline)</label>
      <div className="field-line"><input id="plan-date" value={dateInput} disabled={disabled}
        aria-invalid={validation?.field === "plan-date"} aria-describedby={validation?.field === "plan-date" ? "plan-date-error" : undefined}
        onChange={e => { setDateInput(e.target.value); setValidation(old => old?.field === "plan-date" ? null : old); }} />
        <button disabled={disabled}>Review date</button></div>
      {validation?.field === "plan-date" && <p id="plan-date-error" role="alert" className="field-error">{validation.message}</p>}</form>
    {dateInput !== date && <p className="notice warning">Date navigation has not been applied. This draft and Save still belong to {date}. Choose Review date to switch deliberately.</p>}
    {nativeDate && base && nativeDate !== base.localDate && dismissedDate !== nativeDate && <div className="notice warning">
      The day changed. {dirty ? `Your unsaved plan is still for ${base.plan.date}.` : `You are viewing the plan for ${base.plan.date}.`}
      <button disabled={disabled} onClick={() => setDismissedDate(nativeDate)}>Keep editing {base.plan.date}</button>
      <button disabled={disabled} onClick={() => {
        const go = () => { setDate(nativeDate); setDateInput(nativeDate); };
        if (dirty) p.confirm("Review the new day?", "Discard any unsaved plan choices before changing the date.", "Review new day", go);
        else go();
      }}>Review {nativeDate}</button>
    </div>}
    {base && base.plan.date < (nativeDate || base.localDate) && <p>Past plan — changes edit recorded intentions, not a time log.</p>}
    {base && <PlanningSummary snapshot={base} />}
    {error && <div className="notice warning" role="alert"><p>{error} Your choices are still here.</p><button disabled={disabled} onClick={() => dirty ? void reconcile() : void load()}>Review fresh plan</button></div>}
    {latest && <section className="notice warning" aria-label="Plan conflict"><h3 id="plan-conflict-heading" tabIndex={-1}>The plan changed while you were editing.</h3>
      <p>Compare the current target and source plans, task eligibility, and your draft. There is no force overwrite.</p>
      <details open><summary>Current saved plan</summary><PlanList plan={latest.plan} titles={titles} />
        {draft && <PlanDifferences from={latest.plan} to={proposedTarget(draft)} titles={titles} label="Your draft would change the current saved plan by" />}</details>
      <details><summary>Your draft and reviewed sources</summary>{draft && <PlanList plan={proposedTarget(draft)} titles={titles} />}
        {Object.values(sources).map(s => <PlanList key={s.plan.date} plan={s.plan} titles={titles} />)}</details>
      <button disabled={disabled} onClick={() => void reconcile()}>Compare latest plans and task eligibility</button>
      {comparison && <><details open><summary>Current source plans and task eligibility</summary>
          {Object.values(comparison.sources).map(s => <PlanList key={s.plan.date} plan={s.plan} titles={titles} />)}
          <h4>Your chosen tasks now</h4>
          <ul>{draft?.entries.map(e => {
            const t = comparison.details[e.taskId];
            return <li key={e.taskId}>{t ? <><bdi>{t.title}</bdi><TaskFacts task={t} date={nativeDate || comparison.target.localDate} selectedDate={date} /></> :
              <>No longer available: <bdi>{details[e.taskId]?.title ?? "unknown task"}</bdi></>}</li>;
          })}</ul></details>
        {comparison.missing.some(id => draft?.entries.some(e => e.taskId === id)) && <p>Remove the no-longer-available tasks from this draft before reapplying. No missing record is silently dropped.</p>}
        <button disabled={disabled || comparison.missing.some(id => draft?.entries.some(e => e.taskId === id))}
          onClick={() => p.confirm("Reapply reviewed draft?", "You have reviewed the current target, every source and task eligibility. Save remains explicit, with these exact versions.", "Use reviewed current plan versions", () => {
            setBase(comparison.target); setSources(comparison.sources); setDetails(old => ({ ...old, ...comparison.details })); setLatest(null); setComparison(null);
            setStatus("Reviewed current versions accepted. Inspect your retained draft, then Save plan explicitly.");
          })}>Review and reapply draft</button></>}
      <button disabled={disabled} onClick={() => p.confirm("Discard unsaved plan?", "Saved tasks and plans are unchanged.", "Discard and reload", () => void load())}>Discard and reload</button>
    </section>}
    {!base && <p>{busy ? "Loading your plan..." : "No plan loaded."}</p>}
    {draft && <form onSubmit={e => { e.preventDefault(); save(); }}>
      <p className="draft-state">{dirty ? "● Not saved" : "Saved plan loaded. An explicit no-change save is allowed."}</p>
      <label htmlFor="plan-budget">Full-day capacity in minutes (optional; zero is valid)</label>
      <input id="plan-budget" inputMode="numeric" value={budget} disabled={disabled} aria-invalid={!validBudget}
        aria-describedby={validation?.field === "plan-budget" ? "plan-budget-error" : undefined}
        onChange={e => { setBudget(e.target.value); setValidation(old => old?.field === "plan-budget" ? null : old); }} />
      {validation?.field === "plan-budget" && <p id="plan-budget-error" role="alert" className="field-error">{validation.message}</p>}
      <p>Completed, waiting, archived and trashed reservations still count. Unknown effort is not zero. Saved totals above are not an assertion that an unsaved draft fits.</p>
      <section aria-label="Native draft preview" className={previewError ? "draft-preview notice warning" : "draft-preview"}>
        {preview ? <><p>Draft: {capacityText(preview.capacity)}</p>
          <p>{preview.capacity.focusCount} live open focus picks; target {preview.settings.focusTarget}. {preview.capacity.focusCount > preview.settings.focusTarget ? "Above target; Save is still allowed." : ""}</p>
          <p>{preview.capacity.completedMinutes} completed minutes and {preview.capacity.unavailableCount} unavailable reservations are included.</p></> :
          <p>{previewError ? `Draft preview unavailable: ${previewError} Choices are retained; Save revalidates the entire graph.` : "Waiting for native draft validation..."}</p>}
      </section>
      <h3 id="plan-chosen-heading" tabIndex={-1}>Chosen work — complete ordered vector ({draft.entries.length})</h3>
      <ol className="plan-entries">{draft.entries.slice(0, visible).map((entry, index) => {
        const task = details[entry.taskId];
        const title = task?.title ?? "task";
        const move = (offset: number) => {
          const entries = [...draft.entries]; [entries[index], entries[index + offset]] = [entries[index + offset], entries[index]];
          focusAfter.current = { kind: "move", taskId: entry.taskId, direction: offset < 0 ? "up" : "down" };
          setStatus(`Moved “${title}” to position ${index + offset + 1} of ${entries.length}. Not saved.`);
          if (index + offset >= visible) setVisible(index + offset + 1);
          setDraft({ ...draft, entries });
        };
        const remove = () => {
          focusAfter.current = { kind: "remove", index };
          setStatus(`Removed “${title}” from the draft plan; ${draft.entries.length - 1} chosen. Not saved.`);
          setDraft({ ...draft, entries: draft.entries.filter(e => e.taskId !== entry.taskId) });
        };
        return <li key={entry.taskId}>
          <strong><bdi>{task?.title ?? entry.taskId}</bdi></strong>
          {task && <><TaskFacts task={task} date={nativeDate || base!.localDate} selectedDate={date} />
            {task.workMode === "someday" && <p>Will activate on Save plan.</p>}
            {task.plannedOn && task.plannedOn !== date && <p>Move from {task.plannedOn} to {date}. Both dates save atomically.</p>}
            {(task.archivedAt || task.trashedAt) && <p>Unavailable reservation. Removing its link does not delete the task.</p>}</>}
          {(() => {
            const cannotFocus = !entry.focus && !!task && (task.status === "done" || !!task.archivedAt || !!task.trashedAt);
            return <><label><input type="checkbox" checked={entry.focus} disabled={disabled || cannotFocus} onChange={e => setDraft({ ...draft, entries: draft.entries.map(v => v.taskId === entry.taskId ? { ...v, focus: e.target.checked } : v) })} />Focus pick</label>
              {cannotFocus && <p className="helper">Completed and unavailable reservations can be unfocused, reordered, or removed, not newly focused.</p>}</>;
          })()}
          <div className="actions">
            <button id={`plan-up-${entry.taskId}`} type="button" disabled={disabled || index === 0} aria-label={`Move up: ${title}, position ${index + 1}`} onClick={() => move(-1)}>Move up</button>
            <button id={`plan-down-${entry.taskId}`} type="button" disabled={disabled || index === draft.entries.length - 1} aria-label={`Move down: ${title}, position ${index + 1}`} onClick={() => move(1)}>Move down</button>
            <button type="button" disabled={disabled} aria-label={`Remove from plan: ${title}`} onClick={remove}>Remove from plan</button>
            <button type="button" disabled={disabled} aria-label={`Edit task / estimate: ${title}`} onClick={() => p.onEdit(entry.taskId)}>Edit task / estimate</button>
          </div>
        </li>;
      })}</ol>
      {visible < draft.entries.length && <button type="button" disabled={disabled} onClick={() => setVisible(v => v + 100)}>Show next {Math.min(100, draft.entries.length - visible)} chosen tasks</button>}
      <p>All {draft.entries.length} entries, including hidden rows, are included in Save. Picker filters never change the chosen order.</p>
      {Object.values(sources).filter(s => pendingChange?.moves.some(m => m.fromDate === s.plan.date)).map(source => {
        const proposed = pendingChange?.plans.find(p => p.date === source.plan.date);
        const capacity = preview?.capacities.find(c => c.date === source.plan.date)?.after ?? source.capacity;
        return <details key={source.plan.date}><summary>Reviewed source plan {source.plan.date} → target {date}</summary>
          <p>Before: {capacityText(source.capacity)}</p><p>{preview ? `After this atomic save: ${capacityText(capacity)}` : "Waiting for native source-plan preview."}</p>
          <h4>Original source plan</h4><PlanList plan={source.plan} titles={titles} />
          {proposed && <><h4>Proposed source plan</h4><PlanList plan={proposed} titles={titles} />
            <PlanDifferences from={source.plan} to={proposed} titles={titles} label="Changes to the source plan" /></>}
        </details>;
      })}
      <div className="actions"><button className="primary" disabled={disabled || !!latest} type="submit">Save plan</button>
        <button type="button" disabled={disabled} onClick={cancel}>{dirty ? "Cancel plan" : "Close planner"}</button></div>
    </form>}
    <p role="status">{status}</p>
    <section aria-label="Plan task picker"><h3>Choose work deliberately</h3>
      <p>Deadline and selected day are independent. “Due by selected day” is not “overdue”; overdue labels always use native today. Planning does not change a deadline or resolve Waiting.</p>
      <form className="inline-form" onSubmit={e => { e.preventDefault(); if (!composing) setSubmitted(search); }}><label htmlFor="picker-search">Search title or notes to choose work</label>
        <div className="inline-fields"><input id="picker-search" value={search} disabled={disabled} onChange={e => setSearch(e.target.value)}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
          onKeyDown={e => { if (e.key === "Enter" && (composing || e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }} /><button disabled={disabled}>Search picker</button></div></form>
      <label htmlFor="picker-mode">Picker work mode</label><Select id="picker-mode" value={mode} disabled={disabled} onChange={e => setMode(e.target.value as typeof mode)}>
        <option value="any">All work modes</option><option value="active">Active</option><option value="waiting">Waiting</option><option value="someday">Someday</option></Select>
      <div className="actions"><button disabled={disabled} onClick={() => { setSearch(""); setSubmitted(""); setMode("any"); }}>Clear picker filters</button></div>
      <p className="helper">{picker?.total ?? "…"} matching tasks. Complete results are paged in blocks of 100.</p>
      {pickerError && <div className="notice warning" role="alert"><p>{pickerError} Your plan draft is unchanged.</p>
        <button disabled={disabled} onClick={() => setPickerNonce(n => n + 1)}>Retry picker</button></div>}
      <ul className="task-list">{picker?.tasks.map(t => {
        const chosen = !!draft?.entries.some(e => e.taskId === t.id);
        return <li className="task-row" key={t.id}><bdi>{t.title}</bdi><TaskFacts task={t} date={picker.localDate} selectedDate={date} />
          <button disabled={disabled || t.status === "done"} aria-disabled={chosen || undefined} onClick={() => { if (!chosen) void add(t); }}>
            {chosen ? "Already chosen" : t.status === "done" ? "Completed — cannot newly add" : t.workMode === "someday" ? "Activate and add to plan" :
              t.plannedOn && t.plannedOn === base?.plan.date ? "Add back to plan" : t.plannedOn ? `Move from ${t.plannedOn}` : "Add to plan"}
          </button></li>;
      })}</ul>
      {picker?.nextCursor && <button disabled={disabled} onClick={() => void loadPicker(true)}>Load more picker tasks</button>}
    </section>
  </section>;
}

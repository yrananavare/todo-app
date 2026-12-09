import { useEffect, useMemo, useRef, useState } from "react";
import { addDays, deadlineLabel, formatMinutes, plannedLabel, shortDate, uiLocale } from "../lib/dates";
import { editable, m2Api, statusLabel, validDate, type Ack, type Catalog, type Importance, type Mutation, type Query, type Sort, type TaskSummary } from "../lib/m2";
import { capacityText, emptyFilters, m3Api, type DraftPreview, type Filters, type Overview, type PlanChange, type PlanningSnapshot, type PlanVector, type Section } from "../lib/m3";
import { messages, safeError } from "../lib/tasks";
import { PlanDifferences, PlanList, titlesOf } from "./PlanView";
import { Chip, type Tone } from "./ui/Chip";
import { Icon } from "./ui/Icon";
import { Select } from "./ui/Select";

export type M3Props = {
  frozen: boolean; generation: number; active?: boolean; onDirty: (dirty: boolean) => void;
  onEditDraft?: () => void;
  onMutation: (intent: Mutation, done: (ack: Ack) => void) => void;
  confirm: (title: string, body: string, action: string, commit: () => void) => void;
  onEdit: (id: string) => void;
};
const queryBase: Query = { view: "all", projectId: null, search: "", status: null, importance: null, filterProjectId: null, tagIds: [], due: "any", sort: "newest", cursor: null };
const importanceTone: Record<Exclude<Importance, "none">, Tone> = { high: "danger", medium: "warning", low: "info" };
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
export function PlanningSummary({ snapshot, layout = "bar" }: { snapshot: PlanningSnapshot; layout?: "bar" | "rail" | "compact" }) {
  const c = snapshot.capacity, w = snapshot.wip;
  const remainingMinutes = Math.max(0, c.knownMinutes - c.completedMinutes);
  const compact = layout === "compact";
  return <section className={layout === "rail" ? "planning-summary card is-rail" : compact ? "planning-summary is-compact" : "planning-summary card"} aria-label="Whole-plan and global totals">
    {layout === "rail" && <div className="today-rail-kicker">Today's pace</div>}
    <div className="summary-capacity">
      {!compact && c.budgetMinutes !== null && <meter className="capacity-meter" min={0} max={Math.max(c.budgetMinutes, c.knownMinutes, 1)} low={c.budgetMinutes} high={Math.max(c.budgetMinutes, c.knownMinutes, 1)} optimum={0}
        value={c.knownMinutes} aria-label="Planned minutes against capacity" />}
      <div className="summary-headline">
        <p className={c.overMinutes || c.unknownCount ? "warning-text" : ""}>{capacityText(c)}</p>
        {!compact && c.completedMinutes > 0 && <div className="summary-progress">
          <Chip tone="success" icon="done">{formatMinutes(c.completedMinutes)} done</Chip>
          {remainingMinutes > 0 && <Chip icon="clock">{c.unknownCount ? "At least " : ""}{formatMinutes(remainingMinutes)} left</Chip>}
        </div>}
      </div>
    </div>
    <div className="summary-metrics">
      <p className={c.focusCount > snapshot.settings.focusTarget ? "warning-text" : "summary-note"}>{c.focusCount} focus picks; target {snapshot.settings.focusTarget}. Additional picks are allowed.</p>
      <p className={w.overLimit ? "warning-text" : "summary-note"}>Global WIP: {w.count} started, including {w.waitingCount} waiting{w.limit === null ? "; warning off" : `; advisory limit ${w.limit}`}. Never a task limit.</p>
    </div>
    <div className="summary-footnote">
      <p className="summary-note">{c.entryCount} saved reservations across all plan sections; filters do not change these totals.</p>
      <p className="summary-note">{c.completedMinutes} completed planned minutes (still included). {c.unavailableCount} archived/trashed reservations included.</p>
    </div>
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
const planSections: Section[] = ["ready", "waiting", "completed", "unavailable"];
const attentionSections: ("carryovers" | "deadlines" | "followups")[] = ["carryovers", "deadlines", "followups"];
const attentionActions: Record<"carryovers" | "deadlines" | "followups", string> = {
  carryovers: "Inspect carryovers", deadlines: "Inspect deadlines", followups: "Inspect due follow-ups",
};
export function Today({ date, frozen, generation, inShell = false, catalog = null, selectedId = null, onDateChange, onPlannedCount, onEdit, onPlan, onComplete, onStart, onProgress, onDailyReview }: {
  date: string; frozen: boolean; generation: number;
  inShell?: boolean;
  catalog?: Catalog | null; selectedId?: string | null;
  onDateChange?: (date: string) => void;
  onPlannedCount?: (count: number) => void;
  onEdit: (id: string) => void;
  onPlan: (date: string, taskId?: string | null) => void;
  onComplete?: (task: TaskSummary, epoch: string, neighbours: string[]) => void;
  onStart?: (task: TaskSummary, epoch: string) => void;
  onProgress?: (task: TaskSummary, epoch: string, generation: number) => void;
  onDailyReview?: () => void;
}) {
  const [section, setSection] = useState<Section>("ready");
  const [page, setPage] = useState<Overview | null>(null);
  const [query, setQuery] = useState("");
  const [composing, setComposing] = useState(false);
  const [submitted, setSubmitted] = useState("");
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeDate, setActiveDate] = useState(date);
  const serial = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const filterToggle = useRef<HTMLButtonElement>(null);
  const current = useRef({ page, section, submitted, filters, activeDate }); current.current = { page, section, submitted, filters, activeDate };
  useEffect(() => { setActiveDate(date); }, [date]);
  useEffect(() => { onDateChange?.(page?.localDate ?? activeDate); }, [page?.localDate, activeDate]);
  useEffect(() => { if (page) onPlannedCount?.(page.capacity.entryCount); }, [page?.capacity.entryCount]);
  useEffect(() => {
    const selected = listRef.current?.querySelector<HTMLElement>('.title-button[aria-current="true"]');
    if (selectedId && selected?.getClientRects().length) selected.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selectedId]);
  const load = async (append = false, targetDate = current.current.activeDate) => {
    const token = ++serial.current; setBusy(true); setError(null);
    const prior = current.current.page;
    try {
      const next = await m3Api.overview(targetDate, current.current.section, current.current.submitted, current.current.filters, append ? prior?.nextCursor : null);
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
  useEffect(() => { void load(false, activeDate); return () => { serial.current++; }; }, [activeDate, section, submitted, filters, generation]);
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
  const activeFilterCount = filters.statuses.length + filters.importances.length + filters.tagIds.length;
  const hasFilters = activeFilterCount > 0;
  const showQuickFilters = section !== "completed" && section !== "unavailable";
  const openDaily = page?.reviewRuns.some(r => r.kind === "daily" && r.state === "open") ?? false;
  const firstAttention = page ? attentionSections.find(s => page.attention[s] > 0) ?? null : null;
  const focusIds = useMemo(() => new Set(page?.plan.entries.filter(e => e.focus).map(e => e.taskId) ?? []), [page?.plan.entries]);
  const switchSection = (next: Section) => { setSection(next); setFilters(emptyFilters); setFiltersOpen(false); };
  const toggleInProgress = () => setFilters(f => ({ ...f, statuses: f.statuses.includes("in_progress") ? [] : ["in_progress"] }));
  const toggleHighPriority = () => setFilters(f => ({ ...f, importances: f.importances.includes("high") ? [] : ["high"] }));
  const toggleTag = (id: string) => setFilters(f => ({ ...f, tagIds: f.tagIds.includes(id) ? f.tagIds.filter(v => v !== id) : [...f.tagIds, id] }));
  const neighboursOf = (id: string) => {
    const rows = page?.tasks ?? [];
    const index = rows.findIndex(t => t.id === id);
    return [...rows.slice(index + 1), ...rows.slice(0, index).reverse()].map(t => t.id);
  };
  const renderRow = (t: TaskSummary) => {
    const done = t.status === "done";
    const unavailable = !!t.archivedAt || !!t.trashedAt;
    const historical = done || unavailable;
    const isFocus = focusIds.has(t.id);
    const selected = selectedId === t.id;
    const project = t.projectId ? catalog?.projects.find(g => g.id === t.projectId)?.name : undefined;
    const tags = catalog?.tags.filter(g => t.tagIds.includes(g.id)) ?? [];
    const due = t.dueOn ? deadlineLabel(t.dueOn, active, !historical, uiLocale) : null;
    const rowClass = ["task-row today-task-row", done ? "is-done" : "", selected ? "is-selected" : "",
      isFocus && !historical ? "is-focus" : "", t.status === "in_progress" && !historical ? "is-in-progress" : ""].filter(Boolean).join(" ");
    const rowDisabled = frozen || busy || !!error;
    const canChooseForToday = !historical && t.plannedOn !== active && (section === "carryovers" || section === "deadlines" || section === "followups");
    const canStart = section === "ready" && !historical && t.status === "todo" && !!onStart;
    const canMarkProgress = section === "ready" && !historical && t.status === "in_progress" && t.workMode !== "someday" && !!onProgress;
    const hasActions = canStart || canMarkProgress || canChooseForToday || !!t.plannedOn;
    return <li className={rowClass} key={t.id} data-task-id={t.id}>
      {!unavailable && onComplete && page && <button type="button" className="complete-control" disabled={rowDisabled}
        aria-label={`${done ? "Reopen" : "Complete"} ${t.title}`} onClick={() => onComplete(t, page.epoch, neighboursOf(t.id))}>
        <span className="check-circle"><Icon name="check" /></span><span className="sr-only">{done ? "Done" : "Complete"}</span>
      </button>}
      <div className="row-content">
        <button type="button" className="task-title title-button" disabled={rowDisabled} aria-current={selected ? "true" : undefined}
          onClick={() => onEdit(t.id)}><bdi>{t.title}</bdi></button>
        <div className="row-chips">
          {isFocus && !splitReady && <Chip tone="accent" icon="focus">Focus pick</Chip>}
          {t.status === "in_progress" && <Chip tone="info" icon="clock">{statusLabel[t.status]}</Chip>}
          {done && <Chip tone="success" icon="done">{statusLabel[t.status]}</Chip>}
          {t.estimateMinutes !== null
            ? <Chip icon="clock">{formatMinutes(t.estimateMinutes)}</Chip>
            : !historical && <Chip tone="warning" icon="clock">Estimate unknown</Chip>}
          {due && <Chip tone={due.tone} icon="calendar">{due.text}</Chip>}
          {t.importance !== "none" && <Chip tone={importanceTone[t.importance]} icon="flag">{capitalize(t.importance)}{" "}<span className="sr-only">importance</span></Chip>}
          {t.workMode !== "active" && <Chip icon={t.workMode === "waiting" ? "waiting" : "someday"}>{capitalize(t.workMode)}</Chip>}
          {t.plannedOn && (t.plannedOn !== active || section === "carryovers" || section === "deadlines" || section === "followups") &&
            <Chip tone="accent" icon="plan">{plannedLabel(t.plannedOn, active, uiLocale)}</Chip>}
          {project && <Chip icon="project"><bdi>{project}</bdi></Chip>}
          {tags.map(tag => <Chip key={tag.id} icon="tag"><bdi>{tag.name}</bdi></Chip>)}
          {t.subtaskCount > 0 && <Chip icon="checklist">{t.completedSubtaskCount}/{t.subtaskCount}{" "}<span className="sr-only">checklist items done</span></Chip>}
        </div>
        {unavailable && <p className="row-note">{t.trashedAt ? "In Trash" : "Archived"} · reservation still counts; content is not active work.</p>}
        {t.workMode === "waiting" && <>
          <p className="row-note">{historical ? "Historical blocker" : "Blocked"}: <bdi>{t.waitingReason}</bdi></p>
          <p className="row-note">{historical ? "Historical follow-up" : "Follow-up"}: {t.followUpOn ?? "No date"} (not a deadline or reminder)</p>
        </>}
      </div>
      {hasActions && <div className="today-row-trail">
        {canStart && page && <button type="button" className="compact" disabled={rowDisabled} aria-label={`Start ${t.title}`}
          onClick={() => onStart!(t, page.epoch)}>Start</button>}
        {canMarkProgress && page && <button type="button" className="compact" disabled={rowDisabled} aria-label={`Mark progress on ${t.title}`}
          onClick={() => onProgress!(t, page.epoch, page.generation)}>Mark progress</button>}
        {canChooseForToday && <button type="button" className="compact" disabled={frozen} onClick={() => onPlan(active, t.id)}>
          {t.plannedOn ? "Move to today" : t.workMode === "someday" ? "Activate and plan for today" : "Choose for today"}</button>}
        {t.plannedOn && <button type="button" className="icon subtle compact today-plan-link" disabled={frozen}
          aria-label="Inspect or remove from plan" title="Inspect or remove from plan" onClick={() => onPlan(t.plannedOn!)}>
          <Icon name="plan" /><span className="sr-only">Inspect or remove from plan</span>
        </button>}
      </div>}
    </li>;
  };
  const groupFocus = section === "ready" && !submitted && !hasFilters && !page?.nextCursor;
  const focusTasks = groupFocus && page ? page.tasks.filter(t => focusIds.has(t.id)) : [];
  const otherTasks = groupFocus && page ? page.tasks.filter(t => !focusIds.has(t.id)) : [];
  const splitReady = groupFocus && focusTasks.length > 0 && otherTasks.length > 0;
  return <section className="today" aria-label="Today plan" aria-busy={busy}>
    {inShell
      ? <h2 className="sr-only">Chosen for {active}</h2>
      : <div className="list-heading today-heading">
        <h2>Chosen for {active}</h2>
        <div className="today-header-actions">
          {onDailyReview && <button type="button" disabled={frozen} onClick={onDailyReview}><Icon name="review" />{openDaily ? "Resume daily review" : "Daily review"}</button>}
          <button className="primary" disabled={frozen} onClick={() => onPlan(active)}>Plan day</button>
        </div>
      </div>}
    <div className="today-layout">
      <div className="today-sections-shell" role="group" aria-label="Today sections">
        <div className="segmented today-plan-tabs">{planSections.map(s => {
          const unavailableCount = s === "unavailable" && page ? page.capacity.unavailableCount : null;
          const activeCount = page && page.section === s && !submitted && !hasFilters ? page.total : null;
          const badge = s === "unavailable" ? (unavailableCount && unavailableCount > 0 ? String(unavailableCount) : undefined)
            : activeCount !== null ? String(activeCount) : undefined;
          return <button key={s} type="button" disabled={frozen} aria-pressed={section === s}
            className={unavailableCount === 0 ? "is-quiet" : undefined}
            data-count={badge}
            onClick={() => switchSection(s)}>{labels[s]}</button>;
        })}</div>
        <aside className="today-rail">
          {page && <PlanningSummary snapshot={page} layout="rail" />}
          <div className={`card today-attention-card${page && page.attention.distinctTasks > 0 ? " has-items" : ""}`}>
            <div className="today-rail-head">
              <span className="today-rail-kicker">Needs attention</span>
              {page && <span className={`today-group-count${page.attention.distinctTasks > 0 ? " is-warning" : ""}`}>{page.attention.distinctTasks}</span>}
              <span className="today-rail-note">Separate; none auto-selected</span>
            </div>
            <div className="today-attention-list">{attentionSections.map(s => {
              const count = page ? page.attention[s] : null;
              return <button key={s} type="button" disabled={frozen} aria-pressed={section === s}
                className={count === 0 ? "today-attn-btn is-quiet" : count && count > 0 ? "today-attn-btn has-attention" : "today-attn-btn"}
                data-count={count !== null ? String(count) : undefined}
                onClick={() => switchSection(s)}>{labels[s]}</button>;
            })}</div>
          </div>
          <p className="today-rail-hint">Select any task to edit details here.</p>
        </aside>
      </div>
      <div className="today-search-bar">
        <form className="today-search-form" onSubmit={e => { e.preventDefault(); if (!composing) setSubmitted(query); }}>
          <label className="sr-only" htmlFor="plan-search">Search title or notes in this section</label>
          <div className={query ? "input-shell today-search-shell has-text" : "input-shell today-search-shell"}>
            <input id="plan-search" placeholder="Search section…" value={query} disabled={frozen} onChange={e => setQuery(e.target.value)}
              onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
              onKeyDown={e => { if (e.key === "Enter" && (composing || e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }} />
            <button type="button" className="icon subtle compact today-clear-btn" aria-label="Clear search" title="Clear search" disabled={frozen}
              onClick={() => { setQuery(""); setSubmitted(""); }}>
              <Icon name="close" /><span className="sr-only">Clear search</span>
            </button>
            <button type="submit" className="icon subtle compact today-search-btn" aria-label="Search section" title="Search section" disabled={frozen}>
              <Icon name="search" /><span className="sr-only">Search section</span>
            </button>
          </div>
          {showQuickFilters && <button ref={filterToggle} type="button" className="compact filters-toggle" disabled={frozen}
            aria-expanded={filtersOpen} aria-controls="today-filter-panel" onClick={() => setFiltersOpen(v => !v)}>
            <Icon name="filter" />Filters{activeFilterCount > 0 && <>{" "}<span className="count-badge">{activeFilterCount}</span></>}
          </button>}
        </form>
      </div>
      <div className="today-tasks-column">
        {!page && <p className="helper">{busy ? "Loading your plan..." : "Plan not available."}</p>}
        {page?.plan.entries.length === 0 && <div className="today-empty card">
          <Icon name="today" />
          <div className="today-empty-copy">
            <p>Nothing chosen for today. Your Inbox and overdue work are still available.</p>
            {page.attention.distinctTasks > 0 && <p className="helper">{page.attention.distinctTasks} distinct attention {page.attention.distinctTasks === 1 ? "item is" : "items are"} waiting to be triaged.</p>}
          </div>
          {firstAttention && section !== firstAttention && <button type="button" className="compact" disabled={frozen} onClick={() => switchSection(firstAttention)}>{attentionActions[firstAttention]}</button>}
        </div>}
        {error && <div role="alert" className="notice warning"><p>{error} {page ? "Showing earlier results." : ""}</p><button disabled={busy || frozen} onClick={() => void load()}>Retry plan read</button></div>}
        {showQuickFilters && <div className="today-filters" id="today-filter-panel" role="group" aria-label="Quick filters" hidden={!filtersOpen && !hasFilters}
          onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setFiltersOpen(false); filterToggle.current?.focus(); } }}>
          <button type="button" className="compact" disabled={frozen} aria-pressed={filters.statuses.includes("in_progress")} onClick={toggleInProgress}>In progress</button>
          <button type="button" className="compact" disabled={frozen} aria-pressed={filters.importances.includes("high")} onClick={toggleHighPriority}>High priority</button>
          {catalog?.tags.map(tag => <button key={tag.id} type="button" className="compact" disabled={frozen} aria-pressed={filters.tagIds.includes(tag.id)}
            onClick={() => toggleTag(tag.id)}><Icon name="tag" /><bdi>{tag.name}</bdi></button>)}
          {hasFilters && <button type="button" className="subtle compact" disabled={frozen} onClick={() => setFilters(emptyFilters)}>Clear filters</button>}
        </div>}
        <h3 className={splitReady ? "sr-only" : "section-title"}>{labels[section]}{page && page.section === section && ` (${page.total})`}</h3>
        {page && page.tasks.length === 0 && <p className="helper">{submitted || hasFilters ? `No matches in ${labels[section]}.` : `No items in ${labels[section]}.`}</p>}
        <div ref={listRef} className="today-lists">
          {splitReady ? <>
            <div className="today-subgroup">
              <h4 className="today-subgroup-title"><Icon name="focus" />Focus picks <span className="section-count">{focusTasks.length}</span></h4>
              <ul className="task-list today-task-list today-focus-list">{focusTasks.map(renderRow)}</ul>
            </div>
            <div className="today-subgroup">
              <h4 className="today-subgroup-title">Planned next <span className="section-count">{otherTasks.length}</span></h4>
              <ul className="task-list today-task-list">{otherTasks.map(renderRow)}</ul>
            </div>
          </> : (page && page.tasks.length > 0 && <ul className="task-list today-task-list">{page.tasks.map(renderRow)}</ul>)}
        </div>
        {page?.nextCursor && <button className="load-more" disabled={frozen || busy || !!error} onClick={() => void load(true)}>Load more {labels[section].toLowerCase()}</button>}
      </div>
    </div>
  </section>;
}

const budgetPresets = [
  { minutes: 120, label: "2h" },
  { minutes: 180, label: "3h" },
  { minutes: 240, label: "4h" },
  { minutes: 360, label: "6h" },
] as const;
const estimatePresets = [10, 15, 20, 30, 45, 60, 90] as const;

type PickerTab = "all" | "attention" | "inbox" | "waiting" | "someday";
type AttentionKind = "carryover" | "deadline" | "followup";

export function Planner(p: M3Props & { date: string; initialTaskId?: string | null; catalog?: Catalog | null; inShell?: boolean; onCancel: () => void; submitPlan?: (change: PlanChange, snapshot: PlanningSnapshot) => Promise<string | null> }) {
  const [date, setDate] = useState(p.date);
  const [dateInput, setDateInput] = useState(p.date);
  const [base, setBase] = useState<PlanningSnapshot | null>(null);
  const [draft, setDraft] = useState<PlanVector | null>(null);
  const [budget, setBudget] = useState("");
  const [sources, setSources] = useState<Record<string, PlanningSnapshot>>({});
  const [details, setDetails] = useState<Record<string, TaskSummary>>({});
  const [picker, setPicker] = useState<Awaited<ReturnType<typeof m2Api.query>> | null>(null);
  const [attentionRows, setAttentionRows] = useState<{ task: TaskSummary; kind: AttentionKind }[] | null>(null);
  const [pickerTab, setPickerTab] = useState<PickerTab>("all");
  const [pickerSort, setPickerSort] = useState<Sort>("newest");
  const [unplannedOnly, setUnplannedOnly] = useState(false);
  const [showCompleted, setShowCompleted] = useState(false);
  const [mobilePane, setMobilePane] = useState<"plan" | "picker">("plan");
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
  const [estimateOpenId, setEstimateOpenId] = useState<string | null>(null);
  const [estimateDraft, setEstimateDraft] = useState("");
  const [estimateError, setEstimateError] = useState("");
  const [estimateSaving, setEstimateSaving] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfter = useRef<{ kind: "move"; taskId: string; direction: "up" | "down" } | { kind: "remove"; index: number } | null>(null);
  const serial = useRef(0), pickerSerial = useRef(0);
  const budgetValue = budget === "" ? null : Number(budget);
  const validBudget = budget === "" || (/^\d+$/.test(budget) && Number.isInteger(budgetValue) && budgetValue! <= 1440);
  const dirty = !!base && !!draft && (budget !== (base.plan.budgetMinutes?.toString() ?? "") ||
    JSON.stringify(draft.entries) !== JSON.stringify(base.plan.entries));
  const ref = useRef({ base, draft, sources, details, budget, busy, frozen: p.frozen, dirty });
  ref.current = { base, draft, sources, details, budget, busy: busy || initialBusy, frozen: p.frozen, dirty };
  const projectNames = useMemo(() => new Map((p.catalog?.projects ?? []).map(g => [g.id, g.name])), [p.catalog]);
  const tagNames = useMemo(() => new Map((p.catalog?.tags ?? []).map(g => [g.id, g.name])), [p.catalog]);

  const install = async (snap: PlanningSnapshot, preserve = false) => {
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
    setEstimateOpenId(null); setEstimateError("");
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
    const row = rows[Math.min(target.index, rows.length - 1)];
    (row?.querySelector<HTMLElement>('input[type="checkbox"]:not(:disabled)') ?? row?.querySelector<HTMLElement>("button:not(:disabled), input:not(:disabled)") ?? document.getElementById("plan-chosen-heading"))?.focus();
  }, [draft?.entries]);
  useEffect(() => {
    if (composing) return;
    const timer = window.setTimeout(() => setSubmitted(search), 150); return () => window.clearTimeout(timer);
  }, [search, composing]);
  const loadPicker = async (append = false) => {
    const token = ++pickerSerial.current;
    try {
      if (pickerTab === "attention") {
        const currentDate = base?.plan.date ?? date;
        const [carryovers, deadlines, followups] = await Promise.all((["carryovers", "deadlines", "followups"] as const).map(async sec => {
          const tasks: TaskSummary[] = [];
          let cursor: string | null = null;
          do {
            const page = await m3Api.overview(currentDate, sec, submitted, emptyFilters, cursor);
            if (token !== pickerSerial.current) return [];
            tasks.push(...page.tasks); cursor = page.nextCursor;
          } while (cursor);
          return tasks;
        }));
        if (token !== pickerSerial.current) return;
        const seen = new Set<string>();
        const merged: { task: TaskSummary; kind: AttentionKind }[] = [];
        for (const [list, kind] of [[carryovers, "carryover"], [deadlines, "deadline"], [followups, "followup"]] as const) {
          for (const task of list) {
            if (seen.has(task.id)) continue;
            if (unplannedOnly && task.plannedOn !== null) continue;
            seen.add(task.id);
            merged.push({ task, kind });
          }
        }
        setAttentionRows(merged);
        setPickerError("");
        setDetails(old => ({ ...Object.fromEntries(merged.map(m => [m.task.id, m.task])), ...old }));
        return;
      }
      const queryView = pickerTab === "inbox" ? "inbox" : "all";
      const workModes = pickerTab === "waiting" ? ["waiting" as const]
        : pickerTab === "someday" ? ["someday" as const]
        : mode === "any" ? [] : [mode];
      const result = await m2Api.query({
        ...queryBase,
        view: queryView,
        search: submitted,
        sort: pickerSort,
        workModes,
        planned: unplannedOnly ? { kind: "unplanned" } : { kind: "any" },
        cursor: append ? picker?.nextCursor ?? null : null,
      });
      if (token !== pickerSerial.current) return;
      if (append && picker && (result.epoch !== picker.epoch || result.generation !== picker.generation || result.localDate !== picker.localDate)) { void loadPicker(); return; }
      setAttentionRows(null);
      setPicker(append && picker ? { ...result, tasks: [...picker.tasks, ...result.tasks] } : result); setPickerError("");
      setDetails(old => ({ ...Object.fromEntries(result.tasks.map(t => [t.id, t])), ...old }));
    } catch (e) { if (token === pickerSerial.current) setPickerError(messages[safeError(e, false).code]); }
  };
  useEffect(() => { if (base) void loadPicker(); return () => { pickerSerial.current++; }; }, [submitted, mode, pickerTab, pickerSort, unplannedOnly, base?.generation, p.generation, pickerNonce]);

  // Silently rebase a dirty planner draft when only unrelated data or task metadata (like an estimate) changed,
  // while preserving strict conflict review whenever the target plan, any staged source plan, or task eligibility changed.
  const trySilentRebase = async (fresh: PlanningSnapshot): Promise<boolean> => {
    const state = ref.current;
    if (!state.base || !state.draft || fresh.epoch !== state.base.epoch) return false;
    if (fresh.plan.revision !== state.base.plan.revision) return false;
    if (JSON.stringify(fresh.plan) !== JSON.stringify(state.base.plan)) return false;
    const sourceDates = Object.keys(state.sources);
    const freshSources: Record<string, PlanningSnapshot> = {};
    for (const d of sourceDates) {
      const sFresh = await m3Api.day(d);
      if (sFresh.epoch !== fresh.epoch || sFresh.generation !== fresh.generation) return false;
      if (sFresh.plan.revision !== state.sources[d].plan.revision) return false;
      freshSources[d] = sFresh;
    }
    const sections = await Promise.all((["ready", "waiting", "completed", "unavailable"] as const).map(async section => {
      const tasks: TaskSummary[] = [];
      let cursor: string | null = null;
      do {
        const page = await m3Api.overview(fresh.plan.date, section, "", emptyFilters, cursor);
        if (page.epoch !== fresh.epoch || page.generation !== fresh.generation || page.localDate !== fresh.localDate) return null;
        tasks.push(...page.tasks); cursor = page.nextCursor;
      } while (cursor);
      return tasks;
    }));
    if (sections.some(s => s === null)) return false;
    const nextDetails: Record<string, TaskSummary> = {};
    (sections.flat() as TaskSummary[]).forEach(t => { nextDetails[t.id] = t; });
    for (const entry of state.draft.entries) {
      if (!nextDetails[entry.taskId]) {
        let d;
        try { d = await m2Api.detail(entry.taskId); } catch { return false; }
        if (d.epoch !== fresh.epoch || d.generation !== fresh.generation) return false;
        const { notes: _, subtasks, ...fields } = d.task;
        nextDetails[entry.taskId] = { ...fields, subtaskCount: subtasks.length, completedSubtaskCount: subtasks.filter(s => s.completed).length };
      }
      const prev = state.details[entry.taskId];
      const curr = nextDetails[entry.taskId];
      if (!curr) return false;
      if (prev) {
        const prevUnavail = prev.status === "done" || !!prev.archivedAt || !!prev.trashedAt;
        const currUnavail = curr.status === "done" || !!curr.archivedAt || !!curr.trashedAt;
        if (prev.plannedOn !== curr.plannedOn) return false;
        if (!prevUnavail && currUnavail) return false;
        if (prev.workMode === "someday" && curr.workMode !== "someday") return false;
      }
    }
    if (ref.current.base !== state.base) return false;
    setBase(fresh);
    setSources(freshSources);
    setDetails(old => ({ ...old, ...nextDetails }));
    setLatest(null);
    setComparison(null);
    return true;
  };

  useEffect(() => {
    const check = async () => {
      const state = ref.current;
      if (!state.base || state.frozen || state.busy || document.visibilityState !== "visible") return;
      try {
        const fresh = await m3Api.day(state.base.plan.date); setNativeDate(fresh.localDate);
        if (fresh.generation !== state.base.generation || fresh.epoch !== state.base.epoch) {
          if (!ref.current.dirty) void load();
          else if (!(await trySilentRebase(fresh))) {
            setLatest(fresh);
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
  }, [base, draft, budget, sources, details, p.frozen, latest]);
  const save = () => {
    const s = ref.current;
    if (!s.base || !s.draft || s.frozen || s.busy) return;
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
  const requestDateSwitch = (targetDate: string) => {
    if (!validDate(targetDate)) { setValidation({ field: "plan-date", message: messages.DATE_INVALID }); document.getElementById("plan-date")?.focus(); return; }
    setValidation(null);
    if (targetDate === date) { setDateInput(targetDate); return; }
    const go = () => { setDate(targetDate); setDateInput(targetDate); setStatus(""); setAttentionRows(null); };
    if (dirty) p.confirm("Discard this unsaved plan?", "Changing the date does not move tasks. Only saved plans persist.", "Discard and change date", go); else go();
  };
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
  const saveQuickEstimate = async (taskId: string, raw: string) => {
    if (estimateSaving || p.frozen || busy) return;
    const trimmed = raw.trim();
    const parsed = trimmed === "" ? null : Number(trimmed);
    if (trimmed !== "" && (!/^\d+$/.test(trimmed) || !Number.isInteger(parsed) || parsed! < 1 || parsed! > 1440)) {
      setEstimateError(messages.ESTIMATE_INVALID);
      return;
    }
    setEstimateSaving(true); setEstimateError("");
    try {
      const detail = await m2Api.detail(taskId);
      const updated = { ...editable(detail.task), estimateMinutes: parsed };
      p.onMutation({
        command: "update_task",
        request: {
          context: { operationId: crypto.randomUUID(), requestEpoch: detail.epoch },
          version: { id: detail.task.id, revision: detail.task.revision },
          catalogGeneration: detail.catalog.generation,
          task: updated,
          completeRemainingSubtasks: false,
          reopenForChecklist: false,
        },
      }, () => {
        setDetails(old => old[taskId] ? { ...old, [taskId]: { ...old[taskId], estimateMinutes: parsed, revision: detail.task.revision + 1 } } : old);
        setEstimateOpenId(null);
        setEstimateSaving(false);
        setStatus(parsed === null ? `Cleared estimate for “${detail.task.title}”.` : `Updated estimate for “${detail.task.title}” to ${formatMinutes(parsed)}.`);
      });
    } catch (e) {
      setEstimateSaving(false);
      setEstimateError(messages[safeError(e, false).code]);
    }
  };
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
  const localDate = nativeDate || base?.localDate || date;
  const tomorrowDate = addDays(localDate, 1);
  const activeCapacity = preview?.capacity ?? base?.capacity ?? null;
  const activeSettings = preview?.settings ?? base?.settings ?? null;
  const activeWip = preview?.wip ?? base?.wip ?? null;
  const rawPickerTasks = pickerTab === "attention" ? (attentionRows ?? []).map(r => r.task) : (picker?.tasks ?? []);
  const attentionKinds = useMemo(() => new Map((attentionRows ?? []).map(r => [r.task.id, r.kind])), [attentionRows]);
  const hiddenDoneCount = pickerTab === "attention" ? 0 : rawPickerTasks.filter(t => t.status === "done").length;
  const visiblePickerTasks = pickerTab === "attention" || showCompleted ? rawPickerTasks : rawPickerTasks.filter(t => t.status !== "done");
  const stagedSources = Object.values(sources).filter(s => pendingChange?.moves.some(m => m.fromDate === s.plan.date));
  const stagedMovesCount = pendingChange?.moves.length ?? 0;
  const stagedActivationsCount = pendingChange?.activations.length ?? 0;
  const moveEntry = (fromIndex: number, toIndex: number, focusDirection?: "up" | "down") => {
    if (!draft || fromIndex === toIndex || toIndex < 0 || toIndex >= draft.entries.length) return;
    const entries = [...draft.entries];
    const [moved] = entries.splice(fromIndex, 1);
    entries.splice(toIndex, 0, moved);
    const title = details[moved.taskId]?.title ?? "task";
    if (focusDirection) focusAfter.current = { kind: "move", taskId: moved.taskId, direction: focusDirection };
    setStatus(`Moved “${title}” to position ${toIndex + 1} of ${entries.length}. Not saved.`);
    if (toIndex >= visible) setVisible(toIndex + 1);
    setDraft({ ...draft, entries });
  };
  const renderTaskChips = (task: TaskSummary, opts: { isChosenCard?: boolean; allowEstimateEdit?: boolean }) => {
    const open = task.status !== "done" && !task.archivedAt && !task.trashedAt;
    const isOverdue = !!task.dueOn && open && task.dueOn < localDate;
    const dueToday = !!task.dueOn && open && task.dueOn === localDate;
    const dueBySelected = !!task.dueOn && open && date > localDate && task.dueOn >= localDate && task.dueOn <= date;
    const dueTone: Tone = isOverdue ? "danger" : (dueToday || dueBySelected) ? "warning" : "neutral";
    const projectName = task.projectId ? projectNames.get(task.projectId) : null;
    const followTone: Tone = task.workMode === "waiting" && open && !!task.followUpOn && task.followUpOn <= localDate ? "warning" : "neutral";
    return <div className="planner-chips">
      {task.status === "in_progress" && <Chip tone="info">In progress</Chip>}
      {task.status === "done" && <Chip tone="success" icon="done">Done</Chip>}
      {opts.isChosenCard && opts.allowEstimateEdit && open ? (
        <button type="button" className={task.estimateMinutes === null ? "chip-button plan-est-add" : "chip-button plan-est-btn"}
          disabled={disabled} aria-expanded={estimateOpenId === task.id}
          aria-label={task.estimateMinutes === null ? `Add estimate for ${task.title}` : `Change estimate for ${task.title}, currently ${formatMinutes(task.estimateMinutes)}`}
          onClick={() => {
            if (estimateOpenId === task.id) { setEstimateOpenId(null); setEstimateError(""); }
            else { setEstimateOpenId(task.id); setEstimateDraft(task.estimateMinutes?.toString() ?? ""); setEstimateError(""); }
          }}>
          <Icon name={task.estimateMinutes === null ? "plus" : "clock"} />
          <span>{task.estimateMinutes === null ? "Add estimate" : formatMinutes(task.estimateMinutes)}</span>
        </button>
      ) : (
        <Chip icon="clock" tone={task.estimateMinutes === null && open ? "warning" : "neutral"}>
          {task.estimateMinutes === null ? "No est." : formatMinutes(task.estimateMinutes)}
        </Chip>
      )}
      {task.dueOn && <Chip tone={dueTone} icon={isOverdue ? "warning" : "calendar"}>
        {`Deadline ${task.dueOn}${isOverdue ? " (overdue)" : dueBySelected ? " (due by selected day)" : ""}`}
      </Chip>}
      {projectName && <Chip icon="project"><bdi>{projectName}</bdi></Chip>}
      {task.importance !== "none" && <Chip tone={importanceTone[task.importance]} icon={task.importance === "high" ? "flag" : undefined}>{capitalize(task.importance)}</Chip>}
      {task.tagIds.slice(0, 2).map(id => {
        const name = tagNames.get(id);
        return name ? <Chip key={id} icon="tag"><bdi>{name}</bdi></Chip> : null;
      })}
      {task.subtaskCount > 0 && <Chip icon="checklist">{task.completedSubtaskCount}/{task.subtaskCount}</Chip>}
      {!opts.isChosenCard && task.plannedOn && task.plannedOn !== date && <Chip tone="info" icon="plan">{plannedLabel(task.plannedOn, localDate, uiLocale)}</Chip>}
      {task.workMode === "waiting" && <Chip tone="warning" icon="waiting">{`${task.status === "done" || task.archivedAt || task.trashedAt ? "Historical blocker" : "Blocked"}: ${task.waitingReason ?? ""}`}</Chip>}
      {task.workMode === "waiting" && <Chip tone={followTone} icon="calendar">{`${task.status === "done" || task.archivedAt || task.trashedAt ? "Historical follow-up" : "Follow-up"}: ${task.followUpOn ?? "No date"} (not a deadline or reminder)`}</Chip>}
      {task.workMode === "someday" && !opts.isChosenCard && <Chip tone="warning" icon="someday">Someday</Chip>}
    </div>;
  };
  const selectPickerTab = (tab: PickerTab) => {
    setPickerTab(tab);
    if (tab === "waiting") setMode("waiting");
    else if (tab === "someday") setMode("someday");
    else if (tab === "all" || tab === "inbox") setMode("any");
  };
  const hasPickerFilters = !!search || !!submitted || mode !== "any" || pickerTab !== "all" || pickerSort !== "newest" || unplannedOnly || showCompleted;

  return <section className={`planner${p.inShell ? " is-in-shell" : ""}${dirty ? " is-dirty" : " is-clean"}`} aria-label="Plan day editor" aria-busy={busy}>
    <div className="planner-header">
      <div className="planner-header-left">
        <h2 ref={heading} tabIndex={-1} className={p.inShell ? "planner-heading sr-only" : "planner-heading"}>Plan day — {date}</h2>
        <div className="planner-date-stepper" role="group" aria-label="Quick date switch">
          <button type="button" className="icon compact subtle" disabled={disabled} aria-label="Previous day" title="Previous day" onClick={() => requestDateSwitch(addDays(date, -1))}><Icon name="chevron-left" /></button>
          <button type="button" className="compact" disabled={disabled} aria-pressed={date === localDate} onClick={() => requestDateSwitch(localDate)}>Today · {shortDate(localDate, localDate, uiLocale)}</button>
          <button type="button" className="compact" disabled={disabled} aria-pressed={date === tomorrowDate} onClick={() => requestDateSwitch(tomorrowDate)}>Tomorrow · {shortDate(tomorrowDate, localDate, uiLocale)}</button>
          <button type="button" className="icon compact subtle" disabled={disabled} aria-label="Next day" title="Next day" onClick={() => requestDateSwitch(addDays(date, 1))}><Icon name="chevron-right" /></button>
        </div>
        <form className="planner-date-form" onSubmit={e => { e.preventDefault(); requestDateSwitch(dateInput); }}>
          <label htmlFor="plan-date" className="sr-only">Planned date (not a deadline)</label>
          <input id="plan-date" className="planner-date-input" value={dateInput} disabled={disabled} placeholder="YYYY-MM-DD"
            aria-invalid={validation?.field === "plan-date"} aria-describedby={validation?.field === "plan-date" ? "plan-date-error" : undefined}
            onChange={e => { setDateInput(e.target.value); setValidation(old => old?.field === "plan-date" ? null : old); }} />
          <button className="compact" disabled={disabled}>Review date</button>
        </form>
      </div>
      {draft && <p className={dirty ? "draft-state is-dirty" : "draft-state"}>
        {dirty ? "● Not saved" : "Saved plan loaded. An explicit no-change save is allowed."}
      </p>}
    </div>

    {validation?.field === "plan-date" && <p id="plan-date-error" role="alert" className="field-error"><Icon name="error" /><span>{validation.message} Your draft still belongs to {date}.</span></p>}
    {p.submitPlan && <p className="notice planner-banner">This Save also acknowledges the selected review item. Include that item in the plan or explicitly remove its existing reservation; no unrelated task is silently acknowledged.</p>}
    {dateInput !== date && validation?.field !== "plan-date" && <p className="notice warning planner-banner">Date navigation has not been applied. This draft and Save still belong to {date}. Choose Review date to switch deliberately.</p>}
    {nativeDate && base && nativeDate !== base.localDate && dismissedDate !== nativeDate && <div className="notice warning planner-banner">
      The day changed. {dirty ? `Your unsaved plan is still for ${base.plan.date}.` : `You are viewing the plan for ${base.plan.date}.`}
      <button disabled={disabled} onClick={() => setDismissedDate(nativeDate)}>Keep editing {base.plan.date}</button>
      <button disabled={disabled} onClick={() => {
        const go = () => { setDate(nativeDate); setDateInput(nativeDate); };
        if (dirty) p.confirm("Review the new day?", "Discard any unsaved plan choices before changing the date.", "Review new day", go);
        else go();
      }}>Review {nativeDate}</button>
    </div>}
    {base && base.plan.date < (nativeDate || base.localDate) && <p className="planner-past-note">Past plan — changes edit recorded intentions, not a time log.</p>}
    {error && <div className="notice warning planner-banner" role="alert"><p>{error} Your choices are still here.</p><button disabled={disabled} onClick={() => dirty ? void reconcile() : void load()}>Review fresh plan</button></div>}

    {latest && <section className="notice warning planner-conflict" aria-label="Plan conflict"><h3 id="plan-conflict-heading" tabIndex={-1}>The plan changed while you were editing.</h3>
      <p>Compare the current target and source plans, task eligibility, and your draft. There is no force overwrite.</p>
      <details open><summary>Current saved plan</summary><PlanList plan={latest.plan} titles={titles} />
        {draft && <PlanDifferences from={latest.plan} to={proposedTarget(draft)} titles={titles} label="Your draft would change the current saved plan by" />}</details>
      <details><summary>Your draft and reviewed sources</summary>{draft && <PlanList plan={proposedTarget(draft)} titles={titles} />}
        {Object.values(sources).map(s => <PlanList key={s.plan.date} plan={s.plan} titles={titles} />)}</details>
      <div className="notice-actions">
        <button disabled={disabled} onClick={() => void reconcile()}>Compare latest plans and task eligibility</button>
        <button disabled={disabled} onClick={() => p.confirm("Discard unsaved plan?", "Saved tasks and plans are unchanged.", "Discard and reload", () => void load())}>Discard and reload</button>
      </div>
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
    </section>}

    {!base && <p className="planner-loading">{busy ? "Loading your plan..." : "No plan loaded."}</p>}

    {draft && base && <>
      {/* Sticky narrow-screen switcher + live capacity strip (hidden at >= 1120 px where both panes show side by side) */}
      <div className="planner-mobile-bar card">
        <div className="planner-mobile-top">
          <div className="segmented" role="group" aria-label="Planner panels">
            <button type="button" className="compact" aria-pressed={mobilePane === "plan"} onClick={() => setMobilePane("plan")}>
              Your plan ({draft.entries.length})
            </button>
            <button type="button" className="compact" aria-pressed={mobilePane === "picker"} onClick={() => setMobilePane("picker")}>
              Choose work{base.attention.distinctTasks > 0 ? ` · ${base.attention.distinctTasks} due` : ""}
            </button>
          </div>
          {activeCapacity && activeSettings && <span className="planner-mobile-meta">
            {activeCapacity.focusCount}/{activeSettings.focusTarget} focus{activeCapacity.budgetMinutes !== null ? ` · ${formatMinutes(activeCapacity.budgetMinutes)} cap` : ""}
          </span>}
        </div>
        {activeCapacity && <div className="planner-mobile-cap">
          <p className={activeCapacity.overMinutes || activeCapacity.unknownCount ? "warning-text" : ""}>{capacityText(activeCapacity)}</p>
          {activeCapacity.budgetMinutes !== null && <meter className="capacity-meter" min={0} max={Math.max(activeCapacity.budgetMinutes, activeCapacity.knownMinutes, 1)}
            low={activeCapacity.budgetMinutes} high={Math.max(activeCapacity.budgetMinutes, activeCapacity.knownMinutes, 1)} optimum={0}
            value={activeCapacity.knownMinutes} aria-hidden="true" />}
        </div>}
      </div>

      <div className={`planner-workbench pane-${mobilePane}`}>
        {/* LEFT PANE: SMART GTD CANDIDATE PICKER */}
        <section aria-label="Plan task picker" className="planner-pane planner-picker-pane card">
          <div className="planner-pane-head">
            <div className="planner-pane-title-row">
              <h3 className="wb-pane-title"><Icon name="inbox" />Choose work deliberately</h3>
              <p className="planner-pane-sub">
                {pickerTab === "attention" ? `${visiblePickerTasks.length} needing attention`
                  : `${picker?.total ?? "…"} matching tasks. Complete results are paged in blocks of 100.`}
              </p>
            </div>
            <div className="picker-tabs" role="group" aria-label="Candidate categories">
              <button type="button" className="compact" aria-pressed={pickerTab === "all"} disabled={disabled} onClick={() => selectPickerTab("all")}>All open</button>
              <button type="button" className={base.attention.distinctTasks > 0 ? "compact has-attention" : "compact"} aria-pressed={pickerTab === "attention"} disabled={disabled}
                onClick={() => selectPickerTab("attention")}>Needs attention <span className="picker-tab-count">{base.attention.distinctTasks}</span></button>
              <button type="button" className="compact" aria-pressed={pickerTab === "inbox"} disabled={disabled}
                onClick={() => selectPickerTab("inbox")}>Inbox{picker ? <span className="picker-tab-count">{picker.viewTotals.inbox}</span> : null}</button>
              <button type="button" className="compact" aria-pressed={pickerTab === "waiting"} disabled={disabled}
                onClick={() => selectPickerTab("waiting")}>Waiting{picker ? <span className="picker-tab-count">{picker.viewTotals.waiting}</span> : null}</button>
              <button type="button" className="compact" aria-pressed={pickerTab === "someday"} disabled={disabled}
                onClick={() => selectPickerTab("someday")}>Someday{picker ? <span className="picker-tab-count">{picker.viewTotals.someday}</span> : null}</button>
            </div>
            <form className="inline-form planner-picker-search" onSubmit={e => { e.preventDefault(); if (!composing) setSubmitted(search); }}>
              <label htmlFor="picker-search" className="sr-only">Search title or notes to choose work</label>
              <div className={search ? "input-shell planner-search-shell has-text" : "input-shell planner-search-shell"}>
                <input id="picker-search" value={search} disabled={disabled} placeholder="Search title or notes…" onChange={e => setSearch(e.target.value)}
                  onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
                  onKeyDown={e => { if (e.key === "Enter" && (composing || e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }} />
                <button type="submit" className="icon compact subtle" disabled={disabled} aria-label="Search picker" title="Search picker"><Icon name="search" /></button>
              </div>
            </form>
            <div className="picker-controls-row">
              <label className="picker-compact-field">
                <span className="sr-only">Picker work mode</span>
                <Select id="picker-mode" value={mode} disabled={disabled || pickerTab === "attention"} onChange={e => {
                  const next = e.target.value as typeof mode;
                  setMode(next);
                  if (next === "waiting") setPickerTab("waiting");
                  else if (next === "someday") setPickerTab("someday");
                  else if (pickerTab === "waiting" || pickerTab === "someday") setPickerTab("all");
                }}>
                  <option value="any">All work modes</option>
                  <option value="active">Active</option>
                  <option value="waiting">Waiting</option>
                  <option value="someday">Someday</option>
                </Select>
              </label>
              <label className="picker-compact-field">
                <span className="sr-only">Sort candidates</span>
                <Select id="picker-sort" value={pickerSort} disabled={disabled || pickerTab === "attention"} onChange={e => setPickerSort(e.target.value as Sort)}>
                  <option value="newest">Newest</option>
                  <option value="due">Deadline ↑</option>
                  <option value="importance">Importance</option>
                  <option value="follow_up">Follow-up</option>
                </Select>
              </label>
              <button type="button" className="compact" aria-pressed={unplannedOnly} disabled={disabled} onClick={() => setUnplannedOnly(v => !v)}>Unplanned</button>
              {hiddenDoneCount > 0 && <button type="button" className="compact" aria-pressed={showCompleted} disabled={disabled} onClick={() => setShowCompleted(v => !v)}>
                {showCompleted ? "Hide done" : `Show done (${hiddenDoneCount})`}
              </button>}
              {hasPickerFilters && <button type="button" className="compact subtle" disabled={disabled} onClick={() => {
                setSearch(""); setSubmitted(""); setMode("any"); setPickerTab("all"); setPickerSort("newest"); setUnplannedOnly(false); setShowCompleted(false);
              }}>Clear picker filters</button>}
            </div>
            <p className="planner-picker-hint">Planning never changes deadlines or resolves Waiting. Overdue labels always use today ({localDate}).</p>
          </div>
          <div className="planner-pane-body">
            {pickerError && <div className="notice warning" role="alert"><p>{pickerError} Your plan draft is unchanged.</p>
              <button type="button" disabled={disabled} onClick={() => setPickerNonce(n => n + 1)}>Retry picker</button></div>}
            {visiblePickerTasks.length === 0 && !pickerError && <p className="empty planner-empty">
              {pickerTab === "attention" ? "No carryovers, deadlines, or due follow-ups need attention." : "No matching open tasks."}
            </p>}
            <ul className="task-list planner-cand-list">{visiblePickerTasks.map(t => {
              const chosen = draft.entries.some(e => e.taskId === t.id);
              const attnKind = attentionKinds.get(t.id);
              const isOverdue = !!t.dueOn && t.dueOn < localDate && t.status !== "done" && !t.archivedAt && !t.trashedAt;
              const btnLabel = chosen ? "Already chosen" : t.status === "done" ? "Completed — cannot newly add" : t.workMode === "someday" ? "Activate and add to plan" :
                t.plannedOn && t.plannedOn === base.plan.date ? "Add back to plan" : t.plannedOn ? `Move from ${t.plannedOn}` : "Add to plan";
              const btnCls = chosen ? "compact subtle planner-pick-btn is-chosen" : t.workMode === "someday" ? "compact planner-pick-btn is-someday" :
                t.plannedOn && t.plannedOn !== base.plan.date ? "compact planner-pick-btn is-move" : "compact planner-pick-btn";
              return <li className={`task-row planner-cand-row${chosen ? " is-chosen" : ""}${isOverdue ? " is-overdue" : attnKind ? " is-attention" : ""}`} key={t.id}>
                <div className="planner-cand-main">
                  <strong className="planner-cand-title"><bdi>{t.title}</bdi></strong>
                  {renderTaskChips(t, { isChosenCard: false })}
                </div>
                <button type="button" className={btnCls} disabled={disabled || t.status === "done"} aria-disabled={chosen || undefined} onClick={() => { if (!chosen) void add(t); }}>
                  {btnLabel}
                </button>
              </li>;
            })}</ul>
            {pickerTab !== "attention" && picker?.nextCursor && <button type="button" className="load-more" disabled={disabled} onClick={() => void loadPicker(true)}>Load more picker tasks</button>}
          </div>
        </section>

        {/* RIGHT PANE: LIVE DAY PLAN & UNIFIED CAPACITY */}
        <form className="planner-pane planner-plan-pane card" onSubmit={e => { e.preventDefault(); save(); }}>
          <div className="planner-cap-box">
            <div className="planner-cap-top">
              <h3 id="plan-chosen-heading" tabIndex={-1} className="wb-pane-title">
                <Icon name="plan" /><span>{`Chosen work — complete ordered vector (${draft.entries.length})`}</span>
              </h3>
              <div className="planner-budget-inline">
                <label htmlFor="plan-budget" className="planner-budget-label">
                  Capacity<span className="sr-only"> — Full-day capacity in minutes (optional; zero is valid)</span>
                </label>
                <input id="plan-budget" className="planner-budget-input" inputMode="numeric" value={budget} disabled={disabled}
                  placeholder="—" aria-invalid={!validBudget}
                  aria-describedby={!validBudget || validation?.field === "plan-budget" ? "plan-budget-error" : undefined}
                  onChange={e => { setBudget(e.target.value); setValidation(old => old?.field === "plan-budget" ? null : old); }} />
                <span className="planner-budget-unit">min{validBudget && budgetValue !== null && budgetValue > 0 ? ` (${formatMinutes(budgetValue)})` : ""}</span>
                <div className="planner-presets" role="group" aria-label="Capacity presets">
                  {budgetPresets.map(preset => (
                    <button key={preset.minutes} type="button" className="compact planner-preset-btn"
                      disabled={disabled} aria-pressed={budget === String(preset.minutes)}
                      onClick={() => { setBudget(String(preset.minutes)); setValidation(old => old?.field === "plan-budget" ? null : old); }}>
                      {preset.label}
                    </button>
                  ))}
                  {budget !== "" && <button type="button" className="compact subtle planner-preset-btn" disabled={disabled}
                    aria-label="Clear capacity budget" onClick={() => { setBudget(""); setValidation(old => old?.field === "plan-budget" ? null : old); }}>Clear</button>}
                </div>
              </div>
            </div>
            {(!validBudget || validation?.field === "plan-budget") && <p id="plan-budget-error" role="alert" className="field-error"><Icon name="error" /><span>{validation?.field === "plan-budget" ? validation.message : messages.CAPACITY_INVALID}</span></p>}

            {activeCapacity && activeCapacity.budgetMinutes !== null && (
              <meter className="capacity-meter" min={0} max={Math.max(activeCapacity.budgetMinutes, activeCapacity.knownMinutes, 1)}
                low={activeCapacity.budgetMinutes} high={Math.max(activeCapacity.budgetMinutes, activeCapacity.knownMinutes, 1)} optimum={0}
                value={activeCapacity.knownMinutes} aria-label="Draft planned minutes against capacity" />
            )}

            <section aria-label="Native draft preview" className={previewError ? "draft-preview notice warning" : dirty ? "draft-preview is-live" : "draft-preview is-clean"}>
              {preview ? <>
                <div className="draft-preview-row">
                  <p className={preview.capacity.overMinutes || preview.capacity.unknownCount ? "warning-text" : ""}>Draft: {capacityText(preview.capacity)}</p>
                  <div className="draft-preview-pills">
                    <Chip tone={preview.capacity.focusCount > preview.settings.focusTarget ? "warning" : "info"} icon="focus">
                      {preview.capacity.focusCount}/{preview.settings.focusTarget} focus
                    </Chip>
                    {activeWip && <Chip tone={activeWip.overLimit ? "warning" : "neutral"} icon={activeWip.overLimit ? "warning" : undefined}>
                      WIP {activeWip.count}{activeWip.limit !== null ? `/${activeWip.limit}` : ""}
                    </Chip>}
                  </div>
                </div>
                <p className="draft-preview-detail">
                  {preview.capacity.focusCount} live open focus picks; target {preview.settings.focusTarget}. {preview.capacity.focusCount > preview.settings.focusTarget ? "Above target; Save is still allowed." : ""}
                </p>
                <p className="draft-preview-detail">
                  {preview.capacity.completedMinutes} completed minutes and {preview.capacity.unavailableCount} unavailable reservations are included.
                </p>
              </> : <p className="draft-preview-detail">
                {previewError ? `Draft preview unavailable: ${previewError} Choices are retained; Save revalidates the entire graph.` : "Waiting for native draft validation..."}
              </p>}
            </section>

            <PlanningSummary snapshot={base} layout="compact" />
          </div>

          <div className="planner-pane-body">
            {draft.entries.length === 0 && <div className="empty planner-empty">
              <p><strong>No tasks chosen for {date} yet.</strong></p>
              <p className="helper">Pick tasks from <em>Choose work</em> on the left. Unknown effort is never treated as zero.</p>
            </div>}
            <ol className="plan-entries">{draft.entries.slice(0, visible).map((entry, index) => {
              const task = details[entry.taskId];
              const title = task?.title ?? "task";
              const cannotFocus = !entry.focus && !!task && (task.status === "done" || !!task.archivedAt || !!task.trashedAt);
              const isEditingEst = estimateOpenId === entry.taskId;
              const remove = () => {
                focusAfter.current = { kind: "remove", index };
                if (estimateOpenId === entry.taskId) setEstimateOpenId(null);
                setStatus(`Removed “${title}” from the draft plan; ${draft.entries.length - 1} chosen. Not saved.`);
                setDraft({ ...draft, entries: draft.entries.filter(e => e.taskId !== entry.taskId) });
              };
              return <li key={entry.taskId}
                className={`plan-entry${entry.focus ? " is-focus" : ""}${dragId === entry.taskId ? " is-dragging" : ""}${dropIndex === index && dragId && dragId !== entry.taskId ? " is-drop-target" : ""}`}
                draggable={!disabled && draft.entries.length > 1 && !isEditingEst}
                onDragStart={e => { setDragId(entry.taskId); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", entry.taskId); }}
                onDragOver={e => { if (dragId && dragId !== entry.taskId) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; setDropIndex(index); } }}
                onDragLeave={() => { if (dropIndex === index) setDropIndex(null); }}
                onDrop={e => {
                  e.preventDefault();
                  if (!dragId) return;
                  const fromIdx = draft.entries.findIndex(v => v.taskId === dragId);
                  setDragId(null); setDropIndex(null);
                  if (fromIdx >= 0 && fromIdx !== index) moveEntry(fromIdx, index);
                }}
                onDragEnd={() => { setDragId(null); setDropIndex(null); }}>
                <span className="plan-entry-grip" aria-hidden="true"><Icon name="grip" /></span>
                <span className="plan-entry-num" aria-hidden="true">{index + 1}</span>
                <div className="plan-entry-main">
                  <strong className="plan-entry-title"><bdi>{task?.title ?? entry.taskId}</bdi></strong>
                  {task && renderTaskChips(task, { isChosenCard: true, allowEstimateEdit: true })}
                  {task && (task.workMode === "someday" || (task.plannedOn && task.plannedOn !== date) || task.archivedAt || task.trashedAt) && (
                    <div className="plan-entry-stages">
                      {task.workMode === "someday" && <Chip tone="warning" icon="someday">Will activate on Save plan.</Chip>}
                      {task.plannedOn && task.plannedOn !== date && <Chip tone="info" icon="plan">Move from {task.plannedOn} to {date}. Both dates save atomically.</Chip>}
                      {(task.archivedAt || task.trashedAt) && <Chip tone="warning" icon="warning">Unavailable reservation. Removing its link does not delete the task.</Chip>}
                    </div>
                  )}
                  {cannotFocus && <p className="helper plan-entry-helper">Completed and unavailable reservations can be unfocused, reordered, or removed, not newly focused.</p>}
                  {isEditingEst && task && <div className="plan-est-popover" role="region" aria-label={`Quick estimate for ${title}`}
                    onKeyDown={e => {
                      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setEstimateOpenId(null); setEstimateError(""); }
                      if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); void saveQuickEstimate(entry.taskId, estimateDraft); }
                    }}>
                    <div className="plan-est-popover-head">
                      <span>Quick estimate (draft preserved)</span>
                      <button type="button" className="icon compact subtle" aria-label="Close quick estimate" onClick={() => { setEstimateOpenId(null); setEstimateError(""); }}><Icon name="close" /></button>
                    </div>
                    <div className="plan-est-presets">
                      {estimatePresets.map(m => (
                        <button key={m} type="button" className="compact" disabled={estimateSaving}
                          aria-pressed={estimateDraft === String(m)}
                          onClick={() => { setEstimateDraft(String(m)); setEstimateError(""); }}>
                          {m}m
                        </button>
                      ))}
                    </div>
                    <div className="plan-est-custom">
                      <label htmlFor={`quick-est-${entry.taskId}`} className="sr-only">Estimate in minutes</label>
                      <input id={`quick-est-${entry.taskId}`} inputMode="numeric" value={estimateDraft} disabled={estimateSaving}
                        aria-invalid={!!estimateError} aria-describedby={estimateError ? `quick-est-err-${entry.taskId}` : undefined}
                        placeholder="Minutes" autoFocus onChange={e => { setEstimateDraft(e.target.value); setEstimateError(""); }} />
                      <span className="planner-budget-unit">min</span>
                      {task.estimateMinutes !== null && <button type="button" className="compact subtle" disabled={estimateSaving} onClick={() => void saveQuickEstimate(entry.taskId, "")}>Clear</button>}
                      <button type="button" className="compact primary" disabled={estimateSaving} onClick={() => void saveQuickEstimate(entry.taskId, estimateDraft)}>
                        {estimateSaving ? "Saving…" : "Save estimate"}
                      </button>
                    </div>
                    {estimateError && <p id={`quick-est-err-${entry.taskId}`} role="alert" className="field-error"><Icon name="error" /><span>{estimateError}</span></p>}
                  </div>}
                </div>
                <div className="plan-entry-tools">
                  <label className={`plan-focus-toggle${entry.focus ? " is-focused" : ""}${disabled || cannotFocus ? " is-disabled" : ""}`} title={entry.focus ? "Focus pick (click to unfocus)" : "Mark as focus pick"}>
                    <input type="checkbox" className="plan-focus-input" checked={entry.focus} disabled={disabled || cannotFocus}
                      onChange={e => setDraft({ ...draft, entries: draft.entries.map(v => v.taskId === entry.taskId ? { ...v, focus: e.target.checked } : v) })} />
                    <Icon name="focus" />
                    <span className="sr-only">Focus pick</span>
                  </label>
                  <button id={`plan-up-${entry.taskId}`} type="button" className="icon compact subtle" disabled={disabled || index === 0}
                    aria-label={`Move up: ${title}, position ${index + 1}`} title="Move up" onClick={() => moveEntry(index, index - 1, "up")}><Icon name="up" /></button>
                  <button id={`plan-down-${entry.taskId}`} type="button" className="icon compact subtle" disabled={disabled || index === draft.entries.length - 1}
                    aria-label={`Move down: ${title}, position ${index + 1}`} title="Move down" onClick={() => moveEntry(index, index + 1, "down")}><Icon name="down" /></button>
                  <button type="button" className="icon compact subtle" disabled={disabled}
                    aria-label={`Edit task / estimate: ${title}`} title="Edit task details" onClick={() => p.onEdit(entry.taskId)}><Icon name="edit" /></button>
                  <button type="button" className="icon compact subtle plan-remove-btn" disabled={disabled}
                    aria-label={`Remove from plan: ${title}`} title="Remove from plan" onClick={remove}><Icon name="close" /></button>
                </div>
              </li>;
            })}</ol>
            {visible < draft.entries.length && <button type="button" className="load-more" disabled={disabled} onClick={() => setVisible(v => v + 100)}>Show next {Math.min(100, draft.entries.length - visible)} chosen tasks</button>}
            {draft.entries.length > 100 && <p className="helper planner-vector-note">All {draft.entries.length} entries, including hidden rows, are included in Save. Picker filters never change the chosen order.</p>}

            {(stagedMovesCount > 0 || stagedActivationsCount > 0) && (
              <div className="planner-conseq-strip">
                <p className="planner-conseq-head">
                  <strong>Atomic save summary:</strong>{" "}
                  {stagedMovesCount > 0 && `${stagedMovesCount} cross-day ${stagedMovesCount === 1 ? "move" : "moves"}`}
                  {stagedMovesCount > 0 && stagedActivationsCount > 0 && " · "}
                  {stagedActivationsCount > 0 && `${stagedActivationsCount} Someday ${stagedActivationsCount === 1 ? "activation" : "activations"}`}
                </p>
                {stagedSources.map(source => {
                  const proposed = pendingChange?.plans.find(pl => pl.date === source.plan.date);
                  const capacity = preview?.capacities.find(c => c.date === source.plan.date)?.after ?? source.capacity;
                  return <details key={source.plan.date} className="planner-source-details">
                    <summary>Reviewed source plan {source.plan.date} → target {date}</summary>
                    <p>Before: {capacityText(source.capacity)}</p>
                    <p>{preview ? `After this atomic save: ${capacityText(capacity)}` : "Waiting for native source-plan preview."}</p>
                    <h4>Original source plan</h4><PlanList plan={source.plan} titles={titles} />
                    {proposed && <><h4>Proposed source plan</h4><PlanList plan={proposed} titles={titles} />
                      <PlanDifferences from={source.plan} to={proposed} titles={titles} label="Changes to the source plan" /></>}
                  </details>;
                })}
              </div>
            )}
          </div>

          <div className="planner-plan-footer">
            <p role="status" className="planner-status">{status}</p>
            <div className="planner-footer-actions">
              <button type="button" disabled={disabled} onClick={cancel}>{dirty ? "Cancel plan" : "Close planner"}</button>
              <button className="primary" disabled={disabled || !!latest} type="submit" title="Save plan (Ctrl+S)">Save plan</button>
            </div>
          </div>
        </form>
      </div>
    </>}
    {!draft && <p role="status" className="planner-status">{status}</p>}
  </section>;
}

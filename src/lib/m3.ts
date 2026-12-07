import { array, group, id, integer, nullable, object, oneOf, positive, read, summary, text, timestamp, validDate,
  type Ack, type Context, type EditableTask, type Group, type PlannedFilter, type TaskSummary, type WorkMode } from "./m2";

export type PlanEntry = { taskId: string; focus: boolean };
export type PlanVector = { date: string; budgetMinutes: number | null; entries: PlanEntry[] };
export type Plan = PlanVector & { createdAt: string | null; updatedAt: string | null; revision: number | null };
export type PlanGuard = { date: string; expectedRevision: number | null };
export type PlanChange = {
  guards: PlanGuard[]; plans: PlanVector[]; moves: { taskId: string; fromDate: string; toDate: string }[];
  activations: { taskId: string; expectedTaskRevision: number }[];
};
export type Settings = { focusTarget: number; wipLimit: number | null; staleAfterDays: number; revision: number; updatedAt: string };
export type Capacity = { knownMinutes: number; completedMinutes: number; unknownCount: number; unavailableCount: number;
  entryCount: number; focusCount: number; budgetMinutes: number | null; overMinutes: number; unallocatedMinutes: number | null };
export type Wip = { count: number; waitingCount: number; limit: number | null; overLimit: boolean };
export type ReviewKind = "daily" | "weekly";
export type RunState = "open" | "finished" | "abandoned";
export type ReviewRun = { id: string; kind: ReviewKind; anchorOn: string; step: number; state: RunState; requestEpoch: string;
  startedAt: string; updatedAt: string; closedAt: string | null; revision: number };
export type BrowsePlanning = { settings: Settings; wip: Wip; reviewRuns: ReviewRun[]; migrationDisclosure: boolean };
export type PlanningSnapshot = BrowsePlanning & { epoch: string; generation: number; localDate: string; plan: Plan; capacity: Capacity;
  attention: { carryovers: number; deadlines: number; followups: number; distinctTasks: number } };
export type Section = "ready" | "waiting" | "completed" | "unavailable" | "carryovers" | "deadlines" | "followups";
export type Overview = PlanningSnapshot & { section: Section; tasks: TaskSummary[]; total: number; nextCursor: string | null };
export type DraftPreview = { epoch: string; generation: number; date: string; capacity: Capacity; wip: Wip; settings: Settings; capacities: PlanningChanges["capacities"] };
export type Filters = { statuses: EditableTask["status"][]; importances: EditableTask["importance"][]; projectIds: string[];
  noProject: boolean; tagIds: string[]; due: "any" | "none" | "overdue" | "past" | "today" | "future" | "next_seven" | "later";
  workModes: WorkMode[]; planned: PlannedFilter; followUp: "any" | "due" | "future" | "none" };
export const emptyFilters: Filters = { statuses: [], importances: [], projectIds: [], noProject: false, tagIds: [], due: "any",
  workModes: [], planned: { kind: "any" }, followUp: "any" };
export type ReviewCounts = { total: number; reviewed: number; remaining: number };
export type ReviewReason = { kind: string; label: string; date: string | null; ageDays: number | null; threshold: number | null; clockWarning: boolean };
export type Candidate = { entityKind: "task" | "project"; entityId: string; revision: number; signature: string;
  task: TaskSummary | null; project: Group | null; reasons: ReviewReason[]; changedSinceReviewed: boolean };
export type ReviewPage = { epoch: string; generation: number; localDate: string; settings: Settings; run: ReviewRun; step: number;
  counts: ReviewCounts; steps: ReviewCounts[]; remainingEntities: number; noLongerAvailable: number;
  candidates: Candidate[]; total: number; nextCursor: string | null; acknowledgedEntities: number; planning: PlanningSnapshot };
export type ReviewGuard = { runId: string; expectedRevision: number };
export type ModeConsent = { confirmStopWork: boolean; confirmUnplan: boolean; planGuard: PlanGuard | null };
export type ReviewAction =
  | { kind: "keep" | "archive" | "resolve_waiting" | "activate" | "progress" | "review_project" }
  | ({ kind: "clarify"; task: EditableTask; completeRemainingSubtasks: boolean; reopenForChecklist: boolean } & ModeConsent)
  | ({ kind: "defer"; choice: "someday" } & ModeConsent)
  | { kind: "defer"; choice: "follow_up"; followUpOn: string | null }
  | { kind: "defer"; choice: "unplan"; planGuard: PlanGuard }
  | { kind: "complete"; completeRemainingSubtasks: boolean }
  | { kind: "plan"; change: PlanChange };
type Scoped = { context: Context; expectedGeneration: number };
export type M3Mutation =
  | { command: "save_day_plan"; request: Scoped & PlanChange }
  | { command: "set_task_work_mode"; request: Scoped & ModeConsent & { id: string; expectedRevision: number;
    workMode: WorkMode; waitingReason: string | null; followUpOn: string | null } }
  | { command: "mark_task_progress"; request: Scoped & { id: string; expectedRevision: number } }
  | { command: "save_planning_settings"; request: Scoped & { expectedRevision: number; focusTarget: number; wipLimit: number | null; staleAfterDays: number } }
  | { command: "start_review"; request: Scoped & { kind: ReviewKind; anchorOn: string; priorRun: ReviewGuard | null; confirmRestart: boolean } }
  | { command: "advance_review"; request: Scoped & ReviewGuard & { step: number } }
  | { command: "finish_review"; request: Scoped & ReviewGuard & { confirmRemaining: boolean } }
  | { command: "apply_review_action"; request: Scoped & ReviewGuard & { step: number; entityKind: "task" | "project";
    entityId: string; expectedEntityRevision: number; signature: string; action: ReviewAction } };
type PlanRevision = { date: string; revision: number; changed: boolean };
export type M3Effect =
  | { kind: "plan"; plans: PlanRevision[]; activatedTasks: { id: string; revision: number }[]; changed: boolean }
  | { kind: "task_plan"; taskId: string; revision: number; changed: boolean; plans: PlanRevision[] }
  | { kind: "settings"; revision: number; changed: boolean }
  | { kind: "review"; runId: string; revision: number; state: RunState; remainingEntities: number; changed: boolean };
const bounded = (x: unknown, min: number, max: number): x is number => integer(x) && x >= min && x <= max;
const unique = <T>(list: T[], key: (v: T) => string) => new Set(list.map(key)).size === list.length;
const entryValid = (x: unknown): x is PlanEntry => object(x) && id(x.taskId) && typeof x.focus === "boolean";
export const planValid = (x: unknown): x is Plan => object(x) && validDate(x.date) && nullable(x.budgetMinutes, n => bounded(n, 0, 1440)) &&
  array(x.entries, entryValid) && unique(x.entries, e => e.taskId) && nullable(x.revision, positive) && nullable(x.createdAt, timestamp) && nullable(x.updatedAt, timestamp) &&
  (x.revision === null ? x.createdAt === null && x.updatedAt === null && x.entries.length === 0 && x.budgetMinutes === null : timestamp(x.createdAt) && timestamp(x.updatedAt));
export const settingsValid = (x: unknown): x is Settings => object(x) && bounded(x.focusTarget, 1, 99) && nullable(x.wipLimit, n => bounded(n, 1, 99)) &&
  bounded(x.staleAfterDays, 0, 3650) && positive(x.revision) && timestamp(x.updatedAt);
const wipValid = (x: unknown): x is Wip => object(x) && integer(x.count) && integer(x.waitingCount) && x.waitingCount <= x.count &&
  nullable(x.limit, n => bounded(n, 1, 99)) && typeof x.overLimit === "boolean" && (x.overLimit === (x.limit !== null && typeof x.limit === "number" && x.count > x.limit));
const runValid = (x: unknown): x is ReviewRun => object(x) && id(x.id) && oneOf(x.kind, ["daily", "weekly"]) && validDate(x.anchorOn) &&
  bounded(x.step, 0, x.kind === "daily" ? 3 : 5) && oneOf(x.state, ["open", "finished", "abandoned"]) && id(x.requestEpoch) &&
  timestamp(x.startedAt) && timestamp(x.updatedAt) && nullable(x.closedAt, timestamp) && ((x.state === "open") === (x.closedAt === null)) && positive(x.revision);
export const planningValid = (x: unknown): x is BrowsePlanning => object(x) && settingsValid(x.settings) && wipValid(x.wip) &&
  array(x.reviewRuns, runValid) && unique(x.reviewRuns, r => r.id) && x.reviewRuns.length <= 4 && typeof x.migrationDisclosure === "boolean";
const capacityValid = (x: unknown): x is Capacity => object(x) &&
  ["knownMinutes", "completedMinutes", "unknownCount", "unavailableCount", "entryCount", "focusCount", "overMinutes"].every(k => integer(x[k])) &&
  nullable(x.budgetMinutes, n => bounded(n, 0, 1440)) && nullable(x.unallocatedMinutes, integer) &&
  typeof x.completedMinutes === "number" && typeof x.knownMinutes === "number" && x.completedMinutes <= x.knownMinutes &&
  (x.unknownCount === 0 || x.unallocatedMinutes === null);
const snapshotValid = (x: unknown): x is PlanningSnapshot => object(x) && id(x.epoch) && positive(x.generation) && validDate(x.localDate) &&
  planValid(x.plan) && capacityValid(x.capacity) && x.capacity.entryCount === x.plan.entries.length &&
  object(x.attention) && ["carryovers", "deadlines", "followups", "distinctTasks"].every(k => object(x.attention) && integer(x.attention[k])) && planningValid(x);
const sectionValid = (x: unknown): x is Section => oneOf(x, ["ready", "waiting", "completed", "unavailable", "carryovers", "deadlines", "followups"]);
const overviewValid = (x: unknown): x is Overview => object(x) && sectionValid(x.section) && array(x.tasks, summary) &&
  x.tasks.length <= 100 && unique(x.tasks, t => t.id) && integer(x.total) && x.total >= x.tasks.length && nullable(x.nextCursor, id) && snapshotValid(x);
const reviewCountsValid = (x: unknown): x is ReviewCounts => object(x) && integer(x.total) && integer(x.reviewed) && integer(x.remaining) && x.total === x.reviewed + x.remaining;
const reasonValid = (x: unknown): x is ReviewReason => object(x) && oneOf(x.kind, ["inbox", "carryover", "deadline", "followup", "stale", "waiting", "missing_next_action", "someday", "planned", "clock"]) &&
  text(x.label) && nullable(x.date, validDate) && nullable(x.ageDays, integer) && nullable(x.threshold, n => bounded(n, 1, 3650)) && typeof x.clockWarning === "boolean";
const candidateValid = (x: unknown): x is Candidate => object(x) && oneOf(x.entityKind, ["task", "project"]) && id(x.entityId) && positive(x.revision) &&
  text(x.signature) && /^[0-9a-f]{64}$/.test(x.signature) && typeof x.changedSinceReviewed === "boolean" && array(x.reasons, reasonValid) && x.reasons.length > 0 &&
  (x.entityKind === "task" ? summary(x.task) && x.task.id === x.entityId && x.task.revision === x.revision && x.project === null :
    group(x.project) && x.project.id === x.entityId && x.project.revision === x.revision && x.task === null);
const reviewValid = (x: unknown): x is ReviewPage => object(x) && id(x.epoch) && positive(x.generation) && validDate(x.localDate) && settingsValid(x.settings) &&
  runValid(x.run) && x.run.requestEpoch === x.epoch && bounded(x.step, 0, x.run.kind === "daily" ? 3 : 5) && reviewCountsValid(x.counts) &&
  array(x.steps, reviewCountsValid) && x.steps.length === (x.run.kind === "daily" ? 4 : 6) && integer(x.remainingEntities) && integer(x.noLongerAvailable) &&
  array(x.candidates, candidateValid) && x.candidates.length <= 100 && unique(x.candidates, c => `${c.entityKind}:${c.entityId}`) &&
  integer(x.total) && x.total >= x.candidates.length && nullable(x.nextCursor, id) && integer(x.acknowledgedEntities) &&
  snapshotValid(x.planning) && x.planning.epoch === x.epoch && x.planning.generation === x.generation && x.planning.localDate === x.localDate && x.planning.plan.date === x.run.anchorOn;
const planRevisionValid = (x: unknown): x is PlanRevision => object(x) && validDate(x.date) && positive(x.revision) && typeof x.changed === "boolean";
export function m3EffectValid(x: unknown): x is M3Effect {
  if (!object(x) || typeof x.changed !== "boolean") return false;
  if (x.kind === "plan") return array(x.plans, planRevisionValid) && unique(x.plans, p => p.date) &&
    array(x.activatedTasks, (t): t is { id: string; revision: number } => object(t) && id(t.id) && positive(t.revision)) && unique(x.activatedTasks, t => t.id);
  if (x.kind === "task_plan") return id(x.taskId) && positive(x.revision) && array(x.plans, planRevisionValid) && unique(x.plans, p => p.date);
  if (x.kind === "settings") return positive(x.revision);
  return x.kind === "review" && id(x.runId) && positive(x.revision) && integer(x.remainingEntities) && oneOf(x.state, ["open", "finished", "abandoned"]);
}
export function m3Acknowledges(intent: M3Mutation, ack: Ack): boolean {
  const e = ack.effect;
  switch (intent.command) {
    case "save_day_plan": return e.kind === "plan" && e.plans.length === intent.request.plans.length &&
      e.plans.every(p => intent.request.plans.some(v => v.date === p.date)) &&
      e.activatedTasks.length === intent.request.activations.length && e.activatedTasks.every(t => intent.request.activations.some(a => a.taskId === t.id));
    case "set_task_work_mode": return e.kind === "task_plan" && e.taskId === intent.request.id;
    case "mark_task_progress": return e.kind === "task" && e.taskId === intent.request.id;
    case "save_planning_settings": return e.kind === "settings";
    case "start_review": return e.kind === "review" && e.state === "open";
    case "advance_review": case "apply_review_action": return e.kind === "review" && e.runId === intent.request.runId && e.state === "open";
    case "finish_review": return e.kind === "review" && e.runId === intent.request.runId && e.state === "finished";
  }
}
export type PlanningConflict =
  | { kind: "plan"; local: Plan; incoming: Plan; localCapacity: Capacity; incomingCapacity: Capacity; titles: Record<string, string> }
  | { kind: "settings"; local: Settings; incoming: Settings }
  | { kind: "assignment"; dates: string[]; workMode: WorkMode; started: boolean };
export type PlanningChanges = {
  plans: { added: number; updated: number; unchanged: number; keptLocal: number };
  assignments: { added: number; moved: number; removed: number; focusChanged: number };
  settingsChanged: boolean; beforeReservations: number; afterReservations: number; beforeUnknown: number; afterUnknown: number;
  capacities: { date: string; before: Capacity | null; after: Capacity | null }[];
};
export function planningConflictValid(x: unknown): x is PlanningConflict {
  if (!object(x)) return false;
  if (x.kind === "plan") return planValid(x.local) && planValid(x.incoming) && x.local.revision !== null && x.incoming.revision !== null && capacityValid(x.localCapacity) && capacityValid(x.incomingCapacity) &&
    object(x.titles) && Object.entries(x.titles).every(([key, title]) => id(key) && typeof title === "string");
  if (x.kind === "settings") return settingsValid(x.local) && settingsValid(x.incoming);
  return x.kind === "assignment" && array(x.dates, validDate) && new Set(x.dates).size === x.dates.length && oneOf(x.workMode, ["active", "waiting", "someday"]) && typeof x.started === "boolean";
}
export function planningChangesValid(x: unknown): x is PlanningChanges {
  return object(x) && object(x.plans) && ["added", "updated", "unchanged", "keptLocal"].every(k => object(x.plans) && integer(x.plans[k])) &&
    object(x.assignments) && ["added", "moved", "removed", "focusChanged"].every(k => object(x.assignments) && integer(x.assignments[k])) &&
    typeof x.settingsChanged === "boolean" && ["beforeReservations", "afterReservations", "beforeUnknown", "afterUnknown"].every(k => integer(x[k])) &&
    array(x.capacities, (c): c is { date: string; before: Capacity | null; after: Capacity | null } => object(c) && validDate(c.date) && nullable(c.before, capacityValid) && nullable(c.after, capacityValid));
}
export const m3Api = {
  preview: (date: string, epoch: string, generation: number, change: PlanChange) => read("preview_day_plan", { date, requestEpoch: epoch, expectedGeneration: generation, change },
    (x): x is DraftPreview => object(x) && x.epoch === epoch && x.generation === generation && x.date === date &&
      capacityValid(x.capacity) && wipValid(x.wip) && settingsValid(x.settings) &&
      array(x.capacities, (c): c is PlanningChanges["capacities"][number] => object(c) && validDate(c.date) && nullable(c.before, capacityValid) && nullable(c.after, capacityValid))),
  day: (date: string) => read("get_day_plan", { date }, (x): x is PlanningSnapshot => snapshotValid(x) && x.plan.date === date),
  overview: (date: string, section: Section, query = "", filters = emptyFilters, cursor: string | null = null) =>
    read("get_planning_overview", { date, section, query, filters, cursor }, (x): x is Overview => overviewValid(x) && x.plan.date === date && x.section === section),
  review: (runId: string, step: number, query = "", cursor: string | null = null) => read("get_review", { runId, step, query, cursor },
    (x): x is ReviewPage => reviewValid(x) && x.run.id === runId && x.step === step),
};
export function capacityText(c: Capacity): string {
  const load = `${c.unknownCount ? "At least " : ""}${c.knownMinutes}${c.budgetMinutes === null ? " min planned; no capacity set" : ` of ${c.budgetMinutes} min planned`}`;
  const unknown = c.unknownCount ? `; ${c.unknownCount} task${c.unknownCount === 1 ? "" : "s"} unestimated` : "";
  const remaining = c.overMinutes ? `; ${c.overMinutes} min over capacity` : c.unallocatedMinutes !== null ? `; ${c.unallocatedMinutes} min unallocated` : "";
  return load + unknown + remaining;
}
export const dailySteps = ["Resolve carryovers", "Inspect attention", "Choose work", "Finish"];
export const weeklySteps = ["Inbox", "Deadlines and stale work", "Waiting", "Projects", "Someday", "Plan and finish"];

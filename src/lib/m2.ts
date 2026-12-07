import { invoke } from "@tauri-apps/api/core";
import { messages, safeError } from "./tasks";
import { normalizeTitle, titleError } from "./title";
import { m3Acknowledges, m3EffectValid, planningValid, planningConflictValid, planningChangesValid,
  type M3Effect, type M3Mutation, type BrowsePlanning, type PlanVector, type PlanningConflict, type PlanningChanges, type PlanGuard } from "./m3";

export type Status = "todo" | "in_progress" | "done";
export type Importance = "none" | "low" | "medium" | "high";
export type View = "inbox" | "all" | "upcoming" | "project" | "completed" | "archived" | "trash" | "waiting" | "someday";
export type Sort = "newest" | "oldest" | "due" | "importance" | "title" | "follow_up" | "progress";
export type WorkMode = "active" | "waiting" | "someday";
export type PlannedFilter = { kind: "any" | "unplanned" | "before_today" | "today" | "after_today" } | { kind: "on_date"; date: string };
export type DueFilter = "any" | "overdue" | "past" | "today" | "future" | "next_seven" | "later" | "none";
export type ChecklistItem = { id: string; title: string; completed: boolean };
export type EditableTask = {
  title: string; notes: string; status: Status; importance: Importance;
  dueOn: string | null; projectId: string | null; tagIds: string[]; subtasks: ChecklistItem[];
  workMode: WorkMode; waitingReason: string | null; followUpOn: string | null; estimateMinutes: number | null;
};
export type TaskDetail = EditableTask & {
  id: string; revision: number; captureOrder: number; createdAt: string; updatedAt: string;
  completedAt: string | null; archivedAt: string | null; trashedAt: string | null;
  lastProgressAt: string; lastReviewedAt: string | null; plannedOn: string | null; planRevision: number | null;
};
export type TaskSummary = Omit<TaskDetail, "notes" | "subtasks"> & {
  subtaskCount: number; completedSubtaskCount: number;
};
export type Group = {
  id: string; name: string; revision: number; createdAt: string; updatedAt: string;
  affectedTasks: number; openTasks: number; completedTasks: number;
  actionableTasks: number; waitingTasks: number;
};
export type Catalog = { epoch: string; generation: number; projects: Group[]; tags: Group[] };
export type Detail = { epoch: string; generation: number; task: TaskDetail; catalog: Catalog };
export type Query = {
  view: View; projectId: string | null; search: string; status: Status | null;
  importance: Importance | null; filterProjectId: string | null; tagIds: string[];
  due: DueFilter; sort: Sort; cursor: string | null;
  workModes?: WorkMode[]; planned?: PlannedFilter; followUp?: "any" | "due" | "future" | "none";
};
export type Totals = {
  inbox: number; all: number; upcoming: number; completed: number; archived: number; trash: number;
  waiting: number; someday: number;
  projects: Record<string, number>;
};
export type Page = {
  epoch: string; generation: number; localDate: string; tasks: TaskSummary[];
  total: number; viewTotals: Totals; nextCursor: string | null;
};
export type Browse = { page: Page; catalog: Catalog; detail: Detail | null; planning: BrowsePlanning };
export type Context = { operationId: string; requestEpoch: string };
export type TaskVersion = { id: string; revision: number };
export type GroupChanges = {
  projects: { added: number; updated: number; removed: number };
  tags: { added: number; updated: number; removed: number };
};
export type ImportCounts = {
  added: number; updated: number; unchanged: number; keptLocal: number; removed: number;
  groupChanges: GroupChanges;
};
export type Ack = {
  operationId: string; requestEpoch: string; resultEpoch: string;
  committedGeneration: number; replayed: boolean;
  recoveryCopyId?: string;
  effect:
    | { kind: "task"; taskId: string; revision: number; changed: boolean }
    | { kind: "project" | "tag"; id: string; affectedTasks: number }
    | M3Effect
    | ({ kind: "import" } & ImportCounts);
};
export type OperationStatus = { status: "committed"; ack: Ack; currentEpoch: string }
  | { status: "notFound"; currentEpoch: string };
export type BackupSummary = {
  tasks: number; projects: number; tags: number; archived: number; trashed: number;
  plans: number; reservations: number; unknownEstimates: number;
};
export type Selection = {
  status: "selected"; token: string; digest: string; fileName: string; exportedAt: string;
  counts: BackupSummary;
  formatVersion: 1 | 2;
};
export type Resolution = { kind: "task"; id: string; choice: "local" | "backup" }
  | { kind: "project" | "tag"; id: string; choice: "local" | "backup" | "reuse" | "rename"; targetId?: string; name?: string }
  | { kind: "plan"; id: string; choice: "local" | "backup" | "edit"; plan?: PlanVector }
  | { kind: "settings"; id: string; choice: "local" | "backup" }
  | { kind: "assignment"; id: string; choice: "assignment"; date: string | null; activate: boolean };
export type Conflict = {
  kind: "task" | "project" | "tag" | "plan" | "settings" | "assignment"; id: string; name: string; reason: string;
  reasonKind?: string;
  local: unknown; incoming: unknown; localId: string | null;
  planning?: PlanningConflict | null;
};
export type ImportPreview = {
  planId: string; epoch: string; generation: number; mode: "merge" | "replace";
  applicable: boolean; conflicts: Conflict[]; counts: ImportCounts;
  before: BackupSummary; after: BackupSummary;
  lifecycle: { archived: number; trashed: number; restored: number; completed: number };
  formatVersion: 1 | 2; compatibility: string | null; planning: PlanningChanges;
};
type RecoveryBase = {
  id: string;
  timestamp: string; digest: string; counts: BackupSummary; path: string;
  formatVersion?: 1 | 2 | null; schemaVersion?: number;
};
export type Recovery = RecoveryBase & (
  { reason: "import"; operationId: string; requestEpoch: string; sourceGeneration: number; outcome: "committed" | "notApplied" | "unknown" }
  | { reason: "migration"; operationId: null; requestEpoch: null; sourceGeneration: null; outcome: "preserved" });
export type ExportResult = { status: "cancelled" }
  | { status: "saved"; path: string; digest: string; exportedAt: string; counts: BackupSummary };

export const object = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const id = (x: unknown): x is string => typeof x === "string" && uuidPattern.test(x);
export const text = (x: unknown): x is string => typeof x === "string";
export const integer = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
export const positive = (x: unknown): x is number => integer(x) && x > 0;
export const oneOf = <T extends string>(x: unknown, values: readonly T[]): x is T => typeof x === "string" && values.includes(x as T);
export const nullable = (x: unknown, check: (x: unknown) => boolean) => x === null || check(x);
export const array = <T>(x: unknown, check: (x: unknown) => x is T): x is T[] => Array.isArray(x) && x.every(check);
const uniqueIds = <T extends { id: string }>(x: T[]) => new Set(x.map(v => v.id)).size === x.length;
export const statuses: Status[] = ["todo", "in_progress", "done"];
export const importances: Importance[] = ["none", "low", "medium", "high"];
export const statusLabel: Record<Status, string> = { todo: "Todo", in_progress: "In progress", done: "Done" };

export function validDate(value: unknown): value is string {
  if (!text(value) || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
export const timestamp = (x: unknown): x is string => text(x) && /^(?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(x) &&
  Number.isFinite(Date.parse(x)) && new Date(x).toISOString() === x;
const canonicalTitle = (x: unknown): x is string => text(x) && !titleError(x) && normalizeTitle(x) === x;
export const normalizeNotes = (x: string) => x.replace(/\r\n?/g, "\n");
export function notesError(value: string): string | null {
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) return "Notes contain an unsupported text sequence.";
  if (/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/u.test(normalizeNotes(value))) return "Notes may contain tabs and newlines, but not other control characters.";
  if (Array.from(normalizeNotes(value)).length > 10000) return "Use 10,000 characters or fewer in notes.";
  return null;
}
export function editable(task: EditableTask): EditableTask {
  return { title: normalizeTitle(task.title), notes: normalizeNotes(task.notes), status: task.status,
    importance: task.importance, dueOn: task.dueOn || null, projectId: task.projectId,
    tagIds: [...task.tagIds].sort(), subtasks: task.subtasks.map(s => ({ ...s, title: normalizeTitle(s.title) })),
    workMode: task.workMode, waitingReason: task.waitingReason === null ? null : normalizeTitle(normalizeNotes(task.waitingReason)),
    followUpOn: task.followUpOn || null, estimateMinutes: task.estimateMinutes };
}
export function reasonError(value: string): string | null {
  const reason = normalizeTitle(normalizeNotes(value));
  if (!reason) return messages.WAITING_REASON_REQUIRED;
  return notesError(reason) || Array.from(reason).length > 1000 ? messages.WAITING_REASON_INVALID : null;
}
export function editorError(task: EditableTask): { field: string; message: string } | null {
  const title = titleError(task.title);
  if (title) return { field: "edit-title", message: messages[title] };
  const notes = notesError(task.notes);
  if (notes) return { field: "edit-notes", message: notes };
  if (task.dueOn && !validDate(task.dueOn)) return { field: "edit-due", message: messages.DATE_INVALID };
  if (task.workMode === "waiting" && reasonError(task.waitingReason ?? "")) return { field: "edit-reason", message: reasonError(task.waitingReason ?? "")! };
  if (task.followUpOn && !validDate(task.followUpOn)) return { field: "edit-follow-up", message: messages.DATE_INVALID };
  if (task.estimateMinutes !== null && (!Number.isInteger(task.estimateMinutes) || task.estimateMinutes < 1 || task.estimateMinutes > 1440)) return { field: "edit-estimate", message: messages.ESTIMATE_INVALID };
  const badChild = task.subtasks.find(s => titleError(s.title));
  if (badChild) return { field: `child-${badChild.id}`, message: "Every checklist item needs a valid single-line title of 1-240 characters." };
  return null;
}
const checklist = (x: unknown): x is ChecklistItem => object(x) && id(x.id) && canonicalTitle(x.title) && typeof x.completed === "boolean";
const scalarTask = (x: unknown, allowV1SomedayInProgress = false): x is Omit<TaskDetail, "notes" | "subtasks"> & Record<string, unknown> => object(x) && id(x.id) && canonicalTitle(x.title) &&
  positive(x.revision) && positive(x.captureOrder) && timestamp(x.createdAt) && timestamp(x.updatedAt) &&
  oneOf(x.status, statuses) && oneOf(x.importance, importances) && nullable(x.dueOn, validDate) &&
  nullable(x.projectId, id) && array(x.tagIds, id) && new Set(x.tagIds).size === x.tagIds.length &&
  nullable(x.completedAt, timestamp) && nullable(x.archivedAt, timestamp) && nullable(x.trashedAt, timestamp) &&
  ((x.status === "done") === (x.completedAt !== null)) &&
  oneOf(x.workMode, ["active", "waiting", "someday"]) && nullable(x.estimateMinutes, n => positive(n) && n <= 1440) &&
  timestamp(x.lastProgressAt) && nullable(x.lastReviewedAt, timestamp) && nullable(x.followUpOn, validDate) &&
  (x.workMode === "waiting" ? text(x.waitingReason) && !reasonError(x.waitingReason) && normalizeTitle(normalizeNotes(x.waitingReason)) === x.waitingReason :
    x.waitingReason === null && x.followUpOn === null) && (allowV1SomedayInProgress || x.workMode !== "someday" || x.status !== "in_progress");
const projected = (x: Record<string, unknown>) => nullable(x.plannedOn, validDate) && nullable(x.planRevision, positive) && ((x.plannedOn === null) === (x.planRevision === null));
export const summary = (x: unknown): x is TaskSummary => scalarTask(x) && integer(x.subtaskCount) &&
  integer(x.completedSubtaskCount) && x.completedSubtaskCount <= x.subtaskCount &&
  !Object.hasOwn(x, "notes") && !Object.hasOwn(x, "subtasks") &&
  (x.status !== "done" || x.subtaskCount === x.completedSubtaskCount) && projected(x);
const storedTask = (x: unknown, allowV1SomedayInProgress = false): x is TaskDetail => scalarTask(x, allowV1SomedayInProgress) && object(x) && text(x.notes) &&
  !notesError(x.notes) && normalizeNotes(x.notes) === x.notes && array(x.subtasks, checklist) &&
  uniqueIds(x.subtasks) && (x.status !== "done" || x.subtasks.every(s => s.completed));
export const detailTask = (x: unknown): x is TaskDetail => storedTask(x) && object(x) && projected(x);
export const group = (x: unknown): x is Group => object(x) && id(x.id) && canonicalTitle(x.name) &&
  positive(x.revision) && timestamp(x.createdAt) && timestamp(x.updatedAt) &&
  integer(x.affectedTasks) && integer(x.openTasks) && integer(x.completedTasks) && integer(x.actionableTasks) && integer(x.waitingTasks);
const groupCollections = (x: unknown): x is Pick<Catalog, "projects" | "tags"> => object(x) &&
  array(x.projects, group) && array(x.tags, group) && uniqueIds(x.projects) && uniqueIds(x.tags) &&
  x.projects.every(g => Array.from(g.name).length <= 80) && x.tags.every(g => Array.from(g.name).length <= 40);
const catalog = (x: unknown): x is Catalog => object(x) && id(x.epoch) && positive(x.generation) && groupCollections(x);
const totals = (x: unknown): x is Totals => object(x) && ["inbox", "all", "upcoming", "completed", "archived", "trash", "waiting", "someday"].every(k => integer(x[k])) &&
  object(x.projects) && Object.entries(x.projects).every(([k, v]) => id(k) && integer(v));
const page = (x: unknown): x is Page => object(x) && id(x.epoch) && positive(x.generation) && validDate(x.localDate) &&
  array(x.tasks, summary) && x.tasks.length <= 100 && uniqueIds(x.tasks) && integer(x.total) && x.total >= x.tasks.length &&
  totals(x.viewTotals) && nullable(x.nextCursor, x => text(x) && x.length > 0);
type WireDetail = Omit<Detail, "catalog"> & { catalog: Pick<Catalog, "projects" | "tags"> };
const detail = (x: unknown): x is WireDetail => object(x) && id(x.epoch) && positive(x.generation) && detailTask(x.task) &&
  groupCollections(x.catalog);
const changes = (x: unknown): x is { added: number; updated: number; removed: number } => object(x) &&
  integer(x.added) && integer(x.updated) && integer(x.removed);
const counts = (x: unknown): x is ImportCounts => object(x) && ["added", "updated", "unchanged", "keptLocal", "removed"].every(k => integer(x[k])) &&
  object(x.groupChanges) && changes(x.groupChanges.projects) && changes(x.groupChanges.tags);
const backupCounts = (x: unknown): x is BackupSummary => object(x) &&
  ["tasks", "projects", "tags", "archived", "trashed", "plans", "reservations", "unknownEstimates"].every(k => integer(x[k]));
const ack = (x: unknown): x is Ack => {
  if (!object(x) || !id(x.operationId) || !id(x.requestEpoch) || !id(x.resultEpoch) ||
    !positive(x.committedGeneration) || typeof x.replayed !== "boolean" || !object(x.effect) ||
    (Object.hasOwn(x, "recoveryCopyId") && !id(x.recoveryCopyId))) return false;
  const e = x.effect;
  if (e.kind === "task") return id(e.taskId) && positive(e.revision) && typeof e.changed === "boolean";
  if (e.kind === "project" || e.kind === "tag") return id(e.id) && integer(e.affectedTasks);
  if (m3EffectValid(e)) return true;
  return e.kind === "import" && id(x.recoveryCopyId) && counts(e);
};
const selection = (x: unknown): x is Selection | { status: "cancelled" } => object(x) && (x.status === "cancelled" ||
  (x.status === "selected" && id(x.token) && text(x.digest) && /^[0-9a-f]{64}$/.test(x.digest) &&
    text(x.fileName) && timestamp(x.exportedAt) && (x.formatVersion === 1 || x.formatVersion === 2) && backupCounts(x.counts)));
type WireConflict = {
  kind: Conflict["kind"]; id: string; localId: string | null; localName: string | null; incomingName: string;
  title: string | null; reason: string; restoresTrashed: boolean;
  localTask: TaskDetail | null; incomingTask: TaskDetail | null; localGroup: Group | null; incomingGroup: Group | null;
  planning: PlanningConflict | null;
};
const conflict = (x: unknown, formatVersion: 1 | 2): x is WireConflict => object(x) && oneOf(x.kind, ["task", "project", "tag", "plan", "settings", "assignment"]) &&
  (x.kind === "plan" ? validDate(x.id) : x.kind === "settings" ? x.id === "planning" : id(x.id)) && nullable(x.localId, id) && nullable(x.localName, text) && text(x.incomingName) &&
  nullable(x.title, text) && text(x.reason) && typeof x.restoresTrashed === "boolean" &&
  nullable(x.localTask, v => storedTask(v, false)) && nullable(x.incomingTask, v => storedTask(v, formatVersion === 1)) &&
  nullable(x.localGroup, value => group(value) && Array.from(value.name).length <= (x.kind === "project" ? 80 : 40)) &&
  nullable(x.incomingGroup, value => group(value) && Array.from(value.name).length <= (x.kind === "project" ? 80 : 40)) &&
  (x.kind === "task" ? x.incomingTask !== null && x.localGroup === null && x.incomingGroup === null :
    x.kind === "project" || x.kind === "tag" ? x.incomingGroup !== null && x.localTask === null && x.incomingTask === null :
      planningConflictValid(x.planning));
type WirePreview = Omit<ImportPreview, "applicable" | "conflicts" | "counts"> & {
  token: string; canApply: boolean; conflicts: WireConflict[]; counts: ImportCounts & { kind: "import" };
};
const preview = (x: unknown): x is WirePreview => object(x) && id(x.planId) && id(x.token) && id(x.epoch) && positive(x.generation) &&
  oneOf(x.mode, ["merge", "replace"]) && typeof x.canApply === "boolean" && (x.formatVersion === 1 || x.formatVersion === 2) &&
  array(x.conflicts, (c): c is WireConflict => conflict(c, x.formatVersion as 1 | 2)) &&
  object(x.counts) && x.counts.kind === "import" && counts(x.counts) && backupCounts(x.before) && backupCounts(x.after) && object(x.lifecycle) &&
  ["archived", "trashed", "restored", "completed"].every(k => object(x.lifecycle) && integer(x.lifecycle[k])) &&
  nullable(x.compatibility, text) && planningChangesValid(x.planning);
type WireRecovery = Omit<RecoveryBase, "timestamp"> & {
  createdAt: string; reason: "pre_import" | "pre_migration"; operationId: string | null; requestEpoch: string | null;
  sourceGeneration: number | null; outcome: "committed" | "notApplied" | "unknown" | "preserved"; ack: Ack | null;
};
const recovery = (x: unknown): x is WireRecovery => object(x) && id(x.id) && timestamp(x.createdAt) &&
  (x.formatVersion === undefined || x.formatVersion === null || x.formatVersion === 1 || x.formatVersion === 2) &&
  (x.schemaVersion === undefined || positive(x.schemaVersion)) &&
  text(x.digest) && /^[0-9a-f]{64}$/.test(x.digest) && backupCounts(x.counts) && text(x.path) &&
  (x.reason === "pre_migration" ? x.operationId === null && x.requestEpoch === null && x.sourceGeneration === null &&
    x.ack === null && x.outcome === "preserved" :
    x.reason === "pre_import" && id(x.operationId) && id(x.requestEpoch) && positive(x.sourceGeneration) &&
    oneOf(x.outcome, ["committed", "notApplied", "unknown"]) && (x.outcome === "committed" ?
      ack(x.ack) && x.ack.operationId === x.operationId && x.ack.requestEpoch === x.requestEpoch && x.ack.recoveryCopyId === x.id : x.ack === null));
const exportResult = (x: unknown): x is ExportResult => object(x) && (x.status === "cancelled" ||
  (x.status === "saved" && text(x.path) && text(x.digest) && /^[0-9a-f]{64}$/.test(x.digest) && timestamp(x.exportedAt) && backupCounts(x.counts)));

export async function read<T>(command: string, request: unknown, check: (x: unknown) => x is T): Promise<T> {
  try {
    const response: unknown = await invoke(command, request === undefined ? undefined : { request });
    if (!check(response)) throw safeError(null, false);
    return response;
  } catch (e: unknown) { throw safeError(e, false); }
}
export type Mutation =
  | { command: "create_task_v2"; request: { context: Context; title: string } }
  | { command: "update_task"; request: { context: Context; version: TaskVersion; catalogGeneration: number; task: EditableTask; completeRemainingSubtasks: boolean; reopenForChecklist: boolean; confirmStopWork?: boolean; confirmUnplan?: boolean; planGuard?: PlanGuard | null } }
  | { command: "set_task_status"; request: { context: Context; version: TaskVersion; status: Status; completeRemainingSubtasks: boolean } }
  | { command: "set_task_lifecycle"; request: { context: Context; version: TaskVersion; action: "archive" | "unarchive" | "trash" | "restore" } }
  | { command: "save_project" | "save_tag"; request: { context: Context; id: string; name: string; expectedRevision: number | null } }
  | { command: "remove_project" | "remove_tag"; request: { context: Context; id: string; expectedRevision: number; expectedGeneration: number } }
  | { command: "apply_import"; request: { context: Context; planId: string; expectedGeneration: number; confirmation: string | null } }
  | M3Mutation;

export function acknowledges(intent: Mutation, result: Ack): boolean {
  if (result.operationId !== intent.request.context.operationId || result.requestEpoch !== intent.request.context.requestEpoch) return false;
  if (intent.command !== "apply_import" && (result.resultEpoch !== result.requestEpoch || result.recoveryCopyId !== undefined)) return false;
  const effect = result.effect;
  switch (intent.command) {
    case "create_task_v2": return effect.kind === "task" && effect.taskId === intent.request.context.operationId;
    case "update_task": case "set_task_status": case "set_task_lifecycle":
      return (effect.kind === "task" || effect.kind === "task_plan") && effect.taskId === intent.request.version.id;
    case "save_project": case "remove_project": return effect.kind === "project" && effect.id === intent.request.id;
    case "save_tag": case "remove_tag": return effect.kind === "tag" && effect.id === intent.request.id;
    case "apply_import": return effect.kind === "import" && result.recoveryCopyId === result.operationId &&
      (intent.request.confirmation === "REPLACE" ? result.resultEpoch !== result.requestEpoch : result.resultEpoch === result.requestEpoch);
    default: return m3Acknowledges(intent, result);
  }
}

function mutationRequest(intent: Mutation): object {
  const context = intent.request.context;
  switch (intent.command) {
    case "create_task_v2": return { ...context, title: intent.request.title };
    case "update_task": return { ...context, id: intent.request.version.id, expectedRevision: intent.request.version.revision,
      expectedCatalogGeneration: intent.request.catalogGeneration, task: intent.request.task,
      completeRemainingSubtasks: intent.request.completeRemainingSubtasks, reopenForChecklist: intent.request.reopenForChecklist,
      confirmStopWork: intent.request.confirmStopWork ?? false, confirmUnplan: intent.request.confirmUnplan ?? false, planGuard: intent.request.planGuard ?? null };
    case "set_task_status": return { ...context, id: intent.request.version.id, expectedRevision: intent.request.version.revision,
      status: intent.request.status, completeRemainingSubtasks: intent.request.completeRemainingSubtasks };
    case "set_task_lifecycle": return { ...context, id: intent.request.version.id, expectedRevision: intent.request.version.revision, action: intent.request.action };
    case "save_project": case "save_tag": return { ...context, id: intent.request.id, name: intent.request.name, expectedRevision: intent.request.expectedRevision };
    case "remove_project": case "remove_tag": return { ...context, id: intent.request.id, expectedRevision: intent.request.expectedRevision, expectedGeneration: intent.request.expectedGeneration };
    case "apply_import": return { ...context, planId: intent.request.planId, expectedGeneration: intent.request.expectedGeneration,
      replaceConfirmation: intent.request.confirmation };
    default: { const { context: _, ...request } = intent.request; return { ...context, ...request }; }
  }
}

export const queryRequest = (request: Query) => ({
    view: request.view, projectId: request.projectId, query: request.search,
    filters: { statuses: request.status ? [request.status] : [], importances: request.importance ? [request.importance] : [],
      projectIds: request.filterProjectId && request.filterProjectId !== "none" ? [request.filterProjectId] : [],
      noProject: request.filterProjectId === "none", tagIds: [...request.tagIds], due: request.due,
      workModes: request.workModes ?? [], planned: request.planned ?? { kind: "any" }, followUp: request.followUp ?? "any" },
    sort: request.sort, cursor: request.cursor,
});
type WireBrowse = { page: Page; catalog: Catalog; detail: TaskDetail | null; planning: BrowsePlanning };
export const m2Api = {
  query: (request: Query) => read("query_tasks", queryRequest(request), page),
  browse: async (request: Query, detailId: string | null = null): Promise<Browse> => {
    const response = await read("browse_tasks", { query: queryRequest(request), detailId }, (x): x is WireBrowse =>
      object(x) && page(x.page) && catalog(x.catalog) && x.page.epoch === x.catalog.epoch &&
      x.page.generation === x.catalog.generation && planningValid(x.planning) &&
      (detailId === null ? x.detail === null : detailTask(x.detail) && x.detail.id === detailId));
    return { ...response, detail: response.detail ? { task: response.detail, epoch: response.page.epoch,
      generation: response.page.generation, catalog: response.catalog } : null };
  },
  detail: async (taskId: string): Promise<Detail> => {
    const response = await read("get_task", { id: taskId }, (value): value is WireDetail => detail(value) && value.task.id === taskId);
    return { ...response, catalog: { ...response.catalog, epoch: response.epoch, generation: response.generation } };
  },
  catalog: () => read("list_catalog", {}, catalog),
  async mutate(intent: Mutation): Promise<Ack> {
    try {
      const result: unknown = await invoke(intent.command, { request: mutationRequest(intent) });
      if (!ack(result) || !acknowledges(intent, result)) throw safeError(null, true);
      return result;
    } catch (e: unknown) { throw safeError(e, true); }
  },
  operation: (context: Context) => read("get_operation_status", context, (x): x is OperationStatus =>
    object(x) && id(x.currentEpoch) && ((x.status === "committed" && ack(x.ack) &&
      x.ack.operationId === context.operationId && x.ack.requestEpoch === context.requestEpoch) || x.status === "notFound")),
  export: () => read("export_backup", {}, exportResult),
  choose: () => read("choose_import_file", {}, selection),
  async preview(token: string, mode: "merge" | "replace", resolutions: Resolution[]): Promise<ImportPreview> {
    const choices = { local: "keep_local", backup: "use_backup", reuse: "reuse", rename: "rename" } as const;
    const tasks = resolutions.flatMap(r => r.kind === "task" ? [{ id: r.id, choice: choices[r.choice] }] : []);
    const groups = (kind: "project" | "tag") => resolutions.flatMap(r => r.kind === kind ?
      [{ id: r.id, choice: choices[r.choice], targetId: r.targetId ?? null, name: r.name ?? null }] : []);
    const plans = resolutions.flatMap(r => r.kind === "plan" ? [{ date: r.id, choice: r.choice === "edit" ? "edit" : choices[r.choice], plan: r.plan ?? null }] : []);
    const assignments = resolutions.flatMap(r => r.kind === "assignment" ? [{ taskId: r.id, date: r.date, activate: r.activate }] : []);
    const settings = resolutions.flatMap(r => r.kind === "settings" ? [choices[r.choice]] : [])[0] ?? null;
    const response = await read("preview_import", { token, mode, resolutions: { tasks, projects: groups("project"), tags: groups("tag"), plans, assignments, settings } },
      (value): value is WirePreview => preview(value) && value.token === token && value.mode === mode);
    const conflictReason = (c: WireConflict) => {
      const base = c.reason === "identity_name"
        ? "Same group ID with a different display name. Choose Keep local, Use backup, or an explicit new name."
        : c.reason === "identity_name_collision"
          ? "The chosen name for this existing group collides with another group. Choose Keep local or an explicit unique name."
          : c.reason === "name_collision"
            ? "Different group ID with the same normalized name. Explicitly reuse the existing group or give the incoming group a unique name."
            : c.reason === "content"
              ? "Same task ID with different content or lifecycle. Choose Keep local or Use backup."
              : c.reason;
      return c.restoresTrashed ? `${base} This choice will restore a deleted task.` : base;
    };
    return { ...response, applicable: response.canApply, conflicts: response.conflicts.map(c => ({
      kind: c.kind, id: c.id, name: c.kind === "task" ? c.title ?? c.incomingName : c.incomingName,
      reason: conflictReason(c), reasonKind: c.reason,
      localId: c.localId, local: c.kind === "task" ? c.localTask : c.localGroup,
      incoming: c.kind === "task" ? c.incomingTask : c.incomingGroup,
      planning: c.planning,
    })) };
  },
  cancel: (token: string) => read("cancel_import", { token }, (x): x is { cancelled: boolean } => object(x) && typeof x.cancelled === "boolean"),
  async recoveries(): Promise<Recovery[]> {
    const response = await read("list_recovery_copies", {}, (x): x is { copies: WireRecovery[] } =>
      object(x) && array(x.copies, recovery) && uniqueIds(x.copies));
    return response.copies.map(c => {
      const base = { id: c.id, timestamp: c.createdAt, digest: c.digest, counts: c.counts, path: c.path,
        ...(c.formatVersion === undefined ? {} : { formatVersion: c.formatVersion }), ...(c.schemaVersion === undefined ? {} : { schemaVersion: c.schemaVersion }) };
      if (c.reason === "pre_migration") return { ...base, reason: "migration", operationId: null, requestEpoch: null, sourceGeneration: null, outcome: "preserved" };
      if (!id(c.operationId) || !id(c.requestEpoch) || !positive(c.sourceGeneration) ||
        !oneOf(c.outcome, ["committed", "notApplied", "unknown"])) throw safeError(null, false);
      return { ...base, reason: "import", operationId: c.operationId, requestEpoch: c.requestEpoch, sourceGeneration: c.sourceGeneration, outcome: c.outcome };
    });
  },
  chooseRecovery: (recoveryId: string) => read("preview_recovery_copy", { id: recoveryId }, selection),
};

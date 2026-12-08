import type { Page, TaskDetail, TaskSummary } from "../lib/m2";
import type { Candidate, Capacity, Overview, Plan, PlanningSnapshot, ReviewCounts, ReviewPage, ReviewRun, Section } from "../lib/m3";
import type { AppError } from "../lib/tasks";
import { planningFixture, taskM3 } from "./m3Fixtures";

export const epoch = "11111111-1111-4111-8111-111111111111";
export const replacedEpoch = "33333333-3333-4333-8333-333333333333";
export const today = "2026-12-07";
export const stamp = "2026-12-07T10:00:00.000Z";
export const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const failure = (code: AppError["code"], writeOutcome: AppError["writeOutcome"], extra: Partial<AppError> = {}): AppError =>
  ({ code, writeOutcome, diagnosticId: crypto.randomUUID(), ...extra });

export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

export const summaryOf = (id: string, title: string, extra: Partial<TaskSummary> = {}): TaskSummary => ({ ...taskM3, id, title,
  revision: 1, captureOrder: 1, createdAt: stamp, updatedAt: stamp, status: "todo", importance: "none", dueOn: null, projectId: null,
  tagIds: [], completedAt: null, archivedAt: null, trashedAt: null, subtaskCount: 0, completedSubtaskCount: 0, ...extra });

export const detailOf = (task: TaskSummary, notes = ""): TaskDetail => {
  const { subtaskCount: _count, completedSubtaskCount: _done, ...rest } = task;
  return { ...rest, notes, subtasks: [] };
};

export const emptyPlan = (date: string): Plan => ({ date, budgetMinutes: null, entries: [], revision: null, createdAt: null, updatedAt: null });
export const planOf = (date: string, entries: Plan["entries"], budgetMinutes: number | null = null, revision = 1): Plan =>
  ({ date, budgetMinutes, entries, revision, createdAt: stamp, updatedAt: stamp });
export const capacityOf = (over: Partial<Capacity> = {}): Capacity => ({ knownMinutes: 0, completedMinutes: 0, unknownCount: 0, unavailableCount: 0,
  entryCount: 0, focusCount: 0, budgetMinutes: null, overMinutes: 0, unallocatedMinutes: null, ...over });
export const snapshotOf = (over: Partial<PlanningSnapshot> = {}): PlanningSnapshot => ({ ...planningFixture, epoch, generation: 1, localDate: today,
  plan: emptyPlan(today), capacity: capacityOf(), attention: { carryovers: 0, deadlines: 0, followups: 0, distinctTasks: 0 }, ...over });
export const overviewOf = (snapshot: PlanningSnapshot, section: Section, tasks: TaskSummary[], over: Partial<Overview> = {}): Overview =>
  ({ ...snapshot, section, tasks, total: tasks.length, nextCursor: null, ...over });
export const pageOf = (tasks: TaskSummary[], over: Partial<Page> = {}): Page => ({ epoch, generation: 1, localDate: today, tasks, total: tasks.length,
  nextCursor: null, viewTotals: { inbox: tasks.length, all: tasks.length, upcoming: 0, completed: 0, archived: 0, trash: 0, waiting: 0, someday: 0, projects: {} }, ...over });

export const runOf = (over: Partial<ReviewRun> = {}): ReviewRun => ({ id: uid(900), kind: "weekly", anchorOn: today, step: 0, state: "open",
  requestEpoch: epoch, startedAt: stamp, updatedAt: stamp, closedAt: null, revision: 1, ...over });
export const countsOf = (total: number, reviewed = 0): ReviewCounts => ({ total, reviewed, remaining: total - reviewed });
export const candidateOf = (task: TaskSummary, over: Partial<Candidate> = {}): Candidate => ({ entityKind: "task", entityId: task.id, revision: task.revision,
  signature: "a".repeat(64), task, project: null, changedSinceReviewed: false,
  reasons: [{ kind: "inbox", label: "Active Inbox task", date: null, ageDays: null, threshold: null, clockWarning: false }], ...over });
export const reviewOf = (candidates: Candidate[], over: Partial<ReviewPage> = {}): ReviewPage => {
  const run = over.run ?? runOf();
  const counts = over.counts ?? countsOf(candidates.length);
  const steps: ReviewCounts[] = Array.from({ length: run.kind === "daily" ? 4 : 6 }, () => countsOf(0));
  steps[run.step] = counts;
  return { epoch, generation: 1, localDate: today, settings: planningFixture.settings, run, step: run.step, counts, steps, remainingEntities: counts.remaining,
    noLongerAvailable: 0, candidates, total: candidates.length, nextCursor: null, acknowledgedEntities: 0,
    planning: snapshotOf({ plan: emptyPlan(run.anchorOn) }), ...over };
};

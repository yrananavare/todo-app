import { act, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import App from "../App";
import { Backup } from "./Backup";
import { Planner, Today, type M3Props } from "./Planning";
import { PlanningSettings } from "./PlanningSettings";
import { Review } from "./Review";
import { m2Api, type Ack, type Browse, type Catalog, type Detail, type ImportPreview, type Mutation, type Page, type Query, type Recovery, type Selection, type TaskSummary } from "../lib/m2";
import { m3Api, type BrowsePlanning, type Candidate, type Capacity, type Overview, type Plan, type PlanningSnapshot, type ReviewPage, type ReviewRun, type Section, type Settings, type Wip } from "../lib/m3";
import { messages } from "../lib/tasks";
import { windowApi } from "../lib/window";
import { countsM3, planningChangesFixture, planningFixture, previewM3 } from "../test/m3Fixtures";
import { candidateOf, capacityOf, countsOf, deferred, detailOf, emptyPlan, epoch, failure, overviewOf, planOf, reviewOf, runOf, snapshotOf, stamp, summaryOf, today, uid } from "../test/stateFixtures";

// T29 evidence: every title starts with its design state id (docs/milestone-3-design.md section 10, S01-S18).
vi.mock("../lib/m2", async original => ({ ...await original<typeof import("../lib/m2")>(),
  m2Api: { browse: vi.fn(), query: vi.fn(), catalog: vi.fn(), detail: vi.fn(), mutate: vi.fn(), operation: vi.fn(),
    export: vi.fn(), choose: vi.fn(), chooseRecovery: vi.fn(), preview: vi.fn(), cancel: vi.fn(), recoveries: vi.fn() } }));
vi.mock("../lib/m3", async original => ({ ...await original<typeof import("../lib/m3")>(),
  m3Api: { day: vi.fn(), overview: vi.fn(), preview: vi.fn(), review: vi.fn() } }));
vi.mock("../lib/window", () => ({ windowApi: { onClose: vi.fn(), close: vi.fn() } }));
configure({ asyncUtilTimeout: 3000 });

type User = ReturnType<typeof userEvent.setup>;
type Day = { budgetMinutes: number | null; entries: { taskId: string; focus: boolean }[]; revision: number };
type World = {
  epoch: string; generation: number; localDate: string; tasks: TaskSummary[]; days: Record<string, Day>; settings: Settings; wip: Wip;
  attention: Partial<Record<Section, TaskSummary[]>>; review: { run: ReviewRun; candidates: Candidate[] } | null;
};
let w: World;

const draftTask = summaryOf(uid(1), "Draft checklist", { estimateMinutes: 90, captureOrder: 3 });
const waitingTask = summaryOf(uid(2), "Review notes", { workMode: "waiting", waitingReason: "Waiting for feedback from the review team.", followUpOn: "2026-12-09", estimateMinutes: 45, captureOrder: 2 });
const checkupTask = summaryOf(uid(3), "Book checkup", { estimateMinutes: 30, captureOrder: 1 });
const inboxQuery: Query = { view: "inbox", projectId: null, search: "", status: null, importance: null, filterProjectId: null, tagIds: [], due: "any", sort: "newest", cursor: null };
const entriesOf = (...tasks: TaskSummary[]) => tasks.map(t => ({ taskId: t.id, focus: false }));

const live = (t: TaskSummary) => !t.archivedAt && !t.trashedAt;
const taskById = (id: string) => w.tasks.find(t => t.id === id)!;
const planned = (t: TaskSummary): TaskSummary => {
  const day = Object.entries(w.days).find(([, d]) => d.entries.some(e => e.taskId === t.id));
  return { ...t, plannedOn: day ? day[0] : null, planRevision: day ? day[1].revision : null };
};
const capacityFor = (entries: Day["entries"], budgetMinutes: number | null): Capacity => {
  const rows = entries.map(entry => ({ entry, task: taskById(entry.taskId) }));
  const knownMinutes = rows.reduce((sum, r) => sum + (r.task.estimateMinutes ?? 0), 0);
  const unknownCount = rows.filter(r => r.task.estimateMinutes === null).length;
  const overMinutes = budgetMinutes === null ? 0 : Math.max(0, knownMinutes - budgetMinutes);
  return { knownMinutes, completedMinutes: rows.filter(r => r.task.status === "done").reduce((sum, r) => sum + (r.task.estimateMinutes ?? 0), 0),
    unknownCount, unavailableCount: rows.filter(r => !live(r.task)).length, entryCount: rows.length,
    focusCount: rows.filter(r => r.entry.focus && live(r.task) && r.task.status !== "done").length, budgetMinutes, overMinutes,
    unallocatedMinutes: budgetMinutes === null || unknownCount > 0 || overMinutes > 0 ? null : budgetMinutes - knownMinutes };
};
const planningOf = (): BrowsePlanning => ({ settings: w.settings, wip: w.wip, reviewRuns: w.review ? [w.review.run] : [], migrationDisclosure: false });
const snapshotFor = (date: string): PlanningSnapshot => {
  const day = w.days[date];
  const plan: Plan = day ? planOf(date, day.entries, day.budgetMinutes, day.revision) : emptyPlan(date);
  return snapshotOf({ ...planningOf(), epoch: w.epoch, generation: w.generation, localDate: w.localDate, plan, capacity: capacityFor(plan.entries, plan.budgetMinutes) });
};
const sectionOf = (t: TaskSummary): Section => !live(t) ? "unavailable" : t.status === "done" ? "completed" : t.workMode === "waiting" ? "waiting" : "ready";
const overviewFor = (date: string, section: Section, query: string): Overview => {
  const snapshot = snapshotFor(date);
  const rows = ["ready", "waiting", "completed", "unavailable"].includes(section)
    ? snapshot.plan.entries.map(e => planned(taskById(e.taskId))).filter(t => sectionOf(t) === section)
    : (w.attention[section] ?? []).map(planned);
  return overviewOf(snapshot, section, query ? rows.filter(t => t.title.toLowerCase().includes(query.toLowerCase())) : rows);
};
const catalogOf = (): Catalog => ({ epoch: w.epoch, generation: w.generation, projects: [], tags: [] });
const detailFor = (id: string): Detail => {
  const task = w.tasks.find(t => t.id === id);
  if (!task) throw failure("TASK_NOT_FOUND", "notApplicable");
  return { epoch: w.epoch, generation: w.generation, task: detailOf(planned(task)), catalog: catalogOf() };
};
const pickerFor = (q: Query): Page => {
  let rows = w.tasks.filter(live);
  if (q.search) rows = rows.filter(t => t.title.toLowerCase().includes(q.search.toLowerCase()));
  if (q.workModes?.length) rows = rows.filter(t => q.workModes!.includes(t.workMode));
  return { epoch: w.epoch, generation: w.generation, localDate: w.localDate, tasks: rows.map(planned), total: rows.length, nextCursor: null,
    viewTotals: viewTotals() };
};
const viewTotals = (): Page["viewTotals"] => {
  const open = w.tasks.filter(t => live(t) && t.status !== "done");
  return { inbox: open.filter(t => t.workMode === "active" && t.projectId === null).length, all: w.tasks.filter(live).length, upcoming: open.filter(t => t.dueOn).length,
    completed: w.tasks.filter(t => live(t) && t.status === "done").length, archived: w.tasks.filter(t => t.archivedAt && !t.trashedAt).length,
    trash: w.tasks.filter(t => t.trashedAt).length, waiting: open.filter(t => t.workMode === "waiting").length, someday: open.filter(t => t.workMode === "someday").length, projects: {} };
};
const browseFor = (q: Query, detailId: string | null): Browse => {
  const open = w.tasks.filter(t => live(t) && t.status !== "done");
  let rows = q.view === "waiting" ? open.filter(t => t.workMode === "waiting") : q.view === "someday" ? open.filter(t => t.workMode === "someday")
    : q.view === "all" ? w.tasks.filter(live) : q.view === "trash" ? w.tasks.filter(t => t.trashedAt) : q.view === "archived" ? w.tasks.filter(t => t.archivedAt && !t.trashedAt)
    : open.filter(t => t.workMode === "active" && t.projectId === null);
  if (q.search) rows = rows.filter(t => t.title.toLowerCase().includes(q.search.toLowerCase()));
  if (q.followUp === "due") rows = rows.filter(t => t.followUpOn !== null && t.followUpOn <= w.localDate);
  if (q.followUp === "future") rows = rows.filter(t => t.followUpOn !== null && t.followUpOn > w.localDate);
  if (q.followUp === "none") rows = rows.filter(t => t.followUpOn === null);
  const tasks = rows.map(planned);
  return { page: { epoch: w.epoch, generation: w.generation, localDate: w.localDate, tasks, total: tasks.length, nextCursor: null, viewTotals: viewTotals() },
    catalog: catalogOf(), detail: detailId ? detailFor(detailId) : null, planning: planningOf() };
};
const reviewFor = (runId: string, query: string): ReviewPage => {
  const state = w.review;
  if (!state || state.run.id !== runId) throw failure("REVIEW_CONFLICT", "notApplicable");
  const all = state.candidates;
  const shown = query ? all.filter(c => (c.task?.title ?? c.project?.name ?? "").toLowerCase().includes(query.toLowerCase())) : all;
  return reviewOf(shown, { run: state.run, epoch: w.epoch, generation: w.generation, localDate: w.localDate, counts: countsOf(all.length), total: shown.length,
    planning: snapshotFor(state.run.anchorOn) });
};
const ackFor = (intent: Mutation, effect: Ack["effect"]): Ack =>
  ({ ...intent.request.context, resultEpoch: w.epoch, committedGeneration: w.generation, replayed: false, effect });
// The default native stand-in: commits the plan and settings aggregates the way the real worker would.
const commit = async (intent: Mutation): Promise<Ack> => {
  w.generation++;
  switch (intent.command) {
    case "save_day_plan":
      for (const plan of intent.request.plans) {
        w.days[plan.date] = { budgetMinutes: plan.budgetMinutes, entries: plan.entries.map(e => ({ ...e })), revision: (w.days[plan.date]?.revision ?? 0) + 1 };
      }
      return ackFor(intent, { kind: "plan", plans: intent.request.plans.map(p => ({ date: p.date, revision: w.days[p.date].revision, changed: true })),
        activatedTasks: intent.request.activations.map(a => ({ id: a.taskId, revision: 2 })), changed: true });
    case "save_planning_settings":
      w.settings = { ...w.settings, focusTarget: intent.request.focusTarget, wipLimit: intent.request.wipLimit, staleAfterDays: intent.request.staleAfterDays, revision: w.settings.revision + 1 };
      return ackFor(intent, { kind: "settings", revision: w.settings.revision, changed: true });
    case "apply_review_action":
    case "finish_review": {
      const state = w.review!;
      const finished = intent.command === "finish_review";
      if (!finished) state.candidates = state.candidates.filter(c => c.entityId !== (intent.request as { entityId: string }).entityId);
      state.run = { ...state.run, revision: state.run.revision + 1, ...(finished ? { state: "finished" as const, closedAt: stamp } : {}) };
      return ackFor(intent, { kind: "review", runId: state.run.id, revision: state.run.revision, state: state.run.state, remainingEntities: state.candidates.length, changed: true });
    }
    case "create_task_v2":
      w.tasks = [summaryOf(intent.request.context.operationId, intent.request.title, { captureOrder: w.tasks.length + 1 }), ...w.tasks];
      return ackFor(intent, { kind: "task", taskId: intent.request.context.operationId, revision: 1, changed: true });
    case "update_task": {
      const { id, revision } = intent.request.version;
      const edit = intent.request.task;
      w.tasks = w.tasks.map(t => t.id !== id ? t : { ...t, revision: revision + 1, title: edit.title, status: edit.status, dueOn: edit.dueOn,
        estimateMinutes: edit.estimateMinutes, workMode: edit.workMode, waitingReason: edit.waitingReason, followUpOn: edit.followUpOn });
      return ackFor(intent, { kind: "task", taskId: id, revision: revision + 1, changed: true });
    }
    case "apply_import":
      return { ...ackFor(intent, { kind: "import", added: 0, updated: 0, unchanged: 0, keptLocal: 0, removed: 0,
        groupChanges: { projects: { added: 0, updated: 0, removed: 0 }, tags: { added: 0, updated: 0, removed: 0 } } }), recoveryCopyId: intent.request.context.operationId };
    case "set_task_status": {
      const { id, revision } = intent.request.version;
      const status = intent.request.status;
      w.tasks = w.tasks.map(t => t.id !== id ? t : { ...t, revision: revision + 1, status, completedAt: status === "done" ? stamp : null });
      return ackFor(intent, { kind: "task", taskId: id, revision: revision + 1, changed: true });
    }
    case "mark_task_progress": {
      const { id, expectedRevision } = intent.request;
      w.tasks = w.tasks.map(t => t.id !== id ? t : { ...t, revision: expectedRevision + 1, lastProgressAt: stamp });
      return ackFor(intent, { kind: "task", taskId: id, revision: expectedRevision + 1, changed: true });
    }
    case "set_task_lifecycle": {
      const { id, revision } = intent.request.version;
      const action = intent.request.action;
      w.tasks = w.tasks.map(t => t.id !== id ? t : { ...t, revision: revision + 1,
        trashedAt: action === "trash" ? stamp : action === "restore" ? null : t.trashedAt,
        archivedAt: action === "archive" ? stamp : action === "unarchive" ? null : t.archivedAt });
      return ackFor(intent, { kind: "task", taskId: id, revision: revision + 1, changed: true });
    }
    default: throw new Error(`Unexpected mutation ${intent.command}`);
  }
};
const wire = () => {
  vi.mocked(windowApi.onClose).mockImplementation(async () => () => {});
  vi.mocked(windowApi.close).mockResolvedValue();
  vi.mocked(m2Api.browse).mockImplementation(async (query, detailId) => browseFor(query, detailId ?? null));
  vi.mocked(m2Api.detail).mockImplementation(async id => detailFor(id));
  vi.mocked(m2Api.query).mockImplementation(async query => pickerFor(query));
  vi.mocked(m2Api.mutate).mockImplementation(commit);
  vi.mocked(m2Api.operation).mockImplementation(async () => ({ status: "notFound", currentEpoch: w.epoch }));
  vi.mocked(m2Api.recoveries).mockResolvedValue([]);
  vi.mocked(m2Api.cancel).mockResolvedValue({ cancelled: true });
  vi.mocked(m3Api.day).mockImplementation(async date => snapshotFor(date));
  vi.mocked(m3Api.overview).mockImplementation(async (date, section, query) => overviewFor(date, section, query ?? ""));
  vi.mocked(m3Api.preview).mockImplementation(async (date, requestEpoch, generation, change) => {
    const plan = change.plans.find(p => p.date === date)!;
    return { epoch: requestEpoch, generation, date, capacity: capacityFor(plan.entries, plan.budgetMinutes), settings: w.settings, wip: w.wip, capacities: [] };
  });
  vi.mocked(m3Api.review).mockImplementation(async (runId, _step, query) => reviewFor(runId, query ?? ""));
};
beforeEach(() => {
  vi.resetAllMocks();
  w = { epoch, generation: 1, localDate: today, tasks: [], days: {}, settings: { ...planningFixture.settings }, wip: { ...planningFixture.wip }, attention: {}, review: null };
  wire();
});

const props = (over: Partial<M3Props> = {}): M3Props => ({ frozen: false, generation: 1, onDirty: vi.fn(), onMutation: vi.fn(), onEdit: vi.fn(),
  confirm: vi.fn((_title, _body, _action, commitAction) => commitAction()), ...over });
const mountToday = (over: Partial<Parameters<typeof Today>[0]> = {}) =>
  render(<Today date={today} generation={1} frozen={false} onEdit={vi.fn()} onPlan={vi.fn()} {...over} />);
const mountPlanner = (p: M3Props = props(), date = today) => render(<Planner {...p} date={date} onCancel={vi.fn()} />);
const mountReview = (p: M3Props = props(), kind: "weekly" | "daily" = "weekly") =>
  render(<Review {...p} kind={kind} date={today} onClarify={vi.fn()} onCapture={vi.fn()} onPause={vi.fn()} />);
const mountBackup = (over: Partial<Parameters<typeof Backup>[0]> = {}) =>
  render(<Backup frozen={false} generation={1} onMutation={vi.fn()} onBusy={vi.fn()} onDirty={vi.fn()} {...over} />);
const startApp = async () => {
  render(<App />);
  await screen.findByRole("heading", { level: 1, name: "Inbox" });
  await waitFor(() => expect(screen.getByRole("button", { name: "Add to Inbox" })).toBeEnabled());
  return userEvent.setup();
};
const openPlanner = async (user: User) => {
  await user.click(screen.getByRole("button", { name: "Today" }));
  await user.click(await screen.findByRole("button", { name: "Plan day" }));
  await screen.findByRole("button", { name: "Save plan" });
};
const choose = async (user: User, title: string) => {
  const picker = within(await screen.findByRole("region", { name: "Plan task picker" }));
  const row = (await picker.findByText(title)).closest("li")!;
  await user.click(within(row).getByRole("button", { name: /^(Add to plan|Add back to plan|Activate and add to plan|Move from )/ }));
  await screen.findByText("● Not saved");
};
const backupCounts = { ...countsM3, tasks: 0, projects: 0, tags: 0, archived: 0, trashed: 0 };
const selectionOf = (over: Partial<Selection> = {}): Selection => ({ formatVersion: 2, status: "selected", token: uid(500), digest: "a".repeat(64),
  fileName: "Plan.cue.json", exportedAt: stamp, counts: backupCounts, ...over });
const previewOf = (over: Partial<ImportPreview> = {}): ImportPreview => ({ ...previewM3, planId: uid(501), epoch, generation: 1, mode: "merge", applicable: true,
  conflicts: [], counts: { added: 0, updated: 0, unchanged: 0, keptLocal: 0, removed: 0,
    groupChanges: { projects: { added: 0, updated: 0, removed: 0 }, tags: { added: 0, updated: 0, removed: 0 } } },
  before: backupCounts, after: backupCounts, lifecycle: { archived: 0, trashed: 0, restored: 0, completed: 0 }, ...over });

const waitingDraft = async (user: User) => {
  await user.click(await screen.findByRole("button", { name: "Draft checklist" }));
  await screen.findByRole("heading", { name: "Task details" });
  await user.selectOptions(screen.getByLabelText("Work mode (separate from status)"), "waiting");
  await user.type(screen.getByLabelText("Blocking reason (required, plain text)"), "Waiting for the vendor");
};
const openBackupPreview = async (user: User) => {
  vi.mocked(m2Api.choose).mockResolvedValue(selectionOf());
  vi.mocked(m2Api.preview).mockResolvedValue(previewOf());
  await user.click(screen.getByRole("button", { name: "Backup & restore" }));
  await user.click(screen.getByRole("button", { name: "Choose backup" }));
  return screen.findByRole("button", { name: "Create recovery copy and merge" });
};

// ---------------------------------------------------------------- S01 Initial loading
it("S01 initial loading: Today says Loading your plan... and makes no empty-day claim before the first read", async () => {
  const first = deferred<Overview>();
  vi.mocked(m3Api.overview).mockReturnValueOnce(first.promise);
  mountToday();
  expect(screen.getByRole("region", { name: "Today plan" })).toHaveAttribute("aria-busy", "true");
  expect(screen.getByText("Loading your plan...")).toBeInTheDocument();
  for (const claim of [/Nothing chosen/, /No items in/, /saved reservations/, /No matches/]) expect(screen.queryByText(claim)).not.toBeInTheDocument();
  await act(async () => first.resolve(overviewFor(today, "ready", "")));
  await screen.findByText("Nothing chosen for today. Your Inbox and overdue work are still available.");
  expect(screen.queryByText("Loading your plan...")).not.toBeInTheDocument();
});
it("S01 initial loading: a failed first Today read stays Plan not available, never an empty day, and can be retried", async () => {
  vi.mocked(m3Api.overview).mockRejectedValueOnce(failure("DATABASE_BUSY", "notApplicable"));
  mountToday();
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Cue's data is busy. Try again in a moment.");
  expect(alert).not.toHaveTextContent("Showing earlier results.");
  expect(screen.getByText("Plan not available.")).toBeInTheDocument();
  expect(screen.queryByText(/Nothing chosen for today/)).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Retry plan read" }));
  await screen.findByText("Nothing chosen for today. Your Inbox and overdue work are still available.");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
it("S01 initial loading: Planner shows Loading your plan... with no Save and no draft until the canonical plan arrives", async () => {
  const day = deferred<PlanningSnapshot>();
  vi.mocked(m3Api.day).mockReturnValueOnce(day.promise);
  mountPlanner();
  expect(screen.getByRole("region", { name: "Plan day editor" })).toHaveAttribute("aria-busy", "true");
  expect(screen.getByText("Loading your plan...")).toBeInTheDocument();
  expect(screen.getByLabelText(/Planned date/)).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Save plan" })).not.toBeInTheDocument();
  expect(screen.queryByText(/Chosen work|Saved plan loaded|● Not saved/)).not.toBeInTheDocument();
  await act(async () => day.resolve(snapshotFor(today)));
  await screen.findByText("Saved plan loaded. An explicit no-change save is allowed.");
  expect(screen.queryByText("Loading your plan...")).not.toBeInTheDocument();
});
it("S01 initial loading: a failed first Planner read shows no plan and no Save, and Review fresh plan retries", async () => {
  vi.mocked(m3Api.day).mockRejectedValueOnce(failure("DATABASE_BUSY", "notApplicable"));
  mountPlanner();
  await screen.findByText("No plan loaded.");
  expect(screen.getByRole("alert")).toHaveTextContent("Cue's data is busy. Try again in a moment.");
  expect(screen.queryByRole("button", { name: "Save plan" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Review fresh plan" }));
  await screen.findByRole("button", { name: "Save plan" });
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
it("S01 initial loading: a failed first picker read never claims zero matching tasks and keeps the plan retryable", async () => {
  w.tasks = [draftTask];
  vi.mocked(m2Api.query).mockRejectedValueOnce(failure("DATABASE_BUSY", "notApplicable"));
  mountPlanner();
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Cue's data is busy. Try again in a moment. Your plan draft is unchanged.");
  expect(screen.getByText("… matching tasks. Complete results are paged in blocks of 100.")).toBeInTheDocument();
  expect(screen.queryByText(/^0 matching tasks/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Add to plan/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save plan" })).toBeEnabled();
  await userEvent.click(screen.getByRole("button", { name: "Retry picker" }));
  await screen.findByText("1 matching tasks. Complete results are paged in blocks of 100.");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Add to plan" })).toBeEnabled();
});
it("S01 initial loading: Review shows a loading state, never No unfinished review or an enabled Start", async () => {
  const snapshot = deferred<PlanningSnapshot>();
  vi.mocked(m3Api.day).mockReturnValueOnce(snapshot.promise);
  mountReview();
  expect(screen.getByRole("region", { name: "weekly review" })).toHaveAttribute("aria-busy", "true");
  expect(screen.getByText(/^Loading /)).toBeInTheDocument();
  expect(screen.queryByText(/No unfinished/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Start (weekly )?review/ })).not.toBeInTheDocument();
  await act(async () => snapshot.resolve(snapshotFor(today)));
  await screen.findByText(/No unfinished weekly review/);
  expect(screen.getByRole("button", { name: "Start weekly review" })).toBeEnabled();
});
it("S01 initial loading: a failed first Review read offers only a retry and never No unfinished review, Start or Finish", async () => {
  vi.mocked(m3Api.day).mockRejectedValueOnce(failure("DATABASE_BUSY", "notApplicable"));
  mountReview();
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Cue's data is busy. Try again in a moment.");
  expect(screen.queryByText(/No unfinished/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Start (weekly )?review/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Finish/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Refresh review" })).toBeEnabled();
  await userEvent.click(screen.getByRole("button", { name: "Refresh review" }));
  await screen.findByText(/^No unfinished weekly review\./);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Start weekly review" })).toBeEnabled();
});
it("S01 initial loading: the shell keeps capture and navigation unavailable until the first canonical read arrives", async () => {
  const first = deferred<Browse>();
  vi.mocked(m2Api.browse).mockReturnValueOnce(first.promise);
  render(<App />);
  expect(screen.getByRole("status")).toHaveTextContent("Opening your tasks...");
  expect(screen.getByLabelText("Add to Inbox")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Add to Inbox" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Today" })).toBeDisabled();
  expect(screen.queryByText("A clear place to start.")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Retry opening tasks" })).not.toBeInTheDocument();
  await act(async () => first.resolve(browseFor(inboxQuery, null)));
  await waitFor(() => expect(screen.getByRole("button", { name: "Add to Inbox" })).toBeEnabled());
  expect(screen.getByLabelText("Add to Inbox")).toBeEnabled();
  expect(m2Api.mutate).not.toHaveBeenCalled();
});
it("S01 initial loading: Backup never claims an empty recovery list while the list is still loading", async () => {
  const copies = deferred<Recovery[]>();
  vi.mocked(m2Api.recoveries).mockReturnValueOnce(copies.promise);
  mountBackup();
  expect(screen.getByText(/Recovery copies have not been loaded/)).toBeInTheDocument();
  expect(screen.queryByText("No recovery copies yet.")).not.toBeInTheDocument();
  await act(async () => copies.resolve([]));
  await screen.findByText("No recovery copies yet.");
});

// ---------------------------------------------------------------- S02 Empty day/queue
it("S02 empty day: Today with no saved selections says so, offers Plan day and chooses nothing automatically", async () => {
  w.tasks = [checkupTask];
  w.attention.deadlines = [summaryOf(uid(7), "Overdue invoice", { dueOn: "2026-12-05" })];
  const onPlan = vi.fn();
  mountToday({ onPlan });
  const user = userEvent.setup();
  await screen.findByText("Nothing chosen for today. Your Inbox and overdue work are still available.");
  expect(screen.getByText(/^0 saved reservations across all plan sections/)).toBeInTheDocument();
  expect(screen.queryByText(/clear place to start|No tasks/i)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Plan day" }));
  expect(onPlan).toHaveBeenCalledWith(today);
  await user.click(screen.getByRole("button", { name: "Deadline attention" }));
  await screen.findByRole("button", { name: "Overdue invoice" });
  expect(screen.getByText("Nothing chosen for today. Your Inbox and overdue work are still available.")).toBeInTheDocument();
  expect(screen.getByText(/^0 saved reservations across all plan sections/)).toBeInTheDocument();
});
it("S02 empty queue: Today with chosen work but an empty section reports the section, never an empty day", async () => {
  w.tasks = [waitingTask];
  w.days[today] = { budgetMinutes: null, entries: entriesOf(waitingTask), revision: 1 };
  mountToday();
  await screen.findByText("No items in Ready.");
  expect(screen.queryByText(/Nothing chosen for today/)).not.toBeInTheDocument();
  expect(screen.getByText(/^1 saved reservations across all plan sections/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Waiting" }));
  await screen.findByRole("button", { name: "Review notes" });
  expect(screen.queryByText(/No items in|Nothing chosen/)).not.toBeInTheDocument();
});
it("S02 empty day: Planner with nothing chosen offers the picker and keeps zero chosen distinct from zero matching tasks", async () => {
  w.tasks = [checkupTask];
  const first = mountPlanner();
  await screen.findByText("Chosen work — complete ordered vector (0)");
  await screen.findByText("1 matching tasks. Complete results are paged in blocks of 100.");
  expect(screen.getByRole("button", { name: "Add to plan" })).toBeEnabled();
  expect(screen.getByText("Saved plan loaded. An explicit no-change save is allowed.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save plan" })).toBeEnabled();
  first.unmount();
  w.tasks = [];
  mountPlanner();
  await screen.findByText("Chosen work — complete ordered vector (0)");
  await screen.findByText("0 matching tasks. Complete results are paged in blocks of 100.");
  expect(screen.queryByRole("button", { name: /Add to plan/ })).not.toBeInTheDocument();
});
it("S02 empty queue: Review separates no unfinished run, an empty step and a nothing-remaining run without claiming completion", async () => {
  const finished = runOf({ state: "finished", closedAt: stamp, anchorOn: "2026-11-30", revision: 5 });
  w.review = { run: finished, candidates: [] };
  const first = mountReview();
  await screen.findByText(/^No unfinished weekly review\./);
  expect(screen.getByText("Previous review: finished, anchored 2026-11-30. Saved actions remain.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Start weekly review" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: /^Finish/ })).not.toBeInTheDocument();
  first.unmount();
  const run = runOf();
  vi.mocked(m3Api.day).mockResolvedValue(snapshotOf({ reviewRuns: [run] }));
  vi.mocked(m3Api.review).mockResolvedValue(reviewOf([], { run, remainingEntities: 2, steps: [countsOf(0), countsOf(2), countsOf(0), countsOf(0), countsOf(0), countsOf(0)] }));
  const second = mountReview();
  await screen.findByText("No remaining candidates in this step. Other steps may still need review.");
  expect(screen.getByRole("button", { name: "Finish with 2 items left to review" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Finish review" })).not.toBeInTheDocument();
  second.unmount();
  vi.mocked(m3Api.review).mockResolvedValue(reviewOf([], { run, remainingEntities: 0 }));
  mountReview();
  await screen.findByRole("button", { name: "Finish review" });
  expect(screen.getByText("0 distinct items still have at least one remaining category across this review.")).toBeInTheDocument();
  expect(screen.queryByText(/Previous review|Inbox zero|all done|finished/i)).not.toBeInTheDocument();
});
it("S02 empty queue: Waiting and Someday views say there is no such work and never show the Inbox empty state", async () => {
  const user = await startApp();
  await screen.findByText("A clear place to start.");
  await user.click(screen.getByRole("button", { name: /^Waiting/ }));
  await screen.findByText("No live waiting tasks.");
  expect(screen.queryByText("A clear place to start.")).not.toBeInTheDocument();
  expect(screen.queryByText(/No tasks match/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /^Someday/ }));
  await screen.findByText("No Someday tasks. Deferring never changes a real deadline.");
  expect(screen.queryByText("No live waiting tasks.")).not.toBeInTheDocument();
  expect(screen.queryByText("A clear place to start.")).not.toBeInTheDocument();
});

// ---------------------------------------------------------------- S03 Filtered no results
it("S03 filtered no results: Today says No matches in Waiting, keeps the active search and true whole-plan totals, and clears", async () => {
  w.tasks = [draftTask, waitingTask, checkupTask];
  w.days[today] = { budgetMinutes: null, entries: entriesOf(draftTask, waitingTask, checkupTask), revision: 1 };
  mountToday();
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Waiting" }));
  await screen.findByRole("button", { name: "Review notes" });
  const totals = "3 saved reservations across all plan sections; filters do not change these totals.";
  expect(screen.getByText(totals)).toBeInTheDocument();
  await user.type(screen.getByLabelText("Search title or notes in this section"), "zzz");
  await user.click(screen.getByRole("button", { name: "Search section" }));
  await screen.findByText("No matches in Waiting.");
  expect(screen.getByLabelText("Search title or notes in this section")).toHaveValue("zzz");
  expect(screen.getByText(totals)).toBeInTheDocument();
  expect(screen.queryByText(/Nothing chosen/)).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Waiting (0)" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Clear search" }));
  await screen.findByRole("button", { name: "Review notes" });
  expect(screen.queryByText("No matches in Waiting.")).not.toBeInTheDocument();
  expect(screen.getByText(totals)).toBeInTheDocument();
});
it("S03 filtered no results: Planner picker shows its active filters, clears them and leaves the chosen draft untouched", async () => {
  w.tasks = [draftTask, checkupTask];
  const p = props();
  mountPlanner(p);
  const user = userEvent.setup();
  await choose(user, "Draft checklist");
  await user.type(screen.getByLabelText("Search title or notes to choose work"), "zzz");
  await user.selectOptions(screen.getByLabelText("Picker work mode"), "waiting");
  await user.click(screen.getByRole("button", { name: "Search picker" }));
  await screen.findByText("0 matching tasks. Complete results are paged in blocks of 100.");
  expect(screen.getByLabelText("Search title or notes to choose work")).toHaveValue("zzz");
  expect(screen.getByLabelText("Picker work mode")).toHaveValue("waiting");
  expect(screen.getByText("Chosen work — complete ordered vector (1)")).toBeInTheDocument();
  expect(screen.getByText("● Not saved")).toBeInTheDocument();
  expect(screen.getByText(/^0 saved reservations across all plan sections/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Clear picker filters" }));
  await screen.findByText("2 matching tasks. Complete results are paged in blocks of 100.");
  expect(screen.getByLabelText("Search title or notes to choose work")).toHaveValue("");
  expect(screen.getByLabelText("Picker work mode")).toHaveValue("any");
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({
    plans: [{ date: today, budgetMinutes: null, entries: [{ taskId: draftTask.id, focus: false }] }] }) }), expect.any(Function));
});
it("S03 filtered no results: Review says No matches in this step, keeps the before-search counts and clears the search", async () => {
  const first = summaryOf(uid(10), "Plan the offsite"), second = summaryOf(uid(11), "Send the invoice");
  w.review = { run: runOf(), candidates: [candidateOf(first), candidateOf(second)] };
  mountReview();
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: "Plan the offsite" });
  const counts = "2 current candidates; 0 reviewed; 2 remaining before search.";
  expect(screen.getByText(counts)).toBeInTheDocument();
  await user.type(screen.getByLabelText("Search this review step"), "zzz");
  await user.click(screen.getByRole("button", { name: "Search review" }));
  await screen.findByText("No matches in this step.");
  expect(screen.getByLabelText("Search this review step")).toHaveValue("zzz");
  expect(screen.getByText(counts)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Finish with 2 items left to review" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Clear review search" }));
  await screen.findByRole("heading", { name: "Send the invoice" });
  expect(screen.queryByText("No matches in this step.")).not.toBeInTheDocument();
});
it("S03 filtered no results: a filtered Waiting view names the empty result, shows the active filter and keeps true view totals", async () => {
  w.tasks = [waitingTask, summaryOf(uid(4), "Chase quote", { workMode: "waiting", waitingReason: "Quote pending", followUpOn: null })];
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: /^Waiting/ }));
  await screen.findByRole("button", { name: "Review notes" });
  expect(screen.getByRole("button", { name: "Waiting 2" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Filters" }));
  await user.selectOptions(screen.getByLabelText("Follow-up filter"), "due");
  await screen.findByRole("heading", { name: "No tasks match this view and its filters." });
  expect(screen.getByRole("button", { name: "Remove filter: Follow-up: due" })).toHaveTextContent("Follow-up: due");
  expect(screen.queryByText("No live waiting tasks.")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Waiting 2" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  await screen.findByRole("button", { name: "Review notes" });
  expect(screen.queryByRole("heading", { name: "No tasks match this view and its filters." })).not.toBeInTheDocument();
});

// ---------------------------------------------------------------- S04 Dirty
it("S04 dirty: a dirty Planner shows Not saved with Save and Cancel and uses the common navigation guard", async () => {
  w.tasks = [draftTask];
  const user = await startApp();
  await openPlanner(user);
  await choose(user, "Draft checklist");
  expect(screen.getByRole("button", { name: "Save plan" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Cancel plan" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Planning settings" }));
  const guard = screen.getByRole("dialog");
  expect(within(guard).getByRole("heading", { name: "Save your changes before leaving?" })).toBeInTheDocument();
  expect(guard).toHaveTextContent("Finish the active plan, settings, group edit or import preview first, or explicitly discard it.");
  expect(within(guard).getByRole("button", { name: "Save and continue" })).toBeDisabled();
  await user.click(within(guard).getByRole("button", { name: "Keep editing" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByText("Chosen work — complete ordered vector (1)")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Cancel plan" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("Discard unsaved plan?");
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Discard plan draft" }));
  await screen.findByRole("region", { name: "Today plan" });
  expect(m2Api.mutate).not.toHaveBeenCalled();
});
it("S04 dirty: Planning settings shows Not saved, never autosaves and asks before Cancel discards the draft", async () => {
  const onCancel = vi.fn();
  const p = props({ confirm: vi.fn() });
  render(<PlanningSettings {...p} settings={w.settings} epoch={epoch} onCancel={onCancel} />);
  expect(screen.queryByText("● Not saved")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText(/Focus target/), { target: { value: "4" } });
  expect(screen.getByText("● Not saved")).toBeInTheDocument();
  expect(p.onDirty).toHaveBeenLastCalledWith(true);
  expect(p.onMutation).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Save planning settings" })).toBeEnabled();
  await userEvent.click(screen.getByRole("button", { name: "Cancel settings" }));
  expect(p.confirm).toHaveBeenCalledWith("Discard settings draft?", "Only acknowledged settings persist.", "Discard settings draft", expect.any(Function));
  expect(onCancel).not.toHaveBeenCalled();
  expect(screen.getByLabelText(/Focus target/)).toHaveValue("4");
  await act(async () => vi.mocked(p.confirm).mock.calls[0][3]());
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText(/Focus target/)).toHaveValue("3");
  expect(screen.queryByText("● Not saved")).not.toBeInTheDocument();
});
it("S04 dirty: a Review follow-up draft shows Not saved, blocks other actions and steps, and can be cancelled", async () => {
  const task = summaryOf(uid(20), "Chase the quote", { workMode: "waiting", waitingReason: "Quote pending", followUpOn: "2026-12-10" });
  const waiting = { kind: "waiting", label: "Waiting", date: null, ageDays: null, threshold: null, clockWarning: false };
  w.review = { run: runOf({ step: 2 }), candidates: [candidateOf(task, { reasons: [waiting] })] };
  const p = props();
  mountReview(p);
  const input = await screen.findByLabelText(/Change follow-up/);
  expect(screen.queryByText(/^Not saved:/)).not.toBeInTheDocument();
  fireEvent.change(input, { target: { value: "2026-12-12" } });
  expect(screen.getByText(/^Not saved: finish or cancel the follow-up draft/)).toBeInTheDocument();
  expect(p.onDirty).toHaveBeenLastCalledWith(true);
  expect(screen.getByRole("button", { name: "Keep / acknowledge" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Archive" })).toBeDisabled();
  expect(screen.getByRole("button", { name: /^Finish with/ })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Start fresh" })).toBeDisabled();
  for (const step of within(screen.getByRole("navigation", { name: "Review steps" })).getAllByRole("button")) expect(step).toBeDisabled();
  expect(screen.getByRole("button", { name: "Save follow-up and acknowledge" })).toBeEnabled();
  expect(p.onMutation).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Cancel follow-up draft" }));
  expect(input).toHaveValue("2026-12-10");
  expect(screen.queryByText(/^Not saved:/)).not.toBeInTheDocument();
  expect(p.onDirty).toHaveBeenLastCalledWith(false);
  expect(screen.getByRole("button", { name: /^Finish with/ })).toBeEnabled();
});
it("S04 dirty: editing the work-mode fields marks the editor dirty and Back to tasks asks before discarding", async () => {
  w.tasks = [draftTask];
  const user = await startApp();
  await user.click(await screen.findByRole("button", { name: "Draft checklist" }));
  await screen.findByRole("heading", { name: "Task details" });
  await user.selectOptions(screen.getByLabelText("Work mode (separate from status)"), "waiting");
  await user.type(screen.getByLabelText("Blocking reason (required, plain text)"), "Waiting for the vendor");
  await user.click(screen.getByRole("button", { name: "Back to tasks" }));
  const guard = screen.getByRole("dialog");
  expect(guard).toHaveTextContent("Save your task edits before returning?");
  expect(m2Api.mutate).not.toHaveBeenCalled();
  await user.click(within(guard).getByRole("button", { name: "Keep editing" }));
  expect(screen.getByLabelText("Blocking reason (required, plain text)")).toHaveValue("Waiting for the vendor");
  expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Back to tasks" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Discard changes" }));
  await waitFor(() => expect(screen.queryByLabelText("Work mode (separate from status)")).not.toBeInTheDocument());
  expect(m2Api.mutate).not.toHaveBeenCalled();
});
it("S04 dirty: a selected backup preview is guarded like any unsaved work and discarding it revokes the selection", async () => {
  const selection = selectionOf();
  vi.mocked(m2Api.choose).mockResolvedValue(selection);
  vi.mocked(m2Api.preview).mockResolvedValue(previewOf());
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: "Backup & restore" }));
  await user.click(screen.getByRole("button", { name: "Choose backup" }));
  await screen.findByRole("button", { name: "Create recovery copy and merge" });
  await user.click(screen.getByRole("button", { name: "Today" }));
  const guard = screen.getByRole("dialog");
  expect(guard).toHaveTextContent("Finish the active plan, settings, group edit or import preview first, or explicitly discard it.");
  expect(within(guard).getByRole("button", { name: "Save and continue" })).toBeDisabled();
  await user.click(within(guard).getByRole("button", { name: "Discard changes" }));
  await screen.findByRole("region", { name: "Today plan" });
  expect(m2Api.cancel).toHaveBeenCalledWith(selection.token);
  expect(m2Api.mutate).not.toHaveBeenCalled();
});

// ---------------------------------------------------------------- S05 Saving
it("S05 saving: Planner gates repeated writes and navigation while its save is in flight and keeps the prior plan and draft", async () => {
  w.tasks = [draftTask];
  const user = await startApp();
  await openPlanner(user);
  await choose(user, "Draft checklist");
  const save = deferred<Ack>();
  vi.mocked(m2Api.mutate).mockReturnValueOnce(save.promise);
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Saving changes...")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save plan" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Cancel plan" })).toBeDisabled();
  expect(screen.getByLabelText(/Full-day capacity/)).toBeDisabled();
  expect(screen.getByRole("checkbox", { name: "Focus pick" })).toBeDisabled();
  for (const name of ["Planning settings", "Today", "Weekly review"]) expect(screen.getByRole("button", { name })).toBeDisabled();
  fireEvent.keyDown(document, { key: "s", ctrlKey: true });
  fireEvent.submit(screen.getByRole("button", { name: "Save plan" }).closest("form")!);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByText(/^0 saved reservations across all plan sections/)).toBeInTheDocument();
  expect(screen.getByText("Chosen work — complete ordered vector (1)")).toBeInTheDocument();
  expect(screen.getByText("● Not saved")).toBeInTheDocument();
  expect(screen.queryByText(/Plan saved|Change saved/)).not.toBeInTheDocument();
  await act(async () => save.resolve(await commit(vi.mocked(m2Api.mutate).mock.calls[0][0])));
  await screen.findByText("Plan saved for 2026-12-07.");
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
});
it("S05 saving: Planning settings freeze their draft and navigation while the save is in flight", async () => {
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: "Planning settings" }));
  const focus = await screen.findByLabelText(/Focus target/);
  fireEvent.change(focus, { target: { value: "4" } });
  const save = deferred<Ack>();
  vi.mocked(m2Api.mutate).mockReturnValueOnce(save.promise);
  await user.click(screen.getByRole("button", { name: "Save planning settings" }));
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Saving changes...")).toBeInTheDocument();
  expect(focus).toBeDisabled();
  expect(screen.getByRole("button", { name: "Save planning settings" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Cancel settings" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Today" })).toBeDisabled();
  fireEvent.keyDown(document, { key: "s", ctrlKey: true });
  fireEvent.submit(focus.closest("form")!);
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(focus).toHaveValue("4");
  expect(screen.getByText("● Not saved")).toBeInTheDocument();
  expect(screen.queryByText(/saved on this device/)).not.toBeInTheDocument();
  await act(async () => save.resolve(await commit(vi.mocked(m2Api.mutate).mock.calls[0][0])));
  await screen.findByText("Planning settings saved on this device.");
  expect(focus).toBeEnabled();
  expect(focus).toHaveValue("4");
});
it("S05 saving: Review gates every other action and step while an acknowledgement is in flight", async () => {
  const first = summaryOf(uid(10), "First candidate"), second = summaryOf(uid(11), "Second candidate");
  w.review = { run: runOf(), candidates: [candidateOf(first), candidateOf(second)] };
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: "Weekly review" }));
  const keep = await screen.findAllByRole("button", { name: "Keep / acknowledge" });
  const save = deferred<Ack>();
  vi.mocked(m2Api.mutate).mockReturnValueOnce(save.promise);
  await user.click(keep[0]);
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Saving changes...")).toBeInTheDocument();
  for (const button of screen.getAllByRole("button", { name: "Keep / acknowledge" })) expect(button).toBeDisabled();
  expect(screen.getByRole("button", { name: "Finish with 2 items left to review" })).toBeDisabled();
  for (const step of within(screen.getByRole("navigation", { name: "Review steps" })).getAllByRole("button")) expect(step).toBeDisabled();
  expect(screen.getByRole("heading", { name: "First candidate" })).toBeInTheDocument();
  expect(screen.queryByText(/^Reviewed “/)).not.toBeInTheDocument();
  await act(async () => save.resolve(await commit(vi.mocked(m2Api.mutate).mock.calls[0][0])));
  await screen.findByText("Reviewed “First candidate”. 1 remaining in this step.");
  expect(screen.queryByRole("heading", { name: "First candidate" })).not.toBeInTheDocument();
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
});
it("S05 saving: a Backup restore says it is creating a verified recovery copy and freezes the preview while it runs", async () => {
  vi.mocked(m2Api.choose).mockResolvedValue(selectionOf());
  vi.mocked(m2Api.preview).mockResolvedValue(previewOf());
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: "Backup & restore" }));
  await user.click(screen.getByRole("button", { name: "Choose backup" }));
  const apply = await screen.findByRole("button", { name: "Create recovery copy and merge" });
  vi.mocked(m2Api.mutate).mockReturnValueOnce(new Promise<Ack>(() => {}));
  await user.click(apply);
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Creating a verified recovery copy, then applying the reviewed restore...")).toBeInTheDocument();
  for (const name of ["Create recovery copy and merge", "Cancel import", "Choose backup", "Refresh preview", "Today"]) expect(screen.getByRole("button", { name })).toBeDisabled();
  fireEvent.click(apply);
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Restore committed/)).not.toBeInTheDocument();
});

it("S05 saving: the editor freezes its work-mode draft while the save is in flight and claims nothing saved before the acknowledgement", async () => {
  w.tasks = [draftTask];
  const user = await startApp();
  await waitingDraft(user);
  const save = deferred<Ack>();
  vi.mocked(m2Api.mutate).mockReturnValueOnce(save.promise);
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(m2Api.mutate).toHaveBeenCalledWith(expect.objectContaining({ command: "update_task", request: expect.objectContaining({
    task: expect.objectContaining({ workMode: "waiting", waitingReason: "Waiting for the vendor" }) }) }));
  expect(screen.getByText("Saving changes...")).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Task details" })).toHaveAttribute("aria-busy", "true");
  expect(screen.getByLabelText("Work mode (separate from status)")).toBeDisabled();
  expect(screen.getByLabelText("Blocking reason (required, plain text)")).toBeDisabled();
  expect(screen.getByLabelText("Blocking reason (required, plain text)")).toHaveValue("Waiting for the vendor");
  for (const name of ["Save changes", "Back to tasks", "Cancel"]) expect(screen.getByRole("button", { name })).toBeDisabled();
  fireEvent.keyDown(document, { key: "s", ctrlKey: true });
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Change saved on this device.")).not.toBeInTheDocument();
  await act(async () => save.resolve(await commit(vi.mocked(m2Api.mutate).mock.calls[0][0])));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Change saved on this device."));
  expect(screen.getByLabelText("Blocking reason (required, plain text)")).toBeEnabled();
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
});

// ---------------------------------------------------------------- S06 Saved
it("S06 saved: Planner says the plan is saved only after the native acknowledgement and then re-reads it", async () => {
  w.tasks = [draftTask];
  let acknowledge!: () => void;
  const p = props({ onMutation: vi.fn((_intent, done) => { acknowledge = () => done({} as Ack); }) });
  mountPlanner(p);
  const user = userEvent.setup();
  await choose(user, "Draft checklist");
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  expect(p.onMutation).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Plan saved/)).not.toBeInTheDocument();
  expect(screen.getByText("● Not saved")).toBeInTheDocument();
  const reads = vi.mocked(m3Api.day).mock.calls.length;
  w.generation++;
  w.days[today] = { budgetMinutes: null, entries: entriesOf(draftTask), revision: 1 };
  await act(async () => acknowledge());
  await screen.findByText("Plan saved for 2026-12-07.");
  await screen.findByText("Saved plan loaded. An explicit no-change save is allowed.");
  expect(screen.getByText(/^1 saved reservations across all plan sections/)).toBeInTheDocument();
  expect(vi.mocked(m3Api.day).mock.calls.length).toBeGreaterThan(reads);
});
it("S06 saved: a plan that moved a task announces the updated source date", async () => {
  const source = "2026-12-06";
  w.tasks = [draftTask];
  w.days[source] = { budgetMinutes: 90, entries: [{ taskId: draftTask.id, focus: true }], revision: 3 };
  let acknowledge!: () => void;
  const p = props({ onMutation: vi.fn((_intent, done) => { acknowledge = () => done({} as Ack); }) });
  mountPlanner(p);
  const user = userEvent.setup();
  await choose(user, "Draft checklist");
  await screen.findByText("Move from 2026-12-06 to 2026-12-07. Both dates save atomically.");
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({
    moves: [{ taskId: draftTask.id, fromDate: source, toDate: today }] }) }), expect.any(Function));
  expect(screen.queryByText(/Plan saved/)).not.toBeInTheDocument();
  await act(async () => acknowledge());
  await screen.findByText("Plan saved for 2026-12-07; source plan 2026-12-06 updated atomically.");
});
it("S06 saved: Planning settings announce the save only after native acknowledgement and refresh, with the guarded request", async () => {
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: "Planning settings" }));
  fireEvent.change(await screen.findByLabelText(/Focus target/), { target: { value: "4" } });
  await user.click(screen.getByRole("button", { name: "Save planning settings" }));
  await screen.findByText("Planning settings saved on this device.");
  expect(m2Api.mutate).toHaveBeenCalledWith(expect.objectContaining({ command: "save_planning_settings",
    request: expect.objectContaining({ expectedGeneration: 1, expectedRevision: 1, focusTarget: 4, wipLimit: 3, staleAfterDays: 7 }) }));
  expect(screen.getByLabelText(/Focus target/)).toHaveValue("4");
  expect(screen.queryByText("● Not saved")).not.toBeInTheDocument();
  expect(w.settings.focusTarget).toBe(4);
});
it("S06 saved: a Review-embedded plan save acknowledges the candidate only after native commit and then returns to the review", async () => {
  const task = summaryOf(uid(30), "Known effort", { estimateMinutes: 45 });
  w.tasks = [task];
  w.review = { run: runOf(), candidates: [candidateOf(task)] };
  let acknowledge!: () => void;
  const p = props({ onMutation: vi.fn((_intent, done) => { acknowledge = () => done({} as Ack); }) });
  mountReview(p);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Plan deliberately" }));
  await screen.findByText(/Chosen work — complete ordered vector \(1\)/);
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  await waitFor(() => expect(p.onMutation).toHaveBeenCalledTimes(1));
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ command: "apply_review_action",
    request: expect.objectContaining({ entityId: task.id, action: expect.objectContaining({ kind: "plan" }) }) }), expect.any(Function));
  expect(screen.queryByText("Plan saved and review candidate acknowledged.")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save plan" })).toBeInTheDocument();
  await act(async () => acknowledge());
  await screen.findByText("Plan saved and review candidate acknowledged.");
  expect(screen.queryByRole("button", { name: "Save plan" })).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Weekly review" })).toBeInTheDocument();
});

it("S06 saved: the editor reports the save only after the native acknowledgement and then shows the re-read Waiting fields and counts", async () => {
  w.tasks = [draftTask];
  const user = await startApp();
  await waitingDraft(user);
  const save = deferred<Ack>();
  vi.mocked(m2Api.mutate).mockReturnValueOnce(save.promise);
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(screen.queryByText("Change saved on this device.")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Waiting 0" })).toBeInTheDocument();
  await act(async () => save.resolve(await commit(vi.mocked(m2Api.mutate).mock.calls[0][0])));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Change saved on this device."));
  expect(screen.getByRole("button", { name: "Waiting 1" })).toBeInTheDocument();
  expect(screen.getByLabelText("Work mode (separate from status)")).toHaveValue("waiting");
  expect(screen.getByLabelText("Blocking reason (required, plain text)")).toHaveValue("Waiting for the vendor");
  expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
});
it("S06 saved: a restore reports its result only after the native acknowledgement and then reloads the recovery copies", async () => {
  const user = await startApp();
  const apply = await openBackupPreview(user);
  const done = deferred<Ack>();
  vi.mocked(m2Api.mutate).mockReturnValueOnce(done.promise);
  const reads = vi.mocked(m2Api.recoveries).mock.calls.length;
  await user.click(apply);
  const intent = vi.mocked(m2Api.mutate).mock.calls[0][0];
  expect(intent).toMatchObject({ command: "apply_import", request: { planId: uid(501), expectedGeneration: 1, confirmation: null } });
  expect(screen.queryByText(/Restore committed/)).not.toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Import preview" })).toBeInTheDocument();
  await act(async () => done.resolve(await commit(intent)));
  await screen.findByText(/^Restore committed: 0 added, 0 updated, 0 unchanged, 0 kept local, 0 removed\. Recovery copy: /);
  expect(screen.queryByRole("region", { name: "Import preview" })).not.toBeInTheDocument();
  expect(vi.mocked(m2Api.recoveries).mock.calls.length).toBeGreaterThan(reads);
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
});

// ---------------------------------------------------------------- S07 Known not committed
it("S07 known not committed: Planner keeps the draft, shows error details and retries the exact same operation", async () => {
  w.tasks = [draftTask];
  const user = await startApp();
  await openPlanner(user);
  await choose(user, "Draft checklist");
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("DISK_FULL", "notCommitted")).mockRejectedValueOnce(failure("DISK_FULL", "notCommitted"));
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  await screen.findByRole("heading", { name: "This action couldn't finish. Your draft is still here." });
  expect(screen.getByText("There isn't enough space to save. Your draft is still here.")).toBeInTheDocument();
  const details = within(screen.getByText("Technical details").closest("details")!);
  expect(details.getByText("DISK_FULL")).toBeInTheDocument();
  expect(details.getByText("notCommitted")).toBeInTheDocument();
  expect(screen.queryByText(/Plan saved|Change saved/)).not.toBeInTheDocument();
  expect(screen.getByText("Chosen work — complete ordered vector (1)")).toBeInTheDocument();
  expect(screen.getByText("● Not saved")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save plan" })).toBeEnabled();
  expect(screen.getByRole("checkbox", { name: "Focus pick" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Keep editing" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Retry same operation" }));
  await waitFor(() => expect(m2Api.mutate).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByRole("button", { name: "Retry same operation" })).toBeEnabled());
  expect(vi.mocked(m2Api.mutate).mock.calls[1][0]).toEqual(vi.mocked(m2Api.mutate).mock.calls[0][0]);
  await user.click(screen.getByRole("checkbox", { name: "Focus pick" }));
  expect(screen.queryByRole("button", { name: "Retry same operation" })).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "This action couldn't finish. Your draft is still here." })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  await screen.findByText("Plan saved for 2026-12-07.");
  const [original, , edited] = vi.mocked(m2Api.mutate).mock.calls.map(call => call[0]);
  expect(edited.request.context.operationId).not.toBe(original.request.context.operationId);
  expect(edited).toMatchObject({ command: "save_day_plan", request: { plans: [{ entries: [{ taskId: draftTask.id, focus: true }] }] } });
});
it("S07 known not committed: Planning settings keep the typed values and offer a manual retry of the same operation", async () => {
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: "Planning settings" }));
  const focus = await screen.findByLabelText(/Focus target/);
  fireEvent.change(focus, { target: { value: "4" } });
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("DATABASE_BUSY", "notCommitted"));
  await user.click(screen.getByRole("button", { name: "Save planning settings" }));
  await screen.findByRole("heading", { name: "This action couldn't finish. Your draft is still here." });
  expect(screen.getByText("Cue's data is busy. Try again in a moment.")).toBeInTheDocument();
  expect(focus).toHaveValue("4");
  expect(focus).toBeEnabled();
  expect(screen.getByText("● Not saved")).toBeInTheDocument();
  expect(screen.queryByText(/saved on this device/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Retry same operation" }));
  await screen.findByText("Planning settings saved on this device.");
  const [first, second] = vi.mocked(m2Api.mutate).mock.calls.map(call => call[0]);
  expect(second).toEqual(first);
  expect(second.request.context.operationId).toBe(first.request.context.operationId);
});
it("S07 known not committed: a failed Review follow-up save keeps the typed date and the candidate, and retries the same operation", async () => {
  const task = summaryOf(uid(20), "Chase the quote", { workMode: "waiting", waitingReason: "Quote pending", followUpOn: "2026-12-10" });
  w.review = { run: runOf({ step: 2 }), candidates: [candidateOf(task)] };
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: "Weekly review" }));
  const input = await screen.findByLabelText(/Change follow-up/);
  fireEvent.change(input, { target: { value: "2026-12-14" } });
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("DATABASE_BUSY", "notCommitted"));
  await user.click(screen.getByRole("button", { name: "Save follow-up and acknowledge" }));
  await screen.findByRole("heading", { name: "This action couldn't finish. Your draft is still here." });
  expect(input).toHaveValue("2026-12-14");
  expect(screen.getByText(/^Not saved: finish or cancel the follow-up draft/)).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Chase the quote" })).toBeInTheDocument();
  expect(screen.queryByText(/^Reviewed “/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Retry same operation" }));
  await screen.findByText("Reviewed “Chase the quote”. 0 remaining in this step.");
  const [first, second] = vi.mocked(m2Api.mutate).mock.calls.map(call => call[0]);
  expect(second).toEqual(first);
  expect(first).toMatchObject({ command: "apply_review_action", request: { action: { kind: "defer", choice: "follow_up", followUpOn: "2026-12-14" } } });
});

it("S07 known not committed: the editor keeps its work-mode draft, shows error details and retries the exact same operation until edited", async () => {
  w.tasks = [draftTask];
  const user = await startApp();
  await waitingDraft(user);
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("DATABASE_BUSY", "notCommitted")).mockRejectedValueOnce(failure("DATABASE_BUSY", "notCommitted"));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByRole("heading", { name: "This action couldn't finish. Your draft is still here." });
  expect(screen.getByText("Cue's data is busy. Try again in a moment.")).toBeInTheDocument();
  const details = within(screen.getByText("Technical details").closest("details")!);
  expect(details.getByText("DATABASE_BUSY")).toBeInTheDocument();
  expect(details.getByText("notCommitted")).toBeInTheDocument();
  expect(screen.getByLabelText("Work mode (separate from status)")).toHaveValue("waiting");
  expect(screen.getByLabelText("Blocking reason (required, plain text)")).toHaveValue("Waiting for the vendor");
  expect(screen.getByLabelText("Blocking reason (required, plain text)")).toBeEnabled();
  expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Keep editing" })).toBeEnabled();
  expect(screen.queryByText("Change saved on this device.")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Retry same operation" }));
  await waitFor(() => expect(m2Api.mutate).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByRole("button", { name: "Retry same operation" })).toBeEnabled());
  expect(vi.mocked(m2Api.mutate).mock.calls[1][0]).toEqual(vi.mocked(m2Api.mutate).mock.calls[0][0]);
  await user.type(screen.getByLabelText("Blocking reason (required, plain text)"), "!");
  expect(screen.queryByRole("button", { name: "Retry same operation" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Change saved on this device."));
  const [first, , edited] = vi.mocked(m2Api.mutate).mock.calls.map(call => call[0]);
  expect(edited.request.context.operationId).not.toBe(first.request.context.operationId);
  expect(edited).toMatchObject({ command: "update_task", request: { task: { workMode: "waiting", waitingReason: "Waiting for the vendor!" } } });
});
it("S07 known not committed: a failed restore keeps the reviewed preview, says nothing was imported and retries the exact same operation", async () => {
  const user = await startApp();
  await openBackupPreview(user);
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("RECOVERY_COPY_FAILED", "notCommitted"));
  await user.click(screen.getByRole("button", { name: "Create recovery copy and merge" }));
  await screen.findByRole("heading", { name: "The import did not commit. Your prior data is unchanged." });
  expect(screen.getByText("Couldn't create the recovery copy. Nothing was imported.")).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Import preview" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Create recovery copy and merge" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Cancel import" })).toBeEnabled();
  expect(screen.queryByText(/Restore committed/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Retry same operation" }));
  await screen.findByText(/^Restore committed:/);
  const [first, second] = vi.mocked(m2Api.mutate).mock.calls.map(call => call[0]);
  expect(second).toEqual(first);
  expect(second.request.context.operationId).toBe(first.request.context.operationId);
});

it("S07 known not committed: editing the settings draft after a failure withdraws the old retry and saves under a new operation id", async () => {
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: "Planning settings" }));
  const focus = await screen.findByLabelText(/Focus target/);
  fireEvent.change(focus, { target: { value: "4" } });
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("DATABASE_BUSY", "notCommitted"));
  await user.click(screen.getByRole("button", { name: "Save planning settings" }));
  await screen.findByRole("heading", { name: "This action couldn't finish. Your draft is still here." });
  fireEvent.change(focus, { target: { value: "5" } });
  expect(screen.queryByRole("button", { name: "Retry same operation" })).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "This action couldn't finish. Your draft is still here." })).not.toBeInTheDocument();
  expect(focus).toHaveValue("5");
  await user.click(screen.getByRole("button", { name: "Save planning settings" }));
  await screen.findByText("Planning settings saved on this device.");
  const [first, second] = vi.mocked(m2Api.mutate).mock.calls.map(call => call[0]);
  expect(second.request.context.operationId).not.toBe(first.request.context.operationId);
  expect(second).toMatchObject({ command: "save_planning_settings", request: { focusTarget: 5 } });
});
it("S07 known not committed: editing the Review follow-up after a failure withdraws the old retry and acknowledges under a new operation id", async () => {
  const task = summaryOf(uid(20), "Chase the quote", { workMode: "waiting", waitingReason: "Quote pending", followUpOn: "2026-12-10" });
  w.review = { run: runOf({ step: 2 }), candidates: [candidateOf(task)] };
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: "Weekly review" }));
  const input = await screen.findByLabelText(/Change follow-up/);
  fireEvent.change(input, { target: { value: "2026-12-14" } });
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("DATABASE_BUSY", "notCommitted"));
  await user.click(screen.getByRole("button", { name: "Save follow-up and acknowledge" }));
  await screen.findByRole("heading", { name: "This action couldn't finish. Your draft is still here." });
  fireEvent.change(input, { target: { value: "2026-12-15" } });
  expect(screen.queryByRole("button", { name: "Retry same operation" })).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "This action couldn't finish. Your draft is still here." })).not.toBeInTheDocument();
  expect(input).toHaveValue("2026-12-15");
  await user.click(screen.getByRole("button", { name: "Save follow-up and acknowledge" }));
  await screen.findByText("Reviewed “Chase the quote”. 0 remaining in this step.");
  const [first, second] = vi.mocked(m2Api.mutate).mock.calls.map(call => call[0]);
  expect(second.request.context.operationId).not.toBe(first.request.context.operationId);
  expect(second).toMatchObject({ command: "apply_review_action", request: { action: { kind: "defer", choice: "follow_up", followUpOn: "2026-12-15" } } });
});

// ---------------------------------------------------------------- S08 Outcome unknown
it("S08 outcome unknown: Planner freezes the exact intent and offers only a status check or the same-operation retry", async () => {
  w.tasks = [draftTask];
  const user = await startApp();
  await openPlanner(user);
  await choose(user, "Draft checklist");
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("TRANSPORT_ERROR", "unknown"));
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  await screen.findByRole("heading", { name: "We couldn't confirm this change." });
  expect(screen.getByText("Keep this exact intent unchanged. Check its receipt or retry the same operation, never a new one.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Check operation" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Retry same operation" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Keep editing" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save plan" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Cancel plan" })).toBeDisabled();
  expect(screen.getByLabelText(/Full-day capacity/)).toBeDisabled();
  expect(screen.getByRole("checkbox", { name: "Focus pick" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Remove from plan: Draft checklist" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Planning settings" })).toBeDisabled();
  expect(screen.getByText("Chosen work — complete ordered vector (1)")).toBeInTheDocument();
  fireEvent.keyDown(document, { key: "s", ctrlKey: true });
  fireEvent.keyDown(document, { key: "Escape" });
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByText(/Plan saved|Change saved/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Check operation" }));
  await screen.findByText("The operation did not commit. Your draft is retained; retry or edit it.");
  expect(screen.getByRole("button", { name: "Save plan" })).toBeEnabled();
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(m2Api.operation).toHaveBeenCalledWith(vi.mocked(m2Api.mutate).mock.calls[0][0].request.context);
});
it("S08 outcome unknown: a committed receipt settles the Planner as saved without sending the mutation again", async () => {
  w.tasks = [draftTask];
  const user = await startApp();
  await openPlanner(user);
  await choose(user, "Draft checklist");
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("TRANSPORT_ERROR", "unknown"));
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  await screen.findByRole("heading", { name: "We couldn't confirm this change." });
  const ack = await commit(vi.mocked(m2Api.mutate).mock.calls[0][0]);
  vi.mocked(m2Api.operation).mockResolvedValue({ status: "committed", ack, currentEpoch: epoch });
  await user.click(screen.getByRole("button", { name: "Check operation" }));
  await screen.findByText("Plan saved for 2026-12-07.");
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: "Retry same operation" })).not.toBeInTheDocument();
  await screen.findByText(/^1 saved reservations across all plan sections/);
});
it("S08 outcome unknown: Planning settings freeze their values and a same-operation retry reuses the operation id", async () => {
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: "Planning settings" }));
  const focus = await screen.findByLabelText(/Focus target/);
  fireEvent.change(focus, { target: { value: "4" } });
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("TRANSPORT_ERROR", "unknown"));
  await user.click(screen.getByRole("button", { name: "Save planning settings" }));
  await screen.findByRole("heading", { name: "We couldn't confirm this change." });
  expect(focus).toBeDisabled();
  expect(focus).toHaveValue("4");
  expect(screen.getByRole("button", { name: "Save planning settings" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Cancel settings" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Keep editing" })).not.toBeInTheDocument();
  expect(screen.queryByText(/saved on this device/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Retry same operation" }));
  await screen.findByText("Planning settings saved on this device.");
  const [first, second] = vi.mocked(m2Api.mutate).mock.calls.map(call => call[0]);
  expect(second.request.context.operationId).toBe(first.request.context.operationId);
  expect(second).toEqual(first);
});
it("S08 outcome unknown: a Review finish with an unknown outcome freezes the review until its receipt is checked", async () => {
  const task = summaryOf(uid(10), "First candidate");
  w.review = { run: runOf(), candidates: [candidateOf(task)] };
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: "Weekly review" }));
  await user.click(await screen.findByRole("button", { name: "Finish with 1 items left to review" }));
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("TRANSPORT_ERROR", "unknown"));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Finish with remaining items" }));
  await screen.findByRole("heading", { name: "We couldn't confirm this change." });
  for (const name of ["Keep / acknowledge", "Start fresh", "Finish with 1 items left to review"]) expect(screen.getByRole("button", { name })).toBeDisabled();
  for (const step of within(screen.getByRole("navigation", { name: "Review steps" })).getAllByRole("button")) expect(step).toBeDisabled();
  expect(screen.queryByText(/Review finished/)).not.toBeInTheDocument();
  const ack = await commit(vi.mocked(m2Api.mutate).mock.calls[0][0]);
  vi.mocked(m2Api.operation).mockResolvedValue({ status: "committed", ack, currentEpoch: epoch });
  await user.click(screen.getByRole("button", { name: "Check operation" }));
  await screen.findByText("Review finished with 1 distinct items still left. Earlier acknowledged changes remain saved; skipped work was not changed.");
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  await screen.findByText(/^No unfinished weekly review\./);
});

it("S08 outcome unknown: the editor freezes the exact intent and offers only a status check or the same-operation retry", async () => {
  w.tasks = [draftTask];
  const user = await startApp();
  await waitingDraft(user);
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("TRANSPORT_ERROR", "unknown"));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByRole("heading", { name: "We couldn't confirm this change." });
  expect(screen.getByRole("region", { name: "Task details" })).toHaveAttribute("aria-busy", "true");
  expect(screen.getByLabelText("Work mode (separate from status)")).toBeDisabled();
  expect(screen.getByLabelText("Blocking reason (required, plain text)")).toBeDisabled();
  expect(screen.getByLabelText("Blocking reason (required, plain text)")).toHaveValue("Waiting for the vendor");
  for (const name of ["Save changes", "Back to tasks", "Cancel"]) expect(screen.getByRole("button", { name })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Check operation" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Retry same operation" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Keep editing" })).not.toBeInTheDocument();
  fireEvent.keyDown(document, { key: "s", ctrlKey: true });
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Change saved on this device.")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Check operation" }));
  await screen.findByText("The operation did not commit. Your draft is retained; retry or edit it.");
  expect(screen.getByLabelText("Blocking reason (required, plain text)")).toHaveValue("Waiting for the vendor");
  expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(m2Api.operation).toHaveBeenCalledWith(vi.mocked(m2Api.mutate).mock.calls[0][0].request.context);
});
it("S08 outcome unknown: an unconfirmed restore freezes the reviewed preview and offers only a status check or the same-operation retry", async () => {
  const user = await startApp();
  await openBackupPreview(user);
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("TRANSPORT_ERROR", "unknown"));
  await user.click(screen.getByRole("button", { name: "Create recovery copy and merge" }));
  await screen.findByRole("heading", { name: "We couldn't confirm the restore." });
  expect(screen.getByRole("region", { name: "Import preview" })).toBeInTheDocument();
  for (const name of ["Create recovery copy and merge", "Cancel import", "Choose backup", "Refresh preview", "Today"]) expect(screen.getByRole("button", { name })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Check operation" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Retry same operation" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Keep editing" })).not.toBeInTheDocument();
  expect(screen.queryByText(/Restore committed/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Check operation" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("The import did not commit. Your prior data is unchanged."));
  expect(screen.getByRole("region", { name: "Import preview" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Create recovery copy and merge" })).toBeEnabled();
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(m2Api.operation).toHaveBeenCalledWith(vi.mocked(m2Api.mutate).mock.calls[0][0].request.context);
});

// ---------------------------------------------------------------- S09 Committed, refresh failed
it("S09 committed, refresh failed: Planner reports the commit, offers only a read retry and never repeats the mutation", async () => {
  w.tasks = [draftTask];
  const user = await startApp();
  await openPlanner(user);
  await choose(user, "Draft checklist");
  vi.mocked(m2Api.browse).mockRejectedValueOnce(failure("DATABASE_BUSY", "notApplicable"));
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  await screen.findByRole("heading", { name: "Your change was saved, but the view could not refresh." });
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Refresh saved change" })).toBeEnabled();
  for (const name of ["Retry same operation", "Check operation", "Keep editing"]) expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save plan" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Cancel plan" })).toBeDisabled();
  expect(screen.getByRole("checkbox", { name: "Focus pick" })).toBeDisabled();
  expect(screen.getByText("Chosen work — complete ordered vector (1)")).toBeInTheDocument();
  fireEvent.keyDown(document, { key: "s", ctrlKey: true });
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Refresh saved change" }));
  await screen.findByText("Plan saved for 2026-12-07.");
  await screen.findByText(/^1 saved reservations across all plan sections/);
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Save plan" })).toBeEnabled();
});
it("S09 committed, refresh failed: Planning settings report the commit and only the read is retried", async () => {
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: "Planning settings" }));
  const focus = await screen.findByLabelText(/Focus target/);
  fireEvent.change(focus, { target: { value: "4" } });
  vi.mocked(m2Api.browse).mockRejectedValueOnce(failure("DATABASE_BUSY", "notApplicable"));
  await user.click(screen.getByRole("button", { name: "Save planning settings" }));
  await screen.findByRole("heading", { name: "Your change was saved, but the view could not refresh." });
  expect(focus).toBeDisabled();
  expect(focus).toHaveValue("4");
  expect(screen.getByRole("button", { name: "Save planning settings" })).toBeDisabled();
  for (const name of ["Retry same operation", "Check operation"]) expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Refresh saved change" }));
  await screen.findByText("Planning settings saved on this device.");
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(focus).toBeEnabled();
  expect(focus).toHaveValue("4");
});
it("S09 committed, refresh failed: Review reports the commit and only the read is retried before the next candidate is shown", async () => {
  const first = summaryOf(uid(10), "First candidate"), second = summaryOf(uid(11), "Second candidate");
  w.review = { run: runOf(), candidates: [candidateOf(first), candidateOf(second)] };
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: "Weekly review" }));
  await user.click((await screen.findAllByRole("button", { name: "Keep / acknowledge" }))[0]);
  await screen.findByText("Reviewed “First candidate”. 1 remaining in this step.");
  vi.mocked(m2Api.browse).mockRejectedValueOnce(failure("DATABASE_BUSY", "notApplicable"));
  await user.click(screen.getByRole("button", { name: "Keep / acknowledge" }));
  await screen.findByRole("heading", { name: "Your change was saved, but the view could not refresh." });
  expect(m2Api.mutate).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: "Keep / acknowledge" })).toBeDisabled();
  for (const name of ["Retry same operation", "Check operation"]) expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Refresh saved change" }));
  await screen.findByText("Reviewed “Second candidate”. 0 remaining in this step.");
  expect(m2Api.mutate).toHaveBeenCalledTimes(2);
});
it("S09 committed, refresh failed: a restore reports the commit and only the read is retried, never the import", async () => {
  vi.mocked(m2Api.choose).mockResolvedValue(selectionOf());
  vi.mocked(m2Api.preview).mockResolvedValue(previewOf());
  vi.mocked(m2Api.mutate).mockImplementationOnce(async intent => {
    w.generation++;
    return { ...intent.request.context, resultEpoch: w.epoch, committedGeneration: w.generation, replayed: false, recoveryCopyId: intent.request.context.operationId,
      effect: { kind: "import", added: 0, updated: 0, unchanged: 0, keptLocal: 0, removed: 0,
        groupChanges: { projects: { added: 0, updated: 0, removed: 0 }, tags: { added: 0, updated: 0, removed: 0 } } } };
  });
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: "Backup & restore" }));
  await user.click(screen.getByRole("button", { name: "Choose backup" }));
  const apply = await screen.findByRole("button", { name: "Create recovery copy and merge" });
  vi.mocked(m2Api.browse).mockRejectedValueOnce(failure("DATABASE_BUSY", "notApplicable"));
  await user.click(apply);
  await screen.findByRole("heading", { name: "Your restore committed, but the view could not refresh." });
  expect(apply).toBeDisabled();
  for (const name of ["Retry same operation", "Check operation"]) expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Refresh saved change" }));
  await screen.findByText(/^Restore committed: 0 added, 0 updated, 0 unchanged, 0 kept local, 0 removed\./);
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
});

it("S09 committed, refresh failed: the editor reports the commit and only the read is retried, never the save", async () => {
  w.tasks = [draftTask];
  const user = await startApp();
  await waitingDraft(user);
  vi.mocked(m2Api.browse).mockRejectedValueOnce(failure("DATABASE_BUSY", "notApplicable"));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByRole("heading", { name: "Your change was saved, but the view could not refresh." });
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Refresh saved change" })).toBeEnabled();
  for (const name of ["Retry same operation", "Check operation", "Keep editing"]) expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Task details" })).toHaveAttribute("aria-busy", "true");
  expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  expect(screen.getByLabelText("Work mode (separate from status)")).toBeDisabled();
  expect(screen.getByLabelText("Blocking reason (required, plain text)")).toBeDisabled();
  expect(screen.getByLabelText("Blocking reason (required, plain text)")).toHaveValue("Waiting for the vendor");
  fireEvent.keyDown(document, { key: "s", ctrlKey: true });
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Refresh saved change" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Change saved on this device."));
  expect(screen.getByRole("button", { name: "Waiting 1" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
  expect(screen.getByLabelText("Blocking reason (required, plain text)")).toHaveValue("Waiting for the vendor");
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
});

// ---------------------------------------------------------------- S10 Revision/generation conflict
it("S10 revision/generation conflict: a dirty Planner keeps its draft, blocks Save and reapplies only after an explicit fresh-revision review", async () => {
  w.tasks = [draftTask, checkupTask];
  const p = props();
  const view = mountPlanner(p);
  const user = userEvent.setup();
  await choose(user, "Draft checklist");
  w.generation = 2;
  w.days[today] = { budgetMinutes: 30, entries: entriesOf(checkupTask), revision: 1 };
  view.rerender(<Planner {...p} generation={2} date={today} onCancel={vi.fn()} />);
  const conflict = await screen.findByRole("region", { name: "Plan conflict" });
  expect(within(conflict).getByRole("heading", { name: "The plan changed while you were editing." })).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent(/^The plan changed while you were editing\. Your draft is unchanged and Save is blocked/);
  expect(conflict).toHaveTextContent("There is no force overwrite.");
  expect(screen.getByRole("button", { name: "Save plan" })).toBeDisabled();
  expect(screen.getByText("● Not saved")).toBeInTheDocument();
  expect(screen.getByText("Chosen work — complete ordered vector (1)")).toBeInTheDocument();
  expect(p.onMutation).not.toHaveBeenCalled();
  await user.keyboard("{Control>}s{/Control}");
  expect(within(conflict).getByRole("heading", { name: "The plan changed while you were editing." })).toHaveFocus();
  expect(p.onMutation).not.toHaveBeenCalled();
  await user.click(within(conflict).getByRole("button", { name: "Compare latest plans and task eligibility" }));
  await screen.findByText(/^Fresh comparison loaded\./);
  expect(screen.getByRole("button", { name: "Save plan" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Review and reapply draft" }));
  expect(p.confirm).toHaveBeenCalledWith("Reapply reviewed draft?", expect.any(String), "Use reviewed current plan versions", expect.any(Function));
  await screen.findByText(/^Reviewed current versions accepted\./);
  expect(screen.queryByRole("region", { name: "Plan conflict" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  expect(p.onMutation).toHaveBeenCalledTimes(1);
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({ expectedGeneration: 2, guards: [{ date: today, expectedRevision: 1 }],
    plans: [{ date: today, budgetMinutes: null, entries: [{ taskId: draftTask.id, focus: false }] }] }) }), expect.any(Function));
});
it("S10 revision/generation conflict: Planning settings keep both value sets, block Save and reapply only against the current revision", async () => {
  const p = props();
  const view = render(<PlanningSettings {...p} settings={w.settings} epoch={epoch} onCancel={vi.fn()} />);
  fireEvent.change(screen.getByLabelText(/Focus target/), { target: { value: "4" } });
  view.rerender(<PlanningSettings {...p} generation={2} settings={{ ...w.settings, focusTarget: 5, revision: 2 }} epoch={epoch} onCancel={vi.fn()} />);
  await screen.findByText("Settings or other data changed while you were editing.");
  expect(screen.getByText("Current saved values: focus 5, WIP 3, stale 7 days.")).toBeInTheDocument();
  expect(screen.getByText("Your values: focus 4, WIP 3, stale 7 days.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save planning settings" })).toBeDisabled();
  fireEvent.keyDown(document, { key: "s", ctrlKey: true });
  expect(p.onMutation).not.toHaveBeenCalled();
  expect(screen.getByLabelText(/Focus target/)).toHaveValue("4");
  await userEvent.click(screen.getByRole("button", { name: "Review and reapply settings" }));
  expect(p.confirm).toHaveBeenCalledWith("Use these reviewed current versions?", expect.any(String), "Reapply reviewed settings draft", expect.any(Function));
  await waitFor(() => expect(screen.getByRole("button", { name: "Save planning settings" })).toBeEnabled());
  await userEvent.click(screen.getByRole("button", { name: "Save planning settings" }));
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({ expectedGeneration: 2, expectedRevision: 2, focusTarget: 4 }) }), expect.any(Function));
});
it("S10 revision/generation conflict: an editor draft of work-mode fields keeps its values and names the changed Waiting and plan fields", async () => {
  w.tasks = [draftTask];
  const user = await startApp();
  await user.click(await screen.findByRole("button", { name: "Draft checklist" }));
  await screen.findByRole("heading", { name: "Task details" });
  await user.selectOptions(screen.getByLabelText("Work mode (separate from status)"), "waiting");
  await user.type(screen.getByLabelText("Blocking reason (required, plain text)"), "Waiting for the vendor");
  w.tasks = [{ ...draftTask, revision: 2, estimateMinutes: 120 }];
  w.days[today] = { budgetMinutes: null, entries: entriesOf(draftTask), revision: 1 };
  w.generation = 2;
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("REVISION_CONFLICT", "notCommitted"));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  const conflict = await screen.findByRole("region", { name: "Review conflict" });
  expect(conflict).toHaveTextContent(/Changed fields: .*Work mode \(saved: active, draft: waiting\).*Blocking reason.*Estimate.*Plan assignment or plan revision/);
  expect(screen.getByLabelText("Blocking reason (required, plain text)")).toHaveValue("Waiting for the vendor");
  expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Retry same operation" })).toBeDisabled();
  expect(within(conflict).getByRole("button", { name: "Review and reapply draft" })).toBeEnabled();
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
});

it("S10 revision/generation conflict: Discard and reload drops the stale Planner draft only after confirmation and sends nothing", async () => {
  w.tasks = [draftTask, checkupTask];
  const p = props({ confirm: vi.fn() });
  const view = mountPlanner(p);
  const user = userEvent.setup();
  await choose(user, "Draft checklist");
  w.generation = 2;
  w.days[today] = { budgetMinutes: 30, entries: entriesOf(checkupTask), revision: 1 };
  view.rerender(<Planner {...p} generation={2} date={today} onCancel={vi.fn()} />);
  const conflict = await screen.findByRole("region", { name: "Plan conflict" });
  await user.click(within(conflict).getByRole("button", { name: "Discard and reload" }));
  expect(p.confirm).toHaveBeenCalledWith("Discard unsaved plan?", "Saved tasks and plans are unchanged.", "Discard and reload", expect.any(Function));
  expect(screen.getByRole("region", { name: "Plan conflict" })).toBeInTheDocument();
  expect(screen.getByText("● Not saved")).toBeInTheDocument();
  await act(async () => vi.mocked(p.confirm).mock.calls[0][3]());
  await screen.findByText("Saved plan loaded. An explicit no-change save is allowed.");
  expect(screen.queryByRole("region", { name: "Plan conflict" })).not.toBeInTheDocument();
  const chosen = within(view.container.querySelector(".plan-entries") as HTMLElement);
  expect(chosen.getByText("Book checkup")).toBeInTheDocument();
  expect(chosen.queryByText("Draft checklist")).not.toBeInTheDocument();
  expect(screen.getByLabelText(/Full-day capacity/)).toHaveValue("30");
  expect(p.onMutation).not.toHaveBeenCalled();
});
it("S10 revision/generation conflict: Reload saved settings discards the stale settings draft only after confirmation", async () => {
  const p = props({ confirm: vi.fn() });
  const view = render(<PlanningSettings {...p} settings={w.settings} epoch={epoch} onCancel={vi.fn()} />);
  fireEvent.change(screen.getByLabelText(/Focus target/), { target: { value: "4" } });
  view.rerender(<PlanningSettings {...p} generation={2} settings={{ ...w.settings, focusTarget: 5, revision: 2 }} epoch={epoch} onCancel={vi.fn()} />);
  await screen.findByText("Settings or other data changed while you were editing.");
  await userEvent.click(screen.getByRole("button", { name: "Reload saved settings" }));
  expect(p.confirm).toHaveBeenCalledWith("Discard settings draft?", "Task content and budgets are unchanged.", "Reload saved settings", expect.any(Function));
  expect(screen.getByLabelText(/Focus target/)).toHaveValue("4");
  expect(screen.getByRole("button", { name: "Save planning settings" })).toBeDisabled();
  await act(async () => vi.mocked(p.confirm).mock.calls[0][3]());
  expect(screen.getByLabelText(/Focus target/)).toHaveValue("5");
  expect(screen.queryByText("Settings or other data changed while you were editing.")).not.toBeInTheDocument();
  expect(screen.queryByText("● Not saved")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save planning settings" })).toBeEnabled();
  expect(p.onMutation).not.toHaveBeenCalled();
});
it("S10 revision/generation conflict: Reload saved version discards the stale editor draft only after confirmation", async () => {
  w.tasks = [draftTask];
  const user = await startApp();
  await user.click(await screen.findByRole("button", { name: "Draft checklist" }));
  await screen.findByRole("heading", { name: "Task details" });
  await user.selectOptions(screen.getByLabelText("Work mode (separate from status)"), "waiting");
  await user.type(screen.getByLabelText("Blocking reason (required, plain text)"), "Waiting for the vendor");
  w.tasks = [{ ...draftTask, revision: 2, estimateMinutes: 120 }];
  w.generation = 2;
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("REVISION_CONFLICT", "notCommitted"));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByRole("region", { name: "Review conflict" });
  await user.click(screen.getByRole("button", { name: "Reload saved version" }));
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("Discard your draft and reload?");
  expect(dialog).toHaveTextContent("Your saved task is unchanged by discarding this draft.");
  expect(screen.getByLabelText("Blocking reason (required, plain text)")).toHaveValue("Waiting for the vendor");
  await user.click(within(dialog).getByRole("button", { name: "Discard and reload" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Review conflict" })).not.toBeInTheDocument());
  expect(screen.getByLabelText("Work mode (separate from status)")).toHaveValue("active");
  expect(screen.getByLabelText(/Estimate in whole minutes/)).toHaveValue("120");
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
});
it("S10 revision/generation conflict: a PLAN_CONFLICT on Save keeps the draft, requires an explicit comparison and never retries by itself", async () => {
  w.tasks = [draftTask, checkupTask];
  const user = await startApp();
  await openPlanner(user);
  await choose(user, "Draft checklist");
  vi.mocked(m2Api.mutate).mockImplementationOnce(async () => {
    w.generation++;
    w.days[today] = { budgetMinutes: 30, entries: entriesOf(checkupTask), revision: 1 };
    throw failure("PLAN_CONFLICT", "notCommitted");
  });
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  const conflict = await screen.findByRole("region", { name: "Plan conflict" });
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(screen.getByText("A plan changed while you were editing. Compare the saved plans before reapplying.")).toBeInTheDocument();
  expect(screen.getByText("The dataset changed. Review the current data before trying again.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save plan" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Retry same operation" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Keep editing" })).toBeEnabled();
  expect(screen.getByText("● Not saved")).toBeInTheDocument();
  expect(screen.getByText("Chosen work — complete ordered vector (1)")).toBeInTheDocument();
  expect(screen.queryByText(/Plan saved|Change saved/)).not.toBeInTheDocument();
  await user.click(within(conflict).getByRole("button", { name: "Compare latest plans and task eligibility" }));
  await user.click(await screen.findByRole("button", { name: "Review and reapply draft" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Use reviewed current plan versions" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Save plan" })).toBeEnabled());
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  await screen.findByText("Plan saved for 2026-12-07.");
  const [stale, fresh] = vi.mocked(m2Api.mutate).mock.calls.map(call => call[0]);
  expect(stale.request).toMatchObject({ expectedGeneration: 1, guards: [{ date: today, expectedRevision: null }] });
  expect(fresh.request).toMatchObject({ expectedGeneration: 2, guards: [{ date: today, expectedRevision: 1 }] });
  expect(fresh.request.context.operationId).not.toBe(stale.request.context.operationId);
});

it("S10 revision/generation conflict: a changed review candidate reloads its current content, keeps the follow-up draft and acts again only on the fresh revision", async () => {
  const task = summaryOf(uid(20), "Chase the quote", { workMode: "waiting", waitingReason: "Quote pending", followUpOn: "2026-12-10" });
  w.review = { run: runOf({ step: 2 }), candidates: [candidateOf(task)] };
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: "Weekly review" }));
  const input = await screen.findByLabelText(/Change follow-up/);
  fireEvent.change(input, { target: { value: "2026-12-14" } });
  vi.mocked(m2Api.mutate).mockImplementationOnce(async () => {
    w.generation++;
    w.review = { run: w.review!.run, candidates: [candidateOf({ ...task, revision: 2, waitingReason: "Quote received" }, { signature: "b".repeat(64) })] };
    throw failure("REVIEW_CANDIDATE_CHANGED", "notCommitted");
  });
  await user.click(screen.getByRole("button", { name: "Save follow-up and acknowledge" }));
  await screen.findByText("This item changed since review. Refresh and review its current content.");
  await waitFor(() => expect(screen.getByText(/^Blocked:/)).toHaveTextContent("Blocked: Quote received"));
  expect(screen.getByText("The dataset changed. Review the current data before trying again.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Retry same operation" })).toBeDisabled();
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText(/Change follow-up/)).toHaveValue("2026-12-14");
  expect(screen.getByText(/^Not saved: finish or cancel the follow-up draft/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Keep / acknowledge" })).toBeDisabled();
  expect(screen.getByRole("button", { name: /^Finish with/ })).toBeDisabled();
  expect(screen.queryByText(/^Reviewed “/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Cancel follow-up draft" }));
  await user.click(screen.getByRole("button", { name: "Keep / acknowledge" }));
  await screen.findByText("Reviewed “Chase the quote”. 0 remaining in this step.");
  const [stale, fresh] = vi.mocked(m2Api.mutate).mock.calls.map(call => call[0]);
  expect(stale.request).toMatchObject({ expectedGeneration: 1, expectedEntityRevision: 1, signature: "a".repeat(64) });
  expect(fresh.request).toMatchObject({ expectedGeneration: 2, expectedEntityRevision: 2, signature: "b".repeat(64) });
  expect(fresh.request.context.operationId).not.toBe(stale.request.context.operationId);
});
// ---------------------------------------------------------------- S11 Stale list/cursor
it("S11 stale list/cursor: Today keeps its earlier rows and search when a later page goes stale, then refreshes from the first page", async () => {
  const [a, b] = [summaryOf(uid(50), "First ready row"), summaryOf(uid(51), "Second ready row")];
  const snapshot = snapshotFor(today);
  vi.mocked(m3Api.overview)
    .mockResolvedValueOnce(overviewOf(snapshot, "ready", [a, b]))
    .mockResolvedValueOnce(overviewOf(snapshot, "ready", [a], { total: 2, nextCursor: uid(60) }))
    .mockRejectedValueOnce(failure("STALE_QUERY", "notApplicable"))
    .mockResolvedValueOnce(overviewOf(snapshot, "ready", [a, b]));
  mountToday();
  const user = userEvent.setup();
  await screen.findByRole("button", { name: "Second ready row" });
  await user.type(screen.getByLabelText("Search title or notes in this section"), "ready");
  await user.click(screen.getByRole("button", { name: "Search section" }));
  await screen.findByRole("button", { name: "Load more ready" });
  await user.click(screen.getByRole("button", { name: "Load more ready" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Your results changed. Refresh from the first page. Showing earlier results.");
  expect(screen.getByRole("button", { name: "First ready row" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Load more ready" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Retry plan read" })).toBeEnabled();
  expect(screen.getByLabelText("Search title or notes in this section")).toHaveValue("ready");
  expect(screen.queryByText("Second ready row")).not.toBeInTheDocument();
  expect(m3Api.overview).toHaveBeenLastCalledWith(today, "ready", "ready", expect.anything(), uid(60));
  await user.click(screen.getByRole("button", { name: "Retry plan read" }));
  await screen.findByRole("button", { name: "Second ready row" });
  expect(m3Api.overview).toHaveBeenLastCalledWith(today, "ready", "ready", expect.anything(), null);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "First ready row" })).toHaveLength(1);
});
it("S11 stale list/cursor: Today restarts from the first page when a later page belongs to another generation instead of mixing pages", async () => {
  const stale = summaryOf(uid(50), "Old first row"), renamed = summaryOf(uid(50), "Renamed first row", { revision: 2 }), second = summaryOf(uid(51), "Second row");
  const g1 = snapshotFor(today), g2 = { ...g1, generation: 2 };
  vi.mocked(m3Api.overview)
    .mockResolvedValueOnce(overviewOf(g1, "ready", [stale], { total: 2, nextCursor: uid(60) }))
    .mockResolvedValueOnce(overviewOf(g2, "ready", [second], { total: 2 }))
    .mockResolvedValueOnce(overviewOf(g2, "ready", [renamed, second]));
  mountToday();
  await screen.findByRole("button", { name: "Old first row" });
  await userEvent.click(screen.getByRole("button", { name: "Load more ready" }));
  await screen.findByRole("button", { name: "Renamed first row" });
  expect(screen.queryByRole("button", { name: "Old first row" })).not.toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "Second row" })).toHaveLength(1);
  expect(vi.mocked(m3Api.overview).mock.calls.map(call => call[4])).toEqual([null, uid(60), null]);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
it("S11 stale list/cursor: Planner picker keeps its earlier results and the draft when a page goes stale, then refreshes from the first page", async () => {
  w.tasks = [draftTask, checkupTask];
  vi.mocked(m2Api.query)
    .mockResolvedValueOnce({ ...pickerFor(inboxQuery), tasks: [draftTask], total: 2, nextCursor: uid(60) })
    .mockRejectedValueOnce(failure("STALE_QUERY", "notApplicable"))
    .mockResolvedValueOnce(pickerFor(inboxQuery));
  const p = props();
  mountPlanner(p);
  const user = userEvent.setup();
  await choose(user, "Draft checklist");
  await user.click(screen.getByRole("button", { name: "Load more picker tasks" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Your results changed. Refresh from the first page. Your plan draft is unchanged.");
  expect(screen.getByRole("button", { name: "Already chosen" })).toBeInTheDocument();
  expect(screen.getByText("Chosen work — complete ordered vector (1)")).toBeInTheDocument();
  expect(screen.getByText("● Not saved")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Retry picker" }));
  await screen.findByText("2 matching tasks. Complete results are paged in blocks of 100.");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getByText("Chosen work — complete ordered vector (1)")).toBeInTheDocument();
  expect(p.onMutation).not.toHaveBeenCalled();
});
it("S11 stale list/cursor: Review keeps earlier candidates, its search and its follow-up draft when a refresh fails, then refreshes", async () => {
  const task = summaryOf(uid(20), "Chase the quote", { workMode: "waiting", waitingReason: "Quote pending", followUpOn: "2026-12-10" });
  w.review = { run: runOf({ step: 2 }), candidates: [candidateOf(task)] };
  mountReview();
  const user = userEvent.setup();
  const followUp = await screen.findByLabelText(/Change follow-up/);
  fireEvent.change(followUp, { target: { value: "2026-12-12" } });
  vi.mocked(m3Api.review).mockRejectedValueOnce(failure("STALE_QUERY", "notApplicable"));
  await user.type(screen.getByLabelText("Search this review step"), "quote");
  await user.click(screen.getByRole("button", { name: "Search review" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Your results changed. Refresh from the first page. Earlier results remain visible.");
  expect(screen.getByRole("heading", { name: "Chase the quote" })).toBeInTheDocument();
  expect(screen.getByLabelText("Search this review step")).toHaveValue("quote");
  expect(followUp).toHaveValue("2026-12-12");
  expect(screen.getByText(/^Not saved: finish or cancel the follow-up draft/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Refresh review" }));
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  expect(m3Api.review).toHaveBeenLastCalledWith(w.review.run.id, 2, "quote", null);
  expect(followUp).toHaveValue("2026-12-12");
});

// ---------------------------------------------------------------- S12 Unknown effort / over capacity / WIP
const crowdedDay = (budgetMinutes: number) => {
  const tasks = [summaryOf(uid(60), "Write report", { estimateMinutes: 60 }), summaryOf(uid(61), "Prepare slides", { estimateMinutes: 45 }),
    summaryOf(uid(62), "Review budget", { estimateMinutes: 60 }), summaryOf(uid(63), "Sketch ideas")];
  w.tasks = tasks;
  w.days[today] = { budgetMinutes, entries: tasks.map(t => ({ taskId: t.id, focus: true })), revision: 1 };
  w.wip = { count: 4, waitingCount: 1, limit: 3, overLimit: true };
};
const advisories = (summary: ReturnType<typeof within>) => [
  summary.getByText("At least 165 of 150 min planned; 1 task unestimated; 15 min over capacity"),
  summary.getByText("4 focus picks; target 3. Additional picks are allowed."),
  summary.getByText("Global WIP: 4 started, including 1 waiting; advisory limit 3. Never a task limit."),
];
it("S12 unknown effort / over capacity / WIP: Planner shows independent advisory notices with exact counts and an enabled Save", async () => {
  crowdedDay(150);
  const p = props();
  mountPlanner(p);
  const summary = within(await screen.findByRole("region", { name: "Whole-plan and global totals" }));
  const notices = advisories(summary);
  expect(new Set(notices).size).toBe(3);
  for (const notice of notices) expect(notice).toHaveClass("warning-text");
  expect(summary.queryByText(/fits|safe|feasible|free|unallocated/i)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save plan" })).toBeEnabled();
  const preview = within(await screen.findByRole("region", { name: "Native draft preview" }));
  await preview.findByText("Draft: At least 165 of 150 min planned; 1 task unestimated; 15 min over capacity");
  expect(preview.getByText("4 live open focus picks; target 3. Above target; Save is still allowed.")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Save plan" }));
  expect(p.onMutation).toHaveBeenCalledTimes(1);
});
it("S12 unknown effort / over capacity / WIP: Today shows the same notices, and unknown effort alone never claims free time", async () => {
  crowdedDay(150);
  const first = mountToday();
  const summary = within(await screen.findByRole("region", { name: "Whole-plan and global totals" }));
  for (const notice of advisories(summary)) expect(notice).toHaveClass("warning-text");
  expect(screen.getByRole("button", { name: "Plan day" })).toBeEnabled();
  first.unmount();
  crowdedDay(240);
  mountToday();
  const roomy = within(await screen.findByRole("region", { name: "Whole-plan and global totals" }));
  const unknownOnly = roomy.getByText("At least 165 of 240 min planned; 1 task unestimated");
  expect(unknownOnly).toHaveClass("warning-text");
  expect(roomy.queryByText(/75|over capacity|unallocated|free|fits|safe/i)).not.toBeInTheDocument();
});
it("S12 unknown effort / over capacity / WIP: Review's saved-plan summary shows the notices and keeps Finish available", async () => {
  crowdedDay(150);
  w.review = { run: runOf(), candidates: [candidateOf(summaryOf(uid(10), "First candidate"))] };
  mountReview();
  await screen.findByRole("heading", { name: "Saved plan for 2026-12-07" });
  const summary = within(screen.getByRole("region", { name: "Whole-plan and global totals" }));
  for (const notice of advisories(summary)) expect(notice).toHaveClass("warning-text");
  expect(summary.queryByText(/fits|safe|feasible|free|unallocated/i)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Finish with 1 items left to review" })).toBeEnabled();
});
it("S12 unknown effort / over capacity / WIP: a zero-minute capacity makes any known load over capacity and never turns unknown effort into zero", async () => {
  const known = summaryOf(uid(64), "Thirty minute task", { estimateMinutes: 30 }), unsized = summaryOf(uid(65), "Unsized task");
  w.tasks = [known, unsized];
  w.days[today] = { budgetMinutes: 0, entries: entriesOf(known, unsized), revision: 1 };
  const p = props();
  mountPlanner(p);
  const summary = within(await screen.findByRole("region", { name: "Whole-plan and global totals" }));
  expect(summary.getByText("At least 30 of 0 min planned; 1 task unestimated; 30 min over capacity")).toHaveClass("warning-text");
  expect(summary.queryByText(/fits|safe|feasible|free|unallocated/i)).not.toBeInTheDocument();
  expect(screen.getByLabelText(/Full-day capacity/)).toHaveValue("0");
  expect(screen.getByRole("button", { name: "Save plan" })).toBeEnabled();
  await userEvent.click(screen.getByRole("button", { name: "Save plan" }));
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({
    plans: [{ date: today, budgetMinutes: 0, entries: [{ taskId: known.id, focus: false }, { taskId: unsized.id, focus: false }] }] }) }), expect.any(Function));
});
it("S12 unknown effort / over capacity / WIP: the shell warns about WIP over the limit but keeps capture enabled and sends it", async () => {
  w.wip = { count: 4, waitingCount: 1, limit: 3, overLimit: true };
  const user = await startApp();
  expect(screen.getByText("Global WIP: 4 started (1 waiting) · advisory limit 3. Warnings never block work.")).toHaveClass("warning-text");
  expect(screen.getByLabelText("Add to Inbox")).toBeEnabled();
  expect(screen.getByRole("button", { name: "Add to Inbox" })).toBeEnabled();
  await user.type(screen.getByLabelText("Add to Inbox"), "Another started task{Enter}");
  await screen.findByRole("button", { name: "Another started task" });
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
});

// ---------------------------------------------------------------- S13 Day/clock changed
it("S13 day changed: a dirty Planner keeps its target date, explains the new day and offers a reviewed refresh", async () => {
  const due = summaryOf(uid(70), "Pay the invoice", { dueOn: today, estimateMinutes: 15 });
  w.tasks = [due, draftTask];
  w.days[today] = { budgetMinutes: null, entries: entriesOf(due), revision: 1 };
  const p = props({ confirm: vi.fn() });
  const view = mountPlanner(p);
  const user = userEvent.setup();
  await screen.findByText("Chosen work — complete ordered vector (1)");
  const chosen = within(view.container.querySelector(".plan-entries") as HTMLElement);
  expect(chosen.getByText(/Deadline 2026-12-07$/)).toBeInTheDocument();
  await choose(user, "Draft checklist");
  w.localDate = "2026-12-08";
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await screen.findByText(/The day changed\. Your unsaved plan is still for 2026-12-07\./);
  expect(screen.getByRole("button", { name: "Keep editing 2026-12-07" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Review 2026-12-08" })).toBeEnabled();
  expect(screen.getByText("Past plan — changes edit recorded intentions, not a time log.")).toBeInTheDocument();
  expect(chosen.getByText(/Deadline 2026-12-07 \(overdue\)$/)).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Plan day — 2026-12-07" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Review 2026-12-08" }));
  expect(p.confirm).toHaveBeenCalledWith("Review the new day?", "Discard any unsaved plan choices before changing the date.", "Review new day", expect.any(Function));
  expect(m3Api.day).not.toHaveBeenCalledWith("2026-12-08");
  expect(screen.getByText("Chosen work — complete ordered vector (2)")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({
    guards: [{ date: today, expectedRevision: 1 }], plans: [expect.objectContaining({ date: today })] }) }), expect.any(Function));
  await user.click(screen.getByRole("button", { name: "Keep editing 2026-12-07" }));
  expect(screen.queryByText(/The day changed/)).not.toBeInTheDocument();
  expect(screen.getByText("Chosen work — complete ordered vector (2)")).toBeInTheDocument();
});
it("S13 day changed: a clean Planner says which plan it is viewing and moves to the new day without a discard prompt", async () => {
  const p = props({ confirm: vi.fn() });
  mountPlanner(p);
  await screen.findByRole("button", { name: "Save plan" });
  w.localDate = "2026-12-08";
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await screen.findByText(/You are viewing the plan for 2026-12-07\./);
  expect(screen.queryByText(/Your unsaved plan/)).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Review 2026-12-08" }));
  expect(p.confirm).not.toHaveBeenCalled();
  await screen.findByRole("heading", { name: "Plan day — 2026-12-08" });
  expect(m3Api.day).toHaveBeenCalledWith("2026-12-08");
  expect(screen.getByLabelText(/Planned date/)).toHaveValue("2026-12-08");
});
it("S13 day changed: Today follows the native date on focus after midnight and replaces the old day's rows", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date(2026, 11, 7, 23, 59, 0));
    const old = summaryOf(uid(80), "Yesterday's choice");
    w.tasks = [old];
    w.days[today] = { budgetMinutes: null, entries: entriesOf(old), revision: 1 };
    mountToday();
    await screen.findByRole("heading", { name: "Chosen for 2026-12-07" });
    await screen.findByRole("button", { name: "Yesterday's choice" });
    w.localDate = "2026-12-08";
    vi.setSystemTime(new Date(2026, 11, 8, 0, 1, 0));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await screen.findByRole("heading", { name: "Chosen for 2026-12-08" });
    expect(screen.queryByRole("button", { name: "Yesterday's choice" })).not.toBeInTheDocument();
    await screen.findByText("Nothing chosen for today. Your Inbox and overdue work are still available.");
    expect(m3Api.overview).toHaveBeenLastCalledWith("2026-12-08", "ready", "", expect.anything(), null);
  } finally { vi.useRealTimers(); }
});
it("S13 day changed: the shell re-derives overdue labels after midnight and keeps the capture draft", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date(2026, 11, 7, 23, 59, 0));
    w.tasks = [summaryOf(uid(90), "Pay the invoice", { dueOn: today })];
    const user = await startApp();
    const row = within((await screen.findByRole("button", { name: "Pay the invoice" })).closest("li")!);
    expect(row.getByText("Due today")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Add to Inbox"), "Keep this draft");
    w.localDate = "2026-12-08";
    vi.setSystemTime(new Date(2026, 11, 8, 0, 5, 0));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await row.findByText("Overdue · Dec 7");
    expect(row.queryByText("Due today")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Add to Inbox")).toHaveValue("Keep this draft");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(m2Api.mutate).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

// ---------------------------------------------------------------- S14 Blocked/deferred consequence
it("S14 blocked/deferred consequence: moving started, planned work to Someday previews every consequence and sends nothing until confirmed", async () => {
  const started = summaryOf(uid(1), "Draft checklist", { status: "in_progress", estimateMinutes: 90 });
  w.tasks = [started];
  w.days[today] = { budgetMinutes: null, entries: entriesOf(started), revision: 2 };
  const user = await startApp();
  await user.click(await screen.findByRole("button", { name: "Draft checklist" }));
  const editor = within(await screen.findByRole("region", { name: "Task details" }));
  await user.selectOptions(editor.getByLabelText("Work mode (separate from status)"), "someday");
  expect(editor.getByText("Save will request consent to stop started work and return to Todo, remove the 2026-12-07 plan reservation. The real deadline, estimate and checklist stay.")).toBeInTheDocument();
  expect(editor.getByLabelText("Status")).toHaveValue("todo");
  await user.click(editor.getByRole("button", { name: "Save changes" }));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByRole("heading", { name: "Review work-mode consequences" })).toBeInTheDocument();
  expect(dialog).toHaveTextContent("Stop started work and return to Todo. Remove the 2026-12-07 plan reservation.");
  expect(m2Api.mutate).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(m2Api.mutate).not.toHaveBeenCalled();
  expect(editor.getByLabelText("Work mode (separate from status)")).toHaveValue("someday");
  vi.mocked(m2Api.mutate).mockReturnValueOnce(new Promise<Ack>(() => {}));
  await user.click(editor.getByRole("button", { name: "Save changes" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirm mode changes and save" }));
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(m2Api.mutate).toHaveBeenCalledWith(expect.objectContaining({ command: "update_task", request: expect.objectContaining({
    confirmStopWork: true, confirmUnplan: true, planGuard: { date: today, expectedRevision: 2 },
    task: expect.objectContaining({ workMode: "someday", status: "todo" }) }) }));
});
it("S14 blocked/deferred consequence: Waiting rows show their blocker and Resolve waiting previews what clears before anything is sent", async () => {
  w.tasks = [waitingTask];
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: /^Waiting/ }));
  await screen.findByRole("button", { name: "Review notes" });
  expect(screen.getByText(/^Blocked:/)).toHaveTextContent("Blocked: Waiting for feedback from the review team.");
  expect(screen.getByText("Follow up Wed Dec 9")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Resolve waiting" }));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByRole("heading", { name: "Resolve waiting?" })).toBeInTheDocument();
  expect(dialog).toHaveTextContent("Clear the blocker and follow-up. Started state, deadline and plan are retained; resolving alone does not count as progress.");
  expect(m2Api.mutate).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(m2Api.mutate).not.toHaveBeenCalled();
  vi.mocked(m2Api.mutate).mockReturnValueOnce(new Promise<Ack>(() => {}));
  await user.click(screen.getByRole("button", { name: "Resolve waiting" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Resolve waiting" }));
  expect(m2Api.mutate).toHaveBeenCalledWith(expect.objectContaining({ command: "set_task_work_mode", request: expect.objectContaining({
    workMode: "active", waitingReason: null, followUpOn: null, confirmStopWork: false, confirmUnplan: false, planGuard: null }) }));
});
it("S14 blocked/deferred consequence: Review Defer to Someday and Resolve waiting list their effects before any consent is sent", async () => {
  const task = summaryOf(uid(20), "Started and planned", { status: "in_progress", workMode: "waiting", waitingReason: "Waiting on legal",
    followUpOn: "2026-12-10", plannedOn: "2026-12-08", planRevision: 4 });
  w.review = { run: runOf(), candidates: [candidateOf(task)] };
  const p = props({ confirm: vi.fn() });
  mountReview(p);
  expect(await screen.findByText(/^Blocked:/)).toHaveTextContent("Blocked: Waiting on legal");
  await userEvent.click(screen.getByRole("button", { name: "Defer to Someday" }));
  expect(p.confirm).toHaveBeenCalledWith("Move to Someday?",
    "Stop started work and return to Todo. Remove the 2026-12-08 reservation. Clear the blocker and follow-up. The real deadline, estimate and checklist stay.",
    "Defer to Someday", expect.any(Function));
  expect(p.onMutation).not.toHaveBeenCalled();
  await act(async () => vi.mocked(p.confirm).mock.calls[0][3]());
  expect(p.onMutation).toHaveBeenCalledTimes(1);
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ command: "apply_review_action", request: expect.objectContaining({
    action: { kind: "defer", choice: "someday", confirmStopWork: true, confirmUnplan: true, planGuard: { date: "2026-12-08", expectedRevision: 4 } } }) }), expect.any(Function));
  await userEvent.click(screen.getByRole("button", { name: "Resolve waiting" }));
  expect(p.confirm).toHaveBeenLastCalledWith("Resolve Waiting?",
    "Clear the blocker and follow-up; retain started state, deadline and plan. This does not itself record progress.", "Resolve waiting", expect.any(Function));
  expect(p.onMutation).toHaveBeenCalledTimes(1);
});
it("S14 blocked/deferred consequence: Planner keeps a waiting pick blocked with its reason and never resolves it by planning", async () => {
  w.tasks = [waitingTask];
  const p = props();
  const view = mountPlanner(p);
  const user = userEvent.setup();
  await choose(user, "Review notes");
  const chosen = within(view.container.querySelector(".plan-entries") as HTMLElement);
  expect(chosen.getByText(/^Blocked:/)).toHaveTextContent("Blocked: Waiting for feedback from the review team.");
  expect(chosen.getByText(/^Follow-up:/)).toHaveTextContent("Follow-up: 2026-12-09 (not a deadline or reminder)");
  expect(chosen.queryByText(/Will activate/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({
    activations: [], moves: [], plans: [{ date: today, budgetMinutes: null, entries: [{ taskId: waitingTask.id, focus: false }] }] }) }), expect.any(Function));
});
it("S14 blocked/deferred consequence: Today's Waiting section shows each blocker and follow-up without offering to resolve it", async () => {
  w.tasks = [waitingTask];
  w.days[today] = { budgetMinutes: null, entries: entriesOf(waitingTask), revision: 1 };
  mountToday();
  await userEvent.click(await screen.findByRole("button", { name: "Waiting" }));
  const row = (await screen.findByRole("button", { name: "Review notes" })).closest("li")!;
  expect(within(row).getByText(/^Blocked:/)).toHaveTextContent("Blocked: Waiting for feedback from the review team.");
  expect(within(row).getByText(/^Follow-up:/)).toHaveTextContent("Follow-up: 2026-12-09 (not a deadline or reminder)");
  expect(within(row).queryByRole("button", { name: /Resolve|Choose for today|Move to today/ })).not.toBeInTheDocument();
});

// ---------------------------------------------------------------- S15 Review resumed/changed
const resumedRun = runOf({ anchorOn: "2026-12-04", step: 2, revision: 3 });
const resumedPage = () => {
  const changed = summaryOf(uid(20), "Reworded task", { workMode: "waiting", waitingReason: "Pending", followUpOn: "2026-12-10" });
  const fresh = summaryOf(uid(21), "Newly stale task", { workMode: "waiting", waitingReason: "Pending", followUpOn: null });
  vi.mocked(m3Api.day).mockResolvedValue(snapshotOf({ reviewRuns: [resumedRun] }));
  vi.mocked(m3Api.review).mockResolvedValue(reviewOf([candidateOf(changed, { changedSinceReviewed: true }), candidateOf(fresh)],
    { run: resumedRun, acknowledgedEntities: 3, noLongerAvailable: 2, counts: countsOf(5, 3), remainingEntities: 5 }));
};
it("S15 review resumed/changed: shows the original run date, acknowledged step and changed or removed candidates and acts on nothing by itself", async () => {
  resumedPage();
  const p = props();
  mountReview(p);
  await screen.findByText("Anchored 2026-12-04 · Reviewing current data for 2026-12-07 · saved checkpoint: Waiting");
  expect(screen.getByText("3 distinct entities have an acknowledged action in this run. Changed work can still need review again.")).toBeInTheDocument();
  expect(screen.getByText("2 previously reviewed entities are no longer available. Their old IDs cannot authorize actions.")).toBeInTheDocument();
  expect(screen.getAllByText("Changed since reviewed")).toHaveLength(1);
  expect(within(screen.getByRole("heading", { name: "Reworded task" }).closest("li")!).getByText("Changed since reviewed")).toBeInTheDocument();
  expect(within(screen.getByRole("navigation", { name: "Review steps" })).getByRole("button", { name: /^3\. Waiting/ })).toHaveAttribute("aria-current", "step");
  expect(screen.getByRole("button", { name: "Finish with 5 items left to review" })).toBeEnabled();
  expect(p.onMutation).not.toHaveBeenCalled();
  expect(p.confirm).not.toHaveBeenCalled();
});
it("S15 review resumed/changed: Start fresh needs confirmation and pins the old run, so no review is replaced silently", async () => {
  resumedPage();
  const p = props({ confirm: vi.fn() });
  mountReview(p);
  await userEvent.click(await screen.findByRole("button", { name: "Start fresh" }));
  expect(p.confirm).toHaveBeenCalledWith("Start a fresh review?", "The current run is abandoned. Earlier acknowledged task actions are not undone.", "Start fresh review", expect.any(Function));
  expect(p.onMutation).not.toHaveBeenCalled();
  await act(async () => vi.mocked(p.confirm).mock.calls[0][3]());
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ command: "start_review", request: expect.objectContaining({
    kind: "weekly", anchorOn: today, priorRun: { runId: resumedRun.id, expectedRevision: 3 }, confirmRestart: true }) }), expect.any(Function));
});
it("S15 review resumed/changed: finishing reports the distinct unfinished items and leaves earlier and skipped work as they were", async () => {
  resumedPage();
  let acknowledge!: () => void;
  const p = props({ onMutation: vi.fn((_intent, done) => {
    acknowledge = () => done({ effect: { kind: "review", runId: resumedRun.id, revision: 4, state: "finished", remainingEntities: 5, changed: true } } as Ack);
  }) });
  mountReview(p);
  await userEvent.click(await screen.findByRole("button", { name: "Finish with 5 items left to review" }));
  expect(p.confirm).toHaveBeenCalledWith("Finish with 5 items left to review?", expect.stringContaining("distinct"), "Finish with remaining items", expect.any(Function));
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ command: "finish_review", request: expect.objectContaining({
    runId: resumedRun.id, expectedRevision: 3, confirmRemaining: true }) }), expect.any(Function));
  expect(screen.queryByText(/Review finished/)).not.toBeInTheDocument();
  vi.mocked(m3Api.day).mockResolvedValue(snapshotOf({ reviewRuns: [{ ...resumedRun, state: "finished", closedAt: stamp }] }));
  await act(async () => acknowledge());
  await screen.findByText("Review finished with 5 distinct items still left. Earlier acknowledged changes remain saved; skipped work was not changed.");
  await screen.findByText(/^No unfinished weekly review\./);
  expect(screen.getByText("Previous review: finished, anchored 2026-12-04. Saved actions remain.")).toBeInTheDocument();
});

// ---------------------------------------------------------------- S16 Backup compatibility/conflict
it("S16 backup compatibility/conflict: a v1 backup states its conversion consequence per mode and changes nothing until an explicit Apply", async () => {
  const merge = "This v1 backup omits M3 fields. Merge preserves existing work modes, blockers, estimates, progress, plans and settings; new tasks use active defaults.";
  const replace = "This v1 backup has no planning, Waiting or Someday metadata. Replace clears all plans, resets settings to 3/3/7, converts tasks to active and clears local review checkpoints.";
  vi.mocked(m2Api.choose).mockResolvedValue(selectionOf({ formatVersion: 1 }));
  vi.mocked(m2Api.preview).mockImplementation(async (_token, mode) => previewOf({ formatVersion: 1, mode, compatibility: mode === "merge" ? merge : replace }));
  const onMutation = vi.fn();
  mountBackup({ onMutation });
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Choose backup" }));
  expect(await screen.findByText(merge)).toBeInTheDocument();
  expect(screen.getByText(`Backup format v1 · exported ${stamp}`)).toBeInTheDocument();
  expect(onMutation).not.toHaveBeenCalled();
  await user.selectOptions(screen.getByLabelText("Restore mode"), "replace");
  expect(await screen.findByText(replace)).toBeInTheDocument();
  expect(screen.queryByText(merge)).not.toBeInTheDocument();
  const apply = screen.getByRole("button", { name: "Create recovery copy and replace" });
  expect(apply).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Type REPLACE to confirm this exact preview"), { target: { value: "REPLACE" } });
  expect(onMutation).not.toHaveBeenCalled();
  await user.click(apply);
  expect(onMutation).toHaveBeenCalledTimes(1);
  expect(onMutation).toHaveBeenCalledWith(expect.objectContaining({ command: "apply_import", request: expect.objectContaining({ confirmation: "REPLACE", expectedGeneration: 1 }) }), expect.any(Function));
});
it("S16 backup compatibility/conflict: a v2 backup lists its plan, assignment, settings and capacity consequences before Apply", async () => {
  const after = { knownMinutes: 120, completedMinutes: 0, unknownCount: 1, unavailableCount: 1, entryCount: 3, focusCount: 1, budgetMinutes: 180, overMinutes: 0, unallocatedMinutes: null };
  vi.mocked(m2Api.choose).mockResolvedValue(selectionOf());
  vi.mocked(m2Api.preview).mockResolvedValue(previewOf({ planning: { ...planningChangesFixture, plans: { added: 1, updated: 2, unchanged: 0, keptLocal: 1 },
    assignments: { added: 3, moved: 1, removed: 2, focusChanged: 1 }, settingsChanged: true, beforeReservations: 4, afterReservations: 6, beforeUnknown: 1, afterUnknown: 2,
    capacities: [{ date: today, before: null, after }] } }));
  const onMutation = vi.fn();
  mountBackup({ onMutation });
  await userEvent.click(screen.getByRole("button", { name: "Choose backup" }));
  await screen.findByText(`Backup format v2 · exported ${stamp}`);
  expect(screen.getByText("Plans: 1 added, 2 updated, 0 unchanged, 1 kept local.")).toBeInTheDocument();
  expect(screen.getByText("Assignments: 3 added, 1 moved, 2 removed, 1 focus changes.")).toBeInTheDocument();
  expect(screen.getByText("Settings will change. Reservations 4 → 6; unknown effort 1 → 2.")).toBeInTheDocument();
  const capacities = within(screen.getByText("Affected full-day capacities").closest("details")!);
  expect(capacities.getByText("Before: No saved plan")).toBeInTheDocument();
  expect(capacities.getByText("After: At least 120 of 180 min planned; 1 task unestimated")).toBeInTheDocument();
  expect(capacities.getByText("Unavailable reservations: 0 → 1")).toBeInTheDocument();
  expect(screen.queryByText(/^This v1 backup/)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Create recovery copy and merge" })).toBeEnabled();
  expect(onMutation).not.toHaveBeenCalled();
});
it("S16 backup compatibility/conflict: an unresolved day-plan conflict disables Apply until the user explicitly chooses", async () => {
  const [a, b] = [uid(1), uid(2)];
  const capacity = capacityOf({ knownMinutes: 30, entryCount: 1 });
  const dayPlan = (entries: { taskId: string; focus: boolean }[], budgetMinutes: number | null) => planOf(today, entries, budgetMinutes);
  vi.mocked(m2Api.choose).mockResolvedValue(selectionOf());
  vi.mocked(m2Api.preview)
    .mockResolvedValueOnce(previewOf({ applicable: false, conflicts: [{ kind: "plan", id: today, localId: null, name: today, reason: "Both plans changed", local: null, incoming: null,
      planning: { kind: "plan", local: dayPlan([{ taskId: a, focus: false }], null), incoming: dayPlan([{ taskId: b, focus: true }], 120),
        localCapacity: capacity, incomingCapacity: capacity, titles: { [a]: "Write report", [b]: "Prepare slides" } } }] }))
    .mockResolvedValueOnce(previewOf({ applicable: true, conflicts: [] }));
  const onMutation = vi.fn();
  mountBackup({ onMutation });
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Choose backup" }));
  const group = await screen.findByRole("group", { name: `plan: ${today}` });
  expect(screen.getByText("Resolve all task, group, plan, assignment and settings conflicts before Apply. No backup choice is preselected.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Create recovery copy and merge" })).toBeDisabled();
  expect(within(group).getByRole("button", { name: "Keep local plan" })).toBeEnabled();
  expect(onMutation).not.toHaveBeenCalled();
  await user.click(within(group).getByRole("button", { name: "Keep local plan" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Create recovery copy and merge" })).toBeEnabled());
  expect(m2Api.preview).toHaveBeenLastCalledWith(uid(500), "merge", [{ kind: "plan", id: today, choice: "local" }]);
  expect(onMutation).not.toHaveBeenCalled();
});
it("S16 backup compatibility/conflict: a settings conflict shows both value sets and disables Apply until one is chosen", async () => {
  const settings = (focusTarget: number, wipLimit: number | null, staleAfterDays: number, revision: number) => ({ focusTarget, wipLimit, staleAfterDays, revision, updatedAt: stamp });
  vi.mocked(m2Api.choose).mockResolvedValue(selectionOf());
  vi.mocked(m2Api.preview)
    .mockResolvedValueOnce(previewOf({ applicable: false, conflicts: [{ kind: "settings", id: "planning", localId: null, name: "Planning settings", reason: "Both settings changed", local: null, incoming: null,
      planning: { kind: "settings", local: settings(3, 3, 7, 1), incoming: settings(5, null, 0, 2) } }] }))
    .mockResolvedValueOnce(previewOf({ applicable: true, conflicts: [] }));
  mountBackup();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Choose backup" }));
  const group = await screen.findByRole("group", { name: "settings: Planning settings" });
  expect(within(group).getByText("Local: focus target 3, WIP 3, stale after 7 days.")).toBeInTheDocument();
  expect(within(group).getByText("Backup: focus target 5, WIP warning off, stale after 0 days.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Create recovery copy and merge" })).toBeDisabled();
  await user.click(within(group).getByRole("button", { name: "Use backup settings" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Create recovery copy and merge" })).toBeEnabled());
  expect(m2Api.preview).toHaveBeenLastCalledWith(uid(500), "merge", [{ kind: "settings", id: "planning", choice: "backup" }]);
});
it("S16 backup compatibility/conflict: a task assigned to two dates needs an explicit date choice before Apply", async () => {
  vi.mocked(m2Api.choose).mockResolvedValue(selectionOf());
  vi.mocked(m2Api.preview)
    .mockResolvedValueOnce(previewOf({ applicable: false, conflicts: [{ kind: "assignment", id: uid(1), localId: null, name: "Draft checklist", reason: "assignment_or_mode", local: null, incoming: null,
      planning: { kind: "assignment", dates: ["2026-12-06", "2026-12-08"], workMode: "active", started: false } }] }))
    .mockResolvedValueOnce(previewOf({ applicable: true, conflicts: [] }));
  mountBackup();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Choose backup" }));
  const group = await screen.findByRole("group", { name: "assignment: Draft checklist" });
  expect(within(group).getByText("Reserved on 2026-12-06 and 2026-12-08. Work mode active.")).toBeInTheDocument();
  expect(within(group).getByText("A task can have only one planned date. Choosing a date removes the losing reservations explicitly.")).toBeInTheDocument();
  expect(within(group).getByRole("button", { name: "Keep on 2026-12-06" })).toBeEnabled();
  expect(within(group).getByRole("button", { name: "Unplan; keep current work mode" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Create recovery copy and merge" })).toBeDisabled();
  await user.click(within(group).getByRole("button", { name: "Keep on 2026-12-08" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Create recovery copy and merge" })).toBeEnabled());
  expect(m2Api.preview).toHaveBeenLastCalledWith(uid(500), "merge", [{ kind: "assignment", id: uid(1), choice: "assignment", date: "2026-12-08", activate: false }]);
});

it("S16 backup compatibility/conflict: a backup that needs a newer Cue or fails validation is blocked with safe details, no Apply and no change", async () => {
  vi.mocked(m2Api.choose)
    .mockRejectedValueOnce(failure("BACKUP_TOO_NEW", "notApplicable", { diagnosticId: uid(77) }))
    .mockRejectedValueOnce(failure("BACKUP_INVALID", "notApplicable", { diagnosticId: uid(78), field: "tasks[0].title", jsonPointer: "/tasks/0/title", additionalIssues: 3 }));
  const onMutation = vi.fn();
  mountBackup({ onMutation });
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Choose backup" }));
  const tooNew = await screen.findByRole("alert");
  expect(tooNew).toHaveTextContent("This backup needs a newer version of Cue.");
  expect(tooNew).toHaveTextContent(`Code: BACKUP_TOO_NEW · Diagnostic ID: ${uid(77)}`);
  expect(screen.queryByRole("region", { name: "Import preview" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Create recovery copy/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Choose backup" }));
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("This file isn't a valid Cue backup."));
  const invalid = screen.getByRole("alert");
  expect(invalid).toHaveTextContent(`Code: BACKUP_INVALID · Diagnostic ID: ${uid(78)}`);
  expect(invalid).toHaveTextContent("Field: tasks[0].title");
  expect(invalid).toHaveTextContent("JSON path: /tasks/0/title");
  expect(invalid).toHaveTextContent("3 additional validation issues.");
  expect(invalid).not.toHaveTextContent("needs a newer version");
  expect(screen.queryByRole("button", { name: /Create recovery copy/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Choose backup" })).toBeEnabled();
  expect(m2Api.preview).not.toHaveBeenCalled();
  expect(onMutation).not.toHaveBeenCalled();
});

// ---------------------------------------------------------------- S17 Unsupported/corrupt storage
it("S17 unsupported or corrupt storage: every blocking storage error preserves data, shows safe details and never an empty list or reset", async () => {
  const path = "C:\\Cue\\data\\cue.sqlite3";
  for (const code of ["SCHEMA_TOO_NEW", "SCHEMA_UNRECOGNIZED", "DATABASE_CORRUPT", "DATABASE_INVALID_DATA"] as const) {
    vi.mocked(m2Api.browse).mockRejectedValueOnce(failure(code, "notApplicable", { details: { databasePath: path, foundSchemaVersion: 9, supportedSchemaVersion: 3 } }));
    const view = render(<App />);
    await screen.findByRole("heading", { name: "Cue couldn't safely open this data." });
    const alert = screen.getByRole("alert");
    expect(alert, code).toHaveTextContent(messages[code]);
    expect(alert, code).toHaveTextContent("Preserve your data folder and sidecars. Cue won't reset, downgrade, or silently skip invalid records.");
    expect(within(alert).getByText(code), code).toBeInTheDocument();
    expect(within(alert).getByText(path), code).toBeInTheDocument();
    expect(within(alert).getByText("notApplicable"), code).toBeInTheDocument();
    expect(screen.queryByText("A clear place to start."), code).not.toBeInTheDocument();
    for (const name of ["Add to Inbox", "Today", "Weekly review", "Planning settings", "Backup & restore", "Retry opening tasks"]) {
      expect(screen.getByRole("button", { name }), `${code}: ${name}`).toBeDisabled();
    }
    expect(screen.getByLabelText("Add to Inbox"), code).toBeDisabled();
    view.unmount();
  }
  expect(m2Api.mutate).not.toHaveBeenCalled();
});
it("S17 unsupported or corrupt storage: a blocking error after data was shown keeps the rows visible but disables every action and mutation", async () => {
  w.tasks = [draftTask];
  const user = await startApp();
  await screen.findByRole("button", { name: "Draft checklist" });
  vi.mocked(m2Api.browse).mockRejectedValueOnce(failure("DATABASE_CORRUPT", "notApplicable", { details: { databasePath: "C:\\Cue\\data\\cue.sqlite3" } }));
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByRole("heading", { name: "Cue couldn't safely open this data." });
  expect(screen.getByRole("button", { name: "Draft checklist" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Complete Draft checklist" })).toBeDisabled();
  expect(screen.queryByText("A clear place to start.")).not.toBeInTheDocument();
  for (const name of ["Add to Inbox", "Refresh", "Today", "Planning settings", "Backup & restore"]) expect(screen.getByRole("button", { name })).toBeDisabled();
  expect(screen.getByLabelText("Add to Inbox")).toBeDisabled();
  fireEvent.keyDown(document, { key: "n", ctrlKey: true });
  expect(m2Api.mutate).not.toHaveBeenCalled();
});

// ---------------------------------------------------------------- S18 Unavailable plan reservation
const unavailableDay = () => {
  const trashed = summaryOf(uid(40), "Trashed reservation", { estimateMinutes: 30, trashedAt: stamp });
  const archived = summaryOf(uid(41), "Archived reservation", { estimateMinutes: 20, archivedAt: stamp });
  w.tasks = [draftTask, trashed, archived];
  w.days[today] = { budgetMinutes: null, entries: entriesOf(draftTask, trashed, archived), revision: 1 };
  return { trashed, archived };
};
it("S18 unavailable plan reservation: Today lists Archived and Trash reservations apart, counts their estimate and offers only link actions", async () => {
  unavailableDay();
  const onPlan = vi.fn();
  mountToday({ onPlan });
  const user = userEvent.setup();
  await screen.findByRole("button", { name: "Draft checklist" });
  expect(screen.getByText("140 min planned; no capacity set")).toBeInTheDocument();
  expect(screen.getByText(/2 archived\/trashed reservations included/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Trashed reservation" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Unavailable reservations" }));
  const trashedRow = (await screen.findByRole("button", { name: "Trashed reservation" })).closest("li")!;
  const archivedRow = screen.getByRole("button", { name: "Archived reservation" }).closest("li")!;
  expect(within(trashedRow).getByText("In Trash · reservation still counts; content is not active work.")).toBeInTheDocument();
  expect(within(archivedRow).getByText("Archived · reservation still counts; content is not active work.")).toBeInTheDocument();
  expect(within(trashedRow).getByText(/30 min/)).toBeInTheDocument();
  expect(within(archivedRow).getByText(/20 min/)).toBeInTheDocument();
  for (const row of [trashedRow, archivedRow]) {
    expect(within(row).getByRole("button", { name: "Inspect or remove from plan" })).toBeEnabled();
    expect(within(row).queryByRole("button", { name: /Choose for today|Move to today|Activate and plan/ })).not.toBeInTheDocument();
  }
  await user.click(within(trashedRow).getByRole("button", { name: "Inspect or remove from plan" }));
  expect(onPlan).toHaveBeenCalledWith(today);
});
it("S18 unavailable plan reservation: Planner keeps the estimate counted, forbids new focus and makes removal an explicit draft-only choice", async () => {
  unavailableDay();
  const p = props();
  mountPlanner(p);
  const user = userEvent.setup();
  await screen.findByText("Chosen work — complete ordered vector (3)");
  const summary = within(screen.getByRole("region", { name: "Whole-plan and global totals" }));
  expect(summary.getByText("140 min planned; no capacity set")).toBeInTheDocument();
  expect(summary.getByText(/2 archived\/trashed reservations included/)).toBeInTheDocument();
  const remove = screen.getByRole("button", { name: "Remove from plan: Trashed reservation" });
  const row = remove.closest("li")!;
  expect(within(row).getByText("Unavailable reservation. Removing its link does not delete the task.")).toBeInTheDocument();
  expect(within(row).getByText("Completed and unavailable reservations can be unfocused, reordered, or removed, not newly focused.")).toBeInTheDocument();
  expect(within(row).getByRole("checkbox", { name: "Focus pick" })).toBeDisabled();
  expect(remove).toBeEnabled();
  await user.click(remove);
  expect(p.onMutation).not.toHaveBeenCalled();
  expect(screen.getByRole("status")).toHaveTextContent("Removed “Trashed reservation” from the draft plan; 2 chosen. Not saved.");
  expect(screen.getByText(/^3 saved reservations across all plan sections/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({ moves: [],
    plans: [{ date: today, budgetMinutes: null, entries: [{ taskId: draftTask.id, focus: false }, { taskId: uid(41), focus: false }] }] }) }), expect.any(Function));
});
it("S18 unavailable plan reservation: a Trash task with a reservation opens read-only with an explicit plan-link action", async () => {
  const trashed = summaryOf(uid(40), "Trashed reservation", { estimateMinutes: 30, trashedAt: stamp });
  w.tasks = [trashed];
  w.days[today] = { budgetMinutes: null, entries: entriesOf(trashed), revision: 1 };
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: "Trash 1" }));
  await user.click(await screen.findByRole("button", { name: "Trashed reservation" }));
  const editor = within(await screen.findByRole("region", { name: "Task details" }));
  expect(editor.getByText("In Trash. Restore retains its prior status and archive state.")).toBeInTheDocument();
  expect(editor.getByLabelText("Title")).toBeDisabled();
  expect(editor.getByLabelText(/Estimate in whole minutes/)).toBeDisabled();
  expect(editor.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
  expect(editor.getByText("Planned date: 2026-12-07 (independent of deadline and follow-up).")).toBeInTheDocument();
  expect(editor.getByRole("button", { name: "Restore task" })).toBeEnabled();
  await user.click(editor.getByRole("button", { name: "Open plan / remove reservation" }));
  await screen.findByRole("button", { name: "Remove from plan: Trashed reservation" });
  expect(screen.getByRole("heading", { name: "Plan day — 2026-12-07" })).toBeInTheDocument();
  expect(m2Api.mutate).not.toHaveBeenCalled();
});
it("S18 unavailable plan reservation: deleting a planned task names that its reservation remains and counts until explicitly removed", async () => {
  w.tasks = [draftTask];
  w.days[today] = { budgetMinutes: null, entries: entriesOf(draftTask), revision: 1 };
  const user = await startApp();
  await user.click(await screen.findByRole("button", { name: "Draft checklist" }));
  await user.click(await screen.findByRole("button", { name: "Delete to Trash" }));
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("Delete this task to Trash?");
  expect(dialog).toHaveTextContent("The 2026-12-07 plan reservation remains and still counts until explicitly removed.");
  expect(m2Api.mutate).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole("button", { name: "Delete to Trash" }));
  await screen.findByRole("button", { name: "Undo delete" });
  expect(screen.getByText(/^Task moved to Trash\. Any plan reservation remains and still counts until explicitly removed\./)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Today" }));
  await user.click(await screen.findByRole("button", { name: "Unavailable reservations" }));
  const row = (await screen.findByRole("button", { name: "Draft checklist" })).closest("li")!;
  expect(within(row).getByText("In Trash · reservation still counts; content is not active work.")).toBeInTheDocument();
  expect(screen.getByText(/^1 saved reservations across all plan sections/)).toBeInTheDocument();
});
it("Today keeps the plan mounted alongside Task details and executes Start, Mark progress and Complete inline", async () => {
  const readyTask = summaryOf(uid(81), "Ready work", { status: "todo", plannedOn: today, estimateMinutes: 30 });
  const activeTask = summaryOf(uid(82), "In flight work", { status: "in_progress", plannedOn: today, estimateMinutes: 45 });
  w.tasks = [readyTask, activeTask];
  w.days[today] = { budgetMinutes: 120, entries: entriesOf(readyTask, activeTask), revision: 1 };
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: "Today" }));
  const readyTitle = await screen.findByRole("button", { name: "Ready work" });
  await user.click(readyTitle);
  await screen.findByRole("region", { name: "Task details" });
  expect(screen.getByRole("region", { name: "Today plan" })).toBeInTheDocument();
  expect(readyTitle).toHaveAttribute("aria-current", "true");
  await user.click(screen.getByRole("button", { name: "Back to tasks" }));
  await user.click(screen.getByRole("button", { name: "Start Ready work" }));
  expect(m2Api.mutate).toHaveBeenCalledWith(expect.objectContaining({ command: "set_task_status", request: expect.objectContaining({ version: { id: readyTask.id, revision: 1 }, status: "in_progress" }) }));
  await screen.findByRole("button", { name: "Mark progress on Ready work" });
  const markProgress = screen.getByRole("button", { name: "Mark progress on In flight work" });
  await waitFor(() => expect(markProgress).toBeEnabled());
  await user.click(markProgress);
  expect(m2Api.mutate).toHaveBeenCalledWith(expect.objectContaining({ command: "mark_task_progress", request: expect.objectContaining({ id: activeTask.id, expectedRevision: 1 }) }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Complete In flight work" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Complete In flight work" }));
  expect(m2Api.mutate).toHaveBeenCalledWith(expect.objectContaining({ command: "set_task_status", request: expect.objectContaining({ version: { id: activeTask.id, revision: 2 }, status: "done" }) }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "In flight work" })).not.toBeInTheDocument());
});
it("Today collapses the Inbox capture bar into a header toggle, opens on click or Ctrl+N, and preserves drafts on Escape", async () => {
  const user = await startApp();
  await user.click(screen.getByRole("button", { name: "Today" }));
  const toggle = await screen.findByRole("button", { name: "Quick capture" });
  const slot = document.getElementById("today-capture-slot")!;
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(slot).toHaveAttribute("hidden");
  expect(screen.getByRole("button", { name: "Plan day" })).toBeEnabled();
  await user.keyboard("{Control>}n{/Control}");
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(slot).not.toHaveAttribute("hidden");
  const input = screen.getByLabelText("Add to Inbox");
  expect(input).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(slot).toHaveAttribute("hidden");
  expect(toggle).toHaveFocus();
  await user.click(toggle);
  expect(input).toHaveFocus();
  await user.type(input, "Keep draft");
  await user.keyboard("{Escape}");
  expect(slot).not.toHaveAttribute("hidden");
  expect(input).toHaveValue("Keep draft");
});
it("Cohesion shell collapses capture on admin/review/historical views, suppresses WIP on admin screens, and marks open reviews in Sidebar", async () => {
  w.wip = { count: 4, waitingCount: 1, limit: 3, overLimit: true };
  w.review = { run: runOf({ id: uid(501), kind: "daily", anchorOn: today, step: 0, state: "open" }), candidates: [] };
  const user = await startApp();
  const slot = document.getElementById("today-capture-slot")!;
  expect(slot).not.toHaveAttribute("hidden");
  expect(document.querySelector(".wip-pill.is-warning")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Daily review" }).querySelector(".nav-live-dot")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Weekly review" }).querySelector(".nav-live-dot")).not.toBeInTheDocument();

  for (const label of ["Planning settings", "Manage groups", "Backup & restore", "Projects"]) {
    await user.click(screen.getByRole("button", { name: label }));
    await screen.findByRole("heading", { level: 1, name: label });
    expect(slot).toHaveAttribute("hidden");
    expect(screen.getByRole("button", { name: "Quick capture" })).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector(".wip-pill")).not.toBeInTheDocument();
  }

  await user.keyboard("{Control>}n{/Control}");
  expect(slot).not.toHaveAttribute("hidden");
  expect(screen.getByLabelText("Add to Inbox")).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(slot).toHaveAttribute("hidden");
});

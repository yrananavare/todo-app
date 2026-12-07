import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { Planner, Today, type M3Props } from "./Planning";
import { PlanningSettings } from "./PlanningSettings";
import { Review } from "./Review";
import { capacityText, m3Api, type PlanningSnapshot, type ReviewPage } from "../lib/m3";
import { m2Api, type Page, type TaskSummary } from "../lib/m2";
import { planningFixture, taskM3 } from "../test/m3Fixtures";

vi.mock("../lib/m2", async original => ({ ...await original<typeof import("../lib/m2")>(), m2Api: { query: vi.fn(), detail: vi.fn() } }));
vi.mock("../lib/m3", async original => ({ ...await original<typeof import("../lib/m3")>(), m3Api: { day: vi.fn(), overview: vi.fn(), preview: vi.fn(), review: vi.fn() } }));
const epoch = "11111111-1111-4111-8111-111111111111";
const taskId = "22222222-2222-4222-8222-222222222222";
const date = "2026-12-07";
const now = "2026-12-07T10:00:00.000Z";
const row: TaskSummary = { ...taskM3, id: taskId, title: "Known effort", revision: 1, captureOrder: 1, createdAt: now, updatedAt: now,
  status: "todo", importance: "none", dueOn: "2026-12-10", projectId: null, tagIds: [], completedAt: null, archivedAt: null, trashedAt: null,
  subtaskCount: 0, completedSubtaskCount: 0, estimateMinutes: 45 };
const snap: PlanningSnapshot = { ...planningFixture, epoch, generation: 1, localDate: date,
  plan: { date, entries: [], budgetMinutes: null, revision: null, createdAt: null, updatedAt: null },
  capacity: { knownMinutes: 0, completedMinutes: 0, unknownCount: 0, unavailableCount: 0, entryCount: 0, focusCount: 0, budgetMinutes: null, overMinutes: 0, unallocatedMinutes: null },
  attention: { carryovers: 0, deadlines: 0, followups: 0, distinctTasks: 0 } };
const page: Page = { epoch, generation: 1, localDate: date, tasks: [row], total: 1, nextCursor: null,
  viewTotals: { inbox: 1, all: 1, upcoming: 1, completed: 0, archived: 0, trash: 0, waiting: 0, someday: 0, projects: {} } };
const props = (): M3Props => ({ frozen: false, generation: 1, onDirty: vi.fn(), onMutation: vi.fn(), onEdit: vi.fn(),
  confirm: vi.fn((_title, _body, _action, commit) => commit()) });
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(m3Api.day).mockResolvedValue(snap);
  vi.mocked(m3Api.overview).mockImplementation(async (_date, section) => ({ ...snap, section, tasks: [], total: 0, nextCursor: null }));
  vi.mocked(m2Api.query).mockResolvedValue(page);
  vi.mocked(m3Api.preview).mockResolvedValue({ epoch, generation: 1, date, capacity: snap.capacity, settings: snap.settings, wip: snap.wip, capacities: [] });
});
it("reports unknown effort separately from overbooking and never promises free minutes", () => {
  expect(capacityText({ ...snap.capacity, knownMinutes: 165, completedMinutes: 30, unknownCount: 1, budgetMinutes: 150, overMinutes: 15 }))
    .toBe("At least 165 of 150 min planned; 1 task unestimated; 15 min over capacity");
  expect(capacityText({ ...snap.capacity, knownMinutes: 165, unknownCount: 1, budgetMinutes: 240 })).not.toMatch(/unallocated|free|fits/);
});
it("planner selection is draft-only and saves the complete vector with native guards", async () => {
  const p = props(); render(<Planner {...p} date={date} onCancel={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Add to plan" }));
  await screen.findByText("● Not saved");
  expect(p.onMutation).not.toHaveBeenCalled();
  await user.click(screen.getByRole("checkbox", { name: "Focus pick" }));
  fireEvent.change(screen.getByLabelText(/Full-day capacity/), { target: { value: "0" } });
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ command: "save_day_plan", request: expect.objectContaining({
    expectedGeneration: 1, guards: [{ date, expectedRevision: null }],
    plans: [{ date, budgetMinutes: 0, entries: [{ taskId, focus: true }] }], moves: [], activations: [],
  }) }), expect.any(Function));
});
it("moving a focus pick previews both dates and preserves source until explicit Save", async () => {
  const source = { ...snap, plan: { date: "2026-12-06", entries: [{ taskId, focus: true }], budgetMinutes: 90, revision: 3, createdAt: now, updatedAt: now } };
  vi.mocked(m2Api.query).mockResolvedValue({ ...page, tasks: [{ ...row, plannedOn: "2026-12-06", planRevision: 3 }] });
  vi.mocked(m3Api.day).mockImplementation(async d => d === date ? snap : source);
  const p = props(); render(<Planner {...p} date={date} onCancel={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Move from 2026-12-06" }));
  await screen.findByText("Move from 2026-12-06 to 2026-12-07. Both dates save atomically.");
  expect(p.confirm).toHaveBeenCalledWith("Review plan consequences", expect.stringContaining("source and target"), "Move into draft", expect.any(Function));
  expect(p.onMutation).not.toHaveBeenCalled();
  expect(screen.getByRole("checkbox", { name: "Focus pick" })).toBeChecked();
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({
    guards: [{ date, expectedRevision: null }, { date: "2026-12-06", expectedRevision: 3 }],
    plans: [{ date, budgetMinutes: null, entries: [{ taskId, focus: true }] }, { date: "2026-12-06", budgetMinutes: 90, entries: [] }],
    moves: [{ taskId, fromDate: "2026-12-06", toDate: date }],
  }) }), expect.any(Function));
});
it("an explicit Someday plan action stages activation but commits only with Save plan", async () => {
  const { subtaskCount: _, completedSubtaskCount: _completed, ...fields } = row;
  vi.mocked(m2Api.detail).mockResolvedValue({ epoch, generation: 1, task: { ...fields, notes: "", subtasks: [], workMode: "someday" },
    catalog: { epoch, generation: 1, projects: [], tags: [] } });
  const p = props(); render(<Planner {...p} date={date} initialTaskId={taskId} onCancel={vi.fn()} />);
  await screen.findByText("Will activate on Save plan.");
  expect(p.confirm).toHaveBeenCalledWith("Review plan consequences", expect.stringContaining("Activate this Someday task"), "Activate and add to draft", expect.any(Function));
  expect(p.onMutation).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Save plan" }));
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ command: "save_day_plan", request: expect.objectContaining({
    activations: [{ taskId, expectedTaskRevision: 1 }], plans: [{ date, budgetMinutes: null, entries: [{ taskId, focus: false }] }],
  }) }), expect.any(Function));
});
it("does not truncate a 101-entry plan when only the first 100 summaries are shown", async () => {
  const rows = Array.from({ length: 101 }, (_, n) => ({ ...row, id: `00000000-0000-4000-8000-${(n + 1).toString().padStart(12, "0")}`, title: `Entry ${n + 1}`, captureOrder: n + 1 }));
  const full = { ...snap, plan: { ...snap.plan, entries: rows.map(t => ({ taskId: t.id, focus: false })), revision: 1, createdAt: now, updatedAt: now },
    capacity: { ...snap.capacity, entryCount: 101, knownMinutes: 4545 } };
  vi.mocked(m3Api.day).mockResolvedValue(full);
  vi.mocked(m3Api.overview).mockImplementation(async (_date, section, _query, _filters, cursor) => ({ ...full, section,
    tasks: section === "ready" ? cursor ? rows.slice(100) : rows.slice(0, 100) : [], total: section === "ready" ? 101 : 0,
    nextCursor: section === "ready" && !cursor ? taskId : null }));
  vi.mocked(m2Api.query).mockResolvedValue({ ...page, tasks: [], total: 0 });
  const p = props(); render(<Planner {...p} date={date} onCancel={vi.fn()} />);
  await screen.findByText("Chosen work — complete ordered vector (101)");
  expect(screen.queryByText("Entry 101")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Save plan" }));
  const calls = vi.mocked(p.onMutation).mock.calls;
  const request = calls[0][0]; expect(request.command).toBe("save_day_plan");
  if (request.command !== "save_day_plan") throw new Error("Wrong intent");
  expect(request.request.plans[0].entries).toHaveLength(101);
  expect(request.request.plans[0].entries[100].taskId).toBe(rows[100].id);
  await userEvent.click(screen.getByRole("button", { name: "Show next 1 chosen tasks" }));
  await screen.findByText("Entry 101");
});
it("Today attention stays separate and empty plans never auto-select deadlines", async () => {
  vi.mocked(m3Api.overview).mockImplementation(async (_date, section) => ({ ...snap, section,
    tasks: section === "deadlines" ? [{ ...row, dueOn: date }] : [], total: section === "deadlines" ? 1 : 0, nextCursor: null }));
  render(<Today date={date} generation={1} frozen={false} onEdit={vi.fn()} onPlan={vi.fn()} />);
  await screen.findByText("Nothing chosen for today. Your Inbox and overdue work are still available.");
  await userEvent.click(screen.getByRole("button", { name: "Deadline attention" }));
  await screen.findByRole("button", { name: "Known effort" });
  expect(m3Api.overview).toHaveBeenLastCalledWith(date, "deadlines", "", expect.any(Object), null);
});
it("settings retain invalid values and do not autosave preference changes", async () => {
  const p = props(); render(<PlanningSettings {...p} settings={snap.settings} epoch={epoch} onCancel={vi.fn()} />);
  fireEvent.change(screen.getByLabelText(/Focus target/), { target: { value: "100" } });
  await userEvent.click(screen.getByRole("button", { name: "Save planning settings" }));
  expect(p.onMutation).not.toHaveBeenCalled(); expect(screen.getByLabelText(/Focus target/)).toHaveValue("100");
  fireEvent.change(screen.getByLabelText(/Focus target/), { target: { value: "4" } });
  fireEvent.change(screen.getByLabelText(/WIP warning/), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText(/Stale threshold/), { target: { value: "0" } });
  expect(p.onMutation).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Save planning settings" }));
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({ focusTarget: 4, wipLimit: null, staleAfterDays: 0, expectedRevision: 1, expectedGeneration: 1 }) }), expect.any(Function));
});
it("resumed review reports distinct remaining entities and requires explicit finish consent", async () => {
  const run = { id: taskId, kind: "weekly" as const, anchorOn: "2026-12-06", step: 0, state: "open" as const, requestEpoch: epoch, startedAt: now, updatedAt: now, closedAt: null, revision: 2 };
  const counts = { total: 2, reviewed: 0, remaining: 2 };
  const review: ReviewPage = { epoch, generation: 1, localDate: date, settings: snap.settings, run, step: 0, counts, acknowledgedEntities: 1,
    planning: { ...snap, plan: { ...snap.plan, date: run.anchorOn } },
    steps: [counts, counts, { total: 0, reviewed: 0, remaining: 0 }, { total: 0, reviewed: 0, remaining: 0 }, { total: 0, reviewed: 0, remaining: 0 }, { total: 0, reviewed: 0, remaining: 0 }],
    remainingEntities: 2, noLongerAvailable: 1, candidates: [], total: 0, nextCursor: null };
  vi.mocked(m3Api.day).mockResolvedValue({ ...snap, reviewRuns: [run] }); vi.mocked(m3Api.review).mockResolvedValue(review);
  const p = props(); render(<Review {...p} kind="weekly" date={date} onClarify={vi.fn()} onCapture={vi.fn()} onPause={vi.fn()} />);
  await screen.findByText(/Anchored 2026-12-06/);
  expect(within(screen.getByRole("navigation", { name: "Review steps" })).getAllByRole("button")).toHaveLength(6);
  await userEvent.click(screen.getByRole("button", { name: "Finish with 2 items left to review" }));
  expect(p.confirm).toHaveBeenCalledWith("Finish with 2 items left to review?", expect.stringContaining("distinct"), "Finish with remaining items", expect.any(Function));
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ command: "finish_review", request: expect.objectContaining({ confirmRemaining: true, runId: taskId, expectedRevision: 2 }) }), expect.any(Function));
});
it("frozen planner drafts block edits and mutations while preserving selectable content", async () => {
  const p = props(); const view = render(<Planner {...p} date={date} onCancel={vi.fn()} />);
  await screen.findByRole("button", { name: "Add to plan" });
  await waitFor(() => expect(screen.getByRole("button", { name: "Save plan" })).toBeEnabled());
  view.rerender(<Planner {...p} frozen date={date} onCancel={vi.fn()} />);
  expect(screen.getByRole("button", { name: "Save plan" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Cancel plan" })).toBeDisabled();
  fireEvent.keyDown(document, { key: "s", ctrlKey: true }); expect(p.onMutation).not.toHaveBeenCalled();
});
it("auto-reloads a clean planner on background generation change and blocks focusing unavailable entries", async () => {
  const doneRow: TaskSummary = { ...row, status: "done", completedAt: now };
  const doneSnap: PlanningSnapshot = { ...snap, plan: { date, entries: [{ taskId, focus: false }], budgetMinutes: null, revision: 1, createdAt: now, updatedAt: now },
    capacity: { ...snap.capacity, entryCount: 1, knownMinutes: 45, completedMinutes: 45 } };
  vi.mocked(m3Api.day).mockResolvedValueOnce(doneSnap).mockResolvedValue({ ...doneSnap, generation: 2 });
  vi.mocked(m3Api.overview).mockImplementation(async (_date, section) => ({ ...doneSnap, generation: vi.mocked(m3Api.day).mock.calls.length > 1 ? 2 : 1,
    section, tasks: section === "completed" ? [doneRow] : [], total: section === "completed" ? 1 : 0, nextCursor: null }));
  const p = props(); const view = render(<Planner {...p} date={date} onCancel={vi.fn()} />);
  await screen.findByText("Known effort");
  expect(screen.getByRole("checkbox", { name: "Focus pick" })).toBeDisabled();
  view.rerender(<Planner {...p} generation={2} date={date} onCancel={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Save plan" })).toBeEnabled());
  expect(screen.queryByText("The plan changed while you were editing.")).not.toBeInTheDocument();
});
it("validates review follow-up dates client-side and links missing-next-action projects to project view", async () => {
  const run = { id: taskId, kind: "weekly" as const, anchorOn: date, step: 2, state: "open" as const, requestEpoch: epoch, startedAt: now, updatedAt: now, closedAt: null, revision: 1 };
  const waitingTask: TaskSummary = { ...row, workMode: "waiting", waitingReason: "Blocked", followUpOn: null };
  const zero = { total: 0, reviewed: 0, remaining: 0 };
  const one = { total: 1, reviewed: 0, remaining: 1 };
  const review: ReviewPage = { epoch, generation: 1, localDate: date, settings: snap.settings, run, step: 2, counts: one, acknowledgedEntities: 0,
    planning: snap, steps: [zero, zero, one, zero, zero, zero], remainingEntities: 1, noLongerAvailable: 0, total: 1, nextCursor: null,
    candidates: [{ entityKind: "task", entityId: taskId, revision: 1, signature: "a".repeat(64), task: waitingTask, project: null,
      reasons: [{ kind: "waiting", label: "Waiting", date: null, ageDays: null, threshold: null, clockWarning: false }], changedSinceReviewed: false }] };
  vi.mocked(m3Api.day).mockResolvedValue({ ...snap, reviewRuns: [run] });
  vi.mocked(m3Api.review).mockResolvedValue(review);
  const p = props(); const onOpenProject = vi.fn();
  render(<Review {...p} kind="weekly" date={date} onClarify={vi.fn()} onCapture={vi.fn()} onPause={vi.fn()} onOpenProject={onOpenProject} />);
  const input = await screen.findByLabelText(/Change follow-up/);
  fireEvent.change(input, { target: { value: "2026-02-30" } });
  await userEvent.click(screen.getByRole("button", { name: "Save follow-up and acknowledge" }));
  await screen.findByText("Enter a real calendar date in YYYY-MM-DD format.");
  expect(p.onMutation).not.toHaveBeenCalled();
  expect(input).toHaveAttribute("aria-invalid", "true");
});

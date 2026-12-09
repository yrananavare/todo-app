import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { Modal } from "./Modal";
import { Planner, Today, type M3Props } from "./Planning";
import { PlanningSettings } from "./PlanningSettings";
import { Review } from "./Review";
import { capacityText, emptyFilters, m3Api, type PlanningSnapshot, type ReviewPage } from "../lib/m3";
import { m2Api, type Ack, type Catalog, type Page, type TaskSummary } from "../lib/m2";
import { groupM3, planningFixture, taskM3 } from "../test/m3Fixtures";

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
const largePlan = () => {
  const rows = Array.from({ length: 101 }, (_, n) => ({ ...row, id: `00000000-0000-4000-8000-${(n + 1).toString().padStart(12, "0")}`, title: `Entry ${n + 1}`, captureOrder: n + 1 }));
  const full = { ...snap, plan: { ...snap.plan, entries: rows.map(t => ({ taskId: t.id, focus: false })), revision: 1, createdAt: now, updatedAt: now },
    capacity: { ...snap.capacity, entryCount: 101, knownMinutes: 4545 } };
  vi.mocked(m3Api.day).mockResolvedValue(full);
  vi.mocked(m3Api.overview).mockImplementation(async (_date, section, _query, _filters, cursor) => ({ ...full, section,
    tasks: section === "ready" ? cursor ? rows.slice(100) : rows.slice(0, 100) : [], total: section === "ready" ? 101 : 0,
    nextCursor: section === "ready" && !cursor ? taskId : null }));
  vi.mocked(m2Api.query).mockResolvedValue({ ...page, tasks: [], total: 0 });
  return rows;
};
it("does not truncate a 101-entry plan when only the first 100 summaries are shown", async () => {
  const rows = largePlan();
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
it("keeps the moved row visible and focused when it crosses the 100-row display window", async () => {
  largePlan();
  render(<Planner {...props()} date={date} onCancel={vi.fn()} />);
  await screen.findByText("Chosen work — complete ordered vector (101)");
  await userEvent.click(screen.getByRole("button", { name: "Move down: Entry 100, position 100" }));
  expect(screen.getByRole("status")).toHaveTextContent("Moved “Entry 100” to position 101 of 101. Not saved.");
  expect(screen.getByText("Entry 101")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Move up: Entry 100, position 101" })).toHaveFocus();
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
  expect(screen.getByRole("button", { name: "Close planner" })).toBeDisabled();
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
const reviewRun = { id: taskId, kind: "weekly" as const, anchorOn: date, step: 0, state: "open" as const, requestEpoch: epoch, startedAt: now, updatedAt: now, closedAt: null, revision: 1 };
const reviewCandidate = (id: string, title: string, revision = 1, signature = "a".repeat(64)): ReviewPage["candidates"][number] => ({
  entityKind: "task", entityId: id, revision, signature, task: { ...row, id, title, revision }, project: null,
  reasons: [{ kind: "inbox", label: "Active Inbox task", date: null, ageDays: null, threshold: null, clockWarning: false }], changedSinceReviewed: false });
const reviewPage = (candidates: ReviewPage["candidates"]): ReviewPage => {
  const counts = { total: candidates.length, reviewed: 0, remaining: candidates.length };
  const zero = { total: 0, reviewed: 0, remaining: 0 };
  return { epoch, generation: 1, localDate: date, settings: snap.settings, run: reviewRun, step: 0, counts, acknowledgedEntities: 0,
    planning: snap, steps: [counts, zero, zero, zero, zero, zero], remainingEntities: candidates.length, noLongerAvailable: 0,
    total: candidates.length, nextCursor: null, candidates };
};
it("saves a review-embedded plan against the candidate's current revision and reports a changed review or vanished candidate", async () => {
  const { subtaskCount: _, completedSubtaskCount: _completed, ...fields } = row;
  vi.mocked(m2Api.detail).mockResolvedValue({ epoch, generation: 1, task: { ...fields, notes: "", subtasks: [] }, catalog: { epoch, generation: 1, projects: [], tags: [] } });
  vi.mocked(m3Api.day).mockResolvedValue({ ...snap, reviewRuns: [reviewRun] });
  vi.mocked(m3Api.review).mockResolvedValue(reviewPage([reviewCandidate(taskId, "Known effort")]));
  const p = props(); render(<Review {...p} kind="weekly" date={date} onClarify={vi.fn()} onCapture={vi.fn()} onPause={vi.fn()} />);
  await userEvent.click(await screen.findByRole("button", { name: "Plan deliberately" }));
  await screen.findByText(/Chosen work — complete ordered vector \(1\)/);
  vi.mocked(m3Api.review).mockResolvedValue({ ...reviewPage([reviewCandidate(taskId, "Known effort")]), generation: 2 });
  await userEvent.click(screen.getByRole("button", { name: "Save plan" }));
  await screen.findByText(/A plan changed while you were editing/);
  vi.mocked(m3Api.review).mockResolvedValue({ ...reviewPage([reviewCandidate(taskId, "Known effort")]), step: 1, run: { ...reviewRun, step: 1 } });
  await userEvent.click(screen.getByRole("button", { name: "Save plan" }));
  await screen.findByText(/The review changed/);
  expect(p.onMutation).not.toHaveBeenCalled();
  vi.mocked(m3Api.review).mockResolvedValue(reviewPage([reviewCandidate(taskId, "Known effort", 2, "b".repeat(64))]));
  await userEvent.click(screen.getByRole("button", { name: "Save plan" }));
  await waitFor(() => expect(p.onMutation).toHaveBeenCalledTimes(1));
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ command: "apply_review_action", request: expect.objectContaining({
    entityId: taskId, expectedEntityRevision: 2, signature: "b".repeat(64), expectedGeneration: 1, action: expect.objectContaining({ kind: "plan" }) }) }), expect.any(Function));
  vi.mocked(m3Api.review).mockResolvedValue(reviewPage([]));
  await userEvent.click(screen.getByRole("button", { name: "Save plan" }));
  await screen.findByText(/This item changed since review/);
  expect(p.onMutation).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/Chosen work — complete ordered vector \(1\)/)).toBeInTheDocument();
});
it("finds a review-embedded candidate on a later review page before saving the plan", async () => {
  const { subtaskCount: _, completedSubtaskCount: _completed, ...fields } = row;
  vi.mocked(m2Api.detail).mockResolvedValue({ epoch, generation: 1, task: { ...fields, notes: "", subtasks: [] }, catalog: { epoch, generation: 1, projects: [], tags: [] } });
  vi.mocked(m3Api.day).mockResolvedValue({ ...snap, reviewRuns: [reviewRun] });
  vi.mocked(m3Api.review).mockResolvedValue(reviewPage([reviewCandidate(taskId, "Known effort")]));
  const p = props(); render(<Review {...p} kind="weekly" date={date} onClarify={vi.fn()} onCapture={vi.fn()} onPause={vi.fn()} />);
  await userEvent.click(await screen.findByRole("button", { name: "Plan deliberately" }));
  await screen.findByText(/Chosen work — complete ordered vector \(1\)/);
  vi.mocked(m3Api.review).mockReset()
    .mockResolvedValueOnce({ ...reviewPage([]), nextCursor: "next-page" })
    .mockResolvedValueOnce(reviewPage([reviewCandidate(taskId, "Known effort", 3, "c".repeat(64))]));
  await userEvent.click(screen.getByRole("button", { name: "Save plan" }));
  await waitFor(() => expect(p.onMutation).toHaveBeenCalledTimes(1));
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({ expectedEntityRevision: 3, signature: "c".repeat(64) }) }), expect.any(Function));
  expect(m3Api.review).toHaveBeenLastCalledWith(taskId, 0, "", "next-page");
});
it("reloads the review once per acknowledged change: the shared generation reloads it, a replay reloads explicitly", async () => {
  vi.mocked(m3Api.day).mockResolvedValue({ ...snap, reviewRuns: [reviewRun] });
  vi.mocked(m3Api.review).mockResolvedValue(reviewPage([reviewCandidate(taskId, "Only candidate")]));
  let acknowledge!: (ack: Ack) => void;
  const p = { ...props(), onMutation: vi.fn((_intent, done: (ack: Ack) => void) => { acknowledge = done; }) };
  const view = render(<Review {...p} kind="weekly" date={date} onClarify={vi.fn()} onCapture={vi.fn()} onPause={vi.fn()} />);
  await userEvent.click((await screen.findAllByRole("button", { name: "Keep / acknowledge" }))[0]);
  const loaded = vi.mocked(m3Api.review).mock.calls.length;
  await act(async () => acknowledge({ committedGeneration: 2, replayed: false } as Ack));
  await act(async () => { await Promise.resolve(); });
  expect(m3Api.review).toHaveBeenCalledTimes(loaded);
  view.rerender(<Review {...p} generation={2} kind="weekly" date={date} onClarify={vi.fn()} onCapture={vi.fn()} onPause={vi.fn()} />);
  await waitFor(() => expect(m3Api.review).toHaveBeenCalledTimes(loaded + 1));
  await act(async () => acknowledge({ committedGeneration: 2, replayed: true } as Ack));
  await waitFor(() => expect(m3Api.review).toHaveBeenCalledTimes(loaded + 2));
});
it("announces a review action and moves focus to the next candidate", async () => {
  const other = "33333333-3333-4333-8333-333333333333";
  vi.mocked(m3Api.day).mockResolvedValue({ ...snap, reviewRuns: [reviewRun] });
  vi.mocked(m3Api.review).mockResolvedValueOnce(reviewPage([reviewCandidate(taskId, "First candidate"), reviewCandidate(other, "Second candidate")]))
    .mockResolvedValue(reviewPage([reviewCandidate(other, "Second candidate")]));
  const p = { ...props(), onMutation: vi.fn((_intent, done: (ack: Ack) => void) => done({} as Ack)) };
  render(<Review {...p} kind="weekly" date={date} onClarify={vi.fn()} onCapture={vi.fn()} onPause={vi.fn()} />);
  await userEvent.click((await screen.findAllByRole("button", { name: "Keep / acknowledge" }))[0]);
  await waitFor(() => expect(screen.getByRole("heading", { name: "Second candidate" })).toHaveFocus());
  expect(screen.getByRole("status")).toHaveTextContent("Reviewed “First candidate”. 1 remaining in this step.");
});
it("keeps focus on the moved item and announces reorder and removal in the draft plan", async () => {
  const second: TaskSummary = { ...row, id: "33333333-3333-4333-8333-333333333333", title: "Second task", captureOrder: 2 };
  const full: PlanningSnapshot = { ...snap, plan: { date, entries: [{ taskId, focus: false }, { taskId: second.id, focus: false }], budgetMinutes: null, revision: 1, createdAt: now, updatedAt: now },
    capacity: { ...snap.capacity, entryCount: 2, knownMinutes: 90 } };
  vi.mocked(m3Api.day).mockResolvedValue(full);
  vi.mocked(m3Api.overview).mockImplementation(async (_date, section) => ({ ...full, section, tasks: section === "ready" ? [row, second] : [], total: section === "ready" ? 2 : 0, nextCursor: null }));
  vi.mocked(m2Api.query).mockResolvedValue({ ...page, tasks: [], total: 0 });
  render(<Planner {...props()} date={date} onCancel={vi.fn()} />);
  const user = userEvent.setup();
  await screen.findByText("Chosen work — complete ordered vector (2)");
  await user.click(screen.getByRole("button", { name: /Move down: Known effort/ }));
  expect(screen.getByRole("status")).toHaveTextContent("Moved “Known effort” to position 2 of 2. Not saved.");
  expect(screen.getByRole("button", { name: /Move up: Known effort, position 2/ })).toHaveFocus();
  await user.click(screen.getByRole("button", { name: /Remove from plan: Second task/ }));
  expect(screen.getByRole("status")).toHaveTextContent("Removed “Second task” from the draft plan; 1 chosen. Not saved.");
  expect(screen.getByRole("checkbox", { name: "Focus pick" })).toHaveFocus();
});
it("keeps the Already chosen picker button focusable and announces an added task without duplicating it", async () => {
  render(<Planner {...props()} date={date} onCancel={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Add to plan" }));
  const chosen = screen.getByRole("button", { name: "Already chosen" });
  expect(chosen).toHaveAttribute("aria-disabled", "true");
  expect(chosen).not.toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent("Added “Known effort” to the draft plan at position 1. Not saved.");
  await user.click(chosen);
  expect(screen.getByText("Chosen work — complete ordered vector (1)")).toBeInTheDocument();
  expect(screen.getAllByText("Known effort").length).toBeGreaterThan(0);
  expect(chosen).toHaveFocus();
});
it("returns focus to the picker button after a confirmed move once the busy planner re-enables it", async () => {
  const source = { ...snap, plan: { date: "2026-12-06", entries: [{ taskId, focus: true }], budgetMinutes: 90, revision: 3, createdAt: now, updatedAt: now } };
  vi.mocked(m2Api.query).mockResolvedValue({ ...page, tasks: [{ ...row, plannedOn: "2026-12-06", planRevision: 3 }] });
  let release!: () => void;
  vi.mocked(m3Api.day).mockImplementation(async d => {
    if (d === date) return snap;
    await new Promise<void>(resolve => { release = resolve; });
    return source;
  });
  const base = props();
  const Harness = () => {
    const [dialog, setDialog] = useState<{ title: string; action: string; commit: () => void } | null>(null);
    return <main><h1 tabIndex={-1}>Plan</h1>
      <Planner {...base} date={date} onCancel={vi.fn()} confirm={(title, _body, action, commit) => setDialog({ title, action, commit: () => { setDialog(null); commit(); } })} />
      {dialog && <Modal title={dialog.title} onCancel={() => setDialog(null)}><button data-safe-focus onClick={dialog.commit}>{dialog.action}</button></Modal>}</main>;
  };
  render(<Harness />);
  const user = userEvent.setup();
  const invoker = await screen.findByRole("button", { name: "Move from 2026-12-06" });
  await user.click(invoker);
  await user.click(await screen.findByRole("button", { name: "Move into draft" }));
  expect(invoker).toBeDisabled();
  expect(document.body).toHaveFocus();
  await act(async () => release());
  await waitFor(() => expect(invoker).toHaveFocus());
  expect(screen.getByRole("status")).toHaveTextContent("Added “Known effort” to the draft plan at position 1. Not saved.");
});
it("shows a changed plan by task title and difference instead of raw JSON", async () => {
  const p = props(); const view = render(<Planner {...p} date={date} onCancel={vi.fn()} />);
  await userEvent.click(await screen.findByRole("button", { name: "Add to plan" }));
  vi.mocked(m3Api.day).mockResolvedValue({ ...snap, generation: 2, plan: { date, entries: [{ taskId, focus: true }], budgetMinutes: 30, revision: 1, createdAt: now, updatedAt: now } });
  view.rerender(<Planner {...p} generation={2} date={date} onCancel={vi.fn()} />);
  const conflict = await screen.findByRole("region", { name: "Plan conflict" });
  expect(within(conflict).getAllByText("Known effort").length).toBeGreaterThan(0);
  expect(within(conflict).getByText("Capacity: 30 min → no capacity set")).toBeInTheDocument();
  expect(within(conflict).getByText("No longer a focus pick: Known effort")).toBeInTheDocument();
  expect(conflict.textContent).not.toMatch(/"taskId"|"entries"|[0-9a-f]{8}-[0-9a-f]{4}-/);
});
it("associates a settings validation error with the invalid field", async () => {
  const p = props(); render(<PlanningSettings {...p} settings={snap.settings} epoch={epoch} onCancel={vi.fn()} />);
  const input = screen.getByLabelText(/Focus target/);
  fireEvent.change(input, { target: { value: "100" } });
  await userEvent.click(screen.getByRole("button", { name: "Save planning settings" }));
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(input).toHaveAccessibleDescription(/Enter focus 1–99/);
  expect(input).toHaveFocus();
  fireEvent.change(input, { target: { value: "4" } });
  expect(input).toHaveAttribute("aria-invalid", "false");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
it("Today surfaces GTD chips, groups focus picks on unfiltered Ready, and preserves flat order while searching", async () => {
  const projectId = "44444444-4444-4444-8444-444444444444";
  const tagId = "55555555-5555-4555-8555-555555555555";
  const otherId = "33333333-3333-4333-8333-333333333333";
  const catalog: Catalog = { epoch, generation: 1,
    projects: [{ ...groupM3, id: projectId, name: "Website relaunch", revision: 1, createdAt: now, updatedAt: now, affectedTasks: 1, openTasks: 1, completedTasks: 0 }],
    tags: [{ ...groupM3, id: tagId, name: "Deep work", revision: 1, createdAt: now, updatedAt: now, affectedTasks: 1, openTasks: 1, completedTasks: 0 }] };
  const nextTask: TaskSummary = { ...row, id: otherId, title: "Call bank", status: "todo", importance: "none", estimateMinutes: null, plannedOn: date, dueOn: "2026-12-06" };
  const focusTask: TaskSummary = { ...row, id: taskId, title: "Draft homepage copy", status: "in_progress", importance: "high", estimateMinutes: 90,
    plannedOn: date, dueOn: date, projectId, tagIds: [tagId], subtaskCount: 5, completedSubtaskCount: 2 };
  const richSnap: PlanningSnapshot = { ...snap,
    plan: { date, entries: [{ taskId: otherId, focus: false }, { taskId, focus: true }], budgetMinutes: 150, revision: 2, createdAt: now, updatedAt: now },
    capacity: { ...snap.capacity, entryCount: 3, focusCount: 1, knownMinutes: 110, completedMinutes: 20, unknownCount: 1, budgetMinutes: 150 },
    reviewRuns: [{ ...reviewRun, kind: "daily" }] };
  vi.mocked(m3Api.overview).mockImplementation(async (_date, section) => ({ ...richSnap, section, tasks: [nextTask, focusTask], total: 2, nextCursor: null }));
  const onDailyReview = vi.fn();
  render(<Today date={date} generation={1} frozen={false} catalog={catalog} onEdit={vi.fn()} onPlan={vi.fn()} onDailyReview={onDailyReview} />);
  await screen.findByRole("heading", { level: 3, name: "Ready (2)" });
  expect(screen.getByText("20 min done")).toBeInTheDocument();
  expect(screen.getByText("At least 1 h 30 min left")).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 4, name: /Focus picks/ })).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 4, name: /Planned next/ })).toBeInTheDocument();
  const focusRow = screen.getByRole("button", { name: "Draft homepage copy" }).closest("li")!;
  expect(within(focusRow).getByText("Website relaunch")).toBeInTheDocument();
  expect(within(focusRow).getByText("Deep work")).toBeInTheDocument();
  expect(within(focusRow).getByText("1 h 30 min")).toBeInTheDocument();
  expect(within(focusRow).getByText(/2\/5/)).toBeInTheDocument();
  expect(within(focusRow).getByText("Due today")).toBeInTheDocument();
  expect(focusRow.textContent).not.toMatch(/Already planned/);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Resume daily review" }));
  expect(onDailyReview).toHaveBeenCalledTimes(1);
  await user.type(screen.getByLabelText("Search title or notes in this section"), "a");
  await user.click(screen.getByRole("button", { name: "Search section" }));
  await waitFor(() => expect(screen.queryByRole("heading", { level: 4, name: /Focus picks/ })).not.toBeInTheDocument());
  const titles = screen.getAllByRole("button", { name: /Call bank|Draft homepage copy/ });
  expect(titles[0]).toHaveAccessibleName("Call bank");
});
it("Today forwards quick status, priority and context-tag filters and clears them on reset or section change", async () => {
  const tagId = "55555555-5555-4555-8555-555555555555";
  const catalog: Catalog = { epoch, generation: 1, projects: [],
    tags: [{ ...groupM3, id: tagId, name: "Quick win", revision: 1, createdAt: now, updatedAt: now, affectedTasks: 1, openTasks: 1, completedTasks: 0 }] };
  render(<Today date={date} generation={1} frozen={false} catalog={catalog} onEdit={vi.fn()} onPlan={vi.fn()} />);
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: "Ready (0)" });
  const toggle = screen.getByRole("button", { name: "Filters" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  await user.click(screen.getByRole("button", { name: "In progress" }));
  await waitFor(() => expect(m3Api.overview).toHaveBeenLastCalledWith(date, "ready", "", expect.objectContaining({ statuses: ["in_progress"] }), null));
  await user.click(screen.getByRole("button", { name: "Quick win" }));
  await waitFor(() => expect(m3Api.overview).toHaveBeenLastCalledWith(date, "ready", "", expect.objectContaining({ statuses: ["in_progress"], tagIds: [tagId] }), null));
  expect(screen.getByRole("button", { name: "Filters 2" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  await waitFor(() => expect(m3Api.overview).toHaveBeenLastCalledWith(date, "ready", "", emptyFilters, null));
  await user.click(screen.getByRole("button", { name: "High priority" }));
  await waitFor(() => expect(m3Api.overview).toHaveBeenLastCalledWith(date, "ready", "", expect.objectContaining({ importances: ["high"] }), null));
  await user.click(screen.getByRole("button", { name: "Completed" }));
  await waitFor(() => expect(m3Api.overview).toHaveBeenLastCalledWith(date, "completed", "", emptyFilters, null));
});
it("Today invokes inline Complete, Start and Mark progress actions from Ready rows", async () => {
  const startedId = "33333333-3333-4333-8333-333333333333";
  const todoTask: TaskSummary = { ...row, id: taskId, title: "Todo task", status: "todo", plannedOn: date };
  const startedTask: TaskSummary = { ...row, id: startedId, title: "Started task", status: "in_progress", plannedOn: date };
  const daySnap: PlanningSnapshot = { ...snap, plan: { date, entries: [{ taskId, focus: false }, { taskId: startedId, focus: false }], budgetMinutes: null, revision: 1, createdAt: now, updatedAt: now },
    capacity: { ...snap.capacity, entryCount: 2, knownMinutes: 90 } };
  vi.mocked(m3Api.overview).mockResolvedValue({ ...daySnap, section: "ready", tasks: [todoTask, startedTask], total: 2, nextCursor: null });
  const onComplete = vi.fn(), onStart = vi.fn(), onProgress = vi.fn();
  render(<Today date={date} generation={1} frozen={false} onEdit={vi.fn()} onPlan={vi.fn()} onComplete={onComplete} onStart={onStart} onProgress={onProgress} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Start Todo task" }));
  expect(onStart).toHaveBeenCalledWith(todoTask, epoch);
  await user.click(screen.getByRole("button", { name: "Mark progress on Started task" }));
  expect(onProgress).toHaveBeenCalledWith(startedTask, epoch, 1);
  await user.click(screen.getByRole("button", { name: "Complete Todo task" }));
  expect(onComplete).toHaveBeenCalledWith(todoTask, epoch, [startedId]);
});

it("Planner supports quick date stepping and draft-only capacity presets", async () => {
  const tomorrow = "2026-12-08";
  vi.mocked(m3Api.day).mockImplementation(async d => ({ ...snap, plan: { ...snap.plan, date: d } }));
  const p = props();
  render(<Planner {...p} date={date} onCancel={vi.fn()} />);
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: "Plan day — 2026-12-07" });
  await user.click(screen.getByRole("button", { name: /^Tomorrow/ }));
  await screen.findByRole("heading", { name: `Plan day — ${tomorrow}` });
  await user.click(screen.getByRole("button", { name: "4h" }));
  expect(screen.getByLabelText(/Full-day capacity/)).toHaveValue("240");
  expect(screen.getByText("● Not saved")).toBeInTheDocument();
  expect(p.onMutation).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Clear capacity budget" }));
  expect(screen.getByLabelText(/Full-day capacity/)).toHaveValue("");
});

it("Planner picker hides completed tasks by default and supports attention, inbox, sort and unplanned filters", async () => {
  const doneTask: TaskSummary = { ...row, id: "33333333-3333-4333-8333-333333333333", title: "Finished work", status: "done", completedAt: now };
  const carryoverTask: TaskSummary = { ...row, id: "44444444-4444-4444-8444-444444444444", title: "Carryover work", plannedOn: "2026-12-06", planRevision: 1 };
  const richSnap: PlanningSnapshot = { ...snap, attention: { carryovers: 1, deadlines: 0, followups: 0, distinctTasks: 1 } };
  vi.mocked(m3Api.day).mockResolvedValue(richSnap);
  vi.mocked(m3Api.overview).mockImplementation(async (_d, section) => ({ ...richSnap, section,
    tasks: section === "carryovers" ? [carryoverTask] : [], total: section === "carryovers" ? 1 : 0, nextCursor: null }));
  vi.mocked(m2Api.query).mockResolvedValue({ ...page, tasks: [row, doneTask], total: 2 });
  render(<Planner {...props()} date={date} onCancel={vi.fn()} />);
  const user = userEvent.setup();
  await screen.findByText("Known effort");
  expect(screen.queryByText("Finished work")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Show done (1)" }));
  expect(screen.getByText("Finished work")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /Needs attention/ }));
  await screen.findByText("Carryover work");
  await user.click(screen.getByRole("button", { name: /Inbox/ }));
  await waitFor(() => expect(m2Api.query).toHaveBeenLastCalledWith(expect.objectContaining({ view: "inbox" })));
  await user.click(screen.getByRole("button", { name: "Unplanned" }));
  await waitFor(() => expect(m2Api.query).toHaveBeenLastCalledWith(expect.objectContaining({ planned: { kind: "unplanned" } })));
  await user.selectOptions(screen.getByLabelText("Sort candidates"), "due");
  await waitFor(() => expect(m2Api.query).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "due" })));
});

it("Planner saves an inline quick estimate and silently rebases generation without a false plan conflict", async () => {
  const unsized: TaskSummary = { ...row, title: "Book dentist", estimateMinutes: null };
  vi.mocked(m2Api.query).mockResolvedValue({ ...page, tasks: [unsized], total: 1 });
  const { subtaskCount: _, completedSubtaskCount: _completed, ...fields } = unsized;
  vi.mocked(m2Api.detail).mockResolvedValueOnce({ epoch, generation: 1, task: { ...fields, notes: "", subtasks: [] }, catalog: { epoch, generation: 1, projects: [], tags: [] } })
    .mockResolvedValue({ epoch, generation: 2, task: { ...fields, notes: "", subtasks: [], estimateMinutes: 20, revision: 2 }, catalog: { epoch, generation: 2, projects: [], tags: [] } });
  const p = { ...props(), onMutation: vi.fn((_intent, done: (ack: Ack) => void) => done({} as Ack)) };
  const view = render(<Planner {...p} date={date} onCancel={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Add to plan" }));
  await user.click(screen.getByRole("button", { name: "Add estimate for Book dentist" }));
  await user.click(screen.getByRole("button", { name: "20m" }));
  await user.click(screen.getByRole("button", { name: "Save estimate" }));
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ command: "update_task", request: expect.objectContaining({
    task: expect.objectContaining({ estimateMinutes: 20 }),
  }) }), expect.any(Function));
  const gen2Snap = { ...snap, generation: 2 };
  vi.mocked(m3Api.day).mockResolvedValue(gen2Snap);
  vi.mocked(m3Api.overview).mockImplementation(async (_d, section) => ({ ...gen2Snap, section, tasks: [], total: 0, nextCursor: null }));
  view.rerender(<Planner {...p} generation={2} date={date} onCancel={vi.fn()} />);
  await waitFor(() => expect(screen.queryByRole("region", { name: "Plan conflict" })).not.toBeInTheDocument());
  expect(screen.getByText("● Not saved")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save plan" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Save plan" }));
  expect(p.onMutation).toHaveBeenLastCalledWith(expect.objectContaining({ command: "save_day_plan", request: expect.objectContaining({
    expectedGeneration: 2,
    plans: [{ date, budgetMinutes: null, entries: [{ taskId, focus: false }] }],
  }) }), expect.any(Function));
});

it("Planner supports drag-and-drop reordering of chosen tasks", async () => {
  const second: TaskSummary = { ...row, id: "33333333-3333-4333-8333-333333333333", title: "Second task", captureOrder: 2 };
  const full: PlanningSnapshot = { ...snap, plan: { date, entries: [{ taskId, focus: false }, { taskId: second.id, focus: false }], budgetMinutes: null, revision: 1, createdAt: now, updatedAt: now },
    capacity: { ...snap.capacity, entryCount: 2, knownMinutes: 90 } };
  vi.mocked(m3Api.day).mockResolvedValue(full);
  vi.mocked(m3Api.overview).mockImplementation(async (_d, section) => ({ ...full, section, tasks: section === "ready" ? [row, second] : [], total: section === "ready" ? 2 : 0, nextCursor: null }));
  vi.mocked(m2Api.query).mockResolvedValue({ ...page, tasks: [], total: 0 });
  const view = render(<Planner {...props()} date={date} onCancel={vi.fn()} />);
  await screen.findByText("Chosen work — complete ordered vector (2)");
  const rows = view.container.querySelectorAll<HTMLLIElement>(".plan-entries > li");
  const dataTransfer = { effectAllowed: "move", dropEffect: "move", setData: vi.fn() };
  fireEvent.dragStart(rows[1], { dataTransfer });
  fireEvent.dragOver(rows[0], { dataTransfer });
  fireEvent.drop(rows[0], { dataTransfer });
  expect(screen.getByRole("status")).toHaveTextContent("Moved “Second task” to position 1 of 2. Not saved.");
  const titlesAfter = [...view.container.querySelectorAll(".plan-entry-title")].map(el => el.textContent);
  expect(titlesAfter).toEqual(["Second task", "Known effort"]);
});

it("Review renders GTD catalog chips, step checkmarks, and right-rail Plan day action", async () => {
  const projectId = "44444444-4444-4444-8444-444444444444";
  const tagId = "55555555-5555-4555-8555-555555555555";
  const catalog: Catalog = { epoch, generation: 1,
    projects: [{ ...groupM3, id: projectId, name: "Launch", revision: 1, createdAt: now, updatedAt: now, affectedTasks: 1, openTasks: 1, completedTasks: 0 }],
    tags: [{ ...groupM3, id: tagId, name: "Deep work", revision: 1, createdAt: now, updatedAt: now, affectedTasks: 1, openTasks: 1, completedTasks: 0 }] };
  const run = { id: "66666666-6666-4666-8666-666666666666", kind: "daily" as const, anchorOn: date, step: 0, state: "open" as const, requestEpoch: epoch, startedAt: now, updatedAt: now, closedAt: null, revision: 1 };
  const taskWithCatalog: TaskSummary = { ...row, projectId, tagIds: [tagId], importance: "high", estimateMinutes: 45, dueOn: "2026-12-01" };
  vi.mocked(m3Api.day).mockResolvedValue({ ...snap, reviewRuns: [run] });
  vi.mocked(m3Api.review).mockResolvedValue({ epoch, generation: 1, localDate: date, run, step: 0, settings: snap.settings, total: 1,
    steps: [{ total: 1, reviewed: 0, remaining: 1 }, { total: 2, reviewed: 2, remaining: 0 }, { total: 0, reviewed: 0, remaining: 0 }, { total: 0, reviewed: 0, remaining: 0 }],
    counts: { total: 1, reviewed: 0, remaining: 1 }, acknowledgedEntities: 2, noLongerAvailable: 0, remainingEntities: 1,
    planning: snap, nextCursor: null,
    candidates: [{ entityKind: "task", entityId: taskId, revision: 1, signature: "sig-1", changedSinceReviewed: false,
      reasons: [{ kind: "overdue", label: "Overdue deadline", date: "2026-12-01", ageDays: null, threshold: null, clockWarning: false }], task: taskWithCatalog, project: null }] });
  const onPlanDay = vi.fn();
  const view = render(<Review {...props()} kind="daily" date={date} inShell catalog={catalog} onClarify={vi.fn()} onCapture={vi.fn()} onPause={vi.fn()} onPlanDay={onPlanDay} />);
  await screen.findByRole("heading", { name: "Known effort" });
  expect(view.container.querySelector("h2")).toHaveClass("sr-only");
  expect(screen.getByText("Launch")).toBeInTheDocument();
  expect(screen.getByText("Deep work")).toBeInTheDocument();
  expect(screen.getByText("45 min")).toBeInTheDocument();
  expect(view.container.querySelectorAll(".review-steps button")[1]).toHaveClass("is-step-done");
  await userEvent.click(screen.getByRole("button", { name: "Open Plan day" }));
  expect(onPlanDay).toHaveBeenCalledWith(date);
});

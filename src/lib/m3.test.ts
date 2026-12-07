import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { editable, editorError, m2Api, reasonError, type EditableTask, type Mutation } from "./m2";
import { m3Api, type PlanningSnapshot } from "./m3";
import { countsM3, editableM3, planningFixture, previewM3 } from "../test/m3Fixtures";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const epoch = "11111111-1111-4111-8111-111111111111";
const task = "22222222-2222-4222-8222-222222222222";
const date = "2026-12-07";
const now = "2026-12-07T10:00:00.000Z";
const day: PlanningSnapshot = { ...planningFixture, epoch, generation: 1, localDate: date,
  plan: { date, entries: [], budgetMinutes: null, revision: null, createdAt: null, updatedAt: null },
  capacity: { knownMinutes: 0, completedMinutes: 0, unknownCount: 0, unavailableCount: 0, entryCount: 0, focusCount: 0, budgetMinutes: null, overMinutes: 0, unallocatedMinutes: null },
  attention: { carryovers: 0, deadlines: 0, followups: 0, distinctTasks: 0 } };
beforeEach(() => vi.resetAllMocks());

it("validates virtual plan snapshots and rejects malformed authoritative summaries", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(day);
  expect(await m3Api.day(date)).toEqual(day);
  expect(invoke).toHaveBeenLastCalledWith("get_day_plan", { request: { date } });
  for (const invalid of [{ ...day, generation: 2 ** 53 }, { ...day, plan: { ...day.plan, revision: 1 } },
    { ...day, wip: { count: 4, waitingCount: 2, limit: 3, overLimit: false } },
    { ...day, capacity: { ...day.capacity, unknownCount: 1, unallocatedMinutes: 90 } },
    { ...day, settings: { ...day.settings, staleAfterDays: 3651 } }]) {
    vi.mocked(invoke).mockResolvedValueOnce(invalid);
    await expect(m3Api.day(date)).rejects.toMatchObject({ code: "TRANSPORT_ERROR", writeOutcome: "notApplicable" });
  }
});
it("uses flat exact-intent plan requests and rejects acknowledgements for another date", async () => {
  const intent: Mutation = { command: "save_day_plan", request: { context: { operationId: task, requestEpoch: epoch }, expectedGeneration: 1,
    guards: [{ date, expectedRevision: null }], plans: [{ date, budgetMinutes: 0, entries: [] }], moves: [], activations: [] } };
  const ack = { operationId: task, requestEpoch: epoch, resultEpoch: epoch, committedGeneration: 2, replayed: false,
    effect: { kind: "plan", plans: [{ date, revision: 1, changed: true }], activatedTasks: [], changed: true } };
  vi.mocked(invoke).mockResolvedValueOnce(ack);
  expect(await m2Api.mutate(intent)).toEqual(ack);
  expect(invoke).toHaveBeenLastCalledWith("save_day_plan", { request: { operationId: task, requestEpoch: epoch, expectedGeneration: 1,
    guards: [{ date, expectedRevision: null }], plans: [{ date, budgetMinutes: 0, entries: [] }], moves: [], activations: [] } });
  vi.mocked(invoke).mockResolvedValueOnce({ ...ack, effect: { ...ack.effect, plans: [{ date: "2026-12-08", revision: 1, changed: true }] } });
  await expect(m2Api.mutate(intent)).rejects.toMatchObject({ code: "TRANSPORT_ERROR", writeOutcome: "unknown" });
});
it("normalizes blocking reasons with the same Unicode boundaries as native and never fakes progress", () => {
  const draft: EditableTask = { ...editableM3, title: "Work", notes: "", status: "in_progress", importance: "none", dueOn: "2026-12-09",
    projectId: null, tagIds: [], subtasks: [], workMode: "waiting", waitingReason: "\u0085 \r\nAwait response\t \u0085", followUpOn: "2026-12-08", estimateMinutes: 1440 };
  expect(editable(draft).waitingReason).toBe("Await response");
  expect(editorError(draft)).toBeNull();
  expect(reasonError("😀".repeat(1000))).toBeNull();
  for (const invalid of [" \n\t", "x\u0085x", "😀".repeat(1001), "\uD800"]) expect(reasonError(invalid)).not.toBeNull();
  expect(editorError({ ...draft, estimateMinutes: 0 })?.field).toBe("edit-estimate");
  expect(editorError({ ...draft, followUpOn: "2026-02-30" })?.field).toBe("edit-follow-up");
  expect(editable({ ...draft, ...{ lastProgressAt: now, lastReviewedAt: now, plannedOn: date } })).not.toHaveProperty("lastProgressAt");
});
it("encodes plan, cross-date assignment and singleton settings resolutions explicitly", async () => {
  const counts = { ...countsM3, projects: 0, tags: 0, tasks: 0, archived: 0, trashed: 0 };
  const effect = { kind: "import", added: 0, updated: 0, unchanged: 0, keptLocal: 0, removed: 0,
    groupChanges: { projects: { added: 0, updated: 0, removed: 0 }, tags: { added: 0, updated: 0, removed: 0 } } };
  const wire = { ...previewM3, planId: task, token: task, epoch, generation: 1, mode: "merge", canApply: true, counts: effect, conflicts: [],
    before: counts, after: counts, lifecycle: { archived: 0, trashed: 0, restored: 0, completed: 0 } };
  vi.mocked(invoke).mockResolvedValueOnce(wire);
  const plan = { date, budgetMinutes: 0, entries: [] };
  await m2Api.preview(task, "merge", [{ kind: "plan", id: date, choice: "edit", plan },
    { kind: "assignment", id: task, choice: "assignment", date: null, activate: false },
    { kind: "settings", id: "planning", choice: "local" }]);
  expect(invoke).toHaveBeenLastCalledWith("preview_import", { request: { token: task, mode: "merge", resolutions: {
    tasks: [], projects: [], tags: [], plans: [{ date, choice: "edit", plan }],
    assignments: [{ taskId: task, date: null, activate: false }], settings: "keep_local",
  } } });
});
it("accepts a v1 merge conflict with local Someday and incoming In progress, but rejects it in v2", async () => {
  const counts = { ...countsM3, projects: 0, tags: 0, tasks: 1, archived: 0, trashed: 0 };
  const effect = { kind: "import", added: 0, updated: 0, unchanged: 0, keptLocal: 0, removed: 0,
    groupChanges: { projects: { added: 0, updated: 0, removed: 0 }, tags: { added: 0, updated: 0, removed: 0 } } };
  const localTask = { id: task, captureOrder: 1, title: "Someday", notes: "", status: "todo", importance: "none", dueOn: null,
    projectId: null, tagIds: [], subtasks: [], createdAt: now, updatedAt: now, completedAt: null, archivedAt: null, trashedAt: null,
    revision: 1, workMode: "someday", waitingReason: null, followUpOn: null, estimateMinutes: null, lastProgressAt: now, lastReviewedAt: null };
  const conflict = { kind: "task", id: task, localId: task, localName: null, incomingName: "Someday", title: "Someday",
    reason: "content", restoresTrashed: false, localTask, incomingTask: { ...localTask, status: "in_progress" },
    localGroup: null, incomingGroup: null, planning: null };
  const base = { ...previewM3, planId: task, token: task, epoch, generation: 1, mode: "merge", canApply: false,
    counts: effect, conflicts: [conflict], before: counts, after: counts, lifecycle: { archived: 0, trashed: 0, restored: 0, completed: 0 } };
  vi.mocked(invoke).mockResolvedValueOnce({ ...base, formatVersion: 1 });
  expect((await m2Api.preview(task, "merge", [])).conflicts).toHaveLength(1);
  vi.mocked(invoke).mockResolvedValueOnce({ ...base, formatVersion: 2 });
  await expect(m2Api.preview(task, "merge", [])).rejects.toMatchObject({ code: "TRANSPORT_ERROR" });
});

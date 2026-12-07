import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import contract from "../../src-tauri/ipc-contract.json";
import { editable, editorError, m2Api, notesError, validDate, type Ack, type Mutation, type Page } from "./m2";
import { countsM3, editableM3, filterM3, groupM3, planningFixture, previewM3, taskM3 } from "../test/m3Fixtures";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const epoch = "11111111-1111-4111-8111-111111111111";
const taskId = "22222222-2222-4222-8222-222222222222";
const page: Page = { epoch, generation: 1, localDate: "2026-12-06", tasks: [], total: 0,
  viewTotals: { waiting: 0, someday: 0, inbox: 0, all: 0, upcoming: 0, completed: 0, archived: 0, trash: 0, projects: {} }, nextCursor: null };
const intent: Mutation = { command: "create_task_v2", request: { context: { operationId: taskId, requestEpoch: epoch }, title: "Title" } };
const ack: Ack = { operationId: taskId, requestEpoch: epoch, resultEpoch: epoch, committedGeneration: 2,
  replayed: false, effect: { kind: "task", taskId, revision: 1, changed: true } };
const query = { view: "inbox" as const, projectId: null, search: "", status: null, importance: null,
  filterProjectId: null, tagIds: [], due: "any" as const, sort: "newest" as const, cursor: null };
beforeEach(() => vi.resetAllMocks());
it("accepts checked-in M3 IPC response examples through the actual native read validators", async () => {
  const examples = contract.examples;
  vi.mocked(invoke).mockResolvedValueOnce(examples.get_task_response);
  expect((await m2Api.detail(examples.get_task.request.id)).task).toEqual(examples.get_task_response.task);
  vi.mocked(invoke).mockResolvedValueOnce(examples.preview_import_response);
  expect(await m2Api.preview(examples.preview_import.request.token, "merge", [])).toMatchObject({
    applicable: false, before: examples.preview_import_response.before, after: examples.preview_import_response.after,
  });
  vi.mocked(invoke).mockResolvedValueOnce(examples.list_recovery_copies_response);
  expect(await m2Api.recoveries()).toHaveLength(examples.list_recovery_copies_response.copies.length);
});
it("validates real Gregorian dates without local-time conversion", () => {
  for (const date of ["0001-01-01", "2000-02-29", "2024-02-29", "9999-12-31"]) expect(validDate(date)).toBe(true);
  for (const date of ["0000-01-01", "1900-02-29", "2026-02-30", "2026-1-1", "2026-12-06T00:00:00Z"]) expect(validDate(date)).toBe(false);
});
it("normalizes only notes line endings and preserves Unicode/content limits", () => {
  expect(notesError("😀".repeat(10000))).toBeNull();
  expect(notesError("😀".repeat(10001))).toMatch(/10,000/);
  expect(notesError("\uD800")).not.toBeNull();
  expect(notesError("tabs\tlines\n\u2028")).toBeNull();
  expect(notesError("bad\u0000")).not.toBeNull();
  const draft = { ...editableM3, title: "  Literal 😀  ", notes: " space \r\nnext\r", status: "todo" as const, importance: "none" as const,
    dueOn: null, projectId: null, tagIds: [taskId, epoch], subtasks: [] };
  expect(editable(draft)).toMatchObject({ title: "Literal 😀", notes: " space \nnext\n", tagIds: [epoch, taskId] });
  expect(editorError({ ...draft, dueOn: "2026-02-30" })?.field).toBe("edit-due");
  expect(editorError({ ...draft, title: "Bad\nline" })).toEqual({
    field: "edit-title", message: "Keep the title on one line without control characters.",
  });
  expect(editorError({ ...draft, subtasks: [{ id: epoch, title: "ok", completed: false }, { id: taskId, title: "   ", completed: false }] })?.field)
    .toBe(`child-${taskId}`);
});
it("checks response shapes and never silently returns an empty successful page", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(page);
  expect(await m2Api.query(query)).toEqual(page);
  expect(invoke).toHaveBeenCalledWith("query_tasks", { request: {
    view: "inbox", projectId: null, query: "",
    filters: { ...filterM3, statuses: [], importances: [], projectIds: [], noProject: false, tagIds: [], due: "any" },
    sort: "newest", cursor: null,
  } });
  for (const invalid of [{}, { ...page, generation: 2 ** 53 }, { ...page, localDate: "2026-02-30" }, { ...page, total: -1 },
    { ...page, tasks: [{ id: taskId }] }, { ...page, viewTotals: {} }]) {
    vi.mocked(invoke).mockResolvedValueOnce(invalid);
    await expect(m2Api.query(query)).rejects.toMatchObject({ code: "TRANSPORT_ERROR", writeOutcome: "notApplicable" });
  }
});
it("validates combined snapshot identities and exactly the requested detail", async () => {
  const catalog = { epoch, generation: 1, projects: [], tags: [] };
  const task = { ...taskM3, id: taskId, title: "Title", notes: "", subtasks: [], revision: 1, captureOrder: 1,
    createdAt: "2026-12-06T12:00:00.000Z", updatedAt: "2026-12-06T12:00:00.000Z",
    status: "todo", importance: "none", dueOn: null, projectId: null, tagIds: [],
    completedAt: null, archivedAt: null, trashedAt: null };
  vi.mocked(invoke).mockResolvedValueOnce({ page, catalog, detail: task, planning: planningFixture });
  expect(await m2Api.browse(query, taskId)).toEqual({ page, catalog, planning: planningFixture,
    detail: { epoch, generation: 1, task, catalog } });
  expect(invoke).toHaveBeenLastCalledWith("browse_tasks", { request: {
    query: { view: "inbox", projectId: null, query: "", filters: { ...filterM3, statuses: [], importances: [],
      projectIds: [], noProject: false, tagIds: [], due: "any" }, sort: "newest", cursor: null },
    detailId: taskId,
  } });
  for (const response of [{ page, catalog: { ...catalog, generation: 2 }, detail: task },
    { page, catalog: { ...catalog, epoch: taskId }, detail: task }, { page, catalog, detail: null },
    { page, catalog, detail: { ...task, id: epoch } }]) {
    vi.mocked(invoke).mockResolvedValueOnce({ ...response, planning: planningFixture });
    await expect(m2Api.browse(query, taskId)).rejects.toMatchObject({ code: "TRANSPORT_ERROR" });
  }
  vi.mocked(invoke).mockResolvedValueOnce({ page, catalog, detail: task, planning: planningFixture });
  await expect(m2Api.browse(query)).rejects.toMatchObject({ code: "TRANSPORT_ERROR" });
});
it("treats malformed or unrelated mutation acknowledgements as unknown", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(ack);
  expect(await m2Api.mutate(intent)).toEqual(ack);
  for (const invalid of [{ ...ack, operationId: epoch }, { ...ack, requestEpoch: taskId },
    { ...ack, committedGeneration: 2 ** 53 }, { ...ack, effect: { kind: "task", taskId, revision: 0, changed: true } }]) {
    vi.mocked(invoke).mockResolvedValueOnce(invalid);
    await expect(m2Api.mutate(intent)).rejects.toMatchObject({ code: "TRANSPORT_ERROR", writeOutcome: "unknown" });
  }
});
it("rejects acknowledgements for the wrong effect, entity or dataset even when operation identity matches", async () => {
  for (const invalid of [
    { ...ack, effect: { kind: "task", taskId: epoch, revision: 1, changed: true } },
    { ...ack, effect: { kind: "project", id: taskId, affectedTasks: 0 } },
    { ...ack, resultEpoch: taskId },
    { ...ack, recoveryCopyId: taskId },
  ]) {
    vi.mocked(invoke).mockResolvedValueOnce(invalid);
    await expect(m2Api.mutate(intent)).rejects.toMatchObject({ code: "TRANSPORT_ERROR", writeOutcome: "unknown" });
  }
});
it("a receipt query must match the exact epoch and operation identity", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ status: "committed", ack, currentEpoch: epoch });
  expect(await m2Api.operation(intent.request.context)).toMatchObject({ status: "committed" });
  vi.mocked(invoke).mockResolvedValueOnce({ status: "committed", ack: { ...ack, operationId: epoch }, currentEpoch: epoch });
  await expect(m2Api.operation(intent.request.context)).rejects.toMatchObject({ code: "TRANSPORT_ERROR" });
  vi.mocked(invoke).mockResolvedValueOnce({ status: "notFound", currentEpoch: epoch });
  expect(await m2Api.operation(intent.request.context)).toEqual({ status: "notFound", currentEpoch: epoch });
});
it("rejects oversized pages, empty cursors and detail content in summaries", async () => {
  const row = { ...taskM3, id: taskId, title: "Title", revision: 1, captureOrder: 1,
    createdAt: "2026-12-06T12:00:00.000Z", updatedAt: "2026-12-06T12:00:00.000Z",
    status: "todo", importance: "none", dueOn: null, projectId: null, tagIds: [], completedAt: null,
    archivedAt: null, trashedAt: null, subtaskCount: 0, completedSubtaskCount: 0 };
  const many = Array.from({ length: 101 }, (_, i) => ({ ...row, id: `00000000-0000-4000-8000-${i.toString(16).padStart(12, "0")}` }));
  for (const response of [{ ...page, nextCursor: "" }, { ...page, tasks: [{ ...row, notes: "Must be detail-only" }], total: 1 },
    { ...page, tasks: many, total: many.length }]) {
    vi.mocked(invoke).mockResolvedValueOnce(response);
    await expect(m2Api.query(query)).rejects.toMatchObject({ code: "TRANSPORT_ERROR" });
  }
});
it("encodes composed filters without silently widening their scope", async () => {
  vi.mocked(invoke).mockResolvedValue(page);
  await m2Api.query({ ...query, search: "Literal % _", status: "todo", importance: "high",
    filterProjectId: "none", tagIds: [taskId, epoch], due: "next_seven" });
  expect(invoke).toHaveBeenLastCalledWith("query_tasks", { request: {
    view: "inbox", projectId: null, query: "Literal % _", sort: "newest", cursor: null,
    filters: { ...filterM3, statuses: ["todo"], importances: ["high"], projectIds: [], noProject: true, tagIds: [taskId, epoch], due: "next_seven" },
  } });
});
it.each(["past", "future"] as const)("passes multiple tag filters and the %s deadline through the combined native query", async due => {
  vi.mocked(invoke).mockResolvedValue({ page, catalog: { epoch, generation: 1, projects: [], tags: [] }, detail: null, planning: planningFixture });
  await m2Api.browse({ ...query, view: "completed", tagIds: [taskId, epoch], due });
  expect(invoke).toHaveBeenLastCalledWith("browse_tasks", { request: {
    query: { view: "completed", projectId: null, query: "", filters: {
      ...filterM3, statuses: [], importances: [], projectIds: [], noProject: false, tagIds: [taskId, epoch], due,
    }, sort: "newest", cursor: null }, detailId: null,
  } });
});
it("uses the detail snapshot's authoritative catalog identity and rejects unrelated task responses", async () => {
  const task = { ...taskM3, id: taskId, title: "Title", notes: "", subtasks: [], revision: 1, captureOrder: 1,
    createdAt: "2026-12-06T12:00:00.000Z", updatedAt: "2026-12-06T12:00:00.000Z",
    status: "todo", importance: "none", dueOn: null, projectId: null, tagIds: [],
    completedAt: null, archivedAt: null, trashedAt: null };
  vi.mocked(invoke).mockResolvedValueOnce({ epoch, generation: 2, task, catalog: { projects: [], tags: [] } });
  expect(await m2Api.detail(taskId)).toMatchObject({ epoch, generation: 2, catalog: { epoch, generation: 2 } });
  vi.mocked(invoke).mockResolvedValueOnce({ epoch, generation: 2, task: { ...task, id: epoch }, catalog: { projects: [], tags: [] } });
  await expect(m2Api.detail(taskId)).rejects.toMatchObject({ code: "TRANSPORT_ERROR" });
});
const backupCounts = { ...countsM3, tasks: 0, projects: 0, tags: 0, archived: 0, trashed: 0 };
const importEffect = { kind: "import" as const, added: 0, updated: 0, unchanged: 0, keptLocal: 0, removed: 0,
  groupChanges: { projects: { added: 0, updated: 0, removed: 0 }, tags: { added: 0, updated: 0, removed: 0 } } };
const importAck: Ack = { ...ack, effect: importEffect, recoveryCopyId: taskId };
it("flattens mutation guards into native requests without changing the retained intent", async () => {
  const task = { ...editableM3, title: "Title", notes: "", status: "todo" as const, importance: "none" as const,
    dueOn: null, projectId: null, tagIds: [], subtasks: [] };
  const update: Mutation = { command: "update_task", request: { context: intent.request.context,
    version: { id: taskId, revision: 1 }, catalogGeneration: 2, task, completeRemainingSubtasks: false, reopenForChecklist: false } };
  vi.mocked(invoke).mockResolvedValue(ack);
  await m2Api.mutate(update);
  expect(invoke).toHaveBeenLastCalledWith("update_task", { request: { ...intent.request.context,
    id: taskId, expectedRevision: 1, expectedCatalogGeneration: 2, task, completeRemainingSubtasks: false, reopenForChecklist: false,
    confirmStopWork: false, confirmUnplan: false, planGuard: null } });
  expect(update.request).toHaveProperty("version.revision", 1);
  vi.mocked(invoke).mockResolvedValueOnce({ ...ack, effect: { kind: "project", id: taskId, affectedTasks: 0 } });
  await m2Api.mutate({ command: "remove_project", request: { context: intent.request.context,
    id: taskId, expectedRevision: 3, expectedGeneration: 4 } });
  expect(invoke).toHaveBeenLastCalledWith("remove_project", { request: { ...intent.request.context,
    id: taskId, expectedRevision: 3, expectedGeneration: 4 } });
  vi.mocked(invoke).mockResolvedValue({ ...importAck, resultEpoch: taskId });
  await m2Api.mutate({ command: "apply_import", request: { context: intent.request.context,
    planId: epoch, expectedGeneration: 2, confirmation: "REPLACE" } });
  expect(invoke).toHaveBeenLastCalledWith("apply_import", { request: { ...intent.request.context,
    planId: epoch, expectedGeneration: 2, replaceConfirmation: "REPLACE" } });
});
it("requires a durable recovery-copy identity on import acknowledgements and receipt lookups", async () => {
  const apply: Mutation = { command: "apply_import", request: { context: intent.request.context,
    planId: epoch, expectedGeneration: 1, confirmation: null } };
  vi.mocked(invoke).mockResolvedValueOnce(importAck);
  expect(await m2Api.mutate(apply)).toEqual(importAck);
  const { recoveryCopyId: _copy, ...missingCopy } = importAck;
  vi.mocked(invoke).mockResolvedValueOnce(missingCopy);
  await expect(m2Api.mutate(apply)).rejects.toMatchObject({ writeOutcome: "unknown" });
  vi.mocked(invoke).mockResolvedValueOnce({ status: "committed", ack: importAck, currentEpoch: epoch });
  expect(await m2Api.operation(intent.request.context)).toMatchObject({ ack: { recoveryCopyId: taskId } });
});
it("maps complete native conflicts and scoped resolutions while rejecting another selected source", async () => {
  const group = { ...groupM3, id: taskId, name: "Incoming", revision: 1, createdAt: "2026-12-06T12:00:00.000Z",
    updatedAt: "2026-12-06T12:00:00.000Z", affectedTasks: 0, openTasks: 0, completedTasks: 0 };
  const wire = { ...previewM3, planId: taskId, token: taskId, epoch, generation: 1, mode: "merge", canApply: false,
    before: backupCounts, after: backupCounts, counts: importEffect,
    lifecycle: { archived: 0, trashed: 0, restored: 0, completed: 0 },
    conflicts: [{ kind: "tag", id: taskId, localId: epoch, localName: "Existing", incomingName: "Incoming",
      title: null, reason: "Name conflict", restoresTrashed: false, localTask: null, incomingTask: null,
      localGroup: { ...group, id: epoch, name: "Existing" }, incomingGroup: group }] };
  vi.mocked(invoke).mockResolvedValue(wire);
  const result = await m2Api.preview(taskId, "merge", [{ kind: "task", id: epoch, choice: "local" },
    { kind: "tag", id: taskId, choice: "rename", name: "Reviewed name" }]);
  expect(result).toMatchObject({ applicable: false, after: backupCounts,
    conflicts: [{ local: wire.conflicts[0].localGroup, incoming: group }] });
  expect(invoke).toHaveBeenLastCalledWith("preview_import", { request: { token: taskId, mode: "merge",
    resolutions: { plans: [], assignments: [], settings: null, tasks: [{ id: epoch, choice: "keep_local" }], projects: [],
      tags: [{ id: taskId, choice: "rename", targetId: null, name: "Reviewed name" }] } } });
  vi.mocked(invoke).mockResolvedValueOnce({ ...wire, token: epoch });
  await expect(m2Api.preview(taskId, "merge", [])).rejects.toMatchObject({ code: "TRANSPORT_ERROR" });
  const taskRecord = { ...taskM3, id: taskId, title: "Restored", notes: "", subtasks: [], revision: 1, captureOrder: 1,
    createdAt: "2026-12-06T12:00:00.000Z", updatedAt: "2026-12-06T12:00:00.000Z", status: "todo" as const,
    importance: "none" as const, dueOn: null, projectId: null, tagIds: [],
    completedAt: null, archivedAt: null, trashedAt: null };
  vi.mocked(invoke).mockResolvedValueOnce({ ...wire, conflicts: [{ kind: "task", id: taskId, localId: taskId,
    localName: null, incomingName: "Restored", title: "Restored", reason: "content", restoresTrashed: true,
    localTask: { ...taskRecord, trashedAt: "2026-12-06T12:05:00.000Z" }, incomingTask: taskRecord,
    localGroup: null, incomingGroup: null }] });
  const restored = await m2Api.preview(taskId, "merge", []);
  expect(restored.conflicts[0].reason).toContain("This choice will restore a deleted task.");
  expect(restored.conflicts[0].reasonKind).toBe("content");
});
it("reads wrapped migration recovery records without inventing operation metadata", async () => {
  const copy = { id: taskId, reason: "pre_migration", operationId: null, requestEpoch: null, sourceGeneration: null,
    createdAt: "2026-12-06T12:00:00.000Z", digest: "a".repeat(64), counts: backupCounts,
    path: "C:\\isolated\\backups\\pre-migration\\snapshot.sqlite3", outcome: "preserved", ack: null };
  vi.mocked(invoke).mockResolvedValueOnce({ copies: [copy] });
  expect(await m2Api.recoveries()).toEqual([{ id: copy.id, reason: "migration", operationId: null, requestEpoch: null,
    sourceGeneration: null, timestamp: copy.createdAt, digest: copy.digest, counts: copy.counts, path: copy.path, outcome: "preserved" }]);
  vi.mocked(invoke).mockResolvedValueOnce([copy]);
  await expect(m2Api.recoveries()).rejects.toMatchObject({ code: "TRANSPORT_ERROR" });
});
it("checks selected backup format versions before permitting preview", async () => {
  const selected = { status: "selected", token: taskId, digest: "a".repeat(64), fileName: "Backup.cue.json",
    exportedAt: "2026-12-06T12:00:00.000Z", counts: backupCounts, formatVersion: 1 };
  vi.mocked(invoke).mockResolvedValueOnce(selected);
  expect(await m2Api.choose()).toEqual(selected);
  expect(invoke).toHaveBeenLastCalledWith("choose_import_file", { request: {} });
  vi.mocked(invoke).mockResolvedValueOnce({ ...selected, formatVersion: 3 });
  await expect(m2Api.choose()).rejects.toMatchObject({ code: "TRANSPORT_ERROR" });
});

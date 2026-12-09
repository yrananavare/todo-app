import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { Backup } from "./Backup";
import { m2Api, type ImportPreview, type Selection } from "../lib/m2";
import { countsM3, previewM3 } from "../test/m3Fixtures";
vi.mock("../lib/m2", async original => ({ ...await original<typeof import("../lib/m2")>(),
  m2Api: { choose: vi.fn(), chooseRecovery: vi.fn(), preview: vi.fn(), cancel: vi.fn(), export: vi.fn(), recoveries: vi.fn() } }));
const id = "11111111-1111-4111-8111-111111111111";
const counts = { ...countsM3, tasks: 0, projects: 0, tags: 0, archived: 0, trashed: 0 };
const selection: Selection = { formatVersion: 2, status: "selected", token: id, digest: "a".repeat(64), fileName: "Empty.cue.json", exportedAt: "2026-12-06T12:00:00.000Z", counts };
const preview: ImportPreview = { ...previewM3, planId: id, epoch: id, generation: 1, mode: "merge", applicable: true, conflicts: [],
  counts: { added: 0, updated: 0, unchanged: 0, keptLocal: 0, removed: 2,
    groupChanges: { projects: { added: 0, updated: 0, removed: 0 }, tags: { added: 0, updated: 0, removed: 0 } } },
  before: { ...counts, tasks: 2 }, after: counts, lifecycle: { archived: 0, trashed: 0, restored: 0, completed: 0 } };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(m2Api.choose).mockResolvedValue(selection);
  vi.mocked(m2Api.preview).mockImplementation(async (_token, mode) => ({ ...preview, mode }));
  vi.mocked(m2Api.recoveries).mockResolvedValue([]);
  vi.mocked(m2Api.cancel).mockResolvedValue({ cancelled: true });
});
const mount = (generation = 1) => {
  const onMutation = vi.fn(), onBusy = vi.fn(), onDirty = vi.fn();
  const view = render(<Backup frozen={false} generation={generation} onMutation={onMutation} onBusy={onBusy} onDirty={onDirty} />);
  return { ...view, onMutation, onBusy, onDirty, user: userEvent.setup() };
};
it("offers read-only migration preview without displaying fictitious operation metadata", async () => {
  vi.mocked(m2Api.recoveries).mockResolvedValue([{ id, reason: "migration", operationId: null, requestEpoch: null,
    sourceGeneration: null, timestamp: "2026-12-06T12:00:00.000Z", digest: "a".repeat(64), counts,
    path: "C:\\isolated\\backups\\pre-migration\\snapshot.sqlite3", outcome: "preserved" }]);
  vi.mocked(m2Api.chooseRecovery).mockResolvedValue(selection);
  const p = mount();
  await screen.findByText(/Preview converts the verified SQLite snapshot/);
  expect(screen.queryByText(/Operation null|generation null/)).not.toBeInTheDocument();
  await p.user.click(screen.getByRole("button", { name: "Preview this recovery copy" }));
  await screen.findByText("Empty.cue.json");
  expect(m2Api.chooseRecovery).toHaveBeenCalledWith(id);
  expect(p.onMutation).not.toHaveBeenCalled();
});
it("selection, preview, cancellation and export cancellation never mutate", async () => {
  const p = mount();
  await p.user.click(screen.getByRole("button", { name: "Choose backup" }));
  await screen.findByText("Empty.cue.json");
  expect(p.onMutation).not.toHaveBeenCalled(); expect(p.onDirty).toHaveBeenCalledWith(true);
  await p.user.click(screen.getByRole("button", { name: "Cancel import" }));
  await screen.findByText("Import cancelled. Nothing was changed.");
  expect(m2Api.cancel).toHaveBeenCalledWith(id); expect(p.onMutation).not.toHaveBeenCalled();
  vi.mocked(m2Api.export).mockResolvedValue({ status: "cancelled" });
  await p.user.click(screen.getByRole("button", { name: "Export all data" }));
  await screen.findByText("Export cancelled. No backup was saved.");
});
it("empty replace requires exact typed confirmation and creates a guarded apply intent", async () => {
  const p = mount();
  await p.user.click(screen.getByRole("button", { name: "Choose backup" }));
  await screen.findByText("Empty.cue.json");
  await p.user.selectOptions(screen.getByLabelText("Restore mode"), "replace");
  await screen.findByText("This backup contains no tasks. Your task collection will become empty.");
  const apply = screen.getByRole("button", { name: "Create recovery copy and replace" });
  expect(apply).toBeDisabled();
  await p.user.type(screen.getByLabelText("Type REPLACE to confirm this exact preview"), "replace");
  expect(apply).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Type REPLACE to confirm this exact preview"), { target: { value: "REPLACE" } });
  await p.user.click(apply);
  expect(p.onMutation).toHaveBeenCalledWith(expect.objectContaining({ command: "apply_import",
    request: expect.objectContaining({ planId: id, expectedGeneration: 1, confirmation: "REPLACE" }) }), expect.any(Function));
});
it("unresolved conflicts have no preselected choice and block Apply", async () => {
  vi.mocked(m2Api.preview).mockResolvedValue({ ...preview, applicable: false,
    conflicts: [{ kind: "task", id, name: "Conflict", reason: "This choice will restore a deleted task", local: {}, incoming: {}, localId: id }] });
  const p = mount();
  await p.user.click(screen.getByRole("button", { name: "Choose backup" }));
  await screen.findByText("Conflict");
  expect(screen.getByRole("radio", { name: "Keep local" })).not.toBeChecked();
  expect(screen.getByRole("radio", { name: "Use backup" })).not.toBeChecked();
  expect(screen.getByRole("button", { name: "Create recovery copy and merge" })).toBeDisabled();
  await p.user.click(screen.getByRole("radio", { name: "Use backup" }));
  await waitFor(() => expect(m2Api.preview).toHaveBeenLastCalledWith(id, "merge", [{ kind: "task", id, choice: "backup" }]));
  expect(p.onMutation).not.toHaveBeenCalled();
});
it("an intervening generation prevents applying a previous preview", async () => {
  const p = mount(2);
  await p.user.click(screen.getByRole("button", { name: "Choose backup" }));
  await screen.findByText("Your data changed. Review a fresh preview.");
  expect(screen.getByRole("button", { name: "Create recovery copy and merge" })).toBeDisabled();
  expect(p.onMutation).not.toHaveBeenCalled();
});
it("a failed preview retains the selected token and offers retry or cancellation", async () => {
  vi.mocked(m2Api.preview).mockRejectedValueOnce({ code: "DATABASE_BUSY", diagnosticId: id, writeOutcome: "notApplicable" });
  const p = mount();
  await p.user.click(screen.getByRole("button", { name: "Choose backup" }));
  await screen.findByRole("button", { name: "Retry preview" });
  expect(screen.getByRole("button", { name: "Cancel import" })).toBeEnabled();
  expect(p.onMutation).not.toHaveBeenCalled();
  await p.user.click(screen.getByRole("button", { name: "Retry preview" }));
  await screen.findByRole("button", { name: "Create recovery copy and merge" });
  expect(m2Api.preview).toHaveBeenLastCalledWith(id, "merge", []);
  await p.user.click(screen.getByRole("button", { name: "Cancel import" }));
  expect(m2Api.cancel).toHaveBeenCalledWith(id);
});
it("does not claim an empty recovery catalogue when its read fails", async () => {
  vi.mocked(m2Api.recoveries).mockRejectedValueOnce({ code: "DATABASE_BUSY", diagnosticId: id, writeOutcome: "notApplicable" });
  const p = mount(); await screen.findByRole("alert");
  expect(screen.queryByText("No recovery copies yet.")).not.toBeInTheDocument();
  await p.user.click(screen.getByRole("button", { name: "Refresh recovery copies" }));
  await screen.findByText("No recovery copies yet.");
});
it("retains an invalid group-resolution draft so it can be corrected without applying an old plan", async () => {
  vi.mocked(m2Api.preview).mockResolvedValueOnce({ ...preview, applicable: false,
    conflicts: [{ kind: "project", id, name: "Collision", reason: "Name already exists", local: {}, incoming: {}, localId: id }] })
    .mockRejectedValueOnce({ code: "NAME_INVALID", diagnosticId: id, writeOutcome: "notApplicable" });
  const p = mount();
  await p.user.click(screen.getByRole("button", { name: "Choose backup" }));
  const name = await screen.findByLabelText("Rename incoming group");
  await p.user.type(name, "Invalid name");
  await p.user.click(screen.getByRole("button", { name: "Use explicit new name" }));
  await screen.findByRole("button", { name: "Retry preview" });
  expect(name).toHaveValue("Invalid name");
  expect(name).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Create recovery copy and merge" })).not.toBeInTheDocument();
  await p.user.clear(name); await p.user.type(name, "Corrected name");
  await p.user.click(screen.getByRole("button", { name: "Use explicit new name" }));
  await screen.findByRole("button", { name: "Create recovery copy and merge" });
  expect(m2Api.preview).toHaveBeenLastCalledWith(id, "merge", [{ kind: "project", id, choice: "rename", name: "Corrected name" }]);
  expect(m2Api.choose).toHaveBeenCalledTimes(1); expect(p.onMutation).not.toHaveBeenCalled();
});

it("resolves taxonomy before showing task choices and offers only valid choices for a name collision", async () => {
  const localId = "22222222-2222-4222-8222-222222222222";
  vi.mocked(m2Api.preview).mockResolvedValueOnce({ ...preview, applicable: false, conflicts: [
    { kind: "tag", id, localId, name: "Shared tag", reason: "name_collision", local: {}, incoming: {} },
    { kind: "task", id, localId: id, name: "Provisional task conflict", reason: "content", local: {}, incoming: {} },
  ] }).mockResolvedValueOnce(preview);
  const p = mount();
  await p.user.click(screen.getByRole("button", { name: "Choose backup" }));
  const tag = await screen.findByRole("group", { name: "tag: Shared tag" });
  expect(within(tag).queryByRole("radio", { name: "Keep local" })).not.toBeInTheDocument();
  expect(within(tag).queryByRole("radio", { name: "Use backup" })).not.toBeInTheDocument();
  expect(screen.queryByRole("group", { name: /Provisional task conflict/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Keep all local task conflicts" })).not.toBeInTheDocument();
  await p.user.click(within(tag).getByRole("button", { name: "Explicitly reuse local group" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Create recovery copy and merge" })).toBeEnabled());
  expect(m2Api.preview).toHaveBeenLastCalledWith(id, "merge", [{ kind: "tag", id, choice: "reuse", targetId: localId }]);
});

it("a fresh preview after a generation change requires task choices to be reviewed again", async () => {
  const conflict = { kind: "task" as const, id, localId: id, name: "Changed task", reason: "content", local: {}, incoming: {} };
  vi.mocked(m2Api.preview).mockResolvedValueOnce({ ...preview, applicable: false, conflicts: [conflict] })
    .mockResolvedValueOnce(preview)
    .mockResolvedValueOnce({ ...preview, generation: 2, applicable: false, conflicts: [conflict] });
  const p = mount();
  await p.user.click(screen.getByRole("button", { name: "Choose backup" }));
  await screen.findByRole("radio", { name: "Use backup" });
  await p.user.click(screen.getByRole("radio", { name: "Use backup" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Create recovery copy and merge" })).toBeEnabled());
  p.rerender(<Backup frozen={false} generation={2} onMutation={p.onMutation} onBusy={p.onBusy} onDirty={p.onDirty} />);
  await p.user.click(screen.getByRole("button", { name: "Refresh preview" }));
  await screen.findByRole("radio", { name: "Use backup" });
  expect(m2Api.preview).toHaveBeenLastCalledWith(id, "merge", []);
  expect(screen.getByRole("radio", { name: "Use backup" })).not.toBeChecked();
  expect(screen.getByRole("button", { name: "Create recovery copy and merge" })).toBeDisabled();
});

it("keeps prior task choices when choosing Keep all local task conflicts and surfaces creation-time differences", async () => {
  const firstId = "22222222-2222-4222-8222-222222222222";
  const secondId = "33333333-3333-4333-8333-333333333333";
  const baseTask = { id: firstId, title: "First", notes: "", status: "todo", importance: "none", dueOn: null,
    projectId: null, tagIds: [], subtasks: [], revision: 1, captureOrder: 1,
    createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z",
    completedAt: null, archivedAt: null, trashedAt: null };
  const first = { kind: "task" as const, id: firstId, localId: firstId, name: "First", reason: "Content differs",
    reasonKind: "content", local: baseTask, incoming: { ...baseTask, createdAt: "2026-12-02T10:00:00.000Z" } };
  const second = { kind: "task" as const, id: secondId, localId: secondId, name: "Second", reason: "Content differs",
    reasonKind: "content", local: { ...baseTask, id: secondId, title: "Second" }, incoming: { ...baseTask, id: secondId, title: "Second updated" } };
  vi.mocked(m2Api.preview)
    .mockResolvedValueOnce({ ...preview, applicable: false, conflicts: [first, second] })
    .mockResolvedValueOnce({ ...preview, applicable: false, conflicts: [second] })
    .mockResolvedValueOnce(preview);
  const onClearPending = vi.fn();
  const p = render(<Backup frozen={false} generation={1} onMutation={vi.fn()} onBusy={vi.fn()} onDirty={vi.fn()} onClearPending={onClearPending} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Choose backup" }));
  const firstGroup = await screen.findByRole("group", { name: "task: First" });
  expect(within(firstGroup).getByText(/Created time: 2026-12-01T10:00:00.000Z vs 2026-12-02T10:00:00.000Z/)).toBeInTheDocument();
  await user.click(within(firstGroup).getByRole("radio", { name: "Use backup" }));
  await screen.findByRole("group", { name: "task: Second" });
  await user.click(screen.getByRole("button", { name: "Keep all local task conflicts" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Create recovery copy and merge" })).toBeEnabled());
  expect(m2Api.preview).toHaveBeenLastCalledWith(id, "merge", [
    { kind: "task", id: firstId, choice: "backup" },
    { kind: "task", id: secondId, choice: "local" },
  ]);
  expect(onClearPending).toHaveBeenCalled();
  p.unmount();
});

it("offers Keep local and Rename without Reuse or Use backup on an existing-group name collision", async () => {
  vi.mocked(m2Api.preview).mockResolvedValueOnce({ ...preview, applicable: false, conflicts: [
    { kind: "project", id, localId: id, name: "Colliding", reason: "Collides with another group",
      reasonKind: "identity_name_collision", local: {}, incoming: {} },
  ] });
  const p = mount();
  await p.user.click(screen.getByRole("button", { name: "Choose backup" }));
  const group = await screen.findByRole("group", { name: "project: Colliding" });
  expect(within(group).getByRole("radio", { name: "Keep local" })).toBeInTheDocument();
  expect(within(group).queryByRole("radio", { name: "Use backup" })).not.toBeInTheDocument();
  expect(within(group).queryByRole("button", { name: "Explicitly reuse local group" })).not.toBeInTheDocument();
  expect(within(group).getByLabelText("Rename incoming group")).toBeInTheDocument();
});

it("offers only valid assignment choices for Someday+In progress and allows returning to the task choice", async () => {
  const taskId = "22222222-2222-4222-8222-222222222222";
  vi.mocked(m2Api.preview)
    .mockResolvedValueOnce({ ...preview, formatVersion: 1, applicable: false, conflicts: [
      { kind: "task", id: taskId, localId: taskId, name: "Deferred", reason: "content", local: {}, incoming: {} },
    ] })
    .mockResolvedValueOnce({ ...preview, formatVersion: 1, applicable: false, conflicts: [
      { kind: "assignment", id: taskId, localId: null, name: "Deferred", reason: "assignment_or_mode", local: null, incoming: null,
        planning: { kind: "assignment", dates: [], workMode: "someday", started: true } },
    ] })
    .mockResolvedValueOnce({ ...preview, formatVersion: 1, applicable: false, conflicts: [
      { kind: "task", id: taskId, localId: taskId, name: "Deferred", reason: "content", local: {}, incoming: {} },
    ] });
  const p = mount();
  await p.user.click(screen.getByRole("button", { name: "Choose backup" }));
  await p.user.click(await screen.findByRole("radio", { name: "Use backup" }));
  const assignment = await screen.findByRole("group", { name: "assignment: Deferred" });
  expect(within(assignment).queryByRole("button", { name: /Unplan; keep current work mode/ })).not.toBeInTheDocument();
  expect(within(assignment).getByRole("button", { name: "Explicitly activate started work" })).toBeInTheDocument();
  await p.user.click(within(assignment).getByRole("button", { name: "Return to task choice" }));
  await screen.findByRole("group", { name: "task: Deferred" });
  expect(m2Api.preview).toHaveBeenLastCalledWith(id, "merge", []);
});

it("compares a conflicting day plan by task title and difference, never as raw JSON or ids", async () => {
  const [a, b] = ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
  const stamp = "2026-12-06T12:00:00.000Z";
  const capacity = { knownMinutes: 30, completedMinutes: 0, unknownCount: 0, unavailableCount: 0, entryCount: 1, focusCount: 0,
    budgetMinutes: null, overMinutes: 0, unallocatedMinutes: null };
  const plan = (entries: { taskId: string; focus: boolean }[], budgetMinutes: number | null) => ({ date: "2026-12-07", budgetMinutes, entries, createdAt: stamp, updatedAt: stamp, revision: 1 });
  vi.mocked(m2Api.preview).mockResolvedValueOnce({ ...preview, applicable: false, conflicts: [
    { kind: "plan", id: "2026-12-07", localId: null, name: "2026-12-07", reason: "Both plans changed", local: null, incoming: null,
      planning: { kind: "plan", local: plan([{ taskId: a, focus: false }], null), incoming: plan([{ taskId: b, focus: true }, { taskId: a, focus: false }], 120),
        localCapacity: capacity, incomingCapacity: { ...capacity, entryCount: 2, budgetMinutes: 120 }, titles: { [a]: "Write report", [b]: "Prepare slides" } } },
  ] });
  const p = mount();
  await p.user.click(screen.getByRole("button", { name: "Choose backup" }));
  const group = await screen.findByRole("group", { name: "plan: 2026-12-07" });
  expect(within(group).getByText("Capacity: no capacity set → 120 min")).toBeInTheDocument();
  expect(within(group).getByText("Added: Prepare slides")).toBeInTheDocument();
  expect(within(group).getByRole("button", { name: "Remove reservation: Write report" })).toBeInTheDocument();
  expect(within(group).getByRole("button", { name: "Add reservation: Prepare slides" })).toBeInTheDocument();
  expect(group.textContent).not.toMatch(/"taskId"|"entries"|[0-9a-f]{8}-[0-9a-f]{4}-/);
  await p.user.click(within(group).getByRole("button", { name: "Use backup plan" }));
  expect(m2Api.preview).toHaveBeenLastCalledWith(id, "merge", [{ kind: "plan", id: "2026-12-07", choice: "backup" }]);
});

it("shows a calm customer recovery card with Support details collapsed by default on invalid backup files", async () => {
  vi.mocked(m2Api.choose).mockRejectedValueOnce({ code: "BACKUP_INVALID", diagnosticId: id, writeOutcome: "notApplicable", field: "tasks[0].title", jsonPointer: "/tasks/0/title", additionalIssues: 3 });
  const p = mount();
  await p.user.click(screen.getByRole("button", { name: "Choose backup" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveClass("calm-notice");
  expect(within(alert).getByRole("heading", { name: "This file isn't a valid Cue backup." })).toBeInTheDocument();
  expect(within(alert).getByText(/Nothing was imported/)).toBeInTheDocument();
  const details = alert.querySelector<HTMLDetailsElement>("details.support-details")!;
  expect(details).toBeInTheDocument();
  expect(details.open).toBe(false);
  expect(details).toHaveTextContent(/BACKUP_INVALID/);
  await p.user.click(within(alert).getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

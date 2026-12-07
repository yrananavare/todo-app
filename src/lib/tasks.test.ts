import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { safeError, tasksApi } from "./tasks";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
beforeEach(() => vi.mocked(invoke).mockReset());
const task = {
  id: "00000000-0000-4000-8000-000000000001",
  title: "literal <script>text</script>", createdAt: "2026-12-05T18:00:00.000Z", revision: 1,
};
it("rejects malformed and success-shaped transport responses", async () => {
  for (const response of [null, { tasks: [{}] }, { tasks: [task, task] }, { tasks: [{ ...task, revision: 1e20 }] }]) {
    vi.mocked(invoke).mockResolvedValueOnce(response);
    await expect(tasksApi.list()).rejects.toMatchObject({ code: "TRANSPORT_ERROR" });
  }
  vi.mocked(invoke).mockResolvedValueOnce({ task: { ...task, id: crypto.randomUUID() }, replayed: false });
  await expect(tasksApi.create({ captureId: task.id, title: task.title })).rejects.toMatchObject({ writeOutcome: "unknown" });
});
it("retains canonical typed results and sanitizes raw rejections", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ tasks: [task] });
  expect(await tasksApi.list()).toEqual([task]);
  expect(JSON.stringify(safeError("SQL contains private title", true))).not.toContain("private title");
  expect(safeError({ code: "constructor", diagnosticId: task.id, writeOutcome: "unknown" }, true).code).toBe("TRANSPORT_ERROR");
});
it("preserves a native known-failure envelope and only allowlisted diagnostics", async () => {
  const native = {
    code: "DATABASE_BUSY", diagnosticId: task.id, writeOutcome: "notCommitted",
    details: { databasePath: "C:\\disposable\\cue.sqlite3", rawSql: "private task title" },
  };
  vi.mocked(invoke).mockRejectedValueOnce(native);
  await expect(tasksApi.create({ captureId: task.id, title: task.title })).rejects.toMatchObject({
    code: "DATABASE_BUSY", writeOutcome: "notCommitted",
    details: { databasePath: "C:\\disposable\\cue.sqlite3" },
  });
  expect(JSON.stringify(safeError(native, true))).not.toContain("private task title");
});
it("preserves safe backup issue locations without retaining raw file contents", () => {
  const native = { code: "BACKUP_GRAPH_INVALID", diagnosticId: task.id, writeOutcome: "notApplicable",
    jsonPointer: "/data/tasks/0/dueOn", additionalIssues: 3, rawContents: "private task content" };
  const error = safeError(native, false);
  expect(error).toMatchObject({ jsonPointer: "/data/tasks/0/dueOn", additionalIssues: 3 });
  expect(JSON.stringify(error)).not.toContain("private task content");
  expect(safeError({ ...native, additionalIssues: 2 ** 53 }, false).code).toBe("TRANSPORT_ERROR");
});
it("preserves all native M2 error codes without downgrading known failures to unknown transport errors", () => {
  for (const code of [
    "NOTES_CONTROL_CHARACTER", "NAME_TOO_LONG", "REFERENCE_DUPLICATE", "ENTITY_NOT_FOUND",
    "DATE_EVALUATION_FAILED", "QUERY_TOO_LONG", "IMPORT_TOKEN_INVALID",
    "IMPORT_RESOLUTION_INVALID", "IMPORT_UNRESOLVED", "RECOVERY_COPY_NOT_FOUND",
    "FILESYSTEM_UNSUPPORTED",
  ]) {
    const parsed = safeError({ code, diagnosticId: task.id, writeOutcome: "notCommitted" }, true);
    expect(parsed).toMatchObject({ code, writeOutcome: "notCommitted" });
  }
});

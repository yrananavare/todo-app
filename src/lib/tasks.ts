import { invoke } from "@tauri-apps/api/core";
import { normalizeTitle, titleError } from "./title";

export type Task = {
  id: string;
  title: string;
  createdAt: string;
  revision: number;
};
export type CreateRequest = { captureId: string; title: string };
export type CreateResponse = { task: Task; replayed: boolean };

export const messages = {
  TITLE_EMPTY: "Enter a task title.",
  TITLE_TOO_LONG: "Use 240 characters or fewer.",
  TITLE_CONTROL_CHARACTER: "Keep the title on one line without control characters.",
  TITLE_INVALID_UNICODE: "This title contains an unsupported text sequence.",
  CAPTURE_ID_INVALID: "This capture couldn't be prepared safely.",
  CAPTURE_ID_CONFLICT: "This capture conflicts with an existing task.",
  DATABASE_UNAVAILABLE: "Cue couldn't access its local data.",
  DATABASE_BUSY: "Cue's data is busy. Try again in a moment.",
  DATABASE_READ_ONLY: "Cue's data is read-only. Your draft is still here.",
  DISK_FULL: "There isn't enough space to save. Your draft is still here.",
  SCHEMA_TOO_NEW: "This data needs a newer version of Cue.",
  SCHEMA_UNRECOGNIZED: "Cue couldn't safely open this data.",
  DATABASE_CORRUPT: "Cue couldn't safely open this data.",
  DATABASE_INVALID_DATA: "Cue found a task it couldn't safely read.",
  MIGRATION_FAILED: "Cue couldn't prepare its local data.",
  SAVE_UNCONFIRMED: "We couldn't confirm the save.",
  INTERNAL_ERROR: "Something prevented Cue from completing this action.",
  TRANSPORT_ERROR: "Cue couldn't confirm the result of this action.",
  NOTES_TOO_LONG: "Use 10,000 characters or fewer in notes.",
  NOTES_CONTROL_CHARACTER: "Notes may contain tabs and newlines, but not other control characters.",
  NOTES_INVALID: "Notes may contain tabs and newlines, but not other control characters.",
  DATE_INVALID: "Enter a real calendar date in YYYY-MM-DD format.",
  DATE_EVALUATION_FAILED: "Cue couldn't read today's local date reliably. Tasks are preserved without reclassifying deadlines.",
  NAME_INVALID: "Enter a valid single-line group name.",
  NAME_TOO_LONG: "This group name exceeds the maximum character limit.",
  NAME_CONFLICT: "Another group already uses that name.",
  ENTITY_NOT_FOUND: "This project or tag is no longer in the current dataset.",
  CHECKLIST_INVALID: "Check every checklist item's title and identity.",
  INCOMPLETE_SUBTASKS: "Complete the remaining checklist items or explicitly reopen the task.",
  REFERENCE_MISSING: "A selected project or tag no longer exists. Review your choices.",
  REFERENCE_DUPLICATE: "Each tag can only be assigned once per task.",
  REVISION_CONFLICT: "This task or group changed since you opened it. Your draft is still here.",
  CATALOG_CHANGED: "Your data changed. Review the current project and tag choices before saving.",
  STALE_DATASET: "This dataset was replaced. Review your draft against the current data.",
  STALE_QUERY: "Your results changed. Refresh from the first page.",
  STALE_IMPORT: "Your data changed. Review a fresh preview before importing.",
  OPERATION_ID_CONFLICT: "This operation ID was already used for a different change.",
  TASK_ID_EXISTS: "This task identity already exists.",
  TASK_NOT_FOUND: "This task is no longer in the current dataset.",
  TASK_TRASHED: "Restore this task before changing it.",
  CHANGE_UNCONFIRMED: "We couldn't confirm this change.",
  BACKUP_INVALID: "This file isn't a valid Cue backup.",
  BACKUP_TOO_NEW: "This backup needs a newer version of Cue.",
  BACKUP_TOO_LARGE: "JSON backups support up to 25 MiB. Use the documented offline data-folder backup for larger collections.",
  BACKUP_DUPLICATE_KEY: "This backup contains duplicate JSON keys.",
  BACKUP_GRAPH_INVALID: "This backup contains invalid identities, relationships, or lifecycle states.",
  EXPORT_FAILED: "The backup couldn't be published. No success is confirmed.",
  EXPORT_UNCONFIRMED: "We couldn't confirm publication of the backup. Inspect the selected destination before retrying.",
  RECOVERY_COPY_FAILED: "Couldn't create the recovery copy. Nothing was imported.",
  RECOVERY_COPY_NOT_FOUND: "This recovery copy is no longer available. Refresh recovery copies.",
  FILE_ACCESS_DENIED: "Cue couldn't access the selected file.",
  FILESYSTEM_UNSUPPORTED: "This filesystem doesn't support safe atomic backup publication.",
  REVISION_EXHAUSTED: "This revision cannot be increased safely. Preserve your data.",
  ORDER_EXHAUSTED: "This collection cannot allocate another safe capture order. Preserve your data.",
  GENERATION_EXHAUSTED: "This dataset generation cannot be increased safely. Preserve your data.",
  IMPORT_PLAN_INVALID: "This import preview is no longer available. Choose the backup again.",
  IMPORT_TOKEN_INVALID: "This selected backup session expired or was cancelled. Choose the backup again.",
  IMPORT_RESOLUTION_INVALID: "One or more import conflict choices are no longer valid. Review a fresh preview.",
  IMPORT_UNRESOLVED: "Resolve every import conflict before applying.",
  IMPORT_CONFLICT: "Resolve every import conflict before applying.",
  REPLACE_CONFIRMATION_REQUIRED: "Type REPLACE to confirm this exact replacement.",
  QUERY_INVALID: "This query couldn't be prepared safely.",
  QUERY_TOO_LONG: "Use 200 characters or fewer when searching.",
  WAITING_REASON_REQUIRED: "Describe what is blocking this task.",
  WAITING_REASON_INVALID: "Use a nonblank blocking reason of up to 1,000 characters, with tabs/newlines but no other controls.",
  ESTIMATE_INVALID: "Enter a whole-minute estimate from 1 to 1,440, or leave it unknown.",
  CAPACITY_INVALID: "Enter a whole-minute capacity from 0 to 1,440, or leave it unset.",
  PLANNING_SETTINGS_INVALID: "Check focus target (1–99), optional WIP limit (1–99), and stale threshold (0–3,650).",
  PLAN_ENTRY_DUPLICATE: "A task can have only one planned date.",
  PLAN_TASK_UNAVAILABLE: "Only live unfinished work can be newly planned or marked as progress.",
  PLAN_SOURCE_REQUIRED: "Review and submit both the source and target plans for this move.",
  SOMEDAY_PLAN_CONFLICT: "Explicitly activate Someday work before planning it, or remove its reservation.",
  WORK_MODE_CONFIRMATION_REQUIRED: "Confirm the stop-work, clear-blocker and plan-removal consequences.",
  PLAN_CONFLICT: "A plan changed while you were editing. Compare the saved plans before reapplying.",
  SETTINGS_CONFLICT: "Planning settings changed. Compare the current values before reapplying.",
  REVIEW_CONFLICT: "The review changed. Refresh its current checkpoint.",
  REVIEW_CANDIDATE_CHANGED: "This item changed since review. Refresh and review its current content.",
  REVIEW_REMAINING_CONFIRMATION_REQUIRED: "Confirm finishing with the displayed items still left to review.",
  REQUEST_VERSION_UNSUPPORTED: "This change uses an older request format. Use the current Cue application; historical committed operations can still be checked.",
} as const;
export type ErrorCode = keyof typeof messages;
export type AppError = {
  code: ErrorCode;
  diagnosticId: string;
  writeOutcome: "notApplicable" | "notCommitted" | "unknown";
  field?: string;
  jsonPointer?: string;
  additionalIssues?: number;
  details?: {
    databasePath?: string;
    foundSchemaVersion?: number;
    supportedSchemaVersion?: number;
  };
};

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const schemaNumber = (value: unknown) =>
  value === undefined || (typeof value === "number" && Number.isSafeInteger(value));

export function isAppError(value: unknown): value is AppError {
  if (!record(value)) return false;
  if (
    typeof value.code !== "string" ||
    !Object.hasOwn(messages, value.code) ||
    typeof value.diagnosticId !== "string" ||
    !uuid.test(value.diagnosticId) ||
    !["notApplicable", "notCommitted", "unknown"].includes(String(value.writeOutcome)) ||
    (value.field !== undefined && typeof value.field !== "string") ||
    (value.jsonPointer !== undefined && typeof value.jsonPointer !== "string") ||
    (value.additionalIssues !== undefined && (typeof value.additionalIssues !== "number" ||
      !Number.isSafeInteger(value.additionalIssues) || value.additionalIssues < 0))
  ) return false;
  if (value.details !== undefined) {
    if (!record(value.details)) return false;
    const details = value.details;
    if (
      (details.databasePath !== undefined && typeof details.databasePath !== "string") ||
      !schemaNumber(details.foundSchemaVersion) ||
      !schemaNumber(details.supportedSchemaVersion)
    ) return false;
  }
  return true;
}

export function safeError(value: unknown, write: boolean): AppError {
  if (isAppError(value)) {
    return {
      code: value.code,
      diagnosticId: value.diagnosticId,
      writeOutcome: value.writeOutcome,
      field: value.field,
      jsonPointer: value.jsonPointer,
      additionalIssues: value.additionalIssues,
      details: value.details && {
        databasePath: value.details.databasePath,
        foundSchemaVersion: value.details.foundSchemaVersion,
        supportedSchemaVersion: value.details.supportedSchemaVersion,
      },
    };
  }
  return {
    code: "TRANSPORT_ERROR",
    diagnosticId: crypto.randomUUID(),
    writeOutcome: write ? "unknown" : "notApplicable",
  };
}

function isTask(value: unknown): value is Task {
  return record(value) &&
    typeof value.id === "string" && uuid.test(value.id) &&
    typeof value.title === "string" && !titleError(value.title) &&
    normalizeTitle(value.title) === value.title &&
    typeof value.createdAt === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value.createdAt) &&
    Number.isFinite(Date.parse(value.createdAt)) &&
    new Date(value.createdAt).toISOString() === value.createdAt &&
    typeof value.revision === "number" &&
    Number.isSafeInteger(value.revision) && value.revision >= 1;
}

export const tasksApi = {
  async list(): Promise<Task[]> {
    try {
      const response: unknown = await invoke("list_tasks");
      if (
        !record(response) || !Array.isArray(response.tasks) ||
        !response.tasks.every(isTask) ||
        new Set(response.tasks.map(task => task.id)).size !== response.tasks.length
      ) throw safeError(null, false);
      return response.tasks;
    } catch (error: unknown) {
      throw safeError(error, false);
    }
  },
  async create(request: CreateRequest): Promise<CreateResponse> {
    try {
      const response: unknown = await invoke("create_task", { request });
      if (
        !record(response) || !isTask(response.task) ||
        typeof response.replayed !== "boolean" ||
        response.task.id !== request.captureId || response.task.title !== request.title
      ) throw safeError(null, true);
      return { task: response.task, replayed: response.replayed };
    } catch (error: unknown) {
      throw safeError(error, true);
    }
  },
};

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
  SAVE_UNCONFIRMED: "SQLite couldn't confirm whether this capture was committed.",
  INTERNAL_ERROR: "Something prevented Cue from completing this action.",
  TRANSPORT_ERROR: "Cue couldn't confirm the result of this action.",
} as const;
export type ErrorCode = keyof typeof messages;
export type AppError = {
  code: ErrorCode;
  diagnosticId: string;
  writeOutcome: "notApplicable" | "notCommitted" | "unknown";
  field?: "title" | "captureId";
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
    (value.field !== undefined && value.field !== "title" && value.field !== "captureId")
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

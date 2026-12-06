import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import { tasksApi, type AppError, type CreateResponse, type Task } from "./lib/tasks";
import { windowApi } from "./lib/window";

vi.mock("./lib/tasks", async importOriginal => {
  const original = await importOriginal<typeof import("./lib/tasks")>();
  return { ...original, tasksApi: { list: vi.fn(), create: vi.fn() } };
});
vi.mock("./lib/window", () => ({ windowApi: { onClose: vi.fn(), close: vi.fn() } }));
const saved: Task = {
  id: "00000000-0000-4000-8000-000000000001", title: "Already saved",
  createdAt: "2026-12-05T18:00:00.000Z", revision: 1,
};
const failure = (code: AppError["code"], writeOutcome: AppError["writeOutcome"]): AppError => ({
  code, writeOutcome, diagnosticId: crypto.randomUUID(),
});
let closeRequest: () => void;
beforeEach(() => {
  vi.mocked(tasksApi.list).mockReset().mockResolvedValue([saved]);
  vi.mocked(tasksApi.create).mockReset().mockImplementation(async request => ({
    task: { ...saved, id: request.captureId, title: request.title }, replayed: false,
  }));
  vi.mocked(windowApi.onClose).mockReset().mockImplementation(async callback => {
    closeRequest = callback; return () => {};
  });
  vi.mocked(windowApi.close).mockReset().mockResolvedValue();
});
const start = async () => {
  render(<App />);
  await screen.findByText(saved.title);
  return { input: screen.getByLabelText("Task title"), user: userEvent.setup() };
};
it("never presents loading or an initial failure as empty", async () => {
  let rejectLoad!: (error: AppError) => void;
  vi.mocked(tasksApi.list).mockImplementationOnce(() => new Promise((_, reject) => { rejectLoad = reject; }));
  render(<App />);
  const region = screen.getByRole("region", { name: "Captured tasks" });
  expect(region).toHaveAttribute("aria-busy", "true");
  expect(screen.getByRole("status")).toHaveTextContent("Opening your Inbox...");
  expect(screen.queryByText("A clear place to start.")).not.toBeInTheDocument();
  await act(async () => rejectLoad(failure("DATABASE_UNAVAILABLE", "notApplicable")));
  await screen.findByText("Your Inbox couldn't be opened.");
  expect(screen.queryByText("Captured tasks")).not.toBeInTheDocument();
  vi.mocked(tasksApi.list).mockResolvedValue([]);
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("A clear place to start.");
  expect(screen.getByLabelText("Task title")).toHaveFocus();
  expect(screen.getByRole("status")).toHaveTextContent("");
});
it.each([
  { state: "empty", tasks: [] },
  { state: "populated", tasks: [saved] },
])("focuses capture after the $state Inbox enables its input", async ({ tasks }) => {
  vi.mocked(tasksApi.list).mockResolvedValue(tasks);
  render(<StrictMode><App /></StrictMode>);
  const input = screen.getByLabelText("Task title");
  await waitFor(() => expect(input).toBeEnabled());
  expect(input).toHaveFocus();
  expect(screen.getByRole("status")).toHaveTextContent("");
});
it("captures with Enter and button, permits deliberate duplicate titles and returns focus", async () => {
  const { input, user } = await start();
  await user.type(input, "  New task  {Enter}");
  await screen.findByText("New task");
  expect(input).toHaveValue("");
  expect(input).toHaveFocus();
  await user.type(input, "New task");
  await user.click(screen.getByRole("button", { name: "Add task" }));
  await waitFor(() => expect(screen.getAllByText("New task")).toHaveLength(2));
  expect(vi.mocked(tasksApi.create).mock.calls[0][0].captureId).not.toBe(vi.mocked(tasksApi.create).mock.calls[1][0].captureId);
});
it("synchronously gates duplicate submissions and shows no optimistic row", async () => {
  let resolve!: (response: CreateResponse) => void;
  vi.mocked(tasksApi.create).mockImplementation(() => new Promise(done => { resolve = done; }));
  const { input } = await start();
  fireEvent.change(input, { target: { value: "Pending" } });
  const form = input.closest("form")!;
  fireEvent.submit(form); fireEvent.submit(form);
  expect(tasksApi.create).toHaveBeenCalledTimes(1);
  expect(input).toHaveValue("Pending");
  expect(input).toHaveAttribute("readonly");
  expect(screen.queryByText("Pending")).not.toBeInTheDocument();
  const request = vi.mocked(tasksApi.create).mock.calls[0][0];
  await act(async () => resolve({ task: { ...saved, id: request.captureId, title: request.title }, replayed: false }));
  await screen.findByText("Pending");
});
it("rejects multiline paste without flattening or erasing the draft and honors IME", async () => {
  const { input } = await start();
  fireEvent.change(input, { target: { value: "Keep" } });
  fireEvent.paste(input, { clipboardData: { getData: () => "first\nsecond" } });
  expect(input).toHaveValue("Keep");
  expect(screen.getByRole("alert")).toHaveTextContent("Keep the title on one line");
  fireEvent.compositionStart(input);
  fireEvent.submit(input.closest("form")!);
  expect(tasksApi.create).not.toHaveBeenCalled();
  fireEvent.compositionEnd(input);
  fireEvent.submit(input.closest("form")!);
  await waitFor(() => expect(tasksApi.create).toHaveBeenCalledTimes(1));
});
it("preserves a known-failed draft and list, reuses its ID until the draft changes", async () => {
  const { input, user } = await start();
  vi.mocked(tasksApi.create).mockRejectedValue(failure("DISK_FULL", "notCommitted"));
  await user.type(input, "Draft{Enter}");
  await screen.findByText("Couldn't save this task. Your draft is still here.");
  expect(input).toHaveValue("Draft");
  expect(screen.getByText(saved.title)).toBeInTheDocument();
  expect(input).not.toHaveAttribute("readonly");
  await user.click(screen.getByRole("button", { name: "Retry save" }));
  await waitFor(() => expect(tasksApi.create).toHaveBeenCalledTimes(2));
  expect(vi.mocked(tasksApi.create).mock.calls[0][0]).toEqual(vi.mocked(tasksApi.create).mock.calls[1][0]);
  await user.type(input, " changed{Enter}");
  await waitFor(() => expect(tasksApi.create).toHaveBeenCalledTimes(3));
  expect(vi.mocked(tasksApi.create).mock.calls[2][0].captureId).not.toBe(vi.mocked(tasksApi.create).mock.calls[0][0].captureId);
});
it("retains uncertainty through a definitive retry failure and settles only canonical success", async () => {
  const { input, user } = await start();
  vi.mocked(tasksApi.create)
    .mockRejectedValueOnce(failure("TRANSPORT_ERROR", "unknown"))
    .mockRejectedValueOnce(failure("DATABASE_BUSY", "notCommitted"));
  await user.type(input, "Unconfirmed{Enter}");
  await screen.findByText("We couldn't confirm the save.");
  expect(input).toHaveAttribute("readonly");
  expect(screen.getByRole("button", { name: "Refresh" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Retry save" }));
  await screen.findByText("Cue's data is busy. Try again in a moment.");
  expect(input).toHaveAttribute("readonly");
  await user.click(screen.getByRole("button", { name: "Retry save" }));
  await screen.findByText("Unconfirmed");
  expect(screen.getAllByText("Unconfirmed")).toHaveLength(1);
  const requests = vi.mocked(tasksApi.create).mock.calls.map(call => call[0]);
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[2]).toEqual(requests[0]);
});
it("a refresh failure preserves every row and the draft", async () => {
  const { input, user } = await start();
  await user.type(input, "Unsaved");
  vi.mocked(tasksApi.list).mockRejectedValueOnce(failure("DATABASE_BUSY", "notApplicable"));
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText("Couldn't refresh your Inbox. Showing the last successful load.");
  expect(input).toHaveValue("Unsaved");
  expect(screen.getByText(saved.title)).toBeInTheDocument();
});
it("renders persisted and captured titles as literal text", async () => {
  const literal = { ...saved, id: crypto.randomUUID(), title: "<script>alert(1)</script>" };
  vi.mocked(tasksApi.list).mockResolvedValue([saved, literal]);
  const { input, user } = await start();
  expect(screen.getByText(literal.title).tagName).toBe("P");
  expect(document.querySelector("main script")).toBeNull();
  await user.type(input, literal.title + "{Enter}");
  await screen.findByText("Task saved on this device.");
});
it("guards dirty and pending closes, updates settled dialog and makes clean close direct", async () => {
  const { input, user } = await start();
  act(() => closeRequest());
  expect(windowApi.close).toHaveBeenCalledTimes(1);
  await user.type(input, "Draft");
  act(() => closeRequest());
  expect(screen.getByRole("dialog")).toHaveTextContent("Discard this draft?");
  expect(screen.getByRole("button", { name: "Keep editing" })).toHaveFocus();
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { bubbles: true, cancelable: true }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(input).toHaveFocus();
  let resolve!: (response: CreateResponse) => void;
  vi.mocked(tasksApi.create).mockImplementation(() => new Promise(done => { resolve = done; }));
  fireEvent.submit(input.closest("form")!);
  act(() => closeRequest());
  expect(screen.getByRole("dialog")).toHaveTextContent("A save is still in progress.");
  const request = vi.mocked(tasksApi.create).mock.calls[0][0];
  await act(async () => resolve({ task: { ...saved, id: request.captureId, title: request.title }, replayed: false }));
  expect(screen.getByRole("dialog")).toHaveTextContent("Your task is saved.");
  expect(screen.getByRole("button", { name: "Keep open" })).toHaveFocus();
  expect(windowApi.close).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Close now" }));
  expect(windowApi.close).toHaveBeenCalledTimes(2);
});
it("ignores a late result after the operation's component is gone", async () => {
  let resolve!: (tasks: Task[]) => void;
  vi.mocked(tasksApi.list).mockImplementation(() => new Promise(done => { resolve = done; }));
  const view = render(<App />);
  view.unmount();
  await act(async () => resolve([saved]));
  expect(screen.queryByText(saved.title)).not.toBeInTheDocument();
});
it("keeps uncertain-close wording and disables new capture until the result is settled", async () => {
  const { input, user } = await start();
  vi.mocked(tasksApi.create).mockRejectedValueOnce(failure("SAVE_UNCONFIRMED", "unknown"));
  await user.type(input, "Unknown{Enter}");
  await screen.findByText("We couldn't confirm the save.");
  act(() => closeRequest());
  expect(screen.getByRole("dialog")).toHaveTextContent("This save hasn't been confirmed.");
  expect(screen.getByRole("button", { name: "Keep open" })).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Keep open" }));
  expect(input).toHaveValue("Unknown");
  expect(input).toHaveAttribute("readonly");
});
it("does not permit capture before close handling is registered", async () => {
  let resolve!: (stop: () => void) => void;
  vi.mocked(windowApi.onClose).mockImplementation(() => new Promise(done => { resolve = done; }));
  await start();
  expect(screen.getByRole("button", { name: "Add task" })).toBeDisabled();
  await act(async () => resolve(() => {}));
  expect(screen.getByRole("button", { name: "Add task" })).toBeEnabled();
});
it("detaches close interception if native close fails so the window is not trapped", async () => {
  const unlisten = vi.fn();
  vi.mocked(windowApi.onClose).mockImplementation(async callback => {
    closeRequest = callback;
    return unlisten;
  });
  vi.mocked(windowApi.close).mockRejectedValueOnce(new Error("Destroy failed"));
  await start();
  act(() => closeRequest());
  await screen.findByText(/couldn't prepare or close its window safely/i);
  expect(unlisten).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Add task" })).toBeDisabled();
});
it("distinguishes error and warning banners, S10/S11 headings, and refresh-failure capture", async () => {
  vi.mocked(tasksApi.list).mockRejectedValueOnce({
    ...failure("SCHEMA_TOO_NEW", "notApplicable"),
    details: { foundSchemaVersion: 2, supportedSchemaVersion: 1 },
  });
  const first = render(<App />);
  const newerHeading = await screen.findByRole("heading", { name: "This data needs a newer version of Cue." });
  expect(newerHeading.closest("section")).not.toHaveClass("warning");
  expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  first.unmount();

  const { input, user } = await start();
  vi.mocked(tasksApi.create).mockRejectedValueOnce(failure("DISK_FULL", "notCommitted"));
  await user.type(input, "Needs space{Enter}");
  const writeHeading = await screen.findByRole("heading", { name: "Couldn't save this task. Your draft is still here." });
  expect(writeHeading.closest("section")).not.toHaveClass("warning");

  vi.mocked(tasksApi.list).mockRejectedValueOnce(failure("DATABASE_BUSY", "notApplicable"));
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  const refreshHeading = await screen.findByRole("heading", { name: "Couldn't refresh your Inbox. Showing the last successful load." });
  expect(refreshHeading.closest("section")).toHaveClass("warning");
  expect(screen.getByRole("button", { name: "Retry save" })).toBeEnabled();
});
it("recovers from CAPTURE_ID_CONFLICT with a fresh capture ID after refresh", async () => {
  const { input, user } = await start();
  vi.mocked(tasksApi.create).mockRejectedValueOnce(failure("CAPTURE_ID_CONFLICT", "notCommitted"));
  await user.type(input, "Same title{Enter}");
  await screen.findByText("This capture conflicts with an existing task.");
  expect(input).toHaveValue("Same title");
  expect(screen.getByRole("button", { name: "Add task" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText("Your Inbox is up to date.");
  await user.click(screen.getByRole("button", { name: "Add task" }));
  await screen.findByText("Same title");
  const calls = vi.mocked(tasksApi.create).mock.calls;
  expect(calls).toHaveLength(2);
  expect(calls[1][0].captureId).not.toBe(calls[0][0].captureId);
});
it("keeps a replayed task in its original position and restores focus when canceling close after button submit", async () => {
  const older: Task = { ...saved, id: "00000000-0000-4000-8000-000000000002", title: "Older" };
  vi.mocked(tasksApi.list).mockResolvedValue([saved, older]);
  const { input, user } = await start();
  let resolve!: (response: CreateResponse) => void;
  vi.mocked(tasksApi.create).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  await user.type(input, "Older");
  const submitButton = screen.getByRole("button", { name: "Add task" });
  await user.click(submitButton);
  act(() => closeRequest());
  expect(screen.getByRole("dialog")).toHaveTextContent("A save is still in progress.");
  await user.click(screen.getByRole("button", { name: "Stay open" }));
  expect(input).toHaveFocus();
  await act(async () => resolve({ task: older, replayed: true }));
  const items = screen.getAllByRole("listitem").map(item => item.getAttribute("data-task-id"));
  expect(items).toEqual([saved.id, older.id]);
});

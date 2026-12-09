import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import { editable, m2Api, type Ack, type Browse, type Catalog, type Detail, type Group, type ImportPreview, type Mutation, type TaskDetail, type TaskSummary } from "./lib/m2";
import type { AppError } from "./lib/tasks";
import { windowApi } from "./lib/window";
import { countsM3, groupM3, planningFixture, previewM3, taskM3 } from "./test/m3Fixtures";

vi.mock("./lib/m2", async original => ({ ...await original<typeof import("./lib/m2")>(),
  m2Api: { browse: vi.fn(), query: vi.fn(), catalog: vi.fn(), detail: vi.fn(), mutate: vi.fn(), operation: vi.fn(),
    export: vi.fn(), choose: vi.fn(), preview: vi.fn(), cancel: vi.fn(), recoveries: vi.fn() } }));
vi.mock("./lib/window", () => ({ windowApi: { onClose: vi.fn(), close: vi.fn() } }));
const epoch = "11111111-1111-4111-8111-111111111111";
const now = "2026-12-06T12:00:00.000Z";
const saved: TaskDetail = { ...taskM3, id: "00000000-0000-4000-8000-000000000001", title: "Already saved", notes: "",
  revision: 1, captureOrder: 1, createdAt: now, updatedAt: now, status: "todo", importance: "none", dueOn: null,
  projectId: null, tagIds: [], subtasks: [], completedAt: null, archivedAt: null, trashedAt: null };
const group = (id: string, name: string): Group => ({ ...groupM3, id, name, revision: 1, createdAt: now, updatedAt: now,
  affectedTasks: 2, openTasks: 2, completedTasks: 0 });
let records: TaskDetail[];
let generation: number;
let currentEpoch: string;
let projects: Group[];
let tags: Group[];
let closeRequest: () => void;
const summary = (task: TaskDetail): TaskSummary => {
  const { notes: _notes, subtasks, ...rest } = task;
  return { ...rest, subtaskCount: subtasks.length, completedSubtaskCount: subtasks.filter(s => s.completed).length };
};
const catalog = (): Catalog => ({ epoch: currentEpoch, generation, projects, tags });
const page = (tasks = records) => ({ epoch: currentEpoch, generation, localDate: "2026-12-06", tasks: tasks.map(summary),
  total: tasks.length, viewTotals: { waiting: 0, someday: 0, inbox: tasks.length, all: tasks.length, upcoming: 0, completed: 0, archived: 0, trash: 0, projects: {} }, nextCursor: null });
const detail = (task = records[0]): Detail => ({ epoch: currentEpoch, generation, task, catalog: catalog() });
const browse = (tasks = records, detailId: string | null = null): Browse => ({
  planning: planningFixture,
  page: page(tasks), catalog: catalog(), detail: detailId ? detail(records.find(t => t.id === detailId)!) : null,
});
const ackFor = (intent: Mutation): Ack => {
  const id = intent.command === "create_task_v2" ? intent.request.context.operationId :
    "version" in intent.request ? intent.request.version.id : records[0].id;
  return { ...intent.request.context, resultEpoch: currentEpoch, committedGeneration: generation,
    replayed: false, effect: { kind: "task", taskId: id, revision: records.find(t => t.id === id)!.revision, changed: true } };
};
const failure = (code: AppError["code"], writeOutcome: AppError["writeOutcome"]): AppError => ({ code, writeOutcome, diagnosticId: crypto.randomUUID() });
beforeEach(() => {
  vi.clearAllMocks();
  records = [{ ...saved, subtasks: [] }]; generation = 1; currentEpoch = epoch; projects = []; tags = [];
  vi.mocked(m2Api.browse).mockReset().mockImplementation(async (_query, detailId) => browse(records, detailId));
  vi.mocked(m2Api.detail).mockReset().mockImplementation(async id => detail(records.find(t => t.id === id)!));
  vi.mocked(m2Api.mutate).mockReset().mockImplementation(async intent => {
    generation++;
    if (intent.command === "create_task_v2") records.unshift({ ...saved, id: intent.request.context.operationId, title: intent.request.title, captureOrder: records.length + 1 });
    if (intent.command === "update_task") {
      const index = records.findIndex(t => t.id === intent.request.version.id);
      records[index] = { ...records[index], ...editable(intent.request.task), revision: records[index].revision + 1 };
    }
    if (intent.command === "set_task_status") {
      const index = records.findIndex(t => t.id === intent.request.version.id);
      records[index] = { ...records[index], status: intent.request.status,
        completedAt: intent.request.status === "done" ? now : null, revision: records[index].revision + 1 };
    }
    return ackFor(intent);
  });
  vi.mocked(m2Api.recoveries).mockResolvedValue([]);
  vi.mocked(m2Api.cancel).mockResolvedValue({ cancelled: true });
  vi.mocked(windowApi.onClose).mockReset().mockImplementation(async cb => { closeRequest = cb; return () => {}; });
  vi.mocked(windowApi.close).mockReset().mockResolvedValue();
});
const start = async () => {
  render(<App />); await screen.findByText(saved.title);
  await waitFor(() => expect(screen.getByRole("button", { name: "Add to Inbox" })).toBeEnabled());
  return { input: screen.getByLabelText("Add to Inbox"), user: userEvent.setup() };
};
const open = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: saved.title }));
  return screen.findByLabelText("Title");
};
const openFilters = async (user: ReturnType<typeof userEvent.setup>) => {
  const toggle = screen.getByRole("button", { name: /^Filters/ });
  if (toggle.getAttribute("aria-expanded") !== "true") await user.click(toggle);
};

it("keeps the DOM hooks that the native acceptance harnesses drive", async () => {
  const alpha = "00000000-0000-4000-8000-000000000010";
  const beta = "00000000-0000-4000-8000-000000000011";
  tags = [group(alpha, "Alpha"), group(beta, "Beta")];
  const { user } = await start();
  const control = () => document.querySelector<HTMLButtonElement>(`.task-row[data-task-id="${saved.id}"] .complete-control`)!;
  expect(control().textContent).toBe("Complete");
  expect(control().getAttribute("aria-label")).toBe(`Complete ${saved.title}`);
  await user.click(control());
  await waitFor(() => expect(control().textContent).toBe("Done"));
  expect(control().getAttribute("aria-label")).toBe(`Reopen ${saved.title}`);
  expect(document.querySelector(".task-row time")).toHaveAttribute("datetime", saved.createdAt);
  expect(document.querySelector(".task-row time")).toHaveAttribute("aria-hidden", "true");
  expect(Array.from(document.querySelectorAll("button")).some(b => b.textContent === "Refresh")).toBe(true);
  expect(document.querySelector(".capture button[type=submit]")).toHaveTextContent("Add to Inbox");
  expect(document.querySelector(".browse .list-heading h2")).toHaveTextContent("1 matching tasks");
  const views = Array.from(document.querySelectorAll('nav[aria-label="Task views"] button')).map(b => b.textContent!.trim());
  for (const label of ["Inbox", "All tasks", "Completed"]) expect(views.some(v => v.startsWith(label))).toBe(true);
  const select = (label: string) => Array.from(document.querySelectorAll(".filters > label")).find(e => e.textContent!.startsWith(label))!.querySelector("select")!;
  expect(select("Status")).toBeInTheDocument();
  expect(select("Deadline")).toBeInTheDocument();
  expect(document.querySelectorAll(".filters .tag-options input")).toHaveLength(2);
  expect(document.querySelector(".filters .tag-options label:nth-of-type(2) input")?.closest("label")).toHaveTextContent("Beta");
  const toggle = document.querySelector<HTMLButtonElement>(".filters-toggle")!;
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
});

it.each([["archivedAt", "Archived", false], ["trashedAt", "In Trash", true]] as const)("labels %s tasks with .lifecycle-label for the native harness", async (field, text, readOnly) => {
  records = [{ ...saved, [field]: now }];
  const { user } = await start();
  await open(user);
  expect(document.querySelector(".lifecycle-label")?.textContent).toContain(text);
  if (field === "archivedAt") expect(document.querySelector(".lifecycle-label")?.textContent).toBe("Archived");
  expect((document.querySelector(".editor fieldset") as HTMLFieldSetElement).disabled).toBe(readOnly);
});

it("selects any of multiple tags, removes selections, renders matching counts and clears independently", async () => {
  const alpha = "00000000-0000-4000-8000-000000000010";
  const beta = "00000000-0000-4000-8000-000000000011";
  tags = [group(alpha, "Alpha"), group(beta, "Beta")];
  records = [{ ...saved, tagIds: [alpha], importance: "high" },
    { ...saved, id: beta, title: "Beta task", tagIds: [beta], importance: "high" },
    { ...saved, id: alpha, title: "Both tags, low importance", tagIds: [alpha, beta], importance: "low" }];
  vi.mocked(m2Api.browse).mockImplementation(async (query, detailId) => browse(records.filter(task =>
    (!query.tagIds.length || task.tagIds.some(id => query.tagIds.includes(id))) &&
    (!query.importance || task.importance === query.importance) &&
    (!query.search || task.title.includes(query.search))), detailId));
  const { user } = await start();
  await openFilters(user);
  const filters = within(screen.getByRole("group", { name: "Tags (any selected tag)" }));
  await user.click(filters.getByRole("checkbox", { name: "Alpha" }));
  await screen.findByRole("heading", { name: "2 matching tasks" });
  await user.selectOptions(screen.getByLabelText("Importance"), "high");
  await screen.findByRole("heading", { name: "1 matching tasks" });
  await user.click(filters.getByRole("checkbox", { name: "Beta" }));
  await screen.findByRole("heading", { name: "2 matching tasks" });
  expect(m2Api.browse).toHaveBeenLastCalledWith(expect.objectContaining({ tagIds: [alpha, beta], importance: "high", cursor: null }), null);
  expect(filters.getByRole("checkbox", { name: "Alpha" })).toBeChecked();
  expect(filters.getByRole("checkbox", { name: "Beta" })).toBeChecked();
  expect(screen.queryByRole("button", { name: "Both tags, low importance" })).not.toBeInTheDocument();
  await user.click(filters.getByRole("checkbox", { name: "Alpha" }));
  await screen.findByRole("heading", { name: "1 matching tasks" });
  expect(m2Api.browse).toHaveBeenLastCalledWith(expect.objectContaining({ tagIds: [beta], importance: "high" }), null);
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  await screen.findByRole("heading", { name: "3 matching tasks" });
  expect(filters.getAllByRole("checkbox").every(el => !(el as HTMLInputElement).checked)).toBe(true);
  await user.click(filters.getByRole("checkbox", { name: "Alpha" }));
  const search = screen.getByLabelText("Search title or notes in this view");
  fireEvent.change(search, { target: { value: saved.title } });
  fireEvent.submit(search.closest("form")!);
  await screen.findByRole("heading", { name: "1 matching tasks" });
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(m2Api.browse).toHaveBeenLastCalledWith(expect.objectContaining({ tagIds: [], search: saved.title }), null);
  await user.click(filters.getByRole("checkbox", { name: "Alpha" }));
  await user.click(screen.getByRole("button", { name: "Clear search" }));
  await screen.findByRole("heading", { name: "2 matching tasks" });
  expect(m2Api.browse).toHaveBeenLastCalledWith(expect.objectContaining({ tagIds: [alpha], search: "" }), null);
  expect(search).toHaveFocus();
  fireEvent.change(search, { target: { value: saved.title } });
  fireEvent.submit(search.closest("form")!);
  await screen.findByRole("heading", { name: "1 matching tasks" });
  await user.click(screen.getByRole("button", { name: "Clear search and filters" }));
  await screen.findByRole("heading", { name: "3 matching tasks" });
  expect(m2Api.browse).toHaveBeenLastCalledWith(expect.objectContaining({ tagIds: [], search: "", importance: null }), null);
  await user.click(filters.getByRole("checkbox", { name: "Beta" }));
  await screen.findByRole("heading", { name: "2 matching tasks" });
  await user.click(screen.getByRole("button", { name: /^Upcoming/ }));
  await waitFor(() => expect(m2Api.browse).toHaveBeenLastCalledWith(expect.objectContaining({ view: "upcoming", tagIds: [], cursor: null }), null));
  expect(filters.getByRole("checkbox", { name: "Beta" })).not.toBeChecked();
});

it.each(["Inbox", "Upcoming", "All tasks", "Work", "Completed", "Archived", "Trash"])("offers only compatible browse statuses in %s", async view => {
  projects = [group("00000000-0000-4000-8000-000000000010", "Work")];
  const { user } = await start();
  await openFilters(user);
  await user.click(screen.getByRole("button", { name: new RegExp(`^${view}`) }));
  const status = screen.getByLabelText("Status");
  await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
  const options = within(status).getAllByRole("option").map(option => option.textContent);
  expect(options).toEqual(view === "Completed" ? ["Done only"] :
    view === "Inbox" || view === "Upcoming" ? ["Any open status", "Todo", "In progress"] :
      ["Any status", "Todo", "In progress", "Done"]);
  if (view === "Completed") expect(status).toBeDisabled(); else expect(status).toBeEnabled();
});

it.each(["Inbox", "Upcoming", "All tasks", "Work", "Completed", "Archived", "Trash"])("offers contextual past and future deadlines in %s", async view => {
  projects = [group("00000000-0000-4000-8000-000000000010", "Work")];
  const { user } = await start();
  await openFilters(user);
  await user.click(screen.getByRole("button", { name: new RegExp(`^${view}`) }));
  const deadline = screen.getByLabelText("Deadline");
  await waitFor(() => expect(deadline).toBeEnabled());
  const historical = ["Completed", "Archived", "Trash"].includes(view);
  expect(within(deadline).queryByRole("option", { name: "Past deadline" }) !== null).toBe(historical);
  expect(within(deadline).queryByRole("option", { name: "Overdue (open)" }) !== null).toBe(!historical);
  await user.selectOptions(deadline, historical ? "past" : "overdue");
  expect(m2Api.browse).toHaveBeenLastCalledWith(expect.objectContaining({ due: historical ? "past" : "overdue" }), null);
  await user.selectOptions(deadline, "future");
  expect(m2Api.browse).toHaveBeenLastCalledWith(expect.objectContaining({ due: "future" }), null);
  expect(within(deadline).getByRole("option", { name: "Next 7 days" })).toHaveValue("next_seven");
  expect(within(deadline).getByRole("option", { name: "Later" })).toHaveValue("later");
});

it("clears incompatible filters on scope changes without leaving hidden status or deadline selections", async () => {
  const { user } = await start();
  await user.click(screen.getByRole("button", { name: /^All tasks/ }));
  await user.selectOptions(screen.getByLabelText("Status"), "done");
  await user.click(screen.getByRole("button", { name: /^Inbox/ }));
  expect(m2Api.browse).toHaveBeenLastCalledWith(expect.objectContaining({ view: "inbox", status: null }), null);
  await user.selectOptions(screen.getByLabelText("Status"), "in_progress");
  await user.click(screen.getByRole("button", { name: /^Completed/ }));
  expect(m2Api.browse).toHaveBeenLastCalledWith(expect.objectContaining({ view: "completed", status: null }), null);
  await user.selectOptions(screen.getByLabelText("Deadline"), "past");
  await user.click(screen.getByRole("button", { name: "Search all tasks" }));
  expect(m2Api.browse).toHaveBeenLastCalledWith(expect.objectContaining({ view: "all", status: null, due: "any" }), null);
  expect(screen.getByLabelText("Status")).toHaveValue("");
  expect(screen.getByLabelText("Deadline")).toHaveValue("any");
});

it.each(["Archived", "Trash", "Completed"])("labels %s past deadlines as historical, not active overdue commitments", async view => {
  records[0] = { ...saved, dueOn: "2026-12-05" };
  records.push({ ...saved, id: "00000000-0000-4000-8000-000000000002", title: "Historical task", dueOn: "2026-12-05",
    archivedAt: view === "Archived" ? now : null, trashedAt: view === "Trash" ? now : null,
    status: view === "Completed" ? "done" : "todo", completedAt: view === "Completed" ? now : null });
  vi.mocked(m2Api.browse).mockImplementation(async query => browse(query.view === view.toLowerCase() ? records.slice(1) : records.slice(0, 1)));
  const { user } = await start();
  expect(screen.getByText(/Overdue · Dec 5/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: new RegExp(`^${view}\\b`) }));
  await screen.findByRole("button", { name: "Historical task" });
  expect(screen.getByText(/Past deadline · Dec 5/)).toBeInTheDocument();
  expect(screen.queryByText(/Overdue/)).not.toBeInTheDocument();
});

it("refreshes saved editor state in one combined read without a second detail read", async () => {
  const { user } = await start();
  await open(user);
  await user.type(screen.getByLabelText("Notes (plain text)"), "Updated notes");
  vi.mocked(m2Api.browse).mockClear();
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Change saved on this device."));
  expect(m2Api.browse).toHaveBeenCalledTimes(1);
  expect(m2Api.browse).toHaveBeenCalledWith(expect.anything(), saved.id);
  expect(m2Api.detail).toHaveBeenCalledTimes(1);
  expect(m2Api.query).not.toHaveBeenCalled();
  expect(m2Api.catalog).not.toHaveBeenCalled();
});

it.each([false, true])("retains an independent editor draft when capture commits, including read recovery: %s", async retryRead => {
  const { user, input } = await start();
  await open(user);
  await user.type(screen.getByLabelText("Notes (plain text)"), "Unsaved independent notes");
  if (retryRead) vi.mocked(m2Api.browse).mockRejectedValueOnce(failure("DATABASE_BUSY", "notApplicable"));
  await user.type(input, "Independent capture");
  await user.click(screen.getByRole("button", { name: "Add to Inbox" }));
  if (retryRead) {
    await screen.findByRole("button", { name: "Refresh saved change" });
    expect(screen.getByLabelText("Notes (plain text)")).toHaveValue("Unsaved independent notes");
    await user.click(screen.getByRole("button", { name: "Refresh saved change" }));
  }
  await screen.findByRole("button", { name: "Review and reapply draft" });
  expect(screen.getByLabelText("Notes (plain text)")).toHaveValue("Unsaved independent notes");
  expect(input).toHaveValue("");
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(records.find(t => t.id === saved.id)?.notes).toBe("");
  await user.click(screen.getByRole("button", { name: "Review and reapply draft" }));
  await user.click(screen.getByRole("button", { name: "Use current revision for reviewed draft" }));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(records.find(t => t.id === saved.id)?.notes).toBe("Unsaved independent notes"));
});

it.each(["uncheck", "add"])("requires explicit reopen when changing a Done task's checklist: %s", async action => {
  records[0] = { ...records[0], status: "done", completedAt: now,
    subtasks: [{ id: "00000000-0000-4000-8000-000000000002", title: "Existing item", completed: true }] };
  const { user } = await start(); await open(user);
  if (action === "uncheck") await user.click(screen.getByRole("checkbox", { name: /Complete checklist item 1/ }));
  else {
    await user.click(screen.getByRole("button", { name: "Add checklist item" }));
    await user.type(screen.getByLabelText("Checklist item 2 title"), "New item");
  }
  expect(within(screen.getByRole("region", { name: "Task details" })).getByLabelText("Status")).toHaveValue("todo");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("Reopen this task");
  expect(m2Api.mutate).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Reopen and save" }));
  await waitFor(() => expect(m2Api.mutate).toHaveBeenCalledTimes(1));
  expect(m2Api.mutate).toHaveBeenCalledWith(expect.objectContaining({ command: "update_task",
    request: expect.objectContaining({ reopenForChecklist: true, completeRemainingSubtasks: false,
      task: expect.objectContaining({ status: "todo" }) }) }));
});

it("debounces scoped search, submits Enter immediately and clears independently of filters", async () => {
  const { user } = await start();
  vi.mocked(m2Api.browse).mockClear();
  const input = screen.getByLabelText("Search title or notes in this view");
  await user.click(input);
  fireEvent.change(input, { target: { value: "first" } });
  fireEvent.change(input, { target: { value: "latest" } });
  expect(m2Api.browse).not.toHaveBeenCalled();
  await waitFor(() => expect(m2Api.browse).toHaveBeenCalledWith(expect.objectContaining({ search: "latest" }), null));
  await waitFor(() => expect(screen.getByRole("button", { name: "Search" })).toBeEnabled());
  expect(input).toHaveFocus();
  vi.mocked(m2Api.browse).mockClear();
  fireEvent.change(input, { target: { value: "immediate" } });
  fireEvent.submit(input.closest("form")!);
  expect(m2Api.browse).toHaveBeenCalledWith(expect.objectContaining({ search: "immediate" }), null);
  await waitFor(() => expect(screen.getByRole("button", { name: "Clear search" })).toBeEnabled());
  await user.selectOptions(screen.getByLabelText("Importance"), "high");
  await waitFor(() => expect(screen.getByRole("button", { name: "Clear search" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Clear search" }));
  expect(m2Api.browse).toHaveBeenLastCalledWith(expect.objectContaining({ search: "", importance: "high" }), null);
  await waitFor(() => expect(input).toHaveFocus());
});
it("returns editor focus to its title invoker and keeps checklist add/reorder/remove keyboard reachable", async () => {
  const { user } = await start(); await open(user);
  await user.click(screen.getByRole("button", { name: "Back to tasks" }));
  expect(screen.getByRole("button", { name: saved.title })).toHaveFocus();
  await open(user);
  await user.click(screen.getByRole("button", { name: "Add checklist item" }));
  const first = screen.getByLabelText("Checklist item 1 title");
  expect(first).toHaveFocus(); await user.type(first, "First");
  await user.click(screen.getByRole("button", { name: "Add checklist item" }));
  const second = screen.getByLabelText("Checklist item 2 title");
  expect(second).toHaveFocus(); await user.type(second, "Second");
  await user.click(screen.getByRole("button", { name: "Move item 1 down" }));
  expect(screen.getByLabelText("Checklist item 2 title")).toHaveValue("First");
  expect(screen.getByLabelText("Checklist item 2 title")).toHaveFocus();
  const moved = screen.getByLabelText("Checklist item 2 title").closest("li")!;
  await user.click(within(moved).getByRole("button", { name: "Remove checklist item" }));
  expect(screen.getByLabelText("Checklist item 1 title")).toHaveValue("Second");
  expect(screen.getByLabelText("Checklist item 1 title")).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Remove checklist item" }));
  expect(screen.getByRole("button", { name: "Add checklist item" })).toHaveFocus();
});
it("places routine task actions before archive and delete in the keyboard order", async () => {
  const { user } = await start(); await open(user);
  const editor = within(screen.getByRole("region", { name: "Task details" }));
  editor.getByRole("button", { name: "Mark progress" }).focus();
  await user.tab();
  expect(editor.getByRole("button", { name: "Archive" })).toHaveFocus();
  await user.tab();
  expect(editor.getByRole("button", { name: "Delete to Trash" })).toHaveFocus();
});
it("keeps the selected row visible when opening a split-pane editor without taking focus from the title", async () => {
  const { user } = await start();
  const invoker = screen.getByRole("button", { name: saved.title });
  const scroll = vi.fn();
  const rects = [new DOMRect(0, 0, 200, 44)];
  vi.spyOn(invoker, "getClientRects").mockReturnValue(Object.assign(rects, { item: (i: number) => rects[i] ?? null }));
  Object.defineProperty(invoker, "scrollIntoView", { value: scroll });
  await open(user);
  expect(scroll).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  expect(screen.getByLabelText("Title")).toHaveFocus();
});
it("Ctrl+N preserves a capture draft and Ctrl+F closes only a clean editor", async () => {
  const { user, input } = await start(); await user.type(input, "Still a draft");
  await user.keyboard("{Control>}n{/Control}");
  expect(input).toHaveFocus(); expect(input).toHaveValue("Still a draft");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await user.clear(input); await open(user); await user.keyboard("{Control>}f{/Control}");
  expect(screen.queryByLabelText("Title")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Search title or notes in this view")).toHaveFocus();
  const title = await open(user); await user.type(title, " edited");
  await user.keyboard("{Control>}f{/Control}");
  expect(screen.getByRole("dialog")).toHaveTextContent("Save your changes before leaving");
  await user.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(title).toHaveValue("Already saved edited");
});
it("cancelling task edits preserves the independent capture draft and its input identity", async () => {
  const { user, input } = await start();
  const title = await open(user);
  await user.type(title, " changed");
  await user.keyboard("{Control>}n{/Control}");
  expect(input).toHaveFocus();
  expect(screen.getByLabelText("Title")).toHaveValue("Already saved changed");
  await user.type(input, "Independent capture");
  await user.click(screen.getByRole("button", { name: "Back to tasks" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(/independent capture and planner drafts will be kept/)).toBeInTheDocument();
  await user.click(dialog.getByRole("button", { name: "Discard changes" }));
  expect(screen.queryByLabelText("Title")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Add to Inbox")).toBe(input);
  expect(input).toHaveValue("Independent capture");
  expect(m2Api.mutate).not.toHaveBeenCalled();
});
it("returning to capture supersedes an in-flight detail read", async () => {
  const { user, input } = await start(); let resolve!: (value: Detail) => void;
  vi.mocked(m2Api.detail).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  await user.click(screen.getByRole("button", { name: saved.title }));
  await user.keyboard("{Control>}n{/Control}");
  expect(input).toHaveFocus();
  await act(async () => resolve(detail()));
  expect(screen.queryByLabelText("Title")).not.toBeInTheDocument();
});
it("restores an editor control's lost focus after a pending keyboard save", async () => {
  const { user } = await start(); await open(user);
  const notes = screen.getByLabelText("Notes (plain text)");
  await user.type(notes, "Saved notes");
  let release!: () => void;
  const mutate = vi.mocked(m2Api.mutate).getMockImplementation()!;
  vi.mocked(m2Api.mutate).mockImplementationOnce(async intent => {
    await new Promise<void>(resolve => { release = resolve; }); return mutate(intent);
  });
  await user.keyboard("{Control>}s{/Control}");
  await act(async () => {
    document.body.tabIndex = -1; document.body.focus(); document.body.removeAttribute("tabindex");
  });
  expect(document.body).toHaveFocus();
  await act(async () => release());
  await waitFor(() => expect(notes).toHaveFocus());
  expect(notes).toHaveValue("Saved notes");
});

it("never presents loading or a startup failure as an empty dataset", async () => {
  let reject!: (e: AppError) => void;
  vi.mocked(m2Api.browse).mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
  render(<App />);
  expect(screen.getByRole("region", { name: "Browse tasks" })).toHaveAttribute("aria-busy", "true");
  expect(screen.getByRole("status")).toHaveTextContent("Opening your tasks...");
  expect(screen.queryByText("A clear place to start.")).not.toBeInTheDocument();
  await act(async () => reject(failure("DATABASE_UNAVAILABLE", "notApplicable")));
  expect(screen.queryByText("A clear place to start.")).not.toBeInTheDocument();
  records = [];
  await userEvent.click(screen.getByRole("button", { name: "Retry opening tasks" }));
  await screen.findByText("A clear place to start.");
});
it.each([true, false])("focuses enabled capture at startup in StrictMode, empty=%s", async empty => {
  if (empty) records = [];
  render(<StrictMode><App /></StrictMode>);
  const input = screen.getByLabelText("Add to Inbox");
  await waitFor(() => { expect(input).toBeEnabled(); expect(input).toHaveFocus(); });
});
it("preserves capture normalization, deliberate duplicates, Enter/button and focus", async () => {
  const { input, user } = await start();
  await user.type(input, "  New task  {Enter}");
  await screen.findByText("New task");
  expect(input).toHaveValue(""); expect(input).toHaveFocus();
  await user.type(input, "New task"); await user.click(screen.getByRole("button", { name: "Add to Inbox" }));
  await waitFor(() => expect(screen.getAllByText("New task")).toHaveLength(2));
  const calls = vi.mocked(m2Api.mutate).mock.calls;
  expect(calls[0][0].request.context.operationId).not.toBe(calls[1][0].request.context.operationId);
});
it("gates duplicate submission synchronously and never shows an optimistic capture", async () => {
  let done!: (a: Ack) => void;
  vi.mocked(m2Api.mutate).mockImplementation(() => new Promise(resolve => { done = resolve; }));
  const { input } = await start();
  fireEvent.change(input, { target: { value: "Pending" } });
  fireEvent.submit(input.closest("form")!); fireEvent.submit(input.closest("form")!);
  expect(m2Api.mutate).toHaveBeenCalledTimes(1); expect(input).toHaveAttribute("readonly");
  expect(screen.queryByText("Pending")).not.toBeInTheDocument();
  const intent = vi.mocked(m2Api.mutate).mock.calls[0][0];
  records.unshift({ ...saved, id: intent.request.context.operationId, title: "Pending", captureOrder: 2 }); generation++;
  await act(async () => done(ackFor(intent)));
  await screen.findByText("Pending");
});
it("rejects multiline paste without changing the draft and respects IME", async () => {
  const { input } = await start();
  fireEvent.change(input, { target: { value: "Keep" } });
  fireEvent.paste(input, { clipboardData: { getData: () => "first\nsecond" } });
  expect(input).toHaveValue("Keep");
  expect(screen.getByRole("alert")).toHaveTextContent("Keep the title on one line");
  fireEvent.compositionStart(input); fireEvent.submit(input.closest("form")!);
  expect(m2Api.mutate).not.toHaveBeenCalled();
  fireEvent.compositionEnd(input); fireEvent.submit(input.closest("form")!);
  await waitFor(() => expect(m2Api.mutate).toHaveBeenCalledTimes(1));
});
it("keeps known-failed drafts/rows and retries the exact intent unless edited", async () => {
  const { input, user } = await start();
  vi.mocked(m2Api.mutate).mockRejectedValue(failure("DISK_FULL", "notCommitted"));
  await user.type(input, "Draft{Enter}");
  await screen.findByText("This action couldn't finish. Your draft is still here.");
  expect(input).toHaveValue("Draft"); expect(input).not.toHaveAttribute("readonly");
  expect(screen.getByText(saved.title)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Retry same operation" }));
  await waitFor(() => expect(m2Api.mutate).toHaveBeenCalledTimes(2));
  expect(vi.mocked(m2Api.mutate).mock.calls[1][0]).toEqual(vi.mocked(m2Api.mutate).mock.calls[0][0]);
  await user.type(input, " changed{Enter}");
  await waitFor(() => expect(m2Api.mutate).toHaveBeenCalledTimes(3));
  expect(vi.mocked(m2Api.mutate).mock.calls[2][0].request.context.operationId).not.toBe(vi.mocked(m2Api.mutate).mock.calls[0][0].request.context.operationId);
});
it("retains earlier uncertainty through a known retry failure; receipt settlement clears it", async () => {
  const { input, user } = await start();
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("TRANSPORT_ERROR", "unknown"))
    .mockRejectedValueOnce(failure("DATABASE_BUSY", "notCommitted"));
  await user.type(input, "Unconfirmed{Enter}");
  await screen.findByText("We couldn't confirm this change.");
  expect(input).toHaveAttribute("readonly");
  await user.click(screen.getByRole("button", { name: "Retry same operation" }));
  await screen.findByText("Cue's data is busy. Try again in a moment.");
  expect(input).toHaveAttribute("readonly");
  const intent = vi.mocked(m2Api.mutate).mock.calls[0][0];
  records.unshift({ ...saved, id: intent.request.context.operationId, title: "Unconfirmed", captureOrder: 2 }); generation++;
  vi.mocked(m2Api.operation).mockResolvedValue({ status: "committed", ack: ackFor(intent), currentEpoch: epoch });
  await user.click(screen.getByRole("button", { name: "Check operation" }));
  await screen.findByText("Unconfirmed"); expect(input).toHaveValue("");
  expect(m2Api.mutate).toHaveBeenCalledTimes(2);
});
it("acknowledged capture with failed refresh is saved, not retryable as a write", async () => {
  const { input, user } = await start();
  vi.mocked(m2Api.browse).mockRejectedValueOnce(failure("DATABASE_BUSY", "notApplicable"));
  await user.type(input, "Committed{Enter}");
  await screen.findByText("Your change was saved, but the view could not refresh.", { selector: "h2" });
  expect(input).toHaveValue(""); expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: "Retry same operation" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Refresh saved change" }));
  await screen.findByText("Committed"); expect(m2Api.mutate).toHaveBeenCalledTimes(1);
});
it("finishes an acknowledged group create after read-only recovery without retrying the write", async () => {
  const { user } = await start();
  await user.click(screen.getByRole("button", { name: "Manage groups" }));
  await user.click(screen.getByRole("button", { name: "Create project" }));
  await user.type(screen.getByLabelText("New project name"), "Created project");
  vi.mocked(m2Api.mutate).mockImplementationOnce(async intent => {
    if (intent.command !== "save_project") throw new Error("Expected group create");
    generation++;
    projects = [{
      id: intent.request.id, name: intent.request.name, revision: 1, createdAt: now, updatedAt: now,
      affectedTasks: 0, openTasks: 0, completedTasks: 0, ...groupM3,
    }];
    return { ...intent.request.context, resultEpoch: epoch, committedGeneration: generation, replayed: false,
      effect: { kind: "project", id: intent.request.id, affectedTasks: 0 } };
  });
  vi.mocked(m2Api.browse).mockRejectedValueOnce(failure("DATABASE_BUSY", "notApplicable"));
  await user.click(screen.getByRole("button", { name: "Save project" }));
  await screen.findByRole("button", { name: "Refresh saved change" });
  expect(screen.getByRole("button", { name: "Save project" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Retry same operation" })).not.toBeInTheDocument();
  await user.keyboard("{Control>}n{/Control}");
  expect(screen.getByLabelText("New project name")).toHaveValue("Created project");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Refresh saved change" }));
  await waitFor(() => expect(screen.queryByLabelText("New project name")).not.toBeInTheDocument());
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Rename Created project" })).toBeInTheDocument();
});
it("refresh failure keeps every prior row and capture draft", async () => {
  const { input, user } = await start();
  await user.type(input, "Unsaved");
  vi.mocked(m2Api.browse).mockRejectedValueOnce(failure("DATABASE_BUSY", "notApplicable"));
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText("Couldn't refresh. Showing the last successful result.");
  expect(input).toHaveValue("Unsaved"); expect(screen.getByText(saved.title)).toBeInTheDocument();
});
it("renders hostile titles and notes literally", async () => {
  records[0] = { ...saved, title: "<script>alert(1)</script>", notes: "<img src=x onerror=alert(1)>" };
  const { user } = await startLiteral();
  await user.click(screen.getByRole("button", { name: records[0].title }));
  expect(await screen.findByLabelText("Notes (plain text)")).toHaveValue(records[0].notes);
  expect(document.querySelector("main script, main img")).toBeNull();
});
async function startLiteral() {
  render(<App />); await screen.findByText(records[0].title);
  return { user: userEvent.setup() };
}
it("does not permit mutations before close handling is registered and fails open on close failure", async () => {
  let ready!: (stop: () => void) => void; const stop = vi.fn();
  vi.mocked(windowApi.onClose).mockImplementation(cb => { closeRequest = cb; return new Promise(done => { ready = done; }); });
  render(<App />); await screen.findByText(saved.title);
  expect(screen.getByRole("button", { name: "Add to Inbox" })).toBeDisabled();
  await act(async () => ready(stop));
  expect(screen.getByRole("button", { name: "Add to Inbox" })).toBeEnabled();
  vi.mocked(windowApi.close).mockRejectedValueOnce(new Error("Native destroy failure"));
  await act(async () => closeRequest());
  await screen.findByText(/couldn't prepare or close its window safely/i);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Add to Inbox" })).toBeDisabled();
});
it("guards dirty, pending and uncertain closes, Escape chooses keep, clean close is direct", async () => {
  const { input, user } = await start();
  await act(async () => closeRequest()); expect(windowApi.close).toHaveBeenCalledTimes(1);
  await user.type(input, "Draft"); await act(async () => closeRequest());
  expect(screen.getByRole("dialog")).toHaveTextContent("Save your changes before closing?");
  expect(screen.getByRole("button", { name: "Keep open" })).toHaveFocus();
  await act(async () => { fireEvent(screen.getByRole("dialog"), new Event("cancel", { bubbles: true, cancelable: true })); });
  expect(input).toHaveFocus();
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("SAVE_UNCONFIRMED", "unknown"));
  await act(async () => { fireEvent.submit(input.closest("form")!); }); await screen.findByText("We couldn't confirm this change.");
  await act(async () => closeRequest()); expect(screen.getByRole("dialog")).toHaveTextContent("This change hasn't been confirmed.");
  await user.click(screen.getByRole("button", { name: "Keep open" }));
  expect(input).toHaveValue("Draft"); expect(input).toHaveAttribute("readonly");
});
it("ignores a late result after unmount", async () => {
  let done!: (p: Browse) => void;
  vi.mocked(m2Api.browse).mockImplementation(() => new Promise(resolve => { done = resolve; }));
  const view = render(<App />); view.unmount();
  await act(async () => done(browse()));
  expect(screen.queryByText(saved.title)).not.toBeInTheDocument();
});
it("guards dirty editor navigation with discard and Save-and-continue failure", async () => {
  const { user } = await start(); const title = await open(user);
  await user.clear(title); await user.type(title, "Edited");
  await user.click(screen.getByRole("button", { name: /^All tasks/ }));
  expect(screen.getByRole("dialog")).toHaveTextContent("Save your changes before leaving?");
  expect(screen.getByRole("button", { name: "Keep editing" })).toHaveFocus();
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("DISK_FULL", "notCommitted"));
  await user.click(screen.getByRole("button", { name: "Save and continue" }));
  await screen.findByText("This action couldn't finish. Your draft is still here.");
  expect(title).toHaveValue("Edited"); expect(screen.getByRole("heading", { name: "Inbox" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /^All tasks/ }));
  await user.click(screen.getByRole("button", { name: "Discard changes" }));
  await screen.findByRole("heading", { name: "All tasks" });
  expect(screen.queryByLabelText("Title")).not.toBeInTheDocument();
});
it("retains an edit on stale revision and requires review before fresh reapply", async () => {
  const { user } = await start(); const title = await open(user);
  await user.clear(title); await user.type(title, "My draft");
  records[0] = { ...records[0], title: "Changed elsewhere", revision: 2 }; generation++;
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("REVISION_CONFLICT", "notCommitted"));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByRole("button", { name: "Review and reapply draft" });
  expect(title).toHaveValue("My draft");
  expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Review and reapply draft" }));
  await user.click(screen.getByRole("button", { name: "Use current revision for reviewed draft" }));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(m2Api.mutate).toHaveBeenCalledTimes(2));
  const second = vi.mocked(m2Api.mutate).mock.calls[1][0];
  expect(second.command === "update_task" && second.request.version.revision).toBe(2);
  expect(second.request.context.operationId).not.toBe(vi.mocked(m2Api.mutate).mock.calls[0][0].request.context.operationId);
});
it("requires composite completion consent, and checklist removal stays staged", async () => {
  records[0].subtasks = [{ id: crypto.randomUUID(), title: "First child", completed: false }];
  const { user } = await start();
  await user.click(screen.getByRole("button", { name: "Complete Already saved" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("Complete task and 1 remaining subtasks?");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(m2Api.mutate).not.toHaveBeenCalled();
  await open(user);
  await user.click(screen.getByRole("button", { name: "Remove checklist item" }));
  expect(records[0].subtasks).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await user.click(screen.getByRole("button", { name: "Discard changes" }));
  expect(m2Api.mutate).not.toHaveBeenCalled();
});
it("returns focus to the control that opened a confirmation rather than the capture field", async () => {
  records[0].subtasks = [{ id: crypto.randomUUID(), title: "First child", completed: false }];
  const { user } = await start();
  const complete = screen.getByRole("button", { name: "Complete Already saved" });
  await user.click(complete);
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(complete).toHaveFocus());
});
it("validates notes and date before sending an aggregate", async () => {
  const { user } = await start(); await open(user);
  fireEvent.change(screen.getByLabelText("Notes (plain text)"), { target: { value: "x".repeat(10001) } });
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByText("Use 10,000 characters or fewer in notes.");
  expect(m2Api.mutate).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Notes (plain text)"), { target: { value: "line\r\nnext" } });
  fireEvent.change(screen.getByLabelText("Deadline (YYYY-MM-DD, date only)"), { target: { value: "2026-02-30" } });
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByText("Enter a real calendar date in YYYY-MM-DD format.");
  expect(m2Api.mutate).not.toHaveBeenCalled();
});
it("loads complete pages without duplicating or mixing a changed generation", async () => {
  const second = { ...saved, id: crypto.randomUUID(), title: "Next page", captureOrder: 2 };
  vi.mocked(m2Api.browse).mockResolvedValueOnce({ ...browse(), page: { ...page(), total: 2, nextCursor: "cursor" } })
    .mockResolvedValueOnce({ ...browse(), page: { ...page([second]), total: 2 } });
  const { user } = await start();
  await user.click(screen.getByRole("button", { name: "Load 1 more (1 remaining)" }));
  await screen.findByText("Next page"); expect(screen.getAllByText(saved.title)).toHaveLength(1);
});

it.each(["Save changes", "Archive"])("pins %s to the editor epoch when a background read observes a replaced dataset", async action => {
  const { user } = await start(); await open(user);
  currentEpoch = "33333333-3333-4333-8333-333333333333"; generation++;
  await act(async () => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(screen.getByRole("button", { name: action })).toBeEnabled());
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("STALE_DATASET", "notCommitted"));
  await user.click(screen.getByRole("button", { name: action }));
  expect(m2Api.mutate).toHaveBeenCalledWith(expect.objectContaining({
    request: expect.objectContaining({ context: expect.objectContaining({ requestEpoch: epoch }) }),
  }));
  expect(records[0].revision).toBe(1);
});

it("does not silently rebase a dirty editor after capture and a taxonomy rename", async () => {
  projects = [group("22222222-2222-4222-8222-222222222222", "Original group")];
  records[0] = { ...records[0], projectId: projects[0].id };
  const { user, input } = await start(); await open(user);
  await user.type(screen.getByLabelText("Notes (plain text)"), "Keep this draft");
  projects = [{ ...projects[0], name: "Renamed elsewhere", revision: 2 }]; generation++;
  await user.type(input, "Independent capture{Enter}");
  await screen.findByRole("button", { name: "Review and reapply draft" });
  expect(screen.getByLabelText("Notes (plain text)")).toHaveValue("Keep this draft");
  const conflict = within(screen.getByRole("region", { name: "Review conflict" }));
  expect(conflict.getByText("Original group")).toBeInTheDocument();
  expect(conflict.getByText("Renamed elsewhere")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Review and reapply draft" }));
  await user.click(screen.getByRole("button", { name: "Use current revision for reviewed draft" }));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(m2Api.mutate).toHaveBeenLastCalledWith(expect.objectContaining({
    command: "update_task", request: expect.objectContaining({ catalogGeneration: 3 }),
  }));
});

it.each(["notCommitted", "unknown"] as const)("cancels queued navigation after a %s save failure even when a later retry succeeds", async outcome => {
  const { user } = await start(); await open(user);
  await user.type(screen.getByLabelText("Notes (plain text)"), "Navigation draft");
  await user.click(screen.getByRole("button", { name: /^All tasks/ }));
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("DISK_FULL", outcome));
  await user.click(screen.getByRole("button", { name: "Save and continue" }));
  await screen.findByRole("button", { name: "Retry same operation" });
  await user.click(screen.getByRole("button", { name: "Retry same operation" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Retry same operation" })).not.toBeInTheDocument());
  expect(screen.getByRole("heading", { name: "Inbox" })).toBeInTheDocument();
  expect(screen.getByLabelText("Notes (plain text)")).toHaveValue("Navigation draft");
});

it.each([false, true])("announces departure and restores keyboard focus after completion, next row=%s", async anotherRow => {
  if (anotherRow) records.push({ ...saved, id: "22222222-2222-4222-8222-222222222222", title: "Next task", captureOrder: 2 });
  vi.mocked(m2Api.browse).mockImplementation(async (query, detailId) =>
    browse(query.view === "inbox" ? records.filter(t => t.status !== "done") : records, detailId));
  const { user } = await start();
  screen.getByRole("button", { name: "Complete Already saved" }).focus();
  await user.keyboard(" ");
  await waitFor(() => expect(screen.queryByRole("button", { name: "Complete Already saved" })).not.toBeInTheDocument());
  expect(screen.getByRole("status")).toHaveTextContent(/Completed/);
  expect(anotherRow ? screen.getByRole("button", { name: "Next task" }) : screen.getByRole("heading", { name: "Inbox" })).toHaveFocus();
});

it.each(["reply", "receipt"])("settles a historical %s without requesting removed detail or claiming it is current", async route => {
  const { user } = await start(); await open(user);
  await user.type(screen.getByLabelText("Notes (plain text)"), "Committed before replacement");
  let acknowledgement!: Ack;
  vi.mocked(m2Api.mutate).mockImplementationOnce(async intent => {
    acknowledgement = ackFor(intent);
    if (route === "receipt") throw failure("TRANSPORT_ERROR", "unknown");
    currentEpoch = "33333333-3333-4333-8333-333333333333"; generation++;
    records = [];
    return acknowledgement;
  });
  vi.mocked(m2Api.browse).mockImplementation(async (_query, detailId) => {
    if (detailId) throw failure("TASK_NOT_FOUND", "notApplicable");
    return browse();
  });
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  if (route === "receipt") {
    await screen.findByRole("button", { name: "Check operation" });
    currentEpoch = "33333333-3333-4333-8333-333333333333"; generation++; records = [];
    vi.mocked(m2Api.operation).mockResolvedValue({ status: "committed", ack: acknowledgement, currentEpoch });
    await user.click(screen.getByRole("button", { name: "Check operation" }));
  }
  await waitFor(() => expect(screen.getByRole("button", { name: "Add to Inbox" })).toBeEnabled());
  expect(screen.getByRole("status")).toHaveTextContent(/later restore/i);
  expect(screen.queryByRole("button", { name: "Refresh saved change" })).not.toBeInTheDocument();
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
});

it("announces the canonical task state rather than replaying an old completion result", async () => {
  const { user } = await start();
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("TRANSPORT_ERROR", "unknown"));
  await user.click(screen.getByRole("button", { name: "Complete Already saved" }));
  await screen.findByRole("button", { name: "Check operation" });
  const intent = vi.mocked(m2Api.mutate).mock.calls[0][0];
  const acknowledgement: Ack = { ...ackFor(intent), committedGeneration: 2,
    effect: { kind: "task", taskId: saved.id, revision: 2, changed: true } };
  records[0] = { ...records[0], revision: 3, status: "todo" }; generation = 3;
  vi.mocked(m2Api.operation).mockResolvedValue({ status: "committed", ack: acknowledgement, currentEpoch });
  await user.click(screen.getByRole("button", { name: "Check operation" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/changed again.*Todo in Inbox/));
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
});

it("keeps an uncertain intent frozen when a receipt acknowledges a different task", async () => {
  const { user, input } = await start();
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("TRANSPORT_ERROR", "unknown"));
  await user.type(input, "Unconfirmed draft{Enter}");
  const intent = vi.mocked(m2Api.mutate).mock.calls[0][0];
  vi.mocked(m2Api.operation).mockResolvedValue({ status: "committed", currentEpoch,
    ack: { ...intent.request.context, resultEpoch: currentEpoch, committedGeneration: 2, replayed: false,
      effect: { kind: "task", taskId: saved.id, revision: 1, changed: true } } });
  await user.click(screen.getByRole("button", { name: "Check operation" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("The operation is still unconfirmed."));
  expect(input).toHaveValue("Unconfirmed draft");
  expect(input).toHaveAttribute("readonly");
  expect(m2Api.mutate).toHaveBeenCalledTimes(1);
});

it("displays row tags in native catalogue order rather than arbitrary ID order", async () => {
  const alpha = group("99999999-9999-4999-8999-999999999999", "Alpha");
  const beta = group("22222222-2222-4222-8222-222222222222", "Beta");
  tags = [alpha, beta]; records[0] = { ...saved, tagIds: [beta.id, alpha.id] };
  await start();
  const row = screen.getByRole("button", { name: saved.title }).closest("li")!;
  expect(row.textContent!.indexOf("Alpha")).toBeLessThan(row.textContent!.indexOf("Beta"));
});

it("keeps Trash detail read-only under the save keyboard shortcut", async () => {
  records[0] = { ...saved, trashedAt: now };
  const { user } = await start(); await open(user);
  await user.keyboard("{Control>}s{/Control}");
  expect(m2Api.mutate).not.toHaveBeenCalled();
});

it("still asks to reopen a Done parent when an incomplete checklist draft reselects Done", async () => {
  records[0] = { ...saved, status: "done", completedAt: now };
  const { user } = await start(); await open(user);
  await user.click(screen.getByRole("button", { name: "Add checklist item" }));
  await user.type(screen.getByLabelText("Checklist item 1 title"), "New child");
  await user.selectOptions(within(screen.getByRole("region", { name: "Task details" })).getByLabelText("Status"), "done");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("Reopen this task to change its checklist?");
  await user.click(screen.getByRole("button", { name: "Reopen and save" }));
  expect(m2Api.mutate).toHaveBeenCalledWith(expect.objectContaining({ command: "update_task",
    request: expect.objectContaining({ reopenForChecklist: true, completeRemainingSubtasks: false }) }));
});

it.each([false, true])("resets obsolete scopes after replace and supports a fresh stale-plan review, stale=%s", async staleFirst => {
  const id = "22222222-2222-4222-8222-222222222222";
  projects = [group(id, "Old project")];
  const counts = { ...countsM3, tasks: 0, projects: 0, tags: 0, archived: 0, trashed: 0 };
  const effect = { kind: "import" as const, added: 0, updated: 0, unchanged: 0, keptLocal: 0, removed: 1,
    groupChanges: { projects: { added: 0, updated: 0, removed: 1 }, tags: { added: 0, updated: 0, removed: 0 } } };
  vi.mocked(m2Api.choose).mockResolvedValue({ formatVersion: 2, status: "selected", token: id, digest: "a".repeat(64),
    fileName: "Empty backup", exportedAt: now, counts });
  vi.mocked(m2Api.preview).mockImplementation(async (_token, mode): Promise<ImportPreview> => ({
    ...previewM3,
    planId: crypto.randomUUID(), epoch: currentEpoch, generation, mode, applicable: true, conflicts: [],
    counts: effect, before: { ...counts, tasks: 1, projects: 1 }, after: counts,
    lifecycle: { archived: 0, trashed: 0, restored: 0, completed: 0 },
  }));
  const { user } = await start();
  await user.click(screen.getByRole("button", { name: /^Old project/ }));
  await user.selectOptions(screen.getByLabelText("Importance"), "high");
  const search = screen.getByLabelText("Search title or notes in this view");
  fireEvent.change(search, { target: { value: "Old scope" } }); fireEvent.submit(search.closest("form")!);
  await user.click(screen.getByRole("button", { name: "Backup & restore" }));
  await user.click(screen.getByRole("button", { name: "Choose backup" }));
  await screen.findByLabelText("Restore mode");
  await user.selectOptions(screen.getByLabelText("Restore mode"), "replace");
  await user.type(screen.getByLabelText("Type REPLACE to confirm this exact preview"), "REPLACE");
  if (staleFirst) {
    vi.mocked(m2Api.mutate).mockImplementationOnce(async () => { generation++; throw failure("STALE_IMPORT", "notCommitted"); });
    await user.click(screen.getByRole("button", { name: "Create recovery copy and replace" }));
    await screen.findByText("Your data changed. Review a fresh preview.");
    await user.click(screen.getByRole("button", { name: "Refresh preview" }));
    await waitFor(() => expect(screen.queryByText("Your data changed. Review a fresh preview.")).not.toBeInTheDocument());
    expect(screen.getByLabelText("Type REPLACE to confirm this exact preview")).toHaveValue("");
    await user.type(screen.getByLabelText("Type REPLACE to confirm this exact preview"), "REPLACE");
  }
  vi.mocked(m2Api.mutate).mockImplementationOnce(async intent => {
    currentEpoch = "33333333-3333-4333-8333-333333333333"; generation++; records = []; projects = [];
    return { ...intent.request.context, resultEpoch: currentEpoch, committedGeneration: generation, replayed: false,
      effect, recoveryCopyId: intent.request.context.operationId };
  });
  await user.click(screen.getByRole("button", { name: "Create recovery copy and replace" }));
  await screen.findByText(/Restore committed:.*1 removed/);
  expect(m2Api.browse).toHaveBeenLastCalledWith(expect.objectContaining({
    view: "inbox", projectId: null, search: "", importance: null, tagIds: [], cursor: null,
  }), null);
  expect(screen.queryByRole("button", { name: /^Old project/ })).not.toBeInTheDocument();
});

it("preserves an active capture draft during same-view search and filtering", async () => {
  const { user, input } = await start();
  await user.type(input, "Keep this capture draft");
  const search = screen.getByLabelText("Search title or notes in this view");
  fireEvent.change(search, { target: { value: "Already" } });
  fireEvent.submit(search.closest("form")!);
  await waitFor(() => expect(m2Api.browse).toHaveBeenLastCalledWith(expect.objectContaining({ search: "Already" }), null));
  await user.selectOptions(screen.getByLabelText("Importance"), "high");
  await waitFor(() => expect(m2Api.browse).toHaveBeenLastCalledWith(expect.objectContaining({ importance: "high" }), null));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(input).toHaveValue("Keep this capture draft");
});

it("keeps a removed project filter visibly clearable and clamps year-9999 Upcoming buckets", async () => {
  const projectId = "22222222-2222-4222-8222-222222222222";
  projects = [group(projectId, "Launch")];
  const { user } = await start();
  await openFilters(user);
  await user.selectOptions(screen.getByLabelText("Project filter"), projectId);
  expect(screen.getByText(/Project:/)).toHaveTextContent("Project: Launch");
  projects = []; generation++;
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(screen.getByLabelText("Project filter")).toHaveValue(projectId));
  expect(within(screen.getByLabelText("Project filter")).getByRole("option", { name: "Removed project - clear this filter" })).toBeInTheDocument();
  vi.mocked(m2Api.browse).mockResolvedValue({
    planning: planningFixture,
    page: { ...page([
      { ...saved, id: "00000000-0000-4000-8000-000000000021", title: "Today task", dueOn: "9999-12-28" },
      { ...saved, id: "00000000-0000-4000-8000-000000000022", title: "Year-end task", dueOn: "9999-12-31" },
    ]), localDate: "9999-12-28" },
    catalog: catalog(), detail: null,
  });
  await user.click(screen.getByRole("button", { name: /^Upcoming/ }));
  await screen.findByRole("heading", { name: "Due today" });
  expect(screen.getByRole("heading", { name: "Next 7 days" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Later" })).not.toBeInTheDocument();
  expect(screen.getByLabelText("Sort")).toHaveAccessibleDescription(/Upcoming groups deadlines/);
});

it("preserves raw invalid estimate text, guards dirty navigation, and marks active Data management nav", async () => {
  const { user } = await start(); await open(user);
  const estimate = screen.getByLabelText(/Estimate in whole minutes/);
  await user.type(estimate, "1.5");
  expect(estimate).toHaveValue("1.5");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByText(/whole-minute estimate from 1 to 1,440/i);
  expect(estimate).toHaveFocus();
  expect(m2Api.mutate).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Planning settings" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("Save your changes before leaving?");
  await user.click(screen.getByRole("button", { name: "Discard changes" }));
  await screen.findByRole("heading", { name: "Planning settings", level: 1 });
  expect(screen.getByRole("button", { name: "Planning settings" })).toHaveAttribute("aria-current", "page");
});

it("focuses the exact invalid checklist item and blocks reapply when a conflicting task moved to Trash", async () => {
  const { user } = await start(); await open(user);
  await user.click(screen.getByRole("button", { name: "Add checklist item" }));
  await user.type(screen.getByLabelText("Checklist item 1 title"), "Valid item");
  await user.click(screen.getByRole("button", { name: "Add checklist item" }));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  const secondInput = screen.getByLabelText("Checklist item 2 title");
  expect(secondInput).toHaveFocus();
  expect(secondInput).toHaveAttribute("aria-invalid", "true");
  await user.type(secondInput, "Now valid");
  records[0] = { ...records[0], title: "Trashed elsewhere", trashedAt: now, revision: 2 }; generation++;
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("REVISION_CONFLICT", "notCommitted"));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  const conflict = await screen.findByRole("region", { name: "Review conflict" });
  expect(within(conflict).getByText(/Changed fields:/)).toBeInTheDocument();
  expect(within(conflict).getByText(/now in Trash/i)).toBeInTheDocument();
  expect(within(conflict).getByRole("button", { name: "Review and reapply draft" })).toBeDisabled();
});

it("uses truthful import failure and uncertainty headings and clears pending retries on cancel", async () => {
  const id = "22222222-2222-4222-8222-222222222222";
  const counts = { ...countsM3, tasks: 0, projects: 0, tags: 0, archived: 0, trashed: 0 };
  const effect = { kind: "import" as const, added: 0, updated: 0, unchanged: 0, keptLocal: 0, removed: 0,
    groupChanges: { projects: { added: 0, updated: 0, removed: 0 }, tags: { added: 0, updated: 0, removed: 0 } } };
  vi.mocked(m2Api.choose).mockResolvedValue({ formatVersion: 2, status: "selected", token: id, digest: "a".repeat(64),
    fileName: "Empty backup", exportedAt: now, counts });
  vi.mocked(m2Api.preview).mockResolvedValue({ ...previewM3, planId: id, epoch: currentEpoch, generation, mode: "merge",
    applicable: true, conflicts: [], counts: effect, before: counts, after: counts,
    lifecycle: { archived: 0, trashed: 0, restored: 0, completed: 0 } });
  const { user } = await start();
  await user.click(screen.getByRole("button", { name: "Backup & restore" }));
  await user.click(screen.getByRole("button", { name: "Choose backup" }));
  await screen.findByRole("button", { name: "Create recovery copy and merge" });
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("DISK_FULL", "notCommitted"));
  await user.click(screen.getByRole("button", { name: "Create recovery copy and merge" }));
  await screen.findByRole("heading", { name: "The import did not commit. Your prior data is unchanged." });
  await user.click(screen.getByRole("button", { name: "Cancel import" }));
  expect(screen.queryByRole("button", { name: "Retry same operation" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Choose backup" }));
  await screen.findByRole("button", { name: "Create recovery copy and merge" });
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("TRANSPORT_ERROR", "unknown"));
  await user.click(screen.getByRole("button", { name: "Create recovery copy and merge" }));
  await screen.findByRole("heading", { name: "We couldn't confirm the restore." });
  vi.mocked(m2Api.operation).mockResolvedValueOnce({ status: "notFound", currentEpoch });
  await user.click(screen.getByRole("button", { name: "Check operation" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("The import did not commit. Your prior data is unchanged."));
});

it("clears a stale Undo banner after manual restore and announces Undo destination", async () => {
  vi.mocked(m2Api.mutate).mockImplementation(async intent => {
    generation++;
    if (intent.command === "set_task_lifecycle") {
      const index = records.findIndex(t => t.id === intent.request.version.id);
      records[index] = { ...records[index], trashedAt: intent.request.action === "trash" ? now : null, revision: records[index].revision + 1 };
    }
    return ackFor(intent);
  });
  const { user } = await start(); await open(user);
  await user.click(screen.getByRole("button", { name: "Delete to Trash" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete to Trash" }));
  await screen.findByRole("button", { name: "Undo delete" });
  await user.click(screen.getByRole("button", { name: "Restore task" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Undo delete" })).not.toBeInTheDocument());
  await user.click(screen.getByRole("button", { name: "Delete to Trash" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete to Trash" }));
  await user.click(await screen.findByRole("button", { name: "Undo delete" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/Todo in Inbox/));
});

it("lists the keyboard shortcuts in a dialog and returns focus to the button that opened it", async () => {
  const { user } = await start();
  const opener = screen.getByRole("button", { name: "Keyboard shortcuts" });
  await user.click(opener);
  const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
  for (const text of [/Ctrl\s*\+\s*N/, /Ctrl\s*\+\s*F/, /Ctrl\s*\+\s*S/, /Esc/]) expect(dialog).toHaveTextContent(text);
  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(opener).toHaveFocus();
});

it("links the capture hint to the field and counts characters only for the draft", async () => {
  const { input, user } = await start();
  expect(input).toHaveAccessibleDescription("Only saved changes persist. Capture never automatically adds work to a day plan.");
  await user.type(input, "Buy milk");
  expect(screen.getByText("8 / 240")).toBeInTheDocument();
});

it("opens and closes the narrow-window menu in memory, then focuses the menu button after navigating", async () => {
  const { user } = await start();
  const menu = screen.getByRole("button", { name: "Menu" });
  expect(menu).toHaveAttribute("aria-expanded", "false");
  await user.click(menu);
  expect(menu).toHaveAttribute("aria-expanded", "true");
  await user.click(screen.getByRole("button", { name: /^Upcoming/ }));
  await screen.findByRole("heading", { name: "Upcoming", level: 1 });
  expect(menu).toHaveAttribute("aria-expanded", "false");
  expect(menu).toHaveFocus();
});

it("closes the open narrow-window menu on Escape and when focus leaves it, so focus never lands behind the menu", async () => {
  const { input, user } = await start();
  const menu = screen.getByRole("button", { name: "Menu" });
  await user.click(menu);
  await user.tab();
  expect(screen.getByRole("button", { name: /^Today/ })).toHaveFocus();
  expect(menu).toHaveAttribute("aria-expanded", "true");
  await user.keyboard("{Escape}");
  expect(menu).toHaveAttribute("aria-expanded", "false");
  expect(menu).toHaveFocus();
  await user.click(menu);
  expect(menu).toHaveAttribute("aria-expanded", "true");
  await user.click(input);
  expect(menu).toHaveAttribute("aria-expanded", "false");
  expect(input).toHaveFocus();
});

it("fills the deadline from a shortcut, says what it means, and still accepts a typed date", async () => {
  const { user } = await start(); await open(user);
  const due = screen.getByLabelText("Deadline (YYYY-MM-DD, date only)");
  await user.click(screen.getByRole("button", { name: "Set deadline to tomorrow" }));
  expect(due).toHaveValue("2026-12-07");
  expect(screen.getByText("Due tomorrow")).toBeInTheDocument();
  await user.clear(due); await user.type(due, "2026-12-20");
  expect(screen.getByText("Due Dec 20")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Clear date" }));
  expect(due).toHaveValue("");
});

it("compares the saved version with the draft field by field when a save conflicts", async () => {
  const { user } = await start(); await open(user);
  await user.type(screen.getByLabelText("Notes (plain text)"), "My draft note");
  records[0] = { ...records[0], title: "Renamed elsewhere", importance: "high", revision: 2 }; generation++;
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("REVISION_CONFLICT", "notCommitted"));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  const conflict = within(await screen.findByRole("region", { name: "Review conflict" }));
  const table = within(conflict.getByRole("table", { name: "Current saved version compared with your draft" }));
  expect(table.getByRole("rowheader", { name: "Title" })).toBeInTheDocument();
  expect(table.getByRole("cell", { name: "Renamed elsewhere" })).toBeInTheDocument();
  expect(table.getByRole("cell", { name: "Already saved" })).toBeInTheDocument();
  expect(table.getByRole("rowheader", { name: "Importance" })).toBeInTheDocument();
  expect(table.getByRole("cell", { name: "My draft note" })).toBeInTheDocument();
  expect(conflict.getByText(/Changed fields:/)).toBeInTheDocument();
  expect(conflict.getByRole("button", { name: "Review and reapply draft" })).toBeEnabled();
});

it("keeps Capture, Group conflict, Task details, and Browse date validation errors inline without global crash banners", async () => {
  const { input, user } = await start();
  await user.click(screen.getByRole("button", { name: "Add to Inbox" }));
  const captureErr = document.getElementById("field-error")!;
  expect(captureErr).toHaveTextContent("Enter a task title.");
  expect(document.querySelector(".notice")).not.toBeInTheDocument();
  expect(screen.queryByText("Technical details")).not.toBeInTheDocument();
  await user.type(input, "A");
  expect(document.getElementById("field-error")).not.toBeInTheDocument();
  await user.clear(input);

  await user.click(screen.getByRole("button", { name: "Filters" }));
  await user.selectOptions(screen.getByLabelText("Planned date filter"), "on_date");
  const planned = screen.getByLabelText(/Planned on/);
  await user.clear(planned);
  await user.type(planned, "2026-02-30");
  expect(document.getElementById("planned-filter-error")).toHaveTextContent(/real date in YYYY-MM-DD/i);

  await open(user);
  const estimate = screen.getByLabelText(/Estimate in whole minutes/);
  await user.type(estimate, "90m");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  const editorErr = document.getElementById("editor-field-error")!;
  expect(editorErr).toBeInTheDocument();
  expect(estimate.nextElementSibling).toBe(editorErr);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Discard changes" }));

  await user.click(screen.getByRole("button", { name: "Manage groups" }));
  await user.click(screen.getByRole("button", { name: "Create tag" }));
  await user.type(screen.getByLabelText("New tag name"), "Finance");
  vi.mocked(m2Api.mutate).mockRejectedValueOnce(failure("NAME_CONFLICT", "notCommitted"));
  await user.click(screen.getByRole("button", { name: "Save tag" }));
  await waitFor(() => expect(document.getElementById("group-error")).toHaveTextContent(/Another tag already uses/));
  expect(document.querySelector(".notice")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Check operation" })).not.toBeInTheDocument();
});

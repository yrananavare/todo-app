import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { Groups } from "./Groups";
import type { Catalog } from "../lib/m2";

const catalog: Catalog = { epoch: "11111111-1111-4111-8111-111111111111", generation: 1,
  projects: [{ id: "22222222-2222-4222-8222-222222222222", name: "Existing", revision: 3,
    createdAt: "2026-12-06T12:00:00.000Z", updatedAt: "2026-12-06T12:00:00.000Z",
    affectedTasks: 5, openTasks: 2, completedTasks: 1, actionableTasks: 2, waitingTasks: 0 }], tags: [] };

it.each([["project", 80], ["tag", 40]] as const)("validates %s names by Unicode scalars and keeps invalid drafts", async (kind, limit) => {
  const onSave = vi.fn(), onDirty = vi.fn();
  render(<Groups catalog={catalog} frozen={false} onSave={onSave} onRemove={vi.fn()} onDirty={onDirty} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: `Create ${kind}` }));
  const input = screen.getByLabelText(`New ${kind} name`);
  expect(onDirty).toHaveBeenLastCalledWith(false);
  fireEvent.change(input, { target: { value: "😀".repeat(limit + 1) } });
  await user.click(screen.getByRole("button", { name: `Save ${kind}` }));
  expect(screen.getByRole("alert")).toHaveTextContent(`1-${limit}`);
  expect(onSave).not.toHaveBeenCalled(); expect(input).toHaveValue("😀".repeat(limit + 1)); expect(input).toHaveFocus();
  fireEvent.change(input, { target: { value: `\u2003${"😀".repeat(limit)}\u2003` } });
  await user.click(screen.getByRole("button", { name: `Save ${kind}` }));
  expect(onSave).toHaveBeenCalledWith(kind, expect.any(String), "😀".repeat(limit), null, catalog.epoch, expect.any(Function));
  expect(input).toBeInTheDocument();
  await act(async () => onSave.mock.calls[0][5]());
  expect(screen.queryByLabelText(`New ${kind} name`)).not.toBeInTheDocument();
});

it("retains rename identity/revision and treats canonical unchanged names as clean", async () => {
  const onSave = vi.fn(), onDirty = vi.fn();
  render(<Groups catalog={catalog} frozen={false} onSave={onSave} onRemove={vi.fn()} onDirty={onDirty} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Rename Existing" }));
  expect(onDirty).toHaveBeenLastCalledWith(false);
  const input = screen.getByLabelText("Rename project name");
  await user.clear(input); await user.type(input, "\u2003Existing\u2003");
  expect(onDirty).toHaveBeenLastCalledWith(false);
  await user.click(screen.getByRole("button", { name: "Save project" }));
  expect(onSave).toHaveBeenCalledWith("project", catalog.projects[0].id, "Existing", 3, catalog.epoch, expect.any(Function));
});

it("keeps the rename revision and epoch pinned when the catalogue is refreshed", async () => {
  const onSave = vi.fn(), onDirty = vi.fn(), onRemove = vi.fn();
  const props = { catalog, frozen: false, onSave, onDirty, onRemove };
  const view = render(<Groups {...props} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Rename Existing" }));
  await user.type(screen.getByLabelText("Rename project name"), " draft");
  view.rerender(<Groups {...props} catalog={{ ...catalog, epoch: "33333333-3333-4333-8333-333333333333", generation: 2 }} />);
  await user.click(screen.getByRole("button", { name: "Save project" }));
  expect(onSave).toHaveBeenCalledWith("project", catalog.projects[0].id, "Existing draft", 3, catalog.epoch, expect.any(Function));
});

import { useEffect, useRef } from "react";
import { editable, importances, statuses, statusLabel, type Catalog, type Detail, type EditableTask } from "../lib/m2";

type Props = {
  detail: Detail; draft: EditableTask; catalog: Catalog; frozen: boolean; dirty: boolean;
  validation: { field: string; message: string } | null;
  conflict: Detail | null; onChange: (draft: EditableTask) => void; onSave: () => void;
  onCancel: () => void; onLifecycle: (action: "archive" | "unarchive" | "trash" | "restore") => void;
  onReload: () => void; onReconcile: () => void;
};
export function TaskEditor(p: Props) {
  const title = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const addItem = useRef<HTMLButtonElement>(null);
  const checklistFocus = useRef<string | null>(null);
  const lastFocused = useRef<HTMLElement | null>(null);
  const wasFrozen = useRef(p.frozen);
  useEffect(() => { if (p.detail.task.trashedAt) back.current?.focus(); else title.current?.focus(); }, [p.detail.task.id, p.detail.task.trashedAt]);
  useEffect(() => {
    const id = checklistFocus.current;
    if (!id) return;
    if (id === "add") addItem.current?.focus(); else document.getElementById(`child-${id}`)?.focus();
    checklistFocus.current = null;
  }, [p.draft.subtasks]);
  useEffect(() => {
    if (p.validation) document.getElementById(p.validation.field)?.focus();
  }, [p.validation]);
  useEffect(() => {
    if (wasFrozen.current && !p.frozen && document.activeElement === document.body) {
      const previous = lastFocused.current;
      if (previous?.isConnected && !previous.matches(":disabled")) previous.focus();
      else if (p.detail.task.trashedAt) back.current?.focus();
      else title.current?.focus();
    }
    wasFrozen.current = p.frozen;
  }, [p.frozen]);
  const readOnly = p.frozen || p.detail.task.trashedAt !== null;
  const change = (patch: Partial<EditableTask>) => p.onChange({ ...p.draft, ...patch });
  const checklist = (index: number, patch: Partial<EditableTask["subtasks"][number]>) =>
    change({ subtasks: p.draft.subtasks.map((s, i) => i === index ? { ...s, ...patch } : s),
      ...(patch.completed === false && p.detail.task.status === "done" && p.draft.status === "done" ? { status: "todo" as const } : {}) });
  const move = (index: number, direction: number) => {
    const items = [...p.draft.subtasks];
    checklistFocus.current = items[index].id;
    [items[index], items[index + direction]] = [items[index + direction], items[index]];
    change({ subtasks: items });
  };
  const conflict = p.conflict;
  const changedGroups = conflict ? (["projects", "tags"] as const).flatMap(kind => {
    const ids = kind === "projects" ? [p.detail.task.projectId, p.draft.projectId].flatMap(id => id ? [id] : []) :
      [...p.detail.task.tagIds, ...p.draft.tagIds];
    return [...new Set(ids)].flatMap(id => {
      const before = p.detail.catalog[kind].find(g => g.id === id)?.name;
      const after = conflict.catalog[kind].find(g => g.id === id)?.name;
      return before === after ? [] : [{ kind, id, before, after }];
    });
  }) : [];
  const changedFields = conflict ? (() => {
    const saved = editable(conflict.task);
    const drafted = editable(p.draft);
    const list: string[] = [];
    if (saved.title !== drafted.title) list.push("Title");
    if (saved.notes !== drafted.notes) list.push("Notes");
    if (saved.status !== drafted.status) list.push(`Status (saved: ${statusLabel[saved.status]}, draft: ${statusLabel[drafted.status]})`);
    if (saved.importance !== drafted.importance) list.push(`Importance (saved: ${saved.importance}, draft: ${drafted.importance})`);
    if (saved.dueOn !== drafted.dueOn) list.push(`Deadline (saved: ${saved.dueOn ?? "none"}, draft: ${drafted.dueOn ?? "none"})`);
    if (saved.projectId !== drafted.projectId) list.push("Project");
    if (JSON.stringify(saved.tagIds) !== JSON.stringify(drafted.tagIds)) list.push("Tags");
    if (JSON.stringify(saved.subtasks) !== JSON.stringify(drafted.subtasks)) list.push("Checklist");
    if (conflict.task.archivedAt !== p.detail.task.archivedAt) list.push(conflict.task.archivedAt ? "Lifecycle: archived" : "Lifecycle: unarchived");
    if (conflict.task.trashedAt !== p.detail.task.trashedAt) list.push(conflict.task.trashedAt ? "Lifecycle: in Trash" : "Lifecycle: restored");
    return list;
  })() : [];
  const notesLength = Array.from(p.draft.notes.replace(/\r\n?/g, "\n")).length;
  return <section className="editor" aria-labelledby="editor-heading" aria-busy={p.frozen}
    onFocusCapture={e => { if (e.target instanceof HTMLElement) lastFocused.current = e.target; }}>
    <div className="list-heading"><h2 id="editor-heading">Task details</h2><button ref={back} disabled={p.frozen} onClick={p.onCancel}>Back to tasks</button></div>
    {p.detail.task.trashedAt && <p className="lifecycle-label">In Trash. Restore retains its prior status and archive state.</p>}
    {p.detail.task.archivedAt && <p className="lifecycle-label">Archived</p>}
    {p.conflict && <section className="notice warning" aria-label="Review conflict">
      <h3>This task changed since you opened it.</h3><p>Your draft is still here. Compare both versions before explicitly reapplying.</p>
      {p.conflict.task.trashedAt && <p>This task is now in Trash. Reload or restore it before saving edits.</p>}
      {changedFields.length > 0 && <p>Changed fields: {changedFields.join(", ")}.</p>}
      {p.conflict.generation !== p.detail.generation && <p>The dataset generation changed. Review the current group choices as well as the task.</p>}
      {changedGroups.length > 0 && <ul>{changedGroups.map(g => <li key={`${g.kind}-${g.id}`}>
        {g.kind === "projects" ? "Project" : "Tag"}: <bdi>{g.before ?? "Not in the original catalogue"}</bdi>
        {" to "}<bdi>{g.after ?? "Removed - choose again"}</bdi>
      </li>)}</ul>}
      <details open><summary>Current saved version</summary><pre>{JSON.stringify(p.conflict.task, null, 2)}</pre></details>
      <details><summary>Your draft</summary><pre>{JSON.stringify(p.draft, null, 2)}</pre></details>
      <button disabled={p.frozen} onClick={p.onReload}>Reload saved version</button>
      <button disabled={p.frozen || !!p.conflict.task.trashedAt} onClick={p.onReconcile}>Review and reapply draft</button>
    </section>}
    <form onSubmit={e => { e.preventDefault(); p.onSave(); }}>
      <fieldset disabled={readOnly}><legend className="sr-only">Editable task fields</legend>
        <label htmlFor="edit-title">Title</label>
        <input id="edit-title" ref={title} dir="auto" value={p.draft.title}
          aria-invalid={p.validation?.field === "edit-title"} aria-describedby={p.validation?.field === "edit-title" ? "editor-field-error" : undefined}
          onChange={e => change({ title: e.target.value })} />
        <label htmlFor="edit-notes">Notes (plain text)</label>
        <textarea id="edit-notes" dir="auto" rows={5} value={p.draft.notes}
          aria-invalid={p.validation?.field === "edit-notes"} aria-describedby={p.validation?.field === "edit-notes" ? "editor-field-error" : undefined}
          onChange={e => change({ notes: e.target.value })} />
        <p className={notesLength > 10000 ? "helper over" : "helper"}>{notesLength} / 10,000 characters. Tabs and newlines are preserved.</p>
        <div className="form-grid">
          <div><label htmlFor="edit-status">Status</label><select id="edit-status" value={p.draft.status}
            onChange={e => change({ status: e.target.value as EditableTask["status"] })}>
            {statuses.map(s => <option key={s} value={s}>{statusLabel[s]}</option>)}</select></div>
          <div><label htmlFor="edit-importance">Importance</label><select id="edit-importance" value={p.draft.importance}
            onChange={e => change({ importance: e.target.value as EditableTask["importance"] })}>
            {importances.map(s => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}</select></div>
        </div>
        <label htmlFor="edit-due">Deadline (YYYY-MM-DD, date only)</label>
        <div className="field-line"><input id="edit-due" type="text" inputMode="numeric" placeholder="YYYY-MM-DD"
          value={p.draft.dueOn ?? ""} aria-invalid={p.validation?.field === "edit-due"}
          aria-describedby={p.validation?.field === "edit-due" ? "editor-field-error" : undefined}
          onChange={e => change({ dueOn: e.target.value || null })} />
          <button type="button" onClick={() => change({ dueOn: null })}>Clear date</button></div>
        <label htmlFor="edit-project">Project</label><select id="edit-project" value={p.draft.projectId ?? ""}
          onChange={e => change({ projectId: e.target.value || null })}>
          <option value="">No project (Inbox when open)</option>
          {p.draft.projectId && !p.catalog.projects.some(g => g.id === p.draft.projectId) &&
            <option value={p.draft.projectId}>Removed project - choose again</option>}
          {p.catalog.projects.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
        <fieldset className="tag-options"><legend>Tags</legend>
          {p.catalog.tags.length === 0 && <p className="helper">Create tags in Manage groups.</p>}
          {p.catalog.tags.map(g => <label key={g.id}><input type="checkbox" checked={p.draft.tagIds.includes(g.id)}
            onChange={e => change({ tagIds: e.target.checked ? [...p.draft.tagIds, g.id] : p.draft.tagIds.filter(id => id !== g.id) })} /><bdi>{g.name}</bdi></label>)}
          {p.draft.tagIds.filter(id => !p.catalog.tags.some(g => g.id === id)).map(id =>
            <label key={id}><input type="checkbox" checked onChange={() => change({ tagIds: p.draft.tagIds.filter(v => v !== id) })} />Removed tag - clear this assignment</label>)}
        </fieldset>
        <fieldset id="checklist" tabIndex={-1}><legend>Checklist</legend>
          <ol className="checklist">{p.draft.subtasks.map((s, i) => <li key={s.id}>
            <label className="check-complete"><input type="checkbox" checked={s.completed}
              aria-label={`Complete checklist item ${i + 1}: ${s.title}`} onChange={e => checklist(i, { completed: e.target.checked })} />Done</label>
            <label className="sr-only" htmlFor={`child-${s.id}`}>Checklist item {i + 1} title</label>
            <input id={`child-${s.id}`} dir="auto" value={s.title}
              aria-invalid={p.validation?.field === `child-${s.id}`}
              aria-describedby={p.validation?.field === `child-${s.id}` ? "editor-field-error" : undefined}
              onChange={e => checklist(i, { title: e.target.value })} />
            <div className="actions"><button type="button" disabled={readOnly || i === 0} aria-label={`Move item ${i + 1} up`} onClick={() => move(i, -1)}>Move up</button>
              <button type="button" disabled={readOnly || i === p.draft.subtasks.length - 1} aria-label={`Move item ${i + 1} down`} onClick={() => move(i, 1)}>Move down</button>
              <button type="button" onClick={() => {
                checklistFocus.current = (p.draft.subtasks[i + 1] ?? p.draft.subtasks[i - 1])?.id ?? "add";
                change({ subtasks: p.draft.subtasks.filter(v => v.id !== s.id) });
              }}>Remove checklist item</button></div>
          </li>)}</ol>
          <button type="button" ref={addItem} onClick={() => {
            const id = crypto.randomUUID(); checklistFocus.current = id;
            change({ subtasks: [...p.draft.subtasks, { id, title: "", completed: false }],
              ...(p.detail.task.status === "done" && p.draft.status === "done" ? { status: "todo" as const } : {}) });
          }}>Add checklist item</button>
        </fieldset>
      </fieldset>
      {p.validation && <p id="editor-field-error" role="alert" className="field-error">{p.validation.message}</p>}
      {!p.detail.task.trashedAt && <div className="actions"><button className="primary" type="submit" disabled={p.frozen || !!p.conflict}>Save changes</button>
        <button type="button" disabled={p.frozen} onClick={p.onCancel}>Cancel</button></div>}
    </form>
    <div className="actions lifecycle-actions">
      {p.detail.task.trashedAt ? <button className="primary" disabled={p.frozen} onClick={() => p.onLifecycle("restore")}>Restore task</button> : <>
        <button disabled={p.frozen || p.dirty} aria-describedby={p.dirty ? "lifecycle-dirty-help" : undefined}
          onClick={() => p.onLifecycle(p.detail.task.archivedAt ? "unarchive" : "archive")}>{p.detail.task.archivedAt ? "Unarchive" : "Archive"}</button>
        <button className="danger" disabled={p.frozen || p.dirty} aria-describedby={p.dirty ? "lifecycle-dirty-help" : undefined}
          onClick={() => p.onLifecycle("trash")}>Delete to Trash</button>
      </>}
    </div>
    {p.dirty && <p id="lifecycle-dirty-help" className="helper">Save or cancel your edits before archiving or deleting.</p>}
    <details className="metadata"><summary>Saved metadata</summary><dl>
      <dt>Created</dt><dd><time dateTime={p.detail.task.createdAt}>{p.detail.task.createdAt}</time></dd>
      <dt>Updated</dt><dd>{p.detail.task.updatedAt}</dd><dt>Revision</dt><dd>{p.detail.task.revision}</dd>
      <dt>Task ID</dt><dd>{p.detail.task.id}</dd>
    </dl></details>
  </section>;
}

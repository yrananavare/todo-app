import { useEffect, useRef, useState } from "react";
import type { Catalog, Group } from "../lib/m2";
import { normalizeTitle, titleError } from "../lib/title";
import { Icon } from "./ui/Icon";

export function Groups({ catalog, frozen, inShell = false, serverError = null, onSave, onRemove, onDirty, onClearPending }: {
  catalog: Catalog; frozen: boolean; inShell?: boolean; serverError?: string | null;
  onSave: (kind: "project" | "tag", id: string, name: string, revision: number | null, epoch: string, done: () => void) => void;
  onRemove: (kind: "project" | "tag", group: Group, catalog: Catalog) => void; onDirty: (dirty: boolean) => void;
  onClearPending?: () => void;
}) {
  const [draft, setDraft] = useState<{ kind: "project" | "tag"; id: string; name: string; revision: number | null; epoch: string } | null>(null);
  const [validation, setValidation] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const shownError = validation || serverError || "";
  useEffect(() => { if (serverError) input.current?.focus(); }, [serverError]);
  const edit = (next: typeof draft) => {
    onClearPending?.();
    setDraft(next); setValidation("");
    const original = next && (next.kind === "project" ? catalog.projects : catalog.tags).find(g => g.id === next.id);
    onDirty(!!next && normalizeTitle(next.name) !== (original?.name ?? ""));
  };
  return <section className="groups-screen" aria-labelledby="groups-heading">
    <h2 id="groups-heading" className={inShell ? "sr-only" : undefined}>Manage groups</h2>
    {!inShell && <p className="helper">Removing a group removes assignments, never tasks. Counts include Completed, Archived, and Trash.</p>}
    <div className="groups-grid">
      {(["project", "tag"] as const).map(kind => {
        const list = kind === "project" ? catalog.projects : catalog.tags;
        return <section className="group-section card" key={kind}>
          <div className="list-heading">
            <h3 className="wb-pane-title"><Icon name={kind === "project" ? "project" : "tag"} />{kind === "project" ? "Projects" : "Tags"} <span className="section-count">{list.length}</span></h3>
            <button className="primary compact" disabled={frozen || !!draft} onClick={() => edit({ kind, id: crypto.randomUUID(), name: "", revision: null, epoch: catalog.epoch })}><Icon name="plus" />Create {kind}</button>
          </div>
          <ul className="group-list">{list.map(g =>
            <li key={g.id}>
              <div>
                <strong><bdi>{g.name}</bdi></strong>
                <p className="helper">{g.affectedTasks} assigned tasks · {g.openTasks} open · {g.completedTasks} completed</p>
              </div>
              <div className="actions">
                <button className="compact" disabled={frozen || !!draft} title={`Rename ${g.name}`} onClick={() => edit({ kind, id: g.id, name: g.name, revision: g.revision, epoch: catalog.epoch })}>Rename{" "}<span className="sr-only"><bdi>{g.name}</bdi></span></button>
                <button className="danger compact" disabled={frozen || !!draft} title={`Remove ${g.name}`} onClick={() => onRemove(kind, g, catalog)}>Remove{" "}<span className="sr-only"><bdi>{g.name}</bdi></span></button>
              </div>
            </li>)}</ul>
          {list.length === 0 && <p className="empty">No {kind === "project" ? "projects" : "tags"} yet.</p>}
          {draft?.kind === kind && <form className="group-form" onSubmit={e => {
            e.preventDefault(); const name = normalizeTitle(draft.name); const limit = kind === "project" ? 80 : 40;
            if (titleError(name) || Array.from(name).length > limit) {
              setValidation(`Enter a valid single-line ${kind} name of 1-${limit} characters.`); input.current?.focus(); return;
            }
            onSave(kind, draft.id, name, draft.revision, draft.epoch, () => edit(null));
          }}>
            <label htmlFor="group-name">{draft.revision === null ? "New" : "Rename"} {kind} name</label>
            <div className="field-line"><input autoFocus ref={input} id="group-name" dir="auto" value={draft.name} disabled={frozen}
              aria-invalid={!!shownError} aria-describedby={shownError ? "group-error" : undefined}
              onChange={e => edit({ ...draft, name: e.target.value })} />
              <button className="primary compact" disabled={frozen} type="submit">Save {kind}</button>
              <button className="compact" disabled={frozen} type="button" onClick={() => edit(null)}>Cancel</button></div>
            {shownError && <p id="group-error" role="alert" className="field-error"><Icon name="error" /><span>{shownError}</span></p>}
            <p className="helper">{Array.from(normalizeTitle(draft.name)).length} / {kind === "project" ? 80 : 40} characters · {kind === "project" ? "Project" : "Tag"} names must be unique.</p>
          </form>}
        </section>;
      })}
    </div>
  </section>;
}

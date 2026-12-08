import { useRef, useState } from "react";
import type { Catalog, Group } from "../lib/m2";
import { normalizeTitle, titleError } from "../lib/title";

export function Groups({ catalog, frozen, onSave, onRemove, onDirty, onClearPending }: {
  catalog: Catalog; frozen: boolean;
  onSave: (kind: "project" | "tag", id: string, name: string, revision: number | null, epoch: string, done: () => void) => void;
  onRemove: (kind: "project" | "tag", group: Group, catalog: Catalog) => void; onDirty: (dirty: boolean) => void;
  onClearPending?: () => void;
}) {
  const [draft, setDraft] = useState<{ kind: "project" | "tag"; id: string; name: string; revision: number | null; epoch: string } | null>(null);
  const [validation, setValidation] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const edit = (next: typeof draft) => {
    onClearPending?.();
    setDraft(next); setValidation("");
    const original = next && (next.kind === "project" ? catalog.projects : catalog.tags).find(g => g.id === next.id);
    onDirty(!!next && normalizeTitle(next.name) !== (original?.name ?? ""));
  };
  return <section className="groups-screen" aria-labelledby="groups-heading"><h2 id="groups-heading">Manage groups</h2>
    <p className="helper">Removing a group removes assignments, never tasks. Counts include Completed, Archived, and Trash.</p>
    {(["project", "tag"] as const).map(kind => <section className="group-section card" key={kind}>
      <div className="list-heading"><h3>{kind === "project" ? "Projects" : "Tags"}</h3>
        <button disabled={frozen || !!draft} onClick={() => edit({ kind, id: crypto.randomUUID(), name: "", revision: null, epoch: catalog.epoch })}>Create {kind}</button></div>
      <ul className="group-list">{(kind === "project" ? catalog.projects : catalog.tags).map(g =>
        <li key={g.id}><div><strong><bdi>{g.name}</bdi></strong><p className="helper">{g.affectedTasks} assigned tasks · {g.openTasks} open · {g.completedTasks} completed</p></div>
          <div className="actions"><button className="compact" disabled={frozen || !!draft} onClick={() => edit({ kind, id: g.id, name: g.name, revision: g.revision, epoch: catalog.epoch })}>Rename <bdi>{g.name}</bdi></button>
            <button className="danger compact" disabled={frozen || !!draft} onClick={() => onRemove(kind, g, catalog)}>Remove <bdi>{g.name}</bdi></button></div></li>)}</ul>
      {(kind === "project" ? catalog.projects : catalog.tags).length === 0 && <p className="empty">No {kind === "project" ? "projects" : "tags"} yet.</p>}
      {draft?.kind === kind && <form className="group-form" onSubmit={e => {
        e.preventDefault(); const name = normalizeTitle(draft.name); const limit = kind === "project" ? 80 : 40;
        if (titleError(name) || Array.from(name).length > limit) {
          setValidation(`Enter a valid single-line ${kind} name of 1-${limit} characters.`); input.current?.focus(); return;
        }
        onSave(kind, draft.id, name, draft.revision, draft.epoch, () => edit(null));
      }}>
        <label htmlFor="group-name">{draft.revision === null ? "New" : "Rename"} {kind} name</label>
        <div className="field-line"><input autoFocus ref={input} id="group-name" dir="auto" value={draft.name} disabled={frozen}
          aria-invalid={!!validation} aria-describedby={validation ? "group-error" : undefined}
          onChange={e => edit({ ...draft, name: e.target.value })} />
          <button className="primary" disabled={frozen} type="submit">Save {kind}</button>
          <button disabled={frozen} type="button" onClick={() => edit(null)}>Cancel</button></div>
        <p className="helper">{Array.from(normalizeTitle(draft.name)).length} / {kind === "project" ? 80 : 40} characters. Names are unique under Unicode normalization and case folding.</p>
        {validation && <p id="group-error" role="alert" className="field-error">{validation}</p>}
      </form>}
    </section>)}
  </section>;
}

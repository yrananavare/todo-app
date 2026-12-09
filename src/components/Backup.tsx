import { useEffect, useRef, useState } from "react";
import { m2Api, type Ack, type ImportPreview, type Mutation, type Recovery, type Resolution, type Selection, type TaskDetail } from "../lib/m2";
import { messages, safeError, type AppError } from "../lib/tasks";
import { capacityText, type Plan, type PlanVector } from "../lib/m3";
import { PlanDifferences, PlanList } from "./PlanView";
import { Icon } from "./ui/Icon";
import { Select } from "./ui/Select";

type Props = {
  frozen: boolean; generation: number; inShell?: boolean;
  onMutation: (intent: Mutation, done: (ack: Ack) => void) => void;
  onBusy: (busy: boolean) => void; onDirty: (dirty: boolean) => void;
  onClearPending?: () => void;
};
const isTaskRecord = (v: unknown): v is TaskDetail =>
  typeof v === "object" && v !== null && "title" in v && "createdAt" in v && "subtasks" in v;
const taskConflictDiffs = (local: unknown, incoming: unknown): string[] => {
  if (!isTaskRecord(local) || !isTaskRecord(incoming)) return [];
  const diffs: string[] = [];
  if (local.title !== incoming.title) diffs.push("Title differs");
  if (local.notes !== incoming.notes) diffs.push("Notes differ");
  if (local.status !== incoming.status) diffs.push(`Status: ${local.status} vs ${incoming.status}`);
  if (local.importance !== incoming.importance) diffs.push(`Importance: ${local.importance} vs ${incoming.importance}`);
  if (local.dueOn !== incoming.dueOn) diffs.push(`Deadline: ${local.dueOn ?? "none"} vs ${incoming.dueOn ?? "none"}`);
  if (local.workMode !== incoming.workMode) diffs.push(`Work mode: ${local.workMode} vs ${incoming.workMode}`);
  if (local.waitingReason !== incoming.waitingReason) diffs.push("Blocking reason differs");
  if (local.followUpOn !== incoming.followUpOn) diffs.push("Follow-up differs");
  if (local.estimateMinutes !== incoming.estimateMinutes) diffs.push("Estimate differs");
  if (local.lastProgressAt !== incoming.lastProgressAt) diffs.push("Last meaningful progress differs");
  if (local.lastReviewedAt !== incoming.lastReviewedAt) diffs.push("Last reviewed time differs");
  if (local.projectId !== incoming.projectId) diffs.push("Project assignment differs");
  if (JSON.stringify([...local.tagIds].sort()) !== JSON.stringify([...incoming.tagIds].sort())) diffs.push("Tag assignments differ");
  if (JSON.stringify(local.subtasks) !== JSON.stringify(incoming.subtasks)) diffs.push("Checklist differs");
  if (local.createdAt !== incoming.createdAt) diffs.push(`Created time: ${local.createdAt} vs ${incoming.createdAt}`);
  if (local.archivedAt !== incoming.archivedAt) diffs.push(`Archived: ${local.archivedAt ? "yes" : "no"} vs ${incoming.archivedAt ? "yes" : "no"}`);
  if (local.trashedAt !== incoming.trashedAt) diffs.push(`Trash: ${local.trashedAt ? "in Trash" : "not in Trash"} vs ${incoming.trashedAt ? "in Trash" : "not in Trash"}`);
  return diffs;
};
export function Backup(p: Props) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [conflicts, setConflicts] = useState<ImportPreview["conflicts"]>([]);
  const [mode, setMode] = useState<"merge" | "replace">("merge");
  const [resolutions, setResolutions] = useState<Resolution[]>([]);
  const [confirmation, setConfirmation] = useState("");
  const [copies, setCopies] = useState<Recovery[] | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<AppError | null>(null);
  const [copiedError, setCopiedError] = useState(false);
  const [working, setWorking] = useState(false);
  const active = useRef(true);
  const sequence = useRef(0);
  const gate = useRef(false);
  const chosen = useRef<Selection | null>(null);
  const select = (value: Selection | null) => { chosen.current = value; setSelection(value); p.onDirty(!!value); };
  const run = async (action: () => Promise<void>) => {
    if (gate.current || p.frozen) return;
    gate.current = true; setWorking(true); p.onBusy(true); setError(null); setStatus("");
    try { await action(); }
    catch (value: unknown) { if (active.current) setError(safeError(value, false)); }
    finally { gate.current = false; if (active.current) { setWorking(false); p.onBusy(false); } }
  };
  useEffect(() => {
    active.current = true;
    void m2Api.recoveries().then(v => { if (active.current) setCopies(v); }).catch((e: unknown) => { if (active.current) setError(safeError(e, false)); });
    return () => {
      active.current = false; sequence.current++;
      if (chosen.current) void m2Api.cancel(chosen.current.token).catch((e: unknown) => {
        // Log only the allowlisted code; restart always invalidates tokens.
        console.error("Cue import token revocation failed", safeError(e, false).code);
      });
    };
  }, []);
  const compute = async (s: Selection, nextMode: "merge" | "replace", choices: Resolution[]) => {
    const token = ++sequence.current;
    setPreview(null); setConfirmation("");
    const next = await m2Api.preview(s.token, nextMode, choices);
    if (active.current && token === sequence.current) { setPreview(next); setConflicts(next.conflicts); }
  };
  const choose = (copyId?: string) => void run(async () => {
    p.onClearPending?.();
    if (chosen.current) await m2Api.cancel(chosen.current.token);
    select(null); setPreview(null); setConflicts([]); setResolutions([]); setConfirmation(""); setMode("merge");
    const next = copyId ? await m2Api.chooseRecovery(copyId) : await m2Api.choose();
    if (!active.current) return;
    if (next.status === "cancelled") { setStatus("No backup selected. Nothing was imported."); return; }
    select(next); await compute(next, "merge", []);
  });
  const resolve = (resolution: Resolution) => {
    if (!selection) return;
    p.onClearPending?.();
    const rank = (kind: Resolution["kind"]) => kind === "project" || kind === "tag" ? 0 : kind === "task" ? 1 : kind === "plan" || kind === "settings" ? 2 : 3;
    const choices = [...resolutions.filter(v => rank(v.kind) <= rank(resolution.kind) &&
      (v.kind !== resolution.kind || v.id !== resolution.id)), resolution];
    setResolutions(choices);
    void run(() => compute(selection, mode, choices));
  };
  const reviewAgain = () => {
    if (!selection) return;
    p.onClearPending?.();
    setResolutions([]);
    void run(() => compute(selection, mode, []));
  };
  const cancel = () => void run(async () => {
    p.onClearPending?.();
    if (chosen.current) await m2Api.cancel(chosen.current.token);
    select(null); setPreview(null); setConflicts([]); setResolutions([]); setConfirmation(""); setStatus("Import cancelled. Nothing was changed.");
  });
  const apply = () => {
    if (!preview || !preview.applicable || working || p.frozen || gate.current ||
      preview.generation !== p.generation || (mode === "replace" && confirmation !== "REPLACE")) return;
    p.onMutation({ command: "apply_import", request: {
      context: { operationId: crypto.randomUUID(), requestEpoch: preview.epoch },
      planId: preview.planId, expectedGeneration: preview.generation,
      confirmation: mode === "replace" ? confirmation : null,
    } }, ack => {
      select(null); setPreview(null); setConflicts([]); setConfirmation("");
      if (ack.effect.kind === "import") setStatus(`Restore committed: ${ack.effect.added} added, ${ack.effect.updated} updated, ${ack.effect.unchanged} unchanged, ${ack.effect.keptLocal} kept local, ${ack.effect.removed} removed. Recovery copy: ${ack.recoveryCopyId}.`);
      void m2Api.recoveries().then(v => { if (active.current) setCopies(v); })
        .catch((e: unknown) => { if (active.current) setError(safeError(e, false)); });
    });
  };
  const disabled = p.frozen || working;
  const stale = !!preview && preview.generation !== p.generation;
  const groupConflicts = conflicts.filter(c => c.kind === "project" || c.kind === "tag");
  const taskConflicts = conflicts.filter(c => c.kind === "task");
  const visibleConflicts = groupConflicts.length ? groupConflicts : taskConflicts.length ? taskConflicts : conflicts;
  return <section className="backup" aria-labelledby="backup-heading" aria-busy={working}>
    <h2 id="backup-heading" className={p.inShell ? "sr-only" : undefined}>Backup &amp; restore</h2>
    {working && <p role="status" className="backup-working">Preparing and validating the selected backup...</p>}
    {status && <p role="status" className="backup-result">{status}</p>}
    {error && <div role="alert" className="notice calm-notice">
      <div className="calm-notice-head">
        <span className="calm-notice-icon" aria-hidden="true"><Icon name="error" /></span>
        <div className="calm-notice-copy">
          <h3>{messages[error.code]}</h3>
          <p>Nothing was imported and your current tasks weren't changed.</p>
        </div>
      </div>
      {(error.field || !!error.additionalIssues) && <p className="calm-notice-facts">
        Found <strong>{1 + (error.additionalIssues ?? 0)}</strong> {error.additionalIssues ? "validation issues" : "validation issue"} in this file.
      </p>}
      <div className="calm-notice-foot">
        <div className="calm-notice-btns">
          <button type="button" className="primary compact" disabled={disabled} onClick={() => choose()}>Choose another backup</button>
          <button type="button" className="compact subtle" disabled={disabled} onClick={() => { setError(null); setCopiedError(false); }}>Dismiss</button>
        </div>
        <details className="support-details">
          <summary>Support details</summary>
          <div className="support-details-body">
            <div>
              <p>Code: {error.code} · Diagnostic ID: {error.diagnosticId}</p>
              {error.field && <p>Field: {error.field}</p>}
              {error.jsonPointer !== undefined && <p>JSON path: {error.jsonPointer || "(document)"}</p>}
              {!!error.additionalIssues && <p>{error.additionalIssues} additional validation issues.</p>}
            </div>
            <button type="button" className="compact subtle" onClick={() => {
              const lines = [`Code: ${error.code}`, `Diagnostic ID: ${error.diagnosticId}`,
                error.field ? `Field: ${error.field}` : null,
                error.jsonPointer !== undefined ? `JSON path: ${error.jsonPointer || "(document)"}` : null,
                error.additionalIssues ? `Additional issues: ${error.additionalIssues}` : null].filter(Boolean).join("\n");
              void navigator.clipboard?.writeText(lines).then(() => { setCopiedError(true); window.setTimeout(() => setCopiedError(false), 2000); }).catch(() => {});
            }}><Icon name={copiedError ? "check" : "copy"} />{copiedError ? "Copied" : "Copy"}</button>
          </div>
        </details>
      </div>
    </div>}
    <div className="backup-grid">
      <section className="card backup-portable" aria-label="Portable backup">
        <div className="list-heading">
          <h3 className="wb-pane-title"><Icon name="backup" />Portable backup</h3>
        </div>
        <p className="helper">Backup v2 contains the entire collection, including Completed, Archived, Trash, unused groups, all day plans/reservations, Waiting/Someday metadata and planning settings. Local review checkpoints are not a portable journal. Backups are plaintext, not encrypted.</p>
        <p className="helper">Supported JSON size: 25 MiB. Larger collections require Cue's documented offline data-folder backup. Recovery copies are never automatically deleted.</p>
        <div className="actions"><button className="primary" disabled={disabled || !!selection} onClick={() => void run(async () => {
          const result = await m2Api.export();
          setStatus(result.status === "cancelled" ? "Export cancelled. No backup was saved." :
            `Backup saved: ${result.counts.tasks} tasks, ${result.counts.projects} projects, ${result.counts.tags} tags. ${result.path} · ${result.exportedAt} · SHA-256 ${result.digest}`);
        })}>Export all data</button>
          <button disabled={disabled} onClick={() => choose()}>Choose backup</button></div>
      </section>
      <section className="card recovery-copies">
        <div className="list-heading">
          <h3 className="wb-pane-title"><Icon name="clock" />Recovery copies{copies ? <>{" "}<span className="section-count">{copies.length}</span></> : null}</h3>
          <button className="compact subtle" disabled={disabled} onClick={() => void run(async () => setCopies(await m2Api.recoveries()))}><Icon name="refresh" />Refresh recovery copies</button>
        </div>
        {copies === null ? <p className="helper">Recovery copies have not been loaded. Refresh recovery copies to retry.</p> : copies.length === 0 && <p className="empty">No recovery copies yet.</p>}
        <ul className="group-list">{copies?.map(c => <li key={c.id}><div>
          <strong>{c.reason === "migration" ? "Pre-migration SQLite copy" : "Pre-import JSON copy"}</strong><p>{c.timestamp} · {c.counts.tasks} tasks</p>
          <p>{c.formatVersion ? `Portable format v${c.formatVersion}` : "SQLite snapshot"}{c.schemaVersion && ` · source schema v${c.schemaVersion}`}</p>
          <p>{c.reason === "migration" ? "Preserved before schema migration" : c.outcome === "committed" ? "Import committed" : c.outcome === "notApplied" ? "Import not applied" : "Operation outcome unknown"}</p>
          <p className="helper">{c.path}</p><details><summary>Recovery identity</summary>
            {c.reason === "import" && <p>Operation {c.operationId} · generation {c.sourceGeneration}</p>}
            <p>SHA-256 {c.digest}</p></details>
          {c.reason === "migration" && <p className="helper">Preview converts the verified SQLite snapshot into a size-limited JSON import. The original remains unchanged.</p>}</div>
          <button className="compact" disabled={disabled} onClick={() => choose(c.id)}>Preview this recovery copy</button>
        </li>)}</ul>
      </section>
    </div>
    {selection && <section className="import-preview" aria-label="Import preview">
      <h3><bdi>{selection.fileName}</bdi></h3><p>Backup format v{selection.formatVersion} · exported {selection.exportedAt}</p>
      <p>{selection.counts.tasks} tasks · {selection.counts.projects} projects · {selection.counts.tags} tags · {selection.counts.archived} archived · {selection.counts.trashed} in Trash</p>
      <p>{selection.counts.plans} plans · {selection.counts.reservations} reservations · {selection.counts.unknownEstimates} unestimated reservations</p>
      {preview?.compatibility && <p className="notice warning">{preview.compatibility}</p>}
      <label htmlFor="import-mode">Restore mode</label><Select id="import-mode" value={mode} disabled={disabled}
        onChange={e => {
          p.onClearPending?.();
          const next = e.target.value as "merge" | "replace"; setMode(next); setResolutions([]);
          void run(() => compute(selection, next, []));
        }}><option value="merge">Merge - keep absent local records</option><option value="replace">Replace all - adopt the entire backup</option></Select>
      <div className="actions"><button disabled={disabled} onClick={cancel}>Cancel import</button>
        {preview && <button disabled={disabled} onClick={reviewAgain}>Refresh preview</button>}
        {!preview && !working && <button disabled={disabled} onClick={() => void run(() => compute(selection, mode, resolutions))}>Retry preview</button>}</div>
      {stale && <div className="notice warning"><p>Your data changed. Review a fresh preview.</p></div>}
      {mode === "merge" && conflicts.length > 0 && <>
        {!preview && !working && <p className="helper">The last conflict comparison is retained. Adjust your choices or retry preview before applying.</p>}
        {groupConflicts.length > 0 && <p className="helper">Resolve project and tag mappings first. Task comparisons use those reviewed assignments.</p>}
        {groupConflicts.length === 0 && conflicts.some(c => c.kind === "task") && <button disabled={disabled}
          onClick={() => {
            p.onClearPending?.();
            const remainingTasks = conflicts.filter(c => c.kind === "task");
            const choices: Resolution[] = [
              ...resolutions.filter(r => r.kind !== "task" || !remainingTasks.some(c => c.id === r.id)),
              ...remainingTasks.map(c => ({ kind: "task" as const, id: c.id, choice: "local" as const })),
            ];
            setResolutions(choices); void run(() => compute(selection, mode, choices));
          }}>Keep all local task conflicts</button>}
        {visibleConflicts.map(c => {
          if (c.planning) return <fieldset className="conflict" key={`${c.kind}-${c.id}`} disabled={disabled}>
            <legend>{c.kind}: <bdi>{c.name}</bdi></legend><p>{c.reason}</p>
            <details open><summary>Compare planning consequences</summary>
              {c.planning.kind === "plan" && <><h4>Local plan</h4><PlanList plan={c.planning.local} titles={c.planning.titles} />
                <h4>Backup plan</h4><PlanList plan={c.planning.incoming} titles={c.planning.titles} />
                <PlanDifferences from={c.planning.local} to={c.planning.incoming} titles={c.planning.titles} label="Using the backup plan would change the local plan by" /></>}
              {c.planning.kind === "settings" && <><p>Local: focus target {c.planning.local.focusTarget}, WIP {c.planning.local.wipLimit ?? "warning off"}, stale after {c.planning.local.staleAfterDays} days.</p>
                <p>Backup: focus target {c.planning.incoming.focusTarget}, WIP {c.planning.incoming.wipLimit ?? "warning off"}, stale after {c.planning.incoming.staleAfterDays} days.</p></>}
              {c.planning.kind === "assignment" && <p>{c.planning.dates.length > 0 ? `Reserved on ${c.planning.dates.join(" and ")}.` : "No reservation."} Work mode {c.planning.workMode}{c.planning.started ? ", started" : ""}.</p>}
            </details>
            {c.planning.kind === "plan" && <><p>Local: {capacityText(c.planning.localCapacity)}</p><p>Backup: {capacityText(c.planning.incomingCapacity)}</p></>}
            {(c.kind === "plan" || c.kind === "settings") && <>
              <button onClick={() => { if (c.kind === "plan" || c.kind === "settings") resolve({ kind: c.kind, id: c.id, choice: "local" }); }}>Keep local {c.kind}</button>
              <button onClick={() => { if (c.kind === "plan" || c.kind === "settings") resolve({ kind: c.kind, id: c.id, choice: "backup" }); }}>Use backup {c.kind}</button></>}
            {c.planning.kind === "plan" && <PlanConflictEditor local={c.planning.local} incoming={c.planning.incoming} titles={c.planning.titles} disabled={disabled}
              onResolve={plan => resolve({ kind: "plan", id: c.id, choice: "edit", plan })} />}
            {c.planning.kind === "assignment" && <><p>{c.planning.dates.length > 0 ? "A task can have only one planned date. Choosing a date removes the losing reservations explicitly." : "This work mode conflicts with the selected task status."}</p>
              {c.planning.dates.map(date => <button key={date} onClick={() => resolve({ kind: "assignment", id: c.id, choice: "assignment", date, activate: c.planning?.kind === "assignment" && c.planning.workMode === "someday" })}>
                {c.planning?.kind === "assignment" && c.planning.workMode === "someday" ? "Activate and keep reservation on " : "Keep on "}{date}
              </button>)}
              {!(c.planning.workMode === "someday" && c.planning.started) && <button onClick={() => resolve({ kind: "assignment", id: c.id, choice: "assignment", date: null, activate: false })}>Unplan; keep current work mode</button>}
              {c.planning.workMode === "someday" && c.planning.started && <button onClick={() => resolve({ kind: "assignment", id: c.id, choice: "assignment", date: null, activate: true })}>
                {c.planning.dates.length > 0 ? "Explicitly activate started work and unplan" : "Explicitly activate started work"}
              </button>}
              {resolutions.some(r => r.kind === "task" && r.id === c.id) && <button onClick={() => {
                if (!selection) return;
                p.onClearPending?.();
                const choices = resolutions.filter(r => r.kind !== "assignment" && r.kind !== "plan" && r.kind !== "settings" && !(r.kind === "task" && r.id === c.id));
                setResolutions(choices); void run(() => compute(selection, mode, choices));
              }}>Return to task choice</button>}
              <p>To keep Someday with an incompatible started status, return to task choices and keep the local task.</p>
            </>}
          </fieldset>;
          if (c.kind !== "task" && c.kind !== "project" && c.kind !== "tag") return null;
          const reasonKind = c.reasonKind ?? c.reason;
          const isSameIdGroup = c.kind !== "task" && (reasonKind === "identity_name" || reasonKind === "identity_name_collision" || c.localId === c.id);
          const canKeepLocal = c.kind === "task" || isSameIdGroup;
          const canUseBackup = c.kind === "task" || (isSameIdGroup && reasonKind !== "identity_name_collision");
          const canReuse = c.kind !== "task" && !!c.localId && !isSameIdGroup;
          const diffs = c.kind === "task" ? taskConflictDiffs(c.local, c.incoming) : [];
          return <fieldset className="conflict" key={`${c.kind}-${c.id}`} disabled={disabled}>
          <legend>{c.kind}: <bdi>{c.name}</bdi></legend><p>{c.reason}</p>
          {diffs.length > 0 && <ul>{diffs.map(d => <li key={d}>{d}</li>)}</ul>}
          {c.kind === "task" && isTaskRecord(c.incoming) && c.incoming.workMode === "someday" && c.incoming.status === "in_progress" &&
            <p className="warning-text">Choosing Use backup applies the v1 In progress status onto a local Someday task; you will be asked to explicitly activate it or keep the local task.</p>}
          <details><summary>Compare local and backup</summary><h4>Local</h4><pre>{JSON.stringify(c.local, null, 2)}</pre>
            <h4>Backup</h4><pre>{JSON.stringify(c.incoming, null, 2)}</pre></details>
          {canKeepLocal && <label><input type="radio" name={`${c.kind}-${c.id}`} checked={resolutions.some(r => r.kind === c.kind && r.id === c.id && r.choice === "local")}
            onChange={() => { if (c.kind === "task" || c.kind === "project" || c.kind === "tag") resolve({ kind: c.kind, id: c.id, choice: "local" }); }} />Keep local</label>}
          {canUseBackup && <label><input type="radio" name={`${c.kind}-${c.id}`} checked={resolutions.some(r => r.kind === c.kind && r.id === c.id && r.choice === "backup")}
            onChange={() => { if (c.kind === "task" || c.kind === "project" || c.kind === "tag") resolve({ kind: c.kind, id: c.id, choice: "backup" }); }} />Use backup</label>}
          {canReuse && <button onClick={() => {
            if ((c.kind === "project" || c.kind === "tag") && c.localId) resolve({ kind: c.kind, id: c.id, choice: "reuse", targetId: c.localId });
          }}>Explicitly reuse local group</button>}
          {(c.kind === "project" || c.kind === "tag") && <form onSubmit={e => {
            e.preventDefault(); const form = new FormData(e.currentTarget); const name = form.get("name");
            if ((c.kind === "project" || c.kind === "tag") && typeof name === "string") resolve({ kind: c.kind, id: c.id, choice: "rename", name });
          }}><label htmlFor={`rename-${c.kind}-${c.id}`}>Rename incoming group</label><div className="field-line">
            <input id={`rename-${c.kind}-${c.id}`} name="name" required dir="auto" /><button type="submit">Use explicit new name</button></div></form>}
        </fieldset>;
        })}
      </>}
      {preview && <>
        <p className="preview-counts">{preview.counts.added} additions · {preview.counts.updated} updates · {preview.counts.unchanged} semantic equals · {preview.counts.keptLocal} kept local conflicts · {preview.counts.removed} removals</p>
        <p>Projects: {preview.counts.groupChanges.projects.added} added, {preview.counts.groupChanges.projects.updated} changed, {preview.counts.groupChanges.projects.removed} removed. Tags: {preview.counts.groupChanges.tags.added} added, {preview.counts.groupChanges.tags.updated} changed, {preview.counts.groupChanges.tags.removed} removed.</p>
        <p>Lifecycle effects: {preview.lifecycle.archived} archived, {preview.lifecycle.trashed} moved to Trash, {preview.lifecycle.restored} restored, {preview.lifecycle.completed} completed.</p>
        <p>Plans: {preview.planning.plans.added} added, {preview.planning.plans.updated} updated, {preview.planning.plans.unchanged} unchanged, {preview.planning.plans.keptLocal} kept local.</p>
        <p>Assignments: {preview.planning.assignments.added} added, {preview.planning.assignments.moved} moved, {preview.planning.assignments.removed} removed, {preview.planning.assignments.focusChanged} focus changes.</p>
        <p>Settings {preview.planning.settingsChanged ? "will change" : "unchanged"}. Reservations {preview.planning.beforeReservations} → {preview.planning.afterReservations}; unknown effort {preview.planning.beforeUnknown} → {preview.planning.afterUnknown}.</p>
        {preview.planning.capacities.length > 0 && <details open><summary>Affected full-day capacities</summary><ul>{preview.planning.capacities.map(c => <li key={c.date}>
          <strong>{c.date}</strong><p>Before: {c.before ? capacityText(c.before) : "No saved plan"}</p><p>After: {c.after ? capacityText(c.after) : "No plan"}</p>
          <p>Unavailable reservations: {c.before?.unavailableCount ?? 0} → {c.after?.unavailableCount ?? 0}</p>
        </li>)}</ul></details>}
        {mode === "replace" && <div className="notice warning">
          <h3>Replace {preview.before.tasks} current tasks with {preview.after.tasks} backup tasks.</h3>
          <p>{preview.counts.removed} current task IDs are absent from the backup. Archived and Trash are included. Projects and tags are also replaced.</p>
          {preview.after.tasks === 0 && <p>This backup contains no tasks. Your task collection will become empty.</p>}
          <label htmlFor="replace-confirmation">Type REPLACE to confirm this exact preview</label>
          <input id="replace-confirmation" value={confirmation} disabled={disabled || stale} autoComplete="off"
            onChange={e => setConfirmation(e.target.value)} />
        </div>}
        {!preview.applicable && <p className="helper">Resolve all task, group, plan, assignment and settings conflicts before Apply. No backup choice is preselected.</p>}
        <div className="actions">
          <button className={mode === "replace" ? "danger" : "primary"} disabled={disabled || stale || !preview.applicable || (mode === "replace" && confirmation !== "REPLACE")}
            onClick={apply}>Create recovery copy and {mode === "replace" ? "replace" : "merge"}</button></div>
      </>}
    </section>}
  </section>;
}
function PlanConflictEditor({ local, incoming, titles, disabled, onResolve }: {
  local: Plan; incoming: Plan; titles: Record<string, string>; disabled: boolean; onResolve: (plan: PlanVector) => void;
}) {
  const [entries, setEntries] = useState(local.entries.map(e => ({ ...e })));
  const [budget, setBudget] = useState(local.budgetMinutes?.toString() ?? "");
  const [error, setError] = useState("");
  const title = (taskId: string) => titles[taskId] ?? "Task not loaded";
  return <details><summary>Explicitly edit the resulting day plan</summary><form onSubmit={e => {
    e.preventDefault();
    if (budget !== "" && (!/^\d+$/.test(budget) || Number(budget) > 1440)) { setError("Capacity must be blank or 0–1,440 whole minutes."); return; }
    onResolve({ date: local.date, budgetMinutes: budget === "" ? null : Number(budget), entries });
  }}><label>Resulting capacity<input disabled={disabled} inputMode="numeric" value={budget} aria-invalid={!!error} onChange={e => { setBudget(e.target.value); setError(""); }} /></label>
    {error && <p role="alert" className="field-error"><Icon name="error" /><span>{error}</span></p>}
    <ol className="plan-edit-list">{entries.map((entry, i) => <li key={entry.taskId}><bdi>{title(entry.taskId)}</bdi><label><input disabled={disabled} type="checkbox" checked={entry.focus}
      onChange={e => setEntries(entries.map(v => v.taskId === entry.taskId ? { ...v, focus: e.target.checked } : v))} />Focus</label>
      <button type="button" disabled={disabled || i === 0} aria-label={`Move up: ${title(entry.taskId)}`} onClick={() => { const next = [...entries]; [next[i - 1], next[i]] = [next[i], next[i - 1]]; setEntries(next); }}>Move up</button>
      <button type="button" disabled={disabled || i === entries.length - 1} aria-label={`Move down: ${title(entry.taskId)}`} onClick={() => { const next = [...entries]; [next[i], next[i + 1]] = [next[i + 1], next[i]]; setEntries(next); }}>Move down</button>
      <button type="button" disabled={disabled} aria-label={`Remove reservation: ${title(entry.taskId)}`} onClick={() => setEntries(entries.filter(v => v.taskId !== entry.taskId))}>Remove reservation</button></li>)}</ol>
    {[...local.entries, ...incoming.entries].filter((e, i, all) => all.findIndex(v => v.taskId === e.taskId) === i && !entries.some(v => v.taskId === e.taskId)).map(e =>
      <button type="button" disabled={disabled} key={e.taskId} onClick={() => setEntries([...entries, e])}>Add reservation: {title(e.taskId)}</button>)}
    <button disabled={disabled}>Use this explicitly edited plan</button>
  </form></details>;
}

import { useEffect, useRef, useState } from "react";
import { dailySteps, m3Api, weeklySteps, type Candidate, type PlanningSnapshot, type ReviewAction, type ReviewKind, type ReviewPage } from "../lib/m3";
import { messages, safeError, type AppError } from "../lib/tasks";
import { Planner, PlanningSummary, TaskFacts, type M3Props } from "./Planning";
export type ReviewEditing = { candidate: Candidate; page: ReviewPage };
export function Review(p: M3Props & { kind: ReviewKind; date: string; onClarify: (value: ReviewEditing) => void; onCapture: () => void; onPause: () => void }) {
  const [snapshot, setSnapshot] = useState<PlanningSnapshot | null>(null);
  const [page, setPage] = useState<ReviewPage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [query, setQuery] = useState("");
  const [composing, setComposing] = useState(false);
  const [submitted, setSubmitted] = useState("");
  const [planner, setPlanner] = useState<{ candidate: Candidate | null } | null>(null);
  const [follow, setFollow] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const serial = useRef(0);
  const ref = useRef({ page, submitted }); ref.current = { page, submitted };
  const steps = p.kind === "daily" ? dailySteps : weeklySteps;
  const load = async (append = false) => {
    const token = ++serial.current; setBusy(true); setError(null);
    try {
      const snap = await m3Api.day(p.date);
      if (token !== serial.current) return;
      const open = snap.reviewRuns.find(r => r.kind === p.kind && r.state === "open");
      setSnapshot(snap);
      if (!open) { setPage(null); setBusy(false); return; }
      const next = await m3Api.review(open.id, open.step, ref.current.submitted, append ? ref.current.page?.nextCursor : null);
      if (token !== serial.current) return;
      const old = ref.current.page;
      if (append && old && (next.epoch !== old.epoch || next.generation !== old.generation || next.localDate !== old.localDate ||
        next.candidates.some(c => old.candidates.some(o => o.entityKind === c.entityKind && o.entityId === c.entityId)))) { void load(); return; }
      setPage(append && old ? { ...next, candidates: [...old.candidates, ...next.candidates] } : next); setBusy(false);
    } catch (e) { if (token === serial.current) { setError(safeError(e, false)); setBusy(false); } }
  };
  useEffect(() => { void load(); return () => { serial.current++; }; }, [p.kind, p.generation, p.date, submitted]);
  useEffect(() => { if (composing) return; const t = window.setTimeout(() => setSubmitted(query), 150); return () => window.clearTimeout(t); }, [query, composing]);
  const disabled = p.frozen || busy;
  const followDirty = Object.entries(follow).some(([id, value]) => {
    const task = page?.candidates.find(c => c.entityId === id)?.task;
    return !!task && value !== (task.followUpOn ?? "");
  });
  useEffect(() => { if (!planner) p.onDirty(followDirty); }, [followDirty, planner]);
  useEffect(() => {
    const update = () => { if (!p.frozen && !busy && !planner && !followDirty && p.active !== false && document.visibilityState === "visible") void load(); };
    const timer = window.setInterval(update, 60000); window.addEventListener("focus", update); document.addEventListener("visibilitychange", update);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", update); document.removeEventListener("visibilitychange", update); };
  }, [p.frozen, busy, planner, followDirty, p.active]);
  const start = () => {
    if (!snapshot || followDirty) return;
    const old = snapshot.reviewRuns.find(r => r.kind === p.kind && r.state === "open");
    const commit = () => p.onMutation({ command: "start_review", request: { context: { operationId: crypto.randomUUID(), requestEpoch: snapshot.epoch },
      expectedGeneration: snapshot.generation, kind: p.kind, anchorOn: p.date, priorRun: old ? { runId: old.id, expectedRevision: old.revision } : null,
      confirmRestart: !!old } }, () => void load());
    if (old) p.confirm("Start a fresh review?", "The current run is abandoned. Earlier acknowledged task actions are not undone.", "Start fresh review", commit);
    else commit();
  };
  const act = (candidate: Candidate, action: ReviewAction, done = () => void load(), source: { epoch: string; generation: number } | null = null) => {
    if (!page || disabled) return;
    if (followDirty && !(action.kind === "defer" && action.choice === "follow_up")) return;
    p.onMutation({ command: "apply_review_action", request: {
      context: { operationId: crypto.randomUUID(), requestEpoch: source?.epoch ?? page.epoch }, expectedGeneration: source?.generation ?? page.generation,
      runId: page.run.id, expectedRevision: page.run.revision, step: page.step,
      entityKind: candidate.entityKind, entityId: candidate.entityId, expectedEntityRevision: candidate.revision, signature: candidate.signature, action,
    } }, done);
  };
  const defer = (c: Candidate) => {
    const t = c.task; if (!t) return;
    p.confirm("Move to Someday?", `${t.status === "in_progress" ? "Stop started work and return to Todo. " : ""}${t.plannedOn ? `Remove the ${t.plannedOn} reservation. ` : ""}${t.workMode === "waiting" ? "Clear the blocker and follow-up. " : ""}The real deadline, estimate and checklist stay.`,
      "Defer to Someday", () => act(c, { kind: "defer", choice: "someday", confirmStopWork: t.status === "in_progress", confirmUnplan: !!t.plannedOn,
        planGuard: t.plannedOn ? { date: t.plannedOn, expectedRevision: t.planRevision } : null }));
  };
  const finish = () => {
    if (!page || followDirty) return;
    const commit = () => p.onMutation({ command: "finish_review", request: { context: { operationId: crypto.randomUUID(), requestEpoch: page.epoch },
      expectedGeneration: page.generation, runId: page.run.id, expectedRevision: page.run.revision, confirmRemaining: page.remainingEntities > 0 } }, ack => {
        if (ack.effect.kind === "review") setMessage(`Review finished with ${ack.effect.remainingEntities} distinct items still left. Earlier acknowledged changes remain saved; skipped work was not changed.`);
        void load();
      });
    if (page.remainingEntities) p.confirm(`Finish with ${page.remainingEntities} items left to review?`, "This is a distinct count of entities with remaining categories, including skipped steps. No skipped task is changed or acknowledged.", "Finish with remaining items", commit);
    else commit();
  };
  if (planner && page) return <Planner {...p} date={page.run.anchorOn} initialTaskId={planner.candidate?.entityId} onCancel={() => { setPlanner(null); p.onDirty(false); void load(); }}
    submitPlan={planner.candidate ? (change, source, done) => act(planner.candidate!, { kind: "plan", change }, () => { setPlanner(null); p.onDirty(false); done(); void load(); }, source) : undefined} />;
  return <section aria-label={`${p.kind} review`} aria-busy={busy}><h2>{p.kind === "daily" ? "Daily review" : "Weekly review"}</h2>
    <p>Each selected action saves immediately. Closing pauses this local checkpoint; cancelling later does not undo earlier saved actions.</p>
    <p role="status">{message}</p>
    {snapshot?.migrationDisclosure && <p className="notice">Earlier progress history was not recorded. Existing tasks use creation/completion dates until meaningful progress is explicitly recorded.</p>}
    {error && <div className="notice warning" role="alert"><p>{messages[error.code]} Earlier results remain visible.</p><button disabled={disabled} onClick={() => void load()}>Refresh review</button></div>}
    {!snapshot && <p>Loading review state...</p>}
    {snapshot && !page && <><p>No unfinished {p.kind} review. A new review evaluates current data; earlier Keep marks do not hide still-stale work.</p>
      {snapshot.reviewRuns.filter(r => r.kind === p.kind && r.state !== "open").map(r => <p key={r.id}>Previous review: {r.state}, anchored {r.anchorOn}. Saved actions remain.</p>)}
      <button className="primary" disabled={disabled} onClick={start}>Start {p.kind} review</button></>}
    {page && <><p>Anchored {page.run.anchorOn} · Reviewing current data for {page.localDate} · saved checkpoint: {steps[page.run.step]}</p>
      <div className="actions"><button disabled={disabled} onClick={p.onPause}>Continue later</button>
        <button disabled={disabled || followDirty} onClick={start}>Start fresh</button></div>
      {followDirty && <p className="notice warning">Not saved: finish or cancel the follow-up draft before changing steps, applying another action, or finishing the review.</p>}
      <nav className="review-steps" aria-label="Review steps">{steps.map((label, step) => <button key={label} disabled={disabled || followDirty}
        aria-current={page.step === step ? "step" : undefined} onClick={() => p.onMutation({ command: "advance_review", request: {
          context: { operationId: crypto.randomUUID(), requestEpoch: page.epoch }, expectedGeneration: page.generation, runId: page.run.id,
          expectedRevision: page.run.revision, step,
        } }, () => { setQuery(""); setSubmitted(""); void load(); })}>
        {step + 1}. {label} ({page.steps[step].remaining} remaining / {page.steps[step].total} total)</button>)}</nav>
      <h3>{steps[page.step]}</h3><p>{page.counts.total} current candidates; {page.counts.reviewed} reviewed; {page.counts.remaining} remaining before search.</p>
      <p>{page.acknowledgedEntities} distinct entities have an acknowledged action in this run. Changed work can still need review again.</p>
      {page.noLongerAvailable > 0 && <p>{page.noLongerAvailable} previously reviewed entities are no longer available. Their old IDs cannot authorize actions.</p>}
      <form onSubmit={e => { e.preventDefault(); if (!composing) setSubmitted(query); }}><label htmlFor="review-search">Search this review step</label>
        <input id="review-search" value={query} disabled={disabled} onChange={e => setQuery(e.target.value)}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
          onKeyDown={e => { if (e.key === "Enter" && (composing || e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }} /><button disabled={disabled}>Search review</button>
        <button type="button" disabled={disabled} onClick={() => { setQuery(""); setSubmitted(""); }}>Clear review search</button></form>
      {page.candidates.length === 0 && <p>{submitted ? "No matches in this step." : "No remaining candidates in this step. Other steps may still need review."}</p>}
      <ul className="task-list">{page.candidates.map(c => <li className="task-row" key={`${c.entityKind}:${c.entityId}`}>
        <h4><bdi>{c.task?.title ?? c.project?.name}</bdi></h4>
        {c.changedSinceReviewed && <p className="warning-text">Changed since reviewed</p>}
        <ul>{c.reasons.map((r, i) => <li key={i}>{r.label}{r.date && ` · ${r.date}`}{r.clockWarning && " · Clock is earlier than the recorded progress date"}</li>)}</ul>
        {c.task && <TaskFacts task={c.task} date={page.localDate} />}
        {c.task && <p>Last progress: {c.task.lastProgressAt}. Last explicitly reviewed: {c.task.lastReviewedAt ?? "Not yet"}.</p>}
        <fieldset className="actions" disabled={followDirty}><legend className="sr-only">Explicit review actions</legend>
          <button disabled={disabled} onClick={() => act(c, { kind: c.entityKind === "project" ? "review_project" : "keep" })}>Keep / acknowledge</button>
          {c.task ? <><button disabled={disabled} onClick={() => p.onClarify({ candidate: c, page })}>Clarify</button>
            <button disabled={disabled} onClick={() => act(c, { kind: "archive" })}>Archive</button>
            <button disabled={disabled} onClick={() => {
              const remaining = c.task!.subtaskCount - c.task!.completedSubtaskCount;
              if (remaining) p.confirm(`Complete task and ${remaining} remaining subtasks?`, "Completion and review acknowledgement commit together.", "Complete task and subtasks", () => act(c, { kind: "complete", completeRemainingSubtasks: true }));
              else act(c, { kind: "complete", completeRemainingSubtasks: false });
            }}>Complete</button>
            {c.task.workMode !== "someday" && <button disabled={disabled} onClick={() => defer(c)}>Defer to Someday</button>}
            {c.task.workMode === "someday" && <button disabled={disabled} onClick={() => act(c, { kind: "activate" })}>Activate (without planning)</button>}
            {c.task.workMode === "waiting" && <button disabled={disabled} onClick={() => p.confirm("Resolve Waiting?", "Clear the blocker and follow-up; retain started state, deadline and plan. This does not itself record progress.", "Resolve waiting", () => act(c, { kind: "resolve_waiting" }))}>Resolve waiting</button>}
            <button disabled={disabled} onClick={() => setPlanner({ candidate: c })}>Plan deliberately</button>
            {c.task.plannedOn && <button disabled={disabled} onClick={() => act(c, { kind: "defer", choice: "unplan", planGuard: { date: c.task!.plannedOn!, expectedRevision: c.task!.planRevision } })}>Remove from plan</button>}
            {c.task.workMode !== "someday" && <button disabled={disabled} onClick={() => act(c, { kind: "progress" })}>Mark progress</button>}
          </> : <button disabled={disabled} onClick={p.onCapture}>Capture an action, then explicitly assign its project</button>}
        </fieldset>
        {c.task?.workMode === "waiting" && <form onSubmit={e => { e.preventDefault(); act(c, { kind: "defer", choice: "follow_up", followUpOn: (follow[c.entityId] ?? c.task!.followUpOn ?? "") || null }, () => {
          setFollow(old => { const next = { ...old }; delete next[c.entityId]; return next; }); void load();
        }); }}>
          <label htmlFor={`follow-${c.entityId}`}>Change follow-up (YYYY-MM-DD, blank clears)</label><input id={`follow-${c.entityId}`} disabled={disabled} value={follow[c.entityId] ?? c.task.followUpOn ?? ""} onChange={e => { p.onEditDraft?.(); setFollow({ ...follow, [c.entityId]: e.target.value }); }} />
          <button disabled={disabled}>Save follow-up and acknowledge</button><button type="button" disabled={disabled} onClick={() => setFollow(old => { const next = { ...old }; delete next[c.entityId]; return next; })}>Cancel follow-up draft</button></form>}
      </li>)}</ul>
      {page.nextCursor && <button disabled={disabled} onClick={() => void load(true)}>Load more review candidates</button>}
      {(page.step === 2 && p.kind === "daily" || page.step === 5 && p.kind === "weekly") && <button disabled={disabled || followDirty} onClick={() => setPlanner({ candidate: null })}>Open normal planner</button>}
      <section className="review-finish"><p>{page.remainingEntities} distinct items still have at least one remaining category across this review.</p>
        <h3>Saved plan for {page.planning.plan.date}</h3><PlanningSummary snapshot={page.planning} />
        <button className="primary" disabled={disabled || followDirty} onClick={finish}>{page.remainingEntities ? `Finish with ${page.remainingEntities} items left to review` : "Finish review"}</button></section>
    </>}
  </section>;
}

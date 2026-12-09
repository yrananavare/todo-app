import { useEffect, useMemo, useRef, useState } from "react";
import { formatMinutes, plannedLabel, uiLocale } from "../lib/dates";
import { statusLabel, validDate, type Ack, type Catalog, type Importance, type TaskSummary } from "../lib/m2";
import { dailySteps, m3Api, weeklySteps, type Candidate, type PlanChange, type PlanningSnapshot, type ReviewAction, type ReviewKind, type ReviewPage } from "../lib/m3";
import { messages, safeError, type AppError } from "../lib/tasks";
import { Planner, PlanningSummary, type M3Props } from "./Planning";
import { Chip, type Tone } from "./ui/Chip";
import { EmptyState } from "./ui/EmptyState";
import { Icon } from "./ui/Icon";
export type ReviewEditing = { candidate: Candidate; page: ReviewPage };
const localTime = (iso: string) => {
  const time = new Date(iso);
  return Number.isNaN(time.getTime()) ? iso : time.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};
const importanceTone: Record<Exclude<Importance, "none">, Tone> = { high: "danger", medium: "warning", low: "info" };
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
export function Review(p: M3Props & { kind: ReviewKind; date: string; inShell?: boolean; catalog?: Catalog | null; onClarify: (value: ReviewEditing) => void; onCapture: () => void; onPause: () => void; onOpenProject?: (projectId: string) => void; onPlanDay?: (date: string) => void }) {
  const [snapshot, setSnapshot] = useState<PlanningSnapshot | null>(null);
  const [page, setPage] = useState<ReviewPage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [query, setQuery] = useState("");
  const [composing, setComposing] = useState(false);
  const [submitted, setSubmitted] = useState("");
  const [planner, setPlanner] = useState<{ candidate: Candidate | null } | null>(null);
  const [follow, setFollow] = useState<Record<string, string>>({});
  const [followError, setFollowError] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const serial = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const afterAction = useRef<{ index: number; title: string; from: ReviewPage | null } | null>(null);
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
  // A committed change advances the shared generation, and the effect above reloads for it; reload here only when
  // the acknowledgement does not prove a newer generation (a replayed receipt changes nothing), so one change never
  // costs two identical re-reads.
  const reloadAfter = (ack?: Ack) => {
    const newer = typeof ack?.committedGeneration === "number" && ack.committedGeneration > (ref.current.page?.generation ?? 0);
    if (!newer || ack?.replayed) void load();
  };
  useEffect(() => { if (composing) return; const t = window.setTimeout(() => setSubmitted(query), 150); return () => window.clearTimeout(t); }, [query, composing]);
  const disabled = p.frozen || busy;
  const followDirty = Object.entries(follow).some(([id, value]) => {
    const task = page?.candidates.find(c => c.entityId === id)?.task;
    return !!task && value !== (task.followUpOn ?? "");
  });
  useEffect(() => { if (!planner) p.onDirty(followDirty); }, [followDirty, planner]);
  const hadPlanner = useRef(false);
  useEffect(() => {
    if (hadPlanner.current && !planner) heading.current?.focus();
    hadPlanner.current = !!planner;
  }, [planner]);
  useEffect(() => {
    const target = afterAction.current;
    if (!target || !page || busy || page === target.from) return;
    afterAction.current = null;
    const next = page.candidates[Math.min(target.index, page.candidates.length - 1)];
    setMessage(`Reviewed “${target.title}”. ${page.counts.remaining} remaining in this step.`);
    document.getElementById(next ? `review-item-${next.entityKind}-${next.entityId}` : "review-step-heading")?.focus();
  }, [page, busy]);
  useEffect(() => {
    const update = (timerOnly: boolean) => {
      if (p.frozen || busy || planner || followDirty || p.active === false || document.visibilityState !== "visible") return;
      const now = new Date();
      const local = `${String(now.getFullYear()).padStart(4, "0")}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const dateChanged = !!ref.current.page && local !== ref.current.page.localDate;
      if (timerOnly && !dateChanged) return;
      if (!dateChanged && (ref.current.page?.candidates.length ?? 0) > 100) return;
      void load();
    };
    const onTimer = () => update(true);
    const onFocus = () => update(false);
    const timer = window.setInterval(onTimer, 60000); window.addEventListener("focus", onFocus); document.addEventListener("visibilitychange", onFocus);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", onFocus); document.removeEventListener("visibilitychange", onFocus); };
  }, [p.frozen, busy, planner, followDirty, p.active]);
  const start = () => {
    if (!snapshot || followDirty) return;
    const old = snapshot.reviewRuns.find(r => r.kind === p.kind && r.state === "open");
    const commit = () => p.onMutation({ command: "start_review", request: { context: { operationId: crypto.randomUUID(), requestEpoch: snapshot.epoch },
      expectedGeneration: snapshot.generation, kind: p.kind, anchorOn: p.date, priorRun: old ? { runId: old.id, expectedRevision: old.revision } : null,
      confirmRestart: !!old } }, reloadAfter);
    if (old) p.confirm("Start a fresh review?", "The current run is abandoned. Earlier acknowledged task actions are not undone.", "Start fresh review", commit);
    else commit();
  };
  const reviewed = (c: Candidate, extra?: () => void) => (ack?: Ack) => {
    extra?.();
    afterAction.current = { index: ref.current.page?.candidates.findIndex(x => x.entityKind === c.entityKind && x.entityId === c.entityId) ?? -1,
      title: c.task?.title ?? c.project?.name ?? "item", from: ref.current.page };
    reloadAfter(ack);
  };
  const act = (candidate: Candidate, action: ReviewAction, done = reviewed(candidate), source: { epoch: string; generation: number } | null = null, basis: ReviewPage | null = page): boolean => {
    if (!basis || p.frozen || (busy && !source)) return false;
    if (followDirty && !(action.kind === "defer" && action.choice === "follow_up")) return false;
    p.onMutation({ command: "apply_review_action", request: {
      context: { operationId: crypto.randomUUID(), requestEpoch: source?.epoch ?? basis.epoch }, expectedGeneration: source?.generation ?? basis.generation,
      runId: basis.run.id, expectedRevision: basis.run.revision, step: basis.step,
      entityKind: candidate.entityKind, entityId: candidate.entityId, expectedEntityRevision: candidate.revision, signature: candidate.signature, action,
    } }, done);
    return true;
  };
  const refreshing = "The review is still refreshing. Your plan draft is unchanged; choose Save plan again.";
  // The planner can edit the candidate (for example its estimate), so act on its current revision and signature at the planner's own generation.
  const submitPlanned = async (candidate: Candidate, change: PlanChange, source: PlanningSnapshot): Promise<string | null> => {
    if (!page || p.frozen) return refreshing;
    const { run, step } = page;
    let basis: ReviewPage | null = null;
    let fresh: Candidate | undefined;
    try {
      let next = await m3Api.review(run.id, step, "", null);
      for (;;) {
        if (next.epoch !== source.epoch || next.generation !== source.generation) return messages.PLAN_CONFLICT;
        if (next.run.state !== "open" || next.run.step !== step) return messages.REVIEW_CONFLICT;
        basis = next;
        fresh = next.candidates.find(c => c.entityKind === candidate.entityKind && c.entityId === candidate.entityId);
        if (fresh || !next.nextCursor) break;
        next = await m3Api.review(run.id, step, "", next.nextCursor);
      }
    } catch (e) { return messages[safeError(e, false).code]; }
    if (!fresh || !basis) return messages.REVIEW_CANDIDATE_CHANGED;
    const saved = act(fresh, { kind: "plan", change }, ack => { setPlanner(null); p.onDirty(false); setMessage("Plan saved and review candidate acknowledged."); reloadAfter(ack); }, source, basis);
    return saved ? null : refreshing;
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
        reloadAfter(ack);
      });
    if (page.remainingEntities) p.confirm(`Finish with ${page.remainingEntities} items left to review?`, "This is a distinct count of entities with remaining categories, including skipped steps. No skipped task is changed or acknowledged.", "Finish with remaining items", commit);
    else commit();
  };
  const projectNames = useMemo(() => new Map((p.catalog?.projects ?? []).map(g => [g.id, g.name])), [p.catalog]);
  const tagNames = useMemo(() => new Map((p.catalog?.tags ?? []).map(g => [g.id, g.name])), [p.catalog]);
  const renderTaskChips = (task: TaskSummary, localDate: string) => {
    const open = task.status !== "done" && !task.archivedAt && !task.trashedAt;
    const isOverdue = !!task.dueOn && open && task.dueOn < localDate;
    const dueToday = !!task.dueOn && open && task.dueOn === localDate;
    const dueTone: Tone = isOverdue ? "danger" : dueToday ? "warning" : "neutral";
    const projectName = task.projectId ? projectNames.get(task.projectId) : null;
    const followTone: Tone = task.workMode === "waiting" && open && !!task.followUpOn && task.followUpOn <= localDate ? "warning" : "neutral";
    return <div className="planner-chips review-task-chips">
      {task.status === "in_progress" && <Chip tone="info">{statusLabel[task.status]}</Chip>}
      {task.status === "done" && <Chip tone="success" icon="done">{statusLabel[task.status]}</Chip>}
      <Chip icon="clock" tone={task.estimateMinutes === null && open ? "warning" : "neutral"}>
        {task.estimateMinutes === null ? "Estimate unknown" : formatMinutes(task.estimateMinutes)}
      </Chip>
      {task.dueOn && <Chip tone={dueTone} icon={isOverdue ? "warning" : "calendar"}>
        {`Deadline ${task.dueOn}${isOverdue ? " (overdue)" : ""}`}
      </Chip>}
      {projectName && <Chip icon="project"><bdi>{projectName}</bdi></Chip>}
      {task.importance !== "none" && <Chip tone={importanceTone[task.importance]} icon={task.importance === "high" ? "flag" : undefined}>{capitalize(task.importance)}</Chip>}
      {task.tagIds.slice(0, 3).map(id => {
        const name = tagNames.get(id);
        return name ? <Chip key={id} icon="tag"><bdi>{name}</bdi></Chip> : null;
      })}
      {task.subtaskCount > 0 && <Chip icon="checklist">{task.completedSubtaskCount}/{task.subtaskCount}</Chip>}
      {task.plannedOn && <Chip tone="info" icon="plan">{plannedLabel(task.plannedOn, localDate, uiLocale)}</Chip>}
      {task.workMode === "waiting" && <Chip tone="warning" icon="waiting">{`${open ? "Blocked" : "Historical blocker"}: ${task.waitingReason ?? ""}`}</Chip>}
      {task.workMode === "waiting" && <Chip tone={followTone} icon="calendar">{`${open ? "Follow-up" : "Historical follow-up"}: ${task.followUpOn ?? "No date"} (not a deadline or reminder)`}</Chip>}
      {task.workMode === "someday" && <Chip tone="warning" icon="someday">Someday</Chip>}
    </div>;
  };
  if (planner && page) return <Planner {...p} catalog={p.catalog} date={page.run.anchorOn} initialTaskId={planner.candidate?.entityId} onCancel={() => { setPlanner(null); p.onDirty(false); void load(); }}
    submitPlan={planner.candidate ? (change, source) => submitPlanned(planner.candidate!, change, source) : undefined} />;
  const finishStep = !!page && p.kind === "daily" && page.step === 3;
  const totalStepItems = page ? page.steps.reduce((acc, s) => acc + s.total, 0) : 0;
  const remainingStepItems = page ? page.steps.reduce((acc, s) => acc + s.remaining, 0) : 0;
  const reviewedStepItems = Math.max(0, totalStepItems - remainingStepItems);
  return <section className="review-screen" aria-label={`${p.kind} review`} aria-busy={busy}>
    <h2 ref={heading} tabIndex={-1} className={p.inShell ? "sr-only" : undefined}>{p.kind === "daily" ? "Daily review" : "Weekly review"}</h2>
    {message && <p role="status" className="review-status">{message}</p>}
    {!message && <p role="status" className="sr-only">{message}</p>}
    {snapshot?.migrationDisclosure && <p className="notice">Earlier progress history was not recorded. Existing tasks use creation/completion dates until meaningful progress is explicitly recorded.</p>}
    {error && <div className="notice warning" role="alert"><p>{messages[error.code]} Earlier results remain visible.</p><button disabled={disabled} onClick={() => void load()}>Refresh review</button></div>}
    {!snapshot && <p className="helper">Loading review state...</p>}
    {snapshot && !page && <div className="card review-start-card">
      <div className="review-start-head">
        <span className="empty-icon"><Icon name="review" /></span>
        <div>
          <h3>{p.kind === "daily" ? "Ready for a daily reset?" : "Ready for your weekly review?"}</h3>
          <p className="helper">Each selected action saves immediately. Closing pauses this local checkpoint; cancelling later does not undo earlier saved actions.</p>
        </div>
      </div>
      <p>No unfinished {p.kind} review. A new review evaluates current data; earlier Keep marks do not hide still-stale work.</p>
      {snapshot.reviewRuns.filter(r => r.kind === p.kind && r.state !== "open").map(r => <p key={r.id} className="helper">Previous review: {r.state}, anchored {r.anchorOn}. Saved actions remain.</p>)}
      <div className="actions"><button className="primary" disabled={disabled} onClick={start}>Start {p.kind} review</button></div>
    </div>}
    {page && <div className="review-layout">
      <div className="review-main">
        <div className="review-run-bar">
          <div className="review-run-meta">
            <p className="helper">Anchored {page.run.anchorOn} · Reviewing current data for {page.localDate} · saved checkpoint: {steps[page.run.step]}</p>
            <p className="review-save-note">Each selected action saves immediately. Closing pauses this local checkpoint; cancelling later does not undo earlier saved actions.</p>
          </div>
          <div className="review-run-actions">
            <button className="compact" disabled={disabled} onClick={p.onPause}>Continue later</button>
            <button className="compact subtle" disabled={disabled || followDirty} onClick={start}>Start fresh</button>
          </div>
        </div>
        {followDirty && <p className="notice warning">Not saved: finish or cancel the follow-up draft before changing steps, applying another action, or finishing the review.</p>}
        <nav className={`review-steps is-${p.kind}`} aria-label="Review steps">{steps.map((label, step) => {
          const stats = page.steps[step];
          const done = stats.total > 0 && stats.remaining === 0;
          return <button key={label} className={done ? "is-step-done" : undefined} disabled={disabled || followDirty}
            aria-current={page.step === step ? "step" : undefined} onClick={() => {
              if (page.step === step) return;
              p.onMutation({ command: "advance_review", request: {
                context: { operationId: crypto.randomUUID(), requestEpoch: page.epoch }, expectedGeneration: page.generation, runId: page.run.id,
                expectedRevision: page.run.revision, step,
              } }, ack => { setQuery(""); setSubmitted(""); reloadAfter(ack); });
            }}>
            <span className="review-step-top">
              <span className="step-num">{step + 1}.</span>
              {done && <Icon name="done" className="step-done-icon" />}
            </span>{" "}
            <span className="step-label">{label}</span>{" "}
            <span className="step-count">({stats.remaining} remaining / {stats.total} total)</span>
          </button>;
        })}</nav>
        <div className="review-step-bar">
          <div className="review-step-heading-group">
            <h3 id="review-step-heading" tabIndex={-1}>{steps[page.step]}</h3>
            {finishStep ? <p className="helper">Review the saved plan and remaining items below, then finish when ready.</p> :
              <p className="helper">{page.counts.total} current candidates; {page.counts.reviewed} reviewed; {page.counts.remaining} remaining before search.</p>}
            {page.noLongerAvailable > 0 && <p className="helper">{page.noLongerAvailable} previously reviewed entities are no longer available. Their old IDs cannot authorize actions.</p>}
          </div>
          {!finishStep && <form className="review-search-form" onSubmit={e => { e.preventDefault(); if (!composing) setSubmitted(query); }}>
            <label htmlFor="review-search" className="sr-only">Search this review step</label>
            <div className={query || submitted ? "input-shell review-search-shell has-text" : "input-shell review-search-shell"}>
              <input id="review-search" value={query} disabled={disabled} placeholder="Filter this step…" onChange={e => setQuery(e.target.value)}
                onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
                onKeyDown={e => { if (e.key === "Enter" && (composing || e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }} />
              <button type="button" className="icon compact subtle review-search-clear" disabled={disabled} title="Clear review search"
                onClick={() => { setQuery(""); setSubmitted(""); }}><Icon name="close" /><span className="sr-only">Clear review search</span></button>
              <button type="submit" className="icon compact subtle review-search-submit" disabled={disabled} title="Search review">
                <Icon name="search" /><span className="sr-only">Search review</span>
              </button>
            </div>
          </form>}
        </div>
        {!finishStep && page.candidates.length === 0 && <EmptyState icon={submitted ? "search" : "done"}
          title={submitted ? "No matches in this step." : "Step clear"}>
          {submitted ? "Clear the search to return to all candidates in this step." : "No remaining candidates in this step. Other steps may still need review."}
        </EmptyState>}
        <ul className="task-list candidate-list">{page.candidates.map(c => <li className={`task-row review-card${c.changedSinceReviewed ? " is-changed" : ""}`} key={`${c.entityKind}:${c.entityId}`}>
          <div className="review-card-head">
            <h4 id={`review-item-${c.entityKind}-${c.entityId}`} tabIndex={-1}><bdi>{c.task?.title ?? c.project?.name}</bdi></h4>
            <ul className="review-reasons">{c.reasons.map((r, i) => <li key={i}>{r.label}{r.date && ` · ${r.date}`}{r.clockWarning && " · Clock is earlier than the recorded progress date"}</li>)}</ul>
          </div>
          {c.changedSinceReviewed && <p className="warning-text review-changed-note">Changed since reviewed</p>}
          {c.project && <div className="planner-chips review-task-chips">
            <Chip icon="project">{c.project.openTasks} open</Chip>
            <Chip tone={c.project.actionableTasks === 0 ? "warning" : "info"}>{c.project.actionableTasks} actionable</Chip>
            {c.project.waitingTasks > 0 && <Chip tone="warning" icon="waiting">{c.project.waitingTasks} waiting</Chip>}
            <Chip tone="success" icon="done">{c.project.completedTasks} completed</Chip>
          </div>}
          {c.task && renderTaskChips(c.task, page.localDate)}
          {c.task && <p className="review-timestamps">Last progress: {localTime(c.task.lastProgressAt)} · Last explicitly reviewed: {c.task.lastReviewedAt ? localTime(c.task.lastReviewedAt) : "Not yet"}</p>}
          <fieldset className="actions review-actions" disabled={followDirty}><legend className="sr-only">Review actions for <bdi>{c.task?.title ?? c.project?.name}</bdi></legend>
            <div className="review-actions-primary">
              <button className="primary compact" disabled={disabled} onClick={() => act(c, { kind: c.entityKind === "project" ? "review_project" : "keep" })}>Keep / acknowledge</button>
              {c.task ? <>
                <button className="compact" disabled={disabled} onClick={() => setPlanner({ candidate: c })}>Plan deliberately</button>
                <button className="compact" disabled={disabled} onClick={() => p.onClarify({ candidate: c, page })}>Clarify</button>
                <button className="compact" disabled={disabled} onClick={() => {
                  const remaining = c.task!.subtaskCount - c.task!.completedSubtaskCount;
                  if (remaining) p.confirm(`Complete task and ${remaining} remaining subtasks?`, "Completion and review acknowledgement commit together.", "Complete task and subtasks", () => act(c, { kind: "complete", completeRemainingSubtasks: true }));
                  else act(c, { kind: "complete", completeRemainingSubtasks: false });
                }}>Complete</button>
              </> : <>
                {p.onOpenProject && c.project && <button className="compact" disabled={disabled} onClick={() => p.onOpenProject!(c.project!.id)}>Inspect project tasks</button>}
                <button className="compact" disabled={disabled} onClick={p.onCapture}>Capture an action, then explicitly assign its project</button>
              </>}
            </div>
            {c.task && <div className="review-actions-secondary">
              {c.task.workMode !== "someday" && <button className="compact subtle" disabled={disabled} onClick={() => defer(c)}>Defer to Someday</button>}
              {c.task.workMode === "someday" && <button className="compact subtle" disabled={disabled} onClick={() => act(c, { kind: "activate" })}>Activate (without planning)</button>}
              {c.task.workMode === "waiting" && <button className="compact subtle" disabled={disabled} onClick={() => p.confirm("Resolve Waiting?", "Clear the blocker and follow-up; retain started state, deadline and plan. This does not itself record progress.", "Resolve waiting", () => act(c, { kind: "resolve_waiting" }))}>Resolve waiting</button>}
              {c.task.plannedOn && <button className="compact subtle" disabled={disabled} onClick={() => act(c, { kind: "defer", choice: "unplan", planGuard: { date: c.task!.plannedOn!, expectedRevision: c.task!.planRevision } })}>Remove from plan</button>}
              {c.task.workMode !== "someday" && <button className="compact subtle" disabled={disabled} onClick={() => act(c, { kind: "progress" })}>Mark progress</button>}
              <button className="compact subtle" disabled={disabled} onClick={() => act(c, { kind: "archive" })}>Archive</button>
            </div>}
          </fieldset>
          {c.task?.workMode === "waiting" && <form className="review-followup-form" onSubmit={e => {
            e.preventDefault();
            const raw = follow[c.entityId] ?? c.task!.followUpOn ?? "";
            if (raw !== "" && !validDate(raw)) {
              setFollowError(old => ({ ...old, [c.entityId]: messages.DATE_INVALID }));
              document.getElementById(`follow-${c.entityId}`)?.focus();
              return;
            }
            setFollowError(old => { const next = { ...old }; delete next[c.entityId]; return next; });
            act(c, { kind: "defer", choice: "follow_up", followUpOn: raw || null }, reviewed(c, () => {
              setFollow(old => { const next = { ...old }; delete next[c.entityId]; return next; });
            }));
          }}>
            <label htmlFor={`follow-${c.entityId}`}>Change follow-up (YYYY-MM-DD, blank clears)</label>
            <div className="field-line">
              <input id={`follow-${c.entityId}`} inputMode="numeric" placeholder="YYYY-MM-DD" disabled={disabled}
                aria-invalid={!!followError[c.entityId]} aria-describedby={followError[c.entityId] ? `follow-err-${c.entityId}` : undefined}
                value={follow[c.entityId] ?? c.task.followUpOn ?? ""} onChange={e => {
                  p.onEditDraft?.();
                  setFollowError(old => { const next = { ...old }; delete next[c.entityId]; return next; });
                  setFollow({ ...follow, [c.entityId]: e.target.value });
                }} />
              <button className="compact" disabled={disabled}>Save follow-up and acknowledge</button>
              <button type="button" className="compact subtle" disabled={disabled} onClick={() => {
                setFollow(old => { const next = { ...old }; delete next[c.entityId]; return next; });
                setFollowError(old => { const next = { ...old }; delete next[c.entityId]; return next; });
              }}>Cancel follow-up draft</button>
            </div>
            {followError[c.entityId] && <p id={`follow-err-${c.entityId}`} role="alert" className="field-error"><Icon name="error" /><span>{followError[c.entityId]}</span></p>}
          </form>}
        </li>)}</ul>
        {page.nextCursor && <button className="load-more" disabled={disabled} onClick={() => void load(true)}>Load more review candidates</button>}
        {(page.step === 2 && p.kind === "daily" || page.step === 5 && p.kind === "weekly") && <div className="actions"><button disabled={disabled || followDirty} onClick={() => setPlanner({ candidate: null })}>Open normal planner</button></div>}
      </div>

      <aside className="review-rail" aria-label="Review progress and saved plan">
        <section className="review-finish card">
          <div className="today-rail-kicker">Review progress</div>
          {totalStepItems > 0 && <meter className="capacity-meter review-meter" min={0} max={totalStepItems} value={reviewedStepItems} aria-label="Reviewed step entries" />}
          <p className="review-rail-count">
            {page.acknowledgedEntities} distinct entities have an acknowledged action in this run. Changed work can still need review again.
          </p>
          <p className="helper">{page.remainingEntities} distinct items still have at least one remaining category across this review.</p>
          <button className="primary review-finish-btn" disabled={disabled || followDirty} onClick={finish}>
            {page.remainingEntities ? `Finish with ${page.remainingEntities} items left to review` : "Finish review"}
          </button>
          <div className="review-rail-divider" />
          <div className="review-rail-plan-head">
            <h3>Saved plan for {page.planning.plan.date}</h3>
            {p.onPlanDay && <button type="button" className="compact subtle" disabled={disabled || followDirty} onClick={() => p.onPlanDay!(page.planning.plan.date)}>Open Plan day</button>}
          </div>
          <PlanningSummary snapshot={page.planning} layout="rail" />
        </section>
      </aside>
    </div>}
  </section>;
}

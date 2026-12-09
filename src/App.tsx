import { useEffect, useMemo, useRef, useState } from "react";
import { Backup } from "./components/Backup";
import { BrowseControls } from "./components/BrowseControls";
import { BrowseList } from "./components/BrowseList";
import { CaptureBar } from "./components/CaptureBar";
import { Groups } from "./components/Groups";
import { Modal } from "./components/Modal";
import { Sidebar } from "./components/Sidebar";
import { TaskEditor } from "./components/TaskEditor";
import type { RowActions } from "./components/TaskRow";
import { Icon } from "./components/ui/Icon";
import { Planner, Today, type M3Props } from "./components/Planning";
import { PlanningSettings } from "./components/PlanningSettings";
import { Review, type ReviewEditing } from "./components/Review";
import { m3Api, type BrowsePlanning, type ReviewAction } from "./lib/m3";
import {
  acknowledges, editable, editorError, m2Api, statusLabel,
  type Ack, type Catalog, type Context, type Detail, type EditableTask, type Group,
  type Mutation, type Page, type Query, type TaskDetail, type TaskSummary, type View,
} from "./lib/m2";
import { focusHeading, restoreFocus, trackFocus } from "./lib/focus";
import { shortDate, uiLocale, weekdayName } from "./lib/dates";
import { historicalView, isFiltered, openOnlyView } from "./lib/browse";
import { screenLabels, viewLabels, type Screen } from "./lib/nav";
import { messages, safeError, type AppError } from "./lib/tasks";
import { normalizeTitle, titleError } from "./lib/title";
import { windowApi } from "./lib/window";
import "./styles.css";

const initialQuery: Query = { view: "inbox", projectId: null, search: "", status: null, importance: null,
  filterProjectId: null, tagIds: [], due: "any", sort: "newest", cursor: null, workModes: [], planned: { kind: "any" }, followUp: "any" };
const hardStops = new Set(["SCHEMA_TOO_NEW", "SCHEMA_UNRECOGNIZED", "DATABASE_CORRUPT", "DATABASE_INVALID_DATA"]);
const savedStatus = "Change saved on this device.";
// The server rejected these because the draft's guards no longer match the data, so resending the identical intent can only fail again.
const staleIntentCodes = new Set(["REVISION_CONFLICT", "CATALOG_CHANGED", "STALE_DATASET", "STALE_IMPORT", "PLAN_CONFLICT", "SETTINGS_CONFLICT", "REVIEW_CONFLICT", "REVIEW_CANDIDATE_CHANGED", "REVIEW_REMAINING_CONFIRMATION_REQUIRED"]);
type Completion = (ack: Ack, task: TaskDetail | TaskSummary | null) => void;
type Pending = { intent: Mutation; unknown: boolean; done: Completion; cancelNavigationOnFailure: boolean };
type Dialog =
  | { kind: "dirty"; next: () => void }
  | { kind: "editorDirty"; next: () => void }
  | { kind: "confirm"; title: string; body: string; action: string; confirm: () => void }
  | { kind: "shortcuts" }
  | { kind: "close" };
type Model = {
  query: Query; screen: Screen; page: Page | null; catalog: Catalog | null;
  capture: string; captureValidation: string | null; groupValidation: string | null;
  detail: Detail | null; draft: EditableTask | null; estimateDraft: string; conflict: Detail | null;
  editorValidation: { field: string; message: string } | null;
  busy: "load" | "detail" | "save" | "files" | null; pending: Pending | null;
  error: AppError | null; savedButStale: boolean; stale: boolean; status: string;
  dialog: Dialog | null; windowReady: boolean; windowError: AppError | null;
  otherDirty: boolean; componentKey: number; undo: { id: string; revision: number; epoch: string } | null;
  planning: BrowsePlanning | null; planDate: string | null; planTaskId: string | null; reviewEditing: ReviewEditing | null;
};
const initial: Model = { query: initialQuery, screen: "browse", page: null, catalog: null,
  capture: "", captureValidation: null, groupValidation: null, detail: null, draft: null, estimateDraft: "", conflict: null, editorValidation: null,
  busy: null, pending: null, error: null, savedButStale: false, stale: false, status: "",
  dialog: null, windowReady: false, windowError: null, otherDirty: false, componentKey: 0, undo: null,
  planning: null, planDate: null, planTaskId: null, reviewEditing: null };

export default function App() {
  const [model, setModel] = useState<Model>(initial);
  const [searchDraft, setSearchDraft] = useState("");
  const [plannedDateInput, setPlannedDateInput] = useState<string | null>(null);
  const [todayCaptureOpen, setTodayCaptureOpen] = useState(false);
  const [todayDate, setTodayDate] = useState<string | null>(null);
  const [todayCount, setTodayCount] = useState<number | undefined>(undefined);
  const [copiedError, setCopiedError] = useState(false);
  const current = useRef(model);
  const captureInput = useRef<HTMLInputElement>(null);
  const captureToggle = useRef<HTMLButtonElement>(null);
  const focusCaptureAfterOpen = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const detailInvoker = useRef<HTMLElement | null>(null);
  const previousDetail = useRef<string | null>(null);
  const restoreBrowseFocus = useRef(false);
  const restoreSearchFocus = useRef(false);
  const taskFocus = useRef<{ id: string | null } | null>(null);
  const composing = useRef(false);
  const searchComposing = useRef(false);
  const mounted = useRef(false);
  const sequence = useRef(0);
  const mutationGate = useRef(false);
  const acknowledged = useRef<{ ack: Ack; done: Completion; intent: Mutation | null; currentEpoch?: string; cancelNavigationOnFailure: boolean } | null>(null);
  const closing = useRef(false);
  const unlisten = useRef<(() => void) | null>(null);
  const searchTimer = useRef<number | null>(null);
  const update = (patch: Partial<Model>) => { current.current = { ...current.current, ...patch }; setModel(current.current); };
  const dirtyEditor = () => !!current.current.draft && !!current.current.detail && (
    current.current.estimateDraft !== (current.current.detail.task.estimateMinutes?.toString() ?? "") ||
    JSON.stringify(editable(current.current.draft)) !== JSON.stringify(editable(current.current.detail.task)));
  const dirty = () => dirtyEditor() || !!current.current.capture || current.current.otherDirty;
  const context = (epoch = current.current.page?.epoch ?? current.current.catalog!.epoch): Context =>
    ({ operationId: crypto.randomUUID(), requestEpoch: epoch });
  const captureInline = (screen: Screen, view: View) => screen === "browse" && !historicalView(view);
  const focusCapture = () => {
    if (current.current.dialog) return;
    if (!captureInline(current.current.screen, current.current.query.view)) {
      focusCaptureAfterOpen.current = true;
      setTodayCaptureOpen(true);
    }
    captureInput.current?.focus();
  };

  const refresh = async (query = current.current.query, append = false, detailId: string | null = null): Promise<false | { detail: Detail | null }> => {
    const token = ++sequence.current;
    const previous = current.current.page;
    update({ busy: "load", error: null, status: "", stale: !!previous });
    try {
      const { page, catalog, detail, planning } = await m2Api.browse(query, detailId);
      if (!mounted.current || token !== sequence.current) return false;
      if (page.epoch !== catalog.epoch || page.generation !== catalog.generation) {
        update({ busy: null, stale: true, error: safeError({ code: "STALE_QUERY", diagnosticId: crypto.randomUUID(), writeOutcome: "notApplicable" }, false) });
        return false;
      }
      if (append && (!previous || page.epoch !== previous.epoch || page.generation !== previous.generation ||
        page.localDate !== previous.localDate || page.tasks.some(t => previous.tasks.some(v => v.id === t.id)))) {
        update({ busy: null }); return refresh({ ...query, cursor: null }, false, detailId);
      }
      update({ page: append && previous ? { ...page, tasks: [...previous.tasks, ...page.tasks] } : page,
        catalog, planning, query: { ...query, cursor: null }, busy: null, error: null, stale: false, savedButStale: false });
      return { detail };
    } catch (e: unknown) {
      if (!mounted.current || token !== sequence.current) return false;
      const error = safeError(e, false);
      update({ busy: null, error, stale: current.current.page !== null });
      if (append && error.code === "STALE_QUERY") return refresh({ ...query, cursor: null }, false, detailId);
      return false;
    }
  };
  const close = async () => {
    if (closing.current) return;
    closing.current = true;
    try { await windowApi.close(); }
    catch (e: unknown) {
      unlisten.current?.(); unlisten.current = null;
      update({ windowError: safeError(e, false), windowReady: false, dialog: null });
    } finally { closing.current = false; }
  };
  const requestClose = () => {
    if (dirty() || current.current.pending || current.current.busy === "save" || current.current.busy === "files")
      update({ dialog: { kind: "close" } });
    else void close();
  };
  const navigate = (next: () => void) => {
    if (acknowledged.current || current.current.busy === "save" || current.current.busy === "files" || current.current.pending?.unknown) return;
    if (dirty()) update({ dialog: { kind: "dirty", next } });
    else next();
  };
  const focusBrowse = (target: "capture" | "search") => {
    const state = current.current;
    if (target === "capture") {
      if (state.busy === "detail") { sequence.current++; update({ busy: null, detail: null, draft: null, conflict: null }); }
      focusCapture(); return;
    }
    if (target === "search" && !state.detail) {
      const scoped = state.screen === "today" ? "plan-search" : state.screen === "planning" ? "picker-search" :
        state.screen === "daily" || state.screen === "weekly" ? "review-search" : null;
      if (scoped) { document.getElementById(scoped)?.focus(); return; }
    }
    if (state.screen === "browse" && !state.detail && state.busy !== "detail") {
      if (target === "search") searchInput.current?.focus(); else focusCapture();
      return;
    }
    navigate(() => {
      if (current.current.busy === "detail") sequence.current++;
      detailInvoker.current = null; restoreBrowseFocus.current = true; restoreSearchFocus.current = target === "search";
      update({ screen: "browse", detail: null, draft: null, estimateDraft: "", conflict: null, reviewEditing: null,
        busy: current.current.busy === "detail" ? null : current.current.busy });
    });
  };
  const selectView = (view: View, projectId: string | null = null) => navigate(() => {
    if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    setSearchDraft(""); setPlannedDateInput(null);
    if (historicalView(view)) setTodayCaptureOpen(false);
    const query = { ...initialQuery, view, projectId, sort: view === "upcoming" ? "due" as const : view === "waiting" ? "follow_up" as const : "newest" as const };
    update({ screen: "browse", detail: null, draft: null, estimateDraft: "", conflict: null, otherDirty: false, query, pending: null, reviewEditing: null, captureValidation: null, groupValidation: null, componentKey: current.current.componentKey + 1 });
    void refresh(query);
  });
  const selectScreen = (screen: Screen) => navigate(() => {
    if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    setTodayCaptureOpen(false);
    if (screen === "today") setTodayDate(null);
    update({ screen, detail: null, draft: null, estimateDraft: "", conflict: null, otherDirty: false, pending: null, reviewEditing: null, captureValidation: null, groupValidation: null, componentKey: current.current.componentKey + 1 });
  });
  const openPlanner = (date: string, taskId: string | null = null) => navigate(() => {
    setTodayCaptureOpen(false);
    update({ screen: "planning", planDate: date, planTaskId: taskId, detail: null, draft: null, estimateDraft: "", conflict: null, otherDirty: false, reviewEditing: null, componentKey: current.current.componentKey + 1 });
  });
  const loadDetail = async (id: string, reviewEditing: ReviewEditing | null = null) => {
    if (current.current.detail?.task.id !== id)
      detailInvoker.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const token = ++sequence.current;
    update({ busy: "detail", error: null, captureValidation: null, detail: null, draft: null, estimateDraft: "", conflict: null, editorValidation: null, reviewEditing: null });
    try {
      const detail = await m2Api.detail(id);
      if (!mounted.current || sequence.current !== token) return;
      update({ detail, draft: editable(detail.task), estimateDraft: detail.task.estimateMinutes?.toString() ?? "", catalog: detail.catalog, busy: null, reviewEditing });
    } catch (e: unknown) { if (mounted.current && token === sequence.current) update({ busy: null, reviewEditing: null, error: safeError(e, false) }); }
  };
  const resetBrowseQuery = () => {
    if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    searchTimer.current = null; setSearchDraft("");
    update({ query: initialQuery, undo: null });
  };
  const settle = async (ack: Ack, done: Completion, knownEpoch = acknowledged.current?.currentEpoch) => {
    const intent = current.current.pending?.intent ?? acknowledged.current?.intent ?? null;
    const cancelNavigationOnFailure = current.current.pending?.cancelNavigationOnFailure ?? acknowledged.current?.cancelNavigationOnFailure ?? false;
    acknowledged.current = { ack, done, intent, currentEpoch: knownEpoch, cancelNavigationOnFailure };
    const previousEpoch = current.current.page?.epoch;
    if (intent?.command === "set_task_lifecycle" && intent.request.action === "trash" && ack.effect.kind === "task")
      update({ undo: { id: ack.effect.taskId, revision: ack.effect.revision, epoch: ack.resultEpoch } });
    else if (ack.effect.kind === "task" && current.current.undo?.id === ack.effect.taskId)
      update({ undo: null });
    update({ pending: null, busy: null, error: null, status: savedStatus });
    const old = current.current.detail;
    const savedEditor = (ack.effect.kind === "task" || ack.effect.kind === "task_plan") && ack.effect.taskId === old?.task.id ||
      intent?.command === "apply_review_action" && intent.request.entityId === old?.task.id;
    const preservedDraft = old && dirtyEditor() && ack.effect.kind !== "import" && !savedEditor ? current.current.draft : null;
    const replacing = ack.effect.kind === "import" && ack.resultEpoch !== ack.requestEpoch;
    if (replacing || (knownEpoch && knownEpoch !== previousEpoch)) resetBrowseQuery();
    if (ack.effect.kind === "import") {
      update({ detail: null, draft: null, estimateDraft: "", conflict: null, undo: null, reviewEditing: null });
    }
    const detailCandidate = old?.task.id ??
      ((ack.effect.kind === "task" || ack.effect.kind === "task_plan") && intent?.command !== "create_task_v2" ? ack.effect.taskId : null);
    const detailEpoch = old?.epoch ?? ack.resultEpoch;
    const detailId = ack.effect.kind !== "import" && ack.resultEpoch === detailEpoch &&
      (!knownEpoch || knownEpoch === detailEpoch) ? detailCandidate : null;
    let refreshed = await refresh({ ...current.current.query, cursor: null }, false, detailId);
    if (!refreshed && detailId && current.current.error?.code === "TASK_NOT_FOUND")
      refreshed = await refresh({ ...current.current.query, cursor: null });
    if (!mounted.current) return;
    if (refreshed && current.current.page?.epoch !== previousEpoch &&
      JSON.stringify(current.current.query) !== JSON.stringify(initialQuery)) {
      resetBrowseQuery();
      refreshed = await refresh();
    }
    if (!refreshed) {
      update({ savedButStale: true, status: ack.effect.kind === "import"
        ? "Your restore committed, but the view could not refresh."
        : "Your change was saved, but the view could not refresh." }); return;
    }
    const superseded = ack.resultEpoch !== current.current.page?.epoch;
    const taskId = ack.effect.kind === "task" || ack.effect.kind === "task_plan" ? ack.effect.taskId : null;
    const canonicalTask = refreshed.detail?.task.id === taskId ? refreshed.detail.task :
      current.current.page?.tasks.find(t => t.id === taskId) ?? null;
    if (old && preservedDraft) {
      const latest = refreshed.detail;
      update({ detail: old, draft: preservedDraft,
        conflict: latest && (latest.epoch !== old.epoch || latest.generation !== old.generation || latest.task.revision !== old.task.revision) ? latest : null });
    } else if (old && ack.effect.kind !== "import") {
      const detail = refreshed.detail;
      update({ detail, draft: detail ? editable(detail.task) : null, estimateDraft: detail ? detail.task.estimateMinutes?.toString() ?? "" : "", conflict: null, editorValidation: null });
    }
    if (mounted.current) {
      acknowledged.current = null;
      update({ savedButStale: false, status: superseded
        ? `This change committed, but a later restore replaced that dataset. Showing the current collection.${preservedDraft ? " Your independent editor draft is retained; review it before leaving." : ""}`
        : savedStatus });
      if (!superseded || !cancelNavigationOnFailure) done(ack, canonicalTask);
    }
  };
  const execute = async (intent: Mutation, done: Completion = () => {},
    options: { safeRetry?: boolean; cancelNavigationOnFailure?: boolean } = {}) => {
    if (mutationGate.current || acknowledged.current || !current.current.windowReady || current.current.windowError ||
      (current.current.pending?.unknown && !options.safeRetry) || (current.current.error && hardStops.has(current.current.error.code))) return;
    const previouslyUnknown = options.safeRetry && !!current.current.pending?.unknown;
    mutationGate.current = true;
    const pending: Pending = { intent, done, unknown: false, cancelNavigationOnFailure: !!options.cancelNavigationOnFailure };
    update({ busy: "save", pending, error: null, captureValidation: null, groupValidation: null, status: intent.command === "apply_import" ? "Creating a verified recovery copy, then applying the reviewed restore..." : "Saving changes..." });
    try {
      const ack = await m2Api.mutate(intent);
      if (!mounted.current) return;
      if (intent.command === "create_task_v2") update({ capture: "", captureValidation: null });
      await settle(ack, done);
    } catch (e: unknown) {
      if (!mounted.current) return;
      const error = safeError(e, true);
      if (!previouslyUnknown && error.writeOutcome === "notCommitted" && (intent.command === "save_project" || intent.command === "save_tag") &&
        (error.code === "NAME_CONFLICT" || error.code === "NAME_INVALID" || error.code === "NAME_TOO_LONG")) {
        const kind = intent.command === "save_project" ? "project" : "tag";
        const inlineMsg = error.code === "NAME_CONFLICT"
          ? `Another ${kind} already uses “${intent.request.name}”. Choose a different name.`
          : messages[error.code];
        update({ busy: null, pending: null, error: null, groupValidation: inlineMsg, status: "" });
        return;
      }
      if (!previouslyUnknown && error.writeOutcome === "notCommitted" && intent.command === "create_task_v2" &&
        (error.code === "TITLE_EMPTY" || error.code === "TITLE_TOO_LONG" || error.code === "TITLE_CONTROL_CHARACTER" || error.code === "TITLE_INVALID_UNICODE")) {
        update({ busy: null, pending: null, error: null, captureValidation: messages[error.code], status: "" });
        focusCapture();
        return;
      }
      update({ busy: null, pending: { ...pending, done: options.cancelNavigationOnFailure ? () => {} : done,
        unknown: previouslyUnknown || error.writeOutcome !== "notCommitted" }, error, status: "" });
      if (["REVISION_CONFLICT", "CATALOG_CHANGED", "STALE_DATASET", "PLAN_CONFLICT", "REVIEW_CANDIDATE_CHANGED", "REVIEW_CONFLICT"].includes(error.code) && current.current.detail) {
        try {
          const latest = await m2Api.detail(current.current.detail.task.id);
          if (mounted.current) update({ conflict: latest, catalog: latest.catalog });
        } catch (readError: unknown) {
          const detailErr = safeError(readError, false);
          if (detailErr.code === "TASK_NOT_FOUND") {
            const refreshed = await refresh();
            if (mounted.current) update({
              error, pending: current.current.pending?.unknown ? current.current.pending : null,
              status: refreshed
                ? "This task is no longer in the current dataset. Your draft is still here; copy it or close the editor."
                : "Your draft is retained. This task is no longer in the current dataset.",
            });
          } else if (mounted.current) {
            update({ status: `Your draft is retained. The current saved version could not be read (${detailErr.code}).` });
          }
        }
      } else if (["STALE_IMPORT", "STALE_DATASET", "CATALOG_CHANGED", "PLAN_CONFLICT", "SETTINGS_CONFLICT", "REVIEW_CONFLICT", "REVIEW_CANDIDATE_CHANGED", "REVIEW_REMAINING_CONFIRMATION_REQUIRED"].includes(error.code)) {
        const refreshed = await refresh();
        if (mounted.current && refreshed) update({ error, status: "The dataset changed. Review the current data before trying again." });
      }
    } finally { mutationGate.current = false; }
  };
  const checkOperation = async () => {
    const pending = current.current.pending;
    if (!pending || mutationGate.current || current.current.busy) return;
    mutationGate.current = true; update({ busy: "load", status: "Checking the durable operation receipt..." });
    try {
      const result = await m2Api.operation(pending.intent.request.context);
      if (!mounted.current) return;
      if (result.status === "committed") {
        if (!acknowledges(pending.intent, result.ack)) throw safeError(null, true);
        if (pending.intent.command === "create_task_v2") update({ capture: "" });
        await settle(result.ack, pending.done, result.currentEpoch);
      } else {
        const replaced = result.currentEpoch !== current.current.page?.epoch;
        if (replaced) await refresh();
        if (!mounted.current) return;
        update({ busy: null, pending: replaced ? null : { ...pending, unknown: false }, error: null,
          status: pending.intent.command === "apply_import"
            ? `The import did not commit. Your prior data is unchanged.${replaced ? " Another restore replaced the dataset." : ""}`
            : `The operation did not commit. Your draft is retained; ${replaced ? "another restore replaced the dataset." : "retry or edit it."}` });
      }
    } catch (e: unknown) {
      if (mounted.current) update({ busy: null, error: safeError(e, false), pending: { ...pending, unknown: true }, status: "The operation is still unconfirmed. Keep its exact intent unchanged." });
    } finally { mutationGate.current = false; }
  };
  const submitCapture = (done: Completion = focusCapture, cancelNavigationOnFailure = false) => {
    const state = current.current;
    if (state.busy || acknowledged.current || composing.current || !state.page || state.pending?.unknown) return;
    const invalid = titleError(state.capture);
    if (invalid) { update({ captureValidation: messages[invalid], error: null }); focusCapture(); return; }
    update({ captureValidation: null });
    void execute({ command: "create_task_v2", request: { context: context(), title: normalizeTitle(state.capture) } }, done, { cancelNavigationOnFailure });
  };
  const saveEditor = (done: Completion = () => {}, cancelNavigationOnFailure = false) => {
    const state = current.current;
    if (!state.detail || state.detail.task.trashedAt || !state.draft || state.busy || acknowledged.current || state.pending?.unknown || state.conflict) return;
    const rawEstimate = state.estimateDraft;
    const parsedEstimate = rawEstimate === "" ? null : /^\d+$/.test(rawEstimate) ? Number(rawEstimate) : Number.NaN;
    if (parsedEstimate !== null && (!Number.isInteger(parsedEstimate) || parsedEstimate < 1 || parsedEstimate > 1440)) {
      update({ editorValidation: { field: "edit-estimate", message: messages.ESTIMATE_INVALID } }); return;
    }
    const candidateDraft = { ...state.draft, estimateMinutes: parsedEstimate };
    const validation = editorError(candidateDraft);
    if (validation) { update({ editorValidation: validation }); return; }
    const draft = editable(candidateDraft);
    const remaining = draft.subtasks.filter(s => !s.completed).length;
    const needsReopen = state.detail.task.status === "done" && remaining > 0;
    const needsComplete = draft.status === "done" && remaining > 0 && !needsReopen;
    const toSomeday = draft.workMode === "someday" && state.detail.task.workMode !== "someday";
    const clearingWaiting = state.detail.task.workMode === "waiting" && draft.workMode !== "waiting";
    const confirmStopWork = toSomeday && state.detail.task.status === "in_progress";
    const confirmUnplan = toSomeday && state.detail.task.plannedOn !== null;
    const planGuard = confirmUnplan ? { date: state.detail.task.plannedOn!, expectedRevision: state.detail.task.planRevision } : null;
    const commit = (completeRemainingSubtasks: boolean, reopenForChecklist: boolean) => {
      update({ dialog: null });
      if (state.reviewEditing) {
        const { candidate, page } = state.reviewEditing;
        void execute({ command: "apply_review_action", request: {
          context: context(page.epoch), expectedGeneration: page.generation, runId: page.run.id, expectedRevision: page.run.revision,
          step: page.step, entityKind: candidate.entityKind, entityId: candidate.entityId, expectedEntityRevision: candidate.revision,
          signature: candidate.signature, action: { kind: "clarify", task: draft, completeRemainingSubtasks, reopenForChecklist, confirmStopWork, confirmUnplan, planGuard },
        } }, (ack, task) => { update({ detail: null, draft: null, conflict: null, reviewEditing: null }); done(ack, task); }, { cancelNavigationOnFailure });
        return;
      }
      void execute({ command: "update_task", request: { context: context(state.detail!.epoch),
        version: { id: state.detail!.task.id, revision: state.detail!.task.revision },
        catalogGeneration: state.detail!.generation, task: draft, completeRemainingSubtasks, reopenForChecklist, confirmStopWork, confirmUnplan, planGuard } }, done, { cancelNavigationOnFailure });
    };
    if (needsComplete || needsReopen || toSomeday || clearingWaiting) update({ dialog: { kind: "confirm",
      title: needsComplete ? `Complete task and ${remaining} remaining subtasks?` : needsReopen ? "Reopen this task to change its checklist?" : "Review work-mode consequences",
      body: `This applies the reviewed changes together, in one save. ${confirmStopWork ? "Stop started work and return to Todo. " : ""}${confirmUnplan ? `Remove the ${state.detail.task.plannedOn} plan reservation. ` : ""}${clearingWaiting ? "Clear the blocker and follow-up. " : ""}The real deadline is unchanged unless you edited it explicitly.`,
      action: needsComplete ? "Complete task and subtasks" : needsReopen ? "Reopen and save" : "Confirm mode changes and save", confirm: () => commit(needsComplete, needsReopen) } });
    else commit(false, false);
  };
  const rowNeighbours = (id: string) => {
    const rows = current.current.page?.tasks ?? [];
    const index = rows.findIndex(t => t.id === id);
    return [...rows.slice(index + 1), ...rows.slice(0, index).reverse()].map(t => t.id);
  };
  const finishTaskAction = (id: string, neighbours: string[], ack: Ack, task: TaskDetail | TaskSummary | null, stayInList = false) => {
    const state = current.current;
    if (ack.resultEpoch !== state.page?.epoch) return;
    if (!state.detail && !stayInList) {
      if (state.screen === "today") taskFocus.current = { id: neighbours[0] ?? null };
      else if (!state.page?.tasks.some(t => t.id === id))
        taskFocus.current = { id: neighbours.find(n => state.page?.tasks.some(t => t.id === n)) ?? null };
    }
    const changedAgain = task && ack.effect.kind === "task" && task.revision !== ack.effect.revision;
    update({ status: task ? `${changedAgain ? "This change committed; the task changed again. " : ""}Task is ${statusLabel[task.status]} in ${destination(task)}.` :
      "Change committed. The task no longer matches this view." });
  };
  const destination = (task: TaskDetail | TaskSummary) => task.trashedAt ? "Trash" : task.archivedAt ? "Archived" :
    task.status === "done" ? "Completed" : task.workMode === "waiting" ? "Waiting" : task.workMode === "someday" ? "Someday" : task.projectId ? "its project" : "Inbox";
  const statusAction = (task: TaskSummary, sourceEpoch: string, overrideNeighbours?: string[]) => {
    const neighbours = overrideNeighbours ?? rowNeighbours(task.id);
    navigate(() => {
      const status = task.status === "done" ? "todo" as const : "done" as const;
      const commit = (consent: boolean) => {
        update({ dialog: null });
        void execute({ command: "set_task_status", request: { context: context(sourceEpoch), version: { id: task.id, revision: task.revision }, status, completeRemainingSubtasks: consent } },
          (ack, canonical) => finishTaskAction(task.id, neighbours, ack, canonical));
      };
      const remaining = task.subtaskCount - task.completedSubtaskCount;
      if (status === "done" && remaining) update({ dialog: { kind: "confirm", title: `Complete task and ${remaining} remaining subtasks?`,
        body: task.title, action: "Complete task and subtasks", confirm: () => commit(true) } });
      else commit(false);
    });
  };
  const startTask = (task: TaskSummary, sourceEpoch: string) => navigate(() => {
    void execute({ command: "set_task_status", request: { context: context(sourceEpoch), version: { id: task.id, revision: task.revision }, status: "in_progress", completeRemainingSubtasks: false } },
      (ack, canonical) => finishTaskAction(task.id, [], ack, canonical, true));
  });
  const progressTask = (task: TaskSummary, sourceEpoch: string, expectedGeneration: number) => navigate(() => {
    void execute({ command: "mark_task_progress", request: { context: context(sourceEpoch), expectedGeneration, id: task.id, expectedRevision: task.revision } });
  });
  const lifecycle = (task: TaskDetail | TaskSummary, sourceEpoch: string, action: "archive" | "unarchive" | "trash" | "restore") => {
    const neighbours = rowNeighbours(task.id);
    const commit = () => {
      update({ dialog: null });
      void execute({ command: "set_task_lifecycle", request: { context: context(sourceEpoch), version: { id: task.id, revision: task.revision }, action } },
        (ack, canonical) => finishTaskAction(task.id, neighbours, ack, canonical));
    };
    if (action === "trash") update({ dialog: { kind: "confirm", title: "Delete this task to Trash?",
      body: `${task.title}. Its ${"subtaskCount" in task ? task.subtaskCount : task.subtasks.length} checklist items and all assignments stay recoverable.${task.plannedOn ? ` The ${task.plannedOn} plan reservation remains and still counts until explicitly removed.` : ""}`, action: "Delete to Trash", confirm: commit } });
    else commit();
  };
  const activateTask = (task: TaskSummary) => {
    const page = current.current.page;
    if (!page) return;
    const commit = () => void execute({ command: "set_task_work_mode", request: { context: context(page.epoch), expectedGeneration: page.generation,
      id: task.id, expectedRevision: task.revision, workMode: "active", waitingReason: null, followUpOn: null, confirmStopWork: false, confirmUnplan: false, planGuard: null } },
      (ack, canonical) => finishTaskAction(task.id, rowNeighbours(task.id), ack, canonical));
    navigate(() => {
      if (task.workMode === "waiting") update({ dialog: { kind: "confirm", title: "Resolve waiting?",
        body: "Clear the blocker and follow-up. Started state, deadline and plan are retained; resolving alone does not count as progress.",
        action: "Resolve waiting", confirm: () => { update({ dialog: null }); commit(); } } });
      else commit();
    });
  };
  const removeGroup = (kind: "project" | "tag", group: Group, { generation, epoch }: Catalog) => {
    update({ dialog: { kind: "confirm", title: `Remove ${kind} ${group.name}?`,
      body: `This removes ${group.affectedTasks} assignments, including completed, archived, and trashed tasks. No task is deleted.${kind === "project" ? " Open live tasks return to Inbox." : ""}`,
      action: `Remove ${kind}`, confirm: () => {
        update({ dialog: null });
        void execute({ command: kind === "project" ? "remove_project" : "remove_tag", request: { context: context(epoch), id: group.id, expectedRevision: group.revision, expectedGeneration: generation } });
      } } });
  };
  const reviewEditorAction = (action: ReviewAction) => {
    const r = current.current.reviewEditing;
    if (!r || dirtyEditor()) return;
    void execute({ command: "apply_review_action", request: { context: context(r.page.epoch), expectedGeneration: r.page.generation,
      runId: r.page.run.id, expectedRevision: r.page.run.revision, step: r.page.step, entityKind: r.candidate.entityKind,
      entityId: r.candidate.entityId, expectedEntityRevision: r.candidate.revision, signature: r.candidate.signature, action } },
      () => update({ detail: null, draft: null, estimateDraft: "", conflict: null, reviewEditing: null }));
  };
  const returnFromEditor = () => {
    if (current.current.busy || current.current.pending?.unknown || acknowledged.current) return;
    const leave = () => update({ detail: null, draft: null, estimateDraft: "", conflict: null, pending: null, reviewEditing: null });
    if (dirtyEditor()) update({ dialog: { kind: "editorDirty", next: leave } }); else leave();
  };
  const changeQuery = (patch: Partial<Query>) => {
    if (patch.search !== undefined && searchTimer.current !== null) {
      window.clearTimeout(searchTimer.current); searchTimer.current = null;
    }
    const leavesView = (patch.view !== undefined && patch.view !== current.current.query.view) ||
      (patch.projectId !== undefined && patch.projectId !== current.current.query.projectId);
    const apply = () => {
      const query = { ...current.current.query, ...patch, cursor: null };
      if (leavesView) {
        if (query.view !== "waiting") query.followUp = "any";
        if (["inbox", "waiting", "someday"].includes(query.view)) query.workModes = [];
        if (query.view === "someday" && query.status === "in_progress") query.status = null;
        if (query.view === "waiting") query.sort = "follow_up";
      }
      if (query.view === "completed" || (openOnlyView(query.view) && query.status === "done")) query.status = null;
      if ((historicalView(query.view) && query.due === "overdue") || (!historicalView(query.view) && query.due === "past")) query.due = "any";
      update({ query, detail: null, draft: null, estimateDraft: "", pending: null, reviewEditing: null });
      void refresh(query);
    };
    if (leavesView) { navigate(apply); return; }
    if (acknowledged.current || current.current.busy === "save" || current.current.busy === "files" || current.current.pending?.unknown) return;
    if (dirtyEditor() || current.current.otherDirty) update({ dialog: { kind: "dirty", next: apply } });
    else apply();
  };
  const saveAndContinue = (next: () => void) => {
    if (current.current.otherDirty) return;
    update({ dialog: null });
    const afterEditor = () => {
      if (current.current.capture) submitCapture(next, true);
      else next();
    };
    if (dirtyEditor()) saveEditor(afterEditor, true); else afterEditor();
  };
  const reconcileEditor = async () => {
      const state = current.current;
      if (!state.conflict) return;
      let reviewed = state.reviewEditing;
      if (reviewed) {
        try {
          let page = await m3Api.review(reviewed.page.run.id, reviewed.page.step);
          const generation = page.generation, epoch = page.epoch;
          let candidate = page.candidates.find(c => c.entityKind === reviewed!.candidate.entityKind && c.entityId === reviewed!.candidate.entityId);
          while (!candidate && page.nextCursor) {
            page = await m3Api.review(reviewed.page.run.id, reviewed.page.step, "", page.nextCursor);
            if (page.generation !== generation || page.epoch !== epoch) break;
            candidate = page.candidates.find(c => c.entityKind === reviewed!.candidate.entityKind && c.entityId === reviewed!.candidate.entityId);
          }
          if (!candidate || page.run.step !== page.step || page.run.state !== "open" ||
            page.epoch !== state.conflict.epoch || page.generation !== state.conflict.generation) {
            update({ status: "The review or candidate changed again. Your draft is retained. Close the editor and resume the current review before applying another action." });
            return;
          }
          reviewed = { candidate, page };
        } catch (e) { update({ error: safeError(e, false), status: "Your draft is retained; the current review could not be read." }); return; }
      }
      update({ detail: state.conflict, catalog: state.conflict.catalog, conflict: null, pending: null, error: null, reviewEditing: reviewed });
  };
  const discard = (next: () => void) => {
    update({ dialog: null, capture: "", captureValidation: null, groupValidation: null, draft: current.current.detail ? editable(current.current.detail.task) : null,
      estimateDraft: current.current.detail ? current.current.detail.task.estimateMinutes?.toString() ?? "" : "",
      conflict: null, pending: null, otherDirty: false, componentKey: current.current.componentKey + 1 });
    next();
  };
  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    void windowApi.onClose(requestClose).then(stop => {
      if (disposed) stop(); else { unlisten.current = stop; update({ windowReady: true }); }
    }).catch((e: unknown) => { if (!disposed) update({ windowError: safeError(e, false) }); });
    void refresh();
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.altKey || e.metaKey) return;
      if (e.ctrlKey && e.key.toLowerCase() === "s") { e.preventDefault(); if (!current.current.dialog) saveEditor(); }
      if (e.ctrlKey && e.key.toLowerCase() === "n") {
        e.preventDefault(); if (!current.current.dialog) focusBrowse("capture");
      }
      if (e.ctrlKey && e.key.toLowerCase() === "f") { e.preventDefault(); if (!current.current.dialog) focusBrowse("search"); }
      if (e.key === "Escape" && current.current.detail && !current.current.dialog) { e.preventDefault(); returnFromEditor(); }
    };
    const rollover = (timerOnly: boolean) => {
      const s = current.current;
      if (s.busy || s.pending || acknowledged.current || s.dialog) return;
      const dateChanged = !!s.page && localToday() !== s.page.localDate;
      if (timerOnly && !dateChanged) return;
      if (!dateChanged && (dirtyEditor() || (s.page?.tasks.length ?? 0) > 100)) return;
      void refresh();
    };
    const onFocus = () => rollover(false);
    const onVisible = () => { if (document.visibilityState === "visible") rollover(false); };
    const timer = window.setInterval(() => rollover(true), 60000);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    document.addEventListener("keydown", key);
    return () => {
      disposed = true; mounted.current = false; sequence.current++;
      current.current = { ...current.current, busy: null, windowReady: false };
      unlisten.current?.(); unlisten.current = null;
      document.removeEventListener("keydown", key); window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible); window.clearInterval(timer);
      if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    };
  }, []);
  useEffect(() => { if (model.page && !model.detail && !model.dialog && model.screen === "browse") captureInput.current?.focus(); }, [model.windowReady, model.page === null]);
  useEffect(() => {
    const id = model.detail?.task.id ?? null;
    const closedEditor = !!previousDetail.current && !id;
    if (closedEditor) restoreBrowseFocus.current = true;
    previousDetail.current = id;
    if (closedEditor && model.screen !== "browse" && !model.busy && !model.dialog) {
      const invoker = detailInvoker.current;
      if (invoker?.isConnected && !invoker.matches(":disabled")) invoker.focus();
      else document.querySelector<HTMLElement>("h1")?.focus();
    }
    if (id || model.screen !== "browse") { restoreBrowseFocus.current = false; restoreSearchFocus.current = false; }
    if (restoreBrowseFocus.current && model.page && !model.busy && !model.dialog) {
      const invoker = detailInvoker.current;
      if (restoreSearchFocus.current) searchInput.current?.focus();
      else if (invoker?.isConnected && !invoker.matches(":disabled")) invoker.focus();
      else captureInput.current?.focus();
      restoreBrowseFocus.current = false;
      restoreSearchFocus.current = false;
    }
  }, [model.detail?.task.id, model.screen, model.busy, model.dialog, model.page === null]);
  useEffect(() => {
    if (!taskFocus.current || model.busy || model.dialog) return;
    const id = taskFocus.current.id;
    const target = id ? document.querySelector<HTMLElement>(`[data-task-id="${id}"] .title-button`) : null;
    (target ?? document.querySelector<HTMLElement>("h1"))?.focus();
    taskFocus.current = null;
  }, [model.busy, model.dialog, model.status]);
  const frozen = !!model.busy || !!acknowledged.current || !!model.pending?.unknown || !model.windowReady || !!model.windowError ||
    (!!model.error && hardStops.has(model.error.code));
  useEffect(() => trackFocus(), []);
  const wasFrozen = useRef(frozen);
  useEffect(() => {
    if (wasFrozen.current && !frozen && !model.dialog) restoreFocus();
    wasFrozen.current = frozen;
  }, [frozen]);
  const shownScreen = useRef(model.screen);
  useEffect(() => {
    if (shownScreen.current === model.screen) return;
    shownScreen.current = model.screen;
    if (!document.activeElement || document.activeElement === document.body) focusHeading();
  }, [model.screen]);
  const searchDisabled = (frozen && model.busy !== "load") || !!acknowledged.current || !!model.pending?.unknown ||
    !model.windowReady || !!model.windowError || (!!model.error && hardStops.has(model.error.code));
  const editorDirty = !!model.draft && !!model.detail && (
    model.estimateDraft !== (model.detail.task.estimateMinutes?.toString() ?? "") ||
    JSON.stringify(editable(model.draft)) !== JSON.stringify(editable(model.detail.task)));
  const heading = model.screen === "browse" ? model.query.view === "project"
    ? model.catalog?.projects.find(g => g.id === model.query.projectId)?.name ?? "Project" : viewLabels[model.query.view]
    : screenLabels[model.screen];
  const search = (value: string) => {
    if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    searchTimer.current = null;
    changeQuery({ search: value });
  };
  const scheduleSearch = (value: string) => {
    if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    searchTimer.current = null;
    if (!searchComposing.current)
      searchTimer.current = window.setTimeout(() => { searchTimer.current = null; changeQuery({ search: value }); }, 150);
  };
  const clear = () => {
    if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    searchTimer.current = null;         setSearchDraft(""); setPlannedDateInput(null);
    changeQuery({ ...initialQuery, view: model.query.view, projectId: model.query.projectId, sort: model.query.view === "upcoming" ? "due" : model.query.view === "waiting" ? "follow_up" : "newest" });
  };
  const clearFilters = () => {
    setPlannedDateInput(null);
    changeQuery({ status: null, importance: null, filterProjectId: null, tagIds: [], due: "any", workModes: [], planned: { kind: "any" }, followUp: "any" });
  };
  const liveStatus = model.busy === "load" ? model.page ? "Refreshing your tasks..." : "Opening your tasks..." :
    model.busy === "detail" ? "Opening task details..." : model.status;
  const isInlineCapture = captureInline(model.screen, model.query.view);
  const captureVisible = isInlineCapture || todayCaptureOpen || !!model.capture || !!model.captureValidation || model.error?.field === "title";
  const todayActiveDate = todayDate ?? model.page?.localDate ?? localToday();
  const openDailyReview = model.planning?.reviewRuns.some(r => r.kind === "daily" && r.state === "open") ?? false;
  const openWeeklyReview = model.planning?.reviewRuns.some(r => r.kind === "weekly" && r.state === "open") ?? false;
  const todayPlannedCount = todayCount;
  const showHeaderWip = !!model.planning && ((model.screen === "browse" && !historicalView(model.query.view)) || model.screen === "daily" || model.screen === "weekly");
  const headerSubtitle = model.screen === "today" && model.page
    ? `${weekdayName(todayActiveDate, uiLocale)}, ${shortDate(todayActiveDate, todayActiveDate, uiLocale)}`
    : model.screen === "projects" && model.catalog
      ? `${model.catalog.projects.length} ${model.catalog.projects.length === 1 ? "project" : "projects"}`
      : model.screen === "groups" ? "Assignments only · never deletes tasks"
        : model.screen === "settings" ? "Advisory defaults · never quotas"
          : model.screen === "backup" ? "Plaintext v2 JSON · Local device"
            : null;
  const wipTooltip = model.planning
    ? `Global WIP: ${model.planning.wip.count} started (${model.planning.wip.waitingCount} waiting) · ${model.planning.wip.limit === null ? "Warning off" : `advisory limit ${model.planning.wip.limit}`}. Warnings never block work.`
    : "";
  const renderQuickCaptureButton = () => !isInlineCapture && model.page && (
    <button ref={captureToggle} type="button" className="compact" disabled={frozen}
      aria-expanded={captureVisible} aria-controls="today-capture-slot"
      onClick={() => {
        if (captureVisible && !model.capture && model.error?.field !== "title") setTodayCaptureOpen(false);
        else { focusCaptureAfterOpen.current = true; setTodayCaptureOpen(true); }
      }}>
      <Icon name="plus" />Quick capture <kbd aria-hidden="true">Ctrl+N</kbd>
    </button>
  );
  useEffect(() => {
    if (!focusCaptureAfterOpen.current || !captureVisible) return;
    focusCaptureAfterOpen.current = false;
    captureInput.current?.focus();
  }, [captureVisible, todayCaptureOpen]);
  const latestRow = useRef<RowActions | null>(null);
  latestRow.current = {
    complete: task => statusAction(task, model.page!.epoch),
    open: task => navigate(() => void loadDetail(task.id)),
    restore: task => { const epoch = model.page!.epoch; navigate(() => lifecycle(task, epoch, "restore")); },
    archive: task => { const epoch = model.page!.epoch; navigate(() => lifecycle(task, epoch, "archive")); },
    activate: task => activateTask(task),
    plan: task => openPlanner(model.page!.localDate, task.id),
  };
  // Stable identity so memoized rows skip re-rendering while the capture field or other state changes.
  const rowActions = useMemo<RowActions>(() => ({
    complete: task => latestRow.current!.complete(task), open: task => latestRow.current!.open(task),
    restore: task => latestRow.current!.restore(task), archive: task => latestRow.current!.archive(task),
    activate: task => latestRow.current!.activate(task), plan: task => latestRow.current!.plan(task),
  }), []);
  const confirm: M3Props["confirm"] = (title, body, action, commit) => update({ dialog: { kind: "confirm", title, body, action, confirm: () => { update({ dialog: null }); commit(); } } });
  const m3Props: M3Props = { frozen, active: !model.detail && !model.dialog, generation: model.page?.generation ?? 1, onDirty: otherDirty => update({ otherDirty }),
    onEditDraft: () => { if (!mutationGate.current && !acknowledged.current && current.current.busy !== "save" && !current.current.pending?.unknown) update({ pending: null, error: null }); },
    confirm, onMutation: (intent, done) => void execute(intent, done), onEdit: id => void loadDetail(id) };
  const renderEditor = () => model.detail && model.draft && model.catalog && <TaskEditor detail={model.detail} draft={model.draft} catalog={model.catalog}
    today={model.page?.localDate ?? localToday()} reviewMode={!!model.reviewEditing} estimateText={model.estimateDraft}
    onEstimateText={value => update({ estimateDraft: value, draft: { ...model.draft!, estimateMinutes: value === "" ? null : /^\d+$/.test(value) ? Number(value) : Number.NaN }, pending: null, editorValidation: null, error: null })}
    frozen={frozen} dirty={editorDirty} validation={model.editorValidation} conflict={model.conflict}
    onChange={draft => update({ draft, pending: null, editorValidation: null, error: null })}
    onSave={() => saveEditor()} onCancel={returnFromEditor}
    onLifecycle={action => model.reviewEditing ? action === "archive" && reviewEditorAction({ kind: "archive" }) : lifecycle(model.detail!.task, model.detail!.epoch, action)}
    onPlan={model.reviewEditing ? undefined : () => openPlanner(model.detail!.task.plannedOn ?? model.page!.localDate, model.detail!.task.id)}
    onProgress={() => model.reviewEditing ? reviewEditorAction({ kind: "progress" }) : void execute({ command: "mark_task_progress", request: { context: context(model.detail!.epoch), expectedGeneration: model.detail!.generation, id: model.detail!.task.id, expectedRevision: model.detail!.task.revision } })}
    onReload={() => confirm("Discard your draft and reload?", "Your saved task is unchanged by discarding this draft.", "Discard and reload", () => void loadDetail(model.detail!.task.id, model.reviewEditing))}
    onReconcile={() => confirm("Reapply this draft against the current saved version?",
      "You have reviewed both versions. Saving next uses the current revision and fresh choices, not a forced overwrite.",
      "Use current revision for reviewed draft", () => void reconcileEditor())} />;
  return <>
    <div className="app-shell">
      <Sidebar frozen={frozen} screen={model.screen} view={model.query.view} projectId={model.query.projectId}
        totals={model.page?.viewTotals} projects={model.catalog?.projects ?? []}
        todayCount={todayPlannedCount} openReviews={{ daily: openDailyReview, weekly: openWeeklyReview }}
        onScreen={selectScreen} onView={selectView} />
      <main className="work-area"><header className={`page-header${model.screen === "today" ? " is-today" : ""}${model.screen === "planning" ? " is-planner" : ""}`}>
        <div className="page-title-group">
          <h1 tabIndex={-1}>{heading}</h1>
          {headerSubtitle && <span className="page-subtitle" title={model.screen === "today" ? todayActiveDate : undefined}>{headerSubtitle}</span>}
        </div>
        <div className="header-actions"><p className="status-line" role="status" aria-live="polite">
          {model.busy === "load" || model.busy === "detail" ? <Icon name="spinner" className="spinner" /> : liveStatus === savedStatus ? <Icon name="success" className="status-ok" /> : null}{liveStatus}</p>
          {showHeaderWip && model.planning && <div className={`wip-pill ${model.planning.wip.overLimit ? "is-warning" : "is-quiet"}`} title={wipTooltip}>
            {model.planning.wip.overLimit && <Icon name="warning" />}
            <span aria-hidden="true">WIP {model.planning.wip.count}{model.planning.wip.limit !== null ? ` / ${model.planning.wip.limit}` : ""}</span>
            <p className={`wip-line sr-only ${model.planning.wip.overLimit ? "warning-text" : "helper"}`}>
              Global WIP: {model.planning.wip.count} started ({model.planning.wip.waitingCount} waiting) · {model.planning.wip.limit === null ? "Warning off" : `advisory limit ${model.planning.wip.limit}`}. Warnings never block work.
            </p>
          </div>}
          {model.screen === "today" && model.page && <div className="today-header-actions">
            {renderQuickCaptureButton()}
            <button type="button" className="compact" disabled={frozen} onClick={() => selectScreen("daily")}>
              <Icon name="review" />{openDailyReview ? "Resume daily review" : "Daily review"}
            </button>
            <button type="button" className="primary compact" disabled={frozen} onClick={() => openPlanner(todayActiveDate)}>Plan day</button>
          </div>}
          {model.screen !== "today" && !isInlineCapture && model.page && <div className="today-header-actions">
            {renderQuickCaptureButton()}
            {model.screen === "projects" && <button type="button" className="compact" disabled={frozen} onClick={() => selectScreen("groups")}>
              <Icon name="tag" />Manage projects
            </button>}
          </div>}
          <button type="button" className="icon subtle" aria-label="Keyboard shortcuts" title="Keyboard shortcuts" onClick={() => update({ dialog: { kind: "shortcuts" } })}><Icon name="keyboard" /></button></div></header>
        {model.windowError && <section className="notice calm-notice" role="alert">
          <div className="calm-notice-head">
            <span className="calm-notice-icon" aria-hidden="true"><Icon name="error" /></span>
            <div className="calm-notice-copy">
              <h2>Window safety check failed</h2>
              <p>Cue couldn't prepare or close its window safely. Reopen Cue before making changes.</p>
            </div>
          </div>
          <details className="support-details"><summary>Technical details</summary><p>Diagnostic ID: {model.windowError.diagnosticId}</p></details>
        </section>}
        {model.error && <section className={`notice calm-notice ${model.stale || model.pending?.unknown ? "warning" : ""}${model.pending ? " has-pending-actions" : ""}`} role="alert">
          <div className="calm-notice-head">
            <span className="calm-notice-icon" aria-hidden="true"><Icon name={model.stale || model.pending?.unknown ? "warning" : "error"} /></span>
            <div className="calm-notice-copy">
              <h2>{model.savedButStale
                ? acknowledged.current?.ack.effect.kind === "import"
                  ? "Your restore committed, but the view could not refresh."
                  : "Your change was saved, but the view could not refresh."
                : model.pending?.unknown
                  ? model.pending.intent.command === "apply_import" ? "We couldn't confirm the restore." : "We couldn't confirm this change."
                  : hardStops.has(model.error.code) ? "Cue couldn't safely open this data."
                    : model.stale ? "Couldn't refresh. Showing the last successful result."
                      : model.pending?.intent.command === "apply_import" ? "The import did not commit. Your prior data is unchanged."
                        : "This action couldn't finish. Your draft is still here."}</h2>
              <p>{messages[model.error.code]}</p>
              {hardStops.has(model.error.code) && <p>Preserve your data folder and sidecars. Cue won't reset, downgrade, or silently skip invalid records.</p>}
              {model.pending?.unknown && <p>Keep this exact intent unchanged. Check its receipt or retry the same operation, never a new one.</p>}
            </div>
          </div>
          <details className="support-details"><summary>Technical details</summary>
            <div className="support-details-body">
              <dl><dt>Code</dt><dd>{model.error.code}</dd>
                <dt>Write outcome</dt><dd>{model.pending?.unknown ? "unknown" : model.error.writeOutcome}</dd>
                <dt>Diagnostic ID</dt><dd>{model.error.diagnosticId}</dd>
                {model.error.field && <><dt>Field</dt><dd>{model.error.field}</dd></>}
                {model.error.jsonPointer !== undefined && <><dt>JSON path</dt><dd>{model.error.jsonPointer || "(document)"}</dd></>}
                {!!model.error.additionalIssues && <><dt>Additional issues</dt><dd>{model.error.additionalIssues}</dd></>}
                {model.error.details?.databasePath && <><dt>Data location</dt><dd>{model.error.details.databasePath}</dd></>}
              </dl>
              <button type="button" className="compact subtle" onClick={() => {
                const err = model.error!;
                const lines = [`Code: ${err.code}`, `Write outcome: ${model.pending?.unknown ? "unknown" : err.writeOutcome}`,
                  `Diagnostic ID: ${err.diagnosticId}`,
                  err.field ? `Field: ${err.field}` : null,
                  err.jsonPointer !== undefined ? `JSON path: ${err.jsonPointer || "(document)"}` : null,
                  err.details?.databasePath ? `Data location: ${err.details.databasePath}` : null].filter(Boolean).join("\n");
                void navigator.clipboard?.writeText(lines).then(() => { setCopiedError(true); window.setTimeout(() => setCopiedError(false), 2000); }).catch(() => {});
              }}><Icon name={copiedError ? "check" : "copy"} />{copiedError ? "Copied" : "Copy"}</button>
            </div>
          </details>
        </section>}
        {model.savedButStale && acknowledged.current && <button className="primary compact" disabled={!!model.busy || !!model.windowError || !model.windowReady}
          onClick={() => { const saved = acknowledged.current!; void settle(saved.ack, saved.done); }}>Refresh saved change</button>}
        {model.pending && <div className="actions pending-actions">
          <button className={model.pending.unknown ? "primary compact" : "compact subtle"} disabled={!!model.busy} onClick={() => void checkOperation()}>Check operation</button>
          <button className={!model.pending.unknown ? "primary compact" : "compact"} disabled={!!model.busy || !!model.conflict || !model.windowReady || (!model.pending.unknown && !!model.error && staleIntentCodes.has(model.error.code))} onClick={() => {
            const pending = current.current.pending!;
            void execute(pending.intent, pending.done, { safeRetry: true, cancelNavigationOnFailure: pending.cancelNavigationOnFailure });
          }}>Retry same operation</button>
          {!model.pending.unknown && <button className="compact subtle" disabled={!!model.busy} onClick={() => update({ pending: null, error: null })}>Keep editing</button>}
        </div>}
        {model.undo && !model.pending?.unknown && <div className="undo-message" role="status"><span>Task moved to Trash. Any plan reservation remains and still counts until explicitly removed.</span>
          <span className="undo-actions"><button disabled={frozen} onClick={() => {
            const undo = current.current.undo!;
            void execute({ command: "set_task_lifecycle", request: { context: { operationId: crypto.randomUUID(), requestEpoch: undo.epoch },
              version: { id: undo.id, revision: undo.revision }, action: "restore" } }, (ack, canonical) => {
                update({ undo: null }); finishTaskAction(undo.id, [], ack, canonical);
              });
          }}>Undo delete</button><button disabled={frozen} onClick={() => update({ undo: null })}>Dismiss</button></span></div>}
        {!model.page && !model.busy && <button disabled={frozen} onClick={() => void refresh()}>Retry opening tasks</button>}
        <div id="today-capture-slot" className="today-capture-slot" hidden={!captureVisible}
          onKeyDown={e => {
            if (e.key === "Escape" && !isInlineCapture && !model.capture && !model.captureValidation && model.error?.field !== "title") {
              e.preventDefault(); e.stopPropagation(); setTodayCaptureOpen(false); captureToggle.current?.focus();
            }
          }}>
          <CaptureBar inputRef={captureInput} composing={composing} value={model.capture} invalid={!!model.captureValidation || model.error?.field === "title"}
            error={model.captureValidation}
            inputDisabled={!model.page || !model.windowReady || !!model.windowError || (!!model.error && hardStops.has(model.error.code))}
            readOnly={model.busy === "save" || !!acknowledged.current || !!model.pending?.unknown} submitDisabled={frozen || !model.page}
            onChange={value => { if (model.busy !== "save" && !model.pending?.unknown) update({ capture: value, captureValidation: null, pending: null, error: null }); }}
            onPaste={e => {
              const el = e.currentTarget; const next = model.capture.slice(0, el.selectionStart ?? 0) + e.clipboardData.getData("text") + model.capture.slice(el.selectionEnd ?? model.capture.length);
              const code = titleError(next); if (code === "TITLE_CONTROL_CHARACTER" || code === "TITLE_INVALID_UNICODE") {
                e.preventDefault(); update({ captureValidation: messages[code] });
              }
            }}
            onSubmit={() => submitCapture()} />
        </div>
        {model.screen === "browse" && <div className={`workspace-grid ${model.detail ? "has-editor" : ""}`}>
          <section className="browse" aria-label="Browse tasks" aria-busy={model.busy === "load"}>
            <BrowseControls query={model.query} catalog={model.catalog} today={model.page?.localDate ?? localToday()} frozen={frozen}
              searchDisabled={searchDisabled} searchDraft={searchDraft} searchInput={searchInput} searchComposing={searchComposing} plannedDateInput={plannedDateInput}
              onSearchInput={value => { setSearchDraft(value); scheduleSearch(value); }}
              onSearchCompositionStart={() => { searchComposing.current = true; scheduleSearch(searchDraft); }}
              onSearchCompositionEnd={value => { searchComposing.current = false; scheduleSearch(value); }}
              onSearchSubmit={() => { if (!searchComposing.current) search(searchDraft); }}
              onSearchClear={() => { setSearchDraft(""); search(""); searchInput.current?.focus(); }}
              onSearchAll={() => changeQuery({ view: "all", projectId: null, search: searchDraft })}
              onQuery={changeQuery} onPlannedInput={setPlannedDateInput} onClearFilters={clearFilters} onClearAll={clear}
              onRefresh={() => void refresh()} />
            <BrowseList page={model.page} query={model.query} catalog={model.catalog} loading={model.busy === "load"} stale={model.stale} frozen={frozen}
              filtered={isFiltered(model.query)} selectedId={model.detail?.task.id ?? null} actions={rowActions}
              onLoadMore={() => void refresh({ ...model.query, cursor: model.page!.nextCursor }, true)} />
          </section>
          {renderEditor()}
        </div>}
        {model.screen === "today" && model.page && <div className={`workspace-grid ${model.detail ? "has-editor" : ""}`}>
          <Today date={model.page.localDate} generation={model.page.generation} frozen={frozen} inShell
            catalog={model.catalog} selectedId={model.detail?.task.id ?? null}
            onDateChange={setTodayDate} onPlannedCount={setTodayCount}
            onEdit={id => navigate(() => void loadDetail(id))} onPlan={openPlanner}
            onDailyReview={() => selectScreen("daily")}
            onComplete={(task, epoch, neighbours) => statusAction(task, epoch, neighbours)}
            onStart={startTask} onProgress={progressTask} />
          {renderEditor()}
        </div>}
        {model.screen !== "browse" && model.screen !== "today" && renderEditor()}
        {model.page && model.screen !== "today" && <div hidden={!!model.detail}>
          {model.screen === "planning" && <Planner key={model.componentKey} {...m3Props} inShell catalog={model.catalog} date={model.planDate ?? model.page.localDate} initialTaskId={model.planTaskId} onCancel={() => selectScreen("today")} />}
          {model.screen === "settings" && model.planning && <PlanningSettings key={model.componentKey} {...m3Props} inShell wip={model.planning.wip} settings={model.planning.settings} epoch={model.page.epoch} onCancel={() => selectScreen("today")} />}
          {(model.screen === "daily" || model.screen === "weekly") && <Review key={model.componentKey} {...m3Props} inShell catalog={model.catalog} date={model.page.localDate} kind={model.screen}
            onClarify={value => { void loadDetail(value.candidate.entityId, value); }} onCapture={() => focusBrowse("capture")} onPause={() => selectScreen("today")}
            onOpenProject={id => selectView("project", id)} onPlanDay={date => openPlanner(date)} />}
        </div>}
        {model.screen === "projects" && model.catalog && <section className="projects-screen" aria-label="Projects directory">
          <p className="helper">Counts are all live open/completed tasks, independent of task search.</p>
          {model.catalog.projects.length === 0 && <p className="empty">No projects yet. Create one in Manage groups.</p>}
          <ul className="project-list">{model.catalog.projects.map(g => {
            const totalLive = g.openTasks + g.completedTasks;
            const pct = totalLive > 0 ? Math.round((g.completedTasks / totalLive) * 100) : 0;
            const stalled = g.actionableTasks === 0;
            return <li className={`card project-card${stalled ? " is-stalled" : ""}`} key={g.id}>
              <div className="project-card-head">
                <button className="project-link" disabled={frozen} onClick={() => selectView("project", g.id)}><Icon name="project" /><bdi>{g.name}</bdi></button>
                {stalled && <span className="project-warn-pill warning-text"><Icon name="warning" />No actionable next action</span>}
              </div>
              <div className="project-progress-row">
                <div className="project-progress-track" aria-hidden="true"><div className="project-progress-fill" style={{ width: `${pct}%` }} /></div>
                <span className="project-progress-pct">{pct}% done</span>
              </div>
              <p className="project-stats">{g.openTasks} open · {g.completedTasks} completed · {g.actionableTasks} actionable · {g.waitingTasks} waiting</p>
            </li>;
          })}</ul>
        </section>}
        {model.screen === "groups" && model.catalog && <Groups key={model.componentKey} inShell catalog={model.catalog} frozen={frozen}
          serverError={model.groupValidation}
          onDirty={otherDirty => update({ otherDirty })} onRemove={removeGroup}
          onClearPending={() => { if (!current.current.pending?.unknown) update({ pending: null, error: null, groupValidation: null }); }}
          onSave={(kind, id, name, expectedRevision, epoch, done) => void execute({ command: kind === "project" ? "save_project" : "save_tag",
            request: { context: context(epoch), id, name, expectedRevision } }, done)} />}
        {model.screen === "backup" && model.page && <Backup key={model.componentKey} inShell generation={model.page.generation} frozen={frozen && model.busy !== "files"}
          onDirty={otherDirty => update({ otherDirty })} onBusy={busy => update({ busy: busy ? "files" : null })}
          onClearPending={() => { if (!current.current.pending?.unknown) update({ pending: null, error: null }); }}
          onMutation={(intent, done) => void execute(intent, done)} />}
      </main>
    </div>
    {model.dialog?.kind === "shortcuts" && <Modal title="Keyboard shortcuts" onCancel={() => update({ dialog: null })}>
      <dl className="shortcut-list">
        <dt><kbd>Ctrl</kbd> + <kbd>N</kbd></dt><dd>Add a task. Jumps to the capture field.</dd>
        <dt><kbd>Ctrl</kbd> + <kbd>F</kbd></dt><dd>Search the current view.</dd>
        <dt><kbd>Ctrl</kbd> + <kbd>S</kbd></dt><dd>Save the open task, plan or settings.</dd>
        <dt><kbd>Esc</kbd></dt><dd>Close the open task and go back to the list. Unsaved edits ask first.</dd>
      </dl>
      <div className="dialog-actions"><button data-safe-focus className="primary" onClick={() => update({ dialog: null })}>Close</button></div></Modal>}
    {model.dialog?.kind === "confirm" && <Modal title={model.dialog.title} onCancel={() => update({ dialog: null })}>
      <p><bdi>{model.dialog.body}</bdi></p><div className="dialog-actions"><button data-safe-focus onClick={() => update({ dialog: null })}>Cancel</button>
        <button className="danger" onClick={model.dialog.confirm}>{model.dialog.action}</button></div></Modal>}
    {model.dialog?.kind === "dirty" && <Modal title="Save your changes before leaving?" onCancel={() => update({ dialog: null })}>
      <p>Your capture and editor drafts are only in memory. No silent save or discard.</p>
      {model.otherDirty && <p>Finish the active plan, settings, group edit or import preview first, or explicitly discard it.</p>}
      <div className="dialog-actions"><button data-safe-focus className="primary" onClick={() => update({ dialog: null })}>Keep editing</button>
        <button onClick={() => discard((model.dialog as Extract<Dialog, { kind: "dirty" }>).next)}>Discard changes</button>
        <button disabled={model.otherDirty} onClick={() => saveAndContinue((model.dialog as Extract<Dialog, { kind: "dirty" }>).next)}>Save and continue</button></div></Modal>}
    {model.dialog?.kind === "editorDirty" && <Modal title="Save your task edits before returning?" onCancel={() => update({ dialog: null })}>
      <p>Your independent capture and planner drafts will be kept. Only these task edits are affected.</p>
      <div className="dialog-actions"><button data-safe-focus onClick={() => update({ dialog: null })}>Keep editing</button>
        <button onClick={() => { const next = (model.dialog as Extract<Dialog, { kind: "editorDirty" }>).next; update({ dialog: null, pending: null }); next(); }}>Discard changes</button>
        <button onClick={() => { const next = (model.dialog as Extract<Dialog, { kind: "editorDirty" }>).next; update({ dialog: null }); saveEditor(next, true); }}>Save task and return</button></div>
    </Modal>}
    {model.dialog?.kind === "close" && <Modal title={model.pending?.unknown ? "This change hasn't been confirmed." : model.busy === "save" || model.busy === "files" ? "An operation is still in progress." : "Save your changes before closing?"}
      onCancel={() => update({ dialog: null })}>
      <p>{model.pending?.unknown || model.busy === "save" || model.busy === "files"
        ? "Stay open to resolve the result. Closing may lose the memory-only intent. Reopen and inspect saved data and recovery receipts before repeating it."
        : "Closing discards unsaved drafts, not saved tasks. Drafts cannot survive a process crash."}</p>
      <div className="dialog-actions"><button data-safe-focus className="primary" onClick={() => update({ dialog: null })}>Keep open</button>
        {!model.busy && !model.pending?.unknown && !model.otherDirty && <button onClick={() => saveAndContinue(() => void close())}>Save and close</button>}
        <button className="danger" onClick={() => void close()}>Close anyway</button></div></Modal>}
  </>;
}

function localToday(): string {
  const now = new Date();
  return `${String(now.getFullYear()).padStart(4, "0")}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

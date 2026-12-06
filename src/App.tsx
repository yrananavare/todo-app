import { useEffect, useRef, useState } from "react";
import { CloseGuard } from "./components/CloseGuard";
import { TaskList } from "./components/TaskList";
import { messages, safeError, tasksApi, type AppError, type CreateRequest, type Task } from "./lib/tasks";
import { normalizeTitle, titleError, type TitleCode } from "./lib/title";
import { windowApi } from "./lib/window";
import "./styles.css";

type Attempt = { request: CreateRequest; unresolved: boolean };
type Model = {
  tasks: Task[] | null;
  ready: boolean;
  draft: string;
  busy: "load" | "save" | null;
  attempt: Attempt | null;
  error: AppError | null;
  errorOperation: "read" | "write";
  validation: TitleCode | null;
  status: string;
  closeDialog: boolean;
  windowError: AppError | null;
  windowReady: boolean;
};
const hardStops = new Set(["SCHEMA_TOO_NEW", "SCHEMA_UNRECOGNIZED", "DATABASE_CORRUPT", "DATABASE_INVALID_DATA"]);
const initial: Model = {
  tasks: null, ready: false, draft: "", busy: null, attempt: null,
  error: null, errorOperation: "read", validation: null, status: "",
  closeDialog: false, windowError: null, windowReady: false,
};

export default function App() {
  const [model, setModel] = useState<Model>(initial);
  const current = useRef(model);
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const operation = useRef(0);
  const mounted = useRef(false);
  const closeUnlisten = useRef<(() => void) | null>(null);
  const closing = useRef(false);
  const update = (patch: Partial<Model>) => {
    current.current = { ...current.current, ...patch };
    setModel(current.current);
  };
  const focusCapture = () => { if (!current.current.closeDialog) input.current?.focus(); };
  const close = async () => {
    if (closing.current) return;
    closing.current = true;
    try { await windowApi.close(); }
    catch (error: unknown) {
      closeUnlisten.current?.();
      closeUnlisten.current = null;
      update({ windowError: safeError(error, false), windowReady: false, closeDialog: false });
    } finally {
      closing.current = false;
    }
  };
  const requestClose = () => {
    const state = current.current;
    if (state.draft || state.attempt || state.busy === "save") update({ closeDialog: true });
    else void close();
  };
  const load = async (manual = false) => {
    if (current.current.busy || current.current.attempt?.unresolved) return;
    const token = ++operation.current;
    update({ busy: "load", status: "", error: null });
    try {
      const tasks = await tasksApi.list();
      if (!mounted.current || token !== operation.current) return;
      const attempt = current.current.attempt?.unresolved ? current.current.attempt : null;
      update({
        tasks, ready: true, busy: null, error: null, attempt,
        status: manual ? "Your Inbox is up to date." : "",
      });
    } catch (error: unknown) {
      if (!mounted.current || token !== operation.current) return;
      const safe = safeError(error, false);
      update({
        busy: null,
        ready: hardStops.has(safe.code) ? false : current.current.tasks !== null,
        error: safe,
        errorOperation: "read",
      });
    }
  };
  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    void windowApi.onClose(requestClose).then(stop => {
      if (disposed) { stop(); return; }
      closeUnlisten.current = stop;
      update({ windowReady: true });
    }).catch((error: unknown) => {
      if (!disposed) update({ windowError: safeError(error, false) });
    });
    void load(false);
    const keyboard = (event: KeyboardEvent) => {
      if (event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey && event.key.toLowerCase() === "n" && !current.current.closeDialog) {
        event.preventDefault();
        input.current?.focus();
      }
    };
    document.addEventListener("keydown", keyboard);
    return () => {
      disposed = true;
      mounted.current = false;
      closing.current = false;
      operation.current++;
      current.current = { ...current.current, busy: null, windowReady: false };
      closeUnlisten.current?.();
      closeUnlisten.current = null;
      document.removeEventListener("keydown", keyboard);
    };
  }, []);
  useEffect(() => {
    if (model.tasks !== null && !current.current.closeDialog) input.current?.focus();
  }, [model.tasks]);

  const submit = async () => {
    const state = current.current;
    if (state.busy || composing.current || !state.windowReady || state.windowError) return;
    if (!state.ready && !state.attempt?.unresolved) return;
    if (state.error && hardStops.has(state.error.code)) return;
    const validation = titleError(state.draft);
    if (validation) {
      update({ validation, status: "" });
      focusCapture();
      return;
    }
    const title = normalizeTitle(state.draft);
    const attempt = state.attempt ?? {
      request: { captureId: crypto.randomUUID(), title }, unresolved: false,
    };
    const token = ++operation.current;
    update({ attempt, draft: attempt.request.title, busy: "save", validation: null, error: null, status: "" });
    try {
      const response = await tasksApi.create(attempt.request);
      if (!mounted.current || token !== operation.current) return;
      const rows = current.current.tasks ?? [];
      // A replay already in the snapshot keeps its insertion position.
      const tasks = rows.some(task => task.id === response.task.id)
        ? rows.map(task => task.id === response.task.id ? response.task : task)
        : [response.task, ...rows];
      update({ tasks, ready: true, draft: "", attempt: null, busy: null, error: null, status: "Task saved on this device." });
    } catch (value: unknown) {
      if (!mounted.current || token !== operation.current) return;
      const error = safeError(value, true);
      const unresolved = attempt.unresolved || error.writeOutcome !== "notCommitted";
      const nextAttempt = error.code === "CAPTURE_ID_CONFLICT" && !unresolved
        ? null
        : { ...attempt, unresolved };
      update({
        busy: null, attempt: nextAttempt, error, errorOperation: "write",
        ready: hardStops.has(error.code) ? false : current.current.ready,
      });
    }
  };
  const changeDraft = (draft: string) => {
    const state = current.current;
    if (state.busy === "save" || state.attempt?.unresolved) return;
    const attempt = state.attempt?.request.title === normalizeTitle(draft) ? state.attempt : null;
    update({ draft, attempt, validation: null, status: "", error: state.errorOperation === "write" && state.ready ? null : state.error });
  };
  const uncertain = Boolean(model.attempt?.unresolved);
  const frozen = model.busy === "save" || uncertain;
  const count = Array.from(normalizeTitle(model.draft)).length;
  const blocked = model.error !== null && hardStops.has(model.error.code);
  const canSave = model.windowReady && !model.busy && !blocked && (model.ready || uncertain) && !model.windowError;
  const error = model.error;
  const isWarning = !blocked && (uncertain || (model.errorOperation === "read" && model.tasks !== null));
  const errorHeading = !error ? ""
    : uncertain ? "We couldn't confirm the save."
    : blocked ? messages[error.code]
    : model.errorOperation === "write" ? "Couldn't save this task. Your draft is still here."
    : model.tasks !== null ? "Couldn't refresh your Inbox. Showing the last successful load."
    : "Your Inbox couldn't be opened.";
  const liveStatus = model.busy === "save"
    ? "Saving..."
    : model.busy === "load"
    ? (model.tasks !== null ? "Refreshing your Inbox..." : "Opening your Inbox...")
    : model.status;
  const closeKind = model.busy === "save" ? "saving" : uncertain ? "uncertain" : model.draft ? "draft" : "saved";

  return <>
    <main className="app-body">
      <div className="brand-row"><strong className="brand">Cue</strong><span className="local-badge">On this device</span></div>
      <header className="page-heading"><h1>Inbox</h1><p>A place for what comes next.</p></header>
      {model.windowError && <section className="notice">
        <p role="alert">Cue couldn't prepare or close its window safely. Reopen Cue before capturing tasks.</p>
        <p>Diagnostic ID: {model.windowError.diagnosticId}</p>
      </section>}
      {error && <section className={`notice ${isWarning ? "warning" : ""}`}>
        <div role="alert">
          <h2>{errorHeading}</h2>
          {messages[error.code] !== errorHeading && <p>{messages[error.code]}</p>}
          {error.code === "CAPTURE_ID_CONFLICT" && !uncertain &&
            <p>Refresh your Inbox to inspect existing tasks before adding this as a new capture.</p>}
          {uncertain && <p>Retry safely checks this capture before adding another. Keep this draft unchanged until the result is confirmed.</p>}
          {blocked && <p>{error.code === "SCHEMA_TOO_NEW" ? "Update Cue. This version won't downgrade or reset your data."
            : "Preserve the data folder and sidecar files before recovery. Cue won't replace it with an empty Inbox."}</p>}
          {blocked && model.tasks !== null && <p>Showing the last successful load. Capturing new tasks is disabled until this is resolved.</p>}
        </div>
        {!blocked && model.errorOperation === "read" && !uncertain &&
          <button disabled={!!model.busy} onClick={() => void load(model.tasks !== null)}>{model.tasks !== null ? "Retry refresh" : "Retry"}</button>}
        <details><summary>Technical details</summary>
          <dl><dt>Code</dt><dd>{error.code}</dd><dt>Write outcome</dt><dd>{uncertain ? "unknown" : error.writeOutcome}</dd>
            <dt>Diagnostic ID</dt><dd>{error.diagnosticId}</dd>
            {error.details?.databasePath && <><dt>Data location</dt><dd>{error.details.databasePath}</dd></>}
            {error.details?.foundSchemaVersion !== undefined && <><dt>Found schema</dt><dd>{error.details.foundSchemaVersion}</dd></>}
            {error.details?.supportedSchemaVersion !== undefined && <><dt>Supported schema</dt><dd>{error.details.supportedSchemaVersion}</dd></>}
          </dl>
        </details>
      </section>}
      <form className="capture" aria-busy={model.busy === "save"}
        onSubmit={event => { event.preventDefault(); void submit(); }}>
        <label htmlFor="task-title">Task title</label>
        <div className="capture-line">
          <input id="task-title" ref={input} value={model.draft} placeholder="What do you need to do?"
            autoComplete="off" dir="auto" readOnly={frozen}
            disabled={model.tasks === null && !model.ready && !uncertain}
            aria-invalid={!!model.validation} aria-describedby="title-help counter field-error"
            onChange={event => changeDraft(event.target.value)}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { composing.current = false; }}
            onKeyDown={event => {
              if (event.key === "Enter" && (event.nativeEvent.isComposing || composing.current || event.keyCode === 229))
                event.preventDefault();
            }}
            onPaste={event => {
              if (frozen) return;
              const element = event.currentTarget;
              const candidate = model.draft.slice(0, element.selectionStart ?? 0) +
                event.clipboardData.getData("text") + model.draft.slice(element.selectionEnd ?? model.draft.length);
              const code = titleError(candidate);
              if (code === "TITLE_CONTROL_CHARACTER" || code === "TITLE_INVALID_UNICODE") {
                event.preventDefault();
                update({ validation: code, status: "" });
              }
            }} />
          <button className="primary" type="submit" disabled={!canSave}>
            {model.busy === "save" ? "Saving..." : model.attempt ? "Retry save" : "Add task"}
          </button>
        </div>
        <div className="input-meta"><p id="title-help">Only added tasks are saved.</p><span id="counter" className={count > 240 ? "over" : ""}>{count} / 240</span></div>
        <p id="field-error" className="field-error">{model.validation ? <span role="alert">{messages[model.validation]}</span> : null}</p>
      </form>
      <p className="save-status" role="status" aria-live="polite">{liveStatus}</p>
      {(model.busy === "load" || model.tasks !== null) && <section aria-label="Captured tasks" aria-busy={model.busy === "load"}>
        {model.tasks !== null ? <>
          <div className="list-heading"><h2 id="list-title">Captured tasks <span className="task-count">{model.tasks.length}</span></h2>
            <button disabled={!!model.busy || uncertain || blocked} onClick={() => void load(true)}>Refresh</button></div>
          <TaskList tasks={model.tasks} />
        </> : <div className="loading" aria-hidden="true">Opening your Inbox...</div>}
      </section>}
      <footer className="app-footer"><p>Stored on this device. No account or AI needed.</p><span><kbd>Ctrl</kbd> + <kbd>N</kbd> to capture</span></footer>
    </main>
    {model.closeDialog && <CloseGuard kind={closeKind} onReturnFocus={focusCapture}
      onCancel={() => update({ closeDialog: false })} onConfirm={() => void close()} />}
  </>;
}

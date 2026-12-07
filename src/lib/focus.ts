let last: HTMLElement | null = null;
let waiting: { element: HTMLElement; until: number } | null = null;
let timer = 0;

const WAIT_MS = 10_000;
const POLL_MS = 100;
const idle = () => !document.activeElement || document.activeElement === document.body;

export const usable = (element: Element | null | undefined): element is HTMLElement =>
  element instanceof HTMLElement && element.isConnected && !element.matches(":disabled") && !element.closest("[hidden]");

export function focusHeading() { document.querySelector<HTMLElement>("main h1")?.focus(); }

function stop() {
  waiting = null;
  if (timer) window.clearTimeout(timer);
  timer = 0;
}

function attempt() {
  timer = 0;
  if (!waiting) return;
  // Something else owns focus now (the user, or a screen that placed it deliberately).
  if (!idle()) { stop(); return; }
  const { element, until } = waiting;
  if (!element.isConnected) { stop(); focusHeading(); return; }
  if (usable(element)) { stop(); element.focus(); return; }
  if (Date.now() >= until) { stop(); focusHeading(); return; }
  timer = window.setTimeout(attempt, POLL_MS);
}

// A disabled control cannot take focus while a save or reload runs, so keep trying for a bounded time, only while nothing else is focused.
function reclaim(element: HTMLElement) {
  stop();
  waiting = { element, until: Date.now() + WAIT_MS };
  attempt();
}

export function trackFocus(): () => void {
  const remember = (event: FocusEvent) => {
    if (event.target instanceof HTMLElement && event.target !== document.body && !event.target.closest("dialog")) last = event.target;
  };
  document.addEventListener("focusin", remember);
  // Pointer or keyboard input means the user is steering focus now, so a pending return must not override it.
  document.addEventListener("pointerdown", stop, true);
  document.addEventListener("keydown", stop, true);
  return () => {
    document.removeEventListener("focusin", remember);
    document.removeEventListener("pointerdown", stop, true);
    document.removeEventListener("keydown", stop, true);
    stop();
    last = null;
  };
}

export function returnFocusTo(element: Element | null) {
  if (element instanceof HTMLElement) reclaim(element);
}

export function restoreFocus() {
  if (waiting || !idle() || !last) return;
  reclaim(last);
}

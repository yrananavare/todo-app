import type { ClipboardEvent, RefObject } from "react";
import { normalizeTitle } from "../lib/title";
import { Icon } from "./ui/Icon";

type Props = {
  inputRef: RefObject<HTMLInputElement | null>;
  composing: RefObject<boolean>;
  value: string;
  invalid: boolean;
  error?: string | null;
  inputDisabled: boolean;
  readOnly: boolean;
  submitDisabled: boolean;
  onChange: (value: string) => void;
  onPaste: (event: ClipboardEvent<HTMLInputElement>) => void;
  onSubmit: () => void;
};

/** One-line capture bar. Inline validation replaces the passive hint smoothly with zero layout shift. */
export function CaptureBar({ inputRef, composing, value, invalid, error, inputDisabled, readOnly, submitDisabled, onChange, onPaste, onSubmit }: Props) {
  const count = Array.from(normalizeTitle(value)).length;
  const hasError = !!error || invalid;
  const describedBy = error ? "field-error capture-hint" : "capture-hint";
  return <form className={`capture${value ? " has-text" : ""}${hasError ? " has-error" : ""}`} onSubmit={e => { e.preventDefault(); onSubmit(); }}>
    <label className="sr-only" htmlFor="task-title">Add to Inbox</label>
    <div className="capture-line input-shell">
      <Icon name="plus" />
      <input id="task-title" ref={inputRef} dir="auto" value={value} placeholder="What do you need to do?" aria-describedby={describedBy}
        aria-invalid={hasError} disabled={inputDisabled} readOnly={readOnly} autoComplete="off"
        onChange={e => onChange(e.target.value)}
        onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
        onKeyDown={e => { if (e.key === "Enter" && (e.nativeEvent.isComposing || composing.current || e.keyCode === 229)) e.preventDefault(); }}
        onPaste={onPaste} />
      <button className="primary" type="submit" disabled={submitDisabled}>Add{" "}<span className="sr-only">to Inbox</span></button>
    </div>
    <div className="capture-meta">
      {error && <p id="field-error" role="alert" className="field-error capture-error"><Icon name="error" /><span>{error}</span></p>}
      <p className={error ? "capture-hint sr-only" : "capture-hint"} id="capture-hint">Only saved changes persist. Capture never automatically adds work to a day plan.</p>
      <span id="counter" className={count > 240 ? "counter over" : "counter"}>{count} / 240</span>
    </div>
  </form>;
}

import { useEffect, useRef } from "react";

type Props = {
  kind: "draft" | "saving" | "uncertain" | "saved";
  onCancel: () => void;
  onConfirm: () => void;
  onReturnFocus?: () => void;
};

export function CloseGuard({ kind, onCancel, onConfirm, onReturnFocus }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    dialog.current?.showModal();
    keep.current?.focus();
    return () => {
      dialog.current?.close();
      const disabled = previous instanceof HTMLButtonElement || previous instanceof HTMLInputElement
        ? previous.disabled
        : false;
      if (previous instanceof HTMLElement && previous.isConnected && previous !== document.body && !disabled) {
        previous.focus();
      } else {
        onReturnFocus?.();
      }
    };
  }, []);
  const copy = {
    draft: ["Discard this draft?", "Only added tasks are saved. Closing now discards this draft, not your saved tasks.", "Keep editing", "Discard draft and close"],
    saving: ["A save is still in progress.", "Stay open until it finishes to know it was saved. If you close anyway, reopen Cue and check the Inbox before adding this task again.", "Stay open", "Close anyway"],
    uncertain: ["This save hasn't been confirmed.", "Reopen Cue and check the Inbox before adding this task again. The saved result may already be there.", "Keep open", "Close anyway"],
    saved: ["Your task is saved.", "The capture is now in the Inbox. You can keep working or close Cue.", "Keep open", "Close now"],
  }[kind];
  return <dialog ref={dialog} aria-labelledby="close-title" aria-describedby="close-body"
    onCancel={event => { event.preventDefault(); onCancel(); }}>
    <h2 id="close-title">{copy[0]}</h2>
    <p id="close-body">{copy[1]}</p>
    <div className="dialog-actions">
      <button ref={keep} className="primary" onClick={onCancel}>{copy[2]}</button>
      <button className={kind === "saved" ? undefined : "danger"} onClick={onConfirm}>{copy[3]}</button>
    </div>
  </dialog>;
}

import { useEffect, useRef, type ReactNode } from "react";
import { focusHeading, returnFocusTo, usable } from "../lib/focus";

export function Modal({ title, children, onCancel }: { title: string; children: ReactNode; onCancel: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    const element = dialog.current;
    element?.showModal();
    element?.querySelector<HTMLElement>("[data-safe-focus]")?.focus();
    return () => {
      element?.close();
      const invoker = previous instanceof HTMLElement && previous !== document.body && !previous.closest("[hidden]") ? previous : null;
      if (usable(invoker)) invoker.focus();
      else if (invoker) returnFocusTo(invoker);
      else focusHeading();
    };
  }, []);
  return <dialog ref={dialog} aria-labelledby="modal-title" onCancel={event => { event.preventDefault(); onCancel(); }}>
    <h2 id="modal-title">{title}</h2>{children}
  </dialog>;
}

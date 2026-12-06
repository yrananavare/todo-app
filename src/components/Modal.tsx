import { useEffect, useRef, type ReactNode } from "react";

export function Modal({ title, children, onCancel }: { title: string; children: ReactNode; onCancel: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    const element = dialog.current;
    element?.showModal();
    element?.querySelector<HTMLElement>("[data-safe-focus]")?.focus();
    return () => {
      element?.close();
      if (previous instanceof HTMLElement && previous.isConnected && !previous.matches(":disabled")) previous.focus();
      else document.querySelector<HTMLElement>("#task-title, h1")?.focus();
    };
  }, []);
  return <dialog ref={dialog} aria-labelledby="modal-title" onCancel={event => { event.preventDefault(); onCancel(); }}>
    <h2 id="modal-title">{title}</h2>{children}
  </dialog>;
}

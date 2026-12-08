import type { ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

/** Heading, optional one-line explanation. Any action stays with the caller so button names never duplicate. */
export function EmptyState({ icon, title, children }: { icon: IconName; title: string; children?: ReactNode }) {
  return <div className="empty">
    <Icon name={icon} />
    <h3>{title}</h3>
    {children && <p>{children}</p>}
  </div>;
}

/** Placeholder rows shown only while the first page loads; never a substitute for an empty state. */
export function Skeleton({ rows = 5 }: { rows?: number }) {
  return <ul className="skeleton-list card" aria-hidden="true">
    {Array.from({ length: rows }, (_, index) => <li className="skeleton-row" key={index}>
      <span className="skeleton-dot" />
      <div><div className="skeleton-bar" /><div className="skeleton-bar short" /></div>
    </li>)}
  </ul>;
}

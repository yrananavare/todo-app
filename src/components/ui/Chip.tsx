import type { ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

export type Tone = "neutral" | "accent" | "info" | "warning" | "danger" | "success";

/** Small status label: an optional icon plus text. Meaning is never carried by color alone. */
export function Chip({ tone = "neutral", icon, children, title }: { tone?: Tone; icon?: IconName; children: ReactNode; title?: string }) {
  return <span className={`chip chip-${tone}`} title={title}>
    {icon && <Icon name={icon} />}
    <span className="chip-text">{children}</span>
  </span>;
}

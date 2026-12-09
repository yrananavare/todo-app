import { useRef, useState, type ReactNode } from "react";
import type { Group, Totals, View } from "../lib/m2";
import { viewLabels, type Screen } from "../lib/nav";
import { Chip } from "./ui/Chip";
import { Icon, type IconName } from "./ui/Icon";

type ListView = Exclude<View, "project">;
const taskViews: [ListView, IconName][] = [["inbox", "inbox"], ["upcoming", "upcoming"], ["waiting", "waiting"], ["someday", "someday"], ["all", "all"]];
const libraryViews: [ListView, IconName][] = [["completed", "done"], ["archived", "archive"], ["trash", "trash"]];

type Props = {
  frozen: boolean;
  screen: Screen;
  view: View;
  projectId: string | null;
  totals: Totals | undefined;
  projects: Group[];
  todayCount?: number;
  openReviews?: { daily: boolean; weekly: boolean };
  onScreen: (screen: Screen) => void;
  onView: (view: View, projectId?: string | null) => void;
};

function NavItem({ icon, current, disabled, count, countHidden, liveDot, nested, onClick, children }:
  { icon?: IconName; current: boolean; disabled: boolean; count?: number | string; countHidden?: boolean; liveDot?: boolean; nested?: boolean; onClick: () => void; children: ReactNode }) {
  return <button type="button" className={nested ? "nav-item nested" : "nav-item"} disabled={disabled}
    aria-current={current ? "page" : undefined} onClick={onClick}>
    {icon && <Icon name={icon} />}
    <span className="nav-label">{children}</span>
    {liveDot && <span className="nav-live-dot" aria-hidden="true" title="Review in progress" />}
    {count !== undefined && <>{" "}<span className="nav-count" aria-hidden={countHidden || undefined}>{count}</span></>}
  </button>;
}

const NavGroup = ({ label, heading, children }: { label?: string; heading?: string; children: ReactNode }) =>
  <div className="nav-group" role={label ? "group" : undefined} aria-label={label}>
    {heading && <span className="nav-kicker" aria-hidden="true">{heading}</span>}
    {children}
  </div>;

/** App navigation. Wide: full sidebar. Medium: icon rail. Narrow: a Menu disclosure (state lives here and is never persisted).
 *  The open menu covers the page, so it closes on Escape and when focus leaves it: focus must never land on a control hidden behind it. */
export function Sidebar({ frozen, screen, view, projectId, totals, projects, todayCount, openReviews, onScreen, onView }: Props) {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const go = (action: () => void) => () => {
    action();
    if (open) { setOpen(false); toggle.current?.focus(); }
  };
  const browsing = (value: ListView) => screen === "browse" && view === value;
  const screenItem = (target: Exclude<Screen, "browse">, icon: IconName, label: string, opts?: { count?: number | string; liveDot?: boolean }) =>
    <NavItem icon={icon} current={screen === target} disabled={frozen} count={opts?.count} countHidden liveDot={opts?.liveDot} onClick={go(() => onScreen(target))}>{label}</NavItem>;
  const viewItem = ([value, icon]: [ListView, IconName]) =>
    <NavItem key={value} icon={icon} current={browsing(value)} disabled={frozen} count={totals?.[value] ?? "—"} onClick={go(() => onView(value))}>{viewLabels[value]}</NavItem>;

  return <aside className="sidebar" data-open={open}
    onKeyDown={e => { if (e.key === "Escape" && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); toggle.current?.focus(); } }}
    onBlur={e => { if (open && !e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
    <div className="sidebar-head">
      <strong className="brand"><span className="brand-mark"><Icon name="check" /></span><span className="brand-name">Cue</span></strong>
      <Chip icon="device" title="Stored on this device. No account or AI needed.">On this device</Chip>
      <button ref={toggle} type="button" className="menu-toggle subtle compact" aria-expanded={open} aria-controls="sidebar-panels" onClick={() => setOpen(!open)}>
        <Icon name={open ? "close" : "menu"} />Menu
      </button>
    </div>
    <div className="sidebar-panels" id="sidebar-panels">
      <nav aria-label="Task views">
        <NavGroup>{screenItem("today", "today", "Today", { count: todayCount })}</NavGroup>
        <NavGroup label="Tasks" heading="Tasks">{taskViews.map(viewItem)}</NavGroup>
        <NavGroup label="Projects" heading="Projects">
          {screenItem("projects", "project", "Projects", { count: projects.length })}
          {projects.map(g => <NavItem key={g.id} nested current={screen === "browse" && view === "project" && projectId === g.id} disabled={frozen}
            count={g.openTasks} onClick={go(() => onView("project", g.id))}><bdi>{g.name}</bdi></NavItem>)}
        </NavGroup>
        <NavGroup label="Review" heading="Reviews">
          {screenItem("daily", "review", "Daily review", { liveDot: openReviews?.daily })}
          {screenItem("weekly", "review", "Weekly review", { liveDot: openReviews?.weekly })}
        </NavGroup>
        <NavGroup label="Library" heading="Library">{libraryViews.map(viewItem)}</NavGroup>
      </nav>
      <nav aria-label="Settings and data">
        <NavGroup heading="Settings & data">
          {screenItem("settings", "settings", "Planning settings")}
          {screenItem("groups", "tag", "Manage groups")}
          {screenItem("backup", "backup", "Backup & restore")}
        </NavGroup>
      </nav>
    </div>
  </aside>;
}

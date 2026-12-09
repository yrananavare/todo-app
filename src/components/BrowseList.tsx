import { useEffect, useMemo, useRef } from "react";
import { bucket, followBucket } from "../lib/dates";
import type { Catalog, Page, Query, TaskSummary, View } from "../lib/m2";
import { TaskRow, type RowActions } from "./TaskRow";
import { EmptyState, Skeleton } from "./ui/EmptyState";
import { Icon, type IconName } from "./ui/Icon";

type Group = { key: string; label: string | null; tasks: TaskSummary[] };

/** Upcoming and Waiting group consecutive tasks by bucket; every other view is one group. */
function groupTasks(page: Page | null, view: View): Group[] {
  if (!page || page.tasks.length === 0) return [];
  if (view !== "upcoming" && view !== "waiting") return [{ key: "all", label: null, tasks: page.tasks }];
  const labelOf = (task: TaskSummary) => view === "waiting" ? followBucket(task.followUpOn, page.localDate) : bucket(task.dueOn, page.localDate);
  const groups: Group[] = [];
  for (const task of page.tasks) {
    const label = labelOf(task), last = groups[groups.length - 1];
    if (last && last.label === label) last.tasks.push(task);
    else groups.push({ key: `${groups.length}-${label}`, label, tasks: [task] });
  }
  return groups;
}

const urgent = (label: string | null) => label === "Overdue" || label === "Follow-up due / overdue";

const captureHint = "Type a task in the bar above and press Enter to capture it.";
const emptyHint: Record<View, string> = { inbox: captureHint, all: captureHint, upcoming: captureHint, project: captureHint, waiting: captureHint, someday: captureHint,
  completed: "Tasks you finish appear here.", archived: "Tasks you archive appear here.", trash: "Deleted tasks appear here until you restore them." };
const emptyIcon: Record<View, IconName> = { inbox: "inbox", all: "all", upcoming: "upcoming", project: "project", waiting: "waiting", someday: "someday",
  completed: "done", archived: "archive", trash: "trash" };

type Props = {
  page: Page | null;
  query: Query;
  catalog: Catalog | null;
  loading: boolean;
  stale: boolean;
  frozen: boolean;
  filtered: boolean;
  selectedId: string | null;
  actions: RowActions;
  onLoadMore: () => void;
};

export function BrowseList({ page, query, catalog, loading, stale, frozen, filtered, selectedId, actions, onLoadMore }: Props) {
  const groups = useMemo(() => groupTasks(page, query.view), [page, query.view]);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const selected = list.current?.querySelector<HTMLElement>('.title-button[aria-current="true"]');
    if (selectedId && selected?.getClientRects().length) selected.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selectedId]);
  const view = query.view;
  const remaining = page ? page.total - page.tasks.length : 0;
  const disabled = frozen || stale;
  return <>
    <div className="browse-meta-row">
      <div className="list-heading"><h2>{page ? `${page.total} matching tasks` : "Tasks"}</h2></div>
      {view === "inbox" && <p className="helper">Live open active-mode work with no project; Waiting and Someday have their own views.</p>}
      {view === "completed" && <p className="helper" id="completed-status-help">Completed contains only Done tasks; status filtering is unavailable.</p>}
      {view === "upcoming" && <p className="helper" id="upcoming-sort-help">Upcoming groups deadlines by Overdue, Due today, Next 7 days, and Later, then sorts by date.</p>}
      {view === "waiting" && <p className="helper" id="waiting-sort-help">Only live open waiting work, ordered by follow-up date with undated work last. Follow-ups are not deadlines and never automatically unblock a task.</p>}
      {view === "someday" && <p className="helper">Only live open Someday work. Deferring never changes a real deadline; activating never automatically plans.</p>}
      {view === "trash" && <p className="helper">Deleted tasks stay here until you restore them. There is no expiry or permanent-delete action.</p>}
      {view === "project" && catalog && !catalog.projects.some(g => g.id === query.projectId) && <p className="helper">This project is no longer in your collection.</p>}
    </div>
    {stale && <p className="helper">Showing the previous result until this query refreshes. Don't interpret it as the new view.</p>}
    {!page && loading && <Skeleton />}
    {page && page.tasks.length === 0 && (filtered
      ? <EmptyState icon="search" title="No tasks match this view and its filters.">Change the search or remove a filter to see more.</EmptyState>
      : view === "waiting" ? <EmptyState icon="waiting" title="No live waiting tasks.">Tasks you mark as waiting on someone or something show up here.</EmptyState>
        : view === "someday" ? <EmptyState icon="someday" title="No Someday tasks. Deferring never changes a real deadline.">Park ideas here when they are not for now.</EmptyState>
          : <EmptyState icon={emptyIcon[view]} title="A clear place to start.">{emptyHint[view]}</EmptyState>)}
    <div className="task-groups" ref={list}>
      {groups.map(group => <section className="task-group" key={group.key}>
        {group.label && <div className={urgent(group.label) ? "section-header urgent" : "section-header"}>
          {urgent(group.label) && <Icon name="warning" />}<h3>{group.label}</h3><span className="section-count">{group.tasks.length}</span></div>}
        <ul className="task-list">{group.tasks.map(task => <TaskRow key={task.id} task={task} catalog={catalog} today={page!.localDate}
          selected={task.id === selectedId} disabled={disabled} actions={actions} />)}</ul>
      </section>)}
    </div>
    {page?.nextCursor && <button type="button" className="load-more" disabled={disabled} onClick={onLoadMore}>
      Load {Math.min(100, remaining)} more ({remaining} remaining)</button>}
  </>;
}

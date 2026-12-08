import { memo } from "react";
import { deadlineLabel, followUpLabel, formatMinutes, plannedLabel, shortDate, uiLocale, type DateLabel } from "../lib/dates";
import { statusLabel, type Catalog, type Importance, type TaskSummary } from "../lib/m2";
import { Chip, type Tone } from "./ui/Chip";
import { Icon } from "./ui/Icon";

export type RowActions = {
  complete: (task: TaskSummary) => void;
  open: (task: TaskSummary) => void;
  restore: (task: TaskSummary) => void;
  activate: (task: TaskSummary) => void;
  plan: (task: TaskSummary) => void;
  archive: (task: TaskSummary) => void;
};

type Props = { task: TaskSummary; catalog: Catalog | null; today: string; selected: boolean; disabled: boolean; actions: RowActions };

const importanceTone: Record<Exclude<Importance, "none">, Tone> = { high: "danger", medium: "warning", low: "info" };
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** One task. Memoized: it re-renders only when its own data, the catalog, the date, selection or enabled state change. */
export const TaskRow = memo(function TaskRow({ task, catalog, today, selected, disabled, actions }: Props) {
  const done = task.status === "done";
  const historical = done || !!task.archivedAt || !!task.trashedAt;
  const project = task.projectId ? catalog?.projects.find(g => g.id === task.projectId)?.name : undefined;
  const tags = catalog?.tags.filter(g => task.tagIds.includes(g.id)) ?? [];
  const due = task.dueOn ? deadlineLabel(task.dueOn, today, !historical, uiLocale) : null;
  const followUp: DateLabel | null = task.workMode !== "waiting" ? null : !historical ? followUpLabel(task.followUpOn, today, uiLocale)
    : { text: `Historical follow-up · ${task.followUpOn ? shortDate(task.followUpOn, today, uiLocale) : "undated"}`, tone: "neutral" };
  const className = ["task-row", done ? "is-done" : "", selected ? "is-selected" : ""].filter(Boolean).join(" ");

  return <li className={className} data-task-id={task.id}>
    {task.trashedAt
      ? <button type="button" className="subtle compact restore-control" disabled={disabled} aria-label={`Restore ${task.title}`} onClick={() => actions.restore(task)}>
        <Icon name="restore" />Restore</button>
      : <button type="button" className="complete-control" disabled={disabled} aria-label={`${done ? "Reopen" : "Complete"} ${task.title}`} onClick={() => actions.complete(task)}>
        <span className="check-circle"><Icon name="check" /></span><span className="sr-only">{done ? "Done" : "Complete"}</span></button>}
    <div className="row-content">
      <button type="button" className="task-title title-button" disabled={disabled} aria-current={selected ? "true" : undefined} onClick={() => actions.open(task)}>
        <bdi>{task.title}</bdi></button>
      <div className="row-chips">
        {due && <Chip tone={due.tone} icon="calendar">{due.text}</Chip>}
        {task.plannedOn && <Chip tone="accent" icon="plan">{plannedLabel(task.plannedOn, today, uiLocale)}</Chip>}
        {task.status === "in_progress" && <Chip tone="info" icon="clock">{statusLabel[task.status]}</Chip>}
        {task.importance !== "none" && <Chip tone={importanceTone[task.importance]} icon="flag">{capitalize(task.importance)}{" "}<span className="sr-only">importance</span></Chip>}
        {task.workMode !== "active" && <Chip icon={task.workMode === "waiting" ? "waiting" : "someday"}>{capitalize(task.workMode)}</Chip>}
        {followUp && <Chip tone={followUp.tone} icon="clock">{followUp.text}</Chip>}
        {project && <Chip icon="project"><bdi>{project}</bdi></Chip>}
        {tags.map(tag => <Chip key={tag.id} icon="tag"><bdi>{tag.name}</bdi></Chip>)}
        {task.subtaskCount > 0 && <Chip icon="checklist">{task.completedSubtaskCount}/{task.subtaskCount}{" "}<span className="sr-only">checklist items done</span></Chip>}
        {task.estimateMinutes !== null && <Chip icon="clock">{formatMinutes(task.estimateMinutes)}</Chip>}
      </div>
      {task.workMode === "waiting" && <p className="row-note">{historical ? "Historical blocker" : "Blocked"}: <bdi>{task.waitingReason}</bdi></p>}
      {!historical && task.workMode !== "active" && <div className="row-actions">
        <button type="button" className="compact" disabled={disabled} onClick={() => actions.activate(task)}>{task.workMode === "waiting" ? "Resolve waiting" : "Activate without planning"}</button>
        {task.workMode === "waiting"
          ? <button type="button" className="compact" disabled={disabled} onClick={() => actions.open(task)}>Change follow-up / blocker</button>
          : <button type="button" className="compact" disabled={disabled} onClick={() => actions.plan(task)}>Activate and plan...</button>}
        <button type="button" className="compact" disabled={disabled} onClick={() => actions.archive(task)}>Archive</button>
      </div>}
      <time className="sr-only" aria-hidden="true" dateTime={task.createdAt}>{task.createdAt}</time>
    </div>
  </li>;
});

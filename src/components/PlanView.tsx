import type { TaskSummary } from "../lib/m2";

export type PlanLike = { date: string; budgetMinutes: number | null; entries: { taskId: string; focus: boolean }[] };
export type Titles = Record<string, string | undefined>;

export const titlesOf = (tasks: Record<string, Pick<TaskSummary, "title"> | undefined>): Titles =>
  Object.fromEntries(Object.entries(tasks).map(([id, t]) => [id, t?.title]));
const capacityLabel = (minutes: number | null) => minutes === null ? "no capacity set" : `${minutes} min`;
const titleOf = (titles: Titles, id: string) => titles[id] ?? "Task not loaded";

export function planDifferences(from: PlanLike, to: PlanLike, titles: Titles): string[] {
  const out: string[] = [];
  if (from.budgetMinutes !== to.budgetMinutes) out.push(`Capacity: ${capacityLabel(from.budgetMinutes)} → ${capacityLabel(to.budgetMinutes)}`);
  const before = new Map(from.entries.map(e => [e.taskId, e]));
  const after = new Map(to.entries.map(e => [e.taskId, e]));
  for (const e of to.entries) if (!before.has(e.taskId)) out.push(`Added: ${titleOf(titles, e.taskId)}`);
  for (const e of from.entries) if (!after.has(e.taskId)) out.push(`Removed: ${titleOf(titles, e.taskId)}`);
  for (const e of to.entries) {
    const old = before.get(e.taskId);
    if (old && old.focus !== e.focus) out.push(`${e.focus ? "Now a focus pick" : "No longer a focus pick"}: ${titleOf(titles, e.taskId)}`);
  }
  const kept = (plan: PlanLike, other: Map<string, unknown>) => plan.entries.filter(e => other.has(e.taskId)).map(e => e.taskId);
  const a = kept(from, after), b = kept(to, before);
  if (a.some((id, i) => id !== b[i])) out.push("Order of the tasks present in both plans differs");
  return out;
}

export function PlanList({ plan, titles }: { plan: PlanLike; titles: Titles }) {
  return <>
    <p>{plan.date}: {capacityLabel(plan.budgetMinutes)}; {plan.entries.length} {plan.entries.length === 1 ? "reservation" : "reservations"}.</p>
    {plan.entries.length > 0 && <ol>{plan.entries.map(e => <li key={e.taskId}><bdi>{titleOf(titles, e.taskId)}</bdi>{e.focus && " · Focus pick"}</li>)}</ol>}
  </>;
}

export function PlanDifferences({ from, to, titles, label }: { from: PlanLike; to: PlanLike; titles: Titles; label: string }) {
  const changes = planDifferences(from, to, titles);
  return changes.length === 0 ? <p>{label}: no differences.</p> : <><p>{label}:</p><ul>{changes.map((c, i) => <li key={`${i}:${c}`}><bdi>{c}</bdi></li>)}</ul></>;
}

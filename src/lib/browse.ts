import type { Query, View } from "./m2";

export const openOnlyView = (view: View) => ["inbox", "upcoming", "waiting", "someday"].includes(view);
export const historicalView = (view: View) => view === "completed" || view === "archived" || view === "trash";

export const deadlineLabels: Record<Query["due"], string> = {
  any: "Any deadline", overdue: "Overdue (open)", past: "Past deadline", today: "Due today", future: "Future deadlines",
  next_seven: "Next 7 days", later: "Later", none: "No deadline",
};

/** Number of non-default filters (search and sort are not filters). */
export function filterCount(query: Query): number {
  return (query.status ? 1 : 0) + (query.importance ? 1 : 0) + (query.due !== "any" ? 1 : 0) + (query.workModes?.length ? 1 : 0) +
    (query.planned && query.planned.kind !== "any" ? 1 : 0) + (query.followUp && query.followUp !== "any" ? 1 : 0) +
    (query.filterProjectId ? 1 : 0) + query.tagIds.length;
}

export const isFiltered = (query: Query) => !!query.search || filterCount(query) > 0;

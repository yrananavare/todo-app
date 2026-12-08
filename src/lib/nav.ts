import type { View } from "./m2";

export type Screen = "browse" | "projects" | "groups" | "backup" | "today" | "planning" | "settings" | "daily" | "weekly";

export const viewLabels: Record<View, string> = {
  inbox: "Inbox", all: "All tasks", upcoming: "Upcoming", project: "Project", completed: "Completed",
  archived: "Archived", trash: "Trash", waiting: "Waiting", someday: "Someday",
};

export const screenLabels: Record<Exclude<Screen, "browse">, string> = {
  projects: "Projects", groups: "Manage groups", backup: "Backup & restore", today: "Today",
  planning: "Plan day", settings: "Planning settings", daily: "Daily review", weekly: "Weekly review",
};

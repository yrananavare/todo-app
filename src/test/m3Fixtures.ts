import type { BrowsePlanning, PlanningChanges } from "../lib/m3";

export const editableM3 = { workMode: "active" as const, waitingReason: null, followUpOn: null, estimateMinutes: null };
export const taskM3 = { ...editableM3, lastProgressAt: "2026-12-06T12:00:00.000Z", lastReviewedAt: null, plannedOn: null, planRevision: null };
export const countsM3 = { plans: 0, reservations: 0, unknownEstimates: 0 };
export const groupM3 = { actionableTasks: 0, waitingTasks: 0 };
export const filterM3 = { workModes: [], planned: { kind: "any" }, followUp: "any" };
export const planningFixture: BrowsePlanning = {
  settings: { focusTarget: 3, wipLimit: 3, staleAfterDays: 7, revision: 1, updatedAt: "2026-12-06T12:00:00.000Z" },
  wip: { count: 0, waitingCount: 0, limit: 3, overLimit: false }, reviewRuns: [], migrationDisclosure: false,
};
export const planningChangesFixture: PlanningChanges = {
  plans: { added: 0, updated: 0, unchanged: 0, keptLocal: 0 },
  assignments: { added: 0, moved: 0, removed: 0, focusChanged: 0 },
  settingsChanged: false, beforeReservations: 0, afterReservations: 0, beforeUnknown: 0, afterUnknown: 0,
  capacities: [],
};
export const previewM3 = { formatVersion: 2 as const, compatibility: null, planning: planningChangesFixture };

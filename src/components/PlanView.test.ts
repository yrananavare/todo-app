import { expect, it } from "vitest";
import { planDifferences } from "./PlanView";

const plan = (entries: [string, boolean][], budgetMinutes: number | null = null) => ({ date: "2026-12-07", budgetMinutes,
  entries: entries.map(([taskId, focus]) => ({ taskId, focus })) });
const titles = { a: "Alpha", b: "Beta", c: "Gamma" };

it("names added, removed, focus, capacity and order changes by task title", () => {
  expect(planDifferences(plan([["a", true], ["b", false]], 60), plan([["b", true], ["c", false], ["a", true]], null), titles)).toEqual([
    "Capacity: 60 min → no capacity set",
    "Added: Gamma",
    "Now a focus pick: Beta",
    "Order of the tasks present in both plans differs",
  ]);
  expect(planDifferences(plan([["a", false], ["b", false]]), plan([["a", false]]), titles)).toEqual(["Removed: Beta"]);
});
it("reports no difference for equal plans and labels unknown tasks without exposing ids", () => {
  expect(planDifferences(plan([["a", false]]), plan([["a", false]]), titles)).toEqual([]);
  expect(planDifferences(plan([]), plan([["zzz", false]]), titles)).toEqual(["Added: Task not loaded"]);
});

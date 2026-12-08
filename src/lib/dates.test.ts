import { describe, expect, it } from "vitest";
import { addDays, bucket, daysFrom, deadlineLabel, followBucket, followUpLabel, formatMinutes, plannedLabel, shortDate, weekdayName } from "./dates";

const today = "2026-12-08";

describe("date-only labels", () => {
  it("shifts dates by whole days across month and year ends and refuses to leave the supported range", () => {
    expect(addDays(today, 0)).toBe("2026-12-08");
    expect(addDays(today, 1)).toBe("2026-12-09");
    expect(addDays(today, 7)).toBe("2026-12-15");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addDays("9999-12-31", 1)).toBe("9999-12-31");
    expect(addDays("nope", 1)).toBe("nope");
  });

  it("counts whole days without time zones, including year boundaries", () => {
    expect(daysFrom(today, "2026-12-08")).toBe(0);
    expect(daysFrom(today, "2026-12-05")).toBe(-3);
    expect(daysFrom("2026-12-31", "2027-01-01")).toBe(1);
    expect(daysFrom(today, "2026-13-40x")).toBeNull();
  });

  it("formats short dates and adds the year only when it differs", () => {
    expect(shortDate("2026-12-05", today, "en-US")).toBe("Dec 5");
    expect(shortDate("2027-01-02", today, "en-US")).toBe("Jan 2, 2027");
    expect(weekdayName("2026-12-11", "en-US")).toBe("Fri");
    expect(shortDate("not-a-date", today)).toBe("not-a-date");
  });

  it("labels open deadlines relative to the page date and keeps the absolute date visible", () => {
    expect(deadlineLabel("2026-12-05", today, true, "en-US")).toEqual({ text: "Overdue · Dec 5", tone: "danger" });
    expect(deadlineLabel("2026-12-08", today, true, "en-US")).toEqual({ text: "Due today", tone: "warning" });
    expect(deadlineLabel("2026-12-09", today, true, "en-US")).toEqual({ text: "Due tomorrow", tone: "neutral" });
    expect(deadlineLabel("2026-12-11", today, true, "en-US")).toEqual({ text: "Due Fri Dec 11", tone: "neutral" });
    expect(deadlineLabel("2026-12-20", today, true, "en-US")).toEqual({ text: "Due Dec 20", tone: "neutral" });
  });

  it("never calls completed, archived or trashed work overdue", () => {
    expect(deadlineLabel("2026-12-05", today, false, "en-US")).toEqual({ text: "Past deadline · Dec 5", tone: "neutral" });
    expect(deadlineLabel("2026-12-08", today, false, "en-US").tone).toBe("neutral");
  });

  it("labels plans and follow-ups without implying a deadline", () => {
    expect(plannedLabel("2026-12-08", today, "en-US")).toBe("Planned today");
    expect(plannedLabel("2026-12-20", today, "en-US")).toBe("Planned Dec 20");
    expect(followUpLabel(null, today, "en-US")).toEqual({ text: "No follow-up date", tone: "neutral" });
    expect(followUpLabel("2026-12-08", today, "en-US")).toEqual({ text: "Follow up today", tone: "warning" });
    expect(followUpLabel("2026-12-01", today, "en-US")).toEqual({ text: "Follow-up due · Dec 1", tone: "warning" });
    expect(followUpLabel("2026-12-20", today, "en-US")).toEqual({ text: "Follow up Dec 20", tone: "neutral" });
  });

  it("formats whole-minute estimates", () => {
    expect(formatMinutes(45)).toBe("45 min");
    expect(formatMinutes(60)).toBe("1 h");
    expect(formatMinutes(90)).toBe("1 h 30 min");
    expect(formatMinutes(1440)).toBe("24 h");
  });

  it("keeps the Upcoming bucket rules, including the year-9999 clamp", () => {
    expect(bucket(null, today)).toBe("No deadline");
    expect(bucket("2026-12-07", today)).toBe("Overdue");
    expect(bucket("2026-12-08", today)).toBe("Due today");
    expect(bucket("2026-12-15", today)).toBe("Next 7 days");
    expect(bucket("2026-12-16", today)).toBe("Later");
    expect(bucket("9999-12-31", "9999-12-28")).toBe("Next 7 days");
    expect(followBucket(null, today)).toBe("No follow-up date");
    expect(followBucket("2026-12-08", today)).toBe("Follow-up due / overdue");
    expect(followBucket("2026-12-09", today)).toBe("Future follow-up");
  });
});

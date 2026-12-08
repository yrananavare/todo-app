/**
 * Date-only helpers for the UI. Every function receives the app's local date ("today", a
 * YYYY-MM-DD string taken from the native page snapshot) instead of reading the clock, so labels
 * stay consistent with the rest of the page and with date rollover. Nothing here uses time zones.
 */
export type DateTone = "neutral" | "warning" | "danger";
export type DateLabel = { text: string; tone: DateTone };

const DAY_MS = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

/** The WebView's UI language; jsdom reports en-US, which keeps date text deterministic in tests. */
export const uiLocale: string | undefined = typeof navigator === "undefined" ? undefined : navigator.language;

function formatter(locale: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale ?? ""}|${JSON.stringify(options)}`;
  let found = formatters.get(key);
  if (!found) { found = new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }); formatters.set(key, found); }
  return found;
}

/** Whole days since 1970-01-01 for a YYYY-MM-DD string, or null when the shape is wrong. */
export function dayNumber(iso: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  const date = new Date(0);
  date.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Math.round(date.getTime() / DAY_MS);
}

/** Signed whole days from `today` to `iso` (negative when `iso` is earlier). */
export function daysFrom(today: string, iso: string): number | null {
  const a = dayNumber(today), b = dayNumber(iso);
  return a === null || b === null ? null : b - a;
}

const asDate = (iso: string): Date | null => { const n = dayNumber(iso); return n === null ? null : new Date(n * DAY_MS); };

/** `iso` shifted by whole days, or `iso` unchanged when it is malformed or the result leaves years 0-9999. */
export function addDays(iso: string, days: number): string {
  const n = dayNumber(iso);
  if (n === null) return iso;
  const date = new Date((n + days) * DAY_MS);
  const year = date.getUTCFullYear();
  if (year < 0 || year > 9999) return iso;
  return `${String(year).padStart(4, "0")}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

/** "5 Dec" (locale order), with the year when it differs from today's year. */
export function shortDate(iso: string, today: string, locale?: string): string {
  const date = asDate(iso);
  if (!date) return iso;
  const withYear = iso.slice(0, 4) !== today.slice(0, 4);
  return formatter(locale, withYear ? { day: "numeric", month: "short", year: "numeric" } : { day: "numeric", month: "short" }).format(date);
}

export function weekdayName(iso: string, locale?: string): string {
  const date = asDate(iso);
  return date ? formatter(locale, { weekday: "short" }).format(date) : iso;
}

/** "Today", "Tomorrow", "Fri 11 Dec" within the next week, otherwise "11 Dec". */
function relative(iso: string, today: string, locale?: string): { word: string; days: number | null } {
  const days = daysFrom(today, iso);
  if (days === 0) return { word: "today", days };
  if (days === 1) return { word: "tomorrow", days };
  if (days !== null && days >= 2 && days <= 6) return { word: `${weekdayName(iso, locale)} ${shortDate(iso, today, locale)}`, days };
  return { word: shortDate(iso, today, locale), days };
}

/** Deadline chip text. `open` is false for Done, Archived and Trash work, which are never "overdue". */
export function deadlineLabel(iso: string, today: string, open: boolean, locale?: string): DateLabel {
  const { word, days } = relative(iso, today, locale);
  if (days !== null && days < 0) return open ? { text: `Overdue · ${word}`, tone: "danger" } : { text: `Past deadline · ${word}`, tone: "neutral" };
  return { text: `Due ${word}`, tone: open && days === 0 ? "warning" : "neutral" };
}

export function plannedLabel(iso: string, today: string, locale?: string): string {
  return `Planned ${relative(iso, today, locale).word}`;
}

/** Follow-ups are not deadlines: due or past ones ask for attention, they never read as overdue. */
export function followUpLabel(iso: string | null, today: string, locale?: string): DateLabel {
  if (iso === null) return { text: "No follow-up date", tone: "neutral" };
  const { word, days } = relative(iso, today, locale);
  if (days === 0) return { text: "Follow up today", tone: "warning" };
  if (days !== null && days < 0) return { text: `Follow-up due · ${word}`, tone: "warning" };
  return { text: `Follow up ${word}`, tone: "neutral" };
}

export function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** Upcoming view grouping, unchanged from the original rules (7-day window, year-9999 clamp). */
export function bucket(date: string | null, today: string): string {
  if (!date) return "No deadline";
  if (date < today) return "Overdue";
  if (date === today) return "Due today";
  const end = new Date(`${today}T00:00:00.000Z`); end.setUTCDate(end.getUTCDate() + 7);
  const cutoff = end.getUTCFullYear() > 9999 ? "9999-12-31" : end.toISOString().slice(0, 10);
  return date <= cutoff ? "Next 7 days" : "Later";
}

export function followBucket(date: string | null, today: string): string {
  return date === null ? "No follow-up date" : date <= today ? "Follow-up due / overdue" : "Future follow-up";
}

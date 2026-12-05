export const normalizeTitle = (raw: string): string =>
  raw.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");

export type TitleCode =
  | "TITLE_EMPTY"
  | "TITLE_TOO_LONG"
  | "TITLE_CONTROL_CHARACTER"
  | "TITLE_INVALID_UNICODE";

export function titleError(raw: string): TitleCode | null {
  if (/[\uD800-\uDFFF]/u.test(raw)) return "TITLE_INVALID_UNICODE";
  const title = normalizeTitle(raw);
  if (!title) return "TITLE_EMPTY";
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(title))
    return "TITLE_CONTROL_CHARACTER";
  if (Array.from(title).length > 240) return "TITLE_TOO_LONG";
  return null;
}

import { describe, expect, it } from "vitest";
import vectors from "../../fixtures/title-vectors.json";
import { normalizeTitle, titleError } from "./title";

describe("shared title contract", () => {
  for (const vector of vectors) {
    it(`validates ${JSON.stringify(vector.raw)}`, () => {
      expect(titleError(vector.raw)).toBe(vector.code ?? null);
      if (vector.title !== undefined) expect(normalizeTitle(vector.raw)).toBe(vector.title);
    });
  }
  it("counts scalars rather than UTF-16 units and rejects unpaired surrogates", () => {
    expect(titleError("📝".repeat(240))).toBeNull();
    expect(titleError("📝".repeat(241))).toBe("TITLE_TOO_LONG");
    expect(titleError("\ud800")).toBe("TITLE_INVALID_UNICODE");
    expect(titleError("\udc00")).toBe("TITLE_INVALID_UNICODE");
    expect(titleError("a")).toBeNull();
  });
});

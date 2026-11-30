import { describe, expect, it } from "vitest";
import { containsLikePattern } from "../lib/sql-like";

describe("containsLikePattern", () => {
  it("escapes LIKE wildcards so search text matches literally", () => {
    expect(containsLikePattern("AB_12")).toBe("%AB\\_12%");
    expect(containsLikePattern("50%")).toBe("%50\\%%");
    expect(containsLikePattern("a\\b")).toBe("%a\\\\b%");
    expect(containsLikePattern("Luna")).toBe("%Luna%");
  });
});

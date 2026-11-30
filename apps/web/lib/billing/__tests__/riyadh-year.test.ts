import { describe, expect, it } from "vitest";
import { riyadhYear } from "../saudi-invoice-helpers";

describe("riyadhYear", () => {
  it("uses the Riyadh calendar year, not the server's UTC year", () => {
    // 1 Jan 2027 01:30 in Riyadh is still 31 Dec 2026 in UTC.
    expect(riyadhYear(new Date("2026-12-31T22:30:00Z"))).toBe(2027);
  });

  it("keeps the current year until midnight Riyadh time", () => {
    expect(riyadhYear(new Date("2026-12-31T20:59:59Z"))).toBe(2026);
    expect(riyadhYear(new Date("2026-06-15T12:00:00Z"))).toBe(2026);
  });
});

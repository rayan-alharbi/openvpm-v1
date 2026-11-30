import { describe, expect, it } from "vitest";

import { sarInputToHalalas, splitHalalasInTwo } from "../payment-dialog";

describe("POS payment amounts are compared in whole halalas", () => {
  it("parses typed cash into halalas", () => {
    expect(sarInputToHalalas("10.10")).toBe(1010);
    expect(sarInputToHalalas("0.29")).toBe(29); // 0.29 * 100 is 28.999… in floats
    expect(sarInputToHalalas("")).toBe(0);
    expect(sarInputToHalalas("abc")).toBe(0);
    expect(sarInputToHalalas("-5")).toBe(0);
  });

  it("splits any total into two halves that add up exactly", () => {
    for (const total of [1, 2, 1001, 1015, 11500, 99999]) {
      const [a, b] = splitHalalasInTwo(total);
      expect(a + b).toBe(total);
      expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
    }
  });

  it("the old SAR-rounded halves could open unbalanced", () => {
    // 10.01 SAR: rounding each half in SAR gave 5.00 + 5.00 = 10.00.
    const total = 10.01;
    const oldFirst = Math.round((total / 2) * 100) / 100;
    const oldSecond = Math.round((total - total / 2) * 100) / 100;
    const [a, b] = splitHalalasInTwo(Math.round(total * 100));
    expect(a + b).toBe(1001);
    expect(Math.round(oldFirst * 100) + Math.round(oldSecond * 100)).not.toBe(1001);
  });
});

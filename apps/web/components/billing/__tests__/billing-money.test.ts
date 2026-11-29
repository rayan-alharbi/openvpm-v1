import { describe, expect, it } from "vitest";
import {
  halalasToSarString,
  lineAmountHalalas,
  moneyToHalalas,
  parseSarInputToHalalas,
  splitHalalas,
  splitInclusiveHalalas,
  vatOnNetHalalas,
} from "../billing-money";

describe("billing money helpers (halala-exact)", () => {
  it("parses typed SAR amounts to halalas and rejects anything ambiguous", () => {
    expect(parseSarInputToHalalas("100")).toBe(10000);
    expect(parseSarInputToHalalas("100.5")).toBe(10050);
    expect(parseSarInputToHalalas(" 0.01 ")).toBe(1);
    expect(parseSarInputToHalalas("12.")).toBe(1200);
    expect(parseSarInputToHalalas("10.005")).toBeNull();
    expect(parseSarInputToHalalas("-5")).toBeNull();
    expect(parseSarInputToHalalas("1e3")).toBeNull();
    expect(parseSarInputToHalalas("")).toBeNull();
    expect(parseSarInputToHalalas(undefined)).toBeNull();
  });

  it("adds split legs without float drift", () => {
    // 0.1 + 0.2 !== 0.3 in floats; in halalas it is exact.
    const legs = ["0.10", "0.20"].map((v) => parseSarInputToHalalas(v) ?? 0);
    expect(legs.reduce((a, b) => a + b, 0)).toBe(parseSarInputToHalalas("0.30"));
    // 100.10 - 50.05 - 50.05 leaves exactly zero, not 1e-14.
    expect(moneyToHalalas("100.10") - moneyToHalalas("50.05") - moneyToHalalas("50.05")).toBe(0);
  });

  it("splits a balance across legs so the legs always add up exactly", () => {
    expect(splitHalalas(10000, 3)).toEqual([3333, 3333, 3334]);
    expect(splitHalalas(1, 2)).toEqual([0, 1]);
    expect(splitHalalas(11501, 2)).toEqual([5750, 5751]);
    for (const [total, parts] of [[99999, 7], [12345, 4], [0, 3]] as const) {
      expect(splitHalalas(total, parts).reduce((a, b) => a + b, 0)).toBe(total);
    }
    expect(splitHalalas(500, 0)).toEqual([]);
  });

  it("formats halalas as two-decimal SAR strings", () => {
    expect(halalasToSarString(0)).toBe("0.00");
    expect(halalasToSarString(5)).toBe("0.05");
    expect(halalasToSarString(150000025)).toBe("1500000.25");
    expect(halalasToSarString(-1250)).toBe("-12.50");
  });

  it("rounds fractional-quantity line amounts half-up once per line", () => {
    expect(lineAmountHalalas("100.00", 2.5)).toBe(25000);
    expect(lineAmountHalalas("0.33", 1.5)).toBe(50); // 49.5 halalas -> 50
    expect(lineAmountHalalas("10.00", 0)).toBe(0);
    expect(lineAmountHalalas(null, 3)).toBe(0);
  });

  it("computes 15% VAT on a net amount, rounded half-up to the halala", () => {
    expect(vatOnNetHalalas(10000)).toBe(1500);
    expect(vatOnNetHalalas(333)).toBe(50); // 49.95 -> 50
    expect(vatOnNetHalalas(0)).toBe(0);
    expect(vatOnNetHalalas(10000, 0)).toBe(0);
  });

  it("splits a VAT-inclusive credit into net + VAT that sum to the gross", () => {
    expect(splitInclusiveHalalas(11500)).toEqual({ netHalalas: 10000, vatHalalas: 1500 });
    const odd = splitInclusiveHalalas(10001);
    expect(odd.netHalalas + odd.vatHalalas).toBe(10001);
    expect(odd.netHalalas).toBe(8697); // 10001 / 1.15 = 8696.52 -> 8697
    expect(splitInclusiveHalalas(0)).toEqual({ netHalalas: 0, vatHalalas: 0 });
    expect(splitInclusiveHalalas(500, 0)).toEqual({ netHalalas: 500, vatHalalas: 0 });
  });
});

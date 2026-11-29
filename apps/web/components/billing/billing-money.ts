/**
 * Halala-exact helpers for the billing dialogs and invoice view.
 *
 * Money in these screens is entered and displayed in SAR but every comparison,
 * sum and split happens in integer halalas (1 SAR = 100 halalas), so float
 * noise (0.1 + 0.2, 100.10 - 50.05 - 50.05) can never leave a phantom
 * remainder, block a valid payment or flip an invoice status.
 */

export const STANDARD_VAT_BASIS_POINTS = 1500; // 15%

/**
 * Parses a SAR amount typed by a user into halalas. Returns null for anything
 * that is not a non-negative number with at most two decimals, so "10.005",
 * "1e3", "-5" and "" are rejected instead of being silently rounded.
 */
export function parseSarInputToHalalas(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  const match = /^(\d+)(?:\.(\d{0,2}))?$/.exec(trimmed);
  if (!match) return null;
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? "").padEnd(2, "0"));
  const halalas = whole * 100 + fraction;
  return Number.isSafeInteger(halalas) ? halalas : null;
}

/**
 * Converts a stored money value (decimal string or number from the API) to
 * halalas. Invalid or missing values count as zero.
 */
export function moneyToHalalas(value: string | number | null | undefined): number {
  if (value === null || value === undefined || value === "") return 0;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

/** Formats halalas as a plain two-decimal SAR string ("1234.50"). */
export function halalasToSarString(halalas: number): string {
  const sign = halalas < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(halalas));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/**
 * Splits a total across `parts` legs in whole halalas; the last leg takes the
 * remainder so the legs always add up to the total exactly
 * (100.00 over 3 legs is 33.33 + 33.33 + 33.34).
 */
export function splitHalalas(totalHalalas: number, parts: number): number[] {
  if (parts <= 0) return [];
  const total = Math.max(0, Math.trunc(totalHalalas));
  const each = Math.floor(total / parts);
  return Array.from({ length: parts }, (_, i) =>
    i === parts - 1 ? total - each * (parts - 1) : each,
  );
}

/** Line amount in halalas for a fractional quantity (up to 3 decimals), rounded half-up. */
export function lineAmountHalalas(unitPrice: string | number | null | undefined, quantity: number): number {
  const unit = moneyToHalalas(unitPrice);
  if (!Number.isFinite(quantity) || quantity <= 0 || unit <= 0) return 0;
  const scaledQty = BigInt(Math.round(quantity * 1000));
  return Number((BigInt(unit) * scaledQty + 500n) / 1000n);
}

/** VAT on a tax-exclusive amount, rounded half-up to the halala. */
export function vatOnNetHalalas(
  netHalalas: number,
  basisPoints: number = STANDARD_VAT_BASIS_POINTS,
): number {
  if (netHalalas <= 0 || basisPoints <= 0) return 0;
  return Number((BigInt(netHalalas) * BigInt(basisPoints) + 5000n) / 10000n);
}

/**
 * Splits a VAT-inclusive gross into net + VAT the way ZATCA expects:
 * net = round(gross * 10000 / (10000 + rate)), VAT = gross - net.
 */
export function splitInclusiveHalalas(
  grossHalalas: number,
  basisPoints: number = STANDARD_VAT_BASIS_POINTS,
): { netHalalas: number; vatHalalas: number } {
  if (grossHalalas <= 0) return { netHalalas: 0, vatHalalas: 0 };
  if (basisPoints <= 0) return { netHalalas: grossHalalas, vatHalalas: 0 };
  const denominator = BigInt(10000 + basisPoints);
  const net = Number((BigInt(grossHalalas) * 10000n + denominator / 2n) / denominator);
  return { netHalalas: net, vatHalalas: grossHalalas - net };
}

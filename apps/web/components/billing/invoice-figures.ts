import {
  calculateSaudiCreditNoteTotals,
  type SaudiInvoiceTotals,
  type SaudiTaxCategory,
} from "@/lib/billing/saudi-tax";
import { halalasToSarString, lineAmountHalalas, moneyToHalalas } from "./billing-money";

type Money = string | number | null | undefined;

export interface FigureItem {
  id: string;
  quantity: number | string;
  unitPrice: number | string;
  total?: Money;
  taxable?: boolean | null;
  taxCategory?: string | null;
  isTaxInclusive?: boolean | null;
  taxAmount?: Money;
  grossAmount?: Money;
}

export interface FigureInvoice {
  subtotal?: Money;
  tax?: Money;
  total?: Money;
  isTaxInclusive?: boolean | null;
  taxCategory?: string | null;
  items?: readonly FigureItem[];
}

export interface LineFigures {
  qty: number;
  unitHalalas: number;
  netHalalas: number;
  vatHalalas: number;
  grossHalalas: number;
  /** VAT rate the line was charged, in percent (0 when none was charged). */
  ratePercent: number;
}

function percent(vat: number, net: number): number {
  return net > 0 ? Math.round((vat * 10_000) / net) / 100 : 0;
}

/**
 * Line figures from what the invoice charged, never from the clinic's current
 * VAT registration, so the lines always explain the invoice total.
 *
 * Lines come from two writers. The Saudi ledger stores taxAmount/grossAmount and
 * a `total` that already includes VAT. The core ledger leaves both at 0 and
 * stores a net `total`; its VAT exists only on the invoice, so that VAT is spread
 * over the taxable lines with the last one taking the rounding remainder.
 */
export function invoiceLineFigures(invoice: FigureInvoice): Map<string, LineFigures> {
  const items = invoice.items ?? [];
  const result = new Map<string, LineFigures>();
  const core: Array<{ id: string; line: LineFigures }> = [];
  let storedVat = 0;

  for (const item of items) {
    const qty = Number(item.quantity) || 1;
    const unitHalalas = moneyToHalalas(item.unitPrice);
    // A stored 0.00 is a real price (a fully discounted line).
    const hasTotal = item.total !== null && item.total !== undefined && item.total !== "";
    const amount = hasTotal ? moneyToHalalas(item.total) : lineAmountHalalas(item.unitPrice, qty);
    const vat = moneyToHalalas(item.taxAmount);

    if (vat > 0 || moneyToHalalas(item.grossAmount) > 0) {
      storedVat += vat;
      const standard = item.taxCategory === "standard_15";
      result.set(item.id, {
        qty,
        unitHalalas,
        netHalalas: amount - vat,
        vatHalalas: vat,
        grossHalalas: amount,
        ratePercent: standard || vat > 0 ? 15 : 0,
      });
      continue;
    }

    const line: LineFigures = {
      qty,
      unitHalalas,
      netHalalas: amount,
      vatHalalas: 0,
      grossHalalas: amount,
      ratePercent: 0,
    };
    result.set(item.id, line);
    if (item.taxable !== false && amount > 0) core.push({ id: item.id, line });
  }

  const vatToSpread = Math.max(0, moneyToHalalas(invoice.tax) - storedVat);
  const taxable = core.reduce((sum, entry) => sum + entry.line.netHalalas, 0);
  if (vatToSpread > 0 && taxable > 0) {
    let left = vatToSpread;
    const rate = percent(vatToSpread, invoice.isTaxInclusive ? taxable - vatToSpread : taxable);
    core.forEach(({ line }, index) => {
      const share =
        index === core.length - 1
          ? left
          : Math.min(left, Math.round((vatToSpread * line.netHalalas) / taxable));
      left -= share;
      line.vatHalalas = share;
      line.ratePercent = rate;
      if (invoice.isTaxInclusive) line.netHalalas -= share;
      else line.grossHalalas += share;
    });
  }
  return result;
}

/** Net and VAT inside a credited gross amount, in the invoice's own proportion. */
export function splitCreditByInvoice(invoice: FigureInvoice, grossHalalas: number) {
  const gross = Math.max(0, grossHalalas);
  const tax = moneyToHalalas(invoice.tax);
  const total = moneyToHalalas(invoice.total);
  const vatHalalas =
    tax > 0 && total > 0
      ? Number((BigInt(gross) * BigInt(tax) + BigInt(total) / 2n) / BigInt(total))
      : 0;
  return {
    netHalalas: gross - vatHalalas,
    vatHalalas,
    ratePercent: vatHalalas > 0 ? percent(tax, total - tax) : 0,
  };
}

export interface CreditLineInput {
  lineId?: string;
  quantity?: number;
  creditAmount: string;
  taxCategory?: SaudiTaxCategory;
}

export interface CreditRequest {
  amount?: string;
  isTaxInclusive?: boolean;
  creditLines?: CreditLineInput[];
}

function chargedCategory(item: FigureItem, line: LineFigures): SaudiTaxCategory {
  if (line.vatHalalas > 0) return "standard_15";
  switch (item.taxCategory) {
    case "zero_rated":
    case "exempt":
    case "out_of_scope":
      return item.taxCategory;
    default:
      return "exempt";
  }
}

/**
 * Credits invoice lines at the price charged. The server's quantity path uses
 * the list price and ignores discounts, so the amount is sent explicitly, net
 * or gross to match the mode the server applies to the whole invoice.
 */
export function creditLinesRequest(
  invoice: FigureInvoice,
  selected: ReadonlyArray<{ lineId: string; quantity: number }>,
): CreditRequest {
  const figures = invoiceLineFigures(invoice);
  const creditLines: CreditLineInput[] = [];
  for (const { lineId, quantity } of selected) {
    const item = invoice.items?.find((candidate) => candidate.id === lineId);
    const line = figures.get(lineId);
    if (!item || !line || quantity <= 0) continue;
    const base = invoice.isTaxInclusive ? line.grossHalalas : line.netHalalas;
    const share = Math.min(quantity, line.qty);
    const whole = BigInt(Math.round(line.qty * 1000));
    const part = BigInt(Math.round(share * 1000));
    const credit = Number((BigInt(base) * part + whole / 2n) / whole);
    if (credit <= 0) continue;
    creditLines.push({
      lineId,
      quantity: share,
      creditAmount: halalasToSarString(credit),
      taxCategory: chargedCategory(item, line),
    });
  }
  return { creditLines };
}

/** Credits an amount the user typed as the final, VAT-inclusive figure. */
export function creditAmountRequest(invoice: FigureInvoice, grossHalalas: number): CreditRequest {
  const amount = halalasToSarString(grossHalalas);
  if (moneyToHalalas(invoice.tax) === 0) {
    // No VAT was charged, so none may be reversed. Only a line can say so.
    return { creditLines: [{ creditAmount: amount, taxCategory: "exempt" }] };
  }
  return { amount, isTaxInclusive: true };
}

/** Runs the server's own calculation, so the preview is what gets recorded. */
export function creditRequestTotals(invoice: FigureInvoice, request: CreditRequest) {
  const base = { totalHalalas: 0, lines: [] } as unknown as SaudiInvoiceTotals;
  const lines = request.creditLines
    ? request.creditLines.map((line) => ({
        creditAmountSar: line.creditAmount,
        taxCategory: line.taxCategory,
        isTaxInclusive: Boolean(invoice.isTaxInclusive),
        reasonCode: "",
      }))
    : [
        {
          creditAmountSar: request.amount ?? "0.00",
          taxCategory: (invoice.taxCategory as SaudiTaxCategory) || ("standard_15" as const),
          isTaxInclusive: request.isTaxInclusive ?? Boolean(invoice.isTaxInclusive),
          reasonCode: "",
        },
      ];
  const totals = calculateSaudiCreditNoteTotals(base, lines);
  return {
    netHalalas: totals.creditedSubtotalHalalas,
    vatHalalas: totals.creditedTaxHalalas,
    totalHalalas: totals.creditedTotalHalalas,
  };
}

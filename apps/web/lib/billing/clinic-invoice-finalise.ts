/**
 * Fields clinic billing (dashboard invoices, visit check-out, wellness plans,
 * field visits) must write so Saudi reporting reads its invoices the same way
 * as invoices issued from the Saudi billing screens.
 *
 * Long term both billing paths should share one tax engine (`saudi-tax.ts`);
 * keep these rules here so that consolidation touches one place.
 */
import { sql } from "drizzle-orm";
import { invoices } from "@openpims/db";
import { taxRateToBasisPoints } from "./invoice-tax";

/**
 * Issue date for an invoice leaving draft. Keeps an issue date already set,
 * since an issued invoice's date is part of its tax record.
 */
export function invoiceIssueDateOnFinalise() {
  return sql`coalesce(${invoices.issueDate}, now())`;
}

export type ClinicInvoiceLineTaxFields = {
  taxCategory: string;
  taxRate: string;
  taxAmount: string;
  grossAmount: string;
};

function centsToDecimal(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/**
 * Per-line tax snapshot for clinic-billing invoice lines. Clinic billing rounds
 * tax once per invoice (`calculateInvoiceTaxTotals`); this spreads that header
 * tax over the taxable lines in proportion to their totals, with any rounding
 * remainder on the last taxable line, so line taxes add up to the header tax
 * exactly. Non-taxable lines are exempt with no tax.
 */
export function allocateClinicInvoiceLineTax(
  lines: readonly { lineTotalCents: number; taxable: boolean }[],
  invoiceTaxCents: number,
  taxRatePercent: string,
): ClinicInvoiceLineTaxFields[] {
  const basisPoints = taxRateToBasisPoints(taxRatePercent);
  const taxRate = (basisPoints / 10_000).toFixed(4);
  // Clinic billing has a single practice rate. At 15% a taxable line is
  // standard-rated; any other rate is still recorded as standard with the
  // practice's actual rate, since clinic billing has no other category.
  const taxableCategory = "standard_15";

  const taxableBase = lines.reduce(
    (sum, line) => (line.taxable ? sum + line.lineTotalCents : sum),
    0,
  );
  // The remainder goes on the last taxable line that has an amount.
  let lastTaxableIndex = -1;
  lines.forEach((line, index) => {
    if (line.taxable && (line.lineTotalCents > 0 || lastTaxableIndex === -1)) {
      lastTaxableIndex = index;
    }
  });

  let allocated = 0;
  return lines.map((line, index) => {
    if (!line.taxable) {
      return {
        taxCategory: "exempt",
        taxRate: "0.0000",
        taxAmount: "0.00",
        grossAmount: centsToDecimal(line.lineTotalCents),
      };
    }
    let lineTax: number;
    if (index === lastTaxableIndex) {
      lineTax = invoiceTaxCents - allocated;
    } else if (taxableBase === 0) {
      lineTax = 0;
    } else {
      lineTax = Number(
        (BigInt(invoiceTaxCents) * BigInt(line.lineTotalCents)) / BigInt(taxableBase),
      );
    }
    allocated += lineTax;
    return {
      taxCategory: taxableCategory,
      taxRate,
      taxAmount: centsToDecimal(lineTax),
      grossAmount: centsToDecimal(line.lineTotalCents + lineTax),
    };
  });
}

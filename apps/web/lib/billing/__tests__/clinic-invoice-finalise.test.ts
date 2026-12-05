import { describe, expect, it } from "vitest";
import { allocateClinicInvoiceLineTax } from "../clinic-invoice-finalise";
import { calculateInvoiceTaxTotals, sarToHalalas } from "../invoice-tax";

describe("allocateClinicInvoiceLineTax", () => {
  it("splits the invoice tax over taxable lines and exempts the rest", () => {
    const lines = [
      { lineTotalCents: 10000, taxable: true },
      { lineTotalCents: 5000, taxable: false },
    ];
    const totals = calculateInvoiceTaxTotals(lines, "15.00");
    const fields = allocateClinicInvoiceLineTax(lines, totals.taxCents, "15.00");

    expect(fields).toEqual([
      { taxCategory: "standard_15", taxRate: "0.1500", taxAmount: "15.00", grossAmount: "115.00" },
      { taxCategory: "exempt", taxRate: "0.0000", taxAmount: "0.00", grossAmount: "50.00" },
    ]);
    const lineTax = fields.reduce((sum, f) => sum + sarToHalalas(f.taxAmount), 0);
    expect(lineTax).toBe(totals.taxCents);
  });

  it("keeps line taxes summing to the header tax across awkward roundings", () => {
    for (const rate of ["15.00", "8.25", "5.00"]) {
      const lines = [
        { lineTotalCents: 333, taxable: true },
        { lineTotalCents: 1, taxable: true },
        { lineTotalCents: 999, taxable: false },
        { lineTotalCents: 12345, taxable: true },
        { lineTotalCents: 0, taxable: true },
      ];
      const totals = calculateInvoiceTaxTotals(lines, rate);
      const fields = allocateClinicInvoiceLineTax(lines, totals.taxCents, rate);
      const lineTax = fields.reduce((sum, f) => sum + sarToHalalas(f.taxAmount), 0);
      expect(lineTax).toBe(totals.taxCents);
      expect(fields.every((f) => !f.taxAmount.startsWith("-"))).toBe(true);
      expect(fields[4]!.taxAmount).toBe("0.00");
    }
  });

  it("records a non-15% practice rate on taxable lines", () => {
    const [field] = allocateClinicInvoiceLineTax(
      [{ lineTotalCents: 10000, taxable: true }],
      825,
      "8.25",
    );
    expect(field).toEqual({
      taxCategory: "standard_15",
      taxRate: "0.0825",
      taxAmount: "8.25",
      grossAmount: "108.25",
    });
  });
});

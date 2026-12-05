import { describe, expect, it } from "vitest";
import { getTableName } from "drizzle-orm";
import { getCreditedSoFar } from "../credit-notes";

const PRACTICE = "11111111-1111-4000-8000-111111111111";
const INVOICE = "22222222-2222-4000-8000-222222222222";
const ITEM = "44444444-4444-4000-8000-444444444444";

/** Returns every row of a table, so only the helper's own filtering counts. */
function fakeDb(tables: Record<string, any[]>) {
  return {
    select: () => {
      let rows: any[] = [];
      const q: any = {
        from: (table: any) => {
          rows = tables[getTableName(table)] ?? [];
          return q;
        },
        where: () => q,
        then: (resolve: any) => resolve(rows),
      };
      return q;
    },
  };
}

const note = (id: string, invoiceId: string, totalHalalas: number, extra: object = {}) => ({
  id,
  practiceId: PRACTICE,
  originalInvoiceId: invoiceId,
  status: "issued",
  totalHalalas,
  deletedAt: null,
  ...extra,
});
const line = (creditNoteId: string, quantity: string, totalHalalas: number, taxHalalas: number) => ({
  creditNoteId,
  practiceId: PRACTICE,
  originalInvoiceItemId: ITEM,
  quantity,
  subtotalHalalas: totalHalalas - taxHalalas,
  taxHalalas,
  totalHalalas,
  deletedAt: null,
});

describe("getCreditedSoFar", () => {
  it("does not count void or deleted notes of the invoice", async () => {
    const db = fakeDb({
      saudi_credit_notes: [
        note("n-live", INVOICE, 11500),
        note("n-void", INVOICE, 23000, { status: "void" }),
        note("n-deleted", INVOICE, 5000, { deletedAt: new Date() }),
      ],
      saudi_credit_note_lines: [
        line("n-live", "1.000", 11500, 1500),
        line("n-void", "2.000", 23000, 3000),
        line("n-deleted", "1.000", 5000, 652),
        line("n-other", "1.000", 7000, 913),
      ],
    });

    const credited = await getCreditedSoFar(db, { practiceId: PRACTICE, invoiceId: INVOICE });
    expect(credited.totalHalalas).toBe(11500);
    expect(credited.byLine.get(ITEM)).toEqual({
      quantityThousandths: 1000,
      quantity: 1,
      subtotalHalalas: 10000,
      taxHalalas: 1500,
      totalHalalas: 11500,
    });
  });

  it("ignores credit lines of other invoices' notes", async () => {
    const db = fakeDb({
      saudi_credit_notes: [note("n-live", INVOICE, 11500)],
      saudi_credit_note_lines: [line("n-live", "1.000", 11500, 1500), line("n-other", "3.000", 34500, 4500)],
    });
    const credited = await getCreditedSoFar(db, { practiceId: PRACTICE, invoiceId: INVOICE });
    expect(credited.byLine.get(ITEM)?.quantity).toBe(1);
    expect(credited.byLine.get(ITEM)?.totalHalalas).toBe(11500);
  });

  it("returns nothing credited when every note is void", async () => {
    const db = fakeDb({
      saudi_credit_notes: [note("n-void", INVOICE, 11500, { status: "void" })],
      saudi_credit_note_lines: [line("n-void", "1.000", 11500, 1500)],
    });
    const credited = await getCreditedSoFar(db, { practiceId: PRACTICE, invoiceId: INVOICE });
    expect(credited.totalHalalas).toBe(0);
    expect(credited.byLine.size).toBe(0);
  });
});

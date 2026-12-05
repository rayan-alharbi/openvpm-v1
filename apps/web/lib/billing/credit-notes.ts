import { and, eq, inArray, isNull } from "drizzle-orm";
import { saudiCreditNotes, saudiCreditNoteLines } from "@openpims/db";

type CreditDb = {
  select: (...args: any[]) => any;
};

export interface CreditedLine {
  /** Units credited so far, in thousandths of a unit (exact). */
  quantityThousandths: number;
  /** Units credited so far. */
  quantity: number;
  subtotalHalalas: number;
  taxHalalas: number;
  totalHalalas: number;
}

export interface CreditedSoFar {
  /** Everything credited against the invoice, including amount-only notes. */
  totalHalalas: number;
  /** Credited so far per original invoice line id. */
  byLine: Map<string, CreditedLine>;
}

/**
 * What one invoice has been credited so far. Counts only that invoice's
 * credit notes that are neither void nor deleted, so voiding a note gives the
 * amount back and other invoices' notes never use it up.
 */
export async function getCreditedSoFar(
  db: CreditDb,
  input: {
    practiceId: string;
    invoiceId: string;
    /** Leave this note out, e.g. the one an idempotent retry would replay. */
    excludeCreditNoteId?: string;
  },
): Promise<CreditedSoFar> {
  const notes: Array<{ id: string; status: string; totalHalalas: number | null; deletedAt?: Date | null }> =
    await db
      .select()
      .from(saudiCreditNotes)
      .where(
        and(
          eq(saudiCreditNotes.practiceId, input.practiceId),
          eq(saudiCreditNotes.originalInvoiceId, input.invoiceId),
          isNull(saudiCreditNotes.deletedAt),
        ),
      );

  const counted = notes.filter(
    (cn) => cn.status !== "void" && !cn.deletedAt && cn.id !== input.excludeCreditNoteId,
  );
  const result: CreditedSoFar = {
    totalHalalas: counted.reduce((sum, cn) => sum + Number(cn.totalHalalas ?? 0), 0),
    byLine: new Map(),
  };
  if (counted.length === 0) return result;

  const noteIds = new Set(counted.map((cn) => cn.id));
  const lines: Array<{
    creditNoteId: string;
    originalInvoiceItemId: string | null;
    quantity: string | number;
    subtotalHalalas: number;
    taxHalalas: number;
    totalHalalas: number;
    deletedAt?: Date | null;
  }> = await db
    .select()
    .from(saudiCreditNoteLines)
    .where(
      and(
        eq(saudiCreditNoteLines.practiceId, input.practiceId),
        inArray(saudiCreditNoteLines.creditNoteId, [...noteIds]),
        isNull(saudiCreditNoteLines.deletedAt),
      ),
    );

  for (const line of lines) {
    if (!noteIds.has(line.creditNoteId) || line.deletedAt || !line.originalInvoiceItemId) continue;
    const entry = result.byLine.get(line.originalInvoiceItemId) ?? {
      quantityThousandths: 0,
      quantity: 0,
      subtotalHalalas: 0,
      taxHalalas: 0,
      totalHalalas: 0,
    };
    entry.quantityThousandths += Math.round(Number(line.quantity ?? 0) * 1000);
    entry.quantity = entry.quantityThousandths / 1000;
    entry.subtotalHalalas += Number(line.subtotalHalalas ?? 0);
    entry.taxHalalas += Number(line.taxHalalas ?? 0);
    entry.totalHalalas += Number(line.totalHalalas ?? 0);
    result.byLine.set(line.originalInvoiceItemId, entry);
  }
  return result;
}

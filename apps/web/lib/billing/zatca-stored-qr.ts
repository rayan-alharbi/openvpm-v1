/**
 * The QR of an invoice's ZATCA Phase 2 document, as stored when the document
 * was signed (`zatca_invoices.qr_code`). Receipts and invoice views show this
 * QR once the clinic reports to ZATCA, so the printed QR is the one in the
 * reported XML: same totals, hash, signature and certificate.
 *
 * Kept apart from zatca-outbox.ts so the invoice helpers can read it without
 * importing the outbox (which itself builds documents from those helpers).
 */

import { and, desc, eq, isNull } from "drizzle-orm";
import { zatcaInvoices } from "@openpims/db";

const rowsOf = (value: unknown): any[] => (Array.isArray(value) ? value : []);

/**
 * The QR of the invoice's live (not rejected) standard or simplified
 * document, or null when it has none. Credit and debit notes have their own
 * documents and are not returned for the invoice they correct.
 */
export async function findStoredZatcaQrCode(
  db: any,
  params: { practiceId: string; invoiceId: string }
): Promise<string | null> {
  if (!db || typeof db.select !== "function") return null;
  const documents = rowsOf(
    await db
      .select({
        invoiceId: zatcaInvoices.invoiceId,
        practiceId: zatcaInvoices.practiceId,
        documentType: zatcaInvoices.documentType,
        zatcaStatus: zatcaInvoices.zatcaStatus,
        qrCode: zatcaInvoices.qrCode,
        deletedAt: zatcaInvoices.deletedAt,
      })
      .from(zatcaInvoices)
      .where(
        and(
          eq(zatcaInvoices.invoiceId, params.invoiceId),
          eq(zatcaInvoices.practiceId, params.practiceId),
          isNull(zatcaInvoices.deletedAt)
        )
      )
      .orderBy(desc(zatcaInvoices.createdAt))
  );
  const live = documents.find(
    (d: any) =>
      d.invoiceId === params.invoiceId &&
      d.practiceId === params.practiceId &&
      !d.deletedAt &&
      (d.documentType === "standard" || d.documentType === "simplified") &&
      d.zatcaStatus !== "rejected" &&
      typeof d.qrCode === "string" &&
      d.qrCode.length > 0
  );
  return live?.qrCode ?? null;
}

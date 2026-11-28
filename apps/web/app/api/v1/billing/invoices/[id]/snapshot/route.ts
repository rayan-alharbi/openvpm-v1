import { NextResponse } from "next/server";
import { db } from "@openpims/db/client";
import { withTenant } from "@/lib/tenant-db";
import {
  apiError,
  notFound,
  withErrorHandling,
} from "@/lib/compat/shared/errors";
import { isUuid } from "@/lib/compat/shared/validation";
import { assertActivePractice } from "@/lib/compat/shared/active-practice";
import { authBillingRead } from "@/app/api/v1/billing/invoices/route";
import { loadFullSaudiInvoice } from "@/lib/billing/saudi-invoice-helpers";
import {
  createPrintRecord,
  type SaudiPrintType,
} from "@/lib/billing/saudi-invoice-snapshot";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/billing/invoices/:id/snapshot
 *
 * Retrieves the immutable Saudi e-invoice snapshot for an issued invoice,
 * including ZATCA QR payload, decoded TLV data tags, and independent print record.
 * Strictly respects clinic tax registration status (no fake ZATCA QR generated when unregistered).
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withErrorHandling(async () => {
    const { id } = await params;
    const auth = await authBillingRead(req);
    if (!auth.ok) return auth.response;

    if (!isUuid(id)) {
      return apiError("Invoice id must be a valid UUID", 400);
    }

    const { practiceId } = auth.ctx;
    const url = new URL(req.url);
    const printType = (url.searchParams.get("print_type") as SaudiPrintType) || "a4_simplified";

    return await withTenant(db, practiceId, async (tx) => {
      const active = await assertActivePractice(tx as any, practiceId);
      if (!active.ok) return active.response;

      try {
        const fullInvoice = await loadFullSaudiInvoice(id, practiceId, tx);

        if (!fullInvoice.snapshot) {
          return apiError("Unable to generate snapshot for invoice with no line items", 400);
        }

        const printRecord = createPrintRecord(fullInvoice.snapshot, {
          printType,
        });

        return NextResponse.json({
          invoiceId: fullInvoice.id,
          invoiceNumber: fullInvoice.invoiceNumber,
          status: fullInvoice.status,
          issuedAt: fullInvoice.snapshot.issuedAt,
          snapshot: fullInvoice.snapshot,
          tlvData: fullInvoice.tlvData,
          zatcaQrPayload: fullInvoice.zatcaQrPayload,
          isUnregisteredClinic: fullInvoice.snapshot.isTaxExemptEntity,
          qrCodeStatus: fullInvoice.snapshot.qrCodeStatus,
          printRecord,
        });
      } catch (err: any) {
        if (err?.code === "NOT_FOUND" || err?.message === "Invoice not found.") {
          return notFound("Invoice");
        }
        throw err;
      }
    });
  });
}

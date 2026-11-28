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
  buildThermalReceiptData,
  renderThermalReceiptHtml,
} from "@/lib/billing/saudi-thermal-receipt";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/billing/invoices/:id/receipt
 *
 * Retrieves 80mm POS thermal receipt payload or standalone printable HTML preview.
 * Query Parameters:
 * - format: 'json' (default) | 'html'
 *
 * Honors unregistered clinic status: omits ZATCA QR code and renders mandatory
 * VAT non-registration notice when clinic is unregistered or VAT number is missing.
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
    const format = url.searchParams.get("format") || "json";

    return await withTenant(db, practiceId, async (tx) => {
      const active = await assertActivePractice(tx as any, practiceId);
      if (!active.ok) return active.response;

      try {
        const fullInvoice = await loadFullSaudiInvoice(id, practiceId, tx);

        const receipt = buildThermalReceiptData({
          invoice: fullInvoice,
          practice: fullInvoice.practice,
          client: fullInvoice.client,
          patient: fullInvoice.patient,
          lines: fullInvoice.lines,
          payments: fullInvoice.payments,
          snapshot: fullInvoice.snapshot,
        });

        const htmlPreview = await renderThermalReceiptHtml(receipt);

        if (format === "html") {
          return new NextResponse(htmlPreview, {
            status: 200,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
            },
          });
        }

        return NextResponse.json({
          invoiceId: fullInvoice.id,
          invoiceNumber: fullInvoice.invoiceNumber,
          status: fullInvoice.status,
          receipt,
          htmlPreview,
          isVatRegistered: receipt.seller.isTaxRegistered ?? false,
          qrCodeStatus: receipt.zatcaQrPayload ? "generated" : "omitted_unregistered",
          zatcaQrPayload: receipt.zatcaQrPayload,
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

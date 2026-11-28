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

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/billing/invoices/:id
 *
 * Retrieves full details for a single invoice within the tenant's practice,
 * including items, payments, credit notes, calculated totals, and snapshot.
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

    return await withTenant(db, practiceId, async (tx) => {
      const active = await assertActivePractice(tx as any, practiceId);
      if (!active.ok) return active.response;

      try {
        const fullInvoice = await loadFullSaudiInvoice(id, practiceId, tx);
        return NextResponse.json(fullInvoice);
      } catch (err: any) {
        if (err?.code === "NOT_FOUND" || err?.message === "Invoice not found.") {
          return notFound("Invoice");
        }
        throw err;
      }
    });
  });
}

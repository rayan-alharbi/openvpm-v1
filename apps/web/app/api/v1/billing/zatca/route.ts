import { NextResponse } from "next/server";
import { z } from "zod";
import {
  authBillingRead,
  authBillingWrite,
} from "../invoices/route";
import {
  getInvoiceZatcaStatus,
  processZatcaOutboxJobs,
  reconcileZatcaInvoice,
  issueAndEnqueueZatcaInvoice,
  getEgsUnitsList,
} from "@/lib/billing/zatca-outbox";
import { apiError, notFound } from "@/lib/compat/shared/errors";
import { readJsonRequestBody } from "@/lib/request-json";
import { db } from "@openpims/db/client";
import { withTenant } from "@/lib/tenant-db";
import { redactEgsUnit } from "@/server/lib/zatca-redact";
import { publicZatcaError } from "@/server/lib/zatca-errors";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/billing/zatca
 * Handles:
 * - GET /api/v1/billing/zatca?invoiceId=...
 * - GET /api/v1/billing/zatca/status?invoiceId=...
 */
export async function GET(req: Request) {
  const auth = await authBillingRead(req);
  if (!auth.ok) {
    return auth.response;
  }

  const url = new URL(req.url);
  const invoiceId = url.searchParams.get("invoiceId");
  const action = url.searchParams.get("action");

  if (action === "egs-units") {
    const units = await withTenant(db, auth.ctx.practiceId, (tx) =>
      getEgsUnitsList({ practiceId: auth.ctx.practiceId, db: tx }),
    );
    return NextResponse.json({
      ok: true,
      data: units.map((unit: Record<string, unknown>) => redactEgsUnit(unit)),
    });
  }

  if (!invoiceId) {
    return apiError("invoiceId query parameter is required.", 400);
  }

  // Validate UUID format
  const uuidRegex =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(invoiceId)) {
    return apiError("invoiceId must be a valid UUID.", 400);
  }

  const status = await withTenant(db, auth.ctx.practiceId, (tx) =>
    getInvoiceZatcaStatus({ invoiceId, practiceId: auth.ctx.practiceId, db: tx }),
  );

  if (!status) {
    return notFound(`ZATCA record not found for invoice: ${invoiceId}`);
  }

  return NextResponse.json({
    ok: true,
    data: status,
  });
}

/**
 * POST /api/v1/billing/zatca
 * Handles:
 * - POST /api/v1/billing/zatca/process-outbox
 * - POST /api/v1/billing/zatca (body: { action: "process-outbox" | "reconcile" | "issue" })
 */
export async function POST(req: Request) {
  const auth = await authBillingWrite(req);
  if (!auth.ok) {
    return auth.response;
  }

  const url = new URL(req.url);
  const bodyResult = await readJsonRequestBody(req).catch(() => ({ ok: false as const, reason: "invalid_json" as const }));
  const body: Record<string, any> = (bodyResult.ok && typeof bodyResult.data === "object" && bodyResult.data !== null)
    ? (bodyResult.data as Record<string, any>)
    : {};

  const isProcessOutboxPath = url.pathname.endsWith("/process-outbox");
  const action = isProcessOutboxPath
    ? "process-outbox"
    : body?.action || url.searchParams.get("action") || "process-outbox";

  try {
    if (action === "process-outbox") {
      const batchSize = typeof body?.batchSize === "number" ? body.batchSize : undefined;
      const maxRetries = typeof body?.maxRetries === "number" ? body.maxRetries : undefined;

      const result = await withTenant(db, auth.ctx.practiceId, (tx) =>
        processZatcaOutboxJobs({
          batchSize,
          maxRetries,
          practiceId: auth.ctx.practiceId,
          db: tx,
        }),
      );

      return NextResponse.json({
        ok: true,
        data: result,
      });
    }

    if (action === "reconcile") {
      if (!body?.invoiceId) {
        return apiError("invoiceId is required for reconciliation.", 400);
      }

      const result = await withTenant(db, auth.ctx.practiceId, (tx) =>
        reconcileZatcaInvoice({
          invoiceId: body.invoiceId,
          practiceId: auth.ctx.practiceId,
          db: tx,
        }),
      );

      return NextResponse.json({
        ok: true,
        data: result,
      });
    }

    if (action === "issue") {
      if (!body?.egsUnitId || !body?.invoiceId || !body?.documentType) {
        return apiError("egsUnitId, invoiceId, and documentType are required.", 400);
      }

      const result = await withTenant(db, auth.ctx.practiceId, (tx) => issueAndEnqueueZatcaInvoice({
        practiceId: auth.ctx.practiceId,
        egsUnitId: body.egsUnitId,
        invoiceId: body.invoiceId,
        documentType: body.documentType,
        subtype: body.subtype,
        uuid: body.uuid,
        invoiceNumber: body.invoiceNumber,
        ublInput: body.ublInput,
      }, { db: tx }));

      return NextResponse.json({
        ok: true,
        data: result,
      });
    }

    return apiError(`Unknown action: ${action}`, 400);
  } catch (err) {
    const safe = publicZatcaError(err, `rest:${action}`);
    return apiError(safe.message, safe.status);
  }
}

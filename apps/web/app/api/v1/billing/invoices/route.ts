import { NextResponse } from "next/server";
import { and, desc, eq, ilike, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getServerSession } from "next-auth";
import { randomUUID } from "node:crypto";
import { authOptions } from "@/lib/auth";
import { db } from "@openpims/db/client";
import { invoices, invoiceItems, clients } from "@openpims/db";
import { verifyApiKey } from "@/lib/api-auth";
import { withTenant } from "@/lib/tenant-db";
import {
  apiError,
  badRequest,
  notFound,
  validationError,
  withErrorHandling,
} from "@/lib/compat/shared/errors";
import {
  parsePagination,
  parseCursorPagination,
  paginated,
} from "@/lib/compat/shared/pagination";
import { handleIdempotency } from "@/lib/compat/shared/idempotency";
import { isUuid } from "@/lib/compat/shared/validation";
import { readJsonRequestBody } from "@/lib/request-json";
import { assertActivePractice } from "@/lib/compat/shared/active-practice";
import {
  calculateSaudiInvoiceTotals,
  type SaudiLineItemInput,
  type SaudiTaxCategory,
} from "@/lib/billing/saudi-tax";
import {
  generateSequentialInvoiceNumber,
  loadFullSaudiInvoice,
} from "@/server/routers/saudi-billing";

export const dynamic = "force-dynamic";

export interface BillingAuthContext {
  practiceId: string;
  userId?: string;
  userRole?: string;
}

export type BillingAuthResult =
  | { ok: true; ctx: BillingAuthContext }
  | { ok: false; response: NextResponse };

export async function authBillingRead(req: Request): Promise<BillingAuthResult> {
  const authHeader =
    req.headers.get("authorization") || req.headers.get("x-api-key");

  if (authHeader) {
    let auth = await verifyApiKey(req, "billing:read");
    if (!auth.ok && auth.response.status === 403) {
      const fallback = await verifyApiKey(req, "records:read");
      if (fallback.ok) auth = fallback;
    }
    if (auth.ok) {
      return {
        ok: true,
        ctx: { practiceId: auth.ctx.practiceId },
      };
    }
    return auth;
  }

  const session = (await getServerSession(authOptions)) as any;
  if (session?.user?.practiceId) {
    return {
      ok: true,
      ctx: {
        practiceId: session.user.practiceId,
        userId: session.user.id,
        userRole: session.user.role,
      },
    };
  }

  return await verifyApiKey(req, "billing:read");
}

export async function authBillingWrite(req: Request): Promise<BillingAuthResult> {
  const authHeader =
    req.headers.get("authorization") || req.headers.get("x-api-key");

  if (authHeader) {
    let auth = await verifyApiKey(req, "billing:write");
    if (!auth.ok && auth.response.status === 403) {
      const fallback = await verifyApiKey(req, "records:write");
      if (fallback.ok) auth = fallback;
    }
    if (auth.ok) {
      return {
        ok: true,
        ctx: { practiceId: auth.ctx.practiceId },
      };
    }
    return auth;
  }

  const session = (await getServerSession(authOptions)) as any;
  if (session?.user?.practiceId) {
    if (session.user.role === "viewer") {
      return {
        ok: false,
        response: apiError(
          "Viewer accounts do not have write access to billing.",
          403,
        ),
      };
    }
    return {
      ok: true,
      ctx: {
        practiceId: session.user.practiceId,
        userId: session.user.id,
        userRole: session.user.role,
      },
    };
  }

  return await verifyApiKey(req, "billing:write");
}

const createInvoiceSchema = z.object({
  action: z.enum(["draft", "issue"]).default("draft"),
  clientId: z.string().uuid(),
  patientId: z.string().uuid().optional().nullable(),
  appointmentId: z.string().uuid().optional().nullable(),
  dueDate: z.string().optional().nullable(),
  currency: z.string().default("SAR"),
  isTaxInclusive: z.boolean().default(false),
  taxCategory: z
    .enum(["standard_15", "zero_rated", "exempt", "out_of_scope"])
    .default("standard_15"),
  lines: z
    .array(
      z.object({
        description: z.string().min(1).max(500),
        itemId: z.string().uuid().optional().nullable(),
        itemType: z.enum(["service", "product"]).default("service"),
        quantity: z.number().positive().default(1),
        unitPrice: z.union([z.string(), z.number()]),
        taxCategory: z
          .enum(["standard_15", "zero_rated", "exempt", "out_of_scope"])
          .default("standard_15"),
        discount: z.union([z.string(), z.number()]).optional().default("0.00"),
        isTaxInclusive: z.boolean().optional(),
      }),
    )
    .min(1, "At least one line item is required."),
});

const issueInvoiceActionSchema = z.object({
  action: z.literal("issue_existing"),
  invoiceId: z.string().uuid(),
});

/**
 * GET /api/v1/billing/invoices
 * List tenant customer invoices with filtering and pagination.
 */
export async function GET(req: Request) {
  return withErrorHandling(async () => {
    const auth = await authBillingRead(req);
    if (!auth.ok) return auth.response;

    const { practiceId } = auth.ctx;
    const url = new URL(req.url);

    const cursorResult = parseCursorPagination(url.searchParams);
    if (!cursorResult.ok) {
      return badRequest(cursorResult.error);
    }

    const pagination = parsePagination(url.searchParams);
    const statusParam = url.searchParams.get("status");
    const clientIdParam = url.searchParams.get("client_id");

    return await withTenant(db, practiceId, async (tx) => {
      const active = await assertActivePractice(tx as any, practiceId);
      if (!active.ok) return active.response;

      const conditions = [
        eq(invoices.practiceId, practiceId),
        isNull(invoices.deletedAt),
      ];

      if (statusParam) {
        conditions.push(eq(invoices.status, statusParam as any));
      }
      if (clientIdParam && isUuid(clientIdParam)) {
        conditions.push(eq(invoices.clientId, clientIdParam));
      }

      const [countResult] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(invoices)
        .where(and(...conditions));

      const total = countResult?.count ?? 0;

      const rows = await tx
        .select()
        .from(invoices)
        .where(and(...conditions))
        .orderBy(desc(invoices.createdAt))
        .limit(pagination.limit)
        .offset(pagination.offset);

      return NextResponse.json(paginated(rows, pagination, total));
    });
  }, req);
}

/**
 * POST /api/v1/billing/invoices
 * Create a new draft invoice or issue an invoice.
 */
export async function POST(req: Request) {
  const auth = await authBillingWrite(req);
  if (!auth.ok) return auth.response;

  const { practiceId } = auth.ctx;

  return handleIdempotency(req, practiceId, () =>
    withErrorHandling(async () => {
      const bodyResult = await readJsonRequestBody(req);
      if (!bodyResult.ok) {
        return apiError(
          bodyResult.reason === "too_large"
            ? "Request body too large"
            : "Invalid JSON body",
          400,
        );
      }

    const rawBody = bodyResult.data;

    // Check if issuing an existing invoice
    const issueActionParsed = issueInvoiceActionSchema.safeParse(rawBody);
    if (issueActionParsed.success) {
      const { invoiceId } = issueActionParsed.data;
      return await withTenant(db, practiceId, async (tx) => {
        const fullInvoice = await loadFullSaudiInvoice(invoiceId, practiceId, tx);
        if (fullInvoice.status === "issued" || fullInvoice.lockedAt !== null) {
          return NextResponse.json(fullInvoice, { status: 200 });
        }
        if (fullInvoice.status === "void") {
          return apiError("Cannot issue a void invoice", 400);
        }

        const lines = fullInvoice.lines;
        if (!lines || lines.length === 0) {
          return apiError("Cannot issue an invoice with zero lines", 400);
        }

        const taxLineInputs: SaudiLineItemInput[] = lines.map((l: any) => ({
          id: l.id,
          description: l.description,
          quantity: Number(l.quantity),
          unitPriceSar: l.unitPrice,
          taxCategory: (l.taxCategory as SaudiTaxCategory) || "standard_15",
          discountSar: l.discount || "0.00",
          isTaxInclusive: l.isTaxInclusive ?? fullInvoice.isTaxInclusive,
        }));

        const totals = calculateSaudiInvoiceTotals(taxLineInputs, {
          isTaxInclusive: fullInvoice.isTaxInclusive,
        });

        const invoiceNumber =
          fullInvoice.invoiceNumber ||
          (await generateSequentialInvoiceNumber(tx, practiceId));
        const now = new Date();

        await tx
          .update(invoices)
          .set({
            status: "issued",
            invoiceNumber,
            issueDate: now,
            lockedAt: now,
            subtotal: totals.taxExclusiveAmountSar,
            tax: totals.taxAmountSar,
            total: totals.totalSar,
            taxInCurrency: totals.taxAmountSar,
            totalInCurrency: totals.totalSar,
            isTaxInclusive: totals.isTaxInclusive,
            taxCategory: fullInvoice.taxCategory ?? "standard_15",
            version: fullInvoice.version + 1,
            updatedAt: now,
          })
          .where(
            and(
              eq(invoices.id, invoiceId),
              eq(invoices.practiceId, practiceId),
              eq(invoices.status, "draft"),
            ),
          );

        // Lock line items
        for (let i = 0; i < totals.lines.length; i++) {
          const calcLine = totals.lines[i];
          const dbLine = lines[i];
          if (dbLine) {
            await tx
              .update(invoiceItems)
              .set({
                total: calcLine.lineTotalSar,
                taxRate: (calcLine.rateBasisPoints / 10000).toFixed(4),
                taxAmount: calcLine.taxSar,
                grossAmount: calcLine.grossLineAmountSar,
                discount: calcLine.totalDiscountSar,
                isTaxInclusive: calcLine.isTaxInclusive,
                taxCategory: calcLine.taxCategory,
              })
              .where(
                and(
                  eq(invoiceItems.id, dbLine.id),
                  eq(invoiceItems.invoiceId, invoiceId),
                ),
              );
          }
        }

        const issued = await loadFullSaudiInvoice(invoiceId, practiceId, tx);
        return NextResponse.json(issued, { status: 200 });
      });
    }

    // Normal draft creation
    const parsed = createInvoiceSchema.safeParse(rawBody);
    if (!parsed.success) {
      return validationError(parsed.error);
    }

    const input = parsed.data;

    return await withTenant(db, practiceId, async (tx) => {
      const active = await assertActivePractice(tx as any, practiceId);
      if (!active.ok) return active.response;

      const [client] = await tx
        .select({ id: clients.id })
        .from(clients)
        .where(
          and(
            eq(clients.id, input.clientId),
            eq(clients.practiceId, practiceId),
            isNull(clients.deletedAt),
          ),
        )
        .limit(1);

      if (!client) {
        return notFound("Client");
      }

      const taxLineInputs: SaudiLineItemInput[] = input.lines.map((l) => ({
        description: l.description,
        quantity: l.quantity,
        unitPriceSar: String(l.unitPrice),
        taxCategory: l.taxCategory,
        discountSar: l.discount ? String(l.discount) : "0.00",
        isTaxInclusive: l.isTaxInclusive ?? input.isTaxInclusive,
      }));

      const totals = calculateSaudiInvoiceTotals(taxLineInputs, {
        isTaxInclusive: input.isTaxInclusive,
      });

      const invoiceId = randomUUID();
      const shouldIssue = input.action === "issue";
      const now = new Date();
      const invoiceNumber = shouldIssue
        ? await generateSequentialInvoiceNumber(tx, practiceId)
        : null;

      await tx.insert(invoices).values({
        id: invoiceId,
        practiceId,
        clientId: input.clientId,
        patientId: input.patientId ?? null,
        appointmentId: input.appointmentId ?? null,
        status: shouldIssue ? "issued" : "draft",
        invoiceNumber,
        issueDate: shouldIssue ? now : null,
        lockedAt: shouldIssue ? now : null,
        subtotal: totals.taxExclusiveAmountSar,
        tax: totals.taxAmountSar,
        total: totals.totalSar,
        paidAmount: "0.00",
        dueDate: input.dueDate ? (input.dueDate as any) : null,
        isEstimate: false,
        taxCategory: input.taxCategory,
        exchangeRate: "1.000000",
        currency: input.currency,
        taxInCurrency: totals.taxAmountSar,
        totalInCurrency: totals.totalSar,
        isTaxInclusive: totals.isTaxInclusive,
        billingType: "clinic_customer",
        version: 1,
      });

      for (let i = 0; i < totals.lines.length; i++) {
        const calcLine = totals.lines[i];
        const rawLine = input.lines[i];

        await tx.insert(invoiceItems).values({
          id: randomUUID(),
          invoiceId,
          description: rawLine.description,
          quantity: rawLine.quantity,
          unitPrice: String(rawLine.unitPrice),
          total: calcLine.lineTotalSar,
          taxable:
            calcLine.taxHalalas > 0 || calcLine.taxCategory === "standard_15",
          itemType: rawLine.itemType,
          itemId: rawLine.itemId ?? null,
          taxCategory: calcLine.taxCategory,
          discount: calcLine.totalDiscountSar,
          isTaxInclusive: calcLine.isTaxInclusive,
          taxRate: (calcLine.rateBasisPoints / 10000).toFixed(4),
          taxAmount: calcLine.taxSar,
          grossAmount: calcLine.grossLineAmountSar,
        });
      }

      const created = await loadFullSaudiInvoice(invoiceId, practiceId, tx);
      return NextResponse.json(created, { status: 201 });
    });
    }, req)
  );
}

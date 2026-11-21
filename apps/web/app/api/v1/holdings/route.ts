import { eq, and, isNull, desc, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@openpims/db/client";
import { clients, holdings } from "@openpims/db";
import { authenticateApiKey } from "@/lib/api-auth";
import { withTenant } from "@/lib/tenant-db";
import {
  apiError,
  badRequest,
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
  HoldingCreateSchema,
  toApiHolding,
} from "@/lib/compat/openvpm";

export const dynamic = "force-dynamic";

async function authHoldingsRead(req: Request) {
  let auth = await authenticateApiKey(req, "holdings:read");
  if (!auth.ok && auth.response.status === 403) {
    const fallback = await authenticateApiKey(req, "clients:read");
    if (fallback.ok) auth = fallback;
  }
  return auth;
}

async function authHoldingsWrite(req: Request) {
  let auth = await authenticateApiKey(req, "holdings:write");
  if (!auth.ok && auth.response.status === 403) {
    const fallback = await authenticateApiKey(req, "appointments:write");
    if (fallback.ok) auth = fallback;
  }
  return auth;
}

// GET /api/v1/holdings — list holdings for the authenticated practice.
export async function GET(req: Request) {
  const auth = await authHoldingsRead(req);
  if (!auth.ok) return auth.response;

  return withErrorHandling(async () => {
    const { searchParams } = new URL(req.url);

    const cursorResult = parseCursorPagination(searchParams);
    if (!cursorResult.ok) {
      return badRequest(cursorResult.error);
    }

    const { limit, offset } = parsePagination(searchParams);
    const clientId = searchParams.get("client_id");

    if (clientId && !isUuid(clientId)) {
      return apiError("client_id must be a valid UUID", 400);
    }

    return withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(
        tx,
        auth.ctx.practiceId,
      );
      if (!activePractice.ok) return activePractice.response;

      const conditions = [
        eq(holdings.practiceId, auth.ctx.practiceId),
        isNull(holdings.deletedAt),
      ];
      if (clientId) {
        conditions.push(eq(holdings.clientId, clientId));
      }
      const where = and(...conditions);

      const [rows, countResult] = await Promise.all([
        tx
          .select()
          .from(holdings)
          .where(where)
          .orderBy(desc(holdings.isPrimary), desc(holdings.createdAt))
          .limit(limit)
          .offset(offset),
        tx
          .select({ count: sql<number>`count(*)` })
          .from(holdings)
          .where(where),
      ]);

      const total = Number(countResult[0]?.count ?? 0);
      return NextResponse.json(
        paginated(rows.map(toApiHolding), { limit, offset }, total),
      );
    });
  }, req);
}

// POST /api/v1/holdings — create a new holding.
export async function POST(req: Request) {
  const auth = await authHoldingsWrite(req);
  if (!auth.ok) return auth.response;

  return handleIdempotency(req, auth.ctx.practiceId, () =>
    withErrorHandling(async () => {
      const body = await readJsonRequestBody(req);
      if (!body.ok) {
        if (body.reason === "too_large") {
          return apiError("Request body too large", 413);
        }
        return apiError("Request body must be valid JSON", 400);
      }

      const parsed = HoldingCreateSchema.safeParse(body.data);
      if (!parsed.success) return validationError(parsed.error);

    return withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(
        tx,
        auth.ctx.practiceId,
      );
      if (!activePractice.ok) return activePractice.response;

      // Verify client exists
      const [client] = await tx
        .select({ id: clients.id })
        .from(clients)
        .where(
          and(
            eq(clients.id, parsed.data.client_id),
            eq(clients.practiceId, auth.ctx.practiceId),
            isNull(clients.deletedAt),
          ),
        )
        .limit(1);

      if (!client) {
        return apiError("Client not found", 404);
      }

      if (parsed.data.is_primary) {
        await tx
          .update(holdings)
          .set({ isPrimary: false })
          .where(
            and(
              eq(holdings.clientId, parsed.data.client_id),
              eq(holdings.practiceId, auth.ctx.practiceId),
              isNull(holdings.deletedAt),
            ),
          );
      }

      const [row] = await tx
        .insert(holdings)
        .values({
          practiceId: auth.ctx.practiceId,
          clientId: parsed.data.client_id,
          name: parsed.data.name,
          holdingNumber: parsed.data.holding_number ?? null,
          region: parsed.data.region ?? null,
          city: parsed.data.city ?? null,
          address: parsed.data.address ?? null,
          latitude: parsed.data.latitude ? String(parsed.data.latitude) : null,
          longitude: parsed.data.longitude
            ? String(parsed.data.longitude)
            : null,
          contactName: parsed.data.contact_name ?? null,
          contactPhone: parsed.data.contact_phone ?? null,
          isPrimary: parsed.data.is_primary ?? false,
          notes: parsed.data.notes ?? null,
        })
        .returning();

      return NextResponse.json(
        { data: toApiHolding(row!) },
        { status: 201 },
      );
    });
    }, req)
  );
}

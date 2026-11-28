import { eq, and, isNull, desc, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@openpims/db/client";
import {
  clients,
  herdHeadCountLedger,
  herdIdentifiers,
  herds,
  holdings,
} from "@openpims/db";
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
  HerdCreateSchema,
  toApiHerd,
} from "@/lib/compat/openvpm";

export const dynamic = "force-dynamic";

async function authHerdsRead(req: Request) {
  let auth = await authenticateApiKey(req, "herds:read");
  if (!auth.ok && auth.response.status === 403) {
    const fallback = await authenticateApiKey(req, "patients:read");
    if (fallback.ok) auth = fallback;
    else {
      const fallbackClient = await authenticateApiKey(req, "clients:read");
      if (fallbackClient.ok) auth = fallbackClient;
    }
  }
  return auth;
}

async function authHerdsWrite(req: Request) {
  let auth = await authenticateApiKey(req, "herds:write");
  if (!auth.ok && auth.response.status === 403) {
    const fallback = await authenticateApiKey(req, "records:write");
    if (fallback.ok) auth = fallback;
    else {
      const fallbackAppt = await authenticateApiKey(req, "appointments:write");
      if (fallbackAppt.ok) auth = fallbackAppt;
    }
  }
  return auth;
}

// GET /api/v1/herds — list herds for the practice.
export async function GET(req: Request) {
  const auth = await authHerdsRead(req);
  if (!auth.ok) return auth.response;

  return withErrorHandling(async () => {
    const { searchParams } = new URL(req.url);

    const cursorResult = parseCursorPagination(searchParams);
    if (!cursorResult.ok) {
      return badRequest(cursorResult.error);
    }

    const { limit, offset } = parsePagination(searchParams);

    const clientId = searchParams.get("client_id");
    const holdingId = searchParams.get("holding_id");
    const species = searchParams.get("species");
    const purpose = searchParams.get("purpose");
    const status = searchParams.get("status");

    if (clientId && !isUuid(clientId)) {
      return apiError("client_id must be a valid UUID", 400);
    }
    if (holdingId && !isUuid(holdingId)) {
      return apiError("holding_id must be a valid UUID", 400);
    }

    return withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(
        tx,
        auth.ctx.practiceId,
      );
      if (!activePractice.ok) return activePractice.response;

      const conditions = [
        eq(herds.practiceId, auth.ctx.practiceId),
        isNull(herds.deletedAt),
      ];
      if (clientId) conditions.push(eq(herds.clientId, clientId));
      if (holdingId) conditions.push(eq(herds.holdingId, holdingId));
      if (species) conditions.push(eq(herds.species, species as any));
      if (purpose) conditions.push(eq(herds.purpose, purpose as any));
      if (status) conditions.push(eq(herds.status, status as any));

      const where = and(...conditions);

      const [rows, countResult] = await Promise.all([
        tx
          .select()
          .from(herds)
          .where(where)
          .orderBy(desc(herds.createdAt))
          .limit(limit)
          .offset(offset),
        tx.select({ count: sql<number>`count(*)` }).from(herds).where(where),
      ]);

      const total = Number(countResult[0]?.count ?? 0);
      return NextResponse.json(
        paginated(rows.map(toApiHerd), { limit, offset }, total),
      );
    });
  }, req);
}

// POST /api/v1/herds — create a new herd with optional initial balance.
export async function POST(req: Request) {
  const auth = await authHerdsWrite(req);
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

      const parsed = HerdCreateSchema.safeParse(body.data);
      if (!parsed.success) return validationError(parsed.error);

    return withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(
        tx,
        auth.ctx.practiceId,
      );
      if (!activePractice.ok) return activePractice.response;

      // Verify client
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

      // If holding_id provided, verify holding
      if (parsed.data.holding_id) {
        const [holding] = await tx
          .select({ id: holdings.id })
          .from(holdings)
          .where(
            and(
              eq(holdings.id, parsed.data.holding_id),
              eq(holdings.practiceId, auth.ctx.practiceId),
              isNull(holdings.deletedAt),
            ),
          )
          .limit(1);

        if (!holding) {
          return apiError("Holding not found", 404);
        }
      }

      const initialBalance =
        parsed.data.initial_count ?? parsed.data.current_count ?? null;

      const [row] = await tx
        .insert(herds)
        .values({
          practiceId: auth.ctx.practiceId,
          clientId: parsed.data.client_id,
          holdingId: parsed.data.holding_id ?? null,
          name: parsed.data.name,
          species: parsed.data.species,
          purpose: parsed.data.purpose ?? "mixed",
          ageGroup: parsed.data.age_group ?? null,
          currentCount: initialBalance,
          status: "active",
          notes: parsed.data.notes ?? null,
        })
        .returning();

      // Record opening balance in ledger if initialBalance > 0
      if (initialBalance !== null && initialBalance > 0) {
        await tx.insert(herdHeadCountLedger).values({
          practiceId: auth.ctx.practiceId,
          herdId: row!.id,
          movementType: "opening",
          delta: initialBalance,
          headCountAfter: initialBalance,
          reason: "Opening balance",
        });
      }

      // Record identifiers if any
      if (parsed.data.identifiers && parsed.data.identifiers.length > 0) {
        for (const ident of parsed.data.identifiers) {
          await tx.insert(herdIdentifiers).values({
            practiceId: auth.ctx.practiceId,
            herdId: row!.id,
            identifierType: ident.identifier_type,
            identifierValue: ident.identifier_value,
            source: ident.source ?? null,
          });
        }
      }

      return NextResponse.json({ data: toApiHerd(row!) }, { status: 201 });
    });
    }, req)
  );
}

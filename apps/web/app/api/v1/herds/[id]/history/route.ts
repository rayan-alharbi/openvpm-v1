import { and, desc, eq, gte, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@openpims/db/client";
import { herdHeadCountLedger, herds } from "@openpims/db";
import { authenticateApiKey } from "@/lib/api-auth";
import { withTenant } from "@/lib/tenant-db";
import {
  apiError,
  badRequest,
  notFound,
  withErrorHandling,
} from "@/lib/compat/shared/errors";
import {
  encodeCursor,
  parseCursorPagination,
  parsePagination,
} from "@/lib/compat/shared/pagination";
import { isUuid } from "@/lib/compat/shared/validation";
import { assertActivePractice } from "@/lib/compat/shared/active-practice";
import { toApiHerdCountMovement } from "@/lib/compat/openvpm";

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

function parseDateBoundary(
  value: string | null,
  boundary: "start" | "end",
): { ok: true; date: Date | null } | { ok: false; error: string } {
  if (!value) return { ok: true, date: null };
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, date: null };

  // Support YYYY-MM-DD or full ISO
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const isoString =
      boundary === "start"
        ? `${trimmed}T00:00:00.000Z`
        : `${trimmed}T23:59:59.999Z`;
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return { ok: false, error: "Invalid date format" };
    return { ok: true, date: d };
  }

  const d = new Date(trimmed);
  if (isNaN(d.getTime())) {
    return { ok: false, error: "Invalid date format" };
  }
  return { ok: true, date: d };
}

// GET /api/v1/herds/:id/history — date-bounded herd count change history from ledger
export async function GET(
  req: Request,
  props: { params: Promise<{ id: string }> },
) {
  const auth = await authHerdsRead(req);
  if (!auth.ok) return auth.response;

  return withErrorHandling(async () => {
    const params = await props.params;
    const herdId = params.id;

    if (!herdId || !isUuid(herdId)) {
      return apiError("Herd ID must be a valid UUID", 400);
    }

    const { searchParams } = new URL(req.url);

    // Validate cursor if provided
    const cursorResult = parseCursorPagination(searchParams);
    if (!cursorResult.ok) {
      return badRequest(cursorResult.error);
    }

    const { limit, offset } = parsePagination(searchParams);
    const effectiveLimit = cursorResult.cursor ? cursorResult.limit : limit;

    // Parse date boundaries
    const rawFrom = searchParams.get("from");
    const rawTo = searchParams.get("to");

    const fromParsed = parseDateBoundary(rawFrom, "start");
    if (!fromParsed.ok) {
      return badRequest(`Invalid 'from' date parameter: ${rawFrom}`);
    }

    const toParsed = parseDateBoundary(rawTo, "end");
    if (!toParsed.ok) {
      return badRequest(`Invalid 'to' date parameter: ${rawTo}`);
    }

    if (fromParsed.date && toParsed.date && fromParsed.date > toParsed.date) {
      return badRequest("'from' date must be before or equal to 'to' date");
    }

    return withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(
        tx,
        auth.ctx.practiceId,
      );
      if (!activePractice.ok) return activePractice.response;

      // Verify herd exists and belongs to the authenticated practice
      const [herd] = await tx
        .select({ id: herds.id })
        .from(herds)
        .where(
          and(
            eq(herds.id, herdId),
            eq(herds.practiceId, auth.ctx.practiceId),
            isNull(herds.deletedAt),
          ),
        )
        .limit(1);

      if (!herd) {
        return notFound("Herd");
      }

      // Ledger movement conditions
      const conditions: SQL[] = [
        eq(herdHeadCountLedger.herdId, herdId),
        eq(herdHeadCountLedger.practiceId, auth.ctx.practiceId),
        isNull(herdHeadCountLedger.deletedAt),
      ];

      if (fromParsed.date) {
        conditions.push(gte(herdHeadCountLedger.createdAt, fromParsed.date));
      }
      if (toParsed.date) {
        conditions.push(lte(herdHeadCountLedger.createdAt, toParsed.date));
      }

      if (cursorResult.cursor) {
        const cursorDate = new Date(cursorResult.cursor.createdAt);
        conditions.push(
          or(
            lt(herdHeadCountLedger.createdAt, cursorDate),
            and(
              eq(herdHeadCountLedger.createdAt, cursorDate),
              lt(herdHeadCountLedger.id, cursorResult.cursor.id),
            ),
          )!,
        );
      }

      const where = and(...conditions);

      const [rows, countResult] = await Promise.all([
        tx
          .select()
          .from(herdHeadCountLedger)
          .where(where)
          .orderBy(
            desc(herdHeadCountLedger.createdAt),
            desc(herdHeadCountLedger.id),
          )
          .limit(effectiveLimit + 1)
          .offset(cursorResult.cursor ? 0 : offset),
        tx
          .select({ count: sql<number>`count(*)` })
          .from(herdHeadCountLedger)
          .where(
            and(
              eq(herdHeadCountLedger.herdId, herdId),
              eq(herdHeadCountLedger.practiceId, auth.ctx.practiceId),
              isNull(herdHeadCountLedger.deletedAt),
            ),
          ),
      ]);

      const hasMore = rows.length > effectiveLimit;
      const slicedRows = hasMore ? rows.slice(0, effectiveLimit) : rows;
      const total = Number(countResult[0]?.count ?? 0);

      const nextCursor =
        hasMore && slicedRows.length > 0
          ? encodeCursor({
              id: slicedRows[slicedRows.length - 1].id,
              createdAt: slicedRows[slicedRows.length - 1].createdAt,
            })
          : null;

      return NextResponse.json({
        data: slicedRows.map(toApiHerdCountMovement),
        pagination: {
          limit: effectiveLimit,
          offset: cursorResult.cursor ? 0 : offset,
          total,
          nextCursor,
          hasMore,
        },
      });
    });
  }, req);
}

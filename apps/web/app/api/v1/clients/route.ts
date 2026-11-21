import { eq, and, isNull, desc, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@openpims/db/client";
import { breederProfiles, clients } from "@openpims/db";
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
import { readJsonRequestBody } from "@/lib/request-json";
import {
  ClientCreateSchema,
  fromApiClientCreate,
  toApiClient,
} from "@/lib/compat/openvpm";
import { assertActivePractice } from "@/lib/compat/shared/active-practice";

export const dynamic = "force-dynamic";

// GET /api/v1/clients — list clients for the authenticated practice.
export async function GET(req: Request) {
  const auth = await authenticateApiKey(req, "clients:read");
  if (!auth.ok) return auth.response;

  return withErrorHandling(
    () =>
      withTenant(db, auth.ctx.practiceId, async (tx) => {
        const activePractice = await assertActivePractice(
          tx,
          auth.ctx.practiceId,
        );
        if (!activePractice.ok) return activePractice.response;

        const { searchParams } = new URL(req.url);

        const cursorResult = parseCursorPagination(searchParams);
        if (!cursorResult.ok) {
          return badRequest(cursorResult.error);
        }

        const { limit, offset } = parsePagination(searchParams);

        const where = and(
          eq(clients.practiceId, auth.ctx.practiceId),
          isNull(clients.deletedAt),
        );

        const [rows, countResult] = await Promise.all([
          tx
            .select()
            .from(clients)
            .where(where)
            .orderBy(desc(clients.createdAt))
            .limit(limit)
            .offset(offset),
          tx
            .select({ count: sql<number>`count(*)` })
            .from(clients)
            .where(where),
        ]);

        const total = Number(countResult[0]?.count ?? 0);
        return NextResponse.json(
          paginated(rows.map(toApiClient), { limit, offset }, total),
        );
      }),
    req,
  );
}

// POST /api/v1/clients — create a client / breeder
export async function POST(req: Request) {
  const auth = await authenticateApiKey(req, "clients:write");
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

      const parsed = ClientCreateSchema.safeParse(body.data);
      if (!parsed.success) return validationError(parsed.error);

      const mapped = fromApiClientCreate(parsed.data);

      return withTenant(db, auth.ctx.practiceId, async (tx) => {
        const activePractice = await assertActivePractice(
          tx,
          auth.ctx.practiceId,
        );
        if (!activePractice.ok) return activePractice.response;

        const [createdClient] = await tx
          .insert(clients)
          .values({
            ...mapped.client,
            practiceId: auth.ctx.practiceId,
          })
          .returning();

        if (mapped.profile && createdClient) {
          await tx
            .insert(breederProfiles)
            .values({
              ...mapped.profile,
              practiceId: auth.ctx.practiceId,
              clientId: createdClient.id,
            })
            .catch((e) =>
              console.error("[api/v1/clients] breederProfile insert failed:", e),
            );
        }

        return NextResponse.json(
          { data: toApiClient(createdClient!) },
          { status: 201 },
        );
      });
    }, req),
  );
}

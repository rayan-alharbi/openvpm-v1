import { NextResponse } from "next/server";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@openpims/db/client";
import { posShifts, posRegisters } from "@openpims/db";
import { withTenant } from "@/lib/tenant-db";
import { authPosRead, authPosWrite } from "../auth";
import { readJsonRequestBody } from "@/lib/request-json";
import { assertActivePractice } from "@/lib/compat/shared/active-practice";
import {
  apiError,
  validationError,
  withErrorHandling,
} from "@/lib/compat/shared/errors";
import { parsePagination, paginated } from "@/lib/compat/shared/pagination";
import { isUuid } from "@/lib/compat/shared/validation";
import {
  openShift,
  closeShift,
  getCurrentShiftForRegister,
  getShiftReconciliation,
  ShiftOperationError,
} from "@/lib/pos/shift-engine";

export const dynamic = "force-dynamic";

const openShiftSchema = z.object({
  action: z.literal("open"),
  registerId: z.string().guid(),
  openingFloatHalalas: z.number().int().min(0).default(0),
  notes: z.string().optional(),
});

const closeShiftSchema = z.object({
  action: z.literal("close"),
  shiftId: z.string().guid(),
  actualCashHalalas: z.number().int().min(0),
  differenceReason: z.string().optional(),
  supervisorNotes: z.string().optional(),
});

const shiftActionSchema = z.discriminatedUnion("action", [
  openShiftSchema,
  closeShiftSchema,
]);

/**
 * GET /api/v1/pos/shifts
 * List shifts with pagination or fetch current active shift for a register.
 */
export async function GET(req: Request) {
  return withErrorHandling(async () => {
    const auth = await authPosRead(req);
    if (!auth.ok) return auth.response;

    const { practiceId } = auth.ctx;
    const url = new URL(req.url);
    const registerIdParam = url.searchParams.get("register_id");
    const currentParam = url.searchParams.get("current");
    const statusParam = url.searchParams.get("status");
    const pagination = parsePagination(url.searchParams);

    return await withTenant(db, practiceId, async (tx) => {
      const active = await assertActivePractice(tx as any, practiceId);
      if (!active.ok) return active.response;

      // Single active shift lookup for register
      if (registerIdParam && currentParam === "true") {
        if (!isUuid(registerIdParam)) {
          return apiError("Invalid register_id format", 400);
        }
        const shift = await getCurrentShiftForRegister(
          practiceId,
          registerIdParam,
          tx as any
        );
        if (!shift) {
          return NextResponse.json({ shift: null, reconciliation: null });
        }
        const reconciliation = await getShiftReconciliation(
          shift.id,
          practiceId,
          tx as any
        ).catch(() => null);

        return NextResponse.json({ shift, reconciliation });
      }

      // Paginated list
      const conditions = [
        eq(posShifts.practiceId, practiceId),
        isNull(posShifts.deletedAt),
      ];

      if (registerIdParam && isUuid(registerIdParam)) {
        conditions.push(eq(posShifts.registerId, registerIdParam));
      }
      if (statusParam === "open" || statusParam === "closed") {
        conditions.push(eq(posShifts.status, statusParam));
      }

      const [countResult] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(posShifts)
        .where(and(...conditions));

      const total = countResult?.count ?? 0;

      const rows = await tx
        .select()
        .from(posShifts)
        .where(and(...conditions))
        .orderBy(desc(posShifts.openedAt))
        .limit(pagination.limit)
        .offset(pagination.offset);

      return NextResponse.json(paginated(rows, pagination, total));
    });
  });
}

/**
 * POST /api/v1/pos/shifts
 * Shift operations: openShift or closeShift.
 */
export async function POST(req: Request) {
  return withErrorHandling(async () => {
    const auth = await authPosWrite(req);
    if (!auth.ok) return auth.response;

    const { practiceId, userId } = auth.ctx;

    const bodyResult = await readJsonRequestBody(req);
    if (!bodyResult.ok) {
      return apiError(
        bodyResult.reason === "too_large"
          ? "Request body too large"
          : "Invalid JSON body",
        400
      );
    }

    const parsed = shiftActionSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return validationError(parsed.error);
    }

    const input = parsed.data;

    return await withTenant(db, practiceId, async (tx) => {
      const active = await assertActivePractice(tx as any, practiceId);
      if (!active.ok) return active.response;

      try {
        if (input.action === "open") {
          const shift = await openShift(
            {
              practiceId,
              registerId: input.registerId,
              cashierId: userId || "00000000-0000-0000-0000-000000000000",
              openingFloatHalalas: input.openingFloatHalalas,
              metadata: input.notes ? { notes: input.notes } : undefined,
            },
            tx as any
          );
          return NextResponse.json({ shift }, { status: 201 });
        } else {
          const result = await closeShift(
            {
              practiceId,
              shiftId: input.shiftId,
              cashierId: userId || "00000000-0000-0000-0000-000000000000",
              supervisorId: userId,
              // Keys with pos:write are issued by a practice admin for
              // register integrations, which reconcile any drawer.
              canCloseOthersShift: true,
              actualCashHalalas: input.actualCashHalalas,
              differenceReason: input.differenceReason,
              supervisorNotes: input.supervisorNotes,
            },
            tx as any
          );
          return NextResponse.json(result, { status: 200 });
        }
      } catch (err: any) {
        if (err instanceof ShiftOperationError) {
          if (
            err.code === "REGISTER_NOT_FOUND" ||
            err.code === "SHIFT_NOT_FOUND"
          ) {
            return apiError(err.message, 404);
          }
          if (err.code === "REGISTER_ALREADY_OPEN") {
            return apiError(err.message, 409);
          }
          if (err.code === "SHIFT_ALREADY_CLOSED") {
            return apiError(err.message, 400);
          }
          return apiError(err.message, 400);
        }
        throw err;
      }
    });
  });
}

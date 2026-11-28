import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@openpims/db/client";
import {
  inventoryBatches,
  inventoryCycleCountItems,
  inventoryCycleCounts,
  inventoryLocations,
  inventoryMovements,
  products,
} from "@openpims/db";
import { authenticateApiKey } from "@/lib/api-auth";
import { withTenant } from "@/lib/tenant-db";
import { apiError, validationError, withErrorHandling } from "@/lib/compat/shared/errors";
import { parsePagination, paginated } from "@/lib/compat/shared/pagination";
import { assertActivePractice } from "@/lib/compat/shared/active-practice";
import { isUuid } from "@/lib/compat/shared/validation";
import { readJsonRequestBody } from "@/lib/request-json";
import { roundQuantity } from "@/lib/inventory";

export const dynamic = "force-dynamic";

async function authInventoryRead(req: Request) {
  let auth = await authenticateApiKey(req, "inventory:read");
  if (!auth.ok && auth.response.status === 403) {
    const fallback = await authenticateApiKey(req, "catalog:read");
    if (fallback.ok) auth = fallback;
    else {
      const fallbackAppt = await authenticateApiKey(req, "appointments:read");
      if (fallbackAppt.ok) auth = fallbackAppt;
    }
  }
  return auth;
}

async function authInventoryWrite(req: Request) {
  let auth = await authenticateApiKey(req, "inventory:write");
  if (!auth.ok && auth.response.status === 403) {
    const fallback = await authenticateApiKey(req, "catalog:write");
    if (fallback.ok) auth = fallback;
    else {
      const fallbackAppt = await authenticateApiKey(req, "appointments:write");
      if (fallbackAppt.ok) auth = fallbackAppt;
    }
  }
  return auth;
}

const startCycleCountSchema = z.object({
  action: z.enum(["start", "record", "submit", "approve"]).default("start"),
  locationId: z.string().refine(isUuid, "Invalid locationId UUID").optional(),
  cycleCountId: z.string().refine(isUuid, "Invalid cycleCountId UUID").optional(),
  itemId: z.string().refine(isUuid, "Invalid itemId UUID").optional(),
  countedQuantity: z.number().min(0).optional(),
  notes: z.string().trim().optional(),
});

// GET /api/v1/inventory/cycle-counts — list cycle count sessions
export async function GET(req: Request) {
  const auth = await authInventoryRead(req);
  if (!auth.ok) return auth.response;

  return withErrorHandling(() =>
    withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(tx, auth.ctx.practiceId);
      if (!activePractice.ok) return activePractice.response;

      const { searchParams } = new URL(req.url);
      const { limit, offset } = parsePagination(searchParams);

      const where = and(
        eq(inventoryCycleCounts.practiceId, auth.ctx.practiceId),
        isNull(inventoryCycleCounts.deletedAt)
      );

      const [rows, countResult] = await Promise.all([
        tx
          .select({
            session: inventoryCycleCounts,
            locationName: inventoryLocations.name,
          })
          .from(inventoryCycleCounts)
          .leftJoin(inventoryLocations, eq(inventoryCycleCounts.locationId, inventoryLocations.id))
          .where(where)
          .orderBy(desc(inventoryCycleCounts.createdAt))
          .limit(limit)
          .offset(offset),
        tx.select({ count: sql<number>`count(*)` }).from(inventoryCycleCounts).where(where),
      ]);

      const total = Number(countResult[0]?.count ?? 0);
      const items = rows.map((r) => ({
        ...r.session,
        locationName: r.locationName,
      }));

      return NextResponse.json(paginated(items, { limit, offset }, total));
    })
  );
}

// POST /api/v1/inventory/cycle-counts — cycle count workflow (start, record, submit, approve)
export async function POST(req: Request) {
  const auth = await authInventoryWrite(req);
  if (!auth.ok) return auth.response;

  const body = await readJsonRequestBody(req);
  if (!body.ok) {
    if (body.reason === "too_large") return apiError("Request body too large", 413);
    return apiError("Request body must be valid JSON", 400);
  }

  const parsed = startCycleCountSchema.safeParse(body.data);
  if (!parsed.success) return validationError(parsed.error);
  const input = parsed.data;

  return withErrorHandling(() =>
    withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(tx, auth.ctx.practiceId);
      if (!activePractice.ok) return activePractice.response;

      if (input.action === "start") {
        if (!input.locationId) {
          return apiError("locationId is required to start cycle count", 400);
        }

        const [session] = await tx
          .insert(inventoryCycleCounts)
          .values({
            practiceId: auth.ctx.practiceId,
            locationId: input.locationId,
            status: "draft",
            notes: input.notes ?? null,
          })
          .returning();

        const batches = await tx
          .select()
          .from(inventoryBatches)
          .where(
            and(
              eq(inventoryBatches.practiceId, auth.ctx.practiceId),
              eq(inventoryBatches.locationId, input.locationId),
              isNull(inventoryBatches.deletedAt)
            )
          );

        const itemsToInsert = batches.map((b) => ({
          practiceId: auth.ctx.practiceId,
          cycleCountId: session!.id,
          productId: b.productId,
          batchId: b.id,
          systemQuantity: Number(b.stockQuantity),
          countedQuantity: null,
          variance: null,
          unitCost: b.costPrice,
        }));

        let insertedItems: unknown[] = [];
        if (itemsToInsert.length > 0) {
          insertedItems = await tx.insert(inventoryCycleCountItems).values(itemsToInsert).returning();
        }

        return NextResponse.json(
          {
            data: {
              session: session!,
              items: insertedItems,
            },
          },
          { status: 201 }
        );
      }

      if (input.action === "record") {
        if (!input.itemId || input.countedQuantity === undefined) {
          return apiError("itemId and countedQuantity are required to record count", 400);
        }

        const [item] = await tx
          .select()
          .from(inventoryCycleCountItems)
          .where(
            and(
              eq(inventoryCycleCountItems.id, input.itemId),
              eq(inventoryCycleCountItems.practiceId, auth.ctx.practiceId)
            )
          )
          .limit(1);

        if (!item) {
          return apiError("Cycle count item not found", 404);
        }

        const variance = roundQuantity(input.countedQuantity - Number(item.systemQuantity));

        const [updated] = await tx
          .update(inventoryCycleCountItems)
          .set({
            countedQuantity: input.countedQuantity,
            variance,
            notes: input.notes ?? item.notes,
          })
          .where(eq(inventoryCycleCountItems.id, item.id))
          .returning();

        return NextResponse.json({ data: updated });
      }

      if (input.action === "submit") {
        if (!input.cycleCountId) {
          return apiError("cycleCountId is required to submit", 400);
        }

        const [session] = await tx
          .update(inventoryCycleCounts)
          .set({ status: "pending_approval" })
          .where(
            and(
              eq(inventoryCycleCounts.id, input.cycleCountId),
              eq(inventoryCycleCounts.practiceId, auth.ctx.practiceId)
            )
          )
          .returning();

        if (!session) {
          return apiError("Cycle count session not found", 404);
        }

        return NextResponse.json({ data: session });
      }

      if (input.action === "approve") {
        if (!input.cycleCountId) {
          return apiError("cycleCountId is required to approve", 400);
        }

        const [session] = await tx
          .select()
          .from(inventoryCycleCounts)
          .where(
            and(
              eq(inventoryCycleCounts.id, input.cycleCountId),
              eq(inventoryCycleCounts.practiceId, auth.ctx.practiceId),
              isNull(inventoryCycleCounts.deletedAt)
            )
          )
          .limit(1);

        if (!session) {
          return apiError("Cycle count session not found", 404);
        }

        const items = await tx
          .select()
          .from(inventoryCycleCountItems)
          .where(
            and(
              eq(inventoryCycleCountItems.cycleCountId, session.id),
              eq(inventoryCycleCountItems.practiceId, auth.ctx.practiceId)
            )
          );

        for (const item of items) {
          if (item.countedQuantity == null) continue;
          const variance = Number(item.variance ?? 0);
          if (variance === 0) continue;

          if (item.batchId) {
            await tx
              .update(inventoryBatches)
              .set({
                stockQuantity: item.countedQuantity,
                status: Number(item.countedQuantity) <= 0 ? "depleted" : "active",
              })
              .where(eq(inventoryBatches.id, item.batchId));
          }

          await tx
            .update(products)
            .set({
              stockQuantity: sql`${products.stockQuantity} + ${variance}`,
            })
            .where(and(eq(products.id, item.productId), eq(products.practiceId, auth.ctx.practiceId)));

          await tx.insert(inventoryMovements).values({
            practiceId: auth.ctx.practiceId,
            locationId: session.locationId,
            productId: item.productId,
            batchId: item.batchId,
            movementType: "adjustment",
            quantity: variance,
            unitCost: item.unitCost ?? "0.00",
            totalCost: Math.abs(roundQuantity(variance * Number(item.unitCost ?? 0))).toFixed(2),
            balanceAfter: Number(item.countedQuantity),
            referenceType: "cycle_count",
            referenceId: session.id,
            notes: `Cycle count approved variance: ${variance > 0 ? "+" : ""}${variance} units`,
          });
        }

        const [approved] = await tx
          .update(inventoryCycleCounts)
          .set({
            status: "approved",
            approvedAt: new Date(),
          })
          .where(eq(inventoryCycleCounts.id, session.id))
          .returning();

        return NextResponse.json({ data: approved });
      }

      return apiError("Invalid action", 400);
    })
  );
}

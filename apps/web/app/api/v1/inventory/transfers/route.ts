import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@openpims/db/client";
import {
  inventoryBatches,
  inventoryMovements,
  inventoryTransferItems,
  inventoryTransfers,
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

const transferSchema = z.object({
  fromLocationId: z.string().refine(isUuid, "Invalid fromLocationId UUID"),
  toLocationId: z.string().refine(isUuid, "Invalid toLocationId UUID"),
  items: z
    .array(
      z.object({
        productId: z.string().refine(isUuid, "Invalid productId UUID"),
        batchId: z.string().refine(isUuid, "Invalid batchId UUID").optional(),
        quantity: z.number().positive("Quantity must be greater than 0"),
      })
    )
    .min(1, "At least one item must be included in transfer"),
  idempotencyKey: z.string().trim().min(1, "Idempotency key is required").max(128),
  notes: z.string().trim().optional(),
});

// GET /api/v1/inventory/transfers — list transfers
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
        eq(inventoryTransfers.practiceId, auth.ctx.practiceId),
        isNull(inventoryTransfers.deletedAt)
      );

      const [rows, countResult] = await Promise.all([
        tx
          .select()
          .from(inventoryTransfers)
          .where(where)
          .orderBy(desc(inventoryTransfers.createdAt))
          .limit(limit)
          .offset(offset),
        tx.select({ count: sql<number>`count(*)` }).from(inventoryTransfers).where(where),
      ]);

      const total = Number(countResult[0]?.count ?? 0);
      return NextResponse.json(paginated(rows, { limit, offset }, total));
    })
  );
}

// POST /api/v1/inventory/transfers — perform atomic intra-clinic stock transfer
export async function POST(req: Request) {
  const auth = await authInventoryWrite(req);
  if (!auth.ok) return auth.response;

  const body = await readJsonRequestBody(req);
  if (!body.ok) {
    if (body.reason === "too_large") return apiError("Request body too large", 413);
    return apiError("Request body must be valid JSON", 400);
  }

  const parsed = transferSchema.safeParse(body.data);
  if (!parsed.success) return validationError(parsed.error);
  const input = parsed.data;

  if (input.fromLocationId === input.toLocationId) {
    return apiError("Source and destination locations cannot be the same", 400);
  }

  return withErrorHandling(() =>
    withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(tx, auth.ctx.practiceId);
      if (!activePractice.ok) return activePractice.response;

      // Replay check
      const [existingTransfer] = await tx
        .select()
        .from(inventoryTransfers)
        .where(
          and(
            eq(inventoryTransfers.practiceId, auth.ctx.practiceId),
            eq(inventoryTransfers.idempotencyKey, input.idempotencyKey),
            isNull(inventoryTransfers.deletedAt)
          )
        )
        .limit(1);

      if (existingTransfer) {
        const transferItems = await tx
          .select()
          .from(inventoryTransferItems)
          .where(
            and(
              eq(inventoryTransferItems.practiceId, auth.ctx.practiceId),
              eq(inventoryTransferItems.transferId, existingTransfer.id)
            )
          );

        return NextResponse.json({
          data: {
            success: true,
            replayed: true,
            transfer: existingTransfer,
            items: transferItems,
          },
        });
      }

      const [transfer] = await tx
        .insert(inventoryTransfers)
        .values({
          practiceId: auth.ctx.practiceId,
          fromLocationId: input.fromLocationId,
          toLocationId: input.toLocationId,
          status: "completed",
          idempotencyKey: input.idempotencyKey,
          notes: input.notes ?? null,
        })
        .returning();

      const createdItems = [];

      for (let i = 0; i < input.items.length; i++) {
        const item = input.items[i]!;

        if (item.batchId) {
          if (typeof (tx as any).execute === "function") {
            await (tx as any).execute(
              sql`SELECT id FROM inventory_batches WHERE id = ${item.batchId} AND practice_id = ${auth.ctx.practiceId} AND location_id = ${input.fromLocationId} AND deleted_at IS NULL FOR UPDATE`
            );
          }

          const [sourceBatch] = await tx
            .select()
            .from(inventoryBatches)
            .where(
              and(
                eq(inventoryBatches.id, item.batchId),
                eq(inventoryBatches.practiceId, auth.ctx.practiceId),
                eq(inventoryBatches.locationId, input.fromLocationId),
                isNull(inventoryBatches.deletedAt)
              )
            )
            .limit(1);

          if (!sourceBatch) {
            return apiError(`Source batch ${item.batchId} not found at source location`, 404);
          }

          const sourceStock = Number(sourceBatch.stockQuantity);
          if (sourceStock < item.quantity) {
            return apiError(
              `Insufficient stock in batch ${sourceBatch.batchNumber}: available ${sourceStock}, requested ${item.quantity}`,
              400
            );
          }

          const newSourceStock = roundQuantity(sourceStock - item.quantity);
          await tx
            .update(inventoryBatches)
            .set({
              stockQuantity: newSourceStock,
              status: newSourceStock <= 0 ? "depleted" : sourceBatch.status,
            })
            .where(eq(inventoryBatches.id, sourceBatch.id));

          if (typeof (tx as any).execute === "function") {
            await (tx as any).execute(
              sql`SELECT id FROM inventory_batches WHERE practice_id = ${auth.ctx.practiceId} AND location_id = ${input.toLocationId} AND product_id = ${item.productId} AND batch_number = ${sourceBatch.batchNumber} AND deleted_at IS NULL FOR UPDATE`
            );
          }

          const [destBatch] = await tx
            .select()
            .from(inventoryBatches)
            .where(
              and(
                eq(inventoryBatches.practiceId, auth.ctx.practiceId),
                eq(inventoryBatches.locationId, input.toLocationId),
                eq(inventoryBatches.productId, item.productId),
                eq(inventoryBatches.batchNumber, sourceBatch.batchNumber),
                isNull(inventoryBatches.deletedAt)
              )
            )
            .limit(1);

          let destinationBatchId: string;
          if (destBatch) {
            const newDestStock = roundQuantity(Number(destBatch.stockQuantity) + item.quantity);
            await tx
              .update(inventoryBatches)
              .set({
                stockQuantity: newDestStock,
                status: "active",
              })
              .where(eq(inventoryBatches.id, destBatch.id));
            destinationBatchId = destBatch.id;
          } else {
            const [newBatch] = await tx
              .insert(inventoryBatches)
              .values({
                practiceId: auth.ctx.practiceId,
                productId: item.productId,
                locationId: input.toLocationId,
                batchNumber: sourceBatch.batchNumber,
                expirationDate: sourceBatch.expirationDate,
                costPrice: sourceBatch.costPrice,
                supplierId: sourceBatch.supplierId,
                status: "active",
                unitOfMeasure: sourceBatch.unitOfMeasure,
                unitConversionFactor: sourceBatch.unitConversionFactor,
                initialQuantity: item.quantity,
                stockQuantity: item.quantity,
                notes: `Transferred from location ${input.fromLocationId}`,
              })
              .returning();
            destinationBatchId = newBatch!.id;
          }

          await tx.insert(inventoryMovements).values({
            practiceId: auth.ctx.practiceId,
            locationId: input.fromLocationId,
            productId: item.productId,
            batchId: sourceBatch.id,
            movementType: "transfer_out",
            quantity: -item.quantity,
            unitCost: sourceBatch.costPrice,
            totalCost: roundQuantity(Number(sourceBatch.costPrice) * item.quantity).toFixed(2),
            balanceAfter: newSourceStock,
            referenceType: "transfer",
            referenceId: transfer!.id,
            idempotencyKey: `${input.idempotencyKey}:out:${i}`,
            notes: `Transfer out to location ${input.toLocationId}`,
          });

          await tx.insert(inventoryMovements).values({
            practiceId: auth.ctx.practiceId,
            locationId: input.toLocationId,
            productId: item.productId,
            batchId: destinationBatchId,
            movementType: "transfer_in",
            quantity: item.quantity,
            unitCost: sourceBatch.costPrice,
            totalCost: roundQuantity(Number(sourceBatch.costPrice) * item.quantity).toFixed(2),
            balanceAfter: item.quantity,
            referenceType: "transfer",
            referenceId: transfer!.id,
            idempotencyKey: `${input.idempotencyKey}:in:${i}`,
            notes: `Transfer in from location ${input.fromLocationId}`,
          });

          const [tItem] = await tx
            .insert(inventoryTransferItems)
            .values({
              practiceId: auth.ctx.practiceId,
              transferId: transfer!.id,
              productId: item.productId,
              batchId: sourceBatch.id,
              quantity: item.quantity,
              unitCost: sourceBatch.costPrice,
            })
            .returning();

          createdItems.push(tItem);
        } else {
          await tx.insert(inventoryMovements).values({
            practiceId: auth.ctx.practiceId,
            locationId: input.fromLocationId,
            productId: item.productId,
            movementType: "transfer_out",
            quantity: -item.quantity,
            referenceType: "transfer",
            referenceId: transfer!.id,
            idempotencyKey: `${input.idempotencyKey}:out:${i}`,
            notes: `Bulk transfer out to ${input.toLocationId}`,
          });

          await tx.insert(inventoryMovements).values({
            practiceId: auth.ctx.practiceId,
            locationId: input.toLocationId,
            productId: item.productId,
            movementType: "transfer_in",
            quantity: item.quantity,
            referenceType: "transfer",
            referenceId: transfer!.id,
            idempotencyKey: `${input.idempotencyKey}:in:${i}`,
            notes: `Bulk transfer in from ${input.fromLocationId}`,
          });

          const [tItem] = await tx
            .insert(inventoryTransferItems)
            .values({
              practiceId: auth.ctx.practiceId,
              transferId: transfer!.id,
              productId: item.productId,
              quantity: item.quantity,
            })
            .returning();

          createdItems.push(tItem);
        }
      }

      return NextResponse.json(
        {
          data: {
            success: true,
            replayed: false,
            transfer,
            items: createdItems,
          },
        },
        { status: 201 }
      );
    })
  );
}

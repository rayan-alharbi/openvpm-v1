import { and, asc, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@openpims/db/client";
import {
  labOrders,
  labOrderSpecimens,
  labOrderItems,
  labOrderResults,
  labOrderResultCorrections,
  labOrderAttachments,
  files,
} from "@openpims/db";
import { withTenant } from "@/lib/tenant-db";
import {
  apiError,
  notFound,
  withErrorHandling,
} from "@/lib/compat/shared/errors";
import { isUuid } from "@/lib/compat/shared/validation";
import { assertActivePractice } from "@/lib/compat/shared/active-practice";
import { authLabOrdersRead, toApiLabOrder } from "../route";

export const dynamic = "force-dynamic";

function toApiSpecimen(s: any) {
  return {
    id: s.id,
    practiceId: s.practiceId,
    labOrderId: s.labOrderId,
    specimenNumber: s.specimenNumber,
    barcode: s.barcode,
    specimenType: s.specimenType,
    collectionMethod: s.collectionMethod,
    sampleCount: s.sampleCount,
    collectedAt:
      s.collectedAt instanceof Date
        ? s.collectedAt.toISOString()
        : s.collectedAt,
    collectedBy: s.collectedBy,
    storageCondition: s.storageCondition,
    status: s.status,
    rejectionReason: s.rejectionReason,
    createdAt:
      s.createdAt instanceof Date ? s.createdAt.toISOString() : s.createdAt,
    updatedAt:
      s.updatedAt instanceof Date ? s.updatedAt.toISOString() : s.updatedAt,
  };
}

function toApiItem(it: any) {
  return {
    id: it.id,
    practiceId: it.practiceId,
    labOrderId: it.labOrderId,
    serviceId: it.serviceId,
    catalogItemId: it.catalogItemId,
    testName: it.testName,
    testCode: it.testCode,
    quantity: it.quantity,
    unitPrice: it.unitPrice,
    status: it.status,
    approvedForBilling: it.approvedForBilling,
    billed: it.billed,
    createdAt:
      it.createdAt instanceof Date ? it.createdAt.toISOString() : it.createdAt,
    updatedAt:
      it.updatedAt instanceof Date ? it.updatedAt.toISOString() : it.updatedAt,
  };
}

function toApiResult(r: any) {
  return {
    id: r.id,
    practiceId: r.practiceId,
    labOrderId: r.labOrderId,
    specimenId: r.specimenId,
    labOrderItemId: r.labOrderItemId,
    testName: r.testName,
    resultValue: r.resultValue,
    unit: r.unit,
    referenceRangeLow: r.referenceRangeLow,
    referenceRangeHigh: r.referenceRangeHigh,
    resultFlag: r.resultFlag,
    status: r.status,
    interpretation: r.interpretation,
    source: r.source,
    recordedBy: r.recordedBy,
    recordedAt:
      r.recordedAt instanceof Date
        ? r.recordedAt.toISOString()
        : r.recordedAt,
    reviewedBy: r.reviewedBy,
    reviewedAt:
      r.reviewedAt instanceof Date
        ? r.reviewedAt.toISOString()
        : r.reviewedAt,
    releasedBy: r.releasedBy,
    releasedAt:
      r.releasedAt instanceof Date
        ? r.releasedAt.toISOString()
        : r.releasedAt,
    createdAt:
      r.createdAt instanceof Date ? r.createdAt.toISOString() : r.createdAt,
    updatedAt:
      r.updatedAt instanceof Date ? r.updatedAt.toISOString() : r.updatedAt,
  };
}

function toApiCorrection(c: any) {
  return {
    id: c.id,
    practiceId: c.practiceId,
    labOrderId: c.labOrderId,
    labResultId: c.labResultId,
    previousValue: c.previousValue,
    previous_value: c.previousValue,
    previousFlag: c.previousFlag,
    previous_flag: c.previousFlag,
    newValue: c.newValue,
    new_value: c.newValue,
    newFlag: c.newFlag,
    new_flag: c.newFlag,
    correctionReason: c.correctionReason,
    reason: c.correctionReason,
    correctedBy: c.correctedBy,
    actor: c.correctedBy,
    correctedByName: c.correctedByName,
    correctedAt:
      c.correctedAt instanceof Date
        ? c.correctedAt.toISOString()
        : c.correctedAt,
    timestamp:
      c.correctedAt instanceof Date
        ? c.correctedAt.toISOString()
        : c.correctedAt,
    operationId: c.operationId,
    operationPayloadHash: c.operationPayloadHash,
  };
}

function toApiAttachment(a: any) {
  return {
    id: a.id,
    practiceId: a.practiceId,
    labOrderId: a.labOrderId,
    fileId: a.fileId,
    attachmentType: a.attachmentType,
    importerId: a.importerId,
    importedAt:
      a.importedAt instanceof Date
        ? a.importedAt.toISOString()
        : a.importedAt,
    approvedById: a.approvedById,
    approvedAt:
      a.approvedAt instanceof Date
        ? a.approvedAt.toISOString()
        : a.approvedAt,
    fileName: a.fileName,
    fileUrl: a.fileUrl,
    mimeType: a.mimeType,
    fileSizeBytes: a.fileSizeBytes,
  };
}

// GET /api/v1/lab-orders/:id — fetch single lab order details
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const auth = await authLabOrdersRead(req);
  if (!auth.ok) return auth.response;

  if (!isUuid(id)) {
    return apiError("Lab order id must be a valid UUID", 400);
  }

  return withErrorHandling(async () => {
    return withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(
        tx,
        auth.ctx.practiceId,
      );
      if (!activePractice.ok) return activePractice.response;

      const [order] = await tx
        .select()
        .from(labOrders)
        .where(
          and(
            eq(labOrders.id, id),
            eq(labOrders.practiceId, auth.ctx.practiceId),
            isNull(labOrders.deletedAt),
          ),
        )
        .limit(1);

      if (!order) {
        return notFound("Lab order");
      }

      const [specimens, items, results, corrections, attachments] =
        await Promise.all([
          tx
            .select()
            .from(labOrderSpecimens)
            .where(
              and(
                eq(labOrderSpecimens.labOrderId, order.id),
                eq(labOrderSpecimens.practiceId, auth.ctx.practiceId),
                isNull(labOrderSpecimens.deletedAt),
              ),
            )
            .orderBy(asc(labOrderSpecimens.createdAt)),
          tx
            .select()
            .from(labOrderItems)
            .where(
              and(
                eq(labOrderItems.labOrderId, order.id),
                eq(labOrderItems.practiceId, auth.ctx.practiceId),
                isNull(labOrderItems.deletedAt),
              ),
            )
            .orderBy(asc(labOrderItems.createdAt)),
          tx
            .select()
            .from(labOrderResults)
            .where(
              and(
                eq(labOrderResults.labOrderId, order.id),
                eq(labOrderResults.practiceId, auth.ctx.practiceId),
                isNull(labOrderResults.deletedAt),
              ),
            )
            .orderBy(asc(labOrderResults.createdAt)),
          tx
            .select()
            .from(labOrderResultCorrections)
            .where(
              and(
                eq(labOrderResultCorrections.labOrderId, order.id),
                eq(labOrderResultCorrections.practiceId, auth.ctx.practiceId),
                isNull(labOrderResultCorrections.deletedAt),
              ),
            )
            .orderBy(asc(labOrderResultCorrections.createdAt)),
          tx
            .select({
              id: labOrderAttachments.id,
              labOrderId: labOrderAttachments.labOrderId,
              fileId: labOrderAttachments.fileId,
              attachmentType: labOrderAttachments.attachmentType,
              importerId: labOrderAttachments.importerId,
              importedAt: labOrderAttachments.importedAt,
              approvedById: labOrderAttachments.approvedById,
              approvedAt: labOrderAttachments.approvedAt,
              fileName: files.fileName,
              fileUrl: files.fileUrl,
              mimeType: files.mimeType,
              fileSizeBytes: files.fileSizeBytes,
            })
            .from(labOrderAttachments)
            .innerJoin(
              files,
              and(
                eq(files.id, labOrderAttachments.fileId),
                eq(files.practiceId, auth.ctx.practiceId),
              ),
            )
            .where(
              and(
                eq(labOrderAttachments.labOrderId, order.id),
                eq(labOrderAttachments.practiceId, auth.ctx.practiceId),
                isNull(labOrderAttachments.deletedAt),
              ),
            )
            .orderBy(asc(labOrderAttachments.createdAt)),
        ]);

      return NextResponse.json({
        data: {
          ...toApiLabOrder(order),
          specimens: specimens.map(toApiSpecimen),
          items: items.map(toApiItem),
          results: results.map(toApiResult),
          corrections: corrections.map(toApiCorrection),
          attachments: attachments.map(toApiAttachment),
        },
      });
    });
  });
}

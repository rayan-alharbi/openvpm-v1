import { and, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@openpims/db/client";
import {
  fieldVisits,
  users,
  type FieldVisit,
  type FieldVisitStageStatus,
} from "@openpims/db";
import { authenticateApiKey } from "@/lib/api-auth";
import { withTenant } from "@/lib/tenant-db";
import {
  apiError,
  notFound,
  validationError,
  withErrorHandling,
} from "@/lib/compat/shared/errors";
import { isUuid } from "@/lib/compat/shared/validation";
import { readJsonRequestBody } from "@/lib/request-json";
import { assertActivePractice } from "@/lib/compat/shared/active-practice";
import {
  getFieldVisitById,
  updateFieldVisit,
  reopenFieldVisit,
  amendFieldVisit,
  addFieldVisitItem,
  updateFieldVisitItem,
  addFieldVisitAttachment,
  closeFieldVisitClinical,
  closeFieldVisitBilling,
  executeFieldVisitItem,
  calculateFieldVisitBillingSummary,
  getFieldVisitCloseoutStatus,
  calculateVisitHeadCountSummary,
  FieldVisitLifecycleError,
  FieldVisitBillingError,
  type VisitActor,
} from "@/lib/field-visits";
import { toApiFieldVisit } from "../route";

export const dynamic = "force-dynamic";

interface AuthContext {
  practiceId: string;
  userId?: string;
  userRole?: string;
  isVeterinarian?: boolean;
}

type ApiAuthResult =
  | { ok: true; ctx: AuthContext }
  | { ok: false; response: NextResponse };

async function authFieldVisitsRead(req: Request): Promise<ApiAuthResult> {
  const authHeader =
    req.headers.get("authorization") || req.headers.get("x-api-key");

  if (authHeader) {
    let auth = await authenticateApiKey(req, "field-visits:read");
    if (!auth.ok && auth.response.status === 403) {
      const fallbackAppt = await authenticateApiKey(req, "appointments:read");
      if (fallbackAppt.ok) auth = fallbackAppt;
      else {
        const fallbackRecords = await authenticateApiKey(req, "records:read");
        if (fallbackRecords.ok) auth = fallbackRecords;
        else {
          const fallbackHerds = await authenticateApiKey(req, "herds:read");
          if (fallbackHerds.ok) auth = fallbackHerds;
        }
      }
    }
    if (auth.ok) {
      return {
        ok: true,
        ctx: {
          practiceId: auth.ctx.practiceId,
        },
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
        isVeterinarian:
          session.user.isVeterinarian ?? session.user.role === "veterinarian",
      },
    };
  }

  return await authenticateApiKey(req, "field-visits:read");
}

async function authFieldVisitsWrite(req: Request): Promise<ApiAuthResult> {
  const authHeader =
    req.headers.get("authorization") || req.headers.get("x-api-key");

  if (authHeader) {
    let auth = await authenticateApiKey(req, "field-visits:write");
    if (!auth.ok && auth.response.status === 403) {
      const fallbackAppt = await authenticateApiKey(req, "appointments:write");
      if (fallbackAppt.ok) auth = fallbackAppt;
      else {
        const fallbackRecords = await authenticateApiKey(req, "records:write");
        if (fallbackRecords.ok) auth = fallbackRecords;
        else {
          const fallbackHerds = await authenticateApiKey(req, "herds:write");
          if (fallbackHerds.ok) auth = fallbackHerds;
        }
      }
    }
    if (auth.ok) {
      return {
        ok: true,
        ctx: {
          practiceId: auth.ctx.practiceId,
        },
      };
    }
    return auth;
  }

  const session = (await getServerSession(authOptions)) as any;
  if (session?.user?.practiceId) {
    const role = session.user.role;
    if (role === "front_desk" || role === "viewer") {
      return {
        ok: false,
        response: apiError(
          `Role '${role}' is not authorized to create or modify field visits.`,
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
        isVeterinarian:
          session.user.isVeterinarian ?? session.user.role === "veterinarian",
      },
    };
  }

  return await authenticateApiKey(req, "field-visits:write");
}

// GET /api/v1/field-visits/:id — fetch single field visit details
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const auth = await authFieldVisitsRead(req);
  if (!auth.ok) return auth.response;

  if (!isUuid(id)) {
    return apiError("Field visit id must be a valid UUID", 400);
  }

  return withErrorHandling(async () => {
    return withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(
        tx,
        auth.ctx.practiceId,
      );
      if (!activePractice.ok) return activePractice.response;

      const visitWithDetails = await getFieldVisitById(tx, {
        practiceId: auth.ctx.practiceId,
        id,
      });

      if (!visitWithDetails) {
        return notFound("Field visit");
      }

      const headCountSummary = calculateVisitHeadCountSummary({
        visitHeadCount: visitWithDetails.headCountCovered,
        items: visitWithDetails.items,
      });

      const closeoutStatus = getFieldVisitCloseoutStatus(visitWithDetails);

      const billingSummary = calculateFieldVisitBillingSummary(
        visitWithDetails,
        visitWithDetails.items,
      );

      return NextResponse.json({
        data: toApiFieldVisit(visitWithDetails, {
          items: visitWithDetails.items,
          attachments: visitWithDetails.attachments,
          corrections: visitWithDetails.corrections,
          headCountSummary,
          closeoutStatus,
          billingSummary,
        }),
      });
    });
  });
}

// PATCH /api/v1/field-visits/:id — update field visit stage, headcount, findings, or notes
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const auth = await authFieldVisitsWrite(req);
  if (!auth.ok) return auth.response;

  if (!isUuid(id)) {
    return apiError("Field visit id must be a valid UUID", 400);
  }

  return withErrorHandling(async () => {
    const body = await readJsonRequestBody(req);
    if (!body.ok) {
      if (body.reason === "too_large") {
        return apiError("Request body too large", 413);
      }
      return apiError("Request body must be valid JSON", 400);
    }

    const data = body.data as Record<string, any>;
    const expectedVersion =
      data.expected_version ??
      data.expectedVersion ??
      data.version ??
      undefined;
    const stageStatus = data.stage_status ?? data.stageStatus;
    const headCountCovered =
      data.head_count_covered !== undefined
        ? data.head_count_covered
        : data.headCountCovered;
    const notes = data.notes !== undefined ? data.notes : undefined;
    const findings = data.findings !== undefined ? data.findings : undefined;
    const individualAnimalIds =
      data.individual_animal_ids !== undefined
        ? data.individual_animal_ids
        : data.individualAnimalIds;
    const doctorId = data.doctor_id ?? data.doctorId ?? undefined;
    const locationId = data.location_id ?? data.locationId ?? undefined;
    const locationName = data.location_name ?? data.locationName ?? undefined;
    const actualStartTime =
      data.actual_start_time ?? data.actualStartTime ?? undefined;
    const actualEndTime =
      data.actual_end_time ?? data.actualEndTime ?? undefined;
    const actorId =
      data.actor_id ?? data.actorId ?? auth.ctx.userId ?? doctorId;

    return withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(
        tx,
        auth.ctx.practiceId,
      );
      if (!activePractice.ok) return activePractice.response;

      let resolvedActor: VisitActor = {
        id: actorId || "system",
        practiceId: auth.ctx.practiceId,
        role: (auth.ctx.userRole as any) || "veterinarian",
        isVeterinarian: auth.ctx.isVeterinarian ?? true,
      };

      if (actorId && isUuid(actorId)) {
        const [foundUser] = await tx
          .select({
            id: users.id,
            role: users.role,
            isVeterinarian: users.isVeterinarian,
            name: users.name,
          })
          .from(users)
          .where(
            and(
              eq(users.id, actorId),
              eq(users.practiceId, auth.ctx.practiceId),
              isNull(users.deletedAt),
            ),
          )
          .limit(1);

        if (foundUser) {
          if (
            foundUser.role === "front_desk" ||
            foundUser.role === "viewer"
          ) {
            return apiError(
              `Role '${foundUser.role}' is not authorized to update field visits.`,
              403,
            );
          }
          resolvedActor = {
            id: foundUser.id,
            practiceId: auth.ctx.practiceId,
            role: foundUser.role,
            name: foundUser.name ?? undefined,
            isVeterinarian: Boolean(foundUser.isVeterinarian),
          };
        }
      }

      try {
        const updated = await updateFieldVisit(tx, {
          practiceId: auth.ctx.practiceId,
          id,
          actor: resolvedActor,
          expectedVersion:
            typeof expectedVersion === "number" ? expectedVersion : undefined,
          stageStatus,
          headCountCovered,
          notes,
          findings,
          individualAnimalIds,
          doctorId,
          locationId,
          locationName,
          actualStartTime,
          actualEndTime,
        });

        return NextResponse.json({ data: toApiFieldVisit(updated) });
      } catch (err: any) {
        if (err instanceof FieldVisitLifecycleError) {
          const status =
            err.code === "FORBIDDEN"
              ? 403
              : err.code === "NOT_FOUND"
                ? 404
                : err.code === "CONFLICT"
                  ? 409
                  : 400;
          return apiError(err.message, status);
        }
        throw err;
      }
    });
  });
}

// POST /api/v1/field-visits/:id — action dispatcher (closeClinical, closeBilling, reopen, amend, addItem, etc.)
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const auth = await authFieldVisitsWrite(req);
  if (!auth.ok) return auth.response;

  if (!isUuid(id)) {
    return apiError("Field visit id must be a valid UUID", 400);
  }

  return withErrorHandling(async () => {
    const body = await readJsonRequestBody(req);
    if (!body.ok) {
      if (body.reason === "too_large") {
        return apiError("Request body too large", 413);
      }
      return apiError("Request body must be valid JSON", 400);
    }

    const data = body.data as Record<string, any>;
    const action = data.action;

    if (!action || typeof action !== "string") {
      return apiError("action string is required in request body", 400);
    }

    const actorId = data.actor_id ?? data.actorId ?? auth.ctx.userId;

    return withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(
        tx,
        auth.ctx.practiceId,
      );
      if (!activePractice.ok) return activePractice.response;

      let resolvedActor: VisitActor = {
        id: actorId || "system",
        practiceId: auth.ctx.practiceId,
        role: (auth.ctx.userRole as any) || "veterinarian",
        isVeterinarian: auth.ctx.isVeterinarian ?? true,
      };

      if (actorId && isUuid(actorId)) {
        const [foundUser] = await tx
          .select({
            id: users.id,
            role: users.role,
            isVeterinarian: users.isVeterinarian,
            name: users.name,
          })
          .from(users)
          .where(
            and(
              eq(users.id, actorId),
              eq(users.practiceId, auth.ctx.practiceId),
              isNull(users.deletedAt),
            ),
          )
          .limit(1);

        if (foundUser) {
          resolvedActor = {
            id: foundUser.id,
            practiceId: auth.ctx.practiceId,
            role: foundUser.role,
            name: foundUser.name ?? undefined,
            isVeterinarian: Boolean(foundUser.isVeterinarian),
          };
        }
      }

      try {
        switch (action) {
          case "closeClinical": {
            if (
              resolvedActor.role !== "admin" &&
              resolvedActor.role !== "veterinarian" &&
              !resolvedActor.isVeterinarian
            ) {
              return apiError(
                `Role '${resolvedActor.role}' is not authorized to close clinical stage.`,
                403,
              );
            }
            const expectedRev =
              data.expected_revision ??
              data.expectedRevision ??
              data.expected_version ??
              data.expectedVersion;
            const res = await closeFieldVisitClinical(tx, {
              practiceId: auth.ctx.practiceId,
              fieldVisitId: id,
              userId: resolvedActor.id,
              notes: data.notes,
              expectedRevision:
                typeof expectedRev === "number" ? expectedRev : undefined,
            });
            return NextResponse.json({ data: res });
          }

          case "closeBilling": {
            if (
              resolvedActor.role !== "admin" &&
              resolvedActor.role !== "veterinarian" &&
              !resolvedActor.isVeterinarian
            ) {
              return apiError(
                `Role '${resolvedActor.role}' is not authorized to close billing stage.`,
                403,
              );
            }
            const expectedRev =
              data.expected_revision ??
              data.expectedRevision ??
              data.expected_version ??
              data.expectedVersion;
            const res = await closeFieldVisitBilling(tx, {
              practiceId: auth.ctx.practiceId,
              fieldVisitId: id,
              userId: resolvedActor.id,
              dueDate: data.due_date ?? data.dueDate,
              inventoryLocationId:
                data.inventory_location_id ?? data.inventoryLocationId,
              expectedRevision:
                typeof expectedRev === "number" ? expectedRev : undefined,
            });
            return NextResponse.json({ data: res });
          }

          case "reopen": {
            if (
              resolvedActor.role !== "admin" &&
              resolvedActor.role !== "veterinarian" &&
              !resolvedActor.isVeterinarian
            ) {
              return apiError(
                `Role '${resolvedActor.role}' is not authorized to reopen field visits. Requires admin or veterinarian.`,
                403,
              );
            }
            const reason = (data.reason || "").trim();
            if (reason.length < 3) {
              return apiError(
                "A mandatory reason (at least 3 characters) is required to reopen a closed field visit.",
                400,
              );
            }
            const expectedVer =
              data.expected_version ??
              data.expectedVersion ??
              data.version;
            const res = await reopenFieldVisit(tx, {
              practiceId: auth.ctx.practiceId,
              id,
              actor: resolvedActor,
              reason,
              expectedVersion:
                typeof expectedVer === "number" ? expectedVer : undefined,
            });
            return NextResponse.json({ data: res });
          }

          case "amend": {
            if (
              resolvedActor.role !== "admin" &&
              resolvedActor.role !== "veterinarian" &&
              !resolvedActor.isVeterinarian
            ) {
              return apiError(
                `Role '${resolvedActor.role}' is not authorized to amend field visits. Requires admin or veterinarian.`,
                403,
              );
            }
            const reason = (data.reason || "").trim();
            if (reason.length < 3) {
              return apiError(
                "A mandatory reason (at least 3 characters) is required to amend a field visit.",
                400,
              );
            }
            const expectedVer =
              data.expected_version ??
              data.expectedVersion ??
              data.version;
            const res = await amendFieldVisit(tx, {
              practiceId: auth.ctx.practiceId,
              id,
              actor: resolvedActor,
              reason,
              expectedVersion:
                typeof expectedVer === "number" ? expectedVer : undefined,
              changes: data.changes || {},
            });
            return NextResponse.json({ data: res });
          }

          case "addItem": {
            if (
              resolvedActor.role === "front_desk" ||
              resolvedActor.role === "viewer"
            ) {
              return apiError(
                `Role '${resolvedActor.role}' is not authorized to add items to field visits.`,
                403,
              );
            }
            const item = await addFieldVisitItem(tx, {
              practiceId: auth.ctx.practiceId,
              fieldVisitId: id,
              actor: resolvedActor,
              itemType: data.item_type ?? data.itemType,
              name: data.name,
              serviceId: data.service_id ?? data.serviceId,
              catalogItemId: data.catalog_item_id ?? data.catalogItemId,
              productId: data.product_id ?? data.productId,
              headCountCovered:
                data.head_count_covered ?? data.headCountCovered,
              quantity: data.quantity ?? 1,
              unitPriceCents: data.unit_price_cents ?? data.unitPriceCents ?? 0,
              totalPriceCents:
                data.total_price_cents ?? data.totalPriceCents,
              status: data.status ?? "planned",
              notes: data.notes,
            });
            return NextResponse.json({ data: item }, { status: 201 });
          }

          case "updateItem": {
            if (
              resolvedActor.role === "front_desk" ||
              resolvedActor.role === "viewer"
            ) {
              return apiError(
                `Role '${resolvedActor.role}' is not authorized to update items.`,
                403,
              );
            }
            const itemId = data.item_id ?? data.itemId;
            if (!itemId || !isUuid(itemId)) {
              return apiError("item_id must be a valid UUID", 400);
            }
            const updated = await updateFieldVisitItem(tx, {
              practiceId: auth.ctx.practiceId,
              id: itemId,
              fieldVisitId: id,
              actor: resolvedActor,
              status: data.status,
              quantity: data.quantity,
              unitPriceCents: data.unit_price_cents ?? data.unitPriceCents,
              totalPriceCents:
                data.total_price_cents ?? data.totalPriceCents,
              headCountCovered:
                data.head_count_covered ?? data.headCountCovered,
              notes: data.notes,
              executionProvenance:
                data.execution_provenance ?? data.executionProvenance,
            });
            return NextResponse.json({ data: updated });
          }

          case "addAttachment": {
            if (
              resolvedActor.role === "front_desk" ||
              resolvedActor.role === "viewer"
            ) {
              return apiError(
                `Role '${resolvedActor.role}' is not authorized to add attachments.`,
                403,
              );
            }
            const attachment = await addFieldVisitAttachment(tx, {
              practiceId: auth.ctx.practiceId,
              fieldVisitId: id,
              actor: resolvedActor,
              fileName: data.file_name ?? data.fileName,
              fileUrl: data.file_url ?? data.fileUrl,
              fileType: data.file_type ?? data.fileType,
              notes: data.notes,
            });
            return NextResponse.json({ data: attachment }, { status: 201 });
          }

          default:
            return apiError(`Unsupported action '${action}'`, 400);
        }
      } catch (err: any) {
        if (err instanceof FieldVisitLifecycleError) {
          const status =
            err.code === "FORBIDDEN"
              ? 403
              : err.code === "NOT_FOUND"
                ? 404
                : err.code === "CONFLICT"
                  ? 409
                  : 400;
          return apiError(err.message, status);
        }
        if (err instanceof FieldVisitBillingError) {
          const status =
            err.code === "NOT_FOUND"
              ? 404
              : err.code === "CONFLICT"
                ? 409
                : 400;
          return apiError(err.message, status);
        }
        throw err;
      }
    });
  });
}

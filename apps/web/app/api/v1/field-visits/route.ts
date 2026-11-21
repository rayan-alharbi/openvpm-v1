import { and, desc, eq, isNull, gte, lte, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@openpims/db/client";
import {
  fieldVisits,
  appointments,
  users,
  type FieldVisit,
  type FieldVisitStageStatus,
  type FieldVisitClinicalStatus,
  type FieldVisitBillingStatus,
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
  createFieldVisit,
  startFieldVisit,
  FieldVisitLifecycleError,
  FieldVisitBillingError,
  type VisitActor,
} from "@/lib/field-visits";

export const dynamic = "force-dynamic";

export interface AuthContext {
  practiceId: string;
  userId?: string;
  userRole?: string;
  isVeterinarian?: boolean;
}

export type ApiAuthResult =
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

  // Fallback to session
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

  // Fallback to session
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

export function toApiFieldVisit(
  visit: FieldVisit,
  extras?: {
    items?: any[];
    attachments?: any[];
    corrections?: any[];
    headCountSummary?: any;
    closeoutStatus?: any;
    billingSummary?: any;
  },
) {
  return {
    id: visit.id,
    practice_id: visit.practiceId,
    client_id: visit.clientId,
    holding_id: visit.holdingId,
    herd_id: visit.herdId,
    patient_id: visit.patientId,
    doctor_id: visit.doctorId,
    appointment_id: visit.appointmentId,
    location_id: visit.locationId,
    location_name: visit.locationName,
    scheduled_start_time: visit.scheduledStartTime
      ? visit.scheduledStartTime.toISOString()
      : null,
    scheduled_end_time: visit.scheduledEndTime
      ? visit.scheduledEndTime.toISOString()
      : null,
    actual_start_time: visit.actualStartTime
      ? visit.actualStartTime.toISOString()
      : null,
    actual_end_time: visit.actualEndTime
      ? visit.actualEndTime.toISOString()
      : null,
    stage_status: visit.stageStatus,
    clinical_status: visit.clinicalStatus,
    clinical_finalized_at: visit.clinicalFinalizedAt
      ? visit.clinicalFinalizedAt.toISOString()
      : null,
    clinical_finalized_by: visit.clinicalFinalizedBy,
    billing_status: visit.billingStatus,
    billing_closed_at: visit.billingClosedAt
      ? visit.billingClosedAt.toISOString()
      : null,
    billing_closed_by: visit.billingClosedBy,
    invoice_id: visit.invoiceId,
    head_count_covered: visit.headCountCovered,
    herd_snapshot_count: visit.herdSnapshotCount,
    notes: visit.notes,
    findings: visit.findings,
    individual_animal_ids: visit.individualAnimalIds,
    version: visit.version,
    revision: visit.revision,
    client_draft_id: visit.clientDraftId,
    offline_batch_id: visit.offlineBatchId,
    created_at: visit.createdAt.toISOString(),
    updated_at: visit.updatedAt.toISOString(),
    ...(extras?.items ? { items: extras.items } : {}),
    ...(extras?.attachments ? { attachments: extras.attachments } : {}),
    ...(extras?.corrections ? { corrections: extras.corrections } : {}),
    ...(extras?.headCountSummary
      ? { head_count_summary: extras.headCountSummary }
      : {}),
    ...(extras?.closeoutStatus
      ? { closeout_status: extras.closeoutStatus }
      : {}),
    ...(extras?.billingSummary
      ? { billing_summary: extras.billingSummary }
      : {}),
  };
}

// GET /api/v1/field-visits — list field visits with filters and pagination
export async function GET(req: Request) {
  const auth = await authFieldVisitsRead(req);
  if (!auth.ok) return auth.response;

  return withErrorHandling(async () => {
    const { searchParams } = new URL(req.url);

    const cursorResult = parseCursorPagination(searchParams);
    if (!cursorResult.ok) {
      return badRequest(cursorResult.error);
    }

    const { limit, offset } = parsePagination(searchParams);

    const stageStatus = searchParams.get("stage_status");
    const clinicalStatus = searchParams.get("clinical_status");
    const billingStatus = searchParams.get("billing_status");
    const clientId = searchParams.get("client_id");
    const herdId = searchParams.get("herd_id");
    const holdingId = searchParams.get("holding_id");
    const patientId = searchParams.get("patient_id");
    const appointmentId = searchParams.get("appointment_id");
    const doctorId = searchParams.get("doctor_id");
    const from = searchParams.get("from");
    const to = searchParams.get("to");

    if (clientId && !isUuid(clientId)) {
      return apiError("client_id must be a valid UUID", 400);
    }
    if (herdId && !isUuid(herdId)) {
      return apiError("herd_id must be a valid UUID", 400);
    }
    if (holdingId && !isUuid(holdingId)) {
      return apiError("holding_id must be a valid UUID", 400);
    }
    if (patientId && !isUuid(patientId)) {
      return apiError("patient_id must be a valid UUID", 400);
    }
    if (appointmentId && !isUuid(appointmentId)) {
      return apiError("appointment_id must be a valid UUID", 400);
    }
    if (doctorId && !isUuid(doctorId)) {
      return apiError("doctor_id must be a valid UUID", 400);
    }

    return withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(
        tx,
        auth.ctx.practiceId,
      );
      if (!activePractice.ok) return activePractice.response;

      const conditions = [
        eq(fieldVisits.practiceId, auth.ctx.practiceId),
        isNull(fieldVisits.deletedAt),
      ];

      if (stageStatus) {
        conditions.push(
          eq(fieldVisits.stageStatus, stageStatus as FieldVisitStageStatus),
        );
      }
      if (clinicalStatus) {
        conditions.push(
          eq(
            fieldVisits.clinicalStatus,
            clinicalStatus as FieldVisitClinicalStatus,
          ),
        );
      }
      if (billingStatus) {
        conditions.push(
          eq(
            fieldVisits.billingStatus,
            billingStatus as FieldVisitBillingStatus,
          ),
        );
      }
      if (clientId) conditions.push(eq(fieldVisits.clientId, clientId));
      if (herdId) conditions.push(eq(fieldVisits.herdId, herdId));
      if (holdingId) conditions.push(eq(fieldVisits.holdingId, holdingId));
      if (patientId) conditions.push(eq(fieldVisits.patientId, patientId));
      if (appointmentId) {
        conditions.push(eq(fieldVisits.appointmentId, appointmentId));
      }
      if (doctorId) conditions.push(eq(fieldVisits.doctorId, doctorId));
      if (from) {
        conditions.push(gte(fieldVisits.scheduledStartTime, new Date(from)));
      }
      if (to) {
        conditions.push(lte(fieldVisits.scheduledStartTime, new Date(to)));
      }

      const whereClause = and(...conditions);

      const [rows, countResult] = await Promise.all([
        tx
          .select()
          .from(fieldVisits)
          .where(whereClause)
          .orderBy(desc(fieldVisits.createdAt))
          .limit(limit)
          .offset(offset),
        tx
          .select({ count: sql<number>`count(*)` })
          .from(fieldVisits)
          .where(whereClause),
      ]);

      const total = Number(countResult[0]?.count ?? 0);
      return NextResponse.json(
        paginated(rows.map((row) => toApiFieldVisit(row)), { limit, offset }, total),
      );
    });
  }, req);
}

// POST /api/v1/field-visits — start a new field visit
export async function POST(req: Request) {
  const auth = await authFieldVisitsWrite(req);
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

    const data = body.data as Record<string, any>;
    const clientId = data.client_id ?? data.clientId;
    const holdingId = data.holding_id ?? data.holdingId ?? null;
    const herdId = data.herd_id ?? data.herdId ?? null;
    const patientId = data.patient_id ?? data.patientId ?? null;
    const appointmentId =
      data.appointment_id ??
      data.appointmentId ??
      data.from_appointment_id ??
      data.fromAppointmentId ??
      null;
    const doctorId = data.doctor_id ?? data.doctorId ?? null;
    const locationId = data.location_id ?? data.locationId ?? null;
    const locationName = data.location_name ?? data.locationName ?? null;
    const scheduledStartTime =
      data.scheduled_start_time ?? data.scheduledStartTime ?? null;
    const scheduledEndTime =
      data.scheduled_end_time ?? data.scheduledEndTime ?? null;
    const actualStartTime =
      data.actual_start_time ?? data.actualStartTime ?? null;
    const stageStatus = data.stage_status ?? data.stageStatus ?? "in_progress";
    const headCountCovered =
      data.head_count_covered ?? data.headCountCovered ?? null;
    const herdSnapshotCount =
      data.herd_snapshot_count ?? data.herdSnapshotCount ?? null;
    const individualAnimalIds =
      data.individual_animal_ids ?? data.individualAnimalIds ?? null;
    const notes = data.notes ?? null;
    const findings = data.findings ?? null;
    const clientDraftId =
      data.client_draft_id ?? data.clientDraftId ?? null;
    const actorId =
      data.actor_id ??
      data.actorId ??
      auth.ctx.userId ??
      doctorId;

    return withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(
        tx,
        auth.ctx.practiceId,
      );
      if (!activePractice.ok) return activePractice.response;

      // Resolve actor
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
              `Role '${foundUser.role}' is not authorized to create field visits.`,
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

      // If appointmentId given, resolve missing client/doctor/location
      let targetClientId = clientId;
      let targetDoctorId = doctorId;
      let targetLocationId = locationId;
      let targetScheduledStart = scheduledStartTime;
      let targetScheduledEnd = scheduledEndTime;

      if (appointmentId && isUuid(appointmentId)) {
        const [appt] = await tx
          .select()
          .from(appointments)
          .where(
            and(
              eq(appointments.id, appointmentId),
              eq(appointments.practiceId, auth.ctx.practiceId),
              isNull(appointments.deletedAt),
            ),
          )
          .limit(1);

        if (appt) {
          targetClientId = targetClientId ?? appt.clientId ?? undefined;
          targetDoctorId = targetDoctorId ?? appt.doctorId ?? undefined;
          targetLocationId = targetLocationId ?? appt.locationId ?? undefined;
          targetScheduledStart = targetScheduledStart ?? appt.startTime;
          targetScheduledEnd = targetScheduledEnd ?? appt.endTime;
        }
      }

      if (!targetClientId) {
        return apiError("client_id is required to create a field visit", 400);
      }
      if (!isUuid(targetClientId)) {
        return apiError("client_id must be a valid UUID", 400);
      }

      try {
        const created = await createFieldVisit(tx, {
          practiceId: auth.ctx.practiceId,
          actor: resolvedActor,
          clientId: targetClientId,
          holdingId,
          herdId,
          patientId,
          doctorId: targetDoctorId ?? resolvedActor.id,
          appointmentId,
          locationId: targetLocationId,
          locationName,
          scheduledStartTime: targetScheduledStart
            ? new Date(targetScheduledStart)
            : undefined,
          scheduledEndTime: targetScheduledEnd
            ? new Date(targetScheduledEnd)
            : undefined,
          stageStatus,
          headCountCovered,
          herdSnapshotCount,
          notes,
          findings,
          individualAnimalIds,
          clientDraftId,
        });

        return NextResponse.json({ data: toApiFieldVisit(created) }, { status: 201 });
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
    }, req)
  );
}

import { and, desc, eq, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@openpims/db/client";
import {
  labOrders,
  patients,
  herds,
  holdings,
  users,
  type LabOrder,
} from "@openpims/db";
import { verifyApiKey } from "@/lib/api-auth";
import { withTenant } from "@/lib/tenant-db";
import {
  apiError,
  badRequest,
  notFound,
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
  createLabOrderRecord,
  isOrderOverdue,
  type CreateSpecimenInput,
  type CreateOrderItemInput,
} from "@/lib/lab";
import { z } from "zod";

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

export async function authLabOrdersRead(req: Request): Promise<ApiAuthResult> {
  const authHeader =
    req.headers.get("authorization") || req.headers.get("x-api-key");

  if (authHeader) {
    let auth = await verifyApiKey(req, "lab-orders:read");
    if (!auth.ok && auth.response.status === 403) {
      const fallbackRecords = await verifyApiKey(req, "records:read");
      if (fallbackRecords.ok) auth = fallbackRecords;
      else {
        const fallbackPatients = await verifyApiKey(req, "patients:read");
        if (fallbackPatients.ok) auth = fallbackPatients;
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

  return await verifyApiKey(req, "lab-orders:read");
}

export async function authLabOrdersWrite(req: Request): Promise<ApiAuthResult> {
  const authHeader =
    req.headers.get("authorization") || req.headers.get("x-api-key");

  if (authHeader) {
    let auth = await verifyApiKey(req, "lab-orders:write");
    if (!auth.ok && auth.response.status === 403) {
      const fallbackRecords = await verifyApiKey(req, "records:write");
      if (fallbackRecords.ok) auth = fallbackRecords;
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
    if (role === "viewer") {
      return {
        ok: false,
        response: apiError(
          "Viewer accounts do not have write access to lab orders.",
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

  return await verifyApiKey(req, "lab-orders:write");
}

export function toApiLabOrder(row: any) {
  return {
    id: row.id,
    practiceId: row.practiceId,
    orderNumber: row.orderNumber,
    accessionNumber: row.accessionNumber,
    patientId: row.patientId ?? null,
    herdId: row.herdId ?? null,
    holdingId: row.holdingId ?? null,
    appointmentId: row.appointmentId ?? null,
    fieldVisitId: row.fieldVisitId ?? null,
    orderedBy: row.orderedBy,
    orderedAt:
      row.orderedAt instanceof Date
        ? row.orderedAt.toISOString()
        : row.orderedAt,
    status: row.status,
    priority: row.priority,
    labSource: row.labSource,
    externalLabName: row.externalLabName ?? null,
    externalLabReferenceNumber: row.externalLabReferenceNumber ?? null,
    expectedTurnaroundHours: row.expectedTurnaroundHours ?? null,
    overdueAt:
      row.overdueAt instanceof Date
        ? row.overdueAt.toISOString()
        : row.overdueAt,
    specialInstructions: row.specialInstructions ?? null,
    clinicalNotes: row.clinicalNotes ?? null,
    billed: Boolean(row.billed),
    billedAt:
      row.billedAt instanceof Date
        ? row.billedAt.toISOString()
        : (row.billedAt ?? null),
    invoiceItemId: row.invoiceItemId ?? null,
    createdAt:
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : row.createdAt,
    updatedAt:
      row.updatedAt instanceof Date
        ? row.updatedAt.toISOString()
        : row.updatedAt,
  };
}

const LabOrderCreateInputSchema = z.object({
  patient_id: z.string().uuid().nullable().optional(),
  patientId: z.string().uuid().nullable().optional(),
  herd_id: z.string().uuid().nullable().optional(),
  herdId: z.string().uuid().nullable().optional(),
  holding_id: z.string().uuid().nullable().optional(),
  holdingId: z.string().uuid().nullable().optional(),
  appointment_id: z.string().uuid().nullable().optional(),
  appointmentId: z.string().uuid().nullable().optional(),
  field_visit_id: z.string().uuid().nullable().optional(),
  fieldVisitId: z.string().uuid().nullable().optional(),
  priority: z.enum(["routine", "urgent", "stat"]).default("routine"),
  lab_source: z.enum(["internal", "external_lab"]).optional(),
  labSource: z.enum(["internal", "external_lab"]).optional(),
  external_lab_name: z.string().max(255).nullable().optional(),
  externalLabName: z.string().max(255).nullable().optional(),
  external_lab_reference_number: z.string().max(128).nullable().optional(),
  externalLabReferenceNumber: z.string().max(128).nullable().optional(),
  expected_turnaround_hours: z.number().int().positive().nullable().optional(),
  expectedTurnaroundHours: z.number().int().positive().nullable().optional(),
  special_instructions: z.string().nullable().optional(),
  specialInstructions: z.string().nullable().optional(),
  clinical_notes: z.string().nullable().optional(),
  clinicalNotes: z.string().nullable().optional(),
  ordered_at: z.union([z.string(), z.date()]).optional(),
  orderedAt: z.union([z.string(), z.date()]).optional(),
  specimens: z
    .array(
      z.object({
        specimenNumber: z.string().optional(),
        specimen_number: z.string().optional(),
        barcode: z.string().optional(),
        specimenType: z.string().min(1).optional(),
        specimen_type: z.string().min(1).optional(),
        collectionMethod: z.string().nullable().optional(),
        collection_method: z.string().nullable().optional(),
        sampleCount: z.number().int().min(1).optional(),
        sample_count: z.number().int().min(1).optional(),
        storageCondition: z.string().nullable().optional(),
        storage_condition: z.string().nullable().optional(),
        status: z
          .enum([
            "pending_collection",
            "collected",
            "received_at_lab",
            "rejected",
            "processed",
          ])
          .optional(),
        collectedAt: z.union([z.string(), z.date()]).nullable().optional(),
        collected_at: z.union([z.string(), z.date()]).nullable().optional(),
        collectedBy: z.string().uuid().nullable().optional(),
        collected_by: z.string().uuid().nullable().optional(),
        rejectionReason: z.string().nullable().optional(),
        rejection_reason: z.string().nullable().optional(),
      }),
    )
    .optional(),
  items: z
    .array(
      z.object({
        serviceId: z.string().uuid().nullable().optional(),
        service_id: z.string().uuid().nullable().optional(),
        catalogItemId: z.string().uuid().nullable().optional(),
        catalog_item_id: z.string().uuid().nullable().optional(),
        testName: z.string().min(1).optional(),
        test_name: z.string().min(1).optional(),
        testCode: z.string().nullable().optional(),
        test_code: z.string().nullable().optional(),
        quantity: z.number().positive().optional(),
        unitPrice: z.number().min(0).optional(),
        unit_price: z.number().min(0).optional(),
      }),
    )
    .optional(),
});

// GET /api/v1/lab-orders — list lab orders for practice
export async function GET(req: Request) {
  const auth = await authLabOrdersRead(req);
  if (!auth.ok) return auth.response;

  return withErrorHandling(async () => {
    const { searchParams } = new URL(req.url);

    const cursorResult = parseCursorPagination(searchParams);
    if (!cursorResult.ok) {
      return badRequest(cursorResult.error);
    }

    const { limit, offset } = parsePagination(searchParams);

    const status = searchParams.get("status");
    const patientId =
      searchParams.get("patient_id") || searchParams.get("patientId");
    const herdId = searchParams.get("herd_id") || searchParams.get("herdId");
    const holdingId =
      searchParams.get("holding_id") || searchParams.get("holdingId");
    const overdue = searchParams.get("overdue") === "true";

    if (patientId && !isUuid(patientId)) {
      return apiError("patient_id must be a valid UUID", 400);
    }
    if (herdId && !isUuid(herdId)) {
      return apiError("herd_id must be a valid UUID", 400);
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
        eq(labOrders.practiceId, auth.ctx.practiceId),
        isNull(labOrders.deletedAt),
      ];

      if (status) {
        conditions.push(eq(labOrders.status, status as any));
      }
      if (patientId) {
        conditions.push(eq(labOrders.patientId, patientId));
      }
      if (herdId) {
        conditions.push(eq(labOrders.herdId, herdId));
      }
      if (holdingId) {
        conditions.push(eq(labOrders.holdingId, holdingId));
      }
      if (overdue) {
        conditions.push(
          or(
            eq(labOrders.status, "overdue"),
            and(
              notInArray(labOrders.status, [
                "released",
                "corrected",
                "cancelled",
              ]),
              lt(labOrders.overdueAt, sql`now()`),
            ),
          )!,
        );
      }

      const whereClause = and(...conditions);

      const [rows, countResult] = await Promise.all([
        tx
          .select()
          .from(labOrders)
          .where(whereClause)
          .orderBy(desc(labOrders.createdAt))
          .limit(limit)
          .offset(offset),
        tx
          .select({ count: sql<number>`count(*)` })
          .from(labOrders)
          .where(whereClause),
      ]);

      const total = Number(countResult[0]?.count ?? 0);
      return NextResponse.json(
        paginated(rows.map(toApiLabOrder), { limit, offset }, total),
      );
    });
  }, req);
}

// POST /api/v1/lab-orders — create a lab order
export async function POST(req: Request) {
  const auth = await authLabOrdersWrite(req);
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

    const parsed = LabOrderCreateInputSchema.safeParse(body.data);
    if (!parsed.success) {
      return validationError(parsed.error);
    }

    const data = parsed.data;
    const patientId = data.patient_id || data.patientId || null;
    const herdId = data.herd_id || data.herdId || null;
    const holdingId = data.holding_id || data.holdingId || null;
    const appointmentId = data.appointment_id || data.appointmentId || null;
    const fieldVisitId = data.field_visit_id || data.fieldVisitId || null;
    const priority = data.priority;
    const labSource = data.lab_source || data.labSource || "internal";
    const externalLabName =
      data.external_lab_name || data.externalLabName || null;
    const externalLabReferenceNumber =
      data.external_lab_reference_number ||
      data.externalLabReferenceNumber ||
      null;
    const expectedTurnaroundHours =
      data.expected_turnaround_hours ||
      data.expectedTurnaroundHours ||
      null;
    const specialInstructions =
      data.special_instructions || data.specialInstructions || null;
    const clinicalNotes = data.clinical_notes || data.clinicalNotes || null;
    const orderedAt = data.ordered_at || data.orderedAt || new Date();

    if (!patientId && !herdId) {
      return apiError(
        "Lab order must be linked to either patient_id or herd_id",
        400,
      );
    }

    return withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(
        tx,
        auth.ctx.practiceId,
      );
      if (!activePractice.ok) return activePractice.response;

      // Verify patient in practice
      if (patientId) {
        const [patient] = await tx
          .select({ id: patients.id })
          .from(patients)
          .where(
            and(
              eq(patients.id, patientId),
              eq(patients.practiceId, auth.ctx.practiceId),
              isNull(patients.deletedAt),
            ),
          )
          .limit(1);

        if (!patient) {
          return notFound("Patient");
        }
      }

      // Verify herd in practice
      if (herdId) {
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
      }

      // Verify holding if specified
      if (holdingId) {
        const [holding] = await tx
          .select({ id: holdings.id })
          .from(holdings)
          .where(
            and(
              eq(holdings.id, holdingId),
              eq(holdings.practiceId, auth.ctx.practiceId),
              isNull(holdings.deletedAt),
            ),
          )
          .limit(1);

        if (!holding) {
          return notFound("Holding");
        }
      }

      // Determine ordering user
      let orderedBy = auth.ctx.userId;
      if (!orderedBy) {
        const [adminUser] = await tx
          .select({ id: users.id })
          .from(users)
          .where(
            and(
              eq(users.practiceId, auth.ctx.practiceId),
              isNull(users.deletedAt),
            ),
          )
          .limit(1);
        if (!adminUser) {
          return apiError("No active user found in practice to order lab", 400);
        }
        orderedBy = adminUser.id;
      }

      const specimens: CreateSpecimenInput[] = (data.specimens ?? []).map(
        (s) => ({
          specimenNumber: s.specimenNumber || s.specimen_number,
          barcode: s.barcode,
          specimenType: (s.specimenType || s.specimen_type || "blood") as any,
          collectionMethod: s.collectionMethod || s.collection_method || null,
          sampleCount: s.sampleCount || s.sample_count || 1,
          storageCondition:
            (s.storageCondition || s.storage_condition || null) as any,
          status: s.status,
          collectedAt: s.collectedAt || s.collected_at || null,
          collectedBy: s.collectedBy || s.collected_by || null,
          rejectionReason: s.rejectionReason || s.rejection_reason || null,
        }),
      );

      const items: CreateOrderItemInput[] = (data.items ?? []).map((it) => ({
        serviceId: it.serviceId || it.service_id || null,
        catalogItemId: it.catalogItemId || it.catalog_item_id || null,
        testName: (it.testName || it.test_name || "General Lab Test") as string,
        testCode: it.testCode || it.test_code || null,
        quantity: it.quantity ?? 1,
        unitPrice: it.unitPrice ?? it.unit_price ?? 0,
      }));

      const created = await createLabOrderRecord(tx as any, {
        practiceId: auth.ctx.practiceId,
        orderedBy,
        patientId,
        herdId,
        holdingId,
        appointmentId,
        fieldVisitId,
        priority,
        labSource,
        externalLabName,
        externalLabReferenceNumber,
        expectedTurnaroundHours,
        specialInstructions,
        clinicalNotes,
        orderedAt,
        specimens,
        items,
      });

      return NextResponse.json(
        { data: toApiLabOrder(created) },
        { status: 201 },
      );
    });
    }, req)
  );
}

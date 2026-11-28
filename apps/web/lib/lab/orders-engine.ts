import { and, eq, desc, sql } from "drizzle-orm";
import type { Database } from "@openpims/db/client";
import {
  labOrders,
  labOrderSpecimens,
  labOrderItems,
  type LabOrder,
  type LabOrderSpecimen,
  type LabOrderItem,
  type LabOrderStatus,
  type LabOrderPriority,
  type LabSource,
  type LabSpecimenStatus,
  type LabResultStatus,
} from "@openpims/db";

// ============================================================================
// Types & Enums Re-exports
// ============================================================================

export type {
  LabOrder,
  LabOrderSpecimen,
  LabOrderItem,
  LabOrderStatus,
  LabOrderPriority,
  LabSource,
  LabSpecimenStatus,
  LabResultStatus,
};

export type LabSpecimenType =
  | "blood"
  | "serum"
  | "plasma"
  | "milk"
  | "swab"
  | "urine"
  | "feces"
  | "tissue"
  | "biopsy"
  | "aspirate"
  | "fluid"
  | "other"
  | (string & {});

export type StorageCondition =
  | "ambient"
  | "refrigerated"
  | "frozen"
  | "room_temperature"
  | (string & {});

export interface LabActor {
  id: string;
  practiceId: string;
  role: "admin" | "veterinarian" | "technician" | "front_desk" | "viewer" | string;
  name?: string;
  isVeterinarian?: boolean;
}

export interface OrderTargetLinkage {
  patientId?: string | null;
  herdId?: string | null;
  holdingId?: string | null;
  appointmentId?: string | null;
  fieldVisitId?: string | null;
}

export interface CreateSpecimenInput {
  specimenNumber?: string;
  barcode?: string;
  specimenType: LabSpecimenType;
  collectionMethod?: string | null;
  sampleCount?: number;
  storageCondition?: StorageCondition | null;
  status?: LabSpecimenStatus;
  collectedAt?: Date | string | null;
  collectedBy?: string | null;
  rejectionReason?: string | null;
}

export interface CreateOrderItemInput {
  serviceId?: string | null;
  catalogItemId?: string | null;
  testName: string;
  testCode?: string | null;
  quantity?: number;
  unitPrice?: number;
}

export interface CreateLabOrderInput {
  practiceId: string;
  orderedBy: string;
  patientId?: string | null;
  herdId?: string | null;
  holdingId?: string | null;
  appointmentId?: string | null;
  fieldVisitId?: string | null;
  priority?: LabOrderPriority;
  labSource?: LabSource;
  externalLabName?: string | null;
  externalLabReferenceNumber?: string | null;
  expectedTurnaroundHours?: number | null;
  specialInstructions?: string | null;
  clinicalNotes?: string | null;
  orderedAt?: Date | string;
  specimens?: CreateSpecimenInput[];
  items?: CreateOrderItemInput[];
}

export interface PreparedSpecimen {
  id: string;
  specimenNumber: string;
  barcode: string;
  specimenType: LabSpecimenType;
  collectionMethod: string | null;
  sampleCount: number;
  storageCondition: StorageCondition | null;
  status: LabSpecimenStatus;
  collectedAt: Date | null;
  collectedBy: string | null;
  rejectionReason: string | null;
}

export interface LabOrderWithDetails extends LabOrder {
  specimens: LabOrderSpecimen[];
  items: LabOrderItem[];
  results?: Array<{
    id: string;
    testName: string;
    resultValue: string;
    unit?: string | null;
    resultFlag?: string | null;
    status: LabResultStatus;
    recordedBy?: string | null;
    recordedAt: Date;
  }>;
  attachments?: Array<{
    id: string;
    fileId: string;
    attachmentType: string;
    importedAt: Date;
    approvedById: string | null;
    approvedAt: Date | null;
  }>;
}

export interface OverdueStatusResult {
  isOverdue: boolean;
  overdueAt: Date | null;
  overdueAtRiyadh: string;
  asOfRiyadh: string;
  hoursOverdue: number;
  remainingHours: number;
}

// ============================================================================
// Error Handling
// ============================================================================

export class LabOrderEngineError extends Error {
  constructor(
    readonly code:
      | "BAD_REQUEST"
      | "NOT_FOUND"
      | "CONFLICT"
      | "FORBIDDEN"
      | "PRECONDITION_FAILED",
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "LabOrderEngineError";
  }
}

// ============================================================================
// Timezone & Riyadh Local Time Helpers
// ============================================================================

export const RIYADH_TIMEZONE = "Asia/Riyadh";

/**
 * Returns date prefix formatted as YYYYMMDD in Asia/Riyadh timezone.
 */
export function getRiyadhDatePrefix(date: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: RIYADH_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(date);
  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}${month}${day}`;
}

/**
 * Formats a Date or ISO string into standard Asia/Riyadh localized representation.
 */
export function formatRiyadhDateTime(date: Date | string | null | undefined): string {
  if (!date) return "—";
  const d = typeof date === "string" ? new Date(date) : date;
  if (isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: RIYADH_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(d);
}

// ============================================================================
// Sequence & Barcode Generators
// ============================================================================

/**
 * Formats an order number given a date prefix and a numeric sequence.
 * Pattern: LAB-YYYYMMDD-XXXX
 */
export function formatOrderNumber(datePrefix: string, sequence: number): string {
  return `LAB-${datePrefix}-${String(sequence).padStart(4, "0")}`;
}

/**
 * Formats a printable accession number given a date prefix and a numeric sequence.
 * Pattern: ACC-YYYYMMDD-XXXXX
 */
export function formatAccessionNumber(datePrefix: string, sequence: number): string {
  return `ACC-${datePrefix}-${String(sequence).padStart(5, "0")}`;
}

/**
 * Formats a specimen barcode given an accession number and specimen index.
 * Pattern: ACC-YYYYMMDD-XXXXX-S01
 */
export function generateSpecimenBarcode(accessionNumber: string, specimenIndex: number): string {
  return `${accessionNumber}-S${String(specimenIndex).padStart(2, "0")}`;
}

/**
 * Pure generator for order number with optional sequence fallback.
 */
export function generateOrderNumber(date: Date = new Date(), sequence?: number): string {
  const prefix = getRiyadhDatePrefix(date);
  const seq = sequence !== undefined ? sequence : Math.floor(1 + Math.random() * 9999);
  return formatOrderNumber(prefix, seq);
}

/**
 * Pure generator for accession number with optional sequence fallback.
 */
export function generateAccessionNumber(date: Date = new Date(), sequence?: number): string {
  const prefix = getRiyadhDatePrefix(date);
  const seq = sequence !== undefined ? sequence : Math.floor(1 + Math.random() * 99999);
  return formatAccessionNumber(prefix, seq);
}

// ============================================================================
// Validation
// ============================================================================

/**
 * Enforces that an order must be linked to either an individual patient (patientId)
 * OR a herd/flock (herdId), and optionally an appointmentId or fieldVisitId.
 */
export function validateOrderTarget(target: OrderTargetLinkage): void {
  const hasPatient = Boolean(target.patientId && target.patientId.trim());
  const hasHerd = Boolean(target.herdId && target.herdId.trim());

  if (!hasPatient && !hasHerd) {
    throw new LabOrderEngineError(
      "BAD_REQUEST",
      "Lab order must be linked to either an individual patient (patientId) or a herd/flock (herdId). Neither was provided.",
      { target }
    );
  }

  if (hasPatient && hasHerd) {
    throw new LabOrderEngineError(
      "BAD_REQUEST",
      "Lab order cannot be linked to both an individual patient and a herd/flock simultaneously. Please select either patientId or herdId.",
      { target }
    );
  }
}

/**
 * Full input validation for order creation.
 */
export function validateCreateLabOrderInput(input: CreateLabOrderInput): void {
  if (!input.practiceId || !input.practiceId.trim()) {
    throw new LabOrderEngineError("BAD_REQUEST", "practiceId is required.");
  }
  if (!input.orderedBy || !input.orderedBy.trim()) {
    throw new LabOrderEngineError("BAD_REQUEST", "orderedBy actor ID is required.");
  }

  validateOrderTarget({
    patientId: input.patientId,
    herdId: input.herdId,
    holdingId: input.holdingId,
    appointmentId: input.appointmentId,
    fieldVisitId: input.fieldVisitId,
  });

  if (input.priority && !["routine", "urgent", "stat"].includes(input.priority)) {
    throw new LabOrderEngineError("BAD_REQUEST", `Invalid priority '${input.priority}'. Must be routine, urgent, or stat.`);
  }

  if (input.labSource && !["internal", "external_lab"].includes(input.labSource)) {
    throw new LabOrderEngineError("BAD_REQUEST", `Invalid labSource '${input.labSource}'. Must be internal or external_lab.`);
  }

  if (input.expectedTurnaroundHours !== undefined && input.expectedTurnaroundHours !== null) {
    if (input.expectedTurnaroundHours <= 0 || !Number.isFinite(input.expectedTurnaroundHours)) {
      throw new LabOrderEngineError(
        "BAD_REQUEST",
        `expectedTurnaroundHours must be a positive number. Received: ${input.expectedTurnaroundHours}`
      );
    }
  }

  if (input.specimens) {
    for (const [index, spec] of input.specimens.entries()) {
      if (!spec.specimenType || !spec.specimenType.trim()) {
        throw new LabOrderEngineError("BAD_REQUEST", `Specimen at index ${index} must have a valid specimenType.`);
      }
      if (spec.sampleCount !== undefined && (spec.sampleCount <= 0 || !Number.isInteger(spec.sampleCount))) {
        throw new LabOrderEngineError("BAD_REQUEST", `Specimen at index ${index} sampleCount must be a positive integer.`);
      }
    }
  }
}

// ============================================================================
// Turnaround & Overdue Calculation
// ============================================================================

/**
 * Returns default expected turnaround hours based on priority and lab source.
 */
export function getDefaultTurnaroundHours(priority: LabOrderPriority = "routine", labSource: LabSource = "internal"): number {
  if (labSource === "external_lab") {
    switch (priority) {
      case "stat":
        return 8;
      case "urgent":
        return 24;
      case "routine":
      default:
        return 48;
    }
  }

  switch (priority) {
    case "stat":
      return 4;
    case "urgent":
      return 12;
    case "routine":
    default:
      return 24;
  }
}

/**
 * Computes overdue timestamp given order placement time and turnaround hours.
 */
export function computeOverdueAt(
  orderedAt: Date | string,
  expectedTurnaroundHours: number
): Date {
  if (expectedTurnaroundHours <= 0 || !Number.isFinite(expectedTurnaroundHours)) {
    throw new LabOrderEngineError(
      "BAD_REQUEST",
      `Expected turnaround hours must be a positive finite number. Received: ${expectedTurnaroundHours}`
    );
  }
  const orderedTime = (typeof orderedAt === "string" ? new Date(orderedAt) : orderedAt).getTime();
  if (isNaN(orderedTime)) {
    throw new LabOrderEngineError("BAD_REQUEST", `Invalid orderedAt date: ${orderedAt}`);
  }
  return new Date(orderedTime + expectedTurnaroundHours * 3600 * 1000);
}

/**
 * Checks whether an order is overdue relative to a given point in time (asOf).
 * Respects terminal states (released, corrected, cancelled are not overdue).
 */
export function isOrderOverdue(
  order: {
    status: LabOrderStatus;
    overdueAt?: Date | string | null;
    expectedTurnaroundHours?: number | null;
    orderedAt?: Date | string | null;
  },
  asOf: Date = new Date()
): boolean {
  if (order.status === "released" || order.status === "corrected" || order.status === "cancelled") {
    return false;
  }
  if (order.status === "overdue") {
    return true;
  }

  let overdueTime: number | null = null;
  if (order.overdueAt) {
    overdueTime = (typeof order.overdueAt === "string" ? new Date(order.overdueAt) : order.overdueAt).getTime();
  } else if (order.orderedAt && order.expectedTurnaroundHours) {
    overdueTime = computeOverdueAt(order.orderedAt, order.expectedTurnaroundHours).getTime();
  }

  if (overdueTime === null || isNaN(overdueTime)) {
    return false;
  }

  return asOf.getTime() > overdueTime;
}

/**
 * Detailed overdue status breakdown formatted with Asia/Riyadh local time strings.
 */
export function getOverdueStatus(
  order: {
    status: LabOrderStatus;
    overdueAt?: Date | string | null;
    expectedTurnaroundHours?: number | null;
    orderedAt?: Date | string | null;
  },
  asOf: Date = new Date()
): OverdueStatusResult {
  const asOfRiyadh = formatRiyadhDateTime(asOf);

  let overdueAtDate: Date | null = null;
  if (order.overdueAt) {
    overdueAtDate = typeof order.overdueAt === "string" ? new Date(order.overdueAt) : order.overdueAt;
  } else if (order.orderedAt && order.expectedTurnaroundHours) {
    overdueAtDate = computeOverdueAt(order.orderedAt, order.expectedTurnaroundHours);
  }

  if (!overdueAtDate || isNaN(overdueAtDate.getTime())) {
    return {
      isOverdue: false,
      overdueAt: null,
      overdueAtRiyadh: "—",
      asOfRiyadh,
      hoursOverdue: 0,
      remainingHours: 0,
    };
  }

  const overdueAtRiyadh = formatRiyadhDateTime(overdueAtDate);
  const diffMs = asOf.getTime() - overdueAtDate.getTime();
  const isTerminal = order.status === "released" || order.status === "corrected" || order.status === "cancelled";
  const overdue = !isTerminal && (order.status === "overdue" || diffMs > 0);

  const hoursDiff = Math.abs(diffMs) / (3600 * 1000);
  const hoursOverdue = overdue ? Math.round(hoursDiff * 10) / 10 : 0;
  const remainingHours = !overdue && !isTerminal && diffMs < 0 ? Math.round(hoursDiff * 10) / 10 : 0;

  return {
    isOverdue: overdue,
    overdueAt: overdueAtDate,
    overdueAtRiyadh,
    asOfRiyadh,
    hoursOverdue,
    remainingHours,
  };
}

// ============================================================================
// Lifecycle State Transitions
// ============================================================================

/**
 * State transition rules:
 * ordered -> sample_collected -> received -> preliminary -> reviewed -> released -> corrected.
 */
export const VALID_LAB_ORDER_TRANSITIONS: Record<LabOrderStatus, readonly LabOrderStatus[]> = {
  ordered: ["sample_collected", "received", "cancelled", "overdue"],
  sample_collected: ["received", "cancelled", "overdue"],
  received: ["preliminary", "reviewed", "cancelled", "overdue"],
  preliminary: ["reviewed", "released", "corrected", "cancelled", "overdue"],
  reviewed: ["released", "corrected", "cancelled", "overdue"],
  released: ["corrected"],
  corrected: ["corrected"], // Subsequent corrections permitted
  overdue: ["sample_collected", "received", "preliminary", "reviewed", "released", "cancelled"],
  cancelled: [], // Terminal
};

export function isValidOrderStatusTransition(from: LabOrderStatus, to: LabOrderStatus): boolean {
  if (from === to) return true;
  const allowed = VALID_LAB_ORDER_TRANSITIONS[from];
  return allowed ? allowed.includes(to) : false;
}

export function assertValidOrderStatusTransition(from: LabOrderStatus, to: LabOrderStatus): void {
  if (from === to) return;

  if (from === "cancelled") {
    throw new LabOrderEngineError(
      "PRECONDITION_FAILED",
      `Cannot transition cancelled lab order to '${to}'. Cancelled orders are terminal.`
    );
  }

  if (!isValidOrderStatusTransition(from, to)) {
    throw new LabOrderEngineError(
      "CONFLICT",
      `Invalid lab order status transition from '${from}' to '${to}'. Allowed transitions: ${
        VALID_LAB_ORDER_TRANSITIONS[from]?.join(", ") || "none"
      }.`
    );
  }
}

// ============================================================================
// Specimen Management Helpers
// ============================================================================

export function prepareSpecimensForOrder(
  accessionNumber: string,
  specimens: CreateSpecimenInput[] = []
): PreparedSpecimen[] {
  const list = specimens.length > 0 ? specimens : [{ specimenType: "blood" as LabSpecimenType, sampleCount: 1 }];

  return list.map((s, idx) => {
    const specimenIndex = idx + 1;
    const specimenNumber = s.specimenNumber?.trim() || `SPEC-${String(specimenIndex).padStart(2, "0")}`;
    const barcode = s.barcode?.trim() || generateSpecimenBarcode(accessionNumber, specimenIndex);
    const sampleCount = Math.max(1, Math.floor(s.sampleCount ?? 1));
    const status: LabSpecimenStatus = s.status || (s.collectedAt ? "collected" : "pending_collection");

    let collectedAtDate: Date | null = null;
    if (s.collectedAt) {
      collectedAtDate = typeof s.collectedAt === "string" ? new Date(s.collectedAt) : s.collectedAt;
    }

    return {
      id: crypto.randomUUID(),
      specimenNumber,
      barcode,
      specimenType: s.specimenType,
      collectionMethod: s.collectionMethod ?? null,
      sampleCount,
      storageCondition: s.storageCondition ?? null,
      status,
      collectedAt: collectedAtDate,
      collectedBy: s.collectedBy ?? null,
      rejectionReason: s.rejectionReason ?? null,
    };
  });
}

export function transitionSpecimenStatus(
  currentStatus: LabSpecimenStatus,
  targetStatus: LabSpecimenStatus,
  details?: { rejectionReason?: string | null; collectedBy?: string | null }
): { status: LabSpecimenStatus; collectedAt?: Date | null; rejectionReason?: string | null } {
  if (targetStatus === "rejected" && (!details?.rejectionReason || !details.rejectionReason.trim())) {
    throw new LabOrderEngineError("BAD_REQUEST", "Rejection reason is required when rejecting a specimen.");
  }

  if (targetStatus === "collected" && currentStatus === "pending_collection") {
    return {
      status: "collected",
      collectedAt: new Date(),
      rejectionReason: null,
    };
  }

  return {
    status: targetStatus,
    rejectionReason: details?.rejectionReason ?? null,
  };
}

// ============================================================================
// Database Helpers
// ============================================================================

/**
 * Allocates next orderNumber and accessionNumber for practice and date.
 */
export async function getNextOrderAndAccessionNumbers(
  db: Database,
  practiceId: string,
  date: Date = new Date()
): Promise<{ orderNumber: string; accessionNumber: string }> {
  const prefix = getRiyadhDatePrefix(date);

  try {
    const result = await db.execute<{ count: string | number }>(
      sql`SELECT count(*)::int as count 
          FROM lab_orders 
          WHERE practice_id = ${practiceId} 
            AND order_number LIKE ${`LAB-${prefix}-%`}`
    );

    const count = Number(result[0]?.count ?? 0);
    const nextSeq = count + 1;
    return {
      orderNumber: formatOrderNumber(prefix, nextSeq),
      accessionNumber: formatAccessionNumber(prefix, nextSeq),
    };
  } catch {
    const randomSeq = Math.floor(1000 + Math.random() * 8999);
    return {
      orderNumber: formatOrderNumber(prefix, randomSeq),
      accessionNumber: formatAccessionNumber(prefix, randomSeq),
    };
  }
}

/**
 * Creates a complete lab order with target validation, sequence numbers, and specimens.
 */
export async function createLabOrderRecord(
  db: Database,
  input: CreateLabOrderInput
): Promise<LabOrderWithDetails> {
  validateCreateLabOrderInput(input);

  const orderedAt = input.orderedAt
    ? typeof input.orderedAt === "string"
      ? new Date(input.orderedAt)
      : input.orderedAt
    : new Date();

  const priority = input.priority ?? "routine";
  const labSource = input.labSource ?? "internal";
  const turnaroundHours = input.expectedTurnaroundHours ?? getDefaultTurnaroundHours(priority, labSource);
  const overdueAt = computeOverdueAt(orderedAt, turnaroundHours);

  const { orderNumber, accessionNumber } = await getNextOrderAndAccessionNumbers(
    db,
    input.practiceId,
    orderedAt
  );

  const orderId = crypto.randomUUID();
  const preparedSpecimens = prepareSpecimensForOrder(accessionNumber, input.specimens);

  const items: LabOrderItem[] = (input.items ?? []).map((it) => ({
    id: crypto.randomUUID(),
    practiceId: input.practiceId,
    labOrderId: orderId,
    serviceId: it.serviceId ?? null,
    catalogItemId: it.catalogItemId ?? null,
    testName: it.testName,
    testCode: it.testCode ?? null,
    quantity: Math.max(1, it.quantity ?? 1),
    unitPrice: String(it.unitPrice ?? 0),
    status: "ordered" as LabOrderStatus,
    approvedForBilling: false,
    billed: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
  }));

  // Execute in transaction
  await db.transaction(async (tx) => {
    await tx.insert(labOrders).values({
      id: orderId,
      practiceId: input.practiceId,
      orderNumber,
      accessionNumber,
      patientId: input.patientId ?? null,
      herdId: input.herdId ?? null,
      holdingId: input.holdingId ?? null,
      appointmentId: input.appointmentId ?? null,
      fieldVisitId: input.fieldVisitId ?? null,
      orderedBy: input.orderedBy,
      orderedAt,
      status: "ordered",
      priority,
      labSource,
      externalLabName: input.externalLabName ?? null,
      externalLabReferenceNumber: input.externalLabReferenceNumber ?? null,
      expectedTurnaroundHours: turnaroundHours,
      overdueAt,
      specialInstructions: input.specialInstructions ?? null,
      clinicalNotes: input.clinicalNotes ?? null,
      billed: false,
    });

    if (preparedSpecimens.length > 0) {
      await tx.insert(labOrderSpecimens).values(
        preparedSpecimens.map((spec) => ({
          id: spec.id,
          practiceId: input.practiceId,
          labOrderId: orderId,
          specimenNumber: spec.specimenNumber,
          barcode: spec.barcode,
          specimenType: spec.specimenType,
          collectionMethod: spec.collectionMethod,
          sampleCount: spec.sampleCount,
          storageCondition: spec.storageCondition,
          status: spec.status,
          collectedAt: spec.collectedAt,
          collectedBy: spec.collectedBy,
          rejectionReason: spec.rejectionReason,
        }))
      );
    }

    if (items.length > 0) {
      await tx.insert(labOrderItems).values(items);
    }
  });

  const now = new Date();
  return {
    id: orderId,
    practiceId: input.practiceId,
    orderNumber,
    accessionNumber,
    patientId: input.patientId ?? null,
    herdId: input.herdId ?? null,
    holdingId: input.holdingId ?? null,
    appointmentId: input.appointmentId ?? null,
    fieldVisitId: input.fieldVisitId ?? null,
    orderedBy: input.orderedBy,
    orderedAt,
    status: "ordered",
    priority,
    labSource,
    externalLabName: input.externalLabName ?? null,
    externalLabReferenceNumber: input.externalLabReferenceNumber ?? null,
    expectedTurnaroundHours: turnaroundHours,
    overdueAt,
    specialInstructions: input.specialInstructions ?? null,
    clinicalNotes: input.clinicalNotes ?? null,
    billed: false,
    billedAt: null,
    invoiceItemId: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    specimens: preparedSpecimens.map((s) => ({
      id: s.id,
      practiceId: input.practiceId,
      labOrderId: orderId,
      specimenNumber: s.specimenNumber,
      barcode: s.barcode,
      specimenType: s.specimenType,
      collectionMethod: s.collectionMethod,
      sampleCount: s.sampleCount,
      collectedAt: s.collectedAt,
      collectedBy: s.collectedBy,
      storageCondition: s.storageCondition,
      status: s.status,
      rejectionReason: s.rejectionReason,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    })),
    items,
  };
}

/**
 * Transitions lab order status safely with state machine validation and tenant check.
 */
export async function transitionLabOrderStatus(
  db: Database,
  params: {
    practiceId: string;
    orderId: string;
    targetStatus: LabOrderStatus;
    actor: LabActor;
    notes?: string;
  }
): Promise<LabOrder> {
  const existing = await db
    .select()
    .from(labOrders)
    .where(and(eq(labOrders.id, params.orderId), eq(labOrders.practiceId, params.practiceId)))
    .limit(1);

  const order = existing[0];
  if (!order) {
    throw new LabOrderEngineError("NOT_FOUND", `Lab order ${params.orderId} not found in this practice.`);
  }

  assertValidOrderStatusTransition(order.status, params.targetStatus);

  // Sign-off / release restriction
  if (params.targetStatus === "released" || params.targetStatus === "reviewed") {
    const isVet = params.actor.role === "admin" || params.actor.role === "veterinarian" || Boolean(params.actor.isVeterinarian);
    if (!isVet) {
      throw new LabOrderEngineError(
        "FORBIDDEN",
        `Only licensed veterinarians or administrators can transition an order to '${params.targetStatus}'.`
      );
    }
  }

  const updatedNotes = params.notes ?? order.clinicalNotes;

  await db
    .update(labOrders)
    .set({
      status: params.targetStatus,
      clinicalNotes: updatedNotes,
      updatedAt: new Date(),
    })
    .where(and(eq(labOrders.id, params.orderId), eq(labOrders.practiceId, params.practiceId)));

  return {
    ...order,
    status: params.targetStatus,
    clinicalNotes: updatedNotes,
    updatedAt: new Date(),
  };
}

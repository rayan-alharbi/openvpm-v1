import { z } from "zod";

/**
 * Standard error message for forbidden MCP write operations.
 * Must match specification: 'Operation forbidden via MCP toolset'
 */
export const FORBIDDEN_TOOL_ERROR_MESSAGE =
  "Operation forbidden via MCP toolset";

/**
 * Explicit list of operations that are forbidden from mutation via the MCP toolset.
 * Excludes payment creation, invoice issuance, lab result approval, and inventory stock changes.
 */
export const FORBIDDEN_WRITE_TOOLS = [
  // Payments
  "create_payment",
  "process_payment",
  "record_payment",
  // Invoicing
  "issue_invoice",
  "create_invoice",
  "generate_invoice",
  // Lab results
  "approve_lab_result",
  "approve_lab_order",
  // Inventory mutations
  "update_inventory_stock",
  "adjust_inventory_stock",
  "change_inventory_stock",
  "modify_inventory_stock",
  "create_stock_adjustment",
] as const;

export type ForbiddenWriteTool = (typeof FORBIDDEN_WRITE_TOOLS)[number];

const FORBIDDEN_TOOL_SET = new Set<string>(
  FORBIDDEN_WRITE_TOOLS.map((t) => t.toLowerCase()),
);

/**
 * Check if a tool name is forbidden under MCP safety policy.
 */
export function isForbiddenWriteTool(toolName: string): boolean {
  if (!toolName) return false;
  const normalized = toolName.trim().toLowerCase();
  if (FORBIDDEN_TOOL_SET.has(normalized)) return true;

  // Pattern matching for variants
  if (
    normalized.includes("payment") &&
    (normalized.includes("create") || normalized.includes("pay") || normalized.includes("process"))
  ) {
    return true;
  }
  if (
    normalized.includes("invoice") &&
    (normalized.includes("issue") || normalized.includes("create") || normalized.includes("generate"))
  ) {
    return true;
  }
  if (
    normalized.includes("lab") &&
    (normalized.includes("approve") || normalized.includes("approval"))
  ) {
    return true;
  }
  if (
    (normalized.includes("inventory") || normalized.includes("stock")) &&
    (normalized.includes("adjust") ||
      normalized.includes("change") ||
      normalized.includes("update") ||
      normalized.includes("mutate") ||
      normalized.includes("deduct") ||
      normalized.includes("add"))
  ) {
    return true;
  }

  return false;
}

/**
 * Custom error thrown when a forbidden tool invocation is attempted.
 */
export class ForbiddenWriteOperationError extends Error {
  public readonly code = "FORBIDDEN_VIA_MCP";
  public readonly status = 403;
  public readonly statusCode = 403;

  constructor(message = FORBIDDEN_TOOL_ERROR_MESSAGE) {
    super(message);
    this.name = "ForbiddenWriteOperationError";
    Object.setPrototypeOf(this, ForbiddenWriteOperationError.prototype);
  }
}

/**
 * Enforce that the given tool name is not in the forbidden set.
 */
export function assertNotForbiddenWrite(toolName: string): void {
  if (isForbiddenWriteTool(toolName)) {
    throw new ForbiddenWriteOperationError(FORBIDDEN_TOOL_ERROR_MESSAGE);
  }
}

/**
 * Asia/Riyadh timezone helper utilities.
 * Timezone: UTC+03:00 (no daylight saving time).
 */
export const RIYADH_TIMEZONE = "Asia/Riyadh";

/**
 * Parse an ISO date/time string, interpreting timezone as Asia/Riyadh if no offset is present.
 */
export function parseRiyadhDateTime(dateStr: string): Date {
  const trimmed = dateStr.trim();
  const hasTimezone =
    trimmed.endsWith("Z") || /[+-]\d{2}(:\d{2})?$/.test(trimmed);
  const normalized = hasTimezone ? trimmed : `${trimmed}+03:00`;
  const d = new Date(normalized);
  if (isNaN(d.getTime())) {
    throw new Error(
      `Invalid ISO date/time format for Asia/Riyadh: "${dateStr}"`,
    );
  }
  return d;
}

/**
 * Format a Date object as an ISO 8601 string with Asia/Riyadh offset (+03:00).
 */
export function formatRiyadhDateTime(date: Date): string {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: RIYADH_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = formatter.formatToParts(date);
  const getPart = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "00";
  return `${getPart("year")}-${getPart("month")}-${getPart("day")}T${getPart("hour")}:${getPart("minute")}:${getPart("second")}+03:00`;
}

/**
 * Calculate notice period in hours between now and the proposed or current appointment time.
 */
export function calculateNoticePeriodHours(
  targetDate: Date,
  fromDate: Date = new Date(),
): number {
  const diffMs = targetDate.getTime() - fromDate.getTime();
  const hours = diffMs / (1000 * 60 * 60);
  return Math.round(hours * 10) / 10;
}

/**
 * Schema shape definition for request_appointment_reschedule tool input parameters.
 * Conforms to @modelcontextprotocol/sdk tool registration requirement.
 */
export const requestAppointmentRescheduleParamsShape = {
  appointmentId: z
    .string()
    .min(1, "appointmentId is required")
    .describe("Unique ID of the appointment to reschedule (UUID)."),
  proposedStartTime: z
    .string()
    .min(1, "proposedStartTime is required")
    .describe(
      "Proposed new appointment start time in ISO 8601 format (Asia/Riyadh timezone, e.g. '2026-11-25T10:00:00+03:00').",
    ),
  reason: z
    .string()
    .min(1, "reason is required")
    .describe("Clinical or operational reason for requesting the reschedule."),
  idempotencyKey: z
    .string()
    .min(1, "idempotencyKey is required")
    .describe(
      "Unique client-supplied idempotency key to prevent duplicate proposal or execution mutations.",
    ),
  confirmExecution: z
    .boolean()
    .default(false)
    .optional()
    .describe(
      "If false (default, Phase 1): calculates impact and generates a pending proposal requiring confirmation. If true (Phase 2): executes the reschedule using a valid proposal ID.",
    ),
  proposalId: z
    .string()
    .optional()
    .describe(
      "Optional pending proposal ID from Phase 1. Required when confirmExecution is true unless matching idempotencyKey.",
    ),
};

export const requestAppointmentRescheduleSchema = z.object(
  requestAppointmentRescheduleParamsShape,
);

export type RequestAppointmentRescheduleInput = z.infer<
  typeof requestAppointmentRescheduleSchema
>;

/**
 * Reschedule Impact schema details.
 */
export const doctorImpactSchema = z.object({
  id: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  available: z.boolean(),
  conflictDetails: z.string().nullable().optional(),
});

export const locationImpactSchema = z.object({
  id: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  available: z.boolean(),
  conflictDetails: z.string().nullable().optional(),
});

export const rescheduleImpactSchema = z.object({
  currentStartTime: z.string().describe("Current start time in Asia/Riyadh ISO format."),
  currentEndTime: z.string().describe("Current end time in Asia/Riyadh ISO format."),
  proposedStartTime: z.string().describe("Proposed start time in Asia/Riyadh ISO format."),
  proposedEndTime: z.string().describe("Proposed end time in Asia/Riyadh ISO format."),
  durationMinutes: z.number().describe("Duration of the appointment in minutes."),
  timeShiftMinutes: z.number().describe("Difference in minutes between current and proposed start."),
  timeShiftDescription: z.string().describe("Human-readable shift description."),
  doctor: doctorImpactSchema,
  location: locationImpactSchema,
  noticePeriodHours: z.number().describe("Hours from now until proposed start time."),
  isShortNotice: z.boolean().describe("Whether the notice period is less than 24 hours."),
  hasConflict: z.boolean().describe("Whether any scheduling conflict was detected."),
  conflictMessage: z.string().nullable().optional(),
});

export type RescheduleImpact = z.infer<typeof rescheduleImpactSchema>;

/**
 * Reschedule Proposal Record (stored pending confirmation).
 */
export const rescheduleProposalRecordSchema = z.object({
  proposalId: z.string(),
  appointmentId: z.string(),
  practiceId: z.string(),
  currentStartTime: z.string(),
  currentEndTime: z.string(),
  proposedStartTime: z.string(),
  proposedEndTime: z.string(),
  reason: z.string(),
  idempotencyKey: z.string(),
  impact: rescheduleImpactSchema,
  status: z.enum(["pending", "executed", "expired", "cancelled"]),
  createdAt: z.string(),
  expiresAt: z.string(),
  executedAt: z.string().optional(),
  executionResult: z.unknown().optional(),
});

export type RescheduleProposalRecord = z.infer<
  typeof rescheduleProposalRecordSchema
>;

/**
 * Phase 1 response schema (pending confirmation).
 */
export const reschedulePhase1ResponseSchema = z.object({
  phase: z.literal("proposal"),
  status: z.literal("pending_confirmation"),
  proposalId: z.string(),
  appointmentId: z.string(),
  practiceId: z.string(),
  currentStartTime: z.string(),
  proposedStartTime: z.string(),
  impact: rescheduleImpactSchema,
  requiresConfirmation: z.literal(true),
  summary: z.string(),
  expiresAt: z.string(),
  instructions: z.string(),
});

export type ReschedulePhase1Response = z.infer<
  typeof reschedulePhase1ResponseSchema
>;

/**
 * Phase 2 response schema (confirmed execution).
 */
export const reschedulePhase2ResponseSchema = z.object({
  phase: z.literal("execution"),
  status: z.literal("executed"),
  proposalId: z.string(),
  appointmentId: z.string(),
  practiceId: z.string(),
  previousStartTime: z.string(),
  previousEndTime: z.string(),
  newStartTime: z.string(),
  newEndTime: z.string(),
  doctorId: z.string().nullable().optional(),
  roomId: z.string().nullable().optional(),
  locationId: z.string().nullable().optional(),
  appointmentStatus: z.string(),
  confirmationRequired: z.boolean(),
  auditLogged: z.literal(true),
  idempotencyKey: z.string(),
  message: z.string(),
  executedAt: z.string(),
});

export type ReschedulePhase2Response = z.infer<
  typeof reschedulePhase2ResponseSchema
>;

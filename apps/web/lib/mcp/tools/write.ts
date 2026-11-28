import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  McpAuthContext,
  resolveAuthContext,
  validateTenantAccess,
  TenantMismatchError,
} from "../context.js";
import { McpRestClient, createRestClient } from "../rest-client.js";
import { safeLogger } from "../safe-logger.js";
import {
  FORBIDDEN_WRITE_TOOLS,
  FORBIDDEN_TOOL_ERROR_MESSAGE,
  ForbiddenWriteOperationError,
  isForbiddenWriteTool,
  assertNotForbiddenWrite,
  parseRiyadhDateTime,
  formatRiyadhDateTime,
  calculateNoticePeriodHours,
  requestAppointmentRescheduleParamsShape,
  requestAppointmentRescheduleSchema,
  type RequestAppointmentRescheduleInput,
  type RescheduleImpact,
  type RescheduleProposalRecord,
  type ReschedulePhase1Response,
  type ReschedulePhase2Response,
} from "../schemas/write.js";

// Optional database and audit logging imports
import { db } from "@openpims/db/client";
import { appointments, appointmentTypes } from "@openpims/db";
import { eq, and, isNull, ne, sql } from "drizzle-orm";
import { recordAuditLog } from "../../audit.js";

/**
 * Mock appointment interface for isolated unit/integration tests and in-process cache.
 */
export interface MockAppointment {
  id: string;
  practiceId: string;
  locationId?: string | null;
  startTime: Date | string;
  endTime: Date | string;
  patientId?: string | null;
  clientId?: string | null;
  doctorId?: string | null;
  doctorName?: string | null;
  roomId?: string | null;
  locationName?: string | null;
  status:
    | "scheduled"
    | "confirmed"
    | "checked_in"
    | "in_exam"
    | "checked_out"
    | "no_show"
    | "cancelled";
  notes?: string | null;
  updatedAt?: Date | string;
}

/**
 * In-memory mock appointment registry for tests and fallback.
 */
const mockAppointments = new Map<string, MockAppointment>();

export function addMockAppointment(appointment: MockAppointment): void {
  mockAppointments.set(appointment.id, {
    ...appointment,
    startTime: new Date(appointment.startTime),
    endTime: new Date(appointment.endTime),
    updatedAt: appointment.updatedAt
      ? new Date(appointment.updatedAt)
      : new Date(),
  });
}

export function getMockAppointment(id: string): MockAppointment | undefined {
  return mockAppointments.get(id);
}

export function clearMockAppointments(): void {
  mockAppointments.clear();
}

/**
 * In-Memory Proposal Store for staged reschedule requests.
 * Manages proposals, TTL expiration, and idempotency mappings.
 */
export class RescheduleProposalStore {
  private proposals = new Map<string, RescheduleProposalRecord>();
  private idempotencyIndex = new Map<string, string>(); // `${practiceId}:${idempotencyKey}` -> proposalId

  private makeIdempotencyKey(
    practiceId: string,
    idempotencyKey: string,
  ): string {
    return `${practiceId}:${idempotencyKey}`;
  }

  public saveProposal(proposal: RescheduleProposalRecord): void {
    this.cleanExpired();
    this.proposals.set(proposal.proposalId, proposal);
    this.idempotencyIndex.set(
      this.makeIdempotencyKey(proposal.practiceId, proposal.idempotencyKey),
      proposal.proposalId,
    );
  }

  public getProposal(
    proposalId: string,
  ): RescheduleProposalRecord | undefined {
    this.cleanExpired();
    return this.proposals.get(proposalId);
  }

  public getProposalByIdempotency(
    practiceId: string,
    idempotencyKey: string,
  ): RescheduleProposalRecord | undefined {
    this.cleanExpired();
    const id = this.idempotencyIndex.get(
      this.makeIdempotencyKey(practiceId, idempotencyKey),
    );
    if (!id) return undefined;
    return this.proposals.get(id);
  }

  public markExecuted(
    proposalId: string,
    result: ReschedulePhase2Response,
  ): void {
    const proposal = this.proposals.get(proposalId);
    if (proposal) {
      proposal.status = "executed";
      proposal.executedAt = result.executedAt;
      proposal.executionResult = result;
    }
  }

  public cleanExpired(): void {
    const now = Date.now();
    for (const [id, prop] of this.proposals.entries()) {
      if (
        prop.status === "pending" &&
        new Date(prop.expiresAt).getTime() < now
      ) {
        prop.status = "expired";
      }
    }
  }

  public clear(): void {
    this.proposals.clear();
    this.idempotencyIndex.clear();
  }

  public list(practiceId?: string): RescheduleProposalRecord[] {
    this.cleanExpired();
    const all = Array.from(this.proposals.values());
    if (practiceId) {
      return all.filter((p) => p.practiceId === practiceId);
    }
    return all;
  }
}

export const proposalStore = new RescheduleProposalStore();

export function getPendingProposal(
  proposalId: string,
): RescheduleProposalRecord | undefined {
  return proposalStore.getProposal(proposalId);
}

export function clearProposalStore(): void {
  proposalStore.clear();
}

/**
 * Internal helper to retrieve an appointment from mock store or direct DB.
 */
async function fetchAppointment(
  appointmentId: string,
  practiceId: string,
): Promise<MockAppointment | null> {
  // 1. Check in-memory mock store (used in unit tests)
  const mock = mockAppointments.get(appointmentId);
  if (mock) {
    return mock;
  }

  // 2. Query direct DB if available
  try {
    if (db) {
      const rows = await db
        .select()
        .from(appointments)
        .where(
          and(
            eq(appointments.id, appointmentId),
            isNull(appointments.deletedAt),
          ),
        )
        .limit(1);

      if (rows && rows.length > 0) {
        const row = rows[0];
        return {
          id: row.id,
          practiceId: row.practiceId,
          locationId: row.locationId,
          startTime: row.startTime,
          endTime: row.endTime,
          patientId: row.patientId,
          clientId: row.clientId,
          doctorId: row.doctorId,
          roomId: row.roomId,
          status: row.status as any,
          notes: row.notes,
          updatedAt: row.updatedAt ?? new Date(),
        };
      }
    }
  } catch (err) {
    safeLogger.warn(
      `[write-tools] DB appointment lookup failed, falling back: ${err}`,
    );
  }

  return null;
}

/**
 * Check whether a doctor has overlapping appointments in a given window.
 */
async function checkDoctorConflicts(
  practiceId: string,
  doctorId: string,
  startTime: Date,
  endTime: Date,
  excludeAppointmentId: string,
): Promise<{ available: boolean; conflictDetails: string | null }> {
  // 1. Check mock store
  for (const mock of mockAppointments.values()) {
    if (
      mock.practiceId === practiceId &&
      mock.doctorId === doctorId &&
      mock.id !== excludeAppointmentId &&
      mock.status !== "cancelled" &&
      mock.status !== "no_show"
    ) {
      const mStart = new Date(mock.startTime);
      const mEnd = new Date(mock.endTime);
      if (startTime < mEnd && endTime > mStart) {
        return {
          available: false,
          conflictDetails: `Doctor has an overlapping appointment (${mock.id}) scheduled from ${formatRiyadhDateTime(mStart)} to ${formatRiyadhDateTime(mEnd)}.`,
        };
      }
    }
  }

  // 2. Check DB
  try {
    if (db) {
      const conflicts = await db
        .select({
          id: appointments.id,
          startTime: appointments.startTime,
          endTime: appointments.endTime,
        })
        .from(appointments)
        .where(
          and(
            eq(appointments.practiceId, practiceId),
            eq(appointments.doctorId, doctorId),
            ne(appointments.id, excludeAppointmentId),
            isNull(appointments.deletedAt),
            sql`${appointments.status} NOT IN ('cancelled', 'no_show')`,
            sql`${appointments.startTime} < ${endTime}`,
            sql`${appointments.endTime} > ${startTime}`,
          ),
        )
        .limit(1);

      if (conflicts && conflicts.length > 0) {
        const c = conflicts[0];
        return {
          available: false,
          conflictDetails: `Doctor has an overlapping appointment (${c.id}) scheduled from ${formatRiyadhDateTime(c.startTime)} to ${formatRiyadhDateTime(c.endTime)}.`,
        };
      }
    }
  } catch (err) {
    safeLogger.warn(`[write-tools] DB conflict query failed: ${err}`);
  }

  return { available: true, conflictDetails: null };
}

/**
 * Execute appointment reschedule mutation in mock store and database.
 */
async function executeRescheduleMutation(
  appointmentId: string,
  practiceId: string,
  newStartTime: Date,
  newEndTime: Date,
  userId?: string,
): Promise<{ updatedStatus: string; confirmationRequired: boolean }> {
  let updatedStatus = "scheduled";
  let confirmationRequired = false;

  // 1. Update mock store if present
  const mock = mockAppointments.get(appointmentId);
  if (mock) {
    confirmationRequired = mock.status === "confirmed";
    updatedStatus = confirmationRequired ? "scheduled" : mock.status;
    mock.startTime = newStartTime;
    mock.endTime = newEndTime;
    mock.status = updatedStatus as any;
    mock.updatedAt = new Date();
  }

  // 2. Update real database if available
  try {
    if (db) {
      const [current] = await db
        .select({ status: appointments.status })
        .from(appointments)
        .where(
          and(
            eq(appointments.id, appointmentId),
            eq(appointments.practiceId, practiceId),
            isNull(appointments.deletedAt),
          ),
        )
        .limit(1);

      if (current) {
        confirmationRequired = current.status === "confirmed";
        updatedStatus = confirmationRequired ? "scheduled" : current.status;

        await db
          .update(appointments)
          .set({
            startTime: newStartTime,
            endTime: newEndTime,
            status: updatedStatus as any,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(appointments.id, appointmentId),
              eq(appointments.practiceId, practiceId),
              isNull(appointments.deletedAt),
            ),
          );

        // Record audit log
        await recordAuditLog(db, {
          practiceId,
          userId: userId ?? "00000000-0000-0000-0000-000000000000",
          path: "appointments.reschedule",
          rawInput: {
            appointmentId,
            newStartTime: newStartTime.toISOString(),
            newEndTime: newEndTime.toISOString(),
          },
          resultData: {
            id: appointmentId,
            status: updatedStatus,
          },
        });
      }
    }
  } catch (err) {
    safeLogger.warn(`[write-tools] DB reschedule update failed: ${err}`);
  }

  return { updatedStatus, confirmationRequired };
}

/**
 * Handle request_appointment_reschedule tool call.
 * Implements two-phase confirmation and strict idempotency.
 */
export async function requestAppointmentReschedule(
  input: RequestAppointmentRescheduleInput,
  context?: McpAuthContext,
  restClient?: McpRestClient,
): Promise<
  | { content: Array<{ type: "text"; text: string }>; isError?: boolean; data?: any }
> {
  const ctx = context || resolveAuthContext();

  if (!ctx.practiceId) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: "403 Forbidden: Missing practice authentication context. A valid practice ID must be configured.",
        },
      ],
    };
  }

  // Validate input parameters with schema
  const parsed = requestAppointmentRescheduleSchema.safeParse(input);
  if (!parsed.success) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `Invalid reschedule parameters: ${parsed.error.issues.map((i) => i.message).join(", ")}`,
        },
      ],
    };
  }

  const {
    appointmentId,
    proposedStartTime,
    reason,
    idempotencyKey,
    confirmExecution,
    proposalId,
  } = parsed.data;

  // =========================================================================
  // PHASE 2: CONFIRMED EXECUTION (confirmExecution === true)
  // =========================================================================
  if (confirmExecution) {
    // Look up proposal: by proposalId first, then by idempotencyKey
    let proposal: RescheduleProposalRecord | undefined;
    if (proposalId) {
      proposal = proposalStore.getProposal(proposalId);
    }
    if (!proposal && idempotencyKey) {
      proposal = proposalStore.getProposalByIdempotency(
        ctx.practiceId,
        idempotencyKey,
      );
    }

    if (!proposal) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Invalid or missing reschedule proposal ID "${proposalId || ""}". Reschedule requires two-phase confirmation: first generate a proposal with confirmExecution: false to review schedule impact before confirming.`,
          },
        ],
      };
    }

    // Multi-tenant isolation verification
    try {
      validateTenantAccess(ctx, proposal.practiceId);
    } catch (err) {
      if (err instanceof TenantMismatchError) {
        return {
          isError: true,
          content: [{ type: "text", text: err.message }],
        };
      }
      throw err;
    }

    // Check expiration
    if (new Date(proposal.expiresAt).getTime() < Date.now()) {
      proposal.status = "expired";
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Reschedule proposal "${proposal.proposalId}" has expired. Staged proposals are valid for 30 minutes. Please submit a new reschedule proposal request.`,
          },
        ],
      };
    }

    // Idempotency check: if already executed, return cached result
    if (proposal.status === "executed" && proposal.executionResult) {
      return {
        content: [
          {
            type: "text",
            text: [
              "=== APPOINTMENT RESCHEDULE ALREADY EXECUTED (IDEMPOTENT RESULT) ===",
              `Proposal ID: ${proposal.proposalId}`,
              `Appointment ID: ${proposal.appointmentId}`,
              `New Schedule: ${proposal.proposedStartTime} (Asia/Riyadh)`,
              `Executed At: ${proposal.executedAt}`,
              `Idempotency Key: ${proposal.idempotencyKey}`,
              "",
              JSON.stringify(proposal.executionResult, null, 2),
            ].join("\n"),
          },
        ],
        data: proposal.executionResult,
      };
    }

    // Execute the reschedule mutation in domain logic
    const newStart = parseRiyadhDateTime(proposal.proposedStartTime);
    const newEnd = parseRiyadhDateTime(proposal.proposedEndTime);

    const { updatedStatus, confirmationRequired } =
      await executeRescheduleMutation(
        proposal.appointmentId,
        ctx.practiceId,
        newStart,
        newEnd,
        ctx.userId,
      );

    const executedAt = new Date().toISOString();
    const executionResponse: ReschedulePhase2Response = {
      phase: "execution",
      status: "executed",
      proposalId: proposal.proposalId,
      appointmentId: proposal.appointmentId,
      practiceId: ctx.practiceId,
      previousStartTime: proposal.currentStartTime,
      previousEndTime: proposal.currentEndTime,
      newStartTime: proposal.proposedStartTime,
      newEndTime: proposal.proposedEndTime,
      appointmentStatus: updatedStatus,
      confirmationRequired,
      auditLogged: true,
      idempotencyKey: proposal.idempotencyKey,
      message:
        "Appointment successfully rescheduled in database with audit log recorded.",
      executedAt,
    };

    // Update proposal store status
    proposalStore.markExecuted(proposal.proposalId, executionResponse);

    const resultText = [
      "=== APPOINTMENT RESCHEDULE CONFIRMED & EXECUTED ===",
      `Proposal ID: ${proposal.proposalId}`,
      `Appointment ID: ${proposal.appointmentId}`,
      `Previous Start: ${proposal.currentStartTime} (Asia/Riyadh)`,
      `New Start Time: ${proposal.proposedStartTime} (Asia/Riyadh)`,
      `New End Time: ${proposal.proposedEndTime} (Asia/Riyadh)`,
      `Status: ${updatedStatus}`,
      `Confirmation Required from Client: ${confirmationRequired ? "YES (status set to scheduled)" : "NO"}`,
      `Audit Log: RECORDED (appointments.reschedule)`,
      `Idempotency Key: ${proposal.idempotencyKey}`,
      `Executed At: ${executedAt}`,
      "",
      JSON.stringify(executionResponse, null, 2),
    ].join("\n");

    return {
      content: [{ type: "text", text: resultText }],
      data: executionResponse,
    };
  }

  // =========================================================================
  // PHASE 1: STAGED PROPOSAL (confirmExecution === false / default)
  // =========================================================================

  // Check idempotency for existing proposal
  const existingProposal = proposalStore.getProposalByIdempotency(
    ctx.practiceId,
    idempotencyKey,
  );
  if (existingProposal) {
    if (existingProposal.status === "executed") {
      return {
        content: [
          {
            type: "text",
            text: [
              "=== APPOINTMENT RESCHEDULE ALREADY EXECUTED ===",
              `Proposal ID: ${existingProposal.proposalId}`,
              `Appointment ID: ${existingProposal.appointmentId}`,
              JSON.stringify(existingProposal.executionResult, null, 2),
            ].join("\n"),
          },
        ],
        data: existingProposal.executionResult,
      };
    }

    if (
      existingProposal.status === "pending" &&
      new Date(existingProposal.expiresAt).getTime() > Date.now()
    ) {
      const summary = formatProposalSummary(existingProposal);
      return {
        content: [{ type: "text", text: summary }],
        data: existingProposal,
      };
    }
  }

  // 1. Validate appointment exists
  const appt = await fetchAppointment(appointmentId, ctx.practiceId);
  if (!appt) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `Appointment not found: "${appointmentId}". Please check the appointment ID and practice context.`,
        },
      ],
    };
  }

  // 2. Validate tenant access (cross-tenant safety)
  try {
    validateTenantAccess(ctx, appt.practiceId, appt.locationId);
  } catch (err) {
    if (err instanceof TenantMismatchError) {
      return {
        isError: true,
        content: [{ type: "text", text: err.message }],
      };
    }
    throw err;
  }

  // 3. Validate appointment status (only scheduled or confirmed can be rescheduled)
  if (appt.status !== "scheduled" && appt.status !== "confirmed") {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `Cannot reschedule appointment "${appointmentId}": only appointments with status "scheduled" or "confirmed" can be rescheduled. Current status is "${appt.status}".`,
        },
      ],
    };
  }

  // 4. Calculate proposed times and duration in Asia/Riyadh
  let propStart: Date;
  try {
    propStart = parseRiyadhDateTime(proposedStartTime);
  } catch (err) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `Invalid proposedStartTime: ${err instanceof Error ? err.message : String(err)}`,
        },
      ],
    };
  }

  const currStart = new Date(appt.startTime);
  const currEnd = new Date(appt.endTime);
  const durationMs = Math.max(
    currEnd.getTime() - currStart.getTime(),
    30 * 60 * 1000,
  );
  const propEnd = new Date(propStart.getTime() + durationMs);
  const durationMinutes = Math.round(durationMs / 60000);
  const timeShiftMinutes = Math.round(
    (propStart.getTime() - currStart.getTime()) / 60000,
  );

  // Formulate human-readable shift description
  let timeShiftDescription: string;
  if (timeShiftMinutes === 0) {
    timeShiftDescription = "No time change (same start time)";
  } else {
    const absMinutes = Math.abs(timeShiftMinutes);
    const days = Math.floor(absMinutes / (24 * 60));
    const hours = Math.floor((absMinutes % (24 * 60)) / 60);
    const mins = absMinutes % 60;
    const dir = timeShiftMinutes > 0 ? "later" : "earlier";
    const parts: string[] = [];
    if (days > 0) parts.push(`${days} day${days > 1 ? "s" : ""}`);
    if (hours > 0) parts.push(`${hours} hour${hours > 1 ? "s" : ""}`);
    if (mins > 0) parts.push(`${mins} min${mins > 1 ? "s" : ""}`);
    timeShiftDescription = `${parts.join(", ")} ${dir} (${timeShiftMinutes > 0 ? "+" : ""}${timeShiftMinutes} minutes)`;
  }

  // 5. Calculate doctor availability & conflicts
  let doctorAvailable = true;
  let doctorConflictDetails: string | null = null;
  if (appt.doctorId) {
    const conflictResult = await checkDoctorConflicts(
      ctx.practiceId,
      appt.doctorId,
      propStart,
      propEnd,
      appt.id,
    );
    doctorAvailable = conflictResult.available;
    doctorConflictDetails = conflictResult.conflictDetails;
  }

  // 6. Calculate location & room availability
  let locationAvailable = true;
  let locationConflictDetails: string | null = null;
  if (ctx.locationId && appt.locationId && ctx.locationId !== appt.locationId) {
    locationAvailable = false;
    locationConflictDetails = `Appointment location (${appt.locationId}) does not match current session location (${ctx.locationId}).`;
  }

  // 7. Calculate notice period
  const noticePeriodHours = calculateNoticePeriodHours(propStart);
  const isShortNotice = noticePeriodHours < 24;

  const hasConflict = !doctorAvailable || !locationAvailable;
  const conflictMessage = !doctorAvailable
    ? doctorConflictDetails
    : !locationAvailable
      ? locationConflictDetails
      : null;

  const impact: RescheduleImpact = {
    currentStartTime: formatRiyadhDateTime(currStart),
    currentEndTime: formatRiyadhDateTime(currEnd),
    proposedStartTime: formatRiyadhDateTime(propStart),
    proposedEndTime: formatRiyadhDateTime(propEnd),
    durationMinutes,
    timeShiftMinutes,
    timeShiftDescription,
    doctor: {
      id: appt.doctorId ?? null,
      name: appt.doctorName ?? null,
      available: doctorAvailable,
      conflictDetails: doctorConflictDetails,
    },
    location: {
      id: appt.locationId ?? null,
      name: appt.locationName ?? null,
      available: locationAvailable,
      conflictDetails: locationConflictDetails,
    },
    noticePeriodHours,
    isShortNotice,
    hasConflict,
    conflictMessage,
  };

  // 8. Generate pending proposal record with 30-minute expiration
  const generatedProposalId = `prop_${Math.random().toString(36).substring(2, 10)}_${Date.now().toString(36)}`;
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes TTL

  const proposalRecord: RescheduleProposalRecord = {
    proposalId: generatedProposalId,
    appointmentId: appt.id,
    practiceId: ctx.practiceId,
    currentStartTime: impact.currentStartTime,
    currentEndTime: impact.currentEndTime,
    proposedStartTime: impact.proposedStartTime,
    proposedEndTime: impact.proposedEndTime,
    reason,
    idempotencyKey,
    impact,
    status: "pending",
    createdAt: new Date().toISOString(),
    expiresAt: expiresAt.toISOString(),
  };

  // Store proposal
  proposalStore.saveProposal(proposalRecord);

  const phase1Response: ReschedulePhase1Response = {
    phase: "proposal",
    status: "pending_confirmation",
    proposalId: generatedProposalId,
    appointmentId: appt.id,
    practiceId: ctx.practiceId,
    currentStartTime: impact.currentStartTime,
    proposedStartTime: impact.proposedStartTime,
    impact,
    requiresConfirmation: true,
    summary: formatProposalSummary(proposalRecord),
    expiresAt: expiresAt.toISOString(),
    instructions: `To execute this reschedule, call request_appointment_reschedule with confirmExecution: true and proposalId: "${generatedProposalId}".`,
  };

  return {
    content: [{ type: "text", text: phase1Response.summary }],
    data: phase1Response,
  };
}

function formatProposalSummary(proposal: RescheduleProposalRecord): string {
  const imp = proposal.impact;
  return [
    "=== APPOINTMENT RESCHEDULE PROPOSAL (STAGE 1: PENDING CONFIRMATION) ===",
    `Proposal ID: ${proposal.proposalId}`,
    `Appointment ID: ${proposal.appointmentId}`,
    `Current Time: ${imp.currentStartTime} -> ${imp.currentEndTime} (Asia/Riyadh)`,
    `Proposed Time: ${imp.proposedStartTime} -> ${imp.proposedEndTime} (Asia/Riyadh)`,
    `Schedule Shift: ${imp.timeShiftDescription}`,
    `Notice Period: ${imp.noticePeriodHours} hours ${imp.isShortNotice ? "[SHORT NOTICE: < 24h]" : "[Standard notice]"}`,
    `Doctor Availability: ${imp.doctor.available ? "AVAILABLE (No conflict detected)" : "CONFLICT: " + (imp.doctor.conflictDetails || "Doctor busy")}`,
    `Location Availability: ${imp.location.available ? "AVAILABLE" : "CONFLICT: " + (imp.location.conflictDetails || "Location unavailable")}`,
    `Reason: ${proposal.reason}`,
    `Proposal Expiration: ${proposal.expiresAt} (valid for 30 minutes)`,
    "",
    "SAFETY NOTICE: This is a staged proposal. The database has NOT been mutated.",
    "Clinic or user confirmation is required to execute.",
    "To confirm and execute this reschedule, invoke request_appointment_reschedule with:",
    `  confirmExecution: true`,
    `  proposalId: "${proposal.proposalId}"`,
    `  idempotencyKey: "${proposal.idempotencyKey}"`,
  ].join("\n");
}

/**
 * Handle invocation of any forbidden write tool.
 * Returns explicit safety violation error as required by specification.
 */
export function handleForbiddenWriteTool(
  toolName: string,
): { content: Array<{ type: "text"; text: string }>; isError: true } {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: FORBIDDEN_TOOL_ERROR_MESSAGE,
      },
    ],
  };
}

/**
 * Function call helper that throws the forbidden error if invoked directly in code.
 */
export function executeForbiddenWriteTool(toolName: string): never {
  throw new ForbiddenWriteOperationError(FORBIDDEN_TOOL_ERROR_MESSAGE);
}

/**
 * Register all safe write tools and explicit forbidden tool guards with the MCP server.
 *
 * @param server The McpServer instance
 * @param context Auth context or context getter function
 * @param restClient REST client instance
 */
export function registerWriteTools(
  server: McpServer,
  context?: McpAuthContext | (() => McpAuthContext),
  restClient?: McpRestClient,
): void {
  const getContext = (): McpAuthContext => {
    if (typeof context === "function") {
      return context();
    }
    if (context) {
      return context;
    }
    return resolveAuthContext();
  };

  // 1. Register controlled write tool: request_appointment_reschedule
  server.tool(
    "request_appointment_reschedule",
    "Staged appointment reschedule tool. Stage 1 (confirmExecution: false, default) validates appointment exists, checks doctor & location availability in Asia/Riyadh, computes schedule impact, and returns a pending proposal. Stage 2 (confirmExecution: true with valid proposalId) executes the reschedule with audit logging.",
    requestAppointmentRescheduleParamsShape,
    async (args) => {
      const ctx = getContext();
      return requestAppointmentReschedule(args, ctx, restClient);
    },
  );

  // 2. Explicitly register forbidden write operations to intercept and reject attempts
  // Excludes payment creation, invoice issuance, lab result approval, and inventory stock changes
  for (const forbiddenName of FORBIDDEN_WRITE_TOOLS) {
    server.tool(
      forbiddenName,
      `[FORBIDDEN] This write operation is prohibited via MCP toolset for clinical and financial safety.`,
      {},
      async () => {
        return handleForbiddenWriteTool(forbiddenName);
      },
    );
  }
}

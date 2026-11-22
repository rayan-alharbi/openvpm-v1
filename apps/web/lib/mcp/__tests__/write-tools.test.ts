import { describe, it, expect, beforeEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  registerWriteTools,
  requestAppointmentReschedule,
  executeForbiddenWriteTool,
  addMockAppointment,
  clearMockAppointments,
  getMockAppointment,
  clearProposalStore,
  proposalStore,
} from "../tools/write.js";
import {
  FORBIDDEN_WRITE_TOOLS,
  FORBIDDEN_TOOL_ERROR_MESSAGE,
  ForbiddenWriteOperationError,
  isForbiddenWriteTool,
  assertNotForbiddenWrite,
  parseRiyadhDateTime,
  formatRiyadhDateTime,
  calculateNoticePeriodHours,
} from "../schemas/write.js";
import { McpAuthContext, TenantMismatchError } from "../context.js";

const PRIMARY_PRACTICE_ID = "00000000-0000-0000-0000-000000000001";
const SECONDARY_PRACTICE_ID = "00000000-0000-0000-0000-000000000002";
const DOCTOR_ID = "00000000-0000-0000-0000-000000000011";
const APPOINTMENT_ID = "00000000-0000-0000-0000-000000000100";

describe("MCP Write Tools: Controlled Reschedule & Safety Policy", () => {
  const primaryContext: McpAuthContext = {
    practiceId: PRIMARY_PRACTICE_ID,
    apiUrl: "http://localhost:3000/api/v1",
    userId: "00000000-0000-0000-0000-000000000005",
    mode: "direct",
  };

  beforeEach(() => {
    clearMockAppointments();
    clearProposalStore();

    // Set up standard scheduled appointment
    addMockAppointment({
      id: APPOINTMENT_ID,
      practiceId: PRIMARY_PRACTICE_ID,
      startTime: new Date("2026-11-25T07:00:00Z"), // 10:00 Asia/Riyadh
      endTime: new Date("2026-11-25T07:30:00Z"), // 10:30 Asia/Riyadh
      doctorId: DOCTOR_ID,
      doctorName: "Dr. Sarah Al-Otaibi",
      status: "scheduled",
    });
  });

  describe("Forbidden Write Operations Exclusion", () => {
    it("flags forbidden tools in isForbiddenWriteTool", () => {
      expect(isForbiddenWriteTool("create_payment")).toBe(true);
      expect(isForbiddenWriteTool("issue_invoice")).toBe(true);
      expect(isForbiddenWriteTool("approve_lab_result")).toBe(true);
      expect(isForbiddenWriteTool("adjust_inventory_stock")).toBe(true);
      expect(isForbiddenWriteTool("update_inventory_stock")).toBe(true);
      expect(isForbiddenWriteTool("request_appointment_reschedule")).toBe(false);
      expect(isForbiddenWriteTool("search_farms")).toBe(false);
    });

    it("throws ForbiddenWriteOperationError with exact message if executed directly", () => {
      expect(() => executeForbiddenWriteTool("create_payment")).toThrow(
        FORBIDDEN_TOOL_ERROR_MESSAGE,
      );
      expect(() => assertNotForbiddenWrite("issue_invoice")).toThrow(
        "Operation forbidden via MCP toolset",
      );
    });

    it("registers forbidden tool handlers in McpServer that return safety violation error", async () => {
      const server = new McpServer({
        name: "test-server",
        version: "1.0.0",
      });
      registerWriteTools(server, primaryContext);

      // Verify that all forbidden tools return error
      for (const forbidden of [
        "create_payment",
        "issue_invoice",
        "approve_lab_result",
        "adjust_inventory_stock",
      ]) {
        const tool = (server as any)._registeredTools[forbidden];
        expect(tool).toBeDefined();
        const result = await tool.handler({}, {});
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain(
          "Operation forbidden via MCP toolset",
        );
      }
    });
  });

  describe("Asia/Riyadh Time Handling", () => {
    it("parses local ISO time into Riyadh UTC+3", () => {
      const parsed = parseRiyadhDateTime("2026-11-26T14:00:00");
      // 14:00 in UTC+3 is 11:00 UTC
      expect(parsed.toISOString()).toBe("2026-11-26T11:00:00.000Z");
    });

    it("formats Date into Asia/Riyadh ISO string (+03:00)", () => {
      const date = new Date("2026-11-26T11:00:00.000Z");
      const formatted = formatRiyadhDateTime(date);
      expect(formatted).toBe("2026-11-26T14:00:00+03:00");
    });

    it("calculates notice period in hours", () => {
      const now = new Date("2026-11-25T10:00:00Z");
      const target = new Date("2026-11-26T10:00:00Z");
      const hours = calculateNoticePeriodHours(target, now);
      expect(hours).toBe(24);
    });
  });

  describe("Stage 1 (confirmExecution: false): Staged Proposal", () => {
    it("validates appointment exists and returns impact without mutating database", async () => {
      const result = await requestAppointmentReschedule(
        {
          appointmentId: APPOINTMENT_ID,
          proposedStartTime: "2026-11-26T10:00:00+03:00",
          reason: "Client requesting afternoon follow-up",
          idempotencyKey: "idem-001",
          confirmExecution: false,
        },
        primaryContext,
      );

      expect(result.isError).toBeFalsy();
      expect(result.content[0].text).toContain("APPOINTMENT RESCHEDULE PROPOSAL");
      expect(result.content[0].text).toContain("SAFETY NOTICE: This is a staged proposal");
      expect(result.content[0].text).toContain("The database has NOT been mutated");

      // Verify proposal stored in pending state
      const proposal = result.data;
      expect(proposal.proposalId).toBeDefined();
      expect(proposal.status).toBe("pending_confirmation");
      expect(proposal.requiresConfirmation).toBe(true);

      // Verify the appointment in the database was NOT changed
      const original = getMockAppointment(APPOINTMENT_ID);
      expect(new Date(original?.startTime!).toISOString()).toBe(
        new Date("2026-11-25T07:00:00Z").toISOString(),
      );
    });

    it("enforces idempotency on Stage 1 proposal submission", async () => {
      const first = await requestAppointmentReschedule(
        {
          appointmentId: APPOINTMENT_ID,
          proposedStartTime: "2026-11-26T10:00:00+03:00",
          reason: "Client request",
          idempotencyKey: "idem-repeat",
          confirmExecution: false,
        },
        primaryContext,
      );

      const second = await requestAppointmentReschedule(
        {
          appointmentId: APPOINTMENT_ID,
          proposedStartTime: "2026-11-26T10:00:00+03:00",
          reason: "Client request",
          idempotencyKey: "idem-repeat",
          confirmExecution: false,
        },
        primaryContext,
      );

      expect(first.data.proposalId).toBe(second.data.proposalId);
    });

    it("detects doctor conflict when rescheduling into an occupied slot", async () => {
      // Add a conflicting appointment for the same doctor at proposed time
      addMockAppointment({
        id: "00000000-0000-0000-0000-000000000999",
        practiceId: PRIMARY_PRACTICE_ID,
        startTime: new Date("2026-11-26T07:00:00Z"), // 10:00 Riyadh
        endTime: new Date("2026-11-26T07:30:00Z"), // 10:30 Riyadh
        doctorId: DOCTOR_ID,
        status: "scheduled",
      });

      const result = await requestAppointmentReschedule(
        {
          appointmentId: APPOINTMENT_ID,
          proposedStartTime: "2026-11-26T10:00:00+03:00",
          reason: "Reschedule to conflicting slot",
          idempotencyKey: "idem-conflict",
          confirmExecution: false,
        },
        primaryContext,
      );

      expect(result.data.impact.doctor.available).toBe(false);
      expect(result.data.impact.doctor.conflictDetails).toContain("overlapping appointment");
      expect(result.content[0].text).toContain("CONFLICT");
    });

    it("rejects rescheduling an appointment that does not exist", async () => {
      const result = await requestAppointmentReschedule(
        {
          appointmentId: "00000000-0000-0000-0000-999999999999",
          proposedStartTime: "2026-11-26T10:00:00+03:00",
          reason: "Non-existent",
          idempotencyKey: "idem-notfound",
          confirmExecution: false,
        },
        primaryContext,
      );

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("Appointment not found");
    });

    it("rejects rescheduling cancelled or checked_out appointments", async () => {
      addMockAppointment({
        id: "00000000-0000-0000-0000-000000000101",
        practiceId: PRIMARY_PRACTICE_ID,
        startTime: new Date("2026-11-25T07:00:00Z"),
        endTime: new Date("2026-11-25T07:30:00Z"),
        status: "cancelled",
      });

      const result = await requestAppointmentReschedule(
        {
          appointmentId: "00000000-0000-0000-0000-000000000101",
          proposedStartTime: "2026-11-26T10:00:00+03:00",
          reason: "Trying to reschedule cancelled",
          idempotencyKey: "idem-cancelled",
          confirmExecution: false,
        },
        primaryContext,
      );

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("only appointments with status \"scheduled\" or \"confirmed\" can be rescheduled");
    });

    it("enforces cross-tenant isolation and blocks cross-practice reschedule", async () => {
      // Appointment belongs to secondary practice
      addMockAppointment({
        id: "00000000-0000-0000-0000-000000000200",
        practiceId: SECONDARY_PRACTICE_ID,
        startTime: new Date("2026-11-25T07:00:00Z"),
        endTime: new Date("2026-11-25T07:30:00Z"),
        status: "scheduled",
      });

      const result = await requestAppointmentReschedule(
        {
          appointmentId: "00000000-0000-0000-0000-000000000200",
          proposedStartTime: "2026-11-26T10:00:00+03:00",
          reason: "Cross tenant attack attempt",
          idempotencyKey: "idem-cross-tenant",
          confirmExecution: false,
        },
        primaryContext,
      );

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("403 Forbidden: Tenant mismatch");
    });
  });

  describe("Stage 2 (confirmExecution: true): Execution & Idempotency", () => {
    it("requires a valid proposal ID and rejects un-staged executions", async () => {
      const result = await requestAppointmentReschedule(
        {
          appointmentId: APPOINTMENT_ID,
          proposedStartTime: "2026-11-26T10:00:00+03:00",
          reason: "Direct execution without proposal",
          idempotencyKey: "idem-unconfirmed",
          confirmExecution: true,
          proposalId: "prop_non_existent",
        },
        primaryContext,
      );

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("Invalid or missing reschedule proposal ID");
    });

    it("successfully confirms and executes reschedule with audit logging", async () => {
      // 1. Stage proposal
      const stage1 = await requestAppointmentReschedule(
        {
          appointmentId: APPOINTMENT_ID,
          proposedStartTime: "2026-11-26T10:00:00+03:00",
          reason: "Doctor requested later slot",
          idempotencyKey: "idem-two-phase",
          confirmExecution: false,
        },
        primaryContext,
      );

      const proposalId = stage1.data.proposalId;
      expect(proposalId).toBeDefined();

      // 2. Confirm execution
      const stage2 = await requestAppointmentReschedule(
        {
          appointmentId: APPOINTMENT_ID,
          proposedStartTime: "2026-11-26T10:00:00+03:00",
          reason: "Doctor requested later slot",
          idempotencyKey: "idem-two-phase",
          confirmExecution: true,
          proposalId,
        },
        primaryContext,
      );

      expect(stage2.isError).toBeFalsy();
      expect(stage2.content[0].text).toContain("APPOINTMENT RESCHEDULE CONFIRMED & EXECUTED");
      expect(stage2.data.status).toBe("executed");
      expect(stage2.data.auditLogged).toBe(true);

      // Verify the appointment in the database was mutated
      const updated = getMockAppointment(APPOINTMENT_ID);
      expect(formatRiyadhDateTime(new Date(updated!.startTime))).toBe("2026-11-26T10:00:00+03:00");
    });

    it("enforces idempotency on Phase 2 confirmed execution", async () => {
      // 1. Stage proposal
      const stage1 = await requestAppointmentReschedule(
        {
          appointmentId: APPOINTMENT_ID,
          proposedStartTime: "2026-11-27T11:00:00+03:00",
          reason: "Client follow up",
          idempotencyKey: "idem-exec-repeat",
          confirmExecution: false,
        },
        primaryContext,
      );
      const proposalId = stage1.data.proposalId;

      // 2. First execution
      const exec1 = await requestAppointmentReschedule(
        {
          appointmentId: APPOINTMENT_ID,
          proposedStartTime: "2026-11-27T11:00:00+03:00",
          reason: "Client follow up",
          idempotencyKey: "idem-exec-repeat",
          confirmExecution: true,
          proposalId,
        },
        primaryContext,
      );
      expect(exec1.data.status).toBe("executed");

      // 3. Second execution (must be idempotent)
      const exec2 = await requestAppointmentReschedule(
        {
          appointmentId: APPOINTMENT_ID,
          proposedStartTime: "2026-11-27T11:00:00+03:00",
          reason: "Client follow up",
          idempotencyKey: "idem-exec-repeat",
          confirmExecution: true,
          proposalId,
        },
        primaryContext,
      );

      expect(exec2.content[0].text).toContain("ALREADY EXECUTED (IDEMPOTENT RESULT)");
      expect(exec2.data.executedAt).toBe(exec1.data.executedAt);
    });

    it("rejects execution if the proposal has expired", async () => {
      // 1. Stage proposal
      const stage1 = await requestAppointmentReschedule(
        {
          appointmentId: APPOINTMENT_ID,
          proposedStartTime: "2026-11-28T09:00:00+03:00",
          reason: "Expired test",
          idempotencyKey: "idem-expired",
          confirmExecution: false,
        },
        primaryContext,
      );
      const proposalId = stage1.data.proposalId;

      // Manually backdate expiration to simulate timeout
      const prop = proposalStore.getProposal(proposalId);
      prop!.expiresAt = new Date(Date.now() - 1000).toISOString();

      // 2. Try to confirm execution
      const stage2 = await requestAppointmentReschedule(
        {
          appointmentId: APPOINTMENT_ID,
          proposedStartTime: "2026-11-28T09:00:00+03:00",
          reason: "Expired test",
          idempotencyKey: "idem-expired",
          confirmExecution: true,
          proposalId,
        },
        primaryContext,
      );

      expect(stage2.isError).toBe(true);
      expect(stage2.content[0].text).toContain("has expired");
    });
  });
});

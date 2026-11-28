import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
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
import {
  handleForbiddenWriteTool,
  executeForbiddenWriteTool,
  requestAppointmentReschedule,
  registerWriteTools,
  proposalStore,
  clearProposalStore,
  addMockAppointment,
  getMockAppointment,
  clearMockAppointments,
} from "../tools/write.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpAuthContext, TenantMismatchError } from "../context.js";

const PRACTICE_PRIMARY = "11111111-1111-1111-1111-111111111111";
const PRACTICE_SECONDARY = "22222222-2222-2222-2222-222222222222";
const LOCATION_RIYADH = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const LOCATION_JEDDAH = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

describe("MCP Write Safety: Default Rejection of Forbidden Operations", () => {
  it("defines all forbidden write operations in FORBIDDEN_WRITE_TOOLS", () => {
    expect(FORBIDDEN_WRITE_TOOLS).toContain("create_payment");
    expect(FORBIDDEN_WRITE_TOOLS).toContain("issue_invoice");
    expect(FORBIDDEN_WRITE_TOOLS).toContain("approve_lab_result");
    expect(FORBIDDEN_WRITE_TOOLS).toContain("adjust_inventory_stock");
    expect(FORBIDDEN_WRITE_TOOLS).toContain("update_inventory_stock");
  });

  it("identifies forbidden write tools via isForbiddenWriteTool", () => {
    for (const tool of FORBIDDEN_WRITE_TOOLS) {
      expect(isForbiddenWriteTool(tool)).toBe(true);
    }
    expect(isForbiddenWriteTool("search_farms")).toBe(false);
    expect(isForbiddenWriteTool("request_appointment_reschedule")).toBe(false);
  });

  it("assertNotForbiddenWrite throws ForbiddenWriteOperationError for forbidden tools", () => {
    for (const tool of FORBIDDEN_WRITE_TOOLS) {
      expect(() => assertNotForbiddenWrite(tool)).toThrow(
        ForbiddenWriteOperationError,
      );
      expect(() => assertNotForbiddenWrite(tool)).toThrow(
        FORBIDDEN_TOOL_ERROR_MESSAGE,
      );
    }
    expect(() =>
      assertNotForbiddenWrite("request_appointment_reschedule"),
    ).not.toThrow();
  });

  it("handleForbiddenWriteTool returns structured error with exact required safety violation message", () => {
    for (const tool of FORBIDDEN_WRITE_TOOLS) {
      const res = handleForbiddenWriteTool(tool);
      expect(res.isError).toBe(true);
      expect(res.content).toHaveLength(1);
      expect(res.content[0].type).toBe("text");
      expect(res.content[0].text).toBe("Operation forbidden via MCP toolset");
    }
  });

  it("executeForbiddenWriteTool throws ForbiddenWriteOperationError directly", () => {
    expect(() => executeForbiddenWriteTool("create_payment")).toThrow(
      ForbiddenWriteOperationError,
    );
    expect(() => executeForbiddenWriteTool("issue_invoice")).toThrow(
      "Operation forbidden via MCP toolset",
    );
  });

  it("intercepts forbidden tool calls over MCP JSON-RPC protocol", async () => {
    const server = new McpServer({ name: "test-safety", version: "1.0.0" });
    const ctx: McpAuthContext = {
      practiceId: PRACTICE_PRIMARY,
      apiUrl: "http://localhost:3000/api/v1",
    };
    registerWriteTools(server, ctx);

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const client = new Client(
      { name: "test-client", version: "1.0.0" },
      { capabilities: {} },
    );

    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    for (const tool of ["create_payment", "issue_invoice", "approve_lab_result", "adjust_inventory_stock"]) {
      const res: any = await client.callTool({ name: tool, arguments: {} });
      expect(res.isError).toBe(true);
      const textContent = res.content[0] as any;
      expect(textContent.text).toBe("Operation forbidden via MCP toolset");
    }

    await client.close();
    await clientTransport.close();
    await serverTransport.close();
  });
});

describe("MCP Staged Reschedule: Two-Phase Confirmation & Idempotency", () => {
  const context: McpAuthContext = {
    practiceId: PRACTICE_PRIMARY,
    locationId: LOCATION_RIYADH,
    apiKey: "ovpm_key_write_test",
    apiUrl: "http://localhost:3000/api/v1",
    mode: "direct",
  };

  const APPT_ID = "appt-stage-001";
  const DOCTOR_ID = "doc-faisal-101";

  beforeEach(() => {
    // Fixtures use fixed late-November 2026 slots; pin "now" before them so
    // notice-period math stays meaningful no matter when the suite runs.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-20T09:00:00+03:00"));
    clearMockAppointments();
    clearProposalStore();

    // Register active appointment for testing
    addMockAppointment({
      id: APPT_ID,
      practiceId: PRACTICE_PRIMARY,
      locationId: LOCATION_RIYADH,
      startTime: new Date("2026-11-26T10:00:00+03:00"),
      endTime: new Date("2026-11-26T10:30:00+03:00"),
      doctorId: DOCTOR_ID,
      doctorName: "Dr. Faisal Al-Otaibi",
      locationName: "Riyadh Equine Clinic",
      status: "scheduled",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    clearMockAppointments();
    clearProposalStore();
  });

  describe("Phase 1: Staged Reschedule Proposal (confirmExecution: false)", () => {
    it("validates appointment existence and rejects unknown appointments", async () => {
      const res = await requestAppointmentReschedule(
        {
          appointmentId: "appt-nonexistent-999",
          proposedStartTime: "2026-11-27T10:00:00+03:00",
          reason: "Client request",
          idempotencyKey: "idem-missing-test",
        },
        context,
      );
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toContain("Appointment not found");
    });

    it("rejects reschedule when proposed time has invalid format", async () => {
      const res = await requestAppointmentReschedule(
        {
          appointmentId: APPT_ID,
          proposedStartTime: "invalid-date-string",
          reason: "Invalid time test",
          idempotencyKey: "idem-invalid-test",
        },
        context,
      );
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toContain("Invalid proposedStartTime");
    });

    it("computes schedule impact and creates proposal record without mutating DB", async () => {
      const proposedStart = "2026-11-27T14:00:00+03:00";
      const idempotencyKey = "idem-phase1-001";

      const res = await requestAppointmentReschedule(
        {
          appointmentId: APPT_ID,
          proposedStartTime: proposedStart,
          reason: "Breeder requested afternoon slot for camel inspection",
          idempotencyKey,
          confirmExecution: false,
        },
        context,
      );

      expect(res.data).toBeDefined();
      expect(res.data.phase).toBe("proposal");
      expect(res.data.status).toBe("pending_confirmation");
      expect(res.data.requiresConfirmation).toBe(true);
      expect(res.data.proposalId).toMatch(/^prop_/);

      const impact = res.data.impact;
      expect(impact.durationMinutes).toBe(30);
      expect(impact.doctor.available).toBe(true);
      expect(impact.location.available).toBe(true);
      expect(impact.noticePeriodHours).toBeGreaterThan(0);

      // CRITICAL SAFETY CHECK: Original appointment MUST NOT be mutated!
      const original = getMockAppointment(APPT_ID);
      expect(original).toBeDefined();
      expect(new Date(original?.startTime!).toISOString()).toBe(
        new Date("2026-11-26T10:00:00+03:00").toISOString(),
      );
      expect(original?.status).toBe("scheduled");

      // Verify proposal saved in store
      const savedProposal = proposalStore.getProposal(res.data.proposalId);
      expect(savedProposal).toBeDefined();
      expect(savedProposal?.status).toBe("pending");
      expect(savedProposal?.idempotencyKey).toBe(idempotencyKey);
    });

    it("detects doctor conflict when proposed window overlaps with another appointment", async () => {
      // Add conflicting appointment for the same doctor
      addMockAppointment({
        id: "appt-conflict-999",
        practiceId: PRACTICE_PRIMARY,
        locationId: LOCATION_RIYADH,
        startTime: new Date("2026-11-27T14:00:00+03:00"),
        endTime: new Date("2026-11-27T14:45:00+03:00"),
        doctorId: DOCTOR_ID,
        doctorName: "Dr. Faisal Al-Otaibi",
        status: "confirmed",
      });

      const res = await requestAppointmentReschedule(
        {
          appointmentId: APPT_ID,
          proposedStartTime: "2026-11-27T14:15:00+03:00",
          reason: "Conflict check test",
          idempotencyKey: "idem-conflict-test",
        },
        context,
      );

      const impact = res.data.impact;
      expect(impact.doctor.available).toBe(false);
      expect(impact.hasConflict).toBe(true);
      expect(impact.doctor.conflictDetails).toContain("overlapping appointment");
    });

    it("flags short notice warning when proposed time is less than 24 hours away", async () => {
      // Create proposed time 4 hours from now
      const shortNoticeDate = new Date(Date.now() + 4 * 60 * 60 * 1000);

      const res = await requestAppointmentReschedule(
        {
          appointmentId: APPT_ID,
          proposedStartTime: shortNoticeDate.toISOString(),
          reason: "Emergency same-day reschedule",
          idempotencyKey: "idem-short-notice",
        },
        context,
      );

      expect(res.data.impact.isShortNotice).toBe(true);
      expect(res.data.impact.noticePeriodHours).toBeLessThan(24);
    });

    it("enforces Phase 1 idempotency: same idempotency key returns existing proposal", async () => {
      const idempotencyKey = "idem-replay-001";

      const firstCall = await requestAppointmentReschedule(
        {
          appointmentId: APPT_ID,
          proposedStartTime: "2026-11-28T09:00:00+03:00",
          reason: "First call",
          idempotencyKey,
        },
        context,
      );

      const secondCall = await requestAppointmentReschedule(
        {
          appointmentId: APPT_ID,
          proposedStartTime: "2026-11-28T09:00:00+03:00",
          reason: "Duplicate call with same idempotency key",
          idempotencyKey,
        },
        context,
      );

      expect(firstCall.data.proposalId).toBe(secondCall.data.proposalId);
      expect(proposalStore.list(PRACTICE_PRIMARY)).toHaveLength(1);
    });
  });

  describe("Phase 2: Confirmed Execution (confirmExecution: true)", () => {
    it("fails when confirmExecution is true without a proposalId", async () => {
      const res = await requestAppointmentReschedule(
        {
          appointmentId: APPT_ID,
          proposedStartTime: "2026-11-27T10:00:00+03:00",
          reason: "Missing proposal confirmation",
          idempotencyKey: "idem-missing-prop",
          confirmExecution: true,
        },
        context,
      );
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toContain(
        "Invalid or missing reschedule proposal ID",
      );
    });

    it("fails when proposalId does not exist or has expired", async () => {
      const res = await requestAppointmentReschedule(
        {
          appointmentId: APPT_ID,
          proposedStartTime: "2026-11-27T10:00:00+03:00",
          reason: "Invalid proposal confirmation",
          idempotencyKey: "idem-fake-prop",
          confirmExecution: true,
          proposalId: "prop_nonexistent_123",
        },
        context,
      );
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toContain(
        "Invalid or missing reschedule proposal ID",
      );
    });

    it("executes reschedule atomically when proposal is confirmed with valid proposalId", async () => {
      const proposedStart = "2026-11-27T15:00:00+03:00";
      const idempotencyKey = "idem-two-phase-full";

      // Stage 1: Create proposal
      const stage1 = await requestAppointmentReschedule(
        {
          appointmentId: APPT_ID,
          proposedStartTime: proposedStart,
          reason: "Client confirmed change",
          idempotencyKey,
          confirmExecution: false,
        },
        context,
      );

      const proposalId = stage1.data.proposalId;
      expect(proposalId).toBeDefined();

      // Stage 2: Confirm execution
      const stage2 = await requestAppointmentReschedule(
        {
          appointmentId: APPT_ID,
          proposedStartTime: proposedStart,
          reason: "Client confirmed change",
          idempotencyKey,
          confirmExecution: true,
          proposalId,
        },
        context,
      );

      expect(stage2.data.phase).toBe("execution");
      expect(stage2.data.status).toBe("executed");
      expect(stage2.data.proposalId).toBe(proposalId);
      expect(stage2.data.auditLogged).toBe(true);

      // Verify that appointment was actually updated
      const updated = getMockAppointment(APPT_ID);
      expect(updated).toBeDefined();
      expect(new Date(updated?.startTime!).toISOString()).toBe(
        new Date(proposedStart).toISOString(),
      );

      // Verify proposal marked executed
      const proposalRecord = proposalStore.getProposal(proposalId);
      expect(proposalRecord?.status).toBe("executed");
    });

    it("enforces Phase 2 idempotency: repeated execution returns cached result", async () => {
      const proposedStart = "2026-11-27T16:00:00+03:00";
      const idempotencyKey = "idem-phase2-repeat";

      const stage1 = await requestAppointmentReschedule(
        {
          appointmentId: APPT_ID,
          proposedStartTime: proposedStart,
          reason: "Idempotency phase 2 test",
          idempotencyKey,
        },
        context,
      );

      const proposalId = stage1.data.proposalId;

      // First execution
      const exec1 = await requestAppointmentReschedule(
        {
          appointmentId: APPT_ID,
          proposedStartTime: proposedStart,
          reason: "Idempotency phase 2 test",
          idempotencyKey,
          confirmExecution: true,
          proposalId,
        },
        context,
      );

      // Duplicate execution attempt with same proposalId
      const exec2 = await requestAppointmentReschedule(
        {
          appointmentId: APPT_ID,
          proposedStartTime: proposedStart,
          reason: "Idempotency phase 2 duplicate",
          idempotencyKey,
          confirmExecution: true,
          proposalId,
        },
        context,
      );

      expect(exec1.data.proposalId).toBe(exec2.data.proposalId);
      expect(exec2.data.status).toBe("executed");
    });
  });

  describe("Cross-Tenant Security During Reschedule", () => {
    it("strictly prevents secondary practice from proposing reschedule on primary practice appointment", async () => {
      const secondaryContext: McpAuthContext = {
        practiceId: PRACTICE_SECONDARY,
        apiUrl: "http://localhost:3000/api/v1",
      };

      const res = await requestAppointmentReschedule(
        {
          appointmentId: APPT_ID, // belongs to PRACTICE_PRIMARY
          proposedStartTime: "2026-11-27T11:00:00+03:00",
          reason: "Unauthorized tenant attack",
          idempotencyKey: "idem-tenant-hack",
        },
        secondaryContext,
      );
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toContain("403 Forbidden: Tenant mismatch");
    });

    it("strictly prevents branch mismatch when context location does not match appointment branch", async () => {
      const jeddahLocationContext: McpAuthContext = {
        practiceId: PRACTICE_PRIMARY,
        locationId: LOCATION_JEDDAH, // Active session at Jeddah branch, but appointment is at Riyadh branch
        apiUrl: "http://localhost:3000/api/v1",
      };

      const res = await requestAppointmentReschedule(
        {
          appointmentId: APPT_ID,
          proposedStartTime: "2026-11-27T10:00:00+03:00",
          reason: "Branch mismatch test",
          idempotencyKey: "idem-loc-mismatch",
        },
        jeddahLocationContext,
      );

      expect(res.isError).toBe(true);
      expect(res.content[0].text).toContain("403 Forbidden: Location mismatch");
    });
  });
});

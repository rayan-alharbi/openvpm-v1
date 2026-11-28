import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createOpenVpmMcpServer } from "../server.js";
import { type McpAuthContext } from "../context.js";
import { OpenVpmRestClient } from "../rest-client.js";
import { addMockAppointment, clearMockAppointments } from "../tools/write.js";

const TEST_PRACTICE_ID = "11111111-1111-1111-1111-111111111111";
const TEST_LOCATION_ID = "22222222-2222-2222-2222-222222222222";

describe("OpenVPM MCP Server Smoke & JSON-RPC Handshake", () => {
  let client: Client;
  let clientTransport: InMemoryTransport;
  let serverTransport: InMemoryTransport;
  let mockFetch: ReturnType<typeof vi.fn>;

  const authContext: McpAuthContext = {
    practiceId: TEST_PRACTICE_ID,
    locationId: TEST_LOCATION_ID,
    apiKey: "test_smoke_api_key_123",
    apiUrl: "http://openvpm.local/api/v1",
    mode: "direct",
  };

  beforeEach(async () => {
    clearMockAppointments();

    mockFetch = vi.fn().mockImplementation(async (url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes("/holdings")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          json: async () => ({
            data: [
              {
                id: "farm-smoke-1",
                name: "Diriyah Equine Center",
                holdingNumber: "MEWA-HOLD-2026-01",
                region: "Riyadh",
                city: "Diriyah",
                notes: "Top breed Arabians. Safe herd.",
                herdsCount: 2,
                totalHeads: 45,
              },
            ],
            pagination: { total: 1, limit: 10, page: 1, totalPages: 1, hasMore: false },
          }),
        };
      }
      if (urlStr.includes("/inventory/availability")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          json: async () => ({
            data: [
              {
                id: "item-smoke-1",
                sku: "MED-001",
                name: "Ivermectin 1% Injectable",
                availableQuantity: 3,
                reorderPoint: 10,
                saleUnit: "vial",
                costPrice: 45.0,
                batches: [],
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        json: async () => ({ data: [] }),
      };
    });

    const restClient = new OpenVpmRestClient({
      context: authContext,
      fetchFn: mockFetch as any,
    });

    const server = createOpenVpmMcpServer({
      authContext,
      restClient,
    });

    [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    client = new Client(
      {
        name: "test-mcp-client",
        version: "1.0.0",
      },
      {
        capabilities: {},
      },
    );

    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);
  });

  afterEach(async () => {
    clearMockAppointments();
    try {
      await client.close();
    } catch {}
    try {
      await clientTransport.close();
    } catch {}
    try {
      await serverTransport.close();
    } catch {}
  });

  it("completes JSON-RPC initialize handshake successfully", () => {
    const serverVersion = client.getServerVersion();
    expect(serverVersion).toBeDefined();
    expect(serverVersion?.name).toBe("openvpm-mcp-server");
    expect(serverVersion?.version).toBe("0.1.0");

    const capabilities = client.getServerCapabilities();
    expect(capabilities).toBeDefined();
    expect(capabilities?.tools).toBeDefined();
  });

  it("lists all registered MCP tools (tools/list)", async () => {
    const response = await client.listTools();
    expect(response).toBeDefined();
    expect(Array.isArray(response.tools)).toBe(true);

    const toolNames = response.tools.map((t) => t.name);

    // Verify 5 read tools
    expect(toolNames).toContain("search_farms");
    expect(toolNames).toContain("get_herd_summary");
    expect(toolNames).toContain("list_today_appointments");
    expect(toolNames).toContain("list_stock_alerts");
    expect(toolNames).toContain("get_invoice_status");

    // Verify write tool
    expect(toolNames).toContain("request_appointment_reschedule");

    // Verify forbidden write tools are registered to intercept and reject
    expect(toolNames).toContain("create_payment");
    expect(toolNames).toContain("issue_invoice");
    expect(toolNames).toContain("approve_lab_result");
    expect(toolNames).toContain("adjust_inventory_stock");

    // Verify schema descriptions exist
    const searchTool = response.tools.find((t) => t.name === "search_farms");
    expect(searchTool?.description).toContain("holdings");
    expect(searchTool?.inputSchema).toBeDefined();
  });

  it("executes read tool search_farms via JSON-RPC tools/call", async () => {
    const result = await client.callTool({
      name: "search_farms",
      arguments: {
        limit: 5,
        search: "Diriyah",
      },
    });

    expect(result).toBeDefined();
    const res = result as any;
    expect(res.content).toBeDefined();
    expect(res.content.length).toBeGreaterThan(0);

    const textContent = res.content[0];
    expect(textContent.type).toBe("text");
    const parsed = JSON.parse((textContent as any).text);
    expect(parsed.data).toBeDefined();
    expect(parsed.data[0].name).toBe("Diriyah Equine Center");
    expect(parsed.pagination.total).toBe(1);
  });

  it("executes read tool list_stock_alerts via JSON-RPC tools/call", async () => {
    const result = await client.callTool({
      name: "list_stock_alerts",
      arguments: {
        expiringWithinDays: 30,
      },
    });

    expect(result).toBeDefined();
    const textContent = (result as any).content[0];
    const parsed = JSON.parse((textContent as any).text);
    expect(parsed.currency).toBe("SAR");
    expect(parsed.lowStockAlerts.length).toBeGreaterThan(0);
    expect(parsed.lowStockAlerts[0].sku).toBe("MED-001");
  });

  it("executes write tool request_appointment_reschedule Phase 1 via JSON-RPC", async () => {
    const apptId = "appt-smoke-1";
    addMockAppointment({
      id: apptId,
      practiceId: TEST_PRACTICE_ID,
      locationId: TEST_LOCATION_ID,
      startTime: new Date("2026-11-25T09:00:00+03:00"),
      endTime: new Date("2026-11-25T09:30:00+03:00"),
      doctorId: "doc-smoke-1",
      status: "scheduled",
    });

    const result = await client.callTool({
      name: "request_appointment_reschedule",
      arguments: {
        appointmentId: apptId,
        proposedStartTime: "2026-11-26T14:00:00+03:00",
        reason: "Owner requested afternoon slot",
        idempotencyKey: "idem-smoke-1",
        confirmExecution: false,
      },
    });

    expect(result).toBeDefined();
    const textContent = (result as any).content[0] as any;
    expect(textContent.text).toContain("APPOINTMENT RESCHEDULE PROPOSAL");
    expect(textContent.text).toContain("Proposal ID: prop_");
    expect(textContent.text).toContain("SAFETY NOTICE: This is a staged proposal");
  });

  it("rejects forbidden tool via JSON-RPC tools/call with explicit safety violation message", async () => {
    const result = await client.callTool({
      name: "create_payment",
      arguments: {},
    });

    expect(result).toBeDefined();
    expect(result.isError).toBe(true);
    const textContent = (result as any).content[0] as any;
    expect(textContent.text).toBe("Operation forbidden via MCP toolset");
  });
});

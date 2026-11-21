import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const PRACTICE_ID = "00000000-0000-4000-8000-000000000001";
  const BRANCH_ID = "00000000-0000-4000-8000-000000000002";

  let authResult: any = {
    ok: true,
    ctx: {
      practiceId: PRACTICE_ID,
      apiKeyId: "key-1",
      scopes: ["reports:read"],
    },
  };

  const selectResults: unknown[][] = [];
  const select = vi.fn(() => {
    const result = selectResults.shift() ?? [];
    const builder: any = {
      from: vi.fn(() => builder),
      where: vi.fn(() => builder),
      orderBy: vi.fn(() => builder),
      limit: vi.fn(() => builder),
      offset: vi.fn(async () => result),
      then: (resolve: (rows: unknown[]) => unknown, reject?: (error: unknown) => unknown) =>
        Promise.resolve(result).then(resolve, reject),
    };
    return builder;
  });

  const db = {
    select,
  };

  const generateFinancialReportMock = vi.fn(async () => ({
    date: "2026-11-20",
    financialSummary: {
      totalCollectedPaymentsSar: 15420.5,
      totalNetInvoicedSar: 21500.0,
      totalTaxSar: 3225.0,
      outstandingBalanceSar: 6079.5,
      invoiceCount: 14,
    },
  }));

  const getInventoryValuationReportMock = vi.fn(async () => ({
    totalValuationSar: 84320.0,
    totalItems: 112,
    totalBatches: 240,
    lowStockItems: 8,
    expiredBatches: 2,
  }));

  const generateFieldVisitsReportMock = vi.fn(async () => ({
    summary: {
      totalVisits: 18,
      completedVisits: 15,
      cancelledVisits: 1,
      scheduledVisits: 2,
      totalHeadsCovered: 1450,
      averageHeadsPerVisit: 96.67,
    },
  }));

  return {
    PRACTICE_ID,
    BRANCH_ID,
    selectResults,
    select,
    db,
    generateFinancialReportMock,
    getInventoryValuationReportMock,
    generateFieldVisitsReportMock,
    getAuthResult: () => authResult,
    setAuthResult: (r: any) => {
      authResult = r;
    },
  };
});

vi.mock("@openpims/db/client", () => ({
  db: mocks.db,
}));

vi.mock("@/lib/tenant-db", () => ({
  withTenant: vi.fn(async (_db, _practiceId, cb) => cb(mocks.db)),
}));

vi.mock("@/lib/compat/shared/active-practice", () => ({
  assertActivePractice: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@/lib/billing/saudi-financial-reports", () => ({
  generateFinancialReport: mocks.generateFinancialReportMock,
}));

vi.mock("@/lib/reports/inventory-reports", () => ({
  getInventoryValuationReport: mocks.getInventoryValuationReportMock,
}));

vi.mock("@/lib/reports/field-visits-reports", () => ({
  generateFieldVisitsReport: mocks.generateFieldVisitsReportMock,
}));

vi.mock("@/lib/inventory", () => ({
  getCurrentRiyadhDateString: vi.fn(() => "2026-11-20"),
}));

vi.mock("@/lib/api-auth", async () => {
  const actual = await vi.importActual<any>("@/lib/api-auth");
  return {
    ...actual,
    authenticateApiKey: vi.fn(async (_req, scope) => {
      const res = mocks.getAuthResult();
      if (!res.ok) return res;
      if (!res.ctx.scopes.includes("*") && !res.ctx.scopes.includes(scope)) {
        return {
          ok: false,
          response: new Response(
            JSON.stringify({ error: { message: `Missing scope ${scope}` } }),
            { status: 403, headers: { "Content-Type": "application/json" } },
          ),
        };
      }
      return res;
    }),
  };
});

import { GET } from "./route";
import { ApiReportResponseSchema } from "@/lib/compat/openvpm/schema";

describe("GET /api/v1/reports", () => {
  afterEach(() => {
    mocks.selectResults.length = 0;
    mocks.setAuthResult({
      ok: true,
      ctx: {
        practiceId: mocks.PRACTICE_ID,
        apiKeyId: "key-1",
        scopes: ["reports:read"],
      },
    });
    vi.clearAllMocks();
  });

  it("returns 401 when API key is missing", async () => {
    mocks.setAuthResult({
      ok: false,
      response: new Response(
        JSON.stringify({ error: { message: "Unauthorized" } }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      ),
    });

    const req = new Request("http://localhost/api/v1/reports");
    const res = await GET(req);
    expect(res.status).toBe(401);
  });

  it("returns 403 when reports:read scope is missing", async () => {
    mocks.setAuthResult({
      ok: true,
      ctx: {
        practiceId: mocks.PRACTICE_ID,
        apiKeyId: "key-1",
        scopes: ["herds:read"],
      },
    });

    const req = new Request("http://localhost/api/v1/reports");
    const res = await GET(req);
    expect(res.status).toBe(403);
  });

  it("returns 400 for invalid report type parameter", async () => {
    const req = new Request("http://localhost/api/v1/reports?type=unsupported-type");
    const res = await GET(req);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error.message).toContain("Invalid report type");
  });

  it("returns 400 when from date is after to date", async () => {
    const req = new Request("http://localhost/api/v1/reports?from=2026-12-01&to=2026-11-01");
    const res = await GET(req);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error.message).toContain("'from' date must be before or equal to 'to' date");
  });

  it("returns 400 when branch_id is not a valid UUID", async () => {
    const req = new Request("http://localhost/api/v1/reports?branch_id=not-a-uuid");
    const res = await GET(req);
    expect(res.status).toBe(400);
  });

  it("successfully generates financial report conforming to ApiReportResponseSchema", async () => {
    const req = new Request(
      "http://localhost/api/v1/reports?type=financial&from=2026-11-01&to=2026-11-20",
    );
    const res = await GET(req);
    expect(res.status).toBe(200);

    const json = await res.json();
    expect(json.data).toBeDefined();

    const parseResult = ApiReportResponseSchema.safeParse(json.data);
    expect(parseResult.success).toBe(true);

    expect(json.data.date_range.start_date).toBe("2026-11-01");
    expect(json.data.date_range.end_date).toBe("2026-11-20");
    expect(json.data.financial_summary.total_revenue).toBe(15420.5);
    expect(json.data.financial_summary.invoice_count).toBe(14);
    expect(mocks.generateFinancialReportMock).toHaveBeenCalledTimes(1);
  });

  it("successfully generates inventory report", async () => {
    const req = new Request("http://localhost/api/v1/reports?type=inventory");
    const res = await GET(req);
    expect(res.status).toBe(200);

    const json = await res.json();
    expect(json.data.inventory_valuation.total_valuation).toBe(84320.0);
    expect(json.data.inventory_valuation.total_items_count).toBe(112);
    expect(mocks.getInventoryValuationReportMock).toHaveBeenCalledTimes(1);
  });

  it("successfully generates field-visits report", async () => {
    const req = new Request("http://localhost/api/v1/reports?type=field-visits");
    const res = await GET(req);
    expect(res.status).toBe(200);

    const json = await res.json();
    expect(json.data.field_visits_aggregates.total_visits).toBe(18);
    expect(json.data.field_visits_aggregates.total_heads_covered).toBe(1450);
    expect(mocks.generateFieldVisitsReportMock).toHaveBeenCalledTimes(1);
  });

  it("strictly isolates branches: returns zeroed metrics when branch belongs to another practice", async () => {
    // Branch lookup returns not found in practice
    mocks.selectResults.push([]);
    mocks.selectResults.push([]);

    const req = new Request(`http://localhost/api/v1/reports?branch_id=${mocks.BRANCH_ID}`);
    const res = await GET(req);
    expect(res.status).toBe(200);

    const json = await res.json();
    expect(json.data.financial_summary.total_revenue).toBe(0);
    expect(json.data.inventory_valuation.total_valuation).toBe(0);
    expect(json.data.field_visits_aggregates.total_visits).toBe(0);
  });
});

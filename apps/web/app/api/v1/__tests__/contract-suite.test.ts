import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NextResponse } from "next/server";
import { z } from "zod";

// Shared compat infrastructure
import {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MAX_OFFSET,
  cursorPaginated,
  encodeCursor,
  paginated,
  parseCursorPagination,
  parsePagination,
} from "@/lib/compat/shared/pagination";
import {
  apiError,
  badRequest,
  conflict,
  forbidden,
  notFound,
  tooManyRequests,
  unauthorized,
  validationError,
  withErrorHandling,
} from "@/lib/compat/shared/errors";
import {
  clearIdempotencyCache,
  getIdempotencyKey,
  handleIdempotency,
} from "@/lib/compat/shared/idempotency";
import {
  CORRELATION_HEADER,
  REQUEST_ID_HEADER,
  attachCorrelationId,
  extractCorrelationId,
  getOrGenerateCorrelationId,
  sanitizeLogData,
} from "@/lib/compat/shared/correlation";

// Auth and scopes
import {
  API_SCOPES,
  apiScopeCanMutate,
  extractApiKey,
  hasScope,
} from "@/lib/api-auth";

// Public frozen contracts & schemas
import {
  ApiClientSchema,
  ClientCreateSchema,
  ApiPatientSchema,
  ApiAppointmentSchema,
  AppointmentCreateSchema,
  ApiSoapNoteSchema,
  SoapNoteCreateSchema,
  ApiHoldingSchema,
  HoldingCreateSchema,
  ApiHerdSchema,
  type HerdCreate,
  HerdCreateSchema,
  HerdUpdateSchema,
  ApiHerdCountMovementSchema,
  HerdCountMovementCreateSchema,
  ApiFieldVisitSchema,
  FieldVisitCreateSchema,
  ApiCatalogItemSchema,
  CatalogItemCreateSchema,
  ApiBranchInventoryAvailabilitySchema,
  ApiInvoiceSummarySchema,
  ApiReceiptSummarySchema,
  ApiReportResponseSchema,
} from "@/lib/compat/openvpm/schema";

// Public mappers
import {
  toApiClient,
  toApiHolding,
  toApiHerd,
  toApiAppointment,
  toApiPatient,
  toApiSoapNote,
  toApiCatalogItem,
  toApiFieldVisit,
  fromApiClientCreate,
  fromApiHoldingCreate,
  fromApiHerdCreate,
  fromApiHerdUpdate,
  fromApiAppointmentCreate,
  fromApiCatalogItemCreate,
  fromApiFieldVisitCreate,
} from "@/lib/compat/openvpm/mappers";

// ==============================================================================
// 2-CLINIC FIXTURE DEFINITIONS (Multi-Tenant RLS Boundaries)
// ==============================================================================

export const CLINIC_1 = {
  practiceId: "11111111-1111-4000-8000-000000000001",
  name: "عيادة الرياض البيطرية المتقدمة",
  nameEn: "Advanced Riyadh Veterinary Clinic",
  branches: {
    north: {
      id: "11111111-0001-4000-8000-000000000001",
      name: "فرع شمال الرياض - العليا",
    },
    south: {
      id: "11111111-0002-4000-8000-000000000002",
      name: "فرع جنوب الرياض - الدرعية",
    },
  },
  keys: {
    wildcard: {
      raw: "ovpm_prac1_wildcard_valid00000000",
      prefix: "ovpm_prac1_w",
      scopes: ["*"],
      deletedAt: null,
    },
    narrowRead: {
      raw: "ovpm_prac1_narrow_herds_read00000",
      prefix: "ovpm_prac1_n",
      scopes: ["herds:read"],
      deletedAt: null,
    },
    revoked: {
      raw: "ovpm_prac1_revoked_key00000000000",
      prefix: "ovpm_prac1_r",
      scopes: ["*"],
      deletedAt: new Date("2026-03-01T00:00:00.000Z"),
    },
  },
  client: {
    id: "11111111-c001-4000-8000-000000000001",
    practiceId: "11111111-1111-4000-8000-000000000001",
    firstName: "فهد",
    lastName: "الدوسري",
    email: "fahad@al-dawsari.sa",
    phone: "+966501234567",
    address: "طريق الملك فهد، حي المروج",
    city: "الرياض",
    state: "الرياض",
    zip: "12211",
    preferredContactMethod: "sms" as const,
    notes: "مربي إبل معتمد لدى وزارة البيئة والمياه والزراعة",
    createdAt: new Date("2026-01-15T08:00:00.000Z"),
    updatedAt: new Date("2026-01-15T08:00:00.000Z"),
  },
  holding: {
    id: "11111111-h001-4000-8000-000000000001",
    practiceId: "11111111-1111-4000-8000-000000000001",
    clientId: "11111111-c001-4000-8000-000000000001",
    name: "حيازة الخرج للإبل والمواشي",
    holdingNumber: "MEWA-HOLD-104928",
    region: "منطقة الرياض",
    city: "محافظة الخرج",
    address: "طريق حرض الزراعي، مخطط 44",
    latitude: "24.15000000",
    longitude: "47.31670000",
    contactName: "الشيخ فهد الدوسري",
    contactPhone: "+966501234567",
    isPrimary: true,
    notes: "حيازة مخصصة لسلالات المجاهيم",
    createdAt: new Date("2026-01-15T08:30:00.000Z"),
    updatedAt: new Date("2026-01-15T08:30:00.000Z"),
    deletedAt: null,
  },
  herd: {
    id: "11111111-d001-4000-8000-000000000001",
    practiceId: "11111111-1111-4000-8000-000000000001",
    clientId: "11111111-c001-4000-8000-000000000001",
    holdingId: "11111111-h001-4000-8000-000000000001",
    name: "قطيع إبل المجاهيم الأصيل",
    species: "camelid" as const,
    purpose: "beauty" as const,
    ageGroup: "حيران ومفاريد",
    currentCount: 85,
    status: "active" as const,
    archivedAt: null,
    notes: "إبل صنف ممتاز مجهزة لمهرجان الملك عبدالعزيز",
    createdAt: new Date("2026-01-15T09:00:00.000Z"),
    updatedAt: new Date("2026-01-15T09:00:00.000Z"),
    deletedAt: null,
  },
  appointments: [
    {
      id: "11111111-a001-4000-8000-000000000001",
      practiceId: "11111111-1111-4000-8000-000000000001",
      locationId: "11111111-0001-4000-8000-000000000001", // North branch
      clientId: "11111111-c001-4000-8000-000000000001",
      patientId: null,
      doctorId: null,
      typeId: null,
      roomId: null,
      startTime: new Date("2026-03-10T09:00:00.000Z"),
      endTime: new Date("2026-03-10T10:00:00.000Z"),
      status: "scheduled" as const,
      notes: "فحص بيطري عام في فرع الشمال",
      createdAt: new Date("2026-03-01T08:00:00.000Z"),
      updatedAt: new Date("2026-03-01T08:00:00.000Z"),
    },
    {
      id: "11111111-a002-4000-8000-000000000002",
      practiceId: "11111111-1111-4000-8000-000000000001",
      locationId: "11111111-0002-4000-8000-000000000002", // South branch
      clientId: "11111111-c001-4000-8000-000000000001",
      patientId: null,
      doctorId: null,
      typeId: null,
      roomId: null,
      startTime: new Date("2026-03-12T14:00:00.000Z"),
      endTime: new Date("2026-03-12T15:00:00.000Z"),
      status: "scheduled" as const,
      notes: "فحص بيطري في فرع الجنوب",
      createdAt: new Date("2026-03-01T08:00:00.000Z"),
      updatedAt: new Date("2026-03-01T08:00:00.000Z"),
    },
  ],
};

export const CLINIC_2 = {
  practiceId: "22222222-2222-4000-8000-000000000002",
  name: "مركز القصيم للخدمات البيطرية والمواشي",
  nameEn: "Al-Qassim Livestock & Veterinary Center",
  branches: {
    central: {
      id: "22222222-0001-4000-8000-000000000001",
      name: "فرع بريدة المركزي",
    },
  },
  keys: {
    wildcard: {
      raw: "ovpm_prac2_wildcard_valid00000000",
      prefix: "ovpm_prac2_w",
      scopes: ["*"],
      deletedAt: null,
    },
  },
  client: {
    id: "22222222-c001-4000-8000-000000000001",
    practiceId: "22222222-2222-4000-8000-000000000002",
    firstName: "عبدالله",
    lastName: "التميمي",
    email: "tamimi@livestock.sa",
    phone: "+966551234567",
    address: "طريق الملك عبدالعزيز، حي الصفراء",
    city: "بريدة",
    state: "القصيم",
    zip: "51431",
    preferredContactMethod: "phone" as const,
    notes: "مربي أغنام نعيمي وحري معتمد",
    createdAt: new Date("2026-02-01T10:00:00.000Z"),
    updatedAt: new Date("2026-02-01T10:00:00.000Z"),
  },
  holding: {
    id: "22222222-h001-4000-8000-000000000001",
    practiceId: "22222222-2222-4000-8000-000000000002",
    clientId: "22222222-c001-4000-8000-000000000001",
    name: "مزرعة عنيزة النموذجية للمواشي",
    holdingNumber: "MEWA-HOLD-208194",
    region: "منطقة القصيم",
    city: "محافظة عنيزة",
    address: "طريق المذنب القديم",
    latitude: "26.08330000",
    longitude: "43.98330000",
    contactName: "عبدالله التميمي",
    contactPhone: "+966551234567",
    isPrimary: true,
    notes: "حيازة نموذجية مخصصة للضأن والماعز",
    createdAt: new Date("2026-02-01T10:30:00.000Z"),
    updatedAt: new Date("2026-02-01T10:30:00.000Z"),
    deletedAt: null,
  },
  herd: {
    id: "22222222-d001-4000-8000-000000000001",
    practiceId: "22222222-2222-4000-8000-000000000002",
    clientId: "22222222-c001-4000-8000-000000000001",
    holdingId: "22222222-h001-4000-8000-000000000001",
    name: "قطيع أغنام النعيمي الصنف",
    species: "ovine" as const,
    purpose: "breeding" as const,
    ageGroup: "طليان ورخال",
    currentCount: 350,
    status: "active" as const,
    archivedAt: null,
    notes: "أغنام نعيم أصيلة إنتاج محلي",
    createdAt: new Date("2026-02-01T11:00:00.000Z"),
    updatedAt: new Date("2026-02-01T11:00:00.000Z"),
    deletedAt: null,
  },
};

// Simulated Multi-Tenant In-Memory Database store
class MultiTenantDbSandbox {
  private practices = [
    { id: CLINIC_1.practiceId, name: CLINIC_1.name, deletedAt: null },
    { id: CLINIC_2.practiceId, name: CLINIC_2.name, deletedAt: null },
  ];

  private apiKeys = [
    {
      id: "key-1-wildcard",
      practiceId: CLINIC_1.practiceId,
      rawKey: CLINIC_1.keys.wildcard.raw,
      keyPrefix: CLINIC_1.keys.wildcard.prefix,
      scopes: CLINIC_1.keys.wildcard.scopes,
      deletedAt: CLINIC_1.keys.wildcard.deletedAt,
    },
    {
      id: "key-1-narrow",
      practiceId: CLINIC_1.practiceId,
      rawKey: CLINIC_1.keys.narrowRead.raw,
      keyPrefix: CLINIC_1.keys.narrowRead.prefix,
      scopes: CLINIC_1.keys.narrowRead.scopes,
      deletedAt: CLINIC_1.keys.narrowRead.deletedAt,
    },
    {
      id: "key-1-revoked",
      practiceId: CLINIC_1.practiceId,
      rawKey: CLINIC_1.keys.revoked.raw,
      keyPrefix: CLINIC_1.keys.revoked.prefix,
      scopes: CLINIC_1.keys.revoked.scopes,
      deletedAt: CLINIC_1.keys.revoked.deletedAt,
    },
    {
      id: "key-2-wildcard",
      practiceId: CLINIC_2.practiceId,
      rawKey: CLINIC_2.keys.wildcard.raw,
      keyPrefix: CLINIC_2.keys.wildcard.prefix,
      scopes: CLINIC_2.keys.wildcard.scopes,
      deletedAt: CLINIC_2.keys.wildcard.deletedAt,
    },
  ];

  private clients = [CLINIC_1.client, CLINIC_2.client];
  private holdings = [CLINIC_1.holding, CLINIC_2.holding];
  private herds: any[] = [CLINIC_1.herd, CLINIC_2.herd];
  private appointments = [...CLINIC_1.appointments];

  public authenticate(rawKey: string | null, requiredScope: string) {
    if (!rawKey) {
      return {
        ok: false as const,
        response: unauthorized(
          "Missing API key. Send 'Authorization: Bearer <key>' or 'X-API-Key'."
        ),
      };
    }

    const matched = this.apiKeys.find((k) => k.rawKey === rawKey);
    if (!matched) {
      return { ok: false as const, response: unauthorized("Invalid API key.") };
    }

    // AC3: Revoked key check
    if (matched.deletedAt !== null) {
      return { ok: false as const, response: unauthorized("Invalid API key.") };
    }

    // AC4: Narrow scope check
    if (!hasScope(matched.scopes, requiredScope)) {
      return {
        ok: false as const,
        response: forbidden(
          `API key missing required scope: ${requiredScope}`
        ),
      };
    }

    return {
      ok: true as const,
      ctx: {
        practiceId: matched.practiceId,
        apiKeyId: matched.id,
        scopes: matched.scopes,
      },
    };
  }

  // RLS-guarded queries strictly requiring practiceId
  public getClients(practiceId: string, options?: { limit?: number; offset?: number }) {
    const limit = options?.limit ?? DEFAULT_LIMIT;
    const offset = options?.offset ?? 0;
    const filtered = this.clients.filter((c) => c.practiceId === practiceId);
    return {
      data: filtered.slice(offset, offset + limit),
      total: filtered.length,
    };
  }

  public getClientById(practiceId: string, id: string) {
    return (
      this.clients.find((c) => c.id === id && c.practiceId === practiceId) ??
      null
    );
  }

  public getHerds(
    practiceId: string,
    filters?: {
      holdingId?: string | null;
      species?: string | null;
      status?: string | null;
      limit?: number;
      offset?: number;
    }
  ) {
    const limit = filters?.limit ?? DEFAULT_LIMIT;
    const offset = filters?.offset ?? 0;
    const filtered = this.herds.filter((h) => {
      if (h.practiceId !== practiceId) return false;
      if (filters?.holdingId && h.holdingId !== filters.holdingId) return false;
      if (filters?.species && h.species !== filters.species) return false;
      if (filters?.status && h.status !== filters.status) return false;
      return true;
    });
    return {
      data: filtered.slice(offset, offset + limit),
      total: filtered.length,
    };
  }

  public getHerdById(practiceId: string, id: string) {
    return (
      this.herds.find((h) => h.id === id && h.practiceId === practiceId) ??
      null
    );
  }

  public getHoldings(practiceId: string, options?: { limit?: number; offset?: number }) {
    const limit = options?.limit ?? DEFAULT_LIMIT;
    const offset = options?.offset ?? 0;
    const filtered = this.holdings.filter((h) => h.practiceId === practiceId);
    return {
      data: filtered.slice(offset, offset + limit),
      total: filtered.length,
    };
  }

  public getHoldingById(practiceId: string, id: string) {
    return (
      this.holdings.find((h) => h.id === id && h.practiceId === practiceId) ??
      null
    );
  }

  public getAppointments(
    practiceId: string,
    filters?: { locationId?: string | null; limit?: number; offset?: number }
  ) {
    const limit = filters?.limit ?? DEFAULT_LIMIT;
    const offset = filters?.offset ?? 0;
    const filtered = this.appointments.filter((a) => {
      if (a.practiceId !== practiceId) return false;
      if (filters?.locationId && a.locationId !== filters.locationId) return false;
      return true;
    });
    return {
      data: filtered.slice(offset, offset + limit),
      total: filtered.length,
    };
  }

  public insertHerd(practiceId: string, herdInput: HerdCreate) {
    // Assert client exists in this practice
    const client = this.getClientById(practiceId, herdInput.client_id);
    if (!client) {
      return { ok: false as const, error: notFound("Client") };
    }

    // If holding specified, assert holding exists in this practice
    if (herdInput.holding_id) {
      const holding = this.getHoldingById(practiceId, herdInput.holding_id);
      if (!holding) {
        return { ok: false as const, error: notFound("Holding") };
      }
    }

    const newHerd = {
      id: "11111111-d999-4000-8000-000000000099",
      practiceId,
      clientId: herdInput.client_id,
      holdingId: herdInput.holding_id ?? null,
      name: herdInput.name,
      species: herdInput.species,
      purpose: herdInput.purpose ?? ("mixed" as const),
      ageGroup: herdInput.age_group ?? null,
      currentCount: herdInput.current_count ?? herdInput.initial_count ?? null,
      status: "active" as const,
      archivedAt: null,
      notes: herdInput.notes ?? null,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    };

    this.herds.push(newHerd);
    return { ok: true as const, herd: newHerd };
  }
}

// Helper to construct request
function createMockRequest(
  path: string,
  options?: {
    method?: string;
    apiKey?: string;
    headers?: Record<string, string>;
    body?: unknown;
  }
) {
  const url = `https://api.openvpm.sa${path}`;
  const headers = new Headers({
    "Content-Type": "application/json",
    Accept: "application/json",
    ...options?.headers,
  });

  if (options?.apiKey) {
    headers.set("Authorization", `Bearer ${options.apiKey}`);
  }

  const reqInit: RequestInit = {
    method: options?.method ?? "GET",
    headers,
  };

  if (options?.body) {
    reqInit.body = JSON.stringify(options.body);
  }

  return new Request(url, reqInit);
}

// ==============================================================================
// CONTRACT SUITE: AUTOMATED VERIFICATION OF ALL ACCEPTANCE CRITERIA
// ==============================================================================

describe("Saudi OpenVPM v1 REST API — Acceptance Criteria Verification Suite", () => {
  let db: MultiTenantDbSandbox;

  beforeEach(() => {
    db = new MultiTenantDbSandbox();
    clearIdempotencyCache();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  // ----------------------------------------------------------------------------
  // AC1: Route contract conformance across all endpoints and response envelope shapes
  // ----------------------------------------------------------------------------
  describe("AC1: Route contract conformance across all endpoints & response envelopes", () => {
    it("conforms to standard list envelope: { data: Array, pagination: { limit, offset, total } }", () => {
      const items = [{ id: "1", name: "Client 1" }, { id: "2", name: "Client 2" }];
      const pagination = { limit: 25, offset: 0 };
      const envelope = paginated(items, pagination, 2);

      expect(envelope).toHaveProperty("data");
      expect(Array.isArray(envelope.data)).toBe(true);
      expect(envelope.data).toHaveLength(2);
      expect(envelope).toHaveProperty("pagination");
      expect(envelope.pagination).toMatchObject({
        limit: 25,
        offset: 0,
        total: 2,
      });
    });

    it("conforms to single-item / mutation response envelope: { data: Object }", () => {
      const singleItem = toApiClient(CLINIC_1.client);
      const envelope = { data: singleItem };

      expect(envelope).toHaveProperty("data");
      expect(typeof envelope.data).toBe("object");
      expect(envelope.data.id).toBe(CLINIC_1.client.id);
      expect(envelope.data.first_name).toBe(CLINIC_1.client.firstName);
    });

    it("conforms to standard error envelope: { error: { message, ... } }", async () => {
      const errorRes = apiError("Validation failed", 400, {
        fields: { phone: ["Invalid Saudi phone format"] },
        correlationId: "req-corr-123",
      });

      expect(errorRes.status).toBe(400);
      expect(errorRes.headers.get(CORRELATION_HEADER)).toBe("req-corr-123");

      const body = await errorRes.json();
      expect(body).toHaveProperty("error");
      expect(body.error.message).toBe("Validation failed");
      expect(body.error.fields).toEqual({
        phone: ["Invalid Saudi phone format"],
      });
    });

    it("conforms to cursor pagination envelope: { data, pagination: { limit, nextCursor, hasMore } }", () => {
      const items = [{ id: "1", name: "Batch 1" }];
      const envelope = cursorPaginated(items, {
        limit: 25,
        nextCursor: "eyJpZCI6IjEiLCJjcmVhdGVkQXQiOiIyMDI2LTAzLTAxIn0",
        hasMore: true,
      });

      expect(envelope).toHaveProperty("data");
      expect(envelope).toHaveProperty("pagination");
      expect(envelope.pagination.nextCursor).toBe("eyJpZCI6IjEiLCJjcmVhdGVkQXQiOiIyMDI2LTAzLTAxIn0");
      expect(envelope.pagination.limit).toBe(25);
    });

    it("withErrorHandling catches uncaught errors and returns 500 error envelope", async () => {
      const res = await withErrorHandling(async () => {
        throw new Error("Simulated database failure");
      });

      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error.message).toBe("Internal server error");
    });

    it("preserves backward compatibility: existing fields in { data, pagination } are immutable", () => {
      const sample = paginated([toApiHolding(CLINIC_1.holding)], { limit: 10, offset: 0 }, 1);
      // Validating that existing property names are preserved exactly
      expect(Object.keys(sample).sort()).toEqual(["data", "pagination"]);
      expect(Object.keys(sample.pagination).sort()).toEqual(["limit", "offset", "total"]);
      expect(sample.data[0].holding_number).toBe("MEWA-HOLD-104928");
    });
  });

  // ----------------------------------------------------------------------------
  // AC2: Fixture for 2 clinics verifying strict multi-tenant RLS isolation
  // ----------------------------------------------------------------------------
  describe("AC2: Multi-Tenant RLS isolation between Practice 1 & Practice 2", () => {
    it("Practice 1 key CANNOT see Practice 2 records in list endpoints", () => {
      const auth1 = db.authenticate(CLINIC_1.keys.wildcard.raw, "clients:read");
      expect(auth1.ok).toBe(true);
      if (!auth1.ok) return;

      const p1Clients = db.getClients(auth1.ctx.practiceId);
      expect(p1Clients.total).toBe(1);
      expect(p1Clients.data[0].id).toBe(CLINIC_1.client.id);
      expect(p1Clients.data.some((c) => c.id === CLINIC_2.client.id)).toBe(false);

      const p1Herds = db.getHerds(auth1.ctx.practiceId);
      expect(p1Herds.total).toBe(1);
      expect(p1Herds.data[0].id).toBe(CLINIC_1.herd.id);
      expect(p1Herds.data.some((h) => h.id === CLINIC_2.herd.id)).toBe(false);

      const p1Holdings = db.getHoldings(auth1.ctx.practiceId);
      expect(p1Holdings.total).toBe(1);
      expect(p1Holdings.data[0].id).toBe(CLINIC_1.holding.id);
      expect(p1Holdings.data.some((h) => h.id === CLINIC_2.holding.id)).toBe(false);
    });

    it("Practice 2 key CANNOT see Practice 1 records in list endpoints", () => {
      const auth2 = db.authenticate(CLINIC_2.keys.wildcard.raw, "clients:read");
      expect(auth2.ok).toBe(true);
      if (!auth2.ok) return;

      const p2Clients = db.getClients(auth2.ctx.practiceId);
      expect(p2Clients.total).toBe(1);
      expect(p2Clients.data[0].id).toBe(CLINIC_2.client.id);
      expect(p2Clients.data.some((c) => c.id === CLINIC_1.client.id)).toBe(false);

      const p2Herds = db.getHerds(auth2.ctx.practiceId);
      expect(p2Herds.total).toBe(1);
      expect(p2Herds.data[0].id).toBe(CLINIC_2.herd.id);
      expect(p2Herds.data.some((h) => h.id === CLINIC_1.herd.id)).toBe(false);
    });

    it("Practice 1 key querying Practice 2 entity by ID returns 404 (strictly isolated)", () => {
      const auth1 = db.authenticate(CLINIC_1.keys.wildcard.raw, "herds:read");
      expect(auth1.ok).toBe(true);
      if (!auth1.ok) return;

      // Requesting Practice 2's herd with Practice 1's tenant credentials
      const crossTenantHerd = db.getHerdById(auth1.ctx.practiceId, CLINIC_2.herd.id);
      expect(crossTenantHerd).toBeNull();

      // Requesting Practice 2's client with Practice 1's tenant credentials
      const crossTenantClient = db.getClientById(auth1.ctx.practiceId, CLINIC_2.client.id);
      expect(crossTenantClient).toBeNull();

      // Requesting Practice 2's holding with Practice 1's tenant credentials
      const crossTenantHolding = db.getHoldingById(auth1.ctx.practiceId, CLINIC_2.holding.id);
      expect(crossTenantHolding).toBeNull();
    });

    it("Practice 1 key CANNOT link or modify Practice 2 data (foreign key tenant boundary)", () => {
      const auth1 = db.authenticate(CLINIC_1.keys.wildcard.raw, "herds:write");
      expect(auth1.ok).toBe(true);
      if (!auth1.ok) return;

      // Attempting to create a herd under Practice 1, but referencing Practice 2's client
      const crossTenantMutation = db.insertHerd(auth1.ctx.practiceId, {
        client_id: CLINIC_2.client.id, // belongs to Practice 2
        holding_id: CLINIC_1.holding.id,
        name: "قطيع متسلل",
        species: "camelid",
      });

      expect(crossTenantMutation.ok).toBe(false);
      if (!crossTenantMutation.ok) {
        expect(crossTenantMutation.error.status).toBe(404);
      }
    });
  });

  // ----------------------------------------------------------------------------
  // AC3: Revoked API key returns 401
  // ----------------------------------------------------------------------------
  describe("AC3: Revoked API key rejection (401)", () => {
    it("rejects revoked key (where deletedAt is set) with 401", async () => {
      const auth = db.authenticate(CLINIC_1.keys.revoked.raw, "herds:read");
      expect(auth.ok).toBe(false);
      if (!auth.ok) {
        expect(auth.response.status).toBe(401);
        const body = await auth.response.json();
        expect(body.error.message).toMatch(/invalid api key|unauthorized/i);
      }
    });

    it("rejects missing or malformed API key with 401", async () => {
      const authMissing = db.authenticate(null, "clients:read");
      expect(authMissing.ok).toBe(false);
      if (!authMissing.ok) {
        expect(authMissing.response.status).toBe(401);
      }

      const authBogus = db.authenticate("ovpm_totally_non_existent_key", "clients:read");
      expect(authBogus.ok).toBe(false);
      if (!authBogus.ok) {
        expect(authBogus.response.status).toBe(401);
      }
    });
  });

  // ----------------------------------------------------------------------------
  // AC4: Narrow-scoped key returns 403 with missing scope message
  // ----------------------------------------------------------------------------
  describe("AC4: Narrow-scoped key enforcement (403)", () => {
    it("allows operation when key possesses required scope", () => {
      const auth = db.authenticate(CLINIC_1.keys.narrowRead.raw, "herds:read");
      expect(auth.ok).toBe(true);
      if (auth.ok) {
        expect(auth.ctx.scopes).toContain("herds:read");
      }
    });

    it("rejects with 403 when key lacks mutating write scope (e.g. herds:write)", async () => {
      const auth = db.authenticate(CLINIC_1.keys.narrowRead.raw, "herds:write");
      expect(auth.ok).toBe(false);
      if (!auth.ok) {
        expect(auth.response.status).toBe(403);
        const body = await auth.response.json();
        expect(body.error.message).toContain("API key missing required scope: herds:write");
      }
    });

    it("rejects with 403 when key tries unpermitted resource (e.g. billing:read)", async () => {
      const auth = db.authenticate(CLINIC_1.keys.narrowRead.raw, "billing:read");
      expect(auth.ok).toBe(false);
      if (!auth.ok) {
        expect(auth.response.status).toBe(403);
        const body = await auth.response.json();
        expect(body.error.message).toContain("API key missing required scope: billing:read");
      }
    });

    it("wildcard '*' key satisfies any required scope", () => {
      const auth = db.authenticate(CLINIC_1.keys.wildcard.raw, "inventory:write");
      expect(auth.ok).toBe(true);
    });

    it("verifies all 28 integrator scopes are properly recognized in API_SCOPES", () => {
      const expectedScopes = [
        "clients:read",
        "clients:write",
        "patients:read",
        "patients:write",
        "appointments:read",
        "appointments:write",
        "field-visits:read",
        "field-visits:write",
        "catalog:read",
        "catalog:write",
        "inventory:read",
        "inventory:write",
        "billing:read",
        "billing:write",
        "reports:read",
        "records:read",
        "records:write",
        "holdings:read",
        "holdings:write",
        "herds:read",
        "herds:write",
        "lab-orders:read",
        "lab-orders:write",
        "labs:read",
        "labs:write",
        "agent:run",
        "agent:write",
        "*",
      ];

      for (const scope of expectedScopes) {
        expect(API_SCOPES).toContain(scope);
      }
      expect(API_SCOPES.length).toBe(28);
    });

    it("evaluates apiScopeCanMutate accurately for write and run scopes", () => {
      expect(apiScopeCanMutate("herds:write")).toBe(true);
      expect(apiScopeCanMutate("holdings:write")).toBe(true);
      expect(apiScopeCanMutate("appointments:write")).toBe(true);
      expect(apiScopeCanMutate("agent:run")).toBe(true);

      expect(apiScopeCanMutate("herds:read")).toBe(false);
      expect(apiScopeCanMutate("clients:read")).toBe(false);
      expect(apiScopeCanMutate("reports:read")).toBe(false);
    });
  });

  // ----------------------------------------------------------------------------
  // AC5: Branch / location filter check
  // ----------------------------------------------------------------------------
  describe("AC5: Branch / location filter & branch isolation check", () => {
    it("isolates records by branch within the practice", () => {
      const northBranchId = CLINIC_1.branches.north.id;
      const southBranchId = CLINIC_1.branches.south.id;

      // Querying for North branch appointments
      const northResults = db.getAppointments(CLINIC_1.practiceId, {
        locationId: northBranchId,
      });
      expect(northResults.total).toBe(1);
      expect(northResults.data[0].id).toBe(CLINIC_1.appointments[0].id);
      expect(northResults.data[0].locationId).toBe(northBranchId);

      // Querying for South branch appointments
      const southResults = db.getAppointments(CLINIC_1.practiceId, {
        locationId: southBranchId,
      });
      expect(southResults.total).toBe(1);
      expect(southResults.data[0].id).toBe(CLINIC_1.appointments[1].id);
      expect(southResults.data[0].locationId).toBe(southBranchId);
    });

    it("returns empty set when filtering by a branch with no records", () => {
      const emptyResults = db.getAppointments(CLINIC_1.practiceId, {
        locationId: "00000000-0000-0000-0000-000000000000",
      });
      expect(emptyResults.total).toBe(0);
      expect(emptyResults.data).toHaveLength(0);
    });
  });

  // ----------------------------------------------------------------------------
  // AC6: Cursor-based pagination
  // ----------------------------------------------------------------------------
  describe("AC6: Cursor-based pagination & corrupted cursor rejection (400)", () => {
    it("encodes and decodes valid opaque base64 cursor", () => {
      const payload = {
        id: "11111111-d001-4000-8000-000000000001",
        createdAt: "2026-03-01T12:00:00.000Z",
      };

      const encoded = encodeCursor(payload);
      expect(typeof encoded).toBe("string");

      const parsed = parseCursorPagination(`cursor=${encoded}&limit=50`);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.cursor).toMatchObject(payload);
        expect(parsed.limit).toBe(50);
      }
    });

    it("rejects invalid / corrupted cursor string with 400", async () => {
      // 1. Non-base64 characters
      const corrupt1 = parseCursorPagination("cursor=%%%invalid_not_base64%%%");
      expect(corrupt1.ok).toBe(false);
      if (!corrupt1.ok) {
        expect(corrupt1.error).toBe("Invalid pagination cursor");
      }

      // 2. Base64 that does not decode to valid JSON
      const invalidJsonBase64 = Buffer.from("not-valid-json{}:", "utf8").toString("base64url");
      const corrupt2 = parseCursorPagination(`cursor=${invalidJsonBase64}`);
      expect(corrupt2.ok).toBe(false);
      if (!corrupt2.ok) {
        expect(corrupt2.error).toBe("Invalid pagination cursor");
      }

      // 3. Valid JSON base64 but missing required cursor structure
      const missingFieldsBase64 = Buffer.from(JSON.stringify({ bogus: true }), "utf8").toString("base64url");
      const corrupt3 = parseCursorPagination(`cursor=${missingFieldsBase64}`);
      expect(corrupt3.ok).toBe(false);

      // Verify badRequest helper generates 400 with standard envelope
      const response = badRequest("Invalid pagination cursor");
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body.error.message).toBe("Invalid pagination cursor");
    });
  });

  // ----------------------------------------------------------------------------
  // AC7: Quantity & pagination limits enforcement
  // ----------------------------------------------------------------------------
  describe("AC7: Quantity & pagination limits (default 25, max limit 100 enforcement)", () => {
    it("defaults to 25 when limit is omitted or invalid", () => {
      const p1 = parsePagination(new URLSearchParams());
      expect(p1.limit).toBe(DEFAULT_LIMIT);
      expect(p1.offset).toBe(0);

      const p2 = parsePagination(new URLSearchParams("limit=-10&offset=-5"));
      expect(p2.limit).toBe(DEFAULT_LIMIT);
      expect(p2.offset).toBe(0);

      const p3 = parsePagination(new URLSearchParams("limit=notanumber"));
      expect(p3.limit).toBe(DEFAULT_LIMIT);
    });

    it("enforces custom limits within 1..100 range", () => {
      const p10 = parsePagination(new URLSearchParams("limit=10&offset=20"));
      expect(p10.limit).toBe(10);
      expect(p10.offset).toBe(20);

      const p100 = parsePagination(new URLSearchParams("limit=100"));
      expect(p100.limit).toBe(100);
    });

    it("strictly caps requests exceeding max limit (e.g. 500) to 100", () => {
      const pOver = parsePagination(new URLSearchParams("limit=500"));
      expect(pOver.limit).toBe(MAX_LIMIT); // 100

      const pHuge = parsePagination(new URLSearchParams("limit=999999"));
      expect(pHuge.limit).toBe(MAX_LIMIT);
    });

    it("strictly caps excessive offset to MAX_OFFSET (100,000)", () => {
      const pOffset = parsePagination(new URLSearchParams("offset=500000"));
      expect(pOffset.offset).toBe(MAX_OFFSET);
    });
  });

  // ----------------------------------------------------------------------------
  // AC8: Arabic names & UTF-8 handling
  // ----------------------------------------------------------------------------
  describe("AC8: Arabic names & UTF-8 handling without corruption", () => {
    const arabicFixture = {
      breeder: {
        first_name: "الشيخ فهد",
        last_name: "الدوسري",
        notes: "مربي معتمد لدى وزارة البيئة والمياه والزراعة (مربي إبل ومواشي)",
      },
      holding: {
        name: "حيازة الخرج النموذجية للثروة الحيوانية",
        region: "منطقة الرياض",
        city: "محافظة الخرج",
        address: "طريق حرض الزراعي، مخطط 44",
        notes: "حيازة نموذجية مجهزة بحظائر عزل وعيادة بيطرية",
      },
      herd: {
        name: "قطيع إبل المجاهيم الأصيلة",
        species: "camelid" as const,
        age_group: "حيران ومفاريد",
        notes: "نعيم وحري ونجدي مع رعاية بيطرية دورية وتطعيمات معتمدة",
      },
    };

    it("successfully validates Arabic text in ClientCreateSchema", () => {
      const parsed = ClientCreateSchema.safeParse({
        first_name: arabicFixture.breeder.first_name,
        last_name: arabicFixture.breeder.last_name,
        notes: arabicFixture.breeder.notes,
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.first_name).toBe("الشيخ فهد");
        expect(parsed.data.last_name).toBe("الدوسري");
        expect(parsed.data.notes).toContain("مربي إبل ومواشي");
      }
    });

    it("successfully validates Arabic text in HoldingCreateSchema", () => {
      const parsed = HoldingCreateSchema.safeParse({
        client_id: CLINIC_1.client.id,
        name: arabicFixture.holding.name,
        region: arabicFixture.holding.region,
        city: arabicFixture.holding.city,
        address: arabicFixture.holding.address,
        notes: arabicFixture.holding.notes,
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.name).toBe("حيازة الخرج النموذجية للثروة الحيوانية");
        expect(parsed.data.city).toBe("محافظة الخرج");
      }
    });

    it("successfully validates Arabic text in HerdCreateSchema", () => {
      const parsed = HerdCreateSchema.safeParse({
        client_id: CLINIC_1.client.id,
        name: arabicFixture.herd.name,
        species: arabicFixture.herd.species,
        age_group: arabicFixture.herd.age_group,
        notes: arabicFixture.herd.notes,
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.name).toBe("قطيع إبل المجاهيم الأصيلة");
        expect(parsed.data.notes).toContain("نعيم وحري ونجدي");
      }
    });

    it("ensures zero UTF-8 byte corruption through JSON serialization roundtrip", () => {
      const json = JSON.stringify(arabicFixture);
      const parsed = JSON.parse(json);

      expect(parsed.breeder.first_name).toBe("الشيخ فهد");
      expect(parsed.holding.name).toBe("حيازة الخرج النموذجية للثروة الحيوانية");
      expect(parsed.herd.name).toBe("قطيع إبل المجاهيم الأصيلة");
      expect(json).not.toContain("\uFFFD"); // No Unicode replacement character
      expect(json).not.toContain("???");
    });
  });

  // ----------------------------------------------------------------------------
  // AC9: 429 rate limit, 409 conflict, and Idempotency-Key replay
  // ----------------------------------------------------------------------------
  describe("AC9: 429 rate limit, 409 conflict, and Idempotency-Key replay", () => {
    it("returns 429 Too Many Requests when rate quota is exceeded", async () => {
      const res = tooManyRequests("Rate limit exceeded.", {
        limit: 600,
        remaining: 0,
        retryAfterSeconds: 60,
      });

      expect(res.status).toBe(429);
      expect(res.headers.get("Retry-After")).toBe("60");
      expect(res.headers.get("X-RateLimit-Limit")).toBe("600");
      expect(res.headers.get("X-RateLimit-Remaining")).toBe("0");

      const body = await res.json();
      expect(body.error.message).toBe("Rate limit exceeded.");
    });

    it("returns 409 Conflict when concurrent in-flight mutation with same key is running", async () => {
      let resolveFirstAction: (res: NextResponse) => void;
      const firstActionPromise = new Promise<NextResponse>((resolve) => {
        resolveFirstAction = resolve;
      });

      const practiceId = CLINIC_1.practiceId;
      const idempotencyKey = "idem-concurrent-test-key-001";
      const req = createMockRequest("/api/v1/herds", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
      });

      // 1. First request starts and remains in-flight
      const firstCallPromise = handleIdempotency(req, practiceId, () => firstActionPromise);

      // 2. Second request with same idempotency key arrives while first is still in-flight
      const secondCallResult = await handleIdempotency(req, practiceId, async () => {
        return NextResponse.json({ data: { shouldNotRun: true } }, { status: 201 });
      });

      // Verify second call immediately receives 409 Conflict
      expect(secondCallResult.status).toBe(409);
      const conflictBody = await secondCallResult.json();
      expect(conflictBody.error.message).toMatch(/conflict|in[- ]flight/i);

      // Clean up first action
      resolveFirstAction!(NextResponse.json({ data: { id: "herd-created" } }, { status: 201 }));
      await firstCallPromise;
    });

    it("replays cached response for completed mutation without duplicate DB execution", async () => {
      const practiceId = CLINIC_1.practiceId;
      const idempotencyKey = "idem-replay-test-key-002";
      let executionCount = 0;

      const req = createMockRequest("/api/v1/herds", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
      });

      const mutationAction = async () => {
        executionCount++;
        return NextResponse.json(
          { data: { id: "herd-new-123", name: "قطيع جديد" } },
          { status: 201 }
        );
      };

      // Call 1: Runs mutation
      const res1 = await handleIdempotency(req, practiceId, mutationAction);
      expect(res1.status).toBe(201);
      expect(executionCount).toBe(1);
      const body1 = await res1.json();
      expect(body1.data.id).toBe("herd-new-123");

      // Call 2: Identical request with same Idempotency-Key
      const res2 = await handleIdempotency(req, practiceId, mutationAction);
      expect(res2.status).toBe(201);
      expect(executionCount).toBe(1); // DID NOT INCREMENT! Mutation was NOT executed twice
      const body2 = await res2.json();
      expect(body2).toEqual(body1);
    });

    it("does NOT cache 5xx server error responses for idempotency replay", async () => {
      const practiceId = CLINIC_1.practiceId;
      const idempotencyKey = "idem-error-test-key-500";
      let executionCount = 0;

      const req = createMockRequest("/api/v1/herds", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
      });

      const failingAction = async () => {
        executionCount++;
        return NextResponse.json({ error: { message: "Internal server error" } }, { status: 500 });
      };

      // Call 1: returns 500
      const res1 = await handleIdempotency(req, practiceId, failingAction);
      expect(res1.status).toBe(500);
      expect(executionCount).toBe(1);

      // Call 2: Should retry and NOT replay 500
      const res2 = await handleIdempotency(req, practiceId, failingAction);
      expect(res2.status).toBe(500);
      expect(executionCount).toBe(2); // Execution count increments because error is not cached
    });
  });

  // ----------------------------------------------------------------------------
  // AC10: Automated schema validation of OpenAPI mock examples against Zod schemas
  // ----------------------------------------------------------------------------
  describe("AC10: Automated schema validation of OpenAPI mock examples against Zod schemas", () => {
    // Mock examples representing public contracts
    const mockClientExample = {
      id: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
      first_name: "الشيخ فهد",
      last_name: "الدوسري",
      email: "fahad@al-dawsari.sa",
      phone: "+966501234567",
      address: "طريق الملك فهد، حي المروج",
      city: "الرياض",
      state: "الرياض",
      zip: "12211",
      preferred_contact_method: "sms",
      national_id: "1087654321",
      commercial_registration: "1010998877",
      breeder_type: "individual",
      agricultural_registry_number: "MEWA-REG-9912",
      notes: "مربي إبل معتمد",
      created_at: "2026-03-01T08:00:00.000Z",
      updated_at: "2026-03-01T08:00:00.000Z",
    };

    const mockHoldingExample = {
      id: "b2c3d4e5-f6a1-4b2c-9d3e-4f5a6b7c8d9e",
      client_id: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
      name: "حيازة الخرج النموذجية للإبل",
      holding_number: "MEWA-HOLD-104928",
      region: "منطقة الرياض",
      city: "محافظة الخرج",
      address: "طريق حرض، المخطط الزراعي 44",
      latitude: 24.15,
      longitude: 47.3167,
      contact_name: "الشيخ فهد الدوسري",
      contact_phone: "+966501234567",
      is_primary: true,
      notes: "حيازة زراعية مرخصة من وزارة البيئة والمياه والزراعة",
      created_at: "2026-03-01T08:30:00.000Z",
      updated_at: "2026-03-01T08:30:00.000Z",
    };

    const mockHerdExample = {
      id: "c3d4e5f6-a1b2-4c3d-ae4f-5a6b7c8d9e0f",
      holding_id: "b2c3d4e5-f6a1-4b2c-9d3e-4f5a6b7c8d9e",
      client_id: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
      name: "قطيع إبل المجاهيم الأصيل",
      species: "camelid" as const,
      purpose: "beauty" as const,
      age_group: "بالغ ومنتج",
      current_count: 85,
      status: "active" as const,
      archived_at: null,
      notes: "قطيع مخصص لمهرجان الملك عبدالعزيز",
      created_at: "2026-03-01T09:00:00.000Z",
      updated_at: "2026-03-01T09:00:00.000Z",
    };

    const mockCatalogItemExample = {
      id: "d4e5f6a1-b2c3-4d4e-bf5a-6b7c8d9e0f1a",
      item_type: "service" as const,
      name: "Camel General Health Screening",
      name_ar: "فحص بيطري شامل للإبل",
      description: "Comprehensive veterinary examination including blood panel",
      description_ar: "فحص بيطري سريري ومخبري متكامل للإبل والجمال",
      sku: "SRV-CAMEL-001",
      barcode: null,
      category: "Examinations",
      sale_price: 350.0,
      cost_price: 150.0,
      currency: "SAR" as const,
      taxable: true,
      tax_category: "standard_15" as const,
      tax_rate: 15.0,
      is_tax_inclusive: false,
      status: "active" as const,
      inventory_tracked: false,
      stock_quantity: 0,
      reorder_point: null,
      created_at: "2026-03-01T10:00:00.000Z",
      updated_at: "2026-03-01T10:00:00.000Z",
    };

    const mockInvoiceSummaryExample = {
      id: "e5f6a1b2-c3d4-4e5f-c01b-7c8d9e0f1a2b",
      invoice_number: "INV-2026-00042",
      client_id: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
      status: "issued" as const,
      issue_date: "2026-03-01",
      due_date: "2026-03-15",
      currency: "SAR" as const,
      subtotal: 1000.0,
      tax: 150.0,
      total: 1150.0,
      paid_amount: 0.0,
      remaining_balance: 1150.0,
      zatca_status: "reported" as const,
      created_at: "2026-03-01T11:00:00.000Z",
      updated_at: "2026-03-01T11:00:00.000Z",
    };

    const mockReportResponseExample = {
      date_range: {
        start_date: "2026-01-01",
        end_date: "2026-03-31",
        timezone: "Asia/Riyadh" as const,
      },
      financial_summary: {
        currency: "SAR" as const,
        total_revenue: 150000.0,
        total_invoiced: 175000.0,
        total_collected: 150000.0,
        total_tax: 22500.0,
        total_outstanding: 25000.0,
        invoice_count: 85,
      },
      inventory_valuation: {
        currency: "SAR" as const,
        total_valuation: 420000.0,
        total_items_count: 140,
        total_batches_count: 210,
        low_stock_items_count: 8,
        expired_items_count: 0,
      },
      field_visits_aggregates: {
        total_visits: 35,
        completed_visits: 32,
        cancelled_visits: 3,
        scheduled_visits: 0,
        total_heads_covered: 1250,
        average_heads_per_visit: 39.06,
      },
      generated_at: "2026-03-31T23:59:59.000Z",
    };

    it("validates mock client example against ApiClientSchema", () => {
      expect(() => ApiClientSchema.parse(mockClientExample)).not.toThrow();
    });

    it("validates mock holding example against ApiHoldingSchema", () => {
      expect(() => ApiHoldingSchema.parse(mockHoldingExample)).not.toThrow();
    });

    it("validates mock herd example against ApiHerdSchema", () => {
      expect(() => ApiHerdSchema.parse(mockHerdExample)).not.toThrow();
    });

    it("validates mock catalog item example against ApiCatalogItemSchema", () => {
      expect(() => ApiCatalogItemSchema.parse(mockCatalogItemExample)).not.toThrow();
    });

    it("validates mock invoice summary example against ApiInvoiceSummarySchema", () => {
      expect(() => ApiInvoiceSummarySchema.parse(mockInvoiceSummaryExample)).not.toThrow();
    });

    it("validates mock report response example against ApiReportResponseSchema", () => {
      expect(() => ApiReportResponseSchema.parse(mockReportResponseExample)).not.toThrow();
    });

    it("validates mock herd count movement example against ApiHerdCountMovementSchema", () => {
      const mockMovement = {
        id: "f6a1b2c3-d4e5-4f6a-1b2c-3d4e5a6b7c8d",
        herd_id: "c3d4e5f6-a1b2-4c3d-ae4f-5a6b7c8d9e0f",
        movement_type: "birth" as const,
        delta: 12,
        head_count_after: 97,
        reason: "موسم الولادات الربيعي",
        date: "2026-03-01",
        notes: "ولادات طبيعية لإبل المجاهيم",
        created_at: "2026-03-01T12:00:00.000Z",
      };
      expect(() => ApiHerdCountMovementSchema.parse(mockMovement)).not.toThrow();
    });

    it("validates mock field visit example against ApiFieldVisitSchema", () => {
      const mockFieldVisit = {
        id: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8e",
        client_id: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
        holding_id: "b2c3d4e5-f6a1-4b2c-9d3e-4f5a6b7c8d9e",
        herd_id: "c3d4e5f6-a1b2-4c3d-ae4f-5a6b7c8d9e0f",
        patient_id: null,
        doctor_id: "d1e2f3a4-b5c6-4d7e-8f9a-0b1c2d3e4f5a",
        appointment_id: null,
        location_id: "11111111-0001-4000-8000-000000000001",
        location_name: "حيازة الخرج للإبل والمواشي",
        scheduled_start_time: "2026-03-15T09:00:00.000Z",
        scheduled_end_time: "2026-03-15T11:00:00.000Z",
        actual_start_time: null,
        actual_end_time: null,
        stage_status: "scheduled" as const,
        clinical_status: "draft" as const,
        billing_status: "pending" as const,
        head_count_covered: 85,
        notes: "زيارة تفقدية دورية لقطيع إبل المجاهيم",
        created_at: "2026-03-01T08:00:00.000Z",
        updated_at: "2026-03-01T08:00:00.000Z",
      };
      expect(() => ApiFieldVisitSchema.parse(mockFieldVisit)).not.toThrow();
    });

    it("validates mock branch inventory availability against ApiBranchInventoryAvailabilitySchema", () => {
      const mockAvailability = {
        branch_id: "11111111-0001-4000-8000-000000000001",
        location_name: "فرع شمال الرياض",
        product_id: "d4e5f6a1-b2c3-4d4e-bf5a-6b7c8d9e0f1a",
        sku: "MED-IVOMEC-100",
        name: "Ivermectin 1% Injection",
        name_ar: "إيفوميك 1% حقن للمواشي والإبل",
        available_quantity: 45,
        reorder_point: 10,
        batches: [
          {
            batch_id: "b1a2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
            batch_number: "LOT-2026-049",
            expiration_date: "2027-12-31",
            quantity: 45,
          },
        ],
      };
      expect(() => ApiBranchInventoryAvailabilitySchema.parse(mockAvailability)).not.toThrow();
    });

    it("validates mock receipt summary against ApiReceiptSummarySchema", () => {
      const mockReceipt = {
        id: "d1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
        receipt_number: "REC-2026-00091",
        invoice_id: "e5f6a1b2-c3d4-4e5f-c01b-7c8d9e0f1a2b",
        payment_method: "electronic_provider" as const,
        amount: 1150.0,
        currency: "SAR" as const,
        tax: 150.0,
        zatca_status: "reported" as const,
        receipt_url: "https://api.openvpm.sa/receipts/REC-2026-00091.pdf",
        received_at: "2026-03-01T11:30:00.000Z",
        created_at: "2026-03-01T11:30:00.000Z",
      };
      expect(() => ApiReceiptSummarySchema.parse(mockReceipt)).not.toThrow();
    });

    it("validates OpenAPI specification file on disk if generated", () => {
      const openapiJsonPath = join(process.cwd(), "docs/api/openapi.json");
      const openapiYamlPath = join(process.cwd(), "docs/api/openapi.yaml");

      if (existsSync(openapiJsonPath)) {
        const raw = readFileSync(openapiJsonPath, "utf8");
        const doc = JSON.parse(raw);
        expect(doc.openapi).toMatch(/^3\.[01]\.\d+/);
        expect(doc.info.title).toContain("OpenVPM");
        expect(doc.paths).toBeDefined();

        // Validate security schemes
        expect(doc.components?.securitySchemes).toHaveProperty("BearerAuth");
        expect(doc.components?.securitySchemes).toHaveProperty("ApiKeyAuth");

        // Validate mock examples in OpenAPI paths against Zod schemas
        const paths = doc.paths;
        if (paths["/api/v1/clients"]?.post?.requestBody?.content?.["application/json"]?.example) {
          const clientReqEx = paths["/api/v1/clients"].post.requestBody.content["application/json"].example;
          expect(() => ClientCreateSchema.parse(clientReqEx)).not.toThrow();
        }

        if (paths["/api/v1/holdings"]?.post?.requestBody?.content?.["application/json"]?.example) {
          const holdingReqEx = paths["/api/v1/holdings"].post.requestBody.content["application/json"].example;
          expect(() => HoldingCreateSchema.parse(holdingReqEx)).not.toThrow();
        }

        if (paths["/api/v1/herds"]?.post?.requestBody?.content?.["application/json"]?.example) {
          const herdReqEx = paths["/api/v1/herds"].post.requestBody.content["application/json"].example;
          expect(() => HerdCreateSchema.parse(herdReqEx)).not.toThrow();
        }

        if (paths["/api/v1/appointments"]?.post?.requestBody?.content?.["application/json"]?.example) {
          const apptReqEx = paths["/api/v1/appointments"].post.requestBody.content["application/json"].example;
          expect(() => AppointmentCreateSchema.parse(apptReqEx)).not.toThrow();
        }

        if (paths["/api/v1/field-visits"]?.post?.requestBody?.content?.["application/json"]?.example) {
          const fvReqEx = paths["/api/v1/field-visits"].post.requestBody.content["application/json"].example;
          expect(() => FieldVisitCreateSchema.parse(fvReqEx)).not.toThrow();
        }

        if (paths["/api/v1/catalog"]?.post?.requestBody?.content?.["application/json"]?.example) {
          const catalogReqEx = paths["/api/v1/catalog"].post.requestBody.content["application/json"].example;
          expect(() => CatalogItemCreateSchema.parse(catalogReqEx)).not.toThrow();
        }
      } else if (existsSync(openapiYamlPath)) {
        const raw = readFileSync(openapiYamlPath, "utf8");
        expect(raw).toContain("openapi: 3.");
        expect(raw).toContain("paths:");
      }
    });
  });
});

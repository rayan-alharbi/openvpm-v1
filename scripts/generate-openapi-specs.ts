import fs from "node:fs";
import path from "node:path";
import { toYaml } from "./yaml-serializer";
import {
  MOCK_CLIENT,
  MOCK_HOLDING,
  MOCK_HERD,
  MOCK_HERD_MOVEMENT,
  MOCK_APPOINTMENT,
  MOCK_FIELD_VISIT,
  MOCK_CATALOG_ITEM,
  MOCK_INVENTORY_AVAILABILITY,
  MOCK_INVOICE_SUMMARY,
  MOCK_RECEIPT,
  MOCK_REPORT,
  MOCK_PATIENT,
  MOCK_SOAP_NOTE,
} from "./mock-fixtures";

const COMMON_RESPONSE_HEADERS = {
  "X-Correlation-ID": {
    description: "Unique request tracing and correlation identifier echoed back from the server",
    schema: { type: "string", example: "req-8f4b611e-2950-48e2-b8ec-f23696f0144d" },
  },
  "X-RateLimit-Limit": {
    description: "Maximum requests permitted per 1-minute window",
    schema: { type: "integer", example: 600 },
  },
  "X-RateLimit-Remaining": {
    description: "Remaining request quota in the current window",
    schema: { type: "integer", example: 598 },
  },
  "X-RateLimit-Reset": {
    description: "Unix epoch seconds timestamp or RFC 2822 date when rate limit budget resets",
    schema: { type: "string", example: "1740826800" },
  },
};

const RATE_LIMIT_RESPONSE_HEADERS = {
  ...COMMON_RESPONSE_HEADERS,
  "Retry-After": {
    description: "Seconds to wait before reattempting after rate limit breach",
    schema: { type: "integer", example: 34 },
  },
};

const COMMON_ERROR_RESPONSES = {
  "400": {
    description: "Bad Request — Input validation failure, malformed JSON body, or corrupted pagination cursor",
    headers: COMMON_RESPONSE_HEADERS,
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/Error" },
        examples: {
          validationError: {
            summary: "Validation failure",
            value: {
              error: {
                message: "Validation failed",
                fields: {
                  end_time: ["end_time must be after start_time"],
                },
              },
            },
          },
          corruptCursor: {
            summary: "Corrupted pagination cursor",
            value: {
              error: {
                message: "Invalid pagination cursor",
              },
            },
          },
        },
      },
    },
  },
  "401": {
    description: "Unauthorized — Missing, revoked, or invalid API key",
    headers: COMMON_RESPONSE_HEADERS,
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/Error" },
        example: {
          error: {
            message: "Invalid API key.",
          },
        },
      },
    },
  },
  "403": {
    description: "Forbidden — Authenticated API key lacks required scope, or practice is in recovery hold",
    headers: COMMON_RESPONSE_HEADERS,
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/Error" },
        example: {
          error: {
            message: "API key missing required scope: billing:read",
          },
        },
      },
    },
  },
  "404": {
    description: "Not Found — The requested resource does not exist or does not belong to the authenticated practice",
    headers: COMMON_RESPONSE_HEADERS,
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/Error" },
        example: {
          error: {
            message: "Resource not found",
          },
        },
      },
    },
  },
  "409": {
    description: "Conflict — Duplicate in-flight mutation with same Idempotency-Key, or concurrent clinical edit conflict",
    headers: COMMON_RESPONSE_HEADERS,
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/Error" },
        example: {
          error: {
            message: "An identical request is currently processing. Please retry shortly.",
          },
        },
      },
    },
  },
  "422": {
    description: "Unprocessable Entity — Business domain rule violation",
    headers: COMMON_RESPONSE_HEADERS,
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/Error" },
        example: {
          error: {
            message: "Cannot create invoice with zero lines",
          },
        },
      },
    },
  },
  "429": {
    description: "Too Many Requests — Rate limit threshold exceeded (600 req/min)",
    headers: RATE_LIMIT_RESPONSE_HEADERS,
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/Error" },
        example: {
          error: {
            message: "Rate limit exceeded.",
          },
        },
      },
    },
  },
};

const IDEMPOTENCY_HEADER_PARAM = {
  name: "Idempotency-Key",
  in: "header",
  required: false,
  description: "Unique UUID or transaction token preventing duplicate execution of mutating actions. Duplicate requests return cached result or 409 in-flight conflict.",
  schema: { type: "string", example: "idem-7b94d935-cf70-4f9e-a6a9-839f20e8b2b7" },
};

const CORRELATION_HEADER_PARAM = {
  name: "X-Correlation-ID",
  in: "header",
  required: false,
  description: "Client-supplied request tracing identifier for cross-system correlation and audit logging",
  schema: { type: "string", example: "req-8f4b611e-2950-48e2-b8ec-f23696f0144d" },
};

export function buildOpenApiSpec() {
  return {
    openapi: "3.1.0",
    info: {
      title: "OpenVPM REST API (v1)",
      version: "1.0.0",
      description: `A frozen, versioned REST API for OpenVPM's core records, purpose-built for veterinary clinics, mobile livestock field practices, MEWA holdings, and ZATCA Phase 2 compliance in Saudi Arabia.\n\n### Key Integrator Features:\n- **Strict Tenant & Practice Isolation**: All endpoints automatically scope queries by authenticated practice.\n- **Multi-Branch Filtering**: Branch query parameter isolates data by location/clinic branch within practice.\n- **Dual Authentication**: Support for \`Authorization: Bearer <key>\` (preferred) or \`X-API-Key: <key>\`.\n- **Fine-Grained Scopes**: Precise permission boundaries per resource (read/write).\n- **Dual Pagination**: Traditional limit/offset combined with opaque keyset \`cursor\` pagination.\n- **Mutation Idempotency**: Safe automatic replays and in-flight \`409 Conflict\` detection via \`Idempotency-Key\`.\n- **Distributed Rate Limiting**: 600 requests/minute per key with \`X-RateLimit-*\` and \`Retry-After\` headers.\n- **Saudi Arabia Localization**: Asia/Riyadh timezone (+03:00), SAR currency, 15% VAT, ZATCA e-invoicing Phase 2, and full Arabic UTF-8 text support.`,
      contact: {
        name: "OpenVPM API Integration Team",
        url: "https://openvpm.com/developers",
        email: "integrations@openvpm.com",
      },
      license: {
        name: "Proprietary",
        url: "https://openvpm.com/legal/terms",
      },
    },
    servers: [
      {
        url: "https://api.openvpm.com",
        description: "Production API Gateway",
      },
      {
        url: "https://demo.openvpm.com",
        description: "Saudi Demo & Testing Sandbox",
      },
      {
        url: "http://localhost:3000",
        description: "Local Development Server",
      },
    ],
    security: [
      { BearerAuth: [] },
      { ApiKeyAuth: [] },
    ],
    tags: [
      { name: "Clients", description: "Breeder and pet-owner client profiles, national IDs, and commercial registries" },
      { name: "Holdings", description: "MEWA (وزارة البيئة والمياه والزراعة) registered agricultural holdings and GIS coordinates" },
      { name: "Herds", description: "Livestock and camel herds, classification, purpose, and date-bounded count history" },
      { name: "Appointments", description: "Clinic appointments, diagnostic bookings, and calendar scheduling" },
      { name: "Field Visits", description: "Mobile veterinary unit on-site visits, preventive programs, and clinical findings" },
      { name: "Catalog", description: "Veterinary services, procedures, medications, and packages with 15% VAT" },
      { name: "Inventory", description: "Branch stock availability, batch tracking, FEFO expirations, and ledger adjustments" },
      { name: "Billing", description: "ZATCA Phase 2 compliant tax invoices, payments, and 80mm POS thermal receipts" },
      { name: "Reports", description: "Authorized financial summaries, inventory valuations, and field visit aggregates in Asia/Riyadh timezone" },
      { name: "Patients", description: "Individual companion animals and registered equine/camel livestock" },
      { name: "Clinical Records", description: "Immutable SOAP notes generated by external scribe integrations" },
      { name: "Agent", description: "Practice AI agent executions scoped to the practice domain" },
    ],
    paths: {
      "/api/v1/clients": {
        get: {
          tags: ["Clients"],
          summary: "List breeders & clients",
          description: "Retrieve a paginated list of breeder and pet-owner clients for the authenticated practice. Scope: `clients:read`.",
          operationId: "listClients",
          security: [{ BearerAuth: ["clients:read"] }, { ApiKeyAuth: ["clients:read"] }],
          parameters: [
            CORRELATION_HEADER_PARAM,
            { name: "limit", in: "query", description: "Number of records to return (1-100, default 25)", schema: { type: "integer", default: 25, minimum: 1, maximum: 100 } },
            { name: "offset", in: "query", description: "Number of records to skip (offset pagination)", schema: { type: "integer", default: 0, minimum: 0 } },
            { name: "cursor", in: "query", description: "Opaque cursor for keyset pagination. Decodes to { id, createdAt }. Invalid/malformed cursor returns 400.", schema: { type: "string" } },
            { name: "search", in: "query", description: "Search query matching client name, phone, or national ID", schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "Paginated list of clients",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data", "pagination"],
                    properties: {
                      data: { type: "array", items: { $ref: "#/components/schemas/ApiClient" } },
                      pagination: { $ref: "#/components/schemas/Pagination" },
                    },
                  },
                  example: {
                    data: [MOCK_CLIENT],
                    pagination: { limit: 25, offset: 0, total: 1 },
                  },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
        post: {
          tags: ["Clients"],
          summary: "Create breeder or client profile",
          description: "Create a new client or breeder profile with Saudi national ID or Commercial Registration (CR). Scope: `clients:write`.",
          operationId: "createClient",
          security: [{ BearerAuth: ["clients:write"] }, { ApiKeyAuth: ["clients:write"] }],
          parameters: [CORRELATION_HEADER_PARAM, IDEMPOTENCY_HEADER_PARAM],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ClientCreate" },
                example: {
                  first_name: "فهد",
                  last_name: "الدوسري",
                  email: "fahad.aldosari@example.sa",
                  phone: "+966501234567",
                  address: "طريق الخرج، المخطط 44",
                  city: "الخرج",
                  state: "منطقة الرياض",
                  zip: "11942",
                  preferred_contact_method: "phone",
                  national_id: "1089234567",
                  breeder_type: "individual",
                  agricultural_registry_number: "MEWA-AGRI-998811",
                  notes: "مربي إبل متميز - قطيع المجاهيم الأصيلة",
                },
              },
            },
          },
          responses: {
            "201": {
              description: "Client created successfully",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: { data: { $ref: "#/components/schemas/ApiClient" } },
                  },
                  example: { data: MOCK_CLIENT },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/clients/{id}": {
        get: {
          tags: ["Clients"],
          summary: "Get breeder/client by ID",
          description: "Retrieve a single client record. Scope: `clients:read`.",
          operationId: "getClientById",
          security: [{ BearerAuth: ["clients:read"] }, { ApiKeyAuth: ["clients:read"] }],
          parameters: [
            CORRELATION_HEADER_PARAM,
            { name: "id", in: "path", required: true, description: "Client UUID", schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": {
              description: "Client details",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: { data: { $ref: "#/components/schemas/ApiClient" } },
                  },
                  example: { data: MOCK_CLIENT },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/holdings": {
        get: {
          tags: ["Holdings"],
          summary: "List agricultural holdings (حيازات زراعية)",
          description: "Retrieve MEWA-registered holdings with GIS coordinates, region, and breeder linkage. Scope: `holdings:read`.",
          operationId: "listHoldings",
          security: [{ BearerAuth: ["holdings:read"] }, { ApiKeyAuth: ["holdings:read"] }],
          parameters: [
            CORRELATION_HEADER_PARAM,
            { name: "client_id", in: "query", description: "Filter holdings belonging to specific client UUID", schema: { type: "string", format: "uuid" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 25, minimum: 1, maximum: 100 } },
            { name: "offset", in: "query", schema: { type: "integer", default: 0, minimum: 0 } },
            { name: "cursor", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "List of agricultural holdings",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data", "pagination"],
                    properties: {
                      data: { type: "array", items: { $ref: "#/components/schemas/ApiHolding" } },
                      pagination: { $ref: "#/components/schemas/Pagination" },
                    },
                  },
                  example: {
                    data: [MOCK_HOLDING],
                    pagination: { limit: 25, offset: 0, total: 1 },
                  },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
        post: {
          tags: ["Holdings"],
          summary: "Register new agricultural holding",
          description: "Register an agricultural holding with official MEWA holding number and GPS coordinates. Scope: `holdings:write`.",
          operationId: "createHolding",
          security: [{ BearerAuth: ["holdings:write"] }, { ApiKeyAuth: ["holdings:write"] }],
          parameters: [CORRELATION_HEADER_PARAM, IDEMPOTENCY_HEADER_PARAM],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/HoldingCreate" },
                example: {
                  client_id: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
                  name: "حيازة الخرج النموذجية للإبل",
                  holding_number: "MEWA-HOLD-104928",
                  region: "منطقة الرياض",
                  city: "الخرج",
                  address: "طريق حرض، المخطط الزراعي 44",
                  latitude: 24.15,
                  longitude: 47.3167,
                  contact_name: "الشيخ فهد الدوسري",
                  contact_phone: "+966501234567",
                  is_primary: true,
                  notes: "حيازة زراعية مرخصة من وزارة البيئة والمياه والزراعة لتربية سلالات المجاهيم",
                },
              },
            },
          },
          responses: {
            "201": {
              description: "Agricultural holding registered successfully",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: { data: { $ref: "#/components/schemas/ApiHolding" } },
                  },
                  example: { data: MOCK_HOLDING },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/herds": {
        get: {
          tags: ["Herds"],
          summary: "List herds & livestock groups (القطعان والمجموعات)",
          description: "List herds filtered by holding, species, purpose, or quarantine status. Scope: `herds:read`.",
          operationId: "listHerds",
          security: [{ BearerAuth: ["herds:read"] }, { ApiKeyAuth: ["herds:read"] }],
          parameters: [
            CORRELATION_HEADER_PARAM,
            { name: "holding_id", in: "query", schema: { type: "string", format: "uuid" } },
            { name: "client_id", in: "query", schema: { type: "string", format: "uuid" } },
            { name: "species", in: "query", schema: { type: "string", enum: ["ovine", "caprine", "camelid", "bovine", "poultry", "equine", "other"] } },
            { name: "purpose", in: "query", schema: { type: "string", enum: ["dairy", "meat", "breeding", "wool", "racing", "beauty", "mixed", "other"] } },
            { name: "status", in: "query", schema: { type: "string", enum: ["active", "quarantined", "archived"] } },
            { name: "limit", in: "query", schema: { type: "integer", default: 25, minimum: 1, maximum: 100 } },
            { name: "offset", in: "query", schema: { type: "integer", default: 0, minimum: 0 } },
            { name: "cursor", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "List of herds",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data", "pagination"],
                    properties: {
                      data: { type: "array", items: { $ref: "#/components/schemas/ApiHerd" } },
                      pagination: { $ref: "#/components/schemas/Pagination" },
                    },
                  },
                  example: {
                    data: [MOCK_HERD],
                    pagination: { limit: 25, offset: 0, total: 1 },
                  },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
        post: {
          tags: ["Herds"],
          summary: "Register new herd",
          description: "Register a herd linked to an agricultural holding with initial head count. Scope: `herds:write`.",
          operationId: "createHerd",
          security: [{ BearerAuth: ["herds:write"] }, { ApiKeyAuth: ["herds:write"] }],
          parameters: [CORRELATION_HEADER_PARAM, IDEMPOTENCY_HEADER_PARAM],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/HerdCreate" },
                example: {
                  client_id: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
                  holding_id: "b2c3d4e5-f6a1-4b2c-9d3e-4f5a6b7c8d9e",
                  name: "قطيع إبل المجاهيم الأصيل",
                  species: "camelid",
                  purpose: "beauty",
                  age_group: "بالغ ومنتج",
                  initial_count: 85,
                  current_count: 85,
                  notes: "قطيع مخصص لمزاين الإبل ومهرجان الملك عبدالعزيز",
                  identifiers: [
                    {
                      identifier_type: "mewa_ear_tag",
                      identifier_value: "SA-CAMEL-009281",
                      source: "mewa_official",
                    },
                  ],
                },
              },
            },
          },
          responses: {
            "201": {
              description: "Herd registered successfully",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: { data: { $ref: "#/components/schemas/ApiHerd" } },
                  },
                  example: { data: MOCK_HERD },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/herds/{id}/history": {
        get: {
          tags: ["Herds"],
          summary: "Get date-bounded herd count history (سجل حركة رؤوس القطيع)",
          description: "Chronological ledger of headcount movements (birth, death, slaughter, sale, purchase, transfer, correction, opening). Scope: `herds:read`.",
          operationId: "getHerdCountHistory",
          security: [{ BearerAuth: ["herds:read"] }, { ApiKeyAuth: ["herds:read"] }],
          parameters: [
            CORRELATION_HEADER_PARAM,
            { name: "id", in: "path", required: true, description: "Herd UUID", schema: { type: "string", format: "uuid" } },
            { name: "from", in: "query", description: "Start date (ISO YYYY-MM-DD or timestamp)", schema: { type: "string", example: "2026-01-01" } },
            { name: "to", in: "query", description: "End date (ISO YYYY-MM-DD or timestamp)", schema: { type: "string", example: "2026-03-31" } },
            { name: "movement_type", in: "query", schema: { type: "string", enum: ["birth", "death", "slaughter", "sale", "purchase", "transfer", "correction", "opening"] } },
            { name: "limit", in: "query", schema: { type: "integer", default: 25, minimum: 1, maximum: 100 } },
            { name: "offset", in: "query", schema: { type: "integer", default: 0, minimum: 0 } },
            { name: "cursor", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "Chronological movements history",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data", "pagination"],
                    properties: {
                      data: { type: "array", items: { $ref: "#/components/schemas/ApiHerdCountMovement" } },
                      pagination: { $ref: "#/components/schemas/Pagination" },
                    },
                  },
                  example: {
                    data: [MOCK_HERD_MOVEMENT],
                    pagination: { limit: 25, offset: 0, total: 1 },
                  },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/appointments": {
        get: {
          tags: ["Appointments"],
          summary: "List appointments",
          description: "List scheduled clinic appointments. Scope: `appointments:read`.",
          operationId: "listAppointments",
          security: [{ BearerAuth: ["appointments:read"] }, { ApiKeyAuth: ["appointments:read"] }],
          parameters: [
            CORRELATION_HEADER_PARAM,
            { name: "client_id", in: "query", schema: { type: "string", format: "uuid" } },
            { name: "patient_id", in: "query", schema: { type: "string", format: "uuid" } },
            { name: "status", in: "query", schema: { type: "string", enum: ["scheduled", "confirmed", "checked_in", "in_exam", "checked_out", "no_show", "cancelled"] } },
            { name: "from", in: "query", schema: { type: "string" } },
            { name: "to", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 25, minimum: 1, maximum: 100 } },
            { name: "offset", in: "query", schema: { type: "integer", default: 0, minimum: 0 } },
            { name: "cursor", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "List of appointments",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data", "pagination"],
                    properties: {
                      data: { type: "array", items: { $ref: "#/components/schemas/ApiAppointment" } },
                      pagination: { $ref: "#/components/schemas/Pagination" },
                    },
                  },
                  example: {
                    data: [MOCK_APPOINTMENT],
                    pagination: { limit: 25, offset: 0, total: 1 },
                  },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
        post: {
          tags: ["Appointments"],
          summary: "Create appointment",
          description: "Schedule a clinic appointment. Scope: `appointments:write`.",
          operationId: "createAppointment",
          security: [{ BearerAuth: ["appointments:write"] }, { ApiKeyAuth: ["appointments:write"] }],
          parameters: [CORRELATION_HEADER_PARAM, IDEMPOTENCY_HEADER_PARAM],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/AppointmentCreate" },
                example: {
                  start_time: "2026-03-01T09:00:00+03:00",
                  end_time: "2026-03-01T09:30:00+03:00",
                  client_id: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
                  patient_id: "77777777-8888-9999-0000-111111111111",
                  notes: "فحص بيطري عام في العيادة",
                },
              },
            },
          },
          responses: {
            "201": {
              description: "Appointment scheduled",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: { data: { $ref: "#/components/schemas/ApiAppointment" } },
                  },
                  example: { data: MOCK_APPOINTMENT },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/appointments/{id}": {
        get: {
          tags: ["Appointments"],
          summary: "Get appointment by ID",
          description: "Retrieve single appointment. Scope: `appointments:read`.",
          operationId: "getAppointmentById",
          security: [{ BearerAuth: ["appointments:read"] }, { ApiKeyAuth: ["appointments:read"] }],
          parameters: [
            CORRELATION_HEADER_PARAM,
            { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": {
              description: "Appointment details",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: { data: { $ref: "#/components/schemas/ApiAppointment" } },
                  },
                  example: { data: MOCK_APPOINTMENT },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/field-visits": {
        get: {
          tags: ["Field Visits"],
          summary: "List field visits (الزيارات الميدانية للعيادات المتنقلة)",
          description: "Retrieve mobile unit visits to agricultural holdings and herds. Scope: `field-visits:read`.",
          operationId: "listFieldVisits",
          security: [{ BearerAuth: ["field-visits:read"] }, { ApiKeyAuth: ["field-visits:read"] }],
          parameters: [
            CORRELATION_HEADER_PARAM,
            { name: "status", in: "query", schema: { type: "string" } },
            { name: "stage_status", in: "query", schema: { type: "string", enum: ["scheduled", "in_progress", "completed", "cancelled"] } },
            { name: "from", in: "query", schema: { type: "string" } },
            { name: "to", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 25, minimum: 1, maximum: 100 } },
            { name: "offset", in: "query", schema: { type: "integer", default: 0, minimum: 0 } },
            { name: "cursor", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "List of field visits",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data", "pagination"],
                    properties: {
                      data: { type: "array", items: { $ref: "#/components/schemas/ApiFieldVisit" } },
                      pagination: { $ref: "#/components/schemas/Pagination" },
                    },
                  },
                  example: {
                    data: [MOCK_FIELD_VISIT],
                    pagination: { limit: 25, offset: 0, total: 1 },
                  },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
        post: {
          tags: ["Field Visits"],
          summary: "Schedule mobile veterinary field visit",
          description: "Schedule on-site holding visit with livestock inspection objectives. Scope: `field-visits:write`.",
          operationId: "createFieldVisit",
          security: [{ BearerAuth: ["field-visits:write"] }, { ApiKeyAuth: ["field-visits:write"] }],
          parameters: [CORRELATION_HEADER_PARAM, IDEMPOTENCY_HEADER_PARAM],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/FieldVisitCreate" },
                example: {
                  client_id: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
                  holding_id: "b2c3d4e5-f6a1-4b2c-9d3e-4f5a6b7c8d9e",
                  herd_id: "c3d4e5f6-a1b2-4c3d-ae4f-5a6b7c8d9e0f",
                  scheduled_start_time: "2026-03-05T09:00:00+03:00",
                  scheduled_end_time: "2026-03-05T12:00:00+03:00",
                  stage_status: "scheduled",
                  head_count_covered: 85,
                  notes: "فحص دوري وتطعيم لقطيع المجاهيم في حيازة الخرج",
                },
              },
            },
          },
          responses: {
            "201": {
              description: "Field visit scheduled",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: { data: { $ref: "#/components/schemas/ApiFieldVisit" } },
                  },
                  example: { data: MOCK_FIELD_VISIT },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/field-visits/{id}": {
        get: {
          tags: ["Field Visits"],
          summary: "Get field visit details",
          description: "Retrieve comprehensive field visit record including findings and stage. Scope: `field-visits:read`.",
          operationId: "getFieldVisitById",
          security: [{ BearerAuth: ["field-visits:read"] }, { ApiKeyAuth: ["field-visits:read"] }],
          parameters: [
            CORRELATION_HEADER_PARAM,
            { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": {
              description: "Field visit details",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: { data: { $ref: "#/components/schemas/ApiFieldVisit" } },
                  },
                  example: { data: MOCK_FIELD_VISIT },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/catalog": {
        get: {
          tags: ["Catalog"],
          summary: "List/search services, procedures, & items (الكتالوج والأسعار)",
          description: "List catalog items with tax category and calculation in SAR. Scope: `catalog:read`.",
          operationId: "listCatalogItems",
          security: [{ BearerAuth: ["catalog:read"] }, { ApiKeyAuth: ["catalog:read"] }],
          parameters: [
            CORRELATION_HEADER_PARAM,
            { name: "query", in: "query", description: "Search query matching item name, Arabic name, or SKU", schema: { type: "string" } },
            { name: "item_type", in: "query", schema: { type: "string", enum: ["service", "product", "procedure", "package"] } },
            { name: "status", in: "query", schema: { type: "string", enum: ["active", "inactive", "archived"] } },
            { name: "location_id", in: "query", schema: { type: "string", format: "uuid" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 25, minimum: 1, maximum: 100 } },
            { name: "offset", in: "query", schema: { type: "integer", default: 0, minimum: 0 } },
            { name: "cursor", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "List of catalog items",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data", "pagination"],
                    properties: {
                      data: { type: "array", items: { $ref: "#/components/schemas/ApiCatalogItem" } },
                      pagination: { $ref: "#/components/schemas/Pagination" },
                    },
                  },
                  example: {
                    data: [MOCK_CATALOG_ITEM],
                    pagination: { limit: 25, offset: 0, total: 1 },
                  },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
        post: {
          tags: ["Catalog"],
          summary: "Create catalog item / service",
          description: "Add a service or product with 15% VAT and Arabic description. Scope: `catalog:write`.",
          operationId: "createCatalogItem",
          security: [{ BearerAuth: ["catalog:write"] }, { ApiKeyAuth: ["catalog:write"] }],
          parameters: [CORRELATION_HEADER_PARAM, IDEMPOTENCY_HEADER_PARAM],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CatalogItemCreate" },
                example: {
                  item_type: "service",
                  name: "Field Livestock Preventive Examination",
                  name_ar: "فحص وقائي ميداني لقطيع الإبل والماشية",
                  description: "Comprehensive on-site herd health evaluation and preventive inspection",
                  description_ar: "تقييم سريري شامل لحالة القطيع الصحية في الحيازة",
                  sku: "SRV-FIELD-CAMEL-01",
                  sale_price: 350,
                  cost_price: 100,
                  currency: "SAR",
                  taxable: true,
                  tax_category: "standard_15",
                  is_tax_inclusive: false,
                  status: "active",
                  sale_unit: "herd",
                  location_id: "11111111-2222-3333-4444-555555555555",
                },
              },
            },
          },
          responses: {
            "201": {
              description: "Catalog item created",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: { data: { $ref: "#/components/schemas/ApiCatalogItem" } },
                  },
                  example: { data: MOCK_CATALOG_ITEM },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/inventory/availability": {
        get: {
          tags: ["Inventory"],
          summary: "Query branch inventory stock availability (توفر المخزون حسب الفروع)",
          description: "Query aggregated stock quantities per clinic branch and breakdown across active batches. Scope: `inventory:read`.",
          operationId: "getBranchInventoryAvailability",
          security: [{ BearerAuth: ["inventory:read"] }, { ApiKeyAuth: ["inventory:read"] }],
          parameters: [
            CORRELATION_HEADER_PARAM,
            { name: "branch_id", in: "query", description: "Clinic branch or mobile depot location UUID", schema: { type: "string", format: "uuid" } },
            { name: "product_id", in: "query", description: "Filter by product UUID", schema: { type: "string", format: "uuid" } },
            { name: "search", in: "query", description: "Filter by product name, Arabic name, or SKU", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 25, minimum: 1, maximum: 100 } },
            { name: "offset", in: "query", schema: { type: "integer", default: 0, minimum: 0 } },
            { name: "cursor", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "Inventory availability per branch",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data", "pagination"],
                    properties: {
                      data: { type: "array", items: { $ref: "#/components/schemas/ApiBranchInventoryAvailability" } },
                      pagination: { $ref: "#/components/schemas/Pagination" },
                    },
                  },
                  example: {
                    data: [MOCK_INVENTORY_AVAILABILITY],
                    pagination: { limit: 25, offset: 0, total: 1 },
                  },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/inventory/batches": {
        get: {
          tags: ["Inventory"],
          summary: "List inventory batches (دفعات الأدوية وتواريخ الصلاحية)",
          description: "List batches with FEFO alerts (`expiring_soon`, `expired`, `low_stock`). Scope: `inventory:read`.",
          operationId: "listInventoryBatches",
          security: [{ BearerAuth: ["inventory:read"] }, { ApiKeyAuth: ["inventory:read"] }],
          parameters: [
            CORRELATION_HEADER_PARAM,
            { name: "productId", in: "query", schema: { type: "string", format: "uuid" } },
            { name: "locationId", in: "query", schema: { type: "string", format: "uuid" } },
            { name: "alertFilter", in: "query", description: "FEFO alert filter", schema: { type: "string", enum: ["expiring_soon", "expired", "low_stock"] } },
            { name: "status", in: "query", schema: { type: "string", enum: ["active", "depleted", "quarantined", "expired"] } },
            { name: "limit", in: "query", schema: { type: "integer", default: 25, minimum: 1, maximum: 100 } },
            { name: "offset", in: "query", schema: { type: "integer", default: 0, minimum: 0 } },
            { name: "cursor", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "List of medication batches",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data", "pagination"],
                    properties: {
                      data: { type: "array", items: { $ref: "#/components/schemas/ApiBatch" } },
                      pagination: { $ref: "#/components/schemas/Pagination" },
                    },
                  },
                  example: {
                    data: MOCK_INVENTORY_AVAILABILITY.batches,
                    pagination: { limit: 25, offset: 0, total: 1 },
                  },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
        post: {
          tags: ["Inventory"],
          summary: "Receive medication batch",
          description: "Record intake of new medication batch with expiration date. Scope: `inventory:write`.",
          operationId: "createInventoryBatch",
          security: [{ BearerAuth: ["inventory:write"] }, { ApiKeyAuth: ["inventory:write"] }],
          parameters: [CORRELATION_HEADER_PARAM, IDEMPOTENCY_HEADER_PARAM],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["productId", "batchNumber", "expirationDate", "quantity"],
                  properties: {
                    productId: { type: "string", format: "uuid" },
                    batchNumber: { type: "string", example: "B-OXY-2026-03" },
                    expirationDate: { type: "string", format: "date", example: "2027-08-31" },
                    costPrice: { type: "number", example: 45.0 },
                    quantity: { type: "number", example: 100 },
                    locationId: { type: "string", format: "uuid", example: "11111111-2222-3333-4444-555555555555" },
                    unitOfMeasure: { type: "string", example: "vial" },
                    notes: { type: "string", example: "شحنة لقاحات ومضادات مخزنة في ثلاجة العيادة" },
                  },
                },
              },
            },
          },
          responses: {
            "201": {
              description: "Batch received successfully",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: { data: { $ref: "#/components/schemas/ApiBatch" } },
                  },
                  example: { data: MOCK_INVENTORY_AVAILABILITY.batches[0] },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/billing/invoices": {
        get: {
          tags: ["Billing"],
          summary: "List invoices (فواتير ضريبية ومبسطة)",
          description: "List practice invoices with ZATCA Phase 2 compliance status. Scope: `billing:read`.",
          operationId: "listInvoices",
          security: [{ BearerAuth: ["billing:read"] }, { ApiKeyAuth: ["billing:read"] }],
          parameters: [
            CORRELATION_HEADER_PARAM,
            { name: "clientId", in: "query", schema: { type: "string", format: "uuid" } },
            { name: "status", in: "query", schema: { type: "string", enum: ["draft", "issued", "partially_paid", "paid", "overdue", "void", "credited", "sent"] } },
            { name: "invoiceType", in: "query", schema: { type: "string", enum: ["tax_invoice", "simplified_tax_invoice"] } },
            { name: "zatcaStatus", in: "query", schema: { type: "string", enum: ["cleared", "reported", "pending_clearance", "rejected", "warning", "not_applicable", "exempt"] } },
            { name: "from", in: "query", schema: { type: "string" } },
            { name: "to", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 25, minimum: 1, maximum: 100 } },
            { name: "offset", in: "query", schema: { type: "integer", default: 0, minimum: 0 } },
            { name: "cursor", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "List of invoices",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data", "pagination"],
                    properties: {
                      data: { type: "array", items: { $ref: "#/components/schemas/ApiInvoiceSummary" } },
                      pagination: { $ref: "#/components/schemas/Pagination" },
                    },
                  },
                  example: {
                    data: [MOCK_INVOICE_SUMMARY],
                    pagination: { limit: 25, offset: 0, total: 1 },
                  },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
        post: {
          tags: ["Billing"],
          summary: "Create ZATCA tax invoice",
          description: "Create standard or simplified tax invoice in SAR with 15% VAT and line item breakdown. Scope: `billing:write`.",
          operationId: "createInvoice",
          security: [{ BearerAuth: ["billing:write"] }, { ApiKeyAuth: ["billing:write"] }],
          parameters: [CORRELATION_HEADER_PARAM, IDEMPOTENCY_HEADER_PARAM],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["clientId", "lines"],
                  properties: {
                    clientId: { type: "string", format: "uuid" },
                    invoiceType: { type: "string", enum: ["simplified_tax_invoice", "tax_invoice"], default: "simplified_tax_invoice" },
                    paymentMethod: { type: "string", enum: ["mada", "cash", "credit_card", "bank_transfer"] },
                    notes: { type: "string" },
                    lines: {
                      type: "array",
                      items: {
                        type: "object",
                        required: ["description", "quantity", "unitPrice"],
                        properties: {
                          description: { type: "string" },
                          quantity: { type: "number" },
                          unitPrice: { type: "number" },
                          taxCategory: { type: "string", enum: ["standard_15", "zero_rated", "exempt"], default: "standard_15" },
                        },
                      },
                    },
                  },
                },
                example: {
                  clientId: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
                  invoiceType: "simplified_tax_invoice",
                  paymentMethod: "mada",
                  notes: "فاتورة كشف ميداني وصرف علاج لحيازة الخرج",
                  lines: [
                    { description: "فحص وقائي وتطعيم ميداني لقطيع الإبل", quantity: 1, unitPrice: 350.0, taxCategory: "standard_15" },
                    { description: "أوكسي تتراسيكلين 20% طويل المفعول 100 مل", quantity: 2, unitPrice: 75.0, taxCategory: "standard_15" },
                  ],
                },
              },
            },
          },
          responses: {
            "201": {
              description: "Invoice created successfully",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: { data: { $ref: "#/components/schemas/ApiInvoiceSummary" } },
                  },
                  example: { data: MOCK_INVOICE_SUMMARY },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/billing/invoices/{id}": {
        get: {
          tags: ["Billing"],
          summary: "Get invoice details",
          description: "Retrieve single invoice. Scope: `billing:read`.",
          operationId: "getInvoiceById",
          security: [{ BearerAuth: ["billing:read"] }, { ApiKeyAuth: ["billing:read"] }],
          parameters: [
            CORRELATION_HEADER_PARAM,
            { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": {
              description: "Invoice details",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: { data: { $ref: "#/components/schemas/ApiInvoiceSummary" } },
                  },
                  example: { data: MOCK_INVOICE_SUMMARY },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/billing/invoices/{id}/receipt": {
        get: {
          tags: ["Billing"],
          summary: "Retrieve 80mm POS thermal receipt & ZATCA QR (إيصال نقاط البيع الحراري)",
          description: "Retrieves 80mm POS thermal receipt payload (JSON with Base64 TLV QR code) or standalone printable HTML preview. Scope: `billing:read`.",
          operationId: "getInvoiceReceipt",
          security: [{ BearerAuth: ["billing:read"] }, { ApiKeyAuth: ["billing:read"] }],
          parameters: [
            CORRELATION_HEADER_PARAM,
            { name: "id", in: "path", required: true, description: "Invoice UUID", schema: { type: "string", format: "uuid" } },
            { name: "format", in: "query", description: "Response format: json (default) or html preview", schema: { type: "string", enum: ["json", "html"], default: "json" } },
          ],
          responses: {
            "200": {
              description: "Thermal receipt payload or HTML preview",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["invoiceId", "invoiceNumber", "status", "isVatRegistered", "qrCodeStatus"],
                    properties: {
                      invoiceId: { type: "string", format: "uuid" },
                      invoiceNumber: { type: "string" },
                      status: { type: "string" },
                      isVatRegistered: { type: "boolean" },
                      qrCodeStatus: { type: "string", enum: ["generated", "omitted_unregistered"] },
                      zatcaQrPayload: { type: "string", nullable: true, description: "Base64 TLV encoded QR payload conforming to ZATCA specification" },
                      receipt: { $ref: "#/components/schemas/ApiReceiptSummary" },
                      htmlPreview: { type: "string", description: "HTML representation ready for 80mm ESC/POS thermal printing" },
                    },
                  },
                  example: {
                    invoiceId: "44444444-5555-6666-7777-888888888888",
                    invoiceNumber: "INV-2026-0042",
                    status: "paid",
                    isVatRegistered: true,
                    qrCodeStatus: "generated",
                    zatcaQrPayload: "AQ9PcGVuVlBNIFNhdWRpAg8zMTAxMjM0NTY3MDAwMDMDGTIwMjYtMDMtMDFUMTE6MzA6MDArMDM6MDAEBTU3NS4wMAUFNzUuMDA=",
                    receipt: MOCK_RECEIPT,
                    htmlPreview: "<!DOCTYPE html><html dir=\"rtl\"><head><meta charset=\"utf-8\"><title>إيصال ضريبي مبسط</title></head><body><h1>عيادة الرياض البيطرية</h1><p>رقم الفاتورة: INV-2026-0042</p><p>الإجمالي: 575.00 ريال</p></body></html>",
                  },
                },
                "text/html": {
                  schema: { type: "string" },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/reports": {
        get: {
          tags: ["Reports"],
          summary: "Generate practice aggregates (التقارير المالية والتشغيلية المعتمدة)",
          description: "Generate authorized financial summary, inventory valuation, and field visit aggregates bounded in Asia/Riyadh timezone. Scope: `reports:read`.",
          operationId: "getReports",
          security: [{ BearerAuth: ["reports:read"] }, { ApiKeyAuth: ["reports:read"] }],
          parameters: [
            CORRELATION_HEADER_PARAM,
            { name: "type", in: "query", description: "Report category", schema: { type: "string", enum: ["financial", "inventory", "field_visits", "all"], default: "all" } },
            { name: "from", in: "query", description: "Start date (YYYY-MM-DD in Asia/Riyadh)", schema: { type: "string", example: "2026-03-01" } },
            { name: "to", in: "query", description: "End date (YYYY-MM-DD in Asia/Riyadh)", schema: { type: "string", example: "2026-03-31" } },
            { name: "branch_id", in: "query", description: "Filter aggregates by clinic branch", schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": {
              description: "Aggregated practice reports",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: { data: { $ref: "#/components/schemas/ApiReportResponse" } },
                  },
                  example: { data: MOCK_REPORT },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/patients": {
        get: {
          tags: ["Patients"],
          summary: "List patients",
          description: "List registered patients. Scope: `patients:read`.",
          operationId: "listPatients",
          security: [{ BearerAuth: ["patients:read"] }, { ApiKeyAuth: ["patients:read"] }],
          parameters: [
            CORRELATION_HEADER_PARAM,
            { name: "client_id", in: "query", schema: { type: "string", format: "uuid" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 25, minimum: 1, maximum: 100 } },
            { name: "offset", in: "query", schema: { type: "integer", default: 0, minimum: 0 } },
          ],
          responses: {
            "200": {
              description: "List of patients",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data", "pagination"],
                    properties: {
                      data: { type: "array", items: { $ref: "#/components/schemas/ApiPatient" } },
                      pagination: { $ref: "#/components/schemas/Pagination" },
                    },
                  },
                  example: {
                    data: [MOCK_PATIENT],
                    pagination: { limit: 25, offset: 0, total: 1 },
                  },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/patients/{id}": {
        get: {
          tags: ["Patients"],
          summary: "Get patient by ID",
          description: "Retrieve single patient. Scope: `patients:read`.",
          operationId: "getPatientById",
          security: [{ BearerAuth: ["patients:read"] }, { ApiKeyAuth: ["patients:read"] }],
          parameters: [
            CORRELATION_HEADER_PARAM,
            { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": {
              description: "Patient details",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: { data: { $ref: "#/components/schemas/ApiPatient" } },
                  },
                  example: { data: MOCK_PATIENT },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/soap-notes": {
        post: {
          tags: ["Clinical Records"],
          summary: "Record finalized SOAP note from external scribe",
          description: "Creates an immediately finalized, immutable SOAP note for an active clinical encounter. Scope: `records:write`.",
          operationId: "createSoapNote",
          security: [{ BearerAuth: ["records:write"] }, { ApiKeyAuth: ["records:write"] }],
          parameters: [CORRELATION_HEADER_PARAM, IDEMPOTENCY_HEADER_PARAM],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/SoapNoteCreate" },
                example: {
                  patient_id: "77777777-8888-9999-0000-111111111111",
                  appointment_id: "66666666-7777-8888-9999-000000000000",
                  subjective: "فحص دوري للخيل ظبيان، المربي يطلب فحص حوافر وتأكيد موعد التطعيم",
                  objective: "درجة الحرارة: 38.0 مئوية، النبض: 36، التنفس: 12، لا توجد عرج أو التهابات",
                  assessment: "الحالة العامة ممتازة، جاهز للمشاركة في فعاليات القدرة والتحمل",
                  plan: "إعطاء تطعيم الإنفلونزا والتيتانوس، وإعادة الفحص بعد 6 أشهر",
                  source: "scribenote",
                },
              },
            },
          },
          responses: {
            "201": {
              description: "SOAP note created",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: { data: { $ref: "#/components/schemas/ApiSoapNote" } },
                  },
                  example: { data: MOCK_SOAP_NOTE },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
      "/api/v1/agent": {
        post: {
          tags: ["Agent"],
          summary: "Run OpenVPM practice AI agent",
          description: "Execute scoped agentic instructions over the practice data. Scope: `agent:run`.",
          operationId: "runAgent",
          security: [{ BearerAuth: ["agent:run"] }, { ApiKeyAuth: ["agent:run"] }],
          parameters: [CORRELATION_HEADER_PARAM],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["instruction"],
                  properties: {
                    instruction: { type: "string", example: "ما هي القطعان المستحقة للتطعيم الوقائي هذا الأسبوع في حيازات الخرج؟" },
                    allow_writes: { type: "boolean", default: false },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Agent execution results",
              headers: COMMON_RESPONSE_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: {
                      data: {
                        type: "object",
                        required: ["text", "toolCalls", "iterations", "stopReason"],
                        properties: {
                          text: { type: "string" },
                          toolCalls: { type: "array", items: { type: "object" } },
                          iterations: { type: "integer" },
                          stopReason: { type: "string" },
                        },
                      },
                    },
                  },
                  example: {
                    data: {
                      text: "تم فحص جدول الحيازات، ويوجد قطيع إبل المجاهيم في حيازة الخرج بحاجة لتطعيم التسمم المعوي المجدول في 5 مارس.",
                      toolCalls: [
                        { tool: "queryHerds", args: { location: "الخرج" } },
                      ],
                      iterations: 1,
                      stopReason: "stop",
                    },
                  },
                },
              },
            },
            ...COMMON_ERROR_RESPONSES,
          },
        },
      },
    },
    components: {
      securitySchemes: {
        BearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "API Key (ovpm_...)",
          description: "Scoped API key provided as an HTTP Bearer token. Grants resource access based on assigned scopes.",
        },
        ApiKeyAuth: {
          type: "apiKey",
          in: "header",
          name: "X-API-Key",
          description: "Alternative header for scoped API key. Supported on all v1 routes.",
        },
      },
      schemas: {
        Error: {
          type: "object",
          required: ["error"],
          properties: {
            error: {
              type: "object",
              required: ["message"],
              properties: {
                message: { type: "string", description: "Human-readable error explanation" },
                fields: {
                  type: "object",
                  additionalProperties: { type: "array", items: { type: "string" } },
                  description: "Field-level validation error messages (present on 400 validation failures)",
                },
              },
            },
          },
        },
        Pagination: {
          type: "object",
          required: ["limit", "offset", "total"],
          properties: {
            limit: { type: "integer", example: 25 },
            offset: { type: "integer", example: 0 },
            total: { type: "integer", example: 1 },
            next_cursor: { type: "string", nullable: true, example: "eyJpZCI6IjEyMyIsImNyZWF0ZWRBdCI6IjIwMjYtMDMtMDEifQ" },
          },
        },
        ApiClient: {
          type: "object",
          required: ["id", "first_name", "last_name", "created_at", "updated_at"],
          properties: {
            id: { type: "string", format: "uuid" },
            first_name: { type: "string" },
            last_name: { type: "string" },
            email: { type: "string", nullable: true },
            phone: { type: "string", nullable: true },
            address: { type: "string", nullable: true },
            city: { type: "string", nullable: true },
            state: { type: "string", nullable: true },
            zip: { type: "string", nullable: true },
            preferred_contact_method: { type: "string", nullable: true },
            national_id: { type: "string", nullable: true },
            commercial_registration: { type: "string", nullable: true },
            breeder_type: { type: "string", enum: ["individual", "commercial_entity"], nullable: true },
            agricultural_registry_number: { type: "string", nullable: true },
            notes: { type: "string", nullable: true },
            created_at: { type: "string", format: "date-time" },
            updated_at: { type: "string", format: "date-time" },
          },
        },
        ClientCreate: {
          type: "object",
          required: ["first_name", "last_name"],
          properties: {
            first_name: { type: "string", minLength: 1, maxLength: 128 },
            last_name: { type: "string", minLength: 1, maxLength: 128 },
            email: { type: "string", format: "email", nullable: true },
            phone: { type: "string", nullable: true, description: "Saudi phone (+966 5... / 05...) or E.164 format" },
            address: { type: "string", nullable: true },
            city: { type: "string", nullable: true },
            state: { type: "string", nullable: true },
            zip: { type: "string", nullable: true },
            preferred_contact_method: { type: "string", enum: ["phone", "email", "sms", "portal"], default: "phone" },
            national_id: { type: "string", nullable: true, description: "10-digit Saudi National ID or Iqama" },
            commercial_registration: { type: "string", nullable: true, description: "Commercial Registration (CR) number" },
            breeder_type: { type: "string", enum: ["individual", "commercial_entity"], default: "individual" },
            agricultural_registry_number: { type: "string", nullable: true },
            notes: { type: "string", nullable: true },
          },
        },
        ApiHolding: {
          type: "object",
          required: ["id", "client_id", "name", "is_primary", "created_at", "updated_at"],
          properties: {
            id: { type: "string", format: "uuid" },
            client_id: { type: "string", format: "uuid" },
            name: { type: "string" },
            holding_number: { type: "string", nullable: true, description: "Official MEWA agricultural holding number (رقم الحيازة الزراعية)" },
            region: { type: "string", nullable: true },
            city: { type: "string", nullable: true },
            address: { type: "string", nullable: true },
            latitude: { type: "number", nullable: true },
            longitude: { type: "number", nullable: true },
            contact_name: { type: "string", nullable: true },
            contact_phone: { type: "string", nullable: true },
            is_primary: { type: "boolean" },
            notes: { type: "string", nullable: true },
            created_at: { type: "string", format: "date-time" },
            updated_at: { type: "string", format: "date-time" },
          },
        },
        HoldingCreate: {
          type: "object",
          required: ["client_id", "name"],
          properties: {
            client_id: { type: "string", format: "uuid" },
            name: { type: "string", minLength: 1, maxLength: 255 },
            holding_number: { type: "string", maxLength: 64, nullable: true },
            region: { type: "string", maxLength: 64, nullable: true },
            city: { type: "string", maxLength: 128, nullable: true },
            address: { type: "string", nullable: true },
            latitude: { type: "number", nullable: true },
            longitude: { type: "number", nullable: true },
            contact_name: { type: "string", maxLength: 128, nullable: true },
            contact_phone: { type: "string", maxLength: 32, nullable: true },
            is_primary: { type: "boolean", default: false },
            notes: { type: "string", nullable: true },
          },
        },
        ApiHerd: {
          type: "object",
          required: ["id", "client_id", "name", "species", "purpose", "status", "created_at", "updated_at"],
          properties: {
            id: { type: "string", format: "uuid" },
            holding_id: { type: "string", format: "uuid", nullable: true },
            client_id: { type: "string", format: "uuid" },
            name: { type: "string" },
            species: { type: "string", enum: ["ovine", "caprine", "camelid", "bovine", "poultry", "equine", "other"] },
            purpose: { type: "string", enum: ["dairy", "meat", "breeding", "wool", "racing", "beauty", "mixed", "other"] },
            age_group: { type: "string", nullable: true },
            current_count: { type: "integer", nullable: true },
            status: { type: "string", enum: ["active", "quarantined", "archived"] },
            archived_at: { type: "string", format: "date-time", nullable: true },
            notes: { type: "string", nullable: true },
            created_at: { type: "string", format: "date-time" },
            updated_at: { type: "string", format: "date-time" },
          },
        },
        HerdCreate: {
          type: "object",
          required: ["client_id", "name", "species"],
          properties: {
            client_id: { type: "string", format: "uuid" },
            holding_id: { type: "string", format: "uuid", nullable: true },
            name: { type: "string", minLength: 1, maxLength: 255 },
            species: { type: "string", enum: ["ovine", "caprine", "camelid", "bovine", "poultry", "equine", "other"] },
            purpose: { type: "string", enum: ["dairy", "meat", "breeding", "wool", "racing", "beauty", "mixed", "other"], default: "mixed" },
            age_group: { type: "string", maxLength: 64, nullable: true },
            initial_count: { type: "integer", minimum: 0, nullable: true },
            current_count: { type: "integer", minimum: 0, nullable: true },
            notes: { type: "string", nullable: true },
            identifiers: {
              type: "array",
              items: {
                type: "object",
                required: ["identifier_type", "identifier_value"],
                properties: {
                  identifier_type: { type: "string" },
                  identifier_value: { type: "string" },
                  source: { type: "string", nullable: true },
                },
              },
            },
          },
        },
        ApiHerdCountMovement: {
          type: "object",
          required: ["id", "herd_id", "movement_type", "delta", "head_count_after", "date"],
          properties: {
            id: { type: "string", format: "uuid" },
            herd_id: { type: "string", format: "uuid" },
            movement_type: { type: "string", enum: ["birth", "death", "slaughter", "sale", "purchase", "transfer", "correction", "opening"] },
            delta: { type: "integer", description: "Positive or negative change in head count" },
            head_count_after: { type: "integer", minimum: 0, description: "Head count resulting after this movement" },
            reason: { type: "string", nullable: true },
            date: { type: "string", format: "date-time" },
            notes: { type: "string", nullable: true },
            created_at: { type: "string", format: "date-time" },
          },
        },
        ApiAppointment: {
          type: "object",
          required: ["id", "start_time", "end_time", "status", "created_at", "updated_at"],
          properties: {
            id: { type: "string", format: "uuid" },
            start_time: { type: "string", format: "date-time" },
            end_time: { type: "string", format: "date-time" },
            status: { type: "string", enum: ["scheduled", "confirmed", "checked_in", "in_exam", "checked_out", "no_show", "cancelled"] },
            client_id: { type: "string", format: "uuid", nullable: true },
            patient_id: { type: "string", format: "uuid", nullable: true },
            doctor_id: { type: "string", format: "uuid", nullable: true },
            type_id: { type: "string", format: "uuid", nullable: true },
            room_id: { type: "string", format: "uuid", nullable: true },
            location_id: { type: "string", format: "uuid", nullable: true },
            notes: { type: "string", nullable: true },
            created_at: { type: "string", format: "date-time" },
            updated_at: { type: "string", format: "date-time" },
          },
        },
        AppointmentCreate: {
          type: "object",
          required: ["start_time", "end_time"],
          properties: {
            start_time: { type: "string", format: "date-time", description: "Timezone-qualified ISO-8601 timestamp" },
            end_time: { type: "string", format: "date-time", description: "Must be after start_time" },
            client_id: { type: "string", format: "uuid" },
            patient_id: { type: "string", format: "uuid" },
            doctor_id: { type: "string", format: "uuid" },
            type_id: { type: "string", format: "uuid" },
            room_id: { type: "string", format: "uuid" },
            location_id: { type: "string", format: "uuid" },
            notes: { type: "string", maxLength: 2000 },
          },
        },
        ApiFieldVisit: {
          type: "object",
          required: ["id", "client_id", "scheduled_start_time", "scheduled_end_time", "stage_status", "clinical_status", "billing_status", "created_at", "updated_at"],
          properties: {
            id: { type: "string", format: "uuid" },
            client_id: { type: "string", format: "uuid" },
            holding_id: { type: "string", format: "uuid", nullable: true },
            herd_id: { type: "string", format: "uuid", nullable: true },
            patient_id: { type: "string", format: "uuid", nullable: true },
            doctor_id: { type: "string", format: "uuid", nullable: true },
            appointment_id: { type: "string", format: "uuid", nullable: true },
            location_id: { type: "string", format: "uuid", nullable: true },
            location_name: { type: "string", nullable: true },
            scheduled_start_time: { type: "string", format: "date-time" },
            scheduled_end_time: { type: "string", format: "date-time" },
            actual_start_time: { type: "string", format: "date-time", nullable: true },
            actual_end_time: { type: "string", format: "date-time", nullable: true },
            stage_status: { type: "string", enum: ["scheduled", "in_progress", "completed", "cancelled"] },
            clinical_status: { type: "string", enum: ["draft", "finalized", "amended"] },
            billing_status: { type: "string", enum: ["pending", "invoiced", "paid", "exempt"] },
            invoice_id: { type: "string", format: "uuid", nullable: true },
            head_count_covered: { type: "integer", nullable: true },
            herd_snapshot_count: { type: "integer", nullable: true },
            notes: { type: "string", nullable: true },
            findings: { type: "string", nullable: true },
            individual_animal_ids: { type: "array", items: { type: "string" }, nullable: true },
            created_at: { type: "string", format: "date-time" },
            updated_at: { type: "string", format: "date-time" },
          },
        },
        FieldVisitCreate: {
          type: "object",
          required: ["client_id", "scheduled_start_time", "scheduled_end_time"],
          properties: {
            client_id: { type: "string", format: "uuid" },
            holding_id: { type: "string", format: "uuid", nullable: true },
            herd_id: { type: "string", format: "uuid", nullable: true },
            patient_id: { type: "string", format: "uuid", nullable: true },
            doctor_id: { type: "string", format: "uuid", nullable: true },
            location_id: { type: "string", format: "uuid", nullable: true },
            scheduled_start_time: { type: "string", format: "date-time" },
            scheduled_end_time: { type: "string", format: "date-time" },
            stage_status: { type: "string", enum: ["scheduled", "in_progress", "completed", "cancelled"], default: "scheduled" },
            head_count_covered: { type: "integer", minimum: 0, nullable: true },
            notes: { type: "string", nullable: true },
            findings: { type: "string", nullable: true },
          },
        },
        ApiCatalogItem: {
          type: "object",
          required: ["id", "item_type", "name", "name_ar", "sale_price", "currency", "taxable", "tax_category", "tax_rate", "is_tax_inclusive", "status", "inventory_tracked", "stock_quantity", "created_at", "updated_at"],
          properties: {
            id: { type: "string", format: "uuid" },
            item_type: { type: "string", enum: ["service", "product", "procedure", "package"] },
            name: { type: "string" },
            name_ar: { type: "string" },
            description: { type: "string", nullable: true },
            description_ar: { type: "string", nullable: true },
            sku: { type: "string", nullable: true },
            barcode: { type: "string", nullable: true },
            category: { type: "string", nullable: true },
            sale_price: { type: "number", minimum: 0, description: "Price in SAR" },
            cost_price: { type: "number", nullable: true },
            currency: { type: "string", enum: ["SAR"], default: "SAR" },
            taxable: { type: "boolean" },
            tax_category: { type: "string", enum: ["standard_15", "zero_rated", "exempt", "out_of_scope"] },
            tax_rate: { type: "number", example: 0.15 },
            is_tax_inclusive: { type: "boolean" },
            status: { type: "string", enum: ["active", "inactive", "archived"] },
            inventory_tracked: { type: "boolean" },
            stock_quantity: { type: "number" },
            reorder_point: { type: "integer", nullable: true },
            sale_unit: { type: "string", nullable: true },
            location_id: { type: "string", format: "uuid", nullable: true },
            created_at: { type: "string", format: "date-time" },
            updated_at: { type: "string", format: "date-time" },
          },
        },
        CatalogItemCreate: {
          type: "object",
          required: ["item_type", "name", "name_ar", "sale_price"],
          properties: {
            item_type: { type: "string", enum: ["service", "product", "procedure", "package"] },
            name: { type: "string", minLength: 1, maxLength: 255 },
            name_ar: { type: "string", minLength: 1, maxLength: 255 },
            description: { type: "string", nullable: true },
            description_ar: { type: "string", nullable: true },
            sku: { type: "string", maxLength: 64, nullable: true },
            barcode: { type: "string", maxLength: 64, nullable: true },
            category: { type: "string", maxLength: 128, nullable: true },
            sale_price: { type: "number", minimum: 0 },
            cost_price: { type: "number", minimum: 0, nullable: true },
            currency: { type: "string", default: "SAR" },
            taxable: { type: "boolean", default: true },
            tax_category: { type: "string", enum: ["standard_15", "zero_rated", "exempt", "out_of_scope"], default: "standard_15" },
            is_tax_inclusive: { type: "boolean", default: false },
            status: { type: "string", enum: ["active", "inactive", "archived"], default: "active" },
            inventory_tracked: { type: "boolean", default: false },
            stock_quantity: { type: "number", default: 0 },
            reorder_point: { type: "integer", nullable: true },
            sale_unit: { type: "string", default: "unit" },
            location_id: { type: "string", format: "uuid", nullable: true },
          },
        },
        ApiBatch: {
          type: "object",
          required: ["batch_number", "expiration_date", "quantity"],
          properties: {
            id: { type: "string", format: "uuid" },
            batch_id: { type: "string", format: "uuid" },
            batch_number: { type: "string" },
            expiration_date: { type: "string", format: "date" },
            quantity: { type: "number" },
            stock_quantity: { type: "number" },
            status: { type: "string", default: "active" },
            cost_price: { type: "number", nullable: true },
          },
        },
        ApiBranchInventoryAvailability: {
          type: "object",
          required: ["branch_id", "location_name", "product_id", "name", "name_ar", "available_quantity", "batches"],
          properties: {
            branch_id: { type: "string", format: "uuid" },
            location_name: { type: "string" },
            product_id: { type: "string", format: "uuid" },
            sku: { type: "string", nullable: true },
            name: { type: "string" },
            name_ar: { type: "string" },
            available_quantity: { type: "number" },
            reorder_point: { type: "integer", nullable: true },
            batches: { type: "array", items: { $ref: "#/components/schemas/ApiBatch" } },
          },
        },
        ApiInvoiceSummary: {
          type: "object",
          required: ["id", "invoice_number", "client_id", "status", "issue_date", "currency", "subtotal", "tax", "total", "paid_amount", "remaining_balance", "zatca_status", "created_at", "updated_at"],
          properties: {
            id: { type: "string", format: "uuid" },
            invoice_number: { type: "string" },
            client_id: { type: "string", format: "uuid" },
            client_name: { type: "string", nullable: true },
            status: { type: "string", enum: ["draft", "issued", "partially_paid", "paid", "overdue", "void", "credited", "sent"] },
            issue_date: { type: "string", format: "date-time" },
            due_date: { type: "string", format: "date-time", nullable: true },
            currency: { type: "string", enum: ["SAR"], default: "SAR" },
            subtotal: { type: "number", description: "Subtotal before VAT in SAR" },
            tax: { type: "number", description: "15% VAT amount in SAR" },
            tax_rate: { type: "number", example: 0.15 },
            total: { type: "number", description: "Grand total in SAR" },
            paid_amount: { type: "number" },
            remaining_balance: { type: "number" },
            zatca_status: { type: "string", enum: ["cleared", "reported", "pending_clearance", "rejected", "warning", "not_applicable", "exempt"] },
            receipt_url: { type: "string", nullable: true },
            created_at: { type: "string", format: "date-time" },
            updated_at: { type: "string", format: "date-time" },
          },
        },
        ApiReceiptSummary: {
          type: "object",
          required: ["id", "receipt_number", "invoice_id", "payment_method", "amount", "currency", "tax", "receipt_url", "received_at", "created_at"],
          properties: {
            id: { type: "string", format: "uuid" },
            receipt_number: { type: "string" },
            invoice_id: { type: "string", format: "uuid" },
            invoice_number: { type: "string", nullable: true },
            client_id: { type: "string", format: "uuid" },
            payment_method: { type: "string", enum: ["cash", "credit_card", "debit_card", "bank_transfer", "electronic_provider", "other"] },
            amount: { type: "number" },
            currency: { type: "string", enum: ["SAR"], default: "SAR" },
            tax: { type: "number" },
            zatca_status: { type: "string", enum: ["cleared", "reported", "pending_clearance", "rejected", "warning", "not_applicable", "exempt"] },
            receipt_url: { type: "string" },
            receipt_url_expires_at: { type: "string", format: "date-time", nullable: true },
            transaction_ref: { type: "string", nullable: true },
            received_at: { type: "string", format: "date-time" },
            created_at: { type: "string", format: "date-time" },
          },
        },
        ApiReportResponse: {
          type: "object",
          required: ["date_range", "financial_summary", "inventory_valuation", "field_visits_aggregates", "generated_at"],
          properties: {
            date_range: {
              type: "object",
              required: ["start_date", "end_date", "timezone"],
              properties: {
                start_date: { type: "string", format: "date" },
                end_date: { type: "string", format: "date" },
                timezone: { type: "string", enum: ["Asia/Riyadh"], default: "Asia/Riyadh" },
              },
            },
            financial_summary: {
              type: "object",
              required: ["currency", "total_revenue", "total_invoiced", "total_collected", "total_tax", "total_outstanding", "invoice_count"],
              properties: {
                currency: { type: "string", enum: ["SAR"] },
                total_revenue: { type: "number" },
                total_invoiced: { type: "number" },
                total_collected: { type: "number" },
                total_tax: { type: "number" },
                total_outstanding: { type: "number" },
                invoice_count: { type: "integer" },
              },
            },
            inventory_valuation: {
              type: "object",
              required: ["currency", "total_valuation", "total_items_count", "total_batches_count", "low_stock_items_count", "expired_items_count"],
              properties: {
                currency: { type: "string", enum: ["SAR"] },
                total_valuation: { type: "number" },
                total_items_count: { type: "integer" },
                total_batches_count: { type: "integer" },
                low_stock_items_count: { type: "integer" },
                expired_items_count: { type: "integer" },
              },
            },
            field_visits_aggregates: {
              type: "object",
              required: ["total_visits", "completed_visits", "cancelled_visits", "scheduled_visits", "total_heads_covered", "average_heads_per_visit"],
              properties: {
                total_visits: { type: "integer" },
                completed_visits: { type: "integer" },
                cancelled_visits: { type: "integer" },
                scheduled_visits: { type: "integer" },
                total_heads_covered: { type: "integer" },
                average_heads_per_visit: { type: "number" },
              },
            },
            generated_at: { type: "string", format: "date-time" },
          },
        },
        ApiPatient: {
          type: "object",
          required: ["id", "client_id", "name", "species", "sex", "status", "created_at", "updated_at"],
          properties: {
            id: { type: "string", format: "uuid" },
            client_id: { type: "string", format: "uuid" },
            name: { type: "string" },
            species: { type: "string", enum: ["dog", "cat", "bird", "rabbit", "reptile", "horse", "other"] },
            breed: { type: "string", nullable: true },
            sex: { type: "string", enum: ["male", "female", "unknown"] },
            neutered: { type: "boolean", nullable: true },
            date_of_birth: { type: "string", format: "date", nullable: true },
            color: { type: "string", nullable: true },
            microchip_number: { type: "string", nullable: true },
            status: { type: "string", enum: ["active", "inactive", "deceased"] },
            created_at: { type: "string", format: "date-time" },
            updated_at: { type: "string", format: "date-time" },
          },
        },
        ApiSoapNote: {
          type: "object",
          required: ["id", "patient_id", "author_id", "source", "created_at", "updated_at"],
          properties: {
            id: { type: "string", format: "uuid" },
            patient_id: { type: "string", format: "uuid" },
            appointment_id: { type: "string", format: "uuid", nullable: true },
            author_id: { type: "string", format: "uuid" },
            subjective: { type: "string", nullable: true },
            objective: { type: "string", nullable: true },
            assessment: { type: "string", nullable: true },
            plan: { type: "string", nullable: true },
            source: { type: "string" },
            created_at: { type: "string", format: "date-time" },
            updated_at: { type: "string", format: "date-time" },
          },
        },
        SoapNoteCreate: {
          type: "object",
          required: ["patient_id", "appointment_id", "source"],
          properties: {
            patient_id: { type: "string", format: "uuid" },
            appointment_id: { type: "string", format: "uuid" },
            author_id: { type: "string", format: "uuid" },
            subjective: { type: "string", maxLength: 10000 },
            objective: { type: "string", maxLength: 10000 },
            assessment: { type: "string", maxLength: 10000 },
            plan: { type: "string", maxLength: 10000 },
            source: { type: "string", minLength: 1, maxLength: 64 },
          },
        },
      },
    },
  };
}

async function main() {
  const spec = buildOpenApiSpec();

  const outDir = path.resolve(__dirname, "../docs/api");
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const jsonPath = path.join(outDir, "openapi.json");
  const yamlPath = path.join(outDir, "openapi.yaml");

  fs.writeFileSync(jsonPath, JSON.stringify(spec, null, 2), "utf8");
  console.log(`Wrote JSON specification to: ${jsonPath}`);

  const yamlContent = toYaml(spec);
  fs.writeFileSync(yamlPath, yamlContent, "utf8");
  console.log(`Wrote YAML specification to: ${yamlPath}`);

  console.log("Successfully generated complete OpenAPI 3.1 specifications!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

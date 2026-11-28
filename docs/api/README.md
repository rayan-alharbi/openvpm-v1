# OpenVPM REST API (v1)

A versioned, public REST API over OpenVPM's core records. It is intended for
third-party integrators (booking, reminders, client comms, AI agents, mobile field veterinary units, and ERP integrations) that read
and write practice data without using the internal tRPC client.

> **Compatibility layer.** The `v1` surface is OpenVPM's own clean contract and
> doubles as the reference implementation for vendor-compatible APIs. Each
> response shape is owned by an explicit schema and frozen independently of the
> internal database — internal columns can change without breaking you. A
> vendor-specific "identical-twin" surface (so an existing integration can point
> at OpenVPM with zero changes) is added as a sibling namespace; see
> [Adding a compatibility target](../../CONTRIBUTING.md#adding-a-compatibility-endpoint-or-target).

## Machine-Readable Specifications & Starter Toolkits

- **OpenAPI 3.1 Specification (YAML)**: [openapi.yaml](file:///c:/Users/SER5/Documents/github/openvpm-v1/docs/api/openapi.yaml)
- **OpenAPI 3.1 Specification (JSON)**: [openapi.json](file:///c:/Users/SER5/Documents/github/openvpm-v1/docs/api/openapi.json)
- **Webhooks Architecture & Verification Guide**: [webhooks.md](file:///c:/Users/SER5/Documents/github/openvpm-v1/docs/api/webhooks.md)
- **n8n Automation Workflow**: [n8n-workflow-openvpm.json](file:///c:/Users/SER5/Documents/github/openvpm-v1/docs/api/n8n-workflow-openvpm.json)
- **Mock Webhook Receiver & Test Harness**: [mock-webhook-receiver.ts](file:///c:/Users/SER5/Documents/github/openvpm-v1/scripts/mock-webhook-receiver.ts)
- **Executable Curl Examples**: [curl-examples.sh](file:///c:/Users/SER5/Documents/github/openvpm-v1/docs/api/curl-examples.sh)

## Authentication

Every request requires a scoped API key. A practice admin creates one from
**Settings → API Keys** (backed by the `apiKeys` tRPC router). The raw key is
shown **once** at creation — store it securely.

Send it on every request as a bearer token (preferred) or `X-API-Key`:

```bash
curl https://demo.openvpm.com/api/v1/clients \
  -H "Authorization: Bearer ovpm_xxxxxxxxxxxxxxxxxxxxxxxx"

# equivalent
curl https://demo.openvpm.com/api/v1/clients \
  -H "X-API-Key: ovpm_xxxxxxxxxxxxxxxxxxxxxxxx"
```

Keys are stored as bcrypt hashes (never in plaintext) and are scoped to a single
practice — a key can only ever read or write its own practice's data.

### Scopes

| Scope                  | Grants                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| `clients:read`         | List and read client and breeder records                                                                     |
| `clients:write`        | Create and update client and breeder profiles                                                                |
| `patients:read`        | List and read patient records                                                                                |
| `patients:write`       | Create and update patient profiles                                                                           |
| `appointments:read`    | List/read appointments                                                                                       |
| `appointments:write`   | Create appointments                                                                                          |
| `field-visits:read`    | List and read mobile veterinary field visits                                                                 |
| `field-visits:write`   | Schedule and update mobile veterinary field visits                                                           |
| `catalog:read`         | List and search services, procedures, medications, and catalog packages                                      |
| `catalog:write`        | Create and modify catalog items and pricing                                                                  |
| `inventory:read`       | Query branch inventory availability, batch ledgers, and FEFO expiration alerts                               |
| `inventory:write`      | Receive inventory batches and record stock adjustments                                                       |
| `billing:read`         | List invoices, payments, and retrieve 80mm POS thermal receipts                                              |
| `billing:write`        | Create and update ZATCA-compliant invoices and record payments                                               |
| `reports:read`         | Generate authorized financial, inventory valuation, and field visit aggregate reports                       |
| `records:read`         | Read clinical encounters and medical records                                                                 |
| `records:write`        | Create clinical record entries such as SOAP notes                                                            |
| `holdings:read`        | List and view MEWA agricultural holdings and GPS coordinates                                                 |
| `holdings:write`       | Register agricultural holdings                                                                               |
| `herds:read`           | List herds and inspect date-bounded headcount movement history                                               |
| `herds:write`          | Register herds and record headcount movements                                                                |
| `lab-orders:read`      | List and view diagnostic laboratory requisitions                                                             |
| `lab-orders:write`     | Create and update laboratory orders                                                                          |
| `labs:read`            | Read reference laboratory master records                                                                     |
| `labs:write`           | Manage laboratory configurations                                                                             |
| `agent:run`            | Run the OpenVPM Agent over the API                                                                           |
| `agent:write`          | Allow write-enabled agent runs when paired with `agent:run`; write tools still require their resource scopes |
| `*`                    | All of the above                                                                                             |

A request missing the required scope returns `403 Forbidden`.
API key creation rejects `agent:write` unless the key also includes `agent:run`
or `*`, because `agent:write` only enables write mode for agent runs.

## Headers, Correlation, & Idempotency

### Standard Request Headers

| Header              | Required | Purpose                                                                                          |
| ------------------- | -------- | ------------------------------------------------------------------------------------------------ |
| `Authorization`     | Yes*     | `Bearer <key>` (preferred over `X-API-Key`)                                                      |
| `X-API-Key`         | Yes*     | Alternative header for API key authentication                                                    |
| `Idempotency-Key`   | Optional | Unique UUID or client mutation key. Prevents duplicate creations and replays completed responses |
| `X-Correlation-ID`  | Optional | Tracing ID passed from client for end-to-end request tracking                                    |

### Standard Response Headers

| Header                  | Meaning                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| `X-Correlation-ID`      | Unique correlation ID echoed back for audit logging and tracing                              |
| `X-RateLimit-Limit`     | Maximum allowed requests per window (default: 600)                                            |
| `X-RateLimit-Remaining` | Remaining requests available in the current 1-minute window                                   |
| `X-RateLimit-Reset`     | Unix epoch timestamp or RFC 2822 date when rate limit quota refreshes                         |
| `Retry-After`           | Seconds to wait before retrying when a `429 Too Many Requests` response is returned           |

### Mutation Idempotency

Mutating `POST` endpoints (`/appointments`, `/field-visits`, `/holdings`, `/herds`, `/catalog`, `/inventory/batches`, `/billing/invoices`) support the `Idempotency-Key` header.
- **Cache Replay**: Resending a request with the same `Idempotency-Key` returns the cached response with zero duplicate database mutations.
- **In-Flight Conflict**: If an identical request is currently processing, the server returns `409 Conflict` with:
  ```json
  { "error": { "message": "An identical request is currently processing. Please retry shortly." } }
  ```

## Rate limits

Each key is limited to **600 requests/minute**. Over the limit returns `429`
with `Retry-After` and `X-RateLimit-*` headers.

Rate limits are enforced through the shared `rate_limit_buckets` table, so the
budget follows the key across serverless instances and process restarts. Expired
buckets are removed by the scheduled cleanup job.

## Error format

All errors use a single envelope:

```json
{ "error": { "message": "API key missing required scope: appointments:write" } }
```

Validation errors (`400`) include field detail:

```json
{
  "error": {
    "message": "Validation failed",
    "fields": { "end_time": ["end_time must be after start_time"] }
  }
}
```

Corrupt or invalid cursor errors (`400`):

```json
{
  "error": {
    "message": "Invalid pagination cursor"
  }
}
```

| Status | Meaning                                                                                   |
| ------ | ----------------------------------------------------------------------------------------- |
| `400`  | Malformed JSON, failed validation, or invalid/corrupt pagination cursor                   |
| `401`  | Missing, invalid, or revoked API key                                                      |
| `403`  | Key lacks required scope, or practice is in protected data recovery hold                  |
| `404`  | Resource not found (or not belonging to your practice)                                    |
| `409`  | Duplicate in-flight mutation conflict, or encounter already finalized                      |
| `422`  | Unprocessable entity due to business domain constraint violations                         |
| `429`  | Rate limit exceeded (600 req/min)                                                         |

## Pagination

All list endpoints support both **Offset Pagination** and **Opaque Keyset Cursor Pagination**.

### Offset Pagination
Query parameters:
- `limit`: Number of records to return (minimum `1`, maximum `100`, default `25`).
- `offset`: Number of records to skip (default `0`).

Response envelope:
```json
{
  "data": [ ... ],
  "pagination": { "limit": 25, "offset": 0, "total": 120 }
}
```

### Cursor Pagination
Query parameter:
- `cursor`: Base64/base64url encoded opaque token representing `{ id, createdAt }`.
- When passed, subsequent records strictly following the cursor are returned.
- Passing an invalid or corrupt cursor string returns `400 Bad Request` with `{ "error": { "message": "Invalid pagination cursor" } }`.

## Multi-Tenant & Branch Isolation

OpenVPM enforces strict tenant isolation at the database and application levels.
- An API key is permanently bound to its issuing practice. All queries and mutations are isolated within that practice.
- To query or filter by branch/depot within your practice, supply `branch_id` or `location_id`. Branch filtering strictly restrains results to records belonging to both the authenticated practice and the target location.

---

## Endpoints

### 1. Breeders & Clients (المربين والعملاء)

#### `GET /api/v1/clients`
Scope: `clients:read`. Query: `limit`, `offset`, `cursor`, `search`.

```json
{
  "data": [
    {
      "id": "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
      "first_name": "فهد",
      "last_name": "الدوسري",
      "email": "fahad.aldosari@example.sa",
      "phone": "+966501234567",
      "address": "طريق الخرج، المخطط 44",
      "city": "الخرج",
      "state": "منطقة الرياض",
      "zip": "11942",
      "preferred_contact_method": "phone",
      "national_id": "1089234567",
      "commercial_registration": null,
      "breeder_type": "individual",
      "agricultural_registry_number": "MEWA-AGRI-998811",
      "notes": "مربي إبل متميز - قطيع المجاهيم الأصيلة",
      "created_at": "2026-01-15T08:30:00.000Z",
      "updated_at": "2026-03-01T10:00:00.000Z"
    }
  ],
  "pagination": { "limit": 25, "offset": 0, "total": 1 }
}
```

#### `GET /api/v1/clients/:id`
Scope: `clients:read`. Returns `{ data: <client> }` or `404`.

#### `POST /api/v1/clients`
Scope: `clients:write`. Header: `Idempotency-Key`.
Registers a client or livestock breeder with Saudi National ID or Commercial Registration (CR).

---

### 2. Agricultural Holdings (حيازات وزارة البيئة والمياه والزراعة - MEWA)

#### `GET /api/v1/holdings`
Scope: `holdings:read`. Query: `client_id`, `limit`, `offset`, `cursor`.
Returns MEWA-registered agricultural holdings with GIS coordinates.

```json
{
  "data": [
    {
      "id": "b2c3d4e5-f6a1-4b2c-9d3e-4f5a6b7c8d9e",
      "client_id": "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
      "name": "حيازة الخرج النموذجية للإبل",
      "holding_number": "MEWA-HOLD-104928",
      "region": "منطقة الرياض",
      "city": "الخرج",
      "address": "طريق حرض، المخطط الزراعي 44",
      "latitude": 24.15,
      "longitude": 47.3167,
      "contact_name": "الشيخ فهد الدوسري",
      "contact_phone": "+966501234567",
      "is_primary": true,
      "notes": "حيازة زراعية مرخصة من وزارة البيئة والمياه والزراعة لتربية سلالات المجاهيم",
      "created_at": "2026-01-20T09:00:00.000Z",
      "updated_at": "2026-03-01T10:00:00.000Z"
    }
  ],
  "pagination": { "limit": 25, "offset": 0, "total": 1 }
}
```

#### `POST /api/v1/holdings`
Scope: `holdings:write`. Header: `Idempotency-Key`.
Registers a new holding linked to a client.

---

### 3. Herds & Count History (القطعان وسجل حركة الرؤوس)

#### `GET /api/v1/herds`
Scope: `herds:read`. Query: `holding_id`, `client_id`, `species`, `purpose`, `status`, `limit`, `offset`, `cursor`.

#### `POST /api/v1/herds`
Scope: `herds:write`. Header: `Idempotency-Key`.
Creates a herd record with initial count and ear-tag / microchip identifiers.

#### `GET /api/v1/herds/:id/history`
Scope: `herds:read`. Query: `from`, `to`, `movement_type`, `limit`, `offset`, `cursor`.
Returns chronological movement history (`birth`, `death`, `slaughter`, `sale`, `purchase`, `transfer`, `correction`, `opening`).

```json
{
  "data": [
    {
      "id": "d4e5f6a1-b2c3-4d4e-bf5a-6b7c8d9e0f1a",
      "herd_id": "c3d4e5f6-a1b2-4c3d-ae4f-5a6b7c8d9e0f",
      "movement_type": "birth",
      "delta": 4,
      "head_count_after": 85,
      "reason": "ولادة موسمية (حيران جديدة في حيازة الخرج)",
      "date": "2026-03-01T10:00:00.000Z",
      "notes": "4 حيران بصحة ممتازة تحت إشراف الطبيب الميداني",
      "created_at": "2026-03-01T10:00:00.000Z"
    }
  ],
  "pagination": { "limit": 25, "offset": 0, "total": 1 }
}
```

---

### 4. Appointments & Mobile Field Visits (المواعيد والزيارات الميدانية)

### `GET /api/v1/appointments`

Scope `appointments:read`. Query: `limit`, `offset`, optional `client_id`,
`patient_id`, `status`, `from`, and `to`. `status` must be one of `scheduled`,
`confirmed`, `checked_in`, `in_exam`, `checked_out`, `no_show`, or `cancelled`.
Date filters must be valid ISO dates (`YYYY-MM-DD`) or timezone-qualified ISO
timestamps and match appointment `start_time`. Date-only filters are interpreted
as UTC calendar-day bounds (`from` starts at `00:00:00.000Z`; `to` ends at
`23:59:59.999Z`).

```json
{
  "data": [
    {
      "id": "…",
      "start_time": "2026-03-01T09:00:00.000Z",
      "end_time": "2026-03-01T09:30:00.000Z",
      "status": "scheduled",
      "client_id": "…",
      "patient_id": "…",
      "doctor_id": "…",
      "type_id": "…",
      "room_id": "…",
      "notes": "Annual exam",
      "created_at": "2026-01-02T03:04:05.000Z",
      "updated_at": "2026-01-02T03:04:05.000Z"
    }
  ],
  "pagination": { "limit": 25, "offset": 0, "total": 1 }
}
```

### `GET /api/v1/appointments/:id`

Scope `appointments:read`. Returns `{ data: <appointment> }` or `404`.

### `POST /api/v1/appointments`

Scope `appointments:write`. Header: `Idempotency-Key`. Body:

```json
{
  "start_time": "2026-03-01T09:00:00.000Z",
  "end_time": "2026-03-01T09:30:00.000Z",
  "client_id": "…",
  "patient_id": "…",
  "doctor_id": "…",
  "type_id": "…",
  "room_id": "…",
  "notes": "Annual exam"
}
```

`start_time`/`end_time` are required timezone-qualified ISO-8601 timestamps
(`end_time` must be after `start_time`); all ids and `notes` are optional. Returns `201` with
`{ data: <appointment> }` and fires the `appointment.created` webhook to any
subscribed endpoints with camelCase appointment fields (see the
[Webhooks](../../README.md#webhooks) section).

#### `GET /api/v1/field-visits`
Scope: `field-visits:read`. Query: `status`, `stage_status`, `from`, `to`, `limit`, `offset`, `cursor`.

#### `GET /api/v1/field-visits/:id`
Scope: `field-visits:read`. Returns field visit record including clinical findings and covered headcount.

#### `POST /api/v1/field-visits`
Scope: `field-visits:write`. Header: `Idempotency-Key`.
Schedules a mobile veterinary unit visit to an agricultural holding or herd.

```json
{
  "client_id": "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
  "holding_id": "b2c3d4e5-f6a1-4b2c-9d3e-4f5a6b7c8d9e",
  "herd_id": "c3d4e5f6-a1b2-4c3d-ae4f-5a6b7c8d9e0f",
  "scheduled_start_time": "2026-03-05T09:00:00+03:00",
  "scheduled_end_time": "2026-03-05T12:00:00+03:00",
  "stage_status": "scheduled",
  "head_count_covered": 85,
  "notes": "فحص دوري وتطعيم لقطيع المجاهيم في حيازة الخرج"
}
```

---

### 5. Services & Catalog (الكتالوج والأسعار وضريبة القيمة المضافة)

#### `GET /api/v1/catalog`
Scope: `catalog:read`. Query: `query`, `item_type`, `status`, `location_id`, `limit`, `offset`, `cursor`.
Returns catalog items with SAR currency, taxable status, and calculated 15% VAT.

```json
{
  "data": [
    {
      "id": "f6a1b2c3-d4e5-4f6a-d12c-8d9e0f1a2b3c",
      "item_type": "service",
      "name": "Field Livestock Preventive Examination",
      "name_ar": "فحص وقائي ميداني لقطيع الإبل والماشية",
      "description": "Comprehensive on-site herd health evaluation and preventive inspection",
      "description_ar": "تقييم سريري شامل لحالة القطيع الصحية في الحيازة",
      "sku": "SRV-FIELD-CAMEL-01",
      "barcode": null,
      "category": "خدمات بيطرية ميدانية",
      "sale_price": 350.0,
      "cost_price": 100.0,
      "currency": "SAR",
      "taxable": true,
      "tax_category": "standard_15",
      "tax_rate": 0.15,
      "is_tax_inclusive": false,
      "status": "active",
      "inventory_tracked": false,
      "stock_quantity": 0,
      "reorder_point": null,
      "sale_unit": "herd",
      "location_id": "11111111-2222-3333-4444-555555555555",
      "created_at": "2026-02-01T08:00:00.000Z",
      "updated_at": "2026-02-01T08:00:00.000Z"
    }
  ],
  "pagination": { "limit": 25, "offset": 0, "total": 1 }
}
```

#### `POST /api/v1/catalog`
Scope: `catalog:write`. Header: `Idempotency-Key`.
Creates a catalog procedure, service, or medication.

---

### 6. Branch Inventory Availability & Batches (المخزون المتوفر والدفعات)

#### `GET /api/v1/inventory/availability`
Scope: `inventory:read`. Query: `branch_id`, `product_id`, `search`, `limit`, `offset`, `cursor`.
Returns aggregated stock quantities by branch, accompanied by active batch breakdowns.

```json
{
  "data": [
    {
      "branch_id": "11111111-2222-3333-4444-555555555555",
      "location_name": "فرع الرياض الرئيسي وعيادة الخرج الميدانية",
      "product_id": "22222222-3333-4444-5555-666666666666",
      "sku": "VET-MED-OXY-20",
      "name": "Oxytetracycline 20% Long Acting 100ml",
      "name_ar": "أوكسي تتراسيكلين 20% طويل المفعول 100 مل",
      "available_quantity": 140,
      "reorder_point": 30,
      "batches": [
        {
          "id": "33333333-4444-5555-6666-777777777777",
          "batch_id": "33333333-4444-5555-6666-777777777777",
          "batch_number": "B-OXY-2026-01",
          "expiration_date": "2027-06-30",
          "quantity": 90,
          "stock_quantity": 90,
          "status": "active",
          "cost_price": 45.0
        }
      ]
    }
  ],
  "pagination": { "limit": 25, "offset": 0, "total": 1 }
}
```

#### `GET /api/v1/inventory/batches`
Scope: `inventory:read`. Query: `productId`, `locationId`, `alertFilter` (`expiring_soon`, `expired`, `low_stock`), `status`, `limit`, `offset`, `cursor`.

#### `POST /api/v1/inventory/batches`
Scope: `inventory:write`. Header: `Idempotency-Key`.
Receives medication batches with expiration date and cost price.

---

### 7. Invoices & 80mm POS Thermal Receipts (الفواتير والإيصالات الحرارية)

#### `GET /api/v1/billing/invoices`
Scope: `billing:read`. Query: `clientId`, `status`, `invoiceType`, `zatcaStatus`, `from`, `to`, `limit`, `offset`, `cursor`.

#### `POST /api/v1/billing/invoices`
Scope: `billing:write`. Header: `Idempotency-Key`.
Issues standard or simplified tax invoices complying with ZATCA Phase 2 guidelines.

#### `GET /api/v1/billing/invoices/:id`
Scope: `billing:read`. Returns `{ data: <invoice_detail> }`.

#### `GET /api/v1/billing/invoices/:id/receipt`
Scope: `billing:read`. Query: `format` (`json` or `html`).
- `format=json` (default): Returns thermal receipt summary, seller/buyer details, totals in SAR, and `zatcaQrPayload` (Base64 TLV string).
- `format=html`: Returns raw printable HTML formatted for standard 80mm ESC/POS thermal printers.

```json
{
  "invoiceId": "44444444-5555-6666-7777-888888888888",
  "invoiceNumber": "INV-2026-0042",
  "status": "paid",
  "isVatRegistered": true,
  "qrCodeStatus": "generated",
  "zatcaQrPayload": "AQ9PcGVuVlBNIFNhdWRpAg8zMTAxMjM0NTY3MDAwMDMDGTIwMjYtMDMtMDFUMTE6MzA6MDArMDM6MDAEBTU3NS4wMAUFNzUuMDA=",
  "receipt": {
    "id": "55555555-6666-7777-8888-999999999999",
    "receipt_number": "REC-2026-0042",
    "invoice_id": "44444444-5555-6666-7777-888888888888",
    "payment_method": "debit_card",
    "amount": 575.0,
    "currency": "SAR",
    "tax": 75.0,
    "receipt_url": "https://api.openvpm.com/api/v1/billing/invoices/44444444-5555-6666-7777-888888888888/receipt",
    "received_at": "2026-03-01T11:32:00+03:00"
  },
  "htmlPreview": "<!DOCTYPE html><html dir=\"rtl\">...</html>"
}
```

---

### 8. Authorized Practice Reports (التقارير المالية والتشغيلية المعتمدة)

#### `GET /api/v1/reports`
Scope: `reports:read`. Query: `type` (`financial`, `inventory`, `field_visits`, `all`), `from`, `to`, `branch_id`.
Generates aggregated summaries bounded in `Asia/Riyadh` timezone.

```json
{
  "data": {
    "date_range": {
      "start_date": "2026-03-01",
      "end_date": "2026-03-31",
      "timezone": "Asia/Riyadh"
    },
    "financial_summary": {
      "currency": "SAR",
      "total_revenue": 143750.0,
      "total_invoiced": 155000.0,
      "total_collected": 143750.0,
      "total_tax": 18750.0,
      "total_outstanding": 11250.0,
      "invoice_count": 168
    },
    "inventory_valuation": {
      "currency": "SAR",
      "total_valuation": 485200.0,
      "total_items_count": 320,
      "total_batches_count": 540,
      "low_stock_items_count": 14,
      "expired_items_count": 0
    },
    "field_visits_aggregates": {
      "total_visits": 42,
      "completed_visits": 38,
      "cancelled_visits": 1,
      "scheduled_visits": 3,
      "total_heads_covered": 3570,
      "average_heads_per_visit": 93.9
    },
    "generated_at": "2026-03-31T23:59:59.000Z"
  }
}
```

---

### 9. Patients & Clinical SOAP Notes

#### `GET /api/v1/patients`
Scope: `patients:read`. Query: `limit`, `offset`, optional `client_id`.
Species are normalized to integrator-friendly values (`dog`, `cat`, `bird`,
`rabbit`, `reptile`, `horse`, `other`) and the internal sex enum is split into
`sex` (`male`/`female`/`unknown`) + `neutered` (boolean | null).

#### `GET /api/v1/patients/:id`
Scope: `patients:read`. Returns `{ data: <patient> }` or `404`.

### `POST /api/v1/soap-notes`
Scope `records:write`. Create an immediately finalized, immutable SOAP note
from an external AI scribe. The clinician should review the content before the
integration submits it. Body:

```json
{
  "patient_id": "77777777-8888-9999-0000-111111111111",
  "appointment_id": "66666666-7777-8888-9999-000000000000",
  "author_id": "99999999-8888-7777-6666-555555555555",
  "subjective": "فحص دوري للخيل ظبيان، المربي يطلب فحص حوافر وتأكيد موعد التطعيم",
  "objective": "درجة الحرارة: 38.0 مئوية، النبض: 36، التنفس: 12، لا توجد عرج أو التهابات",
  "assessment": "الحالة العامة ممتازة، جاهز للمشاركة في فعاليات القدرة والتحمل",
  "plan": "إعطاء تطعيم الإنفلونزا والتيتانوس، وإعادة الفحص بعد 6 أشهر",
  "source": "scribenote"
}
```

`patient_id`, `appointment_id`, and `source` are required. The appointment must
belong to the same patient/practice and be an active in-exam appointment whose
clinical closeout has not been finalized. `author_id` is optional when the
appointment has an assigned doctor; otherwise it must identify an active admin
or veterinarian in the authenticated practice. At least one SOAP section must
contain clinical text. Returns `201` with `{ data: <soap_note> }` and fires the
`soap_note.created` webhook. Returns `409` if the encounter already has a saved
SOAP draft or an effective finalized SOAP note; integrations must not treat
this endpoint as an editable draft workflow.

---

### 10. OpenVPM Practice AI Agent

### `POST /api/v1/agent`
Scope `agent:run`. Run the OpenVPM Agent over the API, scoped to the key's
practice. Body:

```json
{
  "instruction": "Which patients are overdue for vaccinations?",
  "allow_writes": false
}
```

`instruction` must contain non-whitespace text and is trimmed before the agent
runs. `allow_writes` (default `false`) gates write tools such as booking
appointments and recording vitals. Requests with
`allow_writes: true` also require `agent:write`; when the agent invokes a write
tool, the key must also carry that tool's resource scope, such as
`appointments:write` for booking or `records:write` for vitals. Returns
`{ data: { text, toolCalls, iterations, stopReason } }`, where `toolCalls`
traces every tool the agent invoked. On OpenVPM Cloud, a card-free trial
returns `403` until billing setup is confirmed by the signed Stripe Checkout
webhook; adding a card does not end the free trial. Returns `503` if the
configured model provider is unavailable (Vertex AI workload identity settings
for hosted Gemini, or `ANTHROPIC_API_KEY` for an explicit Claude model).

# OpenVPM Webhooks API Reference & Integration Guide

OpenVPM provides a secure, resilient, event-driven webhook architecture that delivers real-time notifications when events happen across your veterinary practice. Integrators use webhooks to automate mobile veterinary field dispatches, sync ZATCA electronic tax invoices, trigger SMS client reminders, track farm and camel herd livestock movements, and synchronize inventory stock levels across branches.

---

## Architecture & Delivery Model

### Transactional Outbox Pattern
OpenVPM uses the **Transactional Outbox Pattern** to guarantee reliable delivery:
1. **Atomic Persistence**: When a domain event occurs (such as an appointment reschedule or invoice issuance), the event record is inserted into the `webhook_outbox` table in the **same database transaction** as the entity change.
2. **Rollback Isolation**: If the domain transaction aborts or rolls back, no webhook outbox record is created, and no webhook is ever dispatched.
3. **Asynchronous Dispatch**: The background outbox processor polls and delivers pending events with dedicated timeout handling (10,000ms), DNS rebinding checks, and rate limits.
4. **Crash Recovery**: If an outbox worker crashes while processing deliveries, in-flight jobs with expired leases are automatically recovered and redelivered.

```
┌─────────────────────────────────────────────────────────────┐
│                      Practice Domain DB                     │
│  ┌───────────────────────┐       ┌───────────────────────┐  │
│  │ Domain Mutation Tx    │ ───►  │ Webhook Outbox Table  │  │
│  │ (Appointment/Invoice) │       │ (Atomic with Domain)  │  │
│  └───────────────────────┘       └──────────┬────────────┘  │
└─────────────────────────────────────────────┼───────────────┘
                                              │ (Polling / Lease)
                                              ▼
                                 ┌─────────────────────────┐
                                 │ Outbox Dispatcher Worker│
                                 └────────────┬────────────┘
                                              │
                      ┌───────────────────────┼───────────────────────┐
                      │ (v2 HMAC Signature)   │ (Retry Backoff)       │ (SSRF Filter)
                      ▼                       ▼                       ▼
           ┌──────────────────────┐┌──────────────────────┐┌──────────────────────┐
           │ Third-Party Receiver ││  n8n Automation Hub  ││ ERP / Accounting Sys │
           └──────────────────────┘└──────────────────────┘└──────────────────────┘
```

### At-Least-Once Delivery Guarantee
Because webhooks travel over public networks subject to intermittent packet loss, server restarts, and timeouts, OpenVPM guarantees **at-least-once delivery**:
- A delivery is considered successful when your endpoint returns an HTTP status code in the `2xx` range (e.g. `200 OK`, `202 Accepted`).
- If your endpoint returns a non-2xx status or times out (> 10s), OpenVPM retries delivery up to **5 times** using exponential backoff with randomized jitter (e.g., ~5s, ~15s, ~45s, ~2m, ~5m).
- **Integrator Requirement**: Receivers **must be idempotent**. A network glitch may cause an event to be delivered more than once. Use the unique event identifier (`X-Webhook-Event-Id` or `X-Webhook-Idempotency-Key`) to detect duplicates and skip side-effects.

---

## Webhook Headers & Payload Envelope

Every webhook request sent by OpenVPM is an HTTP `POST` request with a JSON body and standard security headers.

### HTTP Headers

| Header | Description | Example |
| :--- | :--- | :--- |
| `Content-Type` | Payload serialization format | `application/json` |
| `X-Webhook-Event` | Domain event identifier | `appointment.rescheduled` |
| `X-Webhook-Event-Id` | Unique, stable identifier for this event instance (persists across retries) | `evt_01HXYZ883019AB24CDE` |
| `X-Webhook-Idempotency-Key` | Cryptographic deduplication key: `sha256(eventId + webhookId)` | `9f83c18b76a084c8d5d...` |
| `X-Webhook-Timestamp` | Unix epoch timestamp in seconds when the webhook was signed | `1772635200` |
| `X-Webhook-Signature-V2` | **v2 HMAC-SHA256 signature** computed over `${timestamp}.${rawBody}` | `v2=a3c4f7b28...` |
| `X-Webhook-Signature` | **v1 HMAC-SHA256 signature** computed over raw body (backward compatible) | `9b8a1c72e...` |

### JSON Payload Structure

```json
{
  "id": "evt_01HXYZ883019AB24CDE",
  "event": "appointment.rescheduled",
  "timestamp": "2026-03-05T14:30:00.000Z",
  "data": {
    "id": "appt_9001",
    "patientId": "pet_camel_01",
    "clientId": "client_fahad_01",
    "previousScheduledAt": "2026-03-05T09:00:00.000Z",
    "newScheduledAt": "2026-03-05T14:30:00.000Z",
    "reason": "Client requested afternoon timing due to farm logistics",
    "status": "rescheduled"
  }
}
```

---

## Event Catalog

OpenVPM supports 22 core domain events covering veterinary practice workflows:

| Domain | Event Name | Description |
| :--- | :--- | :--- |
| **Appointments** | `appointment.created` | New clinical or field appointment scheduled |
| | `appointment.checked_in` | Patient/client marked as arrived at branch |
| | `appointment.rescheduled` | Appointment date or time slot modified |
| | `appointment.cancelled` | Appointment cancelled with reason code |
| **Clients & Patients** | `client.created` | New client/breeder profile registered |
| | `patient.created` | New animal or herd patient record registered |
| **Clinical Records** | `soap_note.created` | Clinical SOAP note finalized by veterinarian |
| | `vaccination.recorded` | Vaccination administered and logged with batch info |
| | `problem.created` | Clinical condition or problem added to animal record |
| | `procedure.created` | Clinical or surgical procedure recorded |
| **Prescriptions** | `prescription.created` | New medication prescription created |
| | `prescription.refill_dispensed` | Prescription medication dispensed by pharmacy |
| | `prescription.refill_authorized` | Veterinarian authorized an external refill |
| | `prescription.completed` | Prescription regimen completed |
| | `prescription.cancelled` | Prescription cancelled |
| | `prescription.expired` | Prescription valid duration passed |
| **Diagnostics & Labs** | `lab_result.created` | Lab result finalized (*sanitized: findings stripped*) |
| **Field Operations** | `visit.completed` | Mobile veterinary unit completed a farm/holding visit |
| **Inventory** | `inventory.level_changed` | Branch inventory stock level adjusted or deducted |
| **Billing & ZATCA** | `invoice.issued` | Tax invoice issued and submitted for ZATCA Phase 2 |
| | `invoice.paid` | Invoice marked fully paid |
| | `payment.settled` | Payment transaction settled via Mada/Visa/Cash |

---

## Cryptographic Signature Verification

All webhook requests carry digital HMAC signatures so receivers can verify the authenticity and integrity of payloads. OpenVPM supports both **v2** (timestamped) and **v1** (legacy) signatures.

> [!IMPORTANT]
> **Verify Signatures on Raw Bytes!**
> Never parse the JSON body into an object before signature verification. JSON parsers reorder keys, normalize whitespace, and alter Unicode escapes, which changes byte representations and breaks HMAC verification. Always read the raw request stream into a byte buffer.

### Verification Algorithm (v2 Specification)

1. Extract `X-Webhook-Signature-V2` and `X-Webhook-Timestamp`.
2. Parse `X-Webhook-Timestamp` as an integer Unix epoch (seconds).
3. **Check Replay Tolerance**: Compute `drift = Math.abs(currentUnixSeconds - timestamp)`. If `drift > 300` (5 minutes), **reject with HTTP 401 Unauthorized** to protect against replay attacks.
4. Normalize incoming signature: strip the `v2=` or `sha256=` prefix.
5. Construct the payload byte sequence:
   $$\text{signedPayload} = \text{timestamp} + \text{"."} + \text{rawBodyBytes}$$
6. Compute HMAC-SHA256 of `signedPayload` using your webhook secret:
   $$\text{expectedSignature} = \text{HMAC-SHA256}(\text{signedPayload}, \text{secret})$$
7. Compare `incomingSignature` with `expectedSignature` using **constant-time comparison** (`crypto.timingSafeEqual`) to prevent timing side-channel attacks.
8. If active secret does not match and you have configured a `previousSecret` (during secret rotation), repeat comparison against `previousSecret`.

### Verification Algorithm (v1 Backward Compatibility)

1. Extract `X-Webhook-Signature`.
2. Compute HMAC-SHA256 directly over raw body bytes:
   $$\text{expectedSignature} = \text{HMAC-SHA256}(\text{rawBodyBytes}, \text{secret})$$
3. Compare using constant-time comparison against active and previous secrets.

---

## Zero-Downtime Secret Rotation

To ensure operational security without breaking running webhook integrations, OpenVPM supports **dual-secret rotation**:

```
 ┌──────────────────────────────────────────────────────────────┐
 │                     Secret Rotation Flow                     │
 └──────────────────────────────────────────────────────────────┘
               │
               ▼  1. Admin clicks "Rotate Secret" in Settings
 ┌──────────────────────────────────────────────────────────────┐
 │  activeSecret  ──► moves to ──► previousSecret (Grace Period)│
 │  newSecret     ──► becomes ──► activeSecret                  │
 └──────────────────────────────────────────────────────────────┘
               │
               ▼  2. Dispatcher sends signatures with new secret
 ┌──────────────────────────────────────────────────────────────┐
 │  Receiver verifies against:                                  │
 │    a) activeSecret (succeeds once receiver is updated)       │
 │    b) previousSecret (succeeds while receiver is updating)   │
 └──────────────────────────────────────────────────────────────┘
               │
               ▼  3. After grace period expires
 ┌──────────────────────────────────────────────────────────────┐
 │  previousSecret is cleared. Active secret is now permanent.  │
 └──────────────────────────────────────────────────────────────┘
```

Receivers should support secret rotation by accepting an array or pair of secrets:
```typescript
function verifyWithRotation(rawBody: Buffer, headers: Headers, secrets: { active: string; previous?: string }) {
  // 1. Try active secret
  let result = verifySignature(rawBody, headers, secrets.active);
  if (result.valid) return { valid: true, usedPrevious: false };

  // 2. Fall back to previous secret if configured
  if (secrets.previous) {
    result = verifySignature(rawBody, headers, secrets.previous);
    if (result.valid) return { valid: true, usedPrevious: true };
  }

  return { valid: false, error: "Signature mismatch against active and rotated secrets." };
}
```

---

## Idempotency & Deduplication

Because delivery is at-least-once, your webhook endpoint may receive identical events multiple times (e.g. if the receiver took 10.1s to answer and the dispatcher timed out and retried).

### Deduplication Rules:
1. Every event has a globally unique `id` (e.g. `evt_01HXYZ...`) and header `X-Webhook-Event-Id`.
2. The header `X-Webhook-Idempotency-Key` contains a deterministic hash: `sha256(eventId + webhookId)`.
3. Store processed IDs in a fast deduplication cache (e.g. Redis `SETNX` with a 24-hour TTL, or database unique constraint).
4. When a duplicate ID is detected:
   - **Return HTTP 200 OK immediately**. This informs OpenVPM that the message was received and halts further retries.
   - **Do not execute business actions** (such as charging a card, dispensing inventory, or printing duplicate receipts).

---

## Out-of-Order Sequencing Handling

In distributed veterinary workflows, events for the same entity may arrive out of order due to concurrent worker threads or retry backoffs. For example:
1. `appointment.created` (timestamp `10:00:00`)
2. `appointment.rescheduled` (timestamp `10:05:00`) arrives **before** a delayed retry of `appointment.created`.

### Sequencing Safeguard:
Track the latest event timestamp per entity (`${entityType}:${entityId}`):
```typescript
const entityKey = `${event.data.entityType || event.event.split('.')[0]}:${event.data.id}`;
const incomingTime = new Date(event.timestamp).getTime();
const lastSeenTime = await redis.get(`seq:${entityKey}`);

if (lastSeenTime && incomingTime < Number(lastSeenTime)) {
  console.warn(`[Out-of-Order] Discarding stale event ${event.id} for ${entityKey}`);
  // Acknowledge with 200 OK to stop retries, but skip mutations
  return res.status(200).json({ status: "out_of_order_acknowledged" });
}

await redis.set(`seq:${entityKey}`, incomingTime);
// Proceed with normal processing...
```

---

## SSRF & Network Security Rules

OpenVPM enforces strict **Server-Side Request Forgery (SSRF)** protection when dispatching webhooks:

### Prohibited Target Networks (Always Rejected in Production):
- **Private IP Ranges (RFC 1918)**:
  - `10.0.0.0/8`
  - `172.16.0.0/12`
  - `192.168.0.0/16`
- **Loopback & Local Addresses**:
  - `127.0.0.0/8`, `localhost`, `::1`
- **Link-Local & Cloud Metadata Addresses**:
  - `169.254.0.0/16` (including `169.254.169.254` AWS/GCP/Azure instance metadata)
  - `metadata.google.internal`
- **Redirects & DNS Rebinding**:
  - HTTP redirects are disabled on webhook deliveries to prevent redirecting into protected internal networks.
  - Webhook delivery URLs are validated before DNS lookup and re-verified against resolved IP addresses.

### Restricted Local Test Network Allowlist:
For local development and testing with tools like n8n or the mock receiver:
- Only when explicitly enabled via test environment options (`allowTestNetwork: true` or `NODE_ENV === 'test'`), targets on `127.0.0.1` on designated test ports (e.g. `5678`) are allowed.
- Public cloud instances and production environments **never** permit test network overrides.

---

## Privacy by Design & Payload Sanitization

In compliance with veterinary data privacy best practices and Saudi Personal Data Protection Law (PDPL):
1. **Lab Result Privacy (`lab_result.created`)**:
   - Webhook payloads **never include raw clinical diagnostic findings or detailed laboratory report bodies**.
   - Payloads contain only metadata: patient ID, lab order ID, test panel code, and completion timestamps.
   - Authorized integrators must query the authenticated REST API (`/api/v1/lab-orders/{id}`) with explicit `lab-orders:read` scopes to retrieve diagnostic details.
2. **National ID / Iqama Sanitization**:
   - National identification numbers (`nationalId`, `iqamaNumber`, `idNumber`) are sanitized/redacted from all general webhook payloads.

---

## Starter Toolkits & Executable Artifacts

OpenVPM provides pre-built, tested toolkits to jumpstart your webhook integration:

### 1. Ready-to-Run n8n Automation Workflow
The workflow file [n8n-workflow-openvpm.json](file:///c:/Users/SER5/Documents/github/openvpm-v1/docs/api/n8n-workflow-openvpm.json) contains a complete, production-ready n8n workflow implementing:
- Webhook trigger endpoint with raw-body capture.
- Cryptographic v1 & v2 HMAC signature verification with 300s timestamp tolerance.
- Static data idempotency engine for duplicate filtering.
- Entity sequencing guard for out-of-order event protection.
- Automated routing for ZATCA invoices, MEWA holdings, and inventory alerts.

To import:
1. Open n8n → Workflows → **Import from File**.
2. Select `docs/api/n8n-workflow-openvpm.json`.
3. Set environment variables `OPENVPM_WEBHOOK_SECRET` and `OPENVPM_API_KEY`.

### 2. Standalone Mock Webhook Receiver Script
The script [mock-webhook-receiver.ts](file:///c:/Users/SER5/Documents/github/openvpm-v1/scripts/mock-webhook-receiver.ts) is a lightweight, zero-dependency Node.js HTTP server and testing harness:

```bash
# 1. Run the local mock receiver server (port 5678):
pnpm --filter @openpims/db exec tsx ../../scripts/mock-webhook-receiver.ts

# 2. Run the automated 9-point acceptance test suite:
pnpm --filter @openpims/db exec tsx ../../scripts/mock-webhook-receiver.ts --test

# 3. Dispatch synthetic signed test events to a running receiver or n8n:
pnpm --filter @openpims/db exec tsx ../../scripts/mock-webhook-receiver.ts --send-samples http://127.0.0.1:5678/webhook
```

---

## Receiver Reference Implementations

### Node.js / Express (TypeScript)

```typescript
import express from "express";
import crypto from "crypto";

const app = express();
const ACTIVE_SECRET = process.env.OPENVPM_WEBHOOK_SECRET!;
const PREVIOUS_SECRET = process.env.OPENVPM_WEBHOOK_PREVIOUS_SECRET;

// IMPORTANT: Capture raw body buffer for HMAC verification
app.post(
  "/api/webhooks/openvpm",
  express.raw({ type: "application/json" }),
  (req, res) => {
    const rawBodyBuffer = req.body as Buffer;
    const rawBodyStr = rawBodyBuffer.toString("utf8");

    const v2Sig = req.headers["x-webhook-signature-v2"] as string;
    const timestamp = req.headers["x-webhook-timestamp"] as string;
    const eventId = req.headers["x-webhook-event-id"] as string;

    // 1. Check timestamp tolerance (<= 300s)
    const tsInt = parseInt(timestamp, 10);
    const now = Math.floor(Date.now() / 1000);
    if (!tsInt || Math.abs(now - tsInt) > 300) {
      return res.status(401).json({ error: "Timestamp tolerance exceeded" });
    }

    // 2. Verify v2 signature
    const signedPayload = `${tsInt}.${rawBodyStr}`;
    let incomingHex = v2Sig.replace(/^v2=/, "");

    const expectedSig = crypto
      .createHmac("sha256", ACTIVE_SECRET)
      .update(signedPayload)
      .digest("hex");

    const isValid = crypto.timingSafeEqual(
      Buffer.from(incomingHex, "hex"),
      Buffer.from(expectedSig, "hex")
    );

    if (!isValid) {
      return res.status(401).json({ error: "Invalid HMAC signature" });
    }

    // 3. Parse JSON & process
    const event = JSON.parse(rawBodyStr);
    console.log(`Received verified event: ${event.event} (${eventId})`);

    // Acknowledge receipt
    res.status(200).json({ status: "acknowledged", eventId });
  }
);

app.listen(5678, () => console.log("Receiver running on port 5678"));
```

### Python (FastAPI)

```python
import hmac
import hashlib
import time
import os
from fastapi import FastAPI, Request, HTTPException

app = FastAPI()
SECRET = os.getenv("OPENVPM_WEBHOOK_SECRET", "").encode("utf-8")

@app.post("/api/webhooks/openvpm")
async def receive_webhook(request: Request):
    raw_body = await request.body()
    v2_sig = request.headers.get("X-Webhook-Signature-V2", "")
    timestamp = request.headers.get("X-Webhook-Timestamp", "")

    # 1. Verify timestamp tolerance (<= 300 seconds)
    try:
        ts_int = int(timestamp)
    except ValueError:
        raise HTTPException(status_code=401, detail="Invalid timestamp")

    if abs(int(time.time()) - ts_int) > 300:
        raise HTTPException(status_code=401, detail="Timestamp tolerance exceeded")

    # 2. Verify HMAC signature
    incoming_hex = v2_sig.removeprefix("v2=")
    signed_payload = f"{ts_int}.".encode("utf-8") + raw_body
    expected_hex = hmac.new(SECRET, signed_payload, hashlib.sha256).hexdigest()

    if not hmac.compare_digest(incoming_hex, expected_hex):
        raise HTTPException(status_code=401, detail="Signature verification failed")

    # 3. Process event safely
    event_data = await request.json()
    return {"status": "processed", "id": event_data.get("id")}
```

---

## Testing & Verifying Deliveries in OpenVPM

Practice administrators can inspect and test webhook subscriptions directly within OpenVPM:
1. Navigate to **Settings → Webhooks**.
2. **Subscriptions Tab**: View active webhooks, subscribed domain event badges, reveal current signing secret, or trigger **Rotate Secret**.
3. **Delivery Logs Tab**: Inspect the last 50 deliveries including HTTP response codes, response latency (ms), attempt counters, and error summaries.
4. **Manual Replay**: Click the **Replay** button next to any delivery to trigger an immediate, idempotent redelivery of the original event using its stable `eventId`.

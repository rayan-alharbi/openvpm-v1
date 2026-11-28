import { describe, expect, it } from "vitest";
import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  ALL_ROLES,
  USER_ROLES,
  LEGACY_ROLES,
  ENHANCED_ROLES,
  ROLE_HIERARCHY,
  ROLE_LABELS_AR,
  ROLE_LABELS_EN,
  ROLE_PERMISSIONS,
  ROLE_UPGRADE_MAP,
  hasPermission,
  isRoleAtLeast,
  isValidRole,
  isCashierRestrictedFromClinical,
  canAccessClinicalRecords,
  canMutateClinicalRecords,
  isLocationBound,
  canAccessBranch,
  assertBranchAccess,
  resolveRoleWithFallback,
  type UserRole,
  type Permission,
} from "@/lib/roles-config";
import {
  canImportLabAttachment,
  assertCanImportLabAttachment,
  canApproveLabAttachment,
  assertCanApproveLabAttachment,
  LabAttachmentSecurityError,
} from "@/lib/lab/attachment-security";
import {
  signWebhookPayloadV1,
  signWebhookPayloadV2,
  verifyWebhookSignatureV1,
  verifyWebhookSignatureV2,
  normalizeSecrets,
  DEFAULT_TOLERANCE_SECONDS,
} from "@/lib/webhook-crypto";
import {
  computeWebhookIdempotencyKey,
  computeBackoffDelayMs,
  WEBHOOK_DELIVERY_TIMEOUT_MS,
  WEBHOOK_PAYLOAD_MAX_BYTES,
  WEBHOOK_MAX_ATTEMPTS,
  WEBHOOK_LEASE_TIMEOUT_MS,
  WEBHOOK_BACKOFF_BASE_MS,
  WEBHOOK_BACKOFF_MAX_MS,
} from "@/lib/webhook-dispatcher";
import {
  API_SCOPES,
  API_KEY_PREFIX,
  extractApiKey,
  hasScope,
  apiScopeCanMutate,
  apiScopesHaveValidDependencies,
  type ApiScope,
} from "@/lib/api-auth";
import {
  validateTenantAccess,
  TenantMismatchError,
  loadMcpContextFromEnv,
  createMcpContextFromHeaders,
  type McpAuthContext,
} from "@/lib/mcp/context";
import {
  validateBearerToken,
  DEFAULT_MCP_ISSUER,
  DEFAULT_MCP_AUDIENCE,
} from "@/lib/mcp/transports/http";

describe("Saudi Clinic Staff Roles RBAC Smoke Suite", () => {
  // =========================================================================
  // 1. Role: lab_tech (Laboratory Technician)
  // =========================================================================
  describe("Role: lab_tech (فني مختبر)", () => {
    const role: UserRole = "lab_tech";

    it("verifies lab_tech role metadata, ranking and localization", () => {
      expect(isValidRole(role)).toBe(true);
      expect(ALL_ROLES).toContain(role);
      expect(ENHANCED_ROLES).toContain(role);
      expect(ROLE_LABELS_AR[role]).toBe("فني مختبر");
      expect(ROLE_LABELS_EN[role]).toBe("Laboratory Technician");
      expect(ROLE_HIERARCHY[role]).toBe(40);
      expect(isRoleAtLeast(role, "front_desk")).toBe(true);
      expect(isRoleAtLeast(role, "cashier")).toBe(true);
      expect(isRoleAtLeast(role, "veterinarian")).toBe(false);
    });

    it("GRANTS access to lab orders, test results, specimen records, and clinical attachments", () => {
      // 1. Can access and create lab orders
      expect(hasPermission(role, "lab.orders.read")).toBe(true);
      expect(hasPermission(role, "lab.orders.create")).toBe(true);

      // 2. Can enter and review diagnostic lab results
      expect(hasPermission(role, "lab.results.enter")).toBe(true);

      // 3. Can view inventory supplies (reagents, specimen tubes)
      expect(hasPermission(role, "inventory.read")).toBe(true);

      // 4. Can upload / import lab clinical report attachments (PDFs)
      expect(canImportLabAttachment("lab_tech")).toBe(true);
      expect(() => assertCanImportLabAttachment("lab_tech")).not.toThrow();
    });

    it("DENIES access to billing, invoices, and POS shift operations", () => {
      // Denied billing & invoice operations
      expect(hasPermission(role, "billing.invoices.read")).toBe(false);
      expect(hasPermission(role, "billing.invoices.create")).toBe(false);
      expect(hasPermission(role, "billing.zatca.submit")).toBe(false);

      // Denied POS shift operations
      expect(hasPermission(role, "pos.shifts.open")).toBe(false);
      expect(hasPermission(role, "pos.shifts.close")).toBe(false);
      expect(hasPermission(role, "pos.checkout")).toBe(false);
      expect(hasPermission(role, "pos.discounts.standard")).toBe(false);
      expect(hasPermission(role, "pos.discounts.override")).toBe(false);
      expect(hasPermission(role, "pos.refunds.request")).toBe(false);
      expect(hasPermission(role, "pos.refunds.approve")).toBe(false);
    });

    it("DENIES clinical authority (diagnosis signoff, prescription authoring, medical exam mutation)", () => {
      expect(canMutateClinicalRecords(role)).toBe(false);
      expect(hasPermission(role, "clinical.records.write")).toBe(false);
      expect(hasPermission(role, "clinical.soap.sign")).toBe(false);
      expect(hasPermission(role, "clinical.prescriptions.create")).toBe(false);
      expect(hasPermission(role, "clinical.prescriptions.dispense")).toBe(false);

      // Denied clinical sign-off / approval of attachments (requires veterinarian or admin)
      expect(canApproveLabAttachment({ role: "lab_tech" })).toBe(false);
      expect(() =>
        assertCanApproveLabAttachment({ role: "lab_tech" })
      ).toThrowError(LabAttachmentSecurityError);
    });
  });

  // =========================================================================
  // 2. Role: receptionist / front_desk (Front Desk / Receptionist)
  // =========================================================================
  describe("Role: receptionist / front_desk (موظف استقبال)", () => {
    const role: UserRole = "front_desk";

    it("verifies receptionist alias resolution and metadata", () => {
      expect(resolveRoleWithFallback("receptionist")).toBe("front_desk");
      expect(ROLE_UPGRADE_MAP.receptionist).toBe("front_desk");
      expect(isValidRole("front_desk")).toBe(true);
      expect(ROLE_LABELS_AR.front_desk).toBe("موظف استقبال");
      expect(ROLE_LABELS_EN.front_desk).toContain("Receptionist");
      expect(ROLE_HIERARCHY.front_desk).toBe(30);
    });

    it("GRANTS access to view schedule, create appointments, check in patients/breeders, and create draft visits", () => {
      // 1. Can view schedule and appointment slots
      expect(hasPermission(role, "appointments.read")).toBe(true);

      // 2. Can create/book new appointments
      expect(hasPermission(role, "appointments.book")).toBe(true);

      // 3. Can manage appointments, check in patients/breeders, and draft ambulatory visits
      expect(hasPermission(role, "appointments.manage")).toBe(true);

      // 4. Can read inventory catalog items to view availability
      expect(hasPermission(role, "inventory.read")).toBe(true);

      // 5. Can attach intake documentation
      expect(canImportLabAttachment("receptionist")).toBe(true);
      expect(canImportLabAttachment("front_desk")).toBe(true);
    });

    it("DENIES access to dispensing controlled inventory batches, clinical diagnosis signoff, and financial shift closures", () => {
      // 1. DENIED dispensing controlled medication batches
      expect(hasPermission(role, "clinical.prescriptions.dispense")).toBe(false);

      // 2. DENIED clinical diagnosis signoff and SOAP signoff
      expect(hasPermission(role, "clinical.soap.sign")).toBe(false);
      expect(hasPermission(role, "clinical.records.write")).toBe(false);
      expect(canMutateClinicalRecords(role)).toBe(false);

      // 3. DENIED financial shift closures (closing registers and cash reconciliation)
      expect(hasPermission(role, "pos.shifts.close")).toBe(false);

      // 4. DENIED inventory manual adjustments and warehouse batch transfers
      expect(hasPermission(role, "inventory.adjust")).toBe(false);
      expect(hasPermission(role, "inventory.transfer")).toBe(false);

      // 5. DENIED approving refunds or overriding discounts beyond standard limit
      expect(hasPermission(role, "pos.discounts.override")).toBe(false);
      expect(hasPermission(role, "pos.refunds.approve")).toBe(false);

      // 6. DENIED approving clinical lab attachments
      expect(canApproveLabAttachment({ role: "front_desk" })).toBe(false);
      expect(() =>
        assertCanApproveLabAttachment({ role: "front_desk" })
      ).toThrowError(LabAttachmentSecurityError);
    });
  });

  // =========================================================================
  // 3. Role: cashier (Cashier / POS Operator)
  // =========================================================================
  describe("Role: cashier (كاشير / صراف)", () => {
    const role: UserRole = "cashier";

    it("verifies cashier role metadata, ranking and segregation definitions", () => {
      expect(isValidRole(role)).toBe(true);
      expect(ALL_ROLES).toContain(role);
      expect(ENHANCED_ROLES).toContain(role);
      expect(ROLE_LABELS_AR[role]).toBe("كاشير / صراف");
      expect(ROLE_LABELS_EN[role]).toBe("Cashier");
      expect(ROLE_HIERARCHY[role]).toBe(25);

      // Segregation flag check
      expect(isCashierRestrictedFromClinical(role)).toBe(true);
      expect(isCashierRestrictedFromClinical("veterinarian")).toBe(false);
      expect(isCashierRestrictedFromClinical("admin")).toBe(false);
    });

    it("GRANTS access to open/close shifts, take POS payments, issue ZATCA receipts, and issue partial refunds", () => {
      // 1. Can open POS register shifts with starting cash float
      expect(hasPermission(role, "pos.shifts.open")).toBe(true);

      // 2. Can close POS register shifts with cash count reconciliation
      expect(hasPermission(role, "pos.shifts.close")).toBe(true);

      // 3. Can take POS payments (cash, card Mada/Visa, split tender)
      expect(hasPermission(role, "pos.checkout")).toBe(true);

      // 4. Can issue ZATCA compliant invoices and receipts
      expect(hasPermission(role, "billing.invoices.create")).toBe(true);
      expect(hasPermission(role, "billing.invoices.read")).toBe(true);

      // 5. Can initiate partial refunds and credit note requests
      expect(hasPermission(role, "pos.refunds.request")).toBe(true);

      // 6. Can apply standard front-line discounts
      expect(hasPermission(role, "pos.discounts.standard")).toBe(true);
    });

    it("DENIES access to editing medical notes, altering lab records, or changing veterinary clinical data", () => {
      // 1. STRICTLY DENIED access to clinical records, examinations, and medical charts
      expect(canAccessClinicalRecords(role)).toBe(false);
      expect(canMutateClinicalRecords(role)).toBe(false);
      expect(hasPermission(role, "clinical.records.read")).toBe(false);
      expect(hasPermission(role, "clinical.records.write")).toBe(false);

      // 2. STRICTLY DENIED access to lab records, orders, and results
      expect(hasPermission(role, "lab.orders.read")).toBe(false);
      expect(hasPermission(role, "lab.orders.create")).toBe(false);
      expect(hasPermission(role, "lab.results.enter")).toBe(false);

      // 3. STRICTLY DENIED from signing clinical diagnoses or SOAP records
      expect(hasPermission(role, "clinical.soap.sign")).toBe(false);
      expect(hasPermission(role, "clinical.prescriptions.create")).toBe(false);
      expect(hasPermission(role, "clinical.prescriptions.dispense")).toBe(false);

      // 4. Cannot independently override discounts (> 10%) or approve refunds without manager/admin
      expect(hasPermission(role, "pos.discounts.override")).toBe(false);
      expect(hasPermission(role, "pos.refunds.approve")).toBe(false);

      // 5. Cannot access inventory adjustments or warehouse receiving
      expect(hasPermission(role, "inventory.adjust")).toBe(false);
      expect(hasPermission(role, "inventory.receive")).toBe(false);
      expect(hasPermission(role, "inventory.transfer")).toBe(false);
    });

    it("asserts multi-location scoping prevents cross-branch access for cashier", () => {
      const branchA = "branch-riyadh-001";
      const branchB = "branch-jeddah-002";
      const cashierA = { role: "cashier" as UserRole, locationId: branchA };

      expect(isLocationBound(cashierA)).toBe(true);
      expect(canAccessBranch(cashierA, branchA)).toBe(true);
      expect(canAccessBranch(cashierA, branchB)).toBe(false);
      expect(canAccessBranch(cashierA, null)).toBe(false);

      expect(() => assertBranchAccess(cashierA, branchA)).not.toThrow();
      expect(() => assertBranchAccess(cashierA, branchB)).toThrow(/Access denied/);
    });
  });
});

describe("Webhook Outbox & Delivery Verification Suite", () => {
  const secretKey = "whsec_saudi_prod_secret_key_999";
  const rotatedSecretKey = "whsec_saudi_rotated_previous_key_111";
  const sampleEvent = "appointment.scheduled";
  const sampleEventId = "evt_01JDJ5K7M6M9G4X8QZ1W9TR0AB";
  const sampleWebhookId = "whk_77777777-8888-9999-aaaa-bbbbbbbbbbbb";
  const samplePayload = {
    id: "appt_saudi_001",
    practiceId: "11111111-1111-4000-8000-111111111111",
    client: {
      name: "سالم الشمري",
      phone: "+966551234567",
    },
    patient: {
      name: "شاهين",
      species: "camel",
    },
    timing: "2026-11-25T10:00:00+03:00",
  };
  const rawBody = JSON.stringify(samplePayload);

  // =========================================================================
  // Webhook HMAC SHA256 Signing
  // =========================================================================
  describe("HMAC SHA256 Signing & Verification", () => {
    it("signs webhook_outbox events with HMAC SHA256 v1 hex signature", () => {
      const signature = signWebhookPayloadV1(rawBody, secretKey);

      expect(typeof signature).toBe("string");
      expect(signature).toHaveLength(64);
      expect(/^[0-9a-f]{64}$/.test(signature)).toBe(true);

      // Verify signature manually with crypto
      const expected = createHmac("sha256", secretKey).update(rawBody).digest("hex");
      expect(signature).toBe(expected);

      // Verify using verifyWebhookSignatureV1
      expect(verifyWebhookSignatureV1(rawBody, secretKey, signature)).toBe(true);
      expect(verifyWebhookSignatureV1(rawBody, secretKey, `sha256=${signature}`)).toBe(true);
    });

    it("signs webhook_outbox events with HMAC SHA256 v2 timestamped signature", () => {
      const timestamp = Math.floor(Date.now() / 1000);
      const v2Result = signWebhookPayloadV2(rawBody, secretKey, timestamp);

      expect(v2Result.timestamp).toBe(timestamp);
      expect(v2Result.signature).toMatch(/^v2=[0-9a-f]{64}$/);
      expect(v2Result.rawSignature).toHaveLength(64);

      // Verify using verifyWebhookSignatureV2
      const verification = verifyWebhookSignatureV2(
        rawBody,
        secretKey,
        v2Result.signature,
        timestamp,
        { currentTimestamp: timestamp, toleranceSeconds: 300 }
      );

      expect(verification.valid).toBe(true);
      expect(verification.version).toBe("v2");
    });

    it("verifies signatures against rotated previous secret seamlessly", () => {
      const secrets = {
        activeSecret: secretKey,
        previousSecret: rotatedSecretKey,
      };

      // Payload signed with previous secret
      const timestamp = Math.floor(Date.now() / 1000);
      const prevSig = signWebhookPayloadV2(rawBody, rotatedSecretKey, timestamp);

      const verification = verifyWebhookSignatureV2(
        rawBody,
        secrets,
        prevSig.signature,
        timestamp,
        { currentTimestamp: timestamp, toleranceSeconds: 300 }
      );

      expect(verification.valid).toBe(true);
      expect(verification.usedPreviousSecret).toBe(true);
    });

    it("rejects tampered payloads and unauthorized signatures", () => {
      const signature = signWebhookPayloadV1(rawBody, secretKey);
      const tamperedBody = JSON.stringify({ ...samplePayload, timing: "2026-11-26T10:00:00+03:00" });

      expect(verifyWebhookSignatureV1(tamperedBody, secretKey, signature)).toBe(false);
      expect(verifyWebhookSignatureV1(rawBody, "wrong_secret_key", signature)).toBe(false);
    });

    it("rejects expired or replayed webhook timestamps outside tolerance window", () => {
      const oldTimestamp = Math.floor(Date.now() / 1000) - (DEFAULT_TOLERANCE_SECONDS + 100);
      const v2Result = signWebhookPayloadV2(rawBody, secretKey, oldTimestamp);

      const currentTimestamp = Math.floor(Date.now() / 1000);
      const verification = verifyWebhookSignatureV2(
        rawBody,
        secretKey,
        v2Result.signature,
        oldTimestamp,
        { currentTimestamp, toleranceSeconds: DEFAULT_TOLERANCE_SECONDS }
      );

      expect(verification.valid).toBe(false);
      expect(verification.error).toContain("tolerance");
    });
  });

  // =========================================================================
  // Webhook Retry Mechanisms, Timeouts & Idempotency
  // =========================================================================
  describe("Retry Mechanisms, Timeout Handling & Idempotency", () => {
    it("computes deterministic idempotency keys per subscription for duplicate suppression", () => {
      const idempotencyKey1 = computeWebhookIdempotencyKey(sampleEventId, sampleWebhookId);
      const idempotencyKey2 = computeWebhookIdempotencyKey(sampleEventId, sampleWebhookId);

      expect(idempotencyKey1).toBe(idempotencyKey2);
      expect(idempotencyKey1).toHaveLength(64);

      // Verify formula: sha256(eventId + webhookId)
      const expected = createHash("sha256")
        .update(`${sampleEventId}${sampleWebhookId}`)
        .digest("hex");
      expect(idempotencyKey1).toBe(expected);

      // Different webhook subscription gets distinct idempotency key
      const otherWebhookKey = computeWebhookIdempotencyKey(sampleEventId, "whk_different");
      expect(otherWebhookKey).not.toBe(idempotencyKey1);
    });

    it("computes exponential backoff with jitter across retry attempts", () => {
      const delay1 = computeBackoffDelayMs(1, 1000, 300000, 0); // No jitter for deterministic test
      const delay2 = computeBackoffDelayMs(2, 1000, 300000, 0);
      const delay3 = computeBackoffDelayMs(3, 1000, 300000, 0);
      const delay4 = computeBackoffDelayMs(4, 1000, 300000, 0);

      expect(delay1).toBe(1000); // 1000 * 2^0
      expect(delay2).toBe(2000); // 1000 * 2^1
      expect(delay3).toBe(4000); // 1000 * 2^2
      expect(delay4).toBe(8000); // 1000 * 2^3

      // Caps at maxDelayMs
      const hugeAttemptDelay = computeBackoffDelayMs(20, 1000, 300000, 0);
      expect(hugeAttemptDelay).toBe(300000);
    });

    it("verifies operational outbox constants and limits", () => {
      expect(WEBHOOK_DELIVERY_TIMEOUT_MS).toBe(10000); // 10 seconds timeout
      expect(WEBHOOK_PAYLOAD_MAX_BYTES).toBe(64 * 1024); // 64 KB payload cap
      expect(WEBHOOK_MAX_ATTEMPTS).toBe(5); // 5 retry attempts before dead_letter
      expect(WEBHOOK_LEASE_TIMEOUT_MS).toBe(60000); // 60s lease timeout for worker crash recovery
    });
  });
});

describe("Scoped API Keys & MCP Tool Access Verification Suite", () => {
  // =========================================================================
  // Scoped API Keys
  // =========================================================================
  describe("Scoped API Keys", () => {
    it("defines full catalog of fine-grained API scopes", () => {
      expect(API_SCOPES).toContain("clients:read");
      expect(API_SCOPES).toContain("clients:write");
      expect(API_SCOPES).toContain("patients:read");
      expect(API_SCOPES).toContain("appointments:read");
      expect(API_SCOPES).toContain("appointments:write");
      expect(API_SCOPES).toContain("inventory:read");
      expect(API_SCOPES).toContain("billing:read");
      expect(API_SCOPES).toContain("lab-orders:read");
      expect(API_SCOPES).toContain("agent:run");
      expect(API_SCOPES).toContain("agent:write");
      expect(API_SCOPES).toContain("*");
    });

    it("extracts API key from Authorization Bearer or X-API-Key headers", () => {
      const headersBearer = new Headers({
        authorization: "Bearer ovpm_live_key_99999999",
      });
      expect(extractApiKey(headersBearer)).toBe("ovpm_live_key_99999999");

      const headersCustom = new Headers({
        "x-api-key": "ovpm_custom_key_88888888",
      });
      expect(extractApiKey(headersCustom)).toBe("ovpm_custom_key_88888888");

      const headersEmpty = new Headers();
      expect(extractApiKey(headersEmpty)).toBeNull();
    });

    it("validates scope containment and wildcard access", () => {
      const readOnlyScopes = ["appointments:read", "patients:read"];
      expect(hasScope(readOnlyScopes, "appointments:read")).toBe(true);
      expect(hasScope(readOnlyScopes, "appointments:write")).toBe(false);
      expect(hasScope(readOnlyScopes, "billing:read")).toBe(false);

      const wildcardScopes = ["*"];
      expect(hasScope(wildcardScopes, "appointments:read")).toBe(true);
      expect(hasScope(wildcardScopes, "appointments:write")).toBe(true);
      expect(hasScope(wildcardScopes, "agent:run")).toBe(true);
    });

    it("identifies mutating write scopes vs read-only scopes", () => {
      expect(apiScopeCanMutate("appointments:read")).toBe(false);
      expect(apiScopeCanMutate("patients:read")).toBe(false);
      expect(apiScopeCanMutate("catalog:read")).toBe(false);

      expect(apiScopeCanMutate("appointments:write")).toBe(true);
      expect(apiScopeCanMutate("clients:write")).toBe(true);
      expect(apiScopeCanMutate("agent:run")).toBe(true);
    });

    it("validates scope dependencies (agent:write requires agent:run or *)", () => {
      expect(apiScopesHaveValidDependencies(["agent:write" as ApiScope])).toBe(false);
      expect(apiScopesHaveValidDependencies(["agent:write" as ApiScope, "agent:run" as ApiScope])).toBe(true);
      expect(apiScopesHaveValidDependencies(["agent:write" as ApiScope, "*" as ApiScope])).toBe(true);
      expect(apiScopesHaveValidDependencies(["appointments:read" as ApiScope])).toBe(true);
    });
  });

  // =========================================================================
  // MCP Tool Access & Multi-Tenant Isolation
  // =========================================================================
  describe("MCP Tool Access & Multi-Tenant Isolation", () => {
    const practiceA = "11111111-1111-4000-8000-111111111111";
    const practiceB = "22222222-2222-4000-8000-222222222222";
    const locationA = "aaaaaaaa-1111-4000-8000-aaaaaaaaaaaa";
    const locationB = "bbbbbbbb-2222-4000-8000-bbbbbbbbbbbb";

    it("strictly isolates MCP tool execution across practices (prevents cross-tenant leak)", () => {
      const contextA: McpAuthContext = {
        practiceId: practiceA,
        apiUrl: "http://localhost:3000/api/v1",
        apiKey: "ovpm_test_key_practice_a",
        scopes: ["*"],
      };

      // Matching practice allowed
      expect(() => validateTenantAccess(contextA, practiceA)).not.toThrow();

      // Cross-practice access blocked with 403 TenantMismatchError
      expect(() => validateTenantAccess(contextA, practiceB)).toThrow(TenantMismatchError);
      try {
        validateTenantAccess(contextA, practiceB);
      } catch (err: any) {
        expect(err).toBeInstanceOf(TenantMismatchError);
        expect(err.statusCode).toBe(403);
        expect(err.message).toContain("403 Forbidden: Tenant mismatch");
      }
    });

    it("enforces location scoping for location-bound MCP contexts", () => {
      const boundContext: McpAuthContext = {
        practiceId: practiceA,
        locationId: locationA,
        apiUrl: "http://localhost:3000/api/v1",
        scopes: ["*"],
      };

      // Same location allowed
      expect(() => validateTenantAccess(boundContext, practiceA, locationA)).not.toThrow();

      // Different location rejected
      expect(() => validateTenantAccess(boundContext, practiceA, locationB)).toThrow(TenantMismatchError);
    });

    it("validates MCP Bearer token scopes: read tools require mcp:read, write tools require mcp:write", () => {
      // 1. Valid API key grants both read and write
      const apiKeyResult = validateBearerToken("Bearer my-secret-api-key", "mcp:read", {
        apiKey: "my-secret-api-key",
      });
      expect(apiKeyResult.valid).toBe(true);
      expect(apiKeyResult.scopes).toContain("mcp:read");
      expect(apiKeyResult.scopes).toContain("mcp:write");

      // 2. Missing authorization header rejected with 401
      const noAuthResult = validateBearerToken(undefined, "mcp:read");
      expect(noAuthResult.valid).toBe(false);
      expect(noAuthResult.statusCode).toBe(401);

      // 3. Invalid token format rejected with 401
      const malformedResult = validateBearerToken("Bearer invalid.token", "mcp:read");
      expect(malformedResult.valid).toBe(false);
      expect(malformedResult.statusCode).toBe(401);
    });

    it("resolves MCP context from HTTP headers with fallback", () => {
      const headers = new Headers({
        authorization: "Bearer ovpm_bearer_token_777",
        "x-practice-id": practiceA,
        "x-location-id": locationA,
      });

      const ctx = createMcpContextFromHeaders(headers, false);
      expect(ctx.practiceId).toBe(practiceA);
      expect(ctx.locationId).toBe(locationA);
      expect(ctx.apiKey).toBe("ovpm_bearer_token_777");
    });
  });
});

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import {
  validateCloudflareServiceAuth,
  isCloudflareServiceAuthConfigured,
  isDesignatedCallbackPath,
  isRestrictedBypassPath,
  safeCompareString,
  getCloudflareServiceAuthConfig,
} from "../cloudflare-service-auth";
import {
  verifyOriginCallback,
  verifyStripeCallback,
  verifyZatcaCallback,
  verifyTimestampFreshness,
  clearReplayCache,
} from "../restricted-callbacks";
import { POST as callbackRoutePost } from "@/app/api/v1/callbacks/[provider]/route";
import { middleware } from "@/middleware";

// Hoist mocks for db and tenant-db for authenticateApiKey testing
const dbMocks = vi.hoisted(() => {
  const selectResults: unknown[][] = [];
  const select = vi.fn(() => {
    const result = selectResults.shift() ?? [];
    const afterWhere = {
      limit: vi.fn(async () => result),
      then: (
        resolve: (value: unknown[]) => unknown,
        reject?: (error: unknown) => unknown,
      ) => Promise.resolve(result).then(resolve, reject),
    };
    return {
      from: vi.fn(() => ({
        where: vi.fn(() => afterWhere),
      })),
    };
  });
  const updateWhere = vi.fn(async () => undefined);
  const update = vi.fn(() => ({
    set: vi.fn(() => ({
      where: updateWhere,
    })),
  }));

  return {
    db: { select, update },
    selectResults,
    rateLimit: vi.fn(async () => ({
      success: true,
      remaining: 599,
      resetAt: new Date(Date.now() + 60_000),
    })),
    rateLimitResponseHeaders: vi.fn(() => ({})),
    bcryptCompare: vi.fn(async () => true),
    withSystem: vi.fn(async (_db: unknown, fn: (tx: unknown) => unknown) =>
      fn({ select, update }),
    ),
  };
});

vi.mock("@openpims/db/client", () => ({
  db: dbMocks.db,
}));

vi.mock("@/lib/tenant-db", () => ({
  withSystem: dbMocks.withSystem,
}));

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: dbMocks.rateLimit,
  rateLimitResponseHeaders: dbMocks.rateLimitResponseHeaders,
}));

vi.mock("bcryptjs", () => ({
  default: {
    compare: dbMocks.bcryptCompare,
    hash: vi.fn(async () => "hashed"),
  },
  compare: dbMocks.bcryptCompare,
  hash: vi.fn(async () => "hashed"),
}));

describe("Cloudflare Access Service Auth (M2M)", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    clearReplayCache();
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.restoreAllMocks();
  });

  describe("Configuration & Environment Detection", () => {
    it("reports not configured when no relevant env vars exist", () => {
      delete process.env.CLOUDFLARE_ACCESS_SERVICE_AUTH_ENFORCED;
      delete process.env.CLOUDFLARE_ACCESS_SERVICE_CLIENT_ID;
      delete process.env.CLOUDFLARE_ACCESS_SERVICE_CLIENT_SECRET;
      delete process.env.CLOUDFLARE_ACCESS_SERVICE_TOKENS;

      expect(isCloudflareServiceAuthConfigured()).toBe(false);
      const res = validateCloudflareServiceAuth(new Headers());
      expect(res.ok).toBe(true);
      expect(res.enforced).toBe(false);
    });

    it("reports configured when client ID and Secret are provided", () => {
      process.env.CLOUDFLARE_ACCESS_SERVICE_CLIENT_ID = "svc-client-123";
      process.env.CLOUDFLARE_ACCESS_SERVICE_CLIENT_SECRET = "svc-secret-456";

      expect(isCloudflareServiceAuthConfigured()).toBe(true);
      const config = getCloudflareServiceAuthConfig();
      expect(config.enforced).toBe(true);
      expect(config.serviceTokens).toHaveLength(1);
      expect(config.serviceTokens[0].clientId).toBe("svc-client-123");
      expect(config.serviceTokens[0].clientSecret).toBe("svc-secret-456");
    });

    it("parses multi-token list from comma-separated string", () => {
      process.env.CLOUDFLARE_ACCESS_SERVICE_TOKENS =
        "svc-1:secret-1, svc-2:secret-2";

      const config = getCloudflareServiceAuthConfig();
      expect(config.enforced).toBe(true);
      expect(config.serviceTokens).toHaveLength(2);
      expect(config.serviceTokens[0]).toEqual({
        clientId: "svc-1",
        clientSecret: "secret-1",
      });
      expect(config.serviceTokens[1]).toEqual({
        clientId: "svc-2",
        clientSecret: "secret-2",
      });
    });

    it("parses multi-token list from JSON string", () => {
      process.env.CLOUDFLARE_ACCESS_SERVICE_TOKENS = JSON.stringify([
        { clientId: "svc-json-1", clientSecret: "sec-json-1" },
        { clientId: "svc-json-2", clientSecret: "sec-json-2" },
      ]);

      const config = getCloudflareServiceAuthConfig();
      expect(config.enforced).toBe(true);
      expect(config.serviceTokens).toHaveLength(2);
      expect(config.serviceTokens[0].clientId).toBe("svc-json-1");
    });
  });

  describe("Service Token Validation (CF-Access-Client-Id / Secret)", () => {
    beforeEach(() => {
      process.env.CLOUDFLARE_ACCESS_SERVICE_CLIENT_ID = "machine-client-prod";
      process.env.CLOUDFLARE_ACCESS_SERVICE_CLIENT_SECRET =
        "super-secret-service-token-key-2026";
    });

    it("rejects unauthorized machines with 401 when Service Auth credentials are missing", () => {
      const headers = new Headers();
      const result = validateCloudflareServiceAuth(headers);

      expect(result.ok).toBe(false);
      expect(result.status).toBe(401);
      expect(result.error).toContain("Missing Cloudflare Access Service Auth");
    });

    it("rejects with 401 when only client ID is provided without secret", () => {
      const headers = new Headers({
        "CF-Access-Client-Id": "machine-client-prod",
      });
      const result = validateCloudflareServiceAuth(headers);

      expect(result.ok).toBe(false);
      expect(result.status).toBe(401);
    });

    it("rejects with 401 when only client secret is provided without ID", () => {
      const headers = new Headers({
        "CF-Access-Client-Secret": "super-secret-service-token-key-2026",
      });
      const result = validateCloudflareServiceAuth(headers);

      expect(result.ok).toBe(false);
      expect(result.status).toBe(401);
    });

    it("rejects with 403 when client ID is wrong", () => {
      const headers = new Headers({
        "CF-Access-Client-Id": "wrong-machine-client",
        "CF-Access-Client-Secret": "super-secret-service-token-key-2026",
      });
      const result = validateCloudflareServiceAuth(headers);

      expect(result.ok).toBe(false);
      expect(result.status).toBe(403);
      expect(result.error).toContain("Invalid Cloudflare Access Service Auth credentials");
    });

    it("rejects with 403 when client secret is wrong", () => {
      const headers = new Headers({
        "CF-Access-Client-Id": "machine-client-prod",
        "CF-Access-Client-Secret": "wrong-secret",
      });
      const result = validateCloudflareServiceAuth(headers);

      expect(result.ok).toBe(false);
      expect(result.status).toBe(403);
      expect(result.error).toContain("Invalid Cloudflare Access Service Auth credentials");
    });

    it("accepts valid Service Token credentials case-insensitively", () => {
      const headers = new Headers({
        "cf-access-client-id": "machine-client-prod",
        "cf-access-client-secret": "super-secret-service-token-key-2026",
      });
      const result = validateCloudflareServiceAuth(headers);

      expect(result.ok).toBe(true);
      expect(result.enforced).toBe(true);
      expect(result.clientId).toBe("machine-client-prod");
      expect(result.authType).toBe("service_token");
    });

    it("constant-time comparison correctly matches equal strings and rejects unequal", () => {
      expect(safeCompareString("secret123", "secret123")).toBe(true);
      expect(safeCompareString("secret123", "secret124")).toBe(false);
      expect(safeCompareString("short", "longer-secret")).toBe(false);
    });
  });

  describe("Service Token JWT Assertion Validation", () => {
    const testSecret = "jwt-hmac-shared-secret-test-key-32b";

    function makeTestJwt(
      payload: Record<string, unknown>,
      secret: string = testSecret,
      header: Record<string, unknown> = { alg: "HS256", typ: "JWT" },
    ) {
      const hB64 = Buffer.from(JSON.stringify(header)).toString("base64url");
      const pB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
      const sig = createHmac("sha256", secret)
        .update(`${hB64}.${pB64}`)
        .digest("base64url");
      return `${hB64}.${pB64}.${sig}`;
    }

    beforeEach(() => {
      process.env.CLOUDFLARE_ACCESS_SERVICE_AUTH_ENFORCED = "true";
      process.env.CLOUDFLARE_ACCESS_SERVICE_JWT_SECRET = testSecret;
      process.env.CLOUDFLARE_ACCESS_SERVICE_AUD = "service-aud-12345";
      process.env.CLOUDFLARE_ACCESS_TEAM_DOMAIN = "test-clinic.cloudflareaccess.com";
    });

    it("accepts a valid Service Token JWT assertion", () => {
      const now = Math.floor(Date.now() / 1000);
      const jwt = makeTestJwt({
        iss: "https://test-clinic.cloudflareaccess.com",
        aud: "service-aud-12345",
        sub: "service-token-m2m-agent",
        exp: now + 3600,
        type: "app",
      });

      const headers = new Headers({
        "Cf-Access-Jwt-Assertion": jwt,
      });
      const result = validateCloudflareServiceAuth(headers);

      expect(result.ok).toBe(true);
      expect(result.authType).toBe("jwt");
      expect(result.clientId).toBe("service-token-m2m-agent");
    });

    it("rejects an expired Service Token JWT with 403", () => {
      const now = Math.floor(Date.now() / 1000);
      const jwt = makeTestJwt({
        iss: "https://test-clinic.cloudflareaccess.com",
        aud: "service-aud-12345",
        sub: "service-token-m2m-agent",
        exp: now - 300, // expired 5 minutes ago
      });

      const headers = new Headers({
        "Cf-Access-Jwt-Assertion": jwt,
      });
      const result = validateCloudflareServiceAuth(headers);

      expect(result.ok).toBe(false);
      expect(result.status).toBe(403);
      expect(result.error).toContain("Expired Cloudflare Access Service Auth JWT");
    });

    it("rejects a JWT with wrong audience with 403", () => {
      const now = Math.floor(Date.now() / 1000);
      const jwt = makeTestJwt({
        iss: "https://test-clinic.cloudflareaccess.com",
        aud: "wrong-audience",
        sub: "service-token-m2m-agent",
        exp: now + 3600,
      });

      const headers = new Headers({
        "Cf-Access-Jwt-Assertion": jwt,
      });
      const result = validateCloudflareServiceAuth(headers);

      expect(result.ok).toBe(false);
      expect(result.status).toBe(403);
      expect(result.error).toContain("audience mismatch");
    });

    it("rejects a JWT with wrong issuer with 403", () => {
      const now = Math.floor(Date.now() / 1000);
      const jwt = makeTestJwt({
        iss: "https://attacker-domain.cloudflareaccess.com",
        aud: "service-aud-12345",
        sub: "service-token-m2m-agent",
        exp: now + 3600,
      });

      const headers = new Headers({
        "Cf-Access-Jwt-Assertion": jwt,
      });
      const result = validateCloudflareServiceAuth(headers);

      expect(result.ok).toBe(false);
      expect(result.status).toBe(403);
      expect(result.error).toContain("issuer mismatch");
    });

    it("rejects a JWT with tampered signature with 403", () => {
      const now = Math.floor(Date.now() / 1000);
      const jwt = makeTestJwt(
        {
          iss: "https://test-clinic.cloudflareaccess.com",
          aud: "service-aud-12345",
          sub: "service-token-m2m-agent",
          exp: now + 3600,
        },
        "wrong-secret-key-67890",
      );

      const headers = new Headers({
        "Cf-Access-Jwt-Assertion": jwt,
      });
      const result = validateCloudflareServiceAuth(headers);

      expect(result.ok).toBe(false);
      expect(result.status).toBe(403);
      expect(result.error).toContain("signature mismatch");
    });
  });

  describe("Defense-in-Depth with authenticateApiKey", () => {
    const validRawKey = "ovpm_AbCdEf1234567890abcdef";

    async function getAuthenticateApiKey() {
      const mod = await import("../api-auth");
      return mod.authenticateApiKey;
    }

    beforeEach(() => {
      process.env.CLOUDFLARE_ACCESS_SERVICE_CLIENT_ID = "m2m-client-id";
      process.env.CLOUDFLARE_ACCESS_SERVICE_CLIENT_SECRET = "m2m-secret-xyz";

      // Setup mock DB responses for key lookup and practice lookup
      dbMocks.selectResults.length = 0;
      dbMocks.selectResults.push([
        {
          id: "key-123",
          practiceId: "practice-456",
          keyPrefix: "ovpm_AbCdEf12",
          keyHash: "hashed-bcrypt",
          scopes: ["clients:read", "patients:read"],
          deletedAt: null,
        },
      ]);
      dbMocks.selectResults.push([
        {
          subscriptionTier: "pro",
          billingStatus: "active",
          trialEndsAt: null,
          recoveryHold: false,
        },
      ]);
    });

    it("rejects unauthorized machines with 401 when Service Auth headers are missing even if API key is provided", async () => {
      const authenticateApiKey = await getAuthenticateApiKey();
      const req = new Request("https://openvpm.test/api/v1/clients", {
        headers: {
          "x-api-key": validRawKey,
        },
      });

      const result = await authenticateApiKey(req, "clients:read");
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.response.status).toBe(401);
        const data = await result.response.json();
        expect(data.error.message).toContain("Missing Cloudflare Access Service Auth");
      }
    });

    it("rejects with 403 when Service Auth credentials are invalid even if API key is valid", async () => {
      const authenticateApiKey = await getAuthenticateApiKey();
      const req = new Request("https://openvpm.test/api/v1/clients", {
        headers: {
          "cf-access-client-id": "m2m-client-id",
          "cf-access-client-secret": "wrong-secret",
          "x-api-key": validRawKey,
        },
      });

      const result = await authenticateApiKey(req, "clients:read");
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.response.status).toBe(403);
        const data = await result.response.json();
        expect(data.error.message).toContain("Invalid Cloudflare Access Service Auth");
      }
    });

    it("rejects with 401 when Service Auth credentials are valid but application API key is missing", async () => {
      const authenticateApiKey = await getAuthenticateApiKey();
      const req = new Request("https://openvpm.test/api/v1/clients", {
        headers: {
          "cf-access-client-id": "m2m-client-id",
          "cf-access-client-secret": "m2m-secret-xyz",
          // missing API key
        },
      });

      const result = await authenticateApiKey(req, "clients:read");
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.response.status).toBe(401);
        const data = await result.response.json();
        expect(data.error.message).toContain("Missing API key");
      }
    });

    it("rejects with 403 when Service Auth credentials and API key are valid, but API key lacks required scope", async () => {
      const authenticateApiKey = await getAuthenticateApiKey();
      const req = new Request("https://openvpm.test/api/v1/clients", {
        headers: {
          "cf-access-client-id": "m2m-client-id",
          "cf-access-client-secret": "m2m-secret-xyz",
          "x-api-key": validRawKey,
        },
      });

      // API key only has clients:read and patients:read. Demanding billing:write should fail!
      const result = await authenticateApiKey(req, "billing:write");
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.response.status).toBe(403);
        const data = await result.response.json();
        expect(data.error.message).toContain("missing required scope: billing:write");
      }
    });

    it("succeeds with practice tenant context when both Service Auth and scoped API key are valid", async () => {
      const authenticateApiKey = await getAuthenticateApiKey();
      const req = new Request("https://openvpm.test/api/v1/clients", {
        headers: {
          "cf-access-client-id": "m2m-client-id",
          "cf-access-client-secret": "m2m-secret-xyz",
          authorization: `Bearer ${validRawKey}`,
        },
      });

      const result = await authenticateApiKey(req, "clients:read");
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.ctx.practiceId).toBe("practice-456");
        expect(result.ctx.apiKeyId).toBe("key-123");
        expect(result.ctx.scopes).toEqual(["clients:read", "patients:read"]);
        expect(result.ctx.serviceClientId).toBe("m2m-client-id");
      }
    });
  });

  describe("Restricted Callbacks & Webhook Path Routing", () => {
    it("permits designated callback and webhook paths", () => {
      expect(isDesignatedCallbackPath("/api/webhooks/stripe")).toBe(true);
      expect(isDesignatedCallbackPath("/api/webhooks/telnyx")).toBe(true);
      expect(isDesignatedCallbackPath("/api/webhooks/twilio")).toBe(true);
      expect(isDesignatedCallbackPath("/api/webhooks/resend")).toBe(true);
      expect(isDesignatedCallbackPath("/api/v1/callbacks/zatca")).toBe(true);
      expect(isDesignatedCallbackPath("/api/v1/callbacks/stripe")).toBe(true);
      expect(isDesignatedCallbackPath("/api/v1/callbacks/pos")).toBe(true);
    });

    it("strictly blocks non-designated application paths from callback bypass", () => {
      expect(isDesignatedCallbackPath("/api/v1/patients")).toBe(false);
      expect(isDesignatedCallbackPath("/api/v1/clients")).toBe(false);
      expect(isDesignatedCallbackPath("/api/v1/appointments")).toBe(false);
      expect(isDesignatedCallbackPath("/api/v1/billing")).toBe(false);
      expect(isDesignatedCallbackPath("/api/admin")).toBe(false);
      expect(isDesignatedCallbackPath("/dashboard")).toBe(false);
      expect(isDesignatedCallbackPath("/login")).toBe(false);
    });

    it("strictly blocks directory traversal attempts", () => {
      expect(isDesignatedCallbackPath("/api/webhooks/../v1/patients")).toBe(false);
      expect(isDesignatedCallbackPath("/api/v1/callbacks/../../login")).toBe(false);
      expect(isDesignatedCallbackPath("/api/webhooks/%2e%2e/v1/patients")).toBe(false);
      expect(isDesignatedCallbackPath("/api/v1/callbacks/%2e%2e/%2e%2e/admin")).toBe(false);
    });

    it("verifies restricted perimeter bypass rules", () => {
      expect(isRestrictedBypassPath("/api/health")).toBe(true);
      expect(isRestrictedBypassPath("/api/webhooks/stripe")).toBe(true);
      expect(isRestrictedBypassPath("/api/v1/callbacks/zatca")).toBe(true);
      expect(isRestrictedBypassPath("/api/v1/patients")).toBe(false);
      expect(isRestrictedBypassPath("/api/v1/health/../patients")).toBe(false);
    });
  });

  describe("Origin Provider Signature Verification & Replay Prevention", () => {
    const webhookSecret = "whsec_test_secret_for_callbacks_987654";

    it("validates timestamp freshness within tolerance", () => {
      const now = 1700000000;
      expect(
        verifyTimestampFreshness(now - 100, {
          currentTimestamp: now,
          toleranceSeconds: 300,
        }).valid,
      ).toBe(true);

      // Expired (301s old)
      const expired = verifyTimestampFreshness(now - 301, {
        currentTimestamp: now,
        toleranceSeconds: 300,
      });
      expect(expired.valid).toBe(false);
      expect(expired.error).toContain("Timestamp expired");

      // Future timestamp (> 60s)
      const future = verifyTimestampFreshness(now + 120, {
        currentTimestamp: now,
      });
      expect(future.valid).toBe(false);
      expect(future.error).toContain("Future timestamp rejected");
    });

    describe("Stripe Callbacks", () => {
      const stripeSecret = "whsec_stripe_test_secret_abc123";
      const body = JSON.stringify({ id: "evt_123", type: "checkout.session.completed" });

      it("accepts a correctly signed Stripe callback with fresh timestamp", () => {
        const now = 1700000000;
        const payloadToSign = `${now}.${body}`;
        const sig = createHmac("sha256", stripeSecret).update(payloadToSign).digest("hex");
        const sigHeader = `t=${now},v1=${sig}`;

        const res = verifyStripeCallback(body, sigHeader, stripeSecret, {
          currentTimestamp: now,
        });
        expect(res.valid).toBe(true);
        expect(res.provider).toBe("stripe");
      });

      it("rejects an unsigned Stripe callback with 400", () => {
        const res = verifyStripeCallback(body, null, stripeSecret);
        expect(res.valid).toBe(false);
        expect(res.status).toBe(400);
        expect(res.error).toContain("Missing stripe-signature header");
      });

      it("rejects an invalid Stripe signature with 400", () => {
        const now = 1700000000;
        const sigHeader = `t=${now},v1=bad_signature_digest_12345`;

        const res = verifyStripeCallback(body, sigHeader, stripeSecret, {
          currentTimestamp: now,
        });
        expect(res.valid).toBe(false);
        expect(res.status).toBe(400);
        expect(res.error).toContain("Invalid Stripe signature");
      });

      it("rejects an expired Stripe callback timestamp", () => {
        const now = 1700000000;
        const staleTime = now - 400; // 400s old > 300s tolerance
        const sig = createHmac("sha256", stripeSecret).update(`${staleTime}.${body}`).digest("hex");
        const sigHeader = `t=${staleTime},v1=${sig}`;

        const res = verifyStripeCallback(body, sigHeader, stripeSecret, {
          currentTimestamp: now,
          toleranceSeconds: 300,
        });
        expect(res.valid).toBe(false);
        expect(res.status).toBe(400);
        expect(res.error).toContain("Timestamp expired");
      });

      it("prevents replay attacks on duplicate callback signatures", () => {
        const now = 1700000000;
        const sig = createHmac("sha256", stripeSecret).update(`${now}.${body}`).digest("hex");
        const sigHeader = `t=${now},v1=${sig}`;

        const first = verifyStripeCallback(body, sigHeader, stripeSecret, {
          currentTimestamp: now,
        });
        expect(first.valid).toBe(true);

        const replay = verifyStripeCallback(body, sigHeader, stripeSecret, {
          currentTimestamp: now,
        });
        expect(replay.valid).toBe(false);
        expect(replay.error).toContain("Replay detected");
      });
    });

    describe("ZATCA Callbacks", () => {
      const zatcaSecret = "zatca_hmac_secret_key_prod_test";
      const body = JSON.stringify({ clearanceStatus: "CLEARED", invoiceUuid: "inv-uuid-789" });

      it("accepts a correctly signed ZATCA callback", () => {
        const now = 1700000000;
        const payloadToSign = `${now}.${body}`;
        const sig = createHmac("sha256", zatcaSecret).update(payloadToSign).digest("hex");

        const headers = new Headers({
          "x-zatca-signature": sig,
          "x-zatca-timestamp": String(now),
        });

        const res = verifyZatcaCallback(body, headers, zatcaSecret, {
          currentTimestamp: now,
        });
        expect(res.valid).toBe(true);
        expect(res.provider).toBe("zatca");
      });

      it("rejects unsigned ZATCA callback with 401", () => {
        const headers = new Headers({
          "x-zatca-timestamp": "1700000000",
        });
        const res = verifyZatcaCallback(body, headers, zatcaSecret);
        expect(res.valid).toBe(false);
        expect(res.status).toBe(401);
        expect(res.error).toContain("Missing ZATCA signature header");
      });

      it("rejects ZATCA callback missing timestamp header with 400", () => {
        const headers = new Headers({
          "x-zatca-signature": "some_sig",
        });
        const res = verifyZatcaCallback(body, headers, zatcaSecret);
        expect(res.valid).toBe(false);
        expect(res.status).toBe(400);
        expect(res.error).toContain("Missing ZATCA timestamp header");
      });

      it("rejects invalid ZATCA signature with 401", () => {
        const now = 1700000000;
        const headers = new Headers({
          "x-zatca-signature": "aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899",
          "x-zatca-timestamp": String(now),
        });

        const res = verifyZatcaCallback(body, headers, zatcaSecret, {
          currentTimestamp: now,
        });
        expect(res.valid).toBe(false);
        expect(res.status).toBe(401);
        expect(res.error).toContain("Invalid ZATCA signature");
      });

      it("prevents replay of ZATCA callback", () => {
        const now = 1700000000;
        const sig = createHmac("sha256", zatcaSecret).update(`${now}.${body}`).digest("hex");
        const headers = new Headers({
          "x-zatca-signature": sig,
          "x-zatca-timestamp": String(now),
        });

        const first = verifyZatcaCallback(body, headers, zatcaSecret, {
          currentTimestamp: now,
        });
        expect(first.valid).toBe(true);

        const replay = verifyZatcaCallback(body, headers, zatcaSecret, {
          currentTimestamp: now,
        });
        expect(replay.valid).toBe(false);
        expect(replay.error).toContain("Replay detected");
      });
    });

    describe("Universal Origin Callback Verifier (`verifyOriginCallback`)", () => {
      it("rejects callbacks attempting to target non-designated paths with 403", () => {
        const res = verifyOriginCallback(
          {
            url: "https://openvpm.test/api/v1/patients",
            headers: new Headers(),
            bodyText: "{}",
          },
          "stripe",
          "secret",
        );
        expect(res.valid).toBe(false);
        expect(res.status).toBe(403);
        expect(res.error).toContain("non-designated path");
      });
    });
  });

  describe("Callback Route `/api/v1/callbacks/[provider]/route.ts`", () => {
    beforeEach(() => {
      process.env.ZATCA_CALLBACK_SECRET = "zatca_route_test_secret";
      process.env.STRIPE_WEBHOOK_SECRET = "stripe_route_test_secret";
    });

    it("rejects an unsigned callback with 401", async () => {
      const req = new NextRequest("https://openvpm.test/api/v1/callbacks/zatca", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({ status: "REPORTED" }),
      });

      const res = await callbackRoutePost(req, {
        params: Promise.resolve({ provider: "zatca" }),
      });
      expect(res.status).toBe(401);
      const data = await res.json();
      expect(data.error).toContain("Missing ZATCA signature");
    });

    it("rejects an invalid signature callback with 401", async () => {
      const now = Math.floor(Date.now() / 1000);
      const req = new NextRequest("https://openvpm.test/api/v1/callbacks/zatca", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-zatca-signature": "bad_sig_123",
          "x-zatca-timestamp": String(now),
        },
        body: JSON.stringify({ status: "REPORTED" }),
      });

      const res = await callbackRoutePost(req, {
        params: Promise.resolve({ provider: "zatca" }),
      });
      expect(res.status).toBe(401);
    });

    it("rejects unsupported callback provider with 400", async () => {
      const req = new NextRequest("https://openvpm.test/api/v1/callbacks/unsupported", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });

      const res = await callbackRoutePost(req, {
        params: Promise.resolve({ provider: "unsupported" }),
      });
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain("Unsupported callback provider");
    });

    it("accepts a properly signed callback and returns 200", async () => {
      const now = Math.floor(Date.now() / 1000);
      const body = JSON.stringify({ invoiceId: "inv-101", clearance: "PASSED" });
      const sig = createHmac("sha256", "zatca_route_test_secret")
        .update(`${now}.${body}`)
        .digest("hex");

      const req = new NextRequest("https://openvpm.test/api/v1/callbacks/zatca", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-zatca-signature": sig,
          "x-zatca-timestamp": String(now),
        },
        body,
      });

      const res = await callbackRoutePost(req, {
        params: Promise.resolve({ provider: "zatca" }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.received).toBe(true);
      expect(data.provider).toBe("zatca");
    });
  });

  describe("Middleware Perimeter & Service Auth Enforcement", () => {
    beforeEach(() => {
      process.env.CLOUDFLARE_ACCESS_SERVICE_AUTH_ENFORCED = "true";
      process.env.CLOUDFLARE_ACCESS_SERVICE_CLIENT_ID = "trusted-worker-m2m";
      process.env.CLOUDFLARE_ACCESS_SERVICE_CLIENT_SECRET = "trusted-secret-789";
      process.env.NEXTAUTH_SECRET = "super-secure-nextauth-secret-key-1234567890";
    });

    it("middleware rejects unauthorized machine request on /api/v1/patients when Service Auth is missing", async () => {
      const req = new NextRequest("https://openvpm.test/api/v1/patients");
      const res = await middleware(req);

      expect(res.status).toBe(401);
      const data = await res.json();
      expect(data.error).toBe("Cloudflare Access Service Auth failed");
      expect(data.detail).toContain("Missing Cloudflare Access Service Auth");
    });

    it("middleware rejects unauthorized machine request when client secret is invalid", async () => {
      const req = new NextRequest("https://openvpm.test/api/v1/patients", {
        headers: {
          "cf-access-client-id": "trusted-worker-m2m",
          "cf-access-client-secret": "wrong-secret",
        },
      });
      const res = await middleware(req);

      expect(res.status).toBe(403);
      const data = await res.json();
      expect(data.error).toBe("Cloudflare Access Service Auth failed");
      expect(data.detail).toContain("Invalid Cloudflare Access Service Auth credentials");
    });

    it("middleware allows valid Service Auth credentials through to API routes", async () => {
      const req = new NextRequest("https://openvpm.test/api/v1/patients", {
        headers: {
          "cf-access-client-id": "trusted-worker-m2m",
          "cf-access-client-secret": "trusted-secret-789",
        },
      });
      const res = await middleware(req);

      // Should not be rejected (200 next response)
      expect(res.status).toBe(200);
      expect(res.headers.get("x-cloudflare-access-status")).toBeNull();
    });

    it("middleware permits designated webhook paths (/api/webhooks/*) to bypass perimeter check", async () => {
      const req = new NextRequest("https://openvpm.test/api/webhooks/stripe", {
        method: "POST",
      });
      const res = await middleware(req);

      // Webhook bypasses Cloudflare Access perimeter
      expect(res.status).toBe(200);
    });

    it("middleware permits designated callback paths (/api/v1/callbacks/*) to bypass perimeter check", async () => {
      const req = new NextRequest("https://openvpm.test/api/v1/callbacks/zatca", {
        method: "POST",
      });
      const res = await middleware(req);

      // Callback bypasses Cloudflare Access perimeter
      expect(res.status).toBe(200);
    });

    it("middleware permits /api/health to bypass perimeter check", async () => {
      const req = new NextRequest("https://openvpm.test/api/health");
      const res = await middleware(req);

      expect(res.status).toBe(200);
    });

    it("middleware rejects attempts to use path traversal to bypass perimeter check", async () => {
      const req = new NextRequest("https://openvpm.test/api/webhooks/../v1/patients");
      const res = await middleware(req);

      // Not recognized as a designated bypass path because normalized path is /api/v1/patients
      expect(res.status).toBe(401);
    });
  });
});

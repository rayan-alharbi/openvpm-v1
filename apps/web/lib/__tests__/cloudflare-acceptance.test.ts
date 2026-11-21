import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { NextRequest } from "next/server";
import { createHmac } from "node:crypto";

// Hoist mocks for NextAuth and DB/RateLimit dependencies
const mocks = vi.hoisted(() => {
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
    getToken: vi.fn(),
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

vi.mock("next-auth/jwt", () => ({
  getToken: mocks.getToken,
}));

vi.mock("@openpims/db/client", () => ({
  db: mocks.db,
}));

vi.mock("@/lib/tenant-db", () => ({
  withSystem: mocks.withSystem,
}));

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: mocks.rateLimit,
  rateLimitResponseHeaders: mocks.rateLimitResponseHeaders,
}));

vi.mock("bcryptjs", () => ({
  default: {
    compare: mocks.bcryptCompare,
    hash: vi.fn(async () => "hashed"),
  },
}));

// Import system under test
import { middleware } from "../../middleware";
import {
  appBaseUrl,
  canonicalAppUrl,
  isHttpsAppConfigured,
  staffInviteLink,
  passwordResetLink,
  portalAccessLink,
  emailVerificationLink,
  signatureLink,
  treatmentPlanLink,
} from "../app-url";
import {
  knownDeviceCookieSecure,
  knownDeviceCookieName,
  issueKnownDeviceCookie,
} from "../known-device";
import {
  portalSessionCookieSecure,
  portalSessionCookieName,
  portalSessionCookieOptions,
} from "../portal/session";
import { isAuthSecure } from "../auth";
import {
  resolveClientIp,
  trustedProxyHops,
} from "../request-ip";
import {
  verifyCloudflareAccessRequest,
  generateSyntheticAccessKeyPair,
  createSyntheticCloudflareAccessJwt,
  registerSyntheticTestKey,
  clearCloudflareAccessJwksCache,
} from "../cloudflare-access";
import {
  isRestrictedBypassPath,
  isDesignatedCallbackPath,
} from "../cloudflare-service-auth";
import { authenticateApiKey } from "../api-auth";
import {
  verifyStripeCallback,
  clearReplayCache,
} from "../restricted-callbacks";

const REPO_ROOT = existsSync(resolve(process.cwd(), "docker/docker-compose.yml"))
  ? process.cwd()
  : resolve(process.cwd(), "../..");
const COMPOSE_BASE_PATH = resolve(REPO_ROOT, "docker/docker-compose.yml");
const COMPOSE_TUNNEL_PATH = resolve(REPO_ROOT, "docker/docker-compose.tunnel.yml");
const DOCS_TUNNEL_PATH = resolve(REPO_ROOT, "docs/deployment/cloudflare-tunnel.md");

describe("Cloudflare Tunnel & Access Saudi Deployment Acceptance Suite (9 Criteria)", () => {
  const SYNTHETIC_HOSTNAME = "saudi-clinic.openvpm.sa";
  const SYNTHETIC_TEAM = "saudi-health-corp.cloudflareaccess.com";
  const SYNTHETIC_ISSUER = `https://${SYNTHETIC_TEAM}`;
  const SYNTHETIC_AUD = "synthetic-saudi-aud-889900";
  const SYNTHETIC_STAFF_EMAIL = "dr.khalid@saudi-clinic.openvpm.sa";
  const SYNTHETIC_SERVICE_CLIENT_ID = "svc-client-saudi-id.access";
  const SYNTHETIC_SERVICE_SECRET = "svc-secret-saudi-token-secure-32chars";
  const SYNTHETIC_STRIPE_SECRET = "whsec_synthetic_stripe_test_secret_123";

  let syntheticKeys: Awaited<ReturnType<typeof generateSyntheticAccessKeyPair>>;

  beforeEach(async () => {
    clearCloudflareAccessJwksCache();
    clearReplayCache();
    syntheticKeys = await generateSyntheticAccessKeyPair("saudi-key-1");
    registerSyntheticTestKey(syntheticKeys.publicJwk);

    mocks.getToken.mockResolvedValue(null);
    mocks.bcryptCompare.mockResolvedValue(true);
    mocks.selectResults.length = 0;

    vi.stubEnv("NEXTAUTH_SECRET", "acceptance-secret-value-must-be-at-least-32-chars-long");
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("NEXTAUTH_URL", `https://${SYNTHETIC_HOSTNAME}`);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    vi.stubEnv("OPENVPM_TRUSTED_PROXY_HOPS", "1");
    vi.stubEnv("CLOUDFLARE_ACCESS_ENFORCED", "true");
    vi.stubEnv("CLOUDFLARE_ACCESS_AUD", SYNTHETIC_AUD);
    vi.stubEnv("CLOUDFLARE_ACCESS_ISSUER", SYNTHETIC_ISSUER);
    vi.stubEnv("CLOUDFLARE_ACCESS_SERVICE_AUTH_ENFORCED", "true");
    vi.stubEnv("CLOUDFLARE_ACCESS_SERVICE_CLIENT_ID", SYNTHETIC_SERVICE_CLIENT_ID);
    vi.stubEnv("CLOUDFLARE_ACCESS_SERVICE_CLIENT_SECRET", SYNTHETIC_SERVICE_SECRET);
  });

  afterEach(() => {
    clearCloudflareAccessJwksCache();
    clearReplayCache();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  // ===========================================================================
  // Criteria 1: Profile Disabled Test (Standard Compose without Tunnel Profile)
  // ===========================================================================
  describe("Criteria 1: Profile Disabled Test & Compose Configuration", () => {
    it("verifies base compose pins cloudflared image, applies tunnel profile, and strictly binds web to 127.0.0.1", () => {
      expect(existsSync(COMPOSE_BASE_PATH)).toBe(true);
      const composeContent = readFileSync(COMPOSE_BASE_PATH, "utf8");

      // Verify pinned image (never latest)
      expect(composeContent).toContain("cloudflare/cloudflared:2025.2.0");
      expect(composeContent).not.toMatch(/cloudflare\/cloudflared:latest/i);

      // Verify tunnel profile declaration
      expect(composeContent).toMatch(/profiles:\s*\n\s*-\s*["']?tunnel["']?/);

      // Verify web service port binding is strictly loopback (never 0.0.0.0)
      expect(composeContent).toContain('"127.0.0.1:${WEB_PORT:-3000}:3000"');
      expect(composeContent).not.toContain("0.0.0.0:3000");

      // Verify internal connection to web:3000
      expect(composeContent).toContain("http://web:3000");

      // Verify credential ingestion
      expect(composeContent).toContain("CLOUDFLARE_TUNNEL_TOKEN");
    });

    it("verifies companion docker-compose.tunnel.yml activates cloudflared by default and preserves loopback", () => {
      expect(existsSync(COMPOSE_TUNNEL_PATH)).toBe(true);
      const tunnelContent = readFileSync(COMPOSE_TUNNEL_PATH, "utf8");

      // Verify companion config details
      expect(tunnelContent).toContain("profiles: !reset []");
      expect(tunnelContent).toContain("cloudflare/cloudflared:2025.2.0");
      expect(tunnelContent).toContain("OPENVPM_TRUSTED_PROXY_HOPS");
      expect(tunnelContent).toContain('"127.0.0.1:${WEB_PORT:-3000}:3000"');
    });
  });

  // ===========================================================================
  // Criteria 2: Canonical URL Resolution under HTTPS
  // ===========================================================================
  describe("Criteria 2: Canonical URL Resolution under HTTPS", () => {
    it("resolves canonical HTTPS origin from NEXTAUTH_URL", () => {
      vi.stubEnv("NEXTAUTH_URL", "https://saudi-clinic.openvpm.sa");
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "");

      expect(appBaseUrl()).toBe("https://saudi-clinic.openvpm.sa");
      expect(isHttpsAppConfigured()).toBe(true);
    });

    it("normalizes and strips trailing slashes and default ports from canonical URL", () => {
      vi.stubEnv("NEXTAUTH_URL", "https://saudi-clinic.openvpm.sa:443/custom-path/");
      expect(appBaseUrl()).toBe("https://saudi-clinic.openvpm.sa");
      expect(canonicalAppUrl("/portal/appointments")).toBe(
        "https://saudi-clinic.openvpm.sa/portal/appointments",
      );
    });

    it("fails closed in production if insecure http:// or invalid scheme is configured", () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("NEXTAUTH_URL", "http://insecure.clinic.openvpm.sa");
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "");

      expect(() => appBaseUrl()).toThrow(/Set NEXT_PUBLIC_APP_URL or NEXTAUTH_URL to a valid HTTPS app origin/);
    });
  });

  // ===========================================================================
  // Criteria 3: Sign-In and Attachment Flows over HTTPS
  // ===========================================================================
  describe("Criteria 3: Sign-In and Attachment Flows over HTTPS", () => {
    it("enforces __Host- cookie security attributes (Secure, HttpOnly, SameSite=Lax, Path=/) when HTTPS is configured", () => {
      vi.stubEnv("NEXTAUTH_URL", "https://saudi-clinic.openvpm.sa");

      // Known device cookie
      expect(knownDeviceCookieSecure()).toBe(true);
      expect(knownDeviceCookieName()).toBe("__Host-openvpm-device");

      const issued = issueKnownDeviceCookie(null, "test@saudi-clinic.openvpm.sa");
      expect(issued?.name).toBe("__Host-openvpm-device");
      expect(issued?.options.httpOnly).toBe(true);
      expect(issued?.options.secure).toBe(true);
      expect(issued?.options.sameSite).toBe("lax");
      expect(issued?.options.path).toBe("/");

      // Portal session cookie
      expect(portalSessionCookieSecure()).toBe(true);
      expect(portalSessionCookieName()).toBe("__Host-openvpm_portal_session");
      const portalOpts = portalSessionCookieOptions();
      expect(portalOpts.httpOnly).toBe(true);
      expect(portalOpts.secure).toBe(true);
      expect(portalOpts.sameSite).toBe("lax");
      expect(portalOpts.path).toBe("/");

      // NextAuth session cookie secure flag
      expect(isAuthSecure()).toBe(true);
    });

    it("ensures file and signature flows construct canonical HTTPS URLs", () => {
      vi.stubEnv("NEXTAUTH_URL", "https://saudi-clinic.openvpm.sa");

      const sigUrl = signatureLink("doc-medical-consent-123");
      expect(sigUrl).toBe("https://saudi-clinic.openvpm.sa/sign/doc-medical-consent-123");
      expect(sigUrl.startsWith("https://")).toBe(true);

      const treatUrl = treatmentPlanLink("tp-saudi-herd-456");
      expect(treatUrl).toBe("https://saudi-clinic.openvpm.sa/treatment-plan/tp-saudi-herd-456");
      expect(treatUrl.startsWith("https://")).toBe(true);
    });
  });

  // ===========================================================================
  // Criteria 4: Direct Origin Request Rejection when Access is Enforced
  // ===========================================================================
  describe("Criteria 4: Direct Origin Request Rejection when Access is Enforced", () => {
    it("rejects direct origin requests lacking Cf-Access-Jwt-Assertion with 401/403", async () => {
      const directReq = new NextRequest(`https://${SYNTHETIC_HOSTNAME}/api/v1/patients`, {
        method: "GET",
        headers: {
          "host": SYNTHETIC_HOSTNAME,
          // Missing Cf-Access-Jwt-Assertion header!
        },
      });

      const res = await middleware(directReq);
      expect([401, 403]).toContain(res.status);
      const json = await res.json();
      expect(json.error).toMatch(/Cloudflare Access/i);
    });

    it("rejects forged or expired Cloudflare Access tokens", async () => {
      // 1. Forged signature
      const validJwt = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "saudi-key-1",
        payload: {
          aud: [SYNTHETIC_AUD],
          iss: SYNTHETIC_ISSUER,
          email: SYNTHETIC_STAFF_EMAIL,
        },
      });
      const tamperedJwt = validJwt.slice(0, -6) + "xxxxxx";

      const tamperedReq = new NextRequest(`https://${SYNTHETIC_HOSTNAME}/api/v1/patients`, {
        method: "GET",
        headers: {
          "host": SYNTHETIC_HOSTNAME,
          "cf-access-jwt-assertion": tamperedJwt,
        },
      });

      const resTampered = await middleware(tamperedReq);
      expect([401, 403]).toContain(resTampered.status);
      const jsonTampered = await resTampered.json();
      expect(jsonTampered.error).toMatch(/Cloudflare Access/i);

      // 2. Expired token
      const expiredJwt = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "saudi-key-1",
        payload: {
          aud: [SYNTHETIC_AUD],
          iss: SYNTHETIC_ISSUER,
          email: SYNTHETIC_STAFF_EMAIL,
          exp: Math.floor(Date.now() / 1000) - 300, // expired 5m ago
        },
      });

      const expiredReq = new NextRequest(`https://${SYNTHETIC_HOSTNAME}/api/v1/patients`, {
        method: "GET",
        headers: {
          "host": SYNTHETIC_HOSTNAME,
          "cf-access-jwt-assertion": expiredJwt,
        },
      });

      const resExpired = await middleware(expiredReq);
      expect([401, 403]).toContain(resExpired.status);
      const jsonExpired = await resExpired.json();
      expect(jsonExpired.error).toMatch(/Cloudflare Access/i);
    });

    it("allows designated bypass paths (/api/health, /api/webhooks/*, /api/v1/callbacks/*) without Access assertion", async () => {
      const healthReq = new NextRequest(`https://${SYNTHETIC_HOSTNAME}/api/health`, {
        method: "GET",
      });
      const healthRes = await middleware(healthReq);
      // Health is a public bypass path, not blocked by perimeter 401/403
      expect(healthRes.status).not.toBe(401);
      expect(healthRes.status).not.toBe(403);

      const webhookReq = new NextRequest(`https://${SYNTHETIC_HOSTNAME}/api/webhooks/stripe`, {
        method: "POST",
      });
      const webhookRes = await middleware(webhookReq);
      expect(webhookRes.status).not.toBe(401);
      expect(webhookRes.status).not.toBe(403);
    });

    it("accepts valid Cloudflare Access assertion, passes staff identity to context, and preserves NextAuth session guard", async () => {
      const validJwt = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "saudi-key-1",
        payload: {
          aud: [SYNTHETIC_AUD],
          iss: SYNTHETIC_ISSUER,
          email: SYNTHETIC_STAFF_EMAIL,
          sub: "user-saudi-vet-101",
        },
      });

      const staffReq = new NextRequest(`https://${SYNTHETIC_HOSTNAME}/schedule`, {
        method: "GET",
        headers: {
          "cf-access-jwt-assertion": validJwt,
          "cf-access-authenticated-user-email": SYNTHETIC_STAFF_EMAIL,
        },
      });

      // No NextAuth session is present yet, so middleware passes perimeter but redirects unauthenticated visitors to /login
      const res = await middleware(staffReq);
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toContain("/login?next=%2Fschedule");

      // Verify that when NextAuth session IS present, access is granted with staff identity attached
      mocks.getToken.mockResolvedValue({
        id: "usr_101",
        email: SYNTHETIC_STAFF_EMAIL,
        role: "veterinarian",
        practiceId: "prac_saudi_01",
      });

      const authedRes = await middleware(staffReq);
      expect(authedRes.status).toBe(200);
    });
  });

  // ===========================================================================
  // Criteria 5: Correct Link Generation Behind Tunnel
  // ===========================================================================
  describe("Criteria 5: Correct Link Generation Behind Tunnel", () => {
    it("generates all customer and staff links using canonical HTTPS external domain, never internal container hostname", () => {
      vi.stubEnv("NEXTAUTH_URL", "https://saudi-clinic.openvpm.sa");
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "");

      const staffInvite = staffInviteLink("inv-token-saudi-77");
      expect(staffInvite).toBe("https://saudi-clinic.openvpm.sa/accept-invite?token=inv-token-saudi-77");
      expect(staffInvite).not.toContain("web:3000");
      expect(staffInvite).not.toContain("localhost:3000");

      const pwReset = passwordResetLink("rst-token-saudi-88");
      expect(pwReset).toBe("https://saudi-clinic.openvpm.sa/reset-password?token=rst-token-saudi-88");
      expect(pwReset).not.toContain("web:3000");

      const portalLink = portalAccessLink("claim-token-saudi-99");
      expect(portalLink).toBe("https://saudi-clinic.openvpm.sa/portal/access/claim-token-saudi-99");
      expect(portalLink).not.toContain("web:3000");

      const verifyEmail = emailVerificationLink("vfy-token-saudi-00");
      expect(verifyEmail).toBe("https://saudi-clinic.openvpm.sa/verify-email?token=vfy-token-saudi-00");
      expect(verifyEmail).not.toContain("web:3000");
    });
  });

  // ===========================================================================
  // Criteria 6: Rejection of Unauthorized Machines (Invalid Service Auth / API Key)
  // ===========================================================================
  describe("Criteria 6: Rejection of Unauthorized Machines (Service Auth & API Key)", () => {
    const RAW_API_KEY = "ovpm_abcdef1234567890abcdef12";
    const PRACTICE_ID = "prac-saudi-central-001";

    it("rejects machine requests with missing or invalid Service Auth credentials with 401/403", async () => {
      // 1. Missing Service Auth headers
      const missingServiceReq = new Request("https://saudi-clinic.openvpm.sa/api/v1/patients", {
        method: "GET",
        headers: {
          "x-api-key": RAW_API_KEY,
        },
      });

      const missingRes = await authenticateApiKey(missingServiceReq, "patients:read");
      expect(missingRes.ok).toBe(false);
      if (!missingRes.ok) {
        expect([401, 403]).toContain(missingRes.response.status);
        const data = await missingRes.response.json();
        expect(data.error.message).toMatch(/Service Auth/i);
      }

      // 2. Invalid Service Secret
      const badSecretReq = new Request("https://saudi-clinic.openvpm.sa/api/v1/patients", {
        method: "GET",
        headers: {
          "CF-Access-Client-Id": SYNTHETIC_SERVICE_CLIENT_ID,
          "CF-Access-Client-Secret": "wrong-secret-token",
          "x-api-key": RAW_API_KEY,
        },
      });

      const badSecretRes = await authenticateApiKey(badSecretReq, "patients:read");
      expect(badSecretRes.ok).toBe(false);
      if (!badSecretRes.ok) {
        expect([401, 403]).toContain(badSecretRes.response.status);
        const data = await badSecretRes.response.json();
        expect(data.error.message).toMatch(/Service Auth/i);
      }
    });

    it("rejects requests with valid Service Auth but missing or invalid application API key", async () => {
      // Valid service auth headers, but missing API key
      const noApiKeyReq = new Request("https://saudi-clinic.openvpm.sa/api/v1/patients", {
        method: "GET",
        headers: {
          "CF-Access-Client-Id": SYNTHETIC_SERVICE_CLIENT_ID,
          "CF-Access-Client-Secret": SYNTHETIC_SERVICE_SECRET,
        },
      });

      const noKeyRes = await authenticateApiKey(noApiKeyReq, "patients:read");
      expect(noKeyRes.ok).toBe(false);
      if (!noKeyRes.ok) {
        expect(noKeyRes.response.status).toBe(401);
        const data = await noKeyRes.response.json();
        expect(data.error.message).toMatch(/Missing API key/);
      }
    });

    it("accepts request and establishes tenant context only when BOTH Service Auth and API Key are valid", async () => {
      // Mock DB lookup for valid API key and active practice
      mocks.selectResults.push(
        // API key row lookup
        [
          {
            id: "key-saudi-01",
            practiceId: PRACTICE_ID,
            keyHash: "hashed-bcrypt",
            scopes: ["patients:read", "patients:write"],
            revokedAt: null,
            expiresAt: null,
          },
        ],
        // Practice status lookup
        [
          {
            id: PRACTICE_ID,
            status: "active",
            deletedAt: null,
          },
        ],
      );

      const validReq = new Request("https://saudi-clinic.openvpm.sa/api/v1/patients", {
        method: "GET",
        headers: {
          "CF-Access-Client-Id": SYNTHETIC_SERVICE_CLIENT_ID,
          "CF-Access-Client-Secret": SYNTHETIC_SERVICE_SECRET,
          "Authorization": `Bearer ${RAW_API_KEY}`,
        },
      });

      const authRes = await authenticateApiKey(validReq, "patients:read");
      expect(authRes.ok).toBe(true);
      if (authRes.ok) {
        expect(authRes.ctx.practiceId).toBe(PRACTICE_ID);
        expect(authRes.ctx.serviceClientId).toBe(SYNTHETIC_SERVICE_CLIENT_ID);
        expect(authRes.ctx.scopes).toContain("patients:read");
      }
    });
  });

  // ===========================================================================
  // Criteria 7: Rejection of Unsigned / Invalid Callback
  // ===========================================================================
  describe("Criteria 7: Rejection of Unsigned / Invalid Callbacks", () => {
    const rawPayload = JSON.stringify({ event: "invoice.paid", id: "inv_12345" });
    const now = Math.floor(Date.now() / 1000);

    it("rejects unsigned Stripe callbacks with 400", () => {
      const res = verifyStripeCallback(rawPayload, null, SYNTHETIC_STRIPE_SECRET);
      expect(res.valid).toBe(false);
      expect(res.status).toBe(400);
      expect(res.error).toContain("Missing stripe-signature header");
    });

    it("rejects tampered or forged Stripe callback signatures", () => {
      const header = `t=${now},v1=deadbeefcafebabe00112233445566778899aabbccddeeff0011223344556677`;
      const res = verifyStripeCallback(rawPayload, header, SYNTHETIC_STRIPE_SECRET);
      expect(res.valid).toBe(false);
      expect(res.status).toBe(400);
      expect(res.error).toMatch(/Invalid (?:Stripe )?signature/i);
    });

    it("rejects expired / stale callback timestamps exceeding tolerance", () => {
      const oldTime = now - 600; // 10 minutes ago
      const payloadToSign = Buffer.concat([
        Buffer.from(`${oldTime}.`, "utf8"),
        Buffer.from(rawPayload, "utf8"),
      ]);
      const sig = createHmac("sha256", SYNTHETIC_STRIPE_SECRET).update(payloadToSign).digest("hex");
      const header = `t=${oldTime},v1=${sig}`;

      const res = verifyStripeCallback(rawPayload, header, SYNTHETIC_STRIPE_SECRET, {
        currentTimestamp: now,
        toleranceSeconds: 300,
      });
      expect(res.valid).toBe(false);
      expect(res.status).toBe(400);
      expect(res.error).toContain("Timestamp expired");
    });

    it("rejects replayed callbacks using the same signature", () => {
      const payloadToSign = Buffer.concat([
        Buffer.from(`${now}.`, "utf8"),
        Buffer.from(rawPayload, "utf8"),
      ]);
      const sig = createHmac("sha256", SYNTHETIC_STRIPE_SECRET).update(payloadToSign).digest("hex");
      const header = `t=${now},v1=${sig}`;

      // First verification: should succeed
      const first = verifyStripeCallback(rawPayload, header, SYNTHETIC_STRIPE_SECRET, {
        currentTimestamp: now,
      });
      expect(first.valid).toBe(true);

      // Replayed verification: same signature immediately rejected
      const replay = verifyStripeCallback(rawPayload, header, SYNTHETIC_STRIPE_SECRET, {
        currentTimestamp: now,
      });
      expect(replay.valid).toBe(false);
      expect(replay.status).toBe(400);
      expect(replay.error).toContain("Replay detected");
    });

    it("rejects path traversal or unallowed paths trying to evade perimeter check", () => {
      expect(isDesignatedCallbackPath("/api/webhooks/../../admin")).toBe(false);
      expect(isDesignatedCallbackPath("/api/v1/callbacks/../../etc/passwd")).toBe(false);
      expect(isRestrictedBypassPath("/api/webhooksx")).toBe(false);
      expect(isRestrictedBypassPath("/patients")).toBe(false);
      expect(isRestrictedBypassPath("/admin")).toBe(false);
    });
  });

  // ===========================================================================
  // Criteria 8: Local Tests with Synthetic Samples for Hostname and Policies
  // ===========================================================================
  describe("Criteria 8: Local Tests with Synthetic Samples for Hostname and Policies", () => {
    it("executes complete Zero Trust JWT and policy verification locally without external network calls", async () => {
      const syntheticJwt = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "saudi-key-1",
        payload: {
          aud: [SYNTHETIC_AUD],
          iss: SYNTHETIC_ISSUER,
          email: SYNTHETIC_STAFF_EMAIL,
          sub: "synthetic-sub-dr-khalid",
          identity_nonce: "nonce-xyz-8822",
        },
      });

      const syntheticReq = new Request(`https://${SYNTHETIC_HOSTNAME}/api/v1/herds`, {
        headers: {
          "cf-access-jwt-assertion": syntheticJwt,
          "cf-access-authenticated-user-email": SYNTHETIC_STAFF_EMAIL,
        },
      });

      const verifyResult = await verifyCloudflareAccessRequest(syntheticReq);
      expect(verifyResult.valid).toBe(true);
      if (verifyResult.valid) {
        expect(verifyResult.email).toBe(SYNTHETIC_STAFF_EMAIL);
        expect(verifyResult.userId).toBe("synthetic-sub-dr-khalid");
        expect(verifyResult.payload.aud).toContain(SYNTHETIC_AUD);
        expect(verifyResult.payload.iss).toBe(SYNTHETIC_ISSUER);
      }
    });

    it("verifies proxy hop resolution with hops=1 under Cloudflare Tunnel topology", () => {
      expect(trustedProxyHops({ OPENVPM_TRUSTED_PROXY_HOPS: "1" })).toBe(1);

      // Simulated spoofed chain: client forged 198.51.100.44, Cloudflare edge appended 82.205.120.30
      const headers = new Headers({
        "x-forwarded-for": "198.51.100.44, 82.205.120.30",
        "cf-connecting-ip": "82.205.120.30",
      });

      const resolved = resolveClientIp({ headers }, { OPENVPM_TRUSTED_PROXY_HOPS: "1" });
      expect(resolved.ip).toBe("82.205.120.30");
      expect(resolved.source).toBe("trusted-proxy");
    });
  });

  // ===========================================================================
  // Criteria 9: Local Recovery Runbook Verification
  // ===========================================================================
  describe("Criteria 9: Verification and Documentation of Local Recovery Runbook", () => {
    it("verifies cloudflare-tunnel.md contains emergency local loopback recovery runbook", () => {
      expect(existsSync(DOCS_TUNNEL_PATH)).toBe(true);
      const docsContent = readFileSync(DOCS_TUNNEL_PATH, "utf8");

      // Verify Disaster Recovery section
      expect(docsContent).toMatch(/#+\s*(?:7\.\s*)?Disaster Recovery/i);

      // Verify loopback fallback guarantees
      expect(docsContent).toContain("127.0.0.1:${WEB_PORT:-3000}:3000");
      expect(docsContent).toContain("127.0.0.1:3000");

      // Verify SSH port forwarding recovery procedure
      expect(docsContent).toContain("ssh -L 3000:127.0.0.1:3000");

      // Verify token rotation procedure
      expect(docsContent).toMatch(/Token Rotation/i);

      // Verify emergency revocation / killswitch
      expect(docsContent).toMatch(/Revocation/i);
      expect(docsContent).toMatch(/Killswitch/i);

      // Verify instructions on auditing host open ports to ensure 0.0.0.0 is never exposed
      expect(docsContent).toMatch(/ss -tulpn/i);
    });
  });
});

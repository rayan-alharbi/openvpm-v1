import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getToken: vi.fn(),
}));

vi.mock("next-auth/jwt", () => ({
  getToken: mocks.getToken,
}));

import { middleware } from "../../middleware";
import {
  isCloudflareAccessEnforced,
  isCloudflareAccessBypassPath,
  extractCloudflareAccessAssertion,
  extractCloudflareAccessEmail,
  verifyCloudflareAccessJwt,
  verifyCloudflareAccessRequest,
  cloudflareAccessRejectionResponse,
  generateSyntheticAccessKeyPair,
  createSyntheticCloudflareAccessJwt,
  registerSyntheticTestKey,
  clearCloudflareAccessJwksCache,
  setCloudflareAccessJwksMock,
} from "../cloudflare-access";

describe("Cloudflare Access Edge & Origin JWT Enforcement", () => {
  const TEAM_DOMAIN = "synthetic-team.cloudflareaccess.com";
  const ISSUER = `https://${TEAM_DOMAIN}`;
  const AUDIENCE = "synthetic-access-aud-12345";
  const STAFF_EMAIL = "vet.synthetic@openvpm.clinic";

  let syntheticKeys: Awaited<ReturnType<typeof generateSyntheticAccessKeyPair>>;

  beforeEach(async () => {
    clearCloudflareAccessJwksCache();
    syntheticKeys = await generateSyntheticAccessKeyPair("key-active-1");
    registerSyntheticTestKey(syntheticKeys.publicJwk);

    vi.stubEnv("CLOUDFLARE_ACCESS_ENFORCED", "true");
    vi.stubEnv("CLOUDFLARE_ACCESS_AUD", AUDIENCE);
    vi.stubEnv("CLOUDFLARE_ACCESS_ISSUER", ISSUER);
  });

  afterEach(() => {
    clearCloudflareAccessJwksCache();
    vi.unstubAllEnvs();
  });

  describe("Enforcement Configuration & Bypass Rules", () => {
    it("reports enforced when CLOUDFLARE_ACCESS_ENFORCED=true", () => {
      vi.stubEnv("CLOUDFLARE_ACCESS_ENFORCED", "true");
      vi.stubEnv("CLOUDFLARE_ACCESS_AUD", "");
      expect(isCloudflareAccessEnforced()).toBe(true);
    });

    it("reports enforced when CLOUDFLARE_ACCESS_AUD is configured even without explicit flag", () => {
      vi.stubEnv("CLOUDFLARE_ACCESS_ENFORCED", "");
      vi.stubEnv("CLOUDFLARE_ACCESS_AUD", "some-aud-tag");
      expect(isCloudflareAccessEnforced()).toBe(true);
    });

    it("reports disabled when explicitly set to false", () => {
      vi.stubEnv("CLOUDFLARE_ACCESS_ENFORCED", "false");
      vi.stubEnv("CLOUDFLARE_ACCESS_AUD", "some-aud-tag");
      expect(isCloudflareAccessEnforced()).toBe(false);
    });

    it("exempts health check and verified webhooks/callbacks from perimeter", () => {
      expect(isCloudflareAccessBypassPath("/api/health")).toBe(true);
      expect(isCloudflareAccessBypassPath("/api/health/ready")).toBe(true);
      expect(isCloudflareAccessBypassPath("/api/webhooks/stripe")).toBe(true);
      expect(isCloudflareAccessBypassPath("/api/webhooks/telnyx")).toBe(true);
      expect(isCloudflareAccessBypassPath("/api/v1/callbacks/zatca")).toBe(true);

      // Traversal or lookalike routes must NOT bypass
      expect(isCloudflareAccessBypassPath("/api/webhooksx")).toBe(false);
      expect(isCloudflareAccessBypassPath("/patients")).toBe(false);
      expect(isCloudflareAccessBypassPath("/login")).toBe(false);
      expect(isCloudflareAccessBypassPath("/api/v1/patients")).toBe(false);
    });
  });

  describe("Header Extraction", () => {
    it("extracts assertion and email case-insensitively", () => {
      const reqUpper = new Request("https://openvpm.test/patients", {
        headers: {
          "Cf-Access-Jwt-Assertion": "jwt.sample.token",
          "Cf-Access-Authenticated-User-Email": "staff@openvpm.clinic",
        },
      });
      expect(extractCloudflareAccessAssertion(reqUpper)).toBe("jwt.sample.token");
      expect(extractCloudflareAccessEmail(reqUpper)).toBe("staff@openvpm.clinic");

      const reqLower = new Request("https://openvpm.test/patients", {
        headers: {
          "cf-access-jwt-assertion": "jwt.lower.token",
          "cf-access-authenticated-user-email": "lower@openvpm.clinic",
        },
      });
      expect(extractCloudflareAccessAssertion(reqLower)).toBe("jwt.lower.token");
      expect(extractCloudflareAccessEmail(reqLower)).toBe("lower@openvpm.clinic");
    });
  });

  describe("Valid Tokens & Staff Identity Verification", () => {
    it("successfully verifies a valid signed JWT and parses payload", async () => {
      const token = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "key-active-1",
        payload: {
          iss: ISSUER,
          aud: [AUDIENCE],
          email: STAFF_EMAIL,
          sub: "usr_synthetic_vet_1",
        },
      });

      const result = await verifyCloudflareAccessJwt(token);
      expect(result.valid).toBe(true);
      if (result.valid) {
        expect(result.email).toBe(STAFF_EMAIL);
        expect(result.userId).toBe("usr_synthetic_vet_1");
        expect(result.payload.iss).toBe(ISSUER);
        expect(result.header.alg).toBe("RS256");
      }
    });

    it("verifies full request when headers match JWT payload", async () => {
      const token = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "key-active-1",
        payload: {
          iss: ISSUER,
          aud: [AUDIENCE],
          email: STAFF_EMAIL,
          sub: "usr_synthetic_vet_1",
        },
      });

      const request = new Request("https://openvpm.test/patients", {
        headers: {
          "cf-access-jwt-assertion": token,
          "cf-access-authenticated-user-email": STAFF_EMAIL,
        },
      });

      const result = await verifyCloudflareAccessRequest(request);
      expect(result.valid).toBe(true);
      if (result.valid) {
        expect(result.email).toBe(STAFF_EMAIL);
        expect(result.userId).toBe("usr_synthetic_vet_1");
      }
    });

    it("supports string or array audience claim", async () => {
      const token = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "key-active-1",
        payload: {
          iss: ISSUER,
          aud: AUDIENCE, // single string
          email: STAFF_EMAIL,
        },
      });

      const result = await verifyCloudflareAccessJwt(token);
      expect(result.valid).toBe(true);
    });
  });

  describe("Rejection of Invalid Tokens", () => {
    it("rejects expired tokens", async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const expiredToken = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "key-active-1",
        payload: {
          iss: ISSUER,
          aud: [AUDIENCE],
          email: STAFF_EMAIL,
          exp: nowSec - 300, // 5 minutes in the past
        },
      });

      const result = await verifyCloudflareAccessJwt(expiredToken, {
        clockToleranceSec: 0,
      });
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.reason).toBe("token_expired");
        expect(result.error).toContain("expired");
      }
    });

    it("rejects token with wrong issuer", async () => {
      const wrongIssuerToken = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "key-active-1",
        payload: {
          iss: "https://imposter-team.cloudflareaccess.com",
          aud: [AUDIENCE],
          email: STAFF_EMAIL,
        },
      });

      const result = await verifyCloudflareAccessJwt(wrongIssuerToken);
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.reason).toBe("invalid_issuer");
      }
    });

    it("rejects non-Cloudflare issuer domain", async () => {
      vi.stubEnv("CLOUDFLARE_ACCESS_ISSUER", ""); // allow any valid Cloudflare team
      const rogueToken = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "key-active-1",
        payload: {
          iss: "https://evil-attacker.example.com",
          aud: [AUDIENCE],
          email: STAFF_EMAIL,
        },
      });

      const result = await verifyCloudflareAccessJwt(rogueToken);
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.reason).toBe("invalid_issuer");
      }
    });

    it("rejects token with wrong audience", async () => {
      const wrongAudToken = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "key-active-1",
        payload: {
          iss: ISSUER,
          aud: ["different-corp-aud-999"],
          email: STAFF_EMAIL,
        },
      });

      const result = await verifyCloudflareAccessJwt(wrongAudToken);
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.reason).toBe("invalid_audience");
      }
    });

    it("rejects token when email header does not match JWT payload", async () => {
      const token = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "key-active-1",
        payload: {
          iss: ISSUER,
          aud: [AUDIENCE],
          email: STAFF_EMAIL,
        },
      });

      const spoofedRequest = new Request("https://openvpm.test/patients", {
        headers: {
          "cf-access-jwt-assertion": token,
          "cf-access-authenticated-user-email": "attacker@openvpm.clinic",
        },
      });

      const result = await verifyCloudflareAccessRequest(spoofedRequest);
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.reason).toBe("email_mismatch");
      }
    });

    it("rejects tokens with forged/corrupted signature", async () => {
      const tamperedToken = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "key-active-1",
        payload: {
          iss: ISSUER,
          aud: [AUDIENCE],
          email: STAFF_EMAIL,
        },
        corruptSignature: true,
      });

      const result = await verifyCloudflareAccessJwt(tamperedToken);
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.reason).toBe("invalid_signature");
      }
    });

    it("rejects tokens with unsupported algorithm or missing kid", async () => {
      const badAlgToken = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        header: { alg: "HS256" as never },
      });
      const resAlg = await verifyCloudflareAccessJwt(badAlgToken);
      expect(resAlg.valid).toBe(false);
      if (!resAlg.valid) {
        expect(resAlg.reason).toBe("unsupported_algorithm");
      }

      const missingKidToken = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        header: { kid: "" },
      });
      const resKid = await verifyCloudflareAccessJwt(missingKidToken);
      expect(resKid.valid).toBe(false);
      if (!resKid.valid) {
        expect(resKid.reason).toBe("missing_kid");
      }
    });

    it("rejects token when kid is unknown to JWKS", async () => {
      const unknownKidToken = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "key-unknown-999",
      });

      const result = await verifyCloudflareAccessJwt(unknownKidToken);
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.reason).toBe("key_not_found");
      }
    });
  });

  describe("Direct Origin Rejection", () => {
    it("rejects missing tokens on direct origin request with 401/403", async () => {
      const nakedRequest = new Request("https://origin-direct.test/patients");
      const result = await verifyCloudflareAccessRequest(nakedRequest);

      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.reason).toBe("missing_token");
        const rejection = cloudflareAccessRejectionResponse(nakedRequest, result);
        expect([401, 403]).toContain(rejection.status);
        expect(rejection.headers.get("Cache-Control")).toBe("no-store");
      }
    });

    it("returns JSON 401/403 error for API direct origin requests", async () => {
      const apiReq = new Request("https://origin-direct.test/api/v1/patients", {
        headers: { Accept: "application/json" },
      });
      const result = await verifyCloudflareAccessRequest(apiReq);
      expect(result.valid).toBe(false);
      if (!result.valid) {
        const rejection = cloudflareAccessRejectionResponse(apiReq, result);
        expect([401, 403]).toContain(rejection.status);
        const body = await rejection.json();
        expect(body.error).toContain("Cloudflare Access");
        expect(body.reason).toBe("missing_token");
      }
    });

    it("uses JWKS mock set without network calls", async () => {
      clearCloudflareAccessJwksCache();
      setCloudflareAccessJwksMock([syntheticKeys.publicJwk]);

      const token = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "key-active-1",
        payload: {
          iss: ISSUER,
          aud: [AUDIENCE],
          email: STAFF_EMAIL,
        },
      });

      const result = await verifyCloudflareAccessJwt(token);
      expect(result.valid).toBe(true);
    });
  });

  describe("Middleware Integration & Defense in Depth", () => {
    function makeRequest(path: string, headers: Record<string, string> = {}) {
      return new Request(`https://openvpm.test${path}`, { headers }) as never;
    }

    beforeEach(() => {
      vi.stubEnv("NEXTAUTH_SECRET", "test-secret");
      mocks.getToken.mockReset();
    });

    it("rejects direct origin request missing Cf-Access-Jwt-Assertion on protected route", async () => {
      const response = await middleware(makeRequest("/patients"));
      expect([401, 403]).toContain(response.status);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    });

    it("rejects direct origin request missing Cf-Access-Jwt-Assertion on public route", async () => {
      const response = await middleware(makeRequest("/login"));
      expect([401, 403]).toContain(response.status);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    });

    it("allows bypass paths like /api/health and /api/webhooks without assertion", async () => {
      const healthRes = await middleware(makeRequest("/api/health"));
      expect(healthRes.status).toBe(200);

      const webhookRes = await middleware(makeRequest("/api/webhooks/stripe"));
      expect(webhookRes.status).toBe(200);
    });

    it("rejects expired assertion at middleware with 401/403", async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const expiredToken = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "key-active-1",
        payload: {
          iss: ISSUER,
          aud: [AUDIENCE],
          email: STAFF_EMAIL,
          exp: nowSec - 300,
        },
      });

      const response = await middleware(
        makeRequest("/patients", {
          "cf-access-jwt-assertion": expiredToken,
          "cf-access-authenticated-user-email": STAFF_EMAIL,
        }),
      );
      expect([401, 403]).toContain(response.status);
    });

    it("passes staff identity and enforces NextAuth session redirect when NextAuth token is missing", async () => {
      mocks.getToken.mockResolvedValue(null);
      const validToken = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "key-active-1",
        payload: {
          iss: ISSUER,
          aud: [AUDIENCE],
          email: STAFF_EMAIL,
          sub: "usr_vet_456",
        },
      });

      const response = await middleware(
        makeRequest("/patients", {
          "cf-access-jwt-assertion": validToken,
          "cf-access-authenticated-user-email": STAFF_EMAIL,
        }),
      );

      // Must redirect to /login?next=/patients (NextAuth session required, no bypass!)
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toContain("/login?next=%2Fpatients");
    });

    it("allows access with security headers when both Access perimeter and NextAuth session are valid", async () => {
      mocks.getToken.mockResolvedValue({
        id: "usr_vet_456",
        email: STAFF_EMAIL,
        role: "VET",
      });

      const validToken = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "key-active-1",
        payload: {
          iss: ISSUER,
          aud: [AUDIENCE],
          email: STAFF_EMAIL,
          sub: "usr_vet_456",
        },
      });

      const response = await middleware(
        makeRequest("/patients", {
          "cf-access-jwt-assertion": validToken,
          "cf-access-authenticated-user-email": STAFF_EMAIL,
        }),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Security-Policy")).toBeTruthy();
    });

    it("allows public /login route when Access assertion is valid without requiring NextAuth session", async () => {
      mocks.getToken.mockResolvedValue(null);
      const validToken = await createSyntheticCloudflareAccessJwt({
        keyPair: syntheticKeys.keyPair,
        kid: "key-active-1",
        payload: {
          iss: ISSUER,
          aud: [AUDIENCE],
          email: STAFF_EMAIL,
          sub: "usr_vet_456",
        },
      });

      const response = await middleware(
        makeRequest("/login", {
          "cf-access-jwt-assertion": validToken,
          "cf-access-authenticated-user-email": STAFF_EMAIL,
        }),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
    });
  });
});

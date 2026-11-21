import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appBaseUrl,
  canonicalAppUrl,
  emailVerificationLink,
  isHttpsAppConfigured,
  passwordResetLink,
  portalAccessLink,
  signatureLink,
  staffInviteLink,
  treatmentPlanLink,
} from "../app-url";
import {
  issueKnownDeviceCookie,
  knownDeviceCookieFromHeader,
  knownDeviceCookieName,
  knownDeviceCookieSecure,
} from "../known-device";
import {
  portalSessionCookieName,
  portalSessionCookieOptions,
  portalSessionCookieSecure,
  portalSessionTokenFromCookie,
} from "../portal/session";
import { isAuthSecure } from "../auth";
import {
  clientIpFromRequest,
  proxyWithoutTrustedHops,
  resolveClientIp,
  trustedProxyHops,
} from "../request-ip";

const NOW = new Date("2026-11-21T12:00:00Z");

beforeEach(() => {
  vi.stubEnv("NEXTAUTH_SECRET", "test-secret-at-least-32-characters-long");
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("NEXTAUTH_URL", "http://localhost:3000");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
  vi.stubEnv("OPENVPM_TRUSTED_PROXY_HOPS", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Cloudflare Tunnel & Reverse Proxy Network", () => {
  describe("Task 1: Canonical HTTPS URL Resolution & Link Generation", () => {
    it("resolves canonical HTTPS app URL from NEXTAUTH_URL when behind Cloudflare Tunnel", () => {
      vi.stubEnv("NEXTAUTH_URL", "https://clinic.example.com");
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "");

      expect(appBaseUrl()).toBe("https://clinic.example.com");
      expect(isHttpsAppConfigured()).toBe(true);
    });

    it("resolves canonical HTTPS app URL from NEXT_PUBLIC_APP_URL", () => {
      vi.stubEnv("NEXTAUTH_URL", "");
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.clinic.org");

      expect(appBaseUrl()).toBe("https://app.clinic.org");
      expect(isHttpsAppConfigured()).toBe(true);
    });

    it("prefers canonical HTTPS URL over unconfigured default localhost:3000", () => {
      // In Docker Compose / .env setups, NEXT_PUBLIC_APP_URL might default to localhost:3000
      // while NEXTAUTH_URL is configured with the production Cloudflare Tunnel HTTPS domain.
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      vi.stubEnv("NEXTAUTH_URL", "https://portal.clinic.com");

      expect(appBaseUrl()).toBe("https://portal.clinic.com");
    });

    it("normalizes origins with paths, trailing slashes, or query params", () => {
      vi.stubEnv("NEXTAUTH_URL", "https://clinic.example.com/subpath?foo=bar#hash");
      expect(appBaseUrl()).toBe("https://clinic.example.com");
    });

    it("generates consistent canonical HTTPS links across all customer and staff touchpoints", () => {
      vi.stubEnv("NEXTAUTH_URL", "https://clinic.example.com");

      // 1. Patient Portal Access
      expect(portalAccessLink("portal_token_abc123")).toBe(
        "https://clinic.example.com/portal/access/portal_token_abc123"
      );

      // 2. Staff Invitations
      expect(staffInviteLink("invite_token_staff456")).toBe(
        "https://clinic.example.com/accept-invite?token=invite_token_staff456"
      );

      // 3. Password Reset Links
      expect(passwordResetLink("reset_token_pwd789")).toBe(
        "https://clinic.example.com/reset-password?token=reset_token_pwd789"
      );

      // 4. Email Verification Links
      expect(emailVerificationLink("verify_token_eml012")).toBe(
        "https://clinic.example.com/verify-email?token=verify_token_eml012"
      );

      // 5. Consent & Electronic Signature Links
      expect(signatureLink("sign_token_sig345")).toBe(
        "https://clinic.example.com/sign/sign_token_sig345"
      );

      // 6. Treatment Plan Review Links
      expect(treatmentPlanLink("tp_token_plan678")).toBe(
        "https://clinic.example.com/treatment-plan/tp_token_plan678"
      );

      // 7. General arbitrary canonical paths
      expect(canonicalAppUrl("/api/health")).toBe(
        "https://clinic.example.com/api/health"
      );
    });

    it("fails closed in production if no valid HTTPS URL is configured", () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("NEXTAUTH_URL", "http://insecure.example.com");
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "");

      expect(() => appBaseUrl()).toThrow(
        "Set NEXT_PUBLIC_APP_URL or NEXTAUTH_URL to a valid HTTPS app origin."
      );
    });
  });

  describe("Task 2: Cookie Security Attributes behind HTTPS / Cloudflare Tunnel", () => {
    describe("Known-Device Cookie", () => {
      it("enforces __Host- prefix, Secure, HttpOnly, and SameSite=Lax behind HTTPS", () => {
        vi.stubEnv("NEXTAUTH_URL", "https://clinic.example.com");

        expect(knownDeviceCookieSecure()).toBe(true);
        expect(knownDeviceCookieName()).toBe("__Host-openvpm-device");

        const cookie = issueKnownDeviceCookie(null, "staff@clinic.example", NOW)!;
        expect(cookie.name).toBe("__Host-openvpm-device");
        expect(cookie.options).toMatchObject({
          httpOnly: true,
          secure: true,
          sameSite: "lax",
          path: "/",
        });
        expect(cookie.options.maxAge).toBe(90 * 24 * 60 * 60);
      });

      it("uses insecure cookie name only in local HTTP dev", () => {
        vi.stubEnv("NEXTAUTH_URL", "http://localhost:3000");

        expect(knownDeviceCookieSecure()).toBe(false);
        expect(knownDeviceCookieName()).toBe("openvpm-device");

        const cookie = issueKnownDeviceCookie(null, "staff@clinic.example", NOW)!;
        expect(cookie.name).toBe("openvpm-device");
        expect(cookie.options).toMatchObject({
          httpOnly: true,
          secure: false,
          sameSite: "lax",
          path: "/",
        });
      });

      it("reads __Host- prefixed known-device cookie from Cookie header", () => {
        vi.stubEnv("NEXTAUTH_URL", "https://clinic.example.com");
        const cookie = issueKnownDeviceCookie(null, "staff@clinic.example", NOW)!;

        const header = `__Host-openvpm-device=${cookie.value}; other_cookie=123`;
        expect(knownDeviceCookieFromHeader(header)).toBe(cookie.value);
      });
    });

    describe("Portal Session Cookie", () => {
      it("enforces __Host- prefix, Secure, HttpOnly, and SameSite=Lax when HTTPS is configured", () => {
        vi.stubEnv("NEXTAUTH_URL", "https://clinic.example.com");

        expect(portalSessionCookieSecure()).toBe(true);
        expect(portalSessionCookieName()).toBe("__Host-openvpm_portal_session");

        const options = portalSessionCookieOptions(NOW);
        expect(options).toMatchObject({
          httpOnly: true,
          secure: true,
          sameSite: "lax",
          path: "/",
        });
        expect(options.maxAge).toBe(7 * 24 * 60 * 60);
        expect(options.expires.getTime()).toBe(
          NOW.getTime() + 7 * 24 * 60 * 60 * 1000
        );
      });

      it("falls back to dev cookie name without __Host- on local HTTP dev", () => {
        vi.stubEnv("NODE_ENV", "development");
        vi.stubEnv("NEXTAUTH_URL", "http://localhost:3000");

        expect(portalSessionCookieSecure()).toBe(false);
        expect(portalSessionCookieName()).toBe("openvpm_portal_session");

        const options = portalSessionCookieOptions(NOW);
        expect(options).toMatchObject({
          httpOnly: true,
          secure: false,
          sameSite: "lax",
          path: "/",
        });
      });

      it("extracts 64-char token from __Host-openvpm_portal_session header", () => {
        vi.stubEnv("NEXTAUTH_URL", "https://clinic.example.com");
        const validToken = "a1b2c3d4".repeat(8); // 64 hex characters
        const header = `__Host-openvpm_portal_session=${validToken}; test=1`;

        expect(portalSessionTokenFromCookie(header)).toBe(validToken);
      });
    });

    describe("NextAuth Session Security", () => {
      it("activates secure cookies when HTTPS is configured", () => {
        vi.stubEnv("NEXTAUTH_URL", "https://clinic.example.com");
        expect(isAuthSecure()).toBe(true);

        vi.stubEnv("NEXTAUTH_URL", "http://localhost:3000");
        vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://clinic.example.com");
        expect(isAuthSecure()).toBe(true);
      });

      it("stays disabled on local HTTP dev", () => {
        vi.stubEnv("NEXTAUTH_URL", "http://localhost:3000");
        vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
        expect(isAuthSecure()).toBe(false);
      });
    });
  });

  describe("Task 3: Cloudflare Tunnel Proxy Hop & IP Resolution", () => {
    const TUNNEL_ENV = { OPENVPM_TRUSTED_PROXY_HOPS: "1" };

    it("parses OPENVPM_TRUSTED_PROXY_HOPS correctly", () => {
      expect(trustedProxyHops(TUNNEL_ENV)).toBe(1);
    });

    it("resolves legitimate client IP with hops=1 in direct Cloudflare Tunnel topology", () => {
      // Cloudflare Edge terminates client TLS connection from 198.51.100.42,
      // sets CF-Connecting-IP, and sets X-Forwarded-For.
      // cloudflared forwards headers over tunnel to web:3000 without adding hops.
      const request = {
        headers: {
          "cf-connecting-ip": "198.51.100.42",
          "x-forwarded-for": "198.51.100.42",
          "cf-ray": "8e3b4a2c1d0e5f-FRA",
        },
      };

      const resolved = resolveClientIp(request, TUNNEL_ENV);
      expect(resolved).toEqual({
        ip: "198.51.100.42",
        source: "trusted-proxy",
      });
    });

    it("safely ignores client-forged X-Forwarded-For entries when hops=1", () => {
      // Client sends spoofed X-Forwarded-For: 203.0.113.10.
      // Cloudflare Edge appends the verified client address (198.51.100.42).
      // Header arriving at web:3000: "203.0.113.10, 198.51.100.42".
      // With hops=1: index = entries.length - 1 = 2 - 1 = 1 (198.51.100.42).
      const request = {
        headers: {
          "cf-connecting-ip": "198.51.100.42",
          "x-forwarded-for": "203.0.113.10, 198.51.100.42",
        },
      };

      const resolved = resolveClientIp(request, TUNNEL_ENV);
      expect(resolved).toEqual({
        ip: "198.51.100.42",
        source: "trusted-proxy",
      });
    });

    it("safely ignores multi-spoofed chains when hops=1", () => {
      // Client injects multiple fake hops:
      const request = {
        headers: {
          "cf-connecting-ip": "198.51.100.42",
          "x-forwarded-for": "10.0.0.1, 172.16.0.5, 203.0.113.50, 198.51.100.42",
        },
      };

      const resolved = resolveClientIp(request, TUNNEL_ENV);
      expect(resolved).toEqual({
        ip: "198.51.100.42",
        source: "trusted-proxy",
      });
    });

    it("resolves IPv6 client addresses correctly behind Cloudflare Edge", () => {
      const request = {
        headers: {
          "cf-connecting-ip": "2606:4700:4700::1111",
          "x-forwarded-for": "2606:4700:4700::1111",
        },
      };

      const resolved = resolveClientIp(request, TUNNEL_ENV);
      expect(resolved).toEqual({
        ip: "2606:4700:4700::1111",
        source: "trusted-proxy",
      });
    });

    it("falls back to CF-Connecting-IP if X-Forwarded-For is empty but hops > 0", () => {
      const request = {
        headers: {
          "cf-connecting-ip": "198.51.100.42",
          "x-forwarded-for": "",
        },
      };

      const resolved = resolveClientIp(request, TUNNEL_ENV);
      expect(resolved).toEqual({
        ip: "198.51.100.42",
        source: "trusted-proxy",
      });
    });

    it("demonstrates WHY hops=2 is vulnerable in direct Cloudflare Tunnel topology", () => {
      // PROOF of Task 3 requirement:
      // If an operator mistakenly sets OPENVPM_TRUSTED_PROXY_HOPS=2 in a direct tunnel setup,
      // and an attacker supplies a spoofed IP (203.0.113.10),
      // Cloudflare Edge appends the true IP (198.51.100.42) -> "203.0.113.10, 198.51.100.42".
      // With hops=2: index = 2 - 2 = 0 -> reads the attacker's spoofed IP!
      const request = {
        headers: {
          "cf-connecting-ip": "198.51.100.42",
          "x-forwarded-for": "203.0.113.10, 198.51.100.42",
        },
      };

      const resolvedWithWrongHops = resolveClientIp(request, {
        OPENVPM_TRUSTED_PROXY_HOPS: "2",
      });
      // This demonstrates the flaw of hops=2: it reads the spoofed IP!
      expect(resolvedWithWrongHops.ip).toBe("203.0.113.10");

      // Whereas hops=1 correctly reads the real client IP:
      const resolvedWithCorrectHops = resolveClientIp(request, {
        OPENVPM_TRUSTED_PROXY_HOPS: "1",
      });
      expect(resolvedWithCorrectHops.ip).toBe("198.51.100.42");
    });

    it("requires hops=2 only when an intermediate proxy exists (Cloudflare Edge -> cloudflared -> nginx -> web)", () => {
      // In this topology, nginx ALSO appends its incoming socket IP (Cloudflare daemon / gateway):
      const request = {
        headers: {
          "x-forwarded-for": "198.51.100.42, 172.18.0.2",
        },
      };

      const resolved = resolveClientIp(request, {
        OPENVPM_TRUSTED_PROXY_HOPS: "2",
      });
      expect(resolved).toEqual({
        ip: "198.51.100.42",
        source: "trusted-proxy",
      });
    });

    it("detects unconfigured Cloudflare proxy via cf-connecting-ip or cf-ray", () => {
      // When OPENVPM_TRUSTED_PROXY_HOPS is unset on self-host, presence of Cloudflare
      // headers flags that a proxy is present but hops are unconfigured.
      const requestWithCfIp = {
        headers: { "cf-connecting-ip": "198.51.100.42" },
      };
      expect(proxyWithoutTrustedHops(requestWithCfIp, {})).toBe(true);

      const requestWithCfRay = {
        headers: { "cf-ray": "8e3b4a2c1d0e5f-FRA" },
      };
      expect(proxyWithoutTrustedHops(requestWithCfRay, {})).toBe(true);

      // Once hops are configured, proxyWithoutTrustedHops is satisfied and stays quiet:
      expect(proxyWithoutTrustedHops(requestWithCfIp, TUNNEL_ENV)).toBe(false);
    });

    it("clientIpFromRequest utilizes verified client IP or falls back to CF-Connecting-IP", () => {
      vi.stubEnv("OPENVPM_TRUSTED_PROXY_HOPS", "1");
      const request = {
        headers: {
          "cf-connecting-ip": "198.51.100.42",
          "x-forwarded-for": "10.0.0.1, 198.51.100.42",
        },
      };
      expect(clientIpFromRequest(request)).toBe("198.51.100.42");
    });
  });
});

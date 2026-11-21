/**
 * App URL + auth-link exposure helpers, shared by flows that build auth links
 * (signup verification, password reset, staff invites, portals, signatures).
 */

import { envFlagEnabled } from "@/lib/env-bool";

const LOCAL_APP_BASE_URL = "http://localhost:3000";
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;

type Env = Record<string, string | undefined>;

export function appBaseUrl(env: Env = process.env): string {
  const raw = configuredAppBaseUrl(env);
  const normalized = normalizeAppBaseUrl(raw);
  const isProd = (env.NODE_ENV ?? process.env.NODE_ENV) === "production";
  if (normalized) {
    if (isProd && !isProductionAppBaseUrl(normalized)) {
      throw invalidAppBaseUrlError();
    }
    return normalized;
  }
  if (isProd) {
    throw invalidAppBaseUrlError();
  }
  return LOCAL_APP_BASE_URL;
}

export function configuredAppBaseUrl(env: Env = process.env): string {
  const publicUrl = env.NEXT_PUBLIC_APP_URL?.trim();
  const authUrl = env.NEXTAUTH_URL?.trim();

  const normalizedPublic = normalizeAppBaseUrl(publicUrl);
  const normalizedAuth = normalizeAppBaseUrl(authUrl);

  const publicIsHttps = normalizedPublic?.startsWith("https://") ?? false;
  const authIsHttps = normalizedAuth?.startsWith("https://") ?? false;

  // When running behind HTTPS/Cloudflare Tunnel, prefer canonical HTTPS URL
  if (publicIsHttps && !authIsHttps) return publicUrl!;
  if (authIsHttps && !publicIsHttps) return authUrl!;

  if (publicUrl) return publicUrl;
  if (authUrl) return authUrl;
  return "";
}

export function normalizeAppBaseUrl(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    CONTROL_CHARACTER_PATTERN.test(value)
  ) {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  try {
    const url = new URL(trimmed);
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      url.username !== "" ||
      url.password !== "" ||
      !url.hostname
    ) {
      return null;
    }

    return url.origin;
  } catch {
    return null;
  }
}

export function isProductionAppBaseUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

export function isHttpsAppConfigured(env: Env = process.env): boolean {
  if (env.VERCEL === "1") return true;
  const raw = configuredAppBaseUrl(env);
  const normalized = normalizeAppBaseUrl(raw);
  return normalized?.startsWith("https://") ?? false;
}

function invalidAppBaseUrlError(): Error {
  return new Error(
    "Set NEXT_PUBLIC_APP_URL or NEXTAUTH_URL to a valid HTTPS app origin."
  );
}

/**
 * Canonical URL builder for all generated external links:
 * - Patient portal access links (/portal/access/:token)
 * - Staff invites (/accept-invite?token=:token)
 * - Password resets (/reset-password?token=:token)
 * - Email verification (/verify-email?token=:token)
 * - Treatment plan reviews (/treatment-plan/:token)
 * - Electronic signature / consent capture (/sign/:token)
 */
export function canonicalAppUrl(path: string, env: Env = process.env): string {
  const base = appBaseUrl(env);
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  return `${base}${cleanPath}`;
}

export function portalAccessLink(token: string, env: Env = process.env): string {
  return canonicalAppUrl(`/portal/access/${encodeURIComponent(token)}`, env);
}

export function staffInviteLink(token: string, env: Env = process.env): string {
  return canonicalAppUrl(`/accept-invite?token=${encodeURIComponent(token)}`, env);
}

export function passwordResetLink(token: string, env: Env = process.env): string {
  return canonicalAppUrl(`/reset-password?token=${encodeURIComponent(token)}`, env);
}

export function emailVerificationLink(token: string, env: Env = process.env): string {
  return canonicalAppUrl(`/verify-email?token=${encodeURIComponent(token)}`, env);
}

export function signatureLink(token: string, env: Env = process.env): string {
  return canonicalAppUrl(`/sign/${encodeURIComponent(token)}`, env);
}

export function treatmentPlanLink(token: string, env: Env = process.env): string {
  return canonicalAppUrl(`/treatment-plan/${encodeURIComponent(token)}`, env);
}

/**
 * Whether to return raw auth links (verify/reset/invite URLs) in API responses
 * so they're testable in local dev and explicitly opted-in preview builds.
 */
export function exposeAuthLinksForPreview(): boolean {
  return (
    envFlagEnabled("OPENVPM_EXPOSE_AUTH_LINKS") ||
    process.env.NODE_ENV !== "production"
  );
}

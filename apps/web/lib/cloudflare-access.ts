import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { applySecurityHeaders } from "./security-headers";

export interface CloudflareAccessHeader {
  alg: string;
  kid: string;
  typ?: string;
  [key: string]: unknown;
}

export interface CloudflareAccessPayload {
  iss: string;
  sub: string;
  aud: string | string[];
  email: string;
  exp: number;
  nbf?: number;
  iat?: number;
  type?: string;
  identity_nonce?: string;
  custom?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface CloudflareAccessJwk {
  kid: string;
  kty: string;
  alg?: string;
  use?: string;
  e: string;
  n: string;
  [key: string]: unknown;
}

export interface CloudflareAccessJwks {
  keys: CloudflareAccessJwk[];
  public_certs?: Array<{ kid: string; cert: string }>;
  [key: string]: unknown;
}

export type CloudflareAccessRejectionReason =
  | "missing_token"
  | "invalid_format"
  | "invalid_header"
  | "unsupported_algorithm"
  | "missing_kid"
  | "invalid_issuer"
  | "invalid_audience"
  | "token_expired"
  | "token_not_active"
  | "key_not_found"
  | "invalid_signature"
  | "email_mismatch"
  | "jwks_fetch_failed";

export type CloudflareAccessVerificationResult =
  | {
      valid: true;
      payload: CloudflareAccessPayload;
      header: CloudflareAccessHeader;
      email: string;
      userId: string;
    }
  | {
      valid: false;
      error: string;
      reason: CloudflareAccessRejectionReason;
    };

export interface CloudflareAccessVerifyOptions {
  expectedAudience?: string;
  expectedIssuer?: string;
  teamDomain?: string;
  clockToleranceSec?: number;
  jwks?: CloudflareAccessJwk[] | CloudflareAccessJwks;
  allowExpired?: boolean;
}

export const CLOUDFLARE_ACCESS_BYPASS_PATH_PREFIXES = [
  "/api/health",
  "/api/webhooks",
  "/api/v1/callbacks",
];

/**
 * Checks whether Cloudflare Access enforcement is active.
 * Active if CLOUDFLARE_ACCESS_ENFORCED is "true" or CLOUDFLARE_ACCESS_AUD is non-empty,
 * unless CLOUDFLARE_ACCESS_ENFORCED is explicitly "false".
 */
export function isCloudflareAccessEnforced(): boolean {
  if (process.env.CLOUDFLARE_ACCESS_ENFORCED === "false") {
    return false;
  }
  return (
    process.env.CLOUDFLARE_ACCESS_ENFORCED === "true" ||
    Boolean(process.env.CLOUDFLARE_ACCESS_AUD?.trim())
  );
}

/**
 * Checks whether the request path is exempt from Cloudflare Access perimeter enforcement.
 * Health check and verified webhooks/callbacks bypass perimeter JWT validation.
 */
export function isCloudflareAccessBypassPath(pathname: string): boolean {
  return CLOUDFLARE_ACCESS_BYPASS_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export function normalizeIssuer(issuer: string): string {
  let normalized = issuer.trim();
  if (!normalized.startsWith("http://") && !normalized.startsWith("https://")) {
    normalized = `https://${normalized}`;
  }
  return normalized.replace(/\/+$/, "");
}

export function isValidCloudflareAccessIssuer(issuer: string): boolean {
  const normalized = normalizeIssuer(issuer);
  return /^https:\/\/[a-zA-Z0-9-]+\.cloudflareaccess\.com$/i.test(normalized);
}

export function getExpectedCloudflareAccessIssuer(): string | null {
  const directIssuer = process.env.CLOUDFLARE_ACCESS_ISSUER?.trim();
  if (directIssuer) {
    return normalizeIssuer(directIssuer);
  }
  const teamDomain = process.env.CLOUDFLARE_ACCESS_TEAM_DOMAIN?.trim();
  if (teamDomain) {
    return normalizeIssuer(
      teamDomain.startsWith("http://") || teamDomain.startsWith("https://")
        ? teamDomain
        : `https://${teamDomain}`,
    );
  }
  const teamName = process.env.CLOUDFLARE_ACCESS_TEAM_NAME?.trim();
  if (teamName) {
    return `https://${teamName}.cloudflareaccess.com`;
  }
  return null;
}

export function isAudienceMatching(
  payloadAud: string | string[] | undefined,
  expectedAudience: string,
): boolean {
  if (!payloadAud) return false;
  const expectedList = expectedAudience
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (Array.isArray(payloadAud)) {
    return payloadAud.some((aud) => expectedList.includes(aud));
  }
  if (typeof payloadAud === "string") {
    return expectedList.includes(payloadAud.trim());
  }
  return false;
}

export function isTokenExpired(
  exp: number | undefined,
  clockToleranceSec = 60,
): boolean {
  if (typeof exp !== "number") return true;
  const nowSec = Math.floor(Date.now() / 1000);
  return exp + clockToleranceSec < nowSec;
}

// In-memory key caching and synthetic offline mock state
const JWKS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
let globalJwksMock: CloudflareAccessJwk[] | null = null;
const syntheticTestKeys: Map<string, CloudflareAccessJwk> = new Map();
const jwksCache: Map<string, { keys: CloudflareAccessJwk[]; fetchedAt: number }> = new Map();
const cryptoKeyCache: Map<string, CryptoKey> = new Map();

/**
 * Configure an offline / synthetic mock JWKS set for unit tests and local simulation.
 */
export function setCloudflareAccessJwksMock(
  mock: CloudflareAccessJwks | CloudflareAccessJwk[] | null,
): void {
  if (!mock) {
    globalJwksMock = null;
    return;
  }
  if (Array.isArray(mock)) {
    globalJwksMock = [...mock];
  } else if (Array.isArray(mock.keys)) {
    globalJwksMock = [...mock.keys];
  } else {
    globalJwksMock = null;
  }
}

/**
 * Register a synthetic test key for offline JWT verification.
 */
export function registerSyntheticTestKey(jwk: CloudflareAccessJwk): void {
  syntheticTestKeys.set(jwk.kid, jwk);
}

/**
 * Clears JWKS cache, synthetic test keys, and mock state.
 */
export function clearCloudflareAccessJwksCache(): void {
  globalJwksMock = null;
  syntheticTestKeys.clear();
  jwksCache.clear();
  cryptoKeyCache.clear();
}

/**
 * Extracts Cloudflare Access JWT assertion header from request or Headers object.
 */
export function extractCloudflareAccessAssertion(
  requestOrHeaders: Request | NextRequest | Headers,
): string | null {
  const headers =
    "headers" in requestOrHeaders
      ? (requestOrHeaders.headers as Headers)
      : (requestOrHeaders as Headers);

  const header =
    headers.get("cf-access-jwt-assertion") ||
    headers.get("Cf-Access-Jwt-Assertion");
  return header?.trim() || null;
}

/**
 * Extracts Cloudflare Access authenticated user email header from request or Headers object.
 */
export function extractCloudflareAccessEmail(
  requestOrHeaders: Request | NextRequest | Headers,
): string | null {
  const headers =
    "headers" in requestOrHeaders
      ? (requestOrHeaders.headers as Headers)
      : (requestOrHeaders as Headers);

  const email =
    headers.get("cf-access-authenticated-user-email") ||
    headers.get("Cf-Access-Authenticated-User-Email");
  return email?.trim() || null;
}

// Pure Web Standard Base64Url Helpers (Node.js & Next.js Edge Runtime compatible)
export function base64UrlToUint8Array(base64Url: string): Uint8Array {
  const base64 = base64Url.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (base64.length % 4)) % 4;
  const padded = base64 + "=".repeat(padLen);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function base64UrlDecodeString(base64Url: string): string {
  const bytes = base64UrlToUint8Array(base64Url);
  return new TextDecoder().decode(bytes);
}

export function uint8ArrayToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function stringToBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  return uint8ArrayToBase64Url(bytes);
}

/**
 * Resolves public keys for an issuer, checking mocks, synthetic keys, and remote JWKS endpoint.
 */
export async function getCloudflareAccessJwks(
  issuer: string,
  options?: { jwks?: CloudflareAccessJwk[] | CloudflareAccessJwks },
): Promise<CloudflareAccessJwk[]> {
  // 1. Direct options override
  if (options?.jwks) {
    if (Array.isArray(options.jwks)) return options.jwks;
    if (Array.isArray(options.jwks.keys)) return options.jwks.keys;
  }

  // 2. Global mock (for offline tests)
  if (globalJwksMock) {
    return globalJwksMock;
  }

  // 3. Environment variable mock
  if (process.env.CLOUDFLARE_ACCESS_JWKS_MOCK) {
    try {
      const parsed = JSON.parse(process.env.CLOUDFLARE_ACCESS_JWKS_MOCK);
      if (Array.isArray(parsed)) return parsed;
      if (Array.isArray(parsed.keys)) return parsed.keys;
    } catch {
      // Ignore invalid JSON in env
    }
  }

  // 4. Combined with synthetic test keys
  if (syntheticTestKeys.size > 0) {
    return Array.from(syntheticTestKeys.values());
  }

  // 5. In-memory cache
  const normalized = normalizeIssuer(issuer);
  const cached = jwksCache.get(normalized);
  const now = Date.now();
  if (cached && now - cached.fetchedAt < JWKS_CACHE_TTL_MS) {
    return cached.keys;
  }

  // 6. Network fetch from Cloudflare Access certs endpoint
  const certsUrl = `${normalized}/cdn-cgi/access/certs`;
  const response = await fetch(certsUrl, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(5000),
  });

  if (!response.ok) {
    throw new Error(
      `Failed to fetch JWKS from ${certsUrl} (HTTP status ${response.status})`,
    );
  }

  const data = (await response.json()) as CloudflareAccessJwks;
  const keys = Array.isArray(data.keys) ? data.keys : [];
  jwksCache.set(normalized, { keys, fetchedAt: now });
  return keys;
}

/**
 * Imports a JSON Web Key into a Web Crypto CryptoKey for RS256 signature verification.
 */
export async function importJwkToCryptoKey(
  jwk: CloudflareAccessJwk,
): Promise<CryptoKey> {
  const cacheKey = `${jwk.kid}:${jwk.n}`;
  const existing = cryptoKeyCache.get(cacheKey);
  if (existing) return existing;

  const cryptoKey = await crypto.subtle.importKey(
    "jwk",
    {
      kty: jwk.kty,
      n: jwk.n,
      e: jwk.e,
      alg: jwk.alg || "RS256",
      ext: true,
    },
    {
      name: "RSASSA-PKCS1-v1_5",
      hash: { name: "SHA-256" },
    },
    false,
    ["verify"],
  );

  cryptoKeyCache.set(cacheKey, cryptoKey);
  return cryptoKey;
}

/**
 * Validates a Cloudflare Access JWT string against issuer, audience, expiration, and JWKS signature.
 */
export async function verifyCloudflareAccessJwt(
  token: string,
  options?: CloudflareAccessVerifyOptions,
): Promise<CloudflareAccessVerificationResult> {
  if (!token || typeof token !== "string") {
    return {
      valid: false,
      error: "Missing or invalid token string",
      reason: "missing_token",
    };
  }

  const parts = token.split(".");
  if (parts.length !== 3) {
    return {
      valid: false,
      error: "Malformed JWT token structure",
      reason: "invalid_format",
    };
  }

  const [headerB64, payloadB64, signatureB64] = parts;

  // 1. Parse Header
  let header: CloudflareAccessHeader;
  try {
    const headerJson = base64UrlDecodeString(headerB64);
    header = JSON.parse(headerJson) as CloudflareAccessHeader;
  } catch {
    return {
      valid: false,
      error: "Invalid JWT header encoding or JSON",
      reason: "invalid_header",
    };
  }

  if (header.alg !== "RS256") {
    return {
      valid: false,
      error: `Unsupported JWT algorithm: ${header.alg} (expected RS256)`,
      reason: "unsupported_algorithm",
    };
  }

  if (!header.kid || typeof header.kid !== "string") {
    return {
      valid: false,
      error: "Missing key ID (kid) in JWT header",
      reason: "missing_kid",
    };
  }

  // 2. Parse Payload
  let payload: CloudflareAccessPayload;
  try {
    const payloadJson = base64UrlDecodeString(payloadB64);
    payload = JSON.parse(payloadJson) as CloudflareAccessPayload;
  } catch {
    return {
      valid: false,
      error: "Invalid JWT payload encoding or JSON",
      reason: "invalid_format",
    };
  }

  // 3. Validate Issuer
  if (!payload.iss || typeof payload.iss !== "string") {
    return {
      valid: false,
      error: "Missing issuer (iss) in JWT payload",
      reason: "invalid_issuer",
    };
  }

  const expectedIssuer =
    options?.expectedIssuer ||
    (options?.teamDomain
      ? normalizeIssuer(
          options.teamDomain.includes(".")
            ? options.teamDomain
            : `${options.teamDomain}.cloudflareaccess.com`,
        )
      : getExpectedCloudflareAccessIssuer());

  const normalizedPayloadIssuer = normalizeIssuer(payload.iss);

  if (expectedIssuer) {
    if (normalizedPayloadIssuer !== normalizeIssuer(expectedIssuer)) {
      return {
        valid: false,
        error: `Invalid JWT issuer: expected ${expectedIssuer}, received ${payload.iss}`,
        reason: "invalid_issuer",
      };
    }
  } else {
    if (!isValidCloudflareAccessIssuer(payload.iss)) {
      return {
        valid: false,
        error: `Invalid Cloudflare Access issuer format: ${payload.iss}`,
        reason: "invalid_issuer",
      };
    }
  }

  // 4. Validate Audience
  const expectedAudience =
    options?.expectedAudience || process.env.CLOUDFLARE_ACCESS_AUD?.trim();

  if (expectedAudience) {
    if (!isAudienceMatching(payload.aud, expectedAudience)) {
      return {
        valid: false,
        error: `Invalid JWT audience: token aud ${JSON.stringify(payload.aud)} does not match expected audience`,
        reason: "invalid_audience",
      };
    }
  }

  // 5. Validate Expiration and Not Before
  const clockTolerance = options?.clockToleranceSec ?? 60;
  if (!options?.allowExpired) {
    if (isTokenExpired(payload.exp, clockTolerance)) {
      return {
        valid: false,
        error: `JWT token has expired (exp: ${payload.exp})`,
        reason: "token_expired",
      };
    }

    if (
      typeof payload.nbf === "number" &&
      payload.nbf - clockTolerance > Math.floor(Date.now() / 1000)
    ) {
      return {
        valid: false,
        error: `JWT token is not active yet (nbf: ${payload.nbf})`,
        reason: "token_not_active",
      };
    }
  }

  // 6. Fetch JWKS & Cryptographic Signature Verification
  let keys: CloudflareAccessJwk[];
  try {
    keys = await getCloudflareAccessJwks(payload.iss, options);
  } catch (err) {
    return {
      valid: false,
      error: `Failed to retrieve JWKS certificates: ${(err as Error).message}`,
      reason: "jwks_fetch_failed",
    };
  }

  const matchingJwk = keys.find((k) => k.kid === header.kid);
  if (!matchingJwk) {
    return {
      valid: false,
      error: `No public key found matching kid: ${header.kid}`,
      reason: "key_not_found",
    };
  }

  try {
    const cryptoKey = await importJwkToCryptoKey(matchingJwk);
    const signatureBytes = base64UrlToUint8Array(signatureB64);
    const dataBytes = new TextEncoder().encode(`${headerB64}.${payloadB64}`);

    const verified = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      signatureBytes as unknown as BufferSource,
      dataBytes as unknown as BufferSource,
    );

    if (!verified) {
      return {
        valid: false,
        error: "JWT signature verification failed",
        reason: "invalid_signature",
      };
    }
  } catch (err) {
    return {
      valid: false,
      error: `Cryptographic verification error: ${(err as Error).message}`,
      reason: "invalid_signature",
    };
  }

  return {
    valid: true,
    payload,
    header,
    email: payload.email || (payload.identity_email as string) || "",
    userId: payload.sub || "",
  };
}

/**
 * Validates Cloudflare Access identity headers on an incoming HTTP request.
 * Verifies Cf-Access-Jwt-Assertion and matches Cf-Access-Authenticated-User-Email.
 */
export async function verifyCloudflareAccessRequest(
  request: Request | NextRequest,
  options?: CloudflareAccessVerifyOptions,
): Promise<CloudflareAccessVerificationResult> {
  const token = extractCloudflareAccessAssertion(request);
  if (!token) {
    return {
      valid: false,
      error: "Missing Cf-Access-Jwt-Assertion header",
      reason: "missing_token",
    };
  }

  const verification = await verifyCloudflareAccessJwt(token, options);
  if (!verification.valid) {
    return verification;
  }

  const headerEmail = extractCloudflareAccessEmail(request);
  if (headerEmail && verification.email) {
    if (headerEmail.trim().toLowerCase() !== verification.email.trim().toLowerCase()) {
      return {
        valid: false,
        error: `User email header (${headerEmail}) does not match assertion payload email (${verification.email})`,
        reason: "email_mismatch",
      };
    }
  }

  return verification;
}

/**
 * Generates an appropriate 401 or 403 HTTP rejection response with security headers.
 * Direct origin requests lacking valid Cf-Access-Jwt-Assertion are rejected with 401/403.
 */
export function cloudflareAccessRejectionResponse(
  request: Request | NextRequest,
  result: { error: string; reason: CloudflareAccessRejectionReason; status?: number },
): NextResponse {
  const requestUrl = new URL(request.url);
  const pathname = requestUrl.pathname;
  const isApi =
    pathname.startsWith("/api/") ||
    request.headers.get("accept")?.includes("application/json");

  // Missing token (direct origin bypass) or audience/issuer tampering: 403.
  // Expired token or cryptographic invalidity: 401.
  const status =
    result.status ??
    (result.reason === "missing_token" || result.reason === "invalid_audience"
      ? 403
      : 401);

  if (isApi) {
    return applySecurityHeaders(
      NextResponse.json(
        {
          error: "Cloudflare Access verification failed",
          detail: result.error,
          reason: result.reason,
        },
        {
          status,
          headers: {
            "Cache-Control": "no-store",
            "X-Cloudflare-Access-Status": "rejected",
          },
        },
      ),
    );
  }

  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Access Denied - Cloudflare Access Required</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="font-family:system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem;line-height:1.5">
<h1>${status === 403 ? "403 Forbidden" : "401 Unauthorized"} - Perimeter Access Required</h1>
<p>Direct origin access to OpenVPM is restricted. Requests must pass through the Cloudflare Access perimeter.</p>
<p><strong>Reason:</strong> ${result.error}</p>
</body>
</html>`;

  return applySecurityHeaders(
    new NextResponse(html, {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Cloudflare-Access-Status": "rejected",
      },
    }),
  );
}

// ---------------------------------------------------------------------------
// Synthetic Test Utilities (for offline tests & verification suites)
// ---------------------------------------------------------------------------

export interface SyntheticKeyPairResult {
  keyPair: CryptoKeyPair;
  publicJwk: CloudflareAccessJwk;
}

/**
 * Generates an RSA key pair suitable for synthetic Cloudflare Access JWT testing.
 */
export async function generateSyntheticAccessKeyPair(
  kid = "synthetic-cf-access-key-1",
): Promise<SyntheticKeyPairResult> {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );

  const exported = (await crypto.subtle.exportKey(
    "jwk",
    keyPair.publicKey,
  )) as JsonWebKey;

  const publicJwk: CloudflareAccessJwk = {
    kid,
    kty: "RSA",
    alg: "RS256",
    use: "sig",
    e: exported.e || "AQAB",
    n: exported.n || "",
  };

  return { keyPair, publicJwk };
}

export interface CreateSyntheticJwtOptions {
  keyPair: CryptoKeyPair;
  kid?: string;
  header?: Partial<CloudflareAccessHeader>;
  payload?: Partial<CloudflareAccessPayload>;
  corruptSignature?: boolean;
}

/**
 * Creates a cryptographically signed synthetic Cloudflare Access JWT for unit testing.
 */
export async function createSyntheticCloudflareAccessJwt(
  options: CreateSyntheticJwtOptions,
): Promise<string> {
  const kid = options.kid || "synthetic-cf-access-key-1";

  const header: CloudflareAccessHeader = {
    alg: "RS256",
    kid,
    typ: "JWT",
    ...options.header,
  };

  const nowSec = Math.floor(Date.now() / 1000);
  const payload: CloudflareAccessPayload = {
    iss: "https://synthetic-team.cloudflareaccess.com",
    aud: ["synthetic-access-aud-12345"],
    sub: "usr_synthetic_staff_987",
    email: "vet.synthetic@openvpm.clinic",
    exp: nowSec + 3600,
    iat: nowSec,
    type: "app",
    identity_nonce: "nonce_synthetic_abc",
    ...options.payload,
  };

  const headerB64 = stringToBase64Url(JSON.stringify(header));
  const payloadB64 = stringToBase64Url(JSON.stringify(payload));
  const toSign = new TextEncoder().encode(`${headerB64}.${payloadB64}`);

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    options.keyPair.privateKey,
    toSign as unknown as BufferSource,
  );

  let signatureBytes = new Uint8Array(signature);
  if (options.corruptSignature) {
    signatureBytes = new Uint8Array(signatureBytes);
    signatureBytes[0] = (signatureBytes[0] ^ 0xff);
  }

  const signatureB64 = uint8ArrayToBase64Url(signatureBytes);
  return `${headerB64}.${payloadB64}.${signatureB64}`;
}

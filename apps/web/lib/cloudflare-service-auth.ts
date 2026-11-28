function getNodeCrypto(): typeof import("crypto") | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("crypto");
  } catch {
    return null;
  }
}

function normalizePosixPath(p: string): string {
  const parts = p.split("/").filter(Boolean);
  const stack: string[] = [];
  for (const part of parts) {
    if (part === ".") continue;
    if (part === "..") {
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return "/" + stack.join("/");
}

export interface CloudflareServiceAuthResult {
  ok: boolean;
  status?: 401 | 403;
  error?: string;
  clientId?: string;
  authType?: "service_token" | "jwt";
  enforced: boolean;
}

export interface ConfiguredServiceToken {
  clientId: string;
  clientSecret: string;
}

export interface CloudflareServiceAuthConfig {
  enforced: boolean;
  serviceTokens: ConfiguredServiceToken[];
  audience?: string;
  issuer?: string;
  jwtSecret?: string;
  publicKey?: string;
}

/**
 * Parses and returns configured Cloudflare Access Service Auth settings from environment.
 */
export function getCloudflareServiceAuthConfig(): CloudflareServiceAuthConfig {
  const enforced =
    process.env.CLOUDFLARE_ACCESS_SERVICE_AUTH_ENFORCED === "true" ||
    process.env.CLOUDFLARE_ACCESS_SERVICE_AUTH_ENFORCED === "1" ||
    Boolean(
      process.env.CLOUDFLARE_ACCESS_SERVICE_CLIENT_ID &&
        process.env.CLOUDFLARE_ACCESS_SERVICE_CLIENT_SECRET,
    ) ||
    Boolean(process.env.CLOUDFLARE_ACCESS_SERVICE_TOKENS);

  const tokens: ConfiguredServiceToken[] = [];

  const singleId = process.env.CLOUDFLARE_ACCESS_SERVICE_CLIENT_ID?.trim();
  const singleSecret =
    process.env.CLOUDFLARE_ACCESS_SERVICE_CLIENT_SECRET?.trim();
  if (singleId && singleSecret) {
    tokens.push({ clientId: singleId, clientSecret: singleSecret });
  }

  const multiTokens = process.env.CLOUDFLARE_ACCESS_SERVICE_TOKENS?.trim();
  if (multiTokens) {
    if (multiTokens.startsWith("[") || multiTokens.startsWith("{")) {
      try {
        const parsed = JSON.parse(multiTokens);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of list) {
          if (item?.clientId && item?.clientSecret) {
            tokens.push({
              clientId: String(item.clientId).trim(),
              clientSecret: String(item.clientSecret).trim(),
            });
          }
        }
      } catch (err) {
        console.error(
          "[cloudflare-service-auth] failed to parse CLOUDFLARE_ACCESS_SERVICE_TOKENS JSON:",
          err,
        );
      }
    } else {
      // Comma-separated pairs e.g. "id1:sec1,id2:sec2"
      for (const pair of multiTokens.split(",")) {
        const [id, secret] = pair.split(":").map((s) => s.trim());
        if (id && secret) {
          tokens.push({ clientId: id, clientSecret: secret });
        }
      }
    }
  }

  const audience =
    process.env.CLOUDFLARE_ACCESS_SERVICE_AUD?.trim() ||
    process.env.CLOUDFLARE_ACCESS_AUD?.trim() ||
    undefined;

  let issuer =
    process.env.CLOUDFLARE_ACCESS_ISSUER?.trim() ||
    process.env.CLOUDFLARE_ACCESS_TEAM_DOMAIN?.trim() ||
    undefined;
  if (issuer && !issuer.startsWith("http://") && !issuer.startsWith("https://")) {
    issuer = `https://${issuer}`;
  }

  const jwtSecret = process.env.CLOUDFLARE_ACCESS_SERVICE_JWT_SECRET?.trim() || undefined;
  const publicKey = process.env.CLOUDFLARE_ACCESS_SERVICE_PUBLIC_KEY?.trim() || undefined;

  return {
    enforced,
    serviceTokens: tokens,
    audience,
    issuer,
    jwtSecret,
    publicKey,
  };
}

/**
 * Checks whether Cloudflare Access Service Auth is configured / enforced.
 */
export function isCloudflareServiceAuthConfigured(): boolean {
  return getCloudflareServiceAuthConfig().enforced;
}

/**
 * Constant-time string comparison preventing timing attacks.
 */
export function safeCompareString(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}

function getHeaderCaseInsensitive(
  headers: Headers | Record<string, string | string[] | undefined>,
  name: string,
): string | null {
  if (typeof (headers as Headers).get === "function") {
    const val = (headers as Headers).get(name);
    return val ? val.trim() : null;
  }
  const record = headers as Record<string, string | string[] | undefined>;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === lower) {
      if (Array.isArray(value)) return value[0] ? value[0].trim() : null;
      return typeof value === "string" ? value.trim() : null;
    }
  }
  return null;
}

export interface JwtClaims {
  iss?: string;
  aud?: string | string[];
  sub?: string;
  exp?: number;
  nbf?: number;
  iat?: number;
  identity_type?: string;
  type?: string;
  common_name?: string;
  [key: string]: unknown;
}

/**
 * Decodes and validates a Cloudflare Access Service Token JWT.
 */
export function verifyServiceTokenJwt(
  jwt: string,
  config: CloudflareServiceAuthConfig,
): { valid: boolean; claims?: JwtClaims; error?: string; expired?: boolean } {
  const parts = jwt.split(".");
  if (parts.length !== 3) {
    return { valid: false, error: "Invalid JWT format" };
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  let header: { alg?: string; kid?: string; typ?: string };
  let payload: JwtClaims;

  try {
    header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    return { valid: false, error: "Malformed JWT payload or header" };
  }

  // 1. Expiration check (with 60s tolerance for clock drift)
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp === "number") {
    if (now > payload.exp + 60) {
      return { valid: false, expired: true, error: "JWT has expired" };
    }
  }

  // 2. Not before check
  if (typeof payload.nbf === "number") {
    if (now < payload.nbf - 60) {
      return { valid: false, error: "JWT not yet valid" };
    }
  }

  // 3. Issuer check
  if (config.issuer && payload.iss) {
    const expectedIss = config.issuer.replace(/\/+$/, "").toLowerCase();
    const actualIss = payload.iss.replace(/\/+$/, "").toLowerCase();
    if (expectedIss !== actualIss) {
      return { valid: false, error: `JWT issuer mismatch: expected ${expectedIss}, got ${actualIss}` };
    }
  }

  // 4. Audience check
  if (config.audience) {
    const actualAud = payload.aud;
    let audMatch = false;
    if (Array.isArray(actualAud)) {
      audMatch = actualAud.includes(config.audience);
    } else if (typeof actualAud === "string") {
      audMatch = actualAud === config.audience;
    }
    if (!audMatch) {
      return { valid: false, error: "JWT audience mismatch" };
    }
  }

  // 5. Signature verification if key or secret configured
  if (config.jwtSecret) {
    const cryptoModule = getNodeCrypto();
    if (!cryptoModule) {
      return { valid: false, error: "Crypto not available in runtime" };
    }
    const expectedSig = cryptoModule.createHmac("sha256", config.jwtSecret)
      .update(`${headerB64}.${payloadB64}`)
      .digest("base64url");
    if (!safeCompareString(signatureB64, expectedSig)) {
      return { valid: false, error: "JWT HMAC signature mismatch" };
    }
  } else if (config.publicKey && (header.alg === "RS256" || header.alg === "ES256")) {
    try {
      const cryptoModule = getNodeCrypto();
      if (!cryptoModule) {
        return { valid: false, error: "Crypto not available in runtime" };
      }
      const verifier = cryptoModule.createVerify(header.alg === "RS256" ? "RSA-SHA256" : "SHA256");
      verifier.update(`${headerB64}.${payloadB64}`);
      const sigBuf = Buffer.from(signatureB64, "base64url");
      if (!verifier.verify(config.publicKey, sigBuf)) {
        return { valid: false, error: "JWT public key signature verification failed" };
      }
    } catch (err) {
      return { valid: false, error: `JWT signature check exception: ${String(err)}` };
    }
  }

  return { valid: true, claims: payload };
}

/**
 * Validates Cloudflare Access Service Auth (M2M) from incoming request or headers.
 *
 * Supports:
 * - CF-Access-Client-Id and CF-Access-Client-Secret headers.
 * - Cf-Access-Jwt-Assertion header.
 * - Authorization: Bearer <jwt> assertion.
 *
 * If Service Auth is not configured/enforced, returns { ok: true, enforced: false }.
 * If configured and credentials missing -> returns 401.
 * If configured and credentials invalid or expired -> returns 403.
 */
export function validateCloudflareServiceAuth(
  reqOrHeaders: Request | Headers | Record<string, string | string[] | undefined>,
): CloudflareServiceAuthResult {
  const config = getCloudflareServiceAuthConfig();
  if (!config.enforced) {
    return { ok: true, enforced: false };
  }

  const headers =
    "headers" in reqOrHeaders && reqOrHeaders.headers
      ? (reqOrHeaders.headers as Headers)
      : (reqOrHeaders as Headers | Record<string, string | string[] | undefined>);

  const clientId =
    getHeaderCaseInsensitive(headers, "cf-access-client-id") ||
    getHeaderCaseInsensitive(headers, "x-cf-access-client-id");
  const clientSecret =
    getHeaderCaseInsensitive(headers, "cf-access-client-secret") ||
    getHeaderCaseInsensitive(headers, "x-cf-access-client-secret");

  const jwtAssertion =
    getHeaderCaseInsensitive(headers, "cf-access-jwt-assertion") ||
    getHeaderCaseInsensitive(headers, "x-cf-access-jwt-assertion");

  const authHeader = getHeaderCaseInsensitive(headers, "authorization");
  const bearerJwt =
    authHeader?.startsWith("Bearer ") && authHeader.slice(7).trim().split(".").length === 3
      ? authHeader.slice(7).trim()
      : null;

  // 1. Validate Service Token headers (Client-Id + Client-Secret)
  if (clientId || clientSecret) {
    if (!clientId || !clientSecret) {
      return {
        ok: false,
        status: 401,
        error: "Missing Cloudflare Access Service Auth client ID or secret.",
        enforced: true,
      };
    }

    if (config.serviceTokens.length === 0) {
      // Service auth enforced but no valid tokens configured on server
      return {
        ok: false,
        status: 403,
        error: "No Cloudflare Access service tokens configured on server.",
        enforced: true,
      };
    }

    const matched = config.serviceTokens.some(
      (t) =>
        safeCompareString(t.clientId, clientId) &&
        safeCompareString(t.clientSecret, clientSecret),
    );

    if (!matched) {
      return {
        ok: false,
        status: 403,
        error: "Invalid Cloudflare Access Service Auth credentials.",
        enforced: true,
      };
    }

    return {
      ok: true,
      status: undefined,
      clientId,
      authType: "service_token",
      enforced: true,
    };
  }

  // 2. Validate Service Token JWT assertion
  const candidateJwt = jwtAssertion || bearerJwt;
  if (candidateJwt) {
    const verified = verifyServiceTokenJwt(candidateJwt, config);
    if (verified.expired) {
      return {
        ok: false,
        status: 403,
        error: "Expired Cloudflare Access Service Auth JWT assertion.",
        enforced: true,
      };
    }
    if (!verified.valid) {
      return {
        ok: false,
        status: 403,
        error: verified.error || "Invalid Cloudflare Access Service Auth JWT assertion.",
        enforced: true,
      };
    }

    const sub = verified.claims?.sub || verified.claims?.common_name || "service-token";
    return {
      ok: true,
      clientId: sub,
      authType: "jwt",
      enforced: true,
    };
  }

  // 3. No service auth credentials supplied
  return {
    ok: false,
    status: 401,
    error: "Missing Cloudflare Access Service Auth credentials.",
    enforced: true,
  };
}

/**
 * Checks if a pathname is a designated external webhook or callback path.
 *
 * Strictly allows:
 * - /api/webhooks/*
 * - /api/v1/callbacks/*
 *
 * Normalizes path to prevent directory traversal attacks (e.g. /api/webhooks/../v1/patients).
 */
export function isDesignatedCallbackPath(pathname: string): boolean {
  if (!pathname || typeof pathname !== "string") return false;

  // Strip query strings or hashes
  const cleanPath = pathname.split("?")[0].split("#")[0];

  // Decode URI components carefully to catch %2e%2e encoded traversal
  let decoded = cleanPath;
  try {
    decoded = decodeURIComponent(cleanPath);
  } catch {
    // Malformed URI encoding
    return false;
  }

  // Posix normalization resolves /foo/../bar into /bar
  const normalized = normalizePosixPath(decoded);

  const isWebhook =
    normalized === "/api/webhooks" ||
    normalized.startsWith("/api/webhooks/");

  const isCallback =
    normalized === "/api/v1/callbacks" ||
    normalized.startsWith("/api/v1/callbacks/");

  return isWebhook || isCallback;
}

/**
 * Returns true if a path is strictly exempted from Cloudflare Access perimeter enforcement.
 *
 * Designated bypass paths:
 * - /api/health
 * - Designated webhooks: /api/webhooks/*
 * - Designated callbacks: /api/v1/callbacks/*
 */
export function isRestrictedBypassPath(pathname: string): boolean {
  if (!pathname || typeof pathname !== "string") return false;

  const cleanPath = pathname.split("?")[0].split("#")[0];
  let decoded = cleanPath;
  try {
    decoded = decodeURIComponent(cleanPath);
  } catch {
    return false;
  }
  const normalized = normalizePosixPath(decoded);

  if (normalized === "/api/health") {
    return true;
  }

  return isDesignatedCallbackPath(normalized);
}

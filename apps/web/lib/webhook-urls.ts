import { promises as dns } from "node:dns";

export const WEBHOOK_URL_MAX_LENGTH = 2048;

/**
 * Standard default ports permitted when test-network allowlist is active.
 * 5678 is the canonical n8n default port.
 */
export const DEFAULT_ALLOWED_TEST_PORTS: readonly number[] = Object.freeze([5678]);

const WEBHOOK_URL_PROTOCOLS = new Set(["http:", "https:"]);

const FORBIDDEN_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.local",
  "instance-data",
  "instance-data.ec2.internal",
  "169.254.169.254",
  "100.100.100.200",
]);

const FORBIDDEN_HOSTNAME_SUFFIXES: readonly string[] = Object.freeze([
  ".localhost",
  ".google.internal",
  ".internal",
  ".local",
  ".lan",
  ".home",
  ".corp",
]);

export interface WebhookUrlValidationOptions {
  /**
   * Whether to permit the restricted test-network allowlist
   * (permitting explicitly configured ports like 5678 on 127.0.0.1 / localhost).
   * Generic private ranges (10.x, 172.16-31.x, 192.168.x) and cloud metadata
   * remain strictly forbidden even when allowTestNetwork is true.
   */
  allowTestNetwork?: boolean;
  /**
   * Explicitly allowed ports when allowTestNetwork is active.
   * Defaults to [5678] (n8n port).
   */
  allowedTestPorts?: number[];
  /**
   * Explicitly allowed hostnames or IPs for test environments.
   * Defaults to ['localhost', '127.0.0.1', '::1', '[::1]'].
   */
  allowedTestHosts?: string[];
  /**
   * Whether to enforce HTTPS protocol exclusively. Defaults to false.
   */
  requireHttps?: boolean;
  /**
   * Custom DNS lookup implementation for DNS rebinding validation and testing.
   */
  dnsLookup?: (hostname: string) => Promise<string[]>;
}

export interface WebhookUrlValidationResult {
  valid: boolean;
  reason?: string;
  parsedUrl?: URL;
  isTestNetwork?: boolean;
}

export interface WebhookRedirectValidationResult {
  safe: boolean;
  reason?: string;
  targetUrl?: string;
}

export interface DnsValidationResult {
  safe: boolean;
  ips: string[];
  reason?: string;
}

/**
 * Converts a standard dotted-decimal IPv4 string into a 32-bit unsigned integer.
 * Returns null if the format is not a canonical 4-octet IPv4 string.
 */
export function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;

  let num = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    // Reject octal leading zeros (e.g. 0177)
    if (part.length > 1 && part.startsWith("0")) return null;
    const octet = parseInt(part, 10);
    if (octet < 0 || octet > 255) return null;
    num = ((num << 8) + octet) >>> 0;
  }
  return num;
}

/**
 * Parses an IPv6 string into 8 16-bit numbers.
 * Handles bracketed IPv6, :: compression, and IPv4-mapped IPv6 suffixes.
 */
export function parseIpv6Groups(ip: string): number[] | null {
  let clean = ip.replace(/^\[|\]$/g, "").toLowerCase().trim();
  const zoneIndex = clean.indexOf("%");
  if (zoneIndex !== -1) {
    clean = clean.substring(0, zoneIndex);
  }

  // Handle embedded IPv4 (e.g. ::ffff:192.168.1.1)
  if (clean.includes(".")) {
    const lastColon = clean.lastIndexOf(":");
    if (lastColon === -1) return null;
    const v4Str = clean.substring(lastColon + 1);
    const v4Parts = v4Str.split(".").map(Number);
    if (v4Parts.length !== 4 || v4Parts.some((n) => isNaN(n) || n < 0 || n > 255)) {
      return null;
    }
    const high = ((v4Parts[0] << 8) | v4Parts[1]).toString(16);
    const low = ((v4Parts[2] << 8) | v4Parts[3]).toString(16);
    clean = clean.substring(0, lastColon) + ":" + high + ":" + low;
  }

  const doubleColon = clean.indexOf("::");
  if (doubleColon !== -1) {
    if (clean.indexOf("::", doubleColon + 2) !== -1) {
      return null; // Multiple '::' are illegal
    }
    const leftStr = clean.substring(0, doubleColon);
    const rightStr = clean.substring(doubleColon + 2);
    const left = leftStr ? leftStr.split(":") : [];
    const right = rightStr ? rightStr.split(":") : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 0) return null;
    const zeros = new Array(missing).fill("0");
    clean = [...left, ...zeros, ...right].join(":");
  }

  const parts = clean.split(":");
  if (parts.length !== 8) return null;

  const groups: number[] = [];
  for (const part of parts) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
    const val = parseInt(part, 16);
    if (isNaN(val) || val < 0 || val > 0xffff) return null;
    groups.push(val);
  }

  return groups;
}

interface IpClassification {
  isForbidden: boolean;
  reason?: string;
  isLoopback?: boolean;
}

/**
 * Validates a 32-bit unsigned IPv4 against forbidden ranges (RFC 1918, RFC 1122, RFC 3927, Cloud Metadata).
 */
export function classifyIpv4Uint32(ip: number): IpClassification {
  // 0.0.0.0/8 (Current network / "this host")
  if ((ip >>> 24) === 0) {
    return { isForbidden: true, reason: "Current network (0.0.0.0/8)" };
  }

  // 10.0.0.0/8 (RFC 1918 Private network)
  if ((ip >>> 24) === 10) {
    return { isForbidden: true, reason: "Private network (10.0.0.0/8)" };
  }

  // 100.64.0.0/10 (RFC 6598 Shared address space / CGNAT)
  if ((ip >>> 22) === ((100 << 2) | 1)) {
    return { isForbidden: true, reason: "Carrier-Grade NAT (100.64.0.0/10)" };
  }

  // 127.0.0.0/8 (RFC 1122 Loopback)
  if ((ip >>> 24) === 127) {
    return { isForbidden: true, reason: "Loopback address (127.0.0.0/8)", isLoopback: true };
  }

  // 169.254.0.0/16 (RFC 3927 Link-local & AWS/GCP/Azure cloud metadata 169.254.169.254)
  if ((ip >>> 16) === ((169 << 8) | 254)) {
    return { isForbidden: true, reason: "Link-local / Cloud metadata (169.254.0.0/16)" };
  }

  // 172.16.0.0/12 (RFC 1918 Private network: 172.16.0.0 - 172.31.255.255)
  if ((ip >>> 20) === ((172 << 4) | 1)) {
    return { isForbidden: true, reason: "Private network (172.16.0.0/12)" };
  }

  // 192.0.0.0/24 (RFC 6890 IETF Protocol Assignments)
  if ((ip >>> 24) === 192 && ((ip >>> 16) & 0xff) === 0 && ((ip >>> 8) & 0xff) === 0) {
    return { isForbidden: true, reason: "IETF protocol assignments (192.0.0.0/24)" };
  }

  // 192.0.2.0/24 (RFC 5737 TEST-NET-1)
  if ((ip >>> 8) === ((192 << 16) | (0 << 8) | 2)) {
    return { isForbidden: true, reason: "Documentation TEST-NET-1 (192.0.2.0/24)" };
  }

  // 192.88.99.0/24 (RFC 7526 6to4 relay anycast)
  if ((ip >>> 8) === ((192 << 16) | (88 << 8) | 99)) {
    return { isForbidden: true, reason: "6to4 Relay (192.88.99.0/24)" };
  }

  // 192.168.0.0/16 (RFC 1918 Private network)
  if ((ip >>> 16) === ((192 << 8) | 168)) {
    return { isForbidden: true, reason: "Private network (192.168.0.0/16)" };
  }

  // 198.18.0.0/15 (RFC 2544 Network Interconnect Benchmark)
  if ((ip >>> 17) === ((198 << 7) | 9)) {
    return { isForbidden: true, reason: "Benchmark testing network (198.18.0.0/15)" };
  }

  // 198.51.100.0/24 (RFC 5737 TEST-NET-2)
  if ((ip >>> 8) === ((198 << 16) | (51 << 8) | 100)) {
    return { isForbidden: true, reason: "Documentation TEST-NET-2 (198.51.100.0/24)" };
  }

  // 203.0.113.0/24 (RFC 5737 TEST-NET-3)
  if ((ip >>> 8) === ((203 << 16) | (0 << 8) | 113)) {
    return { isForbidden: true, reason: "Documentation TEST-NET-3 (203.0.113.0/24)" };
  }

  // 224.0.0.0/4 (Multicast, Reserved, Broadcast: 224.0.0.0 - 255.255.255.255)
  if ((ip >>> 28) >= 14) {
    return { isForbidden: true, reason: "Multicast or reserved IP range (224.0.0.0/4+)" };
  }

  // 100.100.100.200 (Alibaba Cloud internal metadata server)
  if (ip === 0x646464c8) {
    return { isForbidden: true, reason: "Cloud metadata service (100.100.100.200)" };
  }

  return { isForbidden: false };
}

/**
 * Validates parsed IPv6 groups against forbidden ranges.
 */
export function classifyIpv6Groups(groups: number[]): IpClassification {
  // Loopback ::1
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) {
    return { isForbidden: true, reason: "IPv6 Loopback (::1)", isLoopback: true };
  }

  // Unspecified ::
  if (groups.every((g) => g === 0)) {
    return { isForbidden: true, reason: "IPv6 Unspecified address (::)" };
  }

  // Unique Local Address fc00::/7 (fc00:: - fdff:ffff:...)
  if ((groups[0] & 0xfe00) === 0xfc00) {
    return { isForbidden: true, reason: "IPv6 Unique Local Address (fc00::/7)" };
  }

  // Link-Local unicast fe80::/10 (fe80:: - febf:ffff:...)
  if ((groups[0] & 0xffc0) === 0xfe80) {
    return { isForbidden: true, reason: "IPv6 Link-Local Unicast (fe80::/10)" };
  }

  // Multicast ff00::/8
  if ((groups[0] & 0xff00) === 0xff00) {
    return { isForbidden: true, reason: "IPv6 Multicast (ff00::/8)" };
  }

  // Discard Prefix 100::/64 (RFC 6666)
  if (groups[0] === 0x100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) {
    return { isForbidden: true, reason: "IPv6 Discard Prefix (100::/64)" };
  }

  // Documentation 2001:db8::/32 (RFC 3849)
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) {
    return { isForbidden: true, reason: "IPv6 Documentation (2001:db8::/32)" };
  }

  // IPv4-mapped IPv6 (::ffff:0:0/96)
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const v4Num = ((groups[6] << 16) | groups[7]) >>> 0;
    const v4Class = classifyIpv4Uint32(v4Num);
    if (v4Class.isForbidden) {
      return {
        isForbidden: true,
        reason: `IPv4-mapped IPv6 address: ${v4Class.reason}`,
        isLoopback: v4Class.isLoopback,
      };
    }
  }

  // IPv4-translated (::ffff:0:0:0/96)
  if (groups.slice(0, 4).every((g) => g === 0) && groups[4] === 0xffff && groups[5] === 0) {
    const v4Num = ((groups[6] << 16) | groups[7]) >>> 0;
    const v4Class = classifyIpv4Uint32(v4Num);
    if (v4Class.isForbidden) {
      return {
        isForbidden: true,
        reason: `IPv4-translated IPv6 address: ${v4Class.reason}`,
        isLoopback: v4Class.isLoopback,
      };
    }
  }

  // 64:ff9b::/96 (Well-Known Prefix for IPv4/IPv6 translation)
  if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0)) {
    const v4Num = ((groups[6] << 16) | groups[7]) >>> 0;
    const v4Class = classifyIpv4Uint32(v4Num);
    if (v4Class.isForbidden) {
      return {
        isForbidden: true,
        reason: `IPv4/IPv6 translated address: ${v4Class.reason}`,
        isLoopback: v4Class.isLoopback,
      };
    }
  }

  return { isForbidden: false };
}

/**
 * Checks whether an IP literal (IPv4 or IPv6) is forbidden by SSRF rules.
 */
export function classifyIpAddress(ip: string): IpClassification {
  const clean = ip.replace(/^\[|\]$/g, "").trim();

  // Try IPv4
  const v4Num = ipv4ToUint32(clean);
  if (v4Num !== null) {
    return classifyIpv4Uint32(v4Num);
  }

  // Try IPv6
  const v6Groups = parseIpv6Groups(clean);
  if (v6Groups !== null) {
    return classifyIpv6Groups(v6Groups);
  }

  return { isForbidden: false };
}

function isConfiguredTestHost(hostname: string, options?: WebhookUrlValidationOptions): boolean {
  const normHost = hostname.replace(/^\[|\]$/g, "").toLowerCase().trim();

  const allowedHosts = options?.allowedTestHosts ?? [
    "localhost",
    "127.0.0.1",
    "::1",
  ];

  for (const host of allowedHosts) {
    const normAllowed = host.replace(/^\[|\]$/g, "").toLowerCase().trim();
    if (normHost === normAllowed || normHost.endsWith("." + normAllowed)) {
      return true;
    }
  }

  return false;
}

/**
 * Validates a webhook URL against SSRF policy and format constraints.
 * Provides detailed diagnostics on rejection reasons.
 */
export function validateWebhookUrl(
  value: string,
  options?: WebhookUrlValidationOptions,
): WebhookUrlValidationResult {
  if (typeof value !== "string" || value.length === 0) {
    return { valid: false, reason: "Webhook URL is empty" };
  }

  if (value.length > WEBHOOK_URL_MAX_LENGTH) {
    return {
      valid: false,
      reason: `Webhook URL exceeds maximum length of ${WEBHOOK_URL_MAX_LENGTH} characters`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { valid: false, reason: "Webhook URL could not be parsed as a valid URL" };
  }

  // Protocol check
  if (!WEBHOOK_URL_PROTOCOLS.has(parsed.protocol)) {
    return {
      valid: false,
      reason: `Webhook URL protocol '${parsed.protocol}' is not supported (only HTTP and HTTPS are permitted)`,
      parsedUrl: parsed,
    };
  }

  if (options?.requireHttps && parsed.protocol !== "https:") {
    return {
      valid: false,
      reason: "Webhook URL must use HTTPS",
      parsedUrl: parsed,
    };
  }

  // Forbid userinfo credentials in webhook URLs (e.g. http://user:pass@example.com)
  if (parsed.username || parsed.password) {
    return {
      valid: false,
      reason: "Webhook URLs must not contain embedded user credentials",
      parsedUrl: parsed,
    };
  }

  const rawHostname = parsed.hostname.toLowerCase().trim();
  const cleanHostname = rawHostname.replace(/^\[|\]$/g, "");

  // Determine port
  const port = parsed.port
    ? parseInt(parsed.port, 10)
    : parsed.protocol === "https:"
      ? 443
      : 80;

  if (isNaN(port) || port < 1 || port > 65535) {
    return {
      valid: false,
      reason: "Webhook URL contains an invalid port number",
      parsedUrl: parsed,
    };
  }

  // Test-network allowlist handling (e.g. local n8n on 127.0.0.1:5678)
  const allowTestNetwork = options?.allowTestNetwork ?? false;
  const allowedTestPorts = options?.allowedTestPorts ?? DEFAULT_ALLOWED_TEST_PORTS;

  // Check IP literal first
  const ipClass = classifyIpAddress(cleanHostname);

  if (ipClass.isLoopback || isConfiguredTestHost(cleanHostname, options)) {
    if (allowTestNetwork) {
      if (allowedTestPorts.includes(port)) {
        return { valid: true, parsedUrl: parsed, isTestNetwork: true };
      }
      return {
        valid: false,
        reason: `Port ${port} on test network host '${rawHostname}' is not permitted (allowed ports: ${allowedTestPorts.join(", ")})`,
        parsedUrl: parsed,
      };
    }
    return {
      valid: false,
      reason: `Access to loopback/local test host '${rawHostname}' is forbidden in production/default policy`,
      parsedUrl: parsed,
    };
  }

  // If the host is any other forbidden IP (RFC 1918, link-local, cloud metadata)
  if (ipClass.isForbidden) {
    return {
      valid: false,
      reason: `Destination IP is forbidden by SSRF policy: ${ipClass.reason}`,
      parsedUrl: parsed,
    };
  }

  // Hostname string checks against metadata & local suffixes
  if (FORBIDDEN_HOSTNAMES.has(cleanHostname)) {
    return {
      valid: false,
      reason: `Hostname '${rawHostname}' is forbidden by SSRF policy (cloud metadata or local host)`,
      parsedUrl: parsed,
    };
  }

  for (const suffix of FORBIDDEN_HOSTNAME_SUFFIXES) {
    if (cleanHostname.endsWith(suffix)) {
      return {
        valid: false,
        reason: `Hostname suffix '${suffix}' is forbidden by SSRF policy`,
        parsedUrl: parsed,
      };
    }
  }

  return { valid: true, parsedUrl: parsed };
}

/**
 * Primary SSRF-protected validator for webhook delivery URLs.
 */
export function isAllowedWebhookUrl(
  value: string,
  options?: WebhookUrlValidationOptions,
): boolean {
  return validateWebhookUrl(value, options).valid;
}

/**
 * Backward-compatible delivery URL check.
 * Strictly enforces SSRF protections (forbidding private IPs and cloud metadata).
 */
export function isWebhookDeliveryUrl(
  value: string,
  options?: WebhookUrlValidationOptions,
): boolean {
  return isAllowedWebhookUrl(value, options);
}

/**
 * Guard to validate redirect targets during webhook delivery.
 * Prevents SSRF redirection to internal hosts, metadata, or protocol downgrade.
 */
export function validateWebhookRedirect(
  originalUrl: string,
  redirectUrl: string,
  options?: WebhookUrlValidationOptions,
): WebhookRedirectValidationResult {
  let targetUrl: URL;
  try {
    targetUrl = new URL(redirectUrl, originalUrl);
  } catch {
    return { safe: false, reason: "Redirect URL could not be resolved" };
  }

  // Downgrade protection: HTTPS must not redirect to HTTP unless test network is active
  let orig: URL | null = null;
  try {
    orig = new URL(originalUrl);
  } catch {
    // Ignore invalid original
  }

  if (orig && orig.protocol === "https:" && targetUrl.protocol === "http:" && !options?.allowTestNetwork) {
    return {
      safe: false,
      reason: "Redirect protocol downgrade from HTTPS to HTTP is forbidden",
      targetUrl: targetUrl.href,
    };
  }

  const validation = validateWebhookUrl(targetUrl.href, options);
  if (!validation.valid) {
    return {
      safe: false,
      reason: `Redirect target is forbidden: ${validation.reason}`,
      targetUrl: targetUrl.href,
    };
  }

  return {
    safe: true,
    targetUrl: targetUrl.href,
  };
}

/**
 * Returns true if the redirect destination passes all security guards.
 */
export function isSafeWebhookRedirect(
  originalUrl: string,
  redirectUrl: string,
  options?: WebhookUrlValidationOptions,
): boolean {
  return validateWebhookRedirect(originalUrl, redirectUrl, options).safe;
}

/**
 * Guard against DNS rebinding attacks.
 * Resolves the hostname and ensures EVERY resolved IP address passes SSRF inspection.
 */
export async function validateWebhookHostDns(
  hostnameOrUrl: string,
  options?: WebhookUrlValidationOptions,
): Promise<DnsValidationResult> {
  let hostname = hostnameOrUrl;

  try {
    const url = new URL(hostnameOrUrl);
    hostname = url.hostname;
  } catch {
    // hostnameOrUrl was likely just a hostname
  }

  hostname = hostname.replace(/^\[|\]$/g, "").toLowerCase().trim();

  // If already an IP address, validate directly
  const directIpClass = classifyIpAddress(hostname);
  if (directIpClass.isForbidden) {
    if (directIpClass.isLoopback && options?.allowTestNetwork) {
      return { safe: true, ips: [hostname] };
    }
    return {
      safe: false,
      ips: [hostname],
      reason: `Host is a forbidden IP address: ${directIpClass.reason}`,
    };
  }

  let resolvedIps: string[] = [];

  try {
    if (options?.dnsLookup) {
      resolvedIps = await options.dnsLookup(hostname);
    } else {
      const records = await dns.lookup(hostname, { all: true });
      resolvedIps = records.map((r) => r.address);
    }
  } catch (err) {
    return {
      safe: false,
      ips: [],
      reason: `DNS lookup failed for host '${hostname}': ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (resolvedIps.length === 0) {
    return {
      safe: false,
      ips: [],
      reason: `DNS lookup returned no IP addresses for host '${hostname}'`,
    };
  }

  for (const resolvedIp of resolvedIps) {
    const ipClass = classifyIpAddress(resolvedIp);
    if (ipClass.isForbidden) {
      if (ipClass.isLoopback && options?.allowTestNetwork) {
        continue;
      }
      return {
        safe: false,
        ips: resolvedIps,
        reason: `DNS resolution for '${hostname}' returned forbidden IP '${resolvedIp}': ${ipClass.reason}`,
      };
    }
  }

  return {
    safe: true,
    ips: resolvedIps,
  };
}

/**
 * Complete pre-flight validation combining format, SSRF policy, and DNS rebinding checks.
 */
export async function resolveAndValidateWebhookUrl(
  urlString: string,
  options?: WebhookUrlValidationOptions,
): Promise<{ safe: boolean; reason?: string; ips: string[]; url?: URL }> {
  const urlValidation = validateWebhookUrl(urlString, options);
  if (!urlValidation.valid || !urlValidation.parsedUrl) {
    return {
      safe: false,
      reason: urlValidation.reason,
      ips: [],
    };
  }

  const dnsValidation = await validateWebhookHostDns(urlValidation.parsedUrl.hostname, options);
  if (!dnsValidation.safe) {
    return {
      safe: false,
      reason: dnsValidation.reason,
      ips: dnsValidation.ips,
      url: urlValidation.parsedUrl,
    };
  }

  return {
    safe: true,
    ips: dnsValidation.ips,
    url: urlValidation.parsedUrl,
  };
}

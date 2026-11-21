import { inspect } from "node:util";

/**
 * Regular expressions for detecting and redacting sensitive data & PII.
 */
const PATTERNS = {
  // API Keys matching OpenVPM prefix
  apiKey: /\bovpm_[A-Za-z0-9_-]{10,}\b/g,
  // Bearer authentication tokens
  bearerToken: /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  // Basic authentication credentials
  basicAuth: /Basic\s+[A-Za-z0-9+/=]{10,}/gi,
  // JWT tokens (3 base64url segments separated by dots)
  jwtToken: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  // Generic hex/alphanumeric tokens (e.g. 32-64 char secrets)
  secretToken: /\b(?:token|secret|key|passwd|password)\s*[:=]\s*["']?([A-Za-z0-9_-]{16,})["']?/gi,
  // Email addresses
  email: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  // Saudi National ID & Iqama (10 digits starting with 1 or 2)
  saudiNationalId: /\b[12]\d{9}\b/g,
  // Saudi IBANs (SA followed by 22 alphanumeric chars)
  saudiIban: /\bSA\d{2}[A-Z0-9]{20}\b/gi,
  // Payment card numbers (13-19 digits, with spaces/dashes)
  creditCard: /\b(?:\d{4}[ -]?){3}\d{4}\b/g,
  // Saudi / International phone numbers (+966..., 05..., etc.)
  phone: /(?:\+?966|00966|0)?5[0-9]{8}\b|\b\+[1-9]\d{7,14}\b/g,
};

/**
 * Keys in objects whose values should always be completely redacted.
 */
const SENSITIVE_KEY_SUBSTRINGS = [
  "password",
  "secret",
  "token",
  "apikey",
  "api_key",
  "authorization",
  "cookie",
  "set-cookie",
  "privatekey",
  "private_key",
  "credential",
  "credentials",
  "sessionid",
  "session_token",
];

const PII_KEY_SUBSTRINGS = [
  "email",
  "phone",
  "phonenumber",
  "telephone",
  "mobile",
  "nationalid",
  "national_id",
  "iqama",
  "iban",
  "creditcard",
  "cardnumber",
  "card_number",
  "cvv",
  "cvc",
  "ssn",
  "taxnumber",
  "tax_number",
  "vatnumber",
  "vat_number",
];

function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase().replace(/[-_]/g, "");
  return SENSITIVE_KEY_SUBSTRINGS.some((s) => lower.includes(s.replace(/[-_]/g, "")));
}

function isPiiKey(key: string): boolean {
  const lower = key.toLowerCase().replace(/[-_]/g, "");
  return PII_KEY_SUBSTRINGS.some((s) => lower.includes(s.replace(/[-_]/g, "")));
}

/**
 * Redact sensitive patterns in raw string text.
 */
export function redactString(text: string): string {
  if (typeof text !== "string") {
    return text;
  }

  return text
    .replace(PATTERNS.apiKey, "[REDACTED_API_KEY]")
    .replace(PATTERNS.bearerToken, "Bearer [REDACTED_TOKEN]")
    .replace(PATTERNS.basicAuth, "Basic [REDACTED_AUTH]")
    .replace(PATTERNS.jwtToken, "[REDACTED_JWT]")
    .replace(PATTERNS.email, "[REDACTED_EMAIL]")
    .replace(PATTERNS.saudiIban, "[REDACTED_IBAN]")
    .replace(PATTERNS.creditCard, "[REDACTED_CARD]")
    .replace(PATTERNS.phone, "[REDACTED_PHONE]")
    .replace(PATTERNS.saudiNationalId, "[REDACTED_NATIONAL_ID]");
}

/**
 * Deeply redact an arbitrary object, array, or primitive.
 * Strips secrets, tokens, API keys, and PII.
 * Prevents circular references.
 */
export function redactSensitiveData<T>(input: T, seen = new WeakSet()): T {
  if (input === null || input === undefined) {
    return input;
  }

  if (typeof input === "string") {
    return redactString(input) as unknown as T;
  }

  if (typeof input === "number" || typeof input === "boolean" || typeof input === "bigint") {
    return input;
  }

  if (typeof input === "function") {
    return "[Function]" as unknown as T;
  }

  if (typeof input !== "object") {
    return input;
  }

  // Handle circular references
  if (seen.has(input as object)) {
    return "[Circular]" as unknown as T;
  }
  seen.add(input as object);

  // Handle Error instances
  if (input instanceof Error) {
    const redactedError = new Error(redactString(input.message));
    redactedError.name = input.name;
    if (input.stack) {
      redactedError.stack = redactString(input.stack);
    }
    if ((input as any).cause) {
      (redactedError as any).cause = redactSensitiveData((input as any).cause, seen);
    }
    return redactedError as unknown as T;
  }

  // Handle Date
  if (input instanceof Date) {
    return new Date(input.getTime()) as unknown as T;
  }

  // Handle Arrays
  if (Array.isArray(input)) {
    return input.map((item) => redactSensitiveData(item, seen)) as unknown as T;
  }

  // Handle plain objects and dictionaries
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (isSensitiveKey(key)) {
      result[key] = "[REDACTED_SECRET]";
    } else if (isPiiKey(key)) {
      result[key] = "[REDACTED_PII]";
    } else {
      result[key] = redactSensitiveData(value, seen);
    }
  }

  return result as T;
}

export interface SafeLogger {
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

export type LogLevel = "debug" | "info" | "warn" | "error";

function formatLogMessage(
  level: LogLevel,
  prefix: string,
  args: unknown[],
): string {
  const timestamp = new Date().toISOString();
  const levelTag = level.toUpperCase().padEnd(5);
  const formattedArgs = args.map((arg) => {
    const redacted = redactSensitiveData(arg);
    if (typeof redacted === "string") {
      return redacted;
    }
    return inspect(redacted, {
      depth: 6,
      colors: false,
      compact: false,
      breakLength: 120,
    });
  });

  return `[${timestamp}] [MCP${prefix ? `:${prefix}` : ""}] [${levelTag}] ${formattedArgs.join(" ")}\n`;
}

/**
 * Safe logger for OpenVPM MCP server.
 *
 * CRITICAL RULE:
 * - STDOUT is reserved exclusively for JSON-RPC MCP messages.
 * - Under NO circumstances may logs be emitted to stdout.
 * - All log levels (debug, info, warn, error) are routed directly to STDERR.
 * - All messages, arguments, and stack traces are stripped of API keys, tokens, and PII.
 */
export function createSafeLogger(prefix = ""): SafeLogger {
  const writeStderr = (level: LogLevel, args: unknown[]) => {
    try {
      const msg = formatLogMessage(level, prefix, args);
      process.stderr.write(msg);
    } catch {
      // In worst-case stderr write failures, silently fail rather than crashing stdio
    }
  };

  return {
    debug(...args: unknown[]) {
      if (process.env.DEBUG || process.env.NODE_ENV === "development") {
        writeStderr("debug", args);
      }
    },
    info(...args: unknown[]) {
      writeStderr("info", args);
    },
    warn(...args: unknown[]) {
      writeStderr("warn", args);
    },
    error(...args: unknown[]) {
      writeStderr("error", args);
    },
  };
}

export const safeLogger: SafeLogger = createSafeLogger();

/**
 * Intercepts console.log, console.info, and console.debug to ensure that
 * no component in the process accidentally emits logs to stdout, which would
 * corrupt the MCP JSON-RPC protocol stream.
 *
 * All intercepted calls are sanitized and routed to stderr.
 * Returns a restore function.
 */
export function installStdioSafeLogging(): () => void {
  const originalLog = console.log;
  const originalInfo = console.info;
  const originalDebug = console.debug;
  const originalWarn = console.warn;
  const originalError = console.error;

  console.log = (...args: unknown[]) => {
    safeLogger.info(...args);
  };

  console.info = (...args: unknown[]) => {
    safeLogger.info(...args);
  };

  console.debug = (...args: unknown[]) => {
    safeLogger.debug(...args);
  };

  console.warn = (...args: unknown[]) => {
    safeLogger.warn(...args);
  };

  console.error = (...args: unknown[]) => {
    safeLogger.error(...args);
  };

  return function uninstallStdioSafeLogging() {
    console.log = originalLog;
    console.info = originalInfo;
    console.debug = originalDebug;
    console.warn = originalWarn;
    console.error = originalError;
  };
}

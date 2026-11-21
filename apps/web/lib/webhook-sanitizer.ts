/**
 * Webhook payload sanitizer.
 *
 * Enforces strict privacy and security rules before webhook delivery:
 * 1. Lab privacy: `lab_result.created` (and related lab events) must not contain
 *    sensitive clinical findings, lab test result bodies, or clinical notes.
 * 2. Identity privacy: Strips Saudi National ID / Iqama numbers (`nationalId`,
 *    `iqamaNumber`, `idNumber` and variants) from generic payloads.
 * 3. Immutability: Returns a fresh sanitized payload without mutating the caller's input.
 */

const NATIONAL_ID_KEY_PATTERNS: RegExp[] = [
  /^national_?id(_?number)?$/i,
  /^iqama(_?number|_?no)?$/i,
  /^id_?number$/i,
  /^saudi_?id$/i,
  /^nin$/i,
];

const LAB_SENSITIVE_KEY_PATTERNS: RegExp[] = [
  /^findings?$/i,
  /^clinical_?findings?$/i,
  /^lab_?findings?$/i,
  /^clinical_?notes?$/i,
  /^lab_?notes?$/i,
  /^specimen_?notes?$/i,
  /^clinical_?summary$/i,
  /^result_?values?$/i,
  /^result_?body$/i,
  /^lab_?result_?body$/i,
  /^test_?result_?body$/i,
  /^test_?results?$/i,
  /^interpretation$/i,
  /^reference_?range$/i,
  /^abnormal_?flag$/i,
  /^(raw_?)?observations?$/i,
  /^diagnostic_?report$/i,
  /^body$/i,
  /^notes?$/i,
  /^results$/i,
];

export function isNationalIdKey(key: string): boolean {
  return NATIONAL_ID_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

export function isLabSensitiveKey(key: string, value?: unknown): boolean {
  if (key.toLowerCase() === "result") {
    // If "result" is an object/record, we allow the container but sanitize its contents.
    // If it is a primitive (e.g. string/number like "Positive" or 14.5), it's the result value body.
    return value === null || value === undefined || typeof value !== "object";
  }
  return LAB_SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

export function isLabResultEvent(event: string): boolean {
  const normalized = event.toLowerCase();
  return (
    normalized === "lab_result.created" ||
    normalized.startsWith("lab_result.") ||
    normalized.startsWith("lab_order.") ||
    normalized.includes("lab_result")
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function sanitizeWebhookPayload<T = Record<string, any>>(
  event: string,
  payload: T
): T {
  if (payload === null || payload === undefined || typeof payload !== "object") {
    return payload;
  }

  const isLab = isLabResultEvent(event);

  function sanitizeValue(value: unknown): unknown {
    if (value === null || value === undefined) {
      return value;
    }

    if (Array.isArray(value)) {
      return value.map((item) => sanitizeValue(item));
    }

    if (value instanceof Date) {
      return new Date(value.getTime());
    }

    if (isPlainObject(value)) {
      const sanitized: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(value)) {
        // Strip national ID / Iqama numbers from any generic payload
        if (isNationalIdKey(key)) {
          continue;
        }

        // Strip sensitive lab test result findings/clinical notes on lab events
        if (isLab && isLabSensitiveKey(key, val)) {
          continue;
        }

        sanitized[key] = sanitizeValue(val);
      }
      return sanitized;
    }

    // Return primitives and other types as-is
    return value;
  }

  return sanitizeValue(payload) as T;
}

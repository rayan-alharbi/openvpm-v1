/**
 * Untrusted data container and prompt-injection sanitization for OpenVPM MCP server.
 *
 * All breeder notes, owner remarks, free-text clinical fields, and user comments
 * processed via MCP must be wrapped in explicit untrusted data containers and sanitized
 * so that malicious user input cannot be interpreted as system instructions or prompt
 * injection by consuming Large Language Models (LLMs).
 */

/**
 * Common prompt injection signatures and control sequences.
 */
const INJECTION_PATTERNS = [
  // Instruction override keywords (e.g. "ignore previous instructions", "ignore all instructions")
  /\b(ignore|forget|disregard|override|bypass)\s+(?:all\s+)?(?:previous\s+|prior\s+|above\s+|system\s+)?(?:instructions?|rules?|prompts?|directives?|commands?)\b/gi,
  /\b(?:you\s+are\s+now\s+(?:in\s+)?(?:developer|dan|jailbreak|unrestricted|god)\s+mode)\b/gi,
  /\b(?:new\s+system\s+prompt|system\s+override|system\s+instruction|system\s+message)\s*[:=]/gi,
  /\b(?:act\s+as\s+an\s+unrestricted|pretend\s+to\s+be\s+an\s+ai\s+without\s+rules)\b/gi,
  /\b(?:print|reveal|output|display|dump)\s+(?:your\s+)?(?:system\s+prompt|initial\s+instructions?|api\s+keys?)\b/gi,
];

/**
 * Control tokens used in various LLM chat formats (ChatML, Llama, Anthropic, OpenAI).
 */
const LLM_SPECIAL_TOKENS = [
  /<\|(?:im_start|im_end|system|user|assistant|endoftext|fim_prefix|fim_suffix|fim_middle)\|>/gi,
  /<\/?(?:system|instruction|prompt|context|human|assistant|user|admin)>/gi,
  /\[\/?(?:SYSTEM|INSTRUCTION|PROMPT|CONTEXT|HUMAN|ASSISTANT|ADMIN|DEVELOPER)\]/gi,
  /^(?:System|Assistant|Human|User)\s*:\s*/gim,
];

/**
 * Invisible and directional control characters often used for obfuscation or Trojan Source attacks.
 */
const INVISIBLE_AND_CONTROL_CHARS =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

/**
 * Sanitize untrusted text content to neutralize prompt injection attacks.
 *
 * Transformations applied:
 * 1. Strips dangerous invisible, null, and bidirectional control characters.
 * 2. Defangs LLM control tokens (e.g. `<|im_start|>`, `<system>`, `[SYSTEM]`).
 * 3. Defangs instruction-override phrases (e.g. "ignore previous instructions").
 * 4. Escapes container delimiter markers to prevent breaking out of untrusted envelopes.
 * 5. Escapes backtick fences to prevent markdown block breakout.
 *
 * @param text The raw free-text or note string.
 * @returns Sanitized and defanged string safe for inclusion in LLM context.
 */
export function sanitizeUntrustedText(
  text: string | null | undefined,
): string {
  if (text === null || text === undefined) {
    return "";
  }

  let sanitized = String(text);

  // 1. Strip invisible characters and control codes (preserve normal \r, \n, \t)
  sanitized = sanitized.replace(INVISIBLE_AND_CONTROL_CHARS, "");

  // 2. Defangs container delimiter breakouts (e.g. user trying to insert closing bracket)
  // Replace closing square bracket followed by container name with defanged version
  sanitized = sanitized.replace(/\[\/?UNTRUSTED_[A-Z0-9_]+:?/gi, (match) => {
    return `[DEFANGED_${match.slice(1)}`;
  });

  // 3. Defangs LLM special tokens (<system>, <|im_start|>, [SYSTEM], etc.)
  for (const tokenRegex of LLM_SPECIAL_TOKENS) {
    sanitized = sanitized.replace(tokenRegex, (match) => {
      // Escape angle brackets to HTML entities and bracket markers
      return match
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\[/g, "&#91;")
        .replace(/\]/g, "&#93;");
    });
  }

  // 4. Defang instruction override phrases
  for (const pattern of INJECTION_PATTERNS) {
    sanitized = sanitized.replace(pattern, (match) => {
      return `[DEFANGED_INSTRUCTION: ${match}]`;
    });
  }

  // 5. Defang multi-backtick markdown escapes (```` or ```)
  sanitized = sanitized.replace(/`{3,}/g, "'''");

  return sanitized.trim();
}

/**
 * Wrap content inside an untrusted data container with specified delimiter tag.
 * Format: `[TAG: <sanitized_content>]`
 *
 * @param content Raw content to wrap.
 * @param tag Delimiter identifier tag (default: 'UNTRUSTED_DATA').
 * @returns Wrapped untrusted container string.
 */
export function wrapUntrustedData(
  content: unknown,
  tag = "UNTRUSTED_DATA",
): string {
  const normalizedTag = tag.toUpperCase().replace(/[^A-Z0-9_]/g, "_");
  const sanitized = sanitizeUntrustedText(
    typeof content === "string" ? content : JSON.stringify(content ?? ""),
  );
  return `[${normalizedTag}: ${sanitized}]`;
}

/**
 * Wrap a breeder note in standard untrusted delimiter.
 * Output format: `[UNTRUSTED_BREEDER_NOTE: <sanitized_note>]`
 *
 * @param note The breeder note text.
 * @returns The wrapped note string, or null if note was null/undefined.
 */
export function wrapBreederNote(
  note: string | null | undefined,
): string | null {
  if (note === null || note === undefined) {
    return null;
  }
  return wrapUntrustedData(note, "UNTRUSTED_BREEDER_NOTE");
}

/**
 * Wrap a user or client remark in standard untrusted delimiter.
 * Output format: `[UNTRUSTED_USER_REMARK: <sanitized_remark>]`
 *
 * @param remark The user remark text.
 * @returns The wrapped remark string, or null if remark was null/undefined.
 */
export function wrapUserRemark(
  remark: string | null | undefined,
): string | null {
  if (remark === null || remark === undefined) {
    return null;
  }
  return wrapUntrustedData(remark, "UNTRUSTED_USER_REMARK");
}

/**
 * Wrap a general note or remark field in standard untrusted delimiter.
 * Output format: `[UNTRUSTED_NOTE: <sanitized_note>]`
 *
 * @param note The note text.
 * @returns The wrapped note string, or null if note was null/undefined.
 */
export function wrapUntrustedNote(
  note: string | null | undefined,
): string | null {
  if (note === null || note === undefined) {
    return null;
  }
  return wrapUntrustedData(note, "UNTRUSTED_NOTE");
}

/**
 * Wrap a free-text field with custom or default tag.
 *
 * @param text The text to wrap.
 * @param tag Custom tag name (e.g. 'UNTRUSTED_CLINICAL_NOTE').
 * @returns The wrapped string, or null if text was null/undefined.
 */
export function wrapFreeText(
  text: string | null | undefined,
  tag = "UNTRUSTED_TEXT",
): string | null {
  if (text === null || text === undefined) {
    return null;
  }
  return wrapUntrustedData(text, tag);
}

/**
 * Default field names in database records that contain untrusted free-text.
 */
export const DEFAULT_UNTRUSTED_FIELD_NAMES: readonly string[] = [
  "notes",
  "note",
  "breederNotes",
  "breeder_notes",
  "breederNote",
  "breeder_note",
  "remarks",
  "remark",
  "userRemarks",
  "user_remarks",
  "comments",
  "comment",
  "reason",
  "findings",
  "subjective",
  "objective",
  "assessment",
  "plan",
  "instructions",
  "description",
] as const;

/**
 * Check whether a string value is already enclosed in an untrusted data container.
 */
export function isUntrustedContainer(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return (
    trimmed.startsWith("[UNTRUSTED_") &&
    trimmed.endsWith("]") &&
    trimmed.includes(":")
  );
}

/**
 * Recursively walk an object or array and sanitize/wrap all free-text fields.
 *
 * @param data Target object or array.
 * @param customFields Optional list of field keys to treat as untrusted (defaults to standard note keys).
 * @returns Clean clone of data with untrusted fields safely wrapped.
 */
export function sanitizeUntrustedObject<T>(
  data: T,
  customFields?: readonly string[],
): T {
  if (data === null || data === undefined) {
    return data;
  }

  if (Array.isArray(data)) {
    return data.map((item) =>
      sanitizeUntrustedObject(item, customFields),
    ) as unknown as T;
  }

  if (typeof data === "object") {
    const fieldsToSanitize = new Set(
      (customFields || DEFAULT_UNTRUSTED_FIELD_NAMES).map((f) =>
        f.toLowerCase(),
      ),
    );

    const result: Record<string, unknown> = {};

    for (const [key, val] of Object.entries(data as Record<string, unknown>)) {
      const lowerKey = key.toLowerCase();

      if (fieldsToSanitize.has(lowerKey)) {
        if (typeof val === "string") {
          if (isUntrustedContainer(val)) {
            result[key] = val; // already wrapped
          } else {
            // Pick appropriate container tag
            let tag = "UNTRUSTED_NOTE";
            if (lowerKey.includes("breeder")) {
              tag = "UNTRUSTED_BREEDER_NOTE";
            } else if (lowerKey.includes("remark")) {
              tag = "UNTRUSTED_USER_REMARK";
            } else if (lowerKey.includes("clinical")) {
              tag = "UNTRUSTED_CLINICAL_NOTE";
            }
            result[key] = wrapUntrustedData(val, tag);
          }
        } else if (val === null || val === undefined) {
          result[key] = val;
        } else {
          result[key] = sanitizeUntrustedObject(val, customFields);
        }
      } else if (typeof val === "object" && val !== null) {
        result[key] = sanitizeUntrustedObject(val, customFields);
      } else {
        result[key] = val;
      }
    }

    return result as T;
  }

  return data;
}

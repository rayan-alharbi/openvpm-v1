import type { jsPDF } from "jspdf";
import QRCode from "qrcode";

/**
 * Arabic text shaping and bidirectional (BiDi) reordering for PDF generation.
 *
 * Ensures:
 * 1. Arabic characters connect properly via Unicode Arabic Presentation Forms-B.
 * 2. Lam-Alif ligatures (لا, لأ, لإ, لآ) are merged.
 * 3. Bidirectional text (mixed Arabic, numbers, Latin) renders right-to-left.
 * 4. Text remains selectable and searchable in PDF viewers.
 */

interface ArabicGlyphInfo {
  // [isolated, final, initial, medial]
  forms: [number, number, number?, number?];
  joining: "RIGHT" | "DUAL";
}

const ARABIC_GLYPHS: Record<number, ArabicGlyphInfo> = {
  // Hamza ء (Isolated only)
  0x0621: { forms: [0xfe80, 0xfe80], joining: "RIGHT" },
  // Alef with Madda آ
  0x0622: { forms: [0xfe81, 0xfe82], joining: "RIGHT" },
  // Alef with Hamza Above أ
  0x0623: { forms: [0xfe83, 0xfe84], joining: "RIGHT" },
  // Waw with Hamza ؤ
  0x0624: { forms: [0xfe85, 0xfe86], joining: "RIGHT" },
  // Alef with Hamza Below إ
  0x0625: { forms: [0xfe87, 0xfe88], joining: "RIGHT" },
  // Yeh with Hamza ئ
  0x0626: { forms: [0xfe89, 0xfe8a, 0xfe8b, 0xfe8c], joining: "DUAL" },
  // Alef ا
  0x0627: { forms: [0xfe8d, 0xfe8e], joining: "RIGHT" },
  // Baa ب
  0x0628: { forms: [0xfe8f, 0xfe90, 0xfe91, 0xfe92], joining: "DUAL" },
  // Taa Marbuta ة
  0x0629: { forms: [0xfe93, 0xfe94], joining: "RIGHT" },
  // Taa ت
  0x062a: { forms: [0xfe95, 0xfe96, 0xfe97, 0xfe98], joining: "DUAL" },
  // Thaa ث
  0x062b: { forms: [0xfe99, 0xfe9a, 0xfe9b, 0xfe9c], joining: "DUAL" },
  // Jeem ج
  0x062c: { forms: [0xfe9d, 0xfe9e, 0xfe9f, 0xfea0], joining: "DUAL" },
  // Haa ح
  0x062d: { forms: [0xfea1, 0xfea2, 0xfea3, 0xfea4], joining: "DUAL" },
  // Khaa خ
  0x062e: { forms: [0xfea5, 0xfea6, 0xfea7, 0xfea8], joining: "DUAL" },
  // Dal د
  0x062f: { forms: [0xfea9, 0xfeaa], joining: "RIGHT" },
  // Dhal ذ
  0x0630: { forms: [0xfeab, 0xfeac], joining: "RIGHT" },
  // Raa ر
  0x0631: { forms: [0xfead, 0xfeae], joining: "RIGHT" },
  // Zay ز
  0x0632: { forms: [0xfeaf, 0xfeb0], joining: "RIGHT" },
  // Seen س
  0x0633: { forms: [0xfeb1, 0xfeb2, 0xfeb3, 0xfeb4], joining: "DUAL" },
  // Sheen ش
  0x0634: { forms: [0xfeb5, 0xfeb6, 0xfeb7, 0xfeb8], joining: "DUAL" },
  // Saad ص
  0x0635: { forms: [0xfeb9, 0xfeba, 0xfebb, 0xfebc], joining: "DUAL" },
  // Daad ض
  0x0636: { forms: [0xfebd, 0xfebe, 0xfebf, 0xfec0], joining: "DUAL" },
  // Tah ط
  0x0637: { forms: [0xfec1, 0xfec2, 0xfec3, 0xfec4], joining: "DUAL" },
  // Zah ظ
  0x0638: { forms: [0xfec5, 0xfec6, 0xfec7, 0xfec8], joining: "DUAL" },
  // Ain ع
  0x0639: { forms: [0xfec9, 0xfeca, 0xfecb, 0xfecc], joining: "DUAL" },
  // Ghain غ
  0x063a: { forms: [0xfecd, 0xfece, 0xfecf, 0xfed0], joining: "DUAL" },
  // Tatweel ـ
  0x0640: { forms: [0x0640, 0x0640, 0x0640, 0x0640], joining: "DUAL" },
  // Feh ف
  0x0641: { forms: [0xfed1, 0xfed2, 0xfed3, 0xfed4], joining: "DUAL" },
  // Qaf ق
  0x0642: { forms: [0xfed5, 0xfed6, 0xfed7, 0xfed8], joining: "DUAL" },
  // Kaf ك
  0x0643: { forms: [0xfed9, 0xfeda, 0xfedb, 0xfedc], joining: "DUAL" },
  // Lam ل
  0x0644: { forms: [0xfedd, 0xfede, 0xfedf, 0xfee0], joining: "DUAL" },
  // Meem م
  0x0645: { forms: [0xfee1, 0xfee2, 0xfee3, 0xfee4], joining: "DUAL" },
  // Noon ن
  0x0646: { forms: [0xfee5, 0xfee6, 0xfee7, 0xfee8], joining: "DUAL" },
  // Heh ه
  0x0647: { forms: [0xfee9, 0xfeea, 0xfeeb, 0xfeec], joining: "DUAL" },
  // Waw و
  0x0648: { forms: [0xfeed, 0xfeee], joining: "RIGHT" },
  // Alef Maqsura ى
  0x0649: { forms: [0xfeef, 0xfef0], joining: "RIGHT" },
  // Yeh ي
  0x064a: { forms: [0xfef1, 0xfef2, 0xfef3, 0xfef4], joining: "DUAL" },
};

/** Ligatures for Lam + Alif variants: [isolated, final] */
const LAM_ALIF_LIGATURES: Record<number, [number, number]> = {
  0x0622: [0xfef5, 0xfef6], // Madda
  0x0623: [0xfef7, 0xfef8], // Hamza Above
  0x0625: [0xfef9, 0xfefa], // Hamza Below
  0x0627: [0xfefb, 0xfefc], // Plain Alef
};

/** Tashkeel diacritics to skip during joining determination */
export function isTashkeel(code: number): boolean {
  return code >= 0x064b && code <= 0x065f;
}

export function isArabicChar(code: number): boolean {
  return (
    (code >= 0x0600 && code <= 0x06ff) ||
    (code >= 0x0750 && code <= 0x077f) ||
    (code >= 0x08a0 && code <= 0x08ff) ||
    (code >= 0xfb50 && code <= 0xfdff) ||
    (code >= 0xfe70 && code <= 0xfeff)
  );
}

export function containsArabic(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (isArabicChar(text.charCodeAt(i))) return true;
  }
  return false;
}

/**
 * Reshape Arabic characters in a string into connected Presentation Forms-B glyphs.
 */
export function shapeArabic(text: string): string {
  if (!text || !containsArabic(text)) return text;

  const chars: number[] = [];
  for (let i = 0; i < text.length; i++) {
    chars.push(text.charCodeAt(i));
  }

  const result: number[] = [];

  for (let i = 0; i < chars.length; i++) {
    const code = chars[i]!;

    if (isTashkeel(code)) {
      result.push(code);
      continue;
    }

    const glyph = ARABIC_GLYPHS[code];
    if (!glyph) {
      result.push(code);
      continue;
    }

    // Check previous connecting non-tashkeel char
    let prevCode: number | null = null;
    for (let p = i - 1; p >= 0; p--) {
      if (!isTashkeel(chars[p]!)) {
        prevCode = chars[p]!;
        break;
      }
    }
    const prevJoinsForward =
      prevCode != null &&
      ARABIC_GLYPHS[prevCode] != null &&
      ARABIC_GLYPHS[prevCode]!.joining === "DUAL";

    // Check next non-tashkeel char
    let nextCode: number | null = null;
    let nextIdx = -1;
    for (let n = i + 1; n < chars.length; n++) {
      if (!isTashkeel(chars[n]!)) {
        nextCode = chars[n]!;
        nextIdx = n;
        break;
      }
    }

    // Check Lam-Alif ligature
    if (code === 0x0644 && nextCode != null && LAM_ALIF_LIGATURES[nextCode]) {
      const ligature = LAM_ALIF_LIGATURES[nextCode];
      result.push(prevJoinsForward ? ligature[1] : ligature[0]);
      i = nextIdx; // Skip the Alif character
      continue;
    }

    const nextJoinsBackward =
      nextCode != null &&
      ARABIC_GLYPHS[nextCode] != null &&
      (ARABIC_GLYPHS[nextCode]!.joining === "DUAL" ||
        ARABIC_GLYPHS[nextCode]!.joining === "RIGHT");

    let formIndex = 0;
    if (prevJoinsForward && nextJoinsBackward && glyph.joining === "DUAL") {
      formIndex = 3; // Medial
    } else if (prevJoinsForward) {
      formIndex = 1; // Final
    } else if (nextJoinsBackward && glyph.joining === "DUAL") {
      formIndex = 2; // Initial
    } else {
      formIndex = 0; // Isolated
    }

    const shapedCode = glyph.forms[formIndex] ?? glyph.forms[0];
    result.push(shapedCode);
  }

  return String.fromCharCode(...result);
}

const BRACKETS = new Set(["(", ")", "[", "]", "{", "}"]);

function mirrorBracket(ch: string): string {
  switch (ch) {
    case "(":
      return ")";
    case ")":
      return "(";
    case "[":
      return "]";
    case "]":
      return "[";
    case "{":
      return "}";
    case "}":
      return "{";
    case "<":
      return ">";
    case ">":
      return "<";
    default:
      return ch;
  }
}

/**
 * Reorder bidirectional text for visual left-to-right rendering engines (like PDF).
 * Preserves LTR order for Latin words and numeric values (including decimals, currency, and percentages).
 */
export function reorderBidi(text: string): string {
  if (!text || !containsArabic(text)) return text;

  interface Token {
    type: "RTL" | "LTR" | "NEUTRAL";
    str: string;
  }

  const tokens: Token[] = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i]!;
    const code = ch.charCodeAt(0);

    if (isArabicChar(code)) {
      let rtl = "";
      while (i < text.length && isArabicChar(text.charCodeAt(i))) {
        rtl += text[i]!;
        i++;
      }
      tokens.push({ type: "RTL", str: rtl });
    } else if (/[0-9a-zA-Z]/.test(ch)) {
      let ltr = "";
      while (i < text.length) {
        const c = text[i]!;
        const next = text[i + 1];
        if (/[0-9a-zA-Z]/.test(c)) {
          ltr += c;
          i++;
        } else if (/[.,:%/\-]/.test(c) && next && /[0-9a-zA-Z]/.test(next)) {
          // Inner punctuation within number/word (e.g. 150.00, 10:30, 2026-11-20)
          ltr += c;
          i++;
        } else if (c === "%" && /[0-9]/.test(text[i - 1] ?? "")) {
          // Trailing percentage sign attached to number (e.g. 15%)
          ltr += c;
          i++;
          break;
        } else {
          break;
        }
      }
      tokens.push({ type: "LTR", str: ltr });
    } else if (BRACKETS.has(ch)) {
      // Brackets are their own tokens so a pair can be resolved together.
      tokens.push({ type: "NEUTRAL", str: ch });
      i++;
    } else {
      let neutral = "";
      while (
        i < text.length &&
        !isArabicChar(text.charCodeAt(i)) &&
        !/[0-9a-zA-Z]/.test(text[i]!) &&
        !BRACKETS.has(text[i]!)
      ) {
        neutral += text[i]!;
        i++;
      }
      tokens.push({ type: "NEUTRAL", str: neutral });
    }
  }

  // Paragraph direction follows the first strong character, so a label that
  // starts in English ("Invoice No / رقم الفاتورة") reads left to right and
  // one that starts in Arabic reads right to left.
  const firstStrong = tokens.find((t) => t.type !== "NEUTRAL");
  const base: "RTL" | "LTR" = firstStrong?.type === "LTR" ? "LTR" : "RTL";

  // A bracket pair takes one direction for both halves (the Unicode BiDi
  // bracket rule, simplified): the paragraph direction when the content holds
  // text of that direction, otherwise the content's direction when the text
  // before the opening bracket has it too. "الرقم الضريبي (TIN)" then keeps
  // its brackets around TIN instead of scattering them.
  const strongBefore = (idx: number): Token["type"] => {
    for (let p = idx - 1; p >= 0; p--) {
      if (tokens[p]!.type !== "NEUTRAL") return tokens[p]!.type;
    }
    return base;
  };
  const openers: number[] = [];
  for (let idx = 0; idx < tokens.length; idx++) {
    const str = tokens[idx]!.str;
    if (tokens[idx]!.type !== "NEUTRAL") continue;
    if (str === "(" || str === "[" || str === "{") {
      openers.push(idx);
    } else if ((str === ")" || str === "]" || str === "}") && openers.length) {
      const open = openers.pop()!;
      const inner = tokens.slice(open + 1, idx).map((t) => t.type);
      if (!inner.some((t) => t !== "NEUTRAL")) continue;
      const opposite = base === "RTL" ? "LTR" : "RTL";
      const dir = inner.includes(base)
        ? base
        : strongBefore(open) === opposite
          ? opposite
          : base;
      tokens[open] = { type: dir, str: tokens[open]!.str };
      tokens[idx] = { type: dir, str: str };
    }
  }

  // Neutrals (spaces, slashes, colons) between two runs of the same direction
  // take that direction; otherwise they take the paragraph direction. Without
  // this, "Invoice No" printed as "No Invoice" inside a bilingual label.
  const resolved = tokens.map((token, idx) => {
    if (token.type !== "NEUTRAL") return token;
    let prev: Token["type"] = base;
    for (let p = idx - 1; p >= 0; p--) {
      if (tokens[p]!.type !== "NEUTRAL") {
        prev = tokens[p]!.type;
        break;
      }
    }
    let next: Token["type"] = base;
    for (let n = idx + 1; n < tokens.length; n++) {
      if (tokens[n]!.type !== "NEUTRAL") {
        next = tokens[n]!.type;
        break;
      }
    }
    return { type: prev === next ? prev : base, str: token.str };
  });

  // Merge into directional runs.
  const runs: Token[] = [];
  for (const token of resolved) {
    const last = runs[runs.length - 1];
    if (last && last.type === token.type) last.str += token.str;
    else runs.push({ type: token.type, str: token.str });
  }

  // RTL runs are drawn reversed, with brackets mirrored; LTR runs (Latin
  // words, numbers, dates) keep their reading order.
  const visualRun = (run: Token) =>
    run.type === "RTL"
      ? Array.from(run.str).map(mirrorBracket).reverse().join("")
      : run.str;

  const ordered = base === "RTL" ? runs.reverse() : runs;
  return ordered.map(visualRun).join("");
}

/**
 * Reshape Arabic text and reorder BiDi for direct rendering in jsPDF.
 */
export function formatArabicPdfText(text: string): string {
  if (!text || !containsArabic(text)) return text;
  const shaped = shapeArabic(text);
  return reorderBidi(shaped);
}

/**
 * Generate Saudi ZATCA (Fatoorah) Phase 1 compliant TLV (Tag-Length-Value) Base64 string.
 *
 * Tags:
 * 1: Seller's name
 * 2: VAT registration number (15 digits)
 * 3: Invoice timestamp (ISO 8601)
 * 4: Invoice total (with VAT)
 * 5: VAT total
 */
export function generateZatcaTlv(
  sellerName: string,
  vatNumber: string,
  timestamp: string,
  total: string,
  vatTotal: string
): string {
  const fields = [
    { tag: 1, value: sellerName },
    { tag: 2, value: vatNumber },
    { tag: 3, value: timestamp },
    { tag: 4, value: total },
    { tag: 5, value: vatTotal },
  ];

  const buffers: Buffer[] = [];
  for (const { tag, value } of fields) {
    const valBuf = Buffer.from(value, "utf8");
    buffers.push(Buffer.from([tag, valBuf.length]));
    buffers.push(valBuf);
  }

  return Buffer.concat(buffers).toString("base64");
}

/**
 * Render a QR code directly onto a jsPDF document as vector rectangles.
 * Completely synchronous, sharp, vector-scaled, and works identically in Node and browser.
 */
export function drawQrCode(
  doc: jsPDF,
  text: string,
  x: number,
  y: number,
  size: number
): void {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
  const numModules = qr.modules.size;
  const moduleSize = size / numModules;

  doc.setFillColor(0, 0, 0);
  for (let r = 0; r < numModules; r++) {
    for (let c = 0; c < numModules; c++) {
      if (qr.modules.get(r, c)) {
        doc.rect(
          x + c * moduleSize,
          y + r * moduleSize,
          moduleSize,
          moduleSize,
          "F"
        );
      }
    }
  }
}

import type { jsPDF } from "jspdf";
import { formatArabicPdfText } from "./arabic";

/**
 * Embedded font for generated PDFs.
 *
 * jsPDF's built-in fonts (Helvetica, Times, Courier) cover Latin-1 only, so
 * Arabic names, labels and item descriptions printed as garbage, and any
 * label holding Arabic made jsPDF space out its English half letter by
 * letter. IBM Plex Sans Arabic (SIL Open Font License, see
 * public/fonts/pdf/OFL.txt) covers Latin, Arabic and the Arabic presentation
 * forms that shapeArabic() produces.
 */
export const PDF_FONT_FAMILY = "IBMPlexSansArabic";

const FONT_FILES = {
  normal: "IBMPlexSansArabic-Regular.ttf",
  bold: "IBMPlexSansArabic-Bold.ttf",
} as const;

/** Where the font files are served from (apps/web/public/fonts/pdf). */
export const PDF_FONT_URL_BASE = "/fonts/pdf";

/** Base64-encoded TrueType files. */
export interface PdfFontSet {
  normal: string;
  bold: string;
}

let loaded: PdfFontSet | null = null;
let loading: Promise<PdfFontSet> | null = null;

/** The fonts, if loadPdfFonts() has finished; null otherwise. */
export function getLoadedPdfFonts(): PdfFontSet | null {
  return loaded;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function fetchFont(file: string): Promise<string> {
  const res = await fetch(`${PDF_FONT_URL_BASE}/${file}`);
  if (!res.ok) throw new Error(`Couldn't load PDF font ${file} (HTTP ${res.status})`);
  return bytesToBase64(new Uint8Array(await res.arrayBuffer()));
}

async function readFontFromDisk(file: string): Promise<string> {
  // Server and test runs read the same files the browser fetches. The
  // webpackIgnore keeps node:fs out of client bundles.
  const fs = await import(/* webpackIgnore: true */ "node:fs/promises");
  const path = await import(/* webpackIgnore: true */ "node:path");
  const candidates = [
    path.join(process.cwd(), "public", "fonts", "pdf", file),
    path.join(process.cwd(), "apps", "web", "public", "fonts", "pdf", file),
  ];
  for (const candidate of candidates) {
    try {
      return (await fs.readFile(candidate)).toString("base64");
    } catch {
      // try the next location
    }
  }
  throw new Error(`Couldn't find PDF font ${file}`);
}

/**
 * Load the PDF fonts once per page or process. Call (and await) this before
 * generating a PDF that may hold Arabic text.
 */
export function loadPdfFonts(): Promise<PdfFontSet> {
  if (loaded) return Promise.resolve(loaded);
  if (!loading) {
    const read = typeof window === "undefined" ? readFontFromDisk : fetchFont;
    loading = Promise.all([read(FONT_FILES.normal), read(FONT_FILES.bold)])
      .then(([normal, bold]) => {
        loaded = { normal, bold };
        return loaded;
      })
      .catch((err) => {
        loading = null;
        throw err;
      });
  }
  return loading;
}

/**
 * Load the PDF fonts, or settle for the built-in fonts when they can't be
 * fetched: a PDF without Arabic glyphs beats no PDF at all.
 */
export async function ensurePdfFonts(): Promise<PdfFontSet | null> {
  try {
    return await loadPdfFonts();
  } catch (err) {
    console.warn("PDF fonts unavailable; Arabic text will not render.", err);
    return null;
  }
}

/** Arabic letters that still need shaping (not yet presentation forms). */
const UNSHAPED_ARABIC = /[ء-ي]/;

function shapeForPdf(text: string): string {
  return UNSHAPED_ARABIC.test(text) ? formatArabicPdfText(text) : text;
}

const STANDARD_FAMILIES = new Set(["helvetica", "times", "courier"]);

type PubSubTopics = Record<string, Record<string, [(...args: unknown[]) => unknown, boolean]>>;

/**
 * jsPDF runs its own Arabic shaper and BiDi pass on every string. On text we
 * have already shaped and put in display order, they run again: lines that
 * start in English were flipped end to end, and a reversed "ا ل" pair was
 * fused into a لا ligature. Remove both hooks from this document only.
 */
function detachBuiltInArabicProcessing(doc: jsPDF): void {
  const internal = doc.internal as unknown as {
    events?: { getTopics?: () => PubSubTopics };
  };
  const topics = internal.events?.getTopics?.();
  if (!topics) return;
  const processArabic = (doc as unknown as { processArabic?: unknown }).processArabic;
  for (const topic of ["preProcessText", "postProcessText"]) {
    const subs = topics[topic];
    if (!subs) continue;
    for (const [token, [callback]] of Object.entries(subs)) {
      if (callback === processArabic || String(callback).includes("doBidiReorder")) {
        delete subs[token];
      }
    }
  }
}

/**
 * Embed the Arabic-capable font in `doc` and route all text through it:
 * requests for the built-in families map to it (keeping bold), and strings
 * passed to doc.text() are shaped and reordered for right-to-left display.
 *
 * Returns false, leaving `doc` unchanged, when no fonts are loaded.
 */
export function embedPdfFonts(doc: jsPDF, fonts: PdfFontSet | null = loaded): boolean {
  if (!fonts) return false;

  doc.addFileToVFS(FONT_FILES.normal, fonts.normal);
  doc.addFileToVFS(FONT_FILES.bold, fonts.bold);
  doc.addFont(FONT_FILES.normal, PDF_FONT_FAMILY, "normal");
  doc.addFont(FONT_FILES.bold, PDF_FONT_FAMILY, "bold");
  // The family has no italic; italic requests print upright.
  doc.addFont(FONT_FILES.normal, PDF_FONT_FAMILY, "italic");
  doc.addFont(FONT_FILES.bold, PDF_FONT_FAMILY, "bolditalic");

  const setFont = doc.setFont.bind(doc);
  doc.setFont = ((family: string, style?: string, weight?: string | number) => {
    const mapped = STANDARD_FAMILIES.has(String(family).toLowerCase())
      ? PDF_FONT_FAMILY
      : family;
    return setFont(mapped, style, weight);
  }) as jsPDF["setFont"];

  detachBuiltInArabicProcessing(doc);

  const text = doc.text.bind(doc);
  doc.text = ((value: string | string[], ...rest: unknown[]) => {
    const shaped = Array.isArray(value) ? value.map(shapeForPdf) : shapeForPdf(value);
    return (text as (...args: unknown[]) => jsPDF)(shaped, ...rest);
  }) as jsPDF["text"];

  setFont(PDF_FONT_FAMILY, "normal");
  return true;
}

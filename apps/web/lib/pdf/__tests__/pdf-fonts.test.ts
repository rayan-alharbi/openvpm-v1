import { beforeAll, describe, expect, it } from "vitest";
import jsPDF from "jspdf";
import {
  PDF_FONT_FAMILY,
  embedPdfFonts,
  loadPdfFonts,
  type PdfFontSet,
} from "../fonts";
import { formatArabicPdfText, reorderBidi } from "../arabic";
import { generateSaudiInvoicePdf, type SaudiInvoicePdfData } from "../saudi-invoice-pdf";

// Arabic presentation forms sent to a built-in (WinAnsi) font come out as
// Latin-1 garbage: U+FExx encodes as the byte 0xFE, shown as "þ".
const MOJIBAKE = "þ";

const invoice: SaudiInvoicePdfData = {
  documentType: "simplified_tax_invoice",
  invoiceNumber: "INV-TEST-0001",
  issueDate: "2026-12-01T22:46:00Z",
  status: "issued",
  practiceName: "Neighborhood Veterinary",
  practiceArabicName: "عيادة الحي البيطرية",
  vatNumber: "300000000000003",
  clientName: "أحمد العتيبي",
  patientName: "ماكس",
  items: [
    {
      code: "SRV-1",
      description: "فحص بيطري شامل",
      quantity: 1,
      unitPrice: 350,
      vatCategory: "standard",
      vatRate: 8,
      vatAmount: 28,
      lineTotal: 378,
    },
  ],
  summary: { taxableSubtotal: 350, totalVat: 28, totalAmountDue: 378, paidAmount: 0, remainingBalance: 378 },
};

describe("PDF fonts", () => {
  let fonts: PdfFontSet;

  beforeAll(async () => {
    fonts = await loadPdfFonts();
  });

  it("loads the regular and bold TrueType files", () => {
    // TrueType files start with 0x00010000, which is "AAEAAA" in base64.
    expect(fonts.normal.startsWith("AAEAAA")).toBe(true);
    expect(fonts.bold.startsWith("AAEAAA")).toBe(true);
  });

  it("embeds the font and maps the built-in families to it", () => {
    const doc = new jsPDF();
    expect(embedPdfFonts(doc, fonts)).toBe(true);
    doc.setFont("helvetica", "bold");
    expect(doc.getFont().fontName).toBe(PDF_FONT_FAMILY);
    expect(doc.getFont().fontStyle).toBe("bold");
    doc.setFont("helvetica", "italic");
    expect(doc.getFont().fontName).toBe(PDF_FONT_FAMILY);
  });

  it("leaves the document alone when no fonts are loaded", () => {
    const doc = new jsPDF();
    expect(embedPdfFonts(doc, null)).toBe(false);
    expect(doc.getFont().fontName).toBe("helvetica");
  });

  it("removes jsPDF's own Arabic and BiDi passes from the document", () => {
    const doc = new jsPDF();
    const topics = () =>
      (doc.internal as unknown as { events: { getTopics: () => Record<string, Record<string, [unknown]>> } })
        .events.getTopics();
    const hooks = () =>
      ["preProcessText", "postProcessText"].flatMap((t) =>
        Object.values(topics()[t] ?? {}).map(([fn]) => fn)
      );
    expect(hooks().some((fn) => String(fn).includes("doBidiReorder"))).toBe(true);
    embedPdfFonts(doc, fonts);
    expect(hooks().some((fn) => String(fn).includes("doBidiReorder"))).toBe(false);
    expect(hooks()).not.toContain((doc as unknown as { processArabic: unknown }).processArabic);
  });

  it("prints Arabic invoice text through the embedded font, not as Latin-1 garbage", () => {
    // Text drawn with a built-in font is a literal string shown with Tj.
    const garbledText = (pdf: string) =>
      (pdf.match(/\((?:\\.|[^\\)])*\) Tj/g) ?? []).filter((op) => op.includes(MOJIBAKE));

    const withoutFont = generateSaudiInvoicePdf(invoice, { fonts: null }).output();
    expect(garbledText(withoutFont).length).toBeGreaterThan(0);

    const withFont = generateSaudiInvoicePdf(invoice, { fonts }).output();
    expect(garbledText(withFont)).toEqual([]);
    expect(withFont).toContain("/FontFile2");
    expect(withFont).toContain(PDF_FONT_FAMILY);
  });
});

describe("BiDi order for bilingual labels", () => {
  const latin = (s: string) => Array.from(s).map((c) => (c.charCodeAt(0) < 128 ? c : "A")).join("");

  it("keeps an English-first label in reading order", () => {
    // Was "No Invoice" with the paragraph forced right to left.
    expect(latin(formatArabicPdfText("Invoice No / رقم الفاتورة:"))).toBe("Invoice No / AAAAAAAA AAA:");
    expect(latin(formatArabicPdfText("VAT No / الرقم الضريبي: 300000000000003"))).toBe(
      "VAT No / AAAAAAA AAAAA: 300000000000003"
    );
  });

  it("keeps bracket pairs together around Latin text in an Arabic label", () => {
    expect(latin(reorderBidi("الرقم الضريبي (TIN): 3000"))).toBe("3000 :(TIN) AAAAAAA AAAAA");
    expect(latin(reorderBidi("ضريبة القيمة المضافة (15%)"))).toBe("(15%) AAAAAAA AAAAAA AAAAA");
  });

  it("mirrors brackets around Arabic text", () => {
    expect(reorderBidi("ماكس (كلب)")).toBe("(بلك) سكام");
  });
});

describe("VAT labels follow the rate charged", () => {
  it("prints 8% for an invoice charged at 8%, not a fixed 15%", () => {
    const out = generateSaudiInvoicePdf({ ...invoice, locale: "en" }, { fonts: null })
      .output()
      .replace(/\x00/g, "");
    // PDF strings escape brackets.
    expect(out).toContain("Taxable Subtotal \\(8%\\)");
    expect(out).toContain("Total VAT \\(8%\\)");
    expect(out).not.toContain("15%");
  });
});

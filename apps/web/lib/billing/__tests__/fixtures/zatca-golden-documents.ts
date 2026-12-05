/**
 * Golden ZATCA documents built through the real code path
 * (generateZatcaUblXml → signZatcaInvoiceXml → buildZatcaPhase2QrFromDocument →
 * embedQrCodeIntoXml). Used by the SDK conformance harness and by the
 * SDK-free regression tests.
 *
 * Each document carries the inputs most likely to trip a validator: Arabic
 * seller and buyer names, an "&" in an item name, a line discount and a
 * zero-rated line.
 */
import {
  buildZatcaPhase2QrFromDocument,
  embedQrCodeIntoXml,
  signZatcaInvoiceXml,
  ZATCA_INITIAL_PIH,
} from "../../zatca-crypto";
import { generateZatcaUblXml, type GenerateZatcaUblInput } from "../../zatca-ubl";

export type GoldenDocumentKind =
  | "simplified_invoice"
  | "standard_invoice"
  | "simplified_credit_note"
  | "standard_credit_note"
  | "standard_debit_note";

export const GOLDEN_DOCUMENT_KINDS: GoldenDocumentKind[] = [
  "simplified_invoice",
  "standard_invoice",
  "simplified_credit_note",
  "standard_credit_note",
  "standard_debit_note",
];

const INVOICE_TYPE: Record<GoldenDocumentKind, GenerateZatcaUblInput["invoiceType"]> = {
  simplified_invoice: "simplified",
  standard_invoice: "standard",
  simplified_credit_note: "simplified_credit_note",
  standard_credit_note: "standard_credit_note",
  standard_debit_note: "standard_debit_note",
};

const UUIDS: Record<GoldenDocumentKind, string> = {
  simplified_invoice: "6f4d20e0-6bfe-4a80-9389-7dabe6620f12",
  standard_invoice: "3cf5ee18-ee25-44ea-a444-2c37ba7f28be",
  simplified_credit_note: "b0b1c2d3-1e2f-4a3b-8c4d-5e6f7a8b9c0d",
  standard_credit_note: "c1d2e3f4-2a3b-4c5d-9e6f-7a8b9c0d1e2f",
  standard_debit_note: "d2e3f4a5-3b4c-4d5e-af60-8b9c0d1e2f3a",
};

export function goldenUblInput(kind: GoldenDocumentKind, icv = 1): GenerateZatcaUblInput {
  const isNote = kind.includes("note");
  return {
    invoiceNumber: `GOLD-${kind.toUpperCase()}-${icv}`,
    uuid: UUIDS[kind],
    issueDate: "2026-11-21",
    issueTime: "14:30:00",
    invoiceType: INVOICE_TYPE[kind],
    icv,
    pih: ZATCA_INITIAL_PIH,
    supplier: {
      name: "عيادة الرياض البيطرية & شركاه",
      vatNumber: "399999999900003",
      crn: "1010010000",
      address: {
        streetName: "طريق الملك فهد",
        buildingNumber: "1234",
        citySubdivisionName: "العليا",
        cityName: "الرياض",
        postalZone: "12211",
        countryCode: "SA",
      },
    },
    buyer: {
      name: "شركة المراعي للخيول",
      vatNumber: "300000000000003",
      crn: "1010020000",
      address: {
        streetName: "شارع التحلية",
        buildingNumber: "5678",
        citySubdivisionName: "السليمانية",
        cityName: "الرياض",
        postalZone: "12245",
        countryCode: "SA",
      },
    },
    billingReference: isNote
      ? {
          originalInvoiceNumber: "GOLD-SIMPLIFIED_INVOICE-1",
          originalInvoiceUuid: UUIDS.simplified_invoice,
          originalInvoiceDate: "2026-11-20",
          reason: "Returned unused medication",
        }
      : undefined,
    paymentMeans: { code: 10 },
    lines: [
      {
        name: "Consultation & vaccination",
        quantity: 1,
        unitPrice: 200,
        discount: 20,
        taxCategory: "standard_15",
      },
      {
        name: "دواء بيطري",
        quantity: 2,
        unitPrice: 35.5,
        taxCategory: "zero_rated",
        exemptionReasonCode: "VATEX-SA-35",
        exemptionReasonText: "Medicines and medical equipment",
      },
    ],
  };
}

export interface GoldenDocument {
  kind: GoldenDocumentKind;
  unsignedXml: string;
  signedXml: string;
  invoiceHash: string;
  signatureBase64: string;
  qrCode: string;
}

export function buildGoldenDocument(
  kind: GoldenDocumentKind,
  privateKeyPem: string,
  certificate: string,
  icv = 1
): GoldenDocument {
  const unsignedXml = generateZatcaUblXml(goldenUblInput(kind, icv));
  const signResult = signZatcaInvoiceXml(unsignedXml, privateKeyPem, certificate, "2026-11-21T11:30:00Z");
  const qrCode = buildZatcaPhase2QrFromDocument({
    xml: signResult.signedXml,
    invoiceHash: signResult.invoiceHash,
    signature: signResult.signatureBase64,
    certificate,
  });
  return {
    kind,
    unsignedXml,
    signedXml: embedQrCodeIntoXml(signResult.signedXml, qrCode),
    invoiceHash: signResult.invoiceHash,
    signatureBase64: signResult.signatureBase64,
    qrCode,
  };
}

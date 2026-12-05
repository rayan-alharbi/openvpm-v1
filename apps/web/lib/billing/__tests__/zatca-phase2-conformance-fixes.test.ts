/**
 * SDK-free regression tests for ZATCA Phase 2 conformance fixes. Each test is
 * tied to a rule in a published spec (ZATCA XML implementation standard,
 * security features standard, XML-DSig / RFC 4514) or to the published CSID
 * API format, and runs without the ZATCA SDK. Whether the signed output also
 * passes the official validator is checked by zatca-sdk-conformance.test.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as crypto from "crypto";
import {
  ZatcaCertificateError,
  buildZatcaPhase2QrFromDocument,
  computeInvoiceHash,
  decodeZatcaPhase2QrCode,
  extractCertificateDetails,
  extractCertificateSignature,
  formatX509IssuerName,
  generateTestZatcaCertificate,
  generateZatcaKeyPair,
  hexSerialToDecimal,
  normalizeZatcaCertificatePem,
  signZatcaInvoiceXml,
  stripPemHeaders,
  verifyZatcaInvoiceXml,
} from "../zatca-crypto";
import { generateZatcaUblXml, validateZatcaUblInput } from "../zatca-ubl";
import { ZatcaClient, encodeCsrForZatca } from "../zatca-client";
import { buildGoldenDocument, goldenUblInput, GOLDEN_DOCUMENT_KINDS } from "./fixtures/zatca-golden-documents";

const keyPair = generateZatcaKeyPair();
const { certificatePem, certificateDer } = generateTestZatcaCertificate(keyPair, {
  commonName: "EGS-TEST-01",
  organizationName: "Test Clinic",
  vatNumber: "399999999900003",
});
const certBase64Der = certificateDer.toString("base64");
/** The CSID APIs return the certificate as base64 of the base64 DER text. */
const binarySecurityToken = Buffer.from(certBase64Der, "utf8").toString("base64");

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("device certificate handling", () => {
  it("decodes ZATCA's binarySecurityToken, base64 DER and PEM to the same certificate", () => {
    expect(binarySecurityToken.startsWith("TUlJ")).toBe(true); // base64 of "MII"
    for (const form of [certificatePem, certBase64Der, binarySecurityToken]) {
      const pem = normalizeZatcaCertificatePem(form);
      expect(new crypto.X509Certificate(pem).raw.equals(certificateDer)).toBe(true);
    }
  });

  it("signs with the real certificate when given the binarySecurityToken", () => {
    const details = extractCertificateDetails(binarySecurityToken);
    const x509 = new crypto.X509Certificate(certificatePem);
    expect(details.certDer.equals(certificateDer)).toBe(true);
    expect(details.issuerName).not.toBe("CN=TSZEGS-Signing-CA, OU=DPG, O=ZATCA, C=SA");
    expect(details.serialNumber).toBe(BigInt(`0x${x509.serialNumber}`).toString(10));
  });

  it("writes X509SerialNumber as a decimal integer (xsd:integer)", () => {
    const details = extractCertificateDetails(certificatePem);
    expect(details.serialNumber).toMatch(/^\d+$/);
    expect(hexSerialToDecimal("0A")).toBe("10");
    expect(hexSerialToDecimal("3C0000006A5B0C4A2C3F0E3F0E0000000000006A")).toBe(
      BigInt("0x3C0000006A5B0C4A2C3F0E3F0E0000000000006A").toString(10)
    );
  });

  it("writes X509IssuerName in RFC 4514 order (last RDN first)", () => {
    expect(formatX509IssuerName("DC=local\nDC=gov\nDC=extgazt\nCN=TSZEINVOICE-SubCA-1")).toBe(
      "CN=TSZEINVOICE-SubCA-1, DC=extgazt, DC=gov, DC=local"
    );
    // The test certificate's issuer is C, O, OU, CN, … in certificate order.
    const details = extractCertificateDetails(certificatePem);
    expect(details.issuerName.split(", ").pop()).toBe("C=SA");
  });

  it("refuses an unreadable certificate instead of signing with a placeholder issuer", () => {
    expect(() => extractCertificateDetails("bm90IGEgY2VydGlmaWNhdGU=")).toThrow(ZatcaCertificateError);
    expect(() => signZatcaInvoiceXml(generateZatcaUblXml(goldenUblInput("simplified_invoice")), keyPair.privateKeyPem, "garbage")).toThrow(
      ZatcaCertificateError
    );
  });

  it("keeps the placeholder only for the local mock engine outside production, or by explicit test option", () => {
    const mockToken = Buffer.from("MOCK_COMPLIANCE_CERTIFICATE_123456").toString("base64");
    expect(extractCertificateDetails(mockToken).serialNumber).toBe("1");
    expect(extractCertificateDetails("garbage", { allowSyntheticCertificate: true }).serialNumber).toBe("1");

    vi.stubEnv("NODE_ENV", "production");
    expect(() => extractCertificateDetails(mockToken)).toThrow(ZatcaCertificateError);
  });

  it("reads the CA signature from the certificate (QR tag 9)", () => {
    const sig = extractCertificateSignature(binarySecurityToken);
    const x509 = new crypto.X509Certificate(certificatePem);
    // The test certificate is self-signed: its tbsCertificate verifies with its own key.
    const der = certificateDer;
    const tbsLenBytes = der[1] & 0x80 ? der[1] & 0x7f : 0;
    const tbsStart = 2 + tbsLenBytes;
    const tbsHeaderLen = der[tbsStart + 1] & 0x80 ? 2 + (der[tbsStart + 1] & 0x7f) : 2;
    let tbsLen = der[tbsStart + 1];
    if (tbsLen & 0x80) {
      const n = tbsLen & 0x7f;
      tbsLen = 0;
      for (let i = 0; i < n; i++) tbsLen = tbsLen * 256 + der[tbsStart + 2 + i];
    }
    const tbs = der.subarray(tbsStart, tbsStart + tbsHeaderLen + tbsLen);
    expect(crypto.verify("sha256", tbs, x509.publicKey, sig)).toBe(true);
  });
});

describe("signed document", () => {
  it("embeds the decoded certificate in KeyInfo and verifies", () => {
    const xml = generateZatcaUblXml(goldenUblInput("simplified_invoice"));
    const signed = signZatcaInvoiceXml(xml, keyPair.privateKeyPem, binarySecurityToken);
    const embedded = signed.signedXml.match(/<ds:X509Certificate>([^<]+)<\/ds:X509Certificate>/)![1];
    expect(embedded).toBe(certBase64Der);
    expect(signed.signedXml).toMatch(/<ds:X509SerialNumber>\d+<\/ds:X509SerialNumber>/);
    expect(verifyZatcaInvoiceXml(signed.signedXml).isValid).toBe(true);
  });
});

describe("UBL structure", () => {
  it("includes cac:Signature between the document references and the supplier", () => {
    const xml = generateZatcaUblXml(goldenUblInput("simplified_invoice"));
    expect(xml).toContain(
      "<cac:Signature>\n    <cbc:ID>urn:oasis:names:specification:ubl:signature:Invoice</cbc:ID>\n    <cbc:SignatureMethod>urn:oasis:names:specification:ubl:dsig:enveloped:xades</cbc:SignatureMethod>\n  </cac:Signature>"
    );
    const sigPos = xml.indexOf("<cac:Signature>");
    const lastRef = xml.lastIndexOf("</cac:AdditionalDocumentReference>");
    expect(sigPos).toBeGreaterThan(lastRef);
    expect(sigPos).toBeLessThan(xml.indexOf("<cac:AccountingSupplierParty>"));
  });

  it("does not change the invoice hash (cac:Signature is excluded from hashing)", () => {
    const xml = generateZatcaUblXml(goldenUblInput("standard_invoice"));
    const withoutSignature = xml.replace(/\n\s*<cac:Signature>[\s\S]*?<\/cac:Signature>/, "");
    expect(withoutSignature).not.toContain("<cac:Signature>");
    expect(computeInvoiceHash(xml).hashBase64).toBe(computeInvoiceHash(withoutSignature).hashBase64);
  });

  it("writes the credit/debit note reason as PaymentMeans/InstructionNote (KSA-10)", () => {
    for (const kind of ["simplified_credit_note", "standard_credit_note", "standard_debit_note"] as const) {
      const xml = generateZatcaUblXml(goldenUblInput(kind));
      expect(xml).toMatch(
        /<cac:PaymentMeans>\s*<cbc:PaymentMeansCode>10<\/cbc:PaymentMeansCode>\s*<cbc:InstructionNote>Returned unused medication<\/cbc:InstructionNote>\s*<\/cac:PaymentMeans>/
      );
    }
    expect(generateZatcaUblXml(goldenUblInput("standard_invoice"))).not.toContain("InstructionNote");
  });

  it("requires a reason on credit and debit notes (BR-KSA-17)", () => {
    const input = goldenUblInput("standard_credit_note");
    input.billingReference = { ...input.billingReference!, reason: undefined };
    const result = validateZatcaUblInput(input);
    expect(result.isValid).toBe(false);
    expect(result.errors.join("\n")).toMatch(/KSA-10/);
    // A reason supplied directly as the instruction note is accepted.
    input.paymentMeans = { code: 10, instructionNote: "Price correction" };
    expect(validateZatcaUblInput(input).isValid).toBe(true);
  });
});

describe("QR built from the document", () => {
  it("takes totals, timestamp and seller from the document, never placeholders", () => {
    const doc = buildGoldenDocument("simplified_invoice", keyPair.privateKeyPem, binarySecurityToken);
    const qr = decodeZatcaPhase2QrCode(doc.qrCode);
    // Line 1: 200 - 20 = 180 + 27 VAT; line 2: 71.00 zero-rated.
    expect(doc.signedXml).toContain(">278.00</cbc:TaxInclusiveAmount>");
    expect(qr.total).toBe("278.00");
    expect(qr.vatTotal).toBe("27.00");
    expect(qr.total).not.toBe("115.00");
    expect(qr.timestamp).toBe("2026-11-21T14:30:00");
    expect(qr.sellerName).toBe("عيادة الرياض البيطرية & شركاه");
    expect(qr.vatNumber).toBe("399999999900003");
    expect(qr.invoiceHash).toBe(doc.invoiceHash);
    expect(qr.signature).toBe(doc.signatureBase64);
  });

  it("carries tag 9 (the certificate's CA signature) on simplified documents only", () => {
    const expected = extractCertificateSignature(certificatePem);
    for (const kind of GOLDEN_DOCUMENT_KINDS) {
      const doc = buildGoldenDocument(kind, keyPair.privateKeyPem, certificatePem);
      const qr = decodeZatcaPhase2QrCode(doc.qrCode);
      if (kind.startsWith("simplified")) {
        expect(qr.stampIdentifierRaw?.equals(expected)).toBe(true);
      } else {
        expect(qr.stampIdentifierRaw).toBeUndefined();
      }
      // Tag 8 is the signing key.
      expect(qr.publicKeyRaw?.equals(keyPair.publicKeyRaw)).toBe(true);
    }
  });

  it("throws when the document has no totals instead of printing a made-up amount", () => {
    const doc = buildGoldenDocument("simplified_invoice", keyPair.privateKeyPem, certificatePem);
    const noTotals = doc.signedXml.replace(/<cac:LegalMonetaryTotal>[\s\S]*?<\/cac:LegalMonetaryTotal>/, "");
    expect(() =>
      buildZatcaPhase2QrFromDocument({
        xml: noTotals,
        invoiceHash: doc.invoiceHash,
        signature: doc.signatureBase64,
        certificate: certificatePem,
      })
    ).toThrow(/TaxInclusiveAmount/);
  });

  it("all five golden documents sign and self-verify", () => {
    for (const kind of GOLDEN_DOCUMENT_KINDS) {
      const doc = buildGoldenDocument(kind, keyPair.privateKeyPem, binarySecurityToken);
      const result = verifyZatcaInvoiceXml(doc.signedXml);
      expect(result.errors).toEqual([]);
      expect(result.isValid).toBe(true);
    }
  });
});

describe("CSID requests", () => {
  const csrPem =
    "-----BEGIN CERTIFICATE REQUEST-----\nMIIBszCCAVkCAQAw\n-----END CERTIFICATE REQUEST-----\n";

  it("encodes a PEM CSR as base64 of its text, as the CSID API expects", () => {
    const encoded = encodeCsrForZatca(csrPem);
    expect(encoded.startsWith("LS0tLS1CRUdJTi")).toBe(true);
    expect(Buffer.from(encoded, "base64").toString("utf8")).toBe(csrPem);
    expect(encodeCsrForZatca(encoded)).toBe(encoded);
    expect(stripPemHeaders(csrPem)).toBe("MIIBszCCAVkCAQAw");
  });

  it("sends the base64 CSR to /compliance and /production/csids renewal", async () => {
    const bodies: string[] = [];
    const fetchFn = async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body));
      return new Response(
        JSON.stringify({ requestID: "1", dispositionFlag: "ISSUED", binarySecurityToken: "x", secret: "y" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };
    const client = new ZatcaClient({
      environment: "simulation",
      csid: "csid",
      secret: "secret",
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    await client.issueComplianceCsid("123456", csrPem);
    await client.renewProductionCsid("654321", csrPem);
    for (const body of bodies) {
      expect(JSON.parse(body).csr).toBe(Buffer.from(csrPem, "utf8").toString("base64"));
    }
  });
});

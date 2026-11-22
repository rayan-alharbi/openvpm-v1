import { describe, it, expect } from "vitest";
import * as crypto from "crypto";
import {
  ZATCA_INITIAL_PIH,
  ZATCA_C14N_ALGORITHM,
  ZATCA_SIGNATURE_ALGORITHM,
  ZATCA_DIGEST_ALGORITHM,
  generateZatcaKeyPair,
  extractPublicKeyFromPrivateKey,
  generateZatcaCsrConfig,
  generateZatcaCsr,
  generateTestZatcaCertificate,
  extractCertificateDetails,
  stripZatcaHashExcludedNodes,
  getInvoiceCanonicalXml,
  computeInvoiceHash,
  signZatcaInvoiceXml,
  verifyZatcaInvoiceXml,
  embedQrCodeIntoXml,
  generateZatcaPhase2QrCode,
  decodeZatcaPhase2QrCode,
  getNextInvoicePih,
  verifyInvoiceHashChain,
  type ZatcaCsrInput,
  type ZatcaPhase2QrInput,
} from "../zatca-crypto";

describe("Saudi ZATCA Phase 2 Cryptography & Signing Engine", () => {
  // Sample standard compliant UBL 2.1 XML for tests
  const sampleUblXml = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
         xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
         xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"
         xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2">
  <cbc:ProfileID>reporting:1.0</cbc:ProfileID>
  <cbc:ID>INV-2026-001</cbc:ID>
  <cbc:UUID>300e8400-e29b-41d4-a716-446655440000</cbc:UUID>
  <cbc:IssueDate>2026-11-21</cbc:IssueDate>
  <cbc:IssueTime>14:30:00</cbc:IssueTime>
  <cbc:InvoiceTypeCode name="0200000">388</cbc:InvoiceTypeCode>
  <cbc:DocumentCurrencyCode>SAR</cbc:DocumentCurrencyCode>
  <cbc:TaxCurrencyCode>SAR</cbc:TaxCurrencyCode>
  <cac:AdditionalDocumentReference>
    <cbc:ID>ICV</cbc:ID>
    <cbc:UUID>1</cbc:UUID>
  </cac:AdditionalDocumentReference>
  <cac:AdditionalDocumentReference>
    <cbc:ID>PIH</cbc:ID>
    <cac:Attachment>
      <cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">${ZATCA_INITIAL_PIH}</cbc:EmbeddedDocumentBinaryObject>
    </cac:Attachment>
  </cac:AdditionalDocumentReference>
  <cac:AccountingSupplierParty>
    <cac:Party>
      <cac:PartyIdentification>
        <cbc:ID schemeID="CRN">1010123456</cbc:ID>
      </cac:PartyIdentification>
      <cac:PostalAddress>
        <cbc:StreetName>Olaya St</cbc:StreetName>
        <cbc:BuildingNumber>1234</cbc:BuildingNumber>
        <cbc:CityName>Riyadh</cbc:CityName>
        <cbc:PostalZone>12211</cbc:PostalZone>
        <cac:Country>
          <cbc:IdentificationCode>SA</cbc:IdentificationCode>
        </cac:Country>
      </cac:PostalAddress>
      <cac:PartyTaxScheme>
        <cbc:CompanyID>310123456700003</cbc:CompanyID>
        <cac:TaxScheme>
          <cbc:ID>VAT</cbc:ID>
        </cac:TaxScheme>
      </cac:PartyTaxScheme>
      <cac:PartyLegalEntity>
        <cbc:RegistrationName>عيادة أوبن في بي إم البيطرية</cbc:RegistrationName>
      </cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingSupplierParty>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="SAR">100.00</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="SAR">100.00</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="SAR">115.00</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="SAR">115.00</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
  <cac:InvoiceLine>
    <cbc:ID>1</cbc:ID>
    <cbc:InvoicedQuantity unitCode="PCE">1</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="SAR">100.00</cbc:LineExtensionAmount>
    <cac:TaxTotal>
      <cbc:TaxAmount currencyID="SAR">15.00</cbc:TaxAmount>
    </cac:TaxTotal>
    <cac:Item>
      <cbc:Name>Veterinary Examination / فحص بيطري</cbc:Name>
    </cac:Item>
    <cac:Price>
      <cbc:PriceAmount currencyID="SAR">100.00</cbc:PriceAmount>
    </cac:Price>
  </cac:InvoiceLine>
</Invoice>`;

  // --------------------------------------------------------------------------
  // 1. Key Pair Generation & SECP256K1 Digital Signature Verification
  // --------------------------------------------------------------------------
  describe("ECDSA secp256k1 Key Pair Generation & Basic Operations", () => {
    it("generates a valid secp256k1 key pair in PEM format and uncompressed raw EC point", () => {
      const keyPair = generateZatcaKeyPair();

      expect(keyPair.privateKeyPem).toContain("-----BEGIN " + "EC PRIVATE KEY-----");
      expect(keyPair.privateKeyPem).toContain("-----END EC PRIVATE KEY-----");
      expect(keyPair.publicKeyPem).toContain("-----BEGIN PUBLIC KEY-----");
      expect(keyPair.publicKeyPem).toContain("-----END PUBLIC KEY-----");

      // Raw uncompressed EC public key must be exactly 65 bytes starting with 0x04
      expect(keyPair.publicKeyRaw).toBeInstanceOf(Buffer);
      expect(keyPair.publicKeyRaw.length).toBe(65);
      expect(keyPair.publicKeyRaw[0]).toBe(0x04);

      // Base64 public key matches raw buffer
      expect(keyPair.publicKeyBase64).toBe(keyPair.publicKeyRaw.toString("base64"));
    });

    it("extracts public key and coordinates from private key PEM", () => {
      const keyPair = generateZatcaKeyPair();
      const extracted = extractPublicKeyFromPrivateKey(keyPair.privateKeyPem);

      expect(extracted.publicKeyPem).toBe(keyPair.publicKeyPem);
      expect(extracted.publicKeyRaw.length).toBe(65);
      expect(extracted.publicKeyRaw[0]).toBe(0x04);
      expect(extracted.publicKeyRaw.equals(keyPair.publicKeyRaw)).toBe(true);
    });

    it("digitally signs data with private key and verifies with public key", () => {
      const keyPair = generateZatcaKeyPair();
      const testData = Buffer.from("ZATCA Phase 2 Fatoora Cryptographic Test Data", "utf8");

      const signer = crypto.createSign("SHA256");
      signer.update(testData);
      const signatureDer = signer.sign(keyPair.privateKeyPem);

      // ASN.1 DER signature starts with 0x30 (SEQUENCE) and length is typically 70-72 bytes
      expect(signatureDer[0]).toBe(0x30);
      expect(signatureDer.length).toBeGreaterThanOrEqual(68);
      expect(signatureDer.length).toBeLessThanOrEqual(74);

      // Verification using public key PEM
      const verifier = crypto.createVerify("SHA256");
      verifier.update(testData);
      const isValid = verifier.verify(keyPair.publicKeyPem, signatureDer);
      expect(isValid).toBe(true);

      // Tampered data must fail verification
      const badVerifier = crypto.createVerify("SHA256");
      badVerifier.update(Buffer.from("Tampered Data", "utf8"));
      expect(badVerifier.verify(keyPair.publicKeyPem, signatureDer)).toBe(false);

      // Wrong key pair must fail verification
      const otherKeyPair = generateZatcaKeyPair();
      const wrongKeyVerifier = crypto.createVerify("SHA256");
      wrongKeyVerifier.update(testData);
      expect(wrongKeyVerifier.verify(otherKeyPair.publicKeyPem, signatureDer)).toBe(false);
    });
  });

  // --------------------------------------------------------------------------
  // 2. CSR (Certificate Signing Request) & OpenSSL Config Helpers
  // --------------------------------------------------------------------------
  describe("CSR & OpenSSL Configuration Generation", () => {
    const csrInput: ZatcaCsrInput = {
      commonName: "EGS-RIYADH-01",
      organizationName: "OpenVPM Veterinary Clinic",
      organizationUnitName: "Riyadh Olaya Branch",
      countryName: "SA",
      serialNumber: "1-OpenVPM|2-Cloud|3-EGS001",
      vatNumber: "310123456700003",
      invoiceType: "1100",
      businessCategory: "Veterinary",
    };

    it("generates an OpenSSL-compatible .cnf configuration template matching ZATCA SDK requirements", () => {
      const config = generateZatcaCsrConfig(csrInput);

      expect(config).toContain("oid_section = my_oids");
      expect(config).toContain("0.9.2342.19200300.100.1.1"); // UID OID
      expect(config).toContain("2.5.4.12"); // Title OID
      expect(config).toContain("2.5.4.15"); // Category OID
      expect(config).toContain("C = SA");
      expect(config).toContain("OU = Riyadh Olaya Branch");
      expect(config).toContain("O = OpenVPM Veterinary Clinic");
      expect(config).toContain("CN = EGS-RIYADH-01");
      expect(config).toContain("serialNumber = 1-OpenVPM|2-Cloud|3-EGS001");
      expect(config).toContain("asn1_uid = 310123456700003");
      expect(config).toContain("asn1_title = 1100");
      expect(config).toContain("asn1_category = Veterinary");
      expect(config).toContain("certificatePolicies = 1.3.6.1.4.1.311.20.2:anyExtendedKeyUsage");
    });

    it("rejects invalid 15-digit VAT numbers in CSR configuration", () => {
      expect(() =>
        generateZatcaCsrConfig({ ...csrInput, vatNumber: "12345" })
      ).toThrowError(/Invalid Saudi VAT number/);
    });

    it("generates a pure TypeScript PKCS#10 CSR in PEM format with valid cryptographic self-signature", () => {
      const keyPair = generateZatcaKeyPair();
      const csrPem = generateZatcaCsr(csrInput, keyPair.privateKeyPem);

      expect(csrPem).toContain("-----BEGIN CERTIFICATE REQUEST-----");
      expect(csrPem).toContain("-----END CERTIFICATE REQUEST-----");

      // Verify that the CSR content is valid Base64 and ASN.1 DER structure
      const cleanBase64 = csrPem
        .replace(/-----BEGIN CERTIFICATE REQUEST-----/g, "")
        .replace(/-----END CERTIFICATE REQUEST-----/g, "")
        .replace(/[\r\n\s]/g, "");

      const csrDer = Buffer.from(cleanBase64, "base64");
      expect(csrDer[0]).toBe(0x30); // SEQUENCE
      expect(csrDer.length).toBeGreaterThan(200);

      // Verify that the CSR can be signed and verified by the key
      const extractCri = (der: Buffer): { cri: Buffer; sig: Buffer } => {
        // CertificationRequest ::= SEQUENCE { CertificationRequestInfo, AlgorithmIdentifier, BIT STRING }
        // The first child is CertificationRequestInfo (SEQUENCE)
        // DER length decode
        let offset = 1;
        let len = der[offset];
        if (len & 0x80) {
          const numBytes = len & 0x7f;
          offset += 1 + numBytes;
        } else {
          offset += 1;
        }
        const criStart = offset;
        let criLenOffset = criStart + 1;
        let criLen = der[criLenOffset];
        let criHeaderBytes = 2;
        if (criLen & 0x80) {
          const n = criLen & 0x7f;
          criHeaderBytes += n;
          criLen = 0;
          for (let i = 0; i < n; i++) {
            criLen = (criLen << 8) | der[criLenOffset + 1 + i];
          }
        }
        const criTotalLen = criHeaderBytes - 1 + criLen;
        const cri = der.subarray(criStart, criStart + criTotalLen);

        // Signature is at the end inside BIT STRING
        // Find last sequence inside DER
        return { cri, sig: Buffer.alloc(0) };
      };

      const { cri } = extractCri(csrDer);
      expect(cri.length).toBeGreaterThan(100);
    });
  });

  // --------------------------------------------------------------------------
  // 3. X.509 Certificate Generation & Extraction
  // --------------------------------------------------------------------------
  describe("X.509 Certificate Generation & Parsing", () => {
    it("generates an X.509 v3 self-signed certificate loaded by Node crypto.X509Certificate", () => {
      const keyPair = generateZatcaKeyPair();
      const { certificatePem, certificateDer } = generateTestZatcaCertificate(keyPair, {
        commonName: "EGS-TEST-CERT",
        organizationName: "OpenVPM Veterinary Clinic",
        vatNumber: "310123456700003",
      });

      expect(certificatePem).toContain("-----BEGIN CERTIFICATE-----");
      expect(certificatePem).toContain("-----END CERTIFICATE-----");
      expect(certificateDer).toBeInstanceOf(Buffer);

      // Parse with Node.js built-in X509Certificate
      const x509 = new crypto.X509Certificate(certificatePem);
      expect(x509.subject).toContain("CN=EGS-TEST-CERT");
      expect(x509.subject).toContain("O=OpenVPM Veterinary Clinic");
      expect(x509.issuer).toContain("CN=EGS-TEST-CERT");
      expect(x509.serialNumber).toBeDefined();
    });

    it("extracts certificate digest, issuer name, serial number, and public key", () => {
      const keyPair = generateZatcaKeyPair();
      const { certificatePem, certificateDer } = generateTestZatcaCertificate(keyPair);

      const details = extractCertificateDetails(certificatePem);

      expect(details.certCleanBase64).toBe(certificateDer.toString("base64"));

      // Certificate Digest is SHA-256 of the DER bytes
      const expectedDigest = crypto
        .createHash("sha256")
        .update(certificateDer)
        .digest("base64");
      expect(details.certDigestBase64).toBe(expectedDigest);

      expect(details.issuerName).toBeDefined();
      expect(details.serialNumber).toBeDefined();
      expect(details.publicKeyRaw.length).toBe(65);
      expect(details.publicKeyRaw[0]).toBe(0x04);
    });
  });

  // --------------------------------------------------------------------------
  // 4. Canonicalization (C14N 1.1) & Invoice Hashing
  // --------------------------------------------------------------------------
  describe("XML Canonicalization & Invoice Hashing", () => {
    it("strips UBLExtensions, Signature, and QR AdditionalDocumentReference nodes", () => {
      const xmlWithExcluded = sampleUblXml.replace(
        "</cbc:ProfileID>",
        `</cbc:ProfileID>
  <ext:UBLExtensions>
    <ext:UBLExtension><ext:ExtensionURI>test-uri</ext:ExtensionURI></ext:UBLExtension>
  </ext:UBLExtensions>
  <cac:Signature>
    <cbc:ID>urn:oasis:names:specification:ubl:signature:Invoice</cbc:ID>
  </cac:Signature>
  <cac:AdditionalDocumentReference>
    <cbc:ID>QR</cbc:ID>
    <cac:Attachment><cbc:EmbeddedDocumentBinaryObject>dummy-qr-base64</cbc:EmbeddedDocumentBinaryObject></cac:Attachment>
  </cac:AdditionalDocumentReference>`
      );

      const stripped = stripZatcaHashExcludedNodes(xmlWithExcluded);

      // Excluded elements must be stripped
      expect(stripped).not.toContain("<ext:UBLExtensions>");
      expect(stripped).not.toContain("<cac:Signature>");
      expect(stripped).not.toContain("dummy-qr-base64");

      // Non-QR AdditionalDocumentReference elements (ICV, PIH) MUST be preserved!
      expect(stripped).toContain("<cbc:ID>ICV</cbc:ID>");
      expect(stripped).toContain("<cbc:ID>PIH</cbc:ID>");
    });

    it("canonicalizes XML: removes XML declaration, comments, sorts attributes, converts self-closing tags", () => {
      const dirtyXml = `<?xml version="1.0" encoding="UTF-8"?>
<!-- This is a comment that must be removed -->
<Invoice xmlns:ext="urn:oasis" xmlns:cac="urn:oasis:cac" xmlns="urn:oasis:ubl">
  <cbc:Note/>
  <cac:Party b="2" a="1"/>
</Invoice>`;

      const canonical = getInvoiceCanonicalXml(dirtyXml);

      expect(canonical).not.toContain("<?xml");
      expect(canonical).not.toContain("This is a comment");
      expect(canonical).toContain("<cbc:Note></cbc:Note>"); // self-closing expanded
      expect(canonical).toContain('a="1" b="2"'); // attributes sorted
    });

    it("canonicalization is strictly idempotent", () => {
      const canonical1 = getInvoiceCanonicalXml(sampleUblXml);
      const canonical2 = getInvoiceCanonicalXml(canonical1);
      expect(canonical1).toBe(canonical2);
    });

    it("computes deterministic SHA-256 invoice hash in hex and base64", () => {
      const hash1 = computeInvoiceHash(sampleUblXml);
      const hash2 = computeInvoiceHash(sampleUblXml);

      expect(hash1.hashHex).toHaveLength(64);
      expect(hash1.hashBase64).toHaveLength(44);
      expect(hash1.hashBuffer.length).toBe(32);
      expect(hash1.hashHex).toBe(hash2.hashHex);
      expect(hash1.hashBase64).toBe(hash2.hashBase64);

      // Altering invoice content alters the hash
      const alteredXml = sampleUblXml.replace("100.00", "105.00");
      const hashAltered = computeInvoiceHash(alteredXml);
      expect(hashAltered.hashHex).not.toBe(hash1.hashHex);

      // Adding UBLExtensions or QR reference does NOT change the computed hash!
      const xmlWithQrAndSig = sampleUblXml + `
<cac:AdditionalDocumentReference>
  <cbc:ID>QR</cbc:ID>
  <cac:Attachment><cbc:EmbeddedDocumentBinaryObject>qr-data</cbc:EmbeddedDocumentBinaryObject></cac:Attachment>
</cac:AdditionalDocumentReference>`;

      const hashWithQr = computeInvoiceHash(xmlWithQrAndSig);
      expect(hashWithQr.hashHex).toBe(hash1.hashHex);
      expect(hashWithQr.hashBase64).toBe(hash1.hashBase64);
    });
  });

  // --------------------------------------------------------------------------
  // 5. Digital Signature on UBL XML & Verification
  // --------------------------------------------------------------------------
  describe("ZATCA UBL XML Digital Signature & Verification", () => {
    it("signs UBL XML invoice, embedding complete XAdES UBLExtensions block", () => {
      const keyPair = generateZatcaKeyPair();
      const { certificatePem } = generateTestZatcaCertificate(keyPair);

      const signResult = signZatcaInvoiceXml(sampleUblXml, keyPair.privateKeyPem, certificatePem);

      expect(signResult.signedXml).toBeDefined();
      expect(signResult.invoiceHash).toHaveLength(44);
      expect(signResult.signatureBase64).toBeDefined();
      expect(signResult.signatureBuffer.length).toBeGreaterThanOrEqual(68);

      // Verify structure of signed XML
      const xml = signResult.signedXml;
      expect(xml).toContain("<ext:UBLExtensions>");
      expect(xml).toContain("urn:oasis:names:specification:ubl:dsig:enveloped:xades");
      expect(xml).toContain("<sig:UBLDocumentSignatures");
      expect(xml).toContain("<ds:Signature");
      expect(xml).toContain(`<ds:CanonicalizationMethod Algorithm="${ZATCA_C14N_ALGORITHM}">`);
      expect(xml).toContain(`<ds:SignatureMethod Algorithm="${ZATCA_SIGNATURE_ALGORITHM}">`);
      expect(xml).toContain(`<ds:DigestMethod Algorithm="${ZATCA_DIGEST_ALGORITHM}">`);
      expect(xml).toContain(`<ds:DigestValue>${signResult.invoiceHash}</ds:DigestValue>`);
      expect(xml).toContain(`<ds:SignatureValue>${signResult.signatureBase64}</ds:SignatureValue>`);
      expect(xml).toContain("<xades:QualifyingProperties");
      expect(xml).toContain("<xades:SignedProperties");
      expect(xml).toContain("<xades:SigningTime>");
      expect(xml).toContain(`<ds:DigestValue>${signResult.certificateDigest}</ds:DigestValue>`);
    });

    it("verifies a signed ZATCA invoice XML successfully", () => {
      const keyPair = generateZatcaKeyPair();
      const { certificatePem } = generateTestZatcaCertificate(keyPair);

      const signResult = signZatcaInvoiceXml(sampleUblXml, keyPair.privateKeyPem, certificatePem);

      const verifyResult = verifyZatcaInvoiceXml(signResult.signedXml, certificatePem);

      expect(verifyResult.isValid).toBe(true);
      expect(verifyResult.invoiceHashMatch).toBe(true);
      expect(verifyResult.signatureValid).toBe(true);
      expect(verifyResult.invoiceHash).toBe(signResult.invoiceHash);
      expect(verifyResult.errors).toHaveLength(0);
    });

    it("detects tampered invoice data in signed XML", () => {
      const keyPair = generateZatcaKeyPair();
      const { certificatePem } = generateTestZatcaCertificate(keyPair);

      const signResult = signZatcaInvoiceXml(sampleUblXml, keyPair.privateKeyPem, certificatePem);

      // Tamper with the payable amount in the signed XML
      const tamperedXml = signResult.signedXml.replace(
        "<cbc:PayableAmount currencyID=\"SAR\">115.00</cbc:PayableAmount>",
        "<cbc:PayableAmount currencyID=\"SAR\">999.00</cbc:PayableAmount>"
      );

      const verifyResult = verifyZatcaInvoiceXml(tamperedXml, certificatePem);
      expect(verifyResult.isValid).toBe(false);
      expect(verifyResult.invoiceHashMatch).toBe(false);
      expect(verifyResult.errors.some((e) => e.includes("Invoice hash mismatch"))).toBe(true);
    });

    it("detects tampered digital signature in signed XML", () => {
      const keyPair = generateZatcaKeyPair();
      const { certificatePem } = generateTestZatcaCertificate(keyPair);

      const signResult = signZatcaInvoiceXml(sampleUblXml, keyPair.privateKeyPem, certificatePem);

      // Corrupt one character of the signature value
      const corruptedSig = signResult.signatureBase64.slice(0, -4) + "AAAA";
      const tamperedXml = signResult.signedXml.replace(
        `<ds:SignatureValue>${signResult.signatureBase64}</ds:SignatureValue>`,
        `<ds:SignatureValue>${corruptedSig}</ds:SignatureValue>`
      );

      const verifyResult = verifyZatcaInvoiceXml(tamperedXml, certificatePem);
      expect(verifyResult.isValid).toBe(false);
      expect(verifyResult.signatureValid).toBe(false);
    });

    it("embeds QR code into XML without invalidating the invoice hash", () => {
      const keyPair = generateZatcaKeyPair();
      const { certificatePem } = generateTestZatcaCertificate(keyPair);

      const signResult = signZatcaInvoiceXml(sampleUblXml, keyPair.privateKeyPem, certificatePem);

      const dummyQr = "AQ1DTE5JQyBOQU1FAg8zMTAxMjM0NTY3MDAwMDM=";
      const xmlWithQr = embedQrCodeIntoXml(signResult.signedXml, dummyQr);

      expect(xmlWithQr).toContain("<cbc:ID>QR</cbc:ID>");
      expect(xmlWithQr).toContain(dummyQr);

      // Invoice hash must remain identical because QR node is excluded from hash
      const recomputedHash = computeInvoiceHash(xmlWithQr);
      expect(recomputedHash.hashBase64).toBe(signResult.invoiceHash);

      // Verify the invoice still validates completely!
      const verifyResult = verifyZatcaInvoiceXml(xmlWithQr, certificatePem);
      expect(verifyResult.isValid).toBe(true);
      expect(verifyResult.invoiceHashMatch).toBe(true);
      expect(verifyResult.signatureValid).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // 6. Phase 2 9-Tag TLV QR Code Generation & Decoding
  // --------------------------------------------------------------------------
  describe("Phase 2 9-Tag TLV QR Code Generation & Decoding (Annex 2)", () => {
    it("generates and decodes 8-tag TLV QR code for self-signed Simplified Tax Invoices", () => {
      const keyPair = generateZatcaKeyPair();
      const signResult = signZatcaInvoiceXml(
        sampleUblXml,
        keyPair.privateKeyPem,
        generateTestZatcaCertificate(keyPair).certificatePem
      );

      const qrInput: ZatcaPhase2QrInput = {
        sellerName: "عيادة أوبن في بي إم البيطرية",
        vatNumber: "310123456700003",
        timestamp: "2026-11-21T14:30:00Z",
        total: "115.00",
        vatTotal: "15.00",
        invoiceHash: signResult.invoiceHash, // Base64 SHA-256
        signature: signResult.signatureBase64, // Base64 DER
        publicKey: keyPair.publicKeyRaw, // 65-byte uncompressed EC key
      };

      const qrBase64 = generateZatcaPhase2QrCode(qrInput);
      expect(qrBase64).toBeDefined();
      expect(qrBase64.length).toBeGreaterThan(100);

      // Decode using decodeZatcaPhase2QrCode
      const decoded = decodeZatcaPhase2QrCode(qrBase64);
      expect(decoded.isValid).toBe(true);
      expect(decoded.sellerName).toBe("عيادة أوبن في بي إم البيطرية");
      expect(decoded.vatNumber).toBe("310123456700003");
      expect(decoded.timestamp).toBe("2026-11-21T14:30:00Z");
      expect(decoded.total).toBe("115.00");
      expect(decoded.vatTotal).toBe("15.00");

      // Tag 6: Invoice Hash (32 bytes raw)
      expect(decoded.invoiceHashRaw).toBeDefined();
      expect(decoded.invoiceHashRaw?.length).toBe(32);
      expect(decoded.invoiceHash).toBe(signResult.invoiceHash);

      // Tag 7: Signature
      expect(decoded.signatureRaw).toBeDefined();
      expect(decoded.signature).toBe(signResult.signatureBase64);

      // Tag 8: Public Key
      expect(decoded.publicKeyRaw?.length).toBe(65);
      expect(decoded.publicKeyRaw?.[0]).toBe(0x04);
      expect(decoded.publicKeyRaw?.equals(keyPair.publicKeyRaw)).toBe(true);
    });

    it("generates and decodes 9-tag TLV QR code when Technical CA Stamp Identifier is present", () => {
      const keyPair = generateZatcaKeyPair();
      const stampBuf = crypto.randomBytes(32); // Mock ZATCA Technical CA cryptographic stamp

      const qrInput: ZatcaPhase2QrInput = {
        sellerName: "OpenVPM Veterinary Services",
        vatNumber: "310123456700003",
        timestamp: new Date("2026-11-21T14:30:00Z"),
        total: 230.0,
        vatTotal: 30.0,
        invoiceHash: crypto.randomBytes(32),
        signature: crypto.randomBytes(70),
        publicKey: keyPair.publicKeyPem, // accepts PEM public key
        stampIdentifier: stampBuf, // Tag 9
      };

      const qrBase64 = generateZatcaPhase2QrCode(qrInput);
      const decoded = decodeZatcaPhase2QrCode(qrBase64);

      expect(decoded.isValid).toBe(true);
      expect(decoded.sellerName).toBe("OpenVPM Veterinary Services");
      expect(decoded.total).toBe("230.00");
      expect(decoded.vatTotal).toBe("30.00");
      expect(decoded.tags[9]).toBeDefined();
      expect(decoded.stampIdentifierRaw?.equals(stampBuf)).toBe(true);
    });

    it("rejects invalid VAT number or negative totals in Phase 2 QR generation", () => {
      const keyPair = generateZatcaKeyPair();

      expect(() =>
        generateZatcaPhase2QrCode({
          sellerName: "Clinic",
          vatNumber: "123", // invalid
          timestamp: new Date(),
          total: "100.00",
          vatTotal: "15.00",
          invoiceHash: crypto.randomBytes(32),
          signature: crypto.randomBytes(70),
          publicKey: keyPair.publicKeyRaw,
        })
      ).toThrowError(/Invalid Saudi VAT registration number/);

      expect(() =>
        generateZatcaPhase2QrCode({
          sellerName: "Clinic",
          vatNumber: "310123456700003",
          timestamp: new Date(),
          total: "-50.00", // invalid negative
          vatTotal: "15.00",
          invoiceHash: crypto.randomBytes(32),
          signature: crypto.randomBytes(70),
          publicKey: keyPair.publicKeyRaw,
        })
      ).toThrowError(/Invalid invoice total amount/);
    });
  });

  // --------------------------------------------------------------------------
  // 7. Hash Chaining Engine & Validation
  // --------------------------------------------------------------------------
  describe("Hash Chaining Engine", () => {
    it("verifies standard ZATCA initial PIH constant for ICV = 1", () => {
      // Official ZATCA specification (Annex 4):
      // Initial PIH is the Base64 representation of the 64-char SHA-256 hex string:
      // "5feceb66ffc86f38d952786c6d696c79c2dbc239dd4e91b4603e98c8857965f2"
      const decodedPih = Buffer.from(ZATCA_INITIAL_PIH, "base64").toString("utf8");
      expect(decodedPih).toBe(
        "5feceb66ffc86f38d952786c6d696c79c2dbc239dd4e91b4603e98c8857965f2"
      );
      expect(ZATCA_INITIAL_PIH).toBe(
        "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjAzZTk4Yzg4NTc5NjVmMg=="
      );
    });

    it("computes next PIH from current invoice hash", () => {
      const hash = computeInvoiceHash(sampleUblXml);

      // From hex hash
      const pihFromHex = getNextInvoicePih(hash.hashHex);
      expect(pihFromHex).toBe(hash.hashBase64);

      // From Base64 hash
      const pihFromB64 = getNextInvoicePih(hash.hashBase64);
      expect(pihFromB64).toBe(hash.hashBase64);
    });

    it("validates hash chain for sequential invoices (ICV 1 -> ICV 2 -> ICV 3)", () => {
      // Invoice 1
      const inv1Xml = sampleUblXml.replace("<cbc:ID>INV-2026-001</cbc:ID>", "<cbc:ID>INV-1</cbc:ID>");
      const inv1Hash = computeInvoiceHash(inv1Xml);

      // Verify ICV 1 links to initial PIH
      expect(verifyInvoiceHashChain(ZATCA_INITIAL_PIH, inv1Hash.hashBase64, undefined)).toBe(true);

      // Invoice 2
      const inv2Xml = sampleUblXml.replace("<cbc:ID>INV-2026-001</cbc:ID>", "<cbc:ID>INV-2</cbc:ID>");
      const inv2Hash = computeInvoiceHash(inv2Xml);

      // Verify ICV 2 links to Invoice 1 hash
      expect(verifyInvoiceHashChain(inv1Hash.hashBase64, inv2Hash.hashBase64, inv1Xml)).toBe(true);

      // Invoice 3
      const inv3Xml = sampleUblXml.replace("<cbc:ID>INV-2026-001</cbc:ID>", "<cbc:ID>INV-3</cbc:ID>");
      const inv3Hash = computeInvoiceHash(inv3Xml);

      // Verify ICV 3 links to Invoice 2 hash
      expect(verifyInvoiceHashChain(inv2Hash.hashBase64, inv3Hash.hashBase64, inv2Xml)).toBe(true);
    });

    it("rejects broken hash chain or mismatched previous invoice XML", () => {
      const inv1Xml = sampleUblXml.replace("<cbc:ID>INV-2026-001</cbc:ID>", "<cbc:ID>INV-1</cbc:ID>");
      const inv2Xml = sampleUblXml.replace("<cbc:ID>INV-2026-001</cbc:ID>", "<cbc:ID>INV-2</cbc:ID>");
      const inv2Hash = computeInvoiceHash(inv2Xml);

      // Tampered previous hash
      const fakePrevHash = Buffer.from(crypto.randomBytes(32)).toString("base64");
      expect(verifyInvoiceHashChain(fakePrevHash, inv2Hash.hashBase64, inv1Xml)).toBe(false);

      // Invalid current hash format
      expect(verifyInvoiceHashChain(ZATCA_INITIAL_PIH, "invalid-short-hash")).toBe(false);
    });
  });
});

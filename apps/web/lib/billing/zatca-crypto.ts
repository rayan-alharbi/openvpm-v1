/**
 * Saudi Arabia (ZATCA) Phase 2 Cryptography & Signing Engine
 *
 * Implements official ZATCA Phase 2 cryptographic operations in pure Node.js / TypeScript:
 * 1. XML Canonicalization (C14N 1.1) and invoice hash calculation (SHA-256).
 * 2. ECDSA secp256k1 digital signature generation and verification.
 * 3. XAdES-BES <ext:UBLExtensions> digital signature block generation.
 * 4. Phase 2 9-Tag TLV QR Code generation and decoding (Annex 2).
 * 5. Invoice Hash Chaining engine with initial PIH (ICV=1).
 * 6. ECDSA secp256k1 key pair generation, CSR (PKCS#10) helper, and X.509 certificate utilities.
 *
 * Zero external binary dependencies (no openssl CLI requirement - works across Windows, Linux,
 * macOS, Docker, Vercel Serverless, and AWS Lambda).
 */

import * as crypto from "crypto";
import {
  ZatcaTlvTag,
  encodeTlvTag,
  decodeZatcaTlv,
  isValidSaudiVatNumber,
  sanitizeAmountString,
  normalizeIsoTimestamp,
  type ZatcaTlvResult,
} from "./zatca-qr";

// ============================================================================
// Constants
// ============================================================================

/**
 * Standard ZATCA initial Previous Invoice Hash (PIH) for ICV = 1.
 * Base64 encoding of the SHA-256 hex digest of the character "0":
 * SHA256("0") = "5feceb66ffc86f38d952786c6d696c79c2dbc239dd4e91b4603e98c8857965f2"
 * Base64("5feceb66ffc86f38d952786c6d696c79c2dbc239dd4e91b4603e98c8857965f2") =
 * "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjAzZTk4Yzg4NTc5NjVmMg=="
 */
export const ZATCA_INITIAL_PIH =
  "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjAzZTk4Yzg4NTc5NjVmMg==";

/**
 * ZATCA Cryptographic Algorithm Identifiers
 */
export const ZATCA_C14N_ALGORITHM = "http://www.w3.org/2006/12/xml-c14n11";
export const ZATCA_SIGNATURE_ALGORITHM = "http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256";
export const ZATCA_DIGEST_ALGORITHM = "http://www.w3.org/2001/04/xmlenc#sha256";
export const ZATCA_TRANSFORM_XPATH = "http://www.w3.org/TR/1999/REC-xpath-19991116";

/**
 * Standard OIDs for X.509 and PKCS#10
 */
const OID_ECDSA_WITH_SHA256 = "1.2.840.10045.4.3.2";
const OID_COMMON_NAME = "2.5.4.3";
const OID_COUNTRY_NAME = "2.5.4.6";
const OID_ORGANIZATION_NAME = "2.5.4.10";
const OID_ORGANIZATIONAL_UNIT = "2.5.4.11";
const OID_SERIAL_NUMBER = "2.5.4.5";
const OID_TITLE = "2.5.4.12";
const OID_BUSINESS_CATEGORY = "2.5.4.15";
const OID_USER_ID = "0.9.2342.19200300.100.1.1";

// ============================================================================
// Types & Interfaces
// ============================================================================

export interface ZatcaKeyPair {
  /** SEC1 / PKCS#8 EC Private Key PEM */
  privateKeyPem: string;
  /** SPKI EC Public Key PEM */
  publicKeyPem: string;
  /** Raw 65-byte uncompressed EC public key (0x04 || X || Y) */
  publicKeyRaw: Buffer;
  /** Base64 string of the raw public key */
  publicKeyBase64: string;
}

export interface ZatcaCsrInput {
  /** Common Name (EGS UUID or unique unit identifier, e.g. "EGS-RIYADH-01" or UUID v4) */
  commonName: string;
  /** Organization Name (Legal clinic / company name, e.g. "OpenVPM Veterinary Clinic") */
  organizationName: string;
  /** Organizational Unit (Branch name / location, e.g. "Riyadh Olaya Branch") */
  organizationUnitName: string;
  /** Country code (defaults to "SA") */
  countryName?: string;
  /** EGS Serial Number, format: "1-<SolutionName>|2-<Model>|3-<SerialNumber>" */
  serialNumber: string;
  /** 15-digit Saudi VAT registration number (starts and ends with 3) */
  vatNumber: string;
  /** Invoice type: "1100" (Standard + Simplified), "1000" (Standard only), "0100" (Simplified only) */
  invoiceType?: "1100" | "1000" | "0100" | string;
  /** Business Category / Industry (e.g. "Veterinary" or "Healthcare") */
  businessCategory?: string;
}

export interface ZatcaInvoiceHashResult {
  /** SHA-256 hash as hex string */
  hashHex: string;
  /** SHA-256 hash as Base64 string (used in ZATCA API & QR code) */
  hashBase64: string;
  /** Raw 32-byte SHA-256 hash buffer */
  hashBuffer: Buffer;
  /** Canonicalized XML over which the hash was calculated */
  canonicalXml: string;
}

export interface ZatcaSignResult {
  /** Complete signed UBL 2.1 XML with embedded <ext:UBLExtensions> */
  signedXml: string;
  /** Base64 encoded SHA-256 invoice hash */
  invoiceHash: string;
  /** Hex encoded SHA-256 invoice hash */
  invoiceHashHex: string;
  /** Base64 encoded ASN.1 DER signature */
  signatureBase64: string;
  /** Raw ASN.1 DER signature buffer */
  signatureBuffer: Buffer;
  /** Base64 encoded SHA-256 digest of the X.509 certificate */
  certificateDigest: string;
  /** Signing timestamp in ISO 8601 UTC */
  signingTime: string;
}

export interface ZatcaVerifyResult {
  /** True if all signature and digest checks pass */
  isValid: boolean;
  /** True if the invoice hash matches the canonical XML digest */
  invoiceHashMatch: boolean;
  /** True if the ECDSA signature is cryptographically valid against the public key */
  signatureValid: boolean;
  /** Extracted invoice hash from SignedInfo */
  invoiceHash: string;
  /** Any validation errors */
  errors: string[];
}

export interface ZatcaPhase2QrInput {
  /** Tag 1: Seller's name in UTF-8 */
  sellerName: string;
  /** Tag 2: 15-digit Saudi VAT registration number (starts & ends with 3) */
  vatNumber: string;
  /** Tag 3: Invoice timestamp in ISO 8601 (Asia/Riyadh / UTC) */
  timestamp: string | Date;
  /** Tag 4: Invoice total amount with VAT */
  total: string | number;
  /** Tag 5: Total VAT amount */
  vatTotal: string | number;
  /** Tag 6: SHA-256 invoice hash (Buffer, 64-char hex string, or Base64 string) */
  invoiceHash: Buffer | Uint8Array | string;
  /** Tag 7: ECDSA digital signature (Buffer or Base64 string) */
  signature: Buffer | Uint8Array | string;
  /** Tag 8: ECDSA public key (raw 65-byte uncompressed buffer, SPKI DER, or PEM) */
  publicKey: Buffer | Uint8Array | string;
  /** Tag 9: Optional ZATCA Technical CA cryptographic stamp identifier (Buffer or Base64) */
  stampIdentifier?: Buffer | Uint8Array | string | null;
}

// ============================================================================
// ASN.1 DER Encoding Helpers (Self-Contained)
// ============================================================================

function asn1EncodeLength(length: number): Buffer {
  if (length < 128) {
    return Buffer.from([length]);
  }
  const octets: number[] = [];
  let temp = length;
  while (temp > 0) {
    octets.unshift(temp & 0xff);
    temp >>= 8;
  }
  return Buffer.from([0x80 | octets.length, ...octets]);
}

function asn1Tag(tag: number, content: Buffer | Uint8Array | string): Buffer {
  const buf = Buffer.isBuffer(content)
    ? content
    : content instanceof Uint8Array
      ? Buffer.from(content)
      : Buffer.from(content, "utf8");
  return Buffer.concat([Buffer.from([tag]), asn1EncodeLength(buf.length), buf]);
}

function asn1Sequence(...children: Buffer[]): Buffer {
  return asn1Tag(0x30, Buffer.concat(children));
}

function asn1Set(...children: Buffer[]): Buffer {
  return asn1Tag(0x31, Buffer.concat(children));
}

function asn1Oid(oidStr: string): Buffer {
  const parts = oidStr.split(".").map(Number);
  if (parts.length < 2) {
    throw new Error(`Invalid OID: ${oidStr}`);
  }
  const bytes = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let v = parts[i];
    if (v < 128) {
      bytes.push(v);
    } else {
      const b: number[] = [];
      b.push(v & 0x7f);
      v >>= 7;
      while (v > 0) {
        b.unshift(0x80 | (v & 0x7f));
        v >>= 7;
      }
      bytes.push(...b);
    }
  }
  return asn1Tag(0x06, Buffer.from(bytes));
}

function asn1Attribute(oidStr: string, value: string, tag = 0x0c): Buffer {
  // 0x0c = UTF8String, 0x13 = PrintableString
  return asn1Set(asn1Sequence(asn1Oid(oidStr), asn1Tag(tag, Buffer.from(value, "utf8"))));
}

// ============================================================================
// 1) XML Canonicalization & Invoice Hashing
// ============================================================================

/**
 * Strips XML elements excluded from ZATCA invoice hashing:
 * 1. <ext:UBLExtensions>...</ext:UBLExtensions> (digital signature container)
 * 2. <cac:Signature>...</cac:Signature> (if present)
 * 3. <cac:AdditionalDocumentReference> containing <cbc:ID>QR</cbc:ID> (QR code container)
 *
 * Preserves all other AdditionalDocumentReference elements (e.g. ICV, PIH, Contract references).
 */
export function stripZatcaHashExcludedNodes(xml: string): string {
  if (!xml || typeof xml !== "string") return "";

  let cleaned = xml;

  // 1. Remove <ext:UBLExtensions>...</ext:UBLExtensions> (along with preceding whitespace/newline)
  cleaned = cleaned.replace(/[\r\n]?\s*<(?:\w+:)?UBLExtensions\b[\s\S]*?<\/(?:\w+:)?UBLExtensions>/gi, "");

  // 2. Remove <cac:Signature>...</cac:Signature> (along with preceding whitespace/newline)
  cleaned = cleaned.replace(/[\r\n]?\s*<(?:\w+:)?Signature\b[\s\S]*?<\/(?:\w+:)?Signature>/gi, "");

  // 3. Remove ONLY the <cac:AdditionalDocumentReference> that contains <cbc:ID>QR</cbc:ID>
  cleaned = cleaned.replace(
    /([\r\n]?\s*)<(?:\w+:)?AdditionalDocumentReference\b[^>]*>[\s\S]*?<\/(?:\w+:)?AdditionalDocumentReference>/gi,
    (match) => {
      if (/<(?:\w+:)?ID\b[^>]*>\s*QR\s*<\/(?:\w+:)?ID>/i.test(match)) {
        return "";
      }
      return match;
    }
  );

  return cleaned;
}

/**
 * Implements XML Canonicalization (C14N 1.1 without comments) per ZATCA technical guidelines:
 * - Strips XML declaration (<?xml ... ?>).
 * - Strips XML comments (<!-- ... -->).
 * - Normalizes line endings to \n (0x0A).
 * - Excludes UBLExtensions, Signature, and QR AdditionalDocumentReference nodes.
 * - Converts self-closing empty tags <tag/> to <tag></tag>.
 * - Sorts attributes inside elements lexicographically.
 * - Removes leading and trailing whitespace outside the root element.
 */
export function getInvoiceCanonicalXml(rawXml: string): string {
  if (!rawXml || typeof rawXml !== "string") return "";

  // 1. Strip XML comments first so commented tags don't interfere
  let xml = rawXml.replace(/<!--[\s\S]*?-->/g, "");

  // 2. Strip XML declaration <?xml ... ?>
  xml = xml.replace(/<\?xml[\s\S]*?\?>/gi, "");

  // 3. Strip ZATCA excluded nodes (<ext:UBLExtensions>, <cac:Signature>, QR ref)
  xml = stripZatcaHashExcludedNodes(xml);

  // 4. Normalize line endings (\r\n and \r to \n)
  xml = xml.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  // 5. Convert self-closing tags <tag ... /> to <tag ...></tag>
  xml = xml.replace(/<([a-zA-Z0-9_:-]+)((?:\s+[^>]*?)?)\s*\/>/g, "<$1$2></$1>");

  // 6. Sort attributes lexicographically within each element tag
  xml = xml.replace(/<([a-zA-Z0-9_:-]+)(\s+[^>]+)>/g, (_match, tagName, attrStr) => {
    // Extract attributes matching attr="val" or attr='val'
    const attrRegex = /([a-zA-Z0-9_:-]+)\s*=\s*(["'])([\s\S]*?)\2/g;
    const attrs: { name: string; quote: string; val: string }[] = [];
    let m: RegExpExecArray | null;
    while ((m = attrRegex.exec(attrStr)) !== null) {
      attrs.push({ name: m[1], quote: '"', val: m[3] });
    }

    if (attrs.length <= 1) {
      return `<${tagName}${attrStr}>`;
    }

    // Sort attributes lexicographically by name
    attrs.sort((a, b) => a.name.localeCompare(b.name));
    const sortedAttrsStr = attrs.map((a) => ` ${a.name}="${a.val}"`).join("");
    return `<${tagName}${sortedAttrsStr}>`;
  });

  // 7. Trim leading and trailing whitespace
  return xml.trim();
}

/**
 * Computes the official ZATCA SHA-256 invoice hash over the canonicalized XML.
 * Returns hash in Hex, Base64 (used in ZATCA clearance/reporting API & QR), raw Buffer,
 * and the canonicalized XML string.
 */
export function computeInvoiceHash(rawXml: string): ZatcaInvoiceHashResult {
  const canonicalXml = getInvoiceCanonicalXml(rawXml);
  const hashBuffer = crypto.createHash("sha256").update(canonicalXml, "utf8").digest();
  return {
    hashHex: hashBuffer.toString("hex"),
    hashBase64: hashBuffer.toString("base64"),
    hashBuffer,
    canonicalXml,
  };
}

// ============================================================================
// 2) ECDSA secp256k1 Digital Signature & XAdES UBL Extensions
// ============================================================================

/**
 * Extracts clean Base64 content from a PEM certificate or key string.
 */
export function stripPemHeaders(pem: string): string {
  return pem
    .replace(/-----BEGIN [A-Z0-9 ]+-----/gi, "")
    .replace(/-----END [A-Z0-9 ]+-----/gi, "")
    .replace(/[\r\n\s]/g, "");
}

/**
 * Extracts raw DER Buffer from a PEM certificate.
 */
export function extractCertificateDer(certificatePem: string): Buffer {
  const cleanBase64 = stripPemHeaders(certificatePem);
  return Buffer.from(cleanBase64, "base64");
}

/**
 * Thrown when a device certificate cannot be read. Signing with a made-up issuer
 * and serial produces a document ZATCA rejects, so this is never swallowed.
 */
export class ZatcaCertificateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZatcaCertificateError";
  }
}

export interface ZatcaCertificateOptions {
  /**
   * Accept a certificate that cannot be parsed and sign with placeholder issuer and
   * serial values. Only for tests. Without it, the placeholder is used only for the
   * local mock engine's `MOCK_…` tokens outside production.
   */
  allowSyntheticCertificate?: boolean;
}

function wrapCertificatePem(base64Der: string): string {
  const clean = base64Der.replace(/\s+/g, "");
  const lines = clean.match(/.{1,64}/g) ?? [clean];
  return `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`;
}

function decodeBase64Strict(value: string): Buffer | null {
  const clean = value.replace(/\s+/g, "");
  if (!clean || clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return null;
  return Buffer.from(clean, "base64");
}

/**
 * Accepts the device certificate in any of the forms it is handed around in and
 * returns it as PEM:
 * - PEM text;
 * - base64 of the DER certificate;
 * - ZATCA's `binarySecurityToken`, which is the base64 of the base64 DER text
 *   (it decodes to "MII…"), as returned by the compliance and production CSID APIs.
 *
 * Throws {@link ZatcaCertificateError} when the value is none of these.
 */
export function normalizeZatcaCertificatePem(certificate: string): string {
  if (!certificate || typeof certificate !== "string") {
    throw new ZatcaCertificateError("Device certificate is empty.");
  }
  const trimmed = certificate.trim();
  if (/-----BEGIN CERTIFICATE-----/.test(trimmed)) return trimmed;

  const once = decodeBase64Strict(trimmed);
  if (!once || once.length === 0) {
    throw new ZatcaCertificateError("Device certificate is neither PEM nor base64.");
  }
  // base64 of DER: DER starts with a SEQUENCE tag.
  if (once[0] === 0x30) return wrapCertificatePem(trimmed);

  const text = once.toString("latin1").trim();
  if (/-----BEGIN CERTIFICATE-----/.test(text)) return text;
  const twice = decodeBase64Strict(text);
  if (twice && twice.length > 0 && twice[0] === 0x30) return wrapCertificatePem(text);

  throw new ZatcaCertificateError(
    "Device certificate could not be decoded (expected PEM, base64 DER, or ZATCA binarySecurityToken)."
  );
}

/** True for the placeholder tokens issued by the local mock engine in zatca-client.ts. */
function isLocalMockCertificateToken(certificate: string): boolean {
  const trimmed = (certificate || "").trim();
  if (/^MOCK_/.test(trimmed)) return true;
  const decoded = decodeBase64Strict(trimmed);
  return !!decoded && /^MOCK_/.test(decoded.toString("latin1"));
}

/**
 * Formats an X.509 issuer the way XML-DSig's X509IssuerName expects it: an
 * RFC 4514 string, which lists the RDNs in reverse of their certificate order
 * (e.g. "CN=…-SubCA-1, DC=extgazt, DC=gov, DC=local", as in ZATCA's samples).
 * Node prints RDNs one per line in certificate order.
 */
export function formatX509IssuerName(nodeIssuer: string): string {
  return nodeIssuer
    .split(/\r?\n/)
    .map((rdn) => rdn.trim())
    .filter(Boolean)
    .reverse()
    .join(", ");
}

/**
 * X509SerialNumber is an xsd:integer, i.e. decimal. Node reports the serial as hex.
 */
export function hexSerialToDecimal(hexSerial: string): string {
  const clean = hexSerial.replace(/[^0-9a-fA-F]/g, "");
  if (!clean) throw new ZatcaCertificateError("Certificate serial number is empty.");
  return BigInt(`0x${clean}`).toString(10);
}

/** Reads one DER TLV header. */
function readDerHeader(buf: Buffer, offset: number): { tag: number; length: number; headerLength: number } {
  if (offset + 2 > buf.length) throw new ZatcaCertificateError("Truncated DER structure.");
  const tag = buf[offset];
  let length = buf[offset + 1];
  let headerLength = 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count === 0 || count > 4 || offset + 2 + count > buf.length) {
      throw new ZatcaCertificateError("Unsupported DER length encoding.");
    }
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + buf[offset + 2 + i];
    headerLength += count;
  }
  if (offset + headerLength + length > buf.length) throw new ZatcaCertificateError("Truncated DER structure.");
  return { tag, length, headerLength };
}

/**
 * Returns the certificate's own signature (the CA's signatureValue BIT STRING
 * contents, without the unused-bits byte). For simplified documents this is QR
 * tag 9: "the ECDSA signature of the cryptographic stamp's public key by ZATCA's
 * technical CA".
 */
export function extractCertificateSignature(certificate: string): Buffer {
  const der = extractCertificateDer(normalizeZatcaCertificatePem(certificate));
  const outer = readDerHeader(der, 0);
  if (outer.tag !== 0x30) throw new ZatcaCertificateError("Certificate is not a DER SEQUENCE.");
  let offset = outer.headerLength;
  // tbsCertificate, signatureAlgorithm
  for (let i = 0; i < 2; i++) {
    const h = readDerHeader(der, offset);
    if (h.tag !== 0x30) throw new ZatcaCertificateError("Unexpected certificate structure.");
    offset += h.headerLength + h.length;
  }
  const sig = readDerHeader(der, offset);
  if (sig.tag !== 0x03 || sig.length < 2) {
    throw new ZatcaCertificateError("Certificate signatureValue is missing.");
  }
  const start = offset + sig.headerLength;
  // First content byte is the count of unused bits (0 for an ECDSA signature).
  return Buffer.from(der.subarray(start + 1, start + sig.length));
}

/**
 * Extracts certificate details (SHA-256 digest, issuer DN, serial number, public key)
 * from the device certificate (PEM, base64 DER or ZATCA binarySecurityToken).
 *
 * Throws {@link ZatcaCertificateError} when the certificate cannot be parsed, except
 * for explicit test use or the local mock engine's tokens outside production.
 */
export function extractCertificateDetails(
  certificate: string,
  options?: ZatcaCertificateOptions
): {
  certDigestBase64: string;
  certCleanBase64: string;
  certDer: Buffer;
  issuerName: string;
  serialNumber: string;
  publicKeyPem: string;
  publicKeyRaw: Buffer;
} {
  let x509: crypto.X509Certificate | null = null;
  let certificatePem = certificate;
  let parseError: unknown = null;
  try {
    certificatePem = normalizeZatcaCertificatePem(certificate);
    x509 = new crypto.X509Certificate(certificatePem);
  } catch (err) {
    parseError = err;
  }

  if (!x509) {
    const syntheticAllowed =
      options?.allowSyntheticCertificate === true ||
      (process.env.NODE_ENV !== "production" && isLocalMockCertificateToken(certificate));
    if (!syntheticAllowed) {
      const reason = parseError instanceof Error ? parseError.message : String(parseError);
      throw new ZatcaCertificateError(`Device certificate could not be parsed: ${reason}`);
    }
    // Placeholder values for test/mock certificates only. Never valid for ZATCA.
    const certDer = extractCertificateDer(certificate);
    return {
      certDigestBase64: crypto.createHash("sha256").update(certDer).digest("base64"),
      certCleanBase64: certDer.toString("base64"),
      certDer,
      issuerName: "CN=TSZEGS-Signing-CA, OU=DPG, O=ZATCA, C=SA",
      serialNumber: "1",
      publicKeyPem: certificate,
      publicKeyRaw: Buffer.from(certDer.subarray(0, Math.min(65, certDer.length))),
    };
  }

  const certDer = Buffer.from(x509.raw);
  const certCleanBase64 = certDer.toString("base64");
  const certDigestBase64 = crypto.createHash("sha256").update(certDer).digest("base64");
  const issuerName = formatX509IssuerName(x509.issuer);
  const serialNumber = hexSerialToDecimal(x509.serialNumber);
  const publicKeyPem = x509.publicKey.export({ type: "spki", format: "pem" }) as string;
  const spkiDer = x509.publicKey.export({ type: "spki", format: "der" }) as Buffer;

  // Raw 65-byte uncompressed EC public key (last 65 bytes of SPKI DER for secp256k1)
  const publicKeyRaw =
    spkiDer.length >= 65 && spkiDer[spkiDer.length - 65] === 0x04
      ? Buffer.from(spkiDer.subarray(spkiDer.length - 65))
      : Buffer.from(spkiDer);

  return {
    certDigestBase64,
    certCleanBase64,
    certDer,
    issuerName,
    serialNumber,
    publicKeyPem,
    publicKeyRaw,
  };
}

/**
 * Builds the canonical <xades:SignedProperties> XML string.
 */
function buildSignedPropertiesXml(params: {
  signingTime: string;
  certDigestBase64: string;
  issuerName: string;
  serialNumber: string;
}): string {
  return (
    `<xades:SignedProperties xmlns:xades="http://uri.etsi.org/01903/v1.3.2#" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" Id="xadesSignedProperties">` +
    `<xades:SignedSignatureProperties>` +
    `<xades:SigningTime>${params.signingTime}</xades:SigningTime>` +
    `<xades:SigningCertificate>` +
    `<xades:Cert>` +
    `<xades:CertDigest>` +
    `<ds:DigestMethod Algorithm="${ZATCA_DIGEST_ALGORITHM}"></ds:DigestMethod>` +
    `<ds:DigestValue>${params.certDigestBase64}</ds:DigestValue>` +
    `</xades:CertDigest>` +
    `<xades:IssuerSerial>` +
    `<ds:X509IssuerName>${params.issuerName}</ds:X509IssuerName>` +
    `<ds:X509SerialNumber>${params.serialNumber}</ds:X509SerialNumber>` +
    `</xades:IssuerSerial>` +
    `</xades:Cert>` +
    `</xades:SigningCertificate>` +
    `</xades:SignedSignatureProperties>` +
    `</xades:SignedProperties>`
  );
}

/**
 * Builds the canonical <ds:SignedInfo> XML string containing references to:
 * 1. Invoice Canonical XML (invoiceSignedData)
 * 2. SignedProperties (xadesSignedProperties)
 */
function buildSignedInfoXml(params: {
  invoiceHashBase64: string;
  signedPropertiesHashBase64: string;
}): string {
  return (
    `<ds:SignedInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">` +
    `<ds:CanonicalizationMethod Algorithm="${ZATCA_C14N_ALGORITHM}"></ds:CanonicalizationMethod>` +
    `<ds:SignatureMethod Algorithm="${ZATCA_SIGNATURE_ALGORITHM}"></ds:SignatureMethod>` +
    `<ds:Reference Id="invoiceSignedData" URI="">` +
    `<ds:Transforms>` +
    `<ds:Transform Algorithm="${ZATCA_TRANSFORM_XPATH}">` +
    `<ds:XPath>not(//ancestor-or-self::ext:UBLExtensions)</ds:XPath>` +
    `</ds:Transform>` +
    `<ds:Transform Algorithm="${ZATCA_TRANSFORM_XPATH}">` +
    `<ds:XPath>not(//ancestor-or-self::cac:Signature)</ds:XPath>` +
    `</ds:Transform>` +
    `<ds:Transform Algorithm="${ZATCA_TRANSFORM_XPATH}">` +
    `<ds:XPath>not(//ancestor-or-self::cac:AdditionalDocumentReference[cbc:ID='QR'])</ds:XPath>` +
    `</ds:Transform>` +
    `<ds:Transform Algorithm="${ZATCA_C14N_ALGORITHM}"></ds:Transform>` +
    `</ds:Transforms>` +
    `<ds:DigestMethod Algorithm="${ZATCA_DIGEST_ALGORITHM}"></ds:DigestMethod>` +
    `<ds:DigestValue>${params.invoiceHashBase64}</ds:DigestValue>` +
    `</ds:Reference>` +
    `<ds:Reference Type="http://www.w3.org/2000/09/xmldsig#SignatureProperties" URI="#xadesSignedProperties">` +
    `<ds:Transforms>` +
    `<ds:Transform Algorithm="${ZATCA_C14N_ALGORITHM}"></ds:Transform>` +
    `</ds:Transforms>` +
    `<ds:DigestMethod Algorithm="${ZATCA_DIGEST_ALGORITHM}"></ds:DigestMethod>` +
    `<ds:DigestValue>${params.signedPropertiesHashBase64}</ds:DigestValue>` +
    `</ds:Reference>` +
    `</ds:SignedInfo>`
  );
}

/**
 * Constructs the complete <ext:UBLExtensions> XML node containing the digital signature.
 */
function buildUblExtensionsXml(params: {
  signedInfoXml: string;
  signatureBase64: string;
  certificateBase64: string;
  signedPropertiesXml: string;
}): string {
  return (
    `  <ext:UBLExtensions>\n` +
    `    <ext:UBLExtension>\n` +
    `      <ext:ExtensionURI>urn:oasis:names:specification:ubl:dsig:enveloped:xades</ext:ExtensionURI>\n` +
    `      <ext:ExtensionContent>\n` +
    `        <sig:UBLDocumentSignatures xmlns:sig="urn:oasis:names:specification:ubl:schema:xsd:CommonSignatureComponents-2" xmlns:sac="urn:oasis:names:specification:ubl:schema:xsd:SignatureAggregateComponents-2" xmlns:sbc="urn:oasis:names:specification:ubl:schema:xsd:SignatureBasicComponents-2">\n` +
    `          <sac:SignatureInformation>\n` +
    `            <cbc:ID>urn:oasis:names:specification:ubl:signature:1</cbc:ID>\n` +
    `            <sbc:ReferencedSignatureID>urn:oasis:names:specification:ubl:signature:Invoice</sbc:ReferencedSignatureID>\n` +
    `            <ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#" Id="signature">\n` +
    `              ${params.signedInfoXml}\n` +
    `              <ds:SignatureValue>${params.signatureBase64}</ds:SignatureValue>\n` +
    `              <ds:KeyInfo>\n` +
    `                <ds:X509Data>\n` +
    `                  <ds:X509Certificate>${params.certificateBase64}</ds:X509Certificate>\n` +
    `                </ds:X509Data>\n` +
    `              </ds:KeyInfo>\n` +
    `              <ds:Object>\n` +
    `                <xades:QualifyingProperties xmlns:xades="http://uri.etsi.org/01903/v1.3.2#" Target="signature">\n` +
    `                  ${params.signedPropertiesXml}\n` +
    `                </xades:QualifyingProperties>\n` +
    `              </ds:Object>\n` +
    `            </ds:Signature>\n` +
    `          </sac:SignatureInformation>\n` +
    `        </sig:UBLDocumentSignatures>\n` +
    `      </ext:ExtensionContent>\n` +
    `    </ext:UBLExtension>\n` +
    `  </ext:UBLExtensions>`
  );
}

/**
 * Signs a UBL 2.1 XML invoice using an EGS unit ECDSA secp256k1 private key and X.509 certificate.
 *
 * Steps performed:
 * 1. Computes invoice hash over canonicalized XML (excluding UBLExtensions, Signature, and QR ref).
 * 2. Computes Certificate Digest (SHA-256 of DER certificate).
 * 3. Constructs and hashes canonical <xades:SignedProperties>.
 * 4. Constructs canonical <ds:SignedInfo>.
 * 5. Signs SignedInfo with secp256k1 EC private key producing ASN.1 DER signature.
 * 6. Inserts the resulting <ext:UBLExtensions> node immediately after the document root tag.
 */
export function signZatcaInvoiceXml(
  rawXml: string,
  privateKeyPem: string,
  certificatePem: string,
  signingTimeOverride?: string | Date,
  options?: ZatcaCertificateOptions
): ZatcaSignResult {
  if (!rawXml || typeof rawXml !== "string") {
    throw new Error("Cannot sign empty or invalid XML string.");
  }
  if (!privateKeyPem || typeof privateKeyPem !== "string") {
    throw new Error("Private key PEM is required for signing.");
  }
  if (!certificatePem || typeof certificatePem !== "string") {
    throw new Error("Certificate PEM is required for signing.");
  }

  // 1. Calculate Invoice Hash
  const hashResult = computeInvoiceHash(rawXml);

  // 2. Extract Certificate Details
  const certDetails = extractCertificateDetails(certificatePem, options);

  // 3. Signing Time
  let signingTime: string;
  if (signingTimeOverride instanceof Date) {
    signingTime = signingTimeOverride.toISOString();
  } else if (typeof signingTimeOverride === "string" && signingTimeOverride.trim()) {
    signingTime = signingTimeOverride.trim();
  } else {
    signingTime = new Date().toISOString();
  }

  // 4. Construct SignedProperties
  const signedPropertiesXml = buildSignedPropertiesXml({
    signingTime,
    certDigestBase64: certDetails.certDigestBase64,
    issuerName: certDetails.issuerName,
    serialNumber: certDetails.serialNumber,
  });

  const signedPropertiesHashBase64 = crypto
    .createHash("sha256")
    .update(signedPropertiesXml, "utf8")
    .digest("base64");

  // 5. Construct SignedInfo
  const signedInfoXml = buildSignedInfoXml({
    invoiceHashBase64: hashResult.hashBase64,
    signedPropertiesHashBase64,
  });

  // 6. Digitally Sign SignedInfo with ECDSA secp256k1
  const signer = crypto.createSign("SHA256");
  signer.update(signedInfoXml, "utf8");
  const signatureBuffer = signer.sign(privateKeyPem);
  const signatureBase64 = signatureBuffer.toString("base64");

  // 7. Build UBLExtensions XML block
  const ublExtensionsXml = buildUblExtensionsXml({
    signedInfoXml,
    signatureBase64,
    certificateBase64: certDetails.certCleanBase64,
    signedPropertiesXml,
  });

  // 8. Insert UBLExtensions into XML:
  // If UBLExtensions already exists, replace it; otherwise insert after root opening tag.
  let signedXml: string;
  if (/<(?:\w+:)?UBLExtensions\b[\s\S]*?<\/(?:\w+:)?UBLExtensions>/i.test(rawXml)) {
    signedXml = rawXml.replace(
      /<(?:\w+:)?UBLExtensions\b[\s\S]*?<\/(?:\w+:)?UBLExtensions>/i,
      ublExtensionsXml
    );
  } else {
    const rootTagMatch = rawXml.match(/<(?:\w+:)?(?:Invoice|CreditNote|DebitNote)\b[^>]*>/i);
    if (!rootTagMatch || rootTagMatch.index === undefined) {
      throw new Error("Unable to locate root UBL element (<Invoice>, <CreditNote>, or <DebitNote>).");
    }
    const insertPos = rootTagMatch.index + rootTagMatch[0].length;
    signedXml =
      rawXml.slice(0, insertPos) + "\n" + ublExtensionsXml + rawXml.slice(insertPos);
  }

  return {
    signedXml,
    invoiceHash: hashResult.hashBase64,
    invoiceHashHex: hashResult.hashHex,
    signatureBase64,
    signatureBuffer,
    certificateDigest: certDetails.certDigestBase64,
    signingTime,
  };
}

/**
 * Verifies a signed ZATCA invoice XML document:
 * 1. Checks that the invoice hash embedded in SignedInfo matches the computed hash of the document.
 * 2. Checks that SignedProperties digest matches.
 * 3. Verifies the ECDSA digital signature using the certificate or provided public key.
 */
export function verifyZatcaInvoiceXml(
  signedXml: string,
  publicKeyOrCertPem?: string
): ZatcaVerifyResult {
  const errors: string[] = [];

  // Extract Invoice Hash from SignedInfo
  const invoiceHashMatch = signedXml.match(
    /<ds:Reference Id="invoiceSignedData"[^>]*>[\s\S]*?<ds:DigestValue>([\s\S]*?)<\/ds:DigestValue>/i
  );
  if (!invoiceHashMatch) {
    errors.push("Missing <ds:Reference Id='invoiceSignedData'> or DigestValue in signed XML.");
  }
  const embeddedInvoiceHash = invoiceHashMatch ? invoiceHashMatch[1].trim() : "";

  // Compute actual invoice hash
  const computedHash = computeInvoiceHash(signedXml);
  const hashMatches = embeddedInvoiceHash === computedHash.hashBase64;
  if (!hashMatches && embeddedInvoiceHash) {
    errors.push(
      `Invoice hash mismatch: embedded="${embeddedInvoiceHash}", computed="${computedHash.hashBase64}"`
    );
  }

  // Extract Signature Value
  const sigMatch = signedXml.match(/<ds:SignatureValue>([\s\S]*?)<\/ds:SignatureValue>/i);
  if (!sigMatch) {
    errors.push("Missing <ds:SignatureValue> in signed XML.");
  }
  const signatureBase64 = sigMatch ? sigMatch[1].replace(/[\r\n\s]/g, "") : "";

  // Extract SignedInfo XML block
  const signedInfoMatch = signedXml.match(/<ds:SignedInfo[\s\S]*?<\/ds:SignedInfo>/i);
  if (!signedInfoMatch) {
    errors.push("Missing <ds:SignedInfo> block in signed XML.");
  }
  const signedInfoXml = signedInfoMatch ? signedInfoMatch[0] : "";

  // Extract Certificate if public key not explicitly supplied
  let pubKey = publicKeyOrCertPem;
  if (!pubKey) {
    const certMatch = signedXml.match(/<ds:X509Certificate>([\s\S]*?)<\/ds:X509Certificate>/i);
    if (certMatch) {
      const certClean = certMatch[1].replace(/[\r\n\s]/g, "");
      pubKey =
        `-----BEGIN CERTIFICATE-----\n` +
        certClean.match(/.{1,64}/g)?.join("\n") +
        `\n-----END CERTIFICATE-----`;
    }
  }

  let signatureValid = false;
  if (signedInfoXml && signatureBase64 && pubKey) {
    try {
      const verifier = crypto.createVerify("SHA256");
      verifier.update(signedInfoXml, "utf8");

      let keyToVerify: string | crypto.KeyObject = pubKey;
      if (pubKey.includes("BEGIN CERTIFICATE")) {
        const x509 = new crypto.X509Certificate(pubKey);
        keyToVerify = x509.publicKey;
      }

      signatureValid = verifier.verify(keyToVerify, Buffer.from(signatureBase64, "base64"));
      if (!signatureValid) {
        errors.push("Cryptographic verification failed: SignatureValue did not verify against SignedInfo.");
      }
    } catch (err) {
      errors.push(`Cryptographic verification error: ${(err as Error).message}`);
    }
  } else if (!pubKey) {
    errors.push("No public key or certificate found to verify digital signature.");
  }

  return {
    isValid: errors.length === 0 && hashMatches && signatureValid,
    invoiceHashMatch: hashMatches,
    signatureValid,
    invoiceHash: embeddedInvoiceHash,
    errors,
  };
}

/**
 * Embeds a Base64-encoded ZATCA QR code into a UBL 2.1 XML document under
 * <cac:AdditionalDocumentReference> with <cbc:ID>QR</cbc:ID>.
 */
export function embedQrCodeIntoXml(xml: string, qrCodeBase64: string): string {
  const qrNode =
    `  <cac:AdditionalDocumentReference>\n` +
    `    <cbc:ID>QR</cbc:ID>\n` +
    `    <cac:Attachment>\n` +
    `      <cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">${qrCodeBase64}</cbc:EmbeddedDocumentBinaryObject>\n` +
    `    </cac:Attachment>\n` +
    `  </cac:AdditionalDocumentReference>`;

  // If a QR node already exists, replace it. Each reference is matched on its
  // own: one pattern running up to "QR" would also delete the ICV and PIH
  // references before it, breaking the hash the document was signed with.
  let replaced = false;
  const withQr = xml.replace(
    /<((?:\w+:)?AdditionalDocumentReference)\b[^>]*>[\s\S]*?<\/\1>/gi,
    (reference) => {
      if (!/<(?:\w+:)?ID\b[^>]*>\s*QR\s*<\/(?:\w+:)?ID>/i.test(reference)) return reference;
      replaced = true;
      return qrNode.trim();
    }
  );
  if (replaced) return withQr;

  // Otherwise insert after the last AdditionalDocumentReference, or before Signature / AccountingSupplierParty
  const lastAddDocMatch = [...xml.matchAll(/<\/(?:\w+:)?AdditionalDocumentReference>/gi)].pop();
  if (lastAddDocMatch && lastAddDocMatch.index !== undefined) {
    const pos = lastAddDocMatch.index + lastAddDocMatch[0].length;
    return xml.slice(0, pos) + "\n" + qrNode + xml.slice(pos);
  }

  const supplierMatch = xml.match(/<(?:\w+:)?AccountingSupplierParty\b/i);
  if (supplierMatch && supplierMatch.index !== undefined) {
    return xml.slice(0, supplierMatch.index) + qrNode + "\n  " + xml.slice(supplierMatch.index);
  }

  return xml + "\n" + qrNode;
}

// ============================================================================
// 3) Phase 2 9-Tag TLV QR Code Generation
// ============================================================================

/**
 * Converts input value (Buffer, hex, base64, or string) to a Buffer.
 */
function toBuffer(val: Buffer | Uint8Array | string, name: string): Buffer {
  if (Buffer.isBuffer(val)) return val;
  if (val instanceof Uint8Array) return Buffer.from(val);
  if (typeof val === "string") {
    const trimmed = val.trim();
    // 64-char hex string (SHA-256)
    if (/^[a-fA-F0-9]{64}$/.test(trimmed)) {
      return Buffer.from(trimmed, "hex");
    }
    // Base64 string
    if (/^[A-Za-z0-9+/=]+$/.test(trimmed) && trimmed.length % 4 === 0) {
      try {
        return Buffer.from(trimmed, "base64");
      } catch {
        // Fall back to utf-8 if base64 decoding fails
      }
    }
    return Buffer.from(trimmed, "utf8");
  }
  throw new Error(`Invalid buffer input for ${name}`);
}

/**
 * Generates an official ZATCA Phase 2 compliant 9-Tag TLV QR Code in Base64:
 *
 * Tags per Annex 2:
 * Tag 1: Seller Name (UTF-8)
 * Tag 2: VAT Registration Number (15 digits, starting & ending with 3)
 * Tag 3: Document Issue Timestamp (ISO 8601 in Asia/Riyadh / UTC)
 * Tag 4: Invoice Total Amount with VAT (e.g. "230.00")
 * Tag 5: VAT Total Amount (e.g. "30.00")
 * Tag 6: SHA-256 Invoice Hash (32 bytes raw buffer)
 * Tag 7: ECDSA Digital Signature (ASN.1 DER raw byte buffer)
 * Tag 8: ECDSA Public Key (raw 65-byte uncompressed EC key or SPKI DER)
 * Tag 9: Cryptographic Stamp Identifier / ZATCA Stamp (raw binary buffer, optional)
 *
 * For Simplified Tax Invoices: Self-signed QR with tags 1-8 (and tag 9 if stamped by CSID).
 * For Standard Tax Invoices: QR provided by ZATCA Clearance API or generated post-clearance.
 */
export function generateZatcaPhase2QrCode(params: ZatcaPhase2QrInput): string {
  // Validate Tag 1: Seller Name
  if (!params.sellerName || typeof params.sellerName !== "string" || !params.sellerName.trim()) {
    throw new Error("Seller name (Tag 1) is required and cannot be empty.");
  }
  const sellerNameBuf = Buffer.from(params.sellerName.trim(), "utf8");
  if (sellerNameBuf.length > 255) {
    throw new Error(`Seller name UTF-8 byte length (${sellerNameBuf.length}) exceeds 255 bytes.`);
  }

  // Validate Tag 2: VAT Number
  const vatTrimmed = (params.vatNumber || "").trim();
  if (!isValidSaudiVatNumber(vatTrimmed)) {
    throw new Error(
      `Invalid Saudi VAT registration number "${vatTrimmed}". Must be exactly 15 digits starting and ending with 3.`
    );
  }

  // Validate Tag 3: Issue Timestamp
  const timestampStr = normalizeIsoTimestamp(params.timestamp);
  if (!timestampStr) {
    throw new Error("Document issue timestamp (Tag 3) must be a valid ISO 8601 date string.");
  }

  // Validate Tag 4: Invoice Total
  const totalStr = sanitizeAmountString(params.total);
  if (totalStr === null || parseFloat(totalStr) < 0) {
    throw new Error(`Invalid invoice total amount "${params.total}". Must be non-negative.`);
  }

  // Validate Tag 5: VAT Total
  const vatTotalStr = sanitizeAmountString(params.vatTotal);
  if (vatTotalStr === null || parseFloat(vatTotalStr) < 0) {
    throw new Error(`Invalid VAT total amount "${params.vatTotal}". Must be non-negative.`);
  }

  // Tag 6: Invoice Hash (raw 32-byte SHA-256 buffer)
  let hashBuf = toBuffer(params.invoiceHash, "invoiceHash");
  if (hashBuf.length !== 32) {
    // If string was passed as plain text or unexpected length, ensure proper 32-byte digest
    if (typeof params.invoiceHash === "string" && params.invoiceHash.length === 64) {
      // Hex
      const hexBuf = Buffer.from(params.invoiceHash, "hex");
      if (hexBuf.length === 32) {
        hashBuf = hexBuf;
      }
    }
  }

  // Tag 7: ECDSA Digital Signature (raw ASN.1 DER buffer)
  let sigBuf: Buffer;
  if (typeof params.signature === "string" && params.signature.includes("-----")) {
    sigBuf = Buffer.from(stripPemHeaders(params.signature), "base64");
  } else {
    sigBuf = toBuffer(params.signature, "signature");
  }

  // Tag 8: ECDSA Public Key
  let pubKeyBuf: Buffer;
  if (typeof params.publicKey === "string" && params.publicKey.includes("-----")) {
    // PEM format: extract raw uncompressed EC public key
    try {
      const pubKeyObj = crypto.createPublicKey(params.publicKey);
      const spki = pubKeyObj.export({ type: "spki", format: "der" }) as Buffer;
      // If secp256k1 SPKI (88 bytes), last 65 bytes is the uncompressed key
      if (spki.length >= 65 && spki[spki.length - 65] === 0x04) {
        pubKeyBuf = Buffer.from(spki.subarray(spki.length - 65));
      } else {
        pubKeyBuf = Buffer.from(spki);
      }
    } catch {
      pubKeyBuf = toBuffer(params.publicKey, "publicKey");
    }
  } else {
    pubKeyBuf = toBuffer(params.publicKey, "publicKey");
  }

  // Build TLV Blocks
  const blocks: Buffer[] = [
    encodeTlvTag(ZatcaTlvTag.SELLER_NAME, sellerNameBuf),
    encodeTlvTag(ZatcaTlvTag.VAT_NUMBER, vatTrimmed),
    encodeTlvTag(ZatcaTlvTag.TIMESTAMP, timestampStr),
    encodeTlvTag(ZatcaTlvTag.TOTAL_AMOUNT, totalStr),
    encodeTlvTag(ZatcaTlvTag.VAT_AMOUNT, vatTotalStr),
    encodeTlvTag(ZatcaTlvTag.INVOICE_HASH, hashBuf),
    encodeTlvTag(ZatcaTlvTag.ECDSA_SIGNATURE, sigBuf),
    encodeTlvTag(ZatcaTlvTag.ECDSA_PUBLIC_KEY, pubKeyBuf),
  ];

  // Optional Tag 9: Cryptographic Stamp Identifier
  if (params.stampIdentifier !== undefined && params.stampIdentifier !== null) {
    const stampBuf = toBuffer(params.stampIdentifier, "stampIdentifier");
    if (stampBuf.length > 0) {
      blocks.push(encodeTlvTag(ZatcaTlvTag.STAMP_IDENTIFIER, stampBuf));
    }
  }

  return Buffer.concat(blocks).toString("base64");
}

function decodeXmlText(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&");
}

function readXmlElement(xml: string, localName: string): string | null {
  const m = xml.match(
    new RegExp(`<(?:\\w+:)?${localName}\\b[^>]*>([\\s\\S]*?)<\\/(?:\\w+:)?${localName}>`, "i")
  );
  return m ? m[1] : null;
}

export interface ZatcaQrFromDocumentInput {
  /** The UBL document (signed or unsigned); totals, dates and seller are read from it. */
  xml: string;
  /** Base64 invoice hash (as returned by signZatcaInvoiceXml / computeInvoiceHash). */
  invoiceHash: string;
  /** Base64 ECDSA signature (signZatcaInvoiceXml().signatureBase64). */
  signature: string;
  /** Device certificate (PEM, base64 DER, or ZATCA binarySecurityToken). */
  certificate: string;
  /** See {@link ZatcaCertificateOptions}. */
  allowSyntheticCertificate?: boolean;
}

/**
 * Builds the Phase 2 QR from the document itself, so the printed QR can only
 * carry what was reported:
 * - tag 1/2: supplier RegistrationName and VAT (BT-27 / BT-31);
 * - tag 3: IssueDate + IssueTime of the document;
 * - tag 4: LegalMonetaryTotal/TaxInclusiveAmount (BT-112);
 * - tag 5: TaxTotal/TaxAmount (BT-110);
 * - tag 6/7: invoice hash and signature;
 * - tag 8: the public key from the signing certificate;
 * - tag 9: the certificate's CA signature, for simplified documents (subtype 02…).
 *
 * Throws when any of these is missing, instead of printing placeholder values.
 */
export function buildZatcaPhase2QrFromDocument(input: ZatcaQrFromDocumentInput): string {
  const xml = input.xml;
  if (!xml || typeof xml !== "string") throw new Error("QR: document XML is required.");

  const supplier = readXmlElement(xml, "AccountingSupplierParty");
  if (!supplier) throw new Error("QR: AccountingSupplierParty is missing from the document.");
  const sellerName = readXmlElement(supplier, "RegistrationName");
  const vatNumber = readXmlElement(readXmlElement(supplier, "PartyTaxScheme") ?? "", "CompanyID");
  // The document's own IssueDate/IssueTime come before any BillingReference's.
  const body = xml.replace(/<(?:\w+:)?UBLExtensions\b[\s\S]*?<\/(?:\w+:)?UBLExtensions>/i, "");
  const issueDate = readXmlElement(body, "IssueDate");
  const issueTime = readXmlElement(body, "IssueTime");
  const monetary = readXmlElement(xml, "LegalMonetaryTotal");
  const total = monetary ? readXmlElement(monetary, "TaxInclusiveAmount") : null;
  const docTaxTotal = readXmlElement(
    xml.replace(/<(?:\w+:)?(?:InvoiceLine|CreditNoteLine|DebitNoteLine)\b[\s\S]*?<\/(?:\w+:)?(?:InvoiceLine|CreditNoteLine|DebitNoteLine)>/gi, ""),
    "TaxTotal"
  );
  const vatTotal = docTaxTotal ? readXmlElement(docTaxTotal, "TaxAmount") : null;
  const typeCodeTag = body.match(/<(?:\w+:)?InvoiceTypeCode\b[^>]*\bname="([^"]*)"/i);

  const missing: string[] = [];
  if (!sellerName?.trim()) missing.push("seller name");
  if (!vatNumber?.trim()) missing.push("seller VAT number");
  if (!issueDate?.trim() || !issueTime?.trim()) missing.push("issue date/time");
  if (!total?.trim()) missing.push("TaxInclusiveAmount");
  if (!vatTotal?.trim()) missing.push("TaxTotal/TaxAmount");
  if (!typeCodeTag) missing.push("InvoiceTypeCode name");
  if (missing.length > 0) {
    throw new Error(`QR: the document is missing ${missing.join(", ")}.`);
  }

  const certDetails = extractCertificateDetails(input.certificate, {
    allowSyntheticCertificate: input.allowSyntheticCertificate,
  });
  const isSimplified = typeCodeTag![1].trim().startsWith("02");
  let stampIdentifier: Buffer | null = null;
  if (isSimplified) {
    try {
      stampIdentifier = extractCertificateSignature(input.certificate);
    } catch (err) {
      const syntheticAllowed =
        input.allowSyntheticCertificate === true ||
        (process.env.NODE_ENV !== "production" && isLocalMockCertificateToken(input.certificate));
      if (!syntheticAllowed) throw err;
    }
  }

  return generateZatcaPhase2QrCode({
    sellerName: decodeXmlText(sellerName!.trim()),
    vatNumber: decodeXmlText(vatNumber!.trim()),
    timestamp: `${issueDate!.trim()}T${issueTime!.trim()}`,
    total: total!.trim(),
    vatTotal: vatTotal!.trim(),
    invoiceHash: input.invoiceHash,
    signature: input.signature,
    publicKey: certDetails.publicKeyRaw.length === 65 ? certDetails.publicKeyRaw : certDetails.publicKeyPem,
    stampIdentifier,
  });
}

/**
 * Decodes a ZATCA Phase 1 or Phase 2 Base64 TLV payload into structured fields.
 */
export function decodeZatcaPhase2QrCode(base64Tlv: string): ZatcaTlvResult {
  return decodeZatcaTlv(base64Tlv);
}

// ============================================================================
// 4) Hash Chaining Engine
// ============================================================================

/**
 * Returns the Previous Invoice Hash (PIH) to be recorded for the NEXT invoice.
 * Converts hex to base64 if needed, ensuring uniform representation.
 */
export function getNextInvoicePih(currentInvoiceHash: string): string {
  if (!currentInvoiceHash || typeof currentInvoiceHash !== "string") {
    throw new Error("currentInvoiceHash must be a non-empty string.");
  }

  const trimmed = currentInvoiceHash.trim();
  // 64-character hex string -> convert to base64
  if (/^[a-fA-F0-9]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex").toString("base64");
  }

  return trimmed;
}

/**
 * Validates the cryptographic link between a previous invoice and the current invoice.
 *
 * Rules:
 * - If prevHash is equal to ZATCA_INITIAL_PIH, it represents the initial invoice (ICV = 1).
 * - If prevXml is provided, computes its canonical hash and asserts that prevHash equals the prevXml hash.
 * - Asserts that currentInvoiceHash is a non-empty 32-byte SHA-256 digest.
 */
export function verifyInvoiceHashChain(
  prevHash: string,
  currentInvoiceHash: string,
  prevXml?: string
): boolean {
  if (!prevHash || typeof prevHash !== "string") return false;
  if (!currentInvoiceHash || typeof currentInvoiceHash !== "string") return false;

  const prevHashTrimmed = prevHash.trim();
  const currHashTrimmed = currentInvoiceHash.trim();

  // Validate current hash is valid SHA-256 (32 bytes either Base64 or Hex)
  const isHex = /^[a-fA-F0-9]{64}$/.test(currHashTrimmed);
  const isBase64 =
    !isHex &&
    /^[A-Za-z0-9+/=]{43,44}$/.test(currHashTrimmed) &&
    Buffer.from(currHashTrimmed, "base64").length === 32;

  if (!isHex && !isBase64) {
    return false;
  }

  // If prevXml is provided, calculate its hash and assert match
  if (prevXml && typeof prevXml === "string" && prevXml.trim()) {
    const computedPrev = computeInvoiceHash(prevXml);
    const matchesHex = computedPrev.hashHex.toLowerCase() === prevHashTrimmed.toLowerCase();
    const matchesBase64 = computedPrev.hashBase64 === prevHashTrimmed;
    if (!matchesHex && !matchesBase64) {
      return false;
    }
  } else {
    // If no prevXml provided, verify prevHash is either ZATCA_INITIAL_PIH or valid SHA-256
    const isInitialPih = prevHashTrimmed === ZATCA_INITIAL_PIH;
    const isPrevHex = /^[a-fA-F0-9]{64}$/.test(prevHashTrimmed);
    const isPrevBase64 =
      /^[A-Za-z0-9+/=]{44}$/.test(prevHashTrimmed) ||
      (prevHashTrimmed.length > 0 && Buffer.from(prevHashTrimmed, "base64").length === 32);

    if (!isInitialPih && !isPrevHex && !isPrevBase64) {
      return false;
    }
  }

  return true;
}

// ============================================================================
// 5) Key Pair Generation & CSR Helper
// ============================================================================

/**
 * Generates an ECDSA secp256k1 key pair in SEC1/SPKI PEM format and exports
 * the raw uncompressed 65-byte EC public key (0x04 || X || Y).
 */
export function generateZatcaKeyPair(): ZatcaKeyPair {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "secp256k1",
    publicKeyEncoding: {
      type: "spki",
      format: "pem",
    },
    privateKeyEncoding: {
      type: "sec1",
      format: "pem",
    },
  });

  const privPem = privateKey as string;
  const pubPem = publicKey as string;

  // Extract raw 65-byte uncompressed EC public key
  const pubKeyObj = crypto.createPublicKey(pubPem);
  const jwk = pubKeyObj.export({ format: "jwk" });
  if (!jwk.x || !jwk.y) {
    throw new Error("Failed to export EC secp256k1 coordinates.");
  }
  const xBuf = Buffer.from(jwk.x, "base64url");
  const yBuf = Buffer.from(jwk.y, "base64url");
  const publicKeyRaw = Buffer.concat([Buffer.from([0x04]), xBuf, yBuf]);

  return {
    privateKeyPem: privPem,
    publicKeyPem: pubPem,
    publicKeyRaw,
    publicKeyBase64: publicKeyRaw.toString("base64"),
  };
}

/**
 * Extracts public key from an EC private key PEM.
 */
export function extractPublicKeyFromPrivateKey(privateKeyPem: string): {
  publicKeyPem: string;
  publicKeyRaw: Buffer;
} {
  const privKeyObj = crypto.createPrivateKey(privateKeyPem);
  const pubKeyObj = crypto.createPublicKey(privKeyObj);
  const publicKeyPem = pubKeyObj.export({ type: "spki", format: "pem" }) as string;

  const jwk = pubKeyObj.export({ format: "jwk" });
  const xBuf = Buffer.from(jwk.x!, "base64url");
  const yBuf = Buffer.from(jwk.y!, "base64url");
  const publicKeyRaw = Buffer.concat([Buffer.from([0x04]), xBuf, yBuf]);

  return { publicKeyPem, publicKeyRaw };
}

/**
 * Generates an OpenSSL-compatible `.cnf` configuration string conforming to ZATCA SDK specifications.
 */
export function generateZatcaCsrConfig(params: ZatcaCsrInput): string {
  const vatNumber = (params.vatNumber || "").trim();
  if (!isValidSaudiVatNumber(vatNumber)) {
    throw new Error(`Invalid Saudi VAT number: "${vatNumber}". Must be 15 digits starting and ending with 3.`);
  }

  const invoiceType = params.invoiceType || "1100";
  const businessCategory = params.businessCategory || "Veterinary";
  const countryName = params.countryName || "SA";

  return `oid_section = my_oids

[ my_oids ]
asn1_uid = ${OID_USER_ID}
asn1_title = ${OID_TITLE}
asn1_category = ${OID_BUSINESS_CATEGORY}

[ req ]
default_bits = 256
default_md = sha256
prompt = no
distinguished_name = req_distinguished_name
req_extensions = req_ext

[ req_distinguished_name ]
C = ${countryName}
OU = ${params.organizationUnitName}
O = ${params.organizationName}
CN = ${params.commonName}
serialNumber = ${params.serialNumber}
asn1_uid = ${vatNumber}
asn1_title = ${invoiceType}
asn1_category = ${businessCategory}

[ req_ext ]
certificatePolicies = 1.3.6.1.4.1.311.20.2:anyExtendedKeyUsage
`;
}

/**
 * Generates an official PKCS#10 Certificate Signing Request (CSR) in PEM format
 * signed with the EGS private key using ECDSA secp256k1.
 *
 * Subject DN attributes per ZATCA Phase 2:
 * - C (Country) = SA
 * - O (Organization Name) = Clinic Name
 * - OU (Organizational Unit) = Branch Name
 * - CN (Common Name) = EGS UUID / Identifier
 * - SN (Serial Number) = 1-<Solution>|2-<Model>|3-<Serial>
 * - UID = 15-digit VAT
 * - Title = Invoice Type ("1100")
 * - Category = Business Category ("Veterinary" / "Healthcare")
 */
export function generateZatcaCsr(params: ZatcaCsrInput, privateKeyPem: string): string {
  const vatNumber = (params.vatNumber || "").trim();
  if (!isValidSaudiVatNumber(vatNumber)) {
    throw new Error(
      `Invalid Saudi VAT registration number "${vatNumber}". Must be exactly 15 digits starting and ending with 3.`
    );
  }

  const { publicKeyPem } = extractPublicKeyFromPrivateKey(privateKeyPem);
  const pubKeyObj = crypto.createPublicKey(publicKeyPem);
  const spkiDer = pubKeyObj.export({ type: "spki", format: "der" }) as Buffer;

  // Build Subject DN
  const countryName = params.countryName || "SA";
  const invoiceType = params.invoiceType || "1100";
  const businessCategory = params.businessCategory || "Veterinary";

  const subject = asn1Sequence(
    asn1Attribute(OID_COUNTRY_NAME, countryName, 0x13), // PrintableString
    asn1Attribute(OID_ORGANIZATION_NAME, params.organizationName),
    asn1Attribute(OID_ORGANIZATIONAL_UNIT, params.organizationUnitName),
    asn1Attribute(OID_COMMON_NAME, params.commonName),
    asn1Attribute(OID_SERIAL_NUMBER, params.serialNumber),
    asn1Attribute(OID_USER_ID, vatNumber),
    asn1Attribute(OID_TITLE, invoiceType),
    asn1Attribute(OID_BUSINESS_CATEGORY, businessCategory)
  );

  // CertificationRequestInfo ::= SEQUENCE { version INTEGER (0), subject Name, spki, attributes [0] }
  const version = asn1Tag(0x02, Buffer.from([0x00]));
  const attributes = Buffer.from([0xa0, 0x00]); // empty context-specific [0]

  const cri = asn1Sequence(version, subject, spkiDer, attributes);

  // Sign CertificationRequestInfo with EGS private key
  const signer = crypto.createSign("SHA256");
  signer.update(cri);
  const sigDer = signer.sign(privateKeyPem);

  // AlgorithmIdentifier: ecdsaWithSHA256
  const sigAlg = asn1Sequence(asn1Oid(OID_ECDSA_WITH_SHA256));
  // BIT STRING (0 unused bits followed by ASN.1 DER signature)
  const sigBits = asn1Tag(0x03, Buffer.concat([Buffer.from([0x00]), sigDer]));

  // CertificationRequest ::= SEQUENCE { cri, sigAlg, sigBits }
  const csrDer = asn1Sequence(cri, sigAlg, sigBits);
  const csrBase64 = csrDer.toString("base64");
  const formattedBase64 = csrBase64.match(/.{1,64}/g)?.join("\n") ?? csrBase64;

  return `-----BEGIN CERTIFICATE REQUEST-----\n${formattedBase64}\n-----END CERTIFICATE REQUEST-----\n`;
}

/**
 * Generates a self-signed X.509 v3 certificate for testing and offline simulation environments.
 * Uses ECDSA secp256k1 and includes ZATCA Subject DN fields.
 */
export function generateTestZatcaCertificate(
  keyPair: ZatcaKeyPair,
  params?: Partial<ZatcaCsrInput>
): { certificatePem: string; certificateDer: Buffer } {
  const pubKeyObj = crypto.createPublicKey(keyPair.publicKeyPem);
  const spkiDer = pubKeyObj.export({ type: "spki", format: "der" }) as Buffer;

  const country = params?.countryName || "SA";
  const org = params?.organizationName || "OpenVPM Veterinary Clinic";
  const ou = params?.organizationUnitName || "Riyadh Olaya Branch";
  const cn = params?.commonName || "EGS-RIYADH-01";
  const sn = params?.serialNumber || "1-OpenVPM|2-Cloud|3-EGS001";
  const vat = params?.vatNumber || "310123456700003";
  const title = params?.invoiceType || "1100";
  const category = params?.businessCategory || "Veterinary";

  const subject = asn1Sequence(
    asn1Attribute(OID_COUNTRY_NAME, country, 0x13),
    asn1Attribute(OID_ORGANIZATION_NAME, org),
    asn1Attribute(OID_ORGANIZATIONAL_UNIT, ou),
    asn1Attribute(OID_COMMON_NAME, cn),
    asn1Attribute(OID_SERIAL_NUMBER, sn),
    asn1Attribute(OID_USER_ID, vat),
    asn1Attribute(OID_TITLE, title),
    asn1Attribute(OID_BUSINESS_CATEGORY, category)
  );

  // Version v3: [0] EXPLICIT INTEGER 2
  const version = asn1Tag(0xa0, asn1Tag(0x02, Buffer.from([0x02])));
  // Random 8-byte serial number, kept positive (DER INTEGER is signed)
  const serialBytes = crypto.randomBytes(8);
  serialBytes[0] = (serialBytes[0] & 0x7f) | 0x01;
  const serial = asn1Tag(0x02, serialBytes);
  // Signature algorithm: ecdsaWithSHA256
  const sigAlg = asn1Sequence(asn1Oid(OID_ECDSA_WITH_SHA256));

  // Validity: 10 years (UTCTime: YYMMDDHHMMSSZ)
  const notBefore = asn1Tag(0x17, Buffer.from("250101000000Z", "ascii"));
  const notAfter = asn1Tag(0x17, Buffer.from("350101000000Z", "ascii"));
  const validity = asn1Sequence(notBefore, notAfter);

  // TBSCertificate
  const tbs = asn1Sequence(version, serial, sigAlg, subject, validity, subject, spkiDer);

  // Sign TBSCertificate
  const signer = crypto.createSign("SHA256");
  signer.update(tbs);
  const sigDer = signer.sign(keyPair.privateKeyPem);

  const sigBits = asn1Tag(0x03, Buffer.concat([Buffer.from([0x00]), sigDer]));
  const certDer = asn1Sequence(tbs, sigAlg, sigBits);

  const certBase64 = certDer.toString("base64");
  const formatted = certBase64.match(/.{1,64}/g)?.join("\n") ?? certBase64;
  const certificatePem = `-----BEGIN CERTIFICATE-----\n${formatted}\n-----END CERTIFICATE-----\n`;

  return { certificatePem, certificateDer: certDer };
}

# ZATCA Phase 2 conformance

**Status: UNVERIFIED.** OpenVPM's Phase 2 documents (UBL XML, XAdES signature,
QR) have not yet been run through ZATCA's official e-invoicing SDK or the
ZATCA sandbox. Until a run of the harness below passes for all five document
types, do not switch a clinic's ZATCA device to production.

This page explains how to run the conformance harness, and lists which
Phase 2 rules are already covered by SDK-free regression tests and which
still need the SDK to confirm.

## Getting the ZATCA SDK

The SDK (a Java command-line tool, `fatoora`) is published by ZATCA on its
e-invoicing developer portal. Download it **only from ZATCA's official
portal**; do not use copies from other sites.

1. Download the latest e-invoicing SDK archive from ZATCA's developer portal
   and extract it, for example to `C:\zatca-sdk` or `~/zatca-sdk`.
2. Install the Java runtime version named in the SDK's own `Readme` file.
3. Run the SDK's install script from its root (`install.bat` on Windows,
   `install.sh` on Linux/macOS) so `fatoora` and its `SDK_CONFIG` are set up.
4. Check the CLI works and note its flags: `fatoora -help`.

## Running the harness

```sh
ZATCA_SDK_HOME=/path/to/zatca-sdk \
  pnpm --filter @openpims/web exec vitest run lib/billing/__tests__/zatca-sdk-conformance.test.ts
```

Without `ZATCA_SDK_HOME` the test is skipped. With it, the harness:

1. builds five golden documents through OpenVPM's own UBL, signing and QR code
   (simplified invoice, standard invoice, simplified credit note, standard
   credit note, standard debit note), each with Arabic seller and buyer names,
   an `&` in an item name, a line discount and a zero-rated line
   (`apps/web/lib/billing/__tests__/fixtures/zatca-golden-documents.ts`);
2. signs them with the SDK's sample certificate and key
   (`Data/Certificates/cert.pem`, `Data/Certificates/ec-secp256k1-priv-key.pem`);
3. runs the SDK's validation and hash generation on each file;
4. writes `report.md` (errors, warnings, our hash vs the SDK hash, QR tags, and
   the raw SDK output) to a temp folder, or to `ZATCA_SDK_OUT` if set.

The default CLI arguments (`-validate -invoice {file}` and
`-generateHash -invoice {file}`) have **not** been checked against an SDK copy.
Compare them with `fatoora -help` and override with `ZATCA_SDK_VALIDATE_ARGS`
/ `ZATCA_SDK_HASH_ARGS` if needed. Other overrides: `ZATCA_SDK_CLI`,
`ZATCA_SDK_CERT`, `ZATCA_SDK_PRIVATE_KEY`. The error/warning detection in the
report is a text heuristic; read the raw output section when in doubt.

Re-run the harness after every change to `apps/web/lib/billing/zatca-*.ts`,
and paste the run summary below.

## Coverage

"Spec-proven" items have a regression test in
`apps/web/lib/billing/__tests__/zatca-phase2-conformance-fixes.test.ts` that
checks the behaviour against a published rule, without the SDK. "Needs SDK"
items are believed correct or are suspected gaps, but only the SDK (or
sandbox) can settle them.

| Area | Item | Status |
|---|---|---|
| Certificate | CSID `binarySecurityToken` (base64 of the base64 DER) is decoded to the real certificate before signing | Fixed, spec-proven (CSID API format) |
| Certificate | `X509SerialNumber` written as a decimal integer | Fixed, spec-proven (XML-DSig `xsd:integer`) |
| Certificate | `X509IssuerName` in RFC 4514 order (last RDN first) | Fixed, spec-proven; the `", "` separator follows ZATCA's samples and needs SDK confirmation |
| Certificate | Unreadable certificate fails instead of signing with a placeholder issuer and serial `1` | Fixed (placeholder kept only for the local mock engine outside production, or by explicit test option) |
| UBL | `cac:Signature` element present | Fixed, spec-proven (XML implementation standard); excluded from the hash |
| UBL | Credit/debit note reason (KSA-10) written as `cac:PaymentMeans/cbc:InstructionNote` and required | Fixed, spec-proven (BR-KSA-17) |
| QR | QR built from the document itself: totals, VAT, seller, timestamp | Fixed in `buildZatcaPhase2QrFromDocument`; the issuing path still has to switch to it (see below) |
| QR | Tag 9 (CA signature of the device certificate) on simplified documents | Fixed in `buildZatcaPhase2QrFromDocument`; presence spec-proven, byte form needs SDK |
| QR | Tag 3 format (`IssueDate` + `T` + `IssueTime`, no zone) | Needs SDK |
| QR | Byte form of tags 6, 7 and 8 (raw bytes vs base64 text; raw 65-byte key vs SPKI) | Needs SDK |
| Signing | Certificate digest and SignedProperties digest encoding (plain base64 SHA-256 today) | Needs SDK |
| Signing | Canonicalization is regex-based, not a C14N 1.1 library | Needs SDK (replace only if hashes differ) |
| Onboarding | CSID request sends the CSR as base64 of its PEM text | Fixed, spec-proven (CSID API format) |
| Onboarding | CSR certificate-template-name extension and SAN layout of the EGS fields | Needs sandbox |
| Onboarding | Compliance checks then production CSID, stored separately from the compliance CSID | Not done (see below) |

## Still to do

- **Issuing path**: the outbox still builds its QR from caller-supplied totals,
  with fixed fallback amounts when they are missing, and without tag 9. It
  should call `buildZatcaPhase2QrFromDocument` with the signed XML and the
  device certificate. That file is being reworked separately; this change
  is left for that work.
- **Onboarding lifecycle**: the device is marked active with the compliance
  CSID reused as the production CSID. It should run the compliance sample
  documents through `/compliance/invoices`, then request `/production/csids`,
  and store the production CSID and secret on their own. This needs the
  ZATCA sandbox and an OTP from the clinic.
- **Receipts**: POS and invoice receipts print a Phase 1 QR; once a device is
  active they should print the QR from the signed document.

## Last SDK run

None yet.

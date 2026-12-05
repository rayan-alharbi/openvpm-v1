# Plan 007: Prove ZATCA Phase 2 conformance with the official SDK, then fix onboarding, signing, QR and UBL gaps

> **Executor instructions**: This is a **spike-then-fix** plan. Part A builds a
> conformance harness and records what the official validator says. Part B
> fixes only the items the harness confirms. Follow step by step; obey STOP
> conditions; update this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 610af28f..HEAD -- apps/web/lib/billing/zatca-crypto.ts apps/web/lib/billing/zatca-ubl.ts apps/web/lib/billing/zatca-client.ts apps/web/lib/billing/zatca-outbox.ts`
> Plans 005/006 change `zatca-outbox.ts`; that is expected. Compare other
> excerpts with live code; mismatch = STOP.

## Status

- **Priority**: P1
- **Effort**: L
- **Risk**: MED (every hash and signature changes)
- **Depends on**: plan 006 (UBL built from the stored invoice). Part A can start in parallel.
- **Category**: bug (compliance)
- **Planned at**: commit `610af28f`, 2026-12-05

## Why this matters

Reading the code shows several places where documents are unlikely to pass
ZATCA's validator. None of this has been checked against the official SDK or
the sandbox. Until it is, Phase 2 cannot go to production, and the PDF/receipt
QR printed for customers may not match the reported XML.

Findings from code reading (to be confirmed in Part A):

1. **Onboarding never reaches production.** `onboardEgsDevice` gets a compliance CSID and stores the same token as the production CSID, then marks the device `active`. `verifyComplianceInvoice` and `issueProductionCsid` in `zatca-client.ts` have no non-test callers. The CSR has an empty attributes block (no certificate-template-name extension) and is sent as raw PEM.
2. **Signing builds the certificate block from a fallback.** `extractCertificateDetails` falls back silently to a hard-coded issuer and serial `"1"` when the certificate cannot be parsed — and the stored token is ZATCA's `binarySecurityToken` (base64 text), which is not decoded to PEM before use. The serial, when parsed, is Node's hex form; XAdES uses decimal.
3. **QR is incomplete and can carry placeholder totals.** Tag 9 is never passed; tag 8 uses the raw 65-byte key; when `ublInput` lacks totals, the QR total/VAT default to the literals `"115.00"`/`"15.00"`.
4. **UBL misses required elements.** No `cac:Signature` block; credit/debit note reason (KSA-10) is held in `billingReference.reason` but never written.
5. **Canonicalization is regex-based** (`zatca-crypto.ts:268-308`), which may diverge from C14N on edge inputs (Arabic text, `&`, attribute order).

## Current state

```ts
// apps/web/lib/billing/zatca-outbox.ts:1311-1315 (onboardEgsDevice)
    complianceCsid: csidRes.binarySecurityToken,
    complianceSecret: csidRes.secret && seal(csidRes.secret),
    productionCsid: csidRes.binarySecurityToken, // Sandbox/mock reuse
    productionSecret: csidRes.secret && seal(csidRes.secret),
    status: "active" as const,
```

```ts
// apps/web/lib/billing/zatca-crypto.ts:365-392 (extractCertificateDetails)
  let issuerName = "CN=TSZEGS-Signing-CA, OU=DPG, O=ZATCA, C=SA";
  let serialNumber = "1";
  …
  try {
    const x509 = new crypto.X509Certificate(certificatePem);
    if (x509.issuer) { issuerName = x509.issuer.replace(/\r?\n/g, ", "); }
    if (x509.serialNumber) { serialNumber = x509.serialNumber; }   // hex
    …
  } catch {
    // Graceful fallback for mock/synthetic certificates during testing
    …
  }
```

```ts
// apps/web/lib/billing/zatca-outbox.ts:486-498 (QR at issue time)
    const qrCode = generateZatcaPhase2QrCode({
      sellerName: params.ublInput?.supplier?.name || egsUnit.branchName || "OpenVPM Veterinary Clinic",
      vatNumber: egsUnit.vatNumber, timestamp: issueDate,
      total: (params.ublInput as any)?.totalAmount ?? params.ublInput?.totals?.taxInclusiveAmount ?? "115.00",
      vatTotal: (params.ublInput as any)?.taxTotalAmount ?? params.ublInput?.totals?.taxAmount ?? "15.00",
      invoiceHash, signature: signResult.signatureBase64, publicKey: egsUnit.publicKey,
    });
```

- CSR: `zatca-crypto.ts:1114-1127` (`const attributes = Buffer.from([0xa0, 0x00]); // empty context-specific [0]`). CSR submit: `zatca-client.ts:746` `body: JSON.stringify({ csr })`.
- UBL: `zatca-ubl.ts:137` (`billingReference.reason` declared), `:939-958` (BillingReference output without reason), no `cac:Signature` (`grep -n "cac:Signature" apps/web/lib/billing/zatca-ubl.ts` → none).
- Receipts print a Phase-1 QR built separately: `apps/web/server/routers/pos.ts:1086-1096`, `apps/web/lib/billing/saudi-invoice-helpers.ts:305-317`.
- Confirmed correct, do not change: initial PIH constant (`zatca-crypto.ts:38`), ICV allocation under row lock, sandbox/production URLs (`zatca-client.ts:21-25`), TLV lengths in bytes (`zatca-crypto.ts:802`), secret sealing (`zatca-secrets.ts`).

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Typecheck | `pnpm --filter @openpims/web type-check` | exit 0 |
| ZATCA tests | `pnpm --filter @openpims/web exec vitest run lib/billing/__tests__ server/__tests__/zatca*` | pass (record baseline) |
| Conformance harness | `ZATCA_SDK_HOME=<path> pnpm --filter @openpims/web exec vitest run lib/billing/__tests__/zatca-sdk-conformance.test.ts` | Part A: produces a report; Part B: all pass |

The ZATCA e-invoicing SDK (Java "fatoora" CLI) must be obtained by the **operator** from ZATCA's official developer portal and its path given as `ZATCA_SDK_HOME`. Do not download it from any other source. If it is not provided, STOP after Step A1.

## Scope

**In scope**: `apps/web/lib/billing/zatca-crypto.ts`, `zatca-ubl.ts`, `zatca-client.ts` (onboarding calls), `zatca-outbox.ts` (`onboardEgsDevice`, QR inputs), the device status values in `packages/db/schema/zatca.ts` only if a new `onboarding`/`compliance_checked` status is needed (+ migration), tests under `apps/web/lib/billing/__tests__/`, `docs/` note on the conformance harness.

**Out of scope**: outbox queue logic (plan 005), when documents are issued (plan 006), PDF engines and printing (another work stream), the receipt templates (follow-up below).

## Git workflow

Branch `fix/zatca-phase2-conformance`; commit per confirmed item, e.g. `fix(zatca): sign with the decoded device certificate`.

## Part A — Conformance harness (investigate)

### Step A1: Golden-document generator
Create `apps/web/lib/billing/__tests__/zatca-sdk-conformance.test.ts`, skipped unless `ZATCA_SDK_HOME` is set. It generates, with a throwaway key pair and the SDK's sample test certificate (from the SDK folder), these documents through the real code path: simplified invoice, standard invoice, simplified credit note, standard credit note, standard debit note; with Arabic seller/buyer names, an `&` in an item name, a line discount, a zero-rated line.

**Verify**: without `ZATCA_SDK_HOME` → test skipped. With it → XML files written to a temp folder.

### Step A2: Run the SDK validator and hash generator
For each document, run the SDK's validate and generate-hash commands via `execFileSync` (read the SDK's README for exact flags; do not guess — if unclear, STOP and report). Record: validation errors/warnings, SDK hash vs `computeInvoiceHash`, QR decode.

**Verify**: a markdown report at `docs/compliance/zatca-conformance-report.md` listing, per document, each error/warning code. **Commit Part A on its own** and report the findings before Part B.

## Part B — Fix confirmed items (one commit each, each with a regression test that runs without the SDK)

### Step B1: Certificate handling
At onboarding, decode `binarySecurityToken` (base64) to the certificate text, wrap as PEM, store that. Make `extractCertificateDetails` throw on parse failure in non-test code (keep the fallback only behind an explicit test option). Emit decimal serial (`BigInt('0x' + hex).toString(10)`) and the issuer in the order the SDK report expects.

### Step B2: Digests and signed payload
Align certificate digest, SignedProperties digest and the signed bytes with the SDK's output for the same input (Part A report says which differ).

### Step B3: QR
Pass tag 8 (public key in the form the SDK expects) and tag 9 (certificate signature) for simplified documents. Take total and VAT from the built document — remove the `"115.00"`/`"15.00"` literal fallbacks; throw if totals are missing. Format tag 3 to match `IssueDate`/`IssueTime`.

### Step B4: UBL
Add `cac:Signature`; write the note reason as `cac:PaymentMeans/cbc:InstructionNote` for type 381/383 and make it required for notes.

### Step B5: Onboarding lifecycle
Device states: `onboarding` → (compliance sample documents pass `/compliance/invoices`) → `compliance_checked` → (`/production/csids`) → `active`. Store the production CSID separately. Fill the CSR certificate-template extension per environment and send it base64-encoded. The organisation name comes from the practice's legal name, not the literal `"OpenVPM Veterinary Clinic"` (`zatca-outbox.ts:1276`).

### Step B6: Canonicalization
Only if Part A shows hash mismatches that B1–B2 do not explain: replace the regex canonicalizer with a maintained C14N 1.1 library (check its licence is AGPL-compatible and that it is actively maintained) and keep the existing tests green.

**Verify for every B step**: ZATCA unit baseline no new failures; conformance test (with SDK) shows that document type's errors gone.

## Done criteria

- [ ] Part A report committed under `docs/compliance/`
- [ ] With `ZATCA_SDK_HOME` set: all five documents validate with no errors
- [ ] `grep -n '"115.00"\|"15.00"' apps/web/lib/billing/zatca-outbox.ts` → no matches
- [ ] `grep -n "Sandbox/mock reuse" apps/web/lib/billing/zatca-outbox.ts` → no matches
- [ ] type-check exit 0; ZATCA unit baseline no new failures
- [ ] `plans/README.md` updated

## STOP conditions

- SDK not provided (after A1).
- The SDK's command-line usage is unclear from its own documentation.
- A fix needs the real ZATCA sandbox with an OTP — that requires the clinic operator; report and stop.

## Maintenance notes

- Follow-up (separate work): POS and invoice receipts should print the QR from the signed document (`zatca_invoices.qr_code`) once a device is active, instead of building a Phase-1 QR.
- Keep the conformance test in the repo; re-run it on every change to `zatca-*.ts`.

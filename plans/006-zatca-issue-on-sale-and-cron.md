# Plan 006: Issue ZATCA documents automatically from the stored invoice, and report them on a schedule

> **Executor instructions**: Follow step by step; run each verification; obey
> STOP conditions; update this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 610af28f..HEAD -- apps/web/lib/billing/zatca-outbox.ts apps/web/lib/billing/zatca-ubl.ts apps/web/lib/billing/saudi-invoice-helpers.ts apps/web/server/routers/zatca.ts apps/web/server/routers/saudi-billing.ts apps/web/lib/pos/checkout-engine.ts apps/web/app/api/v1/billing/zatca apps/web/vercel.json`
> Plan 005 will have changed `zatca-outbox.ts`; that is expected. Anything
> else that changed: compare with the excerpts; mismatch = STOP.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED
- **Depends on**: plan 005 (safe job claiming), plan 001 (rollback on failure)
- **Category**: bug (compliance) / security
- **Planned at**: commit `610af28f`, 2026-12-05

## Why this matters

1. **Nothing reports sales automatically.** `issueAndEnqueueZatcaInvoice` and `processZatcaOutboxJobs` are called only from a manual tRPC procedure and a REST route. Issuing an invoice in Saudi billing or completing a POS sale never creates a ZATCA document, and no cron processes the outbox (`apps/web/vercel.json` has ~20 crons, none for ZATCA). Simplified invoices must be reported within 24 hours; today that depends on someone pressing a button per invoice.
2. **The signed document can differ from the real invoice.** `zatca.issueInvoice` takes `ublInput: z.any()` from the caller (roles include cashier and front desk) and the REST route passes `body.ublInput` unvalidated. Only `vatNumber`, the ICV/PIH chain fields and the total/tax amounts are checked against the stored invoice; line items, prices, seller name and address come from the caller and are signed with the clinic's certificate. A builder from the immutable snapshot already exists (`generateZatcaUblFromSnapshot`) but nothing calls it.

## Current state

- `apps/web/lib/billing/zatca-outbox.ts:77-88`:

```ts
export interface IssueZatcaInvoiceInput {
  practiceId: string; egsUnitId: string; invoiceId: string;
  documentType: "standard" | "simplified" | "credit_note" | "debit_note";
  subtype?: string; uuid?: string; issueDate?: Date | string; invoiceNumber?: string;
  ublInput?: Partial<GenerateZatcaUblInput>;
  rawXml?: string;
}
```

  At `:438` the caller's `ublInput` is spread first, then pinned fields (`invoiceType`, `invoiceNumber`, ICV/PIH, VAT number) override it; `invoiceTypeCode`/`invoiceSubtype`, supplier name/address, lines and buyer are not pinned. `:216-238` compares totals with the stored invoice.
- `apps/web/server/routers/zatca.ts` ≈ line 172-200: `issueInvoice: zatcaBillingProcedure.input(z.object({ …, ublInput: z.any().optional(), rawXml: z.string().max(2_000_000).optional() }))`.
- `apps/web/app/api/v1/billing/zatca/route.ts:131-143` passes `body.ublInput` and `body.documentType` through.
- `apps/web/lib/billing/zatca-ubl.ts:1302` — `export function generateZatcaUblFromSnapshot(snapshot: SaudiInvoiceSnapshot, options?)`, no callers.
- `apps/web/lib/billing/saudi-invoice-snapshot.ts:667` — `createSaudiInvoiceSnapshot(input)`; used by `lib/billing/saudi-invoice-helpers.ts:347` to build the snapshot of a stored invoice. Read that helper to find the function that loads an invoice + lines and returns a snapshot; reuse it.
- Places where an invoice becomes final: `apps/web/server/routers/saudi-billing.ts:584-600` (`issueInvoice`, sets `status: "issued"`, `issueDate: now`), credit notes at `saudi-billing.ts:~983`, and the POS checkout in `apps/web/lib/pos/checkout-engine.ts` (`runAtomicCheckout`).
- Cron pattern to copy: `apps/web/app/api/cron/rate-limit-cleanup/route.ts` (`cronAuthError`, `reportCronHeartbeat`, `alertOps`, `export const maxDuration = 60`), registered in `apps/web/vercel.json` as `{ "path": "/api/cron/…", "schedule": "…" }`. Cross-practice work runs with `withSystem` (`apps/web/lib/tenant-db.ts`).

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Typecheck | `pnpm --filter @openpims/web type-check` | exit 0 |
| ZATCA + billing tests | `pnpm --filter @openpims/web exec vitest run lib/billing server/__tests__/zatca* server/__tests__/saudi-billing-router.test.ts` | pass (record baseline) |
| Cron route test | `pnpm --filter @openpims/web exec vitest run app/api/cron/zatca-outbox` | pass |

## Scope

**In scope**: `apps/web/lib/billing/zatca-outbox.ts` (input shape + a new `enqueueZatcaForInvoice` helper), `apps/web/server/routers/zatca.ts`, `apps/web/app/api/v1/billing/zatca/route.ts`, `apps/web/server/routers/saudi-billing.ts` (call the helper after issue / credit note), `apps/web/lib/pos/checkout-engine.ts` (call the helper after the invoice insert), `apps/web/app/api/cron/zatca-outbox/route.ts` + `route.test.ts` (create), `apps/web/vercel.json`, tests.

**Out of scope**: signature/QR correctness (plan 007), outbox claiming (plan 005), PDF/receipt rendering, `rawXml` local-mode behaviour (leave as is).

## Git workflow

Branch `fix/zatca-issue-on-sale`; commits e.g. `fix(zatca): report invoices automatically from the stored invoice`.

## Steps

### Step 1: Build the UBL on the server only

Change `issueAndEnqueueZatcaInvoice` so that, when `rawXml` is not given, it loads the stored invoice snapshot (reuse the loader in `saudi-invoice-helpers.ts`) and builds XML with `generateZatcaUblFromSnapshot` (passing ICV, PIH, UUID, issue date, EGS/supplier data from the device and practice rows). Remove `ublInput` from `IssueZatcaInvoiceInput`. For credit/debit notes, take the original invoice reference and the reason from the stored credit note.

In `zatca.ts` and the REST route, remove `ublInput` from the input schema; accept only `egsUnitId`, `invoiceId`, `documentType`, optional `invoiceNumber`, optional `rawXml` (unchanged local-mode guard). Give the REST body a strict zod schema.

**Verify**: type-check; `grep -n "ublInput" apps/web/server/routers/zatca.ts apps/web/app/api/v1/billing/zatca/route.ts` → no matches. Update tests that passed `ublInput` to seed a real invoice instead.

### Step 2: One helper that decides whether and what to enqueue

Add `enqueueZatcaForInvoice(tx, { practiceId, invoiceId, kind })` in `zatca-outbox.ts`:
- Find the practice's active EGS unit (`status = 'active'`, not deleted). If none → return `{ skipped: "no_active_device" }` (Phase 2 not onboarded; do not fail the sale).
- Choose `documentType`: `simplified` when the buyer has no VAT number, else `standard`; for credit notes, `credit_note` (plan 005's routing decides the endpoint).
- If a `zatca_invoices` row already exists for this exact document (same invoice and kind, not rejected), return it (idempotent).
- Otherwise call `issueAndEnqueueZatcaInvoice` **inside `tx`** so the document is created atomically with the sale.

**Verify**: unit tests: no device → skipped; called twice → one document.

### Step 3: Call it where invoices become final

- `saudi-billing.ts` `issueInvoice`: after the successful optimistic update, `await enqueueZatcaForInvoice(ctx.db, …)`.
- `saudi-billing.ts` credit-note creation: same with `kind: "credit_note"`.
- `checkout-engine.ts` `runAtomicCheckout`: after the invoice and lines insert, when `db` is present.

If enqueueing throws (signing failure, missing key), the sale must still succeed: catch, record `last_error` on a new outbox row in `failed` state if possible, and `console.error` without invoice contents. Discuss in your report if that is not possible without out-of-scope changes.

**Verify**: router tests: issuing an invoice with an active device creates one outbox row; without a device creates none.

### Step 4: Cron route

Create `apps/web/app/api/cron/zatca-outbox/route.ts` modelled on `rate-limit-cleanup/route.ts`: authenticate with `cronAuthError`; call `processZatcaOutboxJobs({ batchSize: 50 })` without `practiceId` via `withSystem`; report a heartbeat with counts; `alertOps` when any job dead-letters or when an unreported simplified invoice is older than 20 hours (query `zatca_invoices` joined to outbox status). Register `{ "path": "/api/cron/zatca-outbox", "schedule": "*/5 * * * *" }` in `vercel.json`. For self-hosted Docker deployments, add the same call to whatever scheduler `docker/` uses for other crons (look for `CRON_SECRET` in `docker/docker-compose.yml`); if there is none, document the required schedule in `docs/` deployment notes instead.

**Verify**: `route.test.ts` (copy `rate-limit-cleanup/route.test.ts`): 401 without secret; 200 with secret and calls the processor.

## Test plan

- Unit: helper (skip/idempotent), router input no longer accepts `ublInput`, cron route auth.
- Integration (if plan 002 landed): extend `zatca-outbox.integration.test.ts` from plan 005 — issue via `saudiBilling.issueInvoice` with an active simulated device and assert one outbox row whose XML lines equal the stored invoice lines.

## Done criteria

- [ ] type-check exit 0; baseline tests no new failures; new tests pass
- [ ] `grep -rn "ublInput" apps/web/server apps/web/app` → no matches outside tests
- [ ] `grep -n zatca-outbox apps/web/vercel.json` → 1 match
- [ ] Only in-scope files changed; `plans/README.md` updated

## STOP conditions

- No loader exists that turns a stored invoice into a `SaudiInvoiceSnapshot` and writing one needs schema changes.
- Enqueueing inside the checkout transaction holds locks long enough to make existing POS concurrency tests time out.
- Signing requires a secret that is not available in the request context.

## Maintenance notes

- Until plan 007 (signing conformance) lands, keep devices in the `simulation` environment; production submissions will be rejected by ZATCA.
- New invoice-finalising paths (e.g. field-visit invoices) must call `enqueueZatcaForInvoice`.

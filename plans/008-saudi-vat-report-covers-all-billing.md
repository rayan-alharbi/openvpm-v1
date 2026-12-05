# Plan 008: Make the Saudi VAT / daily-close report include invoices and payments from clinic billing

> **Executor instructions**: Follow step by step; run each verification; obey
> STOP conditions; update this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 610af28f..HEAD -- apps/web/server/routers/billing.ts apps/web/lib/billing/saudi-financial-reports.ts apps/web/lib/billing/saudi-invoice-helpers.ts packages/db/schema/billing.ts`
> Compare excerpts on any change; mismatch = STOP.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (report figures change for existing clinics)
- **Depends on**: plan 002 recommended (so `saudi-reports-acceptance` runs in CI)
- **Category**: bug (money / tax)
- **Planned at**: commit `610af28f`, 2026-12-05

## Why this matters

A clinic has two ways to bill: the Saudi billing / POS screens, and the
original clinic billing (dashboard invoices, visit check-out, wellness plans,
field visits). The Saudi financial report — used for the daily close and VAT
totals — only sees the first:

1. It selects invoices by `issue_date`, but clinic billing never sets `issue_date` (it stays NULL), so those invoices and their VAT are missing.
2. It reads receipts and refunds only from `saudi_payment_ledger`; clinic billing payments, card-checkout payments and offline field payments are written to `payments` and are missing.
3. "Outstanding" is total − paid, ignoring adjustments and credit notes.

A VAT return prepared from this report would under-declare for any clinic that
bills from the dashboard. Separately, clinic billing writes only `taxable` on each
invoice line and leaves `tax_category`/`tax_rate`/`tax_amount`/`gross_amount` at
their column defaults (`standard_15`, `0.15`, `0`, `0`), so Saudi views,
snapshots and refunds recompute 15% VAT per line even for non-taxable lines.

## Current state

```ts
// apps/web/lib/billing/saudi-financial-reports.ts:1150-1158 — invoice selection
      and( eq(invoicesTable.practiceId, input.practiceId), practicePredicate,
        isNull(invoicesTable.deletedAt), eq(invoicesTable.isEstimate, false),
        ne(invoicesTable.status, "void"),
        gte(invoicesTable.issueDate, rangeStart), lt(invoicesTable.issueDate, rangeEndExclusive) )
```

- `saudi-financial-reports.ts:1202-1230` — payments come only from `saudiPaymentLedgerTable`, filtered by `receivedAt` in range.
- `saudi-financial-reports.ts:~732` — outstanding = total − paid.
- `apps/web/server/routers/billing.ts` has **no** reference to `issueDate` (`grep -n issueDate apps/web/server/routers/billing.ts` → nothing). Status changes go through `updateInvoiceStatus` (`billing.ts:2603`, update built at `:2638`: `const updates: Record<string, any> = { status: input.status };`). Allowed transitions `billing.ts:174-187` (`draft → sent | issued`).
- Clinic-billing payments are inserted into `payments` at `billing.ts:3397-3407` (`recordPayment`), refunds at `:3645-3655`, card checkout in `apps/web/app/api/webhooks/stripe/route.ts:345-356`, offline field in `apps/web/server/routers/offline-field.ts:~840`.
- `billing.ts:3788-3834` `arSummary` already combines both ledgers (de-duplicating by id or `external_id = idempotency_key`) — reuse its rule.
- Invoice-line columns `packages/db/schema/billing.ts:288-296`:

```ts
    taxCategory: varchar("tax_category", { length: 32 }).default("standard_15"),
    discount: numeric("discount", { precision: 10, scale: 2 }).default("0.00"),
    isTaxInclusive: boolean("is_tax_inclusive").default(false),
    taxRate: numeric("tax_rate", { precision: 5, scale: 4 }).default("0.1500"),
    taxAmount: numeric("tax_amount", { precision: 10, scale: 2 }).default("0.00"),
    grossAmount: numeric("gross_amount", { precision: 10, scale: 2 }).default("0.00"),
```

- Clinic billing computes invoice tax once per invoice with `practice.taxRatePercent ?? "8.00"` (`billing.ts:1720, 2119, 2149, ~2955`) via `calculateInvoiceTaxTotals` in `lib/billing/invoice-tax.ts`. Saudi practices get `15.00` from the region defaults (`lib/locale/format.ts:166`), so the `8.00` fallback only bites when a practice row has no rate.
- Existing tests: `apps/web/server/__tests__/saudi-reports-acceptance.test.ts` (real DB; gated by plan 002), `saudi-financial-reports` unit tests under `apps/web/lib/billing/__tests__/` (find with `ls apps/web/lib/billing/__tests__ | grep -i report`).

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Typecheck | `pnpm --filter @openpims/web type-check` | exit 0 |
| Report + billing tests | `pnpm --filter @openpims/web exec vitest run lib/billing server/__tests__/billing-*.test.ts` | pass (record baseline) |
| Real-DB report test | `SAUDI_REPORTS_DB_INTEGRATION=1 DATABASE_URL=<root .env> pnpm --filter @openpims/web exec vitest run server/__tests__/saudi-reports-acceptance*.test.ts` | pass |
| Migration checks | `pnpm --filter @openpims/db db:migrations:check` | pass |

## Scope

**In scope**: `apps/web/server/routers/billing.ts` (set `issueDate`; write per-line tax fields), `apps/web/lib/billing/saudi-financial-reports.ts`, one data-only migration (backfill), tests.

**Out of scope**: merging the two tax engines (`invoice-tax.ts` vs `saudi-tax.ts`) — a larger follow-up; POS; credit-note math (plan 009); changing any stored invoice total.

## Git workflow

Branch `fix/saudi-report-all-billing`; commits e.g. `fix(billing): include clinic invoices and payments in the Saudi VAT report`.

## Steps

### Step 1: Set `issue_date` when a clinic invoice leaves draft

In `updateInvoiceStatus`, when `existing.status === "draft"` and the new status is `sent` or `issued`, add `issueDate: new Date()` to `updates` (only if `existing.issueDate` is null). Do the same anywhere clinic billing creates an invoice directly in a non-draft state (grep `billing.ts`, `lib/wellness/invoicing.ts`, `lib/field-visits/billing-inventory.ts`, `server/routers/offline-field.ts` for `.insert(invoices)` and check the `status` they insert).

**Verify**: unit test: draft → sent sets `issueDate`; sent → paid leaves it unchanged.

### Step 2: Backfill historical rows

Create a data-only migration (`pnpm db:generate` will not produce one; follow how earlier data-only migrations are written and journaled — find one with `grep -ln "UPDATE" packages/db/drizzle/01*.sql | head -3` and mirror its journal entry). SQL:

```sql
UPDATE invoices i SET issue_date = COALESCE(
  (SELECT min(p.created_at) FROM payments p WHERE p.invoice_id = i.id),
  i.updated_at, i.created_at)
WHERE i.issue_date IS NULL AND i.status <> 'draft' AND i.is_estimate = false;
```

**Verify**: `pnpm --filter @openpims/db db:migrations:check` → pass; apply to local DB; `SELECT count(*) FROM invoices WHERE issue_date IS NULL AND status <> 'draft' AND is_estimate = false` → 0.

### Step 3: Report receipts from both ledgers

In `saudi-financial-reports.ts`, add a second query on `payments` for the practice and range (by `created_at` or the payment's received/paid timestamp column — check the schema), map rows to `SaudiPaymentLedgerRecord` with a `source: "clinic_billing"` marker, and de-duplicate against ledger rows with the same rule `arSummary` uses (`billing.ts:3813-3834`). Refunds in `payments` (negative or flagged — read `refundPayment` at `:3500` to see how they are stored) must map to `isRefund: true`.

**Verify**: unit test: a range with one ledger receipt and one `payments` receipt reports both; a payment present in both (same idempotency key) is counted once.

### Step 4: Outstanding subtracts adjustments and credit notes

Change the outstanding figure to `total − paid − applied adjustments − issued (non-void) credit notes`, floored at 0. Read `invoice_adjustments` and credit-note tables' column names from `packages/db/schema/`.

**Verify**: unit test with an adjusted invoice.

### Step 5: Write per-line tax fields in clinic billing

Where clinic billing inserts `invoiceItems` (`billing.ts:~2170`, `~2981`, `~3190`), also write `taxCategory` (`"standard_15"` when taxable and rate is 15, `"exempt"` when not taxable, otherwise leave a comment and use `"standard_15"` with the actual `taxRate`), `taxRate` (practice rate / 100), `taxAmount` and `grossAmount` from the same per-invoice computation already used for the header (allocate the invoice tax to taxable lines proportionally; put any rounding remainder on the last taxable line so line taxes sum to the header tax exactly).

**Verify**: unit test: invoice with one taxable and one non-taxable line → line tax amounts sum to `invoices.tax`; non-taxable line has `taxCategory "exempt"` and `taxAmount "0.00"`.

## Done criteria

- [ ] type-check exit 0; billing/report baseline no new failures; new tests pass
- [ ] `grep -n issueDate apps/web/server/routers/billing.ts` → ≥ 1 match
- [ ] Backfill migration present; migration checks pass
- [ ] Real-DB report test passes (or, if plan 002 not landed, run locally and say so)
- [ ] Only in-scope files changed; `plans/README.md` updated

## STOP conditions

- `payments` and `saudi_payment_ledger` are both written for the same real payment on some path (double counting would appear) — report the path.
- A clinic's existing report numbers would change in a way finance users must be told about: include before/after totals from the local demo database in your report so the release note can mention it.

## Maintenance notes

- Long-term fix: one tax engine (`saudi-tax.ts`) and one payment ledger view. Keep new code behind a single helper so that consolidation touches one place.
- Any new place that finalises an invoice must set `issue_date`.

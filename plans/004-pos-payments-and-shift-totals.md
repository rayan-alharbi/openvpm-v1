# Plan 004: Make POS payment totals and shift-close (Z) reports add up

> **Executor instructions**: Follow step by step; run each verification; obey
> STOP conditions; update this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 610af28f..HEAD -- apps/web/lib/pos/checkout-engine.ts apps/web/lib/pos/shift-engine.ts apps/web/lib/pos/refund-engine.ts apps/web/app/\(dashboard\)/pos/page.tsx`
> Compare excerpts on any change; mismatch = STOP.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: LOW–MED
- **Depends on**: plan 001 (so a rejected checkout leaves no partial rows)
- **Category**: bug (money)
- **Planned at**: commit `610af28f`, 2026-12-05

## Why this matters

Four defects make the POS money trail disagree with itself:

1. **Overpayment is recorded as revenue.** Checkout only rejects *under*payment. A card tender of 150 SAR on a 100 SAR sale writes a 150 SAR `succeeded` row to `saudi_payment_ledger`, and a cash tender entered as `amountHalalas` (instead of `tenderedHalalas`) raises the drawer's expected cash by the full amount with no change given.
2. **Card sales are missing from the shift report.** Checkout never writes `pos_shift_summaries`; at close, gross for every non-cash method is 0 and transaction counts are always 0.
3. **Card refunds are counted as cash returns.** Checkout stores card-type tenders in the ledger as `debit_card`; refunds default to that stored method, and the refund engine maps anything it does not recognise to `"cash"`.
4. **Shift close can race a sale.** `closeShift` reads the shift and drawer logs without locking the shift row; a sale committing in between is missed in expected cash but still attached to the now-closed shift.

## Current state

```ts
// apps/web/lib/pos/checkout-engine.ts:618-641
    let totalPaidHalalas = 0;
    let totalCashPaidHalalas = 0;
    let totalCashTenderedHalalas = 0;
    for (const p of input.payments) {
      if (p.amountHalalas <= 0) { throw new InvalidPaymentError("…"); }
      totalPaidHalalas += p.amountHalalas;
      if (p.method === "cash") {
        totalCashPaidHalalas += p.amountHalalas;
        totalCashTenderedHalalas += p.tenderedHalalas ?? p.amountHalalas;
      }
    }
    if (totalPaidHalalas < invoiceTotals.totalHalalas) {
      throw new InvalidPaymentError(`Insufficient payment: …`);
    }
    const cashChangeDueHalalas = Math.max(0, totalCashTenderedHalalas - totalCashPaidHalalas);
```

```ts
// apps/web/lib/pos/checkout-engine.ts:841-855 — ledger write per tender
      let methodEnumVal = p.method;
      if (p.method === "card_manual" || p.method === "external_terminal" || p.method === "mada_provider") {
        methodEnumVal = "debit_card";
      }
      … INSERT INTO saudi_payment_ledger (…, method, status, …) VALUES (…, ${methodEnumVal}, 'succeeded', …)
```

- `checkout-engine.ts:24` (header comment) claims checkout updates `pos_shift_summaries`; the code at `:978-992` only updates `pos_shifts` totals.
- `apps/web/lib/pos/shift-engine.ts:468-478` — `closeShift` selects the shift **without** `FOR UPDATE`; `:658-662`:

```ts
      const gross = existing?.grossSalesHalalas || (method === "cash" ? cashSalesHalalas : 0);
      const ret = existing?.returnsHalalas || (method === "cash" ? cashRefundsHalalas : 0);
      …
      const txCount = existing?.transactionCount || 0;
```

  and `:693-716` overwrites `pos_shifts.total_sales_halalas` with the sum of those values.
- `apps/web/lib/pos/refund-engine.ts:740-749` maps the refund method to a POS method, defaulting to `"cash"`; `:606-608` shows the correct locking pattern to copy:

```ts
      await db.execute(
        sql`select id from pos_shifts where id = ${input.shiftId} and practice_id = ${input.practiceId} for update`
      );
```

- Schema: `packages/db/schema/pos-shifts.ts:195-215` — `pos_shift_summaries(shift_id, payment_method, gross_sales_halalas, returns_halalas, net_totals_halalas, transaction_count, return_count)` with unique index `pos_shift_summaries_shift_method_uq` on `(shift_id, payment_method)` → an `ON CONFLICT … DO UPDATE` upsert is possible. `pos_payment_method` enum: `cash, card_manual, bank_transfer, external_terminal, mada_provider`.
- UI: `apps/web/app/(dashboard)/pos/page.tsx:903-906` sends the same `cashReceivedSar` as `tenderedHalalas` on **every** cash tender of a split payment.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Typecheck | `pnpm --filter @openpims/web type-check` | exit 0 |
| POS tests | `pnpm --filter @openpims/web exec vitest run lib/pos server/__tests__/pos-router.test.ts` | pass (record baseline) |
| DB contract | `DATABASE_URL=<root .env> pnpm --filter @openpims/db db:pos-shifts:test` | exit 0 |

## Scope

**In scope**: `apps/web/lib/pos/checkout-engine.ts`, `apps/web/lib/pos/shift-engine.ts`, `apps/web/lib/pos/refund-engine.ts` (method mapping only), `apps/web/app/(dashboard)/pos/page.tsx` (tendered amount on split cash only), tests under `apps/web/lib/pos/__tests__/`.

**Out of scope**: the `saudi_payment_ledger` method enum (keep `debit_card` there; derive the POS method separately); price/tax lookups (plan 014); Mada (plan 003); credit-note logic (plan 009); schema migrations.

## Git workflow

Branch `fix/pos-payment-totals`; one commit per step, e.g. `fix(pos): reject overpayments and record card sales in the shift report`.

## Steps

### Step 1: Exact-payment rule

After the loop, compute `nonCashPaid = totalPaidHalalas - totalCashPaidHalalas`. Reject (`InvalidPaymentError`) if `nonCashPaid > invoiceTotals.totalHalalas`, or if `totalPaidHalalas !== invoiceTotals.totalHalalas`. Overpayment in cash is expressed only through `tenderedHalalas` (≥ `amountHalalas`), which produces change. Reject `tenderedHalalas` on non-cash tenders and `tenderedHalalas < amountHalalas` on cash.

**Verify**: new unit tests (Step 5) for: card overpay rejected; cash amount > due rejected; cash tendered > amount gives correct change; exact split card+cash accepted.

### Step 2: Write shift summaries in checkout

Inside the same transaction, after the ledger insert and only when `db` and `input.shiftId` are set, upsert one row per tender keyed on `(shift_id, payment_method)` using the **original POS method** (`p.method`, not `methodEnumVal`):

```sql
INSERT INTO pos_shift_summaries (id, practice_id, shift_id, payment_method, gross_sales_halalas, net_totals_halalas, transaction_count, created_at, updated_at)
VALUES (gen_random_uuid(), $practice, $shift, $method, $amount, $amount, 1, now(), now())
ON CONFLICT (shift_id, payment_method) DO UPDATE SET
  gross_sales_halalas = pos_shift_summaries.gross_sales_halalas + EXCLUDED.gross_sales_halalas,
  net_totals_halalas  = pos_shift_summaries.net_totals_halalas  + EXCLUDED.net_totals_halalas,
  transaction_count   = pos_shift_summaries.transaction_count + 1,
  updated_at = now()
```

Check that `pos_shift_summaries_shift_method_uq` is a plain (non-partial) unique index (`grep -n shift_method_uq packages/db/drizzle/*.sql`); if it is partial (`WHERE deleted_at IS NULL`), add the same `WHERE` to `ON CONFLICT`. Count a split-tender sale once per method row (acceptable; document in a comment). Fix the header comment at `:24` to match.

**Verify**: type-check; unit test asserts one upsert per tender method.

### Step 3: Map refunds back to the POS method

In `refund-engine.ts:740-749`, map ledger methods `debit_card` / `credit_card` / `electronic_provider` to `"card_manual"` rather than `"cash"`. Only real cash goes to `"cash"`. If the refund input carries an explicit POS method, prefer it.

**Verify**: unit test: refunding a card sale increments `card_manual.returns_halalas`, not `cash`.

### Step 4: Lock and stop overwriting at close

- At the start of `closeShift`'s DB path, run the same `select … for update` used in `refund-engine.ts:606-608`, then read the shift.
- Replace the `||` fallbacks at `:661-664` so summary rows are the source of truth for non-cash; for cash, use the drawer-log figures only when no summary row exists.
- Do not overwrite `total_sales_halalas` with a smaller derived number: write the summary-derived totals into the report object, and keep `pos_shifts.total_sales_halalas` as maintained by checkout. If the two differ by more than 0, include both in the close result as `totalsMismatchHalalas` so it is visible.

**Verify**: unit tests in `shifts-engine.test.ts` style; `db:pos-shifts:test` still exits 0.

### Step 5: UI split-cash fix and tests

In `pos/page.tsx:903-906`, send `tenderedHalalas` only on the **first** cash tender. Add tests in `apps/web/lib/pos/__tests__/pos-payment-totals.test.ts` modelled on `pos-real-world-scenarios.test.ts` (in-memory store path) for Steps 1–4.

**Verify**: `pnpm --filter @openpims/web exec vitest run lib/pos/__tests__/pos-payment-totals.test.ts` → all pass; full POS baseline no new failures.

## Done criteria

- [ ] type-check exit 0
- [ ] New tests pass; POS baseline has no new failures; `db:pos-shifts:test` exit 0
- [ ] `grep -n "pos_shift_summaries" apps/web/lib/pos/checkout-engine.ts` shows the upsert
- [ ] Only in-scope files changed; `plans/README.md` updated

## STOP conditions

- Existing tests assert that overpayment is accepted — report which (a product decision on tips/rounding may exist).
- The unique index on summaries is missing or different from `(shift_id, payment_method)`.

## Maintenance notes

- Any new tender method must be added to `pos_payment_method`, the summary upsert, and the refund mapping together.
- Reviewers: verify the upsert runs inside the checkout transaction (same `db` handle), never through the global pool.

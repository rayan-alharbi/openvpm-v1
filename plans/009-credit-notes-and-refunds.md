# Plan 009: Credit notes credit what was charged, refunds are idempotent and limited on every route

> **Executor instructions**: Follow step by step; run each verification; obey
> STOP conditions; update this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 610af28f..HEAD -- apps/web/lib/billing/saudi-tax.ts apps/web/server/routers/saudi-billing.ts apps/web/lib/pos/refund-engine.ts apps/web/app/api/v1/pos/refund apps/web/server/routers/pos.ts`
> Compare excerpts on any change; mismatch = STOP.

## Status

- **Priority**: P2
- **Effort**: M
- **Risk**: MED (credit-note figures change; tests pin current numbers)
- **Depends on**: plan 001 (rollback), plan 004 (refund method mapping lands first to avoid conflicts in `refund-engine.ts`)
- **Category**: bug (money)
- **Planned at**: commit `610af28f`, 2026-12-05

## Why this matters

1. **Credit by list price.** A quantity credit is `unit price × quantity`, ignoring line and invoice discounts. A partial credit on a discounted invoice over-credits the client and over-reverses VAT; a full default credit on a discounted invoice exceeds the total and is rejected, so the invoice cannot be fully credited.
2. **Stored lines don't add up.** Credit-note line amounts are computed with float `Number(qty) * Number(price)`; lines without quantity fall back to the whole note total on *every* line; on tax-exclusive invoices the line `total` holds the net amount.
3. **Voided notes still count.** The refund engine loads **every** credit-note line in the practice (not just this invoice's non-void notes) as "already credited"; the Saudi-billing cumulative cap counts voided and soft-deleted notes. After a void, valid returns are refused.
4. **REST refunds skip the supervisor limit and are not idempotent.** `/api/v1/pos/refund` never passes `maxUnapprovedRefundHalalas` (the tRPC path does), falls back to a nil-UUID performer, and invents a random idempotency key when none is given. A retried request with the same key inserts a second credit note before the ledger insert fails on the unique key → HTTP 500 instead of returning the original refund.

## Current state

```ts
// apps/web/lib/billing/saudi-tax.ts:876-884
    if (crLine.creditAmountHalalas !== undefined) { lineCreditHalalas = crLine.creditAmountHalalas; }
    else if (crLine.creditAmountSar !== undefined) { lineCreditHalalas = sarToHalalas(crLine.creditAmountSar); }
    else if (crLine.quantityCredited !== undefined && refLine) {
      lineCreditHalalas = calculateQuantityLineAmount(refLine.unitPriceHalalas, crLine.quantityCredited);
    }
```

```ts
// apps/web/server/routers/saudi-billing.ts:950-971 — cumulative cap (no void/deleted filter)
      const priorCreditNotes = await ctx.db.select({ total: saudiCreditNotes.total }).from(saudiCreditNotes)
        .where(and(eq(saudiCreditNotes.practiceId, practiceId), eq(saudiCreditNotes.originalInvoiceId, invoice.id)));
// saudi-billing.ts:1000-1008 — float line amount
        const lineCreditSar = cl.creditAmountSar ??
          (cl.quantityCredited && origLine
            ? (Number(cl.quantityCredited) * Number(origLine.unitPriceSar)).toFixed(2)
            : creditTotals.creditedTotalSar);
```

```ts
// apps/web/lib/pos/refund-engine.ts:303-314 — loads all practice credit lines
    existingCreditLines = await db.select().from(saudiCreditNoteLines)
      .where(and(eq(saudiCreditNoteLines.practiceId, input.practiceId), isNull(saudiCreditNoteLines.deletedAt)));
```

- The refund engine already prorates correctly from charged amounts at `refund-engine.ts:394-405` — use it as the model.
- Router default full credit: `saudi-billing.ts:836-843`. Line rows written at `:1019-1039`. Amount-only credit lines stored with quantity 1 at `:1030`.
- REST: `apps/web/app/api/v1/pos/refund/route.ts:90-107` (`idempotencyKey = headerKey?.trim() || input.idempotencyKey?.trim() || randomUUID()`; `performedBy: userId || "00000000-…"`; no `maxUnapprovedRefundHalalas`). tRPC: `apps/web/server/routers/pos.ts:925-936` passes `maxUnapprovedRefundHalalas: approved ? null : MAX_UNAPPROVED_REFUND_HALALAS`.
- `refund-engine.ts:576-600` inserts the credit note, then the ledger row keyed by `idempotency_key` (unique `saudi_payment_ledger_idempotency_key_uq`).

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Typecheck | `pnpm --filter @openpims/web type-check` | exit 0 |
| Tests | `pnpm --filter @openpims/web exec vitest run lib/billing lib/pos server/__tests__/saudi-billing-router.test.ts server/__tests__/billing-refunds.test.ts` | pass (record baseline) |
| DB contract | `DATABASE_URL=<root .env> pnpm --filter @openpims/db db:saudi-billing:test` | exit 0 |

## Scope

**In scope**: `apps/web/lib/billing/saudi-tax.ts` (credit calc), `apps/web/server/routers/saudi-billing.ts` (credit-note creation), `apps/web/lib/pos/refund-engine.ts` (credited-so-far + idempotent replay), `apps/web/app/api/v1/pos/refund/route.ts`, tests.

**Out of scope**: credit-note numbering format and ZATCA submission of notes (plans 005–007); payment ledger schema; POS checkout.

## Git workflow

Branch `fix/credit-notes-and-refunds`; one commit per step.

## Steps

### Step 1: One "credited so far" helper

Add `getCreditedSoFar(db, { practiceId, invoiceId })` in `refund-engine.ts` (or a new `lib/billing/credit-notes.ts`) returning per-line credited quantity and amount and the invoice total credited, counting only credit notes for **this invoice** that are not void and not soft-deleted. Use it in both the refund engine (replacing `:303-314`) and the router cap (`saudi-billing.ts:950-971`).

**Verify**: unit test: invoice with a voided credit note → voided amounts not counted; credit lines of other invoices not counted.

### Step 2: Credit a share of what was charged

In `saudi-tax.ts`, when `quantityCredited` is given, compute the credit as `round(lineChargedNetHalalas × quantityCredited / lineQuantity)` and the VAT as the same share of the line's charged VAT, using integer halalas (follow `refund-engine.ts:394-405`). The "charged" line amount includes the line discount and its share of any invoice-level discount — read how `calculateSaudiInvoiceTotals` stores the per-line allocated discount, and use the stored line totals rather than recomputing from list price.

**Verify**: unit tests: 10% invoice discount, credit 1 of 2 units → credit equals half the charged line; full default credit of a discounted invoice equals the invoice total exactly.

### Step 3: Write credit-note lines from the computed results

In `saudi-billing.ts:1000-1039`, write each stored line from the per-line results returned by the calculation in Step 2 (net, VAT, gross in halalas → SAR strings), never from float multiplication or the note total. Amount-only credits store `quantity` as `0` (check the column allows it; if NOT NULL with a >0 check, STOP). Assert in code that the sum of line gross equals the note header total; throw if not.

**Verify**: `grep -n "Number(cl.quantityCredited) \* Number" apps/web/server/routers/saudi-billing.ts` → no matches; unit test for header = sum(lines).

### Step 4: Idempotent refunds and REST parity

- In `processRefund`, before any insert, look up `saudi_payment_ledger` by `(practice_id, idempotency_key)`. If found and the request matches (same invoice, same amount), return the stored refund (credit note + ledger row) with `isReplay: true`; if it differs, throw a conflict error mapped to HTTP 409 / `CONFLICT`.
- REST route: require an idempotency key (header or body) → 400 if missing; require an authenticated user id → 401 if missing (no nil-UUID fallback); pass `maxUnapprovedRefundHalalas: MAX_UNAPPROVED_REFUND_HALALAS` unless the API key has an explicit approval scope (if no such scope exists, always pass the limit).
- tRPC `pos.ts`: make the idempotency key required for refunds.

**Verify**: unit tests: same key twice → one credit note, second call `isReplay`; REST without key → 400; REST over-limit without approval → 403.

## Done criteria

- [ ] type-check exit 0; baseline no new failures (tests pinning old over-credit figures updated, with the reason in the commit message)
- [ ] `db:saudi-billing:test` exit 0
- [ ] `grep -n "randomUUID()" apps/web/app/api/v1/pos/refund/route.ts` → no idempotency fallback
- [ ] Only in-scope files changed; `plans/README.md` updated

## STOP conditions

- Stored invoice lines do not hold the allocated invoice-level discount, so "charged amount" cannot be read back — report; the calculation design needs a decision.
- A REST client in the repo (docs, e2e) relies on refunds without an idempotency key — list it.

## Maintenance notes

- Known follow-up: a credit note on a fully paid invoice plus a POS refund for the same return can double-credit the client. Fix by letting `processRefund` pay out against an existing `creditNoteId` instead of always issuing a new note (product decision on client credit balances needed).
- POS refund credit notes use a non-sequential number (`refund-engine.ts:495-499`) while the router uses `insertCreditNoteWithNumber`; align when ZATCA notes are submitted (plan 006).

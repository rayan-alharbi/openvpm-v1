# Plan 003: Stop recording simulated Mada card approvals as real payments

> **Executor instructions**: Follow step by step; run each verification; obey
> STOP conditions; update this plan's row in `plans/README.md` when done.
>
> **Drift check (run first)**: `git diff --stat 610af28f..HEAD -- apps/web/lib/pos/mada-provider.ts apps/web/lib/pos/checkout-engine.ts apps/web/server/routers/pos.ts apps/web/app/api/v1/pos`
> On any change, compare the excerpts below with the live code; mismatch = STOP.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none (pairs well with plan 001)
- **Category**: bug / security
- **Planned at**: commit `610af28f`, 2026-12-05

## Why this matters

The only Mada provider in the code is a simulator, and it is wired in as the
production default. Any caller that pays with method `mada_provider` — the POS
tRPC checkout or the REST routes `/api/v1/pos/checkout` and `/api/v1/pos/mada` —
gets an "approved" authorization with a random RRN and approval code, and the
sale is recorded as paid with a `succeeded` card row in `saudi_payment_ledger`.
No money moves. Separately, a caller can send its own `madaProof` object, which is
accepted if it merely has an RRN, an approval code and `responseCode "00"`.

The cashier UI does not use `mada_provider` today (it uses `card_manual`, where
staff key in a payment taken on a separate terminal — that path is legitimate and
must keep working). The risk is API clients and future UI wiring. Until a real
acquirer integration exists, the server must refuse integrated-Mada payments.

## Current state

```ts
// apps/web/lib/pos/mada-provider.ts:212, 263-266, 422-423
export class MockMadaProvider implements MadaTerminalProvider {
…
    const transactionRef = `MADA-TX-${Date.now()}-${randomBytes(4).toString("hex")}`;
    const rrn = `2611${Math.floor(10000000 + Math.random() * 90000000)}`;
    const approvalCode = `${Math.floor(100000 + Math.random() * 900000)}`;
…
// Global default Mada provider instance
export const defaultMadaProvider = new MockMadaProvider();
```

- `MadaTerminalProvider` interface: `mada-provider.ts:170-189` (`authorize`, `reconcile`, `cancel`). Error base class `MadaProviderError` and `MadaUnverifiedPaymentError` (`:77-84`) exist — reuse the pattern.
- Consumers of `defaultMadaProvider`:
  - `apps/web/lib/pos/checkout-engine.ts:352` — `const madaProvider = options.madaProvider ?? defaultMadaProvider;`
  - `apps/web/lib/pos/checkout-engine.ts:378-393` — client-supplied `madaProof` accepted on field presence only.
  - `apps/web/server/routers/pos.ts:849` — reconcile.
  - `apps/web/app/api/v1/pos/mada/route.ts:68,109,118,124` — reconcile / cancel / authorize.
- `apps/web/server/routers/pos.ts:581-592` — the checkout input enum includes `"mada_provider"` and `madaProof: z.any().optional()`.
- Tests that use the mock on purpose live in `apps/web/lib/pos/__tests__/pos-mada-interruption.test.ts` and pass a provider through `options.madaProvider`. They must keep working.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Typecheck | `pnpm --filter @openpims/web type-check` | exit 0 |
| POS unit tests | `pnpm --filter @openpims/web exec vitest run lib/pos server/__tests__/pos-router.test.ts` | all pass (record baseline first) |

## Scope

**In scope**: `apps/web/lib/pos/mada-provider.ts`, `apps/web/lib/pos/checkout-engine.ts` (provider resolution + `madaProof` branch only), `apps/web/server/routers/pos.ts` (the reconcile call and the error mapping), `apps/web/app/api/v1/pos/mada/route.ts`, `.env.example` (document the new variable), new test `apps/web/lib/pos/__tests__/mada-provider-config.test.ts`.

**Out of scope**: a real acquirer integration (separate design work); the `card_manual`, `external_terminal`, `cash`, `bank_transfer` methods; the POS page UI; thermal "direct print" (being handled in the invoice printing work).

## Git workflow

Branch `fix/mada-fails-closed`; commit e.g. `fix(pos): refuse integrated Mada payments until a real terminal is configured`.

## Steps

### Step 1: Add a provider factory that fails closed

In `mada-provider.ts`, keep `MockMadaProvider` exported. Replace `export const defaultMadaProvider = new MockMadaProvider();` with:

- `export class MadaProviderNotConfiguredError extends MadaProviderError` (code `MADA_PROVIDER_NOT_CONFIGURED`, message in English; the bilingual text is added at the router).
- `export function getMadaProvider(env = process.env): MadaTerminalProvider` — returns a `MockMadaProvider` only when `env.POS_MADA_PROVIDER === "mock"` **and** `env.NODE_ENV !== "production"`; otherwise throws `MadaProviderNotConfiguredError`. Cache the mock instance in a module variable so reconcile sees authorizations made earlier in the same process.

Remove the `defaultMadaProvider` export. Fix every import the compiler reports.

**Verify**: `pnpm --filter @openpims/web type-check` → exit 0; `grep -rn "defaultMadaProvider" apps/web --include=*.ts | grep -v __tests__` → no matches.

### Step 2: Use the factory and refuse unverified proofs

- `checkout-engine.ts:352`: resolve the provider lazily — only when a payment has `method === "mada_provider"` — via `options.madaProvider ?? getMadaProvider()`. A sale with no Mada tender must not call the factory.
- In the `payment.madaProof` branch (`:378-393`), do not trust the proof by itself: call `madaProvider.reconcile({ rrn: payment.madaProof.rrn, practiceId: input.practiceId })` and accept only an approved result whose amount equals `payment.amountHalalas`. Otherwise throw `MadaUnverifiedPaymentError`. (Read `MadaReconciliationResponse` at `mada-provider.ts:147` for field names.)
- `pos.ts:849` and the REST route: call `getMadaProvider()`; map `MadaProviderNotConfiguredError` to `TRPCError({ code: "PRECONDITION_FAILED" })` / HTTP 409 with the message: "Integrated Mada terminals are not set up for this clinic. Take the card payment on your terminal and record it as a card payment. — أجهزة مدى المتكاملة غير مفعّلة لهذه العيادة. استخدم جهاز الدفع وسجّل العملية كدفع بالبطاقة."

**Verify**: type-check exit 0; baseline POS tests still pass (tests that need the mock must pass `options.madaProvider: new MockMadaProvider()` — update them only where they relied on the default).

### Step 3: Tests

Create `lib/pos/__tests__/mada-provider-config.test.ts`:
1. `getMadaProvider({})` throws `MadaProviderNotConfiguredError`.
2. `getMadaProvider({ POS_MADA_PROVIDER: "mock", NODE_ENV: "production" })` throws.
3. `getMadaProvider({ POS_MADA_PROVIDER: "mock", NODE_ENV: "test" })` returns a provider.
4. `executePosCheckout` with a cash-only payment and no provider configured succeeds (use the in-memory path the existing `pos-real-world-scenarios.test.ts` uses).
5. `executePosCheckout` with a `madaProof` whose RRN the provider does not know → `MadaUnverifiedPaymentError`.

**Verify**: `pnpm --filter @openpims/web exec vitest run lib/pos/__tests__/mada-provider-config.test.ts` → 5 passed.

### Step 4: Document

Add to `.env.example`, near other POS settings (or at the end with a heading comment): `# POS_MADA_PROVIDER=mock  # development only; integrated Mada is refused in production until a real terminal adapter exists`.

**Verify**: `grep -n POS_MADA_PROVIDER .env.example` → 1 line.

## Done criteria

- [ ] type-check exit 0
- [ ] No non-test reference to `defaultMadaProvider`
- [ ] New test file: 5 passing; existing POS tests: no new failures
- [ ] Only in-scope files changed
- [ ] `plans/README.md` updated

## STOP conditions

- A UI path does send `mada_provider` (re-run `grep -rn "mada_provider" apps/web/app apps/web/components`) — the UI then needs a design decision first.
- `reconcile` cannot look a transaction up by RRN in the interface — report; do not invent a provider API.

## Maintenance notes

- A real adapter implements `MadaTerminalProvider` and is selected in `getMadaProvider` by `POS_MADA_PROVIDER=<name>`. Its authorize must stay outside the DB transaction (comment at `checkout-engine.ts:366`).
- Known follow-up: the compensating `cancel` in `executePosCheckout`'s `catch` also runs on `IdempotencyInProgressError`, which could void the authorization of a concurrent duplicate request that is about to commit. Fix when a real provider lands: only cancel for errors raised after this request's own transaction started.

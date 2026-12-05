# Plan 011: Limit who can issue tax invoices and take payments, and store supervisor PINs safely

> **Executor instructions**: Follow step by step; run each verification; obey
> STOP conditions; update this plan's row in `plans/README.md`.
> Never print secret values (including the PIN salt constant) in your report.
>
> **Drift check (run first)**: `git diff --stat 610af28f..HEAD -- apps/web/server/routers/saudi-billing.ts apps/web/server/routers/lab-orders.ts apps/web/server/routers/pos.ts apps/web/server/routers/settings.ts apps/web/server/routers/admin.ts apps/web/lib/pos/security-guards.ts apps/web/lib/pos/supervisor-approval.ts apps/web/app/api/v1/billing/zatca apps/web/server/routers/zatca.ts`
> Compare excerpts on any change; mismatch = STOP.

## Status

- **Priority**: P2
- **Effort**: M
- **Risk**: MED (role lists are a product decision; PIN re-enrolment)
- **Depends on**: none. Coordinate with plan 006 if both edit `zatca.ts`/the ZATCA REST route (land 006 first).
- **Category**: security
- **Planned at**: commit `610af28f`, 2026-12-05

## Why this matters

1. **Any signed-in role can issue tax invoices and record payments in Saudi billing.** `saudiBilling.issueInvoice` and `saudiBilling.recordPayment` are plain `protectedProcedure` with no role gate (the original clinic billing `recordPayment` requires admin or front desk). The cashier discount and credit-note limits only apply when `role === "cashier"`, so a technician, lab tech or inventory clerk faces no limit at all. `labOrders.bill`/`create`/`attachPdf` are also ungated.
2. **Supervisor PINs are easy to recover from their hashes.** PINs are 4–8 digits, hashed with one HMAC-SHA256 under one hard-coded salt shared by every clinic, and stored in `practices.settings.supervisorPins`. `settings.getPractice` returns the whole practice row (including `settings`) to clinic admins, and the platform admin list returns `settings` too. Anyone who sees a hash can try all 10⁸ PINs offline in seconds and then approve over-limit discounts and refunds as that manager. The online rate limit is keyed per cashier, so N cashier accounts give N× the guesses.
3. **REST ZATCA routes run outside a tenant transaction** (`getEgsUnitsList`, `getInvoiceZatcaStatus`, `processZatcaOutboxJobs`, `reconcileZatcaInvoice` are called without `db`), and ZATCA endpoints return raw internal error messages to clients.

## Current state

```ts
// apps/web/server/routers/saudi-billing.ts:448 and :650
  issueInvoice: protectedProcedure
    .input( …
  recordPayment: protectedProcedure
    .input( …
// saudi-billing.ts:303-306
      const role = (user as any).role;
      if (role === "cashier") { /* discount limit */ }
// saudi-billing.ts:~927 — credit-note limit, also cashier-only
```

```ts
// apps/web/server/routers/billing.ts:3277-3278 — the existing pattern to copy
  recordPayment: protectedProcedure
    .use(requireRole("admin", "front_desk"))
```

- `requireRole` is defined at `apps/web/server/trpc.ts:715`. Roles (`packages/db/schema/users.ts:21-33`): admin, veterinarian, technician, front_desk, viewer, manager, lab_tech, inventory_clerk, cashier, accountant, api_service.
- `POS_APPROVER_ROLES` at `apps/web/lib/pos/supervisor-approval.ts:12`.
- PIN hashing `apps/web/lib/pos/security-guards.ts:43` (salt constant) and `:147-153`:

```ts
export function hashSupervisorPin(pin: string, salt: string = DEFAULT_PIN_SALT): string {
  const normalizedPin = pin.trim();
  return createHmac("sha256", salt).update(normalizedPin, "utf8").digest("hex");
}
```

  Enrolment writes the hash into `practices.settings.supervisorPins[userId]` (`apps/web/server/routers/pos.ts:~221-228`). The POS checkout also creates a one-time ephemeral PIN and hashes it with `hashSupervisorPin` (`pos.ts:~683-690`), which the engine then verifies with `verifySupervisorPin` — any new format must keep that working.
- Exposure: `apps/web/server/routers/settings.ts:634-650` (`getPractice` returns `...practice`), `apps/web/server/routers/admin.ts:~1240` (practice list includes `settings`).
- Online limiter: `apps/web/lib/pos/supervisor-approval.ts:54-58`, key `pos-supervisor-pin:${practiceId}:${actorId}`.
- REST ZATCA: `apps/web/app/api/v1/billing/zatca/route.ts:39-41, 59-62, 102-106, 119-122` call the lib without `db`; only the issue path (`:135`) uses `withTenant`. Error leaks: `apps/web/server/routers/zatca.ts:83,138,163,197` and `route.ts:154` return `err.message`.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Typecheck | `pnpm --filter @openpims/web type-check` | exit 0 |
| Tests | `pnpm --filter @openpims/web exec vitest run lib/pos server/__tests__/saudi-billing-router.test.ts server/__tests__/pos-router.test.ts server/__tests__/settings*.test.ts server/__tests__/lab-orders*.test.ts` | pass (record baseline) |

## Scope

**In scope**: the files in the drift check, a new migration only if you choose a dedicated PIN table (Step 3 option B), tests.

**Out of scope**: the POS discount maths; role definitions; UI except hiding actions a role can no longer perform (only if a test or the typecheck forces it).

## Git workflow

Branch `fix/billing-roles-and-pins`; one commit per step.

## Steps

### Step 1: Role gates (decide the lists first)

Proposed lists — **confirm with the operator before coding**; if no answer, use these and say so in the PR:
- `saudiBilling.issueInvoice`, `saudiBilling.recordPayment`, credit-note creation, `labOrders.bill`: `admin, manager, front_desk, cashier, accountant`.
- `labOrders.create`, `labOrders.attachPdf`: `admin, manager, veterinarian, technician, lab_tech`.

Add `.use(requireRole(...))` to each procedure.

**Verify**: router tests per role: allowed roles succeed; `technician` gets `FORBIDDEN` on `recordPayment`.

### Step 2: Limits apply to every non-approver

Change the discount and credit-note checks from `role === "cashier"` to `!POS_APPROVER_ROLES.has(role)`.

**Verify**: test: a `front_desk` user exceeding the discount limit without approval → `FORBIDDEN`.

### Step 3: Slow, salted PIN hashes kept out of API responses

- New format: `scrypt$<N>$<saltBase64>$<hashBase64>` using Node `crypto.scryptSync` with a random 16-byte salt per PIN (N = 2^15 or the highest value keeping a single verify under ~100 ms on CI; measure and note it). `verifySupervisorPin` accepts both the new format and the legacy hex HMAC; on a successful legacy verify during `verifySupervisorApproval`, re-hash to the new format in the same transaction.
- Keep the ephemeral checkout PIN working (it goes through the same functions).
- Option A (preferred, no migration): keep storage in `settings.supervisorPins`, and strip `supervisorPins` from `settings` in `settings.getPractice` and in the admin practice list. Option B: move to a `pos_supervisor_pins` table (+ RLS policy in `packages/db/rls/enable-rls.sql`) — only if Option A leaves other readers of `settings` exposed (grep `settings` selects in routers).
- Add a second limiter bucket keyed on `pos-supervisor-pin-target:${practiceId}:${supervisorId}` with the same limits.

**Verify**: tests: new hash verifies; legacy hash verifies and is upgraded; `getPractice` response has no `supervisorPins`; 6th wrong attempt against one supervisor from two different cashiers within the window → `TOO_MANY_REQUESTS`.

### Step 4: REST ZATCA in a tenant transaction, no raw errors

Wrap each lib call in `route.ts` with `withTenant(db, auth.ctx.practiceId, (tx) => fn({ …, db: tx }))`. Make `practiceId` required in `getInvoiceZatcaStatus` and `reconcileZatcaInvoice`. In `zatca.ts` and `route.ts`, map known ZATCA error classes to fixed messages; for anything else log server-side (no invoice contents) and return "ZATCA request failed. Reference: <request id>" in both languages.

**Verify**: `grep -n "err.message" apps/web/server/routers/zatca.ts apps/web/app/api/v1/billing/zatca/route.ts` → no client-facing uses; route tests pass.

## Done criteria

- [ ] type-check exit 0; baseline no new failures; new tests pass
- [ ] `grep -n "role === \"cashier\"" apps/web/server/routers/saudi-billing.ts` → no matches
- [ ] Only in-scope files changed; `plans/README.md` updated; role lists recorded in the PR description

## STOP conditions

- Clinics in the seed or e2e flows rely on vets/technicians taking payments (search `e2e/` for those roles on billing screens) — the role lists need a decision.
- Upgrading legacy hashes on verify would write inside a read-only path.

## Maintenance notes

- Any new money-moving procedure needs an explicit `requireRole`. Consider a lint/test that lists every `protectedProcedure` mutation in billing routers without one.
- POS read API accepts `records:read` keys (`apps/web/app/api/v1/pos/auth.ts:19-29`) — review separately.

# Plan 001: Roll back the tenant transaction whenever a tRPC mutation fails

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 610af28f..HEAD -- apps/web/server/trpc.ts apps/web/lib/tenant-db.ts`
> If either file changed since this plan was written, compare the "Current
> state" excerpts against the live code before proceeding; on a mismatch,
> treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: MED
- **Depends on**: none
- **Category**: bug
- **Planned at**: commit `610af28f`, 2026-12-05

## Why this matters

Every authenticated tRPC request runs inside one Postgres transaction opened by
`withTenant`. In tRPC v11, `next()` inside a middleware does **not** throw when
the resolver throws: it returns `{ ok: false, error }`. The middleware returns
that value normally, so `withTenant`'s `db.transaction(...)` callback resolves
and **the transaction commits** whatever the resolver wrote before it failed.

Concrete damage today: a POS sale whose second cart line is out of stock has
already decremented stock for the first line (and written dispense ledger rows)
when `InsufficientStockError` is thrown; that partial write is committed with no
invoice. A refund that fails late (`SHIFT_CLOSED`) has already inserted its credit
note and ledger row. Clinic billing (`deductProductStock`) has the same shape.
The team already knows about this behaviour — it is patched for five specific
paths — but every other mutation is exposed.

## Current state

- `apps/web/server/trpc.ts` — `protectedProcedure` middleware. Lines ~479–583 wrap
  the request in `withTenant`; lines ~556–569 re-throw only for a hard-coded list:

```ts
// apps/web/server/trpc.ts:538-578 (abridged)
        const result = await next({ ctx: { /* … */ db: tx, /* … */ } });

        if (
          (["patientNotes.create", "offline.saveSoapDraft", "offlineField.prepare", "offlineField.sync"].includes(path) ||
            path.startsWith("labReports.")) &&
          !result.ok
        ) {
          // tRPC returns errors as values; force rollback of the note and audit.
          throw result.error;
        }
        if (path === "patients.merge" && !result.ok) {
          // … Rethrowing here keeps the outer tenant transaction fail-closed …
          throw result.error;
        }

        if (type === "mutation" && result.ok) {
          await tx.execute(sql`set constraints all immediate`);
        }

        return result;
      },
      path === "patients.merge" ? { isolationLevel: "serializable" } : undefined,
    ).catch((error: unknown) => {
      if (path === "patients.merge") { /* map PG error */ }
      if (type === "mutation" && /* 23514 soap_notes_appointment_invariant */) {
        throw new TRPCError({ code: "CONFLICT", message: "…" });
      }
      throw error;
    });
```

- `apps/web/lib/tenant-db.ts:24-42` — `withTenant` is a plain `db.transaction(async (tx) => { set_config(...); return fn(tx); })`. A thrown error rolls back; a returned value commits.
- Example victim: `apps/web/lib/pos/checkout-engine.ts` `runAtomicCheckout` uses `options.db` (= the request `tx`; no nested transaction) and throws `InsufficientStockError` from `allocateFEFO` after earlier lines already ran `UPDATE inventory_batches` / `INSERT inventory_movements`. `apps/web/server/routers/pos.ts:795-812` converts it to `TRPCError({ code: "BAD_REQUEST" })`.
- Rate limiting is **not** affected by a rollback: `apps/web/lib/rate-limit.ts:61` writes buckets through `withSystem(db, …)` on the global pool, a separate transaction. Supervisor-PIN attempt counting (`lib/pos/supervisor-approval.ts:54`) therefore survives a rollback. Keep it that way.
- Post-commit effects and the generic audit log only run when `result.ok` (trpc.ts ~606–631), so failed mutations already produce no audit. No change needed there.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `pnpm install --frozen-lockfile` | exit 0 |
| Typecheck | `pnpm --filter @openpims/web type-check` | exit 0 |
| Unit tests (trpc) | `pnpm --filter @openpims/web exec vitest run server/__tests__ -t "rollback"` | new tests pass |
| Full unit suite | `pnpm --filter @openpims/web exec vitest run server/__tests__ lib/pos` | no new failures vs. baseline (record baseline first) |
| Integration (needs local Postgres) | `ROLLBACK_DB_INTEGRATION=1 DATABASE_URL=<root .env value> pnpm --filter @openpims/web exec vitest run server/__tests__/mutation-rollback.integration.test.ts` | pass |

Local Postgres for development is configured in the repo-root `.env` (`DATABASE_URL`). Never print its value.

## Scope

**In scope**
- `apps/web/server/trpc.ts`
- `apps/web/server/__tests__/mutation-rollback.integration.test.ts` (create)
- A unit test file for the middleware, e.g. `apps/web/server/__tests__/trpc-mutation-rollback.test.ts` (create)

**Out of scope**
- `apps/web/lib/tenant-db.ts` — the transaction helper is correct.
- Any router or engine code (`pos.ts`, `checkout-engine.ts`, `billing.ts`, `refund-engine.ts`). They become correct once the middleware rolls back; do not add per-router workarounds.
- Changing query (non-mutation) behaviour.

## Git workflow

- Branch: `fix/roll-back-failed-mutations`
- Commit style (match `git log`): `fix: roll back clinic data when a save fails part-way`
- End commit messages with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` if you are a Claude agent.
- Do not push or open a PR unless the operator told you to.

## Steps

### Step 1: Record the test baseline

Run `pnpm --filter @openpims/web exec vitest run server/__tests__ lib/pos 2>&1 | tail -5` and save the "Test Files / Tests" counts. Some files fail today because they need a database (see plan 002); you only need to make sure you add **no new** failures.

**Verify**: you have the two summary lines written down.

### Step 2: Audit mutations that intentionally commit on failure

Before changing behaviour, find any mutation that writes through `ctx.db` and then deliberately throws, expecting the write to persist (for example a "failed attempt" counter or an audit row of a refusal):

```
grep -rn "ctx.db" apps/web/server/routers --include=*.ts -l | xargs grep -ln "throw new TRPCError"
```

For each hit you are unsure about, look for comments such as "record the failure", "count the attempt", "even if", "still commit". Write the list of any such procedures into your report.

**Verify**: a written list (may be empty). If the list is non-empty, STOP and report it before Step 3 — those procedures need their failure write moved to `withSystem` or a separate transaction first, which is a product decision.

### Step 3: Throw on any failed mutation inside the tenant transaction

In `apps/web/server/trpc.ts`, replace the two path-specific re-throw blocks with one rule: if `type === "mutation" && !result.ok`, `throw result.error;` (inside the `withTenant` callback, before `return result`). Keep the `patients.merge` serializable isolation option and the `.catch` mappers exactly as they are — they must still see the thrown error.

Then make the outer flow return an error result to tRPC rather than letting the raw throw escape differently from before. The `.catch(...)` ends with `throw error;`; a thrown `TRPCError` from a middleware is handled by tRPC exactly like a resolver throw, so client-visible behaviour (code + message) stays the same. Confirm this by test in Step 4 rather than by reasoning.

Keep the comment that explains *why* (tRPC returns errors as values; rethrow so the tenant transaction rolls back).

**Verify**: `pnpm --filter @openpims/web type-check` → exit 0.

### Step 4: Unit test the middleware contract

Create `apps/web/server/__tests__/trpc-mutation-rollback.test.ts`. Look at how existing tests build a caller with a fake session and a mocked `@/lib/tenant-db` (e.g. `grep -l "createCaller" apps/web/server/__tests__/*.test.ts | head`), and mock `withTenant` with a fake that records whether its callback threw. Cases:

1. A mutation whose resolver throws `TRPCError({code:"BAD_REQUEST"})` → the caller rejects with `BAD_REQUEST` and the same message, and the fake `withTenant` saw a throw (i.e. would roll back).
2. A successful mutation → resolves, `withTenant` saw no throw.
3. A query whose resolver throws → behaviour unchanged (still rejects with the same code).

**Verify**: `pnpm --filter @openpims/web exec vitest run server/__tests__/trpc-mutation-rollback.test.ts` → 3 passed.

### Step 5: Prove the POS partial-write bug is gone against real Postgres

Create `apps/web/server/__tests__/mutation-rollback.integration.test.ts`, gated exactly like `server/__tests__/patient-search.integration.test.ts`:

```ts
const describeWithPg =
  process.env.ROLLBACK_DB_INTEGRATION === "1" ? describe : describe.skip;
```

Follow that file's pattern: create a disposable database, run `db:migrate` and `db:rls`, seed with the owner connection, then call the real `posRouter` through `withTenant` using an **`openpims_app`** connection (see how `patient-search.integration.test.ts` builds its app-role client). Seed: one practice, an open POS shift for a cashier user, two products each with one active batch — product A with 10 units, product B with 0 units. Call checkout with lines [A×1, B×1] and a cash payment.

Assert: the call rejects with `BAD_REQUEST`; afterwards product A's batch `stock_quantity` is still 10, `products.stock_quantity` for A unchanged, and there are zero `inventory_movements` and zero `invoices` rows for the practice.

**Verify**: `ROLLBACK_DB_INTEGRATION=1 DATABASE_URL=… pnpm --filter @openpims/web exec vitest run server/__tests__/mutation-rollback.integration.test.ts` → pass. Then `git stash`-free check: temporarily revert only your trpc.ts change (`git diff > /tmp/p.diff; git checkout apps/web/server/trpc.ts`), re-run → the test must FAIL (stock 9). Re-apply (`git apply /tmp/p.diff`).

### Step 6: Re-run the baseline

**Verify**: `pnpm --filter @openpims/web exec vitest run server/__tests__ lib/pos 2>&1 | tail -5` → failure count not higher than Step 1's.

## Test plan

- Unit: `trpc-mutation-rollback.test.ts` (3 cases above).
- Integration: `mutation-rollback.integration.test.ts` (POS partial-stock case). Add it to CI in the Postgres job only if plan 002 has landed; otherwise mention it in your report.

## Done criteria

- [ ] `pnpm --filter @openpims/web type-check` exits 0
- [ ] `grep -n '"patientNotes.create", "offline.saveSoapDraft"' apps/web/server/trpc.ts` shows the list only in the post-commit audit exclusion (≈ line 610), not in a re-throw condition
- [ ] New unit test passes; integration test passes locally and fails without the fix
- [ ] No new failures in the Step 1 baseline
- [ ] Only in-scope files modified (`git status`)
- [ ] `plans/README.md` row updated

## STOP conditions

- Step 2 finds a mutation that relies on committing before throwing.
- Throwing from the middleware changes the error code or message a client receives (Step 4 case 1 fails in a way you cannot fix inside `trpc.ts`).
- Any existing test that asserts "data persisted after an error" starts failing — report it; it documents a behaviour someone relied on.

## Maintenance notes

- Any future "record the failure" write must use `withSystem` (separate transaction), as `rateLimit` already does.
- Reviewers: check that the `.catch` mappers for `patients.merge` and the SOAP invariant still receive the error.
- The per-path special cases removed here were symptoms of this bug; do not re-add path lists.

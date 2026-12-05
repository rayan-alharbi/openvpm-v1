# Plan 002: Make CI green and make it actually run the Saudi money tests against Postgres

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving on.
> If anything in "STOP conditions" occurs, stop and report. When done, update
> this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 610af28f..HEAD -- .github/workflows/ci.yml apps/web/vitest.config.ts apps/web/server/__tests__ apps/web/lib/csv/__tests__ apps/web/lib/reports/__tests__ package.json`
> PR #10 (catalog products) and PR #11 (dependency audit) both touch these
> paths. This plan assumes **both are merged first**. If they are not merged,
> STOP. If they are merged, re-read `ci.yml` before editing.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: LOW
- **Depends on**: PR #10 and PR #11 merged (both edit `ci.yml` / `package.json`)
- **Category**: tests / dx
- **Planned at**: commit `610af28f`, 2026-12-05

## Why this matters

The `build` job in `.github/workflows/ci.yml` has never passed on this fork.
After PR #11 fixed the dependency audit, `pnpm test` still fails with
**18 failed test files / 34 failed tests** (CI run 47445135572, step "Run pnpm test":
`Test Files 18 failed | 618 passed | 29 skipped (665)`). Almost all failures are
Postgres connection errors (`ECONNREFUSED 127.0.0.1:5439` / `:5433`) because
some Saudi suites open a real database with no env gate, and the `build` job has
no database. The same suites — the only real-DB tests for POS lines, refunds,
credit notes, the two payment ledgers and ZATCA device chains — are not run by
**any** job that does have a database. So CI is red for noise, and green would
still mean nothing for the money paths.

## Current state

- `apps/web/vitest.config.ts:13` — `include: ["**/*.test.ts"]`; nothing excludes integration files.
- `.github/workflows/ci.yml` `build` job (≈ lines 80–112) has no `services: postgres`, then runs: verify OSS release → `pnpm audit --prod --audit-level low` → `pnpm audit --dev --audit-level low` → `pnpm type-check` → `pnpm test` → `pnpm build`. An audit failure hides type-check/test/build results.
- Ungated real-DB suites (no `describe.skip`/`skipIf`), with their hard-coded fallbacks:
  - `apps/web/server/__tests__/launch-blockers.integration.test.ts:33,48` — `postgres(process.env.DATABASE_URL!)`
  - `apps/web/server/__tests__/review-concurrency.integration.test.ts:40,87`
  - `apps/web/server/__tests__/saudi-billing-integrity.integration.test.ts:28-32` — falls back to a localhost:5439 admin URL
  - `apps/web/server/__tests__/pos-checkout-sql-params.integration.test.ts:11-19` — same fallback
  - `apps/web/server/__tests__/pos-multi-tenant-isolation.test.ts:28-31` — falls back to 127.0.0.1:5433
  - `apps/web/server/__tests__/catalog-acceptance.test.ts:55` — localhost:5439 fallback
  - `apps/web/server/__tests__/inventory-ledger-acceptance.test.ts`, `saudi-reports-acceptance.test.ts`, `saudi-breeder-field-visit-workflow.test.ts`, `field-visits-group.test.ts`, `herds-acceptance.test.ts`, `livestock-import.test.ts`, `lab-orders-acceptance.test.ts`, `lab-orders-security.test.ts`, `apps/web/lib/csv/__tests__/acceptance.test.ts`, `apps/web/lib/reports/__tests__/inventory-reports.test.ts` — all fail in CI at their first `insert into "practices"` (no DB).
- Two non-DB failures in the same run:
  - `server/__tests__/acceptance-rbac-pdpl.test.ts` tests 4.1–4.5: `NEXTAUTH_SECRET is required to generate or verify attachment tokens` (`lib/attachment-tokens.ts:64`). The test needs to set a test-only secret in `beforeAll` (see how other tests set env, e.g. `grep -rn "NEXTAUTH_SECRET" apps/web/**/__tests__ | head`).
  - `server/__tests__/herds-router.test.ts` "rejects unauthorized requests without API key": expected 401, got 500.
- The correct gating pattern already exists — `apps/web/server/__tests__/patient-search.integration.test.ts:14-15`:

```ts
const describeWithPatientSearchPostgres =
  process.env.PATIENT_SEARCH_DB_INTEGRATION === "1" ? describe : describe.skip;
```

- The Postgres CI job is `rls` ("RLS tenant isolation", `ci.yml` ≈ 140–353). It runs `db:migrate`, `db:rls`, then many `env: X_DB_INTEGRATION: "1"` vitest steps, e.g.:

```yaml
      - name: Execute appointment reminder claim concurrency contract
        env:
          APPOINTMENT_REMINDER_CLAIM_DB_INTEGRATION: "1"
        run: pnpm --filter @openpims/web exec vitest run lib/messaging/__tests__/appointment-reminder-claim.integration.test.ts
```

- `packages/db` contract scripts defined but never run in CI: `db:saudi-billing:test`, `db:pos-shifts:test`, `db:pos-shifts:rls:test`, `db:inventory-concurrency:test`, `db:field-visits:rls:test` (root `package.json:19-24`). Files with no script at all: `packages/db/test-zatca-schema.ts`, `test-saudi-rbac-acceptance.ts`, `test-herds-rls.ts`, `test-herds-schema.ts`.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Unit suite, no DB | `env -u DATABASE_URL pnpm --filter @openpims/web exec vitest run` | 0 failed files |
| One gated suite with DB | `SAUDI_BILLING_DB_INTEGRATION=1 DATABASE_URL=<root .env> pnpm --filter @openpims/web exec vitest run server/__tests__/saudi-billing-integrity.integration.test.ts` | passes or fails on real assertions, not connection |
| DB contract script | `DATABASE_URL=<root .env> pnpm --filter @openpims/db db:saudi-billing:test` | exit 0 |
| Workflow lint | `npx --yes actionlint .github/workflows/ci.yml` (if available) | no errors |

## Scope

**In scope**: `.github/workflows/ci.yml`; the test files listed above (gating lines, env fallbacks, renames to `*.integration.test.ts`); `packages/db/package.json` (add missing scripts); `apps/web/server/__tests__/acceptance-rbac-pdpl.test.ts` and `herds-router.test.ts` (fix the two non-DB failures).

**Out of scope**: production code. If a suite fails on a real assertion once it runs against Postgres, do **not** fix the product code in this plan — mark the step `it.todo`/`describe.skip` with a comment `// Known failure, see plans/README.md` and list it in your report. Dependency versions (PR #11's area).

## Git workflow

Branch `fix/ci-real-db-coverage`. Commit per step, e.g. `test: run the Saudi billing and POS tests against Postgres in CI`.

## Steps

### Step 1: Gate every ungated real-DB suite

For each file in the "Ungated" list, wrap the top-level `describe` with a gate named after the area: `LAUNCH_BLOCKERS_DB_INTEGRATION`, `REVIEW_CONCURRENCY_DB_INTEGRATION`, `SAUDI_BILLING_DB_INTEGRATION`, `POS_DB_INTEGRATION` (both POS files), `CATALOG_DB_INTEGRATION`, `INVENTORY_LEDGER_DB_INTEGRATION`, `SAUDI_REPORTS_DB_INTEGRATION`, `FIELD_VISITS_DB_INTEGRATION` (breeder + group + livestock-import), `HERDS_DB_INTEGRATION`, `LAB_ORDERS_DB_INTEGRATION`, `CSV_IMPORT_DB_INTEGRATION`, `INVENTORY_REPORTS_DB_INTEGRATION`. Remove every hard-coded fallback URL; when gated on, require `DATABASE_URL` and throw a clear error if unset. Rename files that open a DB but lack the suffix to `*.integration.test.ts` with `git mv`.

**Verify**: `env -u DATABASE_URL pnpm --filter @openpims/web exec vitest run 2>&1 | tail -4` → only the two non-DB failures remain (or none).

### Step 2: Fix the two non-DB failures

- `acceptance-rbac-pdpl.test.ts`: set a test-only `process.env.NEXTAUTH_SECRET` (≥ 32 random chars generated in the test, never a real secret) in `beforeAll`, restore in `afterAll`.
- `herds-router.test.ts`: read the REST handler it calls and find why a missing API key yields 500. If the cause is in test setup (missing mock/env), fix the test. If the handler really returns 500 for a missing key, STOP and report — that is a product bug for a separate plan.

**Verify**: `env -u DATABASE_URL pnpm --filter @openpims/web exec vitest run` → 0 failed.

### Step 3: Move the dependency audit into its own job with a sane threshold

Create a job `dependency-audit` with `pnpm audit --prod --audit-level high` (blocking) and `pnpm audit --audit-level moderate || true` (report only). Remove both audit steps from `build`. Rationale: a new low-severity advisory in dev tooling should not hide type-check, test and build results.

**Verify**: YAML parses (`node -e "require('yaml')"` is not available — use `npx --yes yaml-lint .github/workflows/ci.yml` or `actionlint`).

### Step 4: Run the gated Saudi suites against Postgres

In the `rls` job, after `pnpm --filter @openpims/db db:rls`, add one step per area group with the gate env set and `--no-file-parallelism` (fixtures reapply the shared app role; see the comment at `ci.yml` ≈ line 70). Order: launch-blockers, review-concurrency, saudi-billing-integrity, POS (both), catalog, inventory-ledger, saudi-reports, field visits, herds, lab orders, csv, inventory reports.

Run each locally first against the root `.env` database. For any suite that fails on a real assertion: skip it as described in Scope and record it.

**Verify**: locally, each step's command exits 0 (with documented skips).

### Step 5: Run the `packages/db` Saudi contract scripts

Add scripts to `packages/db/package.json` for `test-zatca-schema.ts`, `test-saudi-rbac-acceptance.ts`, `test-herds-rls.ts`, `test-herds-schema.ts` (pattern: `"db:zatca-schema:test": "tsx test-zatca-schema.ts"`). Add steps in the `rls` job next to `db:treatment-plan-concurrency:test` running: `db:saudi-billing:test`, `db:pos-shifts:test`, `db:pos-shifts:rls:test`, `db:inventory-concurrency:test`, `db:field-visits:rls:test`, and the four new ones. Read each script's header first: some expect `OPENPIMS_APP_DATABASE_URL` (see the consent-evidence step for how that env is set).

**Verify**: each script exits 0 locally, or is listed as a known failure.

## Test plan

No new tests; this plan makes existing ones run. Evidence = the CI run on your branch: `build` green, `rls` green with the new steps visible.

## Done criteria

- [ ] `env -u DATABASE_URL pnpm --filter @openpims/web exec vitest run` → 0 failed files
- [ ] `grep -rnE "localhost:5439|127.0.0.1:5433" apps/web --include=*.test.ts` → no matches
- [ ] `grep -c "DB_INTEGRATION" .github/workflows/ci.yml` increased by ≥ 10
- [ ] `ci.yml` has a separate `dependency-audit` job; `build` has no audit step
- [ ] CI on the branch: `build` and `RLS tenant isolation` both succeed
- [ ] Known real failures (if any) listed in `plans/README.md` under "Dependency notes"

## STOP conditions

- PR #10 or #11 not merged.
- More than three suites fail on real assertions — the product needs fixes first; report the list.
- A suite cannot be made to run without the owner (superuser) role and without mocking `withTenant` — note it; plan-level rework (app-role fixtures) is a follow-up.

## Maintenance notes

- New integration tests must use the `X_DB_INTEGRATION === "1" ? describe : describe.skip` gate and be added to the `rls` job in the same PR.
- Follow-up (not in this plan): the Saudi suites mock `@/lib/tenant-db` and connect as the table owner (`saudi-billing-integrity.integration.test.ts:10-15`, `launch-blockers.integration.test.ts:11-14`), so RLS is not exercised on those paths. Converting them to the `openpims_app` role is the next step.

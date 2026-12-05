# Plan 010: Remove guessable database and auth defaults, and check the RLS role on every production start

> **Executor instructions**: Follow step by step; run each verification; obey
> STOP conditions; update this plan's row in `plans/README.md`.
> **Never print or copy any secret or password value** into code comments,
> commits, logs or your report — refer to files, lines and credential types only.
>
> **Drift check (run first)**: `git diff --stat 610af28f..HEAD -- packages/db/apply-rls.ts packages/db/rls/enable-rls.sql apps/web/lib/rls-assertion.ts apps/web/lib/auth-secret.ts .env.local.example docker/docker-compose.yml apps/web/instrumentation.ts`
> Compare excerpts on any change; mismatch = STOP.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW–MED (deployments relying on defaults fail loudly instead)
- **Depends on**: none
- **Category**: security
- **Planned at**: commit `610af28f`, 2026-12-05

## Why this matters

Tenant isolation rests on the app connecting as the least-privilege role with
Row-Level Security on. Several defaults weaken that:

1. `pnpm db:rls` creates the `openpims_admin` role as **SUPERUSER** with a password equal to a public, guessable default when `OPENPIMS_ADMIN_DB_PASSWORD` is unset. A superuser bypasses RLS and can read every clinic, including ZATCA key material. (The app role in the same script already fails closed when its password is missing.)
2. The startup check that refuses a superuser/BYPASSRLS/table-owner role only runs when hosted billing is enabled. Self-hosted and on-prem Saudi deployments (the compose stack does not set `HOSTED_BILLING_ENABLED`) never check it, so pointing `DATABASE_URL` at the owner role silently turns RLS off.
3. `enable-rls.sql` grants `openpims_anon` SELECT on **all** tables plus default privileges; `apply-rls.ts` gives it LOGIN when `OPENPIMS_ANON_DB_PASSWORD` is set. Nothing in the app uses this role, and a test doc describes it as rejected.
4. `.env.local.example` ships a placeholder `NEXTAUTH_SECRET` that is not in the weak-secret denylist (`apps/web/lib/auth-secret.ts:16-24`), so a deployment that copies the template accepts it and session tokens can be forged by anyone with the repo. (`.env.example`'s placeholder is already denylisted.)
5. `docker/docker-compose.yml` uses `${VAR:-default}` fallbacks for the Postgres, app-DB and object-storage secrets, so a stack started without overrides runs with published credentials (ports are bound to 127.0.0.1, which limits but does not remove the risk).

## Current state

- `packages/db/apply-rls.ts:28-41`: if the admin role is missing, it is created `LOGIN SUPERUSER CREATEROLE CREATEDB` with `adminPw ?? <public default>`. Lines 45-62 show the fail-closed pattern for `openpims_app` (missing password → `console.error` + `process.exit(1)`). Lines 64-80 create `openpims_anon` (LOGIN only if a password is set).
- `packages/db/rls/enable-rls.sql:29-41`: the `openpims_anon` grant block (`GRANT SELECT ON ALL TABLES …`, default privileges).
- `apps/web/lib/rls-assertion.ts:14-21`:

```ts
export function shouldAssertHostedRlsRole(): boolean {
  if (!billingEnforced()) return false;
  if (envFlagEnabled("SKIP_RLS_BOOT_ASSERTION")) return false;
  return (process.env.NODE_ENV === "production" || envFlagEnabled("ENFORCE_RLS_BOOT_ASSERTION"));
}
```

  `hostedRlsRoleViolations` (`:23-29`) already lists superuser / BYPASSRLS / owns tenant tables. Find where `shouldAssertHostedRlsRole` is called (`grep -rn shouldAssertHostedRlsRole apps/web --include=*.ts`) — likely `apps/web/instrumentation.ts`.
- `apps/web/lib/auth-secret.ts:16-24` — `KNOWN_PUBLIC_AUTH_SECRETS` set.
- `.env.local.example:45` — `NEXTAUTH_SECRET=` with a non-empty placeholder; header (`:4-5`) tells operators to copy the file.
- `docker/docker-compose.yml` — `:-` defaults on the Postgres password (≈ lines 12, 84), app DB password (≈ 85, 100), MinIO root password (≈ 34, 52) and app S3 secret (≈ 55, 111). `CRON_SECRET` already defaults to empty (fails closed) — keep that.
- Note (not changed here): `apps/web/lib/tenant-db.ts:70-78` `withSystem` sets the session GUC `app.rls_bypass`, and `app_rls_bypass()` in `enable-rls.sql:64-68` trusts it. Any SQL running as `openpims_app` can therefore switch RLS off for its own transaction; RLS protects against missing `practiceId` filters, not against SQL execution. See Maintenance notes.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Typecheck | `pnpm --filter @openpims/web type-check` | exit 0 |
| RLS apply on a disposable local DB | `DATABASE_URL=<local test DB URL> OPENPIMS_APP_DB_PASSWORD=<test value> pnpm --filter @openpims/db db:rls` | Step-dependent (see steps) |
| RLS tests | `DATABASE_URL=<local> pnpm --filter @openpims/db db:rls:test` | exit 0 |
| Unit tests | `pnpm --filter @openpims/web exec vitest run lib/__tests__ -t "rls\|auth secret"` | pass |
| Compose config | `docker compose -f docker/docker-compose.yml config >/dev/null` (with required vars exported) | exit 0 |

Use a disposable database for `db:rls` runs (e.g. `createdb openpims_plan010` on the local server); never run against shared or production data.

## Scope

**In scope**: `packages/db/apply-rls.ts`, `packages/db/rls/enable-rls.sql` (anon block only), `apps/web/lib/rls-assertion.ts` (+ its caller if the condition lives there), `apps/web/lib/auth-secret.ts`, `.env.local.example`, `.env.example` (document new variables), `docker/docker-compose.yml`, `.github/workflows/*.yml` only if a job now needs `OPENPIMS_ADMIN_DB_PASSWORD` set, tests.

**Out of scope**: replacing the `app.rls_bypass` mechanism (design work — see notes); application role grants; migrations.

## Git workflow

Branch `fix/db-role-and-secret-defaults`; commits e.g. `fix(security): require an admin database password instead of a default`.

## Steps

### Step 1: Admin role fails closed and is not a superuser by default

In `apply-rls.ts`, when the admin role does not exist and `OPENPIMS_ADMIN_DB_PASSWORD` is unset, print an error like the app-role branch and `process.exit(1)`. Create the role with `LOGIN CREATEROLE CREATEDB` (no `SUPERUSER`) unless `OPENPIMS_ADMIN_DB_SUPERUSER=true` is set explicitly. Check whether anything later in `apply-rls.ts` or in migrations requires superuser (search for `ALTER SYSTEM`, `CREATE EXTENSION`, `SECURITY DEFINER` owned by admin); if so, STOP and report.

Update CI workflows that run `db:rls` to set `OPENPIMS_ADMIN_DB_PASSWORD` (a throwaway CI value like the existing `OPENPIMS_APP_DB_PASSWORD: openpims_app` pattern) if they would otherwise fail.

**Verify**: on a fresh disposable DB, `db:rls` without the variable → exit 1 with the message; with it → exit 0 and `select rolsuper from pg_roles where rolname='openpims_admin'` → `f`.

### Step 2: Remove the anon read-everything grant

Replace the `openpims_anon` grant block in `enable-rls.sql` with `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM openpims_anon;` and revoke the default privileges, guarded by the same `IF EXISTS`. In `apply-rls.ts`, always create/keep `openpims_anon` as `NOLOGIN` (ignore `OPENPIMS_ANON_DB_PASSWORD`, log a deprecation line). First `grep -rn "openpims_anon" apps packages docs e2e` — if any runtime code connects as anon, STOP.

**Verify**: after `db:rls`, `select count(*) from information_schema.role_table_grants where grantee='openpims_anon'` → 0; `db:rls:test` exit 0.

### Step 3: RLS role check on every production start

Rename `shouldAssertHostedRlsRole` → `shouldAssertRlsRole` (update callers) and drop the `billingEnforced()` condition. It returns true when `NODE_ENV === "production"` or `ENFORCE_RLS_BOOT_ASSERTION` is set, false when `SKIP_RLS_BOOT_ASSERTION` is set — and in that case log one clear warning line at startup ("RLS role check skipped: tenant isolation relies on application filters only"). Document both flags in `.env.example`.

**Verify**: unit tests: production + no flags → true; production + skip → false and warning logged; development → false.

### Step 4: Template secrets

Empty the `NEXTAUTH_SECRET` value in `.env.local.example` (leave a comment: generate with `openssl rand -base64 32`). Also add the old placeholder value to `KNOWN_PUBLIC_AUTH_SECRETS` by reading it from git history at execution time (`git show 610af28f:.env.local.example`) — do **not** paste it in your report.

**Verify**: existing auth-secret tests pass; a new test asserts the old placeholder is rejected in production.

### Step 5: Compose requires secrets

Change each secret fallback in `docker/docker-compose.yml` from `${VAR:-value}` to `${VAR:?Set VAR in docker/.env — see docs/deployment}`. Keep non-secret defaults (ports, names). Update `docs/deployment` (find the compose doc with `grep -rln docker-compose docs/deployment`) to list the required variables.

**Verify**: `docker compose -f docker/docker-compose.yml config` without the variables → fails naming the variable; with them → exit 0.

## Done criteria

- [ ] type-check exit 0; unit tests pass; `db:rls:test` exit 0
- [ ] `grep -n "SUPERUSER" packages/db/apply-rls.ts` → only inside the explicit opt-in branch
- [ ] `grep -n "GRANT SELECT ON ALL TABLES IN SCHEMA public TO openpims_anon" packages/db/rls/enable-rls.sql` → no match
- [ ] `grep -c ":-" docker/docker-compose.yml` reduced by the number of secret fallbacks changed
- [ ] Release note line drafted in your report: deployments created with the old defaults must rotate the admin DB password, NEXTAUTH_SECRET and compose secrets
- [ ] `plans/README.md` updated

## STOP conditions

- Migrations or RLS setup need superuser.
- Runtime code uses `openpims_anon`.
- The production platform for this repo (Docker/Vercel config) starts the app on the owner role on purpose — then Step 3 needs a product decision; report.

## Maintenance notes

- Follow-up design (not in this plan): replace the `app.rls_bypass` GUC with a separate system connection pool using a dedicated role (`BYPASSRLS`, no login from the web tier) or `SECURITY DEFINER` functions, so the tenant role cannot lift its own isolation.
- Strip dormant MFA secret columns (`mfaSecretEncrypted`, `mfaRecoveryCodeHashes`, `mfaPendingSecretEncrypted`, `packages/db/schema/users.ts:82-86`) from backups in `apps/web/lib/backup/export.ts:468-473` before MFA ships.

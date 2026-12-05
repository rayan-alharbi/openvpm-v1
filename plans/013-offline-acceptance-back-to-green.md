# Plan 013: Find out why "Offline browser recovery" fails, and bring it back to green

> **Executor instructions**: This is an **investigate-then-fix** plan. Do not
> change product behaviour to satisfy a test without the decision described
> in Step 3. Update this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 610af28f..HEAD -- e2e/offline-field.spec.ts playwright.offline.config.ts .github/workflows/offline-acceptance.yml apps/web/components/layout apps/web/lib/navigation.ts`

## Status

- **Priority**: P2
- **Effort**: S–M
- **Risk**: MED (one failure may be a real billing regression)
- **Depends on**: none
- **Category**: tests
- **Planned at**: commit `610af28f`, 2026-12-05

## Why this matters

The `Offline acceptance` workflow failed on both open PRs (runs 47442922631 and
47445135405). It is **not flaky**: the same six tests in `e2e/offline-field.spec.ts`
fail identically in all three browser projects (chromium, webkit-ipad,
chromium-phone), while every `offline-workspace.spec.ts` test passes. The spec
was last edited before the Saudi navigation changes, so most failures look like
stale expectations — but one (a disabled "Update visit invoice" button) and a
server-side `audit_log` insert error may be real bugs. While this job is red it
does not protect offline clinical recovery.

## Current state

Failures (from `gh run view 47445135405 --repo rayan-alharbi/openvpm-v1 --log-failed`):

| Spec line | Test | Assertion that failed |
|---|---|---|
| 246 | sidebar field entry respects billing region while an existing receipt remains recoverable | Tools dialog link "Open Field Visits": expected count 0, got 1 |
| 474 | guided field preparation preserves appointment identity… | heading "Prepare a trusted device" not found |
| 656 | sidebar tools persist per account… | "Full navigation" links: expected 2 lines differ, received 9 |
| 819 | sidebar upgrades preserve preview pins… | "Core navigation" links: expected 6, received 7 (`offline-field.spec.ts:844-846`) |
| 926 | sidebar clinic-day checkout preserves readable charges… | button "Update visit invoice" expected enabled, was disabled (`:980`) |
| 1018 | sidebar preserves familiar navigation for every clinic staff role | "Full navigation" per-role list differs |

Also in the web-server log: `TRPCError: The field visit could not be posted. Your device copy is unchanged.` and `Error: Failed query: insert into "audit_log" …`.

- Config: `playwright.offline.config.ts:19` `testMatch: ["offline-workspace.spec.ts", "offline-field.spec.ts"]`, `:26` `retries: 0`.
- Workflow: `.github/workflows/offline-acceptance.yml` (Postgres service, `playwright test --config=playwright.offline.config.ts`).
- Navigation is built in `apps/web/components/layout/sidebar.tsx` and `apps/web/lib/navigation.ts` (check git log: Saudi commits `e3ee4ecd`, `41d8e187` changed them).

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Install browsers | `pnpm exec playwright install chromium` | exit 0 |
| Run one test | `pnpm exec playwright test --config=playwright.offline.config.ts --project=chromium -g "Core navigation\|sidebar upgrades"` | reproduces |
| Whole suite | `pnpm exec playwright test --config=playwright.offline.config.ts` | Step 4: all pass |

Read `offline-acceptance.yml` for the env vars the run needs and export the same locally (use a disposable local database, not shared data).

## Scope

**In scope**: `e2e/offline-field.spec.ts`; product files only for a bug confirmed in Step 2 and agreed in Step 3.

**Out of scope**: `offline-workspace.spec.ts`, Playwright config retries (do not add retries to hide failures).

## Steps

### Step 1: Reproduce locally
Run the suite for chromium only. Save the HTML report.

**Verify**: the same six failures reproduce.

### Step 2: Classify each failure
For each of the six, decide with evidence:
- **Stale expectation** — the app intentionally shows different navigation now. Evidence: the nav item comes from a deliberate Saudi change (`git log -p -- apps/web/lib/navigation.ts`), e.g. POS or catalog entries, or Field Visits being available in the SA billing region.
- **Real bug** — e.g. the "Update visit invoice" button stays disabled after saved charges render; "Prepare a trusted device" heading missing because the guided flow broke; `audit_log` insert failing (capture the full SQL error and constraint name from the server log).

**Verify**: a table (test → classification → evidence) in your report. **Commit nothing yet. Report the table and STOP** for the operator's decision if any row is "real bug".

### Step 3: Apply decisions
- Stale expectations: update the expected lists/counts to the intended navigation, per role, and add a comment naming the product change.
- Real bugs: fix in product code only with operator approval, each with its own commit and a test.

### Step 4: Green run
**Verify**: full offline suite passes locally on chromium; CI run on your branch shows `Offline browser recovery` succeeded.

## Done criteria

- [ ] Classification table in the PR description
- [ ] `Offline acceptance` workflow green on the branch
- [ ] No retries added; only in-scope or approved files changed
- [ ] `plans/README.md` updated

## STOP conditions

- After Step 2 (always, if any real bug is found).
- The failure does not reproduce locally — compare env vars with the workflow and report.

## Maintenance notes

Navigation changes must update `e2e/offline-field.spec.ts` in the same PR; consider deriving expected lists from `lib/navigation.ts` role config instead of hard-coding them.

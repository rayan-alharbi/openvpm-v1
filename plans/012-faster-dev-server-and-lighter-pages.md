# Plan 012: Cut local page compile times and keep PDF code out of the billing and POS pages

> **Executor instructions**: Follow step by step; measure before and after;
> obey STOP conditions; update this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 610af28f..HEAD -- apps/web/package.json apps/web/next.config.js apps/web/tailwind.config.ts apps/web/components/pos/receipt-preview-dialog.tsx apps/web/components/billing/saudi-invoice-view.tsx`
> `saudi-invoice-view.tsx` is being changed by the invoice PDF/printing work.
> If that work has not merged, skip Step 3's second bullet and say so.

## Status

- **Priority**: P2
- **Effort**: S
- **Risk**: LOW (dev-only for Steps 1–2)
- **Depends on**: none (Step 3b after the invoice-PDF work merges)
- **Category**: perf / dx
- **Planned at**: commit `610af28f`, 2026-12-05

## Why this matters

Each dashboard page takes 10–20 s to compile the first time in `next dev`
(the repo itself says "5-20s" in `apps/web/next.config.js:57`). The dev server
uses webpack: `apps/web/package.json:6` is `node scripts/build-offline.mjs && next dev`
with no `--turbopack`, and the config has no webpack customisation that would
block Turbopack. 51 of 78 pages are client components, several 4–6k lines.
Separately, the billing and POS pages pull jsPDF and qrcode into their initial
bundle through static imports, although PDF generation only runs on click.

## Current state

- `apps/web/package.json:6` `"dev": "node scripts/build-offline.mjs && next dev"`; `"next": "^15.5.29"` (`:58`).
- `apps/web/next.config.js:14-37` — only `output`, `poweredByHeader`, `transpilePackages`, `headers()`; dev phase adds `onDemandEntries` (`:57-63`). No `webpack()` hook, no `.babelrc`.
- `apps/web/components/pos/receipt-preview-dialog.tsx:28` — `import { generateZatcaTlv } from "@/lib/pdf";` (`lib/pdf.ts` is a ~1,900-line module whose first import is `jspdf`). The same function is exported by the light module `@/lib/billing/zatca-qr` (already used at `saudi-invoice-view.tsx:57-60`).
- `apps/web/components/billing/saudi-invoice-view.tsx:49-56` statically imports `generateSaudiInvoicePdf`/`generateSaudiCreditNotePdf` from `@/lib/pdf/saudi-invoice-pdf` (imports `jspdf` and `qrcode`); used at `:578` and ≈ `:648` inside click handlers. `app/(dashboard)/billing/page.tsx:1195` already uses the right pattern: `await import("@/lib/pdf")`.
- `apps/web/tailwind.config.ts:6-11` — content globs include `./lib/**/*.{ts,tsx}` etc. with no test exclusions; ~520 of ~1,290 scanned files are tests. The same config is used by `scripts/build-offline.mjs:28-35` on every `pnpm dev`.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Dev server | `pnpm --filter @openpims/web dev` (needs root `.env`) | starts on :3000 |
| Typecheck | `pnpm --filter @openpims/web type-check` | exit 0 |
| Build | `pnpm --filter @openpims/web build` | exit 0 |
| Offline/e2e smoke (optional) | `pnpm test:e2e --config playwright.offline.config.ts` | as before |

Timing method: stop the dev server, delete `apps/web/.next`, start it, then time the first load of `/billing`, `/pos`, `/settings`, `/patients` (browser devtools "Load" or `curl -s -o /dev/null -w "%{time_total}" http://localhost:3000/<route>` with a logged-in cookie). Record three numbers per route.

## Scope

**In scope**: `apps/web/package.json` (scripts), `apps/web/tailwind.config.ts`, `apps/web/components/pos/receipt-preview-dialog.tsx`, `apps/web/components/billing/saudi-invoice-view.tsx` (imports only), `CONTRIBUTING.md` or README dev section (one line).

**Out of scope**: production `next build` bundler; splitting big pages (follow-up below); `lib/pdf*` contents (owned by the invoice-PDF work).

## Git workflow

Branch `perf/dev-compile`; commits e.g. `perf(dev): compile pages with Turbopack in local development`.

## Steps

### Step 1: Measure the baseline
Record cold first-load times for the four routes (method above).

**Verify**: a 4×3 table in your notes.

### Step 2: Turbopack for dev
Add `"dev:webpack": "node scripts/build-offline.mjs && next dev"` and change `"dev"` to `node scripts/build-offline.mjs && next dev --turbopack`. Start it, click through: dashboard, schedule, patients, billing (open an invoice, download its PDF), POS (open receipt preview), settings, offline page. Check the terminal and browser console for errors. Check fonts and RTL styling look the same in Arabic.

**Verify**: all routes load with no new console errors; re-measure → record times. If any route fails only under Turbopack, STOP and report the error text.

### Step 3: Lazy-load PDF code
- `receipt-preview-dialog.tsx`: change the import to `import { generateZatcaTlv } from "@/lib/billing/zatca-qr";` (check the signature matches).
- `saudi-invoice-view.tsx` (only if the invoice-PDF work has merged): keep `type` imports static; inside the handlers, `const { generateSaudiInvoicePdf } = await import("@/lib/pdf/saudi-invoice-pdf");` (same for the credit-note function). `formatSaudiDateTime` — if used during render, move it to a light module or keep its import static only if `saudi-invoice-pdf` can't be avoided; prefer moving.

**Verify**: type-check exit 0; `pnpm --filter @openpims/web build` exit 0 and the build output's First Load JS for `/pos` and `/billing` is lower than before (note both numbers); PDF download and receipt preview still work.

### Step 4: Tailwind content excludes tests
Add `"!./**/__tests__/**"` and `"!./**/*.test.{ts,tsx}"` to `content`. Rebuild and spot-check a few screens for missing styles.

**Verify**: `pnpm --filter @openpims/web build` exit 0; screens look unchanged.

### Step 5: Document
One line in the dev section of `CONTRIBUTING.md`: `pnpm dev` uses Turbopack; `pnpm --filter @openpims/web dev:webpack` is the fallback.

## Done criteria

- [ ] Before/after timing table in the PR description
- [ ] type-check and build exit 0
- [ ] `grep -n 'from "@/lib/pdf"' apps/web/components/pos/receipt-preview-dialog.tsx` → no match
- [ ] Only in-scope files changed; `plans/README.md` updated

## STOP conditions

- Turbopack errors on a route and the fix needs config or code changes outside scope.
- First-load times do not improve by at least 30% on the four routes — report numbers; the bottleneck is elsewhere (see notes).

## Maintenance notes

Next steps if more speed is needed (each its own plan): lazy-load vendor SDKs inside tRPC procedures (`ai`, `stripe`, `resend` are imported at module load by `server/routers/_app.ts` → 49 routers, ~60k lines, compiled on the first `/api/trpc` hit); load the onboarding/tour/welcome overlays with `next/dynamic` only when active (`app/(dashboard)/layout.tsx:9-11,62-64`); split `settings/page.tsx` (6,456 lines) into dynamically loaded tabs.

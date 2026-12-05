# Plan 014: Price, tax and stock-tracking at the POS come from the clinic's catalog, not the browser

> **Executor instructions**: Follow step by step; run each verification; obey
> STOP conditions; update this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: this plan requires **PR #10 (catalog products
> stockable) merged**. Then run `git diff --stat 610af28f..HEAD -- apps/web/server/routers/pos.ts apps/web/lib/pos/checkout-engine.ts apps/web/server/routers/catalog.ts packages/db/schema/catalog.ts packages/db/drizzle`
> and read how PR #10 links `catalog_items` to `products` before Step 1.

## Status

- **Priority**: P2 (security-relevant: under-pricing and VAT misstatement)
- **Effort**: M
- **Risk**: MED (legitimate price overrides need a supervised path)
- **Depends on**: PR #10 merged; plans 001 and 004
- **Category**: security / bug (money)
- **Planned at**: commit `610af28f`, 2026-12-05

## Why this matters

POS checkout trusts each line's `unitPriceHalalas`, `taxCategory`, `isTaxInclusive`
and `inventoryTracked` as sent by the browser or an API client. Any operator or
API key with POS write access can sell an item at any price (0 is accepted),
which also sidesteps the discount limit and supervisor PIN (the limit is
computed from the client's own price); can mark a 15% item `zero_rated`
(a VAT and ZATCA misstatement); or can take a tracked product without
reducing stock by sending `inventoryTracked: false`.

## Current state

- Input schema `apps/web/server/routers/pos.ts:555-579`: `unitPriceHalalas: z.number().int().min(0).optional()`, `taxCategory` enum, `isTaxInclusive`, `inventoryTracked`, `productId: z.string().max(128)`.
- `pos.ts:626-657` — discount-limit check uses `item.unitPriceHalalas` from input.
- `pos.ts:701-741` — `sanitizedItems`: a UUID `productId` is passed through with **no** lookup; non-UUID ids are matched by SKU against `products`; `isTracked = item.inventoryTracked !== false`.
- UI `apps/web/app/(dashboard)/pos/page.tsx:888-898` sends `productId: item.catalogItemId || item.id`, the price, tax category, and `inventoryTracked` from the cart.
- Catalog columns (`packages/db/schema/catalog.ts:49-100`): `item_type`, `sale_price`, `taxable`, `tax_category`, `is_tax_inclusive`, `inventory_tracked`, `status`, `sku`, `barcode`. PR #10 adds the link from catalog items to `products` (read its migration `0127_*`).
- `apps/web/lib/pos/checkout-engine.ts:579-604` prices and taxes lines from the input; `:651-652` skips stock when `inventoryTracked === false`.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Typecheck | `pnpm --filter @openpims/web type-check` | exit 0 |
| POS tests | `pnpm --filter @openpims/web exec vitest run lib/pos server/__tests__/pos-router.test.ts` | pass (record baseline) |
| Catalog→POS real-DB test (from PR #10) | `CATALOG_POS_STOCK_DB_INTEGRATION=1 DATABASE_URL=<root .env> pnpm --filter @openpims/web exec vitest run server/__tests__/catalog-product-pos-stock.integration.test.ts` | pass |

## Scope

**In scope**: `apps/web/server/routers/pos.ts` (input handling + lookup), `apps/web/app/api/v1/pos/checkout/route.ts` (same lookup), `apps/web/app/(dashboard)/pos/page.tsx` (stop sending trusted fields; keep sending price only as "expected price" for change detection), tests.

**Out of scope**: `checkout-engine.ts` pricing maths (it receives server-resolved lines); catalog router; schema.

## Steps

### Step 1: Resolve every line on the server
Before the discount check, load all referenced catalog items in one query: `catalog_items` where `practice_id = ctx.practiceId AND id IN (…)` and `status = 'active'` (and, for SKU/barcode lines, by `sku`/`barcode`). Reject unknown or inactive items (`BAD_REQUEST`, bilingual message). Build each line from the row: price = `sale_price` → halalas, `taxCategory`, `isTaxInclusive`, `inventoryTracked` (and the linked product id from PR #10 for stock). Ignore the same fields from input.

**Verify**: test: input price 0 for a 100 SAR item → line priced 100 SAR; input `zero_rated` for a standard item → standard; input `inventoryTracked:false` for a tracked product → stock decremented.

### Step 2: Price overrides go through the discount rules
If the client sends an `expectedUnitPriceHalalas` lower than the catalog price, treat the difference as a line discount so it is counted by the existing discount-limit check (which then requires a supervisor PIN above the limit). Never accept a price *above* the catalog price silently — reject with a message to refresh the catalog.

**Verify**: test: under-price beyond the cashier limit without approval → `FORBIDDEN`; with a verified supervisor → accepted and recorded as a discount.

### Step 3: UI and REST
Update `pos/page.tsx` to send `expectedUnitPriceHalalas` instead of `unitPriceHalalas`, and drop `taxCategory`/`isTaxInclusive`/`inventoryTracked`. Apply the same server resolution in the REST checkout route (share one helper, e.g. `resolvePosLines(db, practiceId, items)` in `apps/web/lib/pos/`).

**Verify**: type-check; POS page checkout works in the browser on the demo clinic (cash sale of one product and one service).

## Done criteria

- [ ] type-check exit 0; POS baseline no new failures; new tests pass; PR #10's real-DB test passes
- [ ] `grep -n "unitPriceHalalas: z.number" apps/web/server/routers/pos.ts` → removed or renamed to expected price
- [ ] Only in-scope files changed; `plans/README.md` updated

## STOP conditions

- PR #10 not merged, or it links catalog items to products differently than a single nullable product id.
- Clinics need open-price items (e.g. "misc charge") — then add an explicit `allow_open_price` catalog flag first; report instead of guessing.

## Maintenance notes

- Same rule must hold for any future channel (offline POS replay, field-visit billing): resolve price and tax on the server.
- Field-visit item picker still uses a hard-coded mock catalog (`apps/web/components/field-visits/items-table.tsx:23,87,247` → `MOCK_CATALOG_ITEMS`); wire it to the same catalog query (separate plan).

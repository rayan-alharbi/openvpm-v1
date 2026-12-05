-- A product added through the catalog is sold at the point of sale by its
-- catalog id, but stock is received as inventory batches, which belong to an
-- inventory product. Catalog products now keep an inventory product with the
-- same id. Give catalog products created before that one, so a clinic can
-- receive stock for them. Stock starts at zero: only received batches can be
-- sold. Rows that already share an id are left as they are. Safe to run more
-- than once.
INSERT INTO "products" (
	"id", "practice_id", "location_id", "name", "sku", "category", "unit_price",
	"taxable", "cost_price", "inventory_tracked", "stock_quantity", "reorder_point"
)
SELECT ci."id", ci."practice_id",
	(SELECT l."id" FROM "locations" l WHERE l."id" = ci."location_id" AND l."practice_id" = ci."practice_id"),
	ci."name", ci."sku", ci."category", ci."sale_price",
	ci."taxable", ci."cost_price", ci."inventory_tracked", 0,
	CASE WHEN ci."inventory_tracked" THEN ci."reorder_point" END
FROM "catalog_items" ci
WHERE ci."item_type" = 'product'
	AND ci."deleted_at" IS NULL
ON CONFLICT ("id") DO NOTHING;

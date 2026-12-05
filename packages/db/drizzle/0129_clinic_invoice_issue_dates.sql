-- Clinic billing (dashboard invoices, visit check-out, wellness plans, field
-- visits) finalised invoices without setting issue_date, so the Saudi VAT and
-- daily-close report, which selects invoices by issue date, left them out.
-- Date each finalised invoice from its first payment, else its last update,
-- else its creation. Invoices that already have an issue date are untouched.
--
-- issue_date is part of an issued invoice's protected snapshot; the ledger
-- maintenance flag lets this one-time backfill through the guard trigger and
-- is switched off again before the next migration runs.
SELECT set_config('app.ledger_maintenance', 'on', true);--> statement-breakpoint
UPDATE "invoices" i SET "issue_date" = COALESCE(
	(SELECT min(p."created_at") FROM "payments" p WHERE p."invoice_id" = i."id"),
	i."updated_at",
	i."created_at"
)
WHERE i."issue_date" IS NULL
	AND i."status"::text <> 'draft'
	AND i."is_estimate" = false;--> statement-breakpoint
SELECT set_config('app.ledger_maintenance', 'off', true);

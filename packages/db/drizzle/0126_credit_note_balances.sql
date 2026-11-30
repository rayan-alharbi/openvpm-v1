-- Standalone Saudi credit notes now reduce the invoice balance through
-- invoice_adjustments. Record the ones issued before that. Credit notes issued
-- with a POS refund are skipped: money was returned, so what is owed is
-- unchanged. Safe to run more than once.
INSERT INTO "invoice_adjustments" ("invoice_id", "type", "amount", "reason", "created_by", "operation_key", "balance_after")
SELECT cn."original_invoice_id", 'credit', cn."total", 'Credit note ' || cn."credit_note_number", cn."created_by",
	'saudi-credit-note:' || cn."id"::text,
	greatest(
		i."total" - coalesce(i."paid_amount", 0) - coalesce((
			SELECT sum(a."amount") FROM "invoice_adjustments" a
			WHERE a."invoice_id" = i."id" AND a."deleted_at" IS NULL
		), 0) - sum(cn."total") OVER (PARTITION BY cn."original_invoice_id" ORDER BY cn."created_at", cn."id"),
		0
	)
FROM "saudi_credit_notes" cn
JOIN "invoices" i ON i."id" = cn."original_invoice_id"
WHERE cn."status" = 'issued'
	AND cn."deleted_at" IS NULL
	AND NOT EXISTS (
		SELECT 1 FROM "saudi_payment_ledger" l
		WHERE l."credit_note_id" = cn."id" AND l."is_refund"
	)
ON CONFLICT ("operation_key") DO NOTHING;--> statement-breakpoint
-- Invoices whose remainder was credited have nothing left to collect. Without
-- this they would stay open forever, since every payment is now refused.
-- Compared as text: 0123 adds two of these values to the enum, and PostgreSQL
-- refuses a new enum value in the transaction that added it.
UPDATE "invoices" i SET "status" = 'paid', "updated_at" = now()
WHERE i."status"::text IN ('sent', 'overdue', 'issued', 'partially_paid')
	AND i."deleted_at" IS NULL
	AND EXISTS (
		SELECT 1 FROM "invoice_adjustments" a
		WHERE a."invoice_id" = i."id" AND a."operation_key" LIKE 'saudi-credit-note:%'
	)
	AND i."total" <= coalesce(i."paid_amount", 0) + (
		SELECT coalesce(sum(a."amount"), 0) FROM "invoice_adjustments" a
		WHERE a."invoice_id" = i."id" AND a."deleted_at" IS NULL
	);

ALTER TABLE "zatca_outbox" ADD COLUMN "zatca_invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "zatca_outbox" ADD COLUMN "locked_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "zatca_outbox" ADD COLUMN "locked_by" uuid;--> statement-breakpoint
ALTER TABLE "zatca_outbox" ADD CONSTRAINT "zatca_outbox_zatca_invoice_id_zatca_invoices_id_fk" FOREIGN KEY ("zatca_invoice_id") REFERENCES "public"."zatca_invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "zatca_outbox_claim_idx" ON "zatca_outbox" USING btree ("status","next_retry_at","locked_until");--> statement-breakpoint
CREATE INDEX "zatca_outbox_zatca_invoice_idx" ON "zatca_outbox" USING btree ("zatca_invoice_id");--> statement-breakpoint
-- Link jobs enqueued before this column existed to their own document. The
-- payload carries the document UUID, which is unique in zatca_invoices; the
-- invoice id is not, since credit and debit notes share it. Compared as text
-- so a malformed UUID leaves the row null instead of failing the migration.
UPDATE "zatca_outbox" o SET "zatca_invoice_id" = zi."id"
FROM "zatca_invoices" zi
WHERE o."zatca_invoice_id" IS NULL
	AND zi."practice_id" = o."practice_id"
	AND zi."uuid"::text = (o."payload"::jsonb ->> 'uuid');

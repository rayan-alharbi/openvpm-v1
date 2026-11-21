CREATE TYPE "public"."zatca_doc_type" AS ENUM('standard', 'simplified', 'credit_note', 'debit_note');--> statement-breakpoint
CREATE TYPE "public"."zatca_egs_status" AS ENUM('onboarding', 'active', 'revoked', 'renewed');--> statement-breakpoint
CREATE TYPE "public"."zatca_environment" AS ENUM('local', 'simulation', 'production');--> statement-breakpoint
CREATE TYPE "public"."zatca_invoice_status" AS ENUM('pending_clearance', 'cleared', 'reported', 'rejected', 'warning');--> statement-breakpoint
CREATE TYPE "public"."zatca_outbox_status" AS ENUM('pending', 'processing', 'succeeded', 'failed', 'dead_letter');--> statement-breakpoint
CREATE TYPE "public"."pos_drawer_entry_type" AS ENUM('opening_float', 'cash_sale', 'cash_refund', 'pay_in', 'payout', 'drop', 'difference_adjustment');--> statement-breakpoint
CREATE TYPE "public"."pos_payment_method" AS ENUM('cash', 'card_manual', 'bank_transfer', 'external_terminal', 'mada_provider');--> statement-breakpoint
CREATE TYPE "public"."pos_shift_review_status" AS ENUM('pending', 'approved', 'flagged');--> statement-breakpoint
CREATE TYPE "public"."pos_shift_status" AS ENUM('open', 'closed');--> statement-breakpoint
CREATE TYPE "public"."pos_sync_status" AS ENUM('pending', 'synced', 'failed');--> statement-breakpoint
CREATE TABLE "zatca_egs_counters" (
	"egs_unit_id" uuid PRIMARY KEY NOT NULL,
	"current_icv" integer DEFAULT 0 NOT NULL,
	"last_invoice_hash" varchar(128) DEFAULT 'NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjAzZTk4Yzg4NTc5NjVmMg==' NOT NULL,
	"last_invoice_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "zatca_egs_units" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"branch_id" uuid,
	"unit_identifier" varchar(64) NOT NULL,
	"solution_name" varchar(128) NOT NULL,
	"model" varchar(128) NOT NULL,
	"serial_number" varchar(128) NOT NULL,
	"vat_number" varchar(15) NOT NULL,
	"branch_name" varchar(255),
	"branch_city" varchar(128),
	"location" text,
	"private_key_encrypted" text NOT NULL,
	"public_key" text NOT NULL,
	"csr" text,
	"compliance_csid" text,
	"compliance_secret" text,
	"production_csid" text,
	"production_secret" text,
	"certificate_serial" varchar(128),
	"status" "zatca_egs_status" DEFAULT 'onboarding' NOT NULL,
	"wave_number" integer DEFAULT 1 NOT NULL,
	"phase2_applicable" boolean DEFAULT true NOT NULL,
	"phase2_enforced_at" timestamp with time zone,
	"environment" "zatca_environment" DEFAULT 'simulation' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "zatca_invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"invoice_id" uuid NOT NULL,
	"practice_id" uuid NOT NULL,
	"egs_unit_id" uuid NOT NULL,
	"document_type" "zatca_doc_type" NOT NULL,
	"subtype" varchar(16) NOT NULL,
	"uuid" uuid NOT NULL,
	"icv" integer NOT NULL,
	"previous_invoice_hash" varchar(128) NOT NULL,
	"invoice_hash" varchar(128) NOT NULL,
	"signed_xml" text NOT NULL,
	"original_xml" text NOT NULL,
	"qr_code" text NOT NULL,
	"zatca_status" "zatca_invoice_status" DEFAULT 'pending_clearance' NOT NULL,
	"zatca_response" text,
	"clearance_timestamp" timestamp with time zone,
	"reporting_deadline" timestamp with time zone,
	"reporting_timestamp" timestamp with time zone,
	"failure_reason" text
);
--> statement-breakpoint
CREATE TABLE "zatca_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"egs_unit_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"document_type" varchar(32) NOT NULL,
	"payload" text NOT NULL,
	"status" "zatca_outbox_status" DEFAULT 'pending' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"next_retry_at" timestamp with time zone,
	"last_error" text
);
--> statement-breakpoint
CREATE TABLE "pos_cash_drawer_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"register_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"entry_type" "pos_drawer_entry_type" NOT NULL,
	"amount_halalas" integer NOT NULL,
	"balance_after_halalas" integer NOT NULL,
	"currency" varchar(3) DEFAULT 'SAR' NOT NULL,
	"reference_type" varchar(64),
	"reference_id" uuid,
	"notes" text,
	"performed_by" uuid,
	"performed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb
);
--> statement-breakpoint
CREATE TABLE "pos_offline_sync_queue" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"register_id" uuid NOT NULL,
	"shift_id" uuid,
	"idempotency_key" varchar(160) NOT NULL,
	"entity_type" varchar(64) DEFAULT 'checkout' NOT NULL,
	"payload" jsonb NOT NULL,
	"sync_status" "pos_sync_status" DEFAULT 'pending' NOT NULL,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"client_timestamp" timestamp with time zone,
	"synced_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb
);
--> statement-breakpoint
CREATE TABLE "pos_registers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"branch_id" uuid,
	"name" varchar(255) NOT NULL,
	"code" varchar(64) NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb
);
--> statement-breakpoint
CREATE TABLE "pos_shift_summaries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"payment_method" "pos_payment_method" NOT NULL,
	"gross_sales_halalas" integer DEFAULT 0 NOT NULL,
	"returns_halalas" integer DEFAULT 0 NOT NULL,
	"net_totals_halalas" integer DEFAULT 0 NOT NULL,
	"transaction_count" integer DEFAULT 0 NOT NULL,
	"return_count" integer DEFAULT 0 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb
);
--> statement-breakpoint
CREATE TABLE "pos_shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"register_id" uuid NOT NULL,
	"cashier_id" uuid NOT NULL,
	"supervisor_id" uuid,
	"status" "pos_shift_status" DEFAULT 'open' NOT NULL,
	"opening_float_halalas" integer DEFAULT 0 NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"expected_cash_halalas" integer DEFAULT 0 NOT NULL,
	"actual_cash_halalas" integer,
	"cash_difference_halalas" integer,
	"difference_reason" text,
	"supervisor_notes" text,
	"review_status" "pos_shift_review_status" DEFAULT 'pending' NOT NULL,
	"reviewed_at" timestamp with time zone,
	"total_sales_halalas" integer DEFAULT 0 NOT NULL,
	"total_returns_halalas" integer DEFAULT 0 NOT NULL,
	"total_net_halalas" integer DEFAULT 0 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb,
	CONSTRAINT "pos_shifts_opening_float_check" CHECK ("pos_shifts"."opening_float_halalas" >= 0)
);
--> statement-breakpoint
CREATE INDEX "zatca_egs_counters_last_invoice_idx" ON "zatca_egs_counters" USING btree ("last_invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "zatca_egs_units_practice_unit_uq" ON "zatca_egs_units" USING btree ("practice_id","unit_identifier");--> statement-breakpoint
CREATE INDEX "zatca_egs_units_practice_idx" ON "zatca_egs_units" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE INDEX "zatca_egs_units_status_idx" ON "zatca_egs_units" USING btree ("practice_id","status");--> statement-breakpoint
CREATE INDEX "zatca_egs_units_branch_idx" ON "zatca_egs_units" USING btree ("practice_id","branch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "zatca_invoices_uuid_uq" ON "zatca_invoices" USING btree ("uuid");--> statement-breakpoint
CREATE UNIQUE INDEX "zatca_invoices_egs_icv_uq" ON "zatca_invoices" USING btree ("egs_unit_id","icv");--> statement-breakpoint
CREATE INDEX "zatca_invoices_practice_invoice_idx" ON "zatca_invoices" USING btree ("practice_id","invoice_id");--> statement-breakpoint
CREATE INDEX "zatca_invoices_invoice_idx" ON "zatca_invoices" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "zatca_invoices_practice_status_idx" ON "zatca_invoices" USING btree ("practice_id","zatca_status");--> statement-breakpoint
CREATE INDEX "zatca_invoices_egs_status_idx" ON "zatca_invoices" USING btree ("egs_unit_id","zatca_status");--> statement-breakpoint
CREATE INDEX "zatca_invoices_deadline_idx" ON "zatca_invoices" USING btree ("reporting_deadline","zatca_status");--> statement-breakpoint
CREATE INDEX "zatca_outbox_queue_idx" ON "zatca_outbox" USING btree ("status","next_retry_at");--> statement-breakpoint
CREATE INDEX "zatca_outbox_practice_invoice_idx" ON "zatca_outbox" USING btree ("practice_id","invoice_id");--> statement-breakpoint
CREATE INDEX "zatca_outbox_egs_status_idx" ON "zatca_outbox" USING btree ("egs_unit_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_cash_drawer_logs_practice_id_uq" ON "pos_cash_drawer_logs" USING btree ("practice_id","id");--> statement-breakpoint
CREATE INDEX "pos_cash_drawer_logs_shift_idx" ON "pos_cash_drawer_logs" USING btree ("shift_id","performed_at");--> statement-breakpoint
CREATE INDEX "pos_cash_drawer_logs_register_idx" ON "pos_cash_drawer_logs" USING btree ("practice_id","register_id");--> statement-breakpoint
CREATE INDEX "pos_cash_drawer_logs_practice_idx" ON "pos_cash_drawer_logs" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_offline_sync_queue_practice_id_uq" ON "pos_offline_sync_queue" USING btree ("practice_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_offline_sync_queue_idempotency_key_uq" ON "pos_offline_sync_queue" USING btree ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_offline_sync_queue_tenant_idempotency_key_uq" ON "pos_offline_sync_queue" USING btree ("practice_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "pos_offline_sync_queue_status_idx" ON "pos_offline_sync_queue" USING btree ("practice_id","sync_status","created_at");--> statement-breakpoint
CREATE INDEX "pos_offline_sync_queue_register_idx" ON "pos_offline_sync_queue" USING btree ("practice_id","register_id");--> statement-breakpoint
CREATE INDEX "pos_offline_sync_queue_shift_idx" ON "pos_offline_sync_queue" USING btree ("practice_id","shift_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_registers_practice_id_uq" ON "pos_registers" USING btree ("practice_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_registers_practice_code_uq" ON "pos_registers" USING btree ("practice_id","code");--> statement-breakpoint
CREATE INDEX "pos_registers_practice_idx" ON "pos_registers" USING btree ("practice_id","deleted_at","is_active");--> statement-breakpoint
CREATE INDEX "pos_registers_branch_idx" ON "pos_registers" USING btree ("practice_id","branch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_shift_summaries_practice_id_uq" ON "pos_shift_summaries" USING btree ("practice_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_shift_summaries_shift_method_uq" ON "pos_shift_summaries" USING btree ("practice_id","shift_id","payment_method");--> statement-breakpoint
CREATE INDEX "pos_shift_summaries_shift_idx" ON "pos_shift_summaries" USING btree ("shift_id");--> statement-breakpoint
CREATE INDEX "pos_shift_summaries_practice_idx" ON "pos_shift_summaries" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_shifts_practice_id_uq" ON "pos_shifts" USING btree ("practice_id","id");--> statement-breakpoint
CREATE INDEX "pos_shifts_practice_idx" ON "pos_shifts" USING btree ("practice_id","deleted_at","status");--> statement-breakpoint
CREATE INDEX "pos_shifts_register_idx" ON "pos_shifts" USING btree ("practice_id","register_id","status");--> statement-breakpoint
CREATE INDEX "pos_shifts_cashier_idx" ON "pos_shifts" USING btree ("practice_id","cashier_id");--> statement-breakpoint
CREATE INDEX "pos_shifts_opened_at_idx" ON "pos_shifts" USING btree ("practice_id","opened_at");--> statement-breakpoint
ALTER TABLE "zatca_egs_counters" ADD CONSTRAINT "zatca_egs_counters_egs_unit_id_zatca_egs_units_id_fk" FOREIGN KEY ("egs_unit_id") REFERENCES "public"."zatca_egs_units"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zatca_egs_counters" ADD CONSTRAINT "zatca_egs_counters_last_invoice_id_invoices_id_fk" FOREIGN KEY ("last_invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zatca_egs_units" ADD CONSTRAINT "zatca_egs_units_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zatca_egs_units" ADD CONSTRAINT "zatca_egs_units_branch_id_locations_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zatca_invoices" ADD CONSTRAINT "zatca_invoices_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zatca_invoices" ADD CONSTRAINT "zatca_invoices_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zatca_invoices" ADD CONSTRAINT "zatca_invoices_egs_unit_id_zatca_egs_units_id_fk" FOREIGN KEY ("egs_unit_id") REFERENCES "public"."zatca_egs_units"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zatca_outbox" ADD CONSTRAINT "zatca_outbox_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zatca_outbox" ADD CONSTRAINT "zatca_outbox_egs_unit_id_zatca_egs_units_id_fk" FOREIGN KEY ("egs_unit_id") REFERENCES "public"."zatca_egs_units"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zatca_outbox" ADD CONSTRAINT "zatca_outbox_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_cash_drawer_logs" ADD CONSTRAINT "pos_cash_drawer_logs_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_cash_drawer_logs" ADD CONSTRAINT "pos_cash_drawer_logs_register_id_pos_registers_id_fk" FOREIGN KEY ("register_id") REFERENCES "public"."pos_registers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_cash_drawer_logs" ADD CONSTRAINT "pos_cash_drawer_logs_shift_id_pos_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."pos_shifts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_cash_drawer_logs" ADD CONSTRAINT "pos_cash_drawer_logs_performed_by_users_id_fk" FOREIGN KEY ("performed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_cash_drawer_logs" ADD CONSTRAINT "pos_cash_drawer_logs_shift_tenant_fk" FOREIGN KEY ("practice_id","shift_id") REFERENCES "public"."pos_shifts"("practice_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_cash_drawer_logs" ADD CONSTRAINT "pos_cash_drawer_logs_register_tenant_fk" FOREIGN KEY ("practice_id","register_id") REFERENCES "public"."pos_registers"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_offline_sync_queue" ADD CONSTRAINT "pos_offline_sync_queue_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_offline_sync_queue" ADD CONSTRAINT "pos_offline_sync_queue_register_id_pos_registers_id_fk" FOREIGN KEY ("register_id") REFERENCES "public"."pos_registers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_offline_sync_queue" ADD CONSTRAINT "pos_offline_sync_queue_shift_id_pos_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."pos_shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_offline_sync_queue" ADD CONSTRAINT "pos_offline_sync_queue_register_tenant_fk" FOREIGN KEY ("practice_id","register_id") REFERENCES "public"."pos_registers"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_offline_sync_queue" ADD CONSTRAINT "pos_offline_sync_queue_shift_tenant_fk" FOREIGN KEY ("practice_id","shift_id") REFERENCES "public"."pos_shifts"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_registers" ADD CONSTRAINT "pos_registers_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_registers" ADD CONSTRAINT "pos_registers_branch_id_locations_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shift_summaries" ADD CONSTRAINT "pos_shift_summaries_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shift_summaries" ADD CONSTRAINT "pos_shift_summaries_shift_id_pos_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."pos_shifts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shift_summaries" ADD CONSTRAINT "pos_shift_summaries_shift_tenant_fk" FOREIGN KEY ("practice_id","shift_id") REFERENCES "public"."pos_shifts"("practice_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_register_id_pos_registers_id_fk" FOREIGN KEY ("register_id") REFERENCES "public"."pos_registers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_cashier_id_users_id_fk" FOREIGN KEY ("cashier_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_supervisor_id_users_id_fk" FOREIGN KEY ("supervisor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_register_tenant_fk" FOREIGN KEY ("practice_id","register_id") REFERENCES "public"."pos_registers"("practice_id","id") ON DELETE no action ON UPDATE no action;
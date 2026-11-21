ALTER TYPE "public"."invoice_status" ADD VALUE IF NOT EXISTS 'issued';--> statement-breakpoint
ALTER TYPE "public"."invoice_status" ADD VALUE IF NOT EXISTS 'partially_paid';--> statement-breakpoint
ALTER TYPE "public"."invoice_status" ADD VALUE IF NOT EXISTS 'credited';--> statement-breakpoint
CREATE TYPE "public"."credit_note_reason" AS ENUM('return', 'discount', 'error_correction', 'cancellation');--> statement-breakpoint
CREATE TYPE "public"."credit_note_status" AS ENUM('draft', 'issued', 'void');--> statement-breakpoint
CREATE TYPE "public"."saudi_payment_method" AS ENUM('cash', 'credit_card', 'debit_card', 'bank_transfer', 'electronic_provider');--> statement-breakpoint
CREATE TYPE "public"."saudi_payment_status" AS ENUM('succeeded', 'refunded');--> statement-breakpoint
CREATE TYPE "public"."saudi_tax_category" AS ENUM('standard_15', 'zero_rated', 'exempt', 'out_of_scope');--> statement-breakpoint
CREATE TYPE "public"."saudi_invoice_status" AS ENUM('draft', 'issued', 'partially_paid', 'paid', 'overdue', 'void', 'credited');--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "invoice_number" varchar(64);--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "issue_date" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "tax_category" varchar(32) DEFAULT 'standard_15' NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "exchange_rate" numeric(10, 6) DEFAULT '1.000000' NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "currency" varchar(3) DEFAULT 'SAR' NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "tax_in_currency" numeric(10, 2) DEFAULT '0.00' NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "total_in_currency" numeric(10, 2) DEFAULT '0.00' NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "is_tax_inclusive" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "billing_type" varchar(32) DEFAULT 'clinic_customer' NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "locked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "invoice_items" ADD COLUMN "tax_category" varchar(32) DEFAULT 'standard_15';--> statement-breakpoint
ALTER TABLE "invoice_items" ADD COLUMN "discount" numeric(10, 2) DEFAULT '0.00';--> statement-breakpoint
ALTER TABLE "invoice_items" ADD COLUMN "is_tax_inclusive" boolean DEFAULT false;--> statement-breakpoint
ALTER TABLE "invoice_items" ADD COLUMN "tax_rate" numeric(5, 4) DEFAULT '0.1500';--> statement-breakpoint
ALTER TABLE "invoice_items" ADD COLUMN "tax_amount" numeric(10, 2) DEFAULT '0.00';--> statement-breakpoint
ALTER TABLE "invoice_items" ADD COLUMN "gross_amount" numeric(10, 2) DEFAULT '0.00';--> statement-breakpoint
CREATE TABLE "saudi_credit_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"original_invoice_id" uuid NOT NULL,
	"credit_note_number" varchar(64) NOT NULL,
	"reason_code" "credit_note_reason" NOT NULL,
	"reason_text" text,
	"status" "credit_note_status" DEFAULT 'issued' NOT NULL,
	"issue_date" timestamp with time zone DEFAULT now() NOT NULL,
	"currency" varchar(3) DEFAULT 'SAR' NOT NULL,
	"subtotal" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"tax" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"total" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"subtotal_halalas" integer DEFAULT 0 NOT NULL,
	"tax_halalas" integer DEFAULT 0 NOT NULL,
	"total_halalas" integer DEFAULT 0 NOT NULL,
	"is_tax_inclusive" boolean DEFAULT false NOT NULL,
	"tax_category" varchar(32) DEFAULT 'standard_15' NOT NULL,
	"created_by" uuid,
	"locked_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "saudi_credit_notes_practice_id_uq" UNIQUE ("practice_id", "id"),
	CONSTRAINT "saudi_credit_notes_subtotal_check" CHECK ("saudi_credit_notes"."subtotal" >= 0),
	CONSTRAINT "saudi_credit_notes_tax_check" CHECK ("saudi_credit_notes"."tax" >= 0),
	CONSTRAINT "saudi_credit_notes_total_check" CHECK ("saudi_credit_notes"."total" >= 0)
);--> statement-breakpoint
CREATE TABLE "saudi_credit_note_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"credit_note_id" uuid NOT NULL,
	"original_invoice_item_id" uuid,
	"description" varchar(500) NOT NULL,
	"quantity" numeric(13, 3) DEFAULT 1 NOT NULL,
	"unit_price" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"discount" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"subtotal" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"tax_rate" numeric(5, 4) DEFAULT '0.1500' NOT NULL,
	"tax" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"total" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"subtotal_halalas" integer DEFAULT 0 NOT NULL,
	"tax_halalas" integer DEFAULT 0 NOT NULL,
	"total_halalas" integer DEFAULT 0 NOT NULL,
	"tax_category" varchar(32) DEFAULT 'standard_15' NOT NULL,
	"is_tax_inclusive" boolean DEFAULT false NOT NULL,
	"item_type" varchar(32) DEFAULT 'service',
	"item_id" uuid,
	CONSTRAINT "saudi_credit_note_lines_practice_id_uq" UNIQUE ("practice_id", "id"),
	CONSTRAINT "saudi_credit_note_lines_quantity_check" CHECK ("saudi_credit_note_lines"."quantity" >= 0),
	CONSTRAINT "saudi_credit_note_lines_unit_price_check" CHECK ("saudi_credit_note_lines"."unit_price" >= 0),
	CONSTRAINT "saudi_credit_note_lines_subtotal_check" CHECK ("saudi_credit_note_lines"."subtotal" >= 0),
	CONSTRAINT "saudi_credit_note_lines_tax_check" CHECK ("saudi_credit_note_lines"."tax" >= 0),
	CONSTRAINT "saudi_credit_note_lines_total_check" CHECK ("saudi_credit_note_lines"."total" >= 0)
);--> statement-breakpoint
CREATE TABLE "saudi_payment_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"credit_note_id" uuid,
	"idempotency_key" varchar(160) NOT NULL,
	"amount_halalas" integer NOT NULL,
	"amount" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"currency" varchar(3) DEFAULT 'SAR' NOT NULL,
	"method" "saudi_payment_method" NOT NULL,
	"status" "saudi_payment_status" DEFAULT 'succeeded' NOT NULL,
	"transaction_ref" varchar(160),
	"received_by" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"notes" text,
	"is_refund" boolean DEFAULT false NOT NULL,
	"refund_reason" text,
	"refunded_payment_id" uuid,
	CONSTRAINT "saudi_payment_ledger_practice_id_uq" UNIQUE ("practice_id", "id"),
	CONSTRAINT "saudi_payment_ledger_amount_check" CHECK ("saudi_payment_ledger"."amount_halalas" <> 0)
);--> statement-breakpoint
ALTER TABLE "saudi_credit_notes" ADD CONSTRAINT "saudi_credit_notes_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saudi_credit_notes" ADD CONSTRAINT "saudi_credit_notes_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saudi_credit_notes" ADD CONSTRAINT "saudi_credit_notes_original_invoice_id_invoices_id_fk" FOREIGN KEY ("original_invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saudi_credit_notes" ADD CONSTRAINT "saudi_credit_notes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saudi_credit_notes" ADD CONSTRAINT "saudi_credit_notes_client_tenant_fk" FOREIGN KEY ("practice_id","client_id") REFERENCES "public"."clients"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saudi_credit_notes" ADD CONSTRAINT "saudi_credit_notes_invoice_tenant_fk" FOREIGN KEY ("practice_id","original_invoice_id") REFERENCES "public"."invoices"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saudi_credit_note_lines" ADD CONSTRAINT "saudi_credit_note_lines_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saudi_credit_note_lines" ADD CONSTRAINT "saudi_credit_note_lines_credit_note_id_saudi_credit_notes_id_fk" FOREIGN KEY ("credit_note_id") REFERENCES "public"."saudi_credit_notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saudi_credit_note_lines" ADD CONSTRAINT "saudi_credit_note_lines_original_invoice_item_id_invoice_items_id_fk" FOREIGN KEY ("original_invoice_item_id") REFERENCES "public"."invoice_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saudi_credit_note_lines" ADD CONSTRAINT "saudi_credit_note_lines_credit_note_tenant_fk" FOREIGN KEY ("practice_id","credit_note_id") REFERENCES "public"."saudi_credit_notes"("practice_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saudi_payment_ledger" ADD CONSTRAINT "saudi_payment_ledger_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saudi_payment_ledger" ADD CONSTRAINT "saudi_payment_ledger_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saudi_payment_ledger" ADD CONSTRAINT "saudi_payment_ledger_credit_note_id_saudi_credit_notes_id_fk" FOREIGN KEY ("credit_note_id") REFERENCES "public"."saudi_credit_notes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saudi_payment_ledger" ADD CONSTRAINT "saudi_payment_ledger_received_by_users_id_fk" FOREIGN KEY ("received_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saudi_payment_ledger" ADD CONSTRAINT "saudi_payment_ledger_invoice_tenant_fk" FOREIGN KEY ("practice_id","invoice_id") REFERENCES "public"."invoices"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_invoice_number_uq" ON "invoices" USING btree ("practice_id","invoice_number") WHERE "invoices"."invoice_number" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "saudi_credit_notes_credit_note_number_uq" ON "saudi_credit_notes" USING btree ("practice_id","credit_note_number");--> statement-breakpoint
CREATE INDEX "saudi_credit_notes_practice_idx" ON "saudi_credit_notes" USING btree ("practice_id","deleted_at","created_at");--> statement-breakpoint
CREATE INDEX "saudi_credit_notes_invoice_idx" ON "saudi_credit_notes" USING btree ("practice_id","original_invoice_id");--> statement-breakpoint
CREATE INDEX "saudi_credit_notes_client_idx" ON "saudi_credit_notes" USING btree ("practice_id","client_id");--> statement-breakpoint
CREATE INDEX "saudi_credit_notes_status_idx" ON "saudi_credit_notes" USING btree ("practice_id","status");--> statement-breakpoint
CREATE INDEX "saudi_credit_note_lines_credit_note_idx" ON "saudi_credit_note_lines" USING btree ("credit_note_id","deleted_at");--> statement-breakpoint
CREATE INDEX "saudi_credit_note_lines_practice_idx" ON "saudi_credit_note_lines" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE INDEX "saudi_credit_note_lines_original_invoice_item_idx" ON "saudi_credit_note_lines" USING btree ("original_invoice_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "saudi_payment_ledger_idempotency_key_uq" ON "saudi_payment_ledger" USING btree ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "saudi_payment_ledger_tenant_idempotency_key_uq" ON "saudi_payment_ledger" USING btree ("practice_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "saudi_payment_ledger_invoice_idx" ON "saudi_payment_ledger" USING btree ("invoice_id","status");--> statement-breakpoint
CREATE INDEX "saudi_payment_ledger_practice_invoice_idx" ON "saudi_payment_ledger" USING btree ("practice_id","invoice_id");--> statement-breakpoint
CREATE INDEX "saudi_payment_ledger_practice_received_idx" ON "saudi_payment_ledger" USING btree ("practice_id","deleted_at","received_at");--> statement-breakpoint
CREATE INDEX "saudi_payment_ledger_practice_method_idx" ON "saudi_payment_ledger" USING btree ("practice_id","method");--> statement-breakpoint
CREATE INDEX "saudi_payment_ledger_transaction_ref_idx" ON "saudi_payment_ledger" USING btree ("transaction_ref");--> statement-breakpoint
CREATE OR REPLACE FUNCTION prevent_issued_invoice_line_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
	target_invoice_id uuid;
	inv_status public.invoice_status;
	inv_locked timestamp with time zone;
BEGIN
	IF coalesce(current_setting('app.ledger_maintenance', true), '') = 'on' THEN
		IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
		RETURN NEW;
	END IF;

	IF TG_OP = 'DELETE' THEN
		target_invoice_id := OLD.invoice_id;
	ELSE
		target_invoice_id := NEW.invoice_id;
	END IF;

	SELECT status, locked_at INTO inv_status, inv_locked
	FROM public.invoices WHERE id = target_invoice_id;

	IF inv_status IN ('issued', 'partially_paid', 'paid', 'credited') OR inv_locked IS NOT NULL THEN
		RAISE EXCEPTION USING
			ERRCODE = '55000',
			MESSAGE = 'Cannot add, modify, or delete line items of an issued or locked invoice.';
	END IF;

	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	ELSE
		RETURN NEW;
	END IF;
END;
$$;--> statement-breakpoint
CREATE TRIGGER invoice_items_prevent_issued_mutation
BEFORE INSERT OR UPDATE OR DELETE ON "invoice_items"
FOR EACH ROW EXECUTE FUNCTION prevent_issued_invoice_line_mutation();--> statement-breakpoint
CREATE OR REPLACE FUNCTION prevent_issued_invoice_tampering()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
	IF coalesce(current_setting('app.ledger_maintenance', true), '') = 'on' THEN
		RETURN NEW;
	END IF;

	IF (OLD.status IN ('issued', 'partially_paid', 'paid', 'credited') OR OLD.locked_at IS NOT NULL) THEN
		IF (NEW.subtotal IS DISTINCT FROM OLD.subtotal OR
		    NEW.tax IS DISTINCT FROM OLD.tax OR
		    NEW.total IS DISTINCT FROM OLD.total OR
		    NEW.currency IS DISTINCT FROM OLD.currency OR
		    NEW.exchange_rate IS DISTINCT FROM OLD.exchange_rate OR
		    NEW.issue_date IS DISTINCT FROM OLD.issue_date OR
		    NEW.client_id IS DISTINCT FROM OLD.client_id OR
		    NEW.practice_id IS DISTINCT FROM OLD.practice_id OR
		    NEW.is_tax_inclusive IS DISTINCT FROM OLD.is_tax_inclusive OR
		    NEW.tax_category IS DISTINCT FROM OLD.tax_category) THEN
			RAISE EXCEPTION USING
				ERRCODE = '55000',
				MESSAGE = 'Cannot modify financial snapshot or identity of an issued invoice.';
		END IF;
	END IF;
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER invoices_prevent_issued_tampering
BEFORE UPDATE ON "invoices"
FOR EACH ROW EXECUTE FUNCTION prevent_issued_invoice_tampering();--> statement-breakpoint
CREATE OR REPLACE FUNCTION prevent_payment_ledger_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
	IF coalesce(current_setting('app.ledger_maintenance', true), '') = 'on' THEN
		IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
		RETURN NEW;
	END IF;

	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION USING
			ERRCODE = '55000',
			MESSAGE = 'Payment ledger entries are immutable and cannot be deleted.';
	END IF;

	IF TG_OP = 'UPDATE' THEN
		IF (NEW.amount_halalas IS DISTINCT FROM OLD.amount_halalas OR
		    NEW.amount IS DISTINCT FROM OLD.amount OR
		    NEW.invoice_id IS DISTINCT FROM OLD.invoice_id OR
		    NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key OR
		    NEW.method IS DISTINCT FROM OLD.method OR
		    NEW.practice_id IS DISTINCT FROM OLD.practice_id OR
		    NEW.currency IS DISTINCT FROM OLD.currency OR
		    NEW.received_at IS DISTINCT FROM OLD.received_at) THEN
			RAISE EXCEPTION USING
				ERRCODE = '55000',
				MESSAGE = 'Payment ledger financial amounts, references, and keys are immutable.';
		END IF;
	END IF;

	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER saudi_payment_ledger_immutable
BEFORE UPDATE OR DELETE ON "saudi_payment_ledger"
FOR EACH ROW EXECUTE FUNCTION prevent_payment_ledger_mutation();--> statement-breakpoint
CREATE OR REPLACE FUNCTION prevent_credit_note_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
	cn_status public.credit_note_status;
	cn_locked timestamp with time zone;
BEGIN
	IF coalesce(current_setting('app.ledger_maintenance', true), '') = 'on' THEN
		IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
		RETURN NEW;
	END IF;

	IF TG_OP = 'DELETE' THEN
		SELECT status, locked_at INTO cn_status, cn_locked
		FROM public.saudi_credit_notes WHERE id = OLD.credit_note_id;
	ELSE
		SELECT status, locked_at INTO cn_status, cn_locked
		FROM public.saudi_credit_notes WHERE id = NEW.credit_note_id;
	END IF;

	IF cn_status IN ('issued', 'void') OR cn_locked IS NOT NULL THEN
		RAISE EXCEPTION USING
			ERRCODE = '55000',
			MESSAGE = 'Cannot modify or delete line items of an issued credit note.';
	END IF;

	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	ELSE
		RETURN NEW;
	END IF;
END;
$$;--> statement-breakpoint
CREATE TRIGGER saudi_credit_note_lines_immutable
BEFORE UPDATE OR DELETE ON "saudi_credit_note_lines"
FOR EACH ROW EXECUTE FUNCTION prevent_credit_note_mutation();--> statement-breakpoint
ALTER TABLE "saudi_credit_notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "saudi_credit_notes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "saudi_credit_notes"
	USING (
		coalesce(current_setting('app.rls_bypass', true), '') = 'on'
		or "practice_id" = nullif(current_setting('app.current_practice_id', true), '')::uuid
	)
	WITH CHECK (
		coalesce(current_setting('app.rls_bypass', true), '') = 'on'
		or "practice_id" = nullif(current_setting('app.current_practice_id', true), '')::uuid
	);--> statement-breakpoint
ALTER TABLE "saudi_credit_note_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "saudi_credit_note_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "saudi_credit_note_lines"
	USING (
		coalesce(current_setting('app.rls_bypass', true), '') = 'on'
		or "practice_id" = nullif(current_setting('app.current_practice_id', true), '')::uuid
	)
	WITH CHECK (
		coalesce(current_setting('app.rls_bypass', true), '') = 'on'
		or "practice_id" = nullif(current_setting('app.current_practice_id', true), '')::uuid
	);--> statement-breakpoint
ALTER TABLE "saudi_payment_ledger" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "saudi_payment_ledger" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "saudi_payment_ledger"
	USING (
		coalesce(current_setting('app.rls_bypass', true), '') = 'on'
		or "practice_id" = nullif(current_setting('app.current_practice_id', true), '')::uuid
	)
	WITH CHECK (
		coalesce(current_setting('app.rls_bypass', true), '') = 'on'
		or "practice_id" = nullif(current_setting('app.current_practice_id', true), '')::uuid
	);--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'openpims_app') THEN
		GRANT SELECT, INSERT, UPDATE ON "saudi_credit_notes" TO openpims_app;
		GRANT SELECT, INSERT, UPDATE ON "saudi_credit_note_lines" TO openpims_app;
		GRANT SELECT, INSERT, UPDATE ON "saudi_payment_ledger" TO openpims_app;
		REVOKE DELETE ON "saudi_payment_ledger" FROM openpims_app;
	END IF;
END $$;

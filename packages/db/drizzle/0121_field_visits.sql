CREATE TYPE "public"."field_visit_billing_status" AS ENUM('pending', 'invoiced', 'paid', 'exempt');--> statement-breakpoint
CREATE TYPE "public"."field_visit_clinical_status" AS ENUM('draft', 'finalized', 'amended');--> statement-breakpoint
CREATE TYPE "public"."field_visit_item_status" AS ENUM('planned', 'executed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."field_visit_item_type" AS ENUM('service', 'test', 'examination', 'consumable');--> statement-breakpoint
CREATE TYPE "public"."field_visit_stage_status" AS ENUM('scheduled', 'in_progress', 'completed', 'cancelled');--> statement-breakpoint
CREATE TABLE "field_visit_corrections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"field_visit_id" uuid NOT NULL,
	"corrected_by" uuid NOT NULL,
	"reason" text NOT NULL,
	"previous_state" jsonb,
	"new_state" jsonb
);--> statement-breakpoint
CREATE TABLE "field_visit_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"field_visit_id" uuid NOT NULL,
	"file_name" varchar(255) NOT NULL,
	"file_url" text NOT NULL,
	"file_type" varchar(128),
	"notes" text,
	"uploaded_by" uuid
);--> statement-breakpoint
CREATE TABLE "field_visit_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"field_visit_id" uuid NOT NULL,
	"item_type" "field_visit_item_type" NOT NULL,
	"service_id" uuid,
	"catalog_item_id" uuid,
	"product_id" uuid,
	"name" varchar(255) NOT NULL,
	"head_count_covered" integer,
	"quantity" numeric(13, 3) DEFAULT 1 NOT NULL,
	"unit_price_cents" integer DEFAULT 0 NOT NULL,
	"total_price_cents" integer DEFAULT 0 NOT NULL,
	"status" "field_visit_item_status" DEFAULT 'planned' NOT NULL,
	"notes" text,
	"inventory_deducted" boolean DEFAULT false NOT NULL,
	"invoice_item_id" uuid,
	"execution_provenance" text,
	CONSTRAINT "field_visit_items_head_count_covered_check" CHECK ("field_visit_items"."head_count_covered" is null or "field_visit_items"."head_count_covered" >= 0),
	CONSTRAINT "field_visit_items_quantity_check" CHECK ("field_visit_items"."quantity" >= 0),
	CONSTRAINT "field_visit_items_unit_price_cents_check" CHECK ("field_visit_items"."unit_price_cents" >= 0),
	CONSTRAINT "field_visit_items_total_price_cents_check" CHECK ("field_visit_items"."total_price_cents" >= 0)
);--> statement-breakpoint
CREATE TABLE "field_visits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"holding_id" uuid,
	"herd_id" uuid,
	"patient_id" uuid,
	"client_id" uuid NOT NULL,
	"doctor_id" uuid,
	"appointment_id" uuid,
	"location_id" uuid,
	"location_name" text,
	"scheduled_start_time" timestamp with time zone,
	"scheduled_end_time" timestamp with time zone,
	"actual_start_time" timestamp with time zone,
	"actual_end_time" timestamp with time zone,
	"stage_status" "field_visit_stage_status" DEFAULT 'scheduled' NOT NULL,
	"clinical_status" "field_visit_clinical_status" DEFAULT 'draft' NOT NULL,
	"clinical_finalized_at" timestamp with time zone,
	"clinical_finalized_by" uuid,
	"billing_status" "field_visit_billing_status" DEFAULT 'pending' NOT NULL,
	"billing_closed_at" timestamp with time zone,
	"billing_closed_by" uuid,
	"invoice_id" uuid,
	"head_count_covered" integer,
	"herd_snapshot_count" integer,
	"notes" text,
	"findings" jsonb,
	"individual_animal_ids" jsonb,
	"version" integer DEFAULT 1 NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"offline_batch_id" uuid,
	"client_draft_id" varchar(128),
	CONSTRAINT "field_visits_head_count_covered_check" CHECK ("field_visits"."head_count_covered" is null or "field_visits"."head_count_covered" >= 0),
	CONSTRAINT "field_visits_version_check" CHECK ("field_visits"."version" >= 1),
	CONSTRAINT "field_visits_revision_check" CHECK ("field_visits"."revision" >= 1)
);--> statement-breakpoint
CREATE UNIQUE INDEX "field_visit_corrections_practice_id_uq" ON "field_visit_corrections" USING btree ("practice_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "field_visit_attachments_practice_id_uq" ON "field_visit_attachments" USING btree ("practice_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "field_visit_items_practice_id_uq" ON "field_visit_items" USING btree ("practice_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "field_visits_practice_id_uq" ON "field_visits" USING btree ("practice_id","id");--> statement-breakpoint
CREATE INDEX "field_visit_corrections_visit_idx" ON "field_visit_corrections" USING btree ("field_visit_id","created_at");--> statement-breakpoint
CREATE INDEX "field_visit_corrections_practice_idx" ON "field_visit_corrections" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE INDEX "field_visit_corrections_corrected_by_idx" ON "field_visit_corrections" USING btree ("corrected_by");--> statement-breakpoint
CREATE INDEX "field_visit_attachments_visit_idx" ON "field_visit_attachments" USING btree ("field_visit_id","deleted_at");--> statement-breakpoint
CREATE INDEX "field_visit_attachments_practice_idx" ON "field_visit_attachments" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE INDEX "field_visit_attachments_uploaded_by_idx" ON "field_visit_attachments" USING btree ("uploaded_by");--> statement-breakpoint
CREATE INDEX "field_visit_items_visit_idx" ON "field_visit_items" USING btree ("field_visit_id","deleted_at");--> statement-breakpoint
CREATE INDEX "field_visit_items_practice_idx" ON "field_visit_items" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE INDEX "field_visit_items_status_idx" ON "field_visit_items" USING btree ("practice_id","status");--> statement-breakpoint
CREATE INDEX "field_visit_items_item_type_idx" ON "field_visit_items" USING btree ("practice_id","item_type");--> statement-breakpoint
CREATE INDEX "field_visit_items_catalog_item_idx" ON "field_visit_items" USING btree ("catalog_item_id");--> statement-breakpoint
CREATE INDEX "field_visit_items_product_idx" ON "field_visit_items" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "field_visit_items_invoice_item_idx" ON "field_visit_items" USING btree ("invoice_item_id");--> statement-breakpoint
CREATE INDEX "field_visits_practice_idx" ON "field_visits" USING btree ("practice_id","deleted_at","created_at");--> statement-breakpoint
CREATE INDEX "field_visits_client_idx" ON "field_visits" USING btree ("practice_id","client_id","deleted_at");--> statement-breakpoint
CREATE INDEX "field_visits_herd_idx" ON "field_visits" USING btree ("herd_id");--> statement-breakpoint
CREATE INDEX "field_visits_holding_idx" ON "field_visits" USING btree ("holding_id");--> statement-breakpoint
CREATE INDEX "field_visits_patient_idx" ON "field_visits" USING btree ("patient_id");--> statement-breakpoint
CREATE INDEX "field_visits_appointment_idx" ON "field_visits" USING btree ("appointment_id");--> statement-breakpoint
CREATE INDEX "field_visits_doctor_idx" ON "field_visits" USING btree ("practice_id","doctor_id","deleted_at");--> statement-breakpoint
CREATE INDEX "field_visits_stage_status_idx" ON "field_visits" USING btree ("practice_id","stage_status","deleted_at");--> statement-breakpoint
CREATE INDEX "field_visits_clinical_status_idx" ON "field_visits" USING btree ("practice_id","clinical_status","deleted_at");--> statement-breakpoint
CREATE INDEX "field_visits_billing_status_idx" ON "field_visits" USING btree ("practice_id","billing_status","deleted_at");--> statement-breakpoint
CREATE INDEX "field_visits_scheduled_time_idx" ON "field_visits" USING btree ("practice_id","scheduled_start_time");--> statement-breakpoint
CREATE INDEX "field_visits_client_draft_id_idx" ON "field_visits" USING btree ("practice_id","client_draft_id");--> statement-breakpoint
CREATE INDEX "field_visits_offline_batch_idx" ON "field_visits" USING btree ("offline_batch_id");--> statement-breakpoint
ALTER TABLE "field_visit_corrections" ADD CONSTRAINT "field_visit_corrections_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visit_corrections" ADD CONSTRAINT "field_visit_corrections_field_visit_id_field_visits_id_fk" FOREIGN KEY ("field_visit_id") REFERENCES "public"."field_visits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visit_corrections" ADD CONSTRAINT "field_visit_corrections_corrected_by_users_id_fk" FOREIGN KEY ("corrected_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visit_corrections" ADD CONSTRAINT "field_visit_corrections_visit_tenant_fk" FOREIGN KEY ("practice_id","field_visit_id") REFERENCES "public"."field_visits"("practice_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visit_corrections" ADD CONSTRAINT "field_visit_corrections_corrected_by_tenant_fk" FOREIGN KEY ("practice_id","corrected_by") REFERENCES "public"."users"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visit_attachments" ADD CONSTRAINT "field_visit_attachments_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visit_attachments" ADD CONSTRAINT "field_visit_attachments_field_visit_id_field_visits_id_fk" FOREIGN KEY ("field_visit_id") REFERENCES "public"."field_visits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visit_attachments" ADD CONSTRAINT "field_visit_attachments_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visit_attachments" ADD CONSTRAINT "field_visit_attachments_visit_tenant_fk" FOREIGN KEY ("practice_id","field_visit_id") REFERENCES "public"."field_visits"("practice_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visit_attachments" ADD CONSTRAINT "field_visit_attachments_uploaded_by_tenant_fk" FOREIGN KEY ("practice_id","uploaded_by") REFERENCES "public"."users"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visit_items" ADD CONSTRAINT "field_visit_items_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visit_items" ADD CONSTRAINT "field_visit_items_field_visit_id_field_visits_id_fk" FOREIGN KEY ("field_visit_id") REFERENCES "public"."field_visits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visit_items" ADD CONSTRAINT "field_visit_items_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visit_items" ADD CONSTRAINT "field_visit_items_catalog_item_id_catalog_items_id_fk" FOREIGN KEY ("catalog_item_id") REFERENCES "public"."catalog_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visit_items" ADD CONSTRAINT "field_visit_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visit_items" ADD CONSTRAINT "field_visit_items_invoice_item_id_invoice_items_id_fk" FOREIGN KEY ("invoice_item_id") REFERENCES "public"."invoice_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visit_items" ADD CONSTRAINT "field_visit_items_visit_tenant_fk" FOREIGN KEY ("practice_id","field_visit_id") REFERENCES "public"."field_visits"("practice_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visit_items" ADD CONSTRAINT "field_visit_items_service_tenant_fk" FOREIGN KEY ("practice_id","service_id") REFERENCES "public"."services"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_holding_id_holdings_id_fk" FOREIGN KEY ("holding_id") REFERENCES "public"."holdings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_herd_id_herds_id_fk" FOREIGN KEY ("herd_id") REFERENCES "public"."herds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_doctor_id_users_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_clinical_finalized_by_users_id_fk" FOREIGN KEY ("clinical_finalized_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_billing_closed_by_users_id_fk" FOREIGN KEY ("billing_closed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_offline_batch_id_offline_field_batches_id_fk" FOREIGN KEY ("offline_batch_id") REFERENCES "public"."offline_field_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_client_tenant_fk" FOREIGN KEY ("practice_id","client_id") REFERENCES "public"."clients"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_holding_tenant_fk" FOREIGN KEY ("practice_id","holding_id") REFERENCES "public"."holdings"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_herd_tenant_fk" FOREIGN KEY ("practice_id","herd_id") REFERENCES "public"."herds"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_patient_tenant_fk" FOREIGN KEY ("practice_id","patient_id") REFERENCES "public"."patients"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_appointment_tenant_fk" FOREIGN KEY ("practice_id","appointment_id") REFERENCES "public"."appointments"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_invoice_tenant_fk" FOREIGN KEY ("practice_id","invoice_id") REFERENCES "public"."invoices"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_location_tenant_fk" FOREIGN KEY ("practice_id","location_id") REFERENCES "public"."locations"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_doctor_tenant_fk" FOREIGN KEY ("practice_id","doctor_id") REFERENCES "public"."users"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_clinical_finalized_by_tenant_fk" FOREIGN KEY ("practice_id","clinical_finalized_by") REFERENCES "public"."users"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_billing_closed_by_tenant_fk" FOREIGN KEY ("practice_id","billing_closed_by") REFERENCES "public"."users"("practice_id","id") ON DELETE no action ON UPDATE no action;

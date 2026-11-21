CREATE TYPE "public"."lab_order_priority" AS ENUM('routine', 'urgent', 'stat');--> statement-breakpoint
CREATE TYPE "public"."lab_order_status" AS ENUM('ordered', 'sample_collected', 'received', 'preliminary', 'reviewed', 'released', 'corrected', 'overdue', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."lab_result_status" AS ENUM('preliminary', 'reviewed', 'released', 'corrected');--> statement-breakpoint
CREATE TYPE "public"."lab_source" AS ENUM('internal', 'external_lab');--> statement-breakpoint
CREATE TYPE "public"."lab_specimen_status" AS ENUM('pending_collection', 'collected', 'received_at_lab', 'rejected', 'processed');--> statement-breakpoint
CREATE TABLE "lab_order_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"lab_order_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"attachment_type" varchar(64) DEFAULT 'lab_report_pdf' NOT NULL,
	"importer_id" uuid NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_by_id" uuid,
	"approved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "lab_order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"lab_order_id" uuid NOT NULL,
	"service_id" uuid,
	"catalog_item_id" uuid,
	"test_name" varchar(255) NOT NULL,
	"test_code" varchar(64),
	"quantity" numeric(10, 2) DEFAULT 1 NOT NULL,
	"unit_price" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"status" "lab_order_status" DEFAULT 'ordered' NOT NULL,
	"approved_for_billing" boolean DEFAULT false NOT NULL,
	"billed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "lab_order_items_quantity_check" CHECK ("lab_order_items"."quantity" >= 0),
	CONSTRAINT "lab_order_items_unit_price_check" CHECK ("lab_order_items"."unit_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "lab_order_result_corrections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"lab_order_id" uuid NOT NULL,
	"lab_result_id" uuid NOT NULL,
	"previous_value" text NOT NULL,
	"previous_flag" varchar(64),
	"new_value" text NOT NULL,
	"new_flag" varchar(64),
	"correction_reason" text NOT NULL,
	"corrected_by" uuid NOT NULL,
	"corrected_by_name" varchar(255),
	"corrected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"operation_id" uuid,
	"operation_payload_hash" varchar(64)
);
--> statement-breakpoint
CREATE TABLE "lab_order_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"lab_order_id" uuid NOT NULL,
	"specimen_id" uuid,
	"lab_order_item_id" uuid,
	"test_name" varchar(255) NOT NULL,
	"result_value" text NOT NULL,
	"unit" varchar(64),
	"reference_range_low" varchar(64),
	"reference_range_high" varchar(64),
	"result_flag" varchar(64),
	"status" "lab_result_status" DEFAULT 'preliminary' NOT NULL,
	"interpretation" text,
	"source" "lab_source" DEFAULT 'internal' NOT NULL,
	"recorded_by" uuid,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"released_by" uuid,
	"released_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "lab_order_specimens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"lab_order_id" uuid NOT NULL,
	"specimen_number" varchar(64) NOT NULL,
	"barcode" varchar(128),
	"specimen_type" varchar(128) NOT NULL,
	"collection_method" varchar(128),
	"sample_count" integer DEFAULT 1 NOT NULL,
	"collected_at" timestamp with time zone,
	"collected_by" uuid,
	"storage_condition" varchar(128),
	"status" "lab_specimen_status" DEFAULT 'pending_collection' NOT NULL,
	"rejection_reason" text,
	CONSTRAINT "lab_order_specimens_sample_count_check" CHECK ("lab_order_specimens"."sample_count" >= 1)
);
--> statement-breakpoint
CREATE TABLE "lab_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"order_number" varchar(64) NOT NULL,
	"accession_number" varchar(64),
	"patient_id" uuid,
	"herd_id" uuid,
	"holding_id" uuid,
	"appointment_id" uuid,
	"field_visit_id" uuid,
	"ordered_by" uuid NOT NULL,
	"ordered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" "lab_order_status" DEFAULT 'ordered' NOT NULL,
	"priority" "lab_order_priority" DEFAULT 'routine' NOT NULL,
	"lab_source" "lab_source" DEFAULT 'internal' NOT NULL,
	"external_lab_name" varchar(255),
	"external_lab_reference_number" varchar(128),
	"expected_turnaround_hours" integer,
	"overdue_at" timestamp with time zone,
	"special_instructions" text,
	"clinical_notes" text,
	"billed" boolean DEFAULT false NOT NULL,
	"billed_at" timestamp with time zone,
	"invoice_item_id" uuid
);
--> statement-breakpoint
CREATE UNIQUE INDEX "lab_order_attachments_practice_id_uq" ON "lab_order_attachments" USING btree ("practice_id","id");--> statement-breakpoint
CREATE INDEX "lab_order_attachments_order_idx" ON "lab_order_attachments" USING btree ("lab_order_id","deleted_at");--> statement-breakpoint
CREATE INDEX "lab_order_attachments_practice_idx" ON "lab_order_attachments" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE INDEX "lab_order_attachments_file_idx" ON "lab_order_attachments" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "lab_order_attachments_importer_idx" ON "lab_order_attachments" USING btree ("importer_id");--> statement-breakpoint
CREATE INDEX "lab_order_attachments_approved_by_idx" ON "lab_order_attachments" USING btree ("approved_by_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lab_order_items_practice_id_uq" ON "lab_order_items" USING btree ("practice_id","id");--> statement-breakpoint
CREATE INDEX "lab_order_items_order_idx" ON "lab_order_items" USING btree ("lab_order_id","deleted_at");--> statement-breakpoint
CREATE INDEX "lab_order_items_practice_idx" ON "lab_order_items" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE INDEX "lab_order_items_status_idx" ON "lab_order_items" USING btree ("practice_id","status");--> statement-breakpoint
CREATE INDEX "lab_order_items_catalog_item_idx" ON "lab_order_items" USING btree ("catalog_item_id");--> statement-breakpoint
CREATE INDEX "lab_order_items_service_idx" ON "lab_order_items" USING btree ("service_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lab_order_result_corrections_practice_id_uq" ON "lab_order_result_corrections" USING btree ("practice_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "lab_order_result_corrections_operation_id_uq" ON "lab_order_result_corrections" USING btree ("practice_id","operation_id") WHERE "lab_order_result_corrections"."operation_id" is not null;--> statement-breakpoint
CREATE INDEX "lab_order_result_corrections_order_idx" ON "lab_order_result_corrections" USING btree ("lab_order_id","created_at");--> statement-breakpoint
CREATE INDEX "lab_order_result_corrections_result_idx" ON "lab_order_result_corrections" USING btree ("lab_result_id","created_at");--> statement-breakpoint
CREATE INDEX "lab_order_result_corrections_practice_idx" ON "lab_order_result_corrections" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE INDEX "lab_order_result_corrections_corrected_by_idx" ON "lab_order_result_corrections" USING btree ("corrected_by");--> statement-breakpoint
CREATE UNIQUE INDEX "lab_order_results_practice_id_uq" ON "lab_order_results" USING btree ("practice_id","id");--> statement-breakpoint
CREATE INDEX "lab_order_results_order_idx" ON "lab_order_results" USING btree ("lab_order_id","deleted_at");--> statement-breakpoint
CREATE INDEX "lab_order_results_practice_idx" ON "lab_order_results" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE INDEX "lab_order_results_status_idx" ON "lab_order_results" USING btree ("practice_id","status");--> statement-breakpoint
CREATE INDEX "lab_order_results_specimen_idx" ON "lab_order_results" USING btree ("specimen_id");--> statement-breakpoint
CREATE INDEX "lab_order_results_item_idx" ON "lab_order_results" USING btree ("lab_order_item_id");--> statement-breakpoint
CREATE INDEX "lab_order_results_recorded_by_idx" ON "lab_order_results" USING btree ("recorded_by");--> statement-breakpoint
CREATE INDEX "lab_order_results_reviewed_by_idx" ON "lab_order_results" USING btree ("reviewed_by");--> statement-breakpoint
CREATE INDEX "lab_order_results_released_by_idx" ON "lab_order_results" USING btree ("released_by");--> statement-breakpoint
CREATE UNIQUE INDEX "lab_order_specimens_practice_id_uq" ON "lab_order_specimens" USING btree ("practice_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "lab_order_specimens_order_specimen_uq" ON "lab_order_specimens" USING btree ("practice_id","lab_order_id","specimen_number");--> statement-breakpoint
CREATE UNIQUE INDEX "lab_order_specimens_barcode_uq" ON "lab_order_specimens" USING btree ("practice_id","barcode") WHERE "lab_order_specimens"."barcode" is not null;--> statement-breakpoint
CREATE INDEX "lab_order_specimens_order_idx" ON "lab_order_specimens" USING btree ("lab_order_id","deleted_at");--> statement-breakpoint
CREATE INDEX "lab_order_specimens_practice_idx" ON "lab_order_specimens" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE INDEX "lab_order_specimens_barcode_idx" ON "lab_order_specimens" USING btree ("practice_id","barcode");--> statement-breakpoint
CREATE INDEX "lab_order_specimens_status_idx" ON "lab_order_specimens" USING btree ("practice_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "lab_orders_practice_id_uq" ON "lab_orders" USING btree ("practice_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "lab_orders_order_number_uq" ON "lab_orders" USING btree ("practice_id","order_number");--> statement-breakpoint
CREATE UNIQUE INDEX "lab_orders_accession_number_uq" ON "lab_orders" USING btree ("practice_id","accession_number") WHERE "lab_orders"."accession_number" is not null;--> statement-breakpoint
CREATE INDEX "lab_orders_practice_idx" ON "lab_orders" USING btree ("practice_id","deleted_at","created_at");--> statement-breakpoint
CREATE INDEX "lab_orders_patient_idx" ON "lab_orders" USING btree ("practice_id","patient_id","deleted_at");--> statement-breakpoint
CREATE INDEX "lab_orders_herd_idx" ON "lab_orders" USING btree ("practice_id","herd_id","deleted_at");--> statement-breakpoint
CREATE INDEX "lab_orders_holding_idx" ON "lab_orders" USING btree ("holding_id");--> statement-breakpoint
CREATE INDEX "lab_orders_appointment_idx" ON "lab_orders" USING btree ("appointment_id");--> statement-breakpoint
CREATE INDEX "lab_orders_field_visit_idx" ON "lab_orders" USING btree ("field_visit_id");--> statement-breakpoint
CREATE INDEX "lab_orders_status_idx" ON "lab_orders" USING btree ("practice_id","status","deleted_at");--> statement-breakpoint
CREATE INDEX "lab_orders_ordered_by_idx" ON "lab_orders" USING btree ("practice_id","ordered_by");--> statement-breakpoint
CREATE INDEX "lab_orders_overdue_idx" ON "lab_orders" USING btree ("practice_id","overdue_at");--> statement-breakpoint
ALTER TABLE "lab_order_attachments" ADD CONSTRAINT "lab_order_attachments_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_attachments" ADD CONSTRAINT "lab_order_attachments_lab_order_id_lab_orders_id_fk" FOREIGN KEY ("lab_order_id") REFERENCES "public"."lab_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_attachments" ADD CONSTRAINT "lab_order_attachments_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_attachments" ADD CONSTRAINT "lab_order_attachments_importer_id_users_id_fk" FOREIGN KEY ("importer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_attachments" ADD CONSTRAINT "lab_order_attachments_approved_by_id_users_id_fk" FOREIGN KEY ("approved_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_attachments" ADD CONSTRAINT "lab_order_attachments_order_tenant_fk" FOREIGN KEY ("practice_id","lab_order_id") REFERENCES "public"."lab_orders"("practice_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_attachments" ADD CONSTRAINT "lab_order_attachments_file_tenant_fk" FOREIGN KEY ("practice_id","file_id") REFERENCES "public"."files"("practice_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_attachments" ADD CONSTRAINT "lab_order_attachments_importer_tenant_fk" FOREIGN KEY ("practice_id","importer_id") REFERENCES "public"."users"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_attachments" ADD CONSTRAINT "lab_order_attachments_approved_by_tenant_fk" FOREIGN KEY ("practice_id","approved_by_id") REFERENCES "public"."users"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_lab_order_id_lab_orders_id_fk" FOREIGN KEY ("lab_order_id") REFERENCES "public"."lab_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_catalog_item_id_catalog_items_id_fk" FOREIGN KEY ("catalog_item_id") REFERENCES "public"."catalog_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_order_tenant_fk" FOREIGN KEY ("practice_id","lab_order_id") REFERENCES "public"."lab_orders"("practice_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_service_tenant_fk" FOREIGN KEY ("practice_id","service_id") REFERENCES "public"."services"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_result_corrections" ADD CONSTRAINT "lab_order_result_corrections_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_result_corrections" ADD CONSTRAINT "lab_order_result_corrections_lab_order_id_lab_orders_id_fk" FOREIGN KEY ("lab_order_id") REFERENCES "public"."lab_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_result_corrections" ADD CONSTRAINT "lab_order_result_corrections_lab_result_id_lab_order_results_id_fk" FOREIGN KEY ("lab_result_id") REFERENCES "public"."lab_order_results"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_result_corrections" ADD CONSTRAINT "lab_order_result_corrections_corrected_by_users_id_fk" FOREIGN KEY ("corrected_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_result_corrections" ADD CONSTRAINT "lab_order_result_corrections_order_tenant_fk" FOREIGN KEY ("practice_id","lab_order_id") REFERENCES "public"."lab_orders"("practice_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_result_corrections" ADD CONSTRAINT "lab_order_result_corrections_result_tenant_fk" FOREIGN KEY ("practice_id","lab_result_id") REFERENCES "public"."lab_order_results"("practice_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_result_corrections" ADD CONSTRAINT "lab_order_result_corrections_corrected_by_tenant_fk" FOREIGN KEY ("practice_id","corrected_by") REFERENCES "public"."users"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_results" ADD CONSTRAINT "lab_order_results_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_results" ADD CONSTRAINT "lab_order_results_lab_order_id_lab_orders_id_fk" FOREIGN KEY ("lab_order_id") REFERENCES "public"."lab_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_results" ADD CONSTRAINT "lab_order_results_specimen_id_lab_order_specimens_id_fk" FOREIGN KEY ("specimen_id") REFERENCES "public"."lab_order_specimens"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_results" ADD CONSTRAINT "lab_order_results_lab_order_item_id_lab_order_items_id_fk" FOREIGN KEY ("lab_order_item_id") REFERENCES "public"."lab_order_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_results" ADD CONSTRAINT "lab_order_results_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_results" ADD CONSTRAINT "lab_order_results_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_results" ADD CONSTRAINT "lab_order_results_released_by_users_id_fk" FOREIGN KEY ("released_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_results" ADD CONSTRAINT "lab_order_results_order_tenant_fk" FOREIGN KEY ("practice_id","lab_order_id") REFERENCES "public"."lab_orders"("practice_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_results" ADD CONSTRAINT "lab_order_results_specimen_tenant_fk" FOREIGN KEY ("practice_id","specimen_id") REFERENCES "public"."lab_order_specimens"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_results" ADD CONSTRAINT "lab_order_results_item_tenant_fk" FOREIGN KEY ("practice_id","lab_order_item_id") REFERENCES "public"."lab_order_items"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_results" ADD CONSTRAINT "lab_order_results_recorded_by_tenant_fk" FOREIGN KEY ("practice_id","recorded_by") REFERENCES "public"."users"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_results" ADD CONSTRAINT "lab_order_results_reviewed_by_tenant_fk" FOREIGN KEY ("practice_id","reviewed_by") REFERENCES "public"."users"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_results" ADD CONSTRAINT "lab_order_results_released_by_tenant_fk" FOREIGN KEY ("practice_id","released_by") REFERENCES "public"."users"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_specimens" ADD CONSTRAINT "lab_order_specimens_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_specimens" ADD CONSTRAINT "lab_order_specimens_lab_order_id_lab_orders_id_fk" FOREIGN KEY ("lab_order_id") REFERENCES "public"."lab_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_specimens" ADD CONSTRAINT "lab_order_specimens_collected_by_users_id_fk" FOREIGN KEY ("collected_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_specimens" ADD CONSTRAINT "lab_order_specimens_order_tenant_fk" FOREIGN KEY ("practice_id","lab_order_id") REFERENCES "public"."lab_orders"("practice_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_specimens" ADD CONSTRAINT "lab_order_specimens_collected_by_tenant_fk" FOREIGN KEY ("practice_id","collected_by") REFERENCES "public"."users"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_herd_id_herds_id_fk" FOREIGN KEY ("herd_id") REFERENCES "public"."herds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_holding_id_holdings_id_fk" FOREIGN KEY ("holding_id") REFERENCES "public"."holdings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_field_visit_id_field_visits_id_fk" FOREIGN KEY ("field_visit_id") REFERENCES "public"."field_visits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_ordered_by_users_id_fk" FOREIGN KEY ("ordered_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_invoice_item_id_invoice_items_id_fk" FOREIGN KEY ("invoice_item_id") REFERENCES "public"."invoice_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_patient_tenant_fk" FOREIGN KEY ("practice_id","patient_id") REFERENCES "public"."patients"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_herd_tenant_fk" FOREIGN KEY ("practice_id","herd_id") REFERENCES "public"."herds"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_holding_tenant_fk" FOREIGN KEY ("practice_id","holding_id") REFERENCES "public"."holdings"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_appointment_tenant_fk" FOREIGN KEY ("practice_id","appointment_id") REFERENCES "public"."appointments"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_field_visit_tenant_fk" FOREIGN KEY ("practice_id","field_visit_id") REFERENCES "public"."field_visits"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_ordered_by_tenant_fk" FOREIGN KEY ("practice_id","ordered_by") REFERENCES "public"."users"("practice_id","id") ON DELETE no action ON UPDATE no action;
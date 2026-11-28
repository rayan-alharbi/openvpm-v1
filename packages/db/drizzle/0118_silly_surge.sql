CREATE TYPE "public"."breeder_type" AS ENUM('individual', 'commercial_entity');--> statement-breakpoint
CREATE TYPE "public"."herd_movement_type" AS ENUM('opening', 'addition', 'birth', 'mortality', 'sale', 'transfer_out', 'transfer_in', 'adjustment');--> statement-breakpoint
CREATE TYPE "public"."herd_patient_link_status" AS ENUM('active', 'transferred', 'unlinked');--> statement-breakpoint
CREATE TYPE "public"."herd_purpose" AS ENUM('dairy', 'meat', 'breeding', 'wool', 'racing', 'beauty', 'mixed', 'other');--> statement-breakpoint
CREATE TYPE "public"."herd_species" AS ENUM('ovine', 'caprine', 'camelid', 'bovine', 'poultry', 'equine', 'other');--> statement-breakpoint
CREATE TYPE "public"."herd_status" AS ENUM('active', 'quarantined', 'archived');--> statement-breakpoint
CREATE TABLE "breeder_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"breeder_type" "breeder_type" DEFAULT 'individual' NOT NULL,
	"national_id" varchar(32),
	"commercial_registration" varchar(64),
	"agricultural_registry_number" varchar(64),
	"notes" text
);
--> statement-breakpoint
CREATE TABLE "herd_head_count_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"herd_id" uuid NOT NULL,
	"movement_type" "herd_movement_type" NOT NULL,
	"delta" integer NOT NULL,
	"head_count_after" integer NOT NULL,
	"served_count" integer,
	"reason" varchar(255),
	"notes" text,
	"reference_type" varchar(64),
	"reference_id" varchar(128),
	"idempotency_key" varchar(128),
	"recorded_by" uuid,
	CONSTRAINT "herd_head_count_after_check" CHECK ("herd_head_count_ledger"."head_count_after" >= 0)
);
--> statement-breakpoint
CREATE TABLE "herd_identifiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"herd_id" uuid NOT NULL,
	"identifier_type" varchar(64) NOT NULL,
	"identifier_value" varchar(128) NOT NULL,
	"source" varchar(64),
	"issued_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"notes" text
);
--> statement-breakpoint
CREATE TABLE "herd_patient_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"herd_id" uuid NOT NULL,
	"patient_id" uuid NOT NULL,
	"tag_number" varchar(64),
	"tag_type" varchar(64),
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"unlinked_at" timestamp with time zone,
	"status" "herd_patient_link_status" DEFAULT 'active' NOT NULL,
	"notes" text
);
--> statement-breakpoint
CREATE TABLE "herds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"holding_id" uuid,
	"client_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"species" "herd_species" NOT NULL,
	"purpose" "herd_purpose" DEFAULT 'mixed' NOT NULL,
	"age_group" varchar(64),
	"current_count" integer,
	"status" "herd_status" DEFAULT 'active' NOT NULL,
	"archived_at" timestamp with time zone,
	"notes" text,
	CONSTRAINT "herds_current_count_check" CHECK ("herds"."current_count" is null or "herds"."current_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "holdings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"holding_number" varchar(64),
	"region" varchar(64),
	"city" varchar(128),
	"address" text,
	"latitude" numeric(10, 7),
	"longitude" numeric(10, 7),
	"contact_name" varchar(128),
	"contact_phone" varchar(32),
	"is_primary" boolean DEFAULT false NOT NULL,
	"notes" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX "breeder_profiles_practice_id_uq" ON "breeder_profiles" USING btree ("practice_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "breeder_profiles_practice_client_uq" ON "breeder_profiles" USING btree ("practice_id","client_id");--> statement-breakpoint
CREATE INDEX "breeder_profiles_practice_idx" ON "breeder_profiles" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE INDEX "breeder_profiles_national_id_idx" ON "breeder_profiles" USING btree ("practice_id","national_id");--> statement-breakpoint
CREATE INDEX "breeder_profiles_cr_idx" ON "breeder_profiles" USING btree ("practice_id","commercial_registration");--> statement-breakpoint
CREATE INDEX "breeder_profiles_agri_reg_idx" ON "breeder_profiles" USING btree ("practice_id","agricultural_registry_number");--> statement-breakpoint
CREATE UNIQUE INDEX "herd_ledger_practice_id_uq" ON "herd_head_count_ledger" USING btree ("practice_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "herd_ledger_idempotency_uq" ON "herd_head_count_ledger" USING btree ("practice_id","idempotency_key") WHERE "herd_head_count_ledger"."idempotency_key" is not null;--> statement-breakpoint
CREATE INDEX "herd_ledger_herd_idx" ON "herd_head_count_ledger" USING btree ("herd_id","created_at");--> statement-breakpoint
CREATE INDEX "herd_ledger_practice_idx" ON "herd_head_count_ledger" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE INDEX "herd_ledger_movement_type_idx" ON "herd_head_count_ledger" USING btree ("practice_id","movement_type");--> statement-breakpoint
CREATE UNIQUE INDEX "herd_identifiers_practice_id_uq" ON "herd_identifiers" USING btree ("practice_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "herd_identifiers_practice_type_val_uq" ON "herd_identifiers" USING btree ("practice_id","identifier_type","identifier_value");--> statement-breakpoint
CREATE INDEX "herd_identifiers_herd_idx" ON "herd_identifiers" USING btree ("herd_id");--> statement-breakpoint
CREATE INDEX "herd_identifiers_practice_idx" ON "herd_identifiers" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE UNIQUE INDEX "herd_patient_links_practice_id_uq" ON "herd_patient_links" USING btree ("practice_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "herd_patient_links_active_uq" ON "herd_patient_links" USING btree ("practice_id","herd_id","patient_id") WHERE "herd_patient_links"."status" = 'active' and "herd_patient_links"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "herd_patient_links_patient_idx" ON "herd_patient_links" USING btree ("patient_id","status");--> statement-breakpoint
CREATE INDEX "herd_patient_links_herd_idx" ON "herd_patient_links" USING btree ("herd_id");--> statement-breakpoint
CREATE INDEX "herd_patient_links_practice_tag_idx" ON "herd_patient_links" USING btree ("practice_id","tag_number");--> statement-breakpoint
CREATE UNIQUE INDEX "herds_practice_id_uq" ON "herds" USING btree ("practice_id","id");--> statement-breakpoint
CREATE INDEX "herds_practice_idx" ON "herds" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE INDEX "herds_holding_idx" ON "herds" USING btree ("holding_id");--> statement-breakpoint
CREATE INDEX "herds_client_idx" ON "herds" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "herds_status_idx" ON "herds" USING btree ("practice_id","status");--> statement-breakpoint
CREATE INDEX "herds_species_idx" ON "herds" USING btree ("practice_id","species");--> statement-breakpoint
CREATE UNIQUE INDEX "holdings_practice_id_uq" ON "holdings" USING btree ("practice_id","id");--> statement-breakpoint
CREATE INDEX "holdings_practice_idx" ON "holdings" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE INDEX "holdings_client_idx" ON "holdings" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "holdings_number_idx" ON "holdings" USING btree ("practice_id","holding_number");--> statement-breakpoint
ALTER TABLE "breeder_profiles" ADD CONSTRAINT "breeder_profiles_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "breeder_profiles" ADD CONSTRAINT "breeder_profiles_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "breeder_profiles" ADD CONSTRAINT "breeder_profiles_client_tenant_fk" FOREIGN KEY ("practice_id","client_id") REFERENCES "public"."clients"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "herd_head_count_ledger" ADD CONSTRAINT "herd_head_count_ledger_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "herd_head_count_ledger" ADD CONSTRAINT "herd_head_count_ledger_herd_id_herds_id_fk" FOREIGN KEY ("herd_id") REFERENCES "public"."herds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "herd_head_count_ledger" ADD CONSTRAINT "herd_head_count_ledger_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "herd_head_count_ledger" ADD CONSTRAINT "herd_ledger_herd_tenant_fk" FOREIGN KEY ("practice_id","herd_id") REFERENCES "public"."herds"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "herd_identifiers" ADD CONSTRAINT "herd_identifiers_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "herd_identifiers" ADD CONSTRAINT "herd_identifiers_herd_id_herds_id_fk" FOREIGN KEY ("herd_id") REFERENCES "public"."herds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "herd_identifiers" ADD CONSTRAINT "herd_identifiers_herd_tenant_fk" FOREIGN KEY ("practice_id","herd_id") REFERENCES "public"."herds"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "herd_patient_links" ADD CONSTRAINT "herd_patient_links_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "herd_patient_links" ADD CONSTRAINT "herd_patient_links_herd_id_herds_id_fk" FOREIGN KEY ("herd_id") REFERENCES "public"."herds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "herd_patient_links" ADD CONSTRAINT "herd_patient_links_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "herd_patient_links" ADD CONSTRAINT "herd_patient_links_herd_tenant_fk" FOREIGN KEY ("practice_id","herd_id") REFERENCES "public"."herds"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "herd_patient_links" ADD CONSTRAINT "herd_patient_links_patient_tenant_fk" FOREIGN KEY ("practice_id","patient_id") REFERENCES "public"."patients"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "herds" ADD CONSTRAINT "herds_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "herds" ADD CONSTRAINT "herds_holding_id_holdings_id_fk" FOREIGN KEY ("holding_id") REFERENCES "public"."holdings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "herds" ADD CONSTRAINT "herds_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "herds" ADD CONSTRAINT "herds_client_tenant_fk" FOREIGN KEY ("practice_id","client_id") REFERENCES "public"."clients"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "herds" ADD CONSTRAINT "herds_holding_tenant_fk" FOREIGN KEY ("practice_id","holding_id") REFERENCES "public"."holdings"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holdings" ADD CONSTRAINT "holdings_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holdings" ADD CONSTRAINT "holdings_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holdings" ADD CONSTRAINT "holdings_client_tenant_fk" FOREIGN KEY ("practice_id","client_id") REFERENCES "public"."clients"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_location_tenant_fk" FOREIGN KEY ("practice_id","location_id") REFERENCES "public"."locations"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patients" ADD CONSTRAINT "patients_client_tenant_fk" FOREIGN KEY ("practice_id","client_id") REFERENCES "public"."clients"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_client_tenant_fk" FOREIGN KEY ("practice_id","client_id") REFERENCES "public"."clients"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_patient_tenant_fk" FOREIGN KEY ("practice_id","patient_id") REFERENCES "public"."patients"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_appointment_tenant_fk" FOREIGN KEY ("practice_id","appointment_id") REFERENCES "public"."appointments"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_location_tenant_fk" FOREIGN KEY ("practice_id","location_id") REFERENCES "public"."locations"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_messaging" ADD CONSTRAINT "location_messaging_location_tenant_fk" FOREIGN KEY ("practice_id","location_id") REFERENCES "public"."locations"("practice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_suppressions" ADD CONSTRAINT "sms_suppressions_location_tenant_fk" FOREIGN KEY ("practice_id","location_id") REFERENCES "public"."locations"("practice_id","id") ON DELETE no action ON UPDATE no action;
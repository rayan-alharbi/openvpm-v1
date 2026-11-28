CREATE TYPE "public"."catalog_item_status" AS ENUM('active', 'inactive', 'archived');--> statement-breakpoint
CREATE TYPE "public"."catalog_item_type" AS ENUM('product', 'service', 'package');--> statement-breakpoint
CREATE TYPE "public"."catalog_tax_category" AS ENUM('standard_15', 'zero_rated', 'exempt');--> statement-breakpoint
CREATE TYPE "public"."service_billing_type" AS ENUM('visit', 'herd', 'head', 'sample');--> statement-breakpoint
CREATE TABLE "catalog_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"location_id" uuid,
	"item_type" "catalog_item_type" NOT NULL,
	"name" varchar(255) NOT NULL,
	"name_ar" varchar(255) NOT NULL,
	"description" text,
	"description_ar" text,
	"sku" varchar(64),
	"barcode" varchar(64),
	"category" varchar(128),
	"sale_price" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"cost_price" numeric(10, 2),
	"taxable" boolean DEFAULT true NOT NULL,
	"tax_category" "catalog_tax_category" DEFAULT 'standard_15' NOT NULL,
	"status" "catalog_item_status" DEFAULT 'active' NOT NULL,
	"is_tax_inclusive" boolean DEFAULT false NOT NULL,
	"inventory_tracked" boolean DEFAULT false NOT NULL,
	"stock_quantity" numeric(13, 3) DEFAULT 0 NOT NULL,
	"reorder_point" integer DEFAULT 10,
	"sale_unit" varchar(64) DEFAULT 'unit',
	"purchase_unit" varchar(64) DEFAULT 'unit',
	"conversion_factor" numeric(10, 3) DEFAULT 1 NOT NULL,
	"billing_type" "service_billing_type" DEFAULT 'visit',
	"min_fee" numeric(10, 2) DEFAULT '0.00',
	"transport_fee" numeric(10, 2) DEFAULT '0.00'
);
--> statement-breakpoint
CREATE TABLE "catalog_package_components" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"package_id" uuid NOT NULL,
	"component_item_id" uuid NOT NULL,
	"quantity_multiplier" numeric(10, 3) DEFAULT 1 NOT NULL,
	"practice_id" uuid NOT NULL,
	CONSTRAINT "catalog_package_components_package_id_component_item_id_check" CHECK ("catalog_package_components"."package_id" <> "catalog_package_components"."component_item_id")
);
--> statement-breakpoint
CREATE TABLE "catalog_price_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"practice_id" uuid NOT NULL,
	"catalog_item_id" uuid NOT NULL,
	"previous_price" numeric(10, 2),
	"new_price" numeric(10, 2) NOT NULL,
	"is_tax_inclusive" boolean DEFAULT false NOT NULL,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_to" timestamp with time zone,
	"changed_by" uuid,
	"change_reason" text
);
--> statement-breakpoint
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_package_components" ADD CONSTRAINT "catalog_package_components_package_id_catalog_items_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."catalog_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_package_components" ADD CONSTRAINT "catalog_package_components_component_item_id_catalog_items_id_fk" FOREIGN KEY ("component_item_id") REFERENCES "public"."catalog_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_package_components" ADD CONSTRAINT "catalog_package_components_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_price_history" ADD CONSTRAINT "catalog_price_history_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_price_history" ADD CONSTRAINT "catalog_price_history_catalog_item_id_catalog_items_id_fk" FOREIGN KEY ("catalog_item_id") REFERENCES "public"."catalog_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_price_history" ADD CONSTRAINT "catalog_price_history_changed_by_users_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalog_items_practice_idx" ON "catalog_items" USING btree ("practice_id");--> statement-breakpoint
CREATE INDEX "catalog_items_practice_sku_idx" ON "catalog_items" USING btree ("practice_id","sku");--> statement-breakpoint
CREATE INDEX "catalog_items_practice_barcode_idx" ON "catalog_items" USING btree ("practice_id","barcode");--> statement-breakpoint
CREATE INDEX "catalog_items_practice_name_idx" ON "catalog_items" USING btree ("practice_id","name");--> statement-breakpoint
CREATE INDEX "catalog_items_practice_name_ar_idx" ON "catalog_items" USING btree ("practice_id","name_ar");--> statement-breakpoint
CREATE INDEX "catalog_package_components_package_idx" ON "catalog_package_components" USING btree ("practice_id","package_id");--> statement-breakpoint
CREATE INDEX "catalog_package_components_component_item_idx" ON "catalog_package_components" USING btree ("practice_id","component_item_id");--> statement-breakpoint
CREATE INDEX "catalog_price_history_catalog_item_idx" ON "catalog_price_history" USING btree ("practice_id","catalog_item_id");--> statement-breakpoint
CREATE INDEX "catalog_price_history_effective_from_idx" ON "catalog_price_history" USING btree ("practice_id","effective_from");
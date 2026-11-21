CREATE TYPE "public"."inventory_batch_status" AS ENUM('active', 'quarantined', 'depleted', 'expired');--> statement-breakpoint
CREATE TYPE "public"."inventory_cycle_count_status" AS ENUM('draft', 'pending_approval', 'approved', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."inventory_movement_type" AS ENUM('receipt', 'reservation', 'dispense', 'release', 'transfer_in', 'transfer_out', 'return_restock', 'return_damage', 'wastage', 'adjustment');--> statement-breakpoint
CREATE TYPE "public"."inventory_reference_type" AS ENUM('sale_line', 'visit_procedure', 'purchase_order', 'transfer', 'cycle_count', 'manual_adjustment', 'return_case');--> statement-breakpoint
CREATE TYPE "public"."inventory_transfer_status" AS ENUM('pending', 'in_transit', 'completed', 'cancelled');--> statement-breakpoint
CREATE TABLE "inventory_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"location_id" uuid,
	"batch_number" varchar(128) NOT NULL,
	"expiration_date" date NOT NULL,
	"cost_price" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"supplier_id" uuid,
	"status" "inventory_batch_status" DEFAULT 'active' NOT NULL,
	"unit_of_measure" varchar(64) DEFAULT 'unit' NOT NULL,
	"unit_conversion_factor" numeric(10, 3) DEFAULT 1 NOT NULL,
	"initial_quantity" numeric(13, 3) DEFAULT 0 NOT NULL,
	"stock_quantity" numeric(13, 3) DEFAULT 0 NOT NULL,
	"notes" text
);
--> statement-breakpoint
CREATE TABLE "inventory_cycle_count_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"practice_id" uuid NOT NULL,
	"cycle_count_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"batch_id" uuid,
	"system_quantity" numeric(13, 3) DEFAULT 0 NOT NULL,
	"counted_quantity" numeric(13, 3),
	"variance" numeric(13, 3),
	"unit_cost" numeric(10, 2),
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory_cycle_counts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"status" "inventory_cycle_count_status" DEFAULT 'draft' NOT NULL,
	"counter_id" uuid,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"notes" text
);
--> statement-breakpoint
CREATE TABLE "inventory_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"code" varchar(64),
	"is_default" boolean DEFAULT false NOT NULL,
	"address" text
);
--> statement-breakpoint
CREATE TABLE "inventory_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"practice_id" uuid NOT NULL,
	"location_id" uuid,
	"product_id" uuid NOT NULL,
	"batch_id" uuid,
	"movement_type" "inventory_movement_type" NOT NULL,
	"quantity" numeric(13, 3) NOT NULL,
	"unit_cost" numeric(10, 2) DEFAULT '0.00',
	"total_cost" numeric(10, 2) DEFAULT '0.00',
	"balance_after" numeric(13, 3),
	"reference_type" "inventory_reference_type",
	"reference_id" varchar(128),
	"idempotency_key" varchar(128),
	"notes" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory_transfer_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"practice_id" uuid NOT NULL,
	"transfer_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"batch_id" uuid,
	"quantity" numeric(13, 3) NOT NULL,
	"unit_cost" numeric(10, 2),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory_transfers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"practice_id" uuid NOT NULL,
	"from_location_id" uuid NOT NULL,
	"to_location_id" uuid NOT NULL,
	"status" "inventory_transfer_status" DEFAULT 'pending' NOT NULL,
	"idempotency_key" varchar(128),
	"notes" text,
	"created_by" uuid,
	"approved_by" uuid
);
--> statement-breakpoint
ALTER TABLE "inventory_batches" ADD CONSTRAINT "inventory_batches_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_batches" ADD CONSTRAINT "inventory_batches_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_batches" ADD CONSTRAINT "inventory_batches_location_id_inventory_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."inventory_locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_batches" ADD CONSTRAINT "inventory_batches_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_cycle_count_items" ADD CONSTRAINT "inventory_cycle_count_items_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_cycle_count_items" ADD CONSTRAINT "inventory_cycle_count_items_cycle_count_id_inventory_cycle_counts_id_fk" FOREIGN KEY ("cycle_count_id") REFERENCES "public"."inventory_cycle_counts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_cycle_count_items" ADD CONSTRAINT "inventory_cycle_count_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_cycle_count_items" ADD CONSTRAINT "inventory_cycle_count_items_batch_id_inventory_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."inventory_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_cycle_counts" ADD CONSTRAINT "inventory_cycle_counts_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_cycle_counts" ADD CONSTRAINT "inventory_cycle_counts_location_id_inventory_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."inventory_locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_cycle_counts" ADD CONSTRAINT "inventory_cycle_counts_counter_id_users_id_fk" FOREIGN KEY ("counter_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_cycle_counts" ADD CONSTRAINT "inventory_cycle_counts_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_locations" ADD CONSTRAINT "inventory_locations_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_location_id_inventory_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."inventory_locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_batch_id_inventory_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."inventory_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transfer_items" ADD CONSTRAINT "inventory_transfer_items_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transfer_items" ADD CONSTRAINT "inventory_transfer_items_transfer_id_inventory_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."inventory_transfers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transfer_items" ADD CONSTRAINT "inventory_transfer_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transfer_items" ADD CONSTRAINT "inventory_transfer_items_batch_id_inventory_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."inventory_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transfers" ADD CONSTRAINT "inventory_transfers_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transfers" ADD CONSTRAINT "inventory_transfers_from_location_id_inventory_locations_id_fk" FOREIGN KEY ("from_location_id") REFERENCES "public"."inventory_locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transfers" ADD CONSTRAINT "inventory_transfers_to_location_id_inventory_locations_id_fk" FOREIGN KEY ("to_location_id") REFERENCES "public"."inventory_locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transfers" ADD CONSTRAINT "inventory_transfers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transfers" ADD CONSTRAINT "inventory_transfers_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_batches_practice_id_uq" ON "inventory_batches" USING btree ("practice_id","id");--> statement-breakpoint
CREATE INDEX "inventory_batches_practice_product_idx" ON "inventory_batches" USING btree ("practice_id","product_id","status","expiration_date");--> statement-breakpoint
CREATE INDEX "inventory_batches_practice_location_idx" ON "inventory_batches" USING btree ("practice_id","location_id");--> statement-breakpoint
CREATE INDEX "inventory_batches_practice_batch_num_idx" ON "inventory_batches" USING btree ("practice_id","batch_number");--> statement-breakpoint
CREATE INDEX "inventory_cycle_count_items_count_idx" ON "inventory_cycle_count_items" USING btree ("practice_id","cycle_count_id");--> statement-breakpoint
CREATE INDEX "inventory_cycle_count_items_product_idx" ON "inventory_cycle_count_items" USING btree ("practice_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_cycle_counts_practice_id_uq" ON "inventory_cycle_counts" USING btree ("practice_id","id");--> statement-breakpoint
CREATE INDEX "inventory_cycle_counts_practice_idx" ON "inventory_cycle_counts" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE INDEX "inventory_cycle_counts_practice_loc_idx" ON "inventory_cycle_counts" USING btree ("practice_id","location_id");--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_locations_practice_id_uq" ON "inventory_locations" USING btree ("practice_id","id");--> statement-breakpoint
CREATE INDEX "inventory_locations_practice_idx" ON "inventory_locations" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE INDEX "inventory_locations_practice_code_idx" ON "inventory_locations" USING btree ("practice_id","code");--> statement-breakpoint
CREATE INDEX "inventory_movements_practice_prod_loc_idx" ON "inventory_movements" USING btree ("practice_id","product_id","location_id");--> statement-breakpoint
CREATE INDEX "inventory_movements_practice_batch_idx" ON "inventory_movements" USING btree ("practice_id","batch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_movements_practice_idempotency_uq" ON "inventory_movements" USING btree ("practice_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "inventory_movements_practice_created_idx" ON "inventory_movements" USING btree ("practice_id","created_at");--> statement-breakpoint
CREATE INDEX "inventory_movements_practice_prod_created_idx" ON "inventory_movements" USING btree ("practice_id","product_id","created_at");--> statement-breakpoint
CREATE INDEX "inventory_transfer_items_transfer_idx" ON "inventory_transfer_items" USING btree ("practice_id","transfer_id");--> statement-breakpoint
CREATE INDEX "inventory_transfer_items_prod_idx" ON "inventory_transfer_items" USING btree ("practice_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_transfers_practice_id_uq" ON "inventory_transfers" USING btree ("practice_id","id");--> statement-breakpoint
CREATE INDEX "inventory_transfers_practice_idx" ON "inventory_transfers" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE INDEX "inventory_transfers_practice_idempotency_idx" ON "inventory_transfers" USING btree ("practice_id","idempotency_key");
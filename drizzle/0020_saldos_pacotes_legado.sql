CREATE TABLE "legacy_package_balances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"catalog_id" uuid NOT NULL,
	"customer_profile_id" uuid NOT NULL,
	"legacy_sale_id" text NOT NULL,
	"description" text NOT NULL,
	"total_sessions" integer NOT NULL,
	"used_sessions" integer NOT NULL,
	"remaining_sessions" integer NOT NULL,
	"credit_cents" integer,
	"sale_value_cents" integer,
	"expiry_date" text,
	"expiry_status" text NOT NULL,
	"sold_at_raw" text,
	"source_payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "legacy_pkg_bal_origin_uq" UNIQUE("organization_id","legacy_sale_id"),
	CONSTRAINT "legacy_pkg_bal_sessions_chk" CHECK ("legacy_package_balances"."total_sessions" >= 0 AND "legacy_package_balances"."used_sessions" >= 0 AND "legacy_package_balances"."remaining_sessions" >= 0 AND "legacy_package_balances"."total_sessions" = "legacy_package_balances"."used_sessions" + "legacy_package_balances"."remaining_sessions"),
	CONSTRAINT "legacy_pkg_bal_values_chk" CHECK (("legacy_package_balances"."credit_cents" IS NULL OR "legacy_package_balances"."credit_cents" >= 0) AND ("legacy_package_balances"."sale_value_cents" IS NULL OR "legacy_package_balances"."sale_value_cents" >= 0)),
	CONSTRAINT "legacy_pkg_bal_expiry_chk" CHECK ("legacy_package_balances"."expiry_status" IN ('not_reported','reported','review_required') AND ("legacy_package_balances"."expiry_status" <> 'reported' OR "legacy_package_balances"."expiry_date" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "legacy_package_catalog" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"legacy_id" text NOT NULL,
	"description" text NOT NULL,
	"price_cents" integer,
	"total_price_cents" integer,
	"duration_minutes" integer,
	"source_payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "legacy_pkg_catalog_origin_uq" UNIQUE("organization_id","kind","legacy_id"),
	CONSTRAINT "legacy_pkg_catalog_scope_uq" UNIQUE("organization_id","location_id","id"),
	CONSTRAINT "legacy_pkg_catalog_kind_chk" CHECK ("legacy_package_catalog"."kind" IN ('package','combo')),
	CONSTRAINT "legacy_pkg_catalog_values_chk" CHECK (("legacy_package_catalog"."price_cents" IS NULL OR "legacy_package_catalog"."price_cents" >= 0) AND ("legacy_package_catalog"."total_price_cents" IS NULL OR "legacy_package_catalog"."total_price_cents" >= 0) AND ("legacy_package_catalog"."duration_minutes" IS NULL OR "legacy_package_catalog"."duration_minutes" >= 0))
);
--> statement-breakpoint
ALTER TABLE "legacy_package_balances" ADD CONSTRAINT "legacy_pkg_bal_catalog_fk" FOREIGN KEY ("organization_id","location_id","catalog_id") REFERENCES "public"."legacy_package_catalog"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_package_balances" ADD CONSTRAINT "legacy_pkg_bal_cust_fk" FOREIGN KEY ("organization_id","customer_profile_id") REFERENCES "public"."customer_profiles"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_package_balances" ADD CONSTRAINT "legacy_pkg_bal_batch_fk" FOREIGN KEY ("organization_id","batch_id") REFERENCES "public"."legacy_migration_batches"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_package_catalog" ADD CONSTRAINT "legacy_pkg_catalog_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_package_catalog" ADD CONSTRAINT "legacy_pkg_catalog_batch_fk" FOREIGN KEY ("organization_id","batch_id") REFERENCES "public"."legacy_migration_batches"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "legacy_pkg_bal_customer_idx" ON "legacy_package_balances" USING btree ("organization_id","location_id","customer_profile_id");
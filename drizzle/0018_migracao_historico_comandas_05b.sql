CREATE TABLE "legacy_fiscal_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"batch_id" uuid,
	"command_id" uuid,
	"source_system" text DEFAULT 'appbeleza' NOT NULL,
	"legacy_document_key" text NOT NULL,
	"legacy_document_number" text,
	"legacy_command_code" text,
	"legacy_item_label" text,
	"document_kind" text DEFAULT 'service' NOT NULL,
	"legacy_status" text NOT NULL,
	"amount_cents" integer DEFAULT 0 NOT NULL,
	"issued_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancellation_reason" text,
	"xml_sha256" text,
	"legacy_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "legacy_fiscal_docs_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "legacy_fiscal_docs_source_chk" CHECK ("legacy_fiscal_documents"."source_system" IN ('appbeleza')),
	CONSTRAINT "legacy_fiscal_docs_kind_chk" CHECK ("legacy_fiscal_documents"."document_kind" IN ('service', 'package_service', 'product', 'other')),
	CONSTRAINT "legacy_fiscal_docs_status_chk" CHECK ("legacy_fiscal_documents"."legacy_status" IN ('authorized', 'cancelled', 'cancellation_denied', 'denied', 'pending')),
	CONSTRAINT "legacy_fiscal_docs_amount_chk" CHECK ("legacy_fiscal_documents"."amount_cents" >= 0),
	CONSTRAINT "legacy_fiscal_docs_key_chk" CHECK (length(btrim("legacy_fiscal_documents"."legacy_document_key")) > 0)
);
--> statement-breakpoint
ALTER TABLE "commands" DROP CONSTRAINT "commands_amounts_non_negative_chk";--> statement-breakpoint
ALTER TABLE "commands" DROP CONSTRAINT "commands_totals_equation_chk";--> statement-breakpoint
ALTER TABLE "commission_entries" DROP CONSTRAINT "commission_entries_status_chk";--> statement-breakpoint
ALTER TABLE "legacy_entity_mappings" DROP CONSTRAINT "legacy_mappings_entity_type_chk";--> statement-breakpoint
ALTER TABLE "legacy_entity_mappings" DROP CONSTRAINT "legacy_mappings_dataset_chk";--> statement-breakpoint
ALTER TABLE "legacy_migration_batches" DROP CONSTRAINT "legacy_batches_kind_chk";--> statement-breakpoint
ALTER TABLE "legacy_staging_records" DROP CONSTRAINT "legacy_staging_dataset_chk";--> statement-breakpoint
ALTER TABLE "legacy_staging_records" DROP CONSTRAINT "legacy_staging_entity_type_chk";--> statement-breakpoint
ALTER TABLE "commands" ALTER COLUMN "customer_profile_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "commands" ADD COLUMN "command_kind" text DEFAULT 'customer' NOT NULL;--> statement-breakpoint
ALTER TABLE "commands" ADD COLUMN "consumer_professional_profile_id" uuid;--> statement-breakpoint
ALTER TABLE "commands" ADD COLUMN "is_legacy_import" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "commands" ADD COLUMN "legacy_command_code" text;--> statement-breakpoint
ALTER TABLE "commands" ADD COLUMN "global_surcharge_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "commands" ADD COLUMN "global_surcharge_reason" text;--> statement-breakpoint
ALTER TABLE "commission_entries" ADD COLUMN "is_legacy_import" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "commission_entries" ADD COLUMN "legacy_paid_flag" boolean;--> statement-breakpoint
ALTER TABLE "legacy_fiscal_documents" ADD CONSTRAINT "legacy_fiscal_documents_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_fiscal_documents" ADD CONSTRAINT "legacy_fiscal_docs_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_fiscal_documents" ADD CONSTRAINT "legacy_fiscal_docs_org_batch_fk" FOREIGN KEY ("organization_id","batch_id") REFERENCES "public"."legacy_migration_batches"("organization_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_fiscal_documents" ADD CONSTRAINT "legacy_fiscal_docs_org_loc_cmd_fk" FOREIGN KEY ("organization_id","location_id","command_id") REFERENCES "public"."commands"("organization_id","location_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "legacy_fiscal_docs_org_src_key_uidx" ON "legacy_fiscal_documents" USING btree ("organization_id","source_system","legacy_document_key");--> statement-breakpoint
CREATE INDEX "legacy_fiscal_docs_org_loc_status_idx" ON "legacy_fiscal_documents" USING btree ("organization_id","location_id","legacy_status","issued_at");--> statement-breakpoint
CREATE INDEX "legacy_fiscal_docs_org_cmd_idx" ON "legacy_fiscal_documents" USING btree ("organization_id","command_id");--> statement-breakpoint
CREATE INDEX "legacy_fiscal_docs_org_batch_idx" ON "legacy_fiscal_documents" USING btree ("organization_id","batch_id");--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_org_consumer_prof_fk" FOREIGN KEY ("organization_id","consumer_professional_profile_id") REFERENCES "public"."professional_profiles"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "commands_org_legacy_code_uidx" ON "commands" USING btree ("organization_id","legacy_command_code") WHERE "commands"."legacy_command_code" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "commands_org_loc_kind_status_idx" ON "commands" USING btree ("organization_id","location_id","command_kind","status","opened_at");--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_kind_chk" CHECK ("commands"."command_kind" IN ('customer', 'professional_consumption'));--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_owner_consistency_chk" CHECK (("commands"."command_kind" = 'customer' AND "commands"."consumer_professional_profile_id" IS NULL AND ("commands"."customer_profile_id" IS NOT NULL OR "commands"."is_legacy_import" = true)) OR ("commands"."command_kind" = 'professional_consumption' AND "commands"."consumer_professional_profile_id" IS NOT NULL AND "commands"."customer_profile_id" IS NULL));--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_global_surcharge_reason_chk" CHECK ("commands"."global_surcharge_cents" = 0 OR ("commands"."global_surcharge_reason" IS NOT NULL AND length(btrim("commands"."global_surcharge_reason")) >= 3));--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_amounts_non_negative_chk" CHECK ("commands"."global_discount_cents" >= 0 AND "commands"."global_surcharge_cents" >= 0 AND "commands"."subtotal_services_cents" >= 0 AND "commands"."subtotal_products_cents" >= 0 AND "commands"."subtotal_tips_cents" >= 0 AND "commands"."item_discounts_cents" >= 0 AND "commands"."gross_subtotal_cents" >= 0 AND "commands"."total_discount_cents" >= 0 AND "commands"."net_total_cents" >= 0);--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_totals_equation_chk" CHECK ("commands"."gross_subtotal_cents" = "commands"."subtotal_services_cents" + "commands"."subtotal_products_cents" + "commands"."subtotal_tips_cents" AND "commands"."total_discount_cents" = "commands"."item_discounts_cents" + "commands"."global_discount_cents" AND "commands"."net_total_cents" = "commands"."gross_subtotal_cents" + "commands"."global_surcharge_cents" - "commands"."total_discount_cents");--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_legacy_pending_zero_debt_chk" CHECK ("commission_entries"."status" <> 'legacy_pending_reconciliation' OR ("commission_entries"."due_cents" = 0 AND "commission_entries"."forecast_cents" = 0 AND "commission_entries"."payout_id" IS NULL));--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_status_chk" CHECK ("commission_entries"."status" IN ('forecast', 'due', 'settled', 'adjusted', 'reversed', 'legacy_pending_reconciliation'));--> statement-breakpoint
ALTER TABLE "legacy_entity_mappings" ADD CONSTRAINT "legacy_mappings_entity_type_chk" CHECK ("legacy_entity_mappings"."entity_type" IN ('person', 'customer_profile', 'staff_member', 'professional_profile', 'service', 'product', 'payment_method', 'commission_rule', 'package_definition', 'combo_definition', 'package_sale', 'command', 'command_item', 'command_payment', 'commission_entry', 'legacy_fiscal_document'));--> statement-breakpoint
ALTER TABLE "legacy_entity_mappings" ADD CONSTRAINT "legacy_mappings_dataset_chk" CHECK ("legacy_entity_mappings"."source_dataset" IN ('customers_active', 'customers_removed', 'professionals_active', 'professionals_removed', 'services', 'services_removed_from_history', 'products_catalog', 'products_removed_from_history', 'payment_methods_base', 'packages_catalog', 'combos_catalog', 'package_sales', 'commands_customers', 'commands_professionals', 'command_items', 'command_payments', 'commissions_history', 'fiscal_emissions_history'));--> statement-breakpoint
ALTER TABLE "legacy_migration_batches" ADD CONSTRAINT "legacy_batches_kind_chk" CHECK ("legacy_migration_batches"."batch_kind" IN ('base_05a', 'base_05a_r2', 'customers_active', 'customers_removed', 'professionals_active', 'professionals_removed', 'services', 'products_catalog', 'packages_catalog', 'combos_catalog', 'package_sales', 'history_05b', 'delta_05c'));--> statement-breakpoint
ALTER TABLE "legacy_staging_records" ADD CONSTRAINT "legacy_staging_dataset_chk" CHECK ("legacy_staging_records"."dataset" IN ('customers_active', 'customers_removed', 'professionals_active', 'professionals_removed', 'services', 'services_removed_from_history', 'products_catalog', 'products_removed_from_history', 'payment_methods_base', 'packages_catalog', 'combos_catalog', 'package_sales', 'commands_customers', 'commands_professionals', 'command_items', 'command_payments', 'commissions_history', 'fiscal_emissions_history'));--> statement-breakpoint
ALTER TABLE "legacy_staging_records" ADD CONSTRAINT "legacy_staging_entity_type_chk" CHECK ("legacy_staging_records"."entity_type" IN ('person', 'customer_profile', 'staff_member', 'professional_profile', 'service', 'product', 'payment_method', 'commission_rule', 'package_definition', 'combo_definition', 'package_sale', 'command', 'command_item', 'command_payment', 'commission_entry', 'legacy_fiscal_document'));
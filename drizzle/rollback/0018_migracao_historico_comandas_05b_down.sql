-- Rollback revisado da migration 0018_migracao_historico_comandas_05b.sql
-- Reverte exclusivamente legacy_fiscal_documents e extensões 05B em commands, commission_entries e tabelas de migração.
DROP TABLE IF EXISTS "legacy_fiscal_documents";

ALTER TABLE "legacy_staging_records" DROP CONSTRAINT IF EXISTS "legacy_staging_entity_type_chk";
ALTER TABLE "legacy_staging_records" DROP CONSTRAINT IF EXISTS "legacy_staging_dataset_chk";
ALTER TABLE "legacy_migration_batches" DROP CONSTRAINT IF EXISTS "legacy_batches_kind_chk";
ALTER TABLE "legacy_entity_mappings" DROP CONSTRAINT IF EXISTS "legacy_mappings_dataset_chk";
ALTER TABLE "legacy_entity_mappings" DROP CONSTRAINT IF EXISTS "legacy_mappings_entity_type_chk";

ALTER TABLE "legacy_staging_records" ADD CONSTRAINT "legacy_staging_dataset_chk" CHECK ("legacy_staging_records"."dataset" IN ('customers_active', 'customers_removed', 'professionals_active', 'professionals_removed', 'services', 'packages_catalog', 'combos_catalog', 'package_sales'));
ALTER TABLE "legacy_staging_records" ADD CONSTRAINT "legacy_staging_entity_type_chk" CHECK ("legacy_staging_records"."entity_type" IN ('person', 'customer_profile', 'staff_member', 'professional_profile', 'service', 'commission_rule', 'package_definition', 'combo_definition', 'package_sale'));
ALTER TABLE "legacy_migration_batches" ADD CONSTRAINT "legacy_batches_kind_chk" CHECK ("legacy_migration_batches"."batch_kind" IN ('base_05a', 'customers_active', 'customers_removed', 'professionals_active', 'professionals_removed', 'services', 'packages_catalog', 'combos_catalog', 'package_sales'));
ALTER TABLE "legacy_entity_mappings" ADD CONSTRAINT "legacy_mappings_entity_type_chk" CHECK ("legacy_entity_mappings"."entity_type" IN ('person', 'customer_profile', 'staff_member', 'professional_profile', 'service', 'commission_rule', 'package_definition', 'combo_definition', 'package_sale'));
ALTER TABLE "legacy_entity_mappings" ADD CONSTRAINT "legacy_mappings_dataset_chk" CHECK ("legacy_entity_mappings"."source_dataset" IN ('customers_active', 'customers_removed', 'professionals_active', 'professionals_removed', 'services', 'packages_catalog', 'combos_catalog', 'package_sales'));

ALTER TABLE "commission_entries" DROP CONSTRAINT IF EXISTS "commission_entries_legacy_pending_zero_debt_chk";
ALTER TABLE "commission_entries" DROP CONSTRAINT IF EXISTS "commission_entries_status_chk";
ALTER TABLE "commission_entries" DROP COLUMN IF EXISTS "legacy_paid_flag";
ALTER TABLE "commission_entries" DROP COLUMN IF EXISTS "is_legacy_import";
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_status_chk" CHECK ("commission_entries"."status" IN ('forecast', 'due', 'settled', 'adjusted', 'reversed'));

DROP INDEX IF EXISTS "commands_org_loc_kind_status_idx";
DROP INDEX IF EXISTS "commands_org_legacy_code_uidx";
ALTER TABLE "commands" DROP CONSTRAINT IF EXISTS "commands_org_consumer_prof_fk";
ALTER TABLE "commands" DROP CONSTRAINT IF EXISTS "commands_kind_chk";
ALTER TABLE "commands" DROP CONSTRAINT IF EXISTS "commands_owner_consistency_chk";
ALTER TABLE "commands" DROP CONSTRAINT IF EXISTS "commands_global_surcharge_reason_chk";
ALTER TABLE "commands" DROP CONSTRAINT IF EXISTS "commands_amounts_non_negative_chk";
ALTER TABLE "commands" DROP CONSTRAINT IF EXISTS "commands_totals_equation_chk";
ALTER TABLE "commands" DROP COLUMN IF EXISTS "global_surcharge_reason";
ALTER TABLE "commands" DROP COLUMN IF EXISTS "global_surcharge_cents";
ALTER TABLE "commands" DROP COLUMN IF EXISTS "legacy_command_code";
ALTER TABLE "commands" DROP COLUMN IF EXISTS "is_legacy_import";
ALTER TABLE "commands" DROP COLUMN IF EXISTS "consumer_professional_profile_id";
ALTER TABLE "commands" DROP COLUMN IF EXISTS "command_kind";
ALTER TABLE "commands" ALTER COLUMN "customer_profile_id" SET NOT NULL;
ALTER TABLE "commands" ADD CONSTRAINT "commands_amounts_non_negative_chk" CHECK ("commands"."global_discount_cents" >= 0 AND "commands"."subtotal_services_cents" >= 0 AND "commands"."subtotal_products_cents" >= 0 AND "commands"."subtotal_tips_cents" >= 0 AND "commands"."item_discounts_cents" >= 0 AND "commands"."gross_subtotal_cents" >= 0 AND "commands"."total_discount_cents" >= 0 AND "commands"."net_total_cents" >= 0);
ALTER TABLE "commands" ADD CONSTRAINT "commands_totals_equation_chk" CHECK ("commands"."gross_subtotal_cents" = "commands"."subtotal_services_cents" + "commands"."subtotal_products_cents" + "commands"."subtotal_tips_cents" AND "commands"."total_discount_cents" = "commands"."item_discounts_cents" + "commands"."global_discount_cents" AND "commands"."net_total_cents" = "commands"."gross_subtotal_cents" - "commands"."total_discount_cents");

DELETE FROM "drizzle"."__drizzle_migrations"
WHERE "id" = (SELECT max("id") FROM "drizzle"."__drizzle_migrations")
  AND (SELECT count(*) FROM "drizzle"."__drizzle_migrations") >= 19;

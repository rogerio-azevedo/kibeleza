-- Rollback revisado da migration 0019_virada_operacional_05c.sql
-- Reverte exclusivamente extensões aditivas 05C em appointments, professional_schedule_exceptions e tabelas de migração.
ALTER TABLE "legacy_staging_records" DROP CONSTRAINT IF EXISTS "legacy_staging_entity_type_chk";
ALTER TABLE "legacy_staging_records" DROP CONSTRAINT IF EXISTS "legacy_staging_dataset_chk";
ALTER TABLE "legacy_migration_batches" DROP CONSTRAINT IF EXISTS "legacy_batches_kind_chk";
ALTER TABLE "legacy_entity_mappings" DROP CONSTRAINT IF EXISTS "legacy_mappings_dataset_chk";
ALTER TABLE "legacy_entity_mappings" DROP CONSTRAINT IF EXISTS "legacy_mappings_entity_type_chk";

ALTER TABLE "legacy_staging_records" ADD CONSTRAINT "legacy_staging_dataset_chk" CHECK ("legacy_staging_records"."dataset" IN ('customers_active', 'customers_removed', 'professionals_active', 'professionals_removed', 'services', 'services_removed_from_history', 'products_catalog', 'products_removed_from_history', 'payment_methods_base', 'packages_catalog', 'combos_catalog', 'package_sales', 'commands_customers', 'commands_professionals', 'command_items', 'command_payments', 'commissions_history', 'fiscal_emissions_history'));
ALTER TABLE "legacy_staging_records" ADD CONSTRAINT "legacy_staging_entity_type_chk" CHECK ("legacy_staging_records"."entity_type" IN ('person', 'customer_profile', 'staff_member', 'professional_profile', 'service', 'product', 'payment_method', 'commission_rule', 'package_definition', 'combo_definition', 'package_sale', 'command', 'command_item', 'command_payment', 'commission_entry', 'legacy_fiscal_document'));
ALTER TABLE "legacy_migration_batches" ADD CONSTRAINT "legacy_batches_kind_chk" CHECK ("legacy_migration_batches"."batch_kind" IN ('base_05a', 'base_05a_r2', 'customers_active', 'customers_removed', 'professionals_active', 'professionals_removed', 'services', 'products_catalog', 'packages_catalog', 'combos_catalog', 'package_sales', 'history_05b', 'delta_05c'));
ALTER TABLE "legacy_entity_mappings" ADD CONSTRAINT "legacy_mappings_entity_type_chk" CHECK ("legacy_entity_mappings"."entity_type" IN ('person', 'customer_profile', 'staff_member', 'professional_profile', 'service', 'product', 'payment_method', 'commission_rule', 'package_definition', 'combo_definition', 'package_sale', 'command', 'command_item', 'command_payment', 'commission_entry', 'legacy_fiscal_document'));
ALTER TABLE "legacy_entity_mappings" ADD CONSTRAINT "legacy_mappings_dataset_chk" CHECK ("legacy_entity_mappings"."source_dataset" IN ('customers_active', 'customers_removed', 'professionals_active', 'professionals_removed', 'services', 'services_removed_from_history', 'products_catalog', 'products_removed_from_history', 'payment_methods_base', 'packages_catalog', 'combos_catalog', 'package_sales', 'commands_customers', 'commands_professionals', 'command_items', 'command_payments', 'commissions_history', 'fiscal_emissions_history'));

ALTER TABLE "appointments" DROP CONSTRAINT IF EXISTS "appointments_legacy_consistency_chk";
DROP INDEX IF EXISTS "appointments_org_legacy_id_uidx";
ALTER TABLE "appointments" DROP COLUMN IF EXISTS "legacy_exception_flags";
ALTER TABLE "appointments" DROP COLUMN IF EXISTS "legacy_package_ref";
ALTER TABLE "appointments" DROP COLUMN IF EXISTS "legacy_command_item_id";
ALTER TABLE "appointments" DROP COLUMN IF EXISTS "legacy_command_code";
ALTER TABLE "appointments" DROP COLUMN IF EXISTS "legacy_appointment_id";
ALTER TABLE "appointments" DROP COLUMN IF EXISTS "is_legacy_import";

ALTER TABLE "professional_schedule_exceptions" DROP CONSTRAINT IF EXISTS "prof_exceptions_legacy_consistency_chk";
DROP INDEX IF EXISTS "prof_exceptions_org_legacy_id_uidx";
ALTER TABLE "professional_schedule_exceptions" DROP COLUMN IF EXISTS "legacy_exception_id";
ALTER TABLE "professional_schedule_exceptions" DROP COLUMN IF EXISTS "is_legacy_import";

DELETE FROM "drizzle"."__drizzle_migrations"
WHERE "id" = (SELECT max("id") FROM "drizzle"."__drizzle_migrations")
  AND (SELECT count(*) FROM "drizzle"."__drizzle_migrations") >= 20;

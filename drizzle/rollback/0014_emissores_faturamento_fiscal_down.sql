-- Rollback revisado da migration 0014_emissores_faturamento_fiscal.sql
-- Reverte exclusivamente as tabelas e permissões aditivas do Plano 04G.
DROP TABLE IF EXISTS "fiscal_notifications";
DROP TABLE IF EXISTS "fiscal_artifacts";
DROP TABLE IF EXISTS "fiscal_events";
DROP TABLE IF EXISTS "fiscal_attempts";
DROP TABLE IF EXISTS "fiscal_jobs";
DROP TABLE IF EXISTS "fiscal_document_items";
DROP TABLE IF EXISTS "fiscal_documents";
DROP TABLE IF EXISTS "fiscal_sequences";
DROP TABLE IF EXISTS "fiscal_product_profiles";
DROP TABLE IF EXISTS "fiscal_service_profiles";
DROP TABLE IF EXISTS "fiscal_certificates";
DROP TABLE IF EXISTS "fiscal_issuer_locations";
DROP TABLE IF EXISTS "fiscal_issuers";

DELETE FROM "tenant_access_profile_permissions"
WHERE "permission_code" IN (
  'fiscal:view',
  'fiscal:issuers_manage',
  'fiscal:tax_config_manage',
  'fiscal:emit',
  'fiscal:reprocess',
  'fiscal:cancel'
);
DELETE FROM "role_permissions"
WHERE "permission_code" IN (
  'fiscal:view',
  'fiscal:issuers_manage',
  'fiscal:tax_config_manage',
  'fiscal:emit',
  'fiscal:reprocess',
  'fiscal:cancel'
);
DELETE FROM "permissions"
WHERE "code" IN (
  'fiscal:view',
  'fiscal:issuers_manage',
  'fiscal:tax_config_manage',
  'fiscal:emit',
  'fiscal:reprocess',
  'fiscal:cancel'
);

DELETE FROM "drizzle"."__drizzle_migrations"
WHERE "id" = (SELECT max("id") FROM "drizzle"."__drizzle_migrations")
  AND (SELECT count(*) FROM "drizzle"."__drizzle_migrations") >= 15;

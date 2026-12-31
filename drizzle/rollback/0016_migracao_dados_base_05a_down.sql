-- Rollback revisado da migration 0016_migracao_dados_base_05a.sql
-- Reverte exclusivamente as tabelas e permissões aditivas do Plano 05A.
DROP TABLE IF EXISTS "legacy_staging_records";
DROP TABLE IF EXISTS "legacy_entity_mappings";
DROP TABLE IF EXISTS "legacy_migration_batches";

DELETE FROM "tenant_access_profile_permissions"
WHERE "permission_code" IN (
  'migrations:view',
  'migrations:manage'
);
DELETE FROM "role_permissions"
WHERE "permission_code" IN (
  'migrations:view',
  'migrations:manage'
);
DELETE FROM "permissions"
WHERE "code" IN (
  'migrations:view',
  'migrations:manage'
);

DELETE FROM "drizzle"."__drizzle_migrations"
WHERE "id" = (SELECT max("id") FROM "drizzle"."__drizzle_migrations")
  AND (SELECT count(*) FROM "drizzle"."__drizzle_migrations") >= 17;

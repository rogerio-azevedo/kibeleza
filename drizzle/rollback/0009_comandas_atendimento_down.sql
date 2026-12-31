-- Rollback revisado da migration 0009_comandas_atendimento.sql
-- Reverte exclusivamente as tabelas, constraints e permissões aditivas do Plano 04A.
DROP TABLE IF EXISTS "command_history_events";
DROP TABLE IF EXISTS "command_items";
DROP TABLE IF EXISTS "commands";
DROP TABLE IF EXISTS "location_command_counters";
DROP TABLE IF EXISTS "products";

ALTER TABLE "appointments" DROP CONSTRAINT IF EXISTS "appointments_org_id_uq";

DELETE FROM "tenant_access_profile_permissions"
WHERE "permission_code" IN (
  'commands:view',
  'commands:view_own',
  'commands:manage',
  'commands:discount',
  'commands:cancel',
  'products:view',
  'products:manage'
);
DELETE FROM "role_permissions"
WHERE "permission_code" IN (
  'commands:view',
  'commands:view_own',
  'commands:manage',
  'commands:discount',
  'commands:cancel',
  'products:view',
  'products:manage'
);
DELETE FROM "permissions"
WHERE "code" IN (
  'commands:view',
  'commands:view_own',
  'commands:manage',
  'commands:discount',
  'commands:cancel',
  'products:view',
  'products:manage'
);

DELETE FROM "drizzle"."__drizzle_migrations"
WHERE "id" = (SELECT max("id") FROM "drizzle"."__drizzle_migrations")
  AND (SELECT count(*) FROM "drizzle"."__drizzle_migrations") >= 10;

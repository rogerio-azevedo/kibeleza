-- Rollback revisado da migration 0005_servicos_e_disponibilidade.sql
-- Reverte exclusivamente as tabelas e permissões aditivas do Plano 03.
DROP TABLE IF EXISTS "professional_schedule_exceptions";
DROP TABLE IF EXISTS "professional_weekly_schedules";
DROP TABLE IF EXISTS "location_operating_hours";
DROP TABLE IF EXISTS "professional_services";
DROP TABLE IF EXISTS "services";
DROP TABLE IF EXISTS "service_categories";

DELETE FROM "role_permissions" WHERE "permission_code" IN ('services:view', 'services:manage');
DELETE FROM "permissions" WHERE "code" IN ('services:view', 'services:manage');

DELETE FROM "drizzle"."__drizzle_migrations"
WHERE "id" = (SELECT max("id") FROM "drizzle"."__drizzle_migrations")
  AND (SELECT count(*) FROM "drizzle"."__drizzle_migrations") >= 6;

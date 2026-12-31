-- Rollback revisado da migration 0013_retorno_servicos_painel.sql
-- Reverte exclusivamente a coluna aditiva suggested_return_days em services.
ALTER TABLE "services" DROP CONSTRAINT IF EXISTS "services_suggested_return_days_chk";
ALTER TABLE "services" DROP COLUMN IF EXISTS "suggested_return_days";

DELETE FROM "drizzle"."__drizzle_migrations"
WHERE "id" = (SELECT max("id") FROM "drizzle"."__drizzle_migrations")
  AND (SELECT count(*) FROM "drizzle"."__drizzle_migrations") >= 14;

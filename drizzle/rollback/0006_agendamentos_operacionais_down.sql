-- Rollback revisado da migration 0006_agendamentos_operacionais.sql
-- Reverte exclusivamente a tabela aditiva de agendamentos (Plano 03B).
DROP TABLE IF EXISTS "appointments";

DELETE FROM "drizzle"."__drizzle_migrations"
WHERE "id" = (SELECT max("id") FROM "drizzle"."__drizzle_migrations")
  AND (SELECT count(*) FROM "drizzle"."__drizzle_migrations") >= 7;

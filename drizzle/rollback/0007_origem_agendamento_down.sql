-- Rollback revisado da migration 0007_origem_agendamento.sql
ALTER TABLE "appointments" DROP CONSTRAINT IF EXISTS "appointments_booking_source_chk";
ALTER TABLE "appointments" DROP COLUMN IF EXISTS "booking_source";

DELETE FROM "drizzle"."__drizzle_migrations"
WHERE "id" = (SELECT max("id") FROM "drizzle"."__drizzle_migrations")
  AND (SELECT count(*) FROM "drizzle"."__drizzle_migrations") >= 8;

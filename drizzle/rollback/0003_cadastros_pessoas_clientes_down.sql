-- Rollback revisado da migration 0003_cadastros_pessoas_clientes.sql
-- Reverte exclusivamente as tabelas aditivas da Fatia 02A (pessoas, clientes e consentimentos).
DROP TABLE IF EXISTS "customer_communication_consents";
DROP TABLE IF EXISTS "customer_profiles";
DROP TABLE IF EXISTS "persons";

DELETE FROM "drizzle"."__drizzle_migrations"
WHERE "id" = (SELECT max("id") FROM "drizzle"."__drizzle_migrations")
  AND (SELECT count(*) FROM "drizzle"."__drizzle_migrations") >= 4;

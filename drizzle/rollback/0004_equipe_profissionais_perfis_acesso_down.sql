-- Rollback revisado da migration 0004_equipe_profissionais_perfis_acesso.sql
-- Reverte exclusivamente as tabelas aditivas da Fatia 02B.
DROP TABLE IF EXISTS "membership_access_profiles";
DROP TABLE IF EXISTS "tenant_access_profile_permissions";
DROP TABLE IF EXISTS "tenant_access_profiles";
DROP TABLE IF EXISTS "professional_profiles";
DROP TABLE IF EXISTS "staff_location_links";
DROP TABLE IF EXISTS "staff_members";

DELETE FROM "drizzle"."__drizzle_migrations"
WHERE "id" = (SELECT max("id") FROM "drizzle"."__drizzle_migrations")
  AND (SELECT count(*) FROM "drizzle"."__drizzle_migrations") >= 5;

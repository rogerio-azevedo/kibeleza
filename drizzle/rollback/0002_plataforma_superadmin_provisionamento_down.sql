-- Rollback revisado da migration 0002_plataforma_superadmin_provisionamento.sql
-- Reverte apenas as alterações do Plano 01B mantendo o schema base do Plano 01.
ALTER TABLE "invitations" DROP CONSTRAINT IF EXISTS "invitations_initial_location_scope_chk";
ALTER TABLE "invitations" DROP CONSTRAINT IF EXISTS "invitations_org_initial_location_fk";
ALTER TABLE "invitations" DROP COLUMN IF EXISTS "initial_location_id";

UPDATE "organizations" SET "status" = 'inactive' WHERE "status" = 'suspended';
ALTER TABLE "organizations" DROP CONSTRAINT IF EXISTS "organizations_status_chk";
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_status_chk" CHECK ("organizations"."status" IN ('active', 'inactive', 'archived'));
ALTER TABLE "organizations" DROP COLUMN IF EXISTS "suspended_at";

DROP TABLE IF EXISTS "platform_admins";

DELETE FROM "drizzle"."__drizzle_migrations"
WHERE "id" = (SELECT max("id") FROM "drizzle"."__drizzle_migrations")
  AND (SELECT count(*) FROM "drizzle"."__drizzle_migrations") >= 3;

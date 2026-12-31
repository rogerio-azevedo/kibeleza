-- Rollback revisado da migration 0017_pendencias_cadastro_legado_05a.sql
-- Reverte exclusivamente a tabela person_registration_pendings e contact_status em persons.
DROP TABLE IF EXISTS "person_registration_pendings";

ALTER TABLE "persons" DROP CONSTRAINT IF EXISTS "persons_phone_contact_consistency_chk";
ALTER TABLE "persons" DROP CONSTRAINT IF EXISTS "persons_contact_status_chk";
ALTER TABLE "persons" DROP CONSTRAINT IF EXISTS "persons_phone_e164_chk";
ALTER TABLE "persons" DROP COLUMN IF EXISTS "contact_status";
ALTER TABLE "persons" ALTER COLUMN "phone_raw" SET NOT NULL;
ALTER TABLE "persons" ALTER COLUMN "phone_e164" SET NOT NULL;
ALTER TABLE "persons" ADD CONSTRAINT "persons_phone_e164_chk" CHECK ("persons"."phone_e164" ~ '^\+[1-9][0-9]{7,14}$');

DELETE FROM "drizzle"."__drizzle_migrations"
WHERE "id" = (SELECT max("id") FROM "drizzle"."__drizzle_migrations")
  AND (SELECT count(*) FROM "drizzle"."__drizzle_migrations") >= 18;

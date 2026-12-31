-- Rollback revisado da migration 0012_comissoes_servicos.sql
-- Reverte exclusivamente as tabelas e permissões aditivas do Plano 04D.
DROP TABLE IF EXISTS "tip_payout_entries";
DROP TABLE IF EXISTS "commission_entries";
DROP TABLE IF EXISTS "commission_payouts";
DROP TABLE IF EXISTS "commission_rules";
DROP TABLE IF EXISTS "organization_commission_settings";

DELETE FROM "tenant_access_profile_permissions"
WHERE "permission_code" IN (
  'commissions:view_own',
  'commissions:view_all',
  'commissions:rules_manage',
  'commissions:payout_manage',
  'commissions:adjust'
);
DELETE FROM "role_permissions"
WHERE "permission_code" IN (
  'commissions:view_own',
  'commissions:view_all',
  'commissions:rules_manage',
  'commissions:payout_manage',
  'commissions:adjust'
);
DELETE FROM "permissions"
WHERE "code" IN (
  'commissions:view_own',
  'commissions:view_all',
  'commissions:rules_manage',
  'commissions:payout_manage',
  'commissions:adjust'
);

DELETE FROM "drizzle"."__drizzle_migrations"
WHERE "id" = (SELECT max("id") FROM "drizzle"."__drizzle_migrations")
  AND (SELECT count(*) FROM "drizzle"."__drizzle_migrations") >= 13;

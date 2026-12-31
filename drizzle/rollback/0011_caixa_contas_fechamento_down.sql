-- Rollback revisado da migration 0011_caixa_contas_fechamento.sql
-- Reverte exclusivamente as tabelas, colunas e permissões aditivas do Plano 04C.
ALTER TABLE "payment_methods" DROP CONSTRAINT IF EXISTS "payment_methods_dest_account_fk";
ALTER TABLE "payment_methods" DROP COLUMN IF EXISTS "destination_account_id";

DROP INDEX IF EXISTS "commands_org_loc_checkout_idem_uidx";
ALTER TABLE "commands" DROP CONSTRAINT IF EXISTS "commands_financial_status_chk";
ALTER TABLE "commands" DROP CONSTRAINT IF EXISTS "commands_refunded_by_user_id_user_id_fk";
ALTER TABLE "commands" DROP COLUMN IF EXISTS "checkout_idempotency_key";
ALTER TABLE "commands" DROP COLUMN IF EXISTS "refund_reason";
ALTER TABLE "commands" DROP COLUMN IF EXISTS "refunded_by_user_id";
ALTER TABLE "commands" DROP COLUMN IF EXISTS "refunded_at";
ALTER TABLE "commands" DROP COLUMN IF EXISTS "financial_status";

DROP TABLE IF EXISTS "financial_settlements";
DROP TABLE IF EXISTS "ledger_entries";
DROP TABLE IF EXISTS "payables";
DROP TABLE IF EXISTS "receivables";
DROP TABLE IF EXISTS "cash_sessions";
DROP TABLE IF EXISTS "expense_categories";
DROP TABLE IF EXISTS "financial_accounts";

DELETE FROM "tenant_access_profile_permissions"
WHERE "permission_code" IN (
  'commands:close',
  'commands:refund',
  'cash:operate',
  'cash:manage',
  'finance:view',
  'finance:manage',
  'finance:transfer'
);
DELETE FROM "role_permissions"
WHERE "permission_code" IN (
  'commands:close',
  'commands:refund',
  'cash:operate',
  'cash:manage',
  'finance:view',
  'finance:manage',
  'finance:transfer'
);
DELETE FROM "permissions"
WHERE "code" IN (
  'commands:close',
  'commands:refund',
  'cash:operate',
  'cash:manage',
  'finance:view',
  'finance:manage',
  'finance:transfer'
);

DELETE FROM "drizzle"."__drizzle_migrations"
WHERE "id" = (SELECT max("id") FROM "drizzle"."__drizzle_migrations")
  AND (SELECT count(*) FROM "drizzle"."__drizzle_migrations") >= 12;

-- Rollback revisado da migration 0010_configuracao_pagamentos.sql
-- Reverte exclusivamente as tabelas e permissões aditivas do Plano 04B.
DROP TABLE IF EXISTS "command_payment_installments";
DROP TABLE IF EXISTS "command_payments";
DROP TABLE IF EXISTS "payment_method_rules";
DROP TABLE IF EXISTS "payment_methods";

DELETE FROM "tenant_access_profile_permissions"
WHERE "permission_code" IN (
  'payments:config_view',
  'payments:config_manage',
  'payments:record',
  'payments:credit_sale',
  'payments:reverse'
);
DELETE FROM "role_permissions"
WHERE "permission_code" IN (
  'payments:config_view',
  'payments:config_manage',
  'payments:record',
  'payments:credit_sale',
  'payments:reverse'
);
DELETE FROM "permissions"
WHERE "code" IN (
  'payments:config_view',
  'payments:config_manage',
  'payments:record',
  'payments:credit_sale',
  'payments:reverse'
);

DELETE FROM "drizzle"."__drizzle_migrations"
WHERE "id" = (SELECT max("id") FROM "drizzle"."__drizzle_migrations")
  AND (SELECT count(*) FROM "drizzle"."__drizzle_migrations") >= 11;

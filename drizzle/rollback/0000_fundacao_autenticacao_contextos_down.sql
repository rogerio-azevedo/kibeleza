-- Rollback revisado da migration 0000_fundacao_autenticacao_contextos.sql
-- Ordem reversa respeitando todas as chaves estrangeiras.
DROP TABLE IF EXISTS "audit_events";
DROP TABLE IF EXISTS "invitations";
DROP TABLE IF EXISTS "role_assignments";
DROP TABLE IF EXISTS "memberships";
DROP TABLE IF EXISTS "role_permissions";
DROP TABLE IF EXISTS "permissions";
DROP TABLE IF EXISTS "roles";
DROP TABLE IF EXISTS "locations";
DROP TABLE IF EXISTS "organizations";
DROP TABLE IF EXISTS "rate_limit";
DROP TABLE IF EXISTS "verification";
DROP TABLE IF EXISTS "account";
DROP TABLE IF EXISTS "session";
DROP TABLE IF EXISTS "user";
DROP TABLE IF EXISTS "drizzle"."__drizzle_migrations";
DROP SCHEMA IF EXISTS "drizzle";

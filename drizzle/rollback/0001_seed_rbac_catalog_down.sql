-- Rollback revisado da migration 0001_seed_rbac_catalog.sql
-- Remove apenas o catálogo inicial caso ainda não existam atribuições/convites dependentes.
DELETE FROM "role_permissions"
WHERE "role_code" IN ('proprietario', 'gestor', 'recepcionista', 'profissional');

DELETE FROM "permissions"
WHERE "code" IN (
  'org:view',
  'org:manage',
  'locations:view',
  'locations:manage',
  'operations:view',
  'memberships:view',
  'memberships:manage',
  'invitations:view',
  'invitations:manage',
  'audit:view',
  'clients:view',
  'clients:manage',
  'team:view',
  'team:manage',
  'compensation:view',
  'schedule:view',
  'schedule:manage',
  'schedule:view_own',
  'profile:view_own'
);

DELETE FROM "roles"
WHERE "code" IN ('proprietario', 'gestor', 'recepcionista', 'profissional');

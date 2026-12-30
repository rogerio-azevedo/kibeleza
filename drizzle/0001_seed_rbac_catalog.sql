-- Catálogo inicial de papéis e permissões do MVP (Plano 01).
-- Idempotente: seguro para reexecução em bancos isolados.

INSERT INTO "roles" ("code", "name", "description", "scope_level", "hierarchy_rank") VALUES
  ('proprietario', 'Proprietário', 'Administração da organização e das unidades explicitamente concedidas; pode convidar gestores e equipe.', 'both', 100),
  ('gestor', 'Gestor', 'Opera unidade(s) delegadas, equipe e convites operacionais dentro do escopo autorizado.', 'location', 60),
  ('recepcionista', 'Recepcionista', 'Operação de recepção, clientes e agenda operacional sem administração de permissões nem acesso a remuneração.', 'location', 30),
  ('profissional', 'Profissional', 'Acesso opcional à própria rotina operacional e cadastro, sem visão de equipe ou financeiro.', 'location', 20)
ON CONFLICT ("code") DO UPDATE SET
  "name" = EXCLUDED."name",
  "description" = EXCLUDED."description",
  "scope_level" = EXCLUDED."scope_level",
  "hierarchy_rank" = EXCLUDED."hierarchy_rank";
--> statement-breakpoint
INSERT INTO "permissions" ("code", "description") VALUES
  ('org:view', 'Visualizar visão geral e unidades da organização'),
  ('org:manage', 'Administrar configurações da organização'),
  ('locations:view', 'Visualizar unidades da organização'),
  ('locations:manage', 'Criar e administrar unidades da organização'),
  ('operations:view', 'Acessar a área operacional da unidade'),
  ('memberships:view', 'Visualizar vínculos de acesso no escopo autorizado'),
  ('memberships:manage', 'Gerenciar e revogar vínculos no escopo autorizado'),
  ('invitations:view', 'Visualizar convites no escopo autorizado'),
  ('invitations:manage', 'Emitir e revogar convites respeitando limites de delegação'),
  ('audit:view', 'Visualizar registros de auditoria no escopo autorizado'),
  ('clients:view', 'Visualizar cadastros de clientes da unidade'),
  ('clients:manage', 'Criar e atualizar clientes da unidade'),
  ('team:view', 'Visualizar equipe operacional da unidade'),
  ('team:manage', 'Gerenciar equipe operacional da unidade'),
  ('compensation:view', 'Visualizar dados de remuneração e comissões'),
  ('schedule:view', 'Visualizar agenda da unidade'),
  ('schedule:manage', 'Gerenciar agenda da unidade'),
  ('schedule:view_own', 'Visualizar a própria agenda operacional'),
  ('profile:view_own', 'Visualizar o próprio cadastro operacional')
ON CONFLICT ("code") DO UPDATE SET
  "description" = EXCLUDED."description";
--> statement-breakpoint
INSERT INTO "role_permissions" ("role_code", "permission_code") VALUES
  -- Proprietário
  ('proprietario', 'org:view'),
  ('proprietario', 'org:manage'),
  ('proprietario', 'locations:view'),
  ('proprietario', 'locations:manage'),
  ('proprietario', 'operations:view'),
  ('proprietario', 'memberships:view'),
  ('proprietario', 'memberships:manage'),
  ('proprietario', 'invitations:view'),
  ('proprietario', 'invitations:manage'),
  ('proprietario', 'audit:view'),
  ('proprietario', 'clients:view'),
  ('proprietario', 'clients:manage'),
  ('proprietario', 'team:view'),
  ('proprietario', 'team:manage'),
  ('proprietario', 'compensation:view'),
  ('proprietario', 'schedule:view'),
  ('proprietario', 'schedule:manage'),
  ('proprietario', 'profile:view_own'),
  -- Gestor
  ('gestor', 'locations:view'),
  ('gestor', 'operations:view'),
  ('gestor', 'memberships:view'),
  ('gestor', 'memberships:manage'),
  ('gestor', 'invitations:view'),
  ('gestor', 'invitations:manage'),
  ('gestor', 'audit:view'),
  ('gestor', 'clients:view'),
  ('gestor', 'clients:manage'),
  ('gestor', 'team:view'),
  ('gestor', 'team:manage'),
  ('gestor', 'schedule:view'),
  ('gestor', 'schedule:manage'),
  ('gestor', 'profile:view_own'),
  -- Recepcionista
  ('recepcionista', 'operations:view'),
  ('recepcionista', 'clients:view'),
  ('recepcionista', 'clients:manage'),
  ('recepcionista', 'schedule:view'),
  ('recepcionista', 'schedule:manage'),
  ('recepcionista', 'profile:view_own'),
  -- Profissional
  ('profissional', 'operations:view'),
  ('profissional', 'schedule:view_own'),
  ('profissional', 'profile:view_own')
ON CONFLICT ("role_code", "permission_code") DO NOTHING;

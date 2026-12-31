-- Portal profissional: autorização de criação restrita ao próprio cadastro, sem concessão de schedule:manage.
INSERT INTO "permissions" ("code", "description")
VALUES ('schedule:book_own', 'Agendar cliente existente exclusivamente no próprio perfil profissional e unidade')
ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint
INSERT INTO "role_permissions" ("role_code", "permission_code")
VALUES ('profissional', 'schedule:book_own'), ('profissional', 'commissions:view_own')
ON CONFLICT ("role_code", "permission_code") DO NOTHING;

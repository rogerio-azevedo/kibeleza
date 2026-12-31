-- Retira apenas os grants adicionados ao papel padrão, mantendo cadastros e movimentos.
DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM drizzle.__drizzle_migrations WHERE id=(SELECT max(id) FROM drizzle.__drizzle_migrations) AND hash='65004e15f6a9ef356ac6625959eec3d3746b5142202d3281271175956d680b43') THEN
    RAISE EXCEPTION 'Rollback 0024 bloqueado: migration posterior ou hash divergente.';
  END IF;
END $$;
DELETE FROM "role_permissions"
WHERE "role_code" = 'profissional'
  AND "permission_code" IN ('schedule:book_own', 'commissions:view_own');
DELETE FROM "permissions" WHERE "code" = 'schedule:book_own';
DELETE FROM drizzle.__drizzle_migrations WHERE id=(SELECT max(id) FROM drizzle.__drizzle_migrations) AND hash='65004e15f6a9ef356ac6625959eec3d3746b5142202d3281271175956d680b43';

-- Rollback 0027; preserve associações e verifique hash da última migration.
-- A associação persistida não pode ser descartada em silêncio.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM invitations WHERE professional_profile_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Existem convites profissionais associados; preserve a coluna e use rollback de código';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM drizzle.__drizzle_migrations WHERE id=(SELECT max(id) FROM drizzle.__drizzle_migrations) AND hash='f5124da2286e56f46ea67b1ee6774c6e5785962ee237fcb1c29b3090b63d02a0') THEN
    RAISE EXCEPTION 'Rollback convite profissional bloqueado: migration posterior ou hash divergente.';
  END IF;
END $$;
ALTER TABLE invitations DROP CONSTRAINT invitations_professional_scope_chk;
DROP INDEX invitations_pending_professional_uidx;
ALTER TABLE invitations DROP CONSTRAINT invitations_org_professional_fk;
ALTER TABLE invitations DROP COLUMN professional_profile_id;
DELETE FROM drizzle.__drizzle_migrations WHERE id=(SELECT max(id) FROM drizzle.__drizzle_migrations) AND hash='f5124da2286e56f46ea67b1ee6774c6e5785962ee237fcb1c29b3090b63d02a0';

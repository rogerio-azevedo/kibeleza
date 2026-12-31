-- Rollback seguro da migração 0025 (Plano 04K - condições comerciais especiais).
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM drizzle.__drizzle_migrations
    WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations)
      AND hash = '6e746f08a0f0093ce261f5355977b43b4edd0f2ade36d34c93a175483def3963'
  ) THEN
    RAISE EXCEPTION 'Rollback 0025 bloqueado: migration posterior ou hash divergente.';
  END IF;
  IF EXISTS (SELECT 1 FROM "person_commercial_conditions")
     OR EXISTS (SELECT 1 FROM "person_commercial_condition_revisions")
     OR EXISTS (SELECT 1 FROM "command_items" WHERE "commercial_condition_mode" <> 'none')
     OR EXISTS (SELECT 1 FROM "commission_entries" WHERE "commercial_condition_mode" <> 'none') THEN
    RAISE EXCEPTION 'Rollback 0025 bloqueado: existem registros de condições comerciais ativos.';
  END IF;
END $$;
DELETE FROM "role_permissions"
WHERE "permission_code" = 'commercial_conditions:manage';
DELETE FROM "permissions"
WHERE "code" = 'commercial_conditions:manage';
ALTER TABLE "commission_entries"
  DROP CONSTRAINT IF EXISTS "commission_entries_commercial_bps_chk",
  DROP CONSTRAINT IF EXISTS "commission_entries_commercial_mode_chk",
  DROP CONSTRAINT IF EXISTS "commission_entries_org_comm_rev_fk",
  DROP COLUMN IF EXISTS "commercial_salon_share_cents",
  DROP COLUMN IF EXISTS "commercial_effective_commission_bps",
  DROP COLUMN IF EXISTS "commercial_original_commission_cents",
  DROP COLUMN IF EXISTS "commercial_commission_only_snapshot",
  DROP COLUMN IF EXISTS "commercial_discount_bps_snapshot",
  DROP COLUMN IF EXISTS "commercial_condition_revision_id",
  DROP COLUMN IF EXISTS "commercial_condition_mode";
ALTER TABLE "command_items"
  DROP CONSTRAINT IF EXISTS "command_items_commercial_amounts_chk",
  DROP CONSTRAINT IF EXISTS "command_items_commercial_bps_chk",
  DROP CONSTRAINT IF EXISTS "command_items_commercial_mode_chk",
  DROP CONSTRAINT IF EXISTS "command_items_org_comm_cond_rev_fk",
  DROP CONSTRAINT IF EXISTS "command_items_org_comm_cond_fk",
  DROP COLUMN IF EXISTS "commercial_pricing_snapshot",
  DROP COLUMN IF EXISTS "commercial_salon_share_cents",
  DROP COLUMN IF EXISTS "commercial_effective_commission_bps",
  DROP COLUMN IF EXISTS "commercial_executor_commission_cents",
  DROP COLUMN IF EXISTS "commercial_original_commission_cents",
  DROP COLUMN IF EXISTS "commercial_rule_version_snapshot",
  DROP COLUMN IF EXISTS "commercial_rule_id_snapshot",
  DROP COLUMN IF EXISTS "commercial_commission_only_snapshot",
  DROP COLUMN IF EXISTS "commercial_discount_bps_snapshot",
  DROP COLUMN IF EXISTS "commercial_condition_version",
  DROP COLUMN IF EXISTS "commercial_condition_revision_id",
  DROP COLUMN IF EXISTS "commercial_condition_id",
  DROP COLUMN IF EXISTS "commercial_condition_mode";
DROP TABLE IF EXISTS "person_commercial_condition_revisions";
DROP TABLE IF EXISTS "person_commercial_conditions";
DELETE FROM drizzle.__drizzle_migrations
WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations)
  AND hash = '6e746f08a0f0093ce261f5355977b43b4edd0f2ade36d34c93a175483def3963';

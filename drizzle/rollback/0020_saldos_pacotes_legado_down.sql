-- DDL down-only: use only on verified empty schema after authorized data rollback.
-- Do not drop any applied opening balance or orphan its official mappings.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM legacy_package_balances)
     OR EXISTS (SELECT 1 FROM legacy_package_catalog)
     OR EXISTS (SELECT 1 FROM legacy_entity_mappings WHERE target_table IN ('legacy_package_balances','legacy_package_catalog') AND target_entity_id IS NOT NULL)
     OR NOT EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE id=(SELECT max(id) FROM drizzle.__drizzle_migrations) AND hash='16103964677f8ce77489fe6126937967afe16596d3d1dd6a65a4153ba6125ab3')
  THEN
    RAISE EXCEPTION 'Rollback 0020 bloqueado: saldos/mapeamentos presentes ou migração não é a última aplicada';
  END IF;
END $$;
DROP TABLE legacy_package_balances;
DROP TABLE legacy_package_catalog;
DELETE FROM drizzle.__drizzle_migrations
WHERE id=(SELECT max(id) FROM drizzle.__drizzle_migrations)
AND hash='16103964677f8ce77489fe6126937967afe16596d3d1dd6a65a4153ba6125ab3';

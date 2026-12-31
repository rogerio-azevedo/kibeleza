DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM package_paid_allocations) OR EXISTS(SELECT 1 FROM package_session_value_snapshots) OR NOT EXISTS(SELECT 1 FROM drizzle.__drizzle_migrations WHERE id=(SELECT max(id) FROM drizzle.__drizzle_migrations) AND hash='ed761665ff35d277089fd2e1a31daeee61114f0884c17d697ebda524f6e6df41') THEN
  RAISE EXCEPTION 'Rollback 0022 bloqueado: alocação/comissão histórica deve ser preservada.';
 END IF;
END $$;
DROP TABLE package_session_value_snapshots;
DROP TABLE package_paid_allocations;
DROP FUNCTION kb_pkg_value_guard();
DELETE FROM drizzle.__drizzle_migrations WHERE id=(SELECT max(id) FROM drizzle.__drizzle_migrations) AND hash='ed761665ff35d277089fd2e1a31daeee61114f0884c17d697ebda524f6e6df41';

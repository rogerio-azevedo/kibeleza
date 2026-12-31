DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM package_session_ledger) OR EXISTS(SELECT 1 FROM package_balance_eligibilities) OR EXISTS(SELECT 1 FROM package_service_compositions) OR NOT EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE id=(SELECT max(id) FROM drizzle.__drizzle_migrations) AND hash='b5bc49a9f07397473225f89704118c2a510295865583b4a9f74b9659e96942d6') THEN
    RAISE EXCEPTION 'Rollback 0021 bloqueado: histórico de pacote deve ser preservado.';
  END IF;
END;
$$;
DROP TABLE package_session_ledger;
DROP TABLE package_balance_eligibilities;
DROP TABLE package_service_compositions;
DROP FUNCTION kb_pkg_ledger_guard();
DROP FUNCTION kb_pkg_eligibility_revocation_only();
DROP FUNCTION kb_pkg_immutable_history();
ALTER TABLE legacy_package_balances DROP CONSTRAINT legacy_pkg_bal_scope_catalog_customer_uq;
ALTER TABLE command_items DROP CONSTRAINT command_items_pkg_service_scope_uq;
ALTER TABLE commands DROP CONSTRAINT commands_pkg_customer_scope_uq;
DELETE FROM drizzle.__drizzle_migrations WHERE id=(SELECT max(id) FROM drizzle.__drizzle_migrations) AND hash='b5bc49a9f07397473225f89704118c2a510295865583b4a9f74b9659e96942d6';

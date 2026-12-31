DO $$ BEGIN IF EXISTS(SELECT 1 FROM package_contract_openings) OR NOT EXISTS(SELECT 1 FROM drizzle.__drizzle_migrations WHERE id=(SELECT max(id) FROM drizzle.__drizzle_migrations) AND hash='d0c93c46432b8ab9cf69fddda08abc9f27785ece3c219f86b7a58f84b903b2d7') THEN RAISE EXCEPTION 'Rollback 0023 bloqueado: abertura contratual deve ser preservada.'; END IF; END $$;
DROP TRIGGER pkg_contract_redeem_completion ON package_session_ledger;
DROP FUNCTION kb_pkg_contract_redeem_completion();
DROP TRIGGER pkg_contract_revision_guard ON package_paid_allocations;
DROP FUNCTION kb_pkg_contract_revision_guard();
DROP TRIGGER pkg_alloc_version_guard ON package_paid_allocations;
DROP FUNCTION kb_pkg_allocation_version_guard();
DROP TABLE package_contract_openings;
DROP FUNCTION kb_pkg_open_guard();
CREATE OR REPLACE FUNCTION kb_pkg_ledger_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE opening integer; used integer; original package_session_ledger%ROWTYPE;
BEGIN
  SELECT remaining_sessions INTO opening FROM legacy_package_balances
    WHERE organization_id=NEW.organization_id AND location_id=NEW.location_id AND id=NEW.balance_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Saldo de pacote não localizado.' USING ERRCODE='check_violation'; END IF;
  SELECT coalesce(sum(CASE WHEN event_type='redeem' THEN sessions ELSE -sessions END),0) INTO used
    FROM package_session_ledger WHERE organization_id=NEW.organization_id AND location_id=NEW.location_id AND balance_id=NEW.balance_id;
  IF NEW.event_type='redeem' THEN
    IF used+NEW.sessions>opening THEN RAISE EXCEPTION 'Saldo insuficiente.' USING ERRCODE='check_violation'; END IF;
    IF NOT EXISTS (SELECT 1 FROM commands c JOIN command_items i ON i.organization_id=c.organization_id AND i.location_id=c.location_id AND i.command_id=c.id
      WHERE c.organization_id=NEW.organization_id AND c.location_id=NEW.location_id AND c.id=NEW.command_id AND c.customer_profile_id=NEW.customer_profile_id
      AND c.command_kind='customer' AND NOT c.is_legacy_import AND c.status IN ('open','ready_for_payment') AND c.financial_status='pending'
      AND i.id=NEW.command_item_id AND i.item_type='service' AND i.service_id=NEW.service_id AND i.status='active' AND i.service_performed
      AND i.quantity=NEW.item_quantity AND i.unit_price_cents=0 AND i.gross_amount_cents=0 AND i.discount_cents=0 AND i.net_amount_cents=0) THEN
      RAISE EXCEPTION 'Item não elegível para resgate sem cobrança.' USING ERRCODE='check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM package_balance_eligibilities e JOIN package_service_compositions c ON c.id=e.composition_id AND c.organization_id=e.organization_id
      WHERE e.id=NEW.eligibility_id AND e.organization_id=NEW.organization_id AND e.location_id=NEW.location_id AND e.revoked_at IS NULL
      AND c.service_units=NEW.service_units_snapshot AND c.sessions_per_redemption=NEW.sessions_per_redemption_snapshot
      AND EXISTS (SELECT 1 FROM legacy_package_balances b JOIN locations l ON l.organization_id=b.organization_id AND l.id=b.location_id
        WHERE b.id=e.balance_id AND b.organization_id=e.organization_id AND b.location_id=e.location_id AND
        ((b.expiry_status='not_reported' AND b.expiry_date IS NULL AND e.expiry_policy='explicit_no_expiry') OR
        (b.expiry_status='reported' AND e.expiry_policy='source_reported' AND b.expiry_date::date >= (clock_timestamp() AT TIME ZONE l.timezone)::date)))) THEN
      RAISE EXCEPTION 'Composição não aprovada.' USING ERRCODE='check_violation';
    END IF;
  ELSE
    SELECT * INTO original FROM package_session_ledger WHERE organization_id=NEW.organization_id AND location_id=NEW.location_id AND id=NEW.reversal_of_id;
    IF NOT FOUND OR original.event_type<>'redeem' OR
      (original.balance_id,original.catalog_id,original.customer_profile_id,original.composition_id,original.eligibility_id,original.service_id,original.command_id,original.command_item_id,original.item_quantity,original.service_units_snapshot,original.sessions_per_redemption_snapshot,original.sessions)
      IS DISTINCT FROM
      (NEW.balance_id,NEW.catalog_id,NEW.customer_profile_id,NEW.composition_id,NEW.eligibility_id,NEW.service_id,NEW.command_id,NEW.command_item_id,NEW.item_quantity,NEW.service_units_snapshot,NEW.sessions_per_redemption_snapshot,NEW.sessions)
      OR used<NEW.sessions OR NOT EXISTS (
      SELECT 1 FROM commands c JOIN command_items i ON i.organization_id=c.organization_id AND i.location_id=c.location_id AND i.command_id=c.id
      WHERE c.organization_id=NEW.organization_id AND c.location_id=NEW.location_id AND c.id=NEW.command_id AND i.id=NEW.command_item_id AND NOT i.service_performed
      AND ((i.status='removed' AND c.status IN ('open','ready_for_payment')) OR c.status='cancelled' OR (c.status='closed' AND c.financial_status='refunded'))
    ) THEN RAISE EXCEPTION 'Estorno não corresponde ao resgate.' USING ERRCODE='check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DELETE FROM drizzle.__drizzle_migrations WHERE id=(SELECT max(id) FROM drizzle.__drizzle_migrations) AND hash='d0c93c46432b8ab9cf69fddda08abc9f27785ece3c219f86b7a58f84b903b2d7';

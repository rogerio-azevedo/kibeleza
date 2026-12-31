CREATE TABLE "package_contract_openings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"balance_id" uuid NOT NULL,
	"catalog_id" uuid NOT NULL,
	"customer_profile_id" uuid NOT NULL,
	"allocation_id" uuid NOT NULL,
	"checked_date" text NOT NULL,
	"source_snapshot" jsonb NOT NULL,
	"discrepancy_reason" text NOT NULL,
	"preview_digest" text NOT NULL,
	"approved_by_user_id" text NOT NULL,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pkg_open_alloc_uq" UNIQUE("organization_id","location_id","allocation_id"),
	CONSTRAINT "pkg_open_evidence_chk" CHECK (length(btrim("package_contract_openings"."discrepancy_reason"))>=8 and length(btrim("package_contract_openings"."approved_by_user_id"))>0 and "package_contract_openings"."preview_digest" ~ '^[a-f0-9]{64}$' and jsonb_typeof("package_contract_openings"."source_snapshot")='object')
);
--> statement-breakpoint
ALTER TABLE "package_contract_openings" ADD CONSTRAINT "pkg_open_alloc_fk" FOREIGN KEY ("organization_id","location_id","allocation_id","balance_id","catalog_id","customer_profile_id") REFERENCES "public"."package_paid_allocations"("organization_id","location_id","id","balance_id","catalog_id","customer_profile_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pkg_open_balance_idx" ON "package_contract_openings" USING btree ("organization_id","location_id","balance_id");
--> statement-breakpoint
CREATE TRIGGER pkg_open_immutable BEFORE UPDATE OR DELETE ON package_contract_openings FOR EACH ROW EXECUTE FUNCTION kb_pkg_immutable_history();
--> statement-breakpoint
CREATE FUNCTION kb_pkg_open_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b legacy_package_balances%ROWTYPE; a package_paid_allocations%ROWTYPE; t integer; u integer; cents bigint; remain bigint;
BEGIN
  SELECT * INTO b FROM legacy_package_balances WHERE organization_id=NEW.organization_id AND location_id=NEW.location_id AND id=NEW.balance_id FOR UPDATE;
  IF NOT FOUND OR b.expiry_status='review_required' OR b.expiry_date IS NOT NULL AND b.expiry_date::date<NEW.checked_date::date OR NEW.checked_date::date>(clock_timestamp() AT TIME ZONE (SELECT timezone FROM locations WHERE organization_id=NEW.organization_id AND id=NEW.location_id))::date THEN
    RAISE EXCEPTION 'Conferência ou validade inválida.' USING ERRCODE='check_violation';
  END IF;
  IF NEW.source_snapshot IS DISTINCT FROM jsonb_build_object('totalSessions',b.total_sessions,'usedSessions',b.used_sessions,'remainingSessions',b.remaining_sessions,'saleValueCents',b.sale_value_cents,'creditCents',b.credit_cents) OR EXISTS(SELECT 1 FROM package_session_ledger WHERE organization_id=NEW.organization_id AND location_id=NEW.location_id AND balance_id=NEW.balance_id) THEN
    RAISE EXCEPTION 'Origem divergente ou saldo em uso.' USING ERRCODE='check_violation';
  END IF;
  SELECT * INTO a FROM package_paid_allocations WHERE organization_id=NEW.organization_id AND location_id=NEW.location_id AND id=NEW.allocation_id;
  IF NOT FOUND OR a.approved_by_user_id<>NEW.approved_by_user_id OR a.version<>(SELECT max(version) FROM package_paid_allocations WHERE organization_id=NEW.organization_id AND location_id=NEW.location_id AND balance_id=NEW.balance_id) OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(a.lines) t(v) WHERE NOT (v ?& ARRAY['serviceId','totalSessions','historicalUsedSessions','netPaidCents','commissionRateBps']) OR (v->>'totalSessions')::integer<=0 OR (v->>'historicalUsedSessions')::integer NOT BETWEEN 0 AND (v->>'totalSessions')::integer OR (v->>'netPaidCents')::integer<0 OR
      ((v->>'netPaidCents')::integer>0 AND (v->>'commissionRateBps')::integer IS DISTINCT FROM 5000) OR
      ((v->>'netPaidCents')::integer=0 AND v->>'commissionRateBps' IS NOT NULL AND (v->>'commissionRateBps')::integer<>0)
  ) OR (SELECT count(DISTINCT v->>'serviceId') FROM jsonb_array_elements(a.lines) t(v))<>jsonb_array_length(a.lines) THEN
    RAISE EXCEPTION 'Alocação contratual inválida.' USING ERRCODE='check_violation';
  END IF;
  SELECT sum((v->>'totalSessions')::integer),sum((v->>'historicalUsedSessions')::integer),sum((v->>'netPaidCents')::integer),sum((v->>'netPaidCents')::integer - (v->>'historicalUsedSessions')::integer*((v->>'netPaidCents')::integer/(v->>'totalSessions')::integer)-least((v->>'historicalUsedSessions')::integer,(v->>'netPaidCents')::integer%(v->>'totalSessions')::integer)) INTO t,u,cents,remain FROM jsonb_array_elements(a.lines) e(v);
  IF (t,u,cents,remain) IS DISTINCT FROM (a.total_sessions,a.historical_used_sessions,a.net_paid_cents::bigint,a.remaining_value_cents::bigint) THEN RAISE EXCEPTION 'Totais contratuais não conciliam.' USING ERRCODE='check_violation'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER pkg_open_guard BEFORE INSERT ON package_contract_openings FOR EACH ROW EXECUTE FUNCTION kb_pkg_open_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION kb_pkg_ledger_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE opening integer; used integer; original package_session_ledger%ROWTYPE; a package_paid_allocations%ROWTYPE; l jsonb; used_service integer;
BEGIN
  SELECT remaining_sessions INTO opening FROM legacy_package_balances
    WHERE organization_id=NEW.organization_id AND location_id=NEW.location_id AND id=NEW.balance_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Saldo de pacote não localizado.' USING ERRCODE='check_violation'; END IF;
  SELECT pa.* INTO a FROM package_paid_allocations pa JOIN package_contract_openings o ON o.allocation_id=pa.id AND o.organization_id=pa.organization_id AND o.location_id=pa.location_id WHERE pa.organization_id=NEW.organization_id AND pa.location_id=NEW.location_id AND pa.balance_id=NEW.balance_id ORDER BY pa.version DESC LIMIT 1;
  IF FOUND THEN
    opening=a.total_sessions-a.historical_used_sessions;
    IF NEW.event_type='redeem' THEN
      SELECT value INTO l FROM jsonb_array_elements(a.lines) WHERE value->>'serviceId'=NEW.service_id::text;
      SELECT coalesce(sum(CASE WHEN event_type='redeem' THEN sessions ELSE -sessions END),0) INTO used_service FROM package_session_ledger WHERE organization_id=NEW.organization_id AND location_id=NEW.location_id AND balance_id=NEW.balance_id AND service_id=NEW.service_id;
      IF l IS NULL OR l->>'commissionRateBps' IS NULL OR used_service<0 OR used_service+NEW.sessions>(l->>'totalSessions')::integer-(l->>'historicalUsedSessions')::integer THEN
        RAISE EXCEPTION 'Saldo ou política contratual do serviço pendente.' USING ERRCODE='check_violation';
      END IF;
    END IF;
  END IF;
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


--> statement-breakpoint
-- Revisions are prohibited after first movement, even after a full reversal.
CREATE FUNCTION kb_pkg_allocation_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM legacy_package_balances WHERE organization_id=NEW.organization_id AND location_id=NEW.location_id AND id=NEW.balance_id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM package_session_ledger WHERE organization_id=NEW.organization_id AND location_id=NEW.location_id AND balance_id=NEW.balance_id) THEN RAISE EXCEPTION 'Alocação imutável após uso.' USING ERRCODE='check_violation'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER pkg_alloc_version_guard BEFORE INSERT ON package_paid_allocations FOR EACH ROW EXECUTE FUNCTION kb_pkg_allocation_version_guard();
--> statement-breakpoint
CREATE FUNCTION kb_pkg_contract_revision_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM package_contract_openings o WHERE o.organization_id=NEW.organization_id AND o.location_id=NEW.location_id AND o.balance_id=NEW.balance_id) AND NOT EXISTS(SELECT 1 FROM package_contract_openings o WHERE o.organization_id=NEW.organization_id AND o.location_id=NEW.location_id AND o.allocation_id=NEW.id) THEN
    RAISE EXCEPTION 'Versão contratual requer abertura correspondente.' USING ERRCODE='check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER pkg_contract_revision_guard AFTER INSERT ON package_paid_allocations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION kb_pkg_contract_revision_guard();
--> statement-breakpoint
CREATE FUNCTION kb_pkg_contract_redeem_completion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.event_type='redeem' AND EXISTS(SELECT 1 FROM package_contract_openings o WHERE o.organization_id=NEW.organization_id AND o.location_id=NEW.location_id AND o.balance_id=NEW.balance_id) AND NOT EXISTS(
    SELECT 1 FROM package_session_value_snapshots v JOIN package_paid_allocations a ON a.id=v.allocation_id AND a.organization_id=v.organization_id AND a.location_id=v.location_id JOIN package_contract_openings o ON o.allocation_id=a.id AND o.organization_id=a.organization_id AND o.location_id=a.location_id
    WHERE v.organization_id=NEW.organization_id AND v.location_id=NEW.location_id AND v.redemption_id=NEW.id AND a.version=(SELECT max(pa.version) FROM package_paid_allocations pa WHERE pa.organization_id=NEW.organization_id AND pa.location_id=NEW.location_id AND pa.balance_id=NEW.balance_id)
  ) THEN RAISE EXCEPTION 'Resgate contratual exige snapshot e comissão na mesma transação.' USING ERRCODE='check_violation'; END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER pkg_contract_redeem_completion AFTER INSERT ON package_session_ledger DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION kb_pkg_contract_redeem_completion();

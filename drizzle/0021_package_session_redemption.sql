CREATE TABLE "package_balance_eligibilities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"balance_id" uuid NOT NULL,
	"catalog_id" uuid NOT NULL,
	"customer_profile_id" uuid NOT NULL,
	"composition_id" uuid NOT NULL,
	"service_id" uuid NOT NULL,
	"expiry_policy" text NOT NULL,
	"evidence" text NOT NULL,
	"approved_by_user_id" text NOT NULL,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by_user_id" text,
	"revocation_reason" text,
	CONSTRAINT "pkg_elig_full_scope_uq" UNIQUE("organization_id","location_id","id","balance_id","catalog_id","customer_profile_id","composition_id","service_id"),
	CONSTRAINT "pkg_elig_expiry_chk" CHECK ("package_balance_eligibilities"."expiry_policy" in ('source_reported','explicit_no_expiry')),
	CONSTRAINT "pkg_elig_evidence_chk" CHECK (length(btrim("package_balance_eligibilities"."evidence"))>=8 and length(btrim("package_balance_eligibilities"."approved_by_user_id"))>0),
	CONSTRAINT "pkg_elig_revoke_chk" CHECK (("package_balance_eligibilities"."revoked_at" is null and "package_balance_eligibilities"."revoked_by_user_id" is null and "package_balance_eligibilities"."revocation_reason" is null) or ("package_balance_eligibilities"."revoked_at" is not null and "package_balance_eligibilities"."revoked_by_user_id" is not null and "package_balance_eligibilities"."revocation_reason" is not null and length(btrim("package_balance_eligibilities"."revoked_by_user_id"))>0 and length(btrim("package_balance_eligibilities"."revocation_reason"))>=8))
);
--> statement-breakpoint
CREATE TABLE "package_service_compositions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"catalog_id" uuid NOT NULL,
	"service_id" uuid NOT NULL,
	"unit" text DEFAULT 'service' NOT NULL,
	"service_units" integer NOT NULL,
	"sessions_per_redemption" integer NOT NULL,
	"evidence" text NOT NULL,
	"approved_by_user_id" text NOT NULL,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pkg_comp_scope_service_uq" UNIQUE("organization_id","location_id","catalog_id","service_id"),
	CONSTRAINT "pkg_comp_full_scope_uq" UNIQUE("organization_id","location_id","id","catalog_id","service_id"),
	CONSTRAINT "pkg_comp_units_chk" CHECK ("package_service_compositions"."unit"='service' and "package_service_compositions"."service_units" between 1 and 100 and "package_service_compositions"."sessions_per_redemption" between 1 and 100),
	CONSTRAINT "pkg_comp_evidence_chk" CHECK (length(btrim("package_service_compositions"."evidence"))>=8 and length(btrim("package_service_compositions"."approved_by_user_id"))>0)
);
--> statement-breakpoint
CREATE TABLE "package_session_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"balance_id" uuid NOT NULL,
	"catalog_id" uuid NOT NULL,
	"customer_profile_id" uuid NOT NULL,
	"composition_id" uuid NOT NULL,
	"eligibility_id" uuid NOT NULL,
	"service_id" uuid NOT NULL,
	"command_id" uuid NOT NULL,
	"command_item_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"reversal_of_id" uuid,
	"item_quantity" integer NOT NULL,
	"service_units_snapshot" integer NOT NULL,
	"sessions_per_redemption_snapshot" integer NOT NULL,
	"sessions" integer NOT NULL,
	"idempotency_key" text NOT NULL,
	"actor_user_id" text NOT NULL,
	"reason" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pkg_ledger_scope_id_uq" UNIQUE("organization_id","location_id","id"),
	CONSTRAINT "pkg_ledger_org_key_uq" UNIQUE("organization_id","idempotency_key"),
	CONSTRAINT "pkg_ledger_event_chk" CHECK (("package_session_ledger"."event_type"='redeem' and "package_session_ledger"."reversal_of_id" is null) or ("package_session_ledger"."event_type"='reverse' and "package_session_ledger"."reversal_of_id" is not null and "package_session_ledger"."reversal_of_id"<>"package_session_ledger"."id")),
	CONSTRAINT "pkg_ledger_qty_chk" CHECK ("package_session_ledger"."item_quantity" between 1 and 100 and "package_session_ledger"."service_units_snapshot" between 1 and 100 and "package_session_ledger"."sessions_per_redemption_snapshot" between 1 and 100 and "package_session_ledger"."sessions">0 and "package_session_ledger"."item_quantity" % "package_session_ledger"."service_units_snapshot"=0 and "package_session_ledger"."sessions"="package_session_ledger"."item_quantity"/"package_session_ledger"."service_units_snapshot"*"package_session_ledger"."sessions_per_redemption_snapshot"),
	CONSTRAINT "pkg_ledger_audit_chk" CHECK (length(btrim("package_session_ledger"."idempotency_key")) between 8 and 128 and length(btrim("package_session_ledger"."actor_user_id"))>0 and length(btrim("package_session_ledger"."reason"))>=8)
);
--> statement-breakpoint
ALTER TABLE "command_items" ADD CONSTRAINT "command_items_pkg_service_scope_uq" UNIQUE("organization_id","location_id","command_id","id","service_id");--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_pkg_customer_scope_uq" UNIQUE("organization_id","location_id","id","customer_profile_id");--> statement-breakpoint
ALTER TABLE "legacy_package_balances" ADD CONSTRAINT "legacy_pkg_bal_scope_catalog_customer_uq" UNIQUE("organization_id","location_id","id","catalog_id","customer_profile_id");--> statement-breakpoint
ALTER TABLE "package_balance_eligibilities" ADD CONSTRAINT "pkg_elig_balance_fk" FOREIGN KEY ("organization_id","location_id","balance_id","catalog_id","customer_profile_id") REFERENCES "public"."legacy_package_balances"("organization_id","location_id","id","catalog_id","customer_profile_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_balance_eligibilities" ADD CONSTRAINT "pkg_elig_comp_fk" FOREIGN KEY ("organization_id","location_id","composition_id","catalog_id","service_id") REFERENCES "public"."package_service_compositions"("organization_id","location_id","id","catalog_id","service_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_service_compositions" ADD CONSTRAINT "pkg_comp_catalog_fk" FOREIGN KEY ("organization_id","location_id","catalog_id") REFERENCES "public"."legacy_package_catalog"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_service_compositions" ADD CONSTRAINT "pkg_comp_service_fk" FOREIGN KEY ("organization_id","service_id") REFERENCES "public"."services"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_session_ledger" ADD CONSTRAINT "pkg_ledger_elig_fk" FOREIGN KEY ("organization_id","location_id","eligibility_id","balance_id","catalog_id","customer_profile_id","composition_id","service_id") REFERENCES "public"."package_balance_eligibilities"("organization_id","location_id","id","balance_id","catalog_id","customer_profile_id","composition_id","service_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_session_ledger" ADD CONSTRAINT "pkg_ledger_cmd_fk" FOREIGN KEY ("organization_id","location_id","command_id","customer_profile_id") REFERENCES "public"."commands"("organization_id","location_id","id","customer_profile_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_session_ledger" ADD CONSTRAINT "pkg_ledger_item_fk" FOREIGN KEY ("organization_id","location_id","command_id","command_item_id","service_id") REFERENCES "public"."command_items"("organization_id","location_id","command_id","id","service_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_session_ledger" ADD CONSTRAINT "pkg_ledger_reverse_fk" FOREIGN KEY ("organization_id","location_id","reversal_of_id") REFERENCES "public"."package_session_ledger"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pkg_elig_active_service_uidx" ON "package_balance_eligibilities" USING btree ("organization_id","location_id","balance_id","service_id") WHERE "package_balance_eligibilities"."revoked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "pkg_ledger_redeem_item_uidx" ON "package_session_ledger" USING btree ("organization_id","command_item_id") WHERE "package_session_ledger"."event_type"='redeem';--> statement-breakpoint
CREATE UNIQUE INDEX "pkg_ledger_reverse_once_uidx" ON "package_session_ledger" USING btree ("organization_id","reversal_of_id") WHERE "package_session_ledger"."event_type"='reverse';--> statement-breakpoint
CREATE INDEX "pkg_ledger_balance_idx" ON "package_session_ledger" USING btree ("organization_id","location_id","balance_id");--> statement-breakpoint
--> statement-breakpoint
-- Existing compositions and session movements are historical evidence, never edited/deleted.
CREATE FUNCTION kb_pkg_immutable_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Histórico de pacote imutável; utilize estorno auditado.' USING ERRCODE='check_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER pkg_ledger_immutable BEFORE UPDATE OR DELETE ON package_session_ledger FOR EACH ROW EXECUTE FUNCTION kb_pkg_immutable_history();
--> statement-breakpoint
CREATE TRIGGER pkg_comp_immutable BEFORE UPDATE OR DELETE ON package_service_compositions FOR EACH ROW EXECUTE FUNCTION kb_pkg_immutable_history();
--> statement-breakpoint
CREATE FUNCTION kb_pkg_eligibility_revocation_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR
      (to_jsonb(NEW)-ARRAY['revoked_at','revoked_by_user_id','revocation_reason']) <>
      (to_jsonb(OLD)-ARRAY['revoked_at','revoked_by_user_id','revocation_reason']) THEN
    RAISE EXCEPTION 'Elegibilidade histórica só admite revogação auditada.' USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER pkg_elig_revocation_only BEFORE UPDATE OR DELETE ON package_balance_eligibilities FOR EACH ROW EXECUTE FUNCTION kb_pkg_eligibility_revocation_only();
--> statement-breakpoint
-- Defense in depth: the app takes the same balance lock before reading the ledger.
-- Check exact reversal identity, never a generic credit.
CREATE FUNCTION kb_pkg_ledger_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
--> statement-breakpoint
CREATE TRIGGER pkg_ledger_guard BEFORE INSERT ON package_session_ledger FOR EACH ROW EXECUTE FUNCTION kb_pkg_ledger_guard();

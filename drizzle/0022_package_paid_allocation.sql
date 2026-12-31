CREATE TABLE "package_paid_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"balance_id" uuid NOT NULL,
	"catalog_id" uuid NOT NULL,
	"customer_profile_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"mode" text NOT NULL,
	"total_sessions" integer NOT NULL,
	"historical_used_sessions" integer NOT NULL,
	"net_paid_cents" integer NOT NULL,
	"remaining_value_cents" integer NOT NULL,
	"lines" jsonb NOT NULL,
	"evidence" text NOT NULL,
	"approved_by_user_id" text NOT NULL,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pkg_paid_version_uq" UNIQUE("organization_id","location_id","balance_id","version"),
	CONSTRAINT "pkg_paid_scope_id_uq" UNIQUE("organization_id","location_id","id","balance_id","catalog_id","customer_profile_id"),
	CONSTRAINT "pkg_paid_amount_chk" CHECK ("package_paid_allocations"."version">0 and "package_paid_allocations"."total_sessions">0 and "package_paid_allocations"."historical_used_sessions" between 0 and "package_paid_allocations"."total_sessions" and "package_paid_allocations"."net_paid_cents">0 and "package_paid_allocations"."remaining_value_cents" between 0 and "package_paid_allocations"."net_paid_cents"),
	CONSTRAINT "pkg_paid_mode_chk" CHECK ("package_paid_allocations"."mode" in ('homogeneous','explicit_multiservice') and jsonb_typeof("package_paid_allocations"."lines")='array' and jsonb_array_length("package_paid_allocations"."lines")>0),
	CONSTRAINT "pkg_paid_evidence_chk" CHECK (length(btrim("package_paid_allocations"."evidence"))>=8 and length(btrim("package_paid_allocations"."approved_by_user_id"))>0)
);
--> statement-breakpoint
CREATE TABLE "package_session_value_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"balance_id" uuid NOT NULL,
	"catalog_id" uuid NOT NULL,
	"customer_profile_id" uuid NOT NULL,
	"allocation_id" uuid NOT NULL,
	"redemption_id" uuid NOT NULL,
	"command_id" uuid NOT NULL,
	"command_item_id" uuid NOT NULL,
	"service_id" uuid NOT NULL,
	"commission_entry_id" uuid NOT NULL,
	"ordinals" jsonb NOT NULL,
	"base_cents" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pkg_value_redeem_uq" UNIQUE("organization_id","redemption_id"),
	CONSTRAINT "pkg_value_item_uq" UNIQUE("organization_id","command_item_id"),
	CONSTRAINT "pkg_value_commission_uq" UNIQUE("organization_id","commission_entry_id"),
	CONSTRAINT "pkg_value_amount_chk" CHECK ("package_session_value_snapshots"."base_cents">=0 and jsonb_typeof("package_session_value_snapshots"."ordinals")='array' and jsonb_array_length("package_session_value_snapshots"."ordinals")>0)
);
--> statement-breakpoint
ALTER TABLE "package_paid_allocations" ADD CONSTRAINT "pkg_paid_balance_fk" FOREIGN KEY ("organization_id","location_id","balance_id","catalog_id","customer_profile_id") REFERENCES "public"."legacy_package_balances"("organization_id","location_id","id","catalog_id","customer_profile_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_session_value_snapshots" ADD CONSTRAINT "pkg_value_alloc_fk" FOREIGN KEY ("organization_id","location_id","allocation_id","balance_id","catalog_id","customer_profile_id") REFERENCES "public"."package_paid_allocations"("organization_id","location_id","id","balance_id","catalog_id","customer_profile_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_session_value_snapshots" ADD CONSTRAINT "pkg_value_redemption_fk" FOREIGN KEY ("organization_id","location_id","redemption_id") REFERENCES "public"."package_session_ledger"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_session_value_snapshots" ADD CONSTRAINT "pkg_value_item_fk" FOREIGN KEY ("organization_id","location_id","command_id","command_item_id","service_id") REFERENCES "public"."command_items"("organization_id","location_id","command_id","id","service_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_session_value_snapshots" ADD CONSTRAINT "pkg_value_commission_fk" FOREIGN KEY ("organization_id","commission_entry_id") REFERENCES "public"."commission_entries"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pkg_value_alloc_idx" ON "package_session_value_snapshots" USING btree ("organization_id","location_id","allocation_id");--> statement-breakpoint
CREATE TRIGGER pkg_paid_immutable BEFORE UPDATE OR DELETE ON package_paid_allocations FOR EACH ROW EXECUTE FUNCTION kb_pkg_immutable_history();
--> statement-breakpoint
CREATE TRIGGER pkg_value_immutable BEFORE UPDATE OR DELETE ON package_session_value_snapshots FOR EACH ROW EXECUTE FUNCTION kb_pkg_immutable_history();
--> statement-breakpoint
CREATE FUNCTION kb_pkg_value_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r package_session_ledger%ROWTYPE; a package_paid_allocations%ROWTYPE; l jsonb; expected integer; quantity integer; expected_commission integer; rate integer;
BEGIN
  SELECT * INTO r FROM package_session_ledger WHERE organization_id=NEW.organization_id AND location_id=NEW.location_id AND id=NEW.redemption_id;
  IF NOT FOUND OR r.event_type<>'redeem' OR (r.balance_id,r.catalog_id,r.customer_profile_id,r.command_id,r.command_item_id,r.service_id) IS DISTINCT FROM (NEW.balance_id,NEW.catalog_id,NEW.customer_profile_id,NEW.command_id,NEW.command_item_id,NEW.service_id) THEN
    RAISE EXCEPTION 'Valor não corresponde ao resgate.' USING ERRCODE='check_violation';
  END IF;
  PERFORM 1 FROM legacy_package_balances WHERE organization_id=NEW.organization_id AND location_id=NEW.location_id AND id=NEW.balance_id FOR UPDATE;
  SELECT * INTO a FROM package_paid_allocations WHERE organization_id=NEW.organization_id AND location_id=NEW.location_id AND id=NEW.allocation_id;
  SELECT value INTO l FROM jsonb_array_elements(a.lines) WHERE value->>'serviceId'=NEW.service_id::text;
  IF l IS NULL THEN RAISE EXCEPTION 'Serviço sem alocação.' USING ERRCODE='check_violation'; END IF;
  IF jsonb_array_length(NEW.ordinals)<>r.sessions OR
    EXISTS (SELECT 1 FROM jsonb_array_elements_text(NEW.ordinals) t(v) WHERE v::integer <= (l->>'historicalUsedSessions')::integer OR v::integer > (l->>'totalSessions')::integer)
    OR (SELECT count(DISTINCT v) FROM jsonb_array_elements_text(NEW.ordinals) t(v))<>r.sessions THEN
    RAISE EXCEPTION 'Ordinais da sessão inválidos.' USING ERRCODE='check_violation';
  END IF;
  quantity=(l->>'totalSessions')::integer;
  rate=(l->>'commissionRateBps')::integer;
  IF rate IS NULL OR rate<0 OR rate>10000 THEN RAISE EXCEPTION 'Taxa de pacote não aprovada.' USING ERRCODE='check_violation'; END IF;
  SELECT coalesce(sum((((l->>'netPaidCents')::integer/quantity+CASE WHEN v::integer<=(l->>'netPaidCents')::integer%quantity THEN 1 ELSE 0 END)::bigint*rate+5000)/10000),0)::integer INTO expected_commission FROM jsonb_array_elements_text(NEW.ordinals) t(v);
  SELECT coalesce(sum((l->>'netPaidCents')::integer/quantity+CASE WHEN v::integer <= (l->>'netPaidCents')::integer%quantity THEN 1 ELSE 0 END),0)::integer INTO expected FROM jsonb_array_elements_text(NEW.ordinals) t(v);
  IF expected<>NEW.base_cents OR EXISTS (
    SELECT 1 FROM package_session_value_snapshots vs
    WHERE vs.organization_id=NEW.organization_id AND vs.location_id=NEW.location_id AND vs.allocation_id=NEW.allocation_id AND vs.service_id=NEW.service_id AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(vs.ordinals) old(v) JOIN jsonb_array_elements_text(NEW.ordinals) new(v) USING(v))
    AND NOT EXISTS (SELECT 1 FROM package_session_ledger e WHERE e.organization_id=vs.organization_id AND e.location_id=vs.location_id AND e.reversal_of_id=vs.redemption_id)
  ) THEN RAISE EXCEPTION 'Base ou ordinal já utilizado.' USING ERRCODE='check_violation'; END IF;
  IF NOT EXISTS (SELECT 1 FROM commission_entries c JOIN command_items i ON i.organization_id=c.organization_id AND i.id=c.command_item_id
    WHERE c.id=NEW.commission_entry_id AND c.organization_id=NEW.organization_id AND c.location_id=NEW.location_id AND c.command_id=NEW.command_id AND c.command_item_id=NEW.command_item_id AND c.service_id=NEW.service_id AND c.professional_profile_id=i.professional_profile_id AND c.entry_kind='original' AND c.calculation_base_cents=NEW.base_cents AND c.rule_scope_snapshot='package_paid_session' AND c.rate_bps_snapshot=rate AND c.commission_cents=expected_commission) THEN
    RAISE EXCEPTION 'Comissão não corresponde à sessão.' USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER pkg_value_guard BEFORE INSERT ON package_session_value_snapshots FOR EACH ROW EXECUTE FUNCTION kb_pkg_value_guard();

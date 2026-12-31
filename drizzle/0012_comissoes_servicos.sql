CREATE TABLE "commission_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"command_id" uuid NOT NULL,
	"command_item_id" uuid NOT NULL,
	"professional_profile_id" uuid NOT NULL,
	"service_id" uuid,
	"entry_kind" text DEFAULT 'original' NOT NULL,
	"reference_entry_id" uuid,
	"payout_id" uuid,
	"command_number_snapshot" integer NOT NULL,
	"service_name_snapshot" text NOT NULL,
	"professional_name_snapshot" text NOT NULL,
	"quantity_snapshot" integer DEFAULT 1 NOT NULL,
	"gross_service_cents" integer NOT NULL,
	"item_discount_cents" integer DEFAULT 0 NOT NULL,
	"global_discount_share_cents" integer DEFAULT 0 NOT NULL,
	"payment_fee_share_cents" integer DEFAULT 0 NOT NULL,
	"calculation_base_cents" integer NOT NULL,
	"calculation_base_policy" text NOT NULL,
	"rule_id" uuid,
	"rule_scope_snapshot" text NOT NULL,
	"rule_kind_snapshot" text NOT NULL,
	"rate_bps_snapshot" integer,
	"fixed_cents_snapshot" integer,
	"rule_effective_from_snapshot" date,
	"rule_effective_until_snapshot" date,
	"recognition_policy_snapshot" text NOT NULL,
	"unconfigured" boolean DEFAULT false NOT NULL,
	"commission_cents" integer NOT NULL,
	"forecast_cents" integer DEFAULT 0 NOT NULL,
	"due_cents" integer DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"occurred_date" date NOT NULL,
	"closed_at" timestamp with time zone NOT NULL,
	"reason" text,
	"recorded_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commission_entries_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "commission_entries_kind_chk" CHECK ("commission_entries"."entry_kind" IN ('original', 'adjustment', 'reversal')),
	CONSTRAINT "commission_entries_status_chk" CHECK ("commission_entries"."status" IN ('forecast', 'due', 'settled', 'adjusted', 'reversed')),
	CONSTRAINT "commission_entries_base_policy_chk" CHECK ("commission_entries"."calculation_base_policy" IN ('net_service', 'gross_service', 'net_after_fees')),
	CONSTRAINT "commission_entries_recog_policy_chk" CHECK ("commission_entries"."recognition_policy_snapshot" IN ('on_close', 'on_settlement')),
	CONSTRAINT "commission_entries_reason_chk" CHECK ("commission_entries"."entry_kind" = 'original' OR ("commission_entries"."reason" IS NOT NULL AND length(btrim("commission_entries"."reason")) >= 3))
);
--> statement-breakpoint
CREATE TABLE "commission_payouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"professional_profile_id" uuid NOT NULL,
	"professional_name_snapshot" text NOT NULL,
	"total_commission_cents" integer NOT NULL,
	"total_tips_cents" integer DEFAULT 0 NOT NULL,
	"total_payout_cents" integer NOT NULL,
	"payment_reference" text,
	"notes" text,
	"paid_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recorded_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commission_payouts_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "commission_payouts_tips_chk" CHECK ("commission_payouts"."total_tips_cents" >= 0),
	CONSTRAINT "commission_payouts_total_chk" CHECK ("commission_payouts"."total_payout_cents" = "commission_payouts"."total_commission_cents" + "commission_payouts"."total_tips_cents" AND "commission_payouts"."total_payout_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "commission_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"scope_type" text NOT NULL,
	"location_id" uuid,
	"service_id" uuid,
	"professional_profile_id" uuid,
	"rule_kind" text NOT NULL,
	"rate_bps" integer,
	"fixed_cents" integer,
	"calculation_base_override" text,
	"effective_from" date NOT NULL,
	"effective_until" date,
	"status" text DEFAULT 'active' NOT NULL,
	"notes" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"inactivated_at" timestamp with time zone,
	CONSTRAINT "commission_rules_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "commission_rules_scope_chk" CHECK ((
        ("commission_rules"."scope_type" = 'organization_default' AND "commission_rules"."service_id" IS NULL AND "commission_rules"."professional_profile_id" IS NULL) OR
        ("commission_rules"."scope_type" = 'professional_default' AND "commission_rules"."service_id" IS NULL AND "commission_rules"."professional_profile_id" IS NOT NULL) OR
        ("commission_rules"."scope_type" = 'service_default' AND "commission_rules"."service_id" IS NOT NULL AND "commission_rules"."professional_profile_id" IS NULL) OR
        ("commission_rules"."scope_type" = 'professional_service' AND "commission_rules"."service_id" IS NOT NULL AND "commission_rules"."professional_profile_id" IS NOT NULL)
      )),
	CONSTRAINT "commission_rules_kind_chk" CHECK ((
        ("commission_rules"."rule_kind" = 'none' AND "commission_rules"."rate_bps" IS NULL AND "commission_rules"."fixed_cents" IS NULL) OR
        ("commission_rules"."rule_kind" = 'percentage' AND "commission_rules"."rate_bps" IS NOT NULL AND "commission_rules"."rate_bps" >= 0 AND "commission_rules"."rate_bps" <= 10000 AND "commission_rules"."fixed_cents" IS NULL) OR
        ("commission_rules"."rule_kind" = 'fixed' AND "commission_rules"."fixed_cents" IS NOT NULL AND "commission_rules"."fixed_cents" >= 0 AND "commission_rules"."rate_bps" IS NULL)
      )),
	CONSTRAINT "commission_rules_base_override_chk" CHECK ("commission_rules"."calculation_base_override" IS NULL OR "commission_rules"."calculation_base_override" IN ('net_service', 'gross_service', 'net_after_fees')),
	CONSTRAINT "commission_rules_dates_chk" CHECK ("commission_rules"."effective_until" IS NULL OR "commission_rules"."effective_until" >= "commission_rules"."effective_from"),
	CONSTRAINT "commission_rules_status_chk" CHECK ("commission_rules"."status" IN ('active', 'inactive')),
	CONSTRAINT "commission_rules_version_chk" CHECK ("commission_rules"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "organization_commission_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"calculation_base" text DEFAULT 'net_service' NOT NULL,
	"recognition_policy" text DEFAULT 'on_close' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_commission_settings_org_uq" UNIQUE("organization_id"),
	CONSTRAINT "org_commission_settings_base_chk" CHECK ("organization_commission_settings"."calculation_base" IN ('net_service', 'gross_service', 'net_after_fees')),
	CONSTRAINT "org_commission_settings_recog_chk" CHECK ("organization_commission_settings"."recognition_policy" IN ('on_close', 'on_settlement')),
	CONSTRAINT "org_commission_settings_version_chk" CHECK ("organization_commission_settings"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "tip_payout_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"command_id" uuid NOT NULL,
	"command_item_id" uuid NOT NULL,
	"professional_profile_id" uuid NOT NULL,
	"command_number_snapshot" integer NOT NULL,
	"professional_name_snapshot" text NOT NULL,
	"description_snapshot" text NOT NULL,
	"entry_kind" text DEFAULT 'original' NOT NULL,
	"reference_tip_id" uuid,
	"amount_cents" integer NOT NULL,
	"status" text DEFAULT 'due' NOT NULL,
	"payout_id" uuid,
	"occurred_date" date NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tip_payout_entries_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "tip_payout_entries_kind_chk" CHECK ("tip_payout_entries"."entry_kind" IN ('original', 'reversal')),
	CONSTRAINT "tip_payout_entries_status_chk" CHECK ("tip_payout_entries"."status" IN ('due', 'settled', 'reversed'))
);
--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_recorded_by_user_id_user_id_fk" FOREIGN KEY ("recorded_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_org_loc_cmd_fk" FOREIGN KEY ("organization_id","location_id","command_id") REFERENCES "public"."commands"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_org_item_fk" FOREIGN KEY ("organization_id","command_item_id") REFERENCES "public"."command_items"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_org_prof_fk" FOREIGN KEY ("organization_id","professional_profile_id") REFERENCES "public"."professional_profiles"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_org_service_fk" FOREIGN KEY ("organization_id","service_id") REFERENCES "public"."services"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_org_rule_fk" FOREIGN KEY ("organization_id","rule_id") REFERENCES "public"."commission_rules"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_org_payout_fk" FOREIGN KEY ("organization_id","payout_id") REFERENCES "public"."commission_payouts"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_payouts" ADD CONSTRAINT "commission_payouts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_payouts" ADD CONSTRAINT "commission_payouts_recorded_by_user_id_user_id_fk" FOREIGN KEY ("recorded_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_payouts" ADD CONSTRAINT "commission_payouts_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_payouts" ADD CONSTRAINT "commission_payouts_org_prof_fk" FOREIGN KEY ("organization_id","professional_profile_id") REFERENCES "public"."professional_profiles"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_org_service_fk" FOREIGN KEY ("organization_id","service_id") REFERENCES "public"."services"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_org_prof_fk" FOREIGN KEY ("organization_id","professional_profile_id") REFERENCES "public"."professional_profiles"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_commission_settings" ADD CONSTRAINT "organization_commission_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_commission_settings" ADD CONSTRAINT "organization_commission_settings_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_payout_entries" ADD CONSTRAINT "tip_payout_entries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_payout_entries" ADD CONSTRAINT "tip_payout_entries_org_loc_cmd_fk" FOREIGN KEY ("organization_id","location_id","command_id") REFERENCES "public"."commands"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_payout_entries" ADD CONSTRAINT "tip_payout_entries_org_item_fk" FOREIGN KEY ("organization_id","command_item_id") REFERENCES "public"."command_items"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_payout_entries" ADD CONSTRAINT "tip_payout_entries_org_prof_fk" FOREIGN KEY ("organization_id","professional_profile_id") REFERENCES "public"."professional_profiles"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_payout_entries" ADD CONSTRAINT "tip_payout_entries_org_payout_fk" FOREIGN KEY ("organization_id","payout_id") REFERENCES "public"."commission_payouts"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "commission_entries_original_item_uidx" ON "commission_entries" USING btree ("organization_id","command_item_id") WHERE "commission_entries"."entry_kind" = 'original';--> statement-breakpoint
CREATE INDEX "commission_entries_org_loc_date_idx" ON "commission_entries" USING btree ("organization_id","location_id","occurred_date","professional_profile_id");--> statement-breakpoint
CREATE INDEX "commission_entries_org_cmd_idx" ON "commission_entries" USING btree ("organization_id","command_id");--> statement-breakpoint
CREATE INDEX "commission_payouts_org_loc_paid_idx" ON "commission_payouts" USING btree ("organization_id","location_id","paid_at");--> statement-breakpoint
CREATE INDEX "commission_rules_lookup_idx" ON "commission_rules" USING btree ("organization_id","scope_type","status","service_id","professional_profile_id","location_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tip_payout_entries_original_item_uidx" ON "tip_payout_entries" USING btree ("organization_id","command_item_id") WHERE "tip_payout_entries"."entry_kind" = 'original';--> statement-breakpoint
CREATE INDEX "tip_payout_entries_org_loc_date_idx" ON "tip_payout_entries" USING btree ("organization_id","location_id","occurred_date","professional_profile_id");--> statement-breakpoint
-- Permissões granulares de comissões e repasses (Plano 04D/04E)
INSERT INTO "permissions" ("code", "description")
VALUES
  ('commissions:view_own', 'Visualizar própria comissão e gorjetas (se autorizado)'),
  ('commissions:view_all', 'Visualizar comissões, regras e repasses de toda a equipe'),
  ('commissions:rules_manage', 'Gerenciar regras e política de comissionamento'),
  ('commissions:payout_manage', 'Registrar repasses e baixas manuais de comissão'),
  ('commissions:adjust', 'Registrar ajustes compensatórios de comissão')
ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "role_permissions" ("role_code", "permission_code")
VALUES
  ('proprietario', 'commissions:view_own'),
  ('proprietario', 'commissions:view_all'),
  ('proprietario', 'commissions:rules_manage'),
  ('proprietario', 'commissions:payout_manage'),
  ('proprietario', 'commissions:adjust'),
  ('gestor', 'commissions:view_all'),
  ('gestor', 'commissions:rules_manage'),
  ('gestor', 'commissions:payout_manage'),
  ('gestor', 'commissions:adjust')
ON CONFLICT ("role_code", "permission_code") DO NOTHING;

CREATE TABLE "command_payment_installments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"command_payment_id" uuid NOT NULL,
	"installment_number" integer NOT NULL,
	"total_installments" integer NOT NULL,
	"gross_cents" integer NOT NULL,
	"fee_cents" integer DEFAULT 0 NOT NULL,
	"net_cents" integer NOT NULL,
	"expected_settlement_date" date NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "command_payment_inst_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "command_payment_inst_num_uq" UNIQUE("command_payment_id","installment_number"),
	CONSTRAINT "command_payment_inst_num_chk" CHECK ("command_payment_installments"."installment_number" >= 1 AND "command_payment_installments"."total_installments" >= "command_payment_installments"."installment_number"),
	CONSTRAINT "command_payment_inst_amounts_chk" CHECK ("command_payment_installments"."gross_cents" >= 0 AND "command_payment_installments"."fee_cents" >= 0 AND "command_payment_installments"."fee_cents" <= "command_payment_installments"."gross_cents" AND "command_payment_installments"."net_cents" = "command_payment_installments"."gross_cents" - "command_payment_installments"."fee_cents"),
	CONSTRAINT "command_payment_inst_status_chk" CHECK ("command_payment_installments"."status" IN ('planned', 'receivable', 'settled', 'reversed'))
);
--> statement-breakpoint
CREATE TABLE "command_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"command_id" uuid NOT NULL,
	"payment_method_id" uuid NOT NULL,
	"method_name_snapshot" text NOT NULL,
	"method_type_snapshot" text NOT NULL,
	"destination_label_snapshot" text NOT NULL,
	"card_brand" text,
	"installments_count" integer DEFAULT 1 NOT NULL,
	"applied_amount_cents" integer NOT NULL,
	"tendered_amount_cents" integer NOT NULL,
	"change_cents" integer DEFAULT 0 NOT NULL,
	"fee_bps_snapshot" integer DEFAULT 0 NOT NULL,
	"fee_amount_cents" integer DEFAULT 0 NOT NULL,
	"net_amount_cents" integer NOT NULL,
	"settlement_days_snapshot" integer DEFAULT 0 NOT NULL,
	"expected_settlement_date" date NOT NULL,
	"is_credit_receivable" boolean DEFAULT false NOT NULL,
	"due_date" date,
	"external_reference" text,
	"status" text DEFAULT 'staged' NOT NULL,
	"reversal_reason" text,
	"reversed_at" timestamp with time zone,
	"reversed_by_user_id" text,
	"recorded_by_user_id" text,
	"idempotency_key" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "command_payments_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "command_payments_method_type_chk" CHECK ("command_payments"."method_type_snapshot" IN ('cash', 'pix', 'debit_card', 'credit_card', 'bank_transfer', 'credit_receivable', 'other')),
	CONSTRAINT "command_payments_status_chk" CHECK ("command_payments"."status" IN ('staged', 'confirmed', 'reversed', 'voided')),
	CONSTRAINT "command_payments_amounts_chk" CHECK ("command_payments"."applied_amount_cents" > 0 AND "command_payments"."tendered_amount_cents" >= "command_payments"."applied_amount_cents" AND "command_payments"."change_cents" = "command_payments"."tendered_amount_cents" - "command_payments"."applied_amount_cents" AND "command_payments"."fee_bps_snapshot" >= 0 AND "command_payments"."fee_bps_snapshot" <= 10000 AND "command_payments"."fee_amount_cents" >= 0 AND "command_payments"."fee_amount_cents" <= "command_payments"."applied_amount_cents" AND "command_payments"."net_amount_cents" = "command_payments"."applied_amount_cents" - "command_payments"."fee_amount_cents"),
	CONSTRAINT "command_payments_change_cash_only_chk" CHECK ("command_payments"."method_type_snapshot" = 'cash' OR "command_payments"."change_cents" = 0),
	CONSTRAINT "command_payments_brand_cards_only_chk" CHECK ("command_payments"."method_type_snapshot" IN ('debit_card', 'credit_card') OR "command_payments"."card_brand" IS NULL),
	CONSTRAINT "command_payments_installments_chk" CHECK ("command_payments"."installments_count" >= 1 AND "command_payments"."installments_count" <= 24 AND ("command_payments"."method_type_snapshot" IN ('credit_card', 'credit_receivable') OR "command_payments"."installments_count" = 1))
);
--> statement-breakpoint
CREATE TABLE "payment_method_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"payment_method_id" uuid NOT NULL,
	"card_brand" text,
	"min_installments" integer DEFAULT 1 NOT NULL,
	"max_installments" integer DEFAULT 1 NOT NULL,
	"fee_bps" integer NOT NULL,
	"settlement_days" integer NOT NULL,
	"effective_from" date DEFAULT CURRENT_DATE NOT NULL,
	"effective_until" date,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_method_rules_inst_range_chk" CHECK ("payment_method_rules"."min_installments" >= 1 AND "payment_method_rules"."max_installments" >= "payment_method_rules"."min_installments" AND "payment_method_rules"."max_installments" <= 24),
	CONSTRAINT "payment_method_rules_fee_bps_chk" CHECK ("payment_method_rules"."fee_bps" >= 0 AND "payment_method_rules"."fee_bps" <= 10000),
	CONSTRAINT "payment_method_rules_settlement_chk" CHECK ("payment_method_rules"."settlement_days" >= 0 AND "payment_method_rules"."settlement_days" <= 365),
	CONSTRAINT "payment_method_rules_status_chk" CHECK ("payment_method_rules"."status" IN ('active', 'inactive')),
	CONSTRAINT "payment_method_rules_effective_chk" CHECK ("payment_method_rules"."effective_until" IS NULL OR "payment_method_rules"."effective_until" >= "payment_method_rules"."effective_from"),
	CONSTRAINT "payment_method_rules_version_chk" CHECK ("payment_method_rules"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "payment_methods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"name" text NOT NULL,
	"method_type" text NOT NULL,
	"destination_label" text NOT NULL,
	"requires_open_cash_session" boolean DEFAULT false NOT NULL,
	"accepts_card_brand" boolean DEFAULT false NOT NULL,
	"allowed_brands" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"max_installments" integer DEFAULT 1 NOT NULL,
	"default_settlement_days" integer DEFAULT 0 NOT NULL,
	"default_fee_bps" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"effective_from" date DEFAULT CURRENT_DATE NOT NULL,
	"effective_until" date,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"inactivated_at" timestamp with time zone,
	CONSTRAINT "payment_methods_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "payment_methods_org_loc_id_uq" UNIQUE("organization_id","location_id","id"),
	CONSTRAINT "payment_methods_type_chk" CHECK ("payment_methods"."method_type" IN ('cash', 'pix', 'debit_card', 'credit_card', 'bank_transfer', 'credit_receivable', 'other')),
	CONSTRAINT "payment_methods_brand_card_chk" CHECK ("payment_methods"."accepts_card_brand" = false OR "payment_methods"."method_type" IN ('debit_card', 'credit_card')),
	CONSTRAINT "payment_methods_installments_chk" CHECK ("payment_methods"."max_installments" >= 1 AND "payment_methods"."max_installments" <= 24 AND ("payment_methods"."method_type" IN ('credit_card', 'credit_receivable') OR "payment_methods"."max_installments" = 1)),
	CONSTRAINT "payment_methods_settlement_days_chk" CHECK ("payment_methods"."default_settlement_days" >= 0 AND "payment_methods"."default_settlement_days" <= 365),
	CONSTRAINT "payment_methods_fee_bps_chk" CHECK ("payment_methods"."default_fee_bps" >= 0 AND "payment_methods"."default_fee_bps" <= 10000),
	CONSTRAINT "payment_methods_status_chk" CHECK ("payment_methods"."status" IN ('active', 'inactive')),
	CONSTRAINT "payment_methods_effective_chk" CHECK ("payment_methods"."effective_until" IS NULL OR "payment_methods"."effective_until" >= "payment_methods"."effective_from"),
	CONSTRAINT "payment_methods_version_chk" CHECK ("payment_methods"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "command_payment_installments" ADD CONSTRAINT "command_payment_installments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_payment_installments" ADD CONSTRAINT "command_payment_inst_payment_fk" FOREIGN KEY ("organization_id","command_payment_id") REFERENCES "public"."command_payments"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_payments" ADD CONSTRAINT "command_payments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_payments" ADD CONSTRAINT "command_payments_reversed_by_user_id_user_id_fk" FOREIGN KEY ("reversed_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_payments" ADD CONSTRAINT "command_payments_recorded_by_user_id_user_id_fk" FOREIGN KEY ("recorded_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_payments" ADD CONSTRAINT "command_payments_cmd_fk" FOREIGN KEY ("organization_id","location_id","command_id") REFERENCES "public"."commands"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_payments" ADD CONSTRAINT "command_payments_method_fk" FOREIGN KEY ("organization_id","location_id","payment_method_id") REFERENCES "public"."payment_methods"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_method_rules" ADD CONSTRAINT "payment_method_rules_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_method_rules" ADD CONSTRAINT "payment_method_rules_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_method_rules" ADD CONSTRAINT "payment_method_rules_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_method_rules" ADD CONSTRAINT "payment_method_rules_method_fk" FOREIGN KEY ("organization_id","location_id","payment_method_id") REFERENCES "public"."payment_methods"("organization_id","location_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_methods" ADD CONSTRAINT "payment_methods_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_methods" ADD CONSTRAINT "payment_methods_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_methods" ADD CONSTRAINT "payment_methods_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_methods" ADD CONSTRAINT "payment_methods_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "command_payment_inst_org_loc_date_idx" ON "command_payment_installments" USING btree ("organization_id","location_id","expected_settlement_date");--> statement-breakpoint
CREATE UNIQUE INDEX "command_payments_cmd_idempotency_uidx" ON "command_payments" USING btree ("organization_id","command_id","idempotency_key") WHERE "command_payments"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "command_payments_cmd_status_idx" ON "command_payments" USING btree ("command_id","status");--> statement-breakpoint
CREATE INDEX "command_payments_org_loc_status_idx" ON "command_payments" USING btree ("organization_id","location_id","status");--> statement-breakpoint
CREATE INDEX "payment_method_rules_method_status_idx" ON "payment_method_rules" USING btree ("organization_id","payment_method_id","status");--> statement-breakpoint
CREATE INDEX "payment_methods_org_loc_status_idx" ON "payment_methods" USING btree ("organization_id","location_id","status","sort_order");--> statement-breakpoint
INSERT INTO "permissions" ("code", "description") VALUES
  ('payments:config_view', 'Consultar configuração de meios de pagamento, bandeiras e taxas'),
  ('payments:config_manage', 'Gerenciar meios de pagamento, bandeiras, parcelas e taxas'),
  ('payments:record', 'Lançar e ajustar pagamentos na comanda'),
  ('payments:credit_sale', 'Autorizar pagamento a prazo / conta a receber na comanda'),
  ('payments:reverse', 'Estornar pagamentos registrados com motivo auditado')
ON CONFLICT ("code") DO UPDATE SET
  "description" = EXCLUDED."description";--> statement-breakpoint
INSERT INTO "role_permissions" ("role_code", "permission_code") VALUES
  ('proprietario', 'payments:config_view'),
  ('proprietario', 'payments:config_manage'),
  ('proprietario', 'payments:record'),
  ('proprietario', 'payments:credit_sale'),
  ('proprietario', 'payments:reverse'),
  ('gestor', 'payments:config_view'),
  ('gestor', 'payments:config_manage'),
  ('gestor', 'payments:record'),
  ('gestor', 'payments:credit_sale'),
  ('gestor', 'payments:reverse'),
  ('recepcionista', 'payments:record')
ON CONFLICT ("role_code", "permission_code") DO NOTHING;
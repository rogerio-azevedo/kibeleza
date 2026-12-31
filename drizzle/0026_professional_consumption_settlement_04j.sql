-- Plano 04J: Consumo profissional na agenda/comanda, abatimento em comissão, adiantamentos parcelados e acerto quinzenal.
ALTER TABLE "appointments"
  ADD COLUMN "appointment_kind" text DEFAULT 'customer' NOT NULL,
  ALTER COLUMN "customer_profile_id" DROP NOT NULL,
  ADD COLUMN "consumer_professional_profile_id" uuid;
--> statement-breakpoint
ALTER TABLE "appointments"
  ADD CONSTRAINT "appointments_org_consumer_prof_fk"
  FOREIGN KEY ("organization_id", "consumer_professional_profile_id") REFERENCES "public"."professional_profiles"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "appointments_org_consumer_prof_time_idx"
  ON "appointments" USING btree ("organization_id", "consumer_professional_profile_id", "starts_at");
--> statement-breakpoint
ALTER TABLE "appointments"
  ADD CONSTRAINT "appointments_kind_chk"
  CHECK ("appointment_kind" IN ('customer', 'professional_consumption'));
--> statement-breakpoint
ALTER TABLE "appointments"
  ADD CONSTRAINT "appointments_owner_consistency_chk"
  CHECK (("appointment_kind" = 'customer' AND "customer_profile_id" IS NOT NULL AND "consumer_professional_profile_id" IS NULL) OR ("appointment_kind" = 'professional_consumption' AND "consumer_professional_profile_id" IS NOT NULL AND "customer_profile_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "appointments"
  ADD CONSTRAINT "appointments_consumer_ne_executor_chk"
  CHECK ("consumer_professional_profile_id" IS NULL OR "consumer_professional_profile_id" <> "professional_profile_id");
--> statement-breakpoint
ALTER TABLE "commands"
  ADD COLUMN "consumption_settlement_mode" text DEFAULT 'none' NOT NULL;
--> statement-breakpoint
ALTER TABLE "commands"
  ADD CONSTRAINT "commands_consumption_settlement_mode_chk"
  CHECK ("consumption_settlement_mode" IN ('none', 'direct_payment', 'commission_deduction'));
--> statement-breakpoint
ALTER TABLE "commands"
  ADD CONSTRAINT "commands_consumption_settlement_kind_chk"
  CHECK ("consumption_settlement_mode" = 'none' OR "command_kind" = 'professional_consumption');
--> statement-breakpoint
ALTER TABLE "ledger_entries"
  DROP CONSTRAINT "ledger_entries_type_chk";
--> statement-breakpoint
ALTER TABLE "ledger_entries"
  ADD CONSTRAINT "ledger_entries_type_chk"
  CHECK ("entry_type" IN ('opening_balance', 'command_receipt', 'cash_supply', 'cash_withdrawal', 'transfer_out', 'transfer_in', 'receivable_settlement', 'payable_settlement', 'professional_advance', 'refund', 'adjustment'));
--> statement-breakpoint
ALTER TABLE "commission_payouts"
  ADD COLUMN "fortnight_key" text,
  ADD COLUMN "period_start_date" date,
  ADD COLUMN "period_end_date" date,
  ADD COLUMN "total_adjustments_cents" integer DEFAULT 0 NOT NULL,
  ADD COLUMN "total_consumption_deductions_cents" integer DEFAULT 0 NOT NULL,
  ADD COLUMN "total_advance_deductions_cents" integer DEFAULT 0 NOT NULL,
  ADD COLUMN "carry_forward_debt_cents" integer DEFAULT 0 NOT NULL,
  ADD COLUMN "status" text DEFAULT 'confirmed' NOT NULL,
  ADD COLUMN "reversed_at" timestamp with time zone,
  ADD COLUMN "reversed_by_user_id" text,
  ADD COLUMN "reversal_reason" text,
  ADD COLUMN "preview_digest" text,
  ADD COLUMN "idempotency_key" text;
--> statement-breakpoint
ALTER TABLE "commission_payouts"
  ADD CONSTRAINT "commission_payouts_reversed_by_user_id_user_id_fk"
  FOREIGN KEY ("reversed_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "commission_payouts_org_loc_idem_uidx"
  ON "commission_payouts" USING btree ("organization_id", "location_id", "idempotency_key")
  WHERE "idempotency_key" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "commission_payouts"
  DROP CONSTRAINT "commission_payouts_total_chk";
--> statement-breakpoint
ALTER TABLE "commission_payouts"
  ADD CONSTRAINT "commission_payouts_deductions_chk"
  CHECK ("total_consumption_deductions_cents" >= 0 AND "total_advance_deductions_cents" >= 0 AND "carry_forward_debt_cents" >= 0);
--> statement-breakpoint
ALTER TABLE "commission_payouts"
  ADD CONSTRAINT "commission_payouts_fortnight_chk"
  CHECK ("fortnight_key" IS NULL OR "fortnight_key" ~ '^[0-9]{4}-(0[1-9]|1[0-2])-Q[12]$');
--> statement-breakpoint
ALTER TABLE "commission_payouts"
  ADD CONSTRAINT "commission_payouts_status_chk"
  CHECK ("status" IN ('confirmed', 'reversed'));
--> statement-breakpoint
ALTER TABLE "commission_payouts"
  ADD CONSTRAINT "commission_payouts_reversal_chk"
  CHECK ("status" <> 'reversed' OR ("reversal_reason" IS NOT NULL AND length(btrim("reversal_reason")) >= 3));
--> statement-breakpoint
ALTER TABLE "commission_payouts"
  ADD CONSTRAINT "commission_payouts_total_chk"
  CHECK ("total_payout_cents" = "total_commission_cents" + "total_tips_cents" + "total_adjustments_cents" - "total_consumption_deductions_cents" - "total_advance_deductions_cents" AND "total_payout_cents" >= 0);
--> statement-breakpoint
CREATE TABLE "professional_consumption_debits" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "location_id" uuid NOT NULL,
  "professional_profile_id" uuid NOT NULL,
  "professional_name_snapshot" text NOT NULL,
  "command_id" uuid NOT NULL,
  "command_number_snapshot" integer NOT NULL,
  "occurred_date" date NOT NULL,
  "original_amount_cents" integer NOT NULL,
  "deducted_amount_cents" integer DEFAULT 0 NOT NULL,
  "remaining_amount_cents" integer NOT NULL,
  "status" text DEFAULT 'open' NOT NULL,
  "reversed_at" timestamp with time zone,
  "reversed_by_user_id" text,
  "reversal_reason" text,
  "version" integer DEFAULT 1 NOT NULL,
  "created_by_user_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "prof_cons_debits_org_id_uq" UNIQUE("organization_id", "id"),
  CONSTRAINT "prof_cons_debits_org_cmd_uq" UNIQUE("organization_id", "command_id"),
  CONSTRAINT "prof_cons_debits_status_chk" CHECK ("status" IN ('open', 'partially_deducted', 'settled', 'reversed')),
  CONSTRAINT "prof_cons_debits_amounts_chk" CHECK ("original_amount_cents" > 0 AND "deducted_amount_cents" >= 0 AND "deducted_amount_cents" <= "original_amount_cents" AND "remaining_amount_cents" >= 0 AND (("status" = 'reversed' AND "remaining_amount_cents" = 0) OR ("status" <> 'reversed' AND "remaining_amount_cents" = "original_amount_cents" - "deducted_amount_cents"))),
  CONSTRAINT "prof_cons_debits_version_chk" CHECK ("version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "professional_consumption_debits"
  ADD CONSTRAINT "professional_consumption_debits_organization_id_organizations_id_fk"
  FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_consumption_debits"
  ADD CONSTRAINT "professional_consumption_debits_reversed_by_user_id_user_id_fk"
  FOREIGN KEY ("reversed_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_consumption_debits"
  ADD CONSTRAINT "professional_consumption_debits_created_by_user_id_user_id_fk"
  FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_consumption_debits"
  ADD CONSTRAINT "prof_cons_debits_org_loc_fk"
  FOREIGN KEY ("organization_id", "location_id") REFERENCES "public"."locations"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_consumption_debits"
  ADD CONSTRAINT "prof_cons_debits_org_prof_fk"
  FOREIGN KEY ("organization_id", "professional_profile_id") REFERENCES "public"."professional_profiles"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_consumption_debits"
  ADD CONSTRAINT "prof_cons_debits_org_loc_cmd_fk"
  FOREIGN KEY ("organization_id", "location_id", "command_id") REFERENCES "public"."commands"("organization_id", "location_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "prof_cons_debits_org_loc_prof_status_idx"
  ON "professional_consumption_debits" USING btree ("organization_id", "location_id", "professional_profile_id", "status", "occurred_date");
--> statement-breakpoint
CREATE TABLE "professional_advances" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "location_id" uuid NOT NULL,
  "professional_profile_id" uuid NOT NULL,
  "professional_name_snapshot" text NOT NULL,
  "total_amount_cents" integer NOT NULL,
  "installments_count" integer DEFAULT 1 NOT NULL,
  "first_fortnight_key" text NOT NULL,
  "disbursement_date" date NOT NULL,
  "disbursed_at" timestamp with time zone DEFAULT now() NOT NULL,
  "financial_account_id" uuid,
  "ledger_entry_id" uuid,
  "payment_reference" text,
  "reason" text NOT NULL,
  "status" text DEFAULT 'active' NOT NULL,
  "cancelled_at" timestamp with time zone,
  "cancelled_by_user_id" text,
  "cancellation_reason" text,
  "idempotency_key" text,
  "version" integer DEFAULT 1 NOT NULL,
  "recorded_by_user_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "prof_advances_org_id_uq" UNIQUE("organization_id", "id"),
  CONSTRAINT "prof_advances_amount_chk" CHECK ("total_amount_cents" > 0),
  CONSTRAINT "prof_advances_installments_chk" CHECK ("installments_count" >= 1 AND "installments_count" <= 24),
  CONSTRAINT "prof_advances_fortnight_chk" CHECK ("first_fortnight_key" ~ '^[0-9]{4}-(0[1-9]|1[0-2])-Q[12]$'),
  CONSTRAINT "prof_advances_reason_chk" CHECK (length(btrim("reason")) >= 3),
  CONSTRAINT "prof_advances_status_chk" CHECK ("status" IN ('active', 'settled', 'cancelled')),
  CONSTRAINT "prof_advances_cancel_reason_chk" CHECK ("status" <> 'cancelled' OR ("cancellation_reason" IS NOT NULL AND length(btrim("cancellation_reason")) >= 3)),
  CONSTRAINT "prof_advances_version_chk" CHECK ("version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "professional_advances"
  ADD CONSTRAINT "professional_advances_organization_id_organizations_id_fk"
  FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_advances"
  ADD CONSTRAINT "professional_advances_cancelled_by_user_id_user_id_fk"
  FOREIGN KEY ("cancelled_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_advances"
  ADD CONSTRAINT "professional_advances_recorded_by_user_id_user_id_fk"
  FOREIGN KEY ("recorded_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_advances"
  ADD CONSTRAINT "prof_advances_org_loc_fk"
  FOREIGN KEY ("organization_id", "location_id") REFERENCES "public"."locations"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_advances"
  ADD CONSTRAINT "prof_advances_org_prof_fk"
  FOREIGN KEY ("organization_id", "professional_profile_id") REFERENCES "public"."professional_profiles"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_advances"
  ADD CONSTRAINT "prof_advances_org_loc_acc_fk"
  FOREIGN KEY ("organization_id", "location_id", "financial_account_id") REFERENCES "public"."financial_accounts"("organization_id", "location_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_advances"
  ADD CONSTRAINT "prof_advances_org_ledger_fk"
  FOREIGN KEY ("organization_id", "ledger_entry_id") REFERENCES "public"."ledger_entries"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "prof_advances_org_loc_idem_uidx"
  ON "professional_advances" USING btree ("organization_id", "location_id", "idempotency_key")
  WHERE "idempotency_key" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "prof_advances_org_ledger_uidx"
  ON "professional_advances" USING btree ("organization_id", "ledger_entry_id")
  WHERE "ledger_entry_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "prof_advances_org_loc_prof_status_idx"
  ON "professional_advances" USING btree ("organization_id", "location_id", "professional_profile_id", "status");
--> statement-breakpoint
CREATE TABLE "professional_advance_installments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "location_id" uuid NOT NULL,
  "advance_id" uuid NOT NULL,
  "professional_profile_id" uuid NOT NULL,
  "installment_number" integer NOT NULL,
  "total_installments" integer NOT NULL,
  "target_fortnight_key" text NOT NULL,
  "amount_cents" integer NOT NULL,
  "deducted_cents" integer DEFAULT 0 NOT NULL,
  "remaining_cents" integer NOT NULL,
  "status" text DEFAULT 'open' NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "prof_adv_inst_org_id_uq" UNIQUE("organization_id", "id"),
  CONSTRAINT "prof_adv_inst_advance_num_uq" UNIQUE("advance_id", "installment_number"),
  CONSTRAINT "prof_adv_inst_num_chk" CHECK ("installment_number" >= 1 AND "total_installments" >= "installment_number"),
  CONSTRAINT "prof_adv_inst_fortnight_chk" CHECK ("target_fortnight_key" ~ '^[0-9]{4}-(0[1-9]|1[0-2])-Q[12]$'),
  CONSTRAINT "prof_adv_inst_status_chk" CHECK ("status" IN ('open', 'partially_deducted', 'settled', 'cancelled')),
  CONSTRAINT "prof_adv_inst_amounts_chk" CHECK ("amount_cents" > 0 AND "deducted_cents" >= 0 AND "deducted_cents" <= "amount_cents" AND "remaining_cents" >= 0 AND (("status" = 'cancelled' AND "remaining_cents" = 0) OR ("status" <> 'cancelled' AND "remaining_cents" = "amount_cents" - "deducted_cents"))),
  CONSTRAINT "prof_adv_inst_version_chk" CHECK ("version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "professional_advance_installments"
  ADD CONSTRAINT "professional_advance_installments_organization_id_organizations_id_fk"
  FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_advance_installments"
  ADD CONSTRAINT "prof_adv_inst_org_loc_fk"
  FOREIGN KEY ("organization_id", "location_id") REFERENCES "public"."locations"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_advance_installments"
  ADD CONSTRAINT "prof_adv_inst_org_adv_fk"
  FOREIGN KEY ("organization_id", "advance_id") REFERENCES "public"."professional_advances"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_advance_installments"
  ADD CONSTRAINT "prof_adv_inst_org_prof_fk"
  FOREIGN KEY ("organization_id", "professional_profile_id") REFERENCES "public"."professional_profiles"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "prof_adv_inst_org_loc_prof_fn_idx"
  ON "professional_advance_installments" USING btree ("organization_id", "location_id", "professional_profile_id", "target_fortnight_key", "status");
--> statement-breakpoint
CREATE TABLE "professional_settlement_deductions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "location_id" uuid NOT NULL,
  "payout_id" uuid NOT NULL,
  "professional_profile_id" uuid NOT NULL,
  "deduction_kind" text NOT NULL,
  "consumption_debit_id" uuid,
  "advance_installment_id" uuid,
  "amount_cents" integer NOT NULL,
  "balance_before_cents" integer NOT NULL,
  "balance_after_cents" integer NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "prof_settle_ded_kind_target_chk" CHECK (("deduction_kind" = 'consumption_debit' AND "consumption_debit_id" IS NOT NULL AND "advance_installment_id" IS NULL) OR ("deduction_kind" = 'advance_installment' AND "advance_installment_id" IS NOT NULL AND "consumption_debit_id" IS NULL)),
  CONSTRAINT "prof_settle_ded_amounts_chk" CHECK ("amount_cents" > 0 AND "balance_before_cents" >= "amount_cents" AND "balance_after_cents" = "balance_before_cents" - "amount_cents")
);
--> statement-breakpoint
ALTER TABLE "professional_settlement_deductions"
  ADD CONSTRAINT "professional_settlement_deductions_organization_id_organizations_id_fk"
  FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_settlement_deductions"
  ADD CONSTRAINT "prof_settle_ded_org_loc_fk"
  FOREIGN KEY ("organization_id", "location_id") REFERENCES "public"."locations"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_settlement_deductions"
  ADD CONSTRAINT "prof_settle_ded_org_payout_fk"
  FOREIGN KEY ("organization_id", "payout_id") REFERENCES "public"."commission_payouts"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_settlement_deductions"
  ADD CONSTRAINT "prof_settle_ded_org_prof_fk"
  FOREIGN KEY ("organization_id", "professional_profile_id") REFERENCES "public"."professional_profiles"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_settlement_deductions"
  ADD CONSTRAINT "prof_settle_ded_org_cons_fk"
  FOREIGN KEY ("organization_id", "consumption_debit_id") REFERENCES "public"."professional_consumption_debits"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_settlement_deductions"
  ADD CONSTRAINT "prof_settle_ded_org_adv_fk"
  FOREIGN KEY ("organization_id", "advance_installment_id") REFERENCES "public"."professional_advance_installments"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "prof_settle_ded_payout_cons_uidx"
  ON "professional_settlement_deductions" USING btree ("payout_id", "consumption_debit_id")
  WHERE "consumption_debit_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "prof_settle_ded_payout_adv_uidx"
  ON "professional_settlement_deductions" USING btree ("payout_id", "advance_installment_id")
  WHERE "advance_installment_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "prof_settle_ded_org_payout_idx"
  ON "professional_settlement_deductions" USING btree ("organization_id", "payout_id");
--> statement-breakpoint
CREATE TABLE "professional_settlement_adjustments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "location_id" uuid NOT NULL,
  "professional_profile_id" uuid NOT NULL,
  "adjustment_kind" text NOT NULL,
  "source_command_id" uuid,
  "source_debit_id" uuid,
  "applied_payout_id" uuid,
  "signed_amount_cents" integer NOT NULL,
  "status" text DEFAULT 'open' NOT NULL,
  "occurred_date" date NOT NULL,
  "reason" text NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "recorded_by_user_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "prof_settle_adj_kind_chk" CHECK ("adjustment_kind" IN ('consumption_refund_credit', 'manual_credit', 'manual_debit')),
  CONSTRAINT "prof_settle_adj_status_chk" CHECK ("status" IN ('open', 'settled', 'cancelled')),
  CONSTRAINT "prof_settle_adj_amount_chk" CHECK ("signed_amount_cents" <> 0),
  CONSTRAINT "prof_settle_adj_reason_chk" CHECK (length(btrim("reason")) >= 3),
  CONSTRAINT "prof_settle_adj_version_chk" CHECK ("version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "professional_settlement_adjustments"
  ADD CONSTRAINT "professional_settlement_adjustments_organization_id_organizations_id_fk"
  FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_settlement_adjustments"
  ADD CONSTRAINT "professional_settlement_adjustments_recorded_by_user_id_user_id_fk"
  FOREIGN KEY ("recorded_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_settlement_adjustments"
  ADD CONSTRAINT "prof_settle_adj_org_loc_fk"
  FOREIGN KEY ("organization_id", "location_id") REFERENCES "public"."locations"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_settlement_adjustments"
  ADD CONSTRAINT "prof_settle_adj_org_prof_fk"
  FOREIGN KEY ("organization_id", "professional_profile_id") REFERENCES "public"."professional_profiles"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_settlement_adjustments"
  ADD CONSTRAINT "prof_settle_adj_org_loc_cmd_fk"
  FOREIGN KEY ("organization_id", "location_id", "source_command_id") REFERENCES "public"."commands"("organization_id", "location_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_settlement_adjustments"
  ADD CONSTRAINT "prof_settle_adj_org_debit_fk"
  FOREIGN KEY ("organization_id", "source_debit_id") REFERENCES "public"."professional_consumption_debits"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "professional_settlement_adjustments"
  ADD CONSTRAINT "prof_settle_adj_org_payout_fk"
  FOREIGN KEY ("organization_id", "applied_payout_id") REFERENCES "public"."commission_payouts"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "prof_settle_adj_org_loc_prof_status_idx"
  ON "professional_settlement_adjustments" USING btree ("organization_id", "location_id", "professional_profile_id", "status");

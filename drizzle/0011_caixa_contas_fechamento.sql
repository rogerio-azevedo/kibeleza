CREATE TABLE "cash_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"financial_account_id" uuid NOT NULL,
	"terminal_code" text DEFAULT 'caixa-principal' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"opening_float_cents" integer DEFAULT 0 NOT NULL,
	"expected_cash_cents" integer,
	"counted_cash_cents" integer,
	"discrepancy_cents" integer,
	"discrepancy_reason" text,
	"closing_summary_snapshot" jsonb,
	"opened_by_user_id" text,
	"closed_by_user_id" text,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_sessions_org_loc_id_uq" UNIQUE("organization_id","location_id","id"),
	CONSTRAINT "cash_sessions_status_chk" CHECK ("cash_sessions"."status" IN ('open', 'closed')),
	CONSTRAINT "cash_sessions_opening_float_chk" CHECK ("cash_sessions"."opening_float_cents" >= 0),
	CONSTRAINT "cash_sessions_closed_reconciliation_chk" CHECK ("cash_sessions"."status" <> 'closed' OR ("cash_sessions"."expected_cash_cents" IS NOT NULL AND "cash_sessions"."counted_cash_cents" IS NOT NULL AND "cash_sessions"."counted_cash_cents" >= 0 AND "cash_sessions"."discrepancy_cents" = "cash_sessions"."counted_cash_cents" - "cash_sessions"."expected_cash_cents" AND ("cash_sessions"."discrepancy_cents" = 0 OR ("cash_sessions"."discrepancy_reason" IS NOT NULL AND length(btrim("cash_sessions"."discrepancy_reason")) >= 3)))),
	CONSTRAINT "cash_sessions_version_chk" CHECK ("cash_sessions"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "expense_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_normalized" text NOT NULL,
	"kind" text DEFAULT 'expense' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_categories_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "expense_categories_org_name_uq" UNIQUE("organization_id","name_normalized"),
	CONSTRAINT "expense_categories_kind_chk" CHECK ("expense_categories"."kind" IN ('expense', 'withdrawal', 'supply', 'other')),
	CONSTRAINT "expense_categories_status_chk" CHECK ("expense_categories"."status" IN ('active', 'inactive'))
);
--> statement-breakpoint
CREATE TABLE "financial_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"name" text NOT NULL,
	"account_type" text NOT NULL,
	"is_default_cash" boolean DEFAULT false NOT NULL,
	"description" text,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "financial_accounts_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "financial_accounts_org_loc_id_uq" UNIQUE("organization_id","location_id","id"),
	CONSTRAINT "financial_accounts_type_chk" CHECK ("financial_accounts"."account_type" IN ('cash_register', 'bank_account', 'acquirer_wallet', 'other')),
	CONSTRAINT "financial_accounts_status_chk" CHECK ("financial_accounts"."status" IN ('active', 'inactive')),
	CONSTRAINT "financial_accounts_version_chk" CHECK ("financial_accounts"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "financial_settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"target_type" text NOT NULL,
	"receivable_id" uuid,
	"payable_id" uuid,
	"financial_account_id" uuid NOT NULL,
	"ledger_entry_id" uuid NOT NULL,
	"settled_amount_cents" integer NOT NULL,
	"settlement_date" date NOT NULL,
	"notes" text,
	"recorded_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "financial_settlements_target_chk" CHECK (("financial_settlements"."target_type" = 'receivable' AND "financial_settlements"."receivable_id" IS NOT NULL AND "financial_settlements"."payable_id" IS NULL) OR ("financial_settlements"."target_type" = 'payable' AND "financial_settlements"."payable_id" IS NOT NULL AND "financial_settlements"."receivable_id" IS NULL)),
	CONSTRAINT "financial_settlements_amount_chk" CHECK ("financial_settlements"."settled_amount_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "ledger_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"financial_account_id" uuid NOT NULL,
	"cash_session_id" uuid,
	"command_id" uuid,
	"command_payment_id" uuid,
	"receivable_id" uuid,
	"payable_id" uuid,
	"expense_category_id" uuid,
	"transfer_group_id" uuid,
	"reference_entry_id" uuid,
	"entry_type" text NOT NULL,
	"direction" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"signed_amount_cents" integer NOT NULL,
	"affects_revenue" boolean DEFAULT false NOT NULL,
	"description" text NOT NULL,
	"reason" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recorded_by_user_id" text,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_entries_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "ledger_entries_type_chk" CHECK ("ledger_entries"."entry_type" IN ('opening_balance', 'command_receipt', 'cash_supply', 'cash_withdrawal', 'transfer_out', 'transfer_in', 'receivable_settlement', 'payable_settlement', 'refund', 'adjustment')),
	CONSTRAINT "ledger_entries_direction_chk" CHECK ("ledger_entries"."direction" IN ('in', 'out')),
	CONSTRAINT "ledger_entries_signed_chk" CHECK ("ledger_entries"."amount_cents" > 0 AND (("ledger_entries"."direction" = 'in' AND "ledger_entries"."signed_amount_cents" = "ledger_entries"."amount_cents") OR ("ledger_entries"."direction" = 'out' AND "ledger_entries"."signed_amount_cents" = -"ledger_entries"."amount_cents")))
);
--> statement-breakpoint
CREATE TABLE "payables" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"expense_category_id" uuid,
	"payee_name" text NOT NULL,
	"description" text NOT NULL,
	"due_date" date NOT NULL,
	"amount_cents" integer NOT NULL,
	"settled_cents" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"notes" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payables_org_loc_id_uq" UNIQUE("organization_id","location_id","id"),
	CONSTRAINT "payables_status_chk" CHECK ("payables"."status" IN ('open', 'partially_settled', 'settled', 'cancelled')),
	CONSTRAINT "payables_amounts_chk" CHECK ("payables"."amount_cents" > 0 AND "payables"."settled_cents" >= 0 AND "payables"."settled_cents" <= "payables"."amount_cents"),
	CONSTRAINT "payables_version_chk" CHECK ("payables"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "receivables" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"command_id" uuid,
	"command_payment_id" uuid,
	"command_payment_installment_id" uuid,
	"customer_profile_id" uuid,
	"destination_account_id" uuid,
	"source_type" text NOT NULL,
	"description" text NOT NULL,
	"gross_cents" integer NOT NULL,
	"fee_cents" integer DEFAULT 0 NOT NULL,
	"net_cents" integer NOT NULL,
	"settled_cents" integer DEFAULT 0 NOT NULL,
	"due_date" date NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receivables_org_loc_id_uq" UNIQUE("organization_id","location_id","id"),
	CONSTRAINT "receivables_source_type_chk" CHECK ("receivables"."source_type" IN ('card_installment', 'credit_sale', 'manual')),
	CONSTRAINT "receivables_status_chk" CHECK ("receivables"."status" IN ('open', 'partially_settled', 'settled', 'reversed')),
	CONSTRAINT "receivables_amounts_chk" CHECK ("receivables"."gross_cents" > 0 AND "receivables"."fee_cents" >= 0 AND "receivables"."fee_cents" <= "receivables"."gross_cents" AND "receivables"."net_cents" = "receivables"."gross_cents" - "receivables"."fee_cents" AND "receivables"."settled_cents" >= 0 AND "receivables"."settled_cents" <= "receivables"."net_cents"),
	CONSTRAINT "receivables_version_chk" CHECK ("receivables"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "commands" ADD COLUMN "financial_status" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "commands" ADD COLUMN "refunded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "commands" ADD COLUMN "refunded_by_user_id" text;--> statement-breakpoint
ALTER TABLE "commands" ADD COLUMN "refund_reason" text;--> statement-breakpoint
ALTER TABLE "commands" ADD COLUMN "checkout_idempotency_key" text;--> statement-breakpoint
ALTER TABLE "payment_methods" ADD COLUMN "destination_account_id" uuid;--> statement-breakpoint
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_opened_by_user_id_user_id_fk" FOREIGN KEY ("opened_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_closed_by_user_id_user_id_fk" FOREIGN KEY ("closed_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_account_fk" FOREIGN KEY ("organization_id","location_id","financial_account_id") REFERENCES "public"."financial_accounts"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD CONSTRAINT "financial_accounts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD CONSTRAINT "financial_accounts_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD CONSTRAINT "financial_accounts_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD CONSTRAINT "financial_accounts_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_settlements" ADD CONSTRAINT "financial_settlements_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_settlements" ADD CONSTRAINT "financial_settlements_recorded_by_user_id_user_id_fk" FOREIGN KEY ("recorded_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_settlements" ADD CONSTRAINT "financial_settlements_account_fk" FOREIGN KEY ("organization_id","location_id","financial_account_id") REFERENCES "public"."financial_accounts"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_settlements" ADD CONSTRAINT "financial_settlements_ledger_fk" FOREIGN KEY ("organization_id","ledger_entry_id") REFERENCES "public"."ledger_entries"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_settlements" ADD CONSTRAINT "financial_settlements_receivable_fk" FOREIGN KEY ("organization_id","location_id","receivable_id") REFERENCES "public"."receivables"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_settlements" ADD CONSTRAINT "financial_settlements_payable_fk" FOREIGN KEY ("organization_id","location_id","payable_id") REFERENCES "public"."payables"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_recorded_by_user_id_user_id_fk" FOREIGN KEY ("recorded_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_account_fk" FOREIGN KEY ("organization_id","location_id","financial_account_id") REFERENCES "public"."financial_accounts"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_cash_session_fk" FOREIGN KEY ("organization_id","location_id","cash_session_id") REFERENCES "public"."cash_sessions"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_cmd_fk" FOREIGN KEY ("organization_id","location_id","command_id") REFERENCES "public"."commands"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_payment_fk" FOREIGN KEY ("organization_id","command_payment_id") REFERENCES "public"."command_payments"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_receivable_fk" FOREIGN KEY ("organization_id","location_id","receivable_id") REFERENCES "public"."receivables"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_payable_fk" FOREIGN KEY ("organization_id","location_id","payable_id") REFERENCES "public"."payables"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_category_fk" FOREIGN KEY ("organization_id","expense_category_id") REFERENCES "public"."expense_categories"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payables" ADD CONSTRAINT "payables_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payables" ADD CONSTRAINT "payables_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payables" ADD CONSTRAINT "payables_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payables" ADD CONSTRAINT "payables_category_fk" FOREIGN KEY ("organization_id","expense_category_id") REFERENCES "public"."expense_categories"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivables" ADD CONSTRAINT "receivables_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivables" ADD CONSTRAINT "receivables_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivables" ADD CONSTRAINT "receivables_cmd_fk" FOREIGN KEY ("organization_id","location_id","command_id") REFERENCES "public"."commands"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivables" ADD CONSTRAINT "receivables_payment_fk" FOREIGN KEY ("organization_id","command_payment_id") REFERENCES "public"."command_payments"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivables" ADD CONSTRAINT "receivables_installment_fk" FOREIGN KEY ("organization_id","command_payment_installment_id") REFERENCES "public"."command_payment_installments"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivables" ADD CONSTRAINT "receivables_customer_fk" FOREIGN KEY ("organization_id","customer_profile_id") REFERENCES "public"."customer_profiles"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivables" ADD CONSTRAINT "receivables_dest_account_fk" FOREIGN KEY ("organization_id","location_id","destination_account_id") REFERENCES "public"."financial_accounts"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cash_sessions_one_open_per_terminal_uidx" ON "cash_sessions" USING btree ("organization_id","location_id","terminal_code") WHERE "cash_sessions"."status" = 'open';--> statement-breakpoint
CREATE INDEX "cash_sessions_org_loc_opened_idx" ON "cash_sessions" USING btree ("organization_id","location_id","opened_at");--> statement-breakpoint
CREATE INDEX "financial_accounts_org_loc_status_idx" ON "financial_accounts" USING btree ("organization_id","location_id","status");--> statement-breakpoint
CREATE INDEX "financial_settlements_org_loc_date_idx" ON "financial_settlements" USING btree ("organization_id","location_id","settlement_date");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_entries_org_idem_uidx" ON "ledger_entries" USING btree ("organization_id","idempotency_key") WHERE "ledger_entries"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ledger_entries_account_occurred_idx" ON "ledger_entries" USING btree ("organization_id","financial_account_id","occurred_at");--> statement-breakpoint
CREATE INDEX "ledger_entries_session_idx" ON "ledger_entries" USING btree ("organization_id","cash_session_id");--> statement-breakpoint
CREATE INDEX "ledger_entries_cmd_idx" ON "ledger_entries" USING btree ("organization_id","command_id");--> statement-breakpoint
CREATE INDEX "payables_org_loc_due_status_idx" ON "payables" USING btree ("organization_id","location_id","status","due_date");--> statement-breakpoint
CREATE UNIQUE INDEX "receivables_org_inst_uidx" ON "receivables" USING btree ("organization_id","command_payment_installment_id") WHERE "receivables"."command_payment_installment_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "receivables_org_loc_due_status_idx" ON "receivables" USING btree ("organization_id","location_id","status","due_date");--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_refunded_by_user_id_user_id_fk" FOREIGN KEY ("refunded_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "commands_org_loc_checkout_idem_uidx" ON "commands" USING btree ("organization_id","location_id","checkout_idempotency_key") WHERE "commands"."checkout_idempotency_key" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_financial_status_chk" CHECK ("commands"."financial_status" IN ('pending', 'partially_settled', 'settled', 'refunded'));--> statement-breakpoint
ALTER TABLE "payment_methods" ADD CONSTRAINT "payment_methods_dest_account_fk" FOREIGN KEY ("organization_id","location_id","destination_account_id") REFERENCES "public"."financial_accounts"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
INSERT INTO "permissions" ("code", "description") VALUES
  ('commands:close', 'Fechar comandas com checkout transacional'),
  ('commands:refund', 'Estornar comandas encerradas com lançamentos compensatórios'),
  ('cash:operate', 'Abrir e fechar turno de caixa físico, registrar sangria e suprimento'),
  ('cash:manage', 'Consultar histórico de turnos, divergências e fechamentos por meio'),
  ('finance:view', 'Consultar contas financeiras, contas a receber, contas a pagar e fluxo'),
  ('finance:manage', 'Gerenciar contas financeiras, despesas/títulos e baixas manuais'),
  ('finance:transfer', 'Registrar transferências espelhadas entre contas financeiras')
ON CONFLICT ("code") DO UPDATE SET
  "description" = EXCLUDED."description";--> statement-breakpoint
INSERT INTO "role_permissions" ("role_code", "permission_code") VALUES
  ('proprietario', 'commands:close'),
  ('proprietario', 'commands:refund'),
  ('proprietario', 'cash:operate'),
  ('proprietario', 'cash:manage'),
  ('proprietario', 'finance:view'),
  ('proprietario', 'finance:manage'),
  ('proprietario', 'finance:transfer'),
  ('gestor', 'commands:close'),
  ('gestor', 'commands:refund'),
  ('gestor', 'cash:operate'),
  ('gestor', 'cash:manage'),
  ('gestor', 'finance:view'),
  ('gestor', 'finance:manage'),
  ('gestor', 'finance:transfer'),
  ('recepcionista', 'commands:close'),
  ('recepcionista', 'cash:operate')
ON CONFLICT ("role_code", "permission_code") DO NOTHING;
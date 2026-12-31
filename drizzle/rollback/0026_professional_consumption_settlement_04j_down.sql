-- Rollback seguro da migração 0026 (Plano 04J - consumo profissional, adiantamentos e acerto quinzenal).
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM drizzle.__drizzle_migrations
    WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations)
      AND hash = '270f44b32f21fe75add9a004c4fb06d0211be35377c4b8fb1f851a5f7d624ed4'
  ) THEN
    RAISE EXCEPTION 'Rollback 0026 bloqueado: migration posterior ou hash divergente.';
  END IF;
  IF EXISTS (SELECT 1 FROM "professional_settlement_adjustments")
     OR EXISTS (SELECT 1 FROM "professional_settlement_deductions")
     OR EXISTS (SELECT 1 FROM "professional_advance_installments")
     OR EXISTS (SELECT 1 FROM "professional_advances")
     OR EXISTS (SELECT 1 FROM "professional_consumption_debits")
     OR EXISTS (SELECT 1 FROM "appointments" WHERE "appointment_kind" <> 'customer' OR "customer_profile_id" IS NULL)
     OR EXISTS (SELECT 1 FROM "commands" WHERE "consumption_settlement_mode" <> 'none')
     OR EXISTS (SELECT 1 FROM "ledger_entries" WHERE "entry_type" = 'professional_advance')
     OR EXISTS (SELECT 1 FROM "commission_payouts" WHERE "fortnight_key" IS NOT NULL OR "status" <> 'confirmed' OR "total_adjustments_cents" <> 0 OR "total_consumption_deductions_cents" <> 0 OR "total_advance_deductions_cents" <> 0) THEN
    RAISE EXCEPTION 'Rollback 0026 bloqueado: existem registros ativos do Plano 04J.';
  END IF;
END $$;
DROP TABLE IF EXISTS "professional_settlement_adjustments";
DROP TABLE IF EXISTS "professional_settlement_deductions";
DROP TABLE IF EXISTS "professional_advance_installments";
DROP TABLE IF EXISTS "professional_advances";
DROP TABLE IF EXISTS "professional_consumption_debits";
ALTER TABLE "commission_payouts"
  DROP CONSTRAINT IF EXISTS "commission_payouts_total_chk",
  DROP CONSTRAINT IF EXISTS "commission_payouts_reversal_chk",
  DROP CONSTRAINT IF EXISTS "commission_payouts_status_chk",
  DROP CONSTRAINT IF EXISTS "commission_payouts_fortnight_chk",
  DROP CONSTRAINT IF EXISTS "commission_payouts_deductions_chk",
  DROP CONSTRAINT IF EXISTS "commission_payouts_reversed_by_user_id_user_id_fk";
DROP INDEX IF EXISTS "commission_payouts_org_loc_idem_uidx";
ALTER TABLE "commission_payouts"
  DROP COLUMN IF EXISTS "idempotency_key",
  DROP COLUMN IF EXISTS "preview_digest",
  DROP COLUMN IF EXISTS "reversal_reason",
  DROP COLUMN IF EXISTS "reversed_by_user_id",
  DROP COLUMN IF EXISTS "reversed_at",
  DROP COLUMN IF EXISTS "status",
  DROP COLUMN IF EXISTS "carry_forward_debt_cents",
  DROP COLUMN IF EXISTS "total_advance_deductions_cents",
  DROP COLUMN IF EXISTS "total_consumption_deductions_cents",
  DROP COLUMN IF EXISTS "total_adjustments_cents",
  DROP COLUMN IF EXISTS "period_end_date",
  DROP COLUMN IF EXISTS "period_start_date",
  DROP COLUMN IF EXISTS "fortnight_key";
ALTER TABLE "commission_payouts"
  ADD CONSTRAINT "commission_payouts_total_chk"
  CHECK ("total_payout_cents" = "total_commission_cents" + "total_tips_cents" AND "total_payout_cents" >= 0);
ALTER TABLE "ledger_entries"
  DROP CONSTRAINT IF EXISTS "ledger_entries_type_chk";
ALTER TABLE "ledger_entries"
  ADD CONSTRAINT "ledger_entries_type_chk"
  CHECK ("entry_type" IN ('opening_balance', 'command_receipt', 'cash_supply', 'cash_withdrawal', 'transfer_out', 'transfer_in', 'receivable_settlement', 'payable_settlement', 'refund', 'adjustment'));
ALTER TABLE "commands"
  DROP CONSTRAINT IF EXISTS "commands_consumption_settlement_kind_chk",
  DROP CONSTRAINT IF EXISTS "commands_consumption_settlement_mode_chk",
  DROP COLUMN IF EXISTS "consumption_settlement_mode";
DROP INDEX IF EXISTS "appointments_org_consumer_prof_time_idx";
ALTER TABLE "appointments"
  DROP CONSTRAINT IF EXISTS "appointments_consumer_ne_executor_chk",
  DROP CONSTRAINT IF EXISTS "appointments_owner_consistency_chk",
  DROP CONSTRAINT IF EXISTS "appointments_kind_chk",
  DROP CONSTRAINT IF EXISTS "appointments_org_consumer_prof_fk",
  DROP COLUMN IF EXISTS "consumer_professional_profile_id",
  DROP COLUMN IF EXISTS "appointment_kind",
  ALTER COLUMN "customer_profile_id" SET NOT NULL;
DELETE FROM drizzle.__drizzle_migrations
WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations)
  AND hash = '270f44b32f21fe75add9a004c4fb06d0211be35377c4b8fb1f851a5f7d624ed4';

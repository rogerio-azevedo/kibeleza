import { sql } from "drizzle-orm";
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { commands } from "./commands";
import { commissionPayouts } from "./commissions";
import { financialAccounts, ledgerEntries } from "./finance";
import { professionalProfiles } from "./team";
import { locations, organizations } from "./tenants";

export const CONSUMPTION_DEBIT_STATUSES = [
  "open",
  "partially_deducted",
  "settled",
  "reversed",
] as const;
export type ConsumptionDebitStatus =
  (typeof CONSUMPTION_DEBIT_STATUSES)[number];

export const PROFESSIONAL_ADVANCE_STATUSES = [
  "active",
  "settled",
  "cancelled",
] as const;
export type ProfessionalAdvanceStatus =
  (typeof PROFESSIONAL_ADVANCE_STATUSES)[number];

export const ADVANCE_INSTALLMENT_STATUSES = [
  "open",
  "partially_deducted",
  "settled",
  "cancelled",
] as const;
export type AdvanceInstallmentStatus =
  (typeof ADVANCE_INSTALLMENT_STATUSES)[number];

export const SETTLEMENT_DEDUCTION_KINDS = [
  "consumption_debit",
  "advance_installment",
] as const;
export type SettlementDeductionKind =
  (typeof SETTLEMENT_DEDUCTION_KINDS)[number];

export const SETTLEMENT_ADJUSTMENT_KINDS = [
  "consumption_refund_credit",
  "manual_credit",
  "manual_debit",
] as const;
export type SettlementAdjustmentKind =
  (typeof SETTLEMENT_ADJUSTMENT_KINDS)[number];

export const SETTLEMENT_ADJUSTMENT_STATUSES = [
  "open",
  "settled",
  "cancelled",
] as const;
export type SettlementAdjustmentStatus =
  (typeof SETTLEMENT_ADJUSTMENT_STATUSES)[number];

/**
 * Débito imutável gerado quando uma comanda de consumo profissional é fechada
 * na modalidade "Descontar da comissão" (Plano 04J).
 * - UNIQUE(organization_id, command_id) impede cobrança/abatimento duplicado.
 * - Pertence estritamente ao profissional CONSUMIDOR (nunca ao executor).
 * - Não cria entrada fictícia no caixa.
 */
export const professionalConsumptionDebits = pgTable(
  "professional_consumption_debits",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    professionalProfileId: uuid("professional_profile_id").notNull(),
    professionalNameSnapshot: text("professional_name_snapshot").notNull(),
    commandId: uuid("command_id").notNull(),
    commandNumberSnapshot: integer("command_number_snapshot").notNull(),
    occurredDate: date("occurred_date", { mode: "string" }).notNull(),
    originalAmountCents: integer("original_amount_cents").notNull(),
    deductedAmountCents: integer("deducted_amount_cents").notNull().default(0),
    remainingAmountCents: integer("remaining_amount_cents").notNull(),
    status: text("status")
      .$type<ConsumptionDebitStatus>()
      .notNull()
      .default("open"),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    reversedByUserId: text("reversed_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    reversalReason: text("reversal_reason"),
    version: integer("version").notNull().default(1),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("prof_cons_debits_org_id_uq").on(table.organizationId, table.id),
    unique("prof_cons_debits_org_cmd_uq").on(
      table.organizationId,
      table.commandId,
    ),
    foreignKey({
      name: "prof_cons_debits_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "prof_cons_debits_org_prof_fk",
      columns: [table.organizationId, table.professionalProfileId],
      foreignColumns: [
        professionalProfiles.organizationId,
        professionalProfiles.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "prof_cons_debits_org_loc_cmd_fk",
      columns: [table.organizationId, table.locationId, table.commandId],
      foreignColumns: [
        commands.organizationId,
        commands.locationId,
        commands.id,
      ],
    }).onDelete("restrict"),
    index("prof_cons_debits_org_loc_prof_status_idx").on(
      table.organizationId,
      table.locationId,
      table.professionalProfileId,
      table.status,
      table.occurredDate,
    ),
    check(
      "prof_cons_debits_status_chk",
      sql`${table.status} IN ('open', 'partially_deducted', 'settled', 'reversed')`,
    ),
    check(
      "prof_cons_debits_amounts_chk",
      sql`${table.originalAmountCents} > 0 AND ${table.deductedAmountCents} >= 0 AND ${table.deductedAmountCents} <= ${table.originalAmountCents} AND ${table.remainingAmountCents} >= 0 AND ((${table.status} = 'reversed' AND ${table.remainingAmountCents} = 0) OR (${table.status} <> 'reversed' AND ${table.remainingAmountCents} = ${table.originalAmountCents} - ${table.deductedAmountCents}))`,
    ),
    check("prof_cons_debits_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Adiantamentos concedidos ao profissional com desembolso efetivo único
 * e imputação parcelada por quinzena (Plano 04J).
 */
export const professionalAdvances = pgTable(
  "professional_advances",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    professionalProfileId: uuid("professional_profile_id").notNull(),
    professionalNameSnapshot: text("professional_name_snapshot").notNull(),
    totalAmountCents: integer("total_amount_cents").notNull(),
    installmentsCount: integer("installments_count").notNull().default(1),
    firstFortnightKey: text("first_fortnight_key").notNull(),
    disbursementDate: date("disbursement_date", { mode: "string" }).notNull(),
    disbursedAt: timestamp("disbursed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    financialAccountId: uuid("financial_account_id"),
    ledgerEntryId: uuid("ledger_entry_id"),
    paymentReference: text("payment_reference"),
    reason: text("reason").notNull(),
    status: text("status")
      .$type<ProfessionalAdvanceStatus>()
      .notNull()
      .default("active"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledByUserId: text("cancelled_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    cancellationReason: text("cancellation_reason"),
    idempotencyKey: text("idempotency_key"),
    version: integer("version").notNull().default(1),
    recordedByUserId: text("recorded_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("prof_advances_org_id_uq").on(table.organizationId, table.id),
    uniqueIndex("prof_advances_org_loc_idem_uidx")
      .on(table.organizationId, table.locationId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    uniqueIndex("prof_advances_org_ledger_uidx")
      .on(table.organizationId, table.ledgerEntryId)
      .where(sql`${table.ledgerEntryId} IS NOT NULL`),
    foreignKey({
      name: "prof_advances_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "prof_advances_org_prof_fk",
      columns: [table.organizationId, table.professionalProfileId],
      foreignColumns: [
        professionalProfiles.organizationId,
        professionalProfiles.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "prof_advances_org_loc_acc_fk",
      columns: [table.organizationId, table.locationId, table.financialAccountId],
      foreignColumns: [
        financialAccounts.organizationId,
        financialAccounts.locationId,
        financialAccounts.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "prof_advances_org_ledger_fk",
      columns: [table.organizationId, table.ledgerEntryId],
      foreignColumns: [ledgerEntries.organizationId, ledgerEntries.id],
    }).onDelete("restrict"),
    index("prof_advances_org_loc_prof_status_idx").on(
      table.organizationId,
      table.locationId,
      table.professionalProfileId,
      table.status,
    ),
    check("prof_advances_amount_chk", sql`${table.totalAmountCents} > 0`),
    check(
      "prof_advances_installments_chk",
      sql`${table.installmentsCount} >= 1 AND ${table.installmentsCount} <= 24`,
    ),
    check(
      "prof_advances_fortnight_chk",
      sql`${table.firstFortnightKey} ~ '^[0-9]{4}-(0[1-9]|1[0-2])-Q[12]$'`,
    ),
    check(
      "prof_advances_reason_chk",
      sql`length(btrim(${table.reason})) >= 3`,
    ),
    check(
      "prof_advances_status_chk",
      sql`${table.status} IN ('active', 'settled', 'cancelled')`,
    ),
    check(
      "prof_advances_cancel_reason_chk",
      sql`${table.status} <> 'cancelled' OR (${table.cancellationReason} IS NOT NULL AND length(btrim(${table.cancellationReason})) >= 3)`,
    ),
    check("prof_advances_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Parcelas determinísticas de um adiantamento por quinzena (última parcela absorve centavos).
 * Saldo remanescente não amortizado carrega automaticamente para as quinzenas seguintes.
 */
export const professionalAdvanceInstallments = pgTable(
  "professional_advance_installments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    advanceId: uuid("advance_id").notNull(),
    professionalProfileId: uuid("professional_profile_id").notNull(),
    installmentNumber: integer("installment_number").notNull(),
    totalInstallments: integer("total_installments").notNull(),
    targetFortnightKey: text("target_fortnight_key").notNull(),
    amountCents: integer("amount_cents").notNull(),
    deductedCents: integer("deducted_cents").notNull().default(0),
    remainingCents: integer("remaining_cents").notNull(),
    status: text("status")
      .$type<AdvanceInstallmentStatus>()
      .notNull()
      .default("open"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("prof_adv_inst_org_id_uq").on(table.organizationId, table.id),
    unique("prof_adv_inst_advance_num_uq").on(
      table.advanceId,
      table.installmentNumber,
    ),
    foreignKey({
      name: "prof_adv_inst_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "prof_adv_inst_org_adv_fk",
      columns: [table.organizationId, table.advanceId],
      foreignColumns: [
        professionalAdvances.organizationId,
        professionalAdvances.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "prof_adv_inst_org_prof_fk",
      columns: [table.organizationId, table.professionalProfileId],
      foreignColumns: [
        professionalProfiles.organizationId,
        professionalProfiles.id,
      ],
    }).onDelete("restrict"),
    index("prof_adv_inst_org_loc_prof_fn_idx").on(
      table.organizationId,
      table.locationId,
      table.professionalProfileId,
      table.targetFortnightKey,
      table.status,
    ),
    check(
      "prof_adv_inst_num_chk",
      sql`${table.installmentNumber} >= 1 AND ${table.totalInstallments} >= ${table.installmentNumber}`,
    ),
    check(
      "prof_adv_inst_fortnight_chk",
      sql`${table.targetFortnightKey} ~ '^[0-9]{4}-(0[1-9]|1[0-2])-Q[12]$'`,
    ),
    check(
      "prof_adv_inst_status_chk",
      sql`${table.status} IN ('open', 'partially_deducted', 'settled', 'cancelled')`,
    ),
    check(
      "prof_adv_inst_amounts_chk",
      sql`${table.amountCents} > 0 AND ${table.deductedCents} >= 0 AND ${table.deductedCents} <= ${table.amountCents} AND ${table.remainingCents} >= 0 AND ((${table.status} = 'cancelled' AND ${table.remainingCents} = 0) OR (${table.status} <> 'cancelled' AND ${table.remainingCents} = ${table.amountCents} - ${table.deductedCents}))`,
    ),
    check("prof_adv_inst_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Vínculo itemizado e imutável dos abatimentos aplicados em cada acerto quinzenal
 * (`commission_payouts`), guardando saldo anterior, valor abatido e saldo posterior.
 */
export const professionalSettlementDeductions = pgTable(
  "professional_settlement_deductions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    payoutId: uuid("payout_id").notNull(),
    professionalProfileId: uuid("professional_profile_id").notNull(),
    deductionKind: text("deduction_kind")
      .$type<SettlementDeductionKind>()
      .notNull(),
    consumptionDebitId: uuid("consumption_debit_id"),
    advanceInstallmentId: uuid("advance_installment_id"),
    amountCents: integer("amount_cents").notNull(),
    balanceBeforeCents: integer("balance_before_cents").notNull(),
    balanceAfterCents: integer("balance_after_cents").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("prof_settle_ded_payout_cons_uidx")
      .on(table.payoutId, table.consumptionDebitId)
      .where(sql`${table.consumptionDebitId} IS NOT NULL`),
    uniqueIndex("prof_settle_ded_payout_adv_uidx")
      .on(table.payoutId, table.advanceInstallmentId)
      .where(sql`${table.advanceInstallmentId} IS NOT NULL`),
    foreignKey({
      name: "prof_settle_ded_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "prof_settle_ded_org_payout_fk",
      columns: [table.organizationId, table.payoutId],
      foreignColumns: [commissionPayouts.organizationId, commissionPayouts.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "prof_settle_ded_org_prof_fk",
      columns: [table.organizationId, table.professionalProfileId],
      foreignColumns: [
        professionalProfiles.organizationId,
        professionalProfiles.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "prof_settle_ded_org_cons_fk",
      columns: [table.organizationId, table.consumptionDebitId],
      foreignColumns: [
        professionalConsumptionDebits.organizationId,
        professionalConsumptionDebits.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "prof_settle_ded_org_adv_fk",
      columns: [table.organizationId, table.advanceInstallmentId],
      foreignColumns: [
        professionalAdvanceInstallments.organizationId,
        professionalAdvanceInstallments.id,
      ],
    }).onDelete("restrict"),
    index("prof_settle_ded_org_payout_idx").on(
      table.organizationId,
      table.payoutId,
    ),
    check(
      "prof_settle_ded_kind_target_chk",
      sql`(${table.deductionKind} = 'consumption_debit' AND ${table.consumptionDebitId} IS NOT NULL AND ${table.advanceInstallmentId} IS NULL) OR (${table.deductionKind} = 'advance_installment' AND ${table.advanceInstallmentId} IS NOT NULL AND ${table.consumptionDebitId} IS NULL)`,
    ),
    check(
      "prof_settle_ded_amounts_chk",
      sql`${table.amountCents} > 0 AND ${table.balanceBeforeCents} >= ${table.amountCents} AND ${table.balanceAfterCents} = ${table.balanceBeforeCents} - ${table.amountCents}`,
    ),
  ],
);

/**
 * Ajustes compensatórios de acerto profissional (ex.: crédito compensatório
 * quando uma comanda de consumo já abatida em quinzena anterior é estornada).
 */
export const professionalSettlementAdjustments = pgTable(
  "professional_settlement_adjustments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    professionalProfileId: uuid("professional_profile_id").notNull(),
    adjustmentKind: text("adjustment_kind")
      .$type<SettlementAdjustmentKind>()
      .notNull(),
    sourceCommandId: uuid("source_command_id"),
    sourceDebitId: uuid("source_debit_id"),
    appliedPayoutId: uuid("applied_payout_id"),
    signedAmountCents: integer("signed_amount_cents").notNull(),
    status: text("status")
      .$type<SettlementAdjustmentStatus>()
      .notNull()
      .default("open"),
    occurredDate: date("occurred_date", { mode: "string" }).notNull(),
    reason: text("reason").notNull(),
    version: integer("version").notNull().default(1),
    recordedByUserId: text("recorded_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "prof_settle_adj_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "prof_settle_adj_org_prof_fk",
      columns: [table.organizationId, table.professionalProfileId],
      foreignColumns: [
        professionalProfiles.organizationId,
        professionalProfiles.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "prof_settle_adj_org_loc_cmd_fk",
      columns: [table.organizationId, table.locationId, table.sourceCommandId],
      foreignColumns: [
        commands.organizationId,
        commands.locationId,
        commands.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "prof_settle_adj_org_debit_fk",
      columns: [table.organizationId, table.sourceDebitId],
      foreignColumns: [
        professionalConsumptionDebits.organizationId,
        professionalConsumptionDebits.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "prof_settle_adj_org_payout_fk",
      columns: [table.organizationId, table.appliedPayoutId],
      foreignColumns: [commissionPayouts.organizationId, commissionPayouts.id],
    }).onDelete("restrict"),
    index("prof_settle_adj_org_loc_prof_status_idx").on(
      table.organizationId,
      table.locationId,
      table.professionalProfileId,
      table.status,
    ),
    check(
      "prof_settle_adj_kind_chk",
      sql`${table.adjustmentKind} IN ('consumption_refund_credit', 'manual_credit', 'manual_debit')`,
    ),
    check(
      "prof_settle_adj_status_chk",
      sql`${table.status} IN ('open', 'settled', 'cancelled')`,
    ),
    check("prof_settle_adj_amount_chk", sql`${table.signedAmountCents} <> 0`),
    check(
      "prof_settle_adj_reason_chk",
      sql`length(btrim(${table.reason})) >= 3`,
    ),
    check("prof_settle_adj_version_chk", sql`${table.version} >= 1`),
  ],
);

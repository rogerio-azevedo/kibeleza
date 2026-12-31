import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { commands } from "./commands";
import type { PersonStatus } from "./people";
import { locations, organizations } from "./tenants";

export const PAYMENT_METHOD_TYPES = [
  "cash",
  "pix",
  "debit_card",
  "credit_card",
  "bank_transfer",
  "credit_receivable",
  "other",
] as const;
export type PaymentMethodType = (typeof PAYMENT_METHOD_TYPES)[number];

export const COMMAND_PAYMENT_STATUSES = [
  "staged",
  "confirmed",
  "reversed",
  "voided",
] as const;
export type CommandPaymentStatus = (typeof COMMAND_PAYMENT_STATUSES)[number];

export const PAYMENT_INSTALLMENT_STATUSES = [
  "planned",
  "receivable",
  "settled",
  "reversed",
] as const;
export type PaymentInstallmentStatus =
  (typeof PAYMENT_INSTALLMENT_STATUSES)[number];

/**
 * Meios de pagamento configurados por organização e unidade (Plano 04B).
 * - Inativação preserva todos os snapshots de pagamentos históricos.
 * - Taxas armazenadas em pontos-base inteiros (bps: 0..10000, onde 249 = 2,49%).
 */
export const paymentMethods = pgTable(
  "payment_methods",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    name: text("name").notNull(),
    methodType: text("method_type").$type<PaymentMethodType>().notNull(),
    destinationLabel: text("destination_label").notNull(),
    destinationAccountId: uuid("destination_account_id"),
    requiresOpenCashSession: boolean("requires_open_cash_session")
      .notNull()
      .default(false),
    acceptsCardBrand: boolean("accepts_card_brand").notNull().default(false),
    allowedBrands: jsonb("allowed_brands").$type<string[]>().notNull().default([]),
    maxInstallments: integer("max_installments").notNull().default(1),
    defaultSettlementDays: integer("default_settlement_days")
      .notNull()
      .default(0),
    defaultFeeBps: integer("default_fee_bps").notNull().default(0),
    status: text("status").$type<PersonStatus>().notNull().default("active"),
    sortOrder: integer("sort_order").notNull().default(0),
    effectiveFrom: date("effective_from", { mode: "string" })
      .notNull()
      .default(sql`CURRENT_DATE`),
    effectiveUntil: date("effective_until", { mode: "string" }),
    version: integer("version").notNull().default(1),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    updatedByUserId: text("updated_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    inactivatedAt: timestamp("inactivated_at", { withTimezone: true }),
  },
  (table) => [
    unique("payment_methods_org_id_uq").on(table.organizationId, table.id),
    unique("payment_methods_org_loc_id_uq").on(
      table.organizationId,
      table.locationId,
      table.id,
    ),
    foreignKey({
      name: "payment_methods_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    index("payment_methods_org_loc_status_idx").on(
      table.organizationId,
      table.locationId,
      table.status,
      table.sortOrder,
    ),
    check(
      "payment_methods_type_chk",
      sql`${table.methodType} IN ('cash', 'pix', 'debit_card', 'credit_card', 'bank_transfer', 'credit_receivable', 'other')`,
    ),
    check(
      "payment_methods_brand_card_chk",
      sql`${table.acceptsCardBrand} = false OR ${table.methodType} IN ('debit_card', 'credit_card')`,
    ),
    check(
      "payment_methods_installments_chk",
      sql`${table.maxInstallments} >= 1 AND ${table.maxInstallments} <= 24 AND (${table.methodType} IN ('credit_card', 'credit_receivable') OR ${table.maxInstallments} = 1)`,
    ),
    check(
      "payment_methods_settlement_days_chk",
      sql`${table.defaultSettlementDays} >= 0 AND ${table.defaultSettlementDays} <= 365`,
    ),
    check(
      "payment_methods_fee_bps_chk",
      sql`${table.defaultFeeBps} >= 0 AND ${table.defaultFeeBps} <= 10000`,
    ),
    check(
      "payment_methods_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
    check(
      "payment_methods_effective_chk",
      sql`${table.effectiveUntil} IS NULL OR ${table.effectiveUntil} >= ${table.effectiveFrom}`,
    ),
    check("payment_methods_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Regras versionadas de taxa e prazo de liquidação por faixa de parcelas, bandeira opcional e vigência.
 */
export const paymentMethodRules = pgTable(
  "payment_method_rules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    paymentMethodId: uuid("payment_method_id").notNull(),
    cardBrand: text("card_brand"),
    minInstallments: integer("min_installments").notNull().default(1),
    maxInstallments: integer("max_installments").notNull().default(1),
    feeBps: integer("fee_bps").notNull(),
    settlementDays: integer("settlement_days").notNull(),
    effectiveFrom: date("effective_from", { mode: "string" })
      .notNull()
      .default(sql`CURRENT_DATE`),
    effectiveUntil: date("effective_until", { mode: "string" }),
    status: text("status").$type<PersonStatus>().notNull().default("active"),
    version: integer("version").notNull().default(1),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    updatedByUserId: text("updated_by_user_id").references(() => user.id, {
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
      name: "payment_method_rules_method_fk",
      columns: [table.organizationId, table.locationId, table.paymentMethodId],
      foreignColumns: [
        paymentMethods.organizationId,
        paymentMethods.locationId,
        paymentMethods.id,
      ],
    }).onDelete("cascade"),
    index("payment_method_rules_method_status_idx").on(
      table.organizationId,
      table.paymentMethodId,
      table.status,
    ),
    check(
      "payment_method_rules_inst_range_chk",
      sql`${table.minInstallments} >= 1 AND ${table.maxInstallments} >= ${table.minInstallments} AND ${table.maxInstallments} <= 24`,
    ),
    check(
      "payment_method_rules_fee_bps_chk",
      sql`${table.feeBps} >= 0 AND ${table.feeBps} <= 10000`,
    ),
    check(
      "payment_method_rules_settlement_chk",
      sql`${table.settlementDays} >= 0 AND ${table.settlementDays} <= 365`,
    ),
    check(
      "payment_method_rules_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
    check(
      "payment_method_rules_effective_chk",
      sql`${table.effectiveUntil} IS NULL OR ${table.effectiveUntil} >= ${table.effectiveFrom}`,
    ),
    check("payment_method_rules_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Lançamentos de pagamento em uma comanda (suporta pagamento dividido, troco exclusivo em dinheiro e a prazo autorizado).
 * - Snapshots históricos de meio, taxa, prazo e destino preservados imutáveis.
 * - Não movimenta caixa até o fechamento atômico do Plano 04C (`status = 'staged'` -> `'confirmed'`).
 */
export const commandPayments = pgTable(
  "command_payments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    commandId: uuid("command_id").notNull(),
    paymentMethodId: uuid("payment_method_id").notNull(),
    methodNameSnapshot: text("method_name_snapshot").notNull(),
    methodTypeSnapshot: text("method_type_snapshot")
      .$type<PaymentMethodType>()
      .notNull(),
    destinationLabelSnapshot: text("destination_label_snapshot").notNull(),
    cardBrand: text("card_brand"),
    installmentsCount: integer("installments_count").notNull().default(1),
    appliedAmountCents: integer("applied_amount_cents").notNull(),
    tenderedAmountCents: integer("tendered_amount_cents").notNull(),
    changeCents: integer("change_cents").notNull().default(0),
    feeBpsSnapshot: integer("fee_bps_snapshot").notNull().default(0),
    feeAmountCents: integer("fee_amount_cents").notNull().default(0),
    netAmountCents: integer("net_amount_cents").notNull(),
    settlementDaysSnapshot: integer("settlement_days_snapshot")
      .notNull()
      .default(0),
    expectedSettlementDate: date("expected_settlement_date", {
      mode: "string",
    }).notNull(),
    isCreditReceivable: boolean("is_credit_receivable")
      .notNull()
      .default(false),
    dueDate: date("due_date", { mode: "string" }),
    externalReference: text("external_reference"),
    status: text("status")
      .$type<CommandPaymentStatus>()
      .notNull()
      .default("staged"),
    reversalReason: text("reversal_reason"),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    reversedByUserId: text("reversed_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    recordedByUserId: text("recorded_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    idempotencyKey: text("idempotency_key"),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("command_payments_org_id_uq").on(table.organizationId, table.id),
    uniqueIndex("command_payments_cmd_idempotency_uidx")
      .on(table.organizationId, table.commandId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    foreignKey({
      name: "command_payments_cmd_fk",
      columns: [table.organizationId, table.locationId, table.commandId],
      foreignColumns: [
        commands.organizationId,
        commands.locationId,
        commands.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "command_payments_method_fk",
      columns: [table.organizationId, table.locationId, table.paymentMethodId],
      foreignColumns: [
        paymentMethods.organizationId,
        paymentMethods.locationId,
        paymentMethods.id,
      ],
    }).onDelete("restrict"),
    index("command_payments_cmd_status_idx").on(table.commandId, table.status),
    index("command_payments_org_loc_status_idx").on(
      table.organizationId,
      table.locationId,
      table.status,
    ),
    check(
      "command_payments_method_type_chk",
      sql`${table.methodTypeSnapshot} IN ('cash', 'pix', 'debit_card', 'credit_card', 'bank_transfer', 'credit_receivable', 'other')`,
    ),
    check(
      "command_payments_status_chk",
      sql`${table.status} IN ('staged', 'confirmed', 'reversed', 'voided')`,
    ),
    check(
      "command_payments_amounts_chk",
      sql`${table.appliedAmountCents} > 0 AND ${table.tenderedAmountCents} >= ${table.appliedAmountCents} AND ${table.changeCents} = ${table.tenderedAmountCents} - ${table.appliedAmountCents} AND ${table.feeBpsSnapshot} >= 0 AND ${table.feeBpsSnapshot} <= 10000 AND ${table.feeAmountCents} >= 0 AND ${table.feeAmountCents} <= ${table.appliedAmountCents} AND ${table.netAmountCents} = ${table.appliedAmountCents} - ${table.feeAmountCents}`,
    ),
    check(
      "command_payments_change_cash_only_chk",
      sql`${table.methodTypeSnapshot} = 'cash' OR ${table.changeCents} = 0`,
    ),
    check(
      "command_payments_brand_cards_only_chk",
      sql`${table.methodTypeSnapshot} IN ('debit_card', 'credit_card') OR ${table.cardBrand} IS NULL`,
    ),
    check(
      "command_payments_installments_chk",
      sql`${table.installmentsCount} >= 1 AND ${table.installmentsCount} <= 24 AND (${table.methodTypeSnapshot} IN ('credit_card', 'credit_receivable') OR ${table.installmentsCount} = 1)`,
    ),
  ],
);

/**
 * Parcelas determinísticas de cada lançamento de pagamento (última parcela absorve diferença de centavos).
 */
export const commandPaymentInstallments = pgTable(
  "command_payment_installments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    commandPaymentId: uuid("command_payment_id").notNull(),
    installmentNumber: integer("installment_number").notNull(),
    totalInstallments: integer("total_installments").notNull(),
    grossCents: integer("gross_cents").notNull(),
    feeCents: integer("fee_cents").notNull().default(0),
    netCents: integer("net_cents").notNull(),
    expectedSettlementDate: date("expected_settlement_date", {
      mode: "string",
    }).notNull(),
    status: text("status")
      .$type<PaymentInstallmentStatus>()
      .notNull()
      .default("planned"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("command_payment_inst_org_id_uq").on(table.organizationId, table.id),
    unique("command_payment_inst_num_uq").on(
      table.commandPaymentId,
      table.installmentNumber,
    ),
    foreignKey({
      name: "command_payment_inst_payment_fk",
      columns: [table.organizationId, table.commandPaymentId],
      foreignColumns: [commandPayments.organizationId, commandPayments.id],
    }).onDelete("cascade"),
    index("command_payment_inst_org_loc_date_idx").on(
      table.organizationId,
      table.locationId,
      table.expectedSettlementDate,
    ),
    check(
      "command_payment_inst_num_chk",
      sql`${table.installmentNumber} >= 1 AND ${table.totalInstallments} >= ${table.installmentNumber}`,
    ),
    check(
      "command_payment_inst_amounts_chk",
      sql`${table.grossCents} >= 0 AND ${table.feeCents} >= 0 AND ${table.feeCents} <= ${table.grossCents} AND ${table.netCents} = ${table.grossCents} - ${table.feeCents}`,
    ),
    check(
      "command_payment_inst_status_chk",
      sql`${table.status} IN ('planned', 'receivable', 'settled', 'reversed')`,
    ),
  ],
);

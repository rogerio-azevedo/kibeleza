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
import { commandPaymentInstallments, commandPayments } from "./payments";
import { customerProfiles, type PersonStatus } from "./people";
import { locations, organizations } from "./tenants";

export const FINANCIAL_ACCOUNT_TYPES = [
  "cash_register",
  "bank_account",
  "acquirer_wallet",
  "other",
] as const;
export type FinancialAccountType = (typeof FINANCIAL_ACCOUNT_TYPES)[number];

export const EXPENSE_CATEGORY_KINDS = [
  "expense",
  "withdrawal",
  "supply",
  "other",
] as const;
export type ExpenseCategoryKind = (typeof EXPENSE_CATEGORY_KINDS)[number];

export const CASH_SESSION_STATUSES = ["open", "closed"] as const;
export type CashSessionStatus = (typeof CASH_SESSION_STATUSES)[number];

export const LEDGER_ENTRY_TYPES = [
  "opening_balance",
  "command_receipt",
  "cash_supply",
  "cash_withdrawal",
  "transfer_out",
  "transfer_in",
  "receivable_settlement",
  "payable_settlement",
  "professional_advance",
  "refund",
  "adjustment",
] as const;
export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number];

export const LEDGER_DIRECTIONS = ["in", "out"] as const;
export type LedgerDirection = (typeof LEDGER_DIRECTIONS)[number];

export const RECEIVABLE_SOURCE_TYPES = [
  "card_installment",
  "credit_sale",
  "manual",
] as const;
export type ReceivableSourceType = (typeof RECEIVABLE_SOURCE_TYPES)[number];

export const RECEIVABLE_STATUSES = [
  "open",
  "partially_settled",
  "settled",
  "reversed",
] as const;
export type ReceivableStatus = (typeof RECEIVABLE_STATUSES)[number];

export const PAYABLE_STATUSES = [
  "open",
  "partially_settled",
  "settled",
  "cancelled",
] as const;
export type PayableStatus = (typeof PAYABLE_STATUSES)[number];

export const SETTLEMENT_TARGET_TYPES = ["receivable", "payable"] as const;
export type SettlementTargetType = (typeof SETTLEMENT_TARGET_TYPES)[number];

/**
 * Contas financeiras por organização e unidade (Plano 04C).
 * Nunca armazena credenciais bancárias ou chaves de API bancária.
 * Saldo reconciliável sempre derivado da soma dos lançamentos imutáveis em `ledger_entries`.
 */
export const financialAccounts = pgTable(
  "financial_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    name: text("name").notNull(),
    accountType: text("account_type").$type<FinancialAccountType>().notNull(),
    isDefaultCash: boolean("is_default_cash").notNull().default(false),
    description: text("description"),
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
    unique("financial_accounts_org_id_uq").on(table.organizationId, table.id),
    unique("financial_accounts_org_loc_id_uq").on(
      table.organizationId,
      table.locationId,
      table.id,
    ),
    foreignKey({
      name: "financial_accounts_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    index("financial_accounts_org_loc_status_idx").on(
      table.organizationId,
      table.locationId,
      table.status,
    ),
    check(
      "financial_accounts_type_chk",
      sql`${table.accountType} IN ('cash_register', 'bank_account', 'acquirer_wallet', 'other')`,
    ),
    check(
      "financial_accounts_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
    check("financial_accounts_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Categorias de despesa e movimentação de caixa por organização.
 */
export const expenseCategories = pgTable(
  "expense_categories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    nameNormalized: text("name_normalized").notNull(),
    kind: text("kind")
      .$type<ExpenseCategoryKind>()
      .notNull()
      .default("expense"),
    status: text("status").$type<PersonStatus>().notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("expense_categories_org_id_uq").on(table.organizationId, table.id),
    unique("expense_categories_org_name_uq").on(
      table.organizationId,
      table.nameNormalized,
    ),
    check(
      "expense_categories_kind_chk",
      sql`${table.kind} IN ('expense', 'withdrawal', 'supply', 'other')`,
    ),
    check(
      "expense_categories_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
  ],
);

/**
 * Turno/sessão de caixa físico da unidade.
 * Índice único parcial impede duas sessões abertas simultaneamente no mesmo terminal.
 */
export const cashSessions = pgTable(
  "cash_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    financialAccountId: uuid("financial_account_id").notNull(),
    terminalCode: text("terminal_code").notNull().default("caixa-principal"),
    status: text("status")
      .$type<CashSessionStatus>()
      .notNull()
      .default("open"),
    openingFloatCents: integer("opening_float_cents").notNull().default(0),
    expectedCashCents: integer("expected_cash_cents"),
    countedCashCents: integer("counted_cash_cents"),
    discrepancyCents: integer("discrepancy_cents"),
    discrepancyReason: text("discrepancy_reason"),
    closingSummarySnapshot: jsonb("closing_summary_snapshot").$type<
      Record<string, unknown> | null
    >(),
    openedByUserId: text("opened_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    closedByUserId: text("closed_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    openedAt: timestamp("opened_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("cash_sessions_org_loc_id_uq").on(
      table.organizationId,
      table.locationId,
      table.id,
    ),
    uniqueIndex("cash_sessions_one_open_per_terminal_uidx")
      .on(table.organizationId, table.locationId, table.terminalCode)
      .where(sql`${table.status} = 'open'`),
    foreignKey({
      name: "cash_sessions_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "cash_sessions_account_fk",
      columns: [
        table.organizationId,
        table.locationId,
        table.financialAccountId,
      ],
      foreignColumns: [
        financialAccounts.organizationId,
        financialAccounts.locationId,
        financialAccounts.id,
      ],
    }).onDelete("restrict"),
    index("cash_sessions_org_loc_opened_idx").on(
      table.organizationId,
      table.locationId,
      table.openedAt,
    ),
    check(
      "cash_sessions_status_chk",
      sql`${table.status} IN ('open', 'closed')`,
    ),
    check(
      "cash_sessions_opening_float_chk",
      sql`${table.openingFloatCents} >= 0`,
    ),
    check(
      "cash_sessions_closed_reconciliation_chk",
      sql`${table.status} <> 'closed' OR (${table.expectedCashCents} IS NOT NULL AND ${table.countedCashCents} IS NOT NULL AND ${table.countedCashCents} >= 0 AND ${table.discrepancyCents} = ${table.countedCashCents} - ${table.expectedCashCents} AND (${table.discrepancyCents} = 0 OR (${table.discrepancyReason} IS NOT NULL AND length(btrim(${table.discrepancyReason})) >= 3)))`,
    ),
    check("cash_sessions_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Contas a receber (parcelas de cartão, vendas a prazo ou lançamentos manuais).
 * Distinguem claramente valor a receber de saldo disponível e não duplicam receita na liquidação.
 */
export const receivables = pgTable(
  "receivables",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    commandId: uuid("command_id"),
    commandPaymentId: uuid("command_payment_id"),
    commandPaymentInstallmentId: uuid("command_payment_installment_id"),
    customerProfileId: uuid("customer_profile_id"),
    destinationAccountId: uuid("destination_account_id"),
    sourceType: text("source_type").$type<ReceivableSourceType>().notNull(),
    description: text("description").notNull(),
    grossCents: integer("gross_cents").notNull(),
    feeCents: integer("fee_cents").notNull().default(0),
    netCents: integer("net_cents").notNull(),
    settledCents: integer("settled_cents").notNull().default(0),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    status: text("status")
      .$type<ReceivableStatus>()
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
    unique("receivables_org_loc_id_uq").on(
      table.organizationId,
      table.locationId,
      table.id,
    ),
    uniqueIndex("receivables_org_inst_uidx")
      .on(table.organizationId, table.commandPaymentInstallmentId)
      .where(sql`${table.commandPaymentInstallmentId} IS NOT NULL`),
    foreignKey({
      name: "receivables_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "receivables_cmd_fk",
      columns: [table.organizationId, table.locationId, table.commandId],
      foreignColumns: [
        commands.organizationId,
        commands.locationId,
        commands.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "receivables_payment_fk",
      columns: [table.organizationId, table.commandPaymentId],
      foreignColumns: [commandPayments.organizationId, commandPayments.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "receivables_installment_fk",
      columns: [table.organizationId, table.commandPaymentInstallmentId],
      foreignColumns: [
        commandPaymentInstallments.organizationId,
        commandPaymentInstallments.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "receivables_customer_fk",
      columns: [table.organizationId, table.customerProfileId],
      foreignColumns: [customerProfiles.organizationId, customerProfiles.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "receivables_dest_account_fk",
      columns: [
        table.organizationId,
        table.locationId,
        table.destinationAccountId,
      ],
      foreignColumns: [
        financialAccounts.organizationId,
        financialAccounts.locationId,
        financialAccounts.id,
      ],
    }).onDelete("restrict"),
    index("receivables_org_loc_due_status_idx").on(
      table.organizationId,
      table.locationId,
      table.status,
      table.dueDate,
    ),
    check(
      "receivables_source_type_chk",
      sql`${table.sourceType} IN ('card_installment', 'credit_sale', 'manual')`,
    ),
    check(
      "receivables_status_chk",
      sql`${table.status} IN ('open', 'partially_settled', 'settled', 'reversed')`,
    ),
    check(
      "receivables_amounts_chk",
      sql`${table.grossCents} > 0 AND ${table.feeCents} >= 0 AND ${table.feeCents} <= ${table.grossCents} AND ${table.netCents} = ${table.grossCents} - ${table.feeCents} AND ${table.settledCents} >= 0 AND ${table.settledCents} <= ${table.netCents}`,
    ),
    check("receivables_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Contas a pagar (despesas e títulos manuais da unidade).
 */
export const payables = pgTable(
  "payables",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    expenseCategoryId: uuid("expense_category_id"),
    payeeName: text("payee_name").notNull(),
    description: text("description").notNull(),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    amountCents: integer("amount_cents").notNull(),
    settledCents: integer("settled_cents").notNull().default(0),
    status: text("status").$type<PayableStatus>().notNull().default("open"),
    notes: text("notes"),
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
    unique("payables_org_loc_id_uq").on(
      table.organizationId,
      table.locationId,
      table.id,
    ),
    foreignKey({
      name: "payables_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "payables_category_fk",
      columns: [table.organizationId, table.expenseCategoryId],
      foreignColumns: [expenseCategories.organizationId, expenseCategories.id],
    }).onDelete("restrict"),
    index("payables_org_loc_due_status_idx").on(
      table.organizationId,
      table.locationId,
      table.status,
      table.dueDate,
    ),
    check(
      "payables_status_chk",
      sql`${table.status} IN ('open', 'partially_settled', 'settled', 'cancelled')`,
    ),
    check(
      "payables_amounts_chk",
      sql`${table.amountCents} > 0 AND ${table.settledCents} >= 0 AND ${table.settledCents} <= ${table.amountCents}`,
    ),
    check("payables_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Razão financeiro append-only (lançamentos imutáveis; correções sempre por lançamento compensatório).
 */
export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    financialAccountId: uuid("financial_account_id").notNull(),
    cashSessionId: uuid("cash_session_id"),
    commandId: uuid("command_id"),
    commandPaymentId: uuid("command_payment_id"),
    receivableId: uuid("receivable_id"),
    payableId: uuid("payable_id"),
    expenseCategoryId: uuid("expense_category_id"),
    transferGroupId: uuid("transfer_group_id"),
    referenceEntryId: uuid("reference_entry_id"),
    entryType: text("entry_type").$type<LedgerEntryType>().notNull(),
    direction: text("direction").$type<LedgerDirection>().notNull(),
    amountCents: integer("amount_cents").notNull(),
    signedAmountCents: integer("signed_amount_cents").notNull(),
    affectsRevenue: boolean("affects_revenue").notNull().default(false),
    description: text("description").notNull(),
    reason: text("reason"),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    recordedByUserId: text("recorded_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    idempotencyKey: text("idempotency_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("ledger_entries_org_id_uq").on(table.organizationId, table.id),
    uniqueIndex("ledger_entries_org_idem_uidx")
      .on(table.organizationId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    foreignKey({
      name: "ledger_entries_account_fk",
      columns: [
        table.organizationId,
        table.locationId,
        table.financialAccountId,
      ],
      foreignColumns: [
        financialAccounts.organizationId,
        financialAccounts.locationId,
        financialAccounts.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "ledger_entries_cash_session_fk",
      columns: [table.organizationId, table.locationId, table.cashSessionId],
      foreignColumns: [
        cashSessions.organizationId,
        cashSessions.locationId,
        cashSessions.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "ledger_entries_cmd_fk",
      columns: [table.organizationId, table.locationId, table.commandId],
      foreignColumns: [
        commands.organizationId,
        commands.locationId,
        commands.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "ledger_entries_payment_fk",
      columns: [table.organizationId, table.commandPaymentId],
      foreignColumns: [commandPayments.organizationId, commandPayments.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "ledger_entries_receivable_fk",
      columns: [table.organizationId, table.locationId, table.receivableId],
      foreignColumns: [
        receivables.organizationId,
        receivables.locationId,
        receivables.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "ledger_entries_payable_fk",
      columns: [table.organizationId, table.locationId, table.payableId],
      foreignColumns: [
        payables.organizationId,
        payables.locationId,
        payables.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "ledger_entries_category_fk",
      columns: [table.organizationId, table.expenseCategoryId],
      foreignColumns: [expenseCategories.organizationId, expenseCategories.id],
    }).onDelete("restrict"),
    index("ledger_entries_account_occurred_idx").on(
      table.organizationId,
      table.financialAccountId,
      table.occurredAt,
    ),
    index("ledger_entries_session_idx").on(
      table.organizationId,
      table.cashSessionId,
    ),
    index("ledger_entries_cmd_idx").on(table.organizationId, table.commandId),
    check(
      "ledger_entries_type_chk",
      sql`${table.entryType} IN ('opening_balance', 'command_receipt', 'cash_supply', 'cash_withdrawal', 'transfer_out', 'transfer_in', 'receivable_settlement', 'payable_settlement', 'professional_advance', 'refund', 'adjustment')`,
    ),
    check(
      "ledger_entries_direction_chk",
      sql`${table.direction} IN ('in', 'out')`,
    ),
    check(
      "ledger_entries_signed_chk",
      sql`${table.amountCents} > 0 AND ((${table.direction} = 'in' AND ${table.signedAmountCents} = ${table.amountCents}) OR (${table.direction} = 'out' AND ${table.signedAmountCents} = -${table.amountCents}))`,
    ),
  ],
);

/**
 * Liquidações/baixas manuais de contas a receber e contas a pagar (suporta baixa parcial ou total).
 */
export const financialSettlements = pgTable(
  "financial_settlements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    targetType: text("target_type").$type<SettlementTargetType>().notNull(),
    receivableId: uuid("receivable_id"),
    payableId: uuid("payable_id"),
    financialAccountId: uuid("financial_account_id").notNull(),
    ledgerEntryId: uuid("ledger_entry_id").notNull(),
    settledAmountCents: integer("settled_amount_cents").notNull(),
    settlementDate: date("settlement_date", { mode: "string" }).notNull(),
    notes: text("notes"),
    recordedByUserId: text("recorded_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "financial_settlements_account_fk",
      columns: [
        table.organizationId,
        table.locationId,
        table.financialAccountId,
      ],
      foreignColumns: [
        financialAccounts.organizationId,
        financialAccounts.locationId,
        financialAccounts.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "financial_settlements_ledger_fk",
      columns: [table.organizationId, table.ledgerEntryId],
      foreignColumns: [ledgerEntries.organizationId, ledgerEntries.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "financial_settlements_receivable_fk",
      columns: [table.organizationId, table.locationId, table.receivableId],
      foreignColumns: [
        receivables.organizationId,
        receivables.locationId,
        receivables.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "financial_settlements_payable_fk",
      columns: [table.organizationId, table.locationId, table.payableId],
      foreignColumns: [
        payables.organizationId,
        payables.locationId,
        payables.id,
      ],
    }).onDelete("restrict"),
    index("financial_settlements_org_loc_date_idx").on(
      table.organizationId,
      table.locationId,
      table.settlementDate,
    ),
    check(
      "financial_settlements_target_chk",
      sql`(${table.targetType} = 'receivable' AND ${table.receivableId} IS NOT NULL AND ${table.payableId} IS NULL) OR (${table.targetType} = 'payable' AND ${table.payableId} IS NOT NULL AND ${table.receivableId} IS NULL)`,
    ),
    check(
      "financial_settlements_amount_chk",
      sql`${table.settledAmountCents} > 0`,
    ),
  ],
);

import { sql } from "drizzle-orm";
import {
  boolean,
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
import { commandItems, commands } from "./commands";
import {
  personCommercialConditionRevisions,
  type CommercialConditionMode,
} from "./commercial-conditions";
import type { PersonStatus } from "./people";
import { services } from "./services";
import { professionalProfiles } from "./team";
import { locations, organizations } from "./tenants";

export const COMMISSION_CALCULATION_BASES = [
  "net_service",
  "gross_service",
  "net_after_fees",
] as const;
export type CommissionCalculationBase =
  (typeof COMMISSION_CALCULATION_BASES)[number];

export const COMMISSION_RECOGNITION_POLICIES = [
  "on_close",
  "on_settlement",
] as const;
export type CommissionRecognitionPolicy =
  (typeof COMMISSION_RECOGNITION_POLICIES)[number];

export const COMMISSION_RULE_SCOPES = [
  "organization_default",
  "professional_default",
  "service_default",
  "professional_service",
] as const;
export type CommissionRuleScope = (typeof COMMISSION_RULE_SCOPES)[number];

export const COMMISSION_RULE_KINDS = ["none", "percentage", "fixed"] as const;
export type CommissionRuleKind = (typeof COMMISSION_RULE_KINDS)[number];

export const COMMISSION_ENTRY_KINDS = [
  "original",
  "adjustment",
  "reversal",
] as const;
export type CommissionEntryKind = (typeof COMMISSION_ENTRY_KINDS)[number];

export const COMMISSION_ENTRY_STATUSES = [
  "forecast",
  "due",
  "settled",
  "adjusted",
  "reversed",
  "legacy_pending_reconciliation",
] as const;
export type CommissionEntryStatus = (typeof COMMISSION_ENTRY_STATUSES)[number];

export const COMMISSION_RULE_SNAPSHOT_SCOPES = [
  ...COMMISSION_RULE_SCOPES,
  "package_paid_session",
  "unconfigured",
] as const;
export type CommissionRuleSnapshotScope =
  (typeof COMMISSION_RULE_SNAPSHOT_SCOPES)[number];

export const COMMISSION_RULE_SNAPSHOT_KINDS = [
  ...COMMISSION_RULE_KINDS,
  "unconfigured",
] as const;
export type CommissionRuleSnapshotKind =
  (typeof COMMISSION_RULE_SNAPSHOT_KINDS)[number];

export const TIP_ENTRY_KINDS = ["original", "reversal"] as const;
export type TipEntryKind = (typeof TIP_ENTRY_KINDS)[number];

export const TIP_ENTRY_STATUSES = ["due", "settled", "reversed"] as const;
export type TipEntryStatus = (typeof TIP_ENTRY_STATUSES)[number];

export const COMMISSION_PAYOUT_STATUSES = ["confirmed", "reversed"] as const;
export type CommissionPayoutStatus =
  (typeof COMMISSION_PAYOUT_STATUSES)[number];

/**
 * Política de comissionamento configurável por organização (Planos 04D/04E).
 * Proposta inicial padrão: base líquida do serviço após descontos (sem gorjeta/taxas)
 * e reconhecimento no fechamento — totalmente configurável pelo proprietário/gestor.
 */
export const organizationCommissionSettings = pgTable(
  "organization_commission_settings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    calculationBase: text("calculation_base")
      .$type<CommissionCalculationBase>()
      .notNull()
      .default("net_service"),
    recognitionPolicy: text("recognition_policy")
      .$type<CommissionRecognitionPolicy>()
      .notNull()
      .default("on_close"),
    version: integer("version").notNull().default(1),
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
    unique("org_commission_settings_org_uq").on(table.organizationId),
    check(
      "org_commission_settings_base_chk",
      sql`${table.calculationBase} IN ('net_service', 'gross_service', 'net_after_fees')`,
    ),
    check(
      "org_commission_settings_recog_chk",
      sql`${table.recognitionPolicy} IN ('on_close', 'on_settlement')`,
    ),
    check("org_commission_settings_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Regras versionadas de comissão (04D: padrão do serviço; 04E: profissional+serviço,
 * padrão do profissional e padrão da organização).
 * - `rule_kind = 'none'` (ou 0% / R$ 0,00) representa ZERO EXPLÍCITO, distinto de "não configurado".
 * - Vigência controlada por `effective_from`..`effective_until` e validada no servidor.
 */
export const commissionRules = pgTable(
  "commission_rules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    scopeType: text("scope_type").$type<CommissionRuleScope>().notNull(),
    locationId: uuid("location_id"),
    serviceId: uuid("service_id"),
    professionalProfileId: uuid("professional_profile_id"),
    ruleKind: text("rule_kind").$type<CommissionRuleKind>().notNull(),
    rateBps: integer("rate_bps"),
    fixedCents: integer("fixed_cents"),
    calculationBaseOverride: text("calculation_base_override").$type<
      CommissionCalculationBase | null
    >(),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    effectiveUntil: date("effective_until", { mode: "string" }),
    status: text("status").$type<PersonStatus>().notNull().default("active"),
    notes: text("notes"),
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
    unique("commission_rules_org_id_uq").on(table.organizationId, table.id),
    foreignKey({
      name: "commission_rules_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "commission_rules_org_service_fk",
      columns: [table.organizationId, table.serviceId],
      foreignColumns: [services.organizationId, services.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "commission_rules_org_prof_fk",
      columns: [table.organizationId, table.professionalProfileId],
      foreignColumns: [
        professionalProfiles.organizationId,
        professionalProfiles.id,
      ],
    }).onDelete("restrict"),
    index("commission_rules_lookup_idx").on(
      table.organizationId,
      table.scopeType,
      table.status,
      table.serviceId,
      table.professionalProfileId,
      table.locationId,
    ),
    check(
      "commission_rules_scope_chk",
      sql`(
        (${table.scopeType} = 'organization_default' AND ${table.serviceId} IS NULL AND ${table.professionalProfileId} IS NULL) OR
        (${table.scopeType} = 'professional_default' AND ${table.serviceId} IS NULL AND ${table.professionalProfileId} IS NOT NULL) OR
        (${table.scopeType} = 'service_default' AND ${table.serviceId} IS NOT NULL AND ${table.professionalProfileId} IS NULL) OR
        (${table.scopeType} = 'professional_service' AND ${table.serviceId} IS NOT NULL AND ${table.professionalProfileId} IS NOT NULL)
      )`,
    ),
    check(
      "commission_rules_kind_chk",
      sql`(
        (${table.ruleKind} = 'none' AND ${table.rateBps} IS NULL AND ${table.fixedCents} IS NULL) OR
        (${table.ruleKind} = 'percentage' AND ${table.rateBps} IS NOT NULL AND ${table.rateBps} >= 0 AND ${table.rateBps} <= 10000 AND ${table.fixedCents} IS NULL) OR
        (${table.ruleKind} = 'fixed' AND ${table.fixedCents} IS NOT NULL AND ${table.fixedCents} >= 0 AND ${table.rateBps} IS NULL)
      )`,
    ),
    check(
      "commission_rules_base_override_chk",
      sql`${table.calculationBaseOverride} IS NULL OR ${table.calculationBaseOverride} IN ('net_service', 'gross_service', 'net_after_fees')`,
    ),
    check(
      "commission_rules_dates_chk",
      sql`${table.effectiveUntil} IS NULL OR ${table.effectiveUntil} >= ${table.effectiveFrom}`,
    ),
    check(
      "commission_rules_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
    check("commission_rules_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Repasses/baixas manuais de comissão e gorjetas por profissional (sem transferências bancárias externas).
 */
export const commissionPayouts = pgTable(
  "commission_payouts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    professionalProfileId: uuid("professional_profile_id").notNull(),
    professionalNameSnapshot: text("professional_name_snapshot").notNull(),
    fortnightKey: text("fortnight_key"),
    periodStartDate: date("period_start_date", { mode: "string" }),
    periodEndDate: date("period_end_date", { mode: "string" }),
    totalCommissionCents: integer("total_commission_cents").notNull(),
    totalTipsCents: integer("total_tips_cents").notNull().default(0),
    totalAdjustmentsCents: integer("total_adjustments_cents")
      .notNull()
      .default(0),
    totalConsumptionDeductionsCents: integer(
      "total_consumption_deductions_cents",
    )
      .notNull()
      .default(0),
    totalAdvanceDeductionsCents: integer("total_advance_deductions_cents")
      .notNull()
      .default(0),
    carryForwardDebtCents: integer("carry_forward_debt_cents")
      .notNull()
      .default(0),
    totalPayoutCents: integer("total_payout_cents").notNull(),
    status: text("status")
      .$type<CommissionPayoutStatus>()
      .notNull()
      .default("confirmed"),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    reversedByUserId: text("reversed_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    reversalReason: text("reversal_reason"),
    previewDigest: text("preview_digest"),
    idempotencyKey: text("idempotency_key"),
    paymentReference: text("payment_reference"),
    notes: text("notes"),
    paidAt: timestamp("paid_at", { withTimezone: true }).notNull().defaultNow(),
    recordedByUserId: text("recorded_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("commission_payouts_org_id_uq").on(table.organizationId, table.id),
    foreignKey({
      name: "commission_payouts_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "commission_payouts_org_prof_fk",
      columns: [table.organizationId, table.professionalProfileId],
      foreignColumns: [
        professionalProfiles.organizationId,
        professionalProfiles.id,
      ],
    }).onDelete("restrict"),
    index("commission_payouts_org_loc_paid_idx").on(
      table.organizationId,
      table.locationId,
      table.paidAt,
    ),
    uniqueIndex("commission_payouts_org_loc_idem_uidx")
      .on(table.organizationId, table.locationId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    check("commission_payouts_tips_chk", sql`${table.totalTipsCents} >= 0`),
    check(
      "commission_payouts_deductions_chk",
      sql`${table.totalConsumptionDeductionsCents} >= 0 AND ${table.totalAdvanceDeductionsCents} >= 0 AND ${table.carryForwardDebtCents} >= 0`,
    ),
    check(
      "commission_payouts_fortnight_chk",
      sql`${table.fortnightKey} IS NULL OR ${table.fortnightKey} ~ '^[0-9]{4}-(0[1-9]|1[0-2])-Q[12]$'`,
    ),
    check(
      "commission_payouts_status_chk",
      sql`${table.status} IN ('confirmed', 'reversed')`,
    ),
    check(
      "commission_payouts_reversal_chk",
      sql`${table.status} <> 'reversed' OR (${table.reversalReason} IS NOT NULL AND length(btrim(${table.reversalReason})) >= 3)`,
    ),
    check(
      "commission_payouts_total_chk",
      sql`${table.totalPayoutCents} = ${table.totalCommissionCents} + ${table.totalTipsCents} + ${table.totalAdjustmentsCents} - ${table.totalConsumptionDeductionsCents} - ${table.totalAdvanceDeductionsCents} AND ${table.totalPayoutCents} >= 0`,
    ),
  ],
);

/**
 * Apuração imutável de comissões por item de serviço realizado + ajustes/estornos compensatórios.
 * - Índice único parcial `commission_entries_original_item_uidx` garante idempotência transacional no fechamento.
 * - Histórico nunca é deletado; alterações de regra futura não alteram snapshots passados.
 */
export const commissionEntries = pgTable(
  "commission_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    commandId: uuid("command_id").notNull(),
    commandItemId: uuid("command_item_id").notNull(),
    professionalProfileId: uuid("professional_profile_id").notNull(),
    serviceId: uuid("service_id"),
    entryKind: text("entry_kind")
      .$type<CommissionEntryKind>()
      .notNull()
      .default("original"),
    referenceEntryId: uuid("reference_entry_id"),
    payoutId: uuid("payout_id"),
    commandNumberSnapshot: integer("command_number_snapshot").notNull(),
    serviceNameSnapshot: text("service_name_snapshot").notNull(),
    professionalNameSnapshot: text("professional_name_snapshot").notNull(),
    quantitySnapshot: integer("quantity_snapshot").notNull().default(1),
    grossServiceCents: integer("gross_service_cents").notNull(),
    itemDiscountCents: integer("item_discount_cents").notNull().default(0),
    globalDiscountShareCents: integer("global_discount_share_cents")
      .notNull()
      .default(0),
    paymentFeeShareCents: integer("payment_fee_share_cents")
      .notNull()
      .default(0),
    calculationBaseCents: integer("calculation_base_cents").notNull(),
    calculationBasePolicy: text("calculation_base_policy")
      .$type<CommissionCalculationBase>()
      .notNull(),
    ruleId: uuid("rule_id"),
    ruleScopeSnapshot: text("rule_scope_snapshot")
      .$type<CommissionRuleSnapshotScope>()
      .notNull(),
    ruleKindSnapshot: text("rule_kind_snapshot")
      .$type<CommissionRuleSnapshotKind>()
      .notNull(),
    rateBpsSnapshot: integer("rate_bps_snapshot"),
    fixedCentsSnapshot: integer("fixed_cents_snapshot"),
    ruleEffectiveFromSnapshot: date("rule_effective_from_snapshot", {
      mode: "string",
    }),
    ruleEffectiveUntilSnapshot: date("rule_effective_until_snapshot", {
      mode: "string",
    }),
    recognitionPolicySnapshot: text("recognition_policy_snapshot")
      .$type<CommissionRecognitionPolicy>()
      .notNull(),
    unconfigured: boolean("unconfigured").notNull().default(false),
    commercialConditionMode: text("commercial_condition_mode")
      .$type<CommercialConditionMode>()
      .notNull()
      .default("none"),
    commercialConditionRevisionId: uuid("commercial_condition_revision_id"),
    commercialDiscountBpsSnapshot: integer("commercial_discount_bps_snapshot")
      .notNull()
      .default(0),
    commercialCommissionOnlySnapshot: boolean(
      "commercial_commission_only_snapshot",
    )
      .notNull()
      .default(false),
    commercialOriginalCommissionCents: integer(
      "commercial_original_commission_cents",
    ),
    commercialEffectiveCommissionBps: integer(
      "commercial_effective_commission_bps",
    ),
    commercialSalonShareCents: integer("commercial_salon_share_cents"),
    commissionCents: integer("commission_cents").notNull(),
    forecastCents: integer("forecast_cents").notNull().default(0),
    dueCents: integer("due_cents").notNull().default(0),
    status: text("status").$type<CommissionEntryStatus>().notNull(),
    isLegacyImport: boolean("is_legacy_import").notNull().default(false),
    legacyPaidFlag: boolean("legacy_paid_flag"),
    occurredDate: date("occurred_date", { mode: "string" }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }).notNull(),
    reason: text("reason"),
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
    unique("commission_entries_org_id_uq").on(table.organizationId, table.id),
    uniqueIndex("commission_entries_original_item_uidx")
      .on(table.organizationId, table.commandItemId)
      .where(sql`${table.entryKind} = 'original'`),
    foreignKey({
      name: "commission_entries_org_loc_cmd_fk",
      columns: [table.organizationId, table.locationId, table.commandId],
      foreignColumns: [
        commands.organizationId,
        commands.locationId,
        commands.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "commission_entries_org_item_fk",
      columns: [table.organizationId, table.commandItemId],
      foreignColumns: [commandItems.organizationId, commandItems.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "commission_entries_org_prof_fk",
      columns: [table.organizationId, table.professionalProfileId],
      foreignColumns: [
        professionalProfiles.organizationId,
        professionalProfiles.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "commission_entries_org_service_fk",
      columns: [table.organizationId, table.serviceId],
      foreignColumns: [services.organizationId, services.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "commission_entries_org_rule_fk",
      columns: [table.organizationId, table.ruleId],
      foreignColumns: [commissionRules.organizationId, commissionRules.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "commission_entries_org_payout_fk",
      columns: [table.organizationId, table.payoutId],
      foreignColumns: [commissionPayouts.organizationId, commissionPayouts.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "commission_entries_org_comm_rev_fk",
      columns: [table.organizationId, table.commercialConditionRevisionId],
      foreignColumns: [
        personCommercialConditionRevisions.organizationId,
        personCommercialConditionRevisions.id,
      ],
    }).onDelete("restrict"),
    index("commission_entries_org_loc_date_idx").on(
      table.organizationId,
      table.locationId,
      table.occurredDate,
      table.professionalProfileId,
    ),
    index("commission_entries_org_cmd_idx").on(
      table.organizationId,
      table.commandId,
    ),
    check(
      "commission_entries_kind_chk",
      sql`${table.entryKind} IN ('original', 'adjustment', 'reversal')`,
    ),
    check(
      "commission_entries_status_chk",
      sql`${table.status} IN ('forecast', 'due', 'settled', 'adjusted', 'reversed', 'legacy_pending_reconciliation')`,
    ),
    check(
      "commission_entries_legacy_pending_zero_debt_chk",
      sql`${table.status} <> 'legacy_pending_reconciliation' OR (${table.dueCents} = 0 AND ${table.forecastCents} = 0 AND ${table.payoutId} IS NULL)`,
    ),
    check(
      "commission_entries_base_policy_chk",
      sql`${table.calculationBasePolicy} IN ('net_service', 'gross_service', 'net_after_fees')`,
    ),
    check(
      "commission_entries_recog_policy_chk",
      sql`${table.recognitionPolicySnapshot} IN ('on_close', 'on_settlement')`,
    ),
    check(
      "commission_entries_reason_chk",
      sql`${table.entryKind} = 'original' OR (${table.reason} IS NOT NULL AND length(btrim(${table.reason})) >= 3)`,
    ),
    check(
      "commission_entries_commercial_mode_chk",
      sql`${table.commercialConditionMode} IN ('none', 'permanent_discount', 'commission_only', 'commission_only_with_discount')`,
    ),
    check(
      "commission_entries_commercial_bps_chk",
      sql`${table.commercialDiscountBpsSnapshot} >= 0 AND ${table.commercialDiscountBpsSnapshot} <= 10000 AND (${table.commercialEffectiveCommissionBps} IS NULL OR (${table.commercialEffectiveCommissionBps} >= 0 AND ${table.commercialEffectiveCommissionBps} <= 10000))`,
    ),
  ],
);

/**
 * Gorjetas registradas separadamente por beneficiário (nunca compõem base de comissão).
 */
export const tipPayoutEntries = pgTable(
  "tip_payout_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    commandId: uuid("command_id").notNull(),
    commandItemId: uuid("command_item_id").notNull(),
    professionalProfileId: uuid("professional_profile_id").notNull(),
    commandNumberSnapshot: integer("command_number_snapshot").notNull(),
    professionalNameSnapshot: text("professional_name_snapshot").notNull(),
    descriptionSnapshot: text("description_snapshot").notNull(),
    entryKind: text("entry_kind")
      .$type<TipEntryKind>()
      .notNull()
      .default("original"),
    referenceTipId: uuid("reference_tip_id"),
    amountCents: integer("amount_cents").notNull(),
    status: text("status")
      .$type<TipEntryStatus>()
      .notNull()
      .default("due"),
    payoutId: uuid("payout_id"),
    occurredDate: date("occurred_date", { mode: "string" }).notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("tip_payout_entries_org_id_uq").on(table.organizationId, table.id),
    uniqueIndex("tip_payout_entries_original_item_uidx")
      .on(table.organizationId, table.commandItemId)
      .where(sql`${table.entryKind} = 'original'`),
    foreignKey({
      name: "tip_payout_entries_org_loc_cmd_fk",
      columns: [table.organizationId, table.locationId, table.commandId],
      foreignColumns: [
        commands.organizationId,
        commands.locationId,
        commands.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "tip_payout_entries_org_item_fk",
      columns: [table.organizationId, table.commandItemId],
      foreignColumns: [commandItems.organizationId, commandItems.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "tip_payout_entries_org_prof_fk",
      columns: [table.organizationId, table.professionalProfileId],
      foreignColumns: [
        professionalProfiles.organizationId,
        professionalProfiles.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "tip_payout_entries_org_payout_fk",
      columns: [table.organizationId, table.payoutId],
      foreignColumns: [commissionPayouts.organizationId, commissionPayouts.id],
    }).onDelete("restrict"),
    index("tip_payout_entries_org_loc_date_idx").on(
      table.organizationId,
      table.locationId,
      table.occurredDate,
      table.professionalProfileId,
    ),
    check(
      "tip_payout_entries_kind_chk",
      sql`${table.entryKind} IN ('original', 'reversal')`,
    ),
    check(
      "tip_payout_entries_status_chk",
      sql`${table.status} IN ('due', 'settled', 'reversed')`,
    ),
  ],
);

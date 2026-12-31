import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { appointments } from "./appointments";
import { user } from "./auth";
import {
  personCommercialConditionRevisions,
  personCommercialConditions,
  type CommercialConditionMode,
  type CommercialPricingSnapshot,
} from "./commercial-conditions";
import { customerProfiles, type PersonStatus } from "./people";
import { services } from "./services";
import { professionalProfiles } from "./team";
import { locations, organizations } from "./tenants";
import type { ProductUnit } from "@/modules/inventory/units";

export const COMMAND_ORIGINS = ["appointment", "walk_in"] as const;
export type CommandOrigin = (typeof COMMAND_ORIGINS)[number];

export const COMMAND_KINDS = ["customer", "professional_consumption"] as const;
export type CommandKind = (typeof COMMAND_KINDS)[number];

export const CONSUMPTION_SETTLEMENT_MODES = [
  "none",
  "direct_payment",
  "commission_deduction",
] as const;
export type ConsumptionSettlementMode =
  (typeof CONSUMPTION_SETTLEMENT_MODES)[number];

export const COMMAND_STATUSES = [
  "open",
  "ready_for_payment",
  "closed",
  "cancelled",
] as const;
export type CommandStatus = (typeof COMMAND_STATUSES)[number];

export const COMMAND_FINANCIAL_STATUSES = [
  "pending",
  "partially_settled",
  "settled",
  "refunded",
] as const;
export type CommandFinancialStatus = (typeof COMMAND_FINANCIAL_STATUSES)[number];

export const COMMAND_ITEM_TYPES = ["service", "product", "tip"] as const;
export type CommandItemType = (typeof COMMAND_ITEM_TYPES)[number];

export const COMMAND_ITEM_ORIGINS = ["appointment", "manual"] as const;
export type CommandItemOrigin = (typeof COMMAND_ITEM_ORIGINS)[number];

export const COMMAND_ITEM_STATUSES = ["active", "removed"] as const;
export type CommandItemStatus = (typeof COMMAND_ITEM_STATUSES)[number];

export const COMMAND_HISTORY_EVENT_TYPES = [
  "opened",
  "appointment_linked",
  "item_added",
  "item_updated",
  "item_removed",
  "global_discount_updated",
  "marked_ready",
  "reopened",
  "cancelled",
  "closed",
  "refunded",
] as const;
export type CommandHistoryEventType =
  (typeof COMMAND_HISTORY_EVENT_TYPES)[number];

/**
 * Categorias de produtos do salão (revenda e consumo interno).
 */
export const productCategories = pgTable(
  "product_categories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    nameNormalized: text("name_normalized").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    status: text("status").$type<PersonStatus>().notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("product_categories_org_id_uq").on(table.organizationId, table.id),
    unique("product_categories_org_name_uq").on(
      table.organizationId,
      table.nameNormalized,
    ),
    check(
      "product_categories_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
  ],
);

/**
 * Cadastro único de produtos do salão (reaproveitado do 04A e expandido no 04F).
 * Suporta revenda, consumo interno ou ambas finalidades, unidades de estoque/consumo
 * com conversão determinística em precisão fixa e custo de referência em centavos.
 */
export const products = pgTable(
  "products",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    categoryId: uuid("category_id"),
    sku: text("sku"),
    barcode: text("barcode"),
    brand: text("brand"),
    name: text("name").notNull(),
    nameNormalized: text("name_normalized").notNull(),
    description: text("description"),
    purpose: text("purpose")
      .$type<"resale" | "internal_consumption" | "both">()
      .notNull()
      .default("resale"),
    stockUnit: text("stock_unit").$type<ProductUnit>().notNull().default("un"),
    consumptionUnit: text("consumption_unit")
      .$type<ProductUnit>()
      .notNull()
      .default("un"),
    conversionFactorMilli: integer("conversion_factor_milli")
      .notNull()
      .default(1000),
    referenceCostCents: integer("reference_cost_cents").notNull().default(0),
    priceCents: integer("price_cents").notNull(),
    tracksExpiration: boolean("tracks_expiration").notNull().default(false),
    expirationNotes: text("expiration_notes"),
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
    inactivatedAt: timestamp("inactivated_at", { withTimezone: true }),
  },
  (table) => [
    unique("products_org_id_uq").on(table.organizationId, table.id),
    foreignKey({
      name: "products_org_category_fk",
      columns: [table.organizationId, table.categoryId],
      foreignColumns: [productCategories.organizationId, productCategories.id],
    }).onDelete("restrict"),
    uniqueIndex("products_org_sku_uidx")
      .on(table.organizationId, sql`lower(btrim(${table.sku}))`)
      .where(sql`${table.sku} IS NOT NULL`),
    uniqueIndex("products_org_barcode_uidx")
      .on(table.organizationId, sql`lower(btrim(${table.barcode}))`)
      .where(sql`${table.barcode} IS NOT NULL`),
    index("products_org_status_name_idx").on(
      table.organizationId,
      table.status,
      table.nameNormalized,
    ),
    index("products_org_purpose_status_idx").on(
      table.organizationId,
      table.purpose,
      table.status,
    ),
    check("products_price_cents_chk", sql`${table.priceCents} >= 0`),
    check(
      "products_reference_cost_cents_chk",
      sql`${table.referenceCostCents} >= 0`,
    ),
    check(
      "products_purpose_chk",
      sql`${table.purpose} IN ('resale', 'internal_consumption', 'both')`,
    ),
    check(
      "products_stock_unit_chk",
      sql`${table.stockUnit} IN ('un', 'fr', 'cx', 'ml', 'l', 'g', 'kg')`,
    ),
    check(
      "products_consumption_unit_chk",
      sql`${table.consumptionUnit} IN ('un', 'fr', 'cx', 'ml', 'l', 'g', 'kg')`,
    ),
    check(
      "products_conversion_factor_chk",
      sql`${table.conversionFactorMilli} >= 1`,
    ),
    check(
      "products_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
    check("products_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Contador transacional de numeração sequencial interna de comandas por unidade.
 * Garante unicidade sob concorrência mantendo o ID técnico UUID separado.
 */
export const locationCommandCounters = pgTable(
  "location_command_counters",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    lastNumber: integer("last_number").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "location_command_counters_pk",
      columns: [table.organizationId, table.locationId],
    }),
    foreignKey({
      name: "loc_command_counters_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    check(
      "loc_command_counters_last_number_chk",
      sql`${table.lastNumber} >= 0`,
    ),
  ],
);

/**
 * Comanda de atendimento da unidade (Plano 04A).
 * - Número interno sequencial por unidade (`command_number`), separado do UUID técnico.
 * - Totais mantidos em centavos inteiros no servidor; imutável após `closed` ou `cancelled`.
 * - Status operacional (`open` -> `ready_for_payment` -> `closed` | `cancelled`) distinto da quitação financeira.
 */
export const commands = pgTable(
  "commands",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    commandNumber: integer("command_number").notNull(),
    commandKind: text("command_kind")
      .$type<CommandKind>()
      .notNull()
      .default("customer"),
    customerProfileId: uuid("customer_profile_id"),
    consumerProfessionalProfileId: uuid("consumer_professional_profile_id"),
    consumptionSettlementMode: text("consumption_settlement_mode")
      .$type<ConsumptionSettlementMode>()
      .notNull()
      .default("none"),
    isLegacyImport: boolean("is_legacy_import").notNull().default(false),
    legacyCommandCode: text("legacy_command_code"),
    originType: text("origin_type").$type<CommandOrigin>().notNull(),
    status: text("status")
      .$type<CommandStatus>()
      .notNull()
      .default("open"),
    financialStatus: text("financial_status")
      .$type<CommandFinancialStatus>()
      .notNull()
      .default("pending"),
    openedAt: timestamp("opened_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    refundedAt: timestamp("refunded_at", { withTimezone: true }),
    openedByUserId: text("opened_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    attendantUserId: text("attendant_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    closedByUserId: text("closed_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    cancelledByUserId: text("cancelled_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    refundedByUserId: text("refunded_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    cancellationReason: text("cancellation_reason"),
    refundReason: text("refund_reason"),
    globalDiscountCents: integer("global_discount_cents").notNull().default(0),
    globalDiscountReason: text("global_discount_reason"),
    globalSurchargeCents: integer("global_surcharge_cents").notNull().default(0),
    globalSurchargeReason: text("global_surcharge_reason"),
    subtotalServicesCents: integer("subtotal_services_cents")
      .notNull()
      .default(0),
    subtotalProductsCents: integer("subtotal_products_cents")
      .notNull()
      .default(0),
    subtotalTipsCents: integer("subtotal_tips_cents").notNull().default(0),
    itemDiscountsCents: integer("item_discounts_cents").notNull().default(0),
    grossSubtotalCents: integer("gross_subtotal_cents").notNull().default(0),
    totalDiscountCents: integer("total_discount_cents").notNull().default(0),
    netTotalCents: integer("net_total_cents").notNull().default(0),
    notes: text("notes"),
    idempotencyKey: text("idempotency_key"),
    checkoutIdempotencyKey: text("checkout_idempotency_key"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("commands_org_id_uq").on(table.organizationId, table.id),
    unique("commands_pkg_customer_scope_uq").on(table.organizationId,table.locationId,table.id,table.customerProfileId),
    unique("commands_org_loc_id_uq").on(
      table.organizationId,
      table.locationId,
      table.id,
    ),
    unique("commands_org_loc_number_uq").on(
      table.organizationId,
      table.locationId,
      table.commandNumber,
    ),
    uniqueIndex("commands_org_loc_idempotency_uidx")
      .on(table.organizationId, table.locationId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    uniqueIndex("commands_org_loc_checkout_idem_uidx")
      .on(table.organizationId, table.locationId, table.checkoutIdempotencyKey)
      .where(sql`${table.checkoutIdempotencyKey} IS NOT NULL`),
    uniqueIndex("commands_org_legacy_code_uidx")
      .on(table.organizationId, table.legacyCommandCode)
      .where(sql`${table.legacyCommandCode} IS NOT NULL`),
    foreignKey({
      name: "commands_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "commands_org_customer_fk",
      columns: [table.organizationId, table.customerProfileId],
      foreignColumns: [customerProfiles.organizationId, customerProfiles.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "commands_org_consumer_prof_fk",
      columns: [table.organizationId, table.consumerProfessionalProfileId],
      foreignColumns: [
        professionalProfiles.organizationId,
        professionalProfiles.id,
      ],
    }).onDelete("restrict"),
    index("commands_org_loc_status_opened_idx").on(
      table.organizationId,
      table.locationId,
      table.status,
      table.openedAt,
    ),
    index("commands_org_loc_kind_status_idx").on(
      table.organizationId,
      table.locationId,
      table.commandKind,
      table.status,
      table.openedAt,
    ),
    index("commands_org_customer_opened_idx").on(
      table.organizationId,
      table.customerProfileId,
      table.openedAt,
    ),
    check("commands_number_chk", sql`${table.commandNumber} >= 1`),
    check(
      "commands_kind_chk",
      sql`${table.commandKind} IN ('customer', 'professional_consumption')`,
    ),
    check(
      "commands_owner_consistency_chk",
      sql`(${table.commandKind} = 'customer' AND ${table.consumerProfessionalProfileId} IS NULL AND (${table.customerProfileId} IS NOT NULL OR ${table.isLegacyImport} = true)) OR (${table.commandKind} = 'professional_consumption' AND ${table.consumerProfessionalProfileId} IS NOT NULL AND ${table.customerProfileId} IS NULL)`,
    ),
    check(
      "commands_consumption_settlement_mode_chk",
      sql`${table.consumptionSettlementMode} IN ('none', 'direct_payment', 'commission_deduction')`,
    ),
    check(
      "commands_consumption_settlement_kind_chk",
      sql`${table.consumptionSettlementMode} = 'none' OR ${table.commandKind} = 'professional_consumption'`,
    ),
    check(
      "commands_origin_chk",
      sql`${table.originType} IN ('appointment', 'walk_in')`,
    ),
    check(
      "commands_status_chk",
      sql`${table.status} IN ('open', 'ready_for_payment', 'closed', 'cancelled')`,
    ),
    check(
      "commands_financial_status_chk",
      sql`${table.financialStatus} IN ('pending', 'partially_settled', 'settled', 'refunded')`,
    ),
    check(
      "commands_amounts_non_negative_chk",
      sql`${table.globalDiscountCents} >= 0 AND ${table.globalSurchargeCents} >= 0 AND ${table.subtotalServicesCents} >= 0 AND ${table.subtotalProductsCents} >= 0 AND ${table.subtotalTipsCents} >= 0 AND ${table.itemDiscountsCents} >= 0 AND ${table.grossSubtotalCents} >= 0 AND ${table.totalDiscountCents} >= 0 AND ${table.netTotalCents} >= 0`,
    ),
    check(
      "commands_totals_equation_chk",
      sql`${table.grossSubtotalCents} = ${table.subtotalServicesCents} + ${table.subtotalProductsCents} + ${table.subtotalTipsCents} AND ${table.totalDiscountCents} = ${table.itemDiscountsCents} + ${table.globalDiscountCents} AND ${table.netTotalCents} = ${table.grossSubtotalCents} + ${table.globalSurchargeCents} - ${table.totalDiscountCents}`,
    ),
    check(
      "commands_global_discount_reason_chk",
      sql`${table.globalDiscountCents} = 0 OR (${table.globalDiscountReason} IS NOT NULL AND length(btrim(${table.globalDiscountReason})) >= 3)`,
    ),
    check(
      "commands_global_surcharge_reason_chk",
      sql`${table.globalSurchargeCents} = 0 OR (${table.globalSurchargeReason} IS NOT NULL AND length(btrim(${table.globalSurchargeReason})) >= 3)`,
    ),
    check(
      "commands_cancellation_reason_chk",
      sql`${table.status} <> 'cancelled' OR (${table.cancellationReason} IS NOT NULL AND length(btrim(${table.cancellationReason})) >= 3)`,
    ),
    check("commands_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Itens de comanda: serviços (agendados ou avulsos), produtos de venda e gorjetas.
 * - Snapshots históricos de descrição, profissional e preço preservados mesmo após alterações de catálogo.
 * - Índice único parcial `command_items_active_appointment_uidx` impede no PostgreSQL que um agendamento
 *   gere dois itens vinculados ativos simultaneamente.
 */
export const commandItems = pgTable(
  "command_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    commandId: uuid("command_id").notNull(),
    itemType: text("item_type").$type<CommandItemType>().notNull(),
    originType: text("origin_type").$type<CommandItemOrigin>().notNull(),
    status: text("status")
      .$type<CommandItemStatus>()
      .notNull()
      .default("active"),
    appointmentId: uuid("appointment_id"),
    appointmentLinkActive: boolean("appointment_link_active")
      .notNull()
      .default(false),
    serviceId: uuid("service_id"),
    productId: uuid("product_id"),
    professionalProfileId: uuid("professional_profile_id"),
    descriptionSnapshot: text("description_snapshot").notNull(),
    professionalNameSnapshot: text("professional_name_snapshot"),
    quantity: integer("quantity").notNull().default(1),
    catalogUnitPriceCents: integer("catalog_unit_price_cents"),
    unitPriceCents: integer("unit_price_cents").notNull(),
    priceOverrideReason: text("price_override_reason"),
    grossAmountCents: integer("gross_amount_cents").notNull(),
    discountCents: integer("discount_cents").notNull().default(0),
    discountReason: text("discount_reason"),
    netAmountCents: integer("net_amount_cents").notNull(),
    commercialConditionMode: text("commercial_condition_mode")
      .$type<CommercialConditionMode>()
      .notNull()
      .default("none"),
    commercialConditionId: uuid("commercial_condition_id"),
    commercialConditionRevisionId: uuid("commercial_condition_revision_id"),
    commercialConditionVersion: integer("commercial_condition_version"),
    commercialDiscountBpsSnapshot: integer("commercial_discount_bps_snapshot")
      .notNull()
      .default(0),
    commercialCommissionOnlySnapshot: boolean(
      "commercial_commission_only_snapshot",
    )
      .notNull()
      .default(false),
    commercialRuleIdSnapshot: uuid("commercial_rule_id_snapshot"),
    commercialRuleVersionSnapshot: integer("commercial_rule_version_snapshot"),
    commercialOriginalCommissionCents: integer(
      "commercial_original_commission_cents",
    ),
    commercialExecutorCommissionCents: integer(
      "commercial_executor_commission_cents",
    ),
    commercialEffectiveCommissionBps: integer(
      "commercial_effective_commission_bps",
    ),
    commercialSalonShareCents: integer("commercial_salon_share_cents"),
    commercialPricingSnapshot: jsonb("commercial_pricing_snapshot").$type<
      CommercialPricingSnapshot | null
    >(),
    servicePerformed: boolean("service_performed").notNull().default(true),
    notes: text("notes"),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    updatedByUserId: text("updated_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    removedByUserId: text("removed_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    removalReason: text("removal_reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    unique("command_items_org_id_uq").on(table.organizationId, table.id),
    unique("command_items_pkg_service_scope_uq").on(table.organizationId,table.locationId,table.commandId,table.id,table.serviceId),
    uniqueIndex("command_items_active_appointment_uidx")
      .on(table.organizationId, table.appointmentId)
      .where(sql`${table.appointmentLinkActive} = true`),
    foreignKey({
      name: "command_items_org_loc_cmd_fk",
      columns: [table.organizationId, table.locationId, table.commandId],
      foreignColumns: [
        commands.organizationId,
        commands.locationId,
        commands.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "command_items_org_appointment_fk",
      columns: [table.organizationId, table.appointmentId],
      foreignColumns: [appointments.organizationId, appointments.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "command_items_org_service_fk",
      columns: [table.organizationId, table.serviceId],
      foreignColumns: [services.organizationId, services.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "command_items_org_product_fk",
      columns: [table.organizationId, table.productId],
      foreignColumns: [products.organizationId, products.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "command_items_org_prof_fk",
      columns: [table.organizationId, table.professionalProfileId],
      foreignColumns: [
        professionalProfiles.organizationId,
        professionalProfiles.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "command_items_org_comm_cond_fk",
      columns: [table.organizationId, table.commercialConditionId],
      foreignColumns: [
        personCommercialConditions.organizationId,
        personCommercialConditions.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "command_items_org_comm_cond_rev_fk",
      columns: [table.organizationId, table.commercialConditionRevisionId],
      foreignColumns: [
        personCommercialConditionRevisions.organizationId,
        personCommercialConditionRevisions.id,
      ],
    }).onDelete("restrict"),
    index("command_items_cmd_status_idx").on(table.commandId, table.status),
    index("command_items_org_prof_status_idx").on(
      table.organizationId,
      table.professionalProfileId,
      table.status,
    ),
    index("command_items_org_appt_idx").on(
      table.organizationId,
      table.appointmentId,
    ),
    check(
      "command_items_type_chk",
      sql`${table.itemType} IN ('service', 'product', 'tip')`,
    ),
    check(
      "command_items_origin_chk",
      sql`${table.originType} IN ('appointment', 'manual')`,
    ),
    check(
      "command_items_status_chk",
      sql`${table.status} IN ('active', 'removed')`,
    ),
    check(
      "command_items_link_active_chk",
      sql`${table.appointmentLinkActive} = false OR (${table.appointmentId} IS NOT NULL AND ${table.status} = 'active')`,
    ),
    check(
      "command_items_type_refs_chk",
      sql`(${table.itemType} = 'service' AND ${table.serviceId} IS NOT NULL AND ${table.productId} IS NULL AND ${table.professionalProfileId} IS NOT NULL) OR (${table.itemType} = 'product' AND ${table.productId} IS NOT NULL AND ${table.serviceId} IS NULL AND ${table.appointmentId} IS NULL) OR (${table.itemType} = 'tip' AND ${table.serviceId} IS NULL AND ${table.productId} IS NULL AND ${table.appointmentId} IS NULL AND ${table.professionalProfileId} IS NOT NULL AND ${table.discountCents} = 0)`,
    ),
    check(
      "command_items_qty_price_chk",
      sql`${table.quantity} >= 1 AND ${table.quantity} <= 100 AND ${table.unitPriceCents} >= 0 AND (${table.catalogUnitPriceCents} IS NULL OR ${table.catalogUnitPriceCents} >= 0)`,
    ),
    check(
      "command_items_totals_chk",
      sql`${table.grossAmountCents} = ${table.unitPriceCents} * ${table.quantity} AND ${table.discountCents} >= 0 AND ${table.discountCents} <= ${table.grossAmountCents} AND ${table.netAmountCents} = ${table.grossAmountCents} - ${table.discountCents}`,
    ),
    check(
      "command_items_discount_reason_chk",
      sql`${table.discountCents} = 0 OR (${table.discountReason} IS NOT NULL AND length(btrim(${table.discountReason})) >= 3)`,
    ),
    check(
      "command_items_commercial_mode_chk",
      sql`${table.commercialConditionMode} IN ('none', 'permanent_discount', 'commission_only', 'commission_only_with_discount')`,
    ),
    check(
      "command_items_commercial_bps_chk",
      sql`${table.commercialDiscountBpsSnapshot} >= 0 AND ${table.commercialDiscountBpsSnapshot} <= 10000 AND (${table.commercialEffectiveCommissionBps} IS NULL OR (${table.commercialEffectiveCommissionBps} >= 0 AND ${table.commercialEffectiveCommissionBps} <= 10000))`,
    ),
    check(
      "command_items_commercial_amounts_chk",
      sql`(${table.commercialOriginalCommissionCents} IS NULL OR ${table.commercialOriginalCommissionCents} >= 0) AND (${table.commercialExecutorCommissionCents} IS NULL OR ${table.commercialExecutorCommissionCents} >= 0) AND (${table.commercialSalonShareCents} IS NULL OR ${table.commercialSalonShareCents} >= 0)`,
    ),
  ],
);

/**
 * Linha do tempo append-only de alterações da comanda (antes/depois, autor e motivo).
 */
export const commandHistoryEvents = pgTable(
  "command_history_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    commandId: uuid("command_id").notNull(),
    eventType: text("event_type").$type<CommandHistoryEventType>().notNull(),
    actorUserId: text("actor_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    reason: text("reason"),
    summary: text("summary").notNull(),
    beforeSnapshot: jsonb("before_snapshot").$type<Record<string, unknown> | null>(),
    afterSnapshot: jsonb("after_snapshot").$type<Record<string, unknown> | null>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "command_history_org_loc_cmd_fk",
      columns: [table.organizationId, table.locationId, table.commandId],
      foreignColumns: [
        commands.organizationId,
        commands.locationId,
        commands.id,
      ],
    }).onDelete("restrict"),
    index("command_history_cmd_created_idx").on(
      table.commandId,
      table.createdAt,
    ),
    check(
      "command_history_event_type_chk",
      sql`${table.eventType} IN ('opened', 'appointment_linked', 'item_added', 'item_updated', 'item_removed', 'global_discount_updated', 'marked_ready', 'reopened', 'cancelled', 'closed', 'refunded')`,
    ),
  ],
);

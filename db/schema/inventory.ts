import { sql } from "drizzle-orm";
import {
  bigint,
  check,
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
import { commandItems, commands, productCategories, products } from "./commands";
import { payables } from "./finance";
import { services } from "./services";
import { professionalProfiles } from "./team";
import { locations, organizations } from "./tenants";

export { productCategories };

export const PRODUCT_PURPOSES = [
  "resale",
  "internal_consumption",
  "both",
] as const;
export type ProductPurpose = (typeof PRODUCT_PURPOSES)[number];

export const STOCK_MOVEMENT_TYPES = [
  "opening_balance",
  "purchase_entry",
  "transfer_out",
  "transfer_in",
  "sale_out",
  "internal_consumption",
  "physical_return",
  "loss_discard",
  "inventory_adjustment",
  "reversal_compensation",
] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

export const STOCK_MOVEMENT_DIRECTIONS = ["in", "out"] as const;
export type StockMovementDirection = (typeof STOCK_MOVEMENT_DIRECTIONS)[number];

export const STOCK_MOVEMENT_SOURCES = [
  "manual",
  "command_checkout",
  "command_consumption",
  "command_return",
  "transfer",
  "inventory_count",
  "compensation",
] as const;
export type StockMovementSource = (typeof STOCK_MOVEMENT_SOURCES)[number];

export const INVENTORY_COUNT_STATUSES = [
  "pending_approval",
  "approved",
  "rejected",
] as const;
export type InventoryCountStatus = (typeof INVENTORY_COUNT_STATUSES)[number];

/**
 * Saldo e custo médio ponderado independentes por organização + unidade + produto.
 * - Quantidades em precisão fixa (mili-unidades, escala 1000).
 * - Saldo negativo bloqueado por CHECK constraint no banco (`available_qty_milli >= 0`).
 * - Atualizado exclusivamente via movimentos imutáveis sob lock transacional `FOR UPDATE`.
 */
export const productLocationStocks = pgTable(
  "product_location_stocks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    productId: uuid("product_id").notNull(),
    availableQtyMilli: bigint("available_qty_milli", { mode: "number" })
      .notNull()
      .default(0),
    minimumQtyMilli: bigint("minimum_qty_milli", { mode: "number" })
      .notNull()
      .default(0),
    weightedAvgCostCents: integer("weighted_avg_cost_cents")
      .notNull()
      .default(0),
    lastMovementAt: timestamp("last_movement_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("product_loc_stocks_org_loc_prod_uq").on(
      table.organizationId,
      table.locationId,
      table.productId,
    ),
    foreignKey({
      name: "product_loc_stocks_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "product_loc_stocks_org_prod_fk",
      columns: [table.organizationId, table.productId],
      foreignColumns: [products.organizationId, products.id],
    }).onDelete("restrict"),
    index("product_loc_stocks_org_loc_idx").on(
      table.organizationId,
      table.locationId,
    ),
    check(
      "product_loc_stocks_available_non_neg_chk",
      sql`${table.availableQtyMilli} >= 0`,
    ),
    check(
      "product_loc_stocks_minimum_non_neg_chk",
      sql`${table.minimumQtyMilli} >= 0`,
    ),
    check(
      "product_loc_stocks_avg_cost_non_neg_chk",
      sql`${table.weightedAvgCostCents} >= 0`,
    ),
    check("product_loc_stocks_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Trilha imutável (append-only) de movimentos de estoque por unidade.
 * - Nunca editar ou apagar movimentos; correções geram lançamento compensatório
 *   com `reference_movement_id` apontando para o lançamento original.
 * - Índice único parcial `stock_movements_sale_command_item_uidx` impede baixa duplicada
 *   para o mesmo item vendido de comanda mesmo sob retry ou concorrência.
 */
export const stockMovements = pgTable(
  "stock_movements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    productId: uuid("product_id").notNull(),
    movementType: text("movement_type").$type<StockMovementType>().notNull(),
    direction: text("direction").$type<StockMovementDirection>().notNull(),
    quantityMilli: bigint("quantity_milli", { mode: "number" }).notNull(),
    signedQuantityMilli: bigint("signed_quantity_milli", {
      mode: "number",
    }).notNull(),
    balanceAfterMilli: bigint("balance_after_milli", {
      mode: "number",
    }).notNull(),
    enteredUnit: text("entered_unit").notNull(),
    enteredQtyMilli: bigint("entered_qty_milli", { mode: "number" }).notNull(),
    unitCostCents: integer("unit_cost_cents").notNull().default(0),
    totalCostCents: integer("total_cost_cents").notNull().default(0),
    weightedAvgCostAfterCents: integer("weighted_avg_cost_after_cents")
      .notNull()
      .default(0),
    sourceType: text("source_type").$type<StockMovementSource>().notNull(),
    sourceId: text("source_id"),
    commandId: uuid("command_id"),
    commandItemId: uuid("command_item_id"),
    serviceId: uuid("service_id"),
    professionalProfileId: uuid("professional_profile_id"),
    counterpartLocationId: uuid("counterpart_location_id"),
    transferGroupId: uuid("transfer_group_id"),
    referenceMovementId: uuid("reference_movement_id"),
    payableId: uuid("payable_id"),
    documentReference: text("document_reference"),
    reason: text("reason").notNull(),
    idempotencyKey: text("idempotency_key"),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    recordedByUserId: text("recorded_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("stock_movements_org_id_uq").on(table.organizationId, table.id),
    uniqueIndex("stock_movements_org_idem_uidx")
      .on(table.organizationId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    uniqueIndex("stock_movements_sale_command_item_uidx")
      .on(table.organizationId, table.commandItemId)
      .where(
        sql`${table.movementType} = 'sale_out' AND ${table.commandItemId} IS NOT NULL`,
      ),
    foreignKey({
      name: "stock_movements_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_movements_org_prod_fk",
      columns: [table.organizationId, table.productId],
      foreignColumns: [products.organizationId, products.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_movements_org_loc_cmd_fk",
      columns: [table.organizationId, table.locationId, table.commandId],
      foreignColumns: [
        commands.organizationId,
        commands.locationId,
        commands.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_movements_org_cmd_item_fk",
      columns: [table.organizationId, table.commandItemId],
      foreignColumns: [commandItems.organizationId, commandItems.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_movements_org_service_fk",
      columns: [table.organizationId, table.serviceId],
      foreignColumns: [services.organizationId, services.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_movements_org_prof_fk",
      columns: [table.organizationId, table.professionalProfileId],
      foreignColumns: [
        professionalProfiles.organizationId,
        professionalProfiles.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_movements_org_counterpart_loc_fk",
      columns: [table.organizationId, table.counterpartLocationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_movements_org_loc_payable_fk",
      columns: [table.organizationId, table.locationId, table.payableId],
      foreignColumns: [
        payables.organizationId,
        payables.locationId,
        payables.id,
      ],
    }).onDelete("restrict"),
    index("stock_movements_org_loc_prod_occ_idx").on(
      table.organizationId,
      table.locationId,
      table.productId,
      table.occurredAt,
    ),
    index("stock_movements_org_loc_type_occ_idx").on(
      table.organizationId,
      table.locationId,
      table.movementType,
      table.occurredAt,
    ),
    index("stock_movements_org_cmd_idx").on(
      table.organizationId,
      table.commandId,
    ),
    check(
      "stock_movements_type_chk",
      sql`${table.movementType} IN ('opening_balance', 'purchase_entry', 'transfer_out', 'transfer_in', 'sale_out', 'internal_consumption', 'physical_return', 'loss_discard', 'inventory_adjustment', 'reversal_compensation')`,
    ),
    check(
      "stock_movements_direction_chk",
      sql`${table.direction} IN ('in', 'out')`,
    ),
    check(
      "stock_movements_source_chk",
      sql`${table.sourceType} IN ('manual', 'command_checkout', 'command_consumption', 'command_return', 'transfer', 'inventory_count', 'compensation')`,
    ),
    check(
      "stock_movements_qty_signed_chk",
      sql`${table.quantityMilli} > 0 AND ${table.enteredQtyMilli} > 0 AND ${table.balanceAfterMilli} >= 0 AND ((${table.direction} = 'in' AND ${table.signedQuantityMilli} = ${table.quantityMilli}) OR (${table.direction} = 'out' AND ${table.signedQuantityMilli} = -${table.quantityMilli}))`,
    ),
    check(
      "stock_movements_costs_non_neg_chk",
      sql`${table.unitCostCents} >= 0 AND ${table.totalCostCents} >= 0 AND ${table.weightedAvgCostAfterCents} >= 0`,
    ),
    check(
      "stock_movements_reason_chk",
      sql`length(btrim(${table.reason})) >= 3`,
    ),
  ],
);

/**
 * Recontagens de inventário com quantidade observada, diferença e fluxo de aprovação.
 */
export const inventoryCounts = pgTable(
  "inventory_counts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    productId: uuid("product_id").notNull(),
    systemQtyMilli: bigint("system_qty_milli", { mode: "number" }).notNull(),
    countedQtyMilli: bigint("counted_qty_milli", { mode: "number" }).notNull(),
    differenceQtyMilli: bigint("difference_qty_milli", {
      mode: "number",
    }).notNull(),
    status: text("status")
      .$type<InventoryCountStatus>()
      .notNull()
      .default("pending_approval"),
    reason: text("reason").notNull(),
    approvalNotes: text("approval_notes"),
    adjustmentMovementId: uuid("adjustment_movement_id"),
    countedByUserId: text("counted_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    approvedByUserId: text("approved_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    countedAt: timestamp("counted_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "inventory_counts_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "inventory_counts_org_prod_fk",
      columns: [table.organizationId, table.productId],
      foreignColumns: [products.organizationId, products.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "inventory_counts_org_mov_fk",
      columns: [table.organizationId, table.adjustmentMovementId],
      foreignColumns: [stockMovements.organizationId, stockMovements.id],
    }).onDelete("restrict"),
    index("inventory_counts_org_loc_status_idx").on(
      table.organizationId,
      table.locationId,
      table.status,
      table.countedAt,
    ),
    check(
      "inventory_counts_status_chk",
      sql`${table.status} IN ('pending_approval', 'approved', 'rejected')`,
    ),
    check(
      "inventory_counts_qty_chk",
      sql`${table.systemQtyMilli} >= 0 AND ${table.countedQtyMilli} >= 0 AND ${table.differenceQtyMilli} = ${table.countedQtyMilli} - ${table.systemQtyMilli}`,
    ),
    check(
      "inventory_counts_reason_chk",
      sql`length(btrim(${table.reason})) >= 3`,
    ),
  ],
);

/**
 * Sugestão opcional de ficha técnica por serviço (apenas sugestão de consumo,
 * nunca baixa automaticamente sem lançamento real autorizado).
 */
export const serviceMaterialTemplates = pgTable(
  "service_material_templates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    serviceId: uuid("service_id").notNull(),
    productId: uuid("product_id").notNull(),
    suggestedQtyMilli: bigint("suggested_qty_milli", {
      mode: "number",
    }).notNull(),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("svc_mat_templates_org_svc_prod_uq").on(
      table.organizationId,
      table.serviceId,
      table.productId,
    ),
    foreignKey({
      name: "svc_mat_templates_org_svc_fk",
      columns: [table.organizationId, table.serviceId],
      foreignColumns: [services.organizationId, services.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "svc_mat_templates_org_prod_fk",
      columns: [table.organizationId, table.productId],
      foreignColumns: [products.organizationId, products.id],
    }).onDelete("restrict"),
    check(
      "svc_mat_templates_qty_chk",
      sql`${table.suggestedQtyMilli} > 0`,
    ),
  ],
);

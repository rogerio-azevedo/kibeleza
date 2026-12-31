import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { persons } from "./people";
import { organizations } from "./tenants";

export const COMMERCIAL_CONDITION_MODES = [
  "none",
  "permanent_discount",
  "commission_only",
  "commission_only_with_discount",
] as const;
export type CommercialConditionMode =
  (typeof COMMERCIAL_CONDITION_MODES)[number];

export type CommercialPricingSnapshot = {
  mode: CommercialConditionMode;
  conditionId: string | null;
  conditionRevisionId: string | null;
  conditionVersion: number | null;
  permanentDiscountBps: number;
  commissionOnly: boolean;
  catalogUnitPriceCents: number;
  quantity: number;
  catalogGrossCents: number;
  ruleId: string | null;
  ruleVersion: number | null;
  ruleScope: string | null;
  ruleKind: string | null;
  ruleRateBps: number | null;
  ruleFixedCents: number | null;
  calculationBasePolicy: string;
  originalCommissionCents: number;
  commercialDiscountCents: number;
  finalChargeCents: number;
  executorCommissionCents: number;
  effectiveCommissionBps: number | null;
  salonShareCents: number;
  evaluatedDateIso: string;
};

/**
 * Condições comerciais especiais permanentes por pessoa no contexto do salão (Plano 04K).
 * - Desligadas por padrão (ausência de registro ou permanent_discount_bps = 0 e commission_only = false).
 * - Editáveis exclusivamente por gestão (`commercial_conditions:manage`) com revisão imutável e auditoria.
 * - Reutilizadas por clientes (04K) e profissionais consumidores (04J) sem duplicar pessoa.
 */
export const personCommercialConditions = pgTable(
  "person_commercial_conditions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    personId: uuid("person_id").notNull(),
    permanentDiscountBps: integer("permanent_discount_bps")
      .notNull()
      .default(0),
    commissionOnly: boolean("commission_only").notNull().default(false),
    notes: text("notes"),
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
    unique("person_comm_cond_org_id_uq").on(table.organizationId, table.id),
    unique("person_comm_cond_org_person_uq").on(
      table.organizationId,
      table.personId,
    ),
    foreignKey({
      name: "person_comm_cond_org_person_fk",
      columns: [table.organizationId, table.personId],
      foreignColumns: [persons.organizationId, persons.id],
    }).onDelete("restrict"),
    index("person_comm_cond_org_active_idx").on(
      table.organizationId,
      table.commissionOnly,
      table.permanentDiscountBps,
    ),
    check(
      "person_comm_cond_discount_bps_chk",
      sql`${table.permanentDiscountBps} >= 0 AND ${table.permanentDiscountBps} <= 10000`,
    ),
    check("person_comm_cond_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Histórico append-only imutável de revisões das condições comerciais da pessoa (Plano 04K).
 * Cada item de comanda referencia a revisão exata aplicada; alterações futuras nunca reescrevem o passado.
 */
export const personCommercialConditionRevisions = pgTable(
  "person_commercial_condition_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    conditionId: uuid("condition_id").notNull(),
    personId: uuid("person_id").notNull(),
    version: integer("version").notNull(),
    permanentDiscountBps: integer("permanent_discount_bps").notNull(),
    commissionOnly: boolean("commission_only").notNull(),
    reason: text("reason").notNull(),
    changedByUserId: text("changed_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("person_comm_cond_rev_org_id_uq").on(
      table.organizationId,
      table.id,
    ),
    unique("person_comm_cond_rev_cond_ver_uq").on(
      table.conditionId,
      table.version,
    ),
    foreignKey({
      name: "person_comm_cond_rev_org_cond_fk",
      columns: [table.organizationId, table.conditionId],
      foreignColumns: [
        personCommercialConditions.organizationId,
        personCommercialConditions.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "person_comm_cond_rev_org_person_fk",
      columns: [table.organizationId, table.personId],
      foreignColumns: [persons.organizationId, persons.id],
    }).onDelete("restrict"),
    index("person_comm_cond_rev_org_person_idx").on(
      table.organizationId,
      table.personId,
      table.version,
    ),
    check(
      "person_comm_cond_rev_discount_bps_chk",
      sql`${table.permanentDiscountBps} >= 0 AND ${table.permanentDiscountBps} <= 10000`,
    ),
    check("person_comm_cond_rev_version_chk", sql`${table.version} >= 1`),
    check(
      "person_comm_cond_rev_reason_chk",
      sql`length(btrim(${table.reason})) >= 3`,
    ),
  ],
);

import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { legacyMigrationBatches } from "./migration";
import { customerProfiles } from "./people";
import { locations } from "./tenants";

/** Imported reference catalogue only. No sellable or redeemable item is inferred. */
export const legacyPackageCatalog = pgTable("legacy_package_catalog", {
  id: uuid("id").defaultRandom().primaryKey(),
  organizationId: uuid("organization_id").notNull(),
  locationId: uuid("location_id").notNull(),
  batchId: uuid("batch_id").notNull(),
  kind: text("kind").$type<"package" | "combo">().notNull(),
  legacyId: text("legacy_id").notNull(),
  description: text("description").notNull(),
  priceCents: integer("price_cents"),
  totalPriceCents: integer("total_price_cents"),
  durationMinutes: integer("duration_minutes"),
  sourcePayload: jsonb("source_payload").$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp("created_at", {withTimezone: true}).defaultNow().notNull(),
}, t => [
  unique("legacy_pkg_catalog_origin_uq").on(t.organizationId, t.kind, t.legacyId),
  unique("legacy_pkg_catalog_scope_uq").on(t.organizationId, t.locationId, t.id),
  foreignKey({name: "legacy_pkg_catalog_loc_fk", columns: [t.organizationId, t.locationId], foreignColumns: [locations.organizationId, locations.id]}).onDelete("restrict"),
  foreignKey({name: "legacy_pkg_catalog_batch_fk", columns: [t.organizationId, t.batchId], foreignColumns: [legacyMigrationBatches.organizationId, legacyMigrationBatches.id]}).onDelete("restrict"),
  check("legacy_pkg_catalog_kind_chk", sql`${t.kind} IN ('package','combo')`),
  check("legacy_pkg_catalog_values_chk", sql`(${t.priceCents} IS NULL OR ${t.priceCents} >= 0) AND (${t.totalPriceCents} IS NULL OR ${t.totalPriceCents} >= 0) AND (${t.durationMinutes} IS NULL OR ${t.durationMinutes} >= 0)`),
]);

/** Immutable opening position. Balance is a session count, not an account receivable. */
export const legacyPackageBalances = pgTable("legacy_package_balances", {
  id: uuid("id").defaultRandom().primaryKey(),
  organizationId: uuid("organization_id").notNull(),
  locationId: uuid("location_id").notNull(),
  batchId: uuid("batch_id").notNull(),
  catalogId: uuid("catalog_id").notNull(),
  customerProfileId: uuid("customer_profile_id").notNull(),
  legacySaleId: text("legacy_sale_id").notNull(),
  description: text("description").notNull(),
  totalSessions: integer("total_sessions").notNull(),
  usedSessions: integer("used_sessions").notNull(),
  remainingSessions: integer("remaining_sessions").notNull(),
  creditCents: integer("credit_cents"),
  saleValueCents: integer("sale_value_cents"),
  expiryDate: text("expiry_date"),
  expiryStatus: text("expiry_status").$type<"not_reported" | "reported" | "review_required">().notNull(),
  soldAtRaw: text("sold_at_raw"),
  sourcePayload: jsonb("source_payload").$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp("created_at", {withTimezone: true}).defaultNow().notNull(),
}, t => [
  unique("legacy_pkg_bal_origin_uq").on(t.organizationId, t.legacySaleId),
  unique("legacy_pkg_bal_scope_catalog_customer_uq").on(t.organizationId,t.locationId,t.id,t.catalogId,t.customerProfileId),
  foreignKey({name: "legacy_pkg_bal_catalog_fk", columns: [t.organizationId, t.locationId, t.catalogId], foreignColumns: [legacyPackageCatalog.organizationId, legacyPackageCatalog.locationId, legacyPackageCatalog.id]}).onDelete("restrict"),
  foreignKey({name: "legacy_pkg_bal_cust_fk", columns: [t.organizationId, t.customerProfileId], foreignColumns: [customerProfiles.organizationId, customerProfiles.id]}).onDelete("restrict"),
  foreignKey({name: "legacy_pkg_bal_batch_fk", columns: [t.organizationId, t.batchId], foreignColumns: [legacyMigrationBatches.organizationId, legacyMigrationBatches.id]}).onDelete("restrict"),
  index("legacy_pkg_bal_customer_idx").on(t.organizationId, t.locationId, t.customerProfileId),
  check("legacy_pkg_bal_sessions_chk", sql`${t.totalSessions} >= 0 AND ${t.usedSessions} >= 0 AND ${t.remainingSessions} >= 0 AND ${t.totalSessions} = ${t.usedSessions} + ${t.remainingSessions}`),
  check("legacy_pkg_bal_values_chk", sql`(${t.creditCents} IS NULL OR ${t.creditCents} >= 0) AND (${t.saleValueCents} IS NULL OR ${t.saleValueCents} >= 0)`),
  check("legacy_pkg_bal_expiry_chk", sql`${t.expiryStatus} IN ('not_reported','reported','review_required') AND (${t.expiryStatus} <> 'reported' OR ${t.expiryDate} IS NOT NULL)`),
]);

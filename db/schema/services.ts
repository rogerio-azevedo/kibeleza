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
import type { PersonStatus } from "./people";
import { professionalProfiles } from "./team";
import { locations, organizations } from "./tenants";

export const SCHEDULE_EXCEPTION_KINDS = [
  "block",
  "day_off",
  "extension",
] as const;
export type ScheduleExceptionKind = (typeof SCHEDULE_EXCEPTION_KINDS)[number];

/**
 * Categorias do catálogo de serviços (ex.: Cabelo, Coloração, Mãos e Pés, Depilação).
 */
export const serviceCategories = pgTable(
  "service_categories",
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
    unique("service_categories_org_id_uq").on(table.organizationId, table.id),
    unique("service_categories_org_name_uq").on(
      table.organizationId,
      table.nameNormalized,
    ),
    check(
      "service_categories_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
  ],
);

/**
 * Serviços oferecidos pelo salão. Preço em centavos (inteiro) e duração real em minutos.
 */
export const services = pgTable(
  "services",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    categoryId: uuid("category_id"),
    name: text("name").notNull(),
    nameNormalized: text("name_normalized").notNull(),
    description: text("description"),
    durationMinutes: integer("duration_minutes").notNull(),
    priceCents: integer("price_cents"),
    suggestedReturnDays: integer("suggested_return_days"),
    bookable: boolean("bookable").notNull().default(true),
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
    unique("services_org_id_uq").on(table.organizationId, table.id),
    foreignKey({
      name: "services_org_category_fk",
      columns: [table.organizationId, table.categoryId],
      foreignColumns: [serviceCategories.organizationId, serviceCategories.id],
    }).onDelete("restrict"),
    index("services_org_status_name_idx").on(
      table.organizationId,
      table.status,
      table.nameNormalized,
    ),
    check(
      "services_duration_chk",
      sql`${table.durationMinutes} >= 5 AND ${table.durationMinutes} <= 600`,
    ),
    check(
      "services_price_cents_chk",
      sql`${table.priceCents} IS NULL OR ${table.priceCents} >= 0`,
    ),
    check(
      "services_suggested_return_days_chk",
      sql`${table.suggestedReturnDays} IS NULL OR (${table.suggestedReturnDays} >= 1 AND ${table.suggestedReturnDays} <= 365)`,
    ),
    check(
      "services_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
    check("services_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Habilitação N:N de serviço por profissional em uma unidade, com duração/preço personalizados opcionais.
 */
export const professionalServices = pgTable(
  "professional_services",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    professionalProfileId: uuid("professional_profile_id").notNull(),
    serviceId: uuid("service_id").notNull(),
    customDurationMinutes: integer("custom_duration_minutes"),
    customPriceCents: integer("custom_price_cents"),
    status: text("status").$type<PersonStatus>().notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("prof_services_org_loc_prof_svc_uq").on(
      table.organizationId,
      table.locationId,
      table.professionalProfileId,
      table.serviceId,
    ),
    foreignKey({
      name: "prof_services_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "prof_services_org_prof_fk",
      columns: [table.organizationId, table.professionalProfileId],
      foreignColumns: [
        professionalProfiles.organizationId,
        professionalProfiles.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "prof_services_org_service_fk",
      columns: [table.organizationId, table.serviceId],
      foreignColumns: [services.organizationId, services.id],
    }).onDelete("cascade"),
    index("prof_services_org_loc_svc_status_idx").on(
      table.organizationId,
      table.locationId,
      table.serviceId,
      table.status,
    ),
    check(
      "prof_services_custom_duration_chk",
      sql`${table.customDurationMinutes} IS NULL OR (${table.customDurationMinutes} >= 5 AND ${table.customDurationMinutes} <= 600)`,
    ),
    check(
      "prof_services_custom_price_chk",
      sql`${table.customPriceCents} IS NULL OR ${table.customPriceCents} >= 0`,
    ),
    check(
      "prof_services_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
  ],
);

/**
 * Horário comercial recorrente da unidade (0..N intervalos por dia da semana).
 * Interpretado no fuso IANA da unidade (`locations.timezone`).
 */
export const locationOperatingHours = pgTable(
  "location_operating_hours",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    weekday: integer("weekday").notNull(),
    startMinute: integer("start_minute").notNull(),
    endMinute: integer("end_minute").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "loc_operating_hours_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("cascade"),
    index("loc_operating_hours_org_loc_weekday_idx").on(
      table.organizationId,
      table.locationId,
      table.weekday,
    ),
    check(
      "loc_operating_hours_weekday_chk",
      sql`${table.weekday} >= 0 AND ${table.weekday} <= 6`,
    ),
    check(
      "loc_operating_hours_range_chk",
      sql`${table.startMinute} >= 0 AND ${table.endMinute} <= 1440 AND ${table.endMinute} > ${table.startMinute}`,
    ),
  ],
);

/**
 * Disponibilidade semanal recorrente do profissional em uma unidade (0..N intervalos/dia).
 */
export const professionalWeeklySchedules = pgTable(
  "professional_weekly_schedules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    professionalProfileId: uuid("professional_profile_id").notNull(),
    weekday: integer("weekday").notNull(),
    startMinute: integer("start_minute").notNull(),
    endMinute: integer("end_minute").notNull(),
    effectiveFrom: date("effective_from", { mode: "string" }),
    effectiveUntil: date("effective_until", { mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "prof_weekly_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "prof_weekly_org_prof_fk",
      columns: [table.organizationId, table.professionalProfileId],
      foreignColumns: [
        professionalProfiles.organizationId,
        professionalProfiles.id,
      ],
    }).onDelete("cascade"),
    index("prof_weekly_org_prof_weekday_idx").on(
      table.organizationId,
      table.professionalProfileId,
      table.weekday,
    ),
    check(
      "prof_weekly_weekday_chk",
      sql`${table.weekday} >= 0 AND ${table.weekday} <= 6`,
    ),
    check(
      "prof_weekly_range_chk",
      sql`${table.startMinute} >= 0 AND ${table.endMinute} <= 1440 AND ${table.endMinute} > ${table.startMinute}`,
    ),
    check(
      "prof_weekly_effective_dates_chk",
      sql`${table.effectiveUntil} IS NULL OR ${table.effectiveFrom} IS NULL OR ${table.effectiveUntil} >= ${table.effectiveFrom}`,
    ),
  ],
);

/**
 * Exceções pontuais por data: bloqueio parcial, folga/férias/feriado ou plantão autorizado.
 */
export const professionalScheduleExceptions = pgTable(
  "professional_schedule_exceptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id"),
    professionalProfileId: uuid("professional_profile_id").notNull(),
    exceptionDate: date("exception_date", { mode: "string" }).notNull(),
    kind: text("kind").$type<ScheduleExceptionKind>().notNull(),
    startMinute: integer("start_minute"),
    endMinute: integer("end_minute"),
    reason: text("reason"),
    isLegacyImport: boolean("is_legacy_import").notNull().default(false),
    legacyExceptionId: text("legacy_exception_id"),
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
    foreignKey({
      name: "prof_exceptions_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "prof_exceptions_org_prof_fk",
      columns: [table.organizationId, table.professionalProfileId],
      foreignColumns: [
        professionalProfiles.organizationId,
        professionalProfiles.id,
      ],
    }).onDelete("cascade"),
    index("prof_exceptions_org_prof_date_idx").on(
      table.organizationId,
      table.professionalProfileId,
      table.exceptionDate,
    ),
    uniqueIndex("prof_exceptions_org_legacy_id_uidx")
      .on(table.organizationId, table.legacyExceptionId)
      .where(sql`${table.legacyExceptionId} IS NOT NULL`),
    check(
      "prof_exceptions_kind_chk",
      sql`${table.kind} IN ('block', 'day_off', 'extension')`,
    ),
    check(
      "prof_exceptions_legacy_consistency_chk",
      sql`${table.isLegacyImport} = true OR ${table.legacyExceptionId} IS NULL`,
    ),
    check(
      "prof_exceptions_range_chk",
      sql`(${table.kind} = 'day_off' AND ${table.startMinute} IS NULL AND ${table.endMinute} IS NULL) OR (${table.kind} IN ('block', 'extension') AND ${table.startMinute} IS NOT NULL AND ${table.endMinute} IS NOT NULL AND ${table.startMinute} >= 0 AND ${table.endMinute} <= 1440 AND ${table.endMinute} > ${table.startMinute})`,
    ),
  ],
);

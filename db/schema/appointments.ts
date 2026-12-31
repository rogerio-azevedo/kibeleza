import { sql } from "drizzle-orm";
import {
  boolean,
  check,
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
import { customerProfiles } from "./people";
import { services } from "./services";
import { professionalProfiles } from "./team";
import { locations, organizations } from "./tenants";

export const APPOINTMENT_KINDS = [
  "customer",
  "professional_consumption",
] as const;
export type AppointmentKind = (typeof APPOINTMENT_KINDS)[number];

export const APPOINTMENT_STATUSES = [
  "scheduled",
  "confirmed",
  "completed",
  "cancelled",
  "no_show",
] as const;

export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export const OCCUPYING_APPOINTMENT_STATUSES = [
  "scheduled",
  "confirmed",
  "completed",
] as const;

export const BOOKING_SOURCES = [
  "reception",
  "professional",
  "online",
] as const;

export type BookingSource = (typeof BOOKING_SOURCES)[number];

export const LEGACY_APPOINTMENT_EXCEPTION_FLAGS = [
  "outside_weekly_schedule",
  "overlapping_appointment",
  "overlaps_block",
  "professional_without_schedule",
  "wall_clock_offset_adjusted",
  "duration_clamped",
  "legacy_command_referenced",
  "legacy_package_referenced",
] as const;

export type LegacyAppointmentExceptionFlag =
  (typeof LEGACY_APPOINTMENT_EXCEPTION_FLAGS)[number];

/**
 * Reservas operacionais da agenda do salão (Plano 03B).
 * - Instantes `starts_at` / `ends_at` armazenados em UTC; fuso derivado da unidade.
 * - Snapshot imutável de nome, duração e preço em centavos do serviço no momento do agendamento.
 * - Concorrência garantida transacionalmente por lock pessimista do profissional + checagem multi-unidade.
 * - Sem acoplamento financeiro (status operacional != pagamento).
 */
export const appointments = pgTable(
  "appointments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    appointmentKind: text("appointment_kind")
      .$type<AppointmentKind>()
      .notNull()
      .default("customer"),
    customerProfileId: uuid("customer_profile_id"),
    consumerProfessionalProfileId: uuid("consumer_professional_profile_id"),
    professionalProfileId: uuid("professional_profile_id").notNull(),
    serviceId: uuid("service_id").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    timezone: text("timezone").notNull(),
    serviceNameSnapshot: text("service_name_snapshot").notNull(),
    durationMinutesSnapshot: integer("duration_minutes_snapshot").notNull(),
    priceCentsSnapshot: integer("price_cents_snapshot"),
    status: text("status")
      .$type<AppointmentStatus>()
      .notNull()
      .default("scheduled"),
    bookingSource: text("booking_source")
      .$type<BookingSource>()
      .notNull()
      .default("reception"),
    isSqueezeIn: boolean("is_squeeze_in").notNull().default(false),
    isLegacyImport: boolean("is_legacy_import").notNull().default(false),
    legacyAppointmentId: text("legacy_appointment_id"),
    legacyCommandCode: text("legacy_command_code"),
    legacyCommandItemId: text("legacy_command_item_id"),
    legacyPackageRef: text("legacy_package_ref"),
    legacyExceptionFlags: jsonb("legacy_exception_flags")
      .$type<LegacyAppointmentExceptionFlag[]>()
      .notNull()
      .default([]),
    notes: text("notes"),
    cancellationReason: text("cancellation_reason"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledByUserId: text("cancelled_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    idempotencyKey: text("idempotency_key"),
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
    unique("appointments_org_id_uq").on(table.organizationId, table.id),
    foreignKey({
      name: "appointments_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "appointments_org_customer_fk",
      columns: [table.organizationId, table.customerProfileId],
      foreignColumns: [customerProfiles.organizationId, customerProfiles.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "appointments_org_consumer_prof_fk",
      columns: [table.organizationId, table.consumerProfessionalProfileId],
      foreignColumns: [
        professionalProfiles.organizationId,
        professionalProfiles.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "appointments_org_prof_fk",
      columns: [table.organizationId, table.professionalProfileId],
      foreignColumns: [
        professionalProfiles.organizationId,
        professionalProfiles.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "appointments_org_service_fk",
      columns: [table.organizationId, table.serviceId],
      foreignColumns: [services.organizationId, services.id],
    }).onDelete("restrict"),
    uniqueIndex("appointments_org_idempotency_uidx")
      .on(table.organizationId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    uniqueIndex("appointments_org_legacy_id_uidx")
      .on(table.organizationId, table.legacyAppointmentId)
      .where(sql`${table.legacyAppointmentId} IS NOT NULL`),
    index("appointments_org_prof_time_idx").on(
      table.organizationId,
      table.professionalProfileId,
      table.startsAt,
      table.endsAt,
    ),
    index("appointments_org_loc_time_idx").on(
      table.organizationId,
      table.locationId,
      table.startsAt,
    ),
    index("appointments_org_customer_time_idx").on(
      table.organizationId,
      table.customerProfileId,
      table.startsAt,
    ),
    index("appointments_org_consumer_prof_time_idx").on(
      table.organizationId,
      table.consumerProfessionalProfileId,
      table.startsAt,
    ),
    check("appointments_time_order_chk", sql`${table.endsAt} > ${table.startsAt}`),
    check(
      "appointments_kind_chk",
      sql`${table.appointmentKind} IN ('customer', 'professional_consumption')`,
    ),
    check(
      "appointments_owner_consistency_chk",
      sql`(${table.appointmentKind} = 'customer' AND ${table.customerProfileId} IS NOT NULL AND ${table.consumerProfessionalProfileId} IS NULL) OR (${table.appointmentKind} = 'professional_consumption' AND ${table.consumerProfessionalProfileId} IS NOT NULL AND ${table.customerProfileId} IS NULL)`,
    ),
    check(
      "appointments_consumer_ne_executor_chk",
      sql`${table.consumerProfessionalProfileId} IS NULL OR ${table.consumerProfessionalProfileId} <> ${table.professionalProfileId}`,
    ),
    check(
      "appointments_duration_snapshot_chk",
      sql`${table.durationMinutesSnapshot} >= 5 AND ${table.durationMinutesSnapshot} <= 600`,
    ),
    check(
      "appointments_price_snapshot_chk",
      sql`${table.priceCentsSnapshot} IS NULL OR ${table.priceCentsSnapshot} >= 0`,
    ),
    check(
      "appointments_status_chk",
      sql`${table.status} IN ('scheduled', 'confirmed', 'completed', 'cancelled', 'no_show')`,
    ),
    check(
      "appointments_booking_source_chk",
      sql`${table.bookingSource} IN ('reception', 'professional', 'online')`,
    ),
    check(
      "appointments_legacy_consistency_chk",
      sql`${table.isLegacyImport} = true OR (${table.legacyAppointmentId} IS NULL AND ${table.legacyCommandCode} IS NULL AND ${table.legacyCommandItemId} IS NULL AND ${table.legacyPackageRef} IS NULL)`,
    ),
    check("appointments_version_chk", sql`${table.version} >= 1`),
  ],
);

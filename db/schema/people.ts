import { sql } from "drizzle-orm";
import {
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
import { locations, organizations } from "./tenants";

export const PERSON_STATUSES = ["active", "inactive"] as const;
export type PersonStatus = (typeof PERSON_STATUSES)[number];

export const CONSENT_CHANNELS = ["whatsapp", "sms", "email"] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];

export const CONSENT_PURPOSES = ["transactional", "marketing"] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];

export const CONSENT_STATUSES = ["granted", "revoked"] as const;
export type ConsentStatus = (typeof CONSENT_STATUSES)[number];

export type PersonAddress = {
  cep?: string | null;
  street?: string | null;
  number?: string | null;
  complement?: string | null;
  neighborhood?: string | null;
  city?: string | null;
  state?: string | null;
};

/**
 * Identidade operacional de pessoa escopada por organização.
 * - Não exige conta de login (`userId` opcional e apenas por vínculo explícito).
 * - Nunca compartilha identidade entre organizações distintas.
 * - Serve de base única para clientes (02A), equipe e profissionais (02B).
 */
export const persons = pgTable(
  "persons",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    fullName: text("full_name").notNull(),
    fullNameNormalized: text("full_name_normalized").notNull(),
    phoneRaw: text("phone_raw").notNull(),
    phoneE164: text("phone_e164").notNull(),
    secondaryPhoneRaw: text("secondary_phone_raw"),
    secondaryPhoneE164: text("secondary_phone_e164"),
    email: text("email"),
    cpf: text("cpf"),
    birthDate: date("birth_date", { mode: "string" }),
    photoUrl: text("photo_url"),
    address: jsonb("address").$type<PersonAddress | null>(),
    status: text("status").$type<PersonStatus>().notNull().default("active"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    inactivatedAt: timestamp("inactivated_at", { withTimezone: true }),
  },
  (table) => [
    unique("persons_org_id_uq").on(table.organizationId, table.id),
    uniqueIndex("persons_org_user_uidx")
      .on(table.organizationId, table.userId)
      .where(sql`${table.userId} IS NOT NULL`),
    uniqueIndex("persons_org_cpf_uidx")
      .on(table.organizationId, table.cpf)
      .where(sql`${table.cpf} IS NOT NULL`),
    index("persons_org_status_name_idx").on(
      table.organizationId,
      table.status,
      table.fullNameNormalized,
    ),
    index("persons_org_phone_idx").on(table.organizationId, table.phoneE164),
    index("persons_org_email_idx").on(table.organizationId, table.email),
    check(
      "persons_phone_e164_chk",
      sql`${table.phoneE164} ~ '^\\+[1-9][0-9]{7,14}$'`,
    ),
    check(
      "persons_secondary_phone_e164_chk",
      sql`${table.secondaryPhoneE164} IS NULL OR ${table.secondaryPhoneE164} ~ '^\\+[1-9][0-9]{7,14}$'`,
    ),
    check(
      "persons_email_canonical_chk",
      sql`${table.email} IS NULL OR ${table.email} = lower(btrim(${table.email}))`,
    ),
    check(
      "persons_cpf_digits_chk",
      sql`${table.cpf} IS NULL OR ${table.cpf} ~ '^[0-9]{11}$'`,
    ),
    check("persons_status_chk", sql`${table.status} IN ('active', 'inactive')`),
    check("persons_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Perfil de cliente pertencente à organização (válido em todas as unidades do mesmo salão,
 * 100% isolado entre salões distintos). Não concede permissões operacionais nem exige login.
 */
export const customerProfiles = pgTable(
  "customer_profiles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    personId: uuid("person_id").notNull(),
    originLocationId: uuid("origin_location_id"),
    acquisitionOrigin: text("acquisition_origin"),
    referralNote: text("referral_note"),
    notes: text("notes"),
    status: text("status").$type<PersonStatus>().notNull().default("active"),
    legacyExternalId: text("legacy_external_id"),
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
    unique("customer_profiles_org_id_uq").on(table.organizationId, table.id),
    unique("customer_profiles_org_person_uq").on(
      table.organizationId,
      table.personId,
    ),
    uniqueIndex("customer_profiles_org_legacy_uidx")
      .on(table.organizationId, table.legacyExternalId)
      .where(sql`${table.legacyExternalId} IS NOT NULL`),
    foreignKey({
      name: "customer_profiles_org_person_fk",
      columns: [table.organizationId, table.personId],
      foreignColumns: [persons.organizationId, persons.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "customer_profiles_org_origin_location_fk",
      columns: [table.organizationId, table.originLocationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    index("customer_profiles_org_status_created_idx").on(
      table.organizationId,
      table.status,
      table.createdAt,
    ),
    check(
      "customer_profiles_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
    check("customer_profiles_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Histórico rastreável (append-only) de consentimentos e opt-out de comunicação.
 * Separado do cadastro base do cliente para auditoria de LGPD/origem da coleta.
 */
export const customerCommunicationConsents = pgTable(
  "customer_communication_consents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    customerProfileId: uuid("customer_profile_id").notNull(),
    channel: text("channel").$type<ConsentChannel>().notNull(),
    purpose: text("purpose").$type<ConsentPurpose>().notNull(),
    status: text("status").$type<ConsentStatus>().notNull(),
    collectionSource: text("collection_source").notNull(),
    recordedByUserId: text("recorded_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "customer_consents_org_profile_fk",
      columns: [table.organizationId, table.customerProfileId],
      foreignColumns: [customerProfiles.organizationId, customerProfiles.id],
    }).onDelete("cascade"),
    index("customer_consents_org_profile_recorded_idx").on(
      table.organizationId,
      table.customerProfileId,
      table.recordedAt,
    ),
    check(
      "customer_consents_channel_chk",
      sql`${table.channel} IN ('whatsapp', 'sms', 'email')`,
    ),
    check(
      "customer_consents_purpose_chk",
      sql`${table.purpose} IN ('transactional', 'marketing')`,
    ),
    check(
      "customer_consents_status_chk",
      sql`${table.status} IN ('granted', 'revoked')`,
    ),
  ],
);

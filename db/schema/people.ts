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
import { legacyMigrationBatches } from "./migration";
import { locations, organizations } from "./tenants";

export const PERSON_STATUSES = ["active", "inactive"] as const;
export type PersonStatus = (typeof PERSON_STATUSES)[number];

export const PERSON_CONTACT_STATUSES = ["valid", "pending_phone"] as const;
export type PersonContactStatus = (typeof PERSON_CONTACT_STATUSES)[number];

export const PERSON_PENDING_SCOPES = ["customer", "professional"] as const;
export type PersonPendingScope = (typeof PERSON_PENDING_SCOPES)[number];

export const PERSON_PENDING_STATUSES = ["open", "resolved"] as const;
export type PersonPendingStatus = (typeof PERSON_PENDING_STATUSES)[number];

export const PERSON_PENDING_REASON_CODES = [
  "missing_valid_phone",
  "duplicate_cpf_cleared",
  "invalid_cpf_cleared",
  "invalid_email_cleared",
  "invalid_birth_date_cleared",
  "invalid_secondary_phone_cleared",
  "invalid_address_cleared",
  "shared_contact_separate_identity",
  "duplicate_tuple_distinct_id",
  "legacy_manager_review",
  "other_legacy_review",
] as const;
export type PersonPendingReasonCode =
  (typeof PERSON_PENDING_REASON_CODES)[number];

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
    phoneRaw: text("phone_raw"),
    phoneE164: text("phone_e164"),
    contactStatus: text("contact_status")
      .$type<PersonContactStatus>()
      .notNull()
      .default("valid"),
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
      sql`${table.phoneE164} IS NULL OR ${table.phoneE164} ~ '^\\+[1-9][0-9]{7,14}$'`,
    ),
    check(
      "persons_contact_status_chk",
      sql`${table.contactStatus} IN ('valid', 'pending_phone')`,
    ),
    check(
      "persons_phone_contact_consistency_chk",
      sql`(${table.contactStatus} = 'valid' AND ${table.phoneRaw} IS NOT NULL AND ${table.phoneE164} IS NOT NULL) OR (${table.contactStatus} = 'pending_phone' AND ${table.phoneRaw} IS NULL AND ${table.phoneE164} IS NULL)`,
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

/**
 * Pendências explícitas e auditáveis de correção cadastral por pessoa/escopo/motivo.
 * - Criadas na migração assistida (por flags opt-in ou manifesto local) sem jamais alterar o nome real.
 * - Resolvidas somente após correção validada (ex.: `missing_valid_phone` exige telefone E.164 válido).
 * - Escopadas estritamente por organização e vinculadas ao lote para rollback cirúrgico.
 */
export const personRegistrationPendings = pgTable(
  "person_registration_pendings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    personId: uuid("person_id").notNull(),
    entityScope: text("entity_scope").$type<PersonPendingScope>().notNull(),
    reasonCode: text("reason_code").$type<PersonPendingReasonCode>().notNull(),
    sourceDataset: text("source_dataset"),
    legacyId: text("legacy_id"),
    batchId: uuid("batch_id"),
    description: text("description").notNull(),
    status: text("status")
      .$type<PersonPendingStatus>()
      .notNull()
      .default("open"),
    resolutionNotes: text("resolution_notes"),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    resolvedByUserId: text("resolved_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (table) => [
    unique("person_pendings_org_id_uq").on(table.organizationId, table.id),
    foreignKey({
      name: "person_pendings_org_person_fk",
      columns: [table.organizationId, table.personId],
      foreignColumns: [persons.organizationId, persons.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "person_pendings_org_batch_fk",
      columns: [table.organizationId, table.batchId],
      foreignColumns: [
        legacyMigrationBatches.organizationId,
        legacyMigrationBatches.id,
      ],
    }).onDelete("set null"),
    uniqueIndex("person_pendings_org_open_uq")
      .on(
        table.organizationId,
        table.personId,
        table.entityScope,
        table.reasonCode,
      )
      .where(sql`${table.status} = 'open'`),
    index("person_pendings_org_scope_status_idx").on(
      table.organizationId,
      table.entityScope,
      table.status,
      table.personId,
    ),
    index("person_pendings_org_batch_idx").on(
      table.organizationId,
      table.batchId,
    ),
    check(
      "person_pendings_scope_chk",
      sql`${table.entityScope} IN ('customer', 'professional')`,
    ),
    check(
      "person_pendings_reason_chk",
      sql`${table.reasonCode} IN ('missing_valid_phone', 'duplicate_cpf_cleared', 'invalid_cpf_cleared', 'invalid_email_cleared', 'invalid_birth_date_cleared', 'invalid_secondary_phone_cleared', 'invalid_address_cleared', 'shared_contact_separate_identity', 'duplicate_tuple_distinct_id', 'legacy_manager_review', 'other_legacy_review')`,
    ),
    check(
      "person_pendings_status_chk",
      sql`${table.status} IN ('open', 'resolved')`,
    ),
  ],
);

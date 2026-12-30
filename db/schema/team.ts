import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { persons, type PersonStatus } from "./people";
import { memberships, permissions } from "./rbac";
import { locations, organizations } from "./tenants";

export const PROFESSIONAL_COLOR_TOKENS = [
  "terracotta",
  "sage",
  "amber",
  "plum",
  "slate",
  "espresso",
] as const;

export type ProfessionalColorToken =
  (typeof PROFESSIONAL_COLOR_TOKENS)[number];

export const ACCESS_PROFILE_ASSIGNMENT_STATUSES = [
  "active",
  "revoked",
] as const;
export type AccessProfileAssignmentStatus =
  (typeof ACCESS_PROFILE_ASSIGNMENT_STATUSES)[number];

/**
 * Vínculo operacional de colaborador da organização (reutiliza `persons` sem duplicar identidade).
 * Totalmente separado de conta Better Auth: um colaborador ou profissional pode atuar sem login.
 */
export const staffMembers = pgTable(
  "staff_members",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    personId: uuid("person_id").notNull(),
    jobTitle: text("job_title"),
    notes: text("notes"),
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
    unique("staff_members_org_id_uq").on(table.organizationId, table.id),
    unique("staff_members_org_person_uq").on(
      table.organizationId,
      table.personId,
    ),
    foreignKey({
      name: "staff_members_org_person_fk",
      columns: [table.organizationId, table.personId],
      foreignColumns: [persons.organizationId, persons.id],
    }).onDelete("restrict"),
    index("staff_members_org_status_idx").on(
      table.organizationId,
      table.status,
      table.createdAt,
    ),
    check(
      "staff_members_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
    check("staff_members_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Vínculo explícito do colaborador às unidades onde atua.
 */
export const staffLocationLinks = pgTable(
  "staff_location_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    staffMemberId: uuid("staff_member_id").notNull(),
    locationId: uuid("location_id").notNull(),
    status: text("status").$type<PersonStatus>().notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("staff_location_links_org_staff_loc_uq").on(
      table.organizationId,
      table.staffMemberId,
      table.locationId,
    ),
    foreignKey({
      name: "staff_location_links_org_staff_fk",
      columns: [table.organizationId, table.staffMemberId],
      foreignColumns: [staffMembers.organizationId, staffMembers.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "staff_location_links_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    index("staff_location_links_org_loc_status_idx").on(
      table.organizationId,
      table.locationId,
      table.status,
    ),
    check(
      "staff_location_links_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
  ],
);

/**
 * Perfil de profissional que realiza atendimentos na agenda.
 * Separa claramente quem entra em colunas de agendamento de quem atua apenas na recepção/gestão.
 */
export const professionalProfiles = pgTable(
  "professional_profiles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    personId: uuid("person_id").notNull(),
    staffMemberId: uuid("staff_member_id").notNull(),
    displayName: text("display_name").notNull(),
    specialty: text("specialty"),
    colorToken: text("color_token")
      .$type<ProfessionalColorToken>()
      .notNull()
      .default("terracotta"),
    acceptsBookings: boolean("accepts_bookings").notNull().default(true),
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
    unique("professional_profiles_org_id_uq").on(
      table.organizationId,
      table.id,
    ),
    unique("professional_profiles_org_person_uq").on(
      table.organizationId,
      table.personId,
    ),
    unique("professional_profiles_org_staff_uq").on(
      table.organizationId,
      table.staffMemberId,
    ),
    foreignKey({
      name: "professional_profiles_org_person_fk",
      columns: [table.organizationId, table.personId],
      foreignColumns: [persons.organizationId, persons.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "professional_profiles_org_staff_fk",
      columns: [table.organizationId, table.staffMemberId],
      foreignColumns: [staffMembers.organizationId, staffMembers.id],
    }).onDelete("restrict"),
    index("professional_profiles_org_status_bookings_idx").on(
      table.organizationId,
      table.status,
      table.acceptsBookings,
    ),
    check(
      "professional_profiles_color_chk",
      sql`${table.colorToken} IN ('terracotta', 'sage', 'amber', 'plum', 'slate', 'espresso')`,
    ),
    check(
      "professional_profiles_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
    check("professional_profiles_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Perfis de acesso personalizáveis por salão (tenant), gerenciados exclusivamente
 * pelo proprietário do salão sem alterar os 4 papéis reservados do sistema.
 */
export const tenantAccessProfiles = pgTable(
  "tenant_access_profiles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    scopeLevel: text("scope_level").notNull().default("location"),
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
    deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
  },
  (table) => [
    unique("tenant_access_profiles_org_id_uq").on(
      table.organizationId,
      table.id,
    ),
    unique("tenant_access_profiles_org_slug_uq").on(
      table.organizationId,
      table.slug,
    ),
    index("tenant_access_profiles_org_status_idx").on(
      table.organizationId,
      table.status,
    ),
    check(
      "tenant_access_profiles_scope_chk",
      sql`${table.scopeLevel} = 'location'`,
    ),
    check(
      "tenant_access_profiles_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
    check("tenant_access_profiles_version_chk", sql`${table.version} >= 1`),
  ],
);

export const tenantAccessProfilePermissions = pgTable(
  "tenant_access_profile_permissions",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    profileId: uuid("profile_id").notNull(),
    permissionCode: text("permission_code")
      .notNull()
      .references(() => permissions.code, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({
      name: "tenant_access_profile_permissions_pk",
      columns: [table.profileId, table.permissionCode],
    }),
    foreignKey({
      name: "tenant_profile_perms_org_profile_fk",
      columns: [table.organizationId, table.profileId],
      foreignColumns: [
        tenantAccessProfiles.organizationId,
        tenantAccessProfiles.id,
      ],
    }).onDelete("cascade"),
  ],
);

/**
 * Atribuição de um perfil personalizável da organização a um vínculo de unidade.
 * Mantém histórico de revogação (`revoked_at`, `revoked_by_user_id`).
 */
export const membershipAccessProfiles = pgTable(
  "membership_access_profiles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    membershipId: uuid("membership_id").notNull(),
    profileId: uuid("profile_id").notNull(),
    status: text("status")
      .$type<AccessProfileAssignmentStatus>()
      .notNull()
      .default("active"),
    grantedByUserId: text("granted_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    revokedByUserId: text("revoked_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "membership_profiles_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "membership_profiles_org_membership_fk",
      columns: [table.organizationId, table.membershipId],
      foreignColumns: [memberships.organizationId, memberships.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "membership_profiles_org_profile_fk",
      columns: [table.organizationId, table.profileId],
      foreignColumns: [
        tenantAccessProfiles.organizationId,
        tenantAccessProfiles.id,
      ],
    }).onDelete("restrict"),
    uniqueIndex("membership_profiles_active_uidx")
      .on(table.membershipId, table.profileId)
      .where(sql`${table.status} = 'active'`),
    index("membership_profiles_org_profile_status_idx").on(
      table.organizationId,
      table.profileId,
      table.status,
    ),
    index("membership_profiles_membership_status_idx").on(
      table.membershipId,
      table.status,
    ),
    check(
      "membership_profiles_status_chk",
      sql`${table.status} IN ('active', 'revoked')`,
    ),
  ],
);

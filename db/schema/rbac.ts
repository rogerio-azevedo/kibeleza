import { sql } from "drizzle-orm";
import {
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
import { locations, organizations } from "./tenants";
import { professionalProfiles } from "./team";

export const SCOPE_TYPES = ["organization", "location"] as const;
export type ScopeType = (typeof SCOPE_TYPES)[number];

export const ROLE_SCOPE_LEVELS = ["organization", "location", "both"] as const;
export type RoleScopeLevel = (typeof ROLE_SCOPE_LEVELS)[number];

export const MEMBERSHIP_STATUSES = ["active", "pending", "revoked"] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

export const ASSIGNMENT_STATUSES = ["active", "revoked"] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];

export const INVITATION_STATUSES = [
  "pending",
  "accepted",
  "revoked",
  "expired",
] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];

export const roles = pgTable(
  "roles",
  {
    code: text("code").primaryKey(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    scopeLevel: text("scope_level").$type<RoleScopeLevel>().notNull(),
    hierarchyRank: integer("hierarchy_rank").notNull(),
  },
  (table) => [
    check(
      "roles_scope_level_chk",
      sql`${table.scopeLevel} IN ('organization', 'location', 'both')`,
    ),
  ],
);

export const permissions = pgTable("permissions", {
  code: text("code").primaryKey(),
  description: text("description").notNull(),
});

export const rolePermissions = pgTable(
  "role_permissions",
  {
    roleCode: text("role_code")
      .notNull()
      .references(() => roles.code, { onDelete: "cascade" }),
    permissionCode: text("permission_code")
      .notNull()
      .references(() => permissions.code, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({
      name: "role_permissions_pk",
      columns: [table.roleCode, table.permissionCode],
    }),
  ],
);

export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id"),
    scopeType: text("scope_type").$type<ScopeType>().notNull(),
    status: text("status")
      .$type<MembershipStatus>()
      .notNull()
      .default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    unique("memberships_org_id_uq").on(table.organizationId, table.id),
    foreignKey({
      name: "memberships_org_location_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    uniqueIndex("memberships_org_user_uidx")
      .on(table.organizationId, table.userId)
      .where(sql`${table.locationId} IS NULL`),
    uniqueIndex("memberships_org_loc_user_uidx")
      .on(table.organizationId, table.locationId, table.userId)
      .where(sql`${table.locationId} IS NOT NULL`),
    index("memberships_user_status_idx").on(table.userId, table.status),
    index("memberships_org_loc_status_idx").on(
      table.organizationId,
      table.locationId,
      table.status,
    ),
    check(
      "memberships_scope_location_chk",
      sql`(${table.scopeType} = 'organization' AND ${table.locationId} IS NULL) OR (${table.scopeType} = 'location' AND ${table.locationId} IS NOT NULL)`,
    ),
    check(
      "memberships_status_chk",
      sql`${table.status} IN ('active', 'pending', 'revoked')`,
    ),
  ],
);

export const roleAssignments = pgTable(
  "role_assignments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id"),
    membershipId: uuid("membership_id").notNull(),
    roleCode: text("role_code")
      .notNull()
      .references(() => roles.code, { onDelete: "restrict" }),
    status: text("status")
      .$type<AssignmentStatus>()
      .notNull()
      .default("active"),
    grantedByUserId: text("granted_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "role_assignments_org_membership_fk",
      columns: [table.organizationId, table.membershipId],
      foreignColumns: [memberships.organizationId, memberships.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "role_assignments_org_location_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    uniqueIndex("role_assignments_membership_role_active_uidx")
      .on(table.membershipId, table.roleCode)
      .where(sql`${table.status} = 'active'`),
    index("role_assignments_org_loc_status_idx").on(
      table.organizationId,
      table.locationId,
      table.status,
    ),
    index("role_assignments_membership_status_idx").on(
      table.membershipId,
      table.status,
    ),
    check(
      "role_assignments_status_chk",
      sql`${table.status} IN ('active', 'revoked')`,
    ),
  ],
);

export const invitations = pgTable(
  "invitations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id"),
    /**
     * Unidade inicial opcional associada a um convite de escopo organizacional
     * (ex.: convite de proprietário emitido no provisionamento do salão).
     */
    initialLocationId: uuid("initial_location_id"),
    professionalProfileId: uuid("professional_profile_id"),
    scopeType: text("scope_type").$type<ScopeType>().notNull(),
    email: text("email").notNull(),
    roleCode: text("role_code")
      .notNull()
      .references(() => roles.code, { onDelete: "restrict" }),
    tokenHash: text("token_hash").notNull().unique(),
    status: text("status")
      .$type<InvitationStatus>()
      .notNull()
      .default("pending"),
    invitedByUserId: text("invited_by_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    acceptedByUserId: text("accepted_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    revokedByUserId: text("revoked_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "invitations_org_location_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "invitations_org_initial_location_fk",
      columns: [table.organizationId, table.initialLocationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("set null"),
    foreignKey({
      name: "invitations_org_professional_fk",
      columns: [table.organizationId, table.professionalProfileId],
      foreignColumns: [professionalProfiles.organizationId, professionalProfiles.id],
    }).onDelete("restrict"),
    uniqueIndex("invitations_pending_professional_uidx")
      .on(table.organizationId, table.professionalProfileId)
      .where(sql`${table.professionalProfileId} IS NOT NULL AND ${table.status} = 'pending'`),
    check(
      "invitations_professional_scope_chk",
      sql`${table.professionalProfileId} IS NULL OR (${table.roleCode} = 'profissional' AND ${table.scopeType} = 'location' AND ${table.locationId} IS NOT NULL)`,
    ),
    index("invitations_org_status_idx").on(table.organizationId, table.status),
    index("invitations_org_loc_status_idx").on(
      table.organizationId,
      table.locationId,
      table.status,
    ),
    index("invitations_email_status_idx").on(table.email, table.status),
    check(
      "invitations_email_canonical_chk",
      sql`${table.email} = lower(btrim(${table.email}))`,
    ),
    check(
      "invitations_scope_location_chk",
      sql`(${table.scopeType} = 'organization' AND ${table.locationId} IS NULL) OR (${table.scopeType} = 'location' AND ${table.locationId} IS NOT NULL)`,
    ),
    check(
      "invitations_initial_location_scope_chk",
      sql`${table.scopeType} = 'organization' OR ${table.initialLocationId} IS NULL`,
    ),
    check(
      "invitations_status_chk",
      sql`${table.status} IN ('pending', 'accepted', 'revoked', 'expired')`,
    ),
  ],
);

import "server-only";
import { and, asc, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import {
  locations,
  membershipAccessProfiles,
  memberships,
  organizations,
  roleAssignments,
  rolePermissions,
  tenantAccessProfilePermissions,
  tenantAccessProfiles,
} from "@/db/schema";
import {
  isPermissionCode,
  isRoleCode,
  LOCATION_SCOPE_PERMISSIONS,
  ORGANIZATION_SCOPE_PERMISSIONS,
  type PermissionCode,
  type RoleCode,
} from "@/modules/authorization/permissions";
import { checkPlatformSuperadmin } from "@/modules/platform/authz";

export type AuthorizedLocationContext = {
  organizationId: string;
  organizationSlug: string;
  organizationName: string;
  locationId: string;
  locationSlug: string;
  locationName: string;
  locationTimezone: string;
  membershipId: string;
  roles: RoleCode[];
  permissions: PermissionCode[];
  href: string;
};

export type AuthorizedOrganizationContext = {
  organizationId: string;
  organizationSlug: string;
  organizationName: string;
  membershipId: string;
  roles: RoleCode[];
  permissions: PermissionCode[];
  href: string;
};

export type ContextResolution =
  | { kind: "none" }
  | { kind: "platform_admin"; href: "/admin" }
  | { kind: "single_location"; href: string; context: AuthorizedLocationContext }
  | {
      kind: "single_organization";
      href: string;
      context: AuthorizedOrganizationContext;
    }
  | { kind: "multiple"; href: "/app/contextos" };

export type AuthorizedContextsDTO = {
  isPlatformSuperadmin: boolean;
  platformAdminHref: "/admin" | null;
  locations: AuthorizedLocationContext[];
  organizations: AuthorizedOrganizationContext[];
  resolution: ContextResolution;
};

/**
 * Resolve todos os contextos autorizados de uma conta autenticada no servidor.
 * Implementa a regra 0 / 1 / N contextos sem confiar em parâmetros do navegador.
 */
export async function listAuthorizedContextsForUser(
  userId: string,
): Promise<AuthorizedContextsDTO> {
  const db = getDb();

  const [locationRows, customLocationRows] = await Promise.all([
    db
      .select({
        organizationId: organizations.id,
        organizationSlug: organizations.slug,
        organizationName: organizations.name,
        locationId: locations.id,
        locationSlug: locations.slug,
        locationName: locations.name,
        locationTimezone: locations.timezone,
        membershipId: memberships.id,
        roleCode: roleAssignments.roleCode,
        permissionCode: rolePermissions.permissionCode,
      })
      .from(memberships)
      .innerJoin(
        organizations,
        and(
          eq(organizations.id, memberships.organizationId),
          eq(organizations.status, "active"),
        ),
      )
      .innerJoin(
        locations,
        and(
          eq(locations.id, memberships.locationId),
          eq(locations.organizationId, organizations.id),
          eq(locations.status, "active"),
        ),
      )
      .innerJoin(
        roleAssignments,
        and(
          eq(roleAssignments.membershipId, memberships.id),
          eq(roleAssignments.status, "active"),
        ),
      )
      .leftJoin(
        rolePermissions,
        eq(rolePermissions.roleCode, roleAssignments.roleCode),
      )
      .where(
        and(
          eq(memberships.userId, userId),
          eq(memberships.scopeType, "location"),
          eq(memberships.status, "active"),
        ),
      )
      .orderBy(asc(organizations.name), asc(locations.name)),
    db
      .select({
        organizationId: organizations.id,
        organizationSlug: organizations.slug,
        organizationName: organizations.name,
        locationId: locations.id,
        locationSlug: locations.slug,
        locationName: locations.name,
        locationTimezone: locations.timezone,
        membershipId: memberships.id,
        profileId: tenantAccessProfiles.id,
        permissionCode: tenantAccessProfilePermissions.permissionCode,
      })
      .from(memberships)
      .innerJoin(
        organizations,
        and(
          eq(organizations.id, memberships.organizationId),
          eq(organizations.status, "active"),
        ),
      )
      .innerJoin(
        locations,
        and(
          eq(locations.id, memberships.locationId),
          eq(locations.organizationId, organizations.id),
          eq(locations.status, "active"),
        ),
      )
      .innerJoin(
        membershipAccessProfiles,
        and(
          eq(membershipAccessProfiles.membershipId, memberships.id),
          eq(membershipAccessProfiles.status, "active"),
        ),
      )
      .innerJoin(
        tenantAccessProfiles,
        and(
          eq(tenantAccessProfiles.id, membershipAccessProfiles.profileId),
          eq(
            tenantAccessProfiles.organizationId,
            membershipAccessProfiles.organizationId,
          ),
        ),
      )
      .leftJoin(
        tenantAccessProfilePermissions,
        and(
          eq(
            tenantAccessProfilePermissions.profileId,
            tenantAccessProfiles.id,
          ),
          eq(
            tenantAccessProfilePermissions.organizationId,
            tenantAccessProfiles.organizationId,
          ),
        ),
      )
      .where(
        and(
          eq(memberships.userId, userId),
          eq(memberships.scopeType, "location"),
          eq(memberships.status, "active"),
        ),
      )
      .orderBy(asc(organizations.name), asc(locations.name)),
  ]);

  const locationMap = new Map<
    string,
    {
      base: Omit<AuthorizedLocationContext, "roles" | "permissions">;
      roles: Set<RoleCode>;
      hasCustomProfile: boolean;
      permissions: Set<PermissionCode>;
    }
  >();

  for (const row of locationRows) {
    let entry = locationMap.get(row.membershipId);
    if (!entry) {
      entry = {
        base: {
          organizationId: row.organizationId,
          organizationSlug: row.organizationSlug,
          organizationName: row.organizationName,
          locationId: row.locationId,
          locationSlug: row.locationSlug,
          locationName: row.locationName,
          locationTimezone: row.locationTimezone,
          membershipId: row.membershipId,
          href: `/app/o/${row.organizationSlug}/u/${row.locationSlug}`,
        },
        roles: new Set<RoleCode>(),
        hasCustomProfile: false,
        permissions: new Set<PermissionCode>(),
      };
      locationMap.set(row.membershipId, entry);
    }

    if (isRoleCode(row.roleCode)) {
      entry.roles.add(row.roleCode);
    }
    if (
      row.permissionCode &&
      isPermissionCode(row.permissionCode) &&
      LOCATION_SCOPE_PERMISSIONS.has(row.permissionCode)
    ) {
      entry.permissions.add(row.permissionCode);
    }
  }

  for (const row of customLocationRows) {
    let entry = locationMap.get(row.membershipId);
    if (!entry) {
      entry = {
        base: {
          organizationId: row.organizationId,
          organizationSlug: row.organizationSlug,
          organizationName: row.organizationName,
          locationId: row.locationId,
          locationSlug: row.locationSlug,
          locationName: row.locationName,
          locationTimezone: row.locationTimezone,
          membershipId: row.membershipId,
          href: `/app/o/${row.organizationSlug}/u/${row.locationSlug}`,
        },
        roles: new Set<RoleCode>(),
        hasCustomProfile: false,
        permissions: new Set<PermissionCode>(),
      };
      locationMap.set(row.membershipId, entry);
    }
    entry.hasCustomProfile = true;
    if (
      row.permissionCode &&
      isPermissionCode(row.permissionCode) &&
      LOCATION_SCOPE_PERMISSIONS.has(row.permissionCode)
    ) {
      entry.permissions.add(row.permissionCode);
    }
  }

  const authorizedLocations: AuthorizedLocationContext[] = [];
  for (const entry of locationMap.values()) {
    if (
      (entry.roles.size > 0 || entry.hasCustomProfile) &&
      entry.permissions.has("operations:view")
    ) {
      authorizedLocations.push({
        ...entry.base,
        roles: Array.from(entry.roles),
        permissions: Array.from(entry.permissions),
      });
    }
  }

  const orgRows = await db
    .select({
      organizationId: organizations.id,
      organizationSlug: organizations.slug,
      organizationName: organizations.name,
      membershipId: memberships.id,
      roleCode: roleAssignments.roleCode,
      permissionCode: rolePermissions.permissionCode,
    })
    .from(memberships)
    .innerJoin(
      organizations,
      and(
        eq(organizations.id, memberships.organizationId),
        eq(organizations.status, "active"),
      ),
    )
    .innerJoin(
      roleAssignments,
      and(
        eq(roleAssignments.membershipId, memberships.id),
        eq(roleAssignments.status, "active"),
      ),
    )
    .leftJoin(
      rolePermissions,
      eq(rolePermissions.roleCode, roleAssignments.roleCode),
    )
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.scopeType, "organization"),
        isNull(memberships.locationId),
        eq(memberships.status, "active"),
      ),
    )
    .orderBy(asc(organizations.name));

  const orgMap = new Map<
    string,
    {
      base: Omit<AuthorizedOrganizationContext, "roles" | "permissions">;
      roles: Set<RoleCode>;
      permissions: Set<PermissionCode>;
    }
  >();

  for (const row of orgRows) {
    let entry = orgMap.get(row.membershipId);
    if (!entry) {
      entry = {
        base: {
          organizationId: row.organizationId,
          organizationSlug: row.organizationSlug,
          organizationName: row.organizationName,
          membershipId: row.membershipId,
          href: `/app/o/${row.organizationSlug}`,
        },
        roles: new Set<RoleCode>(),
        permissions: new Set<PermissionCode>(),
      };
      orgMap.set(row.membershipId, entry);
    }

    if (isRoleCode(row.roleCode)) {
      entry.roles.add(row.roleCode);
    }
    if (
      row.permissionCode &&
      isPermissionCode(row.permissionCode) &&
      ORGANIZATION_SCOPE_PERMISSIONS.has(row.permissionCode)
    ) {
      entry.permissions.add(row.permissionCode);
    }
  }

  const authorizedOrganizations: AuthorizedOrganizationContext[] = [];
  for (const entry of orgMap.values()) {
    if (entry.roles.size > 0 && entry.permissions.has("org:view")) {
      authorizedOrganizations.push({
        ...entry.base,
        roles: Array.from(entry.roles),
        permissions: Array.from(entry.permissions),
      });
    }
  }

  const platformAdmin = await checkPlatformSuperadmin({
    userId,
    auditDenied: false,
  });
  const isPlatformSuperadmin = platformAdmin !== null;
  const hasAnyTenantContext =
    authorizedLocations.length > 0 || authorizedOrganizations.length > 0;

  let resolution: ContextResolution;

  if (isPlatformSuperadmin && !hasAnyTenantContext) {
    resolution = { kind: "platform_admin", href: "/admin" };
  } else if (isPlatformSuperadmin && hasAnyTenantContext) {
    resolution = { kind: "multiple", href: "/app/contextos" };
  } else if (!hasAnyTenantContext) {
    resolution = { kind: "none" };
  } else if (authorizedLocations.length === 1) {
    const singleLocation = authorizedLocations[0]!;
    const hasDifferentOrgContext = authorizedOrganizations.some(
      (org) => org.organizationId !== singleLocation.organizationId,
    );
    if (hasDifferentOrgContext) {
      resolution = { kind: "multiple", href: "/app/contextos" };
    } else {
      resolution = {
        kind: "single_location",
        href: singleLocation.href,
        context: singleLocation,
      };
    }
  } else if (
    authorizedLocations.length === 0 &&
    authorizedOrganizations.length === 1
  ) {
    const singleOrg = authorizedOrganizations[0]!;
    resolution = {
      kind: "single_organization",
      href: singleOrg.href,
      context: singleOrg,
    };
  } else {
    resolution = { kind: "multiple", href: "/app/contextos" };
  }

  return {
    isPlatformSuperadmin,
    platformAdminHref: isPlatformSuperadmin ? "/admin" : null,
    locations: authorizedLocations,
    organizations: authorizedOrganizations,
    resolution,
  };
}

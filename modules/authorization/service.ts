import "server-only";
import { and, eq, isNull } from "drizzle-orm";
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
import { DomainError } from "@/lib/errors";
import { recordAuditEvent } from "@/modules/audit/service";
import {
  isPermissionCode,
  isRoleCode,
  LOCATION_SCOPE_PERMISSIONS,
  ORGANIZATION_SCOPE_PERMISSIONS,
  type PermissionCode,
  type RoleCode,
} from "./permissions";

export type AuthorizedOrganizationScope = {
  organizationId: string;
  organizationSlug: string;
  organizationName: string;
  membershipId: string;
  roles: RoleCode[];
  permissions: PermissionCode[];
};

export type AuthorizedCustomProfile = {
  id: string;
  name: string;
  profileStatus: "active" | "inactive";
};

export type AuthorizedLocationScope = {
  organizationId: string;
  organizationSlug: string;
  organizationName: string;
  locationId: string;
  locationSlug: string;
  locationName: string;
  locationTimezone: string;
  membershipId: string;
  roles: RoleCode[];
  customProfiles: AuthorizedCustomProfile[];
  permissions: PermissionCode[];
  canViewOrganization: boolean;
};

async function loadPermissionsForMembership(
  membershipId: string,
  allowedScopeSet: ReadonlySet<PermissionCode>,
  includeCustomProfiles: boolean,
): Promise<{
  roles: RoleCode[];
  customProfiles: AuthorizedCustomProfile[];
  permissions: PermissionCode[];
}> {
  const db = getDb();

  const [roleRows, customRows] = await Promise.all([
    db
      .select({
        roleCode: roleAssignments.roleCode,
        permissionCode: rolePermissions.permissionCode,
      })
      .from(roleAssignments)
      .leftJoin(
        rolePermissions,
        eq(rolePermissions.roleCode, roleAssignments.roleCode),
      )
      .where(
        and(
          eq(roleAssignments.membershipId, membershipId),
          eq(roleAssignments.status, "active"),
        ),
      ),
    includeCustomProfiles
      ? db
          .select({
            profileId: tenantAccessProfiles.id,
            profileName: tenantAccessProfiles.name,
            profileStatus: tenantAccessProfiles.status,
            permissionCode: tenantAccessProfilePermissions.permissionCode,
          })
          .from(membershipAccessProfiles)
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
              eq(membershipAccessProfiles.membershipId, membershipId),
              eq(membershipAccessProfiles.status, "active"),
            ),
          )
      : Promise.resolve([]),
  ]);

  const roleSet = new Set<RoleCode>();
  const permSet = new Set<PermissionCode>();
  const customMap = new Map<string, AuthorizedCustomProfile>();

  for (const row of roleRows) {
    if (isRoleCode(row.roleCode)) {
      roleSet.add(row.roleCode);
    }
    if (
      row.permissionCode &&
      isPermissionCode(row.permissionCode) &&
      allowedScopeSet.has(row.permissionCode)
    ) {
      permSet.add(row.permissionCode);
    }
  }

  for (const row of customRows) {
    if (!customMap.has(row.profileId)) {
      customMap.set(row.profileId, {
        id: row.profileId,
        name: row.profileName,
        profileStatus: row.profileStatus,
      });
    }
    if (
      row.permissionCode &&
      isPermissionCode(row.permissionCode) &&
      allowedScopeSet.has(row.permissionCode)
    ) {
      permSet.add(row.permissionCode);
    }
  }

  return {
    roles: Array.from(roleSet),
    customProfiles: Array.from(customMap.values()),
    permissions: Array.from(permSet),
  };
}

/**
 * Avalia autorização contextual no escopo da organização (deny-by-default).
 * Só concede acesso se houver organização ativa, vínculo organizacional ativo,
 * papel ativo e (quando exigida) permissão efetiva no escopo organizacional.
 */
export async function checkOrganizationAccess(params: {
  userId: string;
  organizationSlug: string;
  requiredPermission?: PermissionCode;
  auditDenied?: boolean;
}): Promise<AuthorizedOrganizationScope | null> {
  const db = getDb();

  const [row] = await db
    .select({
      organizationId: organizations.id,
      organizationSlug: organizations.slug,
      organizationName: organizations.name,
      membershipId: memberships.id,
    })
    .from(organizations)
    .innerJoin(
      memberships,
      and(
        eq(memberships.organizationId, organizations.id),
        eq(memberships.userId, params.userId),
        eq(memberships.scopeType, "organization"),
        isNull(memberships.locationId),
        eq(memberships.status, "active"),
      ),
    )
    .where(
      and(
        eq(organizations.slug, params.organizationSlug),
        eq(organizations.status, "active"),
      ),
    )
    .limit(1);

  if (!row) {
    if (params.auditDenied !== false) {
      await recordAuditEvent({
        actorUserId: params.userId,
        action: "authz.denied",
        targetType: "organization",
        targetId: params.organizationSlug,
        outcome: "denied",
        metadata: {
          reason: "missing_org_membership_or_inactive",
          requiredPermission: params.requiredPermission ?? null,
        },
      });
    }
    return null;
  }

  const { roles, permissions } = await loadPermissionsForMembership(
    row.membershipId,
    ORGANIZATION_SCOPE_PERMISSIONS,
    false,
  );

  if (
    roles.length === 0 ||
    (params.requiredPermission &&
      !permissions.includes(params.requiredPermission))
  ) {
    if (params.auditDenied !== false) {
      await recordAuditEvent({
        organizationId: row.organizationId,
        actorUserId: params.userId,
        action: "authz.denied",
        targetType: "organization",
        targetId: row.organizationId,
        outcome: "denied",
        metadata: {
          reason: "missing_org_permission",
          requiredPermission: params.requiredPermission ?? null,
        },
      });
    }
    return null;
  }

  return {
    organizationId: row.organizationId,
    organizationSlug: row.organizationSlug,
    organizationName: row.organizationName,
    membershipId: row.membershipId,
    roles,
    permissions,
  };
}

export async function requireOrganizationAccess(params: {
  userId: string;
  organizationSlug: string;
  requiredPermission: PermissionCode;
}): Promise<AuthorizedOrganizationScope> {
  const scope = await checkOrganizationAccess({
    ...params,
    auditDenied: true,
  });

  if (!scope) {
    throw new DomainError(
      "FORBIDDEN",
      "Você não tem permissão para acessar esta organização.",
    );
  }

  return scope;
}

/**
 * Avalia autorização contextual no escopo da unidade por slugs (deny-by-default).
 * Organização e unidade são verificadas em conjunto; vínculo organizacional por si só
 * não concede acesso implícito à unidade sem concessão explícita de vínculo na unidade.
 */
export async function checkLocationAccess(params: {
  userId: string;
  organizationSlug: string;
  locationSlug: string;
  requiredPermission?: PermissionCode;
  auditDenied?: boolean;
}): Promise<AuthorizedLocationScope | null> {
  const db = getDb();

  const [row] = await db
    .select({
      organizationId: organizations.id,
      organizationSlug: organizations.slug,
      organizationName: organizations.name,
      locationId: locations.id,
      locationSlug: locations.slug,
      locationName: locations.name,
      locationTimezone: locations.timezone,
      membershipId: memberships.id,
    })
    .from(organizations)
    .innerJoin(
      locations,
      and(
        eq(locations.organizationId, organizations.id),
        eq(locations.slug, params.locationSlug),
        eq(locations.status, "active"),
      ),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.organizationId, organizations.id),
        eq(memberships.locationId, locations.id),
        eq(memberships.userId, params.userId),
        eq(memberships.scopeType, "location"),
        eq(memberships.status, "active"),
      ),
    )
    .where(
      and(
        eq(organizations.slug, params.organizationSlug),
        eq(organizations.status, "active"),
      ),
    )
    .limit(1);

  if (!row) {
    if (params.auditDenied !== false) {
      await recordAuditEvent({
        actorUserId: params.userId,
        action: "authz.denied",
        targetType: "location",
        targetId: `${params.organizationSlug}/${params.locationSlug}`,
        outcome: "denied",
        metadata: {
          reason: "missing_location_membership_or_inactive",
          requiredPermission: params.requiredPermission ?? null,
        },
      });
    }
    return null;
  }

  const { roles, customProfiles, permissions } =
    await loadPermissionsForMembership(
      row.membershipId,
      LOCATION_SCOPE_PERMISSIONS,
      true,
    );

  if (
    (roles.length === 0 && customProfiles.length === 0) ||
    (params.requiredPermission &&
      !permissions.includes(params.requiredPermission))
  ) {
    if (params.auditDenied !== false) {
      await recordAuditEvent({
        organizationId: row.organizationId,
        locationId: row.locationId,
        actorUserId: params.userId,
        action: "authz.denied",
        targetType: "location",
        targetId: row.locationId,
        outcome: "denied",
        metadata: {
          reason: "missing_location_permission",
          requiredPermission: params.requiredPermission ?? null,
        },
      });
    }
    return null;
  }

  const orgScope = await checkOrganizationAccess({
    userId: params.userId,
    organizationSlug: row.organizationSlug,
    requiredPermission: "org:view",
    auditDenied: false,
  });

  return {
    organizationId: row.organizationId,
    organizationSlug: row.organizationSlug,
    organizationName: row.organizationName,
    locationId: row.locationId,
    locationSlug: row.locationSlug,
    locationName: row.locationName,
    locationTimezone: row.locationTimezone,
    membershipId: row.membershipId,
    roles,
    customProfiles,
    permissions,
    canViewOrganization: orgScope !== null,
  };
}

export async function requireLocationAccess(params: {
  userId: string;
  organizationSlug: string;
  locationSlug: string;
  requiredPermission: PermissionCode;
}): Promise<AuthorizedLocationScope> {
  const scope = await checkLocationAccess({
    ...params,
    auditDenied: true,
  });

  if (!scope) {
    throw new DomainError(
      "FORBIDDEN",
      "Você não tem permissão para acessar esta unidade.",
    );
  }

  return scope;
}

/**
 * Verificação direta por ID de organização e unidade (proteção contra acesso direto por ID).
 */
export async function requireLocationAccessById(params: {
  userId: string;
  organizationId: string;
  locationId: string;
  requiredPermission: PermissionCode;
}): Promise<AuthorizedLocationScope> {
  const db = getDb();

  const [target] = await db
    .select({
      organizationSlug: organizations.slug,
      locationSlug: locations.slug,
    })
    .from(locations)
    .innerJoin(organizations, eq(organizations.id, locations.organizationId))
    .where(
      and(
        eq(locations.id, params.locationId),
        eq(locations.organizationId, params.organizationId),
      ),
    )
    .limit(1);

  if (!target) {
    await recordAuditEvent({
      organizationId: params.organizationId,
      locationId: params.locationId,
      actorUserId: params.userId,
      action: "authz.denied",
      targetType: "location_by_id",
      targetId: params.locationId,
      outcome: "denied",
      metadata: {
        reason: "unknown_or_mismatched_tenant",
        requiredPermission: params.requiredPermission,
      },
    });
    throw new DomainError(
      "FORBIDDEN",
      "Você não tem permissão para acessar esta unidade.",
    );
  }

  return requireLocationAccess({
    userId: params.userId,
    organizationSlug: target.organizationSlug,
    locationSlug: target.locationSlug,
    requiredPermission: params.requiredPermission,
  });
}

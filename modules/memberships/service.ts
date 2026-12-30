import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  locations,
  membershipAccessProfiles,
  memberships,
  roleAssignments,
  session as sessionTable,
  tenantAccessProfiles,
  user as userTable,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import {
  queryRecentAuditEvents,
  recordAuditEvent,
  type AuditEventDTO,
} from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import {
  canRevokeTargetRoles,
  isRoleCode,
  ROLE_LABELS,
  type RoleCode,
} from "@/modules/authorization/permissions";
import {
  requireLocationAccess,
  requireOrganizationAccess,
} from "@/modules/authorization/service";
import { revokeMembershipInputSchema } from "./schemas";

export type LocationMembershipCustomProfileDTO = {
  assignmentId: string;
  profileId: string;
  profileName: string;
  profileStatus: "active" | "inactive";
};

export type LocationMembershipDTO = {
  membershipId: string;
  userId: string;
  userName: string;
  userEmail: string;
  accountStatus: "active" | "suspended" | "revoked";
  membershipStatus: "active" | "pending" | "revoked";
  roles: Array<{ code: RoleCode; name: string }>;
  customProfiles: LocationMembershipCustomProfileDTO[];
  canRevoke: boolean;
  createdAt: string;
  revokedAt: string | null;
};

export type OrganizationLocationSummaryDTO = {
  id: string;
  slug: string;
  name: string;
  timezone: string;
  status: "active" | "inactive";
  activeMembersCount: number;
  userHasAccess: boolean;
  href: string;
};

export type OrganizationOverviewDTO = {
  organizationId: string;
  organizationSlug: string;
  organizationName: string;
  actorRoles: RoleCode[];
  actorPermissions: string[];
  locations: OrganizationLocationSummaryDTO[];
  recentAuditEvents: AuditEventDTO[];
};

export async function listLocationMemberships(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
}): Promise<LocationMembershipDTO[]> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "memberships:view",
  });

  const db = getDb();
  const [rows, customProfileRows] = await Promise.all([
    db
      .select({
        membershipId: memberships.id,
        membershipStatus: memberships.status,
        createdAt: memberships.createdAt,
        revokedAt: memberships.revokedAt,
        userId: userTable.id,
        userName: userTable.name,
        userEmail: userTable.email,
        accountStatus: userTable.accountStatus,
        roleCode: roleAssignments.roleCode,
        assignmentStatus: roleAssignments.status,
      })
      .from(memberships)
      .innerJoin(userTable, eq(userTable.id, memberships.userId))
      .leftJoin(
        roleAssignments,
        eq(roleAssignments.membershipId, memberships.id),
      )
      .where(
        and(
          eq(memberships.organizationId, scope.organizationId),
          eq(memberships.locationId, scope.locationId),
          eq(memberships.scopeType, "location"),
        ),
      )
      .orderBy(asc(userTable.name)),
    db
      .select({
        assignmentId: membershipAccessProfiles.id,
        membershipId: membershipAccessProfiles.membershipId,
        profileId: tenantAccessProfiles.id,
        profileName: tenantAccessProfiles.name,
        profileStatus: tenantAccessProfiles.status,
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
      .where(
        and(
          eq(membershipAccessProfiles.organizationId, scope.organizationId),
          eq(membershipAccessProfiles.locationId, scope.locationId),
          eq(membershipAccessProfiles.status, "active"),
        ),
      ),
  ]);

  const customByMembership = new Map<
    string,
    LocationMembershipCustomProfileDTO[]
  >();
  for (const cp of customProfileRows) {
    const list = customByMembership.get(cp.membershipId) ?? [];
    list.push({
      assignmentId: cp.assignmentId,
      profileId: cp.profileId,
      profileName: cp.profileName,
      profileStatus: cp.profileStatus,
    });
    customByMembership.set(cp.membershipId, list);
  }

  const grouped = new Map<
    string,
    {
      membershipId: string;
      userId: string;
      userName: string;
      userEmail: string;
      accountStatus: "active" | "suspended" | "revoked";
      membershipStatus: "active" | "pending" | "revoked";
      roles: Set<RoleCode>;
      createdAt: Date;
      revokedAt: Date | null;
    }
  >();

  for (const row of rows) {
    let entry = grouped.get(row.membershipId);
    if (!entry) {
      entry = {
        membershipId: row.membershipId,
        userId: row.userId,
        userName: row.userName,
        userEmail: row.userEmail,
        accountStatus: row.accountStatus,
        membershipStatus: row.membershipStatus,
        roles: new Set<RoleCode>(),
        createdAt: row.createdAt,
        revokedAt: row.revokedAt,
      };
      grouped.set(row.membershipId, entry);
    }

    if (
      row.roleCode &&
      isRoleCode(row.roleCode) &&
      (row.assignmentStatus === "active" || row.membershipStatus === "revoked")
    ) {
      entry.roles.add(row.roleCode);
    }
  }

  return Array.from(grouped.values()).map((item) => {
    const roleCodes = Array.from(item.roles);
    const canRevoke =
      item.membershipStatus === "active" &&
      item.userId !== params.actor.userId &&
      canRevokeTargetRoles({
        actorRoles: scope.roles,
        actorPermissions: scope.permissions,
        targetRoles: roleCodes,
      });

    return {
      membershipId: item.membershipId,
      userId: item.userId,
      userName: item.userName,
      userEmail: item.userEmail,
      accountStatus: item.accountStatus,
      membershipStatus: item.membershipStatus,
      roles: roleCodes.map((code) => ({ code, name: ROLE_LABELS[code] })),
      customProfiles: customByMembership.get(item.membershipId) ?? [],
      canRevoke,
      createdAt: item.createdAt.toISOString(),
      revokedAt: item.revokedAt?.toISOString() ?? null,
    };
  });
}

export async function revokeLocationMembership(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  membershipId: string;
  input?: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ revoked: true; sessionsRevoked: number }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "memberships:manage",
  });

  const parsed = revokeMembershipInputSchema.safeParse(params.input ?? {});
  if (!parsed.success) {
    throw new DomainError("VALIDATION_ERROR", "Parâmetros de revogação inválidos.");
  }

  const db = getDb();

  return db.transaction(async (tx) => {
    const [target] = await tx
      .select()
      .from(memberships)
      .where(
        and(
          eq(memberships.id, params.membershipId),
          eq(memberships.organizationId, scope.organizationId),
          eq(memberships.locationId, scope.locationId),
          eq(memberships.scopeType, "location"),
        ),
      )
      .for("update");

    if (!target) {
      await recordAuditEvent(
        {
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          actorUserId: params.actor.userId,
          action: "authz.denied",
          targetType: "membership",
          targetId: params.membershipId,
          outcome: "denied",
          metadata: { reason: "membership_outside_scope_or_missing" },
          ipAddress: params.ipAddress,
          userAgent: params.userAgent,
        },
        tx,
      );
      throw new DomainError(
        "NOT_FOUND",
        "Vínculo não encontrado nesta unidade.",
      );
    }

    if (target.userId === params.actor.userId) {
      throw new DomainError(
        "FORBIDDEN",
        "Não é permitido revogar o próprio vínculo operacional por esta ação.",
      );
    }

    if (target.status === "revoked") {
      throw new DomainError("CONFLICT", "Este vínculo já está revogado.");
    }

    const activeAssignments = await tx
      .select({ roleCode: roleAssignments.roleCode })
      .from(roleAssignments)
      .where(
        and(
          eq(roleAssignments.membershipId, target.id),
          eq(roleAssignments.status, "active"),
        ),
      );

    const targetRoles = activeAssignments
      .map((a) => a.roleCode)
      .filter(isRoleCode);

    if (
      !canRevokeTargetRoles({
        actorRoles: scope.roles,
        actorPermissions: scope.permissions,
        targetRoles,
      })
    ) {
      await recordAuditEvent(
        {
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          actorUserId: params.actor.userId,
          action: "authz.denied",
          targetType: "membership",
          targetId: target.id,
          outcome: "denied",
          metadata: { reason: "insufficient_rank_to_revoke" },
          ipAddress: params.ipAddress,
          userAgent: params.userAgent,
        },
        tx,
      );
      throw new DomainError(
        "FORBIDDEN",
        "Você não tem permissão para revogar este vínculo.",
      );
    }

    if (targetRoles.includes("proprietario")) {
      const activeOwners = await tx
        .select({ membershipId: memberships.id })
        .from(memberships)
        .innerJoin(
          roleAssignments,
          and(
            eq(roleAssignments.membershipId, memberships.id),
            eq(roleAssignments.roleCode, "proprietario"),
            eq(roleAssignments.status, "active"),
          ),
        )
        .where(
          and(
            eq(memberships.organizationId, scope.organizationId),
            eq(memberships.locationId, scope.locationId),
            eq(memberships.status, "active"),
          ),
        );
      if (activeOwners.length <= 1) {
        throw new DomainError(
          "CONFLICT",
          "Não é possível revogar o último proprietário ativo desta unidade.",
        );
      }
    }

    const now = new Date();
    await tx
      .update(memberships)
      .set({
        status: "revoked",
        revokedAt: now,
        updatedAt: now,
      })
      .where(eq(memberships.id, target.id));

    await tx
      .update(roleAssignments)
      .set({
        status: "revoked",
        revokedAt: now,
      })
      .where(
        and(
          eq(roleAssignments.membershipId, target.id),
          eq(roleAssignments.status, "active"),
        ),
      );

    await tx
      .update(membershipAccessProfiles)
      .set({
        status: "revoked",
        revokedAt: now,
        revokedByUserId: params.actor.userId,
      })
      .where(
        and(
          eq(membershipAccessProfiles.membershipId, target.id),
          eq(membershipAccessProfiles.status, "active"),
        ),
      );

    let sessionsRevoked = 0;
    if (parsed.data.revokeSessions) {
      const deleted = await tx
        .delete(sessionTable)
        .where(eq(sessionTable.userId, target.userId))
        .returning({ id: sessionTable.id });
      sessionsRevoked = deleted.length;
    }

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "membership.revoked",
        targetType: "membership",
        targetId: target.id,
        outcome: "succeeded",
        metadata: {
          revokedSessionsCount: sessionsRevoked,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    return { revoked: true, sessionsRevoked };
  });
}

export async function getOrganizationOverview(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
}): Promise<OrganizationOverviewDTO> {
  const scope = await requireOrganizationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    requiredPermission: "org:view",
  });

  const db = getDb();

  const orgLocations = await db
    .select()
    .from(locations)
    .where(eq(locations.organizationId, scope.organizationId))
    .orderBy(asc(locations.name));

  const activeLocationMemberships = await db
    .select({
      locationId: memberships.locationId,
      userId: memberships.userId,
    })
    .from(memberships)
    .where(
      and(
        eq(memberships.organizationId, scope.organizationId),
        eq(memberships.scopeType, "location"),
        eq(memberships.status, "active"),
      ),
    );

  const countByLocation = new Map<string, number>();
  const actorLocations = new Set<string>();

  for (const m of activeLocationMemberships) {
    if (!m.locationId) continue;
    countByLocation.set(
      m.locationId,
      (countByLocation.get(m.locationId) ?? 0) + 1,
    );
    if (m.userId === params.actor.userId) {
      actorLocations.add(m.locationId);
    }
  }

  const recentAuditEvents = scope.permissions.includes("audit:view")
    ? await queryRecentAuditEvents({
        organizationId: scope.organizationId,
        limit: 15,
      })
    : [];

  return {
    organizationId: scope.organizationId,
    organizationSlug: scope.organizationSlug,
    organizationName: scope.organizationName,
    actorRoles: scope.roles,
    actorPermissions: scope.permissions,
    locations: orgLocations.map((loc) => ({
      id: loc.id,
      slug: loc.slug,
      name: loc.name,
      timezone: loc.timezone,
      status: loc.status,
      activeMembersCount: countByLocation.get(loc.id) ?? 0,
      userHasAccess: actorLocations.has(loc.id),
      href: `/app/o/${scope.organizationSlug}/u/${loc.slug}`,
    })),
    recentAuditEvents,
  };
}

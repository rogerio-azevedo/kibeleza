import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import {
  locations,
  membershipAccessProfiles,
  memberships,
  roleAssignments,
  tenantAccessProfilePermissions,
  tenantAccessProfiles,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAuditEvent } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import {
  isPermissionCode,
  ROLE_CODES,
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  ROLE_PERMISSIONS,
  type PermissionCode,
} from "@/modules/authorization/permissions";
import { requireOrganizationAccess } from "@/modules/authorization/service";
import {
  accessProfileIdParamSchema,
  assignAccessProfileInputSchema,
  createAccessProfileInputSchema,
  revokeAccessProfileAssignmentInputSchema,
  setAccessProfileStatusInputSchema,
  toProfileSlug,
  updateAccessProfileInputSchema,
  type OrganizationAccessProfilesDTO,
  type TenantAccessProfileDTO,
} from "./schemas";

type DbOrTx = Pick<Database, "select" | "insert" | "update" | "delete">;

async function requireTenantOwner(params: {
  userId: string;
  organizationSlug: string;
}) {
  const scope = await requireOrganizationAccess({
    userId: params.userId,
    organizationSlug: params.organizationSlug,
    requiredPermission: "org:manage",
  });

  if (!scope.roles.includes("proprietario")) {
    await recordAuditEvent({
      organizationId: scope.organizationId,
      actorUserId: params.userId,
      action: "authz.denied",
      targetType: "access_profile",
      outcome: "denied",
      metadata: { reason: "owner_role_required" },
    });
    throw new DomainError(
      "FORBIDDEN",
      "Apenas o proprietário do salão pode gerenciar perfis de acesso.",
    );
  }

  return scope;
}

async function loadProfilesForOrg(
  db: DbOrTx,
  organizationId: string,
): Promise<TenantAccessProfileDTO[]> {
  const profiles = await db
    .select()
    .from(tenantAccessProfiles)
    .where(eq(tenantAccessProfiles.organizationId, organizationId))
    .orderBy(asc(tenantAccessProfiles.name));

  if (profiles.length === 0) return [];

  const profileIds = profiles.map((p) => p.id);
  const [permRows, countRows] = await Promise.all([
    db
      .select({
        profileId: tenantAccessProfilePermissions.profileId,
        permissionCode: tenantAccessProfilePermissions.permissionCode,
      })
      .from(tenantAccessProfilePermissions)
      .where(
        and(
          eq(tenantAccessProfilePermissions.organizationId, organizationId),
          inArray(tenantAccessProfilePermissions.profileId, profileIds),
        ),
      ),
    db
      .select({
        profileId: membershipAccessProfiles.profileId,
        count: sql<number>`count(*)::int`,
      })
      .from(membershipAccessProfiles)
      .where(
        and(
          eq(membershipAccessProfiles.organizationId, organizationId),
          eq(membershipAccessProfiles.status, "active"),
          inArray(membershipAccessProfiles.profileId, profileIds),
        ),
      )
      .groupBy(membershipAccessProfiles.profileId),
  ]);

  const permsByProfile = new Map<string, PermissionCode[]>();
  for (const row of permRows) {
    if (!isPermissionCode(row.permissionCode)) continue;
    const list = permsByProfile.get(row.profileId) ?? [];
    list.push(row.permissionCode);
    permsByProfile.set(row.profileId, list);
  }

  const countByProfile = new Map(countRows.map((c) => [c.profileId, c.count]));

  return profiles.map((p) => ({
    id: p.id,
    slug: p.slug,
    name: p.name,
    description: p.description,
    status: p.status,
    version: p.version,
    permissions: permsByProfile.get(p.id) ?? [],
    activeAssignmentsCount: countByProfile.get(p.id) ?? 0,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    deactivatedAt: p.deactivatedAt ? p.deactivatedAt.toISOString() : null,
  }));
}

export async function listOrganizationAccessProfiles(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
}): Promise<OrganizationAccessProfilesDTO> {
  const scope = await requireTenantOwner({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
  });

  const customProfiles = await loadProfilesForOrg(
    getDb(),
    scope.organizationId,
  );

  return {
    organizationId: scope.organizationId,
    organizationSlug: scope.organizationSlug,
    organizationName: scope.organizationName,
    reservedRoles: ROLE_CODES.map((code) => ({
      code,
      name: ROLE_LABELS[code],
      description: ROLE_DESCRIPTIONS[code],
      permissions: [...ROLE_PERMISSIONS[code]],
    })),
    customProfiles,
  };
}

export async function listActiveCustomProfilesForOwner(params: {
  organizationId: string;
}): Promise<TenantAccessProfileDTO[]> {
  const all = await loadProfilesForOrg(getDb(), params.organizationId);
  return all.filter((p) => p.status === "active");
}

export async function createAccessProfile(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<TenantAccessProfileDTO> {
  const scope = await requireTenantOwner({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
  });

  const parsed = createAccessProfileInputSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do perfil de acesso inválidos.",
    );
  }

  const data = parsed.data;
  const slug = toProfileSlug(data.name);
  const db = getDb();

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: tenantAccessProfiles.id })
      .from(tenantAccessProfiles)
      .where(
        and(
          eq(tenantAccessProfiles.organizationId, scope.organizationId),
          eq(tenantAccessProfiles.slug, slug),
        ),
      )
      .limit(1);

    if (existing) {
      throw new DomainError(
        "CONFLICT",
        "Já existe um perfil de acesso com este nome neste salão.",
      );
    }

    const [created] = await tx
      .insert(tenantAccessProfiles)
      .values({
        organizationId: scope.organizationId,
        slug,
        name: data.name,
        description: data.description,
        scopeLevel: "location",
        status: "active",
        version: 1,
        createdByUserId: params.actor.userId,
        updatedByUserId: params.actor.userId,
      })
      .returning();

    await tx.insert(tenantAccessProfilePermissions).values(
      data.permissions.map((permissionCode) => ({
        organizationId: scope.organizationId,
        profileId: created!.id,
        permissionCode,
      })),
    );

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        actorUserId: params.actor.userId,
        action: "access_profile.created",
        targetType: "access_profile",
        targetId: created!.id,
        outcome: "succeeded",
        metadata: {
          slug: created!.slug,
          permissionsCount: data.permissions.length,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    return {
      id: created!.id,
      slug: created!.slug,
      name: created!.name,
      description: created!.description,
      status: created!.status,
      version: created!.version,
      permissions: data.permissions,
      activeAssignmentsCount: 0,
      createdAt: created!.createdAt.toISOString(),
      updatedAt: created!.updatedAt.toISOString(),
      deactivatedAt: null,
    };
  });
}

export async function updateAccessProfile(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  profileId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<TenantAccessProfileDTO> {
  const scope = await requireTenantOwner({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
  });

  const validId = accessProfileIdParamSchema.safeParse(params.profileId);
  if (!validId.success) {
    throw new DomainError("NOT_FOUND", "Perfil de acesso não encontrado.");
  }

  const parsed = updateAccessProfileInputSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do perfil inválidos.",
    );
  }

  const data = parsed.data;
  const slug = toProfileSlug(data.name);
  const db = getDb();

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(tenantAccessProfiles)
      .where(
        and(
          eq(tenantAccessProfiles.organizationId, scope.organizationId),
          eq(tenantAccessProfiles.id, validId.data),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new DomainError("NOT_FOUND", "Perfil de acesso não encontrado.");
    }

    const [slugConflict] = await tx
      .select({ id: tenantAccessProfiles.id })
      .from(tenantAccessProfiles)
      .where(
        and(
          eq(tenantAccessProfiles.organizationId, scope.organizationId),
          eq(tenantAccessProfiles.slug, slug),
          sql`${tenantAccessProfiles.id} <> ${existing.id}`,
        ),
      )
      .limit(1);

    if (slugConflict) {
      throw new DomainError(
        "CONFLICT",
        "Já existe outro perfil de acesso com este nome neste salão.",
      );
    }

    const now = new Date();
    const [updated] = await tx
      .update(tenantAccessProfiles)
      .set({
        slug,
        name: data.name,
        description: data.description,
        updatedByUserId: params.actor.userId,
        updatedAt: now,
        version: sql`${tenantAccessProfiles.version} + 1`,
      })
      .where(
        and(
          eq(tenantAccessProfiles.organizationId, scope.organizationId),
          eq(tenantAccessProfiles.id, existing.id),
          eq(tenantAccessProfiles.version, data.expectedVersion),
        ),
      )
      .returning();

    if (!updated) {
      throw new DomainError(
        "CONFLICT",
        "Este perfil foi alterado por outra pessoa. Recarregue antes de salvar.",
      );
    }

    await tx
      .delete(tenantAccessProfilePermissions)
      .where(
        and(
          eq(tenantAccessProfilePermissions.organizationId, scope.organizationId),
          eq(tenantAccessProfilePermissions.profileId, existing.id),
        ),
      );

    await tx.insert(tenantAccessProfilePermissions).values(
      data.permissions.map((permissionCode) => ({
        organizationId: scope.organizationId,
        profileId: existing.id,
        permissionCode,
      })),
    );

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        actorUserId: params.actor.userId,
        action: "access_profile.updated",
        targetType: "access_profile",
        targetId: existing.id,
        outcome: "succeeded",
        metadata: {
          slug: updated.slug,
          newVersion: updated.version,
          permissionsCount: data.permissions.length,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    const all = await loadProfilesForOrg(tx, scope.organizationId);
    const refreshed = all.find((p) => p.id === existing.id);
    if (!refreshed) {
      throw new DomainError("NOT_FOUND", "Perfil de acesso não encontrado.");
    }
    return refreshed;
  });
}

export async function setAccessProfileStatus(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  profileId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ profile: TenantAccessProfileDTO; revokedAssignmentsCount: number }> {
  const scope = await requireTenantOwner({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
  });

  const validId = accessProfileIdParamSchema.safeParse(params.profileId);
  if (!validId.success) {
    throw new DomainError("NOT_FOUND", "Perfil de acesso não encontrado.");
  }

  const parsed = setAccessProfileStatusInputSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Solicitação inválida.",
    );
  }

  const { status, expectedVersion, revokeExistingAssignments } = parsed.data;
  const db = getDb();

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(tenantAccessProfiles)
      .where(
        and(
          eq(tenantAccessProfiles.organizationId, scope.organizationId),
          eq(tenantAccessProfiles.id, validId.data),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new DomainError("NOT_FOUND", "Perfil de acesso não encontrado.");
    }

    const now = new Date();
    const [updated] = await tx
      .update(tenantAccessProfiles)
      .set({
        status,
        deactivatedAt: status === "inactive" ? now : null,
        updatedByUserId: params.actor.userId,
        updatedAt: now,
        version: sql`${tenantAccessProfiles.version} + 1`,
      })
      .where(
        and(
          eq(tenantAccessProfiles.organizationId, scope.organizationId),
          eq(tenantAccessProfiles.id, existing.id),
          eq(tenantAccessProfiles.version, expectedVersion),
        ),
      )
      .returning();

    if (!updated) {
      throw new DomainError(
        "CONFLICT",
        "Este perfil foi atualizado por outra pessoa. Recarregue antes de continuar.",
      );
    }

    let revokedAssignmentsCount = 0;
    if (status === "inactive" && revokeExistingAssignments) {
      const revoked = await tx
        .update(membershipAccessProfiles)
        .set({
          status: "revoked",
          revokedAt: now,
          revokedByUserId: params.actor.userId,
        })
        .where(
          and(
            eq(membershipAccessProfiles.organizationId, scope.organizationId),
            eq(membershipAccessProfiles.profileId, existing.id),
            eq(membershipAccessProfiles.status, "active"),
          ),
        )
        .returning({ id: membershipAccessProfiles.id });
      revokedAssignmentsCount = revoked.length;
    }

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        actorUserId: params.actor.userId,
        action:
          status === "inactive"
            ? "access_profile.deactivated"
            : "access_profile.reactivated",
        targetType: "access_profile",
        targetId: existing.id,
        outcome: "succeeded",
        metadata: {
          newStatus: status,
          revokeExistingAssignments:
            status === "inactive" ? revokeExistingAssignments : false,
          revokedAssignmentsCount,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    const all = await loadProfilesForOrg(tx, scope.organizationId);
    const refreshed = all.find((p) => p.id === existing.id);
    if (!refreshed) {
      throw new DomainError("NOT_FOUND", "Perfil de acesso não encontrado.");
    }
    return { profile: refreshed, revokedAssignmentsCount };
  });
}

/**
 * Atribui um perfil personalizável ativo do salão a um vínculo operacional de unidade.
 * Restrito ao Proprietário; impede autoatribuição, perfil inativo e cruzamento entre tenants.
 */
export async function assignAccessProfileToMembership(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  membershipId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ assigned: true }> {
  const scope = await requireTenantOwner({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
  });

  const validMembershipId = accessProfileIdParamSchema.safeParse(
    params.membershipId,
  );
  if (!validMembershipId.success) {
    throw new DomainError("NOT_FOUND", "Vínculo operacional não encontrado.");
  }

  const parsed = assignAccessProfileInputSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Perfil inválido.",
    );
  }

  const db = getDb();

  return db.transaction(async (tx) => {
    const [loc] = await tx
      .select({ id: locations.id })
      .from(locations)
      .where(
        and(
          eq(locations.organizationId, scope.organizationId),
          eq(locations.slug, params.locationSlug),
          eq(locations.status, "active"),
        ),
      )
      .limit(1);

    if (!loc) {
      throw new DomainError("NOT_FOUND", "Unidade não encontrada neste salão.");
    }

    const [profile] = await tx
      .select()
      .from(tenantAccessProfiles)
      .where(
        and(
          eq(tenantAccessProfiles.organizationId, scope.organizationId),
          eq(tenantAccessProfiles.id, parsed.data.profileId),
        ),
      )
      .limit(1);

    if (!profile) {
      throw new DomainError(
        "NOT_FOUND",
        "Perfil de acesso não encontrado neste salão.",
      );
    }

    if (profile.status !== "active") {
      throw new DomainError(
        "CONFLICT",
        "Perfis desativados não aceitam novas atribuições.",
      );
    }

    const [membership] = await tx
      .select()
      .from(memberships)
      .where(
        and(
          eq(memberships.organizationId, scope.organizationId),
          eq(memberships.locationId, loc.id),
          eq(memberships.id, validMembershipId.data),
          eq(memberships.scopeType, "location"),
          eq(memberships.status, "active"),
        ),
      )
      .limit(1);

    if (!membership) {
      throw new DomainError(
        "NOT_FOUND",
        "Vínculo ativo não encontrado nesta unidade.",
      );
    }

    if (membership.userId === params.actor.userId) {
      throw new DomainError(
        "FORBIDDEN",
        "Não é permitido autoatribuir perfis de acesso à própria conta.",
      );
    }

    const [ownerRole] = await tx
      .select({ id: roleAssignments.id })
      .from(roleAssignments)
      .where(
        and(
          eq(roleAssignments.membershipId, membership.id),
          eq(roleAssignments.roleCode, "proprietario"),
          eq(roleAssignments.status, "active"),
        ),
      )
      .limit(1);

    if (ownerRole) {
      throw new DomainError(
        "CONFLICT",
        "Proprietários já possuem acesso completo e não recebem perfis personalizados.",
      );
    }

    const [alreadyActive] = await tx
      .select({ id: membershipAccessProfiles.id })
      .from(membershipAccessProfiles)
      .where(
        and(
          eq(membershipAccessProfiles.membershipId, membership.id),
          eq(membershipAccessProfiles.profileId, profile.id),
          eq(membershipAccessProfiles.status, "active"),
        ),
      )
      .limit(1);

    if (alreadyActive) {
      throw new DomainError(
        "CONFLICT",
        "Este perfil já está atribuído a este vínculo na unidade.",
      );
    }

    await tx.insert(membershipAccessProfiles).values({
      organizationId: scope.organizationId,
      locationId: loc.id,
      membershipId: membership.id,
      profileId: profile.id,
      status: "active",
      grantedByUserId: params.actor.userId,
    });

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: loc.id,
        actorUserId: params.actor.userId,
        action: "access_profile.assigned",
        targetType: "membership",
        targetId: membership.id,
        outcome: "succeeded",
        metadata: {
          profileId: profile.id,
          profileSlug: profile.slug,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    return { assigned: true };
  });
}

export async function revokeAccessProfileFromMembership(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  membershipId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ revoked: true }> {
  const scope = await requireTenantOwner({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
  });

  const validMembershipId = accessProfileIdParamSchema.safeParse(
    params.membershipId,
  );
  if (!validMembershipId.success) {
    throw new DomainError("NOT_FOUND", "Vínculo operacional não encontrado.");
  }

  const parsed = revokeAccessProfileAssignmentInputSchema.safeParse(
    params.input,
  );
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Perfil inválido.",
    );
  }

  const db = getDb();

  return db.transaction(async (tx) => {
    const [loc] = await tx
      .select({ id: locations.id })
      .from(locations)
      .where(
        and(
          eq(locations.organizationId, scope.organizationId),
          eq(locations.slug, params.locationSlug),
        ),
      )
      .limit(1);

    if (!loc) {
      throw new DomainError("NOT_FOUND", "Unidade não encontrada neste salão.");
    }

    const now = new Date();
    const updated = await tx
      .update(membershipAccessProfiles)
      .set({
        status: "revoked",
        revokedAt: now,
        revokedByUserId: params.actor.userId,
      })
      .where(
        and(
          eq(membershipAccessProfiles.organizationId, scope.organizationId),
          eq(membershipAccessProfiles.locationId, loc.id),
          eq(membershipAccessProfiles.membershipId, validMembershipId.data),
          eq(membershipAccessProfiles.profileId, parsed.data.profileId),
          eq(membershipAccessProfiles.status, "active"),
        ),
      )
      .returning({ id: membershipAccessProfiles.id });

    if (updated.length === 0) {
      throw new DomainError(
        "NOT_FOUND",
        "Atribuição ativa deste perfil não encontrada neste vínculo.",
      );
    }

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: loc.id,
        actorUserId: params.actor.userId,
        action: "access_profile.revoked",
        targetType: "membership",
        targetId: validMembershipId.data,
        outcome: "succeeded",
        metadata: {
          profileId: parsed.data.profileId,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    return { revoked: true };
  });
}

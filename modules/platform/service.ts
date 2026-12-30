import "server-only";
import crypto from "node:crypto";
import { and, asc, desc, eq, ilike, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import {
  auditEvents,
  invitations,
  locations,
  memberships,
  organizations,
  platformAdmins,
  roleAssignments,
  session as sessionTable,
  user as userTable,
  type OrganizationStatus,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAuditEvent, type AuditEventDTO } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { hashInviteToken } from "@/modules/invitations/service";
import { requirePlatformSuperadmin } from "./authz";
import {
  listPlatformSalonsQuerySchema,
  provisionSalonInputSchema,
  reissueOwnerInvitationInputSchema,
  updateOrganizationStatusInputSchema,
} from "./schemas";

export type PlatformSalonUnitSummaryDTO = {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  status: "active" | "inactive";
};

export type PlatformOwnerInvitationDTO = {
  id: string;
  email: string;
  status: "pending" | "accepted" | "revoked" | "expired";
  initialLocationId: string | null;
  initialLocationName: string | null;
  expiresAt: string;
  createdAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
};

export type PlatformSalonSummaryDTO = {
  id: string;
  name: string;
  slug: string;
  status: OrganizationStatus;
  suspendedAt: string | null;
  createdAt: string;
  unitsCount: number;
  units: PlatformSalonUnitSummaryDTO[];
  activeOwnersCount: number;
  latestOwnerInvitation: {
    email: string;
    status: "pending" | "accepted" | "revoked" | "expired";
    initialLocationId: string | null;
    expiresAt: string;
  } | null;
};

export type PlatformSalonDetailDTO = {
  id: string;
  name: string;
  slug: string;
  status: OrganizationStatus;
  suspendedAt: string | null;
  createdAt: string;
  units: PlatformSalonUnitSummaryDTO[];
  activeOwners: Array<{
    membershipId: string;
    userId: string;
    name: string;
    email: string;
    accountStatus: "active" | "suspended" | "revoked";
    createdAt: string;
  }>;
  ownerInvitations: PlatformOwnerInvitationDTO[];
  recentAuditEvents: AuditEventDTO[];
};

export type ProvisionedSalonResult = {
  organization: {
    id: string;
    name: string;
    slug: string;
    status: OrganizationStatus;
  };
  initialLocation: {
    id: string;
    name: string;
    slug: string;
    timezone: string;
  };
  ownerInvitation: PlatformOwnerInvitationDTO;
  /**
   * Token retornado uma única vez ao superadmin no ato da emissão.
   * Nunca persistido em texto aberto nem enviado em e-mail real durante homologação.
   */
  inviteToken: string;
  invitePath: string;
};

type RequestMeta = {
  ipAddress?: string | null;
  userAgent?: string | null;
};

const uuidSchema = z.string().uuid();

function assertValidUuid(value: string, notFoundMessage: string): string {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) {
    throw new DomainError("NOT_FOUND", notFoundMessage);
  }
  return parsed.data;
}

function resolveEffectiveInvitationStatus(
  status: "pending" | "accepted" | "revoked" | "expired",
  expiresAt: Date,
): "pending" | "accepted" | "revoked" | "expired" {
  if (status === "pending" && expiresAt.getTime() <= Date.now()) {
    return "expired";
  }
  return status;
}

export async function listPlatformSalons(
  actor: AuthenticatedActor,
  rawQuery?: { search?: string; status?: string },
  meta?: RequestMeta,
): Promise<PlatformSalonSummaryDTO[]> {
  await requirePlatformSuperadmin(actor, {
    targetPath: "/admin",
    ...meta,
  });

  const parsedQuery = listPlatformSalonsQuerySchema.safeParse({
    search: rawQuery?.search || undefined,
    status: rawQuery?.status || "all",
  });
  const query = parsedQuery.success
    ? parsedQuery.data
    : { search: undefined, status: "all" as const };

  const db = getDb();

  const conditions = [];
  if (query.status !== "all") {
    conditions.push(eq(organizations.status, query.status));
  }
  if (query.search) {
    const pattern = `%${query.search}%`;
    conditions.push(
      or(ilike(organizations.name, pattern), ilike(organizations.slug, pattern)),
    );
  }

  const orgRows = await db
    .select()
    .from(organizations)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(organizations.createdAt));

  if (orgRows.length === 0) {
    return [];
  }

  const [allLocations, ownerMemberships, ownerInvites] = await Promise.all([
    db
      .select({
        id: locations.id,
        organizationId: locations.organizationId,
        name: locations.name,
        slug: locations.slug,
        timezone: locations.timezone,
        status: locations.status,
      })
      .from(locations)
      .orderBy(asc(locations.name)),
    db
      .select({
        organizationId: memberships.organizationId,
        userId: memberships.userId,
      })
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
          eq(memberships.scopeType, "organization"),
          isNull(memberships.locationId),
          eq(memberships.status, "active"),
        ),
      ),
    db
      .select({
        organizationId: invitations.organizationId,
        email: invitations.email,
        status: invitations.status,
        initialLocationId: invitations.initialLocationId,
        expiresAt: invitations.expiresAt,
        createdAt: invitations.createdAt,
      })
      .from(invitations)
      .where(
        and(
          eq(invitations.scopeType, "organization"),
          eq(invitations.roleCode, "proprietario"),
        ),
      )
      .orderBy(desc(invitations.createdAt)),
  ]);

  const unitsByOrg = new Map<string, PlatformSalonUnitSummaryDTO[]>();
  for (const loc of allLocations) {
    const list = unitsByOrg.get(loc.organizationId) ?? [];
    list.push({
      id: loc.id,
      name: loc.name,
      slug: loc.slug,
      timezone: loc.timezone,
      status: loc.status,
    });
    unitsByOrg.set(loc.organizationId, list);
  }

  const ownersByOrg = new Map<string, Set<string>>();
  for (const m of ownerMemberships) {
    const set = ownersByOrg.get(m.organizationId) ?? new Set<string>();
    set.add(m.userId);
    ownersByOrg.set(m.organizationId, set);
  }

  const latestInviteByOrg = new Map<
    string,
    {
      email: string;
      status: "pending" | "accepted" | "revoked" | "expired";
      initialLocationId: string | null;
      expiresAt: string;
    }
  >();
  for (const inv of ownerInvites) {
    if (!latestInviteByOrg.has(inv.organizationId)) {
      latestInviteByOrg.set(inv.organizationId, {
        email: inv.email,
        status: resolveEffectiveInvitationStatus(inv.status, inv.expiresAt),
        initialLocationId: inv.initialLocationId,
        expiresAt: inv.expiresAt.toISOString(),
      });
    }
  }

  return orgRows.map((org) => {
    const units = unitsByOrg.get(org.id) ?? [];
    return {
      id: org.id,
      name: org.name,
      slug: org.slug,
      status: org.status,
      suspendedAt: org.suspendedAt?.toISOString() ?? null,
      createdAt: org.createdAt.toISOString(),
      unitsCount: units.length,
      units,
      activeOwnersCount: ownersByOrg.get(org.id)?.size ?? 0,
      latestOwnerInvitation: latestInviteByOrg.get(org.id) ?? null,
    };
  });
}

export async function getPlatformSalonDetail(
  actor: AuthenticatedActor,
  organizationId: string,
  meta?: RequestMeta,
): Promise<PlatformSalonDetailDTO> {
  await requirePlatformSuperadmin(actor, {
    targetPath: `/admin/saloes/${organizationId}`,
    ...meta,
  });

  const validOrgId = assertValidUuid(
    organizationId,
    "Salão não encontrado na plataforma.",
  );

  const db = getDb();

  const [org] = await db
    .select()
    .from(organizations)
    .where(eq(organizations.id, validOrgId))
    .limit(1);

  if (!org) {
    throw new DomainError("NOT_FOUND", "Salão não encontrado na plataforma.");
  }

  const [unitsRows, ownerRows, inviteRows, auditRows] = await Promise.all([
    db
      .select({
        id: locations.id,
        name: locations.name,
        slug: locations.slug,
        timezone: locations.timezone,
        status: locations.status,
      })
      .from(locations)
      .where(eq(locations.organizationId, org.id))
      .orderBy(asc(locations.name)),
    db
      .select({
        membershipId: memberships.id,
        userId: userTable.id,
        name: userTable.name,
        email: userTable.email,
        accountStatus: userTable.accountStatus,
        createdAt: memberships.createdAt,
      })
      .from(memberships)
      .innerJoin(userTable, eq(userTable.id, memberships.userId))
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
          eq(memberships.organizationId, org.id),
          eq(memberships.scopeType, "organization"),
          isNull(memberships.locationId),
          eq(memberships.status, "active"),
        ),
      )
      .orderBy(asc(userTable.name)),
    db
      .select({
        invitation: invitations,
        initialLocationName: locations.name,
      })
      .from(invitations)
      .leftJoin(locations, eq(locations.id, invitations.initialLocationId))
      .where(
        and(
          eq(invitations.organizationId, org.id),
          eq(invitations.scopeType, "organization"),
          eq(invitations.roleCode, "proprietario"),
        ),
      )
      .orderBy(desc(invitations.createdAt))
      .limit(30),
    db
      .select({
        id: auditEvents.id,
        action: auditEvents.action,
        targetType: auditEvents.targetType,
        targetId: auditEvents.targetId,
        outcome: auditEvents.outcome,
        actorUserId: auditEvents.actorUserId,
        locationId: auditEvents.locationId,
        metadata: auditEvents.metadata,
        createdAt: auditEvents.createdAt,
      })
      .from(auditEvents)
      .where(eq(auditEvents.organizationId, org.id))
      .orderBy(desc(auditEvents.createdAt))
      .limit(20),
  ]);

  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    status: org.status,
    suspendedAt: org.suspendedAt?.toISOString() ?? null,
    createdAt: org.createdAt.toISOString(),
    units: unitsRows,
    activeOwners: ownerRows.map((o) => ({
      ...o,
      createdAt: o.createdAt.toISOString(),
    })),
    ownerInvitations: inviteRows.map(({ invitation, initialLocationName }) => ({
      id: invitation.id,
      email: invitation.email,
      status: resolveEffectiveInvitationStatus(
        invitation.status,
        invitation.expiresAt,
      ),
      initialLocationId: invitation.initialLocationId,
      initialLocationName,
      expiresAt: invitation.expiresAt.toISOString(),
      createdAt: invitation.createdAt.toISOString(),
      acceptedAt: invitation.acceptedAt?.toISOString() ?? null,
      revokedAt: invitation.revokedAt?.toISOString() ?? null,
    })),
    recentAuditEvents: auditRows.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

/**
 * Provisionamento transacional de novo salão:
 * cria organização + unidade inicial + convite de uso único ao proprietário + auditoria.
 * Evita empresas órfãs ou duplicadas e nunca concede acesso global da plataforma ao proprietário.
 */
export async function provisionSalon(
  actor: AuthenticatedActor,
  rawInput: unknown,
  meta?: RequestMeta,
): Promise<ProvisionedSalonResult> {
  await requirePlatformSuperadmin(actor, {
    targetPath: "/api/admin/salons",
    ...meta,
  });

  const parsed = provisionSalonInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados de provisionamento inválidos.",
    );
  }

  const data = parsed.data;
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashInviteToken(rawToken);
  const expiresAt = new Date(Date.now() + data.expiresInHours * 60 * 60 * 1000);

  const db = getDb();

  return db.transaction(async (tx) => {
    const [existingOrg] = await tx
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.slug, data.organizationSlug))
      .limit(1);

    if (existingOrg) {
      throw new DomainError(
        "CONFLICT",
        "Já existe um salão cadastrado com este identificador (slug).",
      );
    }

    const [org] = await tx
      .insert(organizations)
      .values({
        name: data.organizationName,
        slug: data.organizationSlug,
        status: "active",
      })
      .returning();

    const [loc] = await tx
      .insert(locations)
      .values({
        organizationId: org!.id,
        name: data.initialLocationName,
        slug: data.initialLocationSlug,
        timezone: data.initialLocationTimezone,
        status: "active",
      })
      .returning();

    const [invite] = await tx
      .insert(invitations)
      .values({
        organizationId: org!.id,
        locationId: null,
        initialLocationId: loc!.id,
        scopeType: "organization",
        email: data.ownerEmail,
        roleCode: "proprietario",
        tokenHash,
        status: "pending",
        invitedByUserId: actor.userId,
        expiresAt,
      })
      .returning();

    await recordAuditEvent(
      {
        organizationId: org!.id,
        locationId: loc!.id,
        actorUserId: actor.userId,
        action: "platform.organization.provisioned",
        targetType: "organization",
        targetId: org!.id,
        outcome: "succeeded",
        metadata: {
          organizationSlug: org!.slug,
          initialLocationSlug: loc!.slug,
          expiresInHours: data.expiresInHours,
        },
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      },
      tx,
    );

    return {
      organization: {
        id: org!.id,
        name: org!.name,
        slug: org!.slug,
        status: org!.status,
      },
      initialLocation: {
        id: loc!.id,
        name: loc!.name,
        slug: loc!.slug,
        timezone: loc!.timezone,
      },
      ownerInvitation: {
        id: invite!.id,
        email: invite!.email,
        status: invite!.status,
        initialLocationId: loc!.id,
        initialLocationName: loc!.name,
        expiresAt: invite!.expiresAt.toISOString(),
        createdAt: invite!.createdAt.toISOString(),
        acceptedAt: null,
        revokedAt: null,
      },
      inviteToken: rawToken,
      invitePath: `/convite/${rawToken}`,
    };
  });
}

/**
 * Alterna status da empresa (ativa/suspensa) sem alterar status da conta pessoal
 * e sem apagar dados. Suspensão bloqueia operação deste tenant mantendo outros acessos da conta.
 */
export async function updateOrganizationStatus(
  actor: AuthenticatedActor,
  organizationId: string,
  rawInput: unknown,
  meta?: RequestMeta,
): Promise<{
  organizationId: string;
  status: "active" | "suspended";
  suspendedAt: string | null;
}> {
  await requirePlatformSuperadmin(actor, {
    targetPath: `/api/admin/salons/${organizationId}/status`,
    ...meta,
  });

  const parsed = updateOrganizationStatusInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Status inválido.",
    );
  }

  const validOrgId = assertValidUuid(
    organizationId,
    "Salão não encontrado na plataforma.",
  );

  const db = getDb();

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(organizations)
      .where(eq(organizations.id, validOrgId))
      .for("update");

    if (!existing) {
      throw new DomainError("NOT_FOUND", "Salão não encontrado na plataforma.");
    }

    const now = new Date();
    const nextSuspendedAt = parsed.data.status === "suspended" ? now : null;

    await tx
      .update(organizations)
      .set({
        status: parsed.data.status,
        suspendedAt: nextSuspendedAt,
        updatedAt: now,
      })
      .where(eq(organizations.id, existing.id));

    await recordAuditEvent(
      {
        organizationId: existing.id,
        actorUserId: actor.userId,
        action: "platform.organization.status_changed",
        targetType: "organization",
        targetId: existing.id,
        outcome: "succeeded",
        metadata: {
          previousStatus: existing.status,
          nextStatus: parsed.data.status,
        },
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      },
      tx,
    );

    return {
      organizationId: existing.id,
      status: parsed.data.status,
      suspendedAt: nextSuspendedAt?.toISOString() ?? null,
    };
  });
}

/**
 * Reemite (ou emite novo) convite explícito de proprietário para um salão.
 * Revoga qualquer convite pendente anterior do mesmo e-mail na mesma organização.
 */
export async function reissueOwnerInvitation(
  actor: AuthenticatedActor,
  organizationId: string,
  rawInput: unknown,
  meta?: RequestMeta,
): Promise<{
  invitation: PlatformOwnerInvitationDTO;
  inviteToken: string;
  invitePath: string;
}> {
  await requirePlatformSuperadmin(actor, {
    targetPath: `/api/admin/salons/${organizationId}/invitations`,
    ...meta,
  });

  const parsed = reissueOwnerInvitationInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do convite inválidos.",
    );
  }

  const data = parsed.data;
  const validOrgId = assertValidUuid(
    organizationId,
    "Salão não encontrado na plataforma.",
  );
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashInviteToken(rawToken);
  const expiresAt = new Date(Date.now() + data.expiresInHours * 60 * 60 * 1000);

  const db = getDb();

  return db.transaction(async (tx) => {
    const [org] = await tx
      .select()
      .from(organizations)
      .where(eq(organizations.id, validOrgId))
      .for("update");

    if (!org) {
      throw new DomainError("NOT_FOUND", "Salão não encontrado na plataforma.");
    }

    if (org.status !== "active") {
      throw new DomainError(
        "CONFLICT",
        "Não é possível emitir convite para um salão suspenso ou inativo. Reative a empresa primeiro.",
      );
    }

    let resolvedInitialLocation: { id: string; name: string } | null = null;
    if (data.initialLocationId) {
      const [loc] = await tx
        .select({ id: locations.id, name: locations.name })
        .from(locations)
        .where(
          and(
            eq(locations.id, data.initialLocationId),
            eq(locations.organizationId, org.id),
            eq(locations.status, "active"),
          ),
        )
        .limit(1);
      if (!loc) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "A unidade inicial informada não pertence a este salão ou está inativa.",
        );
      }
      resolvedInitialLocation = loc;
    } else if (data.initialLocationId === undefined) {
      const [firstLoc] = await tx
        .select({ id: locations.id, name: locations.name })
        .from(locations)
        .where(
          and(
            eq(locations.organizationId, org.id),
            eq(locations.status, "active"),
          ),
        )
        .orderBy(asc(locations.createdAt))
        .limit(1);
      resolvedInitialLocation = firstLoc ?? null;
    }

    const now = new Date();
    await tx
      .update(invitations)
      .set({
        status: "revoked",
        revokedAt: now,
        revokedByUserId: actor.userId,
      })
      .where(
        and(
          eq(invitations.organizationId, org.id),
          eq(invitations.scopeType, "organization"),
          eq(invitations.email, data.email),
          eq(invitations.status, "pending"),
        ),
      );

    const [created] = await tx
      .insert(invitations)
      .values({
        organizationId: org.id,
        locationId: null,
        initialLocationId: resolvedInitialLocation?.id ?? null,
        scopeType: "organization",
        email: data.email,
        roleCode: "proprietario",
        tokenHash,
        status: "pending",
        invitedByUserId: actor.userId,
        expiresAt,
      })
      .returning();

    await recordAuditEvent(
      {
        organizationId: org.id,
        locationId: resolvedInitialLocation?.id ?? null,
        actorUserId: actor.userId,
        action: "platform.owner_invitation.reissued",
        targetType: "invitation",
        targetId: created!.id,
        outcome: "succeeded",
        metadata: {
          expiresInHours: data.expiresInHours,
          hasInitialLocation: Boolean(resolvedInitialLocation),
        },
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      },
      tx,
    );

    return {
      invitation: {
        id: created!.id,
        email: created!.email,
        status: created!.status,
        initialLocationId: resolvedInitialLocation?.id ?? null,
        initialLocationName: resolvedInitialLocation?.name ?? null,
        expiresAt: created!.expiresAt.toISOString(),
        createdAt: created!.createdAt.toISOString(),
        acceptedAt: null,
        revokedAt: null,
      },
      inviteToken: rawToken,
      invitePath: `/convite/${rawToken}`,
    };
  });
}

export async function revokeOwnerInvitation(
  actor: AuthenticatedActor,
  organizationId: string,
  invitationId: string,
  meta?: RequestMeta,
): Promise<{ revoked: true }> {
  await requirePlatformSuperadmin(actor, {
    targetPath: `/api/admin/salons/${organizationId}/invitations/${invitationId}/revoke`,
    ...meta,
  });

  const validOrgId = assertValidUuid(
    organizationId,
    "Convite de proprietário não encontrado neste salão.",
  );
  const validInviteId = assertValidUuid(
    invitationId,
    "Convite de proprietário não encontrado neste salão.",
  );

  const db = getDb();

  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(invitations)
      .where(
        and(
          eq(invitations.id, validInviteId),
          eq(invitations.organizationId, validOrgId),
          eq(invitations.scopeType, "organization"),
        ),
      )
      .for("update");

    if (!existing) {
      return null;
    }

    if (existing.status !== "pending") {
      throw new DomainError(
        "CONFLICT",
        "Este convite de proprietário não está mais pendente.",
      );
    }

    await tx
      .update(invitations)
      .set({
        status: "revoked",
        revokedAt: new Date(),
        revokedByUserId: actor.userId,
      })
      .where(eq(invitations.id, existing.id));

    await recordAuditEvent(
      {
        organizationId,
        actorUserId: actor.userId,
        action: "platform.owner_invitation.revoked",
        targetType: "invitation",
        targetId: existing.id,
        outcome: "succeeded",
        metadata: { roleCode: existing.roleCode },
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      },
      tx,
    );

    return existing;
  });

  if (!updated) {
    throw new DomainError(
      "NOT_FOUND",
      "Convite de proprietário não encontrado neste salão.",
    );
  }

  return { revoked: true };
}

export async function revokePlatformSuperadmin(
  actor: AuthenticatedActor,
  targetUserId: string,
  options?: { revokeSessions?: boolean },
  meta?: RequestMeta,
): Promise<{ revoked: true; sessionsRevoked: number }> {
  await requirePlatformSuperadmin(actor, {
    targetPath: "/api/admin/superadmins/revoke",
    ...meta,
  });

  if (targetUserId === actor.userId) {
    throw new DomainError(
      "FORBIDDEN",
      "Não é permitido revogar o próprio acesso de superadmin por esta ação.",
    );
  }

  const db = getDb();

  return db.transaction(async (tx) => {
    const [target] = await tx
      .select()
      .from(platformAdmins)
      .where(
        and(
          eq(platformAdmins.userId, targetUserId),
          eq(platformAdmins.status, "active"),
        ),
      )
      .for("update");

    if (!target) {
      throw new DomainError(
        "NOT_FOUND",
        "Vínculo ativo de superadmin não encontrado.",
      );
    }

    const now = new Date();
    await tx
      .update(platformAdmins)
      .set({
        status: "revoked",
        revokedAt: now,
        revokedByUserId: actor.userId,
        updatedAt: now,
      })
      .where(eq(platformAdmins.id, target.id));

    let sessionsRevoked = 0;
    if (options?.revokeSessions) {
      const deleted = await tx
        .delete(sessionTable)
        .where(eq(sessionTable.userId, targetUserId))
        .returning({ id: sessionTable.id });
      sessionsRevoked = deleted.length;
    }

    await recordAuditEvent(
      {
        actorUserId: actor.userId,
        action: "platform.superadmin.revoked",
        targetType: "platform_admin",
        targetId: targetUserId,
        outcome: "succeeded",
        metadata: {
          revokedSessionsCount: sessionsRevoked,
        },
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      },
      tx,
    );

    return { revoked: true, sessionsRevoked };
  });
}

export async function listPlatformAuditEvents(
  actor: AuthenticatedActor,
  limit = 40,
  meta?: RequestMeta,
): Promise<AuditEventDTO[]> {
  await requirePlatformSuperadmin(actor, {
    targetPath: "/admin/auditoria",
    ...meta,
  });

  const db = getDb();
  const safeLimit = Math.min(Math.max(limit, 1), 100);

  const rows = await db
    .select({
      id: auditEvents.id,
      action: auditEvents.action,
      targetType: auditEvents.targetType,
      targetId: auditEvents.targetId,
      outcome: auditEvents.outcome,
      actorUserId: auditEvents.actorUserId,
      locationId: auditEvents.locationId,
      metadata: auditEvents.metadata,
      createdAt: auditEvents.createdAt,
    })
    .from(auditEvents)
    .where(
      or(
        ilike(auditEvents.action, "platform.%"),
        eq(auditEvents.action, "invitation.accepted"),
        eq(auditEvents.action, "bootstrap.completed"),
      ),
    )
    .orderBy(desc(auditEvents.createdAt))
    .limit(safeLimit);

  return rows.map((row) => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
  }));
}

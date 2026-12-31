import "server-only";
import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { and, desc, eq, isNull, lte } from "drizzle-orm";
import { getDb } from "@/db";
import {
  account as accountTable,
  invitations,
  locations,
  memberships,
  organizations,
  professionalProfiles,
  roleAssignments,
  user as userTable,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { maskEmail } from "@/lib/format";
import { recordAuditEvent } from "@/modules/audit/service";
import { consumeRateLimit } from "@/modules/auth/rate-limit";
import type { AuthenticatedActor } from "@/modules/auth/session";
import {
  canDelegateLocationRole,
  isRoleCode,
  ROLE_LABELS,
  type RoleCode,
} from "@/modules/authorization/permissions";
import {
  requireLocationAccess,
  requireOrganizationAccess,
} from "@/modules/authorization/service";
import {
  assertExclusiveProfessionalAccount, assertNoPendingProfessionalInvite, linkProfessionalPerson,
  lockProfessionalLinkIssuer, lockUnlinkedProfessional, requireProfessionalLinkOwner,
} from "@/modules/memberships/professional-account-link";
import {
  acceptInvitationBodySchema,
  createLocationInvitationSchema,
} from "./schemas";

function generateInviteToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashInviteToken(rawToken);
  return { rawToken, tokenHash };
}

export function hashInviteToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export type InvitationDTO = {
  id: string;
  email: string;
  roleCode: RoleCode;
  roleName: string;
  professionalId: string | null;
  professionalName: string | null;
  scopeType: "organization" | "location";
  locationName: string | null;
  status: "pending" | "accepted" | "revoked" | "expired";
  expiresAt: string;
  createdAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
};

export type CreatedInvitationResult = {
  invitation: InvitationDTO;
  /**
   * Token retornado uma única vez ao emissor autorizado para envio controlado.
   * Nunca é armazenado em texto aberto no banco nem registrado em logs/auditoria.
   */
  inviteToken: string;
  invitePath: string;
};

export type InvitationInspectionDTO =
  | {
      valid: false;
      reason: "not_found" | "expired" | "revoked" | "accepted" | "inactive_tenant";
      message: string;
    }
  | {
      valid: true;
      invitationId: string;
      organizationName: string;
      locationName: string | null;
      roleCode: RoleCode;
      roleName: string;
      maskedEmail: string;
      expiresAt: string;
      accountExists: boolean;
      signedInMatchesEmail: boolean;
      signedInWrongEmail: boolean;
    };

export async function createLocationInvitation(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<CreatedInvitationResult> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "invitations:manage",
  });

  const parsed = createLocationInvitationSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do convite inválidos.",
    );
  }

  const { email, roleCode, professionalId, expiresInHours } = parsed.data;
  if (professionalId) await requireProfessionalLinkOwner(params);

  // Bloqueio estrito contra ampliação de papéis / delegação indevida.
  if (
    !canDelegateLocationRole({
      issuerRoles: scope.roles,
      issuerPermissions: scope.permissions,
      targetRole: roleCode,
    })
  ) {
    await recordAuditEvent({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      actorUserId: params.actor.userId,
      action: "authz.denied",
      targetType: "invitation",
      outcome: "denied",
      metadata: {
        reason: "role_delegation_not_allowed",
        targetRole: roleCode,
      },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });
    throw new DomainError(
      "FORBIDDEN",
      "Você não tem permissão para conceder este papel nesta unidade.",
    );
  }

  const db = getDb();
  const { rawToken, tokenHash } = generateInviteToken();
  const expiresAt = new Date(Date.now() + expiresInHours * 60 * 60 * 1000);

  const created = await db.transaction(async (tx) => {
    // Revoga convites pendentes anteriores para o mesmo e-mail na mesma unidade
    // evitando múltiplos tokens ativos concorrentes para o mesmo destinatário.
    await tx
      .update(invitations)
      .set({
        status: "revoked",
        revokedAt: new Date(),
        revokedByUserId: params.actor.userId,
      })
      .where(
        and(
          eq(invitations.organizationId, scope.organizationId),
          eq(invitations.locationId, scope.locationId),
          eq(invitations.email, email),
          eq(invitations.status, "pending"),
        ),
      );

    let professionalName: string | null = null;
    if (professionalId) {
      await lockProfessionalLinkIssuer(tx, scope.organizationId, scope.locationId, params.actor.userId);
      const [account] = await tx.select({id:userTable.id}).from(userTable).where(eq(userTable.email,email)).limit(1);
      if (account) await assertExclusiveProfessionalAccount(tx, scope.organizationId, account.id, true);
      const professional = await lockUnlinkedProfessional(tx, scope.organizationId, scope.locationId, professionalId);
      professionalName = professional.name;
      await tx.update(invitations).set({status:"expired"}).where(and(
        eq(invitations.organizationId, scope.organizationId),
        eq(invitations.professionalProfileId, professionalId),
        eq(invitations.status,"pending"), lte(invitations.expiresAt,new Date()),
      ));
      await assertNoPendingProfessionalInvite(tx, scope.organizationId, professionalId);
    }
    const [inserted] = await tx
      .insert(invitations)
      .values({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        scopeType: "location",
        professionalProfileId: professionalId ?? null,
        email,
        roleCode,
        tokenHash,
        status: "pending",
        invitedByUserId: params.actor.userId,
        expiresAt,
      })
      .returning();

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "invitation.created",
        targetType: "invitation",
        targetId: inserted!.id,
        outcome: "succeeded",
        metadata: {
          scopeType: "location",
          roleCode,
          expiresInHours,
          professionalId: professionalId ?? null,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    return { ...inserted!, professionalName };
  }).catch(translateInvitationConflict);

  return {
    invitation: {
      id: created.id,
      email: created.email,
      roleCode,
      roleName: ROLE_LABELS[roleCode],
      professionalId: created.professionalProfileId,
      professionalName: created.professionalName,
      scopeType: created.scopeType,
      locationName: scope.locationName,
      status: created.status,
      expiresAt: created.expiresAt.toISOString(),
      createdAt: created.createdAt.toISOString(),
      acceptedAt: null,
      revokedAt: null,
    },
    inviteToken: rawToken,
    invitePath: `/convite/${rawToken}`,
  };
}

export async function listLocationInvitations(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
}): Promise<InvitationDTO[]> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "invitations:view",
  });

  const db = getDb();
  const rows = await db
    .select({invitation: invitations, professionalName:professionalProfiles.displayName})
    .from(invitations)
    .leftJoin(professionalProfiles, and(eq(professionalProfiles.organizationId,invitations.organizationId),eq(professionalProfiles.id,invitations.professionalProfileId)))
    .where(
      and(
        eq(invitations.organizationId, scope.organizationId),
        eq(invitations.locationId, scope.locationId),
      ),
    )
    .orderBy(desc(invitations.createdAt))
    .limit(50);

  const now = Date.now();
  return rows.map(({invitation:row, professionalName}) => {
    const effectiveStatus =
      row.status === "pending" && row.expiresAt.getTime() <= now
        ? "expired"
        : row.status;
    const roleCode: RoleCode = isRoleCode(row.roleCode)
      ? row.roleCode
      : "profissional";

    return {
      id: row.id,
      email: row.email,
      roleCode,
      roleName: ROLE_LABELS[roleCode],
      professionalId: row.professionalProfileId,
      professionalName,
      scopeType: row.scopeType,
      locationName: scope.locationName,
      status: effectiveStatus,
      expiresAt: row.expiresAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      acceptedAt: row.acceptedAt?.toISOString() ?? null,
      revokedAt: row.revokedAt?.toISOString() ?? null,
    };
  });
}

export async function listOrganizationInvitations(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
}): Promise<InvitationDTO[]> {
  const scope = await requireOrganizationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    requiredPermission: "invitations:view",
  });

  const db = getDb();
  const rows = await db
    .select({
      invitation: invitations,
      locationName: locations.name,
      professionalName: professionalProfiles.displayName,
    })
    .from(invitations)
    .leftJoin(professionalProfiles, and(eq(professionalProfiles.organizationId,invitations.organizationId),eq(professionalProfiles.id,invitations.professionalProfileId)))
    .leftJoin(locations, eq(locations.id, invitations.locationId))
    .where(eq(invitations.organizationId, scope.organizationId))
    .orderBy(desc(invitations.createdAt))
    .limit(50);

  const now = Date.now();
  return rows.map(({ invitation: row, locationName, professionalName }) => {
    const effectiveStatus =
      row.status === "pending" && row.expiresAt.getTime() <= now
        ? "expired"
        : row.status;
    const roleCode: RoleCode = isRoleCode(row.roleCode)
      ? row.roleCode
      : "profissional";

    return {
      id: row.id,
      email: row.email,
      roleCode,
      roleName: ROLE_LABELS[roleCode],
      professionalId: row.professionalProfileId,
      professionalName,
      scopeType: row.scopeType,
      locationName,
      status: effectiveStatus,
      expiresAt: row.expiresAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      acceptedAt: row.acceptedAt?.toISOString() ?? null,
      revokedAt: row.revokedAt?.toISOString() ?? null,
    };
  });
}

function translateInvitationConflict(error: unknown): never {
  const cause = error && typeof error === "object" ? ("cause" in error ? error.cause : error) : null;
  const code = cause && typeof cause === "object" && "code" in cause ? cause.code : null;
  if (code === "23505" || code === "40001" || code === "40P01") throw new DomainError("CONFLICT", "O convite ou vínculo foi alterado em paralelo. Atualize a tela e tente novamente.");
  throw error;
}

/** Reenvio gira o token do convite pendente exato, preservando a associação e o prazo.
 * Um convite aceito/revogado/expirado nunca pode ser reaberto por este caminho. */
export async function reissueLocationInvitation(params: {
  actor: AuthenticatedActor; organizationSlug: string; locationSlug: string;
  invitationId: string; ipAddress?: string | null; userAgent?: string | null;
}): Promise<CreatedInvitationResult> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId, organizationSlug: params.organizationSlug, locationSlug: params.locationSlug,
    requiredPermission:"invitations:manage",
  });
  const {rawToken,tokenHash}=generateInviteToken();
  return getDb().transaction(async tx => {
    const [inv] = await tx.select().from(invitations).where(and(
      eq(invitations.organizationId,scope.organizationId), eq(invitations.locationId,scope.locationId),
      eq(invitations.scopeType,"location"),eq(invitations.id,params.invitationId),
    )).for("update");
    if (!inv) throw new DomainError("NOT_FOUND","Convite não encontrado nesta unidade.");
    if (inv.status !== "pending" || inv.expiresAt.getTime() <= Date.now()) throw new DomainError("CONFLICT","Somente convites pendentes e válidos podem ser reenviados.");
    if (!isRoleCode(inv.roleCode) || !canDelegateLocationRole({issuerRoles:scope.roles,issuerPermissions:scope.permissions,targetRole:inv.roleCode})) {
      throw new DomainError("FORBIDDEN","Você não tem permissão para reenviar este convite.");
    }
    let professionalName: string | null = null;
    if (inv.roleCode === "profissional") {
      if (!inv.professionalProfileId) throw new DomainError("CONFLICT","Este é um convite antigo sem associação. Emita um novo convite selecionando o profissional.");
      if (!scope.roles.includes("proprietario") || !scope.permissions.includes("memberships:manage")) throw new DomainError("FORBIDDEN","Somente o proprietário pode reenviar convites profissionais.");
      await lockProfessionalLinkIssuer(tx,scope.organizationId,scope.locationId,params.actor.userId);
      const [account] = await tx.select({id:userTable.id}).from(userTable).where(eq(userTable.email,inv.email)).limit(1);
      if (account) await assertExclusiveProfessionalAccount(tx,scope.organizationId,account.id,true);
      const professional = await lockUnlinkedProfessional(tx,scope.organizationId,scope.locationId,inv.professionalProfileId);
      professionalName = professional.name;
    }
    await tx.update(invitations).set({tokenHash,invitedByUserId:params.actor.userId}).where(eq(invitations.id,inv.id));
    await recordAuditEvent({
      organizationId:scope.organizationId,locationId:scope.locationId,actorUserId:params.actor.userId,
      action:"invitation.reissued", targetType:"invitation",targetId:inv.id,outcome:"succeeded",
      metadata:{roleCode:inv.roleCode,professionalId:inv.professionalProfileId},
      ipAddress:params.ipAddress,userAgent:params.userAgent,
    },tx);
    return {
      invitation:{id:inv.id,email:inv.email,roleCode:inv.roleCode,roleName:ROLE_LABELS[inv.roleCode],
        professionalId:inv.professionalProfileId,professionalName, scopeType:inv.scopeType,locationName:scope.locationName,
        status:inv.status,expiresAt:inv.expiresAt.toISOString(),createdAt:inv.createdAt.toISOString(),acceptedAt:null,revokedAt:null},
      inviteToken:rawToken,invitePath:`/convite/${rawToken}`,
    };
  }).catch(translateInvitationConflict);
}

export async function revokeLocationInvitation(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  invitationId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ revoked: true }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "invitations:manage",
  });

  const db = getDb();

  // Escopo travado por organization_id + location_id impede IDOR cruzado entre unidades/organizações.
  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(invitations)
      .where(
        and(
          eq(invitations.id, params.invitationId),
          eq(invitations.organizationId, scope.organizationId),
          eq(invitations.locationId, scope.locationId),
        ),
      )
      .for("update");

    if (!existing) {
      return null;
    }

    if (existing.status !== "pending") {
      throw new DomainError(
        "CONFLICT",
        "Este convite não está mais pendente e não pode ser revogado.",
      );
    }

    await tx
      .update(invitations)
      .set({
        status: "revoked",
        revokedAt: new Date(),
        revokedByUserId: params.actor.userId,
      })
      .where(eq(invitations.id, existing.id));

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "invitation.revoked",
        targetType: "invitation",
        targetId: existing.id,
        outcome: "succeeded",
        metadata: {
          roleCode: existing.roleCode,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    return existing;
  });

  if (!updated) {
    await recordAuditEvent({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      actorUserId: params.actor.userId,
      action: "authz.denied",
      targetType: "invitation",
      targetId: params.invitationId,
      outcome: "denied",
      metadata: { reason: "invitation_outside_scope_or_missing" },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });
    throw new DomainError(
      "NOT_FOUND",
      "Convite não encontrado nesta unidade.",
    );
  }

  return { revoked: true };
}

export async function inspectInvitationByToken(
  rawToken: string,
  sessionActor: AuthenticatedActor | null,
): Promise<InvitationInspectionDTO> {
  const trimmed = rawToken.trim();
  if (trimmed.length < 16) {
    return {
      valid: false,
      reason: "not_found",
      message: "Convite inválido ou inexistente.",
    };
  }

  const db = getDb();
  const tokenHash = hashInviteToken(trimmed);

  const [row] = await db
    .select({
      invitation: invitations,
      organizationName: organizations.name,
      organizationStatus: organizations.status,
      locationName: locations.name,
      locationStatus: locations.status,
    })
    .from(invitations)
    .innerJoin(organizations, eq(organizations.id, invitations.organizationId))
    .leftJoin(locations, eq(locations.id, invitations.locationId))
    .where(eq(invitations.tokenHash, tokenHash))
    .limit(1);

  let initialLocationName: string | null = null;
  if (row?.invitation.scopeType === "organization" && row.invitation.initialLocationId) {
    const [initLoc] = await db
      .select({ name: locations.name })
      .from(locations)
      .where(
        and(
          eq(locations.id, row.invitation.initialLocationId),
          eq(locations.organizationId, row.invitation.organizationId),
        ),
      )
      .limit(1);
    initialLocationName = initLoc?.name ?? null;
  }

  if (!row) {
    return {
      valid: false,
      reason: "not_found",
      message: "Convite inválido ou inexistente.",
    };
  }

  const inv = row.invitation;
  if (inv.status === "accepted") {
    return {
      valid: false,
      reason: "accepted",
      message: "Este convite já foi utilizado.",
    };
  }
  if (inv.status === "revoked") {
    return {
      valid: false,
      reason: "revoked",
      message: "Este convite foi revogado e não pode mais ser utilizado.",
    };
  }
  if (inv.status === "expired" || inv.expiresAt.getTime() <= Date.now()) {
    return {
      valid: false,
      reason: "expired",
      message: "Este convite expirou. Solicite um novo convite ao responsável.",
    };
  }
  if (
    row.organizationStatus !== "active" ||
    (inv.scopeType === "location" && row.locationStatus !== "active")
  ) {
    return {
      valid: false,
      reason: "inactive_tenant",
      message: "A organização ou unidade vinculada a este convite não está ativa.",
    };
  }

  const [existingUser] = await db
    .select({ id: userTable.id, email: userTable.email })
    .from(userTable)
    .where(eq(userTable.email, inv.email))
    .limit(1);

  const roleCode: RoleCode = isRoleCode(inv.roleCode)
    ? inv.roleCode
    : "profissional";

  const signedInMatchesEmail =
    sessionActor !== null && sessionActor.email === inv.email;
  const signedInWrongEmail =
    sessionActor !== null && sessionActor.email !== inv.email;

  return {
    valid: true,
    invitationId: inv.id,
    organizationName: row.organizationName,
    locationName: row.locationName ?? initialLocationName,
    roleCode,
    roleName: ROLE_LABELS[roleCode],
    maskedEmail: maskEmail(inv.email),
    expiresAt: inv.expiresAt.toISOString(),
    accountExists: Boolean(existingUser),
    signedInMatchesEmail,
    signedInWrongEmail,
  };
}

/**
 * Aceite transacional e de uso único do convite.
 * - Bloqueia reutilização, expiração e revogação via `SELECT ... FOR UPDATE`.
 * - Para conta existente: exige sessão autenticada com o mesmo e-mail canônico e vincula sem duplicar conta.
 * - Para conta nova: cria conta com hash do Better Auth (scrypt) sem abrir cadastro público irrestrito.
 */
export async function acceptInvitationByToken(params: {
  rawToken: string;
  body: unknown;
  sessionActor: AuthenticatedActor | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{
  accepted: true;
  organizationSlug: string;
  locationSlug: string | null;
  destinationPath: string;
  createdNewAccount: boolean;
}> {
  const token = params.rawToken.trim();
  if (token.length < 16) {
    throw new DomainError("INVITATION_INVALID", "Convite inválido ou inexistente.");
  }

  const tokenHash = hashInviteToken(token);
  await consumeRateLimit(
    "invite-accept",
    `${params.ipAddress ?? "local"}:${tokenHash.slice(0, 16)}`,
    { windowSeconds: 60, max: 10 },
  );

  const parsed = acceptInvitationBodySchema.safeParse(params.body);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados inválidos para aceitar o convite.",
    );
  }

  const db = getDb();

  // Pré-calcula o hash fora da transação (scrypt é CPU-bound) apenas quando for nova conta.
  const prehashedPassword =
    parsed.data.mode === "new_account"
      ? await hashPassword(parsed.data.password)
      : null;

  return db.transaction(async (tx) => {
    const [inv] = await tx
      .select()
      .from(invitations)
      .where(eq(invitations.tokenHash, tokenHash))
      .for("update");

    if (!inv) {
      await recordAuditEvent(
        {
          actorUserId: params.sessionActor?.userId ?? null,
          action: "invitation.rejected",
          targetType: "invitation",
          outcome: "denied",
          metadata: { reason: "not_found" },
          ipAddress: params.ipAddress,
          userAgent: params.userAgent,
        },
        tx,
      );
      throw new DomainError("INVITATION_INVALID", "Convite inválido ou inexistente.");
    }

    if (inv.status === "accepted") {
      await recordAuditEvent(
        {
          organizationId: inv.organizationId,
          locationId: inv.locationId,
          actorUserId: params.sessionActor?.userId ?? null,
          action: "invitation.rejected",
          targetType: "invitation",
          targetId: inv.id,
          outcome: "denied",
          metadata: { reason: "already_accepted" },
          ipAddress: params.ipAddress,
          userAgent: params.userAgent,
        },
        tx,
      );
      throw new DomainError(
        "INVITATION_INVALID",
        "Este convite já foi utilizado e não pode ser reaproveitado.",
      );
    }

    if (inv.status === "revoked") {
      throw new DomainError(
        "INVITATION_INVALID",
        "Este convite foi revogado e não é mais válido.",
      );
    }

    if (inv.status === "expired" || inv.expiresAt.getTime() <= Date.now()) {
      if (inv.status === "pending") {
        await tx
          .update(invitations)
          .set({ status: "expired" })
          .where(eq(invitations.id, inv.id));
      }
      throw new DomainError(
        "INVITATION_INVALID",
        "Este convite expirou. Solicite um novo convite.",
      );
    }

    const [orgRow] = await tx
      .select({
        id: organizations.id,
        slug: organizations.slug,
        status: organizations.status,
      })
      .from(organizations)
      .where(eq(organizations.id, inv.organizationId))
      .limit(1);

    if (!orgRow || orgRow.status !== "active") {
      throw new DomainError(
        "INVITATION_INVALID",
        "A organização deste convite não está ativa.",
      );
    }

    let locationSlug: string | null = null;
    if (inv.scopeType === "location") {
      if (!inv.locationId) {
        throw new DomainError("INVITATION_INVALID", "Convite inconsistente.");
      }
      const [locRow] = await tx
        .select({
          id: locations.id,
          slug: locations.slug,
          status: locations.status,
        })
        .from(locations)
        .where(
          and(
            eq(locations.id, inv.locationId),
            eq(locations.organizationId, inv.organizationId),
          ),
        )
        .limit(1);

      if (!locRow || locRow.status !== "active") {
        throw new DomainError(
          "INVITATION_INVALID",
          "A unidade deste convite não está ativa.",
        );
      }
      locationSlug = locRow.slug;
    }

    if (inv.professionalProfileId) {
      if (inv.scopeType !== "location" || inv.roleCode !== "profissional" || !inv.locationId) throw new DomainError("INVITATION_INVALID","Convite profissional inconsistente.");
      await lockProfessionalLinkIssuer(tx,inv.organizationId,inv.locationId,inv.invitedByUserId);
    }

    const [existingUser] = await tx
      .select({
        id: userTable.id,
        email: userTable.email,
        accountStatus: userTable.accountStatus,
      })
      .from(userTable)
      .where(eq(userTable.email, inv.email))
      .for("update");

    let targetUserId: string;
    let createdNewAccount = false;

    if (existingUser) {
      if (parsed.data.mode === "new_account") {
        throw new DomainError(
          "CONFLICT",
          "Já existe uma conta cadastrada com este e-mail. Entre com sua conta atual para aceitar o convite.",
        );
      }
      if (!params.sessionActor) {
        throw new DomainError(
          "UNAUTHENTICATED",
          "Entre com a conta convidada para aceitar este convite.",
        );
      }
      if (params.sessionActor.userId !== existingUser.id) {
        throw new DomainError(
          "FORBIDDEN",
          "Este convite pertence a outro e-mail. Saia da sessão atual e entre com a conta convidada.",
        );
      }
      if (existingUser.accountStatus !== "active") {
        throw new DomainError(
          "ACCOUNT_INACTIVE",
          "Sua conta está inativa e não pode aceitar convites.",
        );
      }
      targetUserId = existingUser.id;
    } else {
      if (params.sessionActor && params.sessionActor.email !== inv.email) {
        throw new DomainError(
          "FORBIDDEN",
          "Este convite pertence a outro e-mail. Saia da sessão atual antes de aceitá-lo.",
        );
      }
      if (parsed.data.mode !== "new_account" || !prehashedPassword) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Defina seu nome e senha para concluir o acesso pelo convite.",
        );
      }

      const newUserId = crypto.randomUUID();
      const now = new Date();
      await tx.insert(userTable).values({
        id: newUserId,
        name: parsed.data.name,
        email: inv.email,
        emailVerified: true,
        accountStatus: "active",
        createdAt: now,
        updatedAt: now,
      });

      await tx.insert(accountTable).values({
        id: crypto.randomUUID(),
        accountId: newUserId,
        providerId: "credential",
        userId: newUserId,
        password: prehashedPassword,
        createdAt: now,
        updatedAt: now,
      });

      targetUserId = newUserId;
      createdNewAccount = true;
    }

    // Cria ou reativa vínculo no escopo do convite.
    const membershipCondition =
      inv.scopeType === "location" && inv.locationId
        ? and(
            eq(memberships.organizationId, inv.organizationId),
            eq(memberships.locationId, inv.locationId),
            eq(memberships.userId, targetUserId),
          )
        : and(
            eq(memberships.organizationId, inv.organizationId),
            isNull(memberships.locationId),
            eq(memberships.userId, targetUserId),
          );

    const [existingMembership] = await tx
      .select()
      .from(memberships)
      .where(membershipCondition)
      .limit(1);

    let membershipId: string;
    if (existingMembership) {
      membershipId = existingMembership.id;
      if (existingMembership.status !== "active") {
        await tx
          .update(memberships)
          .set({
            status: "active",
            revokedAt: null,
            updatedAt: new Date(),
          })
          .where(eq(memberships.id, existingMembership.id));
      }
    } else {
      const [insertedMembership] = await tx
        .insert(memberships)
        .values({
          userId: targetUserId,
          organizationId: inv.organizationId,
          locationId: inv.locationId,
          scopeType: inv.scopeType,
          status: "active",
        })
        .returning({ id: memberships.id });
      membershipId = insertedMembership!.id;
    }

    // Atribui papel se ainda não estiver ativo neste vínculo.
    const [existingRole] = await tx
      .select({ id: roleAssignments.id })
      .from(roleAssignments)
      .where(
        and(
          eq(roleAssignments.membershipId, membershipId),
          eq(roleAssignments.roleCode, inv.roleCode),
          eq(roleAssignments.status, "active"),
        ),
      )
      .limit(1);

    if (!existingRole) {
      await tx.insert(roleAssignments).values({
        organizationId: inv.organizationId,
        locationId: inv.locationId,
        membershipId,
        roleCode: inv.roleCode,
        status: "active",
        grantedByUserId: inv.invitedByUserId,
      });
    }

    if (inv.professionalProfileId && inv.locationId) {
      await assertExclusiveProfessionalAccount(tx,inv.organizationId,targetUserId);
      const professional = await lockUnlinkedProfessional(tx,inv.organizationId,inv.locationId,inv.professionalProfileId);
      await linkProfessionalPerson(tx,inv.organizationId,professional.personId,targetUserId);
      await recordAuditEvent({
        organizationId:inv.organizationId,locationId:inv.locationId,actorUserId:targetUserId,
        action:"professional.account_linked",targetType:"person",targetId:professional.personId,outcome:"succeeded",
        metadata:{professionalId:inv.professionalProfileId, membershipId, linkedUserId:targetUserId,
          invitationId:inv.id, invitedByUserId:inv.invitedByUserId, via:"invitation"},
        ipAddress:params.ipAddress,userAgent:params.userAgent,
      },tx);
    }

    // Convite organizacional com unidade inicial (ex.: proprietário provisionado pela plataforma)
    // concede também vínculo explícito na unidade inicial, sem nunca conceder acesso global da plataforma.
    let initialLocationSlug: string | null = null;
    if (inv.scopeType === "organization" && inv.initialLocationId) {
      const [initLoc] = await tx
        .select({
          id: locations.id,
          slug: locations.slug,
          status: locations.status,
        })
        .from(locations)
        .where(
          and(
            eq(locations.id, inv.initialLocationId),
            eq(locations.organizationId, inv.organizationId),
          ),
        )
        .limit(1);

      if (initLoc && initLoc.status === "active") {
        initialLocationSlug = initLoc.slug;
        const [existingLocMembership] = await tx
          .select()
          .from(memberships)
          .where(
            and(
              eq(memberships.organizationId, inv.organizationId),
              eq(memberships.locationId, initLoc.id),
              eq(memberships.userId, targetUserId),
            ),
          )
          .limit(1);

        let locMembershipId: string;
        if (existingLocMembership) {
          locMembershipId = existingLocMembership.id;
          if (existingLocMembership.status !== "active") {
            await tx
              .update(memberships)
              .set({
                status: "active",
                revokedAt: null,
                updatedAt: new Date(),
              })
              .where(eq(memberships.id, existingLocMembership.id));
          }
        } else {
          const [insertedLocMembership] = await tx
            .insert(memberships)
            .values({
              userId: targetUserId,
              organizationId: inv.organizationId,
              locationId: initLoc.id,
              scopeType: "location",
              status: "active",
            })
            .returning({ id: memberships.id });
          locMembershipId = insertedLocMembership!.id;
        }

        const [existingLocRole] = await tx
          .select({ id: roleAssignments.id })
          .from(roleAssignments)
          .where(
            and(
              eq(roleAssignments.membershipId, locMembershipId),
              eq(roleAssignments.roleCode, inv.roleCode),
              eq(roleAssignments.status, "active"),
            ),
          )
          .limit(1);

        if (!existingLocRole) {
          await tx.insert(roleAssignments).values({
            organizationId: inv.organizationId,
            locationId: initLoc.id,
            membershipId: locMembershipId,
            roleCode: inv.roleCode,
            status: "active",
            grantedByUserId: inv.invitedByUserId,
          });
        }
      }
    }

    await tx
      .update(invitations)
      .set({
        status: "accepted",
        acceptedAt: new Date(),
        acceptedByUserId: targetUserId,
      })
      .where(eq(invitations.id, inv.id));

    await recordAuditEvent(
      {
        organizationId: inv.organizationId,
        locationId: inv.locationId ?? inv.initialLocationId,
        actorUserId: targetUserId,
        action: "invitation.accepted",
        targetType: "invitation",
        targetId: inv.id,
        outcome: "succeeded",
        metadata: {
          roleCode: inv.roleCode,
          scopeType: inv.scopeType,
          createdNewAccount,
          grantedInitialLocation: Boolean(initialLocationSlug),
          professionalId: inv.professionalProfileId,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    const destinationPath = locationSlug
      ? `/app/o/${orgRow.slug}/u/${locationSlug}`
      : `/app/o/${orgRow.slug}`;

    return {
      accepted: true as const,
      organizationSlug: orgRow.slug,
      locationSlug,
      destinationPath,
      createdNewAccount,
    };
  }).catch(translateInvitationConflict);
}

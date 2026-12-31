import "server-only";
import { and, asc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Database } from "@/db";
import {
  invitations, membershipAccessProfiles, memberships, persons, platformAdmins,
  professionalProfiles, roleAssignments, session, staffLocationLinks,
  staffMembers, user,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAuditEvent } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { requireLocationAccess, requireOrganizationAccess } from "@/modules/authorization/service";

type ScopeInput = { actor: AuthenticatedActor; organizationSlug: string; locationSlug: string };
const inputSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("link"), membershipId: z.string().uuid(), professionalId: z.string().uuid() }).strict(),
  z.object({ operation: z.literal("unlink"), membershipId: z.string().uuid(), personId: z.string().uuid() }).strict(),
]);
export type ProfessionalAccountLinkInput = z.infer<typeof inputSchema>;

export async function requireProfessionalLinkOwner(params: ScopeInput) {
  const [org, scope] = await Promise.all([
    requireOrganizationAccess({ userId: params.actor.userId, organizationSlug: params.organizationSlug, requiredPermission: "org:manage" }),
    requireLocationAccess({ userId: params.actor.userId, organizationSlug: params.organizationSlug, locationSlug: params.locationSlug, requiredPermission: "memberships:manage" }),
  ]);
  if (org.organizationId !== scope.organizationId || !org.roles.includes("proprietario") || !scope.roles.includes("proprietario")) {
    throw new DomainError("FORBIDDEN", "Somente o proprietário do salão pode vincular contas profissionais.");
  }
  return { org, scope };
}

function availableProfessionals(db: Pick<Database, "select">, organizationId: string, locationId: string) {
  return db.select({ id: professionalProfiles.id, personId: persons.id, name: professionalProfiles.displayName, userId: persons.userId })
    .from(professionalProfiles)
    .innerJoin(persons, and(eq(persons.organizationId, professionalProfiles.organizationId), eq(persons.id, professionalProfiles.personId), eq(persons.status, "active")))
    .innerJoin(staffMembers, and(eq(staffMembers.organizationId, professionalProfiles.organizationId), eq(staffMembers.id, professionalProfiles.staffMemberId), eq(staffMembers.personId, persons.id), eq(staffMembers.status, "active")))
    .innerJoin(staffLocationLinks, and(eq(staffLocationLinks.organizationId, professionalProfiles.organizationId), eq(staffLocationLinks.staffMemberId, staffMembers.id), eq(staffLocationLinks.locationId, locationId), eq(staffLocationLinks.status, "active")))
    .where(and(eq(professionalProfiles.organizationId, organizationId), eq(professionalProfiles.status, "active")));
}

type LinkTx = Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function lockProfessionalLinkIssuer(tx: LinkTx, organizationId: string, locationId: string, issuerUserId: string) {
  const [account] = await tx.select({ status: user.accountStatus }).from(user).where(eq(user.id, issuerUserId)).for("update");
  const rows = await tx.select({ id: memberships.id, scopeType: memberships.scopeType }).from(memberships)
    .where(and(eq(memberships.userId, issuerUserId), eq(memberships.organizationId, organizationId),
      eq(memberships.status, "active"), or(isNull(memberships.locationId), eq(memberships.locationId, locationId))))
    .orderBy(asc(memberships.id)).for("update");
  const ids = rows.map(row => row.id);
  const assignments = await tx.select({ id: roleAssignments.membershipId }).from(roleAssignments)
    .where(and(eq(roleAssignments.organizationId, organizationId), eq(roleAssignments.status, "active"),
      eq(roleAssignments.roleCode, "proprietario"), inArray(roleAssignments.membershipId, ids))).for("update");
  if (account?.status !== "active" || !rows.some(m => m.scopeType === "organization" && assignments.some(a => a.id === m.id))
    || !rows.some(m => m.scopeType === "location" && assignments.some(a => a.id === m.id))) {
    throw new DomainError("FORBIDDEN", "O proprietário responsável pelo vínculo precisa manter acesso ativo ao salão e à unidade.");
  }
}

export async function assertExclusiveProfessionalAccount(tx: LinkTx, organizationId: string, userId: string, allowNoMembership = false) {
  const [account] = await tx.select({ status: user.accountStatus, verified: user.emailVerified }).from(user)
    .where(eq(user.id, userId)).for("update");
  if (account?.status !== "active" || !account.verified) throw new DomainError("CONFLICT", "A conta precisa estar ativa e ter e-mail verificado.");
  const [linked] = await tx.select({ id: persons.id }).from(persons)
    .where(and(eq(persons.organizationId, organizationId), eq(persons.userId, userId))).for("update");
  if (linked) throw new DomainError("CONFLICT", "Esta conta já está vinculada a uma pessoa no salão. Desvincule antes de alterar.");
  const orgMemberships = await tx.select({ id: memberships.id, scopeType: memberships.scopeType }).from(memberships)
    .where(and(eq(memberships.organizationId, organizationId), eq(memberships.userId, userId), eq(memberships.status, "active")))
    .orderBy(asc(memberships.id)).for("update");
  const membershipIds = orgMemberships.map(m => m.id);
  const assignments = await tx.select({ membershipId: roleAssignments.membershipId, roleCode: roleAssignments.roleCode })
    .from(roleAssignments).where(and(eq(roleAssignments.organizationId, organizationId), inArray(roleAssignments.membershipId, membershipIds), eq(roleAssignments.status, "active"))).for("update");
  const [custom] = await tx.select({ id: membershipAccessProfiles.id }).from(membershipAccessProfiles)
    .where(and(eq(membershipAccessProfiles.organizationId, organizationId), inArray(membershipAccessProfiles.membershipId, membershipIds), eq(membershipAccessProfiles.status, "active"))).limit(1);
  const [platform] = await tx.select({ id: platformAdmins.id }).from(platformAdmins).where(and(eq(platformAdmins.userId, userId), eq(platformAdmins.status, "active"))).limit(1);
  if (platform || custom || (!allowNoMembership && orgMemberships.length === 0) ||
    orgMemberships.some(m => m.scopeType !== "location" || assignments.filter(r => r.membershipId === m.id).length !== 1)
    || assignments.some(r => r.roleCode !== "profissional")) {
    throw new DomainError("CONFLICT", "Use uma conta exclusiva com o papel Profissional no salão, sem perfis adicionais.");
  }
}

export async function lockUnlinkedProfessional(tx: LinkTx, organizationId: string, locationId: string, professionalId: string) {
  const [profile] = await tx.select({ id: professionalProfiles.id, personId: professionalProfiles.personId, staffId: professionalProfiles.staffMemberId }).from(professionalProfiles)
    .where(and(eq(professionalProfiles.organizationId, organizationId), eq(professionalProfiles.id, professionalId))).for("update");
  if (!profile) throw new DomainError("NOT_FOUND", "Profissional não encontrado nesta unidade.");
  const [person] = await tx.select({ id: persons.id, userId: persons.userId }).from(persons)
    .where(and(eq(persons.organizationId, organizationId), eq(persons.id, profile.personId))).for("update");
  await tx.select({ id: staffMembers.id }).from(staffMembers)
    .where(and(eq(staffMembers.organizationId, organizationId), eq(staffMembers.id, profile.staffId))).for("update");
  await tx.select({ id: staffLocationLinks.id }).from(staffLocationLinks)
    .where(and(eq(staffLocationLinks.organizationId, organizationId), eq(staffLocationLinks.staffMemberId, profile.staffId), eq(staffLocationLinks.locationId, locationId))).for("update");
  const eligible = (await availableProfessionals(tx, organizationId, locationId)).find(p => p.id === profile.id);
  if (!person || !eligible) throw new DomainError("CONFLICT", "Profissional precisa estar ativo e vinculado a esta unidade.");
  if (person.userId !== null) throw new DomainError("CONFLICT", "Este profissional já possui uma conta vinculada.");
  return { personId: person.id, professionalId: profile.id, name: eligible.name };
}

export async function linkProfessionalPerson(tx: LinkTx, organizationId: string, personId: string, userId: string) {
  const [changed] = await tx.update(persons).set({ userId, version: sql`${persons.version} + 1`, updatedAt: new Date() })
    .where(and(eq(persons.organizationId, organizationId), eq(persons.id, personId), isNull(persons.userId))).returning({ id: persons.id });
  if (!changed) throw new DomainError("CONFLICT", "O vínculo já foi alterado. Atualize a tela.");
}

export async function assertNoPendingProfessionalInvite(tx: Pick<Database, "select">, organizationId: string, professionalId: string) {
  const [pending] = await tx.select({id:invitations.id}).from(invitations)
    .where(and(eq(invitations.organizationId, organizationId), eq(invitations.professionalProfileId, professionalId),
      eq(invitations.status, "pending"), gt(invitations.expiresAt, new Date()))).limit(1);
  if (pending) throw new DomainError("CONFLICT", "Já existe um convite pendente para este profissional. Revogue-o antes de emitir outro ou vincular manualmente.");
}

export async function listProfessionalAccountOptions(params: ScopeInput) {
  const { scope } = await requireProfessionalLinkOwner(params);
  const db = getDb();
  const [available, linked, reserved] = await Promise.all([
    availableProfessionals(db, scope.organizationId, scope.locationId).orderBy(asc(professionalProfiles.displayName)),
    db.select({ membershipId: memberships.id, personId: persons.id, name: professionalProfiles.displayName })
      .from(memberships)
      .innerJoin(persons, and(eq(persons.organizationId, memberships.organizationId), eq(persons.userId, memberships.userId)))
      .innerJoin(professionalProfiles, and(eq(professionalProfiles.organizationId, persons.organizationId), eq(professionalProfiles.personId, persons.id)))
      .where(and(eq(memberships.organizationId, scope.organizationId), eq(memberships.locationId, scope.locationId), eq(memberships.scopeType, "location"))),
    db.select({id:invitations.professionalProfileId}).from(invitations)
      .where(and(eq(invitations.organizationId, scope.organizationId), eq(invitations.status,"pending"),
        gt(invitations.expiresAt,new Date()))),
  ]);
  return {
    candidates: available.filter(p => p.userId === null && !reserved.some(r => r.id === p.id)).map(({ id, name }) => ({ id, name })),
    linked,
  };
}
export type ProfessionalAccountOptions = Awaited<ReturnType<typeof listProfessionalAccountOptions>>;

/** Linking is salon-wide identity, never a grant of unit access. An explicit owner action
 * is required even if name/email happen to match. No customer/staff/appointment IDs change. */
export async function changeProfessionalAccountLink(params: ScopeInput & { input: unknown; ipAddress?: string | null; userAgent?: string | null }) {
  const parsed = inputSchema.safeParse(params.input);
  if (!parsed.success) throw new DomainError("VALIDATION_ERROR", "Selecione uma conta e um profissional válidos.");
  const input = parsed.data;
  const { org, scope } = await requireProfessionalLinkOwner(params);
  const db = getDb();
  try {
    return await db.transaction(async tx => {
      // Recheck owner authority under locks to serialize against membership revocation.
      const ownerMemberships = await tx.select({ id: memberships.id }).from(memberships)
        .where(and(eq(memberships.userId, params.actor.userId), eq(memberships.organizationId, scope.organizationId),
          eq(memberships.status, "active"), inArray(memberships.id, [org.membershipId, scope.membershipId]))).orderBy(asc(memberships.id)).for("update");
      const ownerRoles = await tx.select({ id: roleAssignments.membershipId }).from(roleAssignments)
        .where(and(eq(roleAssignments.organizationId, scope.organizationId), eq(roleAssignments.status, "active"),
          eq(roleAssignments.roleCode, "proprietario"), inArray(roleAssignments.membershipId, [org.membershipId, scope.membershipId]))).for("update");
      if (ownerMemberships.length !== 2 || ownerRoles.length !== 2) throw new DomainError("FORBIDDEN", "Seu vínculo de proprietário não está ativo.");

      const [target] = await tx.select().from(memberships)
        .where(and(eq(memberships.id, input.membershipId), eq(memberships.organizationId, scope.organizationId),
          eq(memberships.locationId, scope.locationId), eq(memberships.scopeType, "location"))).for("update");
      if (!target) throw new DomainError("NOT_FOUND", "Conta não encontrada nesta unidade.");
      if (target.userId === params.actor.userId) throw new DomainError("FORBIDDEN", "Não é permitido vincular a própria conta de proprietário.");
      const [account] = await tx.select({ id: user.id, status: user.accountStatus, verified: user.emailVerified })
        .from(user).where(eq(user.id, target.userId)).for("update");
      if (!account) throw new DomainError("NOT_FOUND", "Conta não encontrada.");

      const [linked] = await tx.select({ id: persons.id }).from(persons)
        .where(and(eq(persons.organizationId, scope.organizationId), eq(persons.userId, target.userId))).for("update");

      let personId: string;
      let professionalId: string | null = null;
      if (input.operation === "link") {
        if (target.status !== "active" || account.status !== "active" || !account.verified) {
          throw new DomainError("CONFLICT", "A conta precisa estar ativa, com convite aceito e e-mail verificado.");
        }
        if (linked) throw new DomainError("CONFLICT", "Esta conta já está vinculada a uma pessoa no salão. Desvincule antes de alterar.");

        await assertExclusiveProfessionalAccount(tx, scope.organizationId, target.userId);
        const profile = await lockUnlinkedProfessional(tx, scope.organizationId, scope.locationId, input.professionalId);
        await assertNoPendingProfessionalInvite(tx, scope.organizationId, input.professionalId);
        personId = profile.personId;
        professionalId = profile.professionalId;
      } else {
        if (!linked || linked.id !== input.personId) throw new DomainError("CONFLICT", "O vínculo já foi alterado. Atualize a tela antes de continuar.");
        // Only unlink an operational professional, never an unrelated identity.
        const [profile] = await tx.select({ id: professionalProfiles.id }).from(professionalProfiles)
          .where(and(eq(professionalProfiles.organizationId, scope.organizationId), eq(professionalProfiles.personId, linked.id))).limit(1);
        if (!profile) throw new DomainError("CONFLICT", "Esta conta não está vinculada a um profissional.");
        personId = linked.id;
        professionalId = profile.id;
      }
      const [changed] = await tx.update(persons)
        .set({ userId: input.operation === "link" ? target.userId : null, version: sql`${persons.version} + 1`, updatedAt: new Date() })
        .where(and(eq(persons.organizationId, scope.organizationId), eq(persons.id, personId),
          input.operation === "link" ? isNull(persons.userId) : eq(persons.userId, target.userId)))
        .returning({ id: persons.id });
      if (!changed) throw new DomainError("CONFLICT", "O vínculo já foi alterado. Atualize a tela.");
      // Sessions are global; end them on unlink so access is invalidated immediately even
      // where the same identity has a permitted membership in another organization.
      const sessionsRevoked = input.operation === "unlink"
        ? (await tx.delete(session).where(eq(session.userId, target.userId)).returning({ id: session.id })).length : 0;
      await recordAuditEvent({
        organizationId: scope.organizationId, locationId: scope.locationId, actorUserId: params.actor.userId,
        action: input.operation === "link" ? "professional.account_linked" : "professional.account_unlinked",
        targetType: "person", targetId: personId, outcome: "succeeded",
        metadata: { professionalId, membershipId: target.id, linkedUserId: target.userId, sessionsRevoked },
        ipAddress: params.ipAddress, userAgent: params.userAgent,
      }, tx);
      return { personId, professionalId, sessionsRevoked };
    }, { isolationLevel: "serializable" });
  } catch (error) {
    const cause = error && typeof error === "object" ? ("cause" in error ? error.cause : error) : null;
    const code = cause && typeof cause === "object" && "code" in cause ? cause.code : null;
    if (code === "23505" || code === "40001" || code === "40P01") throw new DomainError("CONFLICT", "O vínculo foi alterado em paralelo. Atualize a tela e tente novamente.");
    throw error;
  }
}

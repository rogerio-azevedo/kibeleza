import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as adminAuditRoute } from "@/app/api/admin/audit/route";
import {
  GET as adminListSalonsRoute,
  POST as adminProvisionSalonRoute,
} from "@/app/api/admin/salons/route";
import { GET as adminSalonDetailRoute } from "@/app/api/admin/salons/[organizationId]/route";
import { PATCH as adminSalonStatusRoute } from "@/app/api/admin/salons/[organizationId]/status/route";
import { POST as adminReissueInviteRoute } from "@/app/api/admin/salons/[organizationId]/invitations/route";
import { POST as adminRevokeInviteRoute } from "@/app/api/admin/salons/[organizationId]/invitations/[invitationId]/revoke/route";
import { GET as getOrgRoute } from "@/app/api/organizations/[organizationSlug]/route";
import { POST as createOrgLocationRoute } from "@/app/api/organizations/[organizationSlug]/locations/route";
import { GET as getLocationRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/route";
import { GET as listLocationMembersRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/memberships/route";
import { closeDb, getDb } from "@/db";
import {
  auditEvents,
  invitations,
  platformAdmins,
  user as userTable,
} from "@/db/schema";
import { signInWithEmailPassword } from "@/modules/auth/service";
import { getServerSession } from "@/modules/auth/session";
import { listAuthorizedContextsForUser } from "@/modules/contexts/service";
import {
  acceptInvitationByToken,
  createLocationInvitation,
} from "@/modules/invitations/service";
import { bootstrapPlatformSuperadmin } from "@/modules/platform/bootstrap";
import {
  provisionSalon,
  reissueOwnerInvitation,
  revokePlatformSuperadmin,
  updateOrganizationStatus,
} from "@/modules/platform/service";
import {
  extractCookieHeaderFromSetCookie,
  resetAndMigrateTestDatabase,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";

let ipSeq = 1;
async function signInAndGetCookie(email: string, password: string) {
  const res = await signInWithEmailPassword(
    { email, password },
    new Headers({ "x-forwarded-for": `10.88.0.${ipSeq++}` }),
  );
  return extractCookieHeaderFromSetCookie(res.responseHeaders);
}

describe("Plano 01B — Superadmin global, provisionamento de salões e isolamento SaaS", () => {
  beforeAll(async () => {
    await resetAndMigrateTestDatabase();
  });

  beforeEach(async () => {
    await truncateOperationalTables();
  });

  afterAll(async () => {
    await closeDb();
  });

  it("executa bootstrap de superadmin idempotente e auditado sem alterar senha/papel silenciosamente", async () => {
    const first = await bootstrapPlatformSuperadmin({
      name: "Admin Plataforma",
      email: "  SUPERADMIN@EXEMPLO.LOCAL ",
      password: "SuperSenha#2026",
    });

    expect(first.status).toBe("created_and_granted");
    expect(first.changed).toBe(true);

    // Segunda execução com senha diferente deve ser idempotente e NÃO sobrescrever a senha existente
    const second = await bootstrapPlatformSuperadmin({
      name: "Outro Nome",
      email: "superadmin@exemplo.local",
      password: "OutraSenhaDiferente#2026",
    });
    expect(second.status).toBe("already_bootstrapped");
    expect(second.changed).toBe(false);
    expect(second.userId).toBe(first.userId);

    // Senha original continua funcionando; senha da 2ª tentativa não foi aplicada
    const cookie = await signInAndGetCookie(
      "superadmin@exemplo.local",
      "SuperSenha#2026",
    );
    expect(cookie).toContain("kibeleza.session_token=");

    await expect(
      signInAndGetCookie("superadmin@exemplo.local", "OutraSenhaDiferente#2026"),
    ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });

    // Superadmin sem salões resolve diretamente para /admin
    const contexts = await listAuthorizedContextsForUser(first.userId);
    expect(contexts.isPlatformSuperadmin).toBe(true);
    expect(contexts.locations).toHaveLength(0);
    expect(contexts.organizations).toHaveLength(0);
    expect(contexts.resolution).toEqual({
      kind: "platform_admin",
      href: "/admin",
    });

    // Revogação de superadmin impede reativação silenciosa via bootstrap
    const secondAdmin = await bootstrapPlatformSuperadmin({
      name: "Segundo Admin",
      email: "superadmin2@exemplo.local",
      password: "SuperSenha2#2026",
    });
    const firstActor = (await getServerSession(new Headers({ cookie })))!;
    await revokePlatformSuperadmin(firstActor, secondAdmin.userId, {
      revokeSessions: true,
    });

    await expect(
      bootstrapPlatformSuperadmin({
        name: "Segundo Admin",
        email: "superadmin2@exemplo.local",
        password: "SuperSenha2#2026",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    // Nenhum segredo/senha gravado na auditoria
    const db = getDb();
    const audits = await db.select().from(auditEvents);
    const serialized = JSON.stringify(audits);
    expect(serialized).not.toContain("SuperSenha#2026");
    expect(serialized).not.toContain("OutraSenhaDiferente#2026");
    expect(serialized).not.toContain("superadmin@exemplo.local");
  });

  it("provisiona dois salões independentes, valida convites de proprietários, isolamento cruzado e ACL global vs tenant", async () => {
    await bootstrapPlatformSuperadmin({
      name: "Admin Plataforma",
      email: "admin@exemplo.local",
      password: "AdminPassword#2026",
    });
    const adminCookie = await signInAndGetCookie(
      "admin@exemplo.local",
      "AdminPassword#2026",
    );
    const adminActor = (await getServerSession(
      new Headers({ cookie: adminCookie }),
    ))!;

    // 1) Provisionamento transacional do Salão A via API /api/admin/salons
    const resA = await adminProvisionSalonRoute(
      new Request("http://localhost:3000/api/admin/salons", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: adminCookie,
        },
        body: JSON.stringify({
          organizationName: "Salão Alfa",
          organizationSlug: "salao-alfa",
          initialLocationName: "Matriz Alfa",
          initialLocationSlug: "matriz",
          initialLocationTimezone: "America/Cuiaba",
          ownerEmail: "  Dono.A@Exemplo.Local ",
          expiresInHours: 48,
        }),
      }),
    );
    expect(resA.status).toBe(201);
    const salonA = (await resA.json()) as {
      organization: { id: string; slug: string };
      initialLocation: { id: string; slug: string };
      ownerInvitation: { id: string; email: string };
      inviteToken: string;
    };

    // Slug duplicado é bloqueado (evita duplicidade/órfãos)
    const dupRes = await adminProvisionSalonRoute(
      new Request("http://localhost:3000/api/admin/salons", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: adminCookie,
        },
        body: JSON.stringify({
          organizationName: "Salão Alfa Duplicado",
          organizationSlug: "salao-alfa",
          initialLocationName: "Unidade 1",
          initialLocationSlug: "u1",
          ownerEmail: "outro@exemplo.local",
        }),
      }),
    );
    expect(dupRes.status).toBe(409);

    // 2) Provisionamento do Salão B
    const salonB = await provisionSalon(adminActor, {
      organizationName: "Salão Beta",
      organizationSlug: "salao-beta",
      initialLocationName: "Sede Beta",
      initialLocationSlug: "sede",
      initialLocationTimezone: "America/Cuiaba",
      ownerEmail: "dono.b@exemplo.local",
      expiresInHours: 48,
    });

    // 3) Superadmin NÃO tem acesso operacional aos salões nem a dados de equipe por padrão
    const superToOrgA = await getOrgRoute(
      new Request("http://localhost:3000/api/organizations/salao-alfa", {
        headers: { cookie: adminCookie },
      }),
      { params: Promise.resolve({ organizationSlug: "salao-alfa" }) },
    );
    expect(superToOrgA.status).toBe(403);

    const superToLocA = await getLocationRoute(
      new Request(
        "http://localhost:3000/api/organizations/salao-alfa/locations/matriz",
        { headers: { cookie: adminCookie } },
      ),
      {
        params: Promise.resolve({
          organizationSlug: "salao-alfa",
          locationSlug: "matriz",
        }),
      },
    );
    expect(superToLocA.status).toBe(403);

    const superToMembersA = await listLocationMembersRoute(
      new Request(
        "http://localhost:3000/api/organizations/salao-alfa/locations/matriz/memberships",
        { headers: { cookie: adminCookie } },
      ),
      {
        params: Promise.resolve({
          organizationSlug: "salao-alfa",
          locationSlug: "matriz",
        }),
      },
    );
    expect(superToMembersA.status).toBe(403);

    // 4) Proprietário A e Proprietário B aceitam seus convites
    const acceptA = await acceptInvitationByToken({
      rawToken: salonA.inviteToken,
      body: {
        mode: "new_account",
        name: "Ana Proprietária A",
        password: "OwnerAPassword#2026",
      },
      sessionActor: null,
    });
    expect(acceptA.accepted).toBe(true);
    expect(acceptA.destinationPath).toBe("/app/o/salao-alfa");

    // Reutilização do convite do proprietário A é bloqueada
    await expect(
      acceptInvitationByToken({
        rawToken: salonA.inviteToken,
        body: {
          mode: "new_account",
          name: "Replay",
          password: "ReplayPassword#2026",
        },
        sessionActor: null,
      }),
    ).rejects.toMatchObject({ code: "INVITATION_INVALID" });

    const acceptB = await acceptInvitationByToken({
      rawToken: salonB.inviteToken,
      body: {
        mode: "new_account",
        name: "Bruno Proprietário B",
        password: "OwnerBPassword#2026",
      },
      sessionActor: null,
    });
    expect(acceptB.accepted).toBe(true);

    // Proprietário A NUNCA recebe acesso de superadmin global
    const ownerACookie = await signInAndGetCookie(
      "dono.a@exemplo.local",
      "OwnerAPassword#2026",
    );
    const ownerAActor = (await getServerSession(
      new Headers({ cookie: ownerACookie }),
    ))!;
    const ownerAContexts = await listAuthorizedContextsForUser(
      ownerAActor.userId,
    );
    expect(ownerAContexts.isPlatformSuperadmin).toBe(false);
    expect(ownerAContexts.organizations.map((o) => o.organizationSlug)).toEqual([
      "salao-alfa",
    ]);
    expect(ownerAContexts.locations.map((l) => l.locationSlug)).toEqual([
      "matriz",
    ]);

    // Proprietário A é NEGADO em todas as rotas globais /api/admin/**
    const ownerToAdminList = await adminListSalonsRoute(
      new Request("http://localhost:3000/api/admin/salons", {
        headers: { cookie: ownerACookie },
      }),
    );
    expect(ownerToAdminList.status).toBe(403);

    const ownerToAdminCreate = await adminProvisionSalonRoute(
      new Request("http://localhost:3000/api/admin/salons", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerACookie },
        body: JSON.stringify({
          organizationName: "Salão Invasor",
          organizationSlug: "salao-invasor",
          initialLocationName: "U1",
          initialLocationSlug: "u1",
          ownerEmail: "x@exemplo.local",
        }),
      }),
    );
    expect(ownerToAdminCreate.status).toBe(403);

    const ownerToAdminDetail = await adminSalonDetailRoute(
      new Request(
        `http://localhost:3000/api/admin/salons/${salonB.organization.id}`,
        { headers: { cookie: ownerACookie } },
      ),
      { params: Promise.resolve({ organizationId: salonB.organization.id }) },
    );
    expect(ownerToAdminDetail.status).toBe(403);

    const ownerToAdminAudit = await adminAuditRoute(
      new Request("http://localhost:3000/api/admin/audit", {
        headers: { cookie: ownerACookie },
      }),
    );
    expect(ownerToAdminAudit.status).toBe(403);

    // 5) Proprietário A cria nova unidade em A (201), mas é NEGADO em B (403)
    const createUnitA = await createOrgLocationRoute(
      new Request("http://localhost:3000/api/organizations/salao-alfa/locations", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerACookie },
        body: JSON.stringify({
          name: "Filial Jardins",
          slug: "jardins",
          timezone: "America/Cuiaba",
        }),
      }),
      { params: Promise.resolve({ organizationSlug: "salao-alfa" }) },
    );
    expect(createUnitA.status).toBe(201);

    const createUnitBAsA = await createOrgLocationRoute(
      new Request("http://localhost:3000/api/organizations/salao-beta/locations", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerACookie },
        body: JSON.stringify({
          name: "Filial Invasora",
          slug: "invasora",
          timezone: "America/Cuiaba",
        }),
      }),
      { params: Promise.resolve({ organizationSlug: "salao-beta" }) },
    );
    expect(createUnitBAsA.status).toBe(403);

    // Proprietário A não vê nem opera Salão B
    const ownerAToOrgB = await getOrgRoute(
      new Request("http://localhost:3000/api/organizations/salao-beta", {
        headers: { cookie: ownerACookie },
      }),
      { params: Promise.resolve({ organizationSlug: "salao-beta" }) },
    );
    expect(ownerAToOrgB.status).toBe(403);

    // Proprietário A convida Gestor em A (sucesso)
    const gestorInvite = await createLocationInvitation({
      actor: ownerAActor,
      organizationSlug: "salao-alfa",
      locationSlug: "jardins",
      input: { email: "gestor.a@exemplo.local", roleCode: "gestor" },
    });
    expect(gestorInvite.invitation.roleCode).toBe("gestor");
  });

  it("valida reenvio/revogação/expiração de convite de proprietário, conta existente em dois salões sem herança e suspensão isolada", async () => {
    await bootstrapPlatformSuperadmin({
      name: "Admin Plataforma",
      email: "admin@exemplo.local",
      password: "AdminPassword#2026",
    });
    const adminCookie = await signInAndGetCookie(
      "admin@exemplo.local",
      "AdminPassword#2026",
    );
    const adminActor = (await getServerSession(
      new Headers({ cookie: adminCookie }),
    ))!;

    const salonA = await provisionSalon(adminActor, {
      organizationName: "Salão Alfa",
      organizationSlug: "salao-alfa",
      initialLocationName: "Matriz Alfa",
      initialLocationSlug: "matriz",
      initialLocationTimezone: "America/Cuiaba",
      ownerEmail: "owner.a@exemplo.local",
      expiresInHours: 48,
    });
    const salonB = await provisionSalon(adminActor, {
      organizationName: "Salão Beta",
      organizationSlug: "salao-beta",
      initialLocationName: "Sede Beta",
      initialLocationSlug: "sede",
      initialLocationTimezone: "America/Cuiaba",
      ownerEmail: "multi.pessoa@exemplo.local",
      expiresInHours: 48,
    });

    // 1) Reenvio revoga convite anterior pendente de proprietário A
    const reissuedRes = await adminReissueInviteRoute(
      new Request(
        `http://localhost:3000/api/admin/salons/${salonA.organization.id}/invitations`,
        {
          method: "POST",
          headers: { "content-type": "application/json", cookie: adminCookie },
          body: JSON.stringify({
            email: "owner.a@exemplo.local",
            expiresInHours: 24,
          }),
        },
      ),
      { params: Promise.resolve({ organizationId: salonA.organization.id }) },
    );
    expect(reissuedRes.status).toBe(201);
    const reissued = (await reissuedRes.json()) as {
      invitation: { id: string };
      inviteToken: string;
    };

    // Token original de Salão A foi revogado automaticamente no reenvio
    await expect(
      acceptInvitationByToken({
        rawToken: salonA.inviteToken,
        body: {
          mode: "new_account",
          name: "Dono A",
          password: "DonoAPassword#2026",
        },
        sessionActor: null,
      }),
    ).rejects.toMatchObject({ code: "INVITATION_INVALID" });

    // Revogação explícita via API impede uso do convite
    const revokeRes = await adminRevokeInviteRoute(
      new Request(
        `http://localhost:3000/api/admin/salons/${salonA.organization.id}/invitations/${reissued.invitation.id}/revoke`,
        {
          method: "POST",
          headers: { cookie: adminCookie },
        },
      ),
      {
        params: Promise.resolve({
          organizationId: salonA.organization.id,
          invitationId: reissued.invitation.id,
        }),
      },
    );
    expect(revokeRes.status).toBe(200);

    await expect(
      acceptInvitationByToken({
        rawToken: reissued.inviteToken,
        body: {
          mode: "new_account",
          name: "Dono A",
          password: "DonoAPassword#2026",
        },
        sessionActor: null,
      }),
    ).rejects.toMatchObject({ code: "INVITATION_INVALID" });

    // Reemite mais uma vez e testa expiração
    const expInvite = await reissueOwnerInvitation(
      adminActor,
      salonA.organization.id,
      { email: "owner.a@exemplo.local", expiresInHours: 1 },
    );
    const db = getDb();
    await db
      .update(invitations)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(invitations.id, expInvite.invitation.id));

    await expect(
      acceptInvitationByToken({
        rawToken: expInvite.inviteToken,
        body: {
          mode: "new_account",
          name: "Dono A",
          password: "DonoAPassword#2026",
        },
        sessionActor: null,
      }),
    ).rejects.toMatchObject({ code: "INVITATION_INVALID" });

    // Reemite válido para Proprietário A e conclui aceite
    const finalInviteA = await reissueOwnerInvitation(
      adminActor,
      salonA.organization.id,
      { email: "owner.a@exemplo.local", expiresInHours: 24 },
    );
    await acceptInvitationByToken({
      rawToken: finalInviteA.inviteToken,
      body: {
        mode: "new_account",
        name: "Dono A",
        password: "DonoAPassword#2026",
      },
      sessionActor: null,
    });
    const ownerACookie = await signInAndGetCookie(
      "owner.a@exemplo.local",
      "DonoAPassword#2026",
    );
    const ownerAActor = (await getServerSession(
      new Headers({ cookie: ownerACookie }),
    ))!;

    // 2) Conta já existente: `multi.pessoa@exemplo.local` começa como RECEPCIONISTA no Salão A
    const recepInviteA = await createLocationInvitation({
      actor: ownerAActor,
      organizationSlug: "salao-alfa",
      locationSlug: "matriz",
      input: {
        email: "multi.pessoa@exemplo.local",
        roleCode: "recepcionista",
      },
    });
    await acceptInvitationByToken({
      rawToken: recepInviteA.inviteToken,
      body: {
        mode: "new_account",
        name: "Carla Multi",
        password: "CarlaPassword#2026",
      },
      sessionActor: null,
    });

    const usersCountBefore = (await db.select().from(userTable)).length;
    const carlaCookie = await signInAndGetCookie(
      "multi.pessoa@exemplo.local",
      "CarlaPassword#2026",
    );
    const carlaActor = (await getServerSession(
      new Headers({ cookie: carlaCookie }),
    ))!;

    // Carla aceita convite de PROPRIETÁRIA no Salão B com a MESMA conta (sem duplicar identidade!)
    const acceptExistingB = await acceptInvitationByToken({
      rawToken: salonB.inviteToken,
      body: { mode: "existing_account" },
      sessionActor: carlaActor,
    });
    expect(acceptExistingB.accepted).toBe(true);
    expect(acceptExistingB.createdNewAccount).toBe(false);
    expect((await db.select().from(userTable)).length).toBe(usersCountBefore);

    // Carla tem contextos em A e B -> seletor múltiplo, SEM herdar permissões de B em A!
    const carlaContexts = await listAuthorizedContextsForUser(carlaActor.userId);
    expect(carlaContexts.resolution.kind).toBe("multiple");
    expect(carlaContexts.locations).toHaveLength(2);
    expect(carlaContexts.organizations.map((o) => o.organizationSlug)).toEqual([
      "salao-beta",
    ]);

    // Em B (Proprietária): ALLOWED org:view; Em A (Recepcionista): DENIED org:view!
    const carlaOrgB = await getOrgRoute(
      new Request("http://localhost:3000/api/organizations/salao-beta", {
        headers: { cookie: carlaCookie },
      }),
      { params: Promise.resolve({ organizationSlug: "salao-beta" }) },
    );
    expect(carlaOrgB.status).toBe(200);

    const carlaOrgA = await getOrgRoute(
      new Request("http://localhost:3000/api/organizations/salao-alfa", {
        headers: { cookie: carlaCookie },
      }),
      { params: Promise.resolve({ organizationSlug: "salao-alfa" }) },
    );
    expect(carlaOrgA.status).toBe(403);

    // 3) Suspensão do Salão A bloqueia Salão A, mas NÃO bloqueia conta da Carla no Salão B!
    const suspendRes = await adminSalonStatusRoute(
      new Request(
        `http://localhost:3000/api/admin/salons/${salonA.organization.id}/status`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json", cookie: adminCookie },
          body: JSON.stringify({ status: "suspended" }),
        },
      ),
      { params: Promise.resolve({ organizationId: salonA.organization.id }) },
    );
    expect(suspendRes.status).toBe(200);

    // Acesso de Carla à unidade de A agora é 403
    const carlaLocAWhileSuspended = await getLocationRoute(
      new Request(
        "http://localhost:3000/api/organizations/salao-alfa/locations/matriz",
        { headers: { cookie: carlaCookie } },
      ),
      {
        params: Promise.resolve({
          organizationSlug: "salao-alfa",
          locationSlug: "matriz",
        }),
      },
    );
    expect(carlaLocAWhileSuspended.status).toBe(403);

    // Acesso de Carla ao Salão B continua 200 e sua conta continua 'active'
    const carlaLocBWhileASuspended = await getLocationRoute(
      new Request(
        "http://localhost:3000/api/organizations/salao-beta/locations/sede",
        { headers: { cookie: carlaCookie } },
      ),
      {
        params: Promise.resolve({
          organizationSlug: "salao-beta",
          locationSlug: "sede",
        }),
      },
    );
    expect(carlaLocBWhileASuspended.status).toBe(200);

    const carlaContextsWhileASuspended = await listAuthorizedContextsForUser(
      carlaActor.userId,
    );
    expect(
      carlaContextsWhileASuspended.locations.map((l) => l.organizationSlug),
    ).toEqual(["salao-beta"]);

    // 4) Reativação do Salão A restaura acesso sem perda de dados
    await updateOrganizationStatus(adminActor, salonA.organization.id, {
      status: "active",
    });
    const carlaLocAAfterReactivation = await getLocationRoute(
      new Request(
        "http://localhost:3000/api/organizations/salao-alfa/locations/matriz",
        { headers: { cookie: carlaCookie } },
      ),
      {
        params: Promise.resolve({
          organizationSlug: "salao-alfa",
          locationSlug: "matriz",
        }),
      },
    );
    expect(carlaLocAAfterReactivation.status).toBe(200);

    // 5) Confirma que nenhum superadmin indevido foi criado
    const activeAdmins = await db
      .select()
      .from(platformAdmins)
      .where(eq(platformAdmins.status, "active"));
    expect(activeAdmins).toHaveLength(1);
    expect(activeAdmins[0]?.userId).toBe(adminActor.userId);
  });
});

import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as getContextsRoute } from "@/app/api/contexts/route";
import { GET as getOrgRoute } from "@/app/api/organizations/[organizationSlug]/route";
import { GET as getLocationRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/route";
import {
  GET as listInvitesRoute,
  POST as createInviteRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/invitations/route";
import { POST as revokeInviteRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/invitations/[invitationId]/revoke/route";
import { POST as revokeMembershipRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/memberships/[membershipId]/revoke/route";
import { closeDb, getDb } from "@/db";
import {
  account as accountTable,
  auditEvents,
  invitations,
  locations,
  memberships,
  organizations,
  roleAssignments,
  user as userTable,
} from "@/db/schema";
import { signInWithEmailPassword } from "@/modules/auth/service";
import { getServerSession } from "@/modules/auth/session";
import {
  requireLocationAccess,
  requireLocationAccessById,
} from "@/modules/authorization/service";
import { listAuthorizedContextsForUser } from "@/modules/contexts/service";
import {
  acceptInvitationByToken,
  createLocationInvitation,
  revokeLocationInvitation,
} from "@/modules/invitations/service";
import {
  listLocationMemberships,
  revokeLocationMembership,
} from "@/modules/memberships/service";
import {
  extractCookieHeaderFromSetCookie,
  resetAndMigrateTestDatabase,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";

type MultiTenantFixture = {
  orgA: { id: string; slug: string };
  orgB: { id: string; slug: string };
  locA1: { id: string; slug: string };
  locA2: { id: string; slug: string };
  locB1: { id: string; slug: string };
  users: {
    ownerA: { id: string; email: string; cookie: string };
    gestorA1: { id: string; email: string; cookie: string };
    recepA1: { id: string; email: string; cookie: string; membershipId: string };
    profA2: { id: string; email: string; cookie: string; membershipId: string };
    multiOrg: { id: string; email: string; cookie: string };
    noContext: { id: string; email: string; cookie: string };
  };
};

async function seedMultiTenantFixture(): Promise<MultiTenantFixture> {
  const db = getDb();
  const password = "FixturePassword#2026";
  const passwordHash = await hashPassword(password);
  const now = new Date();

  const [orgA] = await db
    .insert(organizations)
    .values({ name: "Salão Aurora", slug: "salao-aurora", status: "active" })
    .returning();
  const [orgB] = await db
    .insert(organizations)
    .values({ name: "Studio Brisa", slug: "studio-brisa", status: "active" })
    .returning();

  const [locA1] = await db
    .insert(locations)
    .values({
      organizationId: orgA!.id,
      name: "Unidade Centro",
      slug: "centro",
      timezone: "America/Cuiaba",
      status: "active",
    })
    .returning();
  const [locA2] = await db
    .insert(locations)
    .values({
      organizationId: orgA!.id,
      name: "Unidade Jardins",
      slug: "jardins",
      timezone: "America/Cuiaba",
      status: "active",
    })
    .returning();
  const [locB1] = await db
    .insert(locations)
    .values({
      organizationId: orgB!.id,
      name: "Unidade Norte",
      slug: "norte",
      timezone: "America/Cuiaba",
      status: "active",
    })
    .returning();

  const createUser = async (name: string, email: string) => {
    const id = crypto.randomUUID();
    await db.insert(userTable).values({
      id,
      name,
      email,
      emailVerified: true,
      accountStatus: "active",
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(accountTable).values({
      id: crypto.randomUUID(),
      accountId: id,
      providerId: "credential",
      userId: id,
      password: passwordHash,
      createdAt: now,
      updatedAt: now,
    });
    return { id, email };
  };

  const grant = async (
    userId: string,
    organizationId: string,
    locationId: string | null,
    roleCode: "proprietario" | "gestor" | "recepcionista" | "profissional",
    grantedByUserId: string,
  ) => {
    const [m] = await db
      .insert(memberships)
      .values({
        userId,
        organizationId,
        locationId,
        scopeType: locationId ? "location" : "organization",
        status: "active",
      })
      .returning();
    await db.insert(roleAssignments).values({
      organizationId,
      locationId,
      membershipId: m!.id,
      roleCode,
      status: "active",
      grantedByUserId,
    });
    return m!.id;
  };

  const ownerA = await createUser("Clara Proprietária", "owner.a@exemplo.local");
  const gestorA1 = await createUser("Rafael Gestor A1", "gestor.a1@exemplo.local");
  const recepA1 = await createUser("Beatriz Recepção A1", "recep.a1@exemplo.local");
  const profA2 = await createUser("Lúcia Profissional A2", "prof.a2@exemplo.local");
  const multiOrg = await createUser("Eduardo Multi", "multi@exemplo.local");
  const noContext = await createUser("Camila Sem Vínculo", "zero@exemplo.local");

  await grant(ownerA.id, orgA!.id, null, "proprietario", ownerA.id);
  await grant(ownerA.id, orgA!.id, locA1!.id, "proprietario", ownerA.id);
  await grant(ownerA.id, orgA!.id, locA2!.id, "proprietario", ownerA.id);

  await grant(gestorA1.id, orgA!.id, locA1!.id, "gestor", ownerA.id);
  const recepA1MembershipId = await grant(
    recepA1.id,
    orgA!.id,
    locA1!.id,
    "recepcionista",
    ownerA.id,
  );
  const profA2MembershipId = await grant(
    profA2.id,
    orgA!.id,
    locA2!.id,
    "profissional",
    ownerA.id,
  );

  await grant(multiOrg.id, orgA!.id, locA1!.id, "gestor", ownerA.id);
  await grant(multiOrg.id, orgB!.id, locB1!.id, "proprietario", multiOrg.id);
  await grant(multiOrg.id, orgB!.id, null, "proprietario", multiOrg.id);

  let ipCounter = 1;
  const login = async (email: string) => {
    const res = await signInWithEmailPassword(
      { email, password },
      new Headers({ "x-forwarded-for": `10.10.0.${ipCounter++}` }),
    );
    return extractCookieHeaderFromSetCookie(res.responseHeaders);
  };

  return {
    orgA: { id: orgA!.id, slug: orgA!.slug },
    orgB: { id: orgB!.id, slug: orgB!.slug },
    locA1: { id: locA1!.id, slug: locA1!.slug },
    locA2: { id: locA2!.id, slug: locA2!.slug },
    locB1: { id: locB1!.id, slug: locB1!.slug },
    users: {
      ownerA: { ...ownerA, cookie: await login(ownerA.email) },
      gestorA1: { ...gestorA1, cookie: await login(gestorA1.email) },
      recepA1: {
        ...recepA1,
        cookie: await login(recepA1.email),
        membershipId: recepA1MembershipId,
      },
      profA2: {
        ...profA2,
        cookie: await login(profA2.email),
        membershipId: profA2MembershipId,
      },
      multiOrg: { ...multiOrg, cookie: await login(multiOrg.email) },
      noContext: { ...noContext, cookie: await login(noContext.email) },
    },
  };
}

describe("Multi-tenant (2 organizações, 3 unidades), contextos 0/1/N, convites e isolamento", () => {
  beforeAll(async () => {
    await resetAndMigrateTestDatabase();
  });

  beforeEach(async () => {
    await truncateOperationalTables();
  });

  afterAll(async () => {
    await closeDb();
  });

  it("resolve corretamente 0, 1 e N contextos via serviço e API", async () => {
    const fx = await seedMultiTenantFixture();

    // 0 contextos
    const zero = await listAuthorizedContextsForUser(fx.users.noContext.id);
    expect(zero.locations).toHaveLength(0);
    expect(zero.organizations).toHaveLength(0);
    expect(zero.resolution).toEqual({ kind: "none" });

    // 1 contexto -> entra direto na unidade única
    const single = await listAuthorizedContextsForUser(fx.users.gestorA1.id);
    expect(single.locations).toHaveLength(1);
    expect(single.resolution.kind).toBe("single_location");
    if (single.resolution.kind === "single_location") {
      expect(single.resolution.href).toBe("/app/o/salao-aurora/u/centro");
    }

    // N contextos (2 organizações diferentes) -> seletor de contextos
    const multi = await listAuthorizedContextsForUser(fx.users.multiOrg.id);
    expect(multi.locations).toHaveLength(2);
    expect(multi.organizations).toHaveLength(1);
    expect(multi.resolution).toEqual({ kind: "multiple", href: "/app/contextos" });

    // API /api/contexts exige autenticação (401 sem cookie) e retorna contextos do usuário autenticado
    const unauthRes = await getContextsRoute(
      new Request("http://localhost:3000/api/contexts"),
    );
    expect(unauthRes.status).toBe(401);

    const authRes = await getContextsRoute(
      new Request("http://localhost:3000/api/contexts", {
        headers: { cookie: fx.users.multiOrg.cookie },
      }),
    );
    expect(authRes.status).toBe(200);
    const payload = (await authRes.json()) as {
      locations: Array<{ locationSlug: string }>;
      resolution: { kind: string };
    };
    expect(payload.locations.map((l) => l.locationSlug).sort()).toEqual([
      "centro",
      "norte",
    ]);
    expect(payload.resolution.kind).toBe("multiple");
  });

  it("bloqueia Gestor A1 na Unidade A2 (mesma org), na Org B e na visão organizacional via URL/ID/API", async () => {
    const fx = await seedMultiTenantFixture();

    // Permitido na unidade A1
    const okA1 = await getLocationRoute(
      new Request(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro",
        { headers: { cookie: fx.users.gestorA1.cookie } },
      ),
      {
        params: Promise.resolve({
          organizationSlug: "salao-aurora",
          locationSlug: "centro",
        }),
      },
    );
    expect(okA1.status).toBe(200);

    // Negado na unidade A2 (mesma organização, outra unidade) via API
    const deniedA2 = await getLocationRoute(
      new Request(
        "http://localhost:3000/api/organizations/salao-aurora/locations/jardins",
        { headers: { cookie: fx.users.gestorA1.cookie } },
      ),
      {
        params: Promise.resolve({
          organizationSlug: "salao-aurora",
          locationSlug: "jardins",
        }),
      },
    );
    expect(deniedA2.status).toBe(403);

    // Negado na unidade A2 via acesso direto por UUID
    await expect(
      requireLocationAccessById({
        userId: fx.users.gestorA1.id,
        organizationId: fx.orgA.id,
        locationId: fx.locA2.id,
        requiredPermission: "operations:view",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

    // Negado na Org B / Unidade Norte (cross-tenant) via API e serviço
    const deniedB1 = await getLocationRoute(
      new Request(
        "http://localhost:3000/api/organizations/studio-brisa/locations/norte",
        { headers: { cookie: fx.users.gestorA1.cookie } },
      ),
      {
        params: Promise.resolve({
          organizationSlug: "studio-brisa",
          locationSlug: "norte",
        }),
      },
    );
    expect(deniedB1.status).toBe(403);

    // Negado na visão organizacional da própria Org A (Gestor não assume Proprietário)
    const deniedOrgView = await getOrgRoute(
      new Request("http://localhost:3000/api/organizations/salao-aurora", {
        headers: { cookie: fx.users.gestorA1.cookie },
      }),
      { params: Promise.resolve({ organizationSlug: "salao-aurora" }) },
    );
    expect(deniedOrgView.status).toBe(403);

    // Proprietária A acessa visão da Org A, mas é negada na Org B
    const ownerOrgA = await getOrgRoute(
      new Request("http://localhost:3000/api/organizations/salao-aurora", {
        headers: { cookie: fx.users.ownerA.cookie },
      }),
      { params: Promise.resolve({ organizationSlug: "salao-aurora" }) },
    );
    expect(ownerOrgA.status).toBe(200);

    const ownerOrgB = await getOrgRoute(
      new Request("http://localhost:3000/api/organizations/studio-brisa", {
        headers: { cookie: fx.users.ownerA.cookie },
      }),
      { params: Promise.resolve({ organizationSlug: "studio-brisa" }) },
    );
    expect(ownerOrgB.status).toBe(403);

    // Escrita cruzada negada: Gestor A1 tentando criar convite na unidade A2
    const crossWrite = await createInviteRoute(
      new Request(
        "http://localhost:3000/api/organizations/salao-aurora/locations/jardins/invitations",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: fx.users.gestorA1.cookie,
          },
          body: JSON.stringify({
            email: "novo@exemplo.local",
            roleCode: "recepcionista",
          }),
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: "salao-aurora",
          locationSlug: "jardins",
        }),
      },
    );
    expect(crossWrite.status).toBe(403);
  });

  it("impede ampliação de papéis, IDOR cruzado e operações administrativas por recepcionista/profissional", async () => {
    const fx = await seedMultiTenantFixture();
    const ownerActor = (await getServerSession(
      new Headers({ cookie: fx.users.ownerA.cookie }),
    ))!;

    // Gestor A1 tenta convidar proprietário ou gestor -> negado (403)
    for (const forbiddenRole of ["proprietario", "gestor"] as const) {
      const res = await createInviteRoute(
        new Request(
          "http://localhost:3000/api/organizations/salao-aurora/locations/centro/invitations",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie: fx.users.gestorA1.cookie,
            },
            body: JSON.stringify({
              email: `escalacao.${forbiddenRole}@exemplo.local`,
              roleCode: forbiddenRole,
            }),
          },
        ),
        {
          params: Promise.resolve({
            organizationSlug: "salao-aurora",
            locationSlug: "centro",
          }),
        },
      );
      expect(res.status).toBe(403);
    }

    // Recepcionista não vê nem emite convites
    const recepListInvites = await listInvitesRoute(
      new Request(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/invitations",
        { headers: { cookie: fx.users.recepA1.cookie } },
      ),
      {
        params: Promise.resolve({
          organizationSlug: "salao-aurora",
          locationSlug: "centro",
        }),
      },
    );
    expect(recepListInvites.status).toBe(403);

    // IDOR cruzado: Proprietária cria convite em Jardins (A2); Gestor A1 tenta revogar pela URL do Centro (A1) -> negado (404)
    const inviteInA2 = await createLocationInvitation({
      actor: ownerActor,
      organizationSlug: "salao-aurora",
      locationSlug: "jardins",
      input: { email: "convidada.a2@exemplo.local", roleCode: "recepcionista" },
    });

    const idorRevokeInvite = await revokeInviteRoute(
      new Request(
        `http://localhost:3000/api/organizations/salao-aurora/locations/centro/invitations/${inviteInA2.invitation.id}/revoke`,
        {
          method: "POST",
          headers: { cookie: fx.users.gestorA1.cookie },
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: "salao-aurora",
          locationSlug: "centro",
          invitationId: inviteInA2.invitation.id,
        }),
      },
    );
    expect(idorRevokeInvite.status).toBe(404);

    // IDOR cruzado de vínculo: Gestor A1 tenta revogar vínculo de Profissional da unidade Jardins (A2) pela URL do Centro (A1)
    const idorRevokeMember = await revokeMembershipRoute(
      new Request(
        `http://localhost:3000/api/organizations/salao-aurora/locations/centro/memberships/${fx.users.profA2.membershipId}/revoke`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: fx.users.gestorA1.cookie,
          },
          body: JSON.stringify({ revokeSessions: true }),
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: "salao-aurora",
          locationSlug: "centro",
          membershipId: fx.users.profA2.membershipId,
        }),
      },
    );
    expect(idorRevokeMember.status).toBe(404);

    // Gestor A1 não pode revogar Proprietária na unidade Centro
    const centroMembers = await listLocationMemberships({
      actor: ownerActor,
      organizationSlug: "salao-aurora",
      locationSlug: "centro",
    });
    const ownerCentroMembership = centroMembers.find(
      (m) => m.userId === fx.users.ownerA.id,
    )!;
    const gestorActor = (await getServerSession(
      new Headers({ cookie: fx.users.gestorA1.cookie }),
    ))!;

    await expect(
      revokeLocationMembership({
        actor: gestorActor,
        organizationSlug: "salao-aurora",
        locationSlug: "centro",
        membershipId: ownerCentroMembership.membershipId,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
  });

  it("executa ciclo completo de convites (conta existente, nova conta, expirado, revogado e reutilizado) e revogação imediata de vínculo", async () => {
    const fx = await seedMultiTenantFixture();
    const ownerActor = (await getServerSession(
      new Headers({ cookie: fx.users.ownerA.cookie }),
    ))!;
    const db = getDb();

    // 1) Convite aceito por CONTA EXISTENTE (Gestor A1 convidado para Jardins A2 sem duplicar conta)
    const usersBefore = await db.select().from(userTable);
    const inviteForExisting = await createLocationInvitation({
      actor: ownerActor,
      organizationSlug: "salao-aurora",
      locationSlug: "jardins",
      input: {
        email: "  GESTOR.A1@EXEMPLO.LOCAL ",
        roleCode: "gestor",
      },
    });

    // Outro usuário autenticado tentando aceitar convite alheio -> negado
    const wrongActor = (await getServerSession(
      new Headers({ cookie: fx.users.recepA1.cookie }),
    ))!;
    await expect(
      acceptInvitationByToken({
        rawToken: inviteForExisting.inviteToken,
        body: { mode: "existing_account" },
        sessionActor: wrongActor,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Tentar criar nova conta com e-mail já existente -> CONFLICT
    await expect(
      acceptInvitationByToken({
        rawToken: inviteForExisting.inviteToken,
        body: {
          mode: "new_account",
          name: "Duplicado",
          password: "SenhaNova#2026",
        },
        sessionActor: null,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    // Aceite legítimo com a conta existente autenticada
    const gestorActor = (await getServerSession(
      new Headers({ cookie: fx.users.gestorA1.cookie }),
    ))!;
    const acceptedExisting = await acceptInvitationByToken({
      rawToken: inviteForExisting.inviteToken,
      body: { mode: "existing_account" },
      sessionActor: gestorActor,
    });
    expect(acceptedExisting.accepted).toBe(true);
    expect(acceptedExisting.createdNewAccount).toBe(false);
    expect(acceptedExisting.destinationPath).toBe(
      "/app/o/salao-aurora/u/jardins",
    );

    const usersAfterExisting = await db.select().from(userTable);
    expect(usersAfterExisting).toHaveLength(usersBefore.length);

    // Gestor A1 agora tem N=2 contextos e acesso a Jardins!
    const gestorContexts = await listAuthorizedContextsForUser(
      fx.users.gestorA1.id,
    );
    expect(gestorContexts.locations).toHaveLength(2);
    expect(gestorContexts.resolution.kind).toBe("multiple");

    // Reutilização do mesmo convite é negada
    await expect(
      acceptInvitationByToken({
        rawToken: inviteForExisting.inviteToken,
        body: { mode: "existing_account" },
        sessionActor: gestorActor,
      }),
    ).rejects.toMatchObject({ code: "INVITATION_INVALID" });

    // 2) Convite aceito por NOVA CONTA (sem cadastro público aberto)
    const inviteNew = await createLocationInvitation({
      actor: ownerActor,
      organizationSlug: "salao-aurora",
      locationSlug: "centro",
      input: {
        email: "nova.recep@exemplo.local",
        roleCode: "recepcionista",
      },
    });
    const acceptedNew = await acceptInvitationByToken({
      rawToken: inviteNew.inviteToken,
      body: {
        mode: "new_account",
        name: "Sofia Nova",
        password: "SenhaConvidada#2026",
      },
      sessionActor: null,
    });
    expect(acceptedNew.createdNewAccount).toBe(true);

    // Nova conta consegue fazer login e acessar a unidade
    const newLogin = await signInWithEmailPassword(
      { email: "nova.recep@exemplo.local", password: "SenhaConvidada#2026" },
      new Headers({ "x-forwarded-for": "10.20.0.1" }),
    );
    expect(newLogin.ok).toBe(true);

    // 3) Convite expirado negado
    const inviteExpired = await createLocationInvitation({
      actor: ownerActor,
      organizationSlug: "salao-aurora",
      locationSlug: "centro",
      input: { email: "expirado@exemplo.local", roleCode: "recepcionista" },
    });
    await db
      .update(invitations)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(invitations.id, inviteExpired.invitation.id));

    await expect(
      acceptInvitationByToken({
        rawToken: inviteExpired.inviteToken,
        body: {
          mode: "new_account",
          name: "Expirado",
          password: "SenhaExpirada#2026",
        },
        sessionActor: null,
      }),
    ).rejects.toMatchObject({ code: "INVITATION_INVALID" });

    // 4) Convite revogado negado
    const inviteRevoked = await createLocationInvitation({
      actor: ownerActor,
      organizationSlug: "salao-aurora",
      locationSlug: "centro",
      input: { email: "revogado@exemplo.local", roleCode: "recepcionista" },
    });
    await revokeLocationInvitation({
      actor: ownerActor,
      organizationSlug: "salao-aurora",
      locationSlug: "centro",
      invitationId: inviteRevoked.invitation.id,
    });

    await expect(
      acceptInvitationByToken({
        rawToken: inviteRevoked.inviteToken,
        body: {
          mode: "new_account",
          name: "Revogado",
          password: "SenhaRevogada#2026",
        },
        sessionActor: null,
      }),
    ).rejects.toMatchObject({ code: "INVITATION_INVALID" });

    // 5) Revogação de vínculo tem efeito imediato na próxima requisição
    await revokeLocationMembership({
      actor: ownerActor,
      organizationSlug: "salao-aurora",
      locationSlug: "centro",
      membershipId: fx.users.recepA1.membershipId,
      input: { revokeSessions: false },
    });

    await expect(
      requireLocationAccess({
        userId: fx.users.recepA1.id,
        organizationSlug: "salao-aurora",
        locationSlug: "centro",
        requiredPermission: "operations:view",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

    // Confirma que tokens de convite nunca aparecem na auditoria
    const allAudits = await db.select().from(auditEvents);
    const serialized = JSON.stringify(allAudits);
    expect(serialized).not.toContain(inviteForExisting.inviteToken);
    expect(serialized).not.toContain(inviteNew.inviteToken);
    expect(serialized).not.toContain("SenhaConvidada#2026");
  });
});

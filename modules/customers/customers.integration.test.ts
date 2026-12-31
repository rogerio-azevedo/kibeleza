import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  GET as listCustomersRoute,
  POST as createCustomerRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/customers/route";
import {
  GET as getCustomerRoute,
  PATCH as updateCustomerRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/customers/[customerId]/route";
import { POST as setCustomerStatusRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/customers/[customerId]/status/route";
import { POST as recordCustomerConsentRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/customers/[customerId]/consents/route";
import { closeDb, getDb } from "@/db";
import {
  account as accountTable,
  auditEvents,
  locations,
  memberships,
  organizations,
  platformAdmins,
  roleAssignments,
  user as userTable,
} from "@/db/schema";
import { signInWithEmailPassword } from "@/modules/auth/service";
import {
  extractCookieHeaderFromSetCookie,
  resetAndMigrateTestDatabase,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";

type CustomersFixture = {
  orgA: { id: string; slug: string };
  orgB: { id: string; slug: string };
  locA1: { id: string; slug: string };
  locA2: { id: string; slug: string };
  locB1: { id: string; slug: string };
  cookies: {
    ownerA: string;
    recepA1: string;
    profA2: string;
    multiOrg: string;
    superadmin: string;
  };
};

async function seedCustomersFixture(): Promise<CustomersFixture> {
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

  const createUserAndSignIn = async (name: string, email: string) => {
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
    const signed = await signInWithEmailPassword(
      {
        email,
        password,
      },
      new Headers({ "x-forwarded-for": "127.0.0.1" }),
    );
    return {
      id,
      cookie: extractCookieHeaderFromSetCookie(signed.responseHeaders),
    };
  };

  const grantLocationRole = async (
    userId: string,
    organizationId: string,
    locationId: string,
    roleCode: "proprietario" | "gestor" | "recepcionista" | "profissional",
  ) => {
    const [m] = await db
      .insert(memberships)
      .values({
        userId,
        organizationId,
        locationId,
        scopeType: "location",
        status: "active",
      })
      .returning();
    await db.insert(roleAssignments).values({
      organizationId,
      locationId,
      membershipId: m!.id,
      roleCode,
      status: "active",
    });
  };

  const ownerA = await createUserAndSignIn(
    "Clara Proprietária",
    "owner.a@exemplo.local",
  );
  await grantLocationRole(ownerA.id, orgA!.id, locA1!.id, "proprietario");
  await grantLocationRole(ownerA.id, orgA!.id, locA2!.id, "proprietario");

  const recepA1 = await createUserAndSignIn(
    "Beatriz Recepção",
    "recep.a1@exemplo.local",
  );
  await grantLocationRole(recepA1.id, orgA!.id, locA1!.id, "recepcionista");

  const profA2 = await createUserAndSignIn(
    "Lúcia Profissional",
    "prof.a2@exemplo.local",
  );
  await grantLocationRole(profA2.id, orgA!.id, locA2!.id, "profissional");

  const multiOrg = await createUserAndSignIn(
    "Eduardo Multi",
    "multi.org@exemplo.local",
  );
  await grantLocationRole(multiOrg.id, orgA!.id, locA1!.id, "gestor");
  await grantLocationRole(multiOrg.id, orgB!.id, locB1!.id, "proprietario");

  const superadmin = await createUserAndSignIn(
    "Admin Plataforma",
    "super.admin@exemplo.local",
  );
  await db.insert(platformAdmins).values({
    userId: superadmin.id,
    role: "superadmin",
    status: "active",
    grantedBy: "test",
  });

  return {
    orgA: { id: orgA!.id, slug: orgA!.slug },
    orgB: { id: orgB!.id, slug: orgB!.slug },
    locA1: { id: locA1!.id, slug: locA1!.slug },
    locA2: { id: locA2!.id, slug: locA2!.slug },
    locB1: { id: locB1!.id, slug: locB1!.slug },
    cookies: {
      ownerA: ownerA.cookie,
      recepA1: recepA1.cookie,
      profA2: profA2.cookie,
      multiOrg: multiOrg.cookie,
      superadmin: superadmin.cookie,
    },
  };
}

function jsonRequest(
  url: string,
  method: "GET" | "POST" | "PATCH",
  cookie?: string,
  body?: unknown,
) {
  const headers = new Headers();
  if (cookie) headers.set("cookie", cookie);
  if (body !== undefined) headers.set("content-type", "application/json");
  return new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe("Fatia 02A — Base de Pessoas e Cadastro de Clientes (multi-tenant, RBAC, duplicidade, concorrência e consentimentos)", () => {
  let fx: CustomersFixture;

  beforeAll(async () => {
    await resetAndMigrateTestDatabase();
  });

  beforeEach(async () => {
    await truncateOperationalTables();
    fx = await seedCustomersFixture();
  });

  afterAll(async () => {
    await closeDb();
  });

  it("permite cadastro rápido na recepção (nome + celular), sem conta de login, com busca sem acento e dígitos", async () => {
    const createRes = await createCustomerRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers",
        "POST",
        fx.cookies.recepA1,
        {
          fullName: "Lúcia Andréa dos Santos",
          phone: "(65) 99988-7766",
          cpf: "012.345.678-90",
          email: "  LUCIA.ANDREA@EXEMPLO.LOCAL  ",
          birthDate: "1992-05-14",
          acquisitionOrigin: "instagram",
          notes: "Prefere atendimento pela manhã.",
          address: {
            cep: "78005000",
            street: "Av. Getúlio Vargas",
            number: "100",
            city: "Cuiabá",
            state: "mt",
          },
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
        }),
      },
    );

    expect(createRes.status).toBe(201);
    const createdBody = await createRes.json();
    expect(createdBody.created).toBe(true);
    expect(createdBody.customer.phoneE164).toBe("+5565999887766");
    expect(createdBody.customer.phoneDisplay).toBe("(65) 99988-7766");
    expect(createdBody.customer.cpfRaw).toBe("01234567890");
    expect(createdBody.customer.cpfDisplay).toBe("012.345.678-90");
    expect(createdBody.customer.email).toBe("lucia.andrea@exemplo.local");
    expect(createdBody.customer.address).toEqual({
      cep: "78005-000",
      street: "Av. Getúlio Vargas",
      number: "100",
      complement: null,
      neighborhood: null,
      city: "Cuiabá",
      state: "MT",
    });
    expect(createdBody.customer.hasLinkedUserAccount).toBe(false);
    expect(createdBody.customer.version).toBe(1);

    // Busca sem acento pelo nome
    const searchByNameRes = await listCustomersRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers?search=lucia+andrea",
        "GET",
        fx.cookies.recepA1,
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
        }),
      },
    );
    expect(searchByNameRes.status).toBe(200);
    const byName = await searchByNameRes.json();
    expect(byName.total).toBe(1);
    expect(byName.items[0].id).toBe(createdBody.customer.id);

    // Busca por dígitos parciais do celular
    const searchByPhoneRes = await listCustomersRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers?search=99988-7766",
        "GET",
        fx.cookies.recepA1,
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
        }),
      },
    );
    const byPhone = await searchByPhoneRes.json();
    expect(byPhone.total).toBe(1);
    expect(byPhone.items[0].id).toBe(createdBody.customer.id);

    // Validação: rejeita CPF inválido e data futura
    const badCpfRes = await createCustomerRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers",
        "POST",
        fx.cookies.recepA1,
        {
          fullName: "Cliente CPF Inválido",
          phone: "(65) 99911-0001",
          cpf: "111.111.111-11",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
        }),
      },
    );
    expect(badCpfRes.status).toBe(400);

    const futureDateRes = await createCustomerRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers",
        "POST",
        fx.cookies.recepA1,
        {
          fullName: "Cliente Data Futura",
          phone: "(65) 99911-0002",
          birthDate: "2099-01-01",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
        }),
      },
    );
    expect(futureDateRes.status).toBe(400);
  });

  it("compartilha clientes entre unidades da mesma organização e isola 100% entre organizações distintas", async () => {
    // Recepção cria cliente na Unidade Centro (Org A)
    const createRes = await createCustomerRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers",
        "POST",
        fx.cookies.recepA1,
        {
          fullName: "Fernanda Almeida",
          phone: "(65) 99800-1122",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
        }),
      },
    );
    expect(createRes.status).toBe(201);
    const { customer } = await createRes.json();

    // Proprietária na Unidade Jardins (mesma Org A) enxerga e abre a ficha da cliente
    const listJardinsRes = await listCustomersRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/salao-aurora/locations/jardins/customers",
        "GET",
        fx.cookies.ownerA,
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA2.slug,
        }),
      },
    );
    expect(listJardinsRes.status).toBe(200);
    const listJardins = await listJardinsRes.json();
    expect(listJardins.total).toBe(1);
    expect(listJardins.items[0].originLocationName).toBe("Unidade Centro");

    const detailJardinsRes = await getCustomerRoute(
      jsonRequest(
        `http://localhost:3000/api/organizations/salao-aurora/locations/jardins/customers/${customer.id}`,
        "GET",
        fx.cookies.ownerA,
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA2.slug,
          customerId: customer.id,
        }),
      },
    );
    expect(detailJardinsRes.status).toBe(200);

    // Operador multi-org atuando na Org B (Studio Brisa / Norte) NÃO vê o cliente da Org A
    const listOrgBRes = await listCustomersRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/studio-brisa/locations/norte/customers",
        "GET",
        fx.cookies.multiOrg,
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgB.slug,
          locationSlug: fx.locB1.slug,
        }),
      },
    );
    expect(listOrgBRes.status).toBe(200);
    const listOrgB = await listOrgBRes.json();
    expect(listOrgB.total).toBe(0);

    // Tentativa IDOR direta por ID em Org B retorna 404 (GET, PATCH, status, consents)
    const idorGet = await getCustomerRoute(
      jsonRequest(
        `http://localhost:3000/api/organizations/studio-brisa/locations/norte/customers/${customer.id}`,
        "GET",
        fx.cookies.multiOrg,
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgB.slug,
          locationSlug: fx.locB1.slug,
          customerId: customer.id,
        }),
      },
    );
    expect(idorGet.status).toBe(404);

    const idorPatch = await updateCustomerRoute(
      jsonRequest(
        `http://localhost:3000/api/organizations/studio-brisa/locations/norte/customers/${customer.id}`,
        "PATCH",
        fx.cookies.multiOrg,
        {
          expectedVersion: 1,
          fullName: "Tentativa Cross-Tenant",
          phone: "(65) 99800-1122",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgB.slug,
          locationSlug: fx.locB1.slug,
          customerId: customer.id,
        }),
      },
    );
    expect(idorPatch.status).toBe(404);

    // UUID inválido retorna 404 limpo (nunca 500)
    const badIdGet = await getCustomerRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers/nao-e-uuid",
        "GET",
        fx.cookies.recepA1,
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
          customerId: "nao-e-uuid",
        }),
      },
    );
    expect(badIdGet.status).toBe(404);
  });

  it("alerta possível duplicidade sem bloquear telefone familiar compartilhado e sem vazar outros salões", async () => {
    const first = await createCustomerRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers",
        "POST",
        fx.cookies.recepA1,
        {
          fullName: "Patrícia Lima",
          phone: "(65) 99777-3344",
          cpf: "01234567890",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
        }),
      },
    );
    expect(first.status).toBe(201);

    // Filha usando mesmo celular da mãe -> retorna 409 com alerta de revisão humana
    const dupAlertRes = await createCustomerRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers",
        "POST",
        fx.cookies.recepA1,
        {
          fullName: "Sofia Lima",
          phone: "65 997773344",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
        }),
      },
    );
    expect(dupAlertRes.status).toBe(409);
    const dupAlert = await dupAlertRes.json();
    expect(dupAlert.created).toBe(false);
    expect(dupAlert.duplicateMatches).toHaveLength(1);
    expect(dupAlert.duplicateMatches[0].matchReasons).toContain("Mesmo telefone");

    // Com confirmação explícita, permite compartilhar telefone sem merge automático
    const confirmedRes = await createCustomerRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers",
        "POST",
        fx.cookies.recepA1,
        {
          fullName: "Sofia Lima",
          phone: "65 997773344",
          confirmDuplicate: true,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
        }),
      },
    );
    expect(confirmedRes.status).toBe(201);

    // CPF duplicado na mesma organização é bloqueado mesmo com confirmDuplicate=true
    const dupCpfRes = await createCustomerRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers",
        "POST",
        fx.cookies.recepA1,
        {
          fullName: "Outra Pessoa",
          phone: "(65) 99666-0000",
          cpf: "012.345.678-90",
          confirmDuplicate: true,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
        }),
      },
    );
    expect(dupCpfRes.status).toBe(409);
    const dupCpfBody = await dupCpfRes.json();
    expect(dupCpfBody.error?.code).toBe("CONFLICT");

    // Mesmo telefone e mesmo CPF em OUTRO salão (Org B) cria direto sem alerta cross-tenant!
    const orgBCreateRes = await createCustomerRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/studio-brisa/locations/norte/customers",
        "POST",
        fx.cookies.multiOrg,
        {
          fullName: "Patrícia Lima",
          phone: "(65) 99777-3344",
          cpf: "012.345.678-90",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgB.slug,
          locationSlug: fx.locB1.slug,
        }),
      },
    );
    expect(orgBCreateRes.status).toBe(201);
  });

  it("protege edição concorrente com expectedVersion, inativa/reativa preservando histórico e registra consentimentos append-only", async () => {
    const createdRes = await createCustomerRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers",
        "POST",
        fx.cookies.recepA1,
        {
          fullName: "Helena Martins",
          phone: "(65) 99555-1212",
          consents: [
            {
              channel: "whatsapp",
              purpose: "transactional",
              status: "granted",
              collectionSource: "recepcao_balcao",
            },
          ],
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
        }),
      },
    );
    const { customer } = await createdRes.json();
    expect(customer.version).toBe(1);
    expect(customer.consentHistory).toHaveLength(1);

    // Operador 1 atualiza na versão 1 -> sobe para versão 2
    const update1 = await updateCustomerRoute(
      jsonRequest(
        `http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers/${customer.id}`,
        "PATCH",
        fx.cookies.recepA1,
        {
          expectedVersion: 1,
          fullName: "Helena Martins Silva",
          phone: "(65) 99555-1212",
          notes: "Editado pela recepção.",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
          customerId: customer.id,
        }),
      },
    );
    expect(update1.status).toBe(200);
    const updated1 = await update1.json();
    expect(updated1.version).toBe(2);

    // Operador 2 tenta salvar com versão defasada (1) -> 409 CONFLICT sem sobrescrever!
    const staleUpdate = await updateCustomerRoute(
      jsonRequest(
        `http://localhost:3000/api/organizations/salao-aurora/locations/jardins/customers/${customer.id}`,
        "PATCH",
        fx.cookies.ownerA,
        {
          expectedVersion: 1,
          fullName: "Sobrescrita Indevida",
          phone: "(65) 99555-9999",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA2.slug,
          customerId: customer.id,
        }),
      },
    );
    expect(staleUpdate.status).toBe(409);

    // Registra opt-out (append-only) -> efetivo vira revoked, histórico preserva os 2 eventos
    const optOutRes = await recordCustomerConsentRoute(
      jsonRequest(
        `http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers/${customer.id}/consents`,
        "POST",
        fx.cookies.recepA1,
        {
          channel: "whatsapp",
          purpose: "transactional",
          status: "revoked",
          collectionSource: "whatsapp_solicitacao",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
          customerId: customer.id,
        }),
      },
    );
    expect(optOutRes.status).toBe(201);
    const afterOptOut = await optOutRes.json();
    expect(afterOptOut.consentHistory).toHaveLength(2);
    const waTx = afterOptOut.effectiveConsents.find(
      (c: { channel: string; purpose: string }) =>
        c.channel === "whatsapp" && c.purpose === "transactional",
    );
    expect(waTx?.status).toBe("revoked");

    // Inativa cliente (versão 2 -> 3) e verifica filtros ativos/inativos
    const inactivateRes = await setCustomerStatusRoute(
      jsonRequest(
        `http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers/${customer.id}/status`,
        "POST",
        fx.cookies.recepA1,
        {
          expectedVersion: 2,
          status: "inactive",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
          customerId: customer.id,
        }),
      },
    );
    expect(inactivateRes.status).toBe(200);
    const inactivated = await inactivateRes.json();
    expect(inactivated.status).toBe("inactive");
    expect(inactivated.version).toBe(3);
    expect(inactivated.consentHistory).toHaveLength(2);

    const activeList = await (
      await listCustomersRoute(
        jsonRequest(
          "http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers?status=active",
          "GET",
          fx.cookies.recepA1,
        ),
        {
          params: Promise.resolve({
            organizationSlug: fx.orgA.slug,
            locationSlug: fx.locA1.slug,
          }),
        },
      )
    ).json();
    expect(activeList.total).toBe(0);
    expect(activeList.counts).toEqual({
      active: 0,
      inactive: 1,
      all: 1,
      pendingCorrection: 0,
    });

    // Reativa cliente (versão 3 -> 4)
    const restoreRes = await setCustomerStatusRoute(
      jsonRequest(
        `http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers/${customer.id}/status`,
        "POST",
        fx.cookies.recepA1,
        {
          expectedVersion: 3,
          status: "active",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
          customerId: customer.id,
        }),
      },
    );
    expect(restoreRes.status).toBe(200);
    const restored = await restoreRes.json();
    expect(restored.status).toBe("active");
    expect(restored.fullName).toBe("Helena Martins Silva");
  });

  it("nega acesso a profissional, superadmin sem vínculo e não autenticado; mantém auditoria livre de PII", async () => {
    // Sem sessão -> 401
    const unauth = await listCustomersRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers",
        "GET",
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
        }),
      },
    );
    expect(unauth.status).toBe(401);

    // Profissional -> 403 (nem listagem nem criação)
    const profList = await listCustomersRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/salao-aurora/locations/jardins/customers",
        "GET",
        fx.cookies.profA2,
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA2.slug,
        }),
      },
    );
    expect(profList.status).toBe(403);

    const profCreate = await createCustomerRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/salao-aurora/locations/jardins/customers",
        "POST",
        fx.cookies.profA2,
        { fullName: "Negado", phone: "(65) 99111-2233" },
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA2.slug,
        }),
      },
    );
    expect(profCreate.status).toBe(403);

    // Superadmin sem vínculo explícito no salão -> 403
    const superList = await listCustomersRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers",
        "GET",
        fx.cookies.superadmin,
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
        }),
      },
    );
    expect(superList.status).toBe(403);

    // Cria cliente com PII completo e verifica higiene da auditoria
    await createCustomerRoute(
      jsonRequest(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/customers",
        "POST",
        fx.cookies.recepA1,
        {
          fullName: "Gabriela Dados Sensíveis",
          phone: "(65) 99444-8899",
          cpf: "012.345.678-90",
          email: "gabriela.privada@exemplo.local",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: fx.orgA.slug,
          locationSlug: fx.locA1.slug,
        }),
      },
    );

    const db = getDb();
    const events = await db
      .select({
        action: auditEvents.action,
        metadata: auditEvents.metadata,
      })
      .from(auditEvents)
      .where(eq(auditEvents.organizationId, fx.orgA.id));

    const customerCreatedEvent = events.find(
      (e) => e.action === "customer.created",
    );
    expect(customerCreatedEvent).toBeDefined();
    const serialized = JSON.stringify(customerCreatedEvent?.metadata ?? {});
    expect(serialized).not.toContain("01234567890");
    expect(serialized).not.toContain("99444");
    expect(serialized).not.toContain("gabriela.privada");
    expect(serialized).not.toContain("Gabriela");
  });
});

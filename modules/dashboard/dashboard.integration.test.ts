import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { GET as getDashboardRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/dashboard/route";
import { POST as postMessageSuggestionRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/dashboard/message-suggestion/route";
import { POST as createServiceRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/route";
import { closeDb, getDb } from "@/db";
import {
  account as accountTable,
  appointments,
  commandItems,
  commands,
  customerProfiles,
  locations,
  memberships,
  organizations,
  persons,
  professionalProfiles,
  roleAssignments,
  services,
  staffLocationLinks,
  staffMembers,
  user as userTable,
} from "@/db/schema";
import { normalizeSearchText } from "@/lib/br-format";
import {
  addDaysToIsoDate,
  getTodayIsoInTimeZone,
  zonedDateMinuteToUtc,
} from "@/lib/time-slots";
import { signInWithEmailPassword } from "@/modules/auth/service";
import {
  extractCookieHeaderFromSetCookie,
  resetAndMigrateTestDatabase,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";

const PASSWORD = "DemoPassword#2026";
const TZ = "America/Cuiaba";

async function makeUser(email: string, name: string) {
  const db = getDb();
  const id = crypto.randomUUID();
  const passwordHash = await hashPassword(PASSWORD);
  const now = new Date();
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
    { email, password: PASSWORD },
    new Headers({ "x-forwarded-for": "127.0.0.1" }),
  );
  return {
    id,
    cookie: extractCookieHeaderFromSetCookie(signed.responseHeaders),
  };
}

describe("Painel Pós-Login Comercial & Operacional (Recepção, Gestão e Profissional)", () => {
  beforeAll(async () => {
    await resetAndMigrateTestDatabase();
  });

  afterAll(async () => {
    await closeDb();
  });

  beforeEach(async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    await truncateOperationalTables();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("calcula aniversariantes, retornos vencidos (excluindo já agendados), comandas de ontem, radar 30/60/90+, novos 10d e respeita RBAC estrito", async () => {
    const db = getDb();
    const todayIso = getTodayIsoInTimeZone(TZ);
    const todayMd = todayIso.slice(5);
    const plus3Md = addDaysToIsoDate(todayIso, 3).slice(5);

    const owner = await makeUser("owner@dash.test", "Clara Proprietária");
    const recep = await makeUser("recep@dash.test", "Beatriz Recepção");
    const profU = await makeUser("prof@dash.test", "Luciana Prof");
    const otherOwner = await makeUser("other@dash2.test", "Outro Salão");

    const [orgA] = await db
      .insert(organizations)
      .values({ slug: "dash-a", name: "Salão Dash A", status: "active" })
      .returning();
    const [orgB] = await db
      .insert(organizations)
      .values({ slug: "dash-b", name: "Salão Dash B", status: "active" })
      .returning();

    const [locA] = await db
      .insert(locations)
      .values({
        organizationId: orgA!.id,
        slug: "matriz",
        name: "Matriz",
        timezone: TZ,
        status: "active",
      })
      .returning();
    const [locB] = await db
      .insert(locations)
      .values({
        organizationId: orgB!.id,
        slug: "matriz",
        name: "Matriz B",
        timezone: TZ,
        status: "active",
      })
      .returning();

    const grant = async (
      userId: string,
      orgId: string,
      locId: string | null,
      roleCode: "proprietario" | "recepcionista" | "profissional",
    ) => {
      const [m] = await db
        .insert(memberships)
        .values({
          userId,
          organizationId: orgId,
          locationId: locId,
          scopeType: locId ? "location" : "organization",
          status: "active",
        })
        .returning();
      await db.insert(roleAssignments).values({
        organizationId: orgId,
        locationId: locId,
        membershipId: m!.id,
        roleCode,
        status: "active",
        grantedByUserId: userId,
      });
    };

    await grant(owner.id, orgA!.id, null, "proprietario");
    await grant(owner.id, orgA!.id, locA!.id, "proprietario");
    await grant(recep.id, orgA!.id, locA!.id, "recepcionista");
    await grant(profU.id, orgA!.id, locA!.id, "profissional");
    await grant(otherOwner.id, orgB!.id, locB!.id, "proprietario");

    // Cria profissional vinculada à conta profU
    const [pProf] = await db
      .insert(persons)
      .values({
        organizationId: orgA!.id,
        userId: profU.id,
        fullName: "Luciana Prof",
        fullNameNormalized: "luciana prof",
        phoneRaw: "(65) 99000-0999",
        phoneE164: "+5565990000999",
      })
      .returning();
    const [staff] = await db
      .insert(staffMembers)
      .values({ organizationId: orgA!.id, personId: pProf!.id })
      .returning();
    await db.insert(staffLocationLinks).values({
      organizationId: orgA!.id,
      staffMemberId: staff!.id,
      locationId: locA!.id,
    });
    const [prof] = await db
      .insert(professionalProfiles)
      .values({
        organizationId: orgA!.id,
        personId: pProf!.id,
        staffMemberId: staff!.id,
        displayName: "Luciana",
      })
      .returning();

    // Cria serviço com suggestedReturnDays = 15 via rota real da API!
    const unitParams = { organizationSlug: orgA!.slug, locationSlug: locA!.slug };
    const baseUrl = `http://localhost:3000/api/organizations/${orgA!.slug}/locations/${locA!.slug}`;
    const svcRes = await createServiceRoute(
      new Request(`${baseUrl}/services`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: owner.cookie },
        body: JSON.stringify({
          name: "Manutenção Unha Gel",
          durationMinutes: 60,
          priceCents: 12000,
          suggestedReturnDays: 15,
          bookable: true,
        }),
      }),
      { params: Promise.resolve(unitParams) },
    );
    expect(svcRes.status).toBe(201);
    const svcGel = (await svcRes.json()) as {
      id: string;
      suggestedReturnDays: number | null;
    };
    expect(svcGel.suggestedReturnDays).toBe(15);

    // Serviço sem retorno sugerido (para testar apenas radar 30/60/90)
    const [svcEscova] = await db
      .insert(services)
      .values({
        organizationId: orgA!.id,
        name: "Escova",
        nameNormalized: "escova",
        durationMinutes: 45,
        priceCents: 8000,
        suggestedReturnDays: null,
      })
      .returning();

    // Helper cria cliente
    const makeCust = async (opts: {
      name: string;
      phoneSuffix: string;
      birthDate?: string;
      createdDaysAgo: number;
    }) => {
      const [p] = await db
        .insert(persons)
        .values({
          organizationId: orgA!.id,
          fullName: opts.name,
          fullNameNormalized: normalizeSearchText(opts.name),
          phoneRaw: `(65) 99000-${opts.phoneSuffix}`,
          phoneE164: `+556599000${opts.phoneSuffix}`,
          birthDate: opts.birthDate ?? null,
        })
        .returning();
      const [cp] = await db
        .insert(customerProfiles)
        .values({
          organizationId: orgA!.id,
          personId: p!.id,
          originLocationId: locA!.id,
          createdAt: zonedDateMinuteToUtc(
            addDaysToIsoDate(todayIso, -opts.createdDaysAgo),
            600,
            TZ,
          ),
        })
        .returning();
      return cp!.id;
    };

    const cBdayToday = await makeCust({
      name: "Aniversariante Hoje",
      phoneSuffix: "0101",
      birthDate: `1992-${todayMd}`,
      createdDaysAgo: 2, // também entra em novos 10d!
    });
    const cBdaySoon = await makeCust({
      name: "Aniversariante Semana",
      phoneSuffix: "0102",
      birthDate: `1990-${plus3Md}`,
      createdDaysAgo: 40,
    });
    const cOverdueGel = await makeCust({
      name: "Cliente Gel Vencido",
      phoneSuffix: "0103",
      createdDaysAgo: 50,
    });
    const cGelBookedFuture = await makeCust({
      name: "Cliente Gel Ja Agendada",
      phoneSuffix: "0104",
      createdDaysAgo: 50,
    });
    const cInact35 = await makeCust({
      name: "Ausente 35 Dias",
      phoneSuffix: "0105",
      createdDaysAgo: 80,
    });
    const cInact70 = await makeCust({
      name: "Ausente 70 Dias",
      phoneSuffix: "0106",
      createdDaysAgo: 100,
    });
    const cInact105 = await makeCust({
      name: "Ausente 105 Dias",
      phoneSuffix: "0107",
      createdDaysAgo: 150,
    });

    const addAppt = async (
      custId: string,
      serviceId: string,
      serviceName: string,
      daysOffset: number,
      status: "scheduled" | "confirmed" | "completed",
    ) => {
      const d = addDaysToIsoDate(todayIso, daysOffset);
      await db.insert(appointments).values({
        organizationId: orgA!.id,
        locationId: locA!.id,
        customerProfileId: custId,
        professionalProfileId: prof!.id,
        serviceId,
        startsAt: zonedDateMinuteToUtc(d, 600, TZ),
        endsAt: zonedDateMinuteToUtc(d, 660, TZ),
        timezone: TZ,
        serviceNameSnapshot: serviceName,
        durationMinutesSnapshot: 60,
        priceCentsSnapshot: 12000,
        status,
      });
    };

    // Unha gel há 20 dias (vencida há 5d em 15d!) -> DEVE aparecer
    await addAppt(cOverdueGel, svcGel.id, "Manutenção Unha Gel", -20, "completed");
    // Unha gel há 20 dias MAS já tem retorno agendado daqui a 2 dias -> NÃO deve aparecer!
    await addAppt(cGelBookedFuture, svcGel.id, "Manutenção Unha Gel", -20, "completed");
    await addAppt(cGelBookedFuture, svcGel.id, "Manutenção Unha Gel", 2, "confirmed");

    // Inativos 30 / 60 / 90+ dias
    await addAppt(cInact35, svcEscova!.id, "Escova", -35, "completed");
    await addAppt(cInact70, svcEscova!.id, "Escova", -70, "completed");
    await addAppt(cInact105, svcEscova!.id, "Escova", -105, "completed");

    // 1 agendamento concluído HOJE ainda sem comanda + 1 comanda aberta de ONTEM
    // + 1 comanda aberta de 35 DIAS ATRÁS (deve ser EXCLUÍDA da janela de 30 dias!)
    await addAppt(cBdaySoon, svcEscova!.id, "Escova", 0, "completed");

    const [prevCmd] = await db
      .insert(commands)
      .values({
        organizationId: orgA!.id,
        locationId: locA!.id,
        commandNumber: 1,
        customerProfileId: cBdayToday,
        originType: "walk_in",
        status: "open",
        openedAt: zonedDateMinuteToUtc(addDaysToIsoDate(todayIso, -1), 900, TZ),
        subtotalServicesCents: 8000,
        grossSubtotalCents: 8000,
        netTotalCents: 8000,
      })
      .returning();
    await db.insert(commandItems).values({
      organizationId: orgA!.id,
      locationId: locA!.id,
      commandId: prevCmd!.id,
      itemType: "service",
      originType: "manual",
      status: "active",
      serviceId: svcEscova!.id,
      professionalProfileId: prof!.id,
      descriptionSnapshot: "Escova",
      professionalNameSnapshot: "Luciana",
      quantity: 1,
      unitPriceCents: 8000,
      grossAmountCents: 8000,
      discountCents: 0,
      netAmountCents: 8000,
      servicePerformed: true,
    });

    await db.insert(commands).values({
      organizationId: orgA!.id,
      locationId: locA!.id,
      commandNumber: 2,
      customerProfileId: cInact35,
      originType: "walk_in",
      status: "open",
      openedAt: zonedDateMinuteToUtc(addDaysToIsoDate(todayIso, -35), 900, TZ),
      subtotalServicesCents: 5000,
      grossSubtotalCents: 5000,
      netTotalCents: 5000,
    });

    // 1) Consulta como RECEPCIONISTA
    const recRes = await getDashboardRoute(
      new Request(`${baseUrl}/dashboard`, { headers: { cookie: recep.cookie } }),
      { params: Promise.resolve(unitParams) },
    );
    expect(recRes.status).toBe(200);
    const recDash = (await recRes.json()).dashboard;

    expect(recDash.viewMode).toBe("reception");
    // Recepção NUNCA recebe dados financeiros gerenciais nem comissões!
    expect(recDash.executiveFinance).toBeNull();
    expect(recDash.executiveCommissions).toBeNull();

    // Verifica todos os blocos comerciais:
    expect(recDash.pulse.totalActiveCustomersCount).toBe(7);
    expect(recDash.pulse.newCustomersLast10DaysCount).toBe(1);
    expect(recDash.birthdaysToday.map((b: { customerProfileId: string }) => b.customerProfileId)).toEqual([cBdayToday]);
    expect(recDash.birthdaysNext7Days.map((b: { customerProfileId: string }) => b.customerProfileId)).toEqual([cBdaySoon]);
    expect(recDash.overdueReturns).toHaveLength(1);
    expect(recDash.overdueReturns[0].customerProfileId).toBe(cOverdueGel);
    expect(recDash.overdueReturns[0].daysOverdue).toBe(5);
    expect(recDash.alerts.previousDayOpenCommands).toHaveLength(1);
    expect(recDash.alerts.previousDayOpenCommands[0].commandId).toBe(prevCmd!.id);
    expect(recDash.alerts.completedTodayWithoutCommand).toHaveLength(1);
    expect(recDash.reactivation.days30Count).toBe(1);
    expect(recDash.reactivation.days60Count).toBe(1);
    expect(recDash.reactivation.days90PlusCount).toBe(1);
    expect(recDash.reactivation.days30[0].customerProfileId).toBe(cInact35);
    expect(recDash.reactivation.days60[0].customerProfileId).toBe(cInact70);
    expect(recDash.reactivation.days90Plus[0].customerProfileId).toBe(cInact105);

    // 2) Consulta como PROPRIETÁRIA -> recebe também faixa executiva (financeiro + comissões)
    const ownerRes = await getDashboardRoute(
      new Request(`${baseUrl}/dashboard`, { headers: { cookie: owner.cookie } }),
      { params: Promise.resolve(unitParams) },
    );
    expect(ownerRes.status).toBe(200);
    const ownerDash = (await ownerRes.json()).dashboard;
    expect(ownerDash.viewMode).toBe("management");
    expect(ownerDash.executiveFinance).not.toBeNull();
    expect(ownerDash.executiveCommissions).not.toBeNull();

    // 3) Consulta como PROFISSIONAL -> vê APENAS o próprio dia (sem base de clientes nem financeiro!)
    const profRes = await getDashboardRoute(
      new Request(`${baseUrl}/dashboard`, { headers: { cookie: profU.cookie } }),
      { params: Promise.resolve(unitParams) },
    );
    expect(profRes.status).toBe(200);
    const profDash = (await profRes.json()).dashboard;
    expect(profDash.viewMode).toBe("professional");
    expect(profDash.executiveFinance).toBeNull();
    expect(profDash.executiveCommissions).toBeNull();
    expect(profDash.birthdaysToday).toHaveLength(0);
    expect(profDash.overdueReturns).toHaveLength(0);
    expect(profDash.professionalDay.todayAppointments).toHaveLength(1);

    // 4) Isolamento multi-tenant: Org B bloqueada em Org A (403)
    const crossRes = await getDashboardRoute(
      new Request(`${baseUrl}/dashboard`, {
        headers: { cookie: otherOwner.cookie },
      }),
      { params: Promise.resolve(unitParams) },
    );
    expect(crossRes.status).toBe(403);

    // 5) Gerador de mensagem WhatsApp + IA (sem PII): Recepção/Proprietária ok, Profissional e Org B -> 403
    const msgPayload = JSON.stringify({
      customerProfileId: cBdayToday,
      occasion: "birthday",
      tone: "miss_you",
      variation: 0,
    });
    const recMsgRes = await postMessageSuggestionRoute(
      new Request(`${baseUrl}/dashboard/message-suggestion`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: recep.cookie },
        body: msgPayload,
      }),
      { params: Promise.resolve(unitParams) },
    );
    expect(recMsgRes.status).toBe(200);
    const recMsg = (await recMsgRes.json()) as {
      message: string;
      source: string;
      whatsappUrl: string;
    };
    expect(recMsg.message).toContain("Aniversariante");
    expect(recMsg.message).toContain("Salão Dash A");
    expect(recMsg.message).not.toContain("{{CLIENTE}}");
    expect(recMsg.message).not.toContain("{{SALAO}}");
    expect(recMsg.whatsappUrl).toMatch(/^https:\/\/wa\.me\/5565990000101\?text=/);

    const profMsgRes = await postMessageSuggestionRoute(
      new Request(`${baseUrl}/dashboard/message-suggestion`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: profU.cookie },
        body: msgPayload,
      }),
      { params: Promise.resolve(unitParams) },
    );
    expect(profMsgRes.status).toBe(403);

    const crossMsgRes = await postMessageSuggestionRoute(
      new Request(`${baseUrl}/dashboard/message-suggestion`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: otherOwner.cookie,
        },
        body: msgPayload,
      }),
      { params: Promise.resolve(unitParams) },
    );
    expect(crossMsgRes.status).toBe(403);
  });
});

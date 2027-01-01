import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  GET as getAgendaRoute,
  POST as createAppointmentRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/appointments/route";
import { POST as transitionAppointmentStatusRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/appointments/[appointmentId]/status/route";
import { PUT as setLocationHoursRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/availability/location-hours/route";
import { PUT as setProfScheduleRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/availability/professionals/[professionalId]/schedule/route";
import { POST as linkAppointmentsRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/appointments/route";
import { POST as addItemRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/items/route";
import {
  DELETE as removeItemRoute,
  PATCH as updateItemRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/items/[itemId]/route";
import {
  GET as getCommandRoute,
  PATCH as patchCommandRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/route";
import { POST as transitionCommandStatusRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/status/route";
import {
  GET as listCommandsRoute,
  POST as openCommandRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/route";
import { POST as createCustomerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/customers/route";
import { PATCH as updateProductRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/products/[productId]/route";
import { POST as createProductRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/products/route";
import { POST as upsertProfLinkRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/professional-links/route";
import { POST as createServiceRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/route";
import { POST as setServiceStatusRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/[serviceId]/status/route";
import { POST as createTeamRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/team/route";
import { closeDb, getDb } from "@/db";
import {
  account as accountTable,
  appointments,
  commandItems,
  commands,
  professionalProfiles,
  locations,
  membershipAccessProfiles,
  memberships,
  organizations,
  persons,
  platformAdmins,
  roleAssignments,
  tenantAccessProfilePermissions,
  tenantAccessProfiles,
  user as userTable,
} from "@/db/schema";
import { signInWithEmailPassword } from "@/modules/auth/service";
import {
  extractCookieHeaderFromSetCookie,
  resetAndMigrateTestDatabase,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";

function jsonReq(
  url: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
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

describe("Plano 04A — Comandas, Atendimento, Concorrência, Integridade e Isolamento", () => {
  let orgA: { id: string; slug: string };
  let orgB: { id: string; slug: string };
  let locA1: { id: string; slug: string };
  let locA2: { id: string; slug: string };
  let locB1: { id: string; slug: string };

  let ownerCookie: string;
  let ownerUserId: string;
  let recepCookie: string;
  let limitedRecepCookie: string;
  let profCookie: string;
  let profUserId: string;
  let profWithOwnViewCookie: string;
  let profWithOwnViewUserId: string;
  let superadminCookie: string;
  let ownerBCookie: string;

  let prof1Id: string;
  let prof2Id: string;
  let serviceEscovaId: string;
  let serviceManicureId: string;
  let serviceSobConsultaId: string;
  let serviceInactiveId: string;
  let productShampooId: string;
  let productInactiveId: string;
  let customer1Id: string;
  let customerHomonymId: string;

  const TEST_DATE = "2026-07-15";

  beforeAll(async () => {
    await resetAndMigrateTestDatabase();
  });

  beforeEach(async () => {
    await truncateOperationalTables();
    const db = getDb();
    const password = "FixturePassword#2026";
    const passwordHash = await hashPassword(password);
    const now = new Date();

    const [a] = await db
      .insert(organizations)
      .values({ name: "Salão Comandas A", slug: "salao-a", status: "active" })
      .returning();
    const [b] = await db
      .insert(organizations)
      .values({ name: "Salão Comandas B", slug: "salao-b", status: "active" })
      .returning();
    orgA = { id: a!.id, slug: a!.slug };
    orgB = { id: b!.id, slug: b!.slug };

    const [la1] = await db
      .insert(locations)
      .values({
        organizationId: orgA.id,
        name: "Matriz",
        slug: "matriz",
        timezone: "America/Cuiaba",
        status: "active",
      })
      .returning();
    const [la2] = await db
      .insert(locations)
      .values({
        organizationId: orgA.id,
        name: "Filial",
        slug: "filial",
        timezone: "America/Cuiaba",
        status: "active",
      })
      .returning();
    const [lb1] = await db
      .insert(locations)
      .values({
        organizationId: orgB.id,
        name: "Centro B",
        slug: "centro-b",
        timezone: "America/Cuiaba",
        status: "active",
      })
      .returning();
    locA1 = { id: la1!.id, slug: la1!.slug };
    locA2 = { id: la2!.id, slug: la2!.slug };
    locB1 = { id: lb1!.id, slug: lb1!.slug };

    const makeUser = async (name: string, email: string) => {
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
        { email, password },
        new Headers({ "x-forwarded-for": "127.0.0.1" }),
      );
      return {
        id,
        cookie: extractCookieHeaderFromSetCookie(signed.responseHeaders),
      };
    };

    const grant = async (
      userId: string,
      organizationId: string,
      locationId: string | null,
      roleCode: "proprietario" | "recepcionista" | "profissional",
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
        grantedByUserId: userId,
      });
      return m!.id;
    };

    const owner = await makeUser("Dona Clara", "owner@salao-a.test");
    ownerUserId = owner.id;
    ownerCookie = owner.cookie;
    await grant(owner.id, orgA.id, null, "proprietario");
    await grant(owner.id, orgA.id, locA1.id, "proprietario");
    await grant(owner.id, orgA.id, locA2.id, "proprietario");

    const recep = await makeUser("Bia Recepção", "recep@salao-a.test");
    recepCookie = recep.cookie;
    await grant(recep.id, orgA.id, locA1.id, "recepcionista");

    // Recepcionista com perfil restrito (sem commands:discount e sem commands:cancel)
    const limRecep = await makeUser("Apoio Balcão", "apoio@salao-a.test");
    limitedRecepCookie = limRecep.cookie;
    const [limMem] = await db
      .insert(memberships)
      .values({
        userId: limRecep.id,
        organizationId: orgA.id,
        locationId: locA1.id,
        scopeType: "location",
        status: "active",
      })
      .returning();
    const [limProfile] = await db
      .insert(tenantAccessProfiles)
      .values({
        organizationId: orgA.id,
        slug: "balcao-sem-desconto",
        name: "Balcão sem desconto",
        description: "Pode abrir e adicionar itens sem conceder descontos nem cancelar.",
        scopeLevel: "location",
        status: "active",
        version: 1,
        createdByUserId: ownerUserId,
        updatedByUserId: ownerUserId,
      })
      .returning();
    await db.insert(tenantAccessProfilePermissions).values(
      [
        "operations:view",
        "commands:view",
        "commands:manage",
        "products:view",
        "services:view",
        "clients:view",
      ].map((code) => ({
        organizationId: orgA.id,
        profileId: limProfile!.id,
        permissionCode: code,
      })),
    );
    await db.insert(membershipAccessProfiles).values({
      organizationId: orgA.id,
      locationId: locA1.id,
      membershipId: limMem!.id,
      profileId: limProfile!.id,
      status: "active",
      grantedByUserId: ownerUserId,
    });

    // Profissional padrão (SEM acesso a comandas)
    const prof = await makeUser("Patrícia Padrão", "prof1@salao-a.test");
    profUserId = prof.id;
    profCookie = prof.cookie;
    await grant(prof.id, orgA.id, locA1.id, "profissional");

    // Profissional autorizado com commands:view_own via perfil customizado
    const profOwn = await makeUser("Fernanda Own", "prof2@salao-a.test");
    profWithOwnViewUserId = profOwn.id;
    profWithOwnViewCookie = profOwn.cookie;
    const profOwnMemId = await grant(profOwn.id, orgA.id, locA1.id, "profissional");
    const [ownProfile] = await db
      .insert(tenantAccessProfiles)
      .values({
        organizationId: orgA.id,
        slug: "prof-ver-proprios",
        name: "Profissional vê próprios itens",
        description: "Apenas itens próprios em comandas.",
        scopeLevel: "location",
        status: "active",
        version: 1,
        createdByUserId: ownerUserId,
        updatedByUserId: ownerUserId,
      })
      .returning();
    await db.insert(tenantAccessProfilePermissions).values([
      {
        organizationId: orgA.id,
        profileId: ownProfile!.id,
        permissionCode: "commands:view_own",
      },
    ]);
    await db.insert(membershipAccessProfiles).values({
      organizationId: orgA.id,
      locationId: locA1.id,
      membershipId: profOwnMemId,
      profileId: ownProfile!.id,
      status: "active",
      grantedByUserId: ownerUserId,
    });

    // Superadmin sem vínculo operacional no salão A
    const superUser = await makeUser("Super Platform", "super@plataforma.test");
    superadminCookie = superUser.cookie;
    await db.insert(platformAdmins).values({
      userId: superUser.id,
      role: "superadmin",
      status: "active",
      grantedBy: "test",
    });

    const ownerB = await makeUser("Dono B", "owner@salao-b.test");
    ownerBCookie = ownerB.cookie;
    await grant(ownerB.id, orgB.id, null, "proprietario");
    await grant(ownerB.id, orgB.id, locB1.id, "proprietario");

    // Horário comercial Matriz
    const locParams = {
      params: Promise.resolve({
        organizationSlug: orgA.slug,
        locationSlug: locA1.slug,
      }),
    };
    await setLocationHoursRoute(
      jsonReq("http://localhost/api/hours", "PUT", ownerCookie, {
        intervals: [{ weekday: 3, startMinute: "08:00", endMinute: "20:00" }],
      }),
      locParams,
    );

    // 2 profissionais ativos na Matriz (vinculados às contas de usuário)
    const p1Res = await createTeamRoute(
      jsonReq("http://localhost/api/team", "POST", ownerCookie, {
        fullName: "Patrícia Mendes",
        phone: "(65) 99000-0201",
        jobTitle: "Cabeleireira",
        locationIds: [locA1.id],
        isProfessional: true,
        displayName: "Patrícia",
        specialty: "Escova e Corte",
        colorToken: "terracotta",
        acceptsBookings: true,
      }),
      locParams,
    );
    const p1Data = await p1Res.json();
    prof1Id = p1Data.professional.id;
    await db
      .update(persons)
      .set({ userId: profUserId })
      .where(eq(persons.id, p1Data.personId));

    const p2Res = await createTeamRoute(
      jsonReq("http://localhost/api/team", "POST", ownerCookie, {
        fullName: "Fernanda Lima",
        phone: "(65) 99000-0202",
        jobTitle: "Manicure",
        locationIds: [locA1.id],
        isProfessional: true,
        displayName: "Fernanda",
        specialty: "Mãos e Pés",
        colorToken: "sage",
        acceptsBookings: true,
      }),
      locParams,
    );
    const p2Data = await p2Res.json();
    prof2Id = p2Data.professional.id;
    await db
      .update(persons)
      .set({ userId: profWithOwnViewUserId })
      .where(eq(persons.id, p2Data.personId));

    for (const pid of [prof1Id, prof2Id]) {
      await setProfScheduleRoute(
        jsonReq("http://localhost/api/sched", "PUT", ownerCookie, {
          intervals: [{ weekday: 3, startMinute: "08:00", endMinute: "19:00" }],
        }),
        {
          params: Promise.resolve({
            organizationSlug: orgA.slug,
            locationSlug: locA1.slug,
            professionalId: pid,
          }),
        },
      );
    }

    // Serviços: Escova (R$ 100), Manicure (R$ 50), Sob Consulta (null), Inativo (R$ 70)
    const s1 = await (
      await createServiceRoute(
        jsonReq("http://localhost/api/services", "POST", ownerCookie, {
          name: "Escova Modelada",
          durationMinutes: 60,
          priceCents: 10000,
        }),
        locParams,
      )
    ).json();
    serviceEscovaId = s1.id;

    const s2 = await (
      await createServiceRoute(
        jsonReq("http://localhost/api/services", "POST", ownerCookie, {
          name: "Manicure Completa",
          durationMinutes: 45,
          priceCents: 5000,
        }),
        locParams,
      )
    ).json();
    serviceManicureId = s2.id;

    const s3 = await (
      await createServiceRoute(
        jsonReq("http://localhost/api/services", "POST", ownerCookie, {
          name: "Avaliação Sob Consulta",
          durationMinutes: 30,
          priceCents: null,
        }),
        locParams,
      )
    ).json();
    serviceSobConsultaId = s3.id;

    const s4 = await (
      await createServiceRoute(
        jsonReq("http://localhost/api/services", "POST", ownerCookie, {
          name: "Serviço Descontinuado",
          durationMinutes: 30,
          priceCents: 7000,
        }),
        locParams,
      )
    ).json();
    serviceInactiveId = s4.id;

    // Habilitações distintas: prof1 -> Escova + SobConsulta + Inativo; prof2 -> Manicure
    for (const [profId, svcId] of [
      [prof1Id, serviceEscovaId],
      [prof1Id, serviceSobConsultaId],
      [prof1Id, serviceInactiveId],
      [prof2Id, serviceManicureId],
    ]) {
      await upsertProfLinkRoute(
        jsonReq("http://localhost/api/links", "POST", ownerCookie, {
          professionalProfileId: profId,
          serviceId: svcId,
          enabled: true,
        }),
        locParams,
      );
    }

    // Inativa s4
    await setServiceStatusRoute(
      jsonReq("http://localhost/api/status", "POST", ownerCookie, {
        expectedVersion: 1,
        status: "inactive",
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          serviceId: serviceInactiveId,
        }),
      },
    );

    // Produtos: 1 ativo, 1 inativo
    const prod1 = await (
      await createProductRoute(
        jsonReq("http://localhost/api/products", "POST", ownerCookie, {
          name: "Shampoo Hidratante Demo",
          sku: "SH-01",
          priceCents: 6000,
        }),
        locParams,
      )
    ).json();
    productShampooId = prod1.product.id;

    const prod2 = await (
      await createProductRoute(
        jsonReq("http://localhost/api/products", "POST", ownerCookie, {
          name: "Sérum Antigo",
          sku: "SR-99",
          priceCents: 4000,
        }),
        locParams,
      )
    ).json();
    productInactiveId = prod2.product.id;
    await updateProductRoute(
      jsonReq("http://localhost/api/products/id", "PATCH", ownerCookie, {
        expectedVersion: 1,
        name: "Sérum Antigo",
        sku: "SR-99",
        priceCents: 4000,
        status: "inactive",
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          productId: productInactiveId,
        }),
      },
    );

    // 2 clientes homônimas (mesmo nome, telefones diferentes!)
    const c1 = await (
      await createCustomerRoute(
        jsonReq("http://localhost/api/customers", "POST", recepCookie, {
          fullName: "Maria Silva Demo",
          phone: "(65) 99000-0101",
        }),
        locParams,
      )
    ).json();
    customer1Id = c1.customer.id;

    const c2 = await (
      await createCustomerRoute(
        jsonReq("http://localhost/api/customers", "POST", recepCookie, {
          fullName: "Maria Silva Demo",
          phone: "(65) 99000-0102",
          confirmDuplicate: true,
        }),
        locParams,
      )
    ).json();
    customerHomonymId = c2.customer.id;
  });

  afterAll(async () => {
    await closeDb();
  });

  it("executa ciclo completo 04A: agenda com 2 profissionais -> agrupa comanda -> avulso/produto/gorjeta -> descontos -> histórico -> cancelamento preserva agendamento", async () => {
    const locParams = {
      params: Promise.resolve({
        organizationSlug: orgA.slug,
        locationSlug: locA1.slug,
      }),
    };

    // 1) Agenda 2 serviços no mesmo dia com 2 profissionais para customer1
    const appt1Res = await createAppointmentRoute(
      jsonReq("http://localhost/api/appts", "POST", recepCookie, {
        customerProfileId: customer1Id,
        professionalProfileId: prof1Id,
        serviceId: serviceEscovaId,
        date: TEST_DATE,
        startTime: "09:00",
      }),
      locParams,
    );
    expect(appt1Res.status).toBe(201);
    const appt1Id = (await appt1Res.json()).appointment.id as string;

    // Marca appt1 como concluído na agenda
    await transitionAppointmentStatusRoute(
      jsonReq("http://localhost/api/appts/st", "POST", recepCookie, {
        expectedVersion: 1,
        status: "completed",
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          appointmentId: appt1Id,
        }),
      },
    );

    const appt2Res = await createAppointmentRoute(
      jsonReq("http://localhost/api/appts", "POST", recepCookie, {
        customerProfileId: customer1Id,
        professionalProfileId: prof2Id,
        serviceId: serviceManicureId,
        date: TEST_DATE,
        startTime: "10:00",
      }),
      locParams,
    );
    expect(appt2Res.status).toBe(201);
    const appt2Id = (await appt2Res.json()).appointment.id as string;

    // Agendamento de cliente HOMÔNIMA no mesmo dia NÃO pode ser agrupado junto!
    const apptHomonymRes = await createAppointmentRoute(
      jsonReq("http://localhost/api/appts", "POST", recepCookie, {
        customerProfileId: customerHomonymId,
        professionalProfileId: prof1Id,
        serviceId: serviceEscovaId,
        date: TEST_DATE,
        startTime: "11:00",
      }),
      locParams,
    );
    const apptHomonymId = (await apptHomonymRes.json()).appointment.id as string;

    // Tenta agrupar cliente1 + cliente homônima -> BLOQUEADO (400)
    const badGroupRes = await openCommandRoute(
      jsonReq("http://localhost/api/commands", "POST", recepCookie, {
        appointmentIds: [appt1Id, apptHomonymId],
      }),
      locParams,
    );
    expect(badGroupRes.status).toBe(400);

    // 2) Abre comanda agrupando os 2 agendamentos da customer1
    const openRes = await openCommandRoute(
      jsonReq("http://localhost/api/commands", "POST", recepCookie, {
        appointmentIds: [appt1Id, appt2Id],
        idempotencyKey: "cmd-open-key-1",
      }),
      locParams,
    );
    expect(openRes.status).toBe(201);
    const openedBody = await openRes.json();
    let cmd = openedBody.command;
    expect(cmd.commandNumber).toBe(1);
    expect(cmd.originType).toBe("appointment");
    expect(cmd.status).toBe("open");
    expect(cmd.items).toHaveLength(2);
    expect(cmd.subtotalServicesCents).toBe(15000);
    expect(cmd.netTotalCents).toBe(15000);
    // appt1 estava completed (realizado), appt2 ainda scheduled (não realizado)
    expect(cmd.unperformedServicesCount).toBe(1);

    // Verifica badge de comanda na agenda
    const agendaRes = await getAgendaRoute(
      jsonReq(
        `http://localhost/api/appointments?date=${TEST_DATE}`,
        "GET",
        recepCookie,
      ),
      locParams,
    );
    const agendaBody = await agendaRes.json();
    const agendaAppt1 = agendaBody.appointments.find(
      (a: { id: string }) => a.id === appt1Id,
    );
    expect(agendaAppt1.linkedCommand).toEqual({
      id: cmd.id,
      commandNumber: 1,
      status: "open",
      financialStatus: "pending",
      netTotalCents: 15000,
    });
    const agendaAppt2 = agendaBody.appointments.find(
      (a: { id: string }) => a.id === appt2Id,
    );
    expect(agendaAppt2.linkedCommand).toEqual({
      id: cmd.id,
      commandNumber: 1,
      status: "open",
      financialStatus: "pending",
      netTotalCents: 15000,
    });

    // Garante ausência de campos de remuneração/comissão no DTO da recepção
    const serialized = JSON.stringify(cmd);
    expect(serialized).not.toMatch(/commission|remuneracao/i);

    // 3) Inclui serviço avulso, produto vendido e gorjeta
    const cmdParams = {
      params: Promise.resolve({
        organizationSlug: orgA.slug,
        locationSlug: locA1.slug,
        commandId: cmd.id,
      }),
    };

    const addSvcRes = await addItemRoute(
      jsonReq("http://localhost/api/items", "POST", recepCookie, {
        expectedVersion: cmd.version,
        itemType: "service",
        serviceId: serviceManicureId,
        professionalProfileId: prof2Id,
        quantity: 1,
        discountCents: 1000,
        discountReason: "Desconto fidelidade cliente",
      }),
      cmdParams,
    );
    expect(addSvcRes.status).toBe(201);
    cmd = (await addSvcRes.json()).command;

    const addProdRes = await addItemRoute(
      jsonReq("http://localhost/api/items", "POST", recepCookie, {
        expectedVersion: cmd.version,
        itemType: "product",
        productId: productShampooId,
        quantity: 2,
      }),
      cmdParams,
    );
    expect(addProdRes.status).toBe(201);
    cmd = (await addProdRes.json()).command;

    const addTipRes = await addItemRoute(
      jsonReq("http://localhost/api/items", "POST", recepCookie, {
        expectedVersion: cmd.version,
        itemType: "tip",
        professionalProfileId: prof1Id,
        unitPriceCents: 2000,
      }),
      cmdParams,
    );
    expect(addTipRes.status).toBe(201);
    cmd = (await addTipRes.json()).command;

    // Serviços: 100 + 50 + 50 = 200 (20000); Produtos: 2*60 = 120 (12000); Gorjeta: 20 (2000)
    // Desconto item: 10 (1000); Descontável: 310 (31000)
    expect(cmd.subtotalServicesCents).toBe(20000);
    expect(cmd.subtotalProductsCents).toBe(12000);
    expect(cmd.subtotalTipsCents).toBe(2000);
    expect(cmd.itemDiscountsCents).toBe(1000);
    expect(cmd.netTotalCents).toBe(33000);

    // 4) Rejeita desconto global superior ao subtotal descontável (31001 > 31000 mesmo havendo gorjeta de 2000!)
    const overDiscRes = await patchCommandRoute(
      jsonReq("http://localhost/api/cmd", "PATCH", recepCookie, {
        expectedVersion: cmd.version,
        globalDiscountCents: 31001,
        reason: "Tentativa acima do limite",
      }),
      cmdParams,
    );
    expect(overDiscRes.status).toBe(400);

    // Aplica desconto global válido de R$ 15,00
    const goodDiscRes = await patchCommandRoute(
      jsonReq("http://localhost/api/cmd", "PATCH", recepCookie, {
        expectedVersion: cmd.version,
        globalDiscountCents: 1500,
        reason: "Pacote combinado na recepção",
      }),
      cmdParams,
    );
    expect(goodDiscRes.status).toBe(200);
    cmd = (await goodDiscRes.json()).command;
    expect(cmd.globalDiscountCents).toBe(1500);
    expect(cmd.totalDiscountCents).toBe(2500);
    expect(cmd.netTotalCents).toBe(31500);

    // 5) Marca serviço pendente como realizado e marca pronta para receber
    const pendingItem = cmd.items.find(
      (i: { appointmentId: string | null }) => i.appointmentId === appt2Id,
    );
    const updRes = await updateItemRoute(
      jsonReq("http://localhost/api/item", "PATCH", recepCookie, {
        expectedVersion: cmd.version,
        servicePerformed: true,
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          commandId: cmd.id,
          itemId: pendingItem.id,
        }),
      },
    );
    expect(updRes.status).toBe(200);
    cmd = (await updRes.json()).command;
    expect(cmd.unperformedServicesCount).toBe(0);

    const readyRes = await transitionCommandStatusRoute(
      jsonReq("http://localhost/api/status", "POST", recepCookie, {
        expectedVersion: cmd.version,
        status: "ready_for_payment",
      }),
      cmdParams,
    );
    expect(readyRes.status).toBe(200);
    cmd = (await readyRes.json()).command;
    expect(cmd.status).toBe("ready_for_payment");
    expect(cmd.history.length).toBeGreaterThanOrEqual(7);

    // 6) Cancela comanda com motivo -> preserva histórico, NÃO cancela agendamento já concluído, libera vínculo
    const cancelRes = await transitionCommandStatusRoute(
      jsonReq("http://localhost/api/status", "POST", recepCookie, {
        expectedVersion: cmd.version,
        status: "cancelled",
        reason: "Cliente solicitou refazer comanda separada",
      }),
      cmdParams,
    );
    expect(cancelRes.status).toBe(200);
    cmd = (await cancelRes.json()).command;
    expect(cmd.status).toBe("cancelled");

    // Comanda cancelada é imutável
    const editAfterCancel = await addItemRoute(
      jsonReq("http://localhost/api/items", "POST", recepCookie, {
        expectedVersion: cmd.version,
        itemType: "tip",
        professionalProfileId: prof1Id,
        unitPriceCents: 500,
      }),
      cmdParams,
    );
    expect(editAfterCancel.status).toBe(409);

    // Agendamento concluído permanece "completed" na base!
    const db = getDb();
    const [apptAfterCancel] = await db
      .select({ status: appointments.status })
      .from(appointments)
      .where(eq(appointments.id, appt1Id));
    expect(apptAfterCancel?.status).toBe("completed");

    // E agora pode ser re-vinculado a uma nova comanda (#2)
    const reopenNewRes = await openCommandRoute(
      jsonReq("http://localhost/api/commands", "POST", recepCookie, {
        appointmentIds: [appt1Id],
      }),
      locParams,
    );
    expect(reopenNewRes.status).toBe(201);
    expect((await reopenNewRes.json()).command.commandNumber).toBe(2);
  });

  it("garante concorrência transacional, anti-duplicidade de vínculo, idempotência e bloqueios de catálogo/preço", async () => {
    const locParams = {
      params: Promise.resolve({
        organizationSlug: orgA.slug,
        locationSlug: locA1.slug,
      }),
    };

    const apptRes = await createAppointmentRoute(
      jsonReq("http://localhost/api/appts", "POST", recepCookie, {
        customerProfileId: customer1Id,
        professionalProfileId: prof1Id,
        serviceId: serviceEscovaId,
        date: TEST_DATE,
        startTime: "14:00",
      }),
      locParams,
    );
    const apptId = (await apptRes.json()).appointment.id as string;

    // 1) Concorrência real: 2 recepcionistas tentam abrir comanda para o MESMO agendamento simultaneamente
    const [r1, r2] = await Promise.all([
      openCommandRoute(
        jsonReq("http://localhost/api/commands", "POST", recepCookie, {
          appointmentIds: [apptId],
        }),
        locParams,
      ),
      openCommandRoute(
        jsonReq("http://localhost/api/commands", "POST", ownerCookie, {
          appointmentIds: [apptId],
        }),
        locParams,
      ),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    // 2) Idempotência sob concorrência na comanda avulsa
    const [idem1, idem2] = await Promise.all([
      openCommandRoute(
        jsonReq("http://localhost/api/commands", "POST", recepCookie, {
          customerProfileId: customer1Id,
          idempotencyKey: "walkin-idem-race-99",
        }),
        locParams,
      ),
      openCommandRoute(
        jsonReq("http://localhost/api/commands", "POST", recepCookie, {
          customerProfileId: customer1Id,
          idempotencyKey: "walkin-idem-race-99",
        }),
        locParams,
      ),
    ]);
    expect([idem1.status, idem2.status].every((s) => s === 200 || s === 201)).toBe(true);
    const cmdIdem1 = (await idem1.json()).command;
    const cmdIdem2 = (await idem2.json()).command;
    expect(cmdIdem1.id).toBe(cmdIdem2.id);
    expect(cmdIdem1.originType).toBe("walk_in");

    const cmdParams = {
      params: Promise.resolve({
        organizationSlug: orgA.slug,
        locationSlug: locA1.slug,
        commandId: cmdIdem1.id,
      }),
    };

    // 3) Validações de catálogo, preço nulo e profissional não habilitado
    const inactiveSvcRes = await addItemRoute(
      jsonReq("http://localhost/api/items", "POST", recepCookie, {
        expectedVersion: cmdIdem1.version,
        itemType: "service",
        serviceId: serviceInactiveId,
        professionalProfileId: prof1Id,
      }),
      cmdParams,
    );
    expect(inactiveSvcRes.status).toBe(400);

    const nullPriceSvcRes = await addItemRoute(
      jsonReq("http://localhost/api/items", "POST", recepCookie, {
        expectedVersion: cmdIdem1.version,
        itemType: "service",
        serviceId: serviceSobConsultaId,
        professionalProfileId: prof1Id,
      }),
      cmdParams,
    );
    expect(nullPriceSvcRes.status).toBe(400);

    const explicitNullPriceRes = await addItemRoute(
      jsonReq("http://localhost/api/items", "POST", recepCookie, {
        expectedVersion: cmdIdem1.version,
        itemType: "service",
        serviceId: serviceEscovaId,
        professionalProfileId: prof1Id,
        unitPriceCents: null,
      }),
      cmdParams,
    );
    expect(explicitNullPriceRes.status).toBe(400);

    // Profissional 2 NÃO está habilitada para Escova
    const wrongProfRes = await addItemRoute(
      jsonReq("http://localhost/api/items", "POST", recepCookie, {
        expectedVersion: cmdIdem1.version,
        itemType: "service",
        serviceId: serviceEscovaId,
        professionalProfileId: prof2Id,
      }),
      cmdParams,
    );
    expect(wrongProfRes.status).toBe(400);

    // Produto inativo rejeitado
    const inactiveProdRes = await addItemRoute(
      jsonReq("http://localhost/api/items", "POST", recepCookie, {
        expectedVersion: cmdIdem1.version,
        itemType: "product",
        productId: productInactiveId,
      }),
      cmdParams,
    );
    expect(inactiveProdRes.status).toBe(400);

    // Versão obsoleta -> 409 CONFLICT
    const validAdd = await addItemRoute(
      jsonReq("http://localhost/api/items", "POST", recepCookie, {
        expectedVersion: cmdIdem1.version,
        itemType: "product",
        productId: productShampooId,
      }),
      cmdParams,
    );
    expect(validAdd.status).toBe(201);
    const staleVersionRes = await addItemRoute(
      jsonReq("http://localhost/api/items", "POST", recepCookie, {
        expectedVersion: cmdIdem1.version, // stale!
        itemType: "product",
        productId: productShampooId,
      }),
      cmdParams,
    );
    expect(staleVersionRes.status).toBe(409);

    // Remover item sem motivo rejeitado; com motivo funciona
    const cmdLatest = (await validAdd.json()).command;
    const itemId = cmdLatest.items[0].id as string;
    const badRemove = await removeItemRoute(
      jsonReq("http://localhost/api/item", "DELETE", recepCookie, {
        expectedVersion: cmdLatest.version,
        reason: "x",
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          commandId: cmdLatest.id,
          itemId,
        }),
      },
    );
    expect(badRemove.status).toBe(400);

    const okRemove = await removeItemRoute(
      jsonReq("http://localhost/api/item", "DELETE", recepCookie, {
        expectedVersion: cmdLatest.version,
        reason: "Cliente desistiu do shampoo",
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          commandId: cmdLatest.id,
          itemId,
        }),
      },
    );
    expect(okRemove.status).toBe(200);
    const afterRem = (await okRemove.json()).command;
    expect(afterRem.items).toHaveLength(0);
    expect(afterRem.removedItems).toHaveLength(1);
    expect(afterRem.netTotalCents).toBe(0);
  });

  it("impõe isolamento multi-tenant, unidade, perfis granulares, profissional e superadmin sem acesso implícito", async () => {
    const locA1Params = {
      params: Promise.resolve({
        organizationSlug: orgA.slug,
        locationSlug: locA1.slug,
      }),
    };

    // Abre comanda na Matriz com 1 item da prof1 e 1 item da prof2
    const opened = await (
      await openCommandRoute(
        jsonReq("http://localhost/api/commands", "POST", recepCookie, {
          customerProfileId: customer1Id,
        }),
        locA1Params,
      )
    ).json();
    let cmd = opened.command;
    const cmdParamsA1 = {
      params: Promise.resolve({
        organizationSlug: orgA.slug,
        locationSlug: locA1.slug,
        commandId: cmd.id,
      }),
    };

    cmd = (
      await (
        await addItemRoute(
          jsonReq("http://localhost/api/items", "POST", recepCookie, {
            expectedVersion: cmd.version,
            itemType: "service",
            serviceId: serviceEscovaId,
            professionalProfileId: prof1Id,
          }),
          cmdParamsA1,
        )
      ).json()
    ).command;

    cmd = (
      await (
        await addItemRoute(
          jsonReq("http://localhost/api/items", "POST", recepCookie, {
            expectedVersion: cmd.version,
            itemType: "service",
            serviceId: serviceManicureId,
            professionalProfileId: prof2Id,
          }),
          cmdParamsA1,
        )
      ).json()
    ).command;

    // 1) Cross-tenant (Org B tentando acessar comanda da Org A por ID direto) -> 404/403
    const crossTenantRes = await getCommandRoute(
      jsonReq("http://localhost/api/cmd", "GET", ownerBCookie),
      {
        params: Promise.resolve({
          organizationSlug: orgB.slug,
          locationSlug: locB1.slug,
          commandId: cmd.id,
        }),
      },
    );
    expect([403, 404]).toContain(crossTenantRes.status);

    const crossTenantOnARoute = await getCommandRoute(
      jsonReq("http://localhost/api/cmd", "GET", ownerBCookie),
      cmdParamsA1,
    );
    expect(crossTenantOnARoute.status).toBe(403);

    // 2) Cross-unit (Filial A2 tentando acessar comanda da Matriz A1) -> 404
    const crossUnitRes = await getCommandRoute(
      jsonReq("http://localhost/api/cmd", "GET", ownerCookie),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA2.slug,
          commandId: cmd.id,
        }),
      },
    );
    expect(crossUnitRes.status).toBe(404);

    // 3) Superadmin não tem acesso operacional implícito -> 403
    const superRes = await listCommandsRoute(
      jsonReq("http://localhost/api/commands", "GET", superadminCookie),
      locA1Params,
    );
    expect(superRes.status).toBe(403);

    // 4) Profissional padrão NÃO recebe permissão automática de comandas -> 403
    const profListRes = await listCommandsRoute(
      jsonReq("http://localhost/api/commands", "GET", profCookie),
      locA1Params,
    );
    expect(profListRes.status).toBe(403);
    const profOwnDenied = await listCommandsRoute(
      jsonReq("http://localhost/api/commands?scope=own", "GET", profCookie),
      locA1Params,
    );
    expect(profOwnDenied.status).toBe(403);

    // 5) Profissional autorizado com `commands:view_own` vê APENAS seus próprios itens (Manicure da prof2)
    const profOwnAllowed = await listCommandsRoute(
      jsonReq(
        "http://localhost/api/commands?scope=own",
        "GET",
        profWithOwnViewCookie,
      ),
      locA1Params,
    );
    expect(profOwnAllowed.status).toBe(200);
    const ownBody = await profOwnAllowed.json();
    expect(ownBody.items).toHaveLength(1);
    expect(ownBody.items[0].descriptionSnapshot).toBe("Manicure Completa");
    // Mas NÃO acessa detalhe completo da comanda nem pode abrir comanda
    const profFullDenied = await getCommandRoute(
      jsonReq("http://localhost/api/cmd", "GET", profWithOwnViewCookie),
      cmdParamsA1,
    );
    expect(profFullDenied.status).toBe(403);

    // 6) Perfil restrito (sem commands:discount / commands:cancel) bloqueado em desconto e cancelamento
    const noDiscRes = await patchCommandRoute(
      jsonReq("http://localhost/api/cmd", "PATCH", limitedRecepCookie, {
        expectedVersion: cmd.version,
        globalDiscountCents: 500,
        reason: "Tentativa sem permissão",
      }),
      cmdParamsA1,
    );
    expect(noDiscRes.status).toBe(403);

    const noCancelRes = await transitionCommandStatusRoute(
      jsonReq("http://localhost/api/status", "POST", limitedRecepCookie, {
        expectedVersion: cmd.version,
        status: "cancelled",
        reason: "Tentativa sem permissão",
      }),
      cmdParamsA1,
    );
    expect(noCancelRes.status).toBe(403);

    // Também bloqueia linkar agendamento sem permissão manage
    const linkDenied = await linkAppointmentsRoute(
      jsonReq("http://localhost/api/link", "POST", profWithOwnViewCookie, {
        expectedVersion: cmd.version,
        appointmentIds: [crypto.randomUUID()],
      }),
      cmdParamsA1,
    );
    expect(linkDenied.status).toBe(403);
  });
  it("separa estornada de encerrada na listagem, contadores e filtro", async () => {
    const db=getDb();
    const base={organizationId:orgA.id,locationId:locA1.id,customerProfileId:customer1Id,originType:"walk_in" as const,status:"closed" as const,openedAt:new Date("2026-07-16T04:00:00Z"),closedAt:new Date("2026-07-16T05:00:00Z")};
    await db.insert(commands).values([{...base,commandNumber:1,financialStatus:"settled"},{...base,commandNumber:2,financialStatus:"refunded",refundedAt:new Date("2026-07-16T06:00:00Z")}]);
    const params={params:Promise.resolve({organizationSlug:orgA.slug,locationSlug:locA1.slug})};
    const list=async(status:string)=>{
      const res=await listCommandsRoute(jsonReq("http://localhost/api/commands?page=1&status="+status,"GET",recepCookie),params);
      expect(res.status).toBe(200);return res.json();
    };
    const all=await list("all");
    expect(all.counts).toMatchObject({all:2,closed:1,refunded:1});
    expect(all.commands).toHaveLength(2);
    expect((await list("closed")).commands.map((c:{commandNumber:number})=>c.commandNumber)).toEqual([1]);
    expect((await list("refunded")).commands.map((c:{commandNumber:number})=>c.commandNumber)).toEqual([2]);
  });
  it("aplica busca, situação, data local e profissional antes da paginação de mais de 120 comandas, preservando escopo", async () => {
    const db = getDb();
    const base = {
      organizationId: orgA.id,
      locationId: locA1.id,
      customerProfileId: customer1Id,
      originType: "walk_in" as const,
    };
    const [older] = await db.insert(commands).values({
      ...base, commandNumber: 1, status: "closed", financialStatus: "settled",
      isLegacyImport: true, legacyCommandCode: "987654321",
      openedAt: new Date("2026-07-16T02:59:00Z"),
      closedAt: new Date("2026-07-16T03:00:00Z"),
      subtotalServicesCents: 3500, grossSubtotalCents: 3500, netTotalCents: 3500,
    }).returning({ id: commands.id });
    await db.insert(commands).values(Array.from({ length: 130 }, (_, i) => ({
      ...base, commandNumber: i + 2, openedAt: new Date("2026-07-16T04:00:00Z"),
    })));
    await db.update(commands).set({ status: "cancelled", cancellationReason: "Cancelamento sintético" })
      .where(eq(commands.commandNumber, 2));
    await db.update(commands).set({ status: "ready_for_payment" }).where(eq(commands.commandNumber, 3));
    await db.insert(commands).values([
      { ...base, commandNumber: 1, locationId: locA2.id },
      { ...base, commandNumber: 500, customerProfileId: null,
        commandKind: "professional_consumption", consumerProfessionalProfileId: prof1Id },
    ]);
    // Nome histórico diferente do atual: identidade por ID, não por texto.
    await db.insert(commandItems).values({
      organizationId: orgA.id, locationId: locA1.id, commandId: older.id,
      itemType: "service", originType: "manual", serviceId: serviceEscovaId,
      professionalProfileId: prof1Id, professionalNameSnapshot: "NOME HISTÓRICO",
      descriptionSnapshot: "Serviço sintético", unitPriceCents: 3500,
      grossAmountCents: 3500, netAmountCents: 3500,
    });
    await db.update(professionalProfiles).set({ status: "inactive" })
      .where(eq(professionalProfiles.id, prof1Id));

    const locParams = { params: Promise.resolve({ organizationSlug: orgA.slug, locationSlug: locA1.slug }) };
    const list = async (query: string) => {
      const res = await listCommandsRoute(jsonReq(`http://localhost/api/commands?${query}`, "GET", recepCookie), locParams);
      expect(res.status).toBe(200);
      return res.json();
    };

    const first = await list("page=1&pageSize=50");
    expect(first.total).toBe(131);
    expect(first.totalPages).toBe(3);
    expect(first.counts).toEqual({ all: 131, open: 128, closed: 1, cancelled: 1, ready_for_payment: 1, refunded: 0 });
    expect(first.commands).toHaveLength(50);
    expect(first.commands[0].commandNumber).toBe(131);
    expect(first.professionalOptions).toContainEqual(expect.objectContaining({ professionalProfileId: prof1Id }));
    const second = await list("page=2&pageSize=50");
    expect(second.commands).toHaveLength(50);
    expect(second.commands[0].commandNumber).toBe(81);
    const third = await list("page=99&pageSize=50");
    expect(third.page).toBe(3);
    expect(third.commands).toHaveLength(31);
    expect(third.commands.at(-1).id).toBe(older.id);

    const filtered = await list(`page=1&search=987654321&status=closed&professionalId=${prof1Id}&date=2026-07-15`);
    expect(filtered.total).toBe(1);
    expect(filtered.commands[0]).toMatchObject({ id: older.id, netTotalCents: 3500, professionalNames: ["NOME HISTÓRICO"], activeItemsCount: 1 });
    expect(filtered.counts.all).toBe(131);
    const sameDateNextDay = await list("page=1&date=2026-07-16");
    expect(sameDateNextDay.total).toBe(130);
    const cancelled = await list("page=1&status=cancelled");
    expect(cancelled.total).toBe(1);
    expect(cancelled.commands[0].commandNumber).toBe(2);
    const open = await list("page=1&status=open");
    expect(open.total).toBe(128);
    const ready = await list("page=1&status=ready_for_payment");
    expect(ready.total).toBe(1);
    const denied = await list(`page=1&professionalId=${prof2Id}`);
    expect(denied.total).toBe(0);
    const byName = await list("page=1&search=mar%C3%ADa%20silva");
    expect(byName.total).toBe(131);
    const noWildcard = await list("page=1&search=%25");
    expect(noWildcard.total).toBe(0);
    const legacyShape = await list("search=987654321");
    expect(Object.keys(legacyShape)).toEqual(["commands"]);
    expect(legacyShape.commands[0].id).toBe(older.id);
  });

  it("limita comandas e contadores ao mês local, permite histórico aberto e valida intervalos inclusivos", async () => {
    const db = getDb();
    const base = {
      organizationId: orgA.id, locationId: locA1.id, customerProfileId: customer1Id,
      originType: "walk_in" as const,
    };
    await db.insert(commands).values(Array.from({ length: 130 }, (_, i) => ({
      ...base, commandNumber: i + 10, openedAt: new Date("2026-12-15T12:00:00Z"),
    })));
    const [old] = await db.insert(commands).values([
      { ...base, commandNumber: 1, openedAt: new Date("2026-12-01T03:59:59.999Z"),
        isLegacyImport: true, legacyCommandCode: "987654321" },
      { ...base, commandNumber: 2, openedAt: new Date("2026-12-01T04:00:00Z"), status: "closed", financialStatus: "settled" },
      { ...base, commandNumber: 3, openedAt: new Date("2027-01-01T03:59:59.999Z"), status: "cancelled", cancellationReason: "Teste sintético" },
      { ...base, commandNumber: 4, openedAt: new Date("2027-01-01T04:00:00Z") },
      { ...base, commandNumber: 5, openedAt: new Date("2028-02-01T04:00:00Z") },
      { ...base, commandNumber: 6, openedAt: new Date("2028-03-01T03:59:59.999Z") },
      { ...base, commandNumber: 7, openedAt: new Date("2028-03-01T04:00:00Z") },
      { ...base, commandNumber: 1, locationId: locA2.id, openedAt: new Date("2026-12-05T12:00:00Z") },
      { ...base, commandNumber: 500, customerProfileId: null, commandKind: "professional_consumption",
        consumerProfessionalProfileId: prof1Id, openedAt: new Date("2026-12-05T12:00:00Z") },
    ]).returning({ id: commands.id });
    await db.insert(commandItems).values({
      organizationId: orgA.id, locationId: locA1.id, commandId: old.id,
      itemType: "service", originType: "manual", serviceId: serviceEscovaId,
      professionalProfileId: prof1Id, professionalNameSnapshot: "NOME HISTÓRICO",
      descriptionSnapshot: "Serviço sintético", unitPriceCents: 0,
      grossAmountCents: 0, netAmountCents: 0,
    });
    await db.update(professionalProfiles).set({ status: "inactive" }).where(eq(professionalProfiles.id, prof1Id));
    const locParams = { params: Promise.resolve({ organizationSlug: orgA.slug, locationSlug: locA1.slug }) };
    const list = async (query: string, status = 200) => {
      const res = await listCommandsRoute(jsonReq(`http://localhost/api/commands?${query}`, "GET", recepCookie), locParams);
      expect(res.status).toBe(status);
      return res.json();
    };
    const dec = "dateFrom=2026-12-01&dateTo=2026-12-31";
    const first = await list(`page=1&pageSize=50&${dec}`);
    expect(first.total).toBe(132);
    expect(first.counts).toEqual({ all: 132, open: 130, closed: 1, cancelled: 1, ready_for_payment: 0, refunded: 0 });
    expect(first.commands[0].commandNumber).toBe(3);
    expect(first.professionalOptions).not.toContainEqual(expect.objectContaining({ professionalProfileId: prof1Id }));
    const last = await list(`page=3&pageSize=50&${dec}`);
    expect(last.commands).toHaveLength(32);
    expect(last.commands.at(-1).commandNumber).toBe(2);
    const january = await list("page=1&dateFrom=2027-01-01&dateTo=2027-01-31");
    expect(january.counts.all).toBe(1);
    expect(january.commands[0].commandNumber).toBe(4);
    const leap = await list("page=1&dateFrom=2028-02-01&dateTo=2028-02-29");
    expect(leap.total).toBe(2);
    expect(leap.commands.map((c: { commandNumber: number }) => c.commandNumber)).toEqual([6, 5]);
    const nov = await list(`page=1&dateFrom=2026-11-01&dateTo=2026-11-30&status=open&search=987654321&professionalId=${prof1Id}`);
    expect(nov.total).toBe(1);
    expect(nov.commands[0].id).toBe(old.id);
    expect(nov.counts.all).toBe(1);
    expect(nov.professionalOptions).toContainEqual(expect.objectContaining({ professionalProfileId: prof1Id }));
    const all = await list("page=1&search=987654321");
    expect(all.total).toBe(1);
    expect(all.counts.all).toBe(137);
    expect(all.commands[0].id).toBe(old.id);
    const filtered = await list(`page=1&status=closed&${dec}`);
    expect(filtered.total).toBe(1);
    expect(filtered.counts.all).toBe(132);
    await list("page=1&dateFrom=2026-12-31&dateTo=2026-12-01", 400);
    await list("page=1&dateFrom=2027-02-29&dateTo=2027-03-01", 400);
    await list("page=1&dateFrom=2026-12-01", 400);
  });

});

import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  GET as getAgendaRoute,
  POST as createAppointmentRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/appointments/route";
import { POST as openCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/route";
import { PATCH as rescheduleAppointmentRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/appointments/[appointmentId]/route";
import { POST as transitionAppointmentStatusRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/appointments/[appointmentId]/status/route";
import { PUT as setLocationHoursRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/availability/location-hours/route";
import { POST as createExceptionRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/availability/professionals/[professionalId]/exceptions/route";
import { PUT as setProfScheduleRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/availability/professionals/[professionalId]/schedule/route";
import { POST as createCustomerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/customers/route";
import { POST as upsertProfLinkRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/professional-links/route";
import { POST as createServiceRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/route";
import { PATCH as updateServiceRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/[serviceId]/route";
import { POST as createTeamRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/team/route";
import { closeDb, getDb } from "@/db";
import {
  account as accountTable,
  appointments,
  locations,
  memberships,
  organizations,
  persons,
  professionalProfiles,
  staffLocationLinks,
  roleAssignments,
  user as userTable,
} from "@/db/schema";
import { createOwnAppointment, suggestOwnAppointmentSlots, listCustomerAppointments } from "@/modules/appointments/service";
import { searchOwnBookingCustomers, listOwnBookingServices } from "@/modules/professional-portal/booking-scope";
import { addDaysToIsoDate, getTodayIsoInTimeZone, getWeekdayForIsoDate } from "@/lib/time-slots";
import { getOwnAgenda } from "@/modules/professional-portal/service";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { signInWithEmailPassword } from "@/modules/auth/service";
import {
  extractCookieHeaderFromSetCookie,
  resetAndMigrateTestDatabase,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";

function jsonReq(
  url: string,
  method: "GET" | "POST" | "PUT" | "PATCH",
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

describe("Plano 03B — Agenda de Recepção, Concorrência Transacional, Snapshot e Isolamento", () => {
  let orgA: { id: string; slug: string };
  let orgB: { id: string; slug: string };
  let locA1: { id: string; slug: string };
  let locA2: { id: string; slug: string };
  let locB1: { id: string; slug: string };
  let ownerCookie: string;
  let ownerUserId: string;
  let recepCookie: string;
  let profUserCookie: string;
  let profUserId: string;
  let ownerBCookie: string;
  let prof1Id: string;
  let prof2Id: string;
  let serviceEscovaId: string;
  let serviceManicureId: string;
  let customer1Id: string;
  let customer2Id: string;

  // 2026-07-15 é quarta-feira (weekday = 3)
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
      .values({ name: "Escovato Teste", slug: "escovato-teste", status: "active" })
      .returning();
    const [b] = await db
      .insert(organizations)
      .values({ name: "Outro Salão", slug: "outro-salao", status: "active" })
      .returning();
    orgA = { id: a!.id, slug: a!.slug };
    orgB = { id: b!.id, slug: b!.slug };

    const [la1] = await db
      .insert(locations)
      .values({
        organizationId: orgA.id,
        name: "Unidade Centro",
        slug: "centro",
        timezone: "America/Cuiaba",
        status: "active",
      })
      .returning();
    const [la2] = await db
      .insert(locations)
      .values({
        organizationId: orgA.id,
        name: "Unidade Jardins",
        slug: "jardins",
        timezone: "America/Cuiaba",
        status: "active",
      })
      .returning();
    const [lb1] = await db
      .insert(locations)
      .values({
        organizationId: orgB.id,
        name: "Unidade Norte",
        slug: "norte",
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
      });
    };

    const owner = await makeUser("Clara Owner", "owner@escovato.test");
    ownerCookie = owner.cookie;
    ownerUserId = owner.id;
    await grant(owner.id, orgA.id, null, "proprietario");
    await grant(owner.id, orgA.id, locA1.id, "proprietario");
    await grant(owner.id, orgA.id, locA2.id, "proprietario");

    const recep = await makeUser("Beatriz Recep", "recep@escovato.test");
    recepCookie = recep.cookie;
    await grant(recep.id, orgA.id, locA1.id, "recepcionista");

    const profU = await makeUser("Patrícia Prof", "patricia@escovato.test");
    profUserCookie = profU.cookie;
    profUserId = profU.id;
    await grant(profU.id, orgA.id, locA1.id, "profissional");

    const ownerB = await makeUser("Carlos B", "owner@outro.test");
    ownerBCookie = ownerB.cookie;
    await grant(ownerB.id, orgB.id, null, "proprietario");
    await grant(ownerB.id, orgB.id, locB1.id, "proprietario");

    // 2 profissionais (prof1 com userId vinculado e presente em Centro+Jardins; prof2 sem login)
    const p1 = await (
      await createTeamRoute(
        jsonReq(
          "http://localhost:3000/api/organizations/escovato-teste/locations/centro/team",
          "POST",
          ownerCookie,
          {
            fullName: "Patrícia Alves",
            phone: "(65) 99000-0001",
            locationIds: [locA1.id, locA2.id],
            isProfessional: true,
            displayName: "Patrícia",
            colorToken: "terracotta",
          },
        ),
        {
          params: Promise.resolve({
            organizationSlug: orgA.slug,
            locationSlug: locA1.slug,
          }),
        },
      )
    ).json();
    prof1Id = p1.professional.id;
    // Vincula explicitamente a conta de login à pessoa de Patrícia para testar schedule:view_own
    await db
      .update(persons)
      .set({ userId: profUserId })
      .where(eq(persons.id, p1.personId));

    const p2 = await (
      await createTeamRoute(
        jsonReq(
          "http://localhost:3000/api/organizations/escovato-teste/locations/centro/team",
          "POST",
          ownerCookie,
          {
            fullName: "Fernanda Lima",
            phone: "(65) 99000-0002",
            locationIds: [locA1.id],
            isProfessional: true,
            displayName: "Fernanda",
            colorToken: "sage",
          },
        ),
        {
          params: Promise.resolve({
            organizationSlug: orgA.slug,
            locationSlug: locA1.slug,
          }),
        },
      )
    ).json();
    prof2Id = p2.professional.id;

    // 2 serviços (Escova 60 min R$ 110,00; Manicure 45 min R$ 45,00)
    const s1 = await (
      await createServiceRoute(
        jsonReq(
          "http://localhost:3000/api/organizations/escovato-teste/locations/centro/services",
          "POST",
          ownerCookie,
          {
            name: "Escova modelada",
            durationMinutes: 60,
            priceCents: 11000,
            bookable: true,
          },
        ),
        {
          params: Promise.resolve({
            organizationSlug: orgA.slug,
            locationSlug: locA1.slug,
          }),
        },
      )
    ).json();
    serviceEscovaId = s1.id;

    const s2 = await (
      await createServiceRoute(
        jsonReq(
          "http://localhost:3000/api/organizations/escovato-teste/locations/centro/services",
          "POST",
          ownerCookie,
          {
            name: "Manicure",
            durationMinutes: 45,
            priceCents: 4500,
            bookable: true,
          },
        ),
        {
          params: Promise.resolve({
            organizationSlug: orgA.slug,
            locationSlug: locA1.slug,
          }),
        },
      )
    ).json();
    serviceManicureId = s2.id;

    // Habilita serviços (prof1: Escova em Centro e Jardins; prof2: Manicure em Centro)
    await upsertProfLinkRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/services/professional-links",
        "POST",
        ownerCookie,
        {
          professionalProfileId: prof1Id,
          serviceId: serviceEscovaId,
          enabled: true,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    await upsertProfLinkRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/jardins/services/professional-links",
        "POST",
        ownerCookie,
        {
          professionalProfileId: prof1Id,
          serviceId: serviceEscovaId,
          enabled: true,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA2.slug,
        }),
      },
    );
    await upsertProfLinkRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/services/professional-links",
        "POST",
        ownerCookie,
        {
          professionalProfileId: prof2Id,
          serviceId: serviceManicureId,
          enabled: true,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );

    // Horários: Centro 08:00–20:00, Jardins 08:00–20:00 na quarta (3)
    await setLocationHoursRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/availability/location-hours",
        "PUT",
        ownerCookie,
        { intervals: [{ weekday: 3, startMinute: "08:00", endMinute: "20:00" }] },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    await setLocationHoursRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/jardins/availability/location-hours",
        "PUT",
        ownerCookie,
        { intervals: [{ weekday: 3, startMinute: "08:00", endMinute: "20:00" }] },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA2.slug,
        }),
      },
    );

    // Expediente prof1 em Centro (08–12 e 13–19) e prof2 em Centro (08–12 e 13–18)
    await setProfScheduleRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/availability/professionals/${prof1Id}/schedule`,
        "PUT",
        ownerCookie,
        {
          intervals: [
            { weekday: 3, startMinute: "08:00", endMinute: "12:00" },
            { weekday: 3, startMinute: "13:00", endMinute: "19:00" },
          ],
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          professionalId: prof1Id,
        }),
      },
    );
    await setProfScheduleRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/availability/professionals/${prof2Id}/schedule`,
        "PUT",
        ownerCookie,
        {
          intervals: [
            { weekday: 3, startMinute: "08:00", endMinute: "12:00" },
            { weekday: 3, startMinute: "13:00", endMinute: "18:00" },
          ],
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          professionalId: prof2Id,
        }),
      },
    );

    // 2 clientes
    const c1 = await (
      await createCustomerRoute(
        jsonReq(
          "http://localhost:3000/api/organizations/escovato-teste/locations/centro/customers",
          "POST",
          recepCookie,
          { fullName: "Mariana Cliente", phone: "(65) 99000-0101" },
        ),
        {
          params: Promise.resolve({
            organizationSlug: orgA.slug,
            locationSlug: locA1.slug,
          }),
        },
      )
    ).json();
    customer1Id = c1.customer.id;

    const c2 = await (
      await createCustomerRoute(
        jsonReq(
          "http://localhost:3000/api/organizations/escovato-teste/locations/centro/customers",
          "POST",
          recepCookie,
          { fullName: "Carla Cliente", phone: "(65) 99000-0102" },
        ),
        {
          params: Promise.resolve({
            organizationSlug: orgA.slug,
            locationSlug: locA1.slug,
          }),
        },
      )
    ).json();
    customer2Id = c2.customer.id;
  });

  afterAll(async () => {
    await closeDb();
  });

  it("executa ciclo completo (agendar, snapshot imutável, agendamentos consecutivos, remarcar, status, cancelar e liberar vaga)", async () => {
    // 1) Recepcionista agenda Escova (09:00–10:00) com idempotencyKey
    const idemKey = "booking-req-001";
    const createRes = await createAppointmentRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
        "POST",
        recepCookie,
        {
          customerProfileId: customer1Id,
          professionalProfileId: prof1Id,
          serviceId: serviceEscovaId,
          date: TEST_DATE,
          startTime: "09:00",
          notes: "Cliente gosta de volume nas pontas.",
          idempotencyKey: idemKey,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(createRes.status).toBe(201);
    const { appointment: appt } = await createRes.json();
    expect(appt.serviceNameSnapshot).toBe("Escova modelada");
    expect(appt.durationMinutesSnapshot).toBe(60);
    expect(appt.priceCentsSnapshot).toBe(11000);
    expect(appt.status).toBe("scheduled");

    // 2) Clique repetido com mesma idempotencyKey retorna o mesmo agendamento sem duplicar
    const dupClick = await createAppointmentRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
        "POST",
        recepCookie,
        {
          customerProfileId: customer1Id,
          professionalProfileId: prof1Id,
          serviceId: serviceEscovaId,
          date: TEST_DATE,
          startTime: "09:00",
          idempotencyKey: idemKey,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(dupClick.status).toBe(200);
    const dupBody = await dupClick.json();
    expect(dupBody.deduplicated).toBe(true);
    expect(dupBody.appointment.id).toBe(appt.id);

    // 3) Permite agendamento consecutivo para a MESMA cliente (Manicure 10:00–10:45 com Fernanda)
    const consecutiveRes = await createAppointmentRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
        "POST",
        recepCookie,
        {
          customerProfileId: customer1Id,
          professionalProfileId: prof2Id,
          serviceId: serviceManicureId,
          date: TEST_DATE,
          startTime: "10:00",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(consecutiveRes.status).toBe(201);

    // 4) Editar preço/duração do serviço no catálogo NÃO altera snapshot do agendamento existente!
    await updateServiceRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/services/${serviceEscovaId}`,
        "PATCH",
        ownerCookie,
        {
          expectedVersion: 1,
          name: "Escova modelada Premium",
          durationMinutes: 75,
          priceCents: 15000,
          bookable: true,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          serviceId: serviceEscovaId,
        }),
      },
    );

    const history = await listCustomerAppointments({
      actor: {
        userId: ownerUserId,
        name: "Clara",
        email: "owner@escovato.test",
        accountStatus: "active",
        sessionId: "s",
        sessionExpiresAt: new Date(Date.now() + 3600_000),
      },
      organizationSlug: orgA.slug,
      locationSlug: locA1.slug,
      customerProfileId: customer1Id,
    });
    const histEscova = history.find((h) => h.id === appt.id);
    expect(histEscova?.serviceNameSnapshot).toBe("Escova modelada");
    expect(histEscova?.durationMinutesSnapshot).toBe(60);
    expect(histEscova?.priceCentsSnapshot).toBe(11000);

    // 5) Remarcação atômica (09:00 -> 14:00) e proteção de versão defasada
    const reschedOk = await rescheduleAppointmentRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments/${appt.id}`,
        "PATCH",
        recepCookie,
        {
          expectedVersion: 1,
          professionalProfileId: prof1Id,
          date: TEST_DATE,
          startTime: "14:00",
          notes: "Remarcado para a tarde.",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          appointmentId: appt.id,
        }),
      },
    );
    expect(reschedOk.status).toBe(200);
    const remarcado = await reschedOk.json();
    expect(remarcado.version).toBe(2);
    expect(remarcado.startMinute).toBe(14 * 60);

    // Versão antiga (1) gera 409 CONFLICT
    const staleResched = await rescheduleAppointmentRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments/${appt.id}`,
        "PATCH",
        recepCookie,
        {
          expectedVersion: 1,
          professionalProfileId: prof1Id,
          date: TEST_DATE,
          startTime: "15:00",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          appointmentId: appt.id,
        }),
      },
    );
    expect(staleResched.status).toBe(409);

    // 6) Cancelamento preserva registro no banco e libera o horário 14:00 para outro cliente
    const cancelRes = await transitionAppointmentStatusRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments/${appt.id}/status`,
        "POST",
        recepCookie,
        {
          expectedVersion: 2,
          status: "cancelled",
          cancellationReason: "Imprevisto da cliente",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          appointmentId: appt.id,
        }),
      },
    );
    expect(cancelRes.status).toBe(200);
    const cancelled = await cancelRes.json();
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.cancellationReason).toBe("Imprevisto da cliente");

    // Registro ainda existe no banco (não deletado!)
    const dbRows = await getDb()
      .select()
      .from(appointments)
      .where(eq(appointments.id, appt.id));
    expect(dbRows).toHaveLength(1);

    // Horário 14:00 agora está livre para customer2!
    const rebookFreedSlot = await createAppointmentRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
        "POST",
        recepCookie,
        {
          customerProfileId: customer2Id,
          professionalProfileId: prof1Id,
          serviceId: serviceEscovaId,
          date: TEST_DATE,
          startTime: "14:00",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(rebookFreedSlot.status).toBe(201);
  });

  it("garante concorrência transacional (apenas 1 vence em reservas simultâneas), bloqueia pausas/bloqueios e dupla reserva entre unidades", async () => {
    // 1) Dois usuários agendando o MESMO horário (10:00) simultaneamente -> exatamente 1 vence (201), 1 recebe 409!
    const [r1, r2] = await Promise.all([
      createAppointmentRoute(
        jsonReq(
          "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
          "POST",
          recepCookie,
          {
            customerProfileId: customer1Id,
            professionalProfileId: prof1Id,
            serviceId: serviceEscovaId,
            date: TEST_DATE,
            startTime: "10:00",
          },
        ),
        {
          params: Promise.resolve({
            organizationSlug: orgA.slug,
            locationSlug: locA1.slug,
          }),
        },
      ),
      createAppointmentRoute(
        jsonReq(
          "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
          "POST",
          ownerCookie,
          {
            customerProfileId: customer2Id,
            professionalProfileId: prof1Id,
            serviceId: serviceEscovaId,
            date: TEST_DATE,
            startTime: "10:00",
          },
        ),
        {
          params: Promise.resolve({
            organizationSlug: orgA.slug,
            locationSlug: locA1.slug,
          }),
        },
      ),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const conflictBody = r1.status === 409 ? await r1.json() : await r2.json();
    expect(conflictBody.error?.code).toBe("CONFLICT");
    expect(
      Array.isArray(conflictBody.error?.details?.suggestedStartMinutes),
    ).toBe(true);

    // 2) Encaixe sobreposto (10:30 com 10:00–11:00 ocupado) e pausa de almoço (11:30 com 60 min) -> 409!
    const squeezeIn = await createAppointmentRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
        "POST",
        recepCookie,
        {
          customerProfileId: customer2Id,
          professionalProfileId: prof1Id,
          serviceId: serviceEscovaId,
          date: TEST_DATE,
          startTime: "10:30",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(squeezeIn.status).toBe(409);

    const lunchCrossing = await createAppointmentRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
        "POST",
        recepCookie,
        {
          customerProfileId: customer2Id,
          professionalProfileId: prof1Id,
          serviceId: serviceEscovaId,
          date: TEST_DATE,
          startTime: "11:30",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(lunchCrossing.status).toBe(409);

    // 3) Bloqueio pontual (15:00–16:00) impede reserva às 15:00
    await createExceptionRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/availability/professionals/${prof1Id}/exceptions`,
        "POST",
        ownerCookie,
        {
          exceptionDate: TEST_DATE,
          kind: "block",
          startTime: "15:00",
          endTime: "16:00",
          reason: "Reunião",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          professionalId: prof1Id,
        }),
      },
    );
    const inBlock = await createAppointmentRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
        "POST",
        recepCookie,
        {
          customerProfileId: customer2Id,
          professionalProfileId: prof1Id,
          serviceId: serviceEscovaId,
          date: TEST_DATE,
          startTime: "15:00",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(inBlock.status).toBe(409);

    // 4) Plantão autorizado na Unidade Jardins (10:00–12:00) ainda NÃO permite dupla reserva às 10:00 pois prof1 já tem reserva em Centro!
    await createExceptionRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/jardins/availability/professionals/${prof1Id}/exceptions`,
        "POST",
        ownerCookie,
        {
          exceptionDate: TEST_DATE,
          kind: "extension",
          startTime: "10:00",
          endTime: "12:00",
          reason: "Plantão Jardins",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA2.slug,
          professionalId: prof1Id,
        }),
      },
    );
    const crossUnitDoubleBook = await createAppointmentRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/jardins/appointments",
        "POST",
        ownerCookie,
        {
          customerProfileId: customer2Id,
          professionalProfileId: prof1Id,
          serviceId: serviceEscovaId,
          date: TEST_DATE,
          startTime: "10:00",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA2.slug,
        }),
      },
    );
    expect(crossUnitDoubleBook.status).toBe(409);
  });

  it("restringe profissional à própria agenda (schedule:view_own) e isola agendamentos entre tenants", async () => {
    // Cria 1 reserva para prof1 (Patrícia) e 1 para prof2 (Fernanda)
    const a1 = await (
      await createAppointmentRoute(
        jsonReq(
          "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
          "POST",
          recepCookie,
          {
            customerProfileId: customer1Id,
            professionalProfileId: prof1Id,
            serviceId: serviceEscovaId,
            date: TEST_DATE,
            startTime: "08:00",
          },
        ),
        {
          params: Promise.resolve({
            organizationSlug: orgA.slug,
            locationSlug: locA1.slug,
          }),
        },
      )
    ).json();

    await createAppointmentRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
        "POST",
        recepCookie,
        {
          customerProfileId: customer2Id,
          professionalProfileId: prof2Id,
          serviceId: serviceManicureId,
          date: TEST_DATE,
          startTime: "08:00",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );

    // Profissional (Patrícia) vê SOMENTE a própria coluna e o próprio agendamento, sem telefone do cliente!
    const profBoardRes = await getAgendaRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments?date=${TEST_DATE}`,
        "GET",
        profUserCookie,
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(profBoardRes.status).toBe(200);
    const profBoard = await profBoardRes.json();
    expect(profBoard.isOwnScheduleOnly).toBe(true);
    expect(profBoard.canManage).toBe(false);
    expect(profBoard.professionals).toHaveLength(1);
    expect(profBoard.professionals[0].professionalProfileId).toBe(prof1Id);
    expect(profBoard.appointments).toHaveLength(1);
    expect(profBoard.appointments[0].id).toBe(a1.appointment.id);
    expect(profBoard.appointments[0].customerPhoneDisplay).toBeNull();
    const actor = await requireAuthenticatedActor(new Headers({cookie:profUserCookie}));
    const ownParams = {actor, organizationSlug:orgA.slug, locationSlug:locA1.slug,date:TEST_DATE};
    const own = await getOwnAgenda(ownParams);
    expect(own.appointments).toHaveLength(1);
    expect(own.appointments[0]).toMatchObject({startTime:"08:00",serviceName:profBoard.appointments[0].serviceNameSnapshot});
    expect(Object.keys(own.appointments[0]!).sort()).toEqual(["customerName","endTime","serviceName","startTime","status","upcoming"]);
    expect((await getOwnAgenda({...ownParams,date:"2026-07-16"})).appointments).toHaveLength(0);
    await expect(getOwnAgenda({...ownParams,organizationSlug:orgB.slug,locationSlug:locB1.slug})).rejects.toMatchObject({code:"FORBIDDEN"});
    const db = getDb();
    const [profile] = await db.select().from(professionalProfiles).where(eq(professionalProfiles.id,prof1Id));
    await db.update(professionalProfiles).set({acceptsBookings:false}).where(eq(professionalProfiles.id,prof1Id));
    expect((await getOwnAgenda(ownParams)).appointments).toHaveLength(1);
    await db.update(staffLocationLinks).set({status:"inactive"}).where(eq(staffLocationLinks.staffMemberId,profile!.staffMemberId));
    expect(await getOwnAgenda(ownParams)).toMatchObject({professionalName:null,appointments:[]});
    await db.update(staffLocationLinks).set({status:"active"}).where(eq(staffLocationLinks.staffMemberId,profile!.staffMemberId));
    await db.update(professionalProfiles).set({acceptsBookings:true}).where(eq(professionalProfiles.id,prof1Id));


    // Profissional NÃO pode agendar (403)
    const profBookDenied = await createAppointmentRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
        "POST",
        profUserCookie,
        {
          customerProfileId: customer1Id,
          professionalProfileId: prof1Id,
          serviceId: serviceEscovaId,
          date: TEST_DATE,
          startTime: "13:00",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(profBookDenied.status).toBe(403);

    // Outro tenant (Org B) NÃO pode cancelar nem remarcar agendamento da Org A (404)
    const crossTenantCancel = await transitionAppointmentStatusRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/outro-salao/locations/norte/appointments/${a1.appointment.id}/status`,
        "POST",
        ownerBCookie,
        { expectedVersion: 1, status: "cancelled" },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgB.slug,
          locationSlug: locB1.slug,
          appointmentId: a1.appointment.id,
        }),
      },
    );
    expect(crossTenantCancel.status).toBe(404);
  });

  it("permite criar somente reservas próprias, com busca mínima, horário livre e idempotência", async()=>{
    const actor=await requireAuthenticatedActor(new Headers({cookie:profUserCookie}));
    const params={actor,organizationSlug:orgA.slug,locationSlug:locA1.slug};
    let date=addDaysToIsoDate(getTodayIsoInTimeZone("America/Cuiaba"),1);
    while(getWeekdayForIsoDate(date)!==3)date=addDaysToIsoDate(date,1);
    const matches=await searchOwnBookingCustomers({...params,query:"Mari"});
    expect(matches).toEqual([{id:customer1Id,name:"Mariana Cliente"}]);
    expect(await searchOwnBookingCustomers({...params,query:"(65) 99000-0101"})).toEqual(matches);
    await expect(searchOwnBookingCustomers({...params,query:"Mar"})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
    const available=await listOwnBookingServices(params);
    expect(available.some(s=>s.id===serviceEscovaId)).toBe(true);
    const slots=await suggestOwnAppointmentSlots({...params,date,serviceId:serviceEscovaId});
    expect(slots.slots).toContain("08:00");
    const data={customerProfileId:customer1Id,serviceId:serviceEscovaId,date,startTime:"08:00",requestId:crypto.randomUUID()};
    await expect(createOwnAppointment({...params,input:{...data,professionalProfileId:prof2Id}})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
    await expect(createOwnAppointment({...params,input:{...data,isSqueezeIn:true}})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
    await expect(createOwnAppointment({...params,input:{...data,date:"2020-01-01"}})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
    await expect(createOwnAppointment({...params,locationSlug:locA2.slug,input:data})).rejects.toMatchObject({code:"FORBIDDEN"});
    await expect(createOwnAppointment({...params,organizationSlug:orgB.slug,locationSlug:locB1.slug,input:data})).rejects.toMatchObject({code:"FORBIDDEN"});
    const recep=await requireAuthenticatedActor(new Headers({cookie:recepCookie}));
    await expect(createOwnAppointment({...params,actor:recep,input:data})).rejects.toMatchObject({code:"FORBIDDEN"});
    const first=await createOwnAppointment({...params,input:data});
    expect(first).toEqual({date,deduplicated:false});
    expect(await createOwnAppointment({...params,input:data})).toEqual({date,deduplicated:true});
    await expect(createOwnAppointment({...params,input:{...data,customerProfileId:customer2Id}})).rejects.toMatchObject({code:"CONFLICT"});
    await expect(createOwnAppointment({...params,input:{...data,requestId:crypto.randomUUID()}})).rejects.toMatchObject({code:"CONFLICT"});
    expect((await suggestOwnAppointmentSlots({...params,date,serviceId:serviceEscovaId})).slots).not.toContain("08:00");
    const rows=await getDb().select().from(appointments).where(eq(appointments.organizationId,orgA.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({professionalProfileId:prof1Id,customerProfileId:customer1Id,bookingSource:"professional",status:"scheduled",isSqueezeIn:false});
    await getDb().update(professionalProfiles).set({status:"inactive"}).where(eq(professionalProfiles.id,prof1Id));
    await expect(createOwnAppointment({...params,input:{...data,startTime:"13:00",requestId:crypto.randomUUID()}})).rejects.toMatchObject({code:"FORBIDDEN"});
  });

  it("persiste origem do agendamento (bookingSource), estende/reduz duração com validação de conflito e permite mover entre profissionais", async () => {
    // 1) Cria agendamento originado pelo Profissional (09:00–10:00) e outro padrão (Recepção) às 10:30–11:30
    const profOrigRes = await createAppointmentRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
        "POST",
        recepCookie,
        {
          customerProfileId: customer1Id,
          professionalProfileId: prof1Id,
          serviceId: serviceEscovaId,
          date: TEST_DATE,
          startTime: "09:00",
          bookingSource: "professional",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(profOrigRes.status).toBe(201);
    const { appointment: blueAppt } = await profOrigRes.json();
    expect(blueAppt.bookingSource).toBe("professional");
    expect(blueAppt.durationMinutesSnapshot).toBe(60);

    const recepOrigRes = await createAppointmentRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
        "POST",
        recepCookie,
        {
          customerProfileId: customer2Id,
          professionalProfileId: prof1Id,
          serviceId: serviceEscovaId,
          date: TEST_DATE,
          startTime: "10:30",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(recepOrigRes.status).toBe(201);
    const { appointment: nextAppt } = await recepOrigRes.json();
    expect(nextAppt.bookingSource).toBe("reception");

    // GET da agenda devolve bookingSource corretamente
    const boardRes = await getAgendaRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments?date=${TEST_DATE}`,
        "GET",
        recepCookie,
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    const boardJson = await boardRes.json();
    const fetchedBlue = boardJson.appointments.find(
      (a: { id: string }) => a.id === blueAppt.id,
    );
    expect(fetchedBlue?.bookingSource).toBe("professional");

    // 2) Estender duração de 60 -> 90 min (09:00–10:30, encostando exatamente no próximo às 10:30) -> 200 OK!
    const resizeOkRes = await rescheduleAppointmentRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments/${blueAppt.id}`,
        "PATCH",
        recepCookie,
        {
          expectedVersion: 1,
          professionalProfileId: prof1Id,
          date: TEST_DATE,
          startTime: "09:00",
          durationMinutes: 90,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          appointmentId: blueAppt.id,
        }),
      },
    );
    expect(resizeOkRes.status).toBe(200);
    const resized = await resizeOkRes.json();
    expect(resized.durationMinutesSnapshot).toBe(90);
    expect(resized.endMinute).toBe(10 * 60 + 30);
    expect(resized.bookingSource).toBe("professional");
    expect(resized.version).toBe(2);

    // 3) Tentar estender para 105 min (09:00–10:45, invadindo o agendamento de 10:30) -> 409 CONFLICT!
    const resizeOverlapRes = await rescheduleAppointmentRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments/${blueAppt.id}`,
        "PATCH",
        recepCookie,
        {
          expectedVersion: 2,
          professionalProfileId: prof1Id,
          date: TEST_DATE,
          startTime: "09:00",
          durationMinutes: 105,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          appointmentId: blueAppt.id,
        }),
      },
    );
    expect(resizeOverlapRes.status).toBe(409);

    // 4) Tentar estender o agendamento de 10:30 para 120 min (10:30–12:30, cruzando pausa de almoço 12:00–13:00) -> 409 CONFLICT!
    const resizeLunchRes = await rescheduleAppointmentRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments/${nextAppt.id}`,
        "PATCH",
        recepCookie,
        {
          expectedVersion: 1,
          professionalProfileId: prof1Id,
          date: TEST_DATE,
          startTime: "10:30",
          durationMinutes: 120,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          appointmentId: nextAppt.id,
        }),
      },
    );
    expect(resizeLunchRes.status).toBe(409);

    // 5) Arrastar para outra profissional (prof2) SEM habilitação do serviço -> 400 BAD REQUEST
    const crossProfDenied = await rescheduleAppointmentRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments/${blueAppt.id}`,
        "PATCH",
        recepCookie,
        {
          expectedVersion: 2,
          professionalProfileId: prof2Id,
          date: TEST_DATE,
          startTime: "14:00",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          appointmentId: blueAppt.id,
        }),
      },
    );
    expect(crossProfDenied.status).toBe(400);

    // Habilita Escova para prof2 na Unidade Centro e arrasta (09:00 prof1 -> 14:00 prof2 com 75 min)
    await upsertProfLinkRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/services/professional-links",
        "POST",
        ownerCookie,
        {
          professionalProfileId: prof2Id,
          serviceId: serviceEscovaId,
          enabled: true,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );

    const crossProfOk = await rescheduleAppointmentRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments/${blueAppt.id}`,
        "PATCH",
        recepCookie,
        {
          expectedVersion: 2,
          professionalProfileId: prof2Id,
          date: TEST_DATE,
          startTime: "14:00",
          durationMinutes: 75,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          appointmentId: blueAppt.id,
        }),
      },
    );
    expect(crossProfOk.status).toBe(200);
    const moved = await crossProfOk.json();
    expect(moved.professionalProfileId).toBe(prof2Id);
    expect(moved.startMinute).toBe(14 * 60);
    expect(moved.durationMinutesSnapshot).toBe(75);
    expect(moved.endMinute).toBe(15 * 60 + 15);
    expect(moved.bookingSource).toBe("professional");
    expect(moved.isFirstVisit).toBe(true);

    // Após habilitar a agenda, referência comercial legada continua protegida,
    // mesmo com horários livres e profissional/serviço ativos.
    const apiParams={params:Promise.resolve({organizationSlug:orgA.slug,locationSlug:locA1.slug,appointmentId:blueAppt.id})};
    const rescheduleAfterLink=()=>rescheduleAppointmentRoute(jsonReq(
      "http://localhost/api/appointments","PATCH",recepCookie,{
        expectedVersion:moved.version,professionalProfileId:prof2Id,date:TEST_DATE,startTime:"16:00",durationMinutes:75,
      }),apiParams);
    await getDb().update(appointments).set({isLegacyImport:true,legacyAppointmentId:"synthetic-protected",legacyCommandCode:"synthetic-commercial"})
      .where(eq(appointments.id,blueAppt.id));
    expect((await rescheduleAfterLink()).status).toBe(409);
    const protectedBoard=await getAgendaRoute(jsonReq(
      `http://localhost/api/appointments?date=${TEST_DATE}`,"GET",recepCookie),
      {params:Promise.resolve({organizationSlug:orgA.slug,locationSlug:locA1.slug})});
    const protectedDto=(await protectedBoard.json()).appointments.find((a:{id:string})=>a.id===blueAppt.id);
    expect(protectedDto.rescheduleBlockedReason).toMatch(/registro comercial/);
    await getDb().update(appointments).set({legacyCommandCode:null,legacyAppointmentId:null,isLegacyImport:false})
      .where(eq(appointments.id,blueAppt.id));
    // Um agendamento local com comanda vinculada também não pode mudar
    // profissional/horário independentemente dos snapshots comerciais.
    const linked=await openCommandRoute(jsonReq("http://localhost/api/commands","POST",recepCookie,{appointmentIds:[blueAppt.id]}),
      {params:Promise.resolve({organizationSlug:orgA.slug,locationSlug:locA1.slug})});
    expect(linked.status).toBe(201);
    expect((await rescheduleAfterLink()).status).toBe(409);
    const [afterBlocked]=await getDb().select().from(appointments).where(eq(appointments.id,blueAppt.id));
    expect(afterBlocked!.version).toBe(moved.version);
    expect(afterBlocked!.professionalProfileId).toBe(prof2Id);
    expect(afterBlocked!.durationMinutesSnapshot).toBe(75);

    // 6) Valida cálculo dinâmico de "1ª vez" (isFirstVisit):
    // Habilita expediente na quinta-feira (weekday = 4 -> 2026-07-16) para testar retorno em data futura
    const NEXT_DAY = "2026-07-16";
    await setLocationHoursRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/availability/location-hours",
        "PUT",
        ownerCookie,
        {
          intervals: [
            { weekday: 3, startMinute: "08:00", endMinute: "20:00" },
            { weekday: 4, startMinute: "08:00", endMinute: "20:00" },
          ],
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    await setProfScheduleRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/availability/professionals/${prof1Id}/schedule`,
        "PUT",
        ownerCookie,
        {
          intervals: [
            { weekday: 3, startMinute: "08:00", endMinute: "12:00" },
            { weekday: 3, startMinute: "13:00", endMinute: "19:00" },
            { weekday: 4, startMinute: "08:00", endMinute: "18:00" },
          ],
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          professionalId: prof1Id,
        }),
      },
    );

    // customer1 já teve atendimento válido em TEST_DATE (moved), então no dia seguinte é recorrente (isFirstVisit: false)
    const returningRes = await createAppointmentRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
        "POST",
        recepCookie,
        {
          customerProfileId: customer1Id,
          professionalProfileId: prof1Id,
          serviceId: serviceEscovaId,
          date: NEXT_DAY,
          startTime: "09:00",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(returningRes.status).toBe(201);
    const { appointment: returningAppt } = await returningRes.json();
    expect(returningAppt.isFirstVisit).toBe(false);

    // Se o atendimento anterior de customer1 for cancelado, o do dia seguinte volta a ser 1ª vez!
    await transitionAppointmentStatusRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments/${blueAppt.id}/status`,
        "POST",
        recepCookie,
        { expectedVersion: moved.version, status: "cancelled" },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          appointmentId: blueAppt.id,
        }),
      },
    );

    const nextDayBoardRes = await getAgendaRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments?date=${NEXT_DAY}`,
        "GET",
        recepCookie,
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    const nextDayBoard = await nextDayBoardRes.json();
    const checkedNextDay = nextDayBoard.appointments.find(
      (a: { id: string }) => a.id === returningAppt.id,
    );
    expect(checkedNextDay?.isFirstVisit).toBe(true);
  });

  it("permite Encaixe real (isSqueezeIn) sobrepondo horário ou pausa mantendo validação de serviço, RBAC e histórico", async () => {
    // 1) Reserva normal às 09:00–10:00 com prof1
    const baseRes = await createAppointmentRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
        "POST",
        recepCookie,
        {
          customerProfileId: customer1Id,
          professionalProfileId: prof1Id,
          serviceId: serviceEscovaId,
          date: TEST_DATE,
          startTime: "09:00",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(baseRes.status).toBe(201);

    // 2) Reserva normal sobreposta às 09:15 -> 409 CONFLICT
    const normalOverlap = await createAppointmentRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
        "POST",
        recepCookie,
        {
          customerProfileId: customer2Id,
          professionalProfileId: prof1Id,
          serviceId: serviceEscovaId,
          date: TEST_DATE,
          startTime: "09:15",
          isSqueezeIn: false,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(normalOverlap.status).toBe(409);

    // 3) Encaixe real (isSqueezeIn: true) às 09:15 sobrepondo 09:00–10:00 -> 201 CREATED!
    const squeezeRes = await createAppointmentRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
        "POST",
        recepCookie,
        {
          customerProfileId: customer2Id,
          professionalProfileId: prof1Id,
          serviceId: serviceEscovaId,
          date: TEST_DATE,
          startTime: "09:15",
          isSqueezeIn: true,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(squeezeRes.status).toBe(201);
    const { appointment: squeezeAppt } = await squeezeRes.json();
    expect(squeezeAppt.isSqueezeIn).toBe(true);
    expect(squeezeAppt.startMinute).toBe(9 * 60 + 15);

    // 4) Encaixe em profissional NÃO habilitada para o serviço ainda é recusado (400) e profissional sem schedule:manage é bloqueada (403)
    const unenabledSqueeze = await createAppointmentRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
        "POST",
        recepCookie,
        {
          customerProfileId: customer2Id,
          professionalProfileId: prof2Id,
          serviceId: serviceEscovaId,
          date: TEST_DATE,
          startTime: "09:15",
          isSqueezeIn: true,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(unenabledSqueeze.status).toBe(400);

    const profSqueezeDenied = await createAppointmentRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments",
        "POST",
        profUserCookie,
        {
          customerProfileId: customer2Id,
          professionalProfileId: prof1Id,
          serviceId: serviceEscovaId,
          date: TEST_DATE,
          startTime: "12:00",
          isSqueezeIn: true,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(profSqueezeDenied.status).toBe(403);

    // 5) Mover o Encaixe para o horário de almoço (12:00–13:00) funciona (200); tentar desmarcar isSqueezeIn no almoço gera 409!
    const moveSqueezeLunch = await rescheduleAppointmentRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments/${squeezeAppt.id}`,
        "PATCH",
        recepCookie,
        {
          expectedVersion: 1,
          professionalProfileId: prof1Id,
          date: TEST_DATE,
          startTime: "12:00",
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          appointmentId: squeezeAppt.id,
        }),
      },
    );
    expect(moveSqueezeLunch.status).toBe(200);
    const movedLunch = await moveSqueezeLunch.json();
    expect(movedLunch.isSqueezeIn).toBe(true);
    expect(movedLunch.startMinute).toBe(12 * 60);

    const removeSqueezeFlagOnLunch = await rescheduleAppointmentRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/escovato-teste/locations/centro/appointments/${squeezeAppt.id}`,
        "PATCH",
        recepCookie,
        {
          expectedVersion: 2,
          professionalProfileId: prof1Id,
          date: TEST_DATE,
          startTime: "12:00",
          isSqueezeIn: false,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          appointmentId: squeezeAppt.id,
        }),
      },
    );
    expect(removeSqueezeFlagOnLunch.status).toBe(409);

    // Histórico do cliente preserva isSqueezeIn: true
    const history = await listCustomerAppointments({
      actor: {
        userId: ownerUserId,
        name: "Clara",
        email: "owner@escovato.test",
        accountStatus: "active",
        sessionId: "s",
        sessionExpiresAt: new Date(Date.now() + 3600_000),
      },
      organizationSlug: orgA.slug,
      locationSlug: locA1.slug,
      customerProfileId: customer2Id,
    });
    const histSqueeze = history.find((h) => h.id === squeezeAppt.id);
    expect(histSqueeze?.isSqueezeIn).toBe(true);
  });
});

import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PUT as setLocationHoursRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/availability/location-hours/route";
import { GET as previewAvailabilityRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/availability/preview/route";
import {
  DELETE as deleteExceptionRoute,
  POST as createExceptionRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/availability/professionals/[professionalId]/exceptions/route";
import { PUT as setProfScheduleRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/availability/professionals/[professionalId]/schedule/route";
import { POST as createCategoryRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/categories/route";
import { POST as upsertProfLinkRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/professional-links/route";
import {
  GET as listServicesRoute,
  POST as createServiceRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/route";
import { POST as createTeamRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/team/route";
import { closeDb, getDb } from "@/db";
import {
  account as accountTable,
  locations,
  memberships,
  organizations,
  roleAssignments,
  user as userTable,
} from "@/db/schema";
import { formatMinutesToHHMM } from "@/lib/time-slots";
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

describe("Plano 03 — Serviços, Habilitações por Profissional e Motor de Disponibilidade", () => {
  let orgA: { id: string; slug: string };
  let locA1: { id: string; slug: string };
  let locA2: { id: string; slug: string };
  let ownerCookie: string;
  let recepCookie: string;
  let prof1Id: string;
  let prof2Id: string;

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
      .values({ name: "Salão Aurora", slug: "salao-aurora", status: "active" })
      .returning();
    orgA = { id: a!.id, slug: a!.slug };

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
    locA1 = { id: la1!.id, slug: la1!.slug };
    locA2 = { id: la2!.id, slug: la2!.slug };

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
      locationId: string | null,
      roleCode: "proprietario" | "recepcionista",
    ) => {
      const [m] = await db
        .insert(memberships)
        .values({
          userId,
          organizationId: orgA.id,
          locationId,
          scopeType: locationId ? "location" : "organization",
          status: "active",
        })
        .returning();
      await db.insert(roleAssignments).values({
        organizationId: orgA.id,
        locationId,
        membershipId: m!.id,
        roleCode,
        status: "active",
      });
    };

    const owner = await makeUser("Clara Owner", "owner@exemplo.local");
    ownerCookie = owner.cookie;
    await grant(owner.id, null, "proprietario");
    await grant(owner.id, locA1.id, "proprietario");
    await grant(owner.id, locA2.id, "proprietario");

    const recep = await makeUser("Beatriz Recep", "recep@exemplo.local");
    recepCookie = recep.cookie;
    await grant(recep.id, locA1.id, "recepcionista");

    // Cria 2 profissionais (prof1 atua nas duas unidades, prof2 só na Centro)
    const p1 = await (
      await createTeamRoute(
        jsonReq(
          "http://localhost:3000/api/organizations/salao-aurora/locations/centro/team",
          "POST",
          ownerCookie,
          {
            fullName: "Patrícia Alves",
            phone: "(65) 99911-1111",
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

    const p2 = await (
      await createTeamRoute(
        jsonReq(
          "http://localhost:3000/api/organizations/salao-aurora/locations/centro/team",
          "POST",
          ownerCookie,
          {
            fullName: "Renata Dias",
            phone: "(65) 99922-2222",
            locationIds: [locA1.id],
            isProfessional: true,
            displayName: "Renata",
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
  });

  afterAll(async () => {
    await closeDb();
  });

  it("valida jornada 08–12 e 13–19, pausa bloqueada, 60 min não inicia 11:30, bloqueio parcial, folga e serviço não habilitado", async () => {
    // Categoria + Serviço de 60 min (Corte feminino, R$ 120,00)
    const catRes = await createCategoryRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/services/categories",
        "POST",
        ownerCookie,
        { name: "Cabelo" },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(catRes.status).toBe(201);
    const cat = await catRes.json();

    const svcRes = await createServiceRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/services",
        "POST",
        ownerCookie,
        {
          name: "Corte feminino",
          categoryId: cat.id,
          durationMinutes: 60,
          priceCents: "120,00",
          bookable: true,
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(svcRes.status).toBe(201);
    const svc = await svcRes.json();
    expect(svc.priceCents).toBe(12000);

    // Habilita apenas prof1 (60 min padrão); prof2 NÃO habilitada
    const linkRes = await upsertProfLinkRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/services/professional-links",
        "POST",
        ownerCookie,
        {
          professionalProfileId: prof1Id,
          serviceId: svc.id,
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
    expect(linkRes.status).toBe(200);

    // Horário comercial da unidade (Quarta = 3): 08:00–20:00
    const unitHoursRes = await setLocationHoursRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/availability/location-hours",
        "PUT",
        ownerCookie,
        {
          intervals: [{ weekday: 3, startMinute: "08:00", endMinute: "20:00" }],
        },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(unitHoursRes.status).toBe(200);

    // Jornada semanal de prof1 na quarta (weekday=3): 08:00–12:00 e 13:00–19:00
    const schedRes = await setProfScheduleRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/salao-aurora/locations/centro/availability/professionals/${prof1Id}/schedule`,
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
    expect(schedRes.status).toBe(200);

    // 2026-07-15 é quarta-feira (weekday = 3)
    const previewRes = await previewAvailabilityRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/salao-aurora/locations/centro/availability/preview?professionalId=${prof1Id}&serviceId=${svc.id}&date=2026-07-15`,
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
    expect(previewRes.status).toBe(200);
    const preview = await previewRes.json();
    const slots = (preview.availableStartMinutes as number[]).map(
      formatMinutesToHHMM,
    );
    expect(slots).toContain("08:00");
    expect(slots).toContain("11:00");
    expect(slots).not.toContain("11:30");
    expect(slots).not.toContain("12:00");
    expect(slots).toContain("13:00");
    expect(slots).toContain("18:00");
    expect(slots).not.toContain("18:15");

    // Profissional sem habilitação do serviço retorna unavailable
    const prof2Preview = await (
      await previewAvailabilityRoute(
        jsonReq(
          `http://localhost:3000/api/organizations/salao-aurora/locations/centro/availability/preview?professionalId=${prof2Id}&serviceId=${svc.id}&date=2026-07-15`,
          "GET",
          recepCookie,
        ),
        {
          params: Promise.resolve({
            organizationSlug: orgA.slug,
            locationSlug: locA1.slug,
          }),
        },
      )
    ).json();
    expect(prof2Preview.available).toBe(false);

    // Bloqueio parcial (15:00–16:30) remove 14:15..16:15 para serviço de 60 min
    const blockRes = await createExceptionRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/salao-aurora/locations/centro/availability/professionals/${prof1Id}/exceptions`,
        "POST",
        ownerCookie,
        {
          exceptionDate: "2026-07-15",
          kind: "block",
          startTime: "15:00",
          endTime: "16:30",
          reason: "Reunião técnica",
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
    expect(blockRes.status).toBe(201);
    const block = await blockRes.json();

    const afterBlock = await (
      await previewAvailabilityRoute(
        jsonReq(
          `http://localhost:3000/api/organizations/salao-aurora/locations/centro/availability/preview?professionalId=${prof1Id}&serviceId=${svc.id}&date=2026-07-15`,
          "GET",
          recepCookie,
        ),
        {
          params: Promise.resolve({
            organizationSlug: orgA.slug,
            locationSlug: locA1.slug,
          }),
        },
      )
    ).json();
    const afterBlockSlots = (afterBlock.availableStartMinutes as number[]).map(
      formatMinutesToHHMM,
    );
    expect(afterBlockSlots).toContain("14:00");
    expect(afterBlockSlots).not.toContain("14:30");
    expect(afterBlockSlots).not.toContain("15:00");
    expect(afterBlockSlots).toContain("16:30");

    // Folga inteira (day_off) zera completamente o dia
    const dayOffRes = await createExceptionRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/salao-aurora/locations/centro/availability/professionals/${prof1Id}/exceptions`,
        "POST",
        ownerCookie,
        {
          exceptionDate: "2026-07-15",
          kind: "day_off",
          reason: "Folga compensatória",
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
    expect(dayOffRes.status).toBe(201);

    const afterDayOff = await (
      await previewAvailabilityRoute(
        jsonReq(
          `http://localhost:3000/api/organizations/salao-aurora/locations/centro/availability/preview?professionalId=${prof1Id}&serviceId=${svc.id}&date=2026-07-15`,
          "GET",
          recepCookie,
        ),
        {
          params: Promise.resolve({
            organizationSlug: orgA.slug,
            locationSlug: locA1.slug,
          }),
        },
      )
    ).json();
    expect(afterDayOff.available).toBe(false);
    expect(afterDayOff.availableStartMinutes).toHaveLength(0);

    // Remoção da exceção funciona
    const delRes = await deleteExceptionRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/salao-aurora/locations/centro/availability/professionals/${prof1Id}/exceptions?exceptionId=${block.id}`,
        "DELETE",
        ownerCookie,
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          professionalId: prof1Id,
        }),
      },
    );
    expect(delRes.status).toBe(200);
  });

  it("impede dupla alocação do mesmo profissional entre unidades e valida RBAC da recepcionista", async () => {
    // Prof1 tem expediente quarta 08:00–12:00 na Unidade Centro
    await setProfScheduleRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/salao-aurora/locations/centro/availability/professionals/${prof1Id}/schedule`,
        "PUT",
        ownerCookie,
        {
          intervals: [{ weekday: 3, startMinute: "08:00", endMinute: "12:00" }],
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

    // Tentar alocar a mesma prof1 quarta 10:00–14:00 na Unidade Jardins -> 409 CONFLICT!
    const crossUnitClash = await setProfScheduleRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/salao-aurora/locations/jardins/availability/professionals/${prof1Id}/schedule`,
        "PUT",
        ownerCookie,
        {
          intervals: [{ weekday: 3, startMinute: "10:00", endMinute: "14:00" }],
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
    expect(crossUnitClash.status).toBe(409);

    // Alocar quarta 14:00–18:00 na Unidade Jardins (sem sobreposição) -> 200 OK!
    const crossUnitOk = await setProfScheduleRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/salao-aurora/locations/jardins/availability/professionals/${prof1Id}/schedule`,
        "PUT",
        ownerCookie,
        {
          intervals: [{ weekday: 3, startMinute: "14:00", endMinute: "18:00" }],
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
    expect(crossUnitOk.status).toBe(200);

    // RBAC: Recepcionista PODE consultar catálogo (200), mas NÃO pode criar serviço (403)
    const recepList = await listServicesRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/services",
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
    expect(recepList.status).toBe(200);

    const recepCreate = await createServiceRoute(
      jsonReq(
        "http://localhost:3000/api/organizations/salao-aurora/locations/centro/services",
        "POST",
        recepCookie,
        { name: "Bloqueado", durationMinutes: 30 },
      ),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
        }),
      },
    );
    expect(recepCreate.status).toBe(403);
  });
});

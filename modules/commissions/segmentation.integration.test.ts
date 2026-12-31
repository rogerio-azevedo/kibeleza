import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as createAppointmentRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/appointments/route";
import { POST as transitionAppointmentStatusRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/appointments/[appointmentId]/status/route";
import { PUT as setLocationHoursRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/availability/location-hours/route";
import { PUT as setProfScheduleRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/availability/professionals/[professionalId]/schedule/route";
import { POST as linkAppointmentsRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/appointments/route";
import { POST as closeCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/checkout/route";
import { POST as addCommandItemRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/items/route";
import { POST as addCommandPaymentRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/payments/route";
import { POST as refundCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/refund/route";
import {
  GET as getCommandRoute,
  PATCH as patchCommandRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/route";
import { POST as createCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/route";
import { POST as adjustEntryRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commissions/entries/[entryId]/adjust/route";
import { GET as getReportRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commissions/report/route";
import {
  GET as listRulesRoute,
  POST as createRuleRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commissions/rules/route";
import { PATCH as updateRuleRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commissions/rules/[ruleId]/route";
import { POST as createCustomerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/customers/route";
import { POST as createAccountRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/accounts/route";
import { POST as closeCashSessionRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/cash-sessions/[sessionId]/close/route";
import { POST as openCashSessionRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/cash-sessions/route";
import { GET as getFinanceDashboardRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/dashboard/route";
import { POST as settleReceivableRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/receivables/[receivableId]/settle/route";
import { POST as createPaymentRuleRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/payment-methods/[methodId]/rules/route";
import { POST as createPaymentMethodRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/payment-methods/route";
import { POST as createProductRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/products/route";
import { POST as upsertProfServiceRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/professional-links/route";
import { POST as createServiceRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/route";
import { POST as createTeamMemberRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/team/route";
import { closeDb, getDb } from "@/db";
import {
  account as accountTable,
  locations,
  memberships,
  organizations,
  paymentMethods,
  roleAssignments,
  user as userTable,
} from "@/db/schema";
import { getTodayIsoInTimeZone } from "@/lib/time-slots";
import { signInWithEmailPassword } from "@/modules/auth/service";
import {
  extractCookieHeaderFromSetCookie,
  resetAndMigrateTestDatabase,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";

const PASSWORD = "DemoPassword#2026";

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

async function seedMultiUnitSalon(prefix: string) {
  const db = getDb();
  const owner = await makeUser(`owner-${prefix}@seg.test`, "Dona Clara");
  const manager = await makeUser(`gestor-${prefix}@seg.test`, "Rafael Gestor");
  const reception = await makeUser(`recep-${prefix}@seg.test`, "Beatriz Recep");

  const [org] = await db
    .insert(organizations)
    .values({
      slug: `seg-${prefix}`,
      name: `Salão Seg ${prefix}`,
      status: "active",
    })
    .returning();
  const [loc1] = await db
    .insert(locations)
    .values({
      organizationId: org!.id,
      slug: "matriz",
      name: "Unidade Matriz",
      timezone: "America/Cuiaba",
      status: "active",
    })
    .returning();
  const [loc2] = await db
    .insert(locations)
    .values({
      organizationId: org!.id,
      slug: "goiabeiras",
      name: "Unidade Goiabeiras",
      timezone: "America/Cuiaba",
      status: "active",
    })
    .returning();

  const grant = async (
    userId: string,
    locationId: string | null,
    roleCode: "proprietario" | "gestor" | "recepcionista",
  ) => {
    const [m] = await db
      .insert(memberships)
      .values({
        userId,
        organizationId: org!.id,
        locationId,
        scopeType: locationId ? "location" : "organization",
        status: "active",
      })
      .returning();
    await db.insert(roleAssignments).values({
      organizationId: org!.id,
      locationId,
      membershipId: m!.id,
      roleCode,
      status: "active",
      grantedByUserId: owner.id,
    });
  };

  await grant(owner.id, null, "proprietario");
  await grant(owner.id, loc1!.id, "proprietario");
  await grant(owner.id, loc2!.id, "proprietario");
  await grant(manager.id, loc1!.id, "gestor");
  await grant(reception.id, loc1!.id, "recepcionista");

  const loc1Params = { organizationSlug: org!.slug, locationSlug: loc1!.slug };
  const loc2Params = { organizationSlug: org!.slug, locationSlug: loc2!.slug };
  const url1 = `http://localhost:3000/api/organizations/${org!.slug}/locations/${loc1!.slug}`;
  const url2 = `http://localhost:3000/api/organizations/${org!.slug}/locations/${loc2!.slug}`;

  // 3 profissionais vinculados às 2 unidades
  const createProf = async (name: string, phone: string, display: string) => {
    const res = await createTeamMemberRoute(
      new Request(`${url1}/team`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: owner.cookie },
        body: JSON.stringify({
          fullName: name,
          phone,
          jobTitle: "Cabeleireira",
          locationIds: [loc1!.id, loc2!.id],
          isProfessional: true,
          displayName: display,
          specialty: "Cabelo",
          colorToken: "terracotta",
          acceptsBookings: true,
        }),
      }),
      { params: Promise.resolve(loc1Params) },
    );
    const body = (await res.json()) as { professional: { id: string } };
    return body.professional.id;
  };

  const profAId = await createProf("Patrícia Mendes Demo", "(65) 99300-0001", "Patrícia");
  const profBId = await createProf("Renata Costa Demo", "(65) 99300-0002", "Renata");
  const profCId = await createProf("Luciana Prado Demo", "(65) 99300-0003", "Luciana");

  // Horários 08:00-20:00 todos os dias nas 2 unidades e para os 3 profissionais
  const fullWeek = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
    weekday,
    startMinute: "08:00",
    endMinute: "20:00",
  }));
  for (const [url, lp] of [
    [url1, loc1Params],
    [url2, loc2Params],
  ] as const) {
    await setLocationHoursRoute(
      new Request(`${url}/availability/location-hours`, {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: owner.cookie },
        body: JSON.stringify({ intervals: fullWeek }),
      }),
      { params: Promise.resolve(lp) },
    );
    for (const pid of [profAId, profBId, profCId]) {
      await setProfScheduleRoute(
        new Request(`${url}/availability/professionals/${pid}/schedule`, {
          method: "PUT",
          headers: { "content-type": "application/json", cookie: owner.cookie },
          body: JSON.stringify({ intervals: fullWeek }),
        }),
        { params: Promise.resolve({ ...lp, professionalId: pid }) },
      );
    }
  }

  // Serviços: Corte (R$ 100), Extra sem regra de serviço (R$ 80), Escova (R$ 100)
  const createSvc = async (name: string, priceCents: number) => {
    const r = await createServiceRoute(
      new Request(`${url1}/services`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: owner.cookie },
        body: JSON.stringify({
          name,
          durationMinutes: 45,
          priceCents,
          bookable: true,
        }),
      }),
      { params: Promise.resolve(loc1Params) },
    );
    const id = ((await r.json()) as { id: string }).id;
    for (const [url, lp] of [
      [url1, loc1Params],
      [url2, loc2Params],
    ] as const) {
      for (const pid of [profAId, profBId, profCId]) {
        await upsertProfServiceRoute(
          new Request(`${url}/services/professional-links`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: owner.cookie },
            body: JSON.stringify({
              serviceId: id,
              professionalProfileId: pid,
              enabled: true,
            }),
          }),
          { params: Promise.resolve(lp) },
        );
      }
    }
    return id;
  };

  const svcCorteId = await createSvc("Corte Feminino", 10000);
  const svcNoRuleId = await createSvc("Depilação Especial", 8000);
  const svcEscovaId = await createSvc("Escova Lisa", 10000);

  const prodId = (
    (await (
      await createProductRoute(
        new Request(`${url1}/products`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: owner.cookie },
          body: JSON.stringify({
            name: "Óleo Reparador Demo",
            priceCents: 4000,
            initialStockQty: 50,
            referenceCostCents: 1800,
          }),
        }),
        { params: Promise.resolve(loc1Params) },
      )
    ).json()) as { product: { id: string } }
  ).product.id;

  const customerId = (
    (await (
      await createCustomerRoute(
        new Request(`${url1}/customers`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: reception.cookie },
          body: JSON.stringify({
            fullName: "Gabriela Integrada Demo",
            phone: "(65) 99400-0001",
          }),
        }),
        { params: Promise.resolve(loc1Params) },
      )
    ).json()) as { customer: { id: string } }
  ).customer.id;

  // Configura contas + meios de pagamento nas 2 unidades
  const setupUnitFinance = async (url: string, lp: typeof loc1Params) => {
    await createAccountRoute(
      new Request(`${url}/finance/accounts`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: owner.cookie },
        body: JSON.stringify({
          name: "Caixa Físico",
          accountType: "cash_register",
          isDefaultCash: true,
        }),
      }),
      { params: Promise.resolve(lp) },
    );
    const bankAccId = (
      (await (
        await createAccountRoute(
          new Request(`${url}/finance/accounts`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: owner.cookie },
            body: JSON.stringify({
              name: "Conta PIX Banco",
              accountType: "bank_account",
            }),
          }),
          { params: Promise.resolve(lp) },
        )
      ).json()) as { account: { id: string } }
    ).account.id;
    const acqAccId = (
      (await (
        await createAccountRoute(
          new Request(`${url}/finance/accounts`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: owner.cookie },
            body: JSON.stringify({
              name: "Carteira Adquirente",
              accountType: "acquirer_wallet",
            }),
          }),
          { params: Promise.resolve(lp) },
        )
      ).json()) as { account: { id: string } }
    ).account.id;

    const pixId = (
      (await (
        await createPaymentMethodRoute(
          new Request(`${url}/payment-methods`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: owner.cookie },
            body: JSON.stringify({
              methodType: "pix",
              name: "PIX",
              destinationLabel: "Conta PIX Banco",
              defaultSettlementDays: 0,
            }),
          }),
          { params: Promise.resolve(lp) },
        )
      ).json()) as { method: { id: string } }
    ).method.id;
    await db
      .update(paymentMethods)
      .set({ destinationAccountId: bankAccId })
      .where(eq(paymentMethods.id, pixId));

    const creditId = (
      (await (
        await createPaymentMethodRoute(
          new Request(`${url}/payment-methods`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: owner.cookie },
            body: JSON.stringify({
              methodType: "credit_card",
              name: "Cartão Crédito",
              destinationLabel: "Carteira Adquirente",
              allowedBrands: ["Visa"],
              maxInstallments: 6,
              defaultFeeBps: 449,
              defaultSettlementDays: 30,
            }),
          }),
          { params: Promise.resolve(lp) },
        )
      ).json()) as { method: { id: string } }
    ).method.id;
    await db
      .update(paymentMethods)
      .set({ destinationAccountId: acqAccId })
      .where(eq(paymentMethods.id, creditId));

    await createPaymentRuleRoute(
      new Request(`${url}/payment-methods/${creditId}/rules`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: owner.cookie },
        body: JSON.stringify({
          cardBrand: "Visa",
          minInstallments: 1,
          maxInstallments: 6,
          feeBps: 449,
          settlementDays: 30,
        }),
      }),
      { params: Promise.resolve({ ...lp, methodId: creditId }) },
    );

    return { bankAccId, acqAccId, pixId, creditId };
  };

  const fin1 = await setupUnitFinance(url1, loc1Params);
  const fin2 = await setupUnitFinance(url2, loc2Params);

  return {
    org: org!,
    loc1: loc1!,
    loc2: loc2!,
    loc1Params,
    loc2Params,
    url1,
    url2,
    ownerCookie: owner.cookie,
    managerCookie: manager.cookie,
    recepCookie: reception.cookie,
    profAId,
    profBId,
    profCId,
    svcCorteId,
    svcNoRuleId,
    svcEscovaId,
    prodId,
    customerId,
    fin1,
    fin2,
  };
}

describe("Plano 04E — Segmentação sem soma, concorrência de vigência, isolamento de unidades e Gate E2E 04A–04E", () => {
  beforeAll(async () => {
    await resetAndMigrateTestDatabase();
  });

  afterAll(async () => {
    await closeDb();
  });

  beforeEach(async () => {
    await truncateOperationalTables();
  });

  it("valida precedência 04E sem somar, zero explícito interrompendo fallback, isolamento de 2 unidades e concorrência (apenas 1 vence)", async () => {
    const f = await seedMultiUnitSalon("prec");

    // 1) Configura todos os 4 níveis:
    // - Padrão org: 25%
    // - Padrão profissional Luciana: 35%
    // - Padrão serviço Corte: 40% (todas unidades)
    // - Padrão serviço Escova: 35% (org) + 42% EXCLUSIVA na Unidade 2 (Goiabeiras)
    // - Exceção Patrícia + Corte: 50% (NÃO soma 50+40+25!)
    // - Exceção Luciana + Corte: ZERO EXPLÍCITO (none -> interrompe fallback, NÃO cai para 40% nem 35%!)
    const postRule = (url: string, lp: typeof f.loc1Params, body: Record<string, unknown>) =>
      createRuleRoute(
        new Request(`${url}/commissions/rules`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: f.ownerCookie },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve(lp) },
      );

    expect(
      (
        await postRule(f.url1, f.loc1Params, {
          scopeType: "organization_default",
          ruleKind: "percentage",
          rateBps: 2500,
          effectiveFrom: "2026-01-01",
        })
      ).status,
    ).toBe(201);

    expect(
      (
        await postRule(f.url1, f.loc1Params, {
          scopeType: "professional_default",
          professionalProfileId: f.profCId,
          ruleKind: "percentage",
          rateBps: 3500,
          effectiveFrom: "2026-01-01",
        })
      ).status,
    ).toBe(201);

    const svcCorteRuleRes = await postRule(f.url1, f.loc1Params, {
      scopeType: "service_default",
      serviceId: f.svcCorteId,
      ruleKind: "percentage",
      rateBps: 4000,
      effectiveFrom: "2026-01-01",
    });
    expect(svcCorteRuleRes.status).toBe(201);

    expect(
      (
        await postRule(f.url1, f.loc1Params, {
          scopeType: "service_default",
          serviceId: f.svcEscovaId,
          ruleKind: "percentage",
          rateBps: 3500,
          effectiveFrom: "2026-01-01",
        })
      ).status,
    ).toBe(201);

    // Regra exclusiva da Unidade 2 (Goiabeiras) = 42% na Escova
    expect(
      (
        await postRule(f.url2, f.loc2Params, {
          scopeType: "service_default",
          locationScope: "current_location",
          serviceId: f.svcEscovaId,
          ruleKind: "percentage",
          rateBps: 4200,
          effectiveFrom: "2026-01-01",
        })
      ).status,
    ).toBe(201);

    // Concorrência: duas criações simultâneas conflitantes para Patrícia + Corte -> EXATAMENTE UMA vence (201) e outra recebe 409!
    const [race1, race2] = await Promise.all([
      postRule(f.url1, f.loc1Params, {
        scopeType: "professional_service",
        serviceId: f.svcCorteId,
        professionalProfileId: f.profAId,
        ruleKind: "percentage",
        rateBps: 5000,
        effectiveFrom: "2026-01-01",
      }),
      postRule(f.url1, f.loc1Params, {
        scopeType: "professional_service",
        serviceId: f.svcCorteId,
        professionalProfileId: f.profAId,
        ruleKind: "percentage",
        rateBps: 5500,
        effectiveFrom: "2026-06-01",
      }),
    ]);
    expect([race1.status, race2.status].sort()).toEqual([201, 409]);

    const winnerRule = ((await (race1.status === 201 ? race1 : race2).json()) as {
      rule: { id: string; version: number; rateBps: number };
    }).rule;
    // Normaliza Patrícia + Corte para exatamente 50% (sem sobrescrever nenhuma outra regra!)
    const updRes = await updateRuleRoute(
      new Request(`${f.url1}/commissions/rules/${winnerRule.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: f.ownerCookie },
        body: JSON.stringify({
          expectedVersion: winnerRule.version,
          rateBps: 5000,
        }),
      }),
      { params: Promise.resolve({ ...f.loc1Params, ruleId: winnerRule.id }) },
    );
    expect(updRes.status).toBe(200);

    // Exceção zero explícito para Luciana + Corte (interrompe fallback!)
    expect(
      (
        await postRule(f.url1, f.loc1Params, {
          scopeType: "professional_service",
          serviceId: f.svcCorteId,
          professionalProfileId: f.profCId,
          ruleKind: "none",
          effectiveFrom: "2026-01-01",
        })
      ).status,
    ).toBe(201);

    // Confirma que a Unidade 1 NÃO vê a regra exclusiva da Unidade 2!
    const rulesU1 = (
      await (
        await listRulesRoute(
          new Request(`${f.url1}/commissions/rules`, {
            headers: { cookie: f.ownerCookie },
          }),
          { params: Promise.resolve(f.loc1Params) },
        )
      ).json()
    ).rules as Array<{ id: string; locationId: string | null }>;
    expect(rulesU1.every((r) => r.locationId !== f.loc2.id)).toBe(true);

    // 2) Fecha comanda na Unidade 1 cobrindo TODOS os 5 caminhos de resolução:
    // - Patrícia + Corte (R$ 100) -> 50% = R$ 50,00 (professional_service, preço cliente permanece R$ 100!)
    // - Renata + Corte (R$ 100) -> 40% = R$ 40,00 (service_default)
    // - Luciana + Corte (R$ 100) -> R$ 0,00 (zero explícito, unconfigured = false!)
    // - Luciana + Depilação (R$ 80) -> 35% = R$ 28,00 (professional_default!)
    // - Renata + Depilação (R$ 80) -> 25% = R$ 20,00 (organization_default!)
    // - Renata + Escova na Unidade 1 (R$ 100) -> 35% = R$ 35,00 (org service_default)
    await openCashSessionRoute(
      new Request(`${f.url1}/finance/cash-sessions`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: f.ownerCookie },
        body: JSON.stringify({ openingFloatCents: 10000 }),
      }),
      { params: Promise.resolve(f.loc1Params) },
    );

    let cmd1 = (
      await (
        await createCommandRoute(
          new Request(`${f.url1}/commands`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.ownerCookie },
            body: JSON.stringify({ customerProfileId: f.customerId }),
          }),
          { params: Promise.resolve(f.loc1Params) },
        )
      ).json()
    ).command;
    const c1Params = { params: Promise.resolve({ ...f.loc1Params, commandId: cmd1.id }) };

    const addSvc = async (serviceId: string, professionalProfileId: string) => {
      cmd1 = (
        await (
          await addCommandItemRoute(
            new Request(`${f.url1}/commands/${cmd1.id}/items`, {
              method: "POST",
              headers: { "content-type": "application/json", cookie: f.ownerCookie },
              body: JSON.stringify({
                expectedVersion: cmd1.version,
                itemType: "service",
                serviceId,
                professionalProfileId,
                quantity: 1,
                servicePerformed: true,
              }),
            }),
            c1Params,
          )
        ).json()
      ).command;
    };

    await addSvc(f.svcCorteId, f.profAId);
    await addSvc(f.svcCorteId, f.profBId);
    await addSvc(f.svcCorteId, f.profCId);
    await addSvc(f.svcNoRuleId, f.profCId);
    await addSvc(f.svcNoRuleId, f.profBId);
    await addSvc(f.svcEscovaId, f.profBId);

    // Comissão NUNCA altera o preço cobrado à cliente: 100+100+100+80+80+100 = R$ 560,00 exatos!
    expect(cmd1.netTotalCents).toBe(56000);

    const ver1 = (
      await (
        await addCommandPaymentRoute(
          new Request(`${f.url1}/commands/${cmd1.id}/payments`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.ownerCookie },
            body: JSON.stringify({
              expectedCommandVersion: cmd1.version,
              paymentMethodId: f.fin1.pixId,
              appliedAmountCents: 56000,
            }),
          }),
          c1Params,
        )
      ).json()
    ).commandVersion;

    expect(
      (
        await closeCommandRoute(
          new Request(`${f.url1}/commands/${cmd1.id}/checkout`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.ownerCookie },
            body: JSON.stringify({
              expectedCommandVersion: ver1,
              checkoutIdempotencyKey: "chk-04e-u1",
            }),
          }),
          c1Params,
        )
      ).status,
    ).toBe(200);

    const repU1 = (
      await (
        await getReportRoute(
          new Request(`${f.url1}/commissions/report`, {
            headers: { cookie: f.ownerCookie },
          }),
          { params: Promise.resolve(f.loc1Params) },
        )
      ).json()
    ).report;

    const findEntry = (profId: string, svcId: string) =>
      repU1.entries.find(
        (e: { professionalProfileId: string; serviceId: string }) =>
          e.professionalProfileId === profId && e.serviceId === svcId,
      );

    expect(findEntry(f.profAId, f.svcCorteId).commissionCents).toBe(5000);
    expect(findEntry(f.profAId, f.svcCorteId).ruleScopeSnapshot).toBe("professional_service");
    expect(findEntry(f.profBId, f.svcCorteId).commissionCents).toBe(4000);
    expect(findEntry(f.profBId, f.svcCorteId).ruleScopeSnapshot).toBe("service_default");
    expect(findEntry(f.profCId, f.svcCorteId).commissionCents).toBe(0);
    expect(findEntry(f.profCId, f.svcCorteId).unconfigured).toBe(false);
    expect(findEntry(f.profCId, f.svcCorteId).ruleKindSnapshot).toBe("none");
    expect(findEntry(f.profCId, f.svcNoRuleId).commissionCents).toBe(2800);
    expect(findEntry(f.profCId, f.svcNoRuleId).ruleScopeSnapshot).toBe("professional_default");
    expect(findEntry(f.profBId, f.svcNoRuleId).commissionCents).toBe(2000);
    expect(findEntry(f.profBId, f.svcNoRuleId).ruleScopeSnapshot).toBe("organization_default");
    expect(findEntry(f.profBId, f.svcEscovaId).commissionCents).toBe(3500);

    // 3) Fecha comanda de Escova (R$ 100) na Unidade 2 -> deve aplicar regra exclusiva da Unidade 2 (42% = R$ 42,00)!
    let cmd2 = (
      await (
        await createCommandRoute(
          new Request(`${f.url2}/commands`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.ownerCookie },
            body: JSON.stringify({ customerProfileId: f.customerId }),
          }),
          { params: Promise.resolve(f.loc2Params) },
        )
      ).json()
    ).command;
    const c2Params = { params: Promise.resolve({ ...f.loc2Params, commandId: cmd2.id }) };
    cmd2 = (
      await (
        await addCommandItemRoute(
          new Request(`${f.url2}/commands/${cmd2.id}/items`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.ownerCookie },
            body: JSON.stringify({
              expectedVersion: cmd2.version,
              itemType: "service",
              serviceId: f.svcEscovaId,
              professionalProfileId: f.profBId,
              quantity: 1,
              servicePerformed: true,
            }),
          }),
          c2Params,
        )
      ).json()
    ).command;
    const ver2 = (
      await (
        await addCommandPaymentRoute(
          new Request(`${f.url2}/commands/${cmd2.id}/payments`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.ownerCookie },
            body: JSON.stringify({
              expectedCommandVersion: cmd2.version,
              paymentMethodId: f.fin2.pixId,
              appliedAmountCents: 10000,
            }),
          }),
          c2Params,
        )
      ).json()
    ).commandVersion;
    expect(
      (
        await closeCommandRoute(
          new Request(`${f.url2}/commands/${cmd2.id}/checkout`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.ownerCookie },
            body: JSON.stringify({
              expectedCommandVersion: ver2,
              checkoutIdempotencyKey: "chk-04e-u2",
            }),
          }),
          c2Params,
        )
      ).status,
    ).toBe(200);

    const repU2 = (
      await (
        await getReportRoute(
          new Request(`${f.url2}/commissions/report`, {
            headers: { cookie: f.ownerCookie },
          }),
          { params: Promise.resolve(f.loc2Params) },
        )
      ).json()
    ).report;
    expect(repU2.entries).toHaveLength(1);
    expect(repU2.entries[0].commissionCents).toBe(4200);
  });

  it("gate integrado 04A–04E: recepção agenda 2 serviços (exceção + padrão) + produto + desconto + PIX/cartão 2x -> fecha comanda e caixa -> gestor confere caixa, recebíveis, comissões, ajuste e estorno", async () => {
    const f = await seedMultiUnitSalon("e2e");
    const otherTenant = await seedMultiUnitSalon("tenant2");
    const todayIso = getTodayIsoInTimeZone("America/Cuiaba");

    // Regras configuradas pela proprietária: Corte padrão 40%, Patrícia exceção 50% (sem somar!)
    await createRuleRoute(
      new Request(`${f.url1}/commissions/rules`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: f.ownerCookie },
        body: JSON.stringify({
          scopeType: "service_default",
          serviceId: f.svcCorteId,
          ruleKind: "percentage",
          rateBps: 4000,
          effectiveFrom: "2026-01-01",
        }),
      }),
      { params: Promise.resolve(f.loc1Params) },
    );
    await createRuleRoute(
      new Request(`${f.url1}/commissions/rules`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: f.ownerCookie },
        body: JSON.stringify({
          scopeType: "professional_service",
          serviceId: f.svcCorteId,
          professionalProfileId: f.profAId,
          ruleKind: "percentage",
          rateBps: 5000,
          effectiveFrom: "2026-01-01",
        }),
      }),
      { params: Promise.resolve(f.loc1Params) },
    );

    // 1) Recepcionista abre turno de caixa (R$ 150,00) e agenda 2 serviços no mesmo dia
    const sessRes = await openCashSessionRoute(
      new Request(`${f.url1}/finance/cash-sessions`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: f.recepCookie },
        body: JSON.stringify({ openingFloatCents: 15000 }),
      }),
      { params: Promise.resolve(f.loc1Params) },
    );
    expect(sessRes.status).toBe(201);
    const sessionId = (await sessRes.json()).session.id as string;

    const appt1Id = (
      await (
        await createAppointmentRoute(
          new Request(`${f.url1}/appointments`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              customerProfileId: f.customerId,
              professionalProfileId: f.profAId,
              serviceId: f.svcCorteId,
              date: todayIso,
              startTime: "09:00",
            }),
          }),
          { params: Promise.resolve(f.loc1Params) },
        )
      ).json()
    ).appointment.id as string;

    const appt2Id = (
      await (
        await createAppointmentRoute(
          new Request(`${f.url1}/appointments`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              customerProfileId: f.customerId,
              professionalProfileId: f.profBId,
              serviceId: f.svcCorteId,
              date: todayIso,
              startTime: "10:00",
            }),
          }),
          { params: Promise.resolve(f.loc1Params) },
        )
      ).json()
    ).appointment.id as string;

    // Marca ambos agendamentos como concluídos ("atender") antes de faturar
    for (const apptId of [appt1Id, appt2Id]) {
      const doneRes = await transitionAppointmentStatusRoute(
        new Request(`${f.url1}/appointments/${apptId}/status`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: f.recepCookie },
          body: JSON.stringify({
            expectedVersion: 1,
            status: "completed",
          }),
        }),
        { params: Promise.resolve({ ...f.loc1Params, appointmentId: apptId }) },
      );
      expect(doneRes.status).toBe(200);
    }

    // 2) Recepcionista abre comanda a partir do agendamento 1, agrupa agendamento 2, adiciona produto R$ 40 + gorjeta R$ 10 para Renata, aplica desconto global R$ 24 (10% dos R$ 240 elegíveis!)
    let cmd = (
      await (
        await createCommandRoute(
          new Request(`${f.url1}/commands`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({ appointmentIds: [appt1Id] }),
          }),
          { params: Promise.resolve(f.loc1Params) },
        )
      ).json()
    ).command;
    const cmdParams = { params: Promise.resolve({ ...f.loc1Params, commandId: cmd.id }) };

    cmd = (
      await (
        await linkAppointmentsRoute(
          new Request(`${f.url1}/commands/${cmd.id}/appointments`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              expectedVersion: cmd.version,
              appointmentIds: [appt2Id],
            }),
          }),
          cmdParams,
        )
      ).json()
    ).command;

    cmd = (
      await (
        await addCommandItemRoute(
          new Request(`${f.url1}/commands/${cmd.id}/items`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              expectedVersion: cmd.version,
              itemType: "product",
              productId: f.prodId,
              quantity: 1,
            }),
          }),
          cmdParams,
        )
      ).json()
    ).command;

    cmd = (
      await (
        await addCommandItemRoute(
          new Request(`${f.url1}/commands/${cmd.id}/items`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              expectedVersion: cmd.version,
              itemType: "tip",
              professionalProfileId: f.profBId,
              unitPriceCents: 1000,
              description: "Gorjeta Renata",
            }),
          }),
          cmdParams,
        )
      ).json()
    ).command;

    // Elegíveis a desconto: Corte A (10000) + Corte B (10000) + Produto (4000) = 24000 -> Desconto global R$ 24,00 (exatamente 10% de cada: -1000, -1000, -400!)
    // Líquido final = 24000 - 2400 + 1000 gorjeta = 22600 (R$ 226,00)
    cmd = (
      await (
        await patchCommandRoute(
          new Request(`${f.url1}/commands/${cmd.id}`, {
            method: "PATCH",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              expectedVersion: cmd.version,
              globalDiscountCents: 2400,
              reason: "Desconto combo 10% autorizado",
            }),
          }),
          cmdParams,
        )
      ).json()
    ).command;
    expect(cmd.netTotalCents).toBe(22600);

    // 3) Pagamento dividido: R$ 126,00 PIX + R$ 100,00 Cartão Crédito Visa 2x -> fecha comanda e fecha caixa!
    let ver = (
      await (
        await addCommandPaymentRoute(
          new Request(`${f.url1}/commands/${cmd.id}/payments`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              expectedCommandVersion: cmd.version,
              paymentMethodId: f.fin1.pixId,
              appliedAmountCents: 12600,
            }),
          }),
          cmdParams,
        )
      ).json()
    ).commandVersion;

    ver = (
      await (
        await addCommandPaymentRoute(
          new Request(`${f.url1}/commands/${cmd.id}/payments`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              expectedCommandVersion: ver,
              paymentMethodId: f.fin1.creditId,
              appliedAmountCents: 10000,
              cardBrand: "Visa",
              installmentsCount: 2,
            }),
          }),
          cmdParams,
        )
      ).json()
    ).commandVersion;

    expect(
      (
        await closeCommandRoute(
          new Request(`${f.url1}/commands/${cmd.id}/checkout`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              expectedCommandVersion: ver,
              checkoutIdempotencyKey: "chk-e2e-main",
            }),
          }),
          cmdParams,
        )
      ).status,
    ).toBe(200);

    // Recepção fecha turno de caixa (dinheiro esperado = fundo R$ 150,00 porque PIX foi pro banco!)
    const closeSessRes = await closeCashSessionRoute(
      new Request(`${f.url1}/finance/cash-sessions/${sessionId}/close`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: f.recepCookie },
        body: JSON.stringify({
          expectedSessionVersion: 1,
          countedCashCents: 15000,
        }),
      }),
      { params: Promise.resolve({ ...f.loc1Params, sessionId }) },
    );
    expect(closeSessRes.status).toBe(200);

    // 4) Gestor confere Caixa/Contas/Recebíveis sem duplicar receita:
    // Receita líquida de vendas = netTotalCents (22600) - tips (1000) = 21600!
    const dash = (
      await (
        await getFinanceDashboardRoute(
          new Request(`${f.url1}/finance/dashboard`, {
            headers: { cookie: f.managerCookie },
          }),
          { params: Promise.resolve(f.loc1Params) },
        )
      ).json()
    ).dashboard;
    expect(dash.metrics.netSalesRevenueCents).toBe(21600);
    expect(dash.metrics.tipsTotalCents).toBe(1000);
    expect(dash.receivables).toHaveLength(2);
    expect(dash.metrics.openReceivablesNetCents).toBe(9551);

    // Liquida 1ª parcela na conta PIX -> receita permanece 21600!
    const rec1 = dash.receivables[0];
    expect(
      (
        await settleReceivableRoute(
          new Request(`${f.url1}/finance/receivables/${rec1.id}/settle`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.managerCookie },
            body: JSON.stringify({
              expectedVersion: rec1.version,
              financialAccountId: f.fin1.bankAccId,
              settledAmountCents: rec1.openCents,
              settlementDate: rec1.dueDate,
            }),
          }),
          { params: Promise.resolve({ ...f.loc1Params, receivableId: rec1.id }) },
        )
      ).status,
    ).toBe(200);

    const dashAfterSettle = (
      await (
        await getFinanceDashboardRoute(
          new Request(`${f.url1}/finance/dashboard`, {
            headers: { cookie: f.managerCookie },
          }),
          { params: Promise.resolve(f.loc1Params) },
        )
      ).json()
    ).dashboard;
    expect(dashAfterSettle.metrics.netSalesRevenueCents).toBe(21600);

    // 5) Gestor confere comissões:
    // - Patrícia: Corte R$ 100 - rateio desconto global R$ 10 = base R$ 90 -> Exceção 50% = R$ 45,00 (4500)!
    // - Renata: Corte R$ 100 - rateio desconto global R$ 10 = base R$ 90 -> Padrão 40% = R$ 36,00 (3600)!
    // - Produto R$ 40 -> ZERO comissão de serviço!
    // - Gorjeta R$ 10 -> separada em tip_payout_entries para Renata!
    const commRep = (
      await (
        await getReportRoute(
          new Request(`${f.url1}/commissions/report`, {
            headers: { cookie: f.managerCookie },
          }),
          { params: Promise.resolve(f.loc1Params) },
        )
      ).json()
    ).report;
    expect(commRep.entries).toHaveLength(2);
    const patEntry = commRep.entries.find(
      (e: { professionalProfileId: string }) => e.professionalProfileId === f.profAId,
    );
    const renEntry = commRep.entries.find(
      (e: { professionalProfileId: string }) => e.professionalProfileId === f.profBId,
    );
    expect(patEntry.calculationBaseCents).toBe(9000);
    expect(patEntry.commissionCents).toBe(4500);
    expect(patEntry.ruleScopeSnapshot).toBe("professional_service");
    expect(renEntry.calculationBaseCents).toBe(9000);
    expect(renEntry.commissionCents).toBe(3600);
    expect(renEntry.ruleScopeSnapshot).toBe("service_default");
    expect(commRep.tips).toHaveLength(1);
    expect(commRep.tips[0].amountCents).toBe(1000);
    expect(commRep.tips[0].professionalProfileId).toBe(f.profBId);

    // 6) Ajuste compensatório + estorno compensatório preservando originais
    expect(
      (
        await adjustEntryRoute(
          new Request(`${f.url1}/commissions/entries/${patEntry.id}/adjust`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.managerCookie },
            body: JSON.stringify({
              deltaCents: 500,
              reason: "Bonificação manual E2E",
            }),
          }),
          { params: Promise.resolve({ ...f.loc1Params, entryId: patEntry.id }) },
        )
      ).status,
    ).toBe(201);

    const cmdAfterClose = (
      await (
        await getCommandRoute(
          new Request(`${f.url1}/commands/${cmd.id}`, {
            headers: { cookie: f.managerCookie },
          }),
          cmdParams,
        )
      ).json()
    ).command;

    expect(
      (
        await refundCommandRoute(
          new Request(`${f.url1}/commands/${cmd.id}/refund`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.managerCookie },
            body: JSON.stringify({
              expectedCommandVersion: cmdAfterClose.version,
              reason: "Estorno de validação E2E",
            }),
          }),
          cmdParams,
        )
      ).status,
    ).toBe(200);

    // 7) RBAC e isolamento multi-tenant: recepção bloqueada em comissões e 2º tenant isolado
    expect(
      (
        await getReportRoute(
          new Request(`${f.url1}/commissions/report`, {
            headers: { cookie: f.recepCookie },
          }),
          { params: Promise.resolve(f.loc1Params) },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await getReportRoute(
          new Request(`${f.url1}/commissions/report`, {
            headers: { cookie: otherTenant.ownerCookie },
          }),
          { params: Promise.resolve(f.loc1Params) },
        )
      ).status,
    ).toBe(403);
  });
});

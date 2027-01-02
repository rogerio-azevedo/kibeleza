import crypto from "node:crypto";
import { DECLARED_SETTLED_REASON, DECLARED_DUE_REASON } from "./legacy-cutoff-labels";
import { getOwnCommissions } from "@/modules/professional-portal/commissions";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { hashPassword } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { commissionSummaryVisibility } from "./summary-visibility";
import type { CommissionEntryStatus, TipEntryStatus } from "@/db/schema/commissions";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as createAccessProfileRoute } from "@/app/api/organizations/[organizationSlug]/access-profiles/route";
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
import { POST as createPayoutRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commissions/payouts/route";
import { GET as getReportRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commissions/report/route";
import {
  GET as listRulesRoute,
  POST as createRuleRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commissions/rules/route";
import { PATCH as updateRuleRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commissions/rules/[ruleId]/route";
import { PATCH as updateSettingsRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commissions/settings/route";
import { POST as createCustomerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/customers/route";
import { POST as createAccountRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/accounts/route";
import { POST as openCashSessionRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/cash-sessions/route";
import { GET as getFinanceDashboardRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/dashboard/route";
import { POST as settleReceivableRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/receivables/[receivableId]/settle/route";
import { POST as assignAccessProfileRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/memberships/[membershipId]/profiles/route";
import { POST as createPaymentRuleRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/payment-methods/[methodId]/rules/route";
import { POST as createPaymentMethodRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/payment-methods/route";
import { POST as createProductRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/products/route";
import { POST as upsertProfServiceRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/professional-links/route";
import {
  GET as listServicesRoute,
  POST as createServiceRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/route";
import { POST as createTeamMemberRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/team/route";
import { closeDb, getDb } from "@/db";
import {
  account as accountTable,
  commands,
  commandItems,
  commissionEntries,
  tipPayoutEntries,
  staffLocationLinks,
  professionalProfiles,
  locations,
  memberships,
  organizations,
  paymentMethods,
  persons,
  roleAssignments,
  user as userTable,
} from "@/db/schema";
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
    email,
    cookie: extractCookieHeaderFromSetCookie(signed.responseHeaders),
  };
}

async function seedSalonFixture(slugPrefix: string) {
  const db = getDb();
  const owner = await makeUser(
    `owner-${slugPrefix}@salon.test`,
    `Proprietária ${slugPrefix}`,
  );
  const reception = await makeUser(
    `recep-${slugPrefix}@salon.test`,
    `Recepção ${slugPrefix}`,
  );
  const profAUser = await makeUser(
    `profa-${slugPrefix}@salon.test`,
    `Profissional A ${slugPrefix}`,
  );
  const profBUser = await makeUser(
    `profb-${slugPrefix}@salon.test`,
    `Profissional B ${slugPrefix}`,
  );

  const [org] = await db
    .insert(organizations)
    .values({
      slug: `org-${slugPrefix}`,
      name: `Salão ${slugPrefix}`,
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

  const grant = async (
    userId: string,
    locationId: string | null,
    roleCode: "proprietario" | "gestor" | "recepcionista" | "profissional",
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
    return m!.id;
  };

  await grant(owner.id, null, "proprietario");
  await grant(owner.id, loc1!.id, "proprietario");
  await grant(reception.id, loc1!.id, "recepcionista");
  const mProfAId = await grant(profAUser.id, loc1!.id, "profissional");
  await grant(profBUser.id, loc1!.id, "profissional");

  const ownerCookie = owner.cookie;
  const recepCookie = reception.cookie;
  const profACookie = profAUser.cookie;
  const profBCookie = profBUser.cookie;

  const unitParams = { organizationSlug: org!.slug, locationSlug: loc1!.slug };
  const baseUrl = `http://localhost:3000/api/organizations/${org!.slug}/locations/${loc1!.slug}`;

  // Cria 2 profissionais vinculados aos usuários profA e profB
  const profARes = await createTeamMemberRoute(
    new Request(`${baseUrl}/team`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        fullName: "Ana Silva Demo",
        phone: "(65) 99100-0001",
        jobTitle: "Cabeleireira",
        locationIds: [loc1!.id],
        isProfessional: true,
        displayName: "Ana",
        specialty: "Corte",
        colorToken: "terracotta",
        acceptsBookings: true,
      }),
    }),
    { params: Promise.resolve(unitParams) },
  );
  const profAData = (await profARes.json()) as {
    personId: string;
    professional: { id: string };
  };
  await db
    .update(persons)
    .set({ userId: profAUser.id })
    .where(eq(persons.id, profAData.personId));

  const profBRes = await createTeamMemberRoute(
    new Request(`${baseUrl}/team`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        fullName: "Bia Souza Demo",
        phone: "(65) 99100-0002",
        jobTitle: "Manicure",
        locationIds: [loc1!.id],
        isProfessional: true,
        displayName: "Bia",
        specialty: "Unhas",
        colorToken: "sage",
        acceptsBookings: true,
      }),
    }),
    { params: Promise.resolve(unitParams) },
  );
  const profBData = (await profBRes.json()) as {
    personId: string;
    professional: { id: string };
  };
  await db
    .update(persons)
    .set({ userId: profBUser.id })
    .where(eq(persons.id, profBData.personId));

  // Cria serviços: Corte (R$ 100), Escova (R$ 80), Avaliação (R$ 50 -> zero explícito), Sem Regra (R$ 60)
  const createSvc = async (name: string, priceCents: number) => {
    const r = await createServiceRoute(
      new Request(`${baseUrl}/services`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          name,
          durationMinutes: 45,
          priceCents,
          bookable: true,
        }),
      }),
      { params: Promise.resolve(unitParams) },
    );
    const body = (await r.json()) as { id: string };
    for (const pid of [profAData.professional.id, profBData.professional.id]) {
      await upsertProfServiceRoute(
        new Request(`${baseUrl}/services/professional-links`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: ownerCookie },
          body: JSON.stringify({
            serviceId: body.id,
            professionalProfileId: pid,
            enabled: true,
          }),
        }),
        { params: Promise.resolve(unitParams) },
      );
    }
    return body.id;
  };

  const svcCorteId = await createSvc("Corte Feminino", 10000);
  const svcEscovaId = await createSvc("Escova Modelada", 8000);
  const svcZeroId = await createSvc("Avaliação Capilar", 5000);
  const svcUnconfId = await createSvc("Serviço Sem Regra", 6000);

  // Produto fictício
  const prodRes = await createProductRoute(
    new Request(`${baseUrl}/products`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        name: "Leave-in Teste",
        priceCents: 4000,
        initialStockQty: 50,
        referenceCostCents: 1800,
      }),
    }),
    { params: Promise.resolve(unitParams) },
  );
  const prodId = ((await prodRes.json()) as { product: { id: string } }).product.id;

  // Cliente fictício
  const custRes = await createCustomerRoute(
    new Request(`${baseUrl}/customers`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: recepCookie },
      body: JSON.stringify({
        fullName: "Cliente Demo Teste",
        phone: "(65) 99200-0001",
      }),
    }),
    { params: Promise.resolve(unitParams) },
  );
  const customerId = ((await custRes.json()) as { customer: { id: string } }).customer.id;

  // Contas financeiras da unidade
  await createAccountRoute(
    new Request(`${baseUrl}/finance/accounts`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        name: "Caixa Físico",
        accountType: "cash_register",
        isDefaultCash: true,
      }),
    }),
    { params: Promise.resolve(unitParams) },
  );
  const bankAccId = (
    (await (
      await createAccountRoute(
        new Request(`${baseUrl}/finance/accounts`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: ownerCookie },
          body: JSON.stringify({
            name: "Conta PIX Banco",
            accountType: "bank_account",
          }),
        }),
        { params: Promise.resolve(unitParams) },
      )
    ).json()) as { account: { id: string } }
  ).account.id;
  const acqAccId = (
    (await (
      await createAccountRoute(
        new Request(`${baseUrl}/finance/accounts`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: ownerCookie },
          body: JSON.stringify({
            name: "Carteira Adquirente",
            accountType: "acquirer_wallet",
          }),
        }),
        { params: Promise.resolve(unitParams) },
      )
    ).json()) as { account: { id: string } }
  ).account.id;

  // Meios de pagamento: PIX (imediato) + Crédito 2x (30d)
  const pixRes = await createPaymentMethodRoute(
    new Request(`${baseUrl}/payment-methods`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        methodType: "pix",
        name: "PIX",
        destinationLabel: "Conta PIX Banco",
        defaultSettlementDays: 0,
      }),
    }),
    { params: Promise.resolve(unitParams) },
  );
  const pixId = ((await pixRes.json()) as { method: { id: string } }).method.id;
  await db
    .update(paymentMethods)
    .set({ destinationAccountId: bankAccId })
    .where(eq(paymentMethods.id, pixId));

  const creditRes = await createPaymentMethodRoute(
    new Request(`${baseUrl}/payment-methods`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        methodType: "credit_card",
        name: "Cartão Crédito",
        destinationLabel: "Carteira Adquirente",
        allowedBrands: ["Visa"],
        maxInstallments: 6,
        defaultFeeBps: 400,
        defaultSettlementDays: 30,
      }),
    }),
    { params: Promise.resolve(unitParams) },
  );
  const creditId = ((await creditRes.json()) as { method: { id: string } }).method.id;
  await db
    .update(paymentMethods)
    .set({ destinationAccountId: acqAccId })
    .where(eq(paymentMethods.id, creditId));

  await createPaymentRuleRoute(
    new Request(`${baseUrl}/payment-methods/${creditId}/rules`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        cardBrand: "Visa",
        minInstallments: 1,
        maxInstallments: 6,
        feeBps: 400,
        settlementDays: 30,
      }),
    }),
    { params: Promise.resolve({ ...unitParams, methodId: creditId }) },
  );

  // Abre turno de caixa
  await openCashSessionRoute(
    new Request(`${baseUrl}/finance/cash-sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: recepCookie },
      body: JSON.stringify({ openingFloatCents: 20000 }),
    }),
    { params: Promise.resolve(unitParams) },
  );

  return {
    org: org!,
    loc1: loc1!,
    unitParams,
    baseUrl,
    ownerCookie,
    recepCookie,
    profACookie,
    profBCookie,
    mProfAId,
    profAId: profAData.professional.id,
    profBId: profBData.professional.id,
    svcCorteId,
    svcEscovaId,
    svcZeroId,
    svcUnconfId,
    prodId,
    customerId,
    pixId,
    creditId,
  };
}

describe("Plano 04D — Comissão padrão por serviço, snapshots, políticas, estorno e RBAC", () => {
  beforeAll(async () => {
    await resetAndMigrateTestDatabase();
  });

  afterAll(async () => {
    await closeDb();
  });

  beforeEach(async () => {
    await truncateOperationalTables();
  });

  it("gate 04D: R$ 100 - R$ 10 a 40% = R$ 36 líquido / R$ 40 bruto, fixo/zero/não configurado, desconto global, gorjeta separada, snapshot imutável e estorno", async () => {
    const f = await seedSalonFixture("04d-a");

    // 1) Regras padrão: Corte = 40%, Escova = R$ 25 fixo, Avaliação = zero explícito (none), Serviço Sem Regra = sem regra
    const rCorteRes = await createRuleRoute(
      new Request(`${f.baseUrl}/commissions/rules`, {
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
      { params: Promise.resolve(f.unitParams) },
    );
    expect(rCorteRes.status).toBe(201);
    const rCorte = ((await rCorteRes.json()) as { rule: { id: string; version: number } }).rule;

    // Vigência sobreposta no mesmo escopo deve retornar 409 CONFLICT
    const overlapRes = await createRuleRoute(
      new Request(`${f.baseUrl}/commissions/rules`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: f.ownerCookie },
        body: JSON.stringify({
          scopeType: "service_default",
          serviceId: f.svcCorteId,
          ruleKind: "percentage",
          rateBps: 4500,
          effectiveFrom: "2026-06-01",
        }),
      }),
      { params: Promise.resolve(f.unitParams) },
    );
    expect(overlapRes.status).toBe(409);

    await createRuleRoute(
      new Request(`${f.baseUrl}/commissions/rules`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: f.ownerCookie },
        body: JSON.stringify({
          scopeType: "service_default",
          serviceId: f.svcEscovaId,
          ruleKind: "fixed",
          fixedCents: 2500,
          effectiveFrom: "2026-01-01",
        }),
      }),
      { params: Promise.resolve(f.unitParams) },
    );

    await createRuleRoute(
      new Request(`${f.baseUrl}/commissions/rules`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: f.ownerCookie },
        body: JSON.stringify({
          scopeType: "service_default",
          serviceId: f.svcZeroId,
          ruleKind: "none",
          effectiveFrom: "2026-01-01",
        }),
      }),
      { params: Promise.resolve(f.unitParams) },
    );

    // 2) Comanda 1 (base líquida padrão): Corte R$ 100 com desconto R$ 10 -> 40% = R$ 36,00 + Gorjeta R$ 15,00 (separada!)
    let cmd1 = (
      await (
        await createCommandRoute(
          new Request(`${f.baseUrl}/commands`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              customerProfileId: f.customerId,
            }),
          }),
          { params: Promise.resolve(f.unitParams) },
        )
      ).json()
    ).command;
    const cmd1Params = { params: Promise.resolve({ ...f.unitParams, commandId: cmd1.id }) };

    cmd1 = (
      await (
        await addCommandItemRoute(
          new Request(`${f.baseUrl}/commands/${cmd1.id}/items`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              expectedVersion: cmd1.version,
              itemType: "service",
              serviceId: f.svcCorteId,
              professionalProfileId: f.profAId,
              quantity: 1,
              unitPriceCents: 10000,
              discountCents: 1000,
              discountReason: "Desconto fidelidade",
              servicePerformed: false,
            }),
          }),
          cmd1Params,
        )
      ).json()
    ).command;

    cmd1 = (
      await (
        await addCommandItemRoute(
          new Request(`${f.baseUrl}/commands/${cmd1.id}/items`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              expectedVersion: cmd1.version,
              itemType: "tip",
              professionalProfileId: f.profAId,
              description: "Gorjeta Ana",
              unitPriceCents: 1500,
            }),
          }),
          cmd1Params,
        )
      ).json()
    ).command;

    // Total comanda 1 = 9000 + 1500 = 10500
    const pay1Ver = (
      await (
        await addCommandPaymentRoute(
          new Request(`${f.baseUrl}/commands/${cmd1.id}/payments`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              expectedCommandVersion: cmd1.version,
              paymentMethodId: f.pixId,
              appliedAmountCents: 10500,
            }),
          }),
          cmd1Params,
        )
      ).json()
    ).commandVersion;

    const cmd1Get = await getCommandRoute(
      new Request(`${f.baseUrl}/commands/${cmd1.id}`, {
        headers: { cookie: f.recepCookie },
      }),
      cmd1Params,
    );
    const cmd1Json = await cmd1Get.json();
    // Garantia explícita: recepção NÃO vê nenhuma chave de comissão na resposta de comanda ou serviços
    expect(JSON.stringify(cmd1Json)).not.toMatch(/commission|rateBps|ruleScope/i);

    const svcRecepGet = await listServicesRoute(
      new Request(`${f.baseUrl}/services`, {
        headers: { cookie: f.recepCookie },
      }),
      { params: Promise.resolve(f.unitParams) },
    );
    expect(JSON.stringify(await svcRecepGet.json())).not.toMatch(
      /commission|rateBps|ruleScope/i,
    );

    const close1Res = await closeCommandRoute(
      new Request(`${f.baseUrl}/commands/${cmd1.id}/checkout`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: f.recepCookie },
        body: JSON.stringify({
          expectedCommandVersion: pay1Ver,
          checkoutIdempotencyKey: "chk-04d-1",
        }),
      }),
      cmd1Params,
    );
    expect(close1Res.status).toBe(200);
    const closedItems=await getDb().select().from(commandItems).where(eq(commandItems.commandId,cmd1.id));
    expect(closedItems.find(i=>i.itemType==="service")?.servicePerformed).toBe(true);
    // Verifica comissão da Comanda 1 = R$ 36,00 e Gorjeta separada = R$ 15,00
    const rep1Res = await getReportRoute(
      new Request(`${f.baseUrl}/commissions/report`, {
        headers: { cookie: f.ownerCookie },
      }),
      { params: Promise.resolve(f.unitParams) },
    );
    expect(rep1Res.status).toBe(200);
    const rep1 = (await rep1Res.json()).report;
    expect(rep1.entries).toHaveLength(1);
    expect(rep1.entries[0].calculationBaseCents).toBe(9000);
    expect(rep1.entries[0].commissionCents).toBe(3600);
    expect(rep1.entries[0].status).toBe("due");
    expect(rep1.tips).toHaveLength(1);
    expect(rep1.tips[0].amountCents).toBe(1500);

    // 3) Altera política para base BRUTA (e altera regra futura para validar imutabilidade do snapshot da Comanda 1)
    await updateRuleRoute(
      new Request(`${f.baseUrl}/commissions/rules/${rCorte.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: f.ownerCookie },
        body: JSON.stringify({
          expectedVersion: rCorte.version,
          rateBps: 4000,
        }),
      }),
      { params: Promise.resolve({ ...f.unitParams, ruleId: rCorte.id }) },
    );
    await updateSettingsRoute(
      new Request(`${f.baseUrl}/commissions/settings`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: f.ownerCookie },
        body: JSON.stringify({
          calculationBase: "gross_service",
          recognitionPolicy: "on_close",
        }),
      }),
      { params: Promise.resolve(f.unitParams) },
    );

    // Comanda 2 (base bruta): Corte R$ 100 - R$ 10 (40% sobre bruto = R$ 40,00) + Escova fixo (R$ 25) + Avaliação zero explícito (0) + Sem regra (unconfigured) + Produto (fora de comissão) + Desconto global R$ 10
    let cmd2 = (
      await (
        await createCommandRoute(
          new Request(`${f.baseUrl}/commands`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              customerProfileId: f.customerId,
            }),
          }),
          { params: Promise.resolve(f.unitParams) },
        )
      ).json()
    ).command;
    const cmd2Params = { params: Promise.resolve({ ...f.unitParams, commandId: cmd2.id }) };

    const addItem2 = async (body: Record<string, unknown>) => {
      const res = await addCommandItemRoute(
        new Request(`${f.baseUrl}/commands/${cmd2.id}/items`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: f.recepCookie },
          body: JSON.stringify({ expectedVersion: cmd2.version, ...body }),
        }),
        cmd2Params,
      );
      expect(res.status).toBe(201);
      cmd2 = (await res.json()).command;
    };

    await addItem2({
      itemType: "service",
      serviceId: f.svcCorteId,
      professionalProfileId: f.profAId,
      quantity: 1,
      unitPriceCents: 10000,
      discountCents: 1000,
      discountReason: "Desconto teste bruto",
      servicePerformed: true,
    });
    await addItem2({
      itemType: "service",
      serviceId: f.svcEscovaId,
      professionalProfileId: f.profBId,
      quantity: 1,
      unitPriceCents: 8000,
      servicePerformed: true,
    });
    await addItem2({
      itemType: "service",
      serviceId: f.svcZeroId,
      professionalProfileId: f.profBId,
      quantity: 1,
      unitPriceCents: 5000,
      servicePerformed: true,
    });
    await addItem2({
      itemType: "service",
      serviceId: f.svcUnconfId,
      professionalProfileId: f.profBId,
      quantity: 1,
      unitPriceCents: 6000,
      servicePerformed: true,
    });
    await addItem2({
      itemType: "product",
      productId: f.prodId,
      quantity: 1,
      unitPriceCents: 4000,
    });

    // Desconto global de R$ 10,00 -> líquido = (90+80+50+60+40) - 10 = 31000
    cmd2 = (
      await (
        await patchCommandRoute(
          new Request(`${f.baseUrl}/commands/${cmd2.id}`, {
            method: "PATCH",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              expectedVersion: cmd2.version,
              globalDiscountCents: 1000,
              reason: "Cortesia pacote",
            }),
          }),
          cmd2Params,
        )
      ).json()
    ).command;

    const pay2Ver = (
      await (
        await addCommandPaymentRoute(
          new Request(`${f.baseUrl}/commands/${cmd2.id}/payments`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              expectedCommandVersion: cmd2.version,
              paymentMethodId: f.pixId,
              appliedAmountCents: 31000,
            }),
          }),
          cmd2Params,
        )
      ).json()
    ).commandVersion;

    const close2Res = await closeCommandRoute(
      new Request(`${f.baseUrl}/commands/${cmd2.id}/checkout`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: f.recepCookie },
        body: JSON.stringify({
          expectedCommandVersion: pay2Ver,
          checkoutIdempotencyKey: "chk-04d-2",
        }),
      }),
      cmd2Params,
    );
    expect(close2Res.status).toBe(200);

    const rep2 = (
      await (
        await getReportRoute(
          new Request(`${f.baseUrl}/commissions/report`, {
            headers: { cookie: f.ownerCookie },
          }),
          { params: Promise.resolve(f.unitParams) },
        )
      ).json()
    ).report;

    // Comanda 1 snapshot permanece exatamente R$ 36,00!
    const cmd1Entry = rep2.entries.find(
      (e: { commandId: string }) => e.commandId === cmd1.id,
    );
    expect(cmd1Entry.commissionCents).toBe(3600);

    // Comanda 2 tem 4 serviços (produto fora!): Corte bruto = R$ 40,00; Escova fixo = R$ 25,00; Avaliação = R$ 0 (configurado!); Sem Regra = R$ 0 (unconfigured = true!)
    const cmd2Entries = rep2.entries.filter(
      (e: { commandId: string }) => e.commandId === cmd2.id,
    );
    expect(cmd2Entries).toHaveLength(4);
    expect(
      cmd2Entries.find((e: { serviceId: string }) => e.serviceId === f.svcCorteId)
        .commissionCents,
    ).toBe(4000);
    expect(
      cmd2Entries.find((e: { serviceId: string }) => e.serviceId === f.svcEscovaId)
        .commissionCents,
    ).toBe(2500);
    const zeroRow = cmd2Entries.find(
      (e: { serviceId: string }) => e.serviceId === f.svcZeroId,
    );
    expect(zeroRow.commissionCents).toBe(0);
    expect(zeroRow.unconfigured).toBe(false);
    const unconfRow = cmd2Entries.find(
      (e: { serviceId: string }) => e.serviceId === f.svcUnconfId,
    );
    expect(unconfRow.commissionCents).toBe(0);
    expect(unconfRow.unconfigured).toBe(true);

    // 4) Ajuste compensatório + repasse manual + estorno compensatório da Comanda 2
    const adjRes = await adjustEntryRoute(
      new Request(`${f.baseUrl}/commissions/entries/${cmd1Entry.id}/adjust`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: f.ownerCookie },
        body: JSON.stringify({
          deltaCents: 400,
          reason: "Acréscimo combinado com gestão",
        }),
      }),
      { params: Promise.resolve({ ...f.unitParams, entryId: cmd1Entry.id }) },
    );
    expect(adjRes.status).toBe(201);
    const adjEntry = (await adjRes.json()).entry;

    // Repasse manual para Prof A (Comanda 1 R$ 36 + Ajuste R$ 4 + Gorjeta R$ 15 = R$ 55)
    const payoutRes = await createPayoutRoute(
      new Request(`${f.baseUrl}/commissions/payouts`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: f.ownerCookie },
        body: JSON.stringify({
          professionalProfileId: f.profAId,
          entryIds: [cmd1Entry.id, adjEntry.id],
          tipIds: [rep1.tips[0].id],
          expectedEntries: [cmd1Entry, adjEntry].map(e => ({ id: e.id, amountCents: e.dueCents, version: e.payoutVersion })),
          expectedTips: rep1.tips.map((t: { id: string; amountCents: number; payoutVersion: string }) => ({ id: t.id, amountCents: t.amountCents, version: t.payoutVersion })),
          paymentReference: "Recibo interno #01",
        }),
      }),
      { params: Promise.resolve(f.unitParams) },
    );
    expect(payoutRes.status).toBe(201);
    expect((await payoutRes.json()).payout.totalPayoutCents).toBe(5500);

    // Estorno da Comanda 2 gera lançamentos compensatórios negativos preservando originais!
    const cmd2AfterClose = await (
      await getCommandRoute(
        new Request(`${f.baseUrl}/commands/${cmd2.id}`, {
          headers: { cookie: f.ownerCookie },
        }),
        cmd2Params,
      )
    ).json();
    const refundRes = await refundCommandRoute(
      new Request(`${f.baseUrl}/commands/${cmd2.id}/refund`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: f.ownerCookie },
        body: JSON.stringify({
          expectedCommandVersion: cmd2AfterClose.command.version,
          reason: "Estorno integral QA 04D",
        }),
      }),
      cmd2Params,
    );
    expect(refundRes.status).toBe(200);

    const repAfterRefund = (
      await (
        await getReportRoute(
          new Request(`${f.baseUrl}/commissions/report`, {
            headers: { cookie: f.ownerCookie },
          }),
          { params: Promise.resolve(f.unitParams) },
        )
      ).json()
    ).report;

    const cmd2AllEntries = repAfterRefund.entries.filter(
      (e: { commandId: string }) => e.commandId === cmd2.id,
    );
    const cmd2NetSum = cmd2AllEntries.reduce(
      (acc: number, e: { commissionCents: number }) => acc + e.commissionCents,
      0,
    );
    expect(cmd2NetSum).toBe(0);
    expect(
      cmd2AllEntries.some(
        (e: { entryKind: string }) => e.entryKind === "reversal",
      ),
    ).toBe(true);
  });

  it("valida política on_settlement (prevista -> devida ao quitar parcelas), RBAC estrito (recepção bloqueada, profissional própria só se autorizado) e isolamento multi-tenant", async () => {
    const f = await seedSalonFixture("04d-b");
    const other = await seedSalonFixture("04d-other");

    // Política on_settlement + base líquida + Corte 40%
    await updateSettingsRoute(
      new Request(`${f.baseUrl}/commissions/settings`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: f.ownerCookie },
        body: JSON.stringify({
          calculationBase: "net_service",
          recognitionPolicy: "on_settlement",
        }),
      }),
      { params: Promise.resolve(f.unitParams) },
    );
    await createRuleRoute(
      new Request(`${f.baseUrl}/commissions/rules`, {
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
      { params: Promise.resolve(f.unitParams) },
    );

    // Comanda com 2 profissionais (Corte R$ 100 Prof A + Corte R$ 100 Prof B = R$ 200), pagamento dividido: R$ 100 PIX + R$ 100 Crédito Visa 2x
    let cmd = (
      await (
        await createCommandRoute(
          new Request(`${f.baseUrl}/commands`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              customerProfileId: f.customerId,
            }),
          }),
          { params: Promise.resolve(f.unitParams) },
        )
      ).json()
    ).command;
    const cmdParams = { params: Promise.resolve({ ...f.unitParams, commandId: cmd.id }) };

    for (const profId of [f.profAId, f.profBId]) {
      cmd = (
        await (
          await addCommandItemRoute(
            new Request(`${f.baseUrl}/commands/${cmd.id}/items`, {
              method: "POST",
              headers: { "content-type": "application/json", cookie: f.recepCookie },
              body: JSON.stringify({
                expectedVersion: cmd.version,
                itemType: "service",
                serviceId: f.svcCorteId,
                professionalProfileId: profId,
                quantity: 1,
                unitPriceCents: 10000,
                servicePerformed: true,
              }),
            }),
            cmdParams,
          )
        ).json()
      ).command;
    }

    let ver = (
      await (
        await addCommandPaymentRoute(
          new Request(`${f.baseUrl}/commands/${cmd.id}/payments`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              expectedCommandVersion: cmd.version,
              paymentMethodId: f.pixId,
              appliedAmountCents: 10000,
            }),
          }),
          cmdParams,
        )
      ).json()
    ).commandVersion;

    ver = (
      await (
        await addCommandPaymentRoute(
          new Request(`${f.baseUrl}/commands/${cmd.id}/payments`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: f.recepCookie },
            body: JSON.stringify({
              expectedCommandVersion: ver,
              paymentMethodId: f.creditId,
              appliedAmountCents: 10000,
              cardBrand: "Visa",
              installmentsCount: 2,
            }),
          }),
          cmdParams,
        )
      ).json()
    ).commandVersion;

    const closeRes = await closeCommandRoute(
      new Request(`${f.baseUrl}/commands/${cmd.id}/checkout`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: f.recepCookie },
        body: JSON.stringify({
          expectedCommandVersion: ver,
          checkoutIdempotencyKey: "chk-04d-settle",
        }),
      }),
      cmdParams,
    );
    expect(closeRes.status).toBe(200);

    // Sob on_settlement com 50% já recebido (R$ 100 PIX de R$ 200), cada comissão de R$ 40 fica status='forecast' (due=2000, forecast=2000)
    const repForecast = (
      await (
        await getReportRoute(
          new Request(`${f.baseUrl}/commissions/report`, {
            headers: { cookie: f.ownerCookie },
          }),
          { params: Promise.resolve(f.unitParams) },
        )
      ).json()
    ).report;
    expect(repForecast.entries).toHaveLength(2);
    for (const e of repForecast.entries) {
      expect(e.status).toBe("forecast");
      expect(e.commissionCents).toBe(4000);
      expect(e.dueCents).toBe(2000);
      expect(e.forecastCents).toBe(2000);
    }

    // Não permite liquidar repasse de comissão apenas prevista!
    const badPayout = await createPayoutRoute(
      new Request(`${f.baseUrl}/commissions/payouts`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: f.ownerCookie },
        body: JSON.stringify({
          professionalProfileId: f.profAId,
          entryIds: [repForecast.entries.find((e: { professionalProfileId: string }) => e.professionalProfileId === f.profAId).id],
          tipIds: [],
        }),
      }),
      { params: Promise.resolve(f.unitParams) },
    );
    expect(badPayout.status).toBe(400);

    // Liquida os 2 recebíveis de cartão -> comissões promovem automaticamente para status='due' (due=4000, forecast=0)!
    const finDash = (
      await (
        await getFinanceDashboardRoute(
          new Request(`${f.baseUrl}/finance/dashboard`, {
            headers: { cookie: f.ownerCookie },
          }),
          { params: Promise.resolve(f.unitParams) },
        )
      ).json()
    ).dashboard;

    const bankAcc = finDash.accounts.find(
      (a: { accountType: string }) => a.accountType === "bank_account",
    );
    for (const rec of finDash.receivables) {
      const sRes = await settleReceivableRoute(
        new Request(`${f.baseUrl}/finance/receivables/${rec.id}/settle`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: f.ownerCookie },
          body: JSON.stringify({
            expectedVersion: rec.version,
            financialAccountId: bankAcc.id,
            settledAmountCents: rec.openCents,
            settlementDate: rec.dueDate,
          }),
        }),
        { params: Promise.resolve({ ...f.unitParams, receivableId: rec.id }) },
      );
      expect(sRes.status).toBe(200);
    }

    const repDue = (
      await (
        await getReportRoute(
          new Request(`${f.baseUrl}/commissions/report`, {
            headers: { cookie: f.ownerCookie },
          }),
          { params: Promise.resolve(f.unitParams) },
        )
      ).json()
    ).report;
    for (const e of repDue.entries) {
      expect(e.status).toBe("due");
      expect(e.dueCents).toBe(4000);
      expect(e.forecastCents).toBe(0);
    }

    // RBAC estrito:
    // 1) Recepção NÃO acessa relatório nem regras (403)
    expect(
      (
        await getReportRoute(
          new Request(`${f.baseUrl}/commissions/report`, {
            headers: { cookie: f.recepCookie },
          }),
          { params: Promise.resolve(f.unitParams) },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await listRulesRoute(
          new Request(`${f.baseUrl}/commissions/rules`, {
            headers: { cookie: f.recepCookie },
          }),
          { params: Promise.resolve(f.unitParams) },
        )
      ).status,
    ).toBe(403);

    // 2) Profissional padrão, após a migração 0024, consulta exclusivamente a própria comissão.
    const defaultOwnResponse=await getReportRoute(new Request(`${f.baseUrl}/commissions/report?professionalProfileId=${f.profBId}`,{headers:{cookie:f.profACookie}}),{params:Promise.resolve(f.unitParams)});
    expect(defaultOwnResponse.status).toBe(200);
    const defaultOwn=(await defaultOwnResponse.json()).report;
    expect(defaultOwn.mode).toBe("own");
    expect(defaultOwn.entries).toHaveLength(1);
    expect(defaultOwn.entries[0].professionalProfileId).toBe(f.profAId);
    expect(defaultOwn.entries[0].consumer).toBeUndefined();
    expect(defaultOwn.rules).toHaveLength(0);

    // 3) Um perfil personalizado redundante não amplia a consulta própria.
    const profProfileRes = await createAccessProfileRoute(
      new Request(
        `http://localhost:3000/api/organizations/${f.org.slug}/access-profiles`,
        {
          method: "POST",
          headers: { "content-type": "application/json", cookie: f.ownerCookie },
          body: JSON.stringify({
            name: "Profissional com comissão própria",
            description: "Autoriza consulta da própria comissão.",
            permissions: ["commissions:view_own"],
          }),
        },
      ),
      { params: Promise.resolve({ organizationSlug: f.org.slug }) },
    );
    expect(profProfileRes.status).toBe(201);
    const customProfId = (await profProfileRes.json()).id as string;

    const assignRes = await assignAccessProfileRoute(
      new Request(`${f.baseUrl}/memberships/${f.mProfAId}/profiles`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: f.ownerCookie },
        body: JSON.stringify({ profileId: customProfId }),
      }),
      { params: Promise.resolve({ ...f.unitParams, membershipId: f.mProfAId }) },
    );
    expect(assignRes.status).toBe(201);

    // Mesmo tentando passar ?professionalProfileId=<profBId>, backend força visão própria (apenas Prof A)!
    const ownReportRes = await getReportRoute(
      new Request(
        `${f.baseUrl}/commissions/report?professionalProfileId=${f.profBId}`,
        { headers: { cookie: f.profACookie } },
      ),
      { params: Promise.resolve(f.unitParams) },
    );
    expect(ownReportRes.status).toBe(200);
    const ownReport = (await ownReportRes.json()).report;
    expect(ownReport.mode).toBe("own");
    expect(ownReport.entries).toHaveLength(1);
    expect(ownReport.entries[0].professionalProfileId).toBe(f.profAId);
    expect(ownReport.rules).toHaveLength(0);

    // Prof B só vê suas próprias apurações, inclusive ao forçar filtro da Prof A.
    const secondResponse=await getReportRoute(new Request(`${f.baseUrl}/commissions/report?professionalProfileId=${f.profAId}`,{headers:{cookie:f.profBCookie}}),{params:Promise.resolve(f.unitParams)});
    expect(secondResponse.status).toBe(200);
    const second=(await secondResponse.json()).report;
    expect(second.mode).toBe("own");
    expect(second.entries.every((entry:{professionalProfileId:string})=>entry.professionalProfileId===f.profBId)).toBe(true);
    expect(second.filters.professionalProfileId).toBe(f.profBId);
    // Tenant B continua bloqueado no Tenant A.
    expect(
      (
        await getReportRoute(
          new Request(`${f.baseUrl}/commissions/report`, {
            headers: { cookie: other.ownerCookie },
          }),
          { params: Promise.resolve(f.unitParams) },
        )
      ).status,
    ).toBe(403);
  });
  it("apresenta totais completos além das 400 apurações e 300 gorjetas, separa legado e respeita paginação e RBAC", async () => {
    const db = getDb();
    const f = await seedSalonFixture("report");
    const other = await seedSalonFixture("report-other");
    const [loc2] = await db.insert(locations).values({
      organizationId:f.org.id,slug:"filial",name:"Filial sintética",timezone:"America/Cuiaba",status:"active",
    }).returning();
    type Spec = { profileId:string; name:string; status:CommissionEntryStatus; cents:number; date:string; base?:number; unconfigured?:boolean };
    type TipSpec = { profileId:string; name:string; status:TipEntryStatus; cents:number };
    const legacyTime="2026-12-01", recentTime="2026-12-30";
    function repeat(n:number,spec:Spec):Spec[] { return Array.from({length:n},()=>({...spec})); }
    const values:Spec[] = [
      ...repeat(450,{profileId:f.profAId,name:"ANA HISTÓRICA",status:"legacy_pending_reconciliation",cents:500,date:legacyTime}),
      ...repeat(440,{profileId:f.profBId,name:"BIA HISTÓRICA",status:"settled",cents:700,date:recentTime}),
      ...repeat(100,{profileId:f.profAId,name:"ANA LEGADO",status:"legacy_pending_reconciliation",cents:600,date:recentTime}),
      ...repeat(10,{profileId:f.profAId,name:"ANA",status:"due",cents:900,date:recentTime}),
      ...repeat(5,{profileId:f.profAId,name:"ANA",status:"forecast",cents:1000,date:recentTime}),
      {profileId:f.profAId,name:"ANA",status:"due",cents:0,date:recentTime,unconfigured:true},
      {profileId:f.profAId,name:"ANA",status:"due",cents:12345,date:"2026-11-30"},
    ];
    const tipsValues:TipSpec[]=[
      ...Array.from({length:350},()=>({profileId:f.profAId,name:"ANA",status:"due" as const,cents:100})),
      ...Array.from({length:10},()=>({profileId:f.profBId,name:"BIA",status:"settled" as const,cents:200})),
    ];
    const insertReport = async (fixture:typeof f, locationId:string, specs:Spec[], tips:TipSpec[])=>{
      const totalServices=specs.length*1000,totalTips=tips.reduce((sum,t)=>sum+t.cents,0);
      const [command]=await db.insert(commands).values({
        organizationId:fixture.org.id,locationId,customerProfileId:fixture.customerId,
        originType:"walk_in",status:"closed",financialStatus:"settled",commandNumber:1,
        openedAt:new Date("2026-12-30T12:00:00Z"),closedAt:new Date("2026-12-30T13:00:00Z"),
        subtotalServicesCents:totalServices,subtotalTipsCents:totalTips,grossSubtotalCents:totalServices+totalTips,netTotalCents:totalServices+totalTips,
      }).returning({id:commands.id});
      const itemBase={organizationId:fixture.org.id,locationId,commandId:command.id,originType:"manual" as const};
      const items=specs.map(s=>({ ...itemBase,id:crypto.randomUUID(),itemType:"service" as const,serviceId:fixture.svcCorteId,
        professionalProfileId:s.profileId,descriptionSnapshot:"Serviço sintético",professionalNameSnapshot:s.name,
        unitPriceCents:1000,grossAmountCents:1000,netAmountCents:1000 }));
      const tipItems=tips.map(t=>({...itemBase,id:crypto.randomUUID(),itemType:"tip" as const,professionalProfileId:t.profileId,
        descriptionSnapshot:"Gorjeta sintética",professionalNameSnapshot:t.name,unitPriceCents:t.cents,grossAmountCents:t.cents,netAmountCents:t.cents}));
      for(let i=0;i<items.length;i+=100)await db.insert(commandItems).values(items.slice(i,i+100));
      for(let i=0;i<tipItems.length;i+=100)await db.insert(commandItems).values(tipItems.slice(i,i+100));
      const entries=specs.map((s,i)=>({
        organizationId:fixture.org.id,locationId,commandId:command.id,commandItemId:items[i].id,
        professionalProfileId:s.profileId,serviceId:fixture.svcCorteId,commandNumberSnapshot:1,
        serviceNameSnapshot:"Serviço sintético",professionalNameSnapshot:s.name,
        grossServiceCents:1000,calculationBaseCents:s.base??1000,calculationBasePolicy:"net_service" as const,
        ruleScopeSnapshot:"service_default" as const,ruleKindSnapshot:"percentage" as const,rateBpsSnapshot:5000,
        recognitionPolicySnapshot:"on_close" as const,unconfigured:s.unconfigured??false,commissionCents:s.cents,
        forecastCents:s.status==="forecast"?s.cents:0,dueCents:s.status==="due"?s.cents:0,status:s.status,
        isLegacyImport:s.status==="legacy_pending_reconciliation" || s.status==="settled",
        legacyPaidFlag:s.status==="legacy_pending_reconciliation"?false:s.status==="settled"?true:null,
        occurredDate:s.date,closedAt:new Date(`${s.date}T12:00:00Z`),
      }));
      for(let i=0;i<entries.length;i+=100)await db.insert(commissionEntries).values(entries.slice(i,i+100));
      for(let i=0;i<tips.length;i+=100)await db.insert(tipPayoutEntries).values(tips.slice(i,i+100).map((t,j)=>({
        organizationId:fixture.org.id,locationId,commandId:command.id,commandItemId:tipItems[i+j].id,
        professionalProfileId:t.profileId,professionalNameSnapshot:t.name,commandNumberSnapshot:1,
        descriptionSnapshot:"Gorjeta sintética",amountCents:t.cents,status:t.status,occurredDate:recentTime,
      })));
    };
    await insertReport(f,f.loc1.id,values,tipsValues);
    await insertReport(f,loc2.id,[{profileId:f.profAId,name:"FILIAL",status:"due",cents:99999,date:recentTime}],[]);
    await insertReport(other,other.loc1.id,[{profileId:other.profAId,name:"OUTRO TENANT",status:"due",cents:88888,date:recentTime}],[]);

    // Profissional histórico inativo, sem vínculo ativo: deve continuar pesquisável no período.
    const [profB] = await db.select({staffId:professionalProfiles.staffMemberId}).from(professionalProfiles).where(eq(professionalProfiles.id,f.profBId));
    await db.update(staffLocationLinks).set({status:"inactive"}).where(and(eq(staffLocationLinks.staffMemberId,profB.staffId),eq(staffLocationLinks.locationId,f.loc1.id)));
    const period="startDate=2026-12-01&endDate=2026-12-31";
    const query=async(extra="",cookie=f.ownerCookie)=>{
      const response=await getReportRoute(new Request(`${f.baseUrl}/commissions/report?${period}&${extra}`,{headers:{cookie}}),{params:Promise.resolve(f.unitParams)});
      expect(response.status).toBe(200);
      return (await response.json()).report;
    };
    const full=await query();
    expect(full.entries).toHaveLength(400);
    expect(full.entries[0].consumer).toEqual({kind:"customer",name:"Cliente Demo Teste"});
    expect(full.tips).toHaveLength(300);
    expect(full.pagination.entries.total).toBe(1006);
    expect(full.pagination.tips.total).toBe(360);
    expect(full.totals).toMatchObject({totalBaseCents:1006000,totalCommissionNetCents:607000,totalLegacyPendingCents:285000,legacyPendingCount:550,totalSettledCents:308000,totalDuePendingCents:9000,totalForecastCents:5000,totalTipsDueCents:35000,totalTipsSettledCents:2000,unconfiguredCount:1});
    expect(full.byProfessional.find((p:{professionalProfileId:string})=>p.professionalProfileId===f.profAId)).toMatchObject({commissionNetCents:299000,legacyPendingCents:285000,legacyPendingCount:550,duePendingCents:9000,payableEntryCount:10,tipsDueCents:35000,payableTipCount:350});
    expect(full.byProfessional.find((p:{professionalProfileId:string})=>p.professionalProfileId===f.profBId)).toMatchObject({commissionNetCents:308000,settledCents:308000,legacyPendingCount:0,payableEntryCount:0,tipsSettledCents:2000});
    expect(full.professionals.some((p:{id:string})=>p.id===f.profBId)).toBe(true);

    // Each fortnight exceeds the former LIMIT 400; totals must change.
    const halves = await Promise.all([
      "2026-12-01&endDate=2026-12-15","2026-12-16&endDate=2026-12-31",
    ].map(async dates=>{
      const res=await getReportRoute(new Request(`${f.baseUrl}/commissions/report?period=custom&startDate=${dates}&pageSize=50`,{headers:{cookie:f.ownerCookie}}),{params:Promise.resolve(f.unitParams)});
      expect(res.status).toBe(200);return (await res.json()).report;
    }));
    expect(halves[0].pagination.entries.total).toBe(450);
    expect(halves[0].byProfessional).toHaveLength(2);
    expect(halves[0].byProfessional.find((p:{professionalProfileId:string})=>p.professionalProfileId===f.profBId)).toMatchObject({commissionNetCents:0,servicesCount:0});
    expect(halves[0].totals).toMatchObject({totalLegacyPendingCents:225000,totalSettledCents:0,totalDuePendingCents:0});
    expect(halves[1].pagination.entries.total).toBe(556);
    expect(halves[1].totals).toMatchObject({totalLegacyPendingCents:60000,totalSettledCents:308000,totalDuePendingCents:9000});
    const page1=await query("pageSize=50&entryPage=1&tipPage=1");
    const page2=await query("pageSize=50&entryPage=2&tipPage=2");
    expect(page1.entries).toHaveLength(50);
    expect(page2.entries).toHaveLength(50);
    expect(page2.tips).toHaveLength(50);
    expect(page2.totals).toEqual(full.totals);
    expect(page2.byProfessional).toEqual(full.byProfessional);
    expect(new Set([...page1.entries,...page2.entries].map(e=>e.id)).size).toBe(100);
    expect(new Set([...page1.tips,...page2.tips].map(t=>t.id)).size).toBe(100);
    const legacy=await query("pageSize=25&status=legacy_pending_reconciliation&entryPage=999");
    expect(legacy.filters.status).toBe("legacy_pending_reconciliation");
    expect(legacy.pagination.entries).toMatchObject({page:22,totalPages:22,total:550});
    expect(legacy.entries.every((e:{status:string})=>e.status==="legacy_pending_reconciliation")).toBe(true);
    expect(legacy.totals).toMatchObject({totalLegacyPendingCents:285000,legacyPendingCount:550,totalDuePendingCents:0,totalForecastCents:0,totalSettledCents:0});
    const legacyId=legacy.entries[0].id;
    const adjustment=await adjustEntryRoute(new Request(`${f.baseUrl}/commissions/entries/${legacyId}/adjust`,{
      method:"POST",headers:{"content-type":"application/json",cookie:f.ownerCookie},
      body:JSON.stringify({deltaCents:500,reason:"Teste de ajuste legado proibido"}),
    }),{params:Promise.resolve({...f.unitParams,entryId:legacyId})});
    expect(adjustment.status).toBe(400);
    const still=await query();
    expect(still.totals.totalDuePendingCents).toBe(9000);
    expect(still.pagination.entries.total).toBe(1006);

    // Explicitamente autorizado somente à própria comissão; tentativa de filtro B não vaza.
    const customProfile=await createAccessProfileRoute(new Request(`http://localhost:3000/api/organizations/${f.org.slug}/access-profiles`,{
      method:"POST",headers:{"content-type":"application/json",cookie:f.ownerCookie},
      body:JSON.stringify({name:"Profissional comissão própria",description:"Só próprias comissões",permissions:["commissions:view_own"]}),
    }),{params:Promise.resolve({organizationSlug:f.org.slug})});
    expect(customProfile.status).toBe(201);
    const profileId=(await customProfile.json()).id;
    expect((await assignAccessProfileRoute(new Request(`${f.baseUrl}/memberships/${f.mProfAId}/profiles`,{
      method:"POST",headers:{"content-type":"application/json",cookie:f.ownerCookie},body:JSON.stringify({profileId}),
    }),{params:Promise.resolve({...f.unitParams,membershipId:f.mProfAId})})).status).toBe(201);
    const own=await query(`professionalProfileId=${f.profBId}&pageSize=25`,f.profACookie);
    expect(own.mode).toBe("own");
    expect(own.pagination.entries.total).toBe(566);
    expect(own.totals).toMatchObject({totalLegacyPendingCents:285000,totalSettledCents:0,totalTipsDueCents:35000});
    expect(own.byProfessional).toHaveLength(1);
    expect(own.entries.every((e:{professionalProfileId:string})=>e.professionalProfileId===f.profAId)).toBe(true);
    const actor = await requireAuthenticatedActor(new Headers({cookie:f.profACookie}));
    const ownParams={actor,...f.unitParams,now:new Date("2026-12-31T12:00:00Z")};
    const mobileReport = await getOwnCommissions(ownParams);
    expect(mobileReport).toMatchObject({startDate:"2026-12-16",endDate:"2026-12-31",due:9000,settled:0,legacy:60000,tipsDue:35000,total:110,page:1,pages:5});
    expect(mobileReport.items).toHaveLength(25);
    expect(mobileReport.items.every(item=>item.amount===900||item.amount===600)).toBe(true);
    expect(await getOwnCommissions({...ownParams,period:"previous"})).toMatchObject({legacy:225000,due:0,settled:0,total:450,pages:18});
    expect(await getOwnCommissions({...ownParams,page:100})).toMatchObject({page:5,total:110,due:9000});
    const day = await getOwnCommissions({...ownParams,period:"day",date:recentTime});
    expect(day).toMatchObject({period:"day",startDate:recentTime,endDate:recentTime,due:9000,legacy:60000,settled:0,tipsDue:35000,total:110,pages:5,warning:null});
    expect(day.items.every(item=>item.date===recentTime)).toBe(true);
    expect(await getOwnCommissions({...ownParams,period:"day",date:recentTime,page:5})).toMatchObject({page:5,total:110,due:9000,tipsDue:35000});
    expect(await getOwnCommissions({...ownParams,period:"day",date:legacyTime})).toMatchObject({period:"day",due:0,legacy:225000,tipsDue:0,total:450});
    expect(await getOwnCommissions({...ownParams,period:"day",date:"2026-12-29"})).toMatchObject({period:"day",total:0,due:0,settled:0,legacy:0,tipsDue:0,items:[]});
    const range=await getOwnCommissions({...ownParams,period:"custom",startDate:legacyTime,endDate:recentTime});
    expect(range).toMatchObject({period:"custom",startDate:legacyTime,endDate:recentTime,total:560,due:9000,legacy:285000,tipsDue:35000,settled:0});
    expect(range.items.every(item=>item.date>=legacyTime&&item.date<=recentTime)).toBe(true);
    for (const invalid of [
      {period:"day",date:"2026-02-30"}, {period:"day"},
      {period:"custom",startDate:recentTime,endDate:legacyTime},
      {period:"custom",startDate:legacyTime}, {startDate:legacyTime},
    ]) {
      expect(await getOwnCommissions({...ownParams,...invalid})).toMatchObject({period:"current",warning:expect.stringContaining("inválido"),total:110});
    }
    // Unidade ainda em 31/12 às 02:00 UTC de 01/01; não usar data UTC para os presets.
    expect(await getOwnCommissions({...ownParams,now:new Date("2027-01-01T02:00:00Z")})).toMatchObject({today:"2026-12-31",startDate:"2026-12-16",endDate:"2026-12-31"});

    // Somente fixture sintética: estado pós declaração, sem criar repasse.
    await db.update(commissionEntries).set({status:"settled",reason:DECLARED_SETTLED_REASON})
      .where(and(eq(commissionEntries.organizationId,f.org.id),eq(commissionEntries.locationId,f.loc1.id),
        eq(commissionEntries.professionalProfileId,f.profAId),eq(commissionEntries.occurredDate,legacyTime),eq(commissionEntries.status,"legacy_pending_reconciliation")));
    await db.update(commissionEntries).set({status:"due",dueCents:600,reason:DECLARED_DUE_REASON})
      .where(and(eq(commissionEntries.organizationId,f.org.id),eq(commissionEntries.locationId,f.loc1.id),
        eq(commissionEntries.professionalProfileId,f.profAId),eq(commissionEntries.occurredDate,recentTime),eq(commissionEntries.status,"legacy_pending_reconciliation")));
    const declared=await getOwnCommissions({...ownParams,period:"previous"});
    expect(declared).toMatchObject({declaredPaid:225000,settled:225000,legacy:0,due:0});
    expect(declared.items.every(item=>item.category==="declared_paid")).toBe(true);
    const held=await getOwnCommissions(ownParams);
    expect(held).toMatchObject({due:69000,heldDue:60000,legacy:0});
    expect(held.items.some(item=>item.category==="due_held")).toBe(true);
    // Restaura a fixture sintética inicial para os demais asserts de RBAC/paginação.
    for (const marker of [DECLARED_SETTLED_REASON, DECLARED_DUE_REASON]) {
      await db.update(commissionEntries).set({status:"legacy_pending_reconciliation",dueCents:0,reason:null})
        .where(and(eq(commissionEntries.organizationId,f.org.id),eq(commissionEntries.locationId,f.loc1.id),
          eq(commissionEntries.professionalProfileId,f.profAId),eq(commissionEntries.reason,marker)));
    }


    await expect(getOwnCommissions({...ownParams,organizationSlug:other.org.slug,locationSlug:other.loc1.slug})).rejects.toMatchObject({code:"FORBIDDEN"});
    const deniedActor=await requireAuthenticatedActor(new Headers({cookie:f.recepCookie}));
    await expect(getOwnCommissions({...ownParams,actor:deniedActor})).rejects.toMatchObject({code:"FORBIDDEN"});
    await expect(getOwnCommissions({...ownParams,actor:deniedActor,period:"day",date:recentTime})).rejects.toMatchObject({code:"FORBIDDEN"});
    await expect(getOwnCommissions({...ownParams,organizationSlug:other.org.slug,locationSlug:other.loc1.slug,period:"custom",startDate:legacyTime,endDate:recentTime})).rejects.toMatchObject({code:"FORBIDDEN"});


    // Inativar o profissional com dívida e legado apenas muda a apresentação:
    // histórico, totais gerais, repasse e acesso por ID permanecem preservados.
    expect(full.professionals.find((p: { id: string }) => p.id === f.profBId)).toMatchObject({ isActiveInUnit: false });
    await db.update(staffLocationLinks).set({status:"active"}).where(and(eq(staffLocationLinks.staffMemberId,profB.staffId),eq(staffLocationLinks.locationId,f.loc1.id)));
    await db.update(professionalProfiles).set({ status: "inactive" }).where(eq(professionalProfiles.id, f.profAId));
    expect(await getOwnCommissions(ownParams)).toMatchObject({professionalName:null,total:0,due:0,legacy:0});
    const withInactive = await query("pageSize=25");
    expect(withInactive.totals).toEqual(full.totals);
    expect(withInactive.pagination.entries.total).toBe(full.pagination.entries.total);
    expect(withInactive.professionals.find((p: { id: string }) => p.id === f.profAId)).toMatchObject({ isActiveInUnit: false });
    const hidden = commissionSummaryVisibility(withInactive, false);
    expect(hidden.visible.map(p => p.professionalProfileId)).toEqual([f.profBId]);
    expect(hidden.hidden).toHaveLength(1);
    expect(hidden.hiddenWithPayableBalance).toBe(1);
    expect(hidden.hiddenTotals).toMatchObject({ totalLegacyPendingCents: 285000, totalDuePendingCents: 9000, totalTipsDueCents: 35000, totalCommissionNetCents: 299000 });
    expect(hidden.totals).toMatchObject({ totalSettledCents: 308000, totalCommissionNetCents: 308000, totalDuePendingCents: 0 });
    const showAll = commissionSummaryVisibility(withInactive, true);
    expect(showAll.visible).toHaveLength(2);
    expect(showAll.totals).toEqual(full.totals);
    const selectedInactive = await query(`professionalProfileId=${f.profAId}&pageSize=25`);
    expect(commissionSummaryVisibility(selectedInactive, false).visible).toHaveLength(1);
    expect(selectedInactive.totals.totalDuePendingCents).toBe(9000);
    for(const cookie of [f.recepCookie,other.ownerCookie]){
      const res=await getReportRoute(new Request(`${f.baseUrl}/commissions/report?${period}`,{headers:{cookie}}),{params:Promise.resolve(f.unitParams)});
      expect(res.status).toBe(403);
    }
  });

});

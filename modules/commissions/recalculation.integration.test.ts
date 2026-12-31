import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { POST as recalcRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commissions/recalculation/route";
import type { RecalculationPreview } from "./recalculation-contract";
import { getTodayIsoInTimeZone } from "@/lib/time-slots";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as closeCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/checkout/route";
import { POST as addCommandItemRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/items/route";
import { POST as addCommandPaymentRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/payments/route";
import { POST as refundCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/refund/route";
import { POST as createCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/route";
import { POST as adjustEntryRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commissions/entries/[entryId]/adjust/route";
import { POST as createPayoutRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commissions/payouts/route";
import { GET as getReportRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commissions/report/route";
import {
  POST as createRuleRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commissions/rules/route";
import { PATCH as updateRuleRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commissions/rules/[ruleId]/route";
import { POST as createCustomerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/customers/route";
import { POST as createAccountRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/accounts/route";
import { POST as openCashSessionRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/cash-sessions/route";
import { POST as createPaymentRuleRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/payment-methods/[methodId]/rules/route";
import { POST as createPaymentMethodRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/payment-methods/route";
import { POST as createProductRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/products/route";
import { POST as upsertProfServiceRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/professional-links/route";
import {
  POST as createServiceRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/route";
import { POST as createTeamMemberRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/team/route";
import { closeDb, getDb } from "@/db";
import {
  account as accountTable,
  auditEvents, commissionEntries, commissionPayouts, commissionRules, commands, tipPayoutEntries,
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


describe("Recálculo controlado por prévia / API", () => {
  beforeAll(async () => { await resetAndMigrateTestDatabase(); });
  afterAll(async () => { await closeDb(); });
  beforeEach(async () => { await truncateOperationalTables(); });
  it("preserva legado, repasses, ajustes, previsão e estornos; confirma valor exato, audita, rejeita drift e retries", async () => {
    const f = await seedSalonFixture("recalc");
    const date = getTodayIsoInTimeZone("America/Cuiaba");
    const request = (url: string, body: unknown, cookie = f.ownerCookie, method = "POST") => new Request(url, {
      method, headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body),
    });
    const ctx = { params: Promise.resolve(f.unitParams) };
    const ruleResponse = await createRuleRoute(request(`${f.baseUrl}/commissions/rules`, {
      scopeType: "service_default", serviceId: f.svcCorteId, ruleKind: "percentage", rateBps: 4000,
      effectiveFrom: date,
    }), ctx);
    expect(ruleResponse.status).toBe(201);
    const { rule } = await ruleResponse.json();
    async function close(prefix: string, prof = f.profAId, service = f.svcCorteId, tip = false) {
      const opened = await createCommandRoute(request(`${f.baseUrl}/commands`, { customerProfileId: f.customerId }, f.recepCookie), ctx);
      expect(opened.status).toBe(201);
      let { command } = await opened.json();
      const cmdCtx = { params: Promise.resolve({ ...f.unitParams, commandId: command.id }) };
      const added = await addCommandItemRoute(request(`${f.baseUrl}/commands/${command.id}/items`, {
        expectedVersion: command.version, itemType: "service", serviceId: service,
        professionalProfileId: prof, quantity: 1, unitPriceCents: 10000,
        discountCents: 1000, discountReason: "Desconto de teste", servicePerformed: true,
      }, f.recepCookie), cmdCtx);
      expect(added.status).toBe(201);
      ({ command } = await added.json());
      if (tip) {
        const addTip = await addCommandItemRoute(request(`${f.baseUrl}/commands/${command.id}/items`, {
          expectedVersion: command.version, itemType: "tip", professionalProfileId: prof,
          description: "Gorjeta teste", unitPriceCents: 1500,
        }, f.recepCookie), cmdCtx);
        expect(addTip.status).toBe(201);
        ({ command } = await addTip.json());
      }
      const pay = await addCommandPaymentRoute(request(`${f.baseUrl}/commands/${command.id}/payments`, {
        expectedCommandVersion: command.version, paymentMethodId: f.pixId, appliedAmountCents: tip ? 10500 : 9000,
      }, f.recepCookie), cmdCtx);
      expect(pay.status).toBe(201);
      const { commandVersion } = await pay.json();
      const checkout = await closeCommandRoute(request(`${f.baseUrl}/commands/${command.id}/checkout`, {
        expectedCommandVersion: commandVersion, checkoutIdempotencyKey: `chk-recalc-${prefix}`,
      }, f.recepCookie), cmdCtx);
      expect(checkout.status).toBe(200);
      const [entry] = await getDb().select().from(commissionEntries).where(eq(commissionEntries.commandId, command.id));
      expect(entry).toBeDefined();
      return { command, entry, cmdCtx, checkout: await checkout.json() };
    }
    const eligible = await close("eligible", f.profAId, f.svcCorteId, true);
    const settled = await close("settled");
    const adjusted = await close("adjusted");
    const legacy = await close("legacy");
    const forecast = await close("forecast");
    const reversed = await close("reversed");
    const otherProf = await close("other", f.profBId);
    const db = getDb();
    const payout = await createPayoutRoute(request(`${f.baseUrl}/commissions/payouts`, {
      professionalProfileId: f.profAId, entryIds: [settled.entry.id], tipIds: [],
    }), ctx);
    expect(payout.status).toBe(201);
    const adj = await adjustEntryRoute(request(`${f.baseUrl}/commissions/entries/${adjusted.entry.id}/adjust`, {
      deltaCents: 100, reason: "Ajuste anterior fictício",
    }), { params: Promise.resolve({ ...f.unitParams, entryId: adjusted.entry.id }) });
    expect(adj.status).toBe(201);
    await db.update(commissionEntries).set({
      isLegacyImport: true, status: "legacy_pending_reconciliation", dueCents: 0, forecastCents: 0,
    }).where(eq(commissionEntries.id, legacy.entry.id));
    await db.update(commissionEntries).set({
      status: "forecast", dueCents: 0, forecastCents: forecast.entry.commissionCents,
      recognitionPolicySnapshot: "on_settlement",
    }).where(eq(commissionEntries.id, forecast.entry.id));
    await db.update(commissionEntries).set({
      status: "reversed", dueCents: 0, forecastCents: 0,
    }).where(eq(commissionEntries.id, reversed.entry.id));
    const filters = { startDate: date, endDate: date, ruleDate: date, professionalProfileId: f.profAId, serviceId: f.svcCorteId };
    const preview = async (cookie = f.ownerCookie, input = filters) => recalcRoute(request(`${f.baseUrl}/commissions/recalculation`, {
      operation: "preview", filters: input,
    }, cookie), ctx);
    const apply = async (token: string, confirmation = "RECALCULAR") => recalcRoute(request(`${f.baseUrl}/commissions/recalculation`, {
      operation: "apply", filters, previewToken: token, reason: "Correção de taxa aprovada", confirmation,
    }), ctx);
    expect((await preview(f.recepCookie)).status).toBe(403);
    expect((await preview(f.profACookie)).status).toBe(403);
    const unknown = await preview(f.ownerCookie, { ...filters, serviceId: crypto.randomUUID() });
    expect(unknown.status).toBe(200);
    expect(await unknown.json()).toMatchObject({ rows: [], changedCount: 0 });
    const outside = await recalcRoute(request(`${f.baseUrl}/commissions/recalculation`, { operation: "preview", filters }), {
      params: Promise.resolve({ ...f.unitParams, organizationSlug: "not-this-org" }),
    });
    expect([403, 404]).toContain(outside.status);
    const old = await preview();
    expect(old.status).toBe(200);
    const before = await old.json() as RecalculationPreview;
    expect(before.changedCount).toBe(0);
    expect(before.heldCount).toBe(5);
    const alter = await updateRuleRoute(request(`${f.baseUrl}/commissions/rules/${rule.id}`, {
      rateBps: 6000, expectedVersion: rule.version,
    }, f.ownerCookie, "PATCH"), { params: Promise.resolve({ ...f.unitParams, ruleId: rule.id }) });
    expect(alter.status).toBe(200);
    expect((await apply(before.previewToken)).status).toBe(409);
    const readOnly = await preview();
    expect(readOnly.status).toBe(200);
    const p = await readOnly.json() as RecalculationPreview;
    expect(p.changedCount).toBe(1);
    expect(p.heldCount).toBe(5);
    expect(p.differenceCents).toBe(1800);
    expect(p.currentCents).toBe(3600);
    expect(p.proposedCents).toBe(5400);
    expect((await apply(p.previewToken, "sim")).status).toBe(400);
    const originalRows = await db.select().from(commissionEntries);
    const tipRows = await db.select().from(tipPayoutEntries);
    const payouts = await db.select().from(commissionPayouts);
    const [run1, run2] = await Promise.all([apply(p.previewToken), apply(p.previewToken)]);
    expect([run1.status, run2.status].filter(s => s === 200).length).toBeGreaterThanOrEqual(1);
    expect([run1.status, run2.status].every(s => s === 200 || s === 409)).toBe(true);
    const retry = await apply(p.previewToken);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ alreadyApplied: true, appliedCount: 1, differenceCents: 1800 });
    const currentRows = await db.select().from(commissionEntries);
    expect(currentRows.length).toBe(originalRows.length);
    const current = currentRows.find(c => c.id === eligible.entry.id)!;
    expect(current).toMatchObject({ commissionCents: 5400, dueCents: 5400, rateBpsSnapshot: 6000, status: "due" });
    expect(currentRows.filter(c => c.id !== current.id).sort((a,b) => a.id.localeCompare(b.id))).toEqual(originalRows.filter(c => c.id !== current.id).sort((a,b) => a.id.localeCompare(b.id)));
    expect(currentRows.find(c => c.id === otherProf.entry.id)?.commissionCents).toBe(3600);
    expect(await db.select().from(tipPayoutEntries)).toEqual(tipRows);
    expect(await db.select().from(commissionPayouts)).toEqual(payouts);
    const audits = await db.select().from(auditEvents).where(and(
      eq(auditEvents.action, "commission_entry.recalculated"), eq(auditEvents.targetId, current.id),
    ));
    expect(audits).toHaveLength(1);
    expect(JSON.parse(String(audits[0]!.metadata.before))).toMatchObject({ commissionCents: 3600, rateBpsSnapshot: 4000 });
    expect(JSON.parse(String(audits[0]!.metadata.after))).toMatchObject({ commissionCents: 5400, rateBpsSnapshot: 6000 });
    const otherFilters = { ...filters, professionalProfileId: f.profBId };
    const otherPreview = await (await preview(f.ownerCookie, otherFilters)).json() as RecalculationPreview;
    expect(otherPreview.changedCount).toBe(1);
    const otherPayout = await createPayoutRoute(request(`${f.baseUrl}/commissions/payouts`, {
      professionalProfileId: f.profBId, entryIds: [otherProf.entry.id], tipIds: [],
    }), ctx);
    expect(otherPayout.status).toBe(201);
    const stalePayout = await recalcRoute(request(`${f.baseUrl}/commissions/recalculation`, {
      operation: "apply", filters: otherFilters, previewToken: otherPreview.previewToken,
      reason: "Teste de concorrência", confirmation: "RECALCULAR",
    }), ctx);
    expect(stalePayout.status).toBe(409);
    const [otherEntry] = await db.select().from(commissionEntries).where(eq(commissionEntries.id, otherProf.entry.id));
    expect(otherEntry).toMatchObject({ status: "settled", commissionCents: 3600 });
    // Recalculation is reversible through the normal refund lifecycle, not a new payable delta.
    const [closed] = await db.select().from(commands).where(eq(commands.id, eligible.command.id));
    const refund = await refundCommandRoute(request(`${f.baseUrl}/commands/${eligible.command.id}/refund`, {
      expectedCommandVersion: closed!.version, reason: "Estorno de teste",
    }), eligible.cmdCtx);
    expect(refund.status).toBe(200);
    const reversedRows = await db.select().from(commissionEntries).where(eq(commissionEntries.commandId, closed!.id));
    expect(reversedRows.find(r => r.entryKind === "original")).toMatchObject({ status: "reversed", dueCents: 0 });
    expect(reversedRows.find(r => r.entryKind === "reversal")?.commissionCents).toBe(-5400);
    const report = await getReportRoute(new Request(`${f.baseUrl}/commissions/report`, { headers: { cookie: f.ownerCookie } }), ctx);
    expect(report.status).toBe(200);
    expect((await db.select().from(commissionRules)).length).toBe(1);
  }, 120_000);
});

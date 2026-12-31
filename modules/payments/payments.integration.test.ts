import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as addItemRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/items/route";
import { DELETE as removeItemRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/items/[itemId]/route";
import { POST as cancelPaymentRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/payments/[paymentId]/route";
import {
  GET as getPaymentsRoute,
  POST as recordPaymentRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/payments/route";
import { POST as openCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/route";
import { POST as createCustomerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/customers/route";
import { PATCH as updateMethodRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/payment-methods/[methodId]/route";
import { POST as createRuleRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/payment-methods/[methodId]/rules/route";
import {
  GET as listMethodsRoute,
  POST as createMethodRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/payment-methods/route";
import { POST as createProductRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/products/route";
import { closeDb, getDb } from "@/db";
import {
  account as accountTable,
  locations,
  memberships,
  organizations,
  roleAssignments,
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

describe("Plano 04B — Configuração de Meios, Regras de Taxa, Pagamento Dividido, Troco, Parcelas e Isolamento", () => {
  let orgA: { id: string; slug: string };
  let orgB: { id: string; slug: string };
  let locA1: { id: string; slug: string };
  let locA2: { id: string; slug: string };
  let locB1: { id: string; slug: string };

  let ownerCookie: string;
  let gestorCookie: string;
  let recepCookie: string;
  let ownerBCookie: string;

  let customerId: string;
  let prod190Id: string;
  let prod85Id: string;

  let cashMethodId: string;
  let pixMethodId: string;
  let creditMethodId: string;
  let aPrazoMethodId: string;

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
      .values({ name: "Salão Pag A", slug: "salao-pag-a", status: "active" })
      .returning();
    const [b] = await db
      .insert(organizations)
      .values({ name: "Salão Pag B", slug: "salao-pag-b", status: "active" })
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
      roleCode: "proprietario" | "gestor" | "recepcionista",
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
    };

    const owner = await makeUser("Dona Clara", "owner@pag-a.test");
    ownerCookie = owner.cookie;
    await grant(owner.id, orgA.id, null, "proprietario");
    await grant(owner.id, orgA.id, locA1.id, "proprietario");
    await grant(owner.id, orgA.id, locA2.id, "proprietario");

    const gestor = await makeUser("Rafael Gestor", "gestor@pag-a.test");
    gestorCookie = gestor.cookie;
    await grant(gestor.id, orgA.id, locA1.id, "gestor");

    const recep = await makeUser("Bia Recepção", "recep@pag-a.test");
    recepCookie = recep.cookie;
    await grant(recep.id, orgA.id, locA1.id, "recepcionista");

    const ownerB = await makeUser("Dono B", "owner@pag-b.test");
    ownerBCookie = ownerB.cookie;
    await grant(ownerB.id, orgB.id, null, "proprietario");
    await grant(ownerB.id, orgB.id, locB1.id, "proprietario");

    const locParams = {
      params: Promise.resolve({
        organizationSlug: orgA.slug,
        locationSlug: locA1.slug,
      }),
    };

    // Cliente e produtos de teste (R$ 190 e R$ 85)
    const cRes = await createCustomerRoute(
      jsonReq("http://localhost/api/c", "POST", recepCookie, {
        fullName: "Juliana Teste",
        phone: "(65) 99000-0501",
      }),
      locParams,
    );
    customerId = (await cRes.json()).customer.id;

    prod190Id = (
      await (
        await createProductRoute(
          jsonReq("http://localhost/api/p", "POST", ownerCookie, {
            name: "Kit Tratamento 190",
            priceCents: 19000,
          }),
          locParams,
        )
      ).json()
    ).product.id;

    prod85Id = (
      await (
        await createProductRoute(
          jsonReq("http://localhost/api/p", "POST", ownerCookie, {
            name: "Kit Escova 85",
            priceCents: 8500,
          }),
          locParams,
        )
      ).json()
    ).product.id;

    // Meios de pagamento da unidade A1
    cashMethodId = (
      await (
        await createMethodRoute(
          jsonReq("http://localhost/api/pm", "POST", ownerCookie, {
            name: "Dinheiro",
            methodType: "cash",
            destinationLabel: "Caixa físico da recepção",
            requiresOpenCashSession: true,
            defaultFeeBps: 0,
            defaultSettlementDays: 0,
          }),
          locParams,
        )
      ).json()
    ).method.id;

    pixMethodId = (
      await (
        await createMethodRoute(
          jsonReq("http://localhost/api/pm", "POST", ownerCookie, {
            name: "PIX",
            methodType: "pix",
            destinationLabel: "Conta bancária PIX",
            defaultFeeBps: 0,
            defaultSettlementDays: 0,
          }),
          locParams,
        )
      ).json()
    ).method.id;

    creditMethodId = (
      await (
        await createMethodRoute(
          jsonReq("http://localhost/api/pm", "POST", ownerCookie, {
            name: "Cartão de Crédito",
            methodType: "credit_card",
            destinationLabel: "Carteira adquirente",
            allowedBrands: ["Visa", "Mastercard", "Elo"],
            maxInstallments: 6,
            defaultFeeBps: 319,
            defaultSettlementDays: 30,
          }),
          locParams,
        )
      ).json()
    ).method.id;

    // Regra 2x-3x = 4,49% (449 bps), D+30
    const ruleRes = await createRuleRoute(
      jsonReq("http://localhost/api/pm/rules", "POST", ownerCookie, {
        cardBrand: null,
        minInstallments: 2,
        maxInstallments: 3,
        feeBps: 449,
        settlementDays: 30,
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          methodId: creditMethodId,
        }),
      },
    );
    expect(ruleRes.status).toBe(201);

    aPrazoMethodId = (
      await (
        await createMethodRoute(
          jsonReq("http://localhost/api/pm", "POST", ownerCookie, {
            name: "Pagamento a Prazo",
            methodType: "credit_receivable",
            destinationLabel: "Contas a receber",
            maxInstallments: 3,
            defaultFeeBps: 0,
            defaultSettlementDays: 30,
          }),
          locParams,
        )
      ).json()
    ).method.id;
  });

  afterAll(async () => {
    await closeDb();
  });

  it("gate 04B: comanda R$ 190 dividida em R$ 90 PIX + R$ 100 cartão (2x), parcelas determinísticas e snapshot imutável após alteração de taxa", async () => {
    const locParams = {
      params: Promise.resolve({
        organizationSlug: orgA.slug,
        locationSlug: locA1.slug,
      }),
    };

    const opened = await (
      await openCommandRoute(
        jsonReq("http://localhost/api/cmd", "POST", recepCookie, {
          customerProfileId: customerId,
        }),
        locParams,
      )
    ).json();
    let cmd = opened.command;
    const cmdParams = {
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
            itemType: "product",
            productId: prod190Id,
          }),
          cmdParams,
        )
      ).json()
    ).command;
    expect(cmd.netTotalCents).toBe(19000);

    // 1) R$ 90,00 PIX (com idempotencyKey + teste de duplicidade)
    const pixRes = await recordPaymentRoute(
      jsonReq("http://localhost/api/pay", "POST", recepCookie, {
        expectedCommandVersion: cmd.version,
        paymentMethodId: pixMethodId,
        appliedAmountCents: 9000,
        idempotencyKey: "pix-90-key",
      }),
      cmdParams,
    );
    expect(pixRes.status).toBe(201);
    const pixBody = await pixRes.json();
    expect(pixBody.summary.totalAppliedCents).toBe(9000);
    expect(pixBody.summary.remainingCents).toBe(10000);
    expect(pixBody.summary.isFullyAllocated).toBe(false);

    // Duplicidade idempotente retorna 200 sem duplicar valor
    const pixDupRes = await recordPaymentRoute(
      jsonReq("http://localhost/api/pay", "POST", recepCookie, {
        expectedCommandVersion: cmd.version,
        paymentMethodId: pixMethodId,
        appliedAmountCents: 9000,
        idempotencyKey: "pix-90-key",
      }),
      cmdParams,
    );
    expect(pixDupRes.status).toBe(200);
    expect((await pixDupRes.json()).summary.totalAppliedCents).toBe(9000);

    let cmdVersion = pixBody.commandVersion as number;

    // 2) R$ 100,00 Cartão de Crédito Visa em 2x (regra 4,49% -> taxa R$ 4,49, líquido R$ 95,51)
    const cardRes = await recordPaymentRoute(
      jsonReq("http://localhost/api/pay", "POST", recepCookie, {
        expectedCommandVersion: cmdVersion,
        paymentMethodId: creditMethodId,
        appliedAmountCents: 10000,
        cardBrand: "Visa",
        installmentsCount: 2,
        externalReference: "NSU-8821",
      }),
      cmdParams,
    );
    expect(cardRes.status).toBe(201);
    const cardBody = await cardRes.json();
    cmdVersion = cardBody.commandVersion;
    expect(cardBody.summary.totalAppliedCents).toBe(19000);
    expect(cardBody.summary.remainingCents).toBe(0);
    expect(cardBody.summary.isFullyAllocated).toBe(true);
    expect(cardBody.summary.totalFeeCents).toBe(449);
    expect(cardBody.summary.totalNetExpectedCents).toBe(18551);

    const cardPay = cardBody.summary.payments.find(
      (p: { methodTypeSnapshot: string }) => p.methodTypeSnapshot === "credit_card",
    );
    expect(cardPay.feeBpsSnapshot).toBe(449);
    expect(cardPay.feeAmountCents).toBe(449);
    expect(cardPay.netAmountCents).toBe(9551);
    expect(cardPay.installments).toHaveLength(2);
    // Parcela 1: 5000 bruto, 224 taxa, 4776 líquido; Parcela 2 (absorve 1 centavo de taxa): 5000 bruto, 225 taxa, 4775 líquido
    expect(cardPay.installments[0].grossCents).toBe(5000);
    expect(cardPay.installments[0].feeCents).toBe(224);
    expect(cardPay.installments[0].netCents).toBe(4776);
    expect(cardPay.installments[1].grossCents).toBe(5000);
    expect(cardPay.installments[1].feeCents).toBe(225);
    expect(cardPay.installments[1].netCents).toBe(4775);

    // 3) Alterar taxa ou inativar o cartão NÃO altera o pagamento já lançado (snapshot imutável!)
    const updMethodRes = await updateMethodRoute(
      jsonReq("http://localhost/api/pm/id", "PATCH", ownerCookie, {
        expectedVersion: 1,
        name: "Cartão de Crédito",
        methodType: "credit_card",
        destinationLabel: "Carteira adquirente",
        allowedBrands: ["Visa", "Mastercard", "Elo"],
        maxInstallments: 6,
        defaultFeeBps: 999,
        defaultSettlementDays: 45,
        status: "inactive",
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          methodId: creditMethodId,
        }),
      },
    );
    expect(updMethodRes.status).toBe(200);

    const reloaded = await (
      await getPaymentsRoute(
        jsonReq("http://localhost/api/pay", "GET", recepCookie),
        cmdParams,
      )
    ).json();
    const reloadedCard = reloaded.summary.payments.find(
      (p: { id: string }) => p.id === cardPay.id,
    );
    expect(reloadedCard.feeBpsSnapshot).toBe(449);
    expect(reloadedCard.feeAmountCents).toBe(449);
    expect(reloadedCard.netAmountCents).toBe(9551);

    // 4) Bloqueia remover item da comanda quando os pagamentos já lançados superariam o novo total
    const remBlocked = await removeItemRoute(
      jsonReq("http://localhost/api/items/id", "DELETE", recepCookie, {
        expectedVersion: cmdVersion,
        reason: "Tentativa de zerar comanda já paga",
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          commandId: cmd.id,
          itemId: cmd.items[0].id,
        }),
      },
    );
    expect(remBlocked.status).toBe(400);
  });

  it("valida dinheiro com troco, rejeita troco em cartão, parcelamento fora do limite, taxa inválida, PAN, parcial/a prazo, estorno e troca de método", async () => {
    const locParams = {
      params: Promise.resolve({
        organizationSlug: orgA.slug,
        locationSlug: locA1.slug,
      }),
    };

    // Rejeita regra de taxa sem dados válidos
    const badRuleRes = await createRuleRoute(
      jsonReq("http://localhost/api/pm/rules", "POST", ownerCookie, {
        minInstallments: 1,
        maxInstallments: 2,
        feeBps: "",
        settlementDays: 30,
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          methodId: creditMethodId,
        }),
      },
    );
    expect(badRuleRes.status).toBe(400);

    // Abre comanda de R$ 85,00
    let cmd = (
      await (
        await openCommandRoute(
          jsonReq("http://localhost/api/cmd", "POST", recepCookie, {
            customerProfileId: customerId,
          }),
          locParams,
        )
      ).json()
    ).command;
    const cmdParams = {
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
            itemType: "product",
            productId: prod85Id,
          }),
          cmdParams,
        )
      ).json()
    ).command;

    // 1) Rejeita troco em cartão (tendered > applied)
    const cardChangeErr = await recordPaymentRoute(
      jsonReq("http://localhost/api/pay", "POST", recepCookie, {
        expectedCommandVersion: cmd.version,
        paymentMethodId: creditMethodId,
        appliedAmountCents: 5000,
        tenderedAmountCents: 6000,
        cardBrand: "Visa",
        installmentsCount: 1,
      }),
      cmdParams,
    );
    expect(cardChangeErr.status).toBe(400);

    // 2) Rejeita parcelamento fora do limite (> 6x)
    const overInstErr = await recordPaymentRoute(
      jsonReq("http://localhost/api/pay", "POST", recepCookie, {
        expectedCommandVersion: cmd.version,
        paymentMethodId: creditMethodId,
        appliedAmountCents: 5000,
        cardBrand: "Visa",
        installmentsCount: 7,
      }),
      cmdParams,
    );
    expect(overInstErr.status).toBe(400);

    // 3) Rejeita número de cartão (PAN) em referência externa
    const panErr = await recordPaymentRoute(
      jsonReq("http://localhost/api/pay", "POST", recepCookie, {
        expectedCommandVersion: cmd.version,
        paymentMethodId: creditMethodId,
        appliedAmountCents: 5000,
        cardBrand: "Visa",
        installmentsCount: 1,
        externalReference: "4111 1111 1111 1111",
      }),
      cmdParams,
    );
    expect(panErr.status).toBe(400);

    // 4) Rejeita pagamento a prazo por recepcionista sem permissão `payments:credit_sale` (403)
    const recepCreditDenied = await recordPaymentRoute(
      jsonReq("http://localhost/api/pay", "POST", recepCookie, {
        expectedCommandVersion: cmd.version,
        paymentMethodId: aPrazoMethodId,
        appliedAmountCents: 3500,
        dueDate: "2027-01-30",
      }),
      cmdParams,
    );
    expect(recepCreditDenied.status).toBe(403);

    // 5) Dinheiro parcial R$ 50,00 com recebido R$ 100,00 -> troco R$ 50,00!
    const cashPartRes = await recordPaymentRoute(
      jsonReq("http://localhost/api/pay", "POST", recepCookie, {
        expectedCommandVersion: cmd.version,
        paymentMethodId: cashMethodId,
        appliedAmountCents: 5000,
        tenderedAmountCents: 10000,
      }),
      cmdParams,
    );
    expect(cashPartRes.status).toBe(201);
    const cashBody = await cashPartRes.json();
    expect(cashBody.summary.totalChangeCents).toBe(5000);
    expect(cashBody.summary.remainingCents).toBe(3500);
    let ver = cashBody.commandVersion as number;

    // 6) Gestor autoriza saldo restante (R$ 35,00) a prazo com vencimento
    const creditSaleRes = await recordPaymentRoute(
      jsonReq("http://localhost/api/pay", "POST", gestorCookie, {
        expectedCommandVersion: ver,
        paymentMethodId: aPrazoMethodId,
        appliedAmountCents: 3500,
        dueDate: "2027-01-30",
      }),
      cmdParams,
    );
    expect(creditSaleRes.status).toBe(201);
    const creditBody = await creditSaleRes.json();
    expect(creditBody.summary.hasCreditReceivable).toBe(true);
    expect(creditBody.summary.remainingCents).toBe(0);
    ver = creditBody.commandVersion as number;

    const aPrazoPaymentId = creditBody.summary.payments.find(
      (p: { isCreditReceivable: boolean }) => p.isCreditReceivable,
    ).id as string;

    // 7) Estorno autorizado pelo gestor (preserva histórico) + troca de método para PIX
    const revDeniedRecep = await cancelPaymentRoute(
      jsonReq("http://localhost/api/pay/rev", "POST", recepCookie, {
        expectedCommandVersion: ver,
        mode: "reverse",
        reason: "Tentativa sem permissão reverse",
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          commandId: cmd.id,
          paymentId: aPrazoPaymentId,
        }),
      },
    );
    expect(revDeniedRecep.status).toBe(403);

    const revOk = await cancelPaymentRoute(
      jsonReq("http://localhost/api/pay/rev", "POST", gestorCookie, {
        expectedCommandVersion: ver,
        mode: "reverse",
        reason: "Cliente decidiu quitar no PIX agora",
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          commandId: cmd.id,
          paymentId: aPrazoPaymentId,
        }),
      },
    );
    expect(revOk.status).toBe(200);
    const revBody = await revOk.json();
    expect(revBody.summary.remainingCents).toBe(3500);
    ver = revBody.commandVersion as number;

    const swapPixRes = await recordPaymentRoute(
      jsonReq("http://localhost/api/pay", "POST", recepCookie, {
        expectedCommandVersion: ver,
        paymentMethodId: pixMethodId,
        appliedAmountCents: 3500,
      }),
      cmdParams,
    );
    expect(swapPixRes.status).toBe(201);
    const swapBody = await swapPixRes.json();
    expect(swapBody.summary.remainingCents).toBe(0);
    expect(swapBody.summary.hasCreditReceivable).toBe(false);
    // Histórico preservou o estornado + 2 ativos
    expect(swapBody.summary.payments).toHaveLength(3);
  });

  it("impõe separação gerencial vs recepção e isolamento entre tenants e unidades", async () => {
    const locA1Params = {
      params: Promise.resolve({
        organizationSlug: orgA.slug,
        locationSlug: locA1.slug,
      }),
    };

    // Recepção NÃO pode criar nem editar meios de pagamento/taxas
    const recepCreateMethod = await createMethodRoute(
      jsonReq("http://localhost/api/pm", "POST", recepCookie, {
        name: "PIX Pirata",
        methodType: "pix",
        destinationLabel: "Outro",
      }),
      locA1Params,
    );
    expect(recepCreateMethod.status).toBe(403);

    const recepEditMethod = await updateMethodRoute(
      jsonReq("http://localhost/api/pm/id", "PATCH", recepCookie, {
        expectedVersion: 1,
        name: "PIX",
        methodType: "pix",
        destinationLabel: "Outro",
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          methodId: pixMethodId,
        }),
      },
    );
    expect(recepEditMethod.status).toBe(403);

    // Tenant B não acessa meios do Tenant A
    const crossTenantList = await listMethodsRoute(
      jsonReq("http://localhost/api/pm", "GET", ownerBCookie),
      locA1Params,
    );
    expect(crossTenantList.status).toBe(403);

    // Unidade A2 não enxerga nem usa meios da Unidade A1
    const locA2List = await listMethodsRoute(
      jsonReq("http://localhost/api/pm", "GET", ownerCookie),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA2.slug,
        }),
      },
    );
    expect(locA2List.status).toBe(200);
    expect((await locA2List.json()).methods).toHaveLength(0);
  });
});

import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as checkoutCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/checkout/route";
import { POST as addItemRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/items/route";
import { POST as recordPaymentRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/payments/route";
import { POST as refundCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/refund/route";
import { POST as openCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/route";
import { POST as createCustomerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/customers/route";
import { POST as createAccountRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/accounts/route";
import { POST as closeCashSessionRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/cash-sessions/[sessionId]/close/route";
import { POST as cashMovementRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/cash-sessions/[sessionId]/movements/route";
import { POST as openCashSessionRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/cash-sessions/route";
import { GET as financeDashboardRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/dashboard/route";
import { POST as settlePayableRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/payables/[payableId]/settle/route";
import { POST as createPayableRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/payables/route";
import { POST as settleReceivableRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/receivables/[receivableId]/settle/route";
import { POST as transferRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/transfers/route";
import { POST as createRuleRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/payment-methods/[methodId]/rules/route";
import { PATCH as updateMethodRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/payment-methods/[methodId]/route";
import { POST as createMethodRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/payment-methods/route";
import { POST as createProductRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/products/route";
import { closeDb, getDb } from "@/db";
import {
  account as accountTable,
  commandPayments,
  financialAccounts,
  ledgerEntries,
  locations,
  memberships,
  organizations,
  paymentMethods,
  roleAssignments,
  user as userTable,
} from "@/db/schema";
import { listPaymentDestinationAccounts } from "@/modules/payments/service";
import { getServerSession } from "@/modules/auth/session";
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

describe("Plano 04C — Caixa, Contas, Fechamento Atômico, Concorrência, Estornos e Sem Duplicar Receita", () => {
  let orgA: { id: string; slug: string };
  let orgB: { id: string; slug: string };
  let locA1: { id: string; slug: string };
  let locB1: { id: string; slug: string };

  let ownerCookie: string;
  let gestorCookie: string;
  let recepCookie: string;
  let ownerBCookie: string;

  let customerId: string;
  let prod190Id: string;
  let prod30Id: string;

  let cashAccId: string;
  let bankAccId: string;
  let acqAccId: string;

  let cashMethodId: string;
  let pixMethodId: string;
  let creditMethodId: string;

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
      .values({ name: "Salão Fin A", slug: "salao-fin-a", status: "active" })
      .returning();
    const [b] = await db
      .insert(organizations)
      .values({ name: "Salão Fin B", slug: "salao-fin-b", status: "active" })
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

    const owner = await makeUser("Dona Clara", "owner@fin-a.test");
    ownerCookie = owner.cookie;
    await grant(owner.id, orgA.id, null, "proprietario");
    await grant(owner.id, orgA.id, locA1.id, "proprietario");

    const gestor = await makeUser("Rafael Gestor", "gestor@fin-a.test");
    gestorCookie = gestor.cookie;
    await grant(gestor.id, orgA.id, locA1.id, "gestor");

    const recep = await makeUser("Bia Recepção", "recep@fin-a.test");
    recepCookie = recep.cookie;
    await grant(recep.id, orgA.id, locA1.id, "recepcionista");

    const ownerB = await makeUser("Dono B", "owner@fin-b.test");
    ownerBCookie = ownerB.cookie;
    await grant(ownerB.id, orgB.id, null, "proprietario");
    await grant(ownerB.id, orgB.id, locB1.id, "proprietario");

    const locParams = {
      params: Promise.resolve({
        organizationSlug: orgA.slug,
        locationSlug: locA1.slug,
      }),
    };

    // Contas financeiras da Matriz
    cashAccId = (
      await (
        await createAccountRoute(
          jsonReq("http://localhost/api/acc", "POST", ownerCookie, {
            name: "Caixa físico",
            accountType: "cash_register",
            isDefaultCash: true,
            openingBalanceCents: 0,
          }),
          locParams,
        )
      ).json()
    ).account.id;

    bankAccId = (
      await (
        await createAccountRoute(
          jsonReq("http://localhost/api/acc", "POST", ownerCookie, {
            name: "Conta PIX Banco",
            accountType: "bank_account",
            openingBalanceCents: 100000, // R$ 1.000,00 saldo inicial
          }),
          locParams,
        )
      ).json()
    ).account.id;

    acqAccId = (
      await (
        await createAccountRoute(
          jsonReq("http://localhost/api/acc", "POST", ownerCookie, {
            name: "Carteira Adquirente",
            accountType: "acquirer_wallet",
            openingBalanceCents: 0,
          }),
          locParams,
        )
      ).json()
    ).account.id;

    // Cliente e produtos
    customerId = (
      await (
        await createCustomerRoute(
          jsonReq("http://localhost/api/c", "POST", recepCookie, {
            fullName: "Amanda Financeiro",
            phone: "(65) 99000-0601",
          }),
          locParams,
        )
      ).json()
    ).customer.id;

    prod190Id = (
      await (
        await createProductRoute(
          jsonReq("http://localhost/api/p", "POST", ownerCookie, {
            name: "Kit 190",
            priceCents: 19000,
            initialStockQty: 50,
            referenceCostCents: 9000,
          }),
          locParams,
        )
      ).json()
    ).product.id;

    prod30Id = (
      await (
        await createProductRoute(
          jsonReq("http://localhost/api/p", "POST", ownerCookie, {
            name: "Kit 30",
            priceCents: 3000,
            initialStockQty: 50,
            referenceCostCents: 1200,
          }),
          locParams,
        )
      ).json()
    ).product.id;

    // Meios de pagamento vinculados às contas
    cashMethodId = (
      await (
        await createMethodRoute(
          jsonReq("http://localhost/api/pm", "POST", ownerCookie, {
            name: "Dinheiro",
            methodType: "cash",
            destinationLabel: "Caixa físico",
            requiresOpenCashSession: true,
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
            destinationLabel: "Conta PIX Banco",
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
            destinationLabel: "Carteira Adquirente",
            allowedBrands: ["Visa", "Mastercard"],
            maxInstallments: 6,
            defaultFeeBps: 300,
            defaultSettlementDays: 30,
          }),
          locParams,
        )
      ).json()
    ).method.id;

    await createRuleRoute(
      jsonReq("http://localhost/api/pm/r", "POST", ownerCookie, {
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

    await db
      .update(paymentMethods)
      .set({ destinationAccountId: cashAccId })
      .where(eq(paymentMethods.id, cashMethodId));
    await db
      .update(paymentMethods)
      .set({ destinationAccountId: bankAccId })
      .where(eq(paymentMethods.id, pixMethodId));
    await db
      .update(paymentMethods)
      .set({ destinationAccountId: acqAccId })
      .where(eq(paymentMethods.id, creditMethodId));
  });

  afterAll(async () => {
    await closeDb();
  });

  it("destino explícito por PIX com duas contas, bloqueio da ambiguidade e histórico imutável", async () => {
    const db = getDb();
    const locParams = { params: Promise.resolve({ organizationSlug: orgA.slug, locationSlug: locA1.slug }) };
    const second = await createAccountRoute(jsonReq("http://localhost/api/acc", "POST", ownerCookie, {
      name: "Banco Inter Fixture", accountType: "bank_account", openingBalanceCents: 0,
    }), locParams);
    expect(second.status).toBe(201);
    const secondId = (await second.json()).account.id as string;
    const created = await createMethodRoute(jsonReq("http://localhost/api/pm", "POST", ownerCookie, {
      name: "PIX INTER", methodType: "pix", destinationAccountId: secondId, destinationLabel: "rótulo ignorado",
    }), locParams);
    expect(created.status).toBe(201);
    const method = (await created.json()).method;
    expect(method).toMatchObject({ destinationAccountId: secondId, destinationLabel: "Banco Inter Fixture" });

    const stage = async (paymentMethodId: string) => {
      const open = await openCommandRoute(jsonReq("http://localhost/api/cmd", "POST", recepCookie, {
        customerProfileId: customerId,
      }), locParams);
      expect(open.status).toBe(201);
      let cmd = (await open.json()).command;
      const cmdParams = { params: Promise.resolve({ organizationSlug: orgA.slug, locationSlug: locA1.slug, commandId: cmd.id }) };
      const item = await addItemRoute(jsonReq("http://localhost/api/items", "POST", recepCookie, {
        expectedVersion: cmd.version, itemType: "product", productId: prod30Id,
      }), cmdParams);
      expect(item.status).toBe(201);
      cmd = (await item.json()).command;
      const pay = await recordPaymentRoute(jsonReq("http://localhost/api/pay", "POST", recepCookie, {
        expectedCommandVersion: cmd.version, paymentMethodId, appliedAmountCents: 3000,
      }), cmdParams);
      expect(pay.status).toBe(201);
      const version = (await pay.json()).commandVersion;
      return { cmd, cmdParams, version };
    };
    const explicit = await stage(method.id);
    const checked = await checkoutCommandRoute(jsonReq("http://localhost/api/chk", "POST", recepCookie, {
      expectedCommandVersion: explicit.version,
    }), explicit.cmdParams);
    expect(checked.status).toBe(200);
    const receipt = await db.select().from(ledgerEntries).where(eq(ledgerEntries.commandId, explicit.cmd.id));
    expect(receipt).toHaveLength(1);
    expect(receipt[0]!.financialAccountId).toBe(secondId);
    const [payment] = await db.select().from(commandPayments).where(eq(commandPayments.commandId, explicit.cmd.id));
    expect(payment!.destinationLabelSnapshot).toBe("Banco Inter Fixture");

    const methodParams = { params: Promise.resolve({ organizationSlug: orgA.slug, locationSlug: locA1.slug, methodId: method.id }) };
    const edit = await updateMethodRoute(jsonReq("http://localhost/api/pm", "PATCH", ownerCookie, {
      expectedVersion: method.version, name: "PIX INTER atualizado", methodType: "pix", destinationAccountId: bankAccId,
    }), methodParams);
    expect(edit.status).toBe(200);
    const afterEdit = (await edit.json()).method;
    expect(afterEdit.destinationAccountId).toBe(bankAccId);
    const legacyEdit = await updateMethodRoute(jsonReq("http://localhost/api/pm", "PATCH", ownerCookie, {
      expectedVersion: afterEdit.version, name: "PIX alterado sem enviar id", methodType: "pix", destinationLabel: "rótulo antigo",
    }), methodParams);
    expect(legacyEdit.status).toBe(200);
    expect((await legacyEdit.json()).method).toMatchObject({ destinationAccountId: bankAccId, destinationLabel: "Conta PIX Banco" });
    expect((await db.select().from(ledgerEntries).where(eq(ledgerEntries.commandId, explicit.cmd.id)))[0]!.financialAccountId).toBe(secondId);
    expect((await db.select().from(commandPayments).where(eq(commandPayments.commandId, explicit.cmd.id)))[0]!.destinationLabelSnapshot).toBe("Banco Inter Fixture");

    // Meio legado sem vínculo: duas contas compatíveis => bloqueio sem movimento.
    await db.update(paymentMethods).set({ destinationAccountId: null }).where(eq(paymentMethods.id, pixMethodId));
    const ambiguous = await stage(pixMethodId);
    const blocked = await checkoutCommandRoute(jsonReq("http://localhost/api/chk", "POST", recepCookie, {
      expectedCommandVersion: ambiguous.version,
    }), ambiguous.cmdParams);
    expect(blocked.status).toBe(400);
    expect(await db.select().from(ledgerEntries).where(eq(ledgerEntries.commandId, ambiguous.cmd.id))).toHaveLength(0);
    expect((await db.select().from(commandPayments).where(eq(commandPayments.commandId, ambiguous.cmd.id)))[0]!.status).toBe("staged");

    // Compatibilidade segura: fica somente um banco ativo.
    await db.update(financialAccounts).set({ status: "inactive" }).where(eq(financialAccounts.id, secondId));
    const sole = await checkoutCommandRoute(jsonReq("http://localhost/api/chk", "POST", recepCookie, {
      expectedCommandVersion: ambiguous.version,
    }), ambiguous.cmdParams);
    expect(sole.status).toBe(200);
    expect((await db.select().from(ledgerEntries).where(eq(ledgerEntries.commandId, ambiguous.cmd.id)))[0]!.financialAccountId).toBe(bankAccId);
  });

  it("valida conta fora da unidade, inativa ou incompatível e restringe catálogo de destinos", async () => {
    const db = getDb();
    const locParams = { params: Promise.resolve({ organizationSlug: orgA.slug, locationSlug: locA1.slug }) };
    const other = await createAccountRoute(jsonReq("http://localhost/api/acc", "POST", ownerBCookie, {
      name: "Conta de outra empresa", accountType: "bank_account", openingBalanceCents: 0,
    }), { params: Promise.resolve({ organizationSlug: orgB.slug, locationSlug: locB1.slug }) });
    expect(other.status).toBe(201);
    const otherId = (await other.json()).account.id;
    const inactive = await createAccountRoute(jsonReq("http://localhost/api/acc", "POST", ownerCookie, {
      name: "Banco inativo", accountType: "bank_account", openingBalanceCents: 0,
    }), locParams);
    const inactiveId = (await inactive.json()).account.id;
    await db.update(financialAccounts).set({ status: "inactive" }).where(eq(financialAccounts.id, inactiveId));
    for (const accountId of [otherId, inactiveId, cashAccId]) {
      const rejected = await createMethodRoute(jsonReq("http://localhost/api/pm", "POST", ownerCookie, {
        name: "PIX inválido", methodType: "pix", destinationAccountId: accountId,
      }), locParams);
      expect(rejected.status).toBe(400);
    }
    const owner = await getServerSession(new Headers({ cookie: ownerCookie }));
    const recep = await getServerSession(new Headers({ cookie: recepCookie }));
    const destinations = await listPaymentDestinationAccounts({
      actor: owner!, organizationSlug: orgA.slug, locationSlug: locA1.slug,
    });
    expect(destinations.map((a) => a.id).sort()).toEqual([bankAccId, cashAccId, acqAccId].sort());
    await expect(listPaymentDestinationAccounts({
      actor: recep!, organizationSlug: orgA.slug, locationSlug: locA1.slug,
    })).rejects.toMatchObject({ code: "FORBIDDEN" });

    const [method] = await db.select().from(paymentMethods).where(eq(paymentMethods.id, pixMethodId));
    const rejectedEdit = await updateMethodRoute(jsonReq("http://localhost/api/pm", "PATCH", ownerCookie, {
      expectedVersion: method!.version, name: "PIX inválido", methodType: "pix", destinationAccountId: inactiveId,
    }), { params: Promise.resolve({ organizationSlug: orgA.slug, locationSlug: locA1.slug, methodId: pixMethodId }) });
    expect(rejectedEdit.status).toBe(400);
    expect((await db.select().from(paymentMethods).where(eq(paymentMethods.id, pixMethodId)))[0]!.destinationAccountId).toBe(bankAccId);
  });

  it("gate 04C completo: turno -> checkout dividido (PIX + cartão 2x) -> liquidação sem duplicar receita -> transferência espelhada -> despesa -> fechamento com divergência justificada", async () => {
    const locParams = {
      params: Promise.resolve({
        organizationSlug: orgA.slug,
        locationSlug: locA1.slug,
      }),
    };

    // 1) Recepção abre turno com R$ 100,00 de fundo inicial
    const sessRes = await openCashSessionRoute(
      jsonReq("http://localhost/api/cs", "POST", recepCookie, {
        openingFloatCents: 10000,
      }),
      locParams,
    );
    expect(sessRes.status).toBe(201);
    const sessionId = (await sessRes.json()).session.id as string;

    // 2) Abre comanda R$ 190,00 e lança R$ 90 PIX + R$ 100 Cartão Crédito 2x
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
            productId: prod190Id,
          }),
          cmdParams,
        )
      ).json()
    ).command;

    let ver = (
      await (
        await recordPaymentRoute(
          jsonReq("http://localhost/api/pay", "POST", recepCookie, {
            expectedCommandVersion: cmd.version,
            paymentMethodId: pixMethodId,
            appliedAmountCents: 9000,
          }),
          cmdParams,
        )
      ).json()
    ).commandVersion as number;

    ver = (
      await (
        await recordPaymentRoute(
          jsonReq("http://localhost/api/pay", "POST", recepCookie, {
            expectedCommandVersion: ver,
            paymentMethodId: creditMethodId,
            appliedAmountCents: 10000,
            cardBrand: "Visa",
            installmentsCount: 2,
          }),
          cmdParams,
        )
      ).json()
    ).commandVersion as number;

    // 3) Concorrência no checkout: 2 chamadas simultâneas -> exatamente 1 vence (200) e 1 conflita (409)
    const [chk1, chk2] = await Promise.all([
      checkoutCommandRoute(
        jsonReq("http://localhost/api/chk", "POST", recepCookie, {
          expectedCommandVersion: ver,
        }),
        cmdParams,
      ),
      checkoutCommandRoute(
        jsonReq("http://localhost/api/chk", "POST", gestorCookie, {
          expectedCommandVersion: ver,
        }),
        cmdParams,
      ),
    ]);
    expect([chk1.status, chk2.status].sort()).toEqual([200, 409]);

    // 4) Confere dashboard do gestor: PIX foi para Conta PIX (+9000 -> 109000), Caixa físico NÃO inflou (0 ledger, 10000 float)!
    const dash1 = (
      await (
        await financeDashboardRoute(
          jsonReq("http://localhost/api/dash", "GET", gestorCookie),
          locParams,
        )
      ).json()
    ).dashboard;

    expect(dash1.metrics.netSalesRevenueCents).toBe(19000);
    expect(dash1.activeCashSession.expectedCashCents).toBe(10000); // PIX não inflou gaveta!
    const bankAcc = dash1.accounts.find(
      (a: { id: string }) => a.id === bankAccId,
    );
    expect(bankAcc.balanceCents).toBe(109000); // 100000 inicial + 9000 PIX
    expect(dash1.receivables).toHaveLength(2);
    expect(dash1.metrics.openReceivablesNetCents).toBe(9551); // 4776 + 4775

    // 5) Liquida a 1ª parcela em data distinta na Conta PIX -> saldo sobe, receita NÃO duplica!
    const rec1 = dash1.receivables[0];
    const settleRes = await settleReceivableRoute(
      jsonReq("http://localhost/api/rec/settle", "POST", gestorCookie, {
        expectedVersion: rec1.version,
        financialAccountId: bankAccId,
        settledAmountCents: rec1.openCents,
        settlementDate: "2027-02-01",
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          receivableId: rec1.id,
        }),
      },
    );
    expect(settleRes.status).toBe(200);

    // 6) Transferência espelhada entre Conta PIX -> Caixa físico (R$ 50,00) NÃO altera receita nem saldo global!
    const trRes = await transferRoute(
      jsonReq("http://localhost/api/tr", "POST", gestorCookie, {
        fromAccountId: bankAccId,
        toAccountId: cashAccId,
        amountCents: 5000,
        reason: "Reforço de troco vindo do banco",
      }),
      locParams,
    );
    expect(trRes.status).toBe(201);

    // 7) Despesa/título manual (Conta a pagar R$ 80,00) + baixa na conta bancária
    const payable = (
      await (
        await createPayableRoute(
          jsonReq("http://localhost/api/payables", "POST", gestorCookie, {
            payeeName: "Fornecedor Teste",
            description: "Insumos mensais",
            dueDate: "2027-01-15",
            amountCents: 8000,
          }),
          locParams,
        )
      ).json()
    ).payable;

    const paySettleRes = await settlePayableRoute(
      jsonReq("http://localhost/api/payables/settle", "POST", gestorCookie, {
        expectedVersion: payable.version,
        financialAccountId: bankAccId,
        settledAmountCents: 8000,
        settlementDate: "2027-01-15",
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          payableId: payable.id,
        }),
      },
    );
    expect(paySettleRes.status).toBe(200);

    const dash2 = (
      await (
        await financeDashboardRoute(
          jsonReq("http://localhost/api/dash", "GET", gestorCookie),
          locParams,
        )
      ).json()
    ).dashboard;

    // Receita líquida CONTINUA EXATAMENTE R$ 190,00 (sem duplicar na baixa do cartão nem na transferência!)
    expect(dash2.metrics.netSalesRevenueCents).toBe(19000);
    // Conta PIX: 100000 + 9000 (PIX) + 4776 (rec1) - 5000 (transferência) - 8000 (despesa) = 100776
    expect(
      dash2.accounts.find((a: { id: string }) => a.id === bankAccId).balanceCents,
    ).toBe(100776);

    // 8) Fechamento do turno com divergência (-R$ 2,00): exige justificativa!
    const closeNoReason = await closeCashSessionRoute(
      jsonReq("http://localhost/api/cs/close", "POST", recepCookie, {
        expectedSessionVersion: dash2.activeCashSession.version,
        countedCashCents: 9800,
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          sessionId,
        }),
      },
    );
    expect(closeNoReason.status).toBe(400);

    const closeOk = await closeCashSessionRoute(
      jsonReq("http://localhost/api/cs/close", "POST", recepCookie, {
        expectedSessionVersion: dash2.activeCashSession.version,
        countedCashCents: 9800,
        discrepancyReason: "Diferença de moedas no troco conferida no fim do turno",
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          sessionId,
        }),
      },
    );
    expect(closeOk.status).toBe(200);
    const closedSession = (await closeOk.json()).session;
    expect(closedSession.discrepancyCents).toBe(-200);

    // Turno encerrado NÃO aceita novos movimentos (409)
    const moveClosed = await cashMovementRoute(
      jsonReq("http://localhost/api/cs/mv", "POST", recepCookie, {
        expectedSessionVersion: closedSession.version,
        movementType: "cash_supply",
        amountCents: 1000,
        reason: "Tentativa em turno fechado",
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          sessionId,
        }),
      },
    );
    expect(moveClosed.status).toBe(409);
  });

  it("valida bloqueios de turno fechado, troco/sangria sem saldo, estorno compensatório preservando turno encerrado e RBAC/multi-tenant", async () => {
    const locParams = {
      params: Promise.resolve({
        organizationSlug: orgA.slug,
        locationSlug: locA1.slug,
      }),
    };

    // Comanda R$ 30,00 em dinheiro (recebido R$ 100,00 -> troco R$ 70,00!)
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
            productId: prod30Id,
          }),
          cmdParams,
        )
      ).json()
    ).command;

    const verAfterPay = (
      await (
        await recordPaymentRoute(
          jsonReq("http://localhost/api/pay", "POST", recepCookie, {
            expectedCommandVersion: cmd.version,
            paymentMethodId: cashMethodId,
            appliedAmountCents: 3000,
            tenderedAmountCents: 10000, // troco de R$ 70,00!
          }),
          cmdParams,
        )
      ).json()
    ).commandVersion as number;

    // 1) Sem caixa aberto -> checkout bloqueado (409) sem mutação parcial!
    const noCashRes = await checkoutCommandRoute(
      jsonReq("http://localhost/api/chk", "POST", recepCookie, {
        expectedCommandVersion: verAfterPay,
      }),
      cmdParams,
    );
    expect(noCashRes.status).toBe(409);

    // 2) Abre turno com apenas R$ 50,00 -> insuficiente para devolver troco de R$ 70,00 (400)!
    const sess1 = (
      await (
        await openCashSessionRoute(
          jsonReq("http://localhost/api/cs", "POST", recepCookie, {
            openingFloatCents: 5000,
          }),
          locParams,
        )
      ).json()
    ).session;

    const lowChangeRes = await checkoutCommandRoute(
      jsonReq("http://localhost/api/chk", "POST", recepCookie, {
        expectedCommandVersion: verAfterPay,
      }),
      cmdParams,
    );
    expect(lowChangeRes.status).toBe(400);

    // Sangria maior que R$ 50,00 também bloqueada (400)
    const highWithdrawRes = await cashMovementRoute(
      jsonReq("http://localhost/api/cs/mv", "POST", recepCookie, {
        expectedSessionVersion: sess1.version,
        movementType: "cash_withdrawal",
        amountCents: 6000,
        reason: "Sangria acima do saldo",
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          sessionId: sess1.id,
        }),
      },
    );
    expect(highWithdrawRes.status).toBe(400);

    // Faz suprimento de R$ 50,00 (agora R$ 100,00 na gaveta) e conclui checkout!
    const afterSupply = (
      await (
        await cashMovementRoute(
          jsonReq("http://localhost/api/cs/mv", "POST", recepCookie, {
            expectedSessionVersion: sess1.version,
            movementType: "cash_supply",
            amountCents: 5000,
            reason: "Reforço para troco",
          }),
          {
            params: Promise.resolve({
              organizationSlug: orgA.slug,
              locationSlug: locA1.slug,
              sessionId: sess1.id,
            }),
          },
        )
      ).json()
    ).session;

    const okChkRes = await checkoutCommandRoute(
      jsonReq("http://localhost/api/chk", "POST", recepCookie, {
        expectedCommandVersion: verAfterPay,
        checkoutIdempotencyKey: "chk-idem-30",
      }),
      cmdParams,
    );
    expect(okChkRes.status).toBe(200);
    const closedCmd = (await okChkRes.json()).command;
    expect(closedCmd.status).toBe("closed");
    expect(closedCmd.financialStatus).toBe("settled");

    // Fecha turno 1 (esperado 5000 + 5000 + 3000 = 13000)
    const close1Res = await closeCashSessionRoute(
      jsonReq("http://localhost/api/cs/close", "POST", recepCookie, {
        expectedSessionVersion: afterSupply.version,
        countedCashCents: 13000,
      }),
      {
        params: Promise.resolve({
          organizationSlug: orgA.slug,
          locationSlug: locA1.slug,
          sessionId: sess1.id,
        }),
      },
    );
    expect(close1Res.status).toBe(200);

    // 3) Recepção NÃO pode estornar comanda encerrada (403)
    const recepRefundDenied = await refundCommandRoute(
      jsonReq("http://localhost/api/ref", "POST", recepCookie, {
        expectedCommandVersion: closedCmd.version,
        reason: "Tentativa da recepção",
      }),
      cmdParams,
    );
    expect(recepRefundDenied.status).toBe(403);

    // Gestor tentando estornar em dinheiro sem turno atual aberto -> 409 (preserva turno encerrado!)
    const refundNoShift = await refundCommandRoute(
      jsonReq("http://localhost/api/ref", "POST", gestorCookie, {
        expectedCommandVersion: closedCmd.version,
        reason: "Estorno de teste",
      }),
      cmdParams,
    );
    expect(refundNoShift.status).toBe(409);

    // Abre turno 2 e executa estorno compensatório -> lançamento original mantido + compensatório no turno 2!
    const sess2 = (
      await (
        await openCashSessionRoute(
          jsonReq("http://localhost/api/cs", "POST", gestorCookie, {
            openingFloatCents: 5000,
          }),
          locParams,
        )
      ).json()
    ).session;

    const refundOk = await refundCommandRoute(
      jsonReq("http://localhost/api/ref", "POST", gestorCookie, {
        expectedCommandVersion: closedCmd.version,
        reason: "Devolução autorizada pela gestão",
      }),
      cmdParams,
    );
    expect(refundOk.status).toBe(200);
    expect((await refundOk.json()).command.financialStatus).toBe("refunded");

    // Confirma que nenhum lançamento original foi deletado e há 1 command_receipt + 1 refund
    const db = getDb();
    const cmdLedgers = await db
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.commandId, cmd.id));
    expect(cmdLedgers).toHaveLength(2);
    expect(cmdLedgers.find((e) => e.entryType === "command_receipt")?.cashSessionId).toBe(
      sess1.id,
    );
    expect(cmdLedgers.find((e) => e.entryType === "refund")?.cashSessionId).toBe(
      sess2.id,
    );

    // 4) Isolamento de perfil & multi-tenant:
    // Recepção NÃO vê saldos bancários gerais nem receivables/payables/metrics no dashboard
    const recepDash = (
      await (
        await financeDashboardRoute(
          jsonReq("http://localhost/api/dash", "GET", recepCookie),
          locParams,
        )
      ).json()
    ).dashboard;
    expect(recepDash.canViewFinance).toBe(false);
    expect(recepDash.accounts).toEqual([]);
    expect(recepDash.metrics).toBeNull();
    expect(recepDash.activeCashSession).not.toBeNull();

    // Recepção bloqueada em contas e transferências
    const recepTransferDenied = await transferRoute(
      jsonReq("http://localhost/api/tr", "POST", recepCookie, {
        fromAccountId: bankAccId,
        toAccountId: cashAccId,
        amountCents: 1000,
        reason: "Sem permissão",
      }),
      locParams,
    );
    expect(recepTransferDenied.status).toBe(403);

    // Tenant B bloqueado no dashboard do Tenant A
    const crossTenantDash = await financeDashboardRoute(
      jsonReq("http://localhost/api/dash", "GET", ownerBCookie),
      locParams,
    );
    expect(crossTenantDash.status).toBe(403);
  });
});

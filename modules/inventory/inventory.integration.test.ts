import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as closeCheckoutRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/checkout/route";
import { POST as addItemRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/items/route";
import { POST as recordPaymentRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/payments/route";
import { POST as refundCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/refund/route";
import { POST as transitionStatusRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/status/route";
import { POST as openCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/route";
import { POST as createCustomerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/customers/route";
import { POST as createAccountRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/accounts/route";
import { POST as openCashSessionRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/cash-sessions/route";
import { POST as createPayableRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/payables/route";
import { POST as createConsumptionRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/inventory/consumptions/route";
import { POST as resolveCountRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/inventory/counts/[countId]/resolve/route";
import { POST as createCountRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/inventory/counts/route";
import {
  GET as listMovementsRoute,
  POST as recordMovementRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/inventory/movements/route";
import { POST as recordPhysicalReturnRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/inventory/returns/route";
import { GET as getInventoryDashboardRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/inventory/route";
import { POST as transferStockRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/inventory/transfers/route";
import { POST as createMethodRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/payment-methods/route";
import { PATCH as updateProductRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/products/[productId]/route";
import {
  GET as listProductsRoute,
  POST as createProductRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/products/route";
import { POST as createLocationRoute } from "@/app/api/organizations/[organizationSlug]/locations/route";
import { getDb } from "@/db";
import {
  account as accountTable,
  commissionEntries,
  ledgerEntries,
  memberships,
  membershipAccessProfiles,
  tenantAccessProfiles,
  tenantAccessProfilePermissions,
  payables,
  productLocationStocks,
  roleAssignments,
  stockMovements,
  user as userTable,
} from "@/db/schema";
import { getAuth } from "@/modules/auth/auth";
import { bootstrapInitialTenant } from "@/modules/bootstrap/service";
import {
  extractCookieHeaderFromSetCookie,
  resetAndMigrateTestDatabase,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";

function jsonReq(
  url: string,
  method: string,
  cookie: string,
  body?: unknown,
): Request {
  return new Request(url, {
    method,
    headers: {
      "content-type": "application/json",
      cookie,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function signIn(email: string, password: string): Promise<string> {
  const auth = getAuth();
  const res = await auth.api.signInEmail({
    body: { email, password },
    asResponse: true,
  });
  return extractCookieHeaderFromSetCookie(res.headers);
}

async function createUserWithRole(params: {
  name: string;
  email: string;
  password: string;
  organizationId: string;
  locationId: string;
  roleCode: "proprietario" | "gestor" | "recepcionista" | "profissional";
}): Promise<{ userId: string; cookie: string }> {
  const db = getDb();
  const userId = crypto.randomUUID();
  const passwordHash = await hashPassword(params.password);
  const now = new Date();
  await db.insert(userTable).values({
    id: userId,
    name: params.name,
    email: params.email.trim().toLowerCase(),
    emailVerified: true,
    accountStatus: "active",
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(accountTable).values({
    id: crypto.randomUUID(),
    accountId: userId,
    providerId: "credential",
    userId,
    password: passwordHash,
    createdAt: now,
    updatedAt: now,
  });
  const [m] = await db
    .insert(memberships)
    .values({
      userId,
      organizationId: params.organizationId,
      locationId: params.locationId,
      scopeType: "location",
      status: "active",
    })
    .returning();
  await db.insert(roleAssignments).values({
    organizationId: params.organizationId,
    locationId: params.locationId,
    membershipId: m!.id,
    roleCode: params.roleCode,
    status: "active",
  });
  const cookie = await signIn(params.email, params.password);
  return { userId, cookie };
}

describe("Plano 04F — Produtos, estoque por unidade, baixa atômica no checkout, concorrência e isolamento", () => {
  beforeAll(async () => {
    await resetAndMigrateTestDatabase();
  });

  beforeEach(async () => {
    await truncateOperationalTables();
  });

  async function setupSalon() {
    const boot = await bootstrapInitialTenant({
      ownerName: "Owner 04F",
      ownerEmail: "owner04f@salon.test",
      ownerPassword: "StrongPassword#2026",
      organizationName: "Salão 04F",
      organizationSlug: "salao-04f",
      locationName: "Matriz",
      locationSlug: "matriz",
      locationTimezone: "America/Cuiaba",
    });
    const ownerCookie = await signIn(
      "owner04f@salon.test",
      "StrongPassword#2026",
    );

    // Segunda unidade na mesma organização
    const loc2Res = await createLocationRoute(
      jsonReq("http://localhost/api/loc", "POST", ownerCookie, {
        name: "Filial Norte",
        slug: "filial-norte",
        timezone: "America/Cuiaba",
      }),
      { params: Promise.resolve({ organizationSlug: "salao-04f" }) },
    );
    expect(loc2Res.status).toBe(201);
    const loc2 = (await loc2Res.json()) as { id: string; slug: string };

    const gestorLoc1 = await createUserWithRole({
      name: "Gestor Matriz",
      email: "gestor1@salon.test",
      password: "StrongPassword#2026",
      organizationId: boot.organizationId,
      locationId: boot.locationId,
      roleCode: "gestor",
    });

    const recepLoc1 = await createUserWithRole({
      name: "Recepção Matriz",
      email: "recep1@salon.test",
      password: "StrongPassword#2026",
      organizationId: boot.organizationId,
      locationId: boot.locationId,
      roleCode: "recepcionista",
    });

    const loc1Params = {
      params: Promise.resolve({
        organizationSlug: "salao-04f",
        locationSlug: "matriz",
      }),
    };
    const loc2Params = {
      params: Promise.resolve({
        organizationSlug: "salao-04f",
        locationSlug: "filial-norte",
      }),
    };

    // Contas financeiras + caixa aberto + PIX
    await createAccountRoute(
      jsonReq("http://localhost/api/fa", "POST", ownerCookie, {
        name: "Caixa Físico",
        accountType: "cash_register",
        isDefaultCash: true,
      }),
      loc1Params,
    );
    await createAccountRoute(
      jsonReq("http://localhost/api/fa", "POST", ownerCookie, {
        name: "Banco PIX",
        accountType: "bank_account",
      }),
      loc1Params,
    );
    await openCashSessionRoute(
      jsonReq("http://localhost/api/cs", "POST", ownerCookie, {
        openingFloatCents: 10000,
      }),
      loc1Params,
    );
    const pixMethodId = (
      await (
        await createMethodRoute(
          jsonReq("http://localhost/api/pm", "POST", ownerCookie, {
            name: "PIX",
            methodType: "pix",
            destinationLabel: "Banco PIX",
          }),
          loc1Params,
        )
      ).json()
    ).method.id as string;

    const customerId = (
      await (
        await createCustomerRoute(
          jsonReq("http://localhost/api/c", "POST", recepLoc1.cookie, {
            fullName: "Cliente 04F",
            phone: "(65) 99000-4601",
          }),
          loc1Params,
        )
      ).json()
    ).customer.id as string;

    return {
      boot,
      ownerCookie,
      gestorLoc1,
      recepLoc1,
      loc1Params,
      loc2,
      loc2Params,
      pixMethodId,
      customerId,
    };
  }

  it("preserva acesso e edição de catálogo para perfil personalizado com products:manage sem conceder custo, estoque ou outra unidade", async () => {
    const env = await setupSalon();
    const db = getDb();
    const [member] = await db.select().from(memberships).where(and(eq(memberships.userId, env.recepLoc1.userId), eq(memberships.locationId, env.boot.locationId)));
    // Perfil sintético somente operações e gestão de produtos; remove papel base
    // para provar que products:view não é exigida adicionalmente.
    await db.delete(roleAssignments).where(eq(roleAssignments.membershipId, member!.id));
    const [profile] = await db.insert(tenantAccessProfiles).values({organizationId:env.boot.organizationId,slug:"catalogo-personalizado",name:"Catálogo personalizado",description:"Gestão de produtos sem estoque/custos"}).returning();
    await db.insert(tenantAccessProfilePermissions).values(["operations:view","products:manage"].map(permissionCode=>({organizationId:env.boot.organizationId,profileId:profile!.id,permissionCode})));
    await db.insert(membershipAccessProfiles).values({organizationId:env.boot.organizationId,locationId:env.boot.locationId,membershipId:member!.id,profileId:profile!.id});
    const created=await createProductRoute(jsonReq("http://localhost/api/p","POST",env.recepLoc1.cookie,{
      name:"Produto sintético de venda",purpose:"resale",stockUnit:"un",consumptionUnit:"un",priceCents:1200,
    }),env.loc1Params);
    expect(created.status).toBe(201);
    const createdDTO=(await created.json()) as {product:{id:string;version:number}};
    const dashboardRes=await getInventoryDashboardRoute(jsonReq("http://localhost/api/inventory","GET",env.recepLoc1.cookie),env.loc1Params);
    expect(dashboardRes.status).toBe(200);
    const dashboard=(await dashboardRes.json()).dashboard;
    expect(dashboard.permissions).toMatchObject({canManageProducts:true,canViewCost:false,canManageInventory:false,canViewInventory:false});
    expect(dashboard.products.find((p:{id:string})=>p.id===createdDTO.product.id)).toMatchObject({priceCents:1200, referenceCostCents:null});
    const statusRes=await updateProductRoute(jsonReq("http://localhost/api/p","PATCH",env.recepLoc1.cookie,{
      expectedVersion:createdDTO.product.version,name:"Produto sintético de venda",priceCents:1200,status:"inactive",
    }),{params:Promise.resolve({organizationSlug:"salao-04f",locationSlug:"matriz",productId:createdDTO.product.id})});
    expect(statusRes.status).toBe(200);
    const forbidden=await getInventoryDashboardRoute(jsonReq("http://localhost/api/inventory","GET",env.recepLoc1.cookie),env.loc2Params);
    expect(forbidden.status).toBe(403);
  });

  it("valida conversão de unidades, custo médio ponderado, redação de custo para recepção, transferência autorizada, inventário e compensação", async () => {
    const env = await setupSalon();

    // 1) Bloqueia conversão entre dimensões incompatíveis (ml -> g)
    const badUnitRes = await createProductRoute(
      jsonReq("http://localhost/api/p", "POST", env.ownerCookie, {
        name: "Produto Inválido Dimensão",
        purpose: "internal_consumption",
        stockUnit: "ml",
        consumptionUnit: "g",
        conversionFactor: "1",
        priceCents: 0,
      }),
      env.loc1Params,
    );
    expect(badUnitRes.status).toBe(400);

    // 2) Cria produto de revenda com saldo inicial 2 un a R$ 30,00
    const shampooRes = await createProductRoute(
      jsonReq("http://localhost/api/p", "POST", env.ownerCookie, {
        name: "Shampoo Brilho 300ml",
        sku: "SHAMP-01",
        barcode: "7891111000011",
        brand: "Linha Pro",
        purpose: "resale",
        stockUnit: "un",
        consumptionUnit: "un",
        priceCents: 8000,
        referenceCostCents: 3000,
        minimumQty: "2",
        initialStockQty: "2",
      }),
      env.loc1Params,
    );
    expect(shampooRes.status).toBe(201);
    const shampoo = ((await shampooRes.json()) as {
      product: {
        id: string;
        version: number;
        availableQtyMilli: number;
        weightedAvgCostCents: number;
      };
    }).product;
    expect(shampoo.availableQtyMilli).toBe(2000);
    expect(shampoo.weightedAvgCostCents).toBe(3000);

    // 3) Recepcionista vê preço e saldo disponível, mas NÃO vê custo nem margem (redigidos para null!)
    const recepListRes = await listProductsRoute(
      jsonReq("http://localhost/api/p?search=7891111000011", "GET", env.recepLoc1.cookie),
      env.loc1Params,
    );
    expect(recepListRes.status).toBe(200);
    const recepProducts = ((await recepListRes.json()) as {
      products: Array<{
        id: string;
        priceCents: number;
        availableQtyMilli: number;
        referenceCostCents: number | null;
        weightedAvgCostCents: number | null;
        stockValueCents: number | null;
        grossMarginBps: number | null;
      }>;
    }).products;
    expect(recepProducts).toHaveLength(1);
    expect(recepProducts[0]!.priceCents).toBe(8000);
    expect(recepProducts[0]!.availableQtyMilli).toBe(2000);
    expect(recepProducts[0]!.referenceCostCents).toBeNull();
    expect(recepProducts[0]!.weightedAvgCostCents).toBeNull();
    expect(recepProducts[0]!.stockValueCents).toBeNull();
    expect(recepProducts[0]!.grossMarginBps).toBeNull();

    // Recepcionista não pode registrar entrada de estoque nem ver trilha de movimentações
    const recepMoveRes = await recordMovementRoute(
      jsonReq("http://localhost/api/m", "POST", env.recepLoc1.cookie, {
        productId: shampoo.id,
        movementType: "purchase_entry",
        quantity: "5",
        reason: "Tentativa não autorizada",
      }),
      env.loc1Params,
    );
    expect(recepMoveRes.status).toBe(403);
    const recepHistoryRes = await listMovementsRoute(
      jsonReq("http://localhost/api/m", "GET", env.recepLoc1.cookie),
      env.loc1Params,
    );
    expect(recepHistoryRes.status).toBe(403);

    // 4) Entrada por compra vinculada a Conta a Pagar NÃO duplica despesa nem cria ledger financeiro
    const payableId = (
      await (
        await createPayableRoute(
          jsonReq("http://localhost/api/pay", "POST", env.ownerCookie, {
            payeeName: "Distribuidora Cosméticos",
            description: "NF 9001 reposição shampoo",
            dueDate: "2027-01-20",
            amountCents: 12000,
          }),
          env.loc1Params,
        )
      ).json()
    ).payable.id as string;

    const db = getDb();
    const ledgerBefore = await db
      .select({ id: ledgerEntries.id })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.organizationId, env.boot.organizationId));
    const payablesBefore = await db
      .select({ id: payables.id })
      .from(payables)
      .where(eq(payables.organizationId, env.boot.organizationId));

    // Entrada de 3 un a R$ 40,00 -> custo médio ponderado = (2*3000 + 3*4000)/5 = 3600 cents!
    const purchaseRes = await recordMovementRoute(
      jsonReq("http://localhost/api/m", "POST", env.ownerCookie, {
        productId: shampoo.id,
        movementType: "purchase_entry",
        quantity: "3",
        unitCostCents: 4000,
        payableId,
        documentReference: "NF-9001",
        reason: "Recebimento de compra NF 9001",
        idempotencyKey: "compra-nf-9001",
      }),
      env.loc1Params,
    );
    expect(purchaseRes.status).toBe(201);
    const purchaseBody = (await purchaseRes.json()) as {
      movementId: string;
      balanceAfterMilli: number;
    };
    expect(purchaseBody.balanceAfterMilli).toBe(5000);

    // Retry idempotente não duplica entrada
    const purchaseRetry = await recordMovementRoute(
      jsonReq("http://localhost/api/m", "POST", env.ownerCookie, {
        productId: shampoo.id,
        movementType: "purchase_entry",
        quantity: "3",
        unitCostCents: 4000,
        payableId,
        reason: "Recebimento de compra NF 9001",
        idempotencyKey: "compra-nf-9001",
      }),
      env.loc1Params,
    );
    expect(purchaseRetry.status).toBe(200);
    expect(((await purchaseRetry.json()) as { deduplicated: boolean }).deduplicated).toBe(true);

    // Confirma zero duplicação financeira
    const ledgerAfter = await db
      .select({ id: ledgerEntries.id })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.organizationId, env.boot.organizationId));
    const payablesAfter = await db
      .select({ id: payables.id })
      .from(payables)
      .where(eq(payables.organizationId, env.boot.organizationId));
    expect(ledgerAfter.length).toBe(ledgerBefore.length);
    expect(payablesAfter.length).toBe(payablesBefore.length);

    // Confirma custo médio ponderado exato (3600 cents)
    const [stockRow] = await db
      .select()
      .from(productLocationStocks)
      .where(
        and(
          eq(productLocationStocks.organizationId, env.boot.organizationId),
          eq(productLocationStocks.locationId, env.boot.locationId),
          eq(productLocationStocks.productId, shampoo.id),
        ),
      );
    expect(stockRow!.availableQtyMilli).toBe(5000);
    expect(stockRow!.weightedAvgCostCents).toBe(3600);

    // 5) Bloqueia saída acima do saldo disponível (saldo negativo proibido)
    const negRes = await recordMovementRoute(
      jsonReq("http://localhost/api/m", "POST", env.ownerCookie, {
        productId: shampoo.id,
        movementType: "loss_discard",
        quantity: "6",
        reason: "Tentativa acima do saldo",
      }),
      env.loc1Params,
    );
    expect(negRes.status).toBe(409);

    // 6) Gestor da Matriz NÃO pode transferir para Filial Norte onde não tem permissão
    const forbiddenTransfer = await transferStockRoute(
      jsonReq("http://localhost/api/trf", "POST", env.gestorLoc1.cookie, {
        productId: shampoo.id,
        destinationLocationId: env.loc2.id,
        quantity: "1",
        reason: "Gestor sem vínculo na filial",
      }),
      env.loc1Params,
    );
    expect(forbiddenTransfer.status).toBe(403);

    // Owner com acesso às 2 unidades transfere 2 un da Matriz -> Filial Norte
    const okTransfer = await transferStockRoute(
      jsonReq("http://localhost/api/trf", "POST", env.ownerCookie, {
        productId: shampoo.id,
        destinationLocationId: env.loc2.id,
        quantity: "2",
        reason: "Reposição para Filial Norte",
      }),
      env.loc1Params,
    );
    expect(okTransfer.status).toBe(201);
    const trBody = (await okTransfer.json()) as {
      sourceBalanceAfterMilli: number;
      destinationBalanceAfterMilli: number;
    };
    expect(trBody.sourceBalanceAfterMilli).toBe(3000);
    expect(trBody.destinationBalanceAfterMilli).toBe(2000);

    // 7) Recontagem de inventário: observa 4 un (sistema tem 3) e aprova ajuste (+1 un)
    const countRes = await createCountRoute(
      jsonReq("http://localhost/api/cnt", "POST", env.ownerCookie, {
        productId: shampoo.id,
        countedQty: "4",
        reason: "Conferência de prateleira",
      }),
      env.loc1Params,
    );
    expect(countRes.status).toBe(201);
    const countId = ((await countRes.json()) as { count: { id: string } }).count.id;

    const approveRes = await resolveCountRoute(
      jsonReq("http://localhost/api/cnt/resolve", "POST", env.ownerCookie, {
        decision: "approve",
        approvalNotes: "Diferença confirmada",
      }),
      {
        params: Promise.resolve({
          organizationSlug: "salao-04f",
          locationSlug: "matriz",
          countId,
        }),
      },
    );
    expect(approveRes.status).toBe(200);

    // 8) Lançamento compensatório vincula ao original sem deletar histórico; bloqueia alterar stockUnit após movimentação
    const compRes = await recordMovementRoute(
      jsonReq("http://localhost/api/m", "POST", env.ownerCookie, {
        productId: shampoo.id,
        movementType: "reversal_compensation",
        quantity: "1",
        referenceMovementId: purchaseBody.movementId,
        reason: "Correção compensatória de 1 un da NF 9001",
      }),
      env.loc1Params,
    );
    expect(compRes.status).toBe(201);
    expect(((await compRes.json()) as { balanceAfterMilli: number }).balanceAfterMilli).toBe(
      3000,
    );

    const changeUnitRes = await updateProductRoute(
      jsonReq("http://localhost/api/p/id", "PATCH", env.ownerCookie, {
        expectedVersion: shampoo.version,
        name: "Shampoo Brilho 300ml",
        stockUnit: "ml",
        consumptionUnit: "ml",
        priceCents: 8000,
      }),
      {
        params: Promise.resolve({
          organizationSlug: "salao-04f",
          locationSlug: "matriz",
          productId: shampoo.id,
        }),
      },
    );
    expect(changeUnitRes.status).toBe(409);

    // 9) Isolamento multi-tenant: Tenant B não enxerga produtos nem estoque de Salão 04F
    const bootB = await bootstrapInitialTenant({
      ownerName: "Owner B",
      ownerEmail: "ownerb@other.test",
      ownerPassword: "StrongPassword#2026",
      organizationName: "Outro Salão",
      organizationSlug: "outro-salao",
      locationName: "Sede",
      locationSlug: "sede",
      locationTimezone: "America/Cuiaba",
    });
    expect(bootB.organizationId).not.toBe(env.boot.organizationId);
    const cookieB = await signIn("ownerb@other.test", "StrongPassword#2026");

    const crossTenantDash = await getInventoryDashboardRoute(
      jsonReq("http://localhost/api/inv", "GET", cookieB),
      env.loc1Params,
    );
    expect(crossTenantDash.status).toBe(403);
  });

  it("baixa atomicamente no checkout, resolve corrida de 2 comandas pelo último item, bloqueia estoque insuficiente e separa devolução física de estorno", async () => {
    const env = await setupSalon();
    const db = getDb();

    // Produto revenda com saldo = 3 un
    const prodRes = await createProductRoute(
      jsonReq("http://localhost/api/p", "POST", env.ownerCookie, {
        name: "Máscara 250g",
        sku: "MASC-250",
        purpose: "resale",
        stockUnit: "un",
        consumptionUnit: "un",
        priceCents: 9000,
        referenceCostCents: 4000,
        initialStockQty: "3",
      }),
      env.loc1Params,
    );
    const prodId = ((await prodRes.json()) as { product: { id: string } }).product.id;

    // Produto consumo interno (tubo 60g) com saldo = 1 un (60 g)
    const consRes = await createProductRoute(
      jsonReq("http://localhost/api/p", "POST", env.ownerCookie, {
        name: "Coloração Tubo 60g",
        sku: "COL-60G",
        purpose: "internal_consumption",
        stockUnit: "un",
        consumptionUnit: "g",
        conversionFactor: "60",
        priceCents: 0,
        referenceCostCents: 3000,
        initialStockQty: "1",
      }),
      env.loc1Params,
    );
    const consProdId = ((await consRes.json()) as { product: { id: string } }).product.id;

    // Helper para abrir comanda + adicionar produto + lançar pagamento PIX integral
    const openWithProduct = async (qty: number) => {
      const cmd = (
        await (
          await openCommandRoute(
            jsonReq("http://localhost/api/cmd", "POST", env.recepLoc1.cookie, {
              customerProfileId: env.customerId,
            }),
            env.loc1Params,
          )
        ).json()
      ).command as { id: string; version: number };

      const cmdParams = {
        params: Promise.resolve({
          organizationSlug: "salao-04f",
          locationSlug: "matriz",
          commandId: cmd.id,
        }),
      };

      const afterAdd = (
        await (
          await addItemRoute(
            jsonReq("http://localhost/api/i", "POST", env.recepLoc1.cookie, {
              expectedVersion: cmd.version,
              itemType: "product",
              productId: prodId,
              quantity: qty,
            }),
            cmdParams,
          )
        ).json()
      ).command as {
        id: string;
        version: number;
        netTotalCents: number;
        items: Array<{ id: string }>;
      };

      const afterPay = (await (
        await recordPaymentRoute(
          jsonReq("http://localhost/api/p", "POST", env.recepLoc1.cookie, {
            expectedCommandVersion: afterAdd.version,
            paymentMethodId: env.pixMethodId,
            appliedAmountCents: afterAdd.netTotalCents,
          }),
          cmdParams,
        )
      ).json()) as { commandVersion: number };

      return {
        commandId: cmd.id,
        version: afterPay.commandVersion,
        itemId: afterAdd.items[0]!.id,
        cmdParams,
      };
    };

    // 1) Não permite vender produto de consumo interno na comanda
    const cmdTest = await openWithProduct(1);
    const sellInternalRes = await addItemRoute(
      jsonReq("http://localhost/api/i", "POST", env.recepLoc1.cookie, {
        expectedVersion: cmdTest.version,
        itemType: "product",
        productId: consProdId,
        quantity: 1,
      }),
      cmdTest.cmdParams,
    );
    expect(sellInternalRes.status).toBe(400);

    // 2) Consumo interno fracionado (30 g = 0,5 un) NÃO altera total da comanda e NÃO retorna ao cancelar!
    const consumeRes = await createConsumptionRoute(
      jsonReq("http://localhost/api/cons", "POST", env.recepLoc1.cookie, {
        productId: consProdId,
        quantity: "30",
        commandId: cmdTest.commandId,
        reason: "Meio tubo usado no atendimento",
      }),
      env.loc1Params,
    );
    expect(consumeRes.status).toBe(201);
    const consumeData = (await consumeRes.json()) as {
      deductedStockQtyMilli: number;
      balanceAfterMilli: number;
    };
    expect(consumeData.deductedStockQtyMilli).toBe(500);
    expect(consumeData.balanceAfterMilli).toBe(500);

    // Cancela comanda aberta: não cria sale_out para Máscara e não devolve os 30g consumidos
    const cancelRes = await transitionStatusRoute(
      jsonReq("http://localhost/api/s", "POST", env.recepLoc1.cookie, {
        expectedVersion: cmdTest.version,
        status: "cancelled",
        reason: "Cliente desistiu antes do fechamento",
      }),
      cmdTest.cmdParams,
    );
    expect(cancelRes.status).toBe(200);

    const [consStockAfterCancel] = await db
      .select()
      .from(productLocationStocks)
      .where(
        and(
          eq(productLocationStocks.locationId, env.boot.locationId),
          eq(productLocationStocks.productId, consProdId),
        ),
      );
    expect(consStockAfterCancel!.availableQtyMilli).toBe(500);

    // 3) Venda de 2 unidades + retry idempotente: exatamente 1 movimento `sale_out` de 2 un; zero comissão de produto!
    const cmdSale2 = await openWithProduct(2);
    const close1 = await closeCheckoutRoute(
      jsonReq("http://localhost/api/close", "POST", env.recepLoc1.cookie, {
        expectedCommandVersion: cmdSale2.version,
        checkoutIdempotencyKey: "chk-sale-2-idem",
      }),
      cmdSale2.cmdParams,
    );
    expect(close1.status).toBe(200);

    // Retry com mesma chave -> deduplicado, sem duplicar baixa!
    const close1Retry = await closeCheckoutRoute(
      jsonReq("http://localhost/api/close", "POST", env.recepLoc1.cookie, {
        expectedCommandVersion: cmdSale2.version,
        checkoutIdempotencyKey: "chk-sale-2-idem",
      }),
      cmdSale2.cmdParams,
    );
    expect(close1Retry.status).toBe(200);
    expect(((await close1Retry.json()) as { deduplicated: boolean }).deduplicated).toBe(true);

    const saleMovs = await db
      .select()
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.organizationId, env.boot.organizationId),
          eq(stockMovements.commandId, cmdSale2.commandId),
          eq(stockMovements.movementType, "sale_out"),
        ),
      );
    expect(saleMovs).toHaveLength(1);
    expect(saleMovs[0]!.quantityMilli).toBe(2000);
    expect(saleMovs[0]!.unitCostCents).toBe(4000);
    expect(saleMovs[0]!.totalCostCents).toBe(8000);

    // Comissão de venda de produto desligada por padrão
    const prodComms = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.commandId, cmdSale2.commandId));
    expect(prodComms).toHaveLength(0);

    // Agora resta exatamente 1 unidade disponível da Máscara!
    // 4) Falha atômica por estoque insuficiente (tenta vender 2 quando só resta 1)
    const cmdInsufficient = await openWithProduct(2);
    const ledgerCountBeforeFail = (
      await db
        .select({ id: ledgerEntries.id })
        .from(ledgerEntries)
        .where(eq(ledgerEntries.organizationId, env.boot.organizationId))
    ).length;

    const failClose = await closeCheckoutRoute(
      jsonReq("http://localhost/api/close", "POST", env.recepLoc1.cookie, {
        expectedCommandVersion: cmdInsufficient.version,
        checkoutIdempotencyKey: "chk-insuff",
      }),
      cmdInsufficient.cmdParams,
    );
    expect(failClose.status).toBe(409);

    const ledgerCountAfterFail = (
      await db
        .select({ id: ledgerEntries.id })
        .from(ledgerEntries)
        .where(eq(ledgerEntries.organizationId, env.boot.organizationId))
    ).length;
    expect(ledgerCountAfterFail).toBe(ledgerCountBeforeFail);

    // 5) Concorrência real: 2 comandas disputando a ÚLTIMA unidade disponível (stock = 1)
    const raceA = await openWithProduct(1);
    const raceB = await openWithProduct(1);

    const [resA, resB] = await Promise.all([
      closeCheckoutRoute(
        jsonReq("http://localhost/api/close", "POST", env.recepLoc1.cookie, {
          expectedCommandVersion: raceA.version,
          checkoutIdempotencyKey: "chk-race-a",
        }),
        raceA.cmdParams,
      ),
      closeCheckoutRoute(
        jsonReq("http://localhost/api/close", "POST", env.recepLoc1.cookie, {
          expectedCommandVersion: raceB.version,
          checkoutIdempotencyKey: "chk-race-b",
        }),
        raceB.cmdParams,
      ),
    ]);

    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([200, 409]);

    const [stockAfterRace] = await db
      .select()
      .from(productLocationStocks)
      .where(
        and(
          eq(productLocationStocks.locationId, env.boot.locationId),
          eq(productLocationStocks.productId, prodId),
        ),
      );
    expect(stockAfterRace!.availableQtyMilli).toBe(0);

    // 6) Estorno financeiro da comanda de 2 un NÃO devolve estoque automaticamente!
    const closedCmdVersion = (
      (await close1.json()) as { command: { version: number } }
    ).command.version;
    const refundRes = await refundCommandRoute(
      jsonReq("http://localhost/api/ref", "POST", env.ownerCookie, {
        expectedCommandVersion: closedCmdVersion,
        reason: "Cliente solicitou estorno financeiro",
      }),
      cmdSale2.cmdParams,
    );
    expect(refundRes.status).toBe(200);

    const [stockAfterRefund] = await db
      .select()
      .from(productLocationStocks)
      .where(
        and(
          eq(productLocationStocks.locationId, env.boot.locationId),
          eq(productLocationStocks.productId, prodId),
        ),
      );
    // Continua ZERO até haver devolução física conferida!
    expect(stockAfterRefund!.availableQtyMilli).toBe(0);

    // 7) Devolução física explícita: 1 un própria para revenda (+1 no saldo) + 1 un avariada (saldo segue 1!)
    const ledgerCountBeforeReturn = (
      await db
        .select({ id: ledgerEntries.id })
        .from(ledgerEntries)
        .where(eq(ledgerEntries.organizationId, env.boot.organizationId))
    ).length;

    const retOk = await recordPhysicalReturnRoute(
      jsonReq("http://localhost/api/ret", "POST", env.ownerCookie, {
        commandId: cmdSale2.commandId,
        commandItemId: cmdSale2.itemId,
        quantity: 1,
        condition: "resale_ready",
        reason: "Frasco lacrado conferido em perfeito estado",
      }),
      env.loc1Params,
    );
    expect(retOk.status).toBe(201);
    expect(((await retOk.json()) as { balanceAfterMilli: number }).balanceAfterMilli).toBe(
      1000,
    );

    const retDamaged = await recordPhysicalReturnRoute(
      jsonReq("http://localhost/api/ret", "POST", env.ownerCookie, {
        commandId: cmdSale2.commandId,
        commandItemId: cmdSale2.itemId,
        quantity: 1,
        condition: "damaged",
        reason: "Segundo frasco devolvido aberto e sem lacre",
      }),
      env.loc1Params,
    );
    expect(retDamaged.status).toBe(201);
    expect(
      ((await retDamaged.json()) as { balanceAfterMilli: number }).balanceAfterMilli,
    ).toBe(1000);

    // Tentar devolver 3ª unidade quando só vendeu 2 -> rejeitado!
    const retExcess = await recordPhysicalReturnRoute(
      jsonReq("http://localhost/api/ret", "POST", env.ownerCookie, {
        commandId: cmdSale2.commandId,
        commandItemId: cmdSale2.itemId,
        quantity: 1,
        condition: "resale_ready",
        reason: "Excesso de devolução",
      }),
      env.loc1Params,
    );
    expect(retExcess.status).toBe(400);

    // Devolução física NUNCA alterou o ledger financeiro!
    const ledgerCountAfterReturn = (
      await db
        .select({ id: ledgerEntries.id })
        .from(ledgerEntries)
        .where(eq(ledgerEntries.organizationId, env.boot.organizationId))
    ).length;
    expect(ledgerCountAfterReturn).toBe(ledgerCountBeforeReturn);
  });
});

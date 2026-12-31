import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as cronReconcileRoute } from "@/app/api/cron/fiscal-reconcile/route";
import { POST as closeCheckoutRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/checkout/route";
import { POST as addItemRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/items/route";
import { POST as recordPaymentRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/payments/route";
import { POST as openCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/route";
import { POST as createCustomerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/customers/route";
import { POST as createAccountRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/accounts/route";
import { GET as downloadArtifactRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/documents/[documentId]/artifacts/[artifactKind]/route";
import { POST as cancelDocRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/documents/[documentId]/cancel/route";
import { POST as reprocessDocRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/documents/[documentId]/reprocess/route";
import { GET as listDocsRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/documents/route";
import { POST as uploadCertRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/issuers/[issuerId]/certificate/route";
import { PATCH as updateIssuerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/issuers/[issuerId]/route";
import { POST as createIssuerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/issuers/route";
import {
  GET as pollNotifsRoute,
  PATCH as ackNotifsRoute,
} from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/notifications/route";
import { POST as upsertProdProfileRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/product-profiles/route";
import { POST as upsertSvcProfileRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/service-profiles/route";
import { POST as createMethodRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/payment-methods/route";
import { POST as createProductRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/products/route";
import { POST as linkProfSvcRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/professional-links/route";
import { POST as createServiceRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/route";
import { POST as createStaffRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/team/route";
import { getDb } from "@/db";
import {
  account,
  auditEvents,
  commissionEntries,
  fiscalDocuments,
  ledgerEntries,
  memberships,
  roleAssignments,
  stockMovements,
  user,
} from "@/db/schema";
import { getAuth } from "@/modules/auth/auth";
import { bootstrapInitialTenant } from "@/modules/bootstrap/service";
import {
  extractCookieHeaderFromSetCookie,
  resetAndMigrateTestDatabase,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";
import { generateSyntheticA1Pfx } from "./certificate-parser";
import { fiscalSimulator } from "./simulator";
import { processPendingFiscalJobsBatch } from "./worker";

function jsonReq(
  url: string,
  method: string,
  cookie: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Request {
  return new Request(url, {
    method,
    headers: {
      "content-type": "application/json",
      cookie,
      ...(extraHeaders ?? {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function signIn(email: string, password: string): Promise<string> {
  const res = await getAuth().api.signInEmail({
    body: { email, password },
    asResponse: true,
  });
  return extractCookieHeaderFromSetCookie(res.headers);
}

async function createScopedUser(params: {
  name: string;
  email: string;
  password: string;
  organizationId: string;
  locationId: string;
  roleCode: "gestor" | "recepcionista";
  grantedByUserId: string;
}) {
  const db = getDb();
  const userId = crypto.randomUUID();
  const now = new Date();
  const hash = await hashPassword(params.password);
  await db.insert(user).values({
    id: userId,
    name: params.name,
    email: params.email,
    emailVerified: true,
    accountStatus: "active",
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(account).values({
    id: crypto.randomUUID(),
    accountId: userId,
    providerId: "credential",
    userId,
    password: hash,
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
    grantedByUserId: params.grantedByUserId,
  });
  return { userId, cookie: await signIn(params.email, params.password) };
}

describe("Plano 04G.5 — E2E Central Fiscal, Toast Persistente/Dedupe, Correção + Reprocessamento sem Duplicar Efeitos, Downloads Auditados e RBAC", () => {
  const origAutoDispatch = process.env.FISCAL_DISABLE_AUTO_DISPATCH;
  const origCronSecret = process.env.CRON_SECRET;

  beforeAll(async () => {
    process.env.FISCAL_DISABLE_AUTO_DISPATCH = "true";
    process.env.CRON_SECRET = "test-cron-secret-04g5";
    await resetAndMigrateTestDatabase();
  });

  afterAll(() => {
    if (origAutoDispatch === undefined) {
      delete process.env.FISCAL_DISABLE_AUTO_DISPATCH;
    } else {
      process.env.FISCAL_DISABLE_AUTO_DISPATCH = origAutoDispatch;
    }
    if (origCronSecret === undefined) {
      delete process.env.CRON_SECRET;
    } else {
      process.env.CRON_SECRET = origCronSecret;
    }
  });

  beforeEach(async () => {
    await truncateOperationalTables();
    fiscalSimulator.reset();
  });

  it("executa ciclo completo comanda mista -> 1 autorizada + 1 pendente -> correção e reprocessamento sem duplicar venda/estoque -> downloads auditados -> RBAC & multi-tenant -> cancelamento", async () => {
    const salonA = await bootstrapInitialTenant({
      ownerName: "Owner E2E A",
      ownerEmail: "ownere2ea@salon.test",
      ownerPassword: "StrongPassword#2026",
      organizationName: "Salão E2E A",
      organizationSlug: "salao-e2e-a",
      locationName: "Matriz",
      locationSlug: "matriz",
      locationTimezone: "America/Cuiaba",
    });
    await bootstrapInitialTenant({
      ownerName: "Owner E2E B",
      ownerEmail: "ownere2eb@salon.test",
      ownerPassword: "StrongPassword#2026",
      organizationName: "Salão E2E B",
      organizationSlug: "salao-e2e-b",
      locationName: "Centro",
      locationSlug: "centro",
      locationTimezone: "America/Cuiaba",
    });

    const ownerACookie = await signIn("ownere2ea@salon.test", "StrongPassword#2026");
    const ownerBCookie = await signIn("ownere2eb@salon.test", "StrongPassword#2026");

    const recepA = await createScopedUser({
      name: "Recepção E2E",
      email: "recepe2ea@salon.test",
      password: "StrongPassword#2026",
      organizationId: salonA.organizationId,
      locationId: salonA.locationId,
      roleCode: "recepcionista",
      grantedByUserId: salonA.ownerUserId,
    });

    const locA = {
      params: Promise.resolve({
        organizationSlug: "salao-e2e-a",
        locationSlug: "matriz",
      }),
    };

    // Financeiro + PIX + Equipe + Serviço + Produto (SEM perfil fiscal inicialmente!)
    await createAccountRoute(
      jsonReq("http://localhost/api/fa", "POST", ownerACookie, {
        name: "Banco PIX",
        accountType: "bank_account",
      }),
      locA,
    );
    const pixMethodId = (
      await (
        await createMethodRoute(
          jsonReq("http://localhost/api/pm", "POST", ownerACookie, {
            name: "PIX",
            methodType: "pix",
            destinationLabel: "Banco PIX",
          }),
          locA,
        )
      ).json()
    ).method.id as string;

    const profId = (
      await (
        await createStaffRoute(
          jsonReq("http://localhost/api/team", "POST", ownerACookie, {
            fullName: "Camila E2E",
            phone: "(65) 99555-1100",
            jobTitle: "Cabeleireira",
            isProfessional: true,
            displayName: "Camila",
            specialty: "Escova",
            colorToken: "terracotta",
            acceptsBookings: true,
            locationIds: [salonA.locationId],
          }),
          locA,
        )
      ).json()
    ).professional.id as string;

    const svcId = (
      await (
        await createServiceRoute(
          jsonReq("http://localhost/api/svc", "POST", ownerACookie, {
            name: "Escova E2E",
            durationMinutes: 60,
            priceCents: 11000,
            bookable: true,
          }),
          locA,
        )
      ).json()
    ).id as string;

    await linkProfSvcRoute(
      jsonReq("http://localhost/api/ps", "POST", ownerACookie, {
        professionalProfileId: profId,
        serviceId: svcId,
        enabled: true,
      }),
      locA,
    );

    const prodId = (
      await (
        await createProductRoute(
          jsonReq("http://localhost/api/p", "POST", ownerACookie, {
            name: "Leave-in E2E",
            sku: "LEAVE-E2E",
            priceCents: 7500,
            referenceCostCents: 3000,
            initialStockQty: "10",
          }),
          locA,
        )
      ).json()
    ).product.id as string;

    const customerId = (
      await (
        await createCustomerRoute(
          jsonReq("http://localhost/api/c", "POST", ownerACookie, {
            fullName: "Sofia Cliente",
            phone: "(65) 99555-1101",
          }),
          locA,
        )
      ).json()
    ).customer.id as string;

    // Emissor + Certificado A1 + Perfil de Serviço (produto deliberadamente SEM perfil fiscal!)
    const issuer = (
      await (
        await createIssuerRoute(
          jsonReq("http://localhost/api/fi", "POST", ownerACookie, {
            cnpj: "66.777.888/0001-55",
            legalName: "SALAO E2E A LTDA",
            postalCode: "78005100",
            street: "Av. Isaac Póvoas",
            number: "300",
            neighborhood: "Centro",
            city: "Cuiabá",
            uf: "MT",
            ibgeMunicipalityCode: "5103403",
            municipalRegistration: "112233",
            stateRegistration: "131122334",
            cnae: "9602501",
            taxRegime: "simples_nacional",
          }),
          locA,
        )
      ).json()
    ).issuer as { id: string; version: number };

    const synth = generateSyntheticA1Pfx({
      cnpj: "66777888000155",
      legalName: "SALAO E2E A LTDA",
      password: "E2ECert#2026",
    });
    const issuerParams = {
      params: Promise.resolve({
        organizationSlug: "salao-e2e-a",
        locationSlug: "matriz",
        issuerId: issuer.id,
      }),
    };
    await uploadCertRoute(
      jsonReq("http://localhost/api/cert", "POST", ownerACookie, {
        pfxBase64: synth.pfxBuffer.toString("base64"),
        password: "E2ECert#2026",
      }),
      issuerParams,
    );
    await updateIssuerRoute(
      jsonReq("http://localhost/api/fi/id", "PATCH", ownerACookie, {
        expectedVersion: issuer.version,
        emissionEnabled: true,
        nfseEnabled: true,
        nfseEnvironment: "homologacao",
        nfseProviderMode: "simulator",
        merchandiseModel: "65",
        nfce65Enabled: true,
        merchandiseEnvironment: "homologacao",
        merchandiseProviderMode: "simulator",
        nfceCscId: "000001",
        nfceCscToken: "SIM-CSC-E2E",
      }),
      issuerParams,
    );
    await upsertSvcProfileRoute(
      jsonReq("http://localhost/api/fsp", "POST", ownerACookie, {
        issuerId: issuer.id,
        name: "Cabeleireiro Padrão",
        catalogVersion: "LC116-2026",
        catalogSource: "Portal Nacional NFS-e",
        effectiveFrom: "2026-01-01",
        cnae: "9602501",
        cTribNac: "060101",
        issRateBps: 200,
      }),
      locA,
    );

    // Recepcionista abre comanda mista, lança serviço + produto, recebe PIX e fecha
    const cmd = (
      await (
        await openCommandRoute(
          jsonReq("http://localhost/api/cmd", "POST", recepA.cookie, {
            customerProfileId: customerId,
          }),
          locA,
        )
      ).json()
    ).command as { id: string; version: number };
    const cmdParams = {
      params: Promise.resolve({
        organizationSlug: "salao-e2e-a",
        locationSlug: "matriz",
        commandId: cmd.id,
      }),
    };
    const v1 = (
      await (
        await addItemRoute(
          jsonReq("http://localhost/api/i", "POST", recepA.cookie, {
            expectedVersion: cmd.version,
            itemType: "service",
            serviceId: svcId,
            professionalProfileId: profId,
            quantity: 1,
          }),
          cmdParams,
        )
      ).json()
    ).command as { version: number };
    const v2 = (
      await (
        await addItemRoute(
          jsonReq("http://localhost/api/i", "POST", recepA.cookie, {
            expectedVersion: v1.version,
            itemType: "product",
            productId: prodId,
            quantity: 1,
          }),
          cmdParams,
        )
      ).json()
    ).command as { version: number; netTotalCents: number };
    const vPay = (await (
      await recordPaymentRoute(
        jsonReq("http://localhost/api/p", "POST", recepA.cookie, {
          expectedCommandVersion: v2.version,
          paymentMethodId: pixMethodId,
          appliedAmountCents: v2.netTotalCents,
        }),
        cmdParams,
      )
    ).json()) as { commandVersion: number };

    const closeRes = await closeCheckoutRoute(
      jsonReq("http://localhost/api/close", "POST", recepA.cookie, {
        expectedCommandVersion: vPay.commandVersion,
        checkoutIdempotencyKey: "chk-e2e-04g5-1",
      }),
      cmdParams,
    );
    expect(closeRes.status).toBe(200);

    // Cron protegido rejeita sem Bearer correto (401) e processa fila quando autorizado (200)
    const badCron = await cronReconcileRoute(
      new Request("http://localhost/api/cron/fiscal-reconcile", {
        method: "POST",
        headers: { authorization: "Bearer wrong" },
      }),
    );
    expect(badCron.status).toBe(401);

    const okCron = await cronReconcileRoute(
      new Request("http://localhost/api/cron/fiscal-reconcile", {
        method: "POST",
        headers: { authorization: "Bearer test-cron-secret-04g5" },
      }),
    );
    expect(okCron.status).toBe(200);

    // Verifica resultado parcial: NFS-e autorizada e NFC-e 65 rejected_fixable (sem NCM)!
    const listRes = await listDocsRoute(
      jsonReq("http://localhost/api/fiscal/documents", "GET", ownerACookie),
      locA,
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      documents: Array<{
        id: string;
        documentType: string;
        officialStatus: string;
        rejectionCode: string | null;
      }>;
    };
    const nfseDoc = listBody.documents.find((d) => d.documentType === "nfse")!;
    const nfceDoc = listBody.documents.find((d) => d.documentType === "nfce_65")!;
    expect(nfseDoc.officialStatus).toBe("authorized");
    expect(nfceDoc.officialStatus).toBe("rejected_fixable");
    expect(nfceDoc.rejectionCode).toBe("FISCAL_PRODUCT_PROFILE_MISSING");

    // Polling de notificações persistentes da recepção + dedupe via PATCH ack
    const pollRes1 = await pollNotifsRoute(
      jsonReq(
        `http://localhost/api/fiscal/notifications?commandId=${cmd.id}`,
        "GET",
        recepA.cookie,
      ),
      locA,
    );
    expect(pollRes1.status).toBe(200);
    const poll1 = (await pollRes1.json()) as {
      notifications: Array<{
        id: string;
        toastDisplayedAt: string | null;
        actionHref: string;
      }>;
      commandDocuments: Array<{ id: string; documentType: string }>;
    };
    expect(poll1.notifications.length).toBeGreaterThanOrEqual(2);
    expect(poll1.commandDocuments).toHaveLength(2);
    // Recepção sem acesso à Central Fiscal recebe links direcionados para a comanda (nunca /fiscal)!
    expect(
      poll1.notifications.every((n) => n.actionHref.includes(`/comandas/${cmd.id}`)),
    ).toBe(true);

    const ackRes = await ackNotifsRoute(
      jsonReq("http://localhost/api/fiscal/notifications", "PATCH", recepA.cookie, {
        notificationIds: poll1.notifications.map((n) => n.id),
        markToastDisplayed: true,
        markRead: false,
      }),
      locA,
    );
    expect(ackRes.status).toBe(200);

    const poll2 = (await (
      await pollNotifsRoute(
        jsonReq("http://localhost/api/fiscal/notifications", "GET", recepA.cookie),
        locA,
      )
    ).json()) as {
      notifications: Array<{ id: string; toastDisplayedAt: string | null; readAt: string | null }>;
    };
    // Toast já exibido (sem duplicação entre abas/reload), mas ainda não lido!
    expect(poll2.notifications.every((n) => n.toastDisplayedAt !== null)).toBe(true);
    expect(poll2.notifications.every((n) => n.readAt === null)).toBe(true);

    // RBAC: Recepcionista NÃO pode listar Central Fiscal, nem reprocessar, nem cancelar, nem baixar dps_xml técnico!
    expect(
      (
        await listDocsRoute(
          jsonReq("http://localhost/api/fiscal/documents", "GET", recepA.cookie),
          locA,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await reprocessDocRoute(
          jsonReq("http://localhost/api/reproc", "POST", recepA.cookie),
          {
            params: Promise.resolve({
              organizationSlug: "salao-e2e-a",
              locationSlug: "matriz",
              documentId: nfceDoc.id,
            }),
          },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await downloadArtifactRoute(
          jsonReq("http://localhost/api/dl", "GET", recepA.cookie),
          {
            params: Promise.resolve({
              organizationSlug: "salao-e2e-a",
              locationSlug: "matriz",
              documentId: nfseDoc.id,
              artifactKind: "dps_xml",
            }),
          },
        )
      ).status,
    ).toBe(403);

    // Recepcionista PODE baixar DANFSe PDF da comanda da sua unidade (download auditado!)
    const recepPdfRes = await downloadArtifactRoute(
      jsonReq("http://localhost/api/dl", "GET", recepA.cookie),
      {
        params: Promise.resolve({
          organizationSlug: "salao-e2e-a",
          locationSlug: "matriz",
          documentId: nfseDoc.id,
          artifactKind: "danfse_pdf",
        }),
      },
    );
    expect(recepPdfRes.status).toBe(200);
    expect(recepPdfRes.headers.get("cache-control")).toContain("no-store");
    const pdfBuf = Buffer.from(await recepPdfRes.arrayBuffer());
    expect(pdfBuf.subarray(0, 5).toString("ascii")).toBe("%PDF-");

    // Multi-tenant: Owner do Salão B recebe 403 ao tentar acessar docs/artefatos do Salão A!
    expect(
      (
        await downloadArtifactRoute(
          jsonReq("http://localhost/api/dl", "GET", ownerBCookie),
          {
            params: Promise.resolve({
              organizationSlug: "salao-e2e-a",
              locationSlug: "matriz",
              documentId: nfseDoc.id,
              artifactKind: "danfse_pdf",
            }),
          },
        )
      ).status,
    ).toBe(403);

    // Captura invariantes comerciais ANTES de corrigir e reprocessar a NFC-e 65
    const db = getDb();
    const ledgerBefore = await db
      .select({ id: ledgerEntries.id })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.commandId, cmd.id));
    const stockBefore = await db
      .select({ id: stockMovements.id })
      .from(stockMovements)
      .where(eq(stockMovements.commandId, cmd.id));
    const commBefore = await db
      .select({ id: commissionEntries.id })
      .from(commissionEntries)
      .where(eq(commissionEntries.commandId, cmd.id));

    // Gestor/Owner corrige classificação fiscal do produto e reprocessa SOMENTE a NFC-e rejeitada!
    const upProd = await upsertProdProfileRoute(
      jsonReq("http://localhost/api/fpp", "POST", ownerACookie, {
        productId: prodId,
        ncm: "33059000",
        cfopInternal: "5102",
        cfopInterstate: "6102",
        csosn: "102",
        catalogVersion: "TIPI-2026",
        effectiveFrom: "2026-01-01",
      }),
      locA,
    );
    expect(upProd.status).toBe(200);

    const reprocRes = await reprocessDocRoute(
      jsonReq("http://localhost/api/reproc", "POST", ownerACookie),
      {
        params: Promise.resolve({
          organizationSlug: "salao-e2e-a",
          locationSlug: "matriz",
          documentId: nfceDoc.id,
        }),
      },
    );
    expect(reprocRes.status).toBe(200);

    await processPendingFiscalJobsBatch({
      workerId: "w-e2e-reproc",
      maxJobs: 5,
      organizationId: salonA.organizationId,
    });

    const [nfceAfter] = await db
      .select()
      .from(fiscalDocuments)
      .where(eq(fiscalDocuments.id, nfceDoc.id));
    expect(nfceAfter!.officialStatus).toBe("authorized");
    expect(nfceAfter!.pdfStatus).toBe("ready");

    // Invariantes comerciais 100% preservados após reprocessamento!
    expect(
      await db
        .select({ id: ledgerEntries.id })
        .from(ledgerEntries)
        .where(eq(ledgerEntries.commandId, cmd.id)),
    ).toHaveLength(ledgerBefore.length);
    expect(
      await db
        .select({ id: stockMovements.id })
        .from(stockMovements)
        .where(eq(stockMovements.commandId, cmd.id)),
    ).toHaveLength(stockBefore.length);
    expect(
      await db
        .select({ id: commissionEntries.id })
        .from(commissionEntries)
        .where(eq(commissionEntries.commandId, cmd.id)),
    ).toHaveLength(commBefore.length);

    // Cancelamento formal: rejeita justificativa curta (<15 chars) e homologa justificativa válida
    const badCancel = await cancelDocRoute(
      jsonReq("http://localhost/api/cancel", "POST", ownerACookie, {
        reason: "curto",
      }),
      {
        params: Promise.resolve({
          organizationSlug: "salao-e2e-a",
          locationSlug: "matriz",
          documentId: nfseDoc.id,
        }),
      },
    );
    expect(badCancel.status).toBe(400);

    const okCancel = await cancelDocRoute(
      jsonReq("http://localhost/api/cancel", "POST", ownerACookie, {
        reason: "Cancelamento formal solicitado em homologação E2E 04G.5.",
      }),
      {
        params: Promise.resolve({
          organizationSlug: "salao-e2e-a",
          locationSlug: "matriz",
          documentId: nfseDoc.id,
        }),
      },
    );
    expect(okCancel.status).toBe(200);

    await processPendingFiscalJobsBatch({
      workerId: "w-e2e-cancel",
      maxJobs: 5,
      organizationId: salonA.organizationId,
    });

    const [nfseCancelled] = await db
      .select()
      .from(fiscalDocuments)
      .where(eq(fiscalDocuments.id, nfseDoc.id));
    expect(nfseCancelled!.officialStatus).toBe("cancelled");

    // Auditoria de download registrada no banco!
    const dlAudits = await db
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.organizationId, salonA.organizationId),
          eq(auditEvents.action, "fiscal.artifact_downloaded"),
        ),
      );
    expect(dlAudits.length).toBeGreaterThanOrEqual(1);
  });
});

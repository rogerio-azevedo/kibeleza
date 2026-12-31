import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as closeCheckoutRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/checkout/route";
import { POST as addItemRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/items/route";
import { POST as recordPaymentRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/payments/route";
import { POST as openCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/route";
import { POST as createCustomerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/customers/route";
import { POST as createAccountRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/accounts/route";
import { POST as uploadCertRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/issuers/[issuerId]/certificate/route";
import { PATCH as updateIssuerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/issuers/[issuerId]/route";
import { POST as createIssuerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/issuers/route";
import { POST as upsertProdProfileRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/product-profiles/route";
import { POST as upsertSvcProfileRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/service-profiles/route";
import { POST as createMethodRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/payment-methods/route";
import { POST as createProductRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/products/route";
import { POST as linkProfSvcRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/professional-links/route";
import { POST as createServiceRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/route";
import { POST as createStaffRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/team/route";
import { getDb } from "@/db";
import {
  commissionEntries,
  fiscalArtifacts,
  fiscalDocuments,
  fiscalJobs,
  fiscalNotifications,
  ledgerEntries,
  stockMovements,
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
import {
  claimNextFiscalJob,
  executeClaimedFiscalJob,
  processPendingFiscalJobsBatch,
} from "./worker";

function jsonReq(
  url: string,
  method: string,
  cookie: string,
  body?: unknown,
): Request {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json", cookie },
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

describe("Plano 04G.2 — Outbox no checkout, fila durável, concorrência, lease expirada, conciliação e invariantes comerciais", () => {
  const origAutoDispatch = process.env.FISCAL_DISABLE_AUTO_DISPATCH;

  beforeAll(async () => {
    process.env.FISCAL_DISABLE_AUTO_DISPATCH = "true";
    await resetAndMigrateTestDatabase();
  });

  afterAll(() => {
    if (origAutoDispatch === undefined) {
      delete process.env.FISCAL_DISABLE_AUTO_DISPATCH;
    } else {
      process.env.FISCAL_DISABLE_AUTO_DISPATCH = origAutoDispatch;
    }
  });

  beforeEach(async () => {
    await truncateOperationalTables();
    fiscalSimulator.reset();
  });

  async function setupMixedFiscalSalon() {
    const boot = await bootstrapInitialTenant({
      ownerName: "Owner Queue",
      ownerEmail: "ownerq@salon.test",
      ownerPassword: "StrongPassword#2026",
      organizationName: "Salão Queue Demo",
      organizationSlug: "salao-queue",
      locationName: "Matriz",
      locationSlug: "matriz",
      locationTimezone: "America/Cuiaba",
    });
    const cookie = await signIn("ownerq@salon.test", "StrongPassword#2026");
    const locParams = {
      params: Promise.resolve({
        organizationSlug: "salao-queue",
        locationSlug: "matriz",
      }),
    };

    // Financeiro + PIX
    await createAccountRoute(
      jsonReq("http://localhost/api/fa", "POST", cookie, {
        name: "Banco PIX",
        accountType: "bank_account",
      }),
      locParams,
    );
    const pixMethodId = (
      await (
        await createMethodRoute(
          jsonReq("http://localhost/api/pm", "POST", cookie, {
            name: "PIX",
            methodType: "pix",
            destinationLabel: "Banco PIX",
          }),
          locParams,
        )
      ).json()
    ).method.id as string;

    // Profissional + Serviço + Produto com estoque
    const staffRes = await createStaffRoute(
      jsonReq("http://localhost/api/team", "POST", cookie, {
        fullName: "Profissional Queue",
        phone: "(65) 99000-7701",
        jobTitle: "Cabeleireira",
        isProfessional: true,
        displayName: "Prof Queue",
        specialty: "Escova",
        colorToken: "terracotta",
        acceptsBookings: true,
        locationIds: [boot.locationId],
      }),
      locParams,
    );
    const staffBody = (await staffRes.json()) as {
      professional: { id: string };
    };
    const profId = staffBody.professional.id;

    const svcRes = await createServiceRoute(
      jsonReq("http://localhost/api/svc", "POST", cookie, {
        name: "Escova Modelada",
        durationMinutes: 60,
        priceCents: 12000,
        bookable: true,
      }),
      locParams,
    );
    const svcId = ((await svcRes.json()) as { id: string }).id;

    await linkProfSvcRoute(
      jsonReq("http://localhost/api/ps", "POST", cookie, {
        professionalProfileId: profId,
        serviceId: svcId,
        enabled: true,
      }),
      locParams,
    );

    const prodRes = await createProductRoute(
      jsonReq("http://localhost/api/p", "POST", cookie, {
        name: "Shampoo Brilho",
        sku: "SHAMP-Q1",
        priceCents: 8000,
        referenceCostCents: 3500,
        initialStockQty: "20",
      }),
      locParams,
    );
    const prodId = ((await prodRes.json()) as { product: { id: string } }).product.id;

    const customerId = (
      await (
        await createCustomerRoute(
          jsonReq("http://localhost/api/c", "POST", cookie, {
            fullName: "Cliente Queue",
            phone: "(65) 99000-7702",
          }),
          locParams,
        )
      ).json()
    ).customer.id as string;

    // Emissor + certificado A1 sintético + perfis fiscais + ativação em homologação simulada
    const issuerRes = await createIssuerRoute(
      jsonReq("http://localhost/api/fi", "POST", cookie, {
        cnpj: "33.444.555/0001-22",
        legalName: "SALAO QUEUE DEMO LTDA",
        postalCode: "78005100",
        street: "Av. do CPA",
        number: "200",
        neighborhood: "Centro",
        city: "Cuiabá",
        uf: "MT",
        ibgeMunicipalityCode: "5103403",
        municipalRegistration: "554433",
        stateRegistration: "131234567",
        cnae: "9602501",
        taxRegime: "simples_nacional",
      }),
      locParams,
    );
    const issuer = ((await issuerRes.json()) as {
      issuer: { id: string; version: number };
    }).issuer;

    const synth = generateSyntheticA1Pfx({
      cnpj: "33444555000122",
      legalName: "SALAO QUEUE DEMO LTDA",
      password: "QueueCert#2026",
    });
    const issuerParams = {
      params: Promise.resolve({
        organizationSlug: "salao-queue",
        locationSlug: "matriz",
        issuerId: issuer.id,
      }),
    };
    await uploadCertRoute(
      jsonReq("http://localhost/api/cert", "POST", cookie, {
        pfxBase64: synth.pfxBuffer.toString("base64"),
        password: "QueueCert#2026",
      }),
      issuerParams,
    );

    await updateIssuerRoute(
      jsonReq("http://localhost/api/fi/id", "PATCH", cookie, {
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
        nfceCscToken: "SIMULATED-CSC-TOKEN-65",
      }),
      issuerParams,
    );

    await upsertSvcProfileRoute(
      jsonReq("http://localhost/api/fsp", "POST", cookie, {
        issuerId: issuer.id,
        name: "Cabeleireiro Padrão",
        catalogVersion: "LC116-2026",
        catalogSource: "Portal Nacional NFS-e",
        effectiveFrom: "2026-01-01",
        cnae: "9602501",
        cTribNac: "060101",
        issRateBps: 200,
      }),
      locParams,
    );

    await upsertProdProfileRoute(
      jsonReq("http://localhost/api/fpp", "POST", cookie, {
        productId: prodId,
        ncm: "33051000",
        cfopInternal: "5102",
        cfopInterstate: "6102",
        csosn: "102",
        catalogVersion: "TIPI-2026",
        effectiveFrom: "2026-01-01",
      }),
      locParams,
    );

    const openAndCloseMixedCommand = async (idemKey: string) => {
      const cmd = (
        await (
          await openCommandRoute(
            jsonReq("http://localhost/api/cmd", "POST", cookie, {
              customerProfileId: customerId,
            }),
            locParams,
          )
        ).json()
      ).command as { id: string; version: number };

      const cmdParams = {
        params: Promise.resolve({
          organizationSlug: "salao-queue",
          locationSlug: "matriz",
          commandId: cmd.id,
        }),
      };

      const afterSvc = (
        await (
          await addItemRoute(
            jsonReq("http://localhost/api/i", "POST", cookie, {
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

      const afterProd = (
        await (
          await addItemRoute(
            jsonReq("http://localhost/api/i", "POST", cookie, {
              expectedVersion: afterSvc.version,
              itemType: "product",
              productId: prodId,
              quantity: 1,
            }),
            cmdParams,
          )
        ).json()
      ).command as { version: number; netTotalCents: number };

      const afterPay = (await (
        await recordPaymentRoute(
          jsonReq("http://localhost/api/p", "POST", cookie, {
            expectedCommandVersion: afterProd.version,
            paymentMethodId: pixMethodId,
            appliedAmountCents: afterProd.netTotalCents,
          }),
          cmdParams,
        )
      ).json()) as { commandVersion: number };

      const closeRes = await closeCheckoutRoute(
        jsonReq("http://localhost/api/close", "POST", cookie, {
          expectedCommandVersion: afterPay.commandVersion,
          checkoutIdempotencyKey: idemKey,
        }),
        cmdParams,
      );
      expect(closeRes.status).toBe(200);
      return { commandId: cmd.id, cmdParams, versionBeforeClose: afterPay.commandVersion };
    };

    return { boot, cookie, locParams, openAndCloseMixedCommand };
  }

  it("enfileira 2 documentos no checkout sem duplicar no retry, processa 2 workers concorrentes, gera resultado parcial (1/2) e mantém caixa/estoque/comissão invariantes", async () => {
    const env = await setupMixedFiscalSalon();
    const db = getDb();

    const closed = await env.openAndCloseMixedCommand("chk-mixed-1");

    // Retry idempotente do checkout NÃO cria 3º/4º documento nem duplica efeitos!
    const retryRes = await closeCheckoutRoute(
      jsonReq("http://localhost/api/close", "POST", env.cookie, {
        expectedCommandVersion: closed.versionBeforeClose,
        checkoutIdempotencyKey: "chk-mixed-1",
      }),
      closed.cmdParams,
    );
    expect(retryRes.status).toBe(200);

    const docs = await db
      .select()
      .from(fiscalDocuments)
      .where(eq(fiscalDocuments.commandId, closed.commandId));
    expect(docs).toHaveLength(2);
    expect(docs.map((d) => d.documentType).sort()).toEqual(["nfce_65", "nfse"]);

    // Captura invariantes comerciais ANTES do worker fiscal rodar
    const ledgerBefore = await db
      .select({ id: ledgerEntries.id })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.commandId, closed.commandId));
    const stockBefore = await db
      .select({ id: stockMovements.id })
      .from(stockMovements)
      .where(eq(stockMovements.commandId, closed.commandId));
    const commBefore = await db
      .select({ id: commissionEntries.id })
      .from(commissionEntries)
      .where(eq(commissionEntries.commandId, closed.commandId));
    expect(ledgerBefore).toHaveLength(1);
    expect(stockBefore).toHaveLength(1);

    // Programa cenário parcial: NFS-e autoriza, NFC-e rejeita (erro corrigível)
    fiscalSimulator.enqueueForDocumentType("nfse", { type: "authorize" });
    fiscalSimulator.enqueueForDocumentType("nfce_65", {
      type: "reject_fixable",
      code: "225",
      message: "Falha simulada corrigível no produto.",
    });

    // Dois workers reivindicam concorrentemente os 2 jobs (SKIP LOCKED garante zero duplicidade!)
    const [claim1, claim2] = await Promise.all([
      claimNextFiscalJob({ workerId: "worker-A", organizationId: env.boot.organizationId }),
      claimNextFiscalJob({ workerId: "worker-B", organizationId: env.boot.organizationId }),
    ]);
    expect(claim1).not.toBeNull();
    expect(claim2).not.toBeNull();
    expect(claim1!.id).not.toBe(claim2!.id);

    // Um 3º worker não encontra nada pendente
    const claim3 = await claimNextFiscalJob({
      workerId: "worker-C",
      organizationId: env.boot.organizationId,
    });
    expect(claim3).toBeNull();

    await executeClaimedFiscalJob(claim1!, "worker-A");
    await executeClaimedFiscalJob(claim2!, "worker-B");

    const docsAfter = await db
      .select()
      .from(fiscalDocuments)
      .where(eq(fiscalDocuments.commandId, closed.commandId));
    const nfseDoc = docsAfter.find((d) => d.documentType === "nfse")!;
    const nfceDoc = docsAfter.find((d) => d.documentType === "nfce_65")!;

    expect(nfseDoc.officialStatus).toBe("authorized");
    expect(nfseDoc.pdfStatus).toBe("ready");
    expect(nfceDoc.officialStatus).toBe("rejected_fixable");
    expect(nfceDoc.rejectionCode).toBe("225");

    // Rejeição funcional NÃO agenda retry infinito
    const nfceJobs = await db
      .select()
      .from(fiscalJobs)
      .where(eq(fiscalJobs.fiscalDocumentId, nfceDoc.id));
    expect(nfceJobs).toHaveLength(1);
    expect(nfceJobs[0]!.status).toBe("completed");

    // Notificação persistente de resultado parcial (1/2) registrada!
    const notifs = await db
      .select()
      .from(fiscalNotifications)
      .where(eq(fiscalNotifications.commandId, closed.commandId));
    expect(notifs.some((n) => n.title.includes("(1/2)"))).toBe(true);

    // Invariantes comerciais 100% intactos!
    const ledgerAfter = await db
      .select({ id: ledgerEntries.id })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.commandId, closed.commandId));
    const stockAfter = await db
      .select({ id: stockMovements.id })
      .from(stockMovements)
      .where(eq(stockMovements.commandId, closed.commandId));
    const commAfter = await db
      .select({ id: commissionEntries.id })
      .from(commissionEntries)
      .where(eq(commissionEntries.commandId, closed.commandId));
    expect(ledgerAfter).toHaveLength(ledgerBefore.length);
    expect(stockAfter).toHaveLength(stockBefore.length);
    expect(commAfter).toHaveLength(commBefore.length);
  });

  it("recupera autorização perdida via conciliação sem renumerar, recupera lease expirada após crash e regenera PDF falho sem retransmitir", async () => {
    const env = await setupMixedFiscalSalon();
    const db = getDb();

    const closed = await env.openAndCloseMixedCommand("chk-recovery-1");
    const docs = await db
      .select()
      .from(fiscalDocuments)
      .where(eq(fiscalDocuments.commandId, closed.commandId));
    const nfseDoc = docs.find((d) => d.documentType === "nfse")!;
    const nfceDoc = docs.find((d) => d.documentType === "nfce_65")!;

    // 1) NFS-e: simula resposta perdida APÓS autoridade autorizar!
    fiscalSimulator.enqueueForDocument(nfseDoc.id, {
      type: "lost_response_after_auth",
    });

    // 2) NFC-e: simula autorização com falha de PDF na 1ª tentativa!
    fiscalSimulator.enqueueForDocument(nfceDoc.id, {
      type: "pdf_fail_once",
    });

    // Simula crash de um worker na NFS-e: claim com lease já expirada -> 2º worker recupera!
    const crashedClaim = await claimNextFiscalJob({
      workerId: "crashed-worker",
      leaseSeconds: -5,
      fiscalDocumentId: nfseDoc.id,
    });
    expect(crashedClaim).not.toBeNull();

    // Outro worker reivindica a lease expirada e executa (recebe lost_response -> enfileira reconcile)
    const recoveredClaim = await claimNextFiscalJob({
      workerId: "recovery-worker",
      fiscalDocumentId: nfseDoc.id,
    });
    expect(recoveredClaim).not.toBeNull();
    expect(recoveredClaim!.id).toBe(crashedClaim!.id);
    const res1 = await executeClaimedFiscalJob(recoveredClaim!, "recovery-worker");
    expect(res1.outcome).toBe("reconciliation_enqueued");

    const [nfseMid] = await db
      .select()
      .from(fiscalDocuments)
      .where(eq(fiscalDocuments.id, nfseDoc.id));
    expect(nfseMid!.processingStatus).toBe("reconciliation_required");
    expect(nfseMid!.officialStatus).toBe("pending"); // Nunca virou rejeição!
    const reservedNumberBeforeReconcile = nfseMid!.documentNumber;
    expect(reservedNumberBeforeReconcile).toBe(1);

    // Roda batch: executa reconcile da NFS-e (recupera autorização sem renumerar!) + emit da NFC-e (autoriza com pdf_status='failed') + regenerate_pdf da NFC-e!
    await processPendingFiscalJobsBatch({
      workerId: "batch-worker",
      maxJobs: 10,
      organizationId: env.boot.organizationId,
    });

    const [nfseFinal] = await db
      .select()
      .from(fiscalDocuments)
      .where(eq(fiscalDocuments.id, nfseDoc.id));
    expect(nfseFinal!.officialStatus).toBe("authorized");
    expect(nfseFinal!.documentNumber).toBe(reservedNumberBeforeReconcile); // MESMO número!
    expect(nfseFinal!.protocolNumber).toBeTruthy();

    const [nfceFinal] = await db
      .select()
      .from(fiscalDocuments)
      .where(eq(fiscalDocuments.id, nfceDoc.id));
    expect(nfceFinal!.officialStatus).toBe("authorized");
    expect(nfceFinal!.pdfStatus).toBe("ready");

    const nfceArtifacts = await db
      .select()
      .from(fiscalArtifacts)
      .where(
        and(
          eq(fiscalArtifacts.fiscalDocumentId, nfceDoc.id),
          eq(fiscalArtifacts.artifactKind, "danfe_nfce_65_pdf"),
        ),
      );
    expect(nfceArtifacts).toHaveLength(1);
  });

  it("aplica backoff em timeouts técnicos e encaminha para manual_review após atingir teto de tentativas", async () => {
    const env = await setupMixedFiscalSalon();
    const db = getDb();

    const closed = await env.openAndCloseMixedCommand("chk-timeout-1");
    const [nfseDoc] = await db
      .select()
      .from(fiscalDocuments)
      .where(
        and(
          eq(fiscalDocuments.commandId, closed.commandId),
          eq(fiscalDocuments.documentType, "nfse"),
        ),
      );

    // Reduz maxAttempts para 2 para testar teto deterministicamente
    await db
      .update(fiscalJobs)
      .set({ maxAttempts: 2 })
      .where(eq(fiscalJobs.fiscalDocumentId, nfseDoc!.id));

    fiscalSimulator.enqueueForDocument(nfseDoc!.id, { type: "timeout" });
    fiscalSimulator.enqueueForDocument(nfseDoc!.id, { type: "timeout" });

    // Tentativa 1 -> retry_scheduled
    const c1 = await claimNextFiscalJob({
      workerId: "w-timeout-1",
      fiscalDocumentId: nfseDoc!.id,
    });
    const r1 = await executeClaimedFiscalJob(c1!, "w-timeout-1");
    expect(r1.outcome).toBe("retry_scheduled");

    // Avança available_at para agora para executar tentativa 2
    await db
      .update(fiscalJobs)
      .set({ availableAt: new Date(Date.now() - 1000) })
      .where(eq(fiscalJobs.fiscalDocumentId, nfseDoc!.id));

    const c2 = await claimNextFiscalJob({
      workerId: "w-timeout-2",
      fiscalDocumentId: nfseDoc!.id,
    });
    const r2 = await executeClaimedFiscalJob(c2!, "w-timeout-2");
    expect(r2.outcome).toBe("manual_review");

    const [docAfter] = await db
      .select()
      .from(fiscalDocuments)
      .where(eq(fiscalDocuments.id, nfseDoc!.id));
    expect(docAfter!.processingStatus).toBe("manual_review");
    expect(docAfter!.officialStatus).toBe("pending"); // Timeout técnico NUNCA vira rejeição definitiva!
  });
});

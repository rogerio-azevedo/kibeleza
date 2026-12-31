import { eq } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as closeCheckoutRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/checkout/route";
import { POST as addItemRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/items/route";
import { POST as recordPaymentRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/payments/route";
import { PATCH as patchCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/route";
import { POST as openCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/route";
import { POST as createCustomerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/customers/route";
import { POST as createAccountRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/accounts/route";
import { POST as openCashSessionRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/cash-sessions/route";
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
import { fiscalArtifacts, fiscalDocuments } from "@/db/schema";
import { getAuth } from "@/modules/auth/auth";
import { bootstrapInitialTenant } from "@/modules/bootstrap/service";
import {
  extractCookieHeaderFromSetCookie,
  resetAndMigrateTestDatabase,
  truncateOperationalTables,
} from "@/tests/helpers/test-db";
import { validateNfeAccessKey } from "./adapters/nfe-access-key";
import { generateSyntheticA1Pfx } from "./certificate-parser";
import { fiscalSimulator } from "./simulator";
import { processPendingFiscalJobsBatch } from "./worker";
import { verifyFiscalXmlSignature } from "./xml-signer";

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

describe("Plano 04G.4 — Integração Mercadorias (NFC-e 65 varejo 80mm + NF-e 55 A4 destinatário completo + comanda mista)", () => {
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

  it("emite NFC-e 65 (80mm + QR v2) + NFS-e na comanda mista com pagamento dividido e troco, e também emite NF-e 55 (A4) quando política exigir modelo 55", async () => {
    const boot = await bootstrapInitialTenant({
      ownerName: "Owner Merch",
      ownerEmail: "ownermerch@salon.test",
      ownerPassword: "StrongPassword#2026",
      organizationName: "Salão Mercadorias Demo",
      organizationSlug: "salao-merch",
      locationName: "Matriz",
      locationSlug: "matriz",
      locationTimezone: "America/Cuiaba",
    });
    const cookie = await signIn("ownermerch@salon.test", "StrongPassword#2026");
    const locParams = {
      params: Promise.resolve({
        organizationSlug: "salao-merch",
        locationSlug: "matriz",
      }),
    };

    await createAccountRoute(
      jsonReq("http://localhost/api/fa", "POST", cookie, {
        name: "Banco PIX",
        accountType: "bank_account",
      }),
      locParams,
    );
    const cashAccId = (
      await (
        await createAccountRoute(
          jsonReq("http://localhost/api/fa", "POST", cookie, {
            name: "Gaveta Caixa",
            accountType: "cash_register",
            isDefaultCash: true,
          }),
          locParams,
        )
      ).json()
    ).account.id as string;

    const cashSessRes = await openCashSessionRoute(
      jsonReq("http://localhost/api/cs", "POST", cookie, {
        financialAccountId: cashAccId,
        openingFloatCents: 20000,
      }),
      locParams,
    );
    expect(cashSessRes.status).toBe(201);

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

    const cashMethodId = (
      await (
        await createMethodRoute(
          jsonReq("http://localhost/api/pm", "POST", cookie, {
            name: "Dinheiro",
            methodType: "cash",
            destinationLabel: "Gaveta Caixa",
          }),
          locParams,
        )
      ).json()
    ).method.id as string;

    const profId = (
      await (
        await createStaffRoute(
          jsonReq("http://localhost/api/team", "POST", cookie, {
            fullName: "Julia Hair",
            phone: "(65) 99222-3344",
            jobTitle: "Cabeleireira",
            isProfessional: true,
            displayName: "Julia",
            specialty: "Escova",
            colorToken: "terracotta",
            acceptsBookings: true,
            locationIds: [boot.locationId],
          }),
          locParams,
        )
      ).json()
    ).professional.id as string;

    const svcId = (
      await (
        await createServiceRoute(
          jsonReq("http://localhost/api/svc", "POST", cookie, {
            name: "Escova Express",
            durationMinutes: 45,
            priceCents: 9000,
            bookable: true,
          }),
          locParams,
        )
      ).json()
    ).id as string;

    await linkProfSvcRoute(
      jsonReq("http://localhost/api/ps", "POST", cookie, {
        professionalProfileId: profId,
        serviceId: svcId,
        enabled: true,
      }),
      locParams,
    );

    const prod1Id = (
      await (
        await createProductRoute(
          jsonReq("http://localhost/api/p", "POST", cookie, {
            name: "Óleo Capilar Argan",
            sku: "ARGAN-60",
            priceCents: 7000,
            referenceCostCents: 3000,
            initialStockQty: "15",
          }),
          locParams,
        )
      ).json()
    ).product.id as string;

    const prod2Id = (
      await (
        await createProductRoute(
          jsonReq("http://localhost/api/p", "POST", cookie, {
            name: "Protetor Térmico Spray",
            sku: "PROT-200",
            priceCents: 5000,
            referenceCostCents: 2000,
            initialStockQty: "15",
          }),
          locParams,
        )
      ).json()
    ).product.id as string;

    // Cliente sem endereço (para varejo NFC-e 65) + Cliente com CPF e endereço completo (para NF-e 55)
    const retailCustomerId = (
      await (
        await createCustomerRoute(
          jsonReq("http://localhost/api/c", "POST", cookie, {
            fullName: "Cliente Balcão",
            phone: "(65) 99222-3355",
          }),
          locParams,
        )
      ).json()
    ).customer.id as string;

    const fullCustomerId = (
      await (
        await createCustomerRoute(
          jsonReq("http://localhost/api/c", "POST", cookie, {
            fullName: "Fernanda Completo",
            phone: "(65) 99222-3366",
            cpf: "52998224725",
            address: {
              cep: "78005-200",
              street: "Rua Barão de Melgaço",
              number: "120",
              neighborhood: "Centro",
              city: "Cuiabá",
              state: "MT",
            },
          }),
          locParams,
        )
      ).json()
    ).customer.id as string;

    const issuer = (
      await (
        await createIssuerRoute(
          jsonReq("http://localhost/api/fi", "POST", cookie, {
            cnpj: "55.666.777/0001-44",
            legalName: "SALAO MERCADORIAS DEMO LTDA",
            tradeName: "Escovato Boutique",
            postalCode: "78005100",
            street: "Av. do CPA",
            number: "777",
            neighborhood: "Alvorada",
            city: "Cuiabá",
            uf: "MT",
            ibgeMunicipalityCode: "5103403",
            municipalRegistration: "334455",
            stateRegistration: "139876543",
            cnae: "9602501",
            taxRegime: "simples_nacional",
          }),
          locParams,
        )
      ).json()
    ).issuer as { id: string; version: number };

    const synth = generateSyntheticA1Pfx({
      cnpj: "55666777000144",
      legalName: "SALAO MERCADORIAS DEMO LTDA",
      password: "MerchInt#2026",
    });
    const issuerParams = {
      params: Promise.resolve({
        organizationSlug: "salao-merch",
        locationSlug: "matriz",
        issuerId: issuer.id,
      }),
    };
    await uploadCertRoute(
      jsonReq("http://localhost/api/cert", "POST", cookie, {
        pfxBase64: synth.pfxBuffer.toString("base64"),
        password: "MerchInt#2026",
      }),
      issuerParams,
    );

    const upd1 = (
      await (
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
            nfceCscToken: "SIM-CSC-MT-2026",
          }),
          issuerParams,
        )
      ).json()
    ).issuer as { version: number };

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
    for (const pid of [prod1Id, prod2Id]) {
      await upsertProdProfileRoute(
        jsonReq("http://localhost/api/fpp", "POST", cookie, {
          productId: pid,
          ncm: "33059000",
          cfopInternal: "5102",
          cfopInterstate: "6102",
          csosn: "102",
          catalogVersion: "TIPI-2026",
          effectiveFrom: "2026-01-01",
        }),
        locParams,
      );
    }

    // 1) COMANDA MISTA: 1 serviço (90) + 2 produtos (70 + 50) = 210, desconto global 10 = 200
    //    Pagamento dividido: PIX 120 + Dinheiro 100 (aplicado 80, troco 20)
    const cmd1 = (
      await (
        await openCommandRoute(
          jsonReq("http://localhost/api/cmd", "POST", cookie, {
            customerProfileId: retailCustomerId,
          }),
          locParams,
        )
      ).json()
    ).command as { id: string; version: number };
    const cmd1Params = {
      params: Promise.resolve({
        organizationSlug: "salao-merch",
        locationSlug: "matriz",
        commandId: cmd1.id,
      }),
    };

    const s1 = (
      await (
        await addItemRoute(
          jsonReq("http://localhost/api/i", "POST", cookie, {
            expectedVersion: cmd1.version,
            itemType: "service",
            serviceId: svcId,
            professionalProfileId: profId,
            quantity: 1,
          }),
          cmd1Params,
        )
      ).json()
    ).command as { version: number };
    const s2 = (
      await (
        await addItemRoute(
          jsonReq("http://localhost/api/i", "POST", cookie, {
            expectedVersion: s1.version,
            itemType: "product",
            productId: prod1Id,
            quantity: 1,
          }),
          cmd1Params,
        )
      ).json()
    ).command as { version: number };
    const s3 = (
      await (
        await addItemRoute(
          jsonReq("http://localhost/api/i", "POST", cookie, {
            expectedVersion: s2.version,
            itemType: "product",
            productId: prod2Id,
            quantity: 1,
          }),
          cmd1Params,
        )
      ).json()
    ).command as { version: number };
    const s4 = (
      await (
        await patchCommandRoute(
          jsonReq("http://localhost/api/cmd/id", "PATCH", cookie, {
            expectedVersion: s3.version,
            globalDiscountCents: 1000,
            reason: "Desconto fidelidade",
          }),
          cmd1Params,
        )
      ).json()
    ).command as { version: number; netTotalCents: number };
    expect(s4.netTotalCents).toBe(20000);

    const p1 = (await (
      await recordPaymentRoute(
        jsonReq("http://localhost/api/p", "POST", cookie, {
          expectedCommandVersion: s4.version,
          paymentMethodId: pixMethodId,
          appliedAmountCents: 12000,
        }),
        cmd1Params,
      )
    ).json()) as { commandVersion: number };
    const p2 = (await (
      await recordPaymentRoute(
        jsonReq("http://localhost/api/p", "POST", cookie, {
          expectedCommandVersion: p1.commandVersion,
          paymentMethodId: cashMethodId,
          appliedAmountCents: 8000,
          tenderedAmountCents: 10000, // troco 20,00
        }),
        cmd1Params,
      )
    ).json()) as { commandVersion: number };

    const close1 = await closeCheckoutRoute(
      jsonReq("http://localhost/api/close", "POST", cookie, {
        expectedCommandVersion: p2.commandVersion,
        checkoutIdempotencyKey: "chk-mixed-nfce-1",
      }),
      cmd1Params,
    );
    expect(close1.status).toBe(200);

    const db = getDb();
    await processPendingFiscalJobsBatch({
      workerId: "w-merch-1",
      maxJobs: 10,
      organizationId: boot.organizationId,
    });

    const docs1 = await db
      .select()
      .from(fiscalDocuments)
      .where(eq(fiscalDocuments.commandId, cmd1.id));
    expect(docs1).toHaveLength(2);
    const nfse1 = docs1.find((d) => d.documentType === "nfse")!;
    const nfce1 = docs1.find((d) => d.documentType === "nfce_65")!;
    expect(nfse1.officialStatus).toBe("authorized");
    expect(nfce1.officialStatus).toBe("authorized");
    expect(validateNfeAccessKey(nfce1.accessKey!)).toBe(true);
    expect(nfce1.qrCodeUrl).toContain("homologacao.sefaz.mt.gov.br");

    const nfceArts = await db
      .select()
      .from(fiscalArtifacts)
      .where(eq(fiscalArtifacts.fiscalDocumentId, nfce1.id));
    const nfceSignedXml = Buffer.from(
      nfceArts.find((a) => a.artifactKind === "signed_xml")!.contentBase64,
      "base64",
    ).toString("utf8");
    expect(nfceSignedXml).toContain("<mod>65</mod>");
    expect(nfceSignedXml).toContain("<infNFeSupl>");
    expect(nfceSignedXml).toContain("<vTroco>");
    expect(verifyFiscalXmlSignature(nfceSignedXml, synth.certPem)).toBe(true);

    const nfcePdfBytes = Buffer.from(
      nfceArts.find((a) => a.artifactKind === "danfe_nfce_65_pdf")!.contentBase64,
      "base64",
    );
    const nfcePdfLoaded = await PDFDocument.load(nfcePdfBytes);
    expect(Math.round(nfcePdfLoaded.getPage(0).getSize().width)).toBe(227); // 80mm térmico!

    // 2) Alterna política do emissor para NF-e 55 explícita (sem fallback para 65!)
    await updateIssuerRoute(
      jsonReq("http://localhost/api/fi/id", "PATCH", cookie, {
        expectedVersion: upd1.version,
        merchandiseModel: "55",
        nfe55Enabled: true,
        nfce65Enabled: false,
      }),
      issuerParams,
    );

    const cmd2 = (
      await (
        await openCommandRoute(
          jsonReq("http://localhost/api/cmd", "POST", cookie, {
            customerProfileId: fullCustomerId,
          }),
          locParams,
        )
      ).json()
    ).command as { id: string; version: number };
    const cmd2Params = {
      params: Promise.resolve({
        organizationSlug: "salao-merch",
        locationSlug: "matriz",
        commandId: cmd2.id,
      }),
    };

    const m1 = (
      await (
        await addItemRoute(
          jsonReq("http://localhost/api/i", "POST", cookie, {
            expectedVersion: cmd2.version,
            itemType: "product",
            productId: prod1Id,
            quantity: 1,
          }),
          cmd2Params,
        )
      ).json()
    ).command as { version: number; netTotalCents: number };
    const mPay = (await (
      await recordPaymentRoute(
        jsonReq("http://localhost/api/p", "POST", cookie, {
          expectedCommandVersion: m1.version,
          paymentMethodId: pixMethodId,
          appliedAmountCents: m1.netTotalCents,
        }),
        cmd2Params,
      )
    ).json()) as { commandVersion: number };
    const close2 = await closeCheckoutRoute(
      jsonReq("http://localhost/api/close", "POST", cookie, {
        expectedCommandVersion: mPay.commandVersion,
        checkoutIdempotencyKey: "chk-nfe55-1",
      }),
      cmd2Params,
    );
    expect(close2.status).toBe(200);

    await processPendingFiscalJobsBatch({
      workerId: "w-merch-55",
      maxJobs: 10,
      organizationId: boot.organizationId,
    });

    const docs2 = await db
      .select()
      .from(fiscalDocuments)
      .where(eq(fiscalDocuments.commandId, cmd2.id));
    expect(docs2).toHaveLength(1);
    const nfe55 = docs2[0]!;
    expect(nfe55.documentType).toBe("nfe_55");
    expect(nfe55.officialStatus).toBe("authorized");
    expect(validateNfeAccessKey(nfe55.accessKey!)).toBe(true);

    const nfe55Arts = await db
      .select()
      .from(fiscalArtifacts)
      .where(eq(fiscalArtifacts.fiscalDocumentId, nfe55.id));
    const nfe55SignedXml = Buffer.from(
      nfe55Arts.find((a) => a.artifactKind === "signed_xml")!.contentBase64,
      "base64",
    ).toString("utf8");
    expect(nfe55SignedXml).toContain("<mod>55</mod>");
    expect(nfe55SignedXml).toContain("<enderDest>");
    expect(nfe55SignedXml).toContain("<cobr>");
    expect(verifyFiscalXmlSignature(nfe55SignedXml, synth.certPem)).toBe(true);

    const danfe55PdfBytes = Buffer.from(
      nfe55Arts.find((a) => a.artifactKind === "danfe_55_pdf")!.contentBase64,
      "base64",
    );
    const danfe55Loaded = await PDFDocument.load(danfe55PdfBytes);
    expect(Math.round(danfe55Loaded.getPage(0).getSize().width)).toBe(595); // A4 portrait!
  });
});

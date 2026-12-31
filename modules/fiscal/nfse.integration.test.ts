import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as closeCheckoutRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/checkout/route";
import { PATCH as patchCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/route";
import { POST as addItemRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/items/route";
import { POST as recordPaymentRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/[commandId]/payments/route";
import { POST as openCommandRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/commands/route";
import { POST as createCustomerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/customers/route";
import { POST as createAccountRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/finance/accounts/route";
import { POST as uploadCertRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/issuers/[issuerId]/certificate/route";
import { PATCH as updateIssuerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/issuers/[issuerId]/route";
import { POST as createIssuerRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/issuers/route";
import { POST as upsertSvcProfileRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/fiscal/service-profiles/route";
import { POST as createMethodRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/payment-methods/route";
import { POST as linkProfSvcRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/professional-links/route";
import { POST as createServiceRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/services/route";
import { POST as createStaffRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/team/route";
import { getDb } from "@/db";
import { fiscalArtifacts, fiscalDocuments, fiscalJobs } from "@/db/schema";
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

describe("Plano 04G.3 — Integração NFS-e Nacional (perfis distintos, descontos, XMLDSig, DANFSe PDF real, cancelamento confirmado e rejeitado)", () => {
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

  it("desdobra serviços de perfis fiscais distintos em 2 NFS-e com rateio exato, gera XML assinado + DANFSe %PDF real, e trata cancelamento confirmado vs rejeitado", async () => {
    const boot = await bootstrapInitialTenant({
      ownerName: "Owner NFSe",
      ownerEmail: "ownernfse@salon.test",
      ownerPassword: "StrongPassword#2026",
      organizationName: "Salão NFSe Demo",
      organizationSlug: "salao-nfse",
      locationName: "Matriz",
      locationSlug: "matriz",
      locationTimezone: "America/Cuiaba",
    });
    const cookie = await signIn("ownernfse@salon.test", "StrongPassword#2026");
    const locParams = {
      params: Promise.resolve({
        organizationSlug: "salao-nfse",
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

    const profId = (
      await (
        await createStaffRoute(
          jsonReq("http://localhost/api/team", "POST", cookie, {
            fullName: "Ana Estilista",
            phone: "(65) 99111-2233",
            jobTitle: "Estilista",
            isProfessional: true,
            displayName: "Ana",
            specialty: "Cabelo & Estética",
            colorToken: "terracotta",
            acceptsBookings: true,
            locationIds: [boot.locationId],
          }),
          locParams,
        )
      ).json()
    ).professional.id as string;

    const hairSvcId = (
      await (
        await createServiceRoute(
          jsonReq("http://localhost/api/svc", "POST", cookie, {
            name: "Escova Modelada",
            durationMinutes: 60,
            priceCents: 10000,
            bookable: true,
          }),
          locParams,
        )
      ).json()
    ).id as string;

    const estheticsSvcId = (
      await (
        await createServiceRoute(
          jsonReq("http://localhost/api/svc", "POST", cookie, {
            name: "Design de Sobrancelhas",
            durationMinutes: 45,
            priceCents: 5000,
            bookable: true,
          }),
          locParams,
        )
      ).json()
    ).id as string;

    for (const sid of [hairSvcId, estheticsSvcId]) {
      await linkProfSvcRoute(
        jsonReq("http://localhost/api/ps", "POST", cookie, {
          professionalProfileId: profId,
          serviceId: sid,
          enabled: true,
        }),
        locParams,
      );
    }

    const customerId = (
      await (
        await createCustomerRoute(
          jsonReq("http://localhost/api/c", "POST", cookie, {
            fullName: "Beatriz Souza",
            phone: "(65) 99111-2244",
          }),
          locParams,
        )
      ).json()
    ).customer.id as string;

    const issuer = (
      await (
        await createIssuerRoute(
          jsonReq("http://localhost/api/fi", "POST", cookie, {
            cnpj: "44.555.666/0001-33",
            legalName: "SALAO NFSE DEMO LTDA",
            postalCode: "78005100",
            street: "Av. Historiador Rubens de Mendonça",
            number: "1000",
            neighborhood: "Bosque da Saúde",
            city: "Cuiabá",
            uf: "MT",
            ibgeMunicipalityCode: "5103403",
            municipalRegistration: "778899",
            cnae: "9602501",
            taxRegime: "simples_nacional",
          }),
          locParams,
        )
      ).json()
    ).issuer as { id: string; version: number };

    const synth = generateSyntheticA1Pfx({
      cnpj: "44555666000133",
      legalName: "SALAO NFSE DEMO LTDA",
      password: "NfseInt#2026",
    });
    const issuerParams = {
      params: Promise.resolve({
        organizationSlug: "salao-nfse",
        locationSlug: "matriz",
        issuerId: issuer.id,
      }),
    };
    await uploadCertRoute(
      jsonReq("http://localhost/api/cert", "POST", cookie, {
        pfxBase64: synth.pfxBuffer.toString("base64"),
        password: "NfseInt#2026",
      }),
      issuerParams,
    );
    await updateIssuerRoute(
      jsonReq("http://localhost/api/fi/id", "PATCH", cookie, {
        expectedVersion: issuer.version,
        emissionEnabled: true,
        nfseEnabled: true,
        nfseEnvironment: "homologacao",
        nfseLayoutVersion: "nt009",
        nfseProviderMode: "simulator",
      }),
      issuerParams,
    );

    // 2 perfis distintos: 060101 (Cabelo) e 060201 (Estética) -> gera 2 NFS-e distintas!
    const p1 = await upsertSvcProfileRoute(
      jsonReq("http://localhost/api/fsp", "POST", cookie, {
        issuerId: issuer.id,
        serviceId: hairSvcId,
        name: "Cabeleireiros 060101",
        catalogVersion: "LC116-2026",
        catalogSource: "Portal Nacional NFS-e",
        effectiveFrom: "2026-01-01",
        cnae: "9602501",
        cTribNac: "060101",
        nbsCode: "122021000",
        issRateBps: 200,
      }),
      locParams,
    );
    expect(p1.status).toBe(200);

    const p2 = await upsertSvcProfileRoute(
      jsonReq("http://localhost/api/fsp", "POST", cookie, {
        issuerId: issuer.id,
        serviceId: estheticsSvcId,
        name: "Estética 060201",
        catalogVersion: "LC116-2026",
        catalogSource: "Portal Nacional NFS-e",
        effectiveFrom: "2026-01-01",
        cnae: "9602502",
        cTribNac: "060201",
        nbsCode: "122022000",
        issRateBps: 300,
      }),
      locParams,
    );
    expect(p2.status).toBe(200);

    // Abre comanda com 2 serviços + R$ 15,00 de desconto global (15000 -> 13500)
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
        organizationSlug: "salao-nfse",
        locationSlug: "matriz",
        commandId: cmd.id,
      }),
    };

    const a1 = (
      await (
        await addItemRoute(
          jsonReq("http://localhost/api/i", "POST", cookie, {
            expectedVersion: cmd.version,
            itemType: "service",
            serviceId: hairSvcId,
            professionalProfileId: profId,
            quantity: 1,
          }),
          cmdParams,
        )
      ).json()
    ).command as { version: number };

    const a2 = (
      await (
        await addItemRoute(
          jsonReq("http://localhost/api/i", "POST", cookie, {
            expectedVersion: a1.version,
            itemType: "service",
            serviceId: estheticsSvcId,
            professionalProfileId: profId,
            quantity: 1,
          }),
          cmdParams,
        )
      ).json()
    ).command as { version: number };

    const aDisc = (
      await (
        await patchCommandRoute(
          jsonReq("http://localhost/api/cmd/id", "PATCH", cookie, {
            expectedVersion: a2.version,
            globalDiscountCents: 1500,
            reason: "Desconto promocional de combo",
          }),
          cmdParams,
        )
      ).json()
    ).command as { version: number; netTotalCents: number };
    expect(aDisc.netTotalCents).toBe(13500);

    const aPay = (await (
      await recordPaymentRoute(
        jsonReq("http://localhost/api/p", "POST", cookie, {
          expectedCommandVersion: aDisc.version,
          paymentMethodId: pixMethodId,
          appliedAmountCents: 13500,
        }),
        cmdParams,
      )
    ).json()) as { commandVersion: number };

    const closeRes = await closeCheckoutRoute(
      jsonReq("http://localhost/api/close", "POST", cookie, {
        expectedCommandVersion: aPay.commandVersion,
        checkoutIdempotencyKey: "chk-nfse-split-1",
      }),
      cmdParams,
    );
    expect(closeRes.status).toBe(200);

    const db = getDb();
    await processPendingFiscalJobsBatch({
      workerId: "w-nfse-int",
      maxJobs: 10,
      organizationId: boot.organizationId,
    });

    const docs = await db
      .select()
      .from(fiscalDocuments)
      .where(eq(fiscalDocuments.commandId, cmd.id));
    expect(docs).toHaveLength(2);
    expect(docs.every((d) => d.documentType === "nfse")).toBe(true);
    expect(docs.every((d) => d.officialStatus === "authorized")).toBe(true);
    expect(docs.every((d) => d.pdfStatus === "ready")).toBe(true);
    // Soma exata dos líquidos = 13500 (10000 - 1000 = 9000 e 5000 - 500 = 4500)
    expect(docs.reduce((acc, d) => acc + d.netCents, 0)).toBe(13500);

    // Verifica artefatos reais (DPS, XML assinado verificável, XML autorizado NFSe NT009, DANFSe %PDF real)
    const firstDoc = docs[0]!;
    const secondDoc = docs[1]!;
    const arts = await db
      .select()
      .from(fiscalArtifacts)
      .where(eq(fiscalArtifacts.fiscalDocumentId, firstDoc.id));
    const kinds = arts.map((a) => a.artifactKind).sort();
    expect(kinds).toEqual(["authorized_xml", "danfse_pdf", "dps_xml", "signed_xml"]);

    const signedXml = Buffer.from(
      arts.find((a) => a.artifactKind === "signed_xml")!.contentBase64,
      "base64",
    ).toString("utf8");
    expect(signedXml).toContain("<IBSCBS>");
    expect(verifyFiscalXmlSignature(signedXml, synth.certPem)).toBe(true);

    const pdfBytes = Buffer.from(
      arts.find((a) => a.artifactKind === "danfse_pdf")!.contentBase64,
      "base64",
    );
    expect(pdfBytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");

    // Cancelamento confirmado na 1ª NFS-e + cancelamento rejeitado na 2ª NFS-e (permanece autorizada!)
    await db
      .update(fiscalDocuments)
      .set({
        officialStatus: "cancellation_requested",
        cancellationReason: "Cancelamento formal de teste homologação nacional.",
      })
      .where(eq(fiscalDocuments.id, firstDoc.id));

    await db
      .update(fiscalDocuments)
      .set({
        officialStatus: "cancellation_requested",
        cancellationReason: "Tentativa fora do prazo regulamentar de teste.",
      })
      .where(eq(fiscalDocuments.id, secondDoc.id));

    fiscalSimulator.programCancelReject(
      secondDoc.id,
      "E501",
      "Prazo municipal de cancelamento encerrado (simulação).",
    );

    await db.insert(fiscalJobs).values([
      {
        organizationId: boot.organizationId,
        locationId: boot.locationId,
        fiscalDocumentId: firstDoc.id,
        commandId: cmd.id,
        jobType: "cancel",
        status: "queued",
        idempotencyKey: `job:${firstDoc.id}:cancel:v1`,
        attempts: 0,
        maxAttempts: 3,
        availableAt: new Date(),
      },
      {
        organizationId: boot.organizationId,
        locationId: boot.locationId,
        fiscalDocumentId: secondDoc.id,
        commandId: cmd.id,
        jobType: "cancel",
        status: "queued",
        idempotencyKey: `job:${secondDoc.id}:cancel:v1`,
        attempts: 0,
        maxAttempts: 3,
        availableAt: new Date(),
      },
    ]);

    await processPendingFiscalJobsBatch({
      workerId: "w-nfse-cancel",
      maxJobs: 10,
      organizationId: boot.organizationId,
    });

    const [doc1After] = await db
      .select()
      .from(fiscalDocuments)
      .where(eq(fiscalDocuments.id, firstDoc.id));
    const [doc2After] = await db
      .select()
      .from(fiscalDocuments)
      .where(eq(fiscalDocuments.id, secondDoc.id));

    expect(doc1After!.officialStatus).toBe("cancelled");
    expect(doc1After!.cancellationProtocol).toBeTruthy();
    expect(doc2After!.officialStatus).toBe("authorized"); // Cancelamento rejeitado mantém documento autorizado!

    const cancelArts = await db
      .select()
      .from(fiscalArtifacts)
      .where(eq(fiscalArtifacts.fiscalDocumentId, firstDoc.id));
    const cancelXmlArt = cancelArts.find((a) => a.artifactKind === "cancel_xml");
    expect(cancelXmlArt).toBeDefined();
    const cancelXmlStr = Buffer.from(cancelXmlArt!.contentBase64, "base64").toString("utf8");
    expect(cancelXmlStr).toContain("<e101101>");
    expect(verifyFiscalXmlSignature(cancelXmlStr, synth.certPem)).toBe(true);
  });
});

import crypto from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import type { FiscalDocumentRecordForAdapter } from "../adapter-contract";
import { generateSyntheticA1Pfx } from "../certificate-parser";
import { signFiscalXml, verifyFiscalXmlSignature } from "../xml-signer";
import {
  buildNfeAccessKey,
  buildNfceQrCodeV2,
  validateNfeAccessKey,
} from "./nfe-access-key";
import { generateDanfe55Pdf, generateDanfeNfce65Pdf } from "./nfe-danfe-pdf";
import { calculateMerchandiseTaxes } from "./nfe-tax";
import {
  buildNfe55Xml,
  buildNfeCancelEventXml,
  buildNfeProcXml,
  buildNfce65Xml,
  injectInfNFeSuplBeforeSignature,
  validateMerchandiseSnapshot,
} from "./nfe-xml";

function makeMerchDoc(
  documentType: "nfe_55" | "nfce_65",
  overrides: Partial<FiscalDocumentRecordForAdapter> = {},
): FiscalDocumentRecordForAdapter {
  return {
    id: "00000000-0000-4000-8000-000000000202",
    organizationId: "00000000-0000-4000-8000-000000000001",
    locationId: "00000000-0000-4000-8000-000000000002",
    commandId: "00000000-0000-4000-8000-000000000003",
    documentType,
    environment: "homologacao",
    layoutVersion: documentType === "nfce_65" ? "nfce-4.00-mt" : "nfe-4.00",
    series: "1",
    documentNumber: 7,
    dpsNumber: null,
    accessKey: null,
    protocolNumber: null,
    verificationCode: null,
    grossCents: 18000,
    discountCents: 1500,
    netCents: 16500,
    taxTotalCents: 0,
    issuerSnapshot: {
      cnpj: "22333444000155",
      legalName: "ESCOVATO COSMETICOS LTDA",
      tradeName: "Escovato Cuiabá",
      postalCode: "78005100",
      street: "Av. Getúlio Vargas",
      number: "500",
      neighborhood: "Centro",
      city: "Cuiabá",
      uf: "MT",
      ibgeMunicipalityCode: "5103403",
      stateRegistration: "131234567",
      taxRegime: "simples_nacional",
      crt: 1,
    },
    recipientSnapshot:
      documentType === "nfe_55"
        ? {
            name: "Carla Mendes",
            cpf: "12345678901",
            email: "carla@example.com",
            address: {
              cep: "78005-200",
              street: "Rua Barão de Melgaço",
              number: "120",
              neighborhood: "Centro",
              city: "Cuiabá",
              state: "MT",
            },
          }
        : {
            name: "Cliente Balcão",
            cpf: null,
            email: null,
            address: null,
          },
    paymentsSnapshot: [
      { methodType: "pix", methodName: "PIX", amountCents: 10000, changeCents: 0 },
      { methodType: "cash", methodName: "Dinheiro", amountCents: 6500, changeCents: 3500 },
    ],
    taxSummarySnapshot: { crt: 1 },
    commandSnapshot: { commandNumber: 88 },
    qrCodeUrl: null,
    isSimulation: true,
    nfceCscId: "000001",
    nfceCscToken: "CSC-TOKEN-HOMOLOG-MT-2026",
    items: [
      {
        lineNumber: 1,
        itemKind: "product",
        description: "Shampoo Nutritivo 300ml",
        quantityMilli: 1000,
        unit: "UN",
        unitPriceCents: 10000,
        grossCents: 10000,
        itemDiscountCents: 500,
        globalDiscountShareCents: 500,
        netCents: 9000,
        fiscalClassificationSnapshot: {
          sku: "SH-300",
          ncm: "33051000",
          cfopInternal: "5102",
          cfopInterstate: "6102",
          csosn: "102",
          origin: 0,
          commercialUnit: "UN",
          pisCst: "49",
          cofinsCst: "49",
        },
      },
      {
        lineNumber: 2,
        itemKind: "product",
        description: "Máscara Reconstrutora 250g",
        quantityMilli: 1000,
        unit: "UN",
        unitPriceCents: 8000,
        grossCents: 8000,
        itemDiscountCents: 0,
        globalDiscountShareCents: 500,
        netCents: 7500,
        fiscalClassificationSnapshot: {
          sku: "MR-250",
          ncm: "33059000",
          cfopInternal: "5405",
          cfopInterstate: "6102",
          csosn: "500",
          origin: 0,
          commercialUnit: "UN",
          pisCst: "49",
          cofinsCst: "49",
        },
      },
    ],
    ...overrides,
  };
}

describe("Plano 04G.4 — Mercadorias NF-e 55 e NFC-e 65 (chave módulo 11, QR v2 SHA-1, XML distinto, XMLDSig e DANFE A4 vs 80mm)", () => {
  it("gera chave de acesso módulo 11 válida para 55 e 65, calcula QR Code v2 SHA-1 com CSC e reconcilia pagamentos + troco", () => {
    const k65 = buildNfeAccessKey({
      uf: "MT",
      issuedAt: new Date("2026-12-30T18:00:00Z"),
      issuerCnpj: "22333444000155",
      model: "65",
      series: 1,
      documentNumber: 7,
      cnfSeed: "seed-65",
    });
    expect(k65.accessKey).toHaveLength(44);
    expect(validateNfeAccessKey(k65.accessKey)).toBe(true);
    expect(k65.accessKey.slice(0, 2)).toBe("51"); // MT
    expect(k65.accessKey.slice(20, 22)).toBe("65");

    const k55 = buildNfeAccessKey({
      uf: "MT",
      issuedAt: new Date("2026-12-30T18:00:00Z"),
      issuerCnpj: "22333444000155",
      model: "55",
      series: 2,
      documentNumber: 15,
      cnfSeed: "seed-55",
    });
    expect(validateNfeAccessKey(k55.accessKey)).toBe(true);
    expect(k55.accessKey.slice(20, 22)).toBe("55");

    // QR Code v2 SHA-1 com cIdToken sem zeros à esquerda
    const qr = buildNfceQrCodeV2({
      accessKey: k65.accessKey,
      environment: "homologacao",
      uf: "MT",
      cscId: "000001",
      cscToken: "MEU-CSC-SECRETO",
    });
    const expectedPayload = `${k65.accessKey}|2|2|1`;
    const expectedHash = crypto
      .createHash("sha1")
      .update(`${expectedPayload}MEU-CSC-SECRETO`, "utf8")
      .digest("hex")
      .toUpperCase();
    expect(qr.hashSha1).toBe(expectedHash);
    expect(qr.qrCodeUrl).toContain(`?p=${expectedPayload}|${expectedHash}`);
    expect(qr.urlChave).toContain("homologacao.sefaz.mt.gov.br");

    // Pagamentos mistos (PIX 100,00 + Dinheiro 100,00 com troco 35,00 -> líquido 165,00)
    const taxes = calculateMerchandiseTaxes(makeMerchDoc("nfce_65"));
    expect(taxes.vProdCents).toBe(18000);
    expect(taxes.vDescCents).toBe(1500);
    expect(taxes.vNfCents).toBe(16500);
    expect(taxes.vTrocoCents).toBe(3500);
    const sumPag = taxes.payments.reduce((acc, p) => acc + p.vPagCents, 0);
    expect(sumPag - taxes.vTrocoCents).toBe(taxes.vNfCents);
  });

  it("gera XMLs estruturalmente distintos para NFC-e 65 e NF-e 55, preserva assinatura XMLDSig após infNFeSupl e gera PDFs A4 vs 80mm distintos", async () => {
    const synth = generateSyntheticA1Pfx({
      cnpj: "22333444000155",
      legalName: "ESCOVATO COSMETICOS LTDA",
      password: "MerchUnit#2026",
    });

    // --- NFC-e 65 ---
    const doc65 = makeMerchDoc("nfce_65");
    expect(validateMerchandiseSnapshot(doc65).valid).toBe(true);
    const built65 = buildNfce65Xml({ doc: doc65 });
    expect(built65.unsignedNfeXml).toContain("<mod>65</mod>");
    expect(built65.unsignedNfeXml).toContain("<tpImp>4</tpImp>");
    expect(built65.unsignedNfeXml).toContain("<vTroco>35.00</vTroco>");
    expect(built65.unsignedNfeXml).not.toContain("<cobr>"); // proibido na 65!
    expect(built65.unsignedNfeXml).not.toContain("<dest>"); // consumidor não identificado!
    expect(built65.infNFeSuplXml).toContain("<qrCode><![CDATA[");
    expect(built65.infNFeSuplXml).toContain("<urlChave>");

    const signed65Base = signFiscalXml({
      xml: built65.unsignedNfeXml,
      referenceTag: "infNFe",
      certPem: synth.certPem,
      keyPem: synth.keyPem,
    });
    const signed65Final = injectInfNFeSuplBeforeSignature(
      signed65Base,
      built65.infNFeSuplXml!,
    );
    // Verifica ordem XSD SEFAZ: </infNFe> antes de <infNFeSupl> antes de <Signature
    expect(signed65Final.indexOf("</infNFe>")).toBeLessThan(
      signed65Final.indexOf("<infNFeSupl>"),
    );
    expect(signed65Final.indexOf("<infNFeSupl>")).toBeLessThan(
      signed65Final.indexOf("<Signature"),
    );
    // Assinatura sobre infNFe continua 100% criptograficamente válida!
    expect(verifyFiscalXmlSignature(signed65Final, synth.certPem)).toBe(true);

    // --- NF-e 55 ---
    const doc55 = makeMerchDoc("nfe_55");
    expect(validateMerchandiseSnapshot(doc55).valid).toBe(true);
    const built55 = buildNfe55Xml({ doc: doc55 });
    expect(built55.unsignedNfeXml).toContain("<mod>55</mod>");
    expect(built55.unsignedNfeXml).toContain("<tpImp>1</tpImp>");
    expect(built55.unsignedNfeXml).toContain("<enderDest>");
    expect(built55.unsignedNfeXml).toContain("<cobr><fat>");
    expect(built55.infNFeSuplXml).toBeNull();

    const signed55 = signFiscalXml({
      xml: built55.unsignedNfeXml,
      referenceTag: "infNFe",
      certPem: synth.certPem,
      keyPem: synth.keyPem,
    });
    expect(verifyFiscalXmlSignature(signed55, synth.certPem)).toBe(true);

    const proc55 = buildNfeProcXml({
      doc: doc55,
      signedNfeXml: signed55,
      accessKey: built55.accessKeyInfo.accessKey,
      protocolNumber: "151260000000100",
      authorizedAt: new Date("2026-12-30T18:05:00Z"),
    });
    expect(proc55).toContain("<nfeProc");
    expect(proc55).toContain("<cStat>100</cStat>");

    // Cancelamento SEFAZ assinado em infEvento
    const cancel55 = buildNfeCancelEventXml({
      doc: doc55,
      accessKey: built55.accessKeyInfo.accessKey,
      protocolNumber: "151260000000100",
      reason: "Cancelamento homologacao por erro de preenchimento no pedido.",
    });
    const signedCancel55 = signFiscalXml({
      xml: cancel55,
      referenceTag: "infEvento",
      certPem: synth.certPem,
      keyPem: synth.keyPem,
    });
    expect(verifyFiscalXmlSignature(signedCancel55, synth.certPem)).toBe(true);

    // PDFs distintos: DANFE 55 = A4 (~595pt) vs DANFE-NFC-e 65 = térmico 80mm (~226.77pt)!
    const pdf55Buf = await generateDanfe55Pdf({
      doc: doc55,
      protocolNumber: "151260000000100",
      authorizedAt: new Date("2026-12-30T18:05:00Z"),
      accessKey: built55.accessKeyInfo.accessKey,
    });
    const pdf65Buf = await generateDanfeNfce65Pdf({
      doc: doc65,
      protocolNumber: "151260000000200",
      authorizedAt: new Date("2026-12-30T18:05:00Z"),
      accessKey: built65.accessKeyInfo.accessKey,
      qrCodeUrl: built65.qrCodeUrl!,
    });

    const parsed55 = await PDFDocument.load(pdf55Buf);
    const parsed65 = await PDFDocument.load(pdf65Buf);
    const size55 = parsed55.getPage(0).getSize();
    const size65 = parsed65.getPage(0).getSize();

    expect(Math.round(size55.width)).toBe(595); // A4 portrait
    expect(Math.round(size65.width)).toBe(227); // 80mm thermal cupom (226.77pt)
  });

  it("bloqueia NFC-e 65 sem CSC e bloqueia NF-e 55 sem endereço/CPF completo do destinatário", () => {
    const noCsc = makeMerchDoc("nfce_65", { nfceCscId: null, nfceCscToken: null });
    const cscCheck = validateMerchandiseSnapshot(noCsc);
    expect(cscCheck.valid).toBe(false);
    if (!cscCheck.valid) expect(cscCheck.code).toBe("NFCE_CSC_MISSING");

    const incomplete55 = makeMerchDoc("nfe_55", {
      recipientSnapshot: { name: "Sem Endereço", cpf: "12345678901", address: null },
    });
    const check55 = validateMerchandiseSnapshot(incomplete55);
    expect(check55.valid).toBe(false);
    if (!check55.valid) expect(check55.code).toBe("NFE55_RECIPIENT_INCOMPLETE");
  });
});

import { describe, expect, it } from "vitest";
import type { FiscalDocumentRecordForAdapter } from "../adapter-contract";
import { generateSyntheticA1Pfx } from "../certificate-parser";
import { signFiscalXml, verifyFiscalXmlSignature } from "../xml-signer";
import { generateDanfsePdf } from "./nfse-danfse-pdf";
import {
  bpsToXmlPercent,
  calculateNfseTaxes,
  centsToXmlDecimal,
  milliToXmlQuantity,
} from "./nfse-tax";
import {
  buildDpsId,
  buildNfseAuthorizedXml,
  buildNfseCancelRequestXml,
  buildNfseDpsXml,
  validateNfseSnapshot,
} from "./nfse-xml";

function makeSampleNfseDoc(
  overrides: Partial<FiscalDocumentRecordForAdapter> = {},
): FiscalDocumentRecordForAdapter {
  return {
    id: "00000000-0000-4000-8000-000000000101",
    organizationId: "00000000-0000-4000-8000-000000000001",
    locationId: "00000000-0000-4000-8000-000000000002",
    commandId: "00000000-0000-4000-8000-000000000003",
    documentType: "nfse",
    environment: "homologacao",
    layoutVersion: "nt009",
    series: "1",
    documentNumber: 12,
    dpsNumber: 12,
    accessKey: null,
    protocolNumber: null,
    verificationCode: null,
    grossCents: 15000,
    discountCents: 1000,
    netCents: 14000,
    taxTotalCents: 280,
    issuerSnapshot: {
      cnpj: "12345678000195",
      legalName: "ESCOVATO BELEZA & ESTETICA LTDA",
      tradeName: "Escovato Cuiabá",
      postalCode: "78005100",
      street: "Av. Getúlio Vargas",
      number: "450",
      neighborhood: "Centro",
      city: "Cuiabá",
      uf: "MT",
      ibgeMunicipalityCode: "5103403",
      municipalRegistration: "998877",
      cnae: "9602501",
      taxRegime: "simples_nacional",
      crt: 1,
    },
    recipientSnapshot: {
      name: "Mariana Silva",
      cpf: null,
      email: "mariana@example.com",
    },
    paymentsSnapshot: [{ methodType: "pix", amountCents: 14000 }],
    taxSummarySnapshot: { issRateBps: 200, issRetained: false },
    commandSnapshot: { commandNumber: 42 },
    qrCodeUrl: null,
    isSimulation: true,
    items: [
      {
        lineNumber: 1,
        itemKind: "service",
        description: "Escova Modelada & Hidratação",
        quantityMilli: 1000,
        unit: "SV",
        unitPriceCents: 15000,
        grossCents: 15000,
        itemDiscountCents: 0,
        globalDiscountShareCents: 1000,
        netCents: 14000,
        fiscalClassificationSnapshot: {
          cnae: "9602501",
          cTribNac: "060101",
          nbsCode: "122021000",
          issRateBps: 200,
          issRetained: false,
          ibsCbsCst: "000",
          ibsCbsClassTrib: "000001",
          cIndOp: "050101",
          finNfse: "0",
          indFinal: "1",
          indDest: "0",
        },
      },
    ],
    ...overrides,
  };
}

describe("Plano 04G.3 — NFS-e Nacional (cálculos em centavos, DPS NT004/NT009, XMLDSig e DANFSe PDF)", () => {
  it("calcula ISS e retenções em centavos inteiros para Simples, MEI e Lucro Presumido sem floats", () => {
    expect(centsToXmlDecimal(14050)).toBe("140.50");
    expect(centsToXmlDecimal(5)).toBe("0.05");
    expect(bpsToXmlPercent(250)).toBe("2.50");
    expect(milliToXmlQuantity(1500)).toBe("1.5000");

    const simples = calculateNfseTaxes({
      grossCents: 15000,
      unconditionalDiscountCents: 1000,
      issRateBps: 200, // 2%
      issRetained: false,
      taxRegime: "simples_nacional",
    });
    expect(simples.calculationBaseCents).toBe(14000);
    expect(simples.issCents).toBe(280);
    expect(simples.netPayableCents).toBe(14000); // ISS não retido
    expect(simples.opSimpNac).toBe("3");
    expect(simples.regApTribSN).toBe("1");

    const mei = calculateNfseTaxes({
      grossCents: 10000,
      unconditionalDiscountCents: 0,
      issRateBps: 500,
      issRetained: true,
      taxRegime: "mei",
    });
    expect(mei.issCents).toBe(0);
    expect(mei.issRetained).toBe(false);
    expect(mei.opSimpNac).toBe("2");

    const presumido = calculateNfseTaxes({
      grossCents: 100000,
      unconditionalDiscountCents: 0,
      issRateBps: 500, // 5% = R$ 50,00
      issRetained: true,
      taxRegime: "lucro_presumido",
      irrfRetainedBps: 150, // 1.5% = R$ 15,00
    });
    expect(presumido.issCents).toBe(5000);
    expect(presumido.irrfRetainedCents).toBe(1500);
    expect(presumido.totalWithheldCents).toBe(6500);
    expect(presumido.netPayableCents).toBe(93500);
  });

  it("gera DPS NT009 com IBS/CBS e NT004 sem IBS/CBS, omite tomador sem CPF, assina infDPS/infPedReg e valida assinatura", async () => {
    const docNt009 = makeSampleNfseDoc({ layoutVersion: "nt009" });
    expect(validateNfseSnapshot(docNt009).valid).toBe(true);

    const dpsId = buildDpsId({
      ibgeMunicipalityCode: "5103403",
      issuerCnpj: "12345678000195",
      series: "1",
      dpsNumber: 12,
    });
    expect(dpsId).toHaveLength(45);
    expect(dpsId.startsWith("DPS5103403212345678000195")).toBe(true);

    const built009 = buildNfseDpsXml({
      doc: docNt009,
      issuedAt: new Date("2026-12-30T18:00:00Z"),
    });
    expect(built009.schemaVersion).toBe("1.01");
    expect(built009.dpsXml).toContain("<IBSCBS>");
    expect(built009.dpsXml).toContain("<cTribNac>060101</cTribNac>");
    expect(built009.dpsXml).toContain("<vServ>150.00</vServ>");
    expect(built009.dpsXml).toContain("<vDescIncond>10.00</vDescIncond>");
    expect(built009.dpsXml).toContain("-04:00</dhEmi>"); // fuso MT
    expect(built009.dpsXml).not.toContain("<toma>"); // jamais fabrica CPF!

    // NT004 sem bloco IBS/CBS + tomador quando CPF real existe
    const docNt004 = makeSampleNfseDoc({
      layoutVersion: "nt004",
      recipientSnapshot: {
        name: "Mariana Silva",
        cpf: "123.456.789-01",
        email: "mariana@example.com",
      },
    });
    const built004 = buildNfseDpsXml({ doc: docNt004 });
    expect(built004.schemaVersion).toBe("1.00");
    expect(built004.dpsXml).not.toContain("<IBSCBS>");
    expect(built004.dpsXml).toContain("<toma><CPF>12345678901</CPF>");

    // Assinatura XMLDSig real com certificado A1 sintético
    const synth = generateSyntheticA1Pfx({
      cnpj: "12345678000195",
      legalName: "ESCOVATO BELEZA & ESTETICA LTDA",
      password: "NfseUnit#2026",
    });

    const signedDps = signFiscalXml({
      xml: built009.dpsXml,
      referenceTag: "infDPS",
      certPem: synth.certPem,
      keyPem: synth.keyPem,
    });
    expect(signedDps).toContain("<Signature");
    expect(verifyFiscalXmlSignature(signedDps, synth.certPem)).toBe(true);

    const authXml = buildNfseAuthorizedXml({
      doc: docNt009,
      signedDpsXml: signedDps,
      accessKey: built009.accessKey,
      protocolNumber: "151000000001234",
      verificationCode: "ABCD1234",
      authorizedAt: new Date("2026-12-30T18:01:00Z"),
      schemaVersion: "1.01",
    });
    expect(authXml).toContain("<cStat>100</cStat>");
    expect(authXml).toContain("<nProt>151000000001234</nProt>");

    // Evento de cancelamento assinado em infPedReg
    const cancelXml = buildNfseCancelRequestXml({
      doc: docNt009,
      accessKey: built009.accessKey,
      reason: "Cancelamento solicitado por divergência cadastral de teste.",
    });
    const signedCancel = signFiscalXml({
      xml: cancelXml,
      referenceTag: "infPedReg",
      certPem: synth.certPem,
      keyPem: synth.keyPem,
    });
    expect(verifyFiscalXmlSignature(signedCancel, synth.certPem)).toBe(true);

    // Geração real de PDF DANFSe com QR Code e aviso de homologação
    const pdfBuffer = await generateDanfsePdf({
      doc: docNt009,
      protocolNumber: "151000000001234",
      verificationCode: "ABCD1234",
      authorizedAt: new Date("2026-12-30T18:01:00Z"),
      accessKey: built009.accessKey,
      qrCodeUrl: built009.qrCodeUrl,
    });
    expect(pdfBuffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expect(pdfBuffer.length).toBeGreaterThan(2500);
  });
});

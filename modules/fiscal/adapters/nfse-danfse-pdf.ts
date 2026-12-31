import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import QRCode from "qrcode";
import type { FiscalTaxRegime } from "@/db/schema/fiscal";
import type { FiscalDocumentRecordForAdapter } from "../adapter-contract";
import { FISCAL_TAX_REGIME_LABELS } from "../schemas";
import { bpsToXmlPercent, calculateNfseTaxes, centsToXmlDecimal } from "./nfse-tax";

/**
 * Converte texto para caracteres seguros do encoding WinAnsi (pdf-lib StandardFonts),
 * preservando acentuação do português do Brasil e removendo símbolos não suportados.
 */
export function toWinAnsiSafe(text: string): string {
  return text
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/\u00a0/g, " ")
    .replace(/[^\x20-\x7e\u00a1-\u00ff]/g, "");
}

function formatCnpjDisplay(raw: string): string {
  const c = raw.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
  if (c.length !== 14) return c;
  return `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}`;
}

function formatBrl(cents: number): string {
  const dec = centsToXmlDecimal(cents).replace(".", ",");
  const [intPart, fracPart] = dec.split(",");
  const withThousands = (intPart ?? "0").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `R$ ${withThousands},${fracPart ?? "00"}`;
}

function maskCpfForDisplay(raw: string | null | undefined): string {
  if (!raw) return "Consumidor nao identificado";
  const d = raw.replace(/\D/g, "");
  if (d.length === 11) {
    return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
  }
  return raw;
}

/**
 * Gera um PDF A4 real (`%PDF`) do DANFSe (Documento Auxiliar da NFS-e Nacional)
 * com QR Code embutido e marca d'água explícita em ambiente de homologação/simulação.
 */
export async function generateDanfsePdf(params: {
  doc: FiscalDocumentRecordForAdapter;
  protocolNumber: string;
  verificationCode: string | null;
  authorizedAt: Date;
  accessKey: string;
  qrCodeUrl: string | null;
}): Promise<Buffer> {
  const { doc } = params;
  const issuer = doc.issuerSnapshot;
  const recipient = doc.recipientSnapshot;
  const firstClass = doc.items[0]?.fiscalClassificationSnapshot ?? {};

  const taxRegime = String(issuer.taxRegime ?? "simples_nacional") as FiscalTaxRegime;
  const taxes = calculateNfseTaxes({
    grossCents: doc.grossCents,
    unconditionalDiscountCents: doc.discountCents,
    issRateBps: Number(firstClass.issRateBps ?? doc.taxSummarySnapshot.issRateBps ?? 0),
    issRetained: Boolean(firstClass.issRetained ?? doc.taxSummarySnapshot.issRetained ?? false),
    taxRegime,
  });

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(toWinAnsiSafe(`DANFSe No ${doc.documentNumber} - Ki Beleza`));
  pdfDoc.setProducer("Ki Beleza Fiscal 04G.3");

  const page = pdfDoc.addPage([595.28, 841.89]); // A4 portrait
  const { width, height } = page.getSize();
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const ink = rgb(0.11, 0.09, 0.08);
  const muted = rgb(0.38, 0.34, 0.31);
  const line = rgb(0.84, 0.8, 0.76);
  const accent = rgb(0.62, 0.31, 0.21);
  const warnBg = rgb(0.99, 0.94, 0.88);
  const warnText = rgb(0.68, 0.24, 0.14);

  const isNonProd = doc.environment !== "producao" || doc.isSimulation;
  let y = height - 34;

  // Faixa obrigatória de homologação/simulação
  if (isNonProd) {
    page.drawRectangle({
      x: 32,
      y: y - 16,
      width: width - 64,
      height: 24,
      color: warnBg,
      borderColor: warnText,
      borderWidth: 1,
    });
    page.drawText(
      toWinAnsiSafe(
        "AMBIENTE DE HOMOLOGACAO / SIMULACAO — DOCUMENTO AUXILIAR SEM VALOR FISCAL",
      ),
      {
        x: 68,
        y: y - 8,
        size: 9.5,
        font: fontBold,
        color: warnText,
      },
    );
    y -= 34;
  }

  // Cabeçalho
  page.drawText(toWinAnsiSafe("DANFSe — Documento Auxiliar da NFS-e Nacional"), {
    x: 32,
    y,
    size: 14,
    font: fontBold,
    color: ink,
  });
  y -= 16;
  page.drawText(
    toWinAnsiSafe(
      `NFS-e nº ${doc.documentNumber}  |  DPS nº ${doc.dpsNumber ?? doc.documentNumber} (Série ${doc.series})  |  Leiaute ${doc.layoutVersion.toUpperCase()}`,
    ),
    { x: 32, y, size: 9.5, font: fontRegular, color: muted },
  );

  // QR Code à direita
  const qrPayload =
    params.qrCodeUrl ??
    `https://www.producaorestrita.nfse.gov.br/ConsultaPublica/?tpc=1&chave=${params.accessKey}`;
  const qrPngBytes = await QRCode.toBuffer(qrPayload, {
    type: "png",
    margin: 1,
    width: 110,
  });
  const qrImage = await pdfDoc.embedPng(qrPngBytes);
  page.drawImage(qrImage, {
    x: width - 118,
    y: y - 62,
    width: 86,
    height: 86,
  });

  y -= 18;
  page.drawText(
    toWinAnsiSafe(
      `Autorização: ${params.authorizedAt.toLocaleString("pt-BR", { timeZone: "America/Cuiaba" })}  |  Protocolo: ${params.protocolNumber}`,
    ),
    { x: 32, y, size: 8.5, font: fontRegular, color: ink },
  );
  y -= 13;
  page.drawText(
    toWinAnsiSafe(
      `Código de Verificação: ${params.verificationCode ?? "-"}  |  Comanda #${String(doc.commandSnapshot.commandNumber ?? "-")}`,
    ),
    { x: 32, y, size: 8.5, font: fontRegular, color: ink },
  );
  y -= 13;
  page.drawText(toWinAnsiSafe(`Chave de Acesso: ${params.accessKey}`), {
    x: 32,
    y,
    size: 7.5,
    font: fontRegular,
    color: muted,
  });

  y -= 24;
  page.drawLine({
    start: { x: 32, y },
    end: { x: width - 32, y },
    thickness: 1,
    color: line,
  });

  // Prestador
  y -= 18;
  page.drawText("PRESTADOR DE SERVICOS", {
    x: 32,
    y,
    size: 8.5,
    font: fontBold,
    color: accent,
  });
  y -= 14;
  page.drawText(
    toWinAnsiSafe(
      `${String(issuer.legalName ?? "")}${issuer.tradeName ? ` (${String(issuer.tradeName)})` : ""}`,
    ),
    { x: 32, y, size: 10, font: fontBold, color: ink },
  );
  y -= 13;
  page.drawText(
    toWinAnsiSafe(
      `CNPJ: ${formatCnpjDisplay(String(issuer.cnpj ?? ""))}   |   IM: ${String(issuer.municipalRegistration ?? "Não informada")}   |   Regime: ${FISCAL_TAX_REGIME_LABELS[taxRegime] ?? taxRegime}`,
    ),
    { x: 32, y, size: 8.5, font: fontRegular, color: ink },
  );
  y -= 13;
  page.drawText(
    toWinAnsiSafe(
      `Endereço: ${String(issuer.street ?? "")}, ${String(issuer.number ?? "")} - ${String(issuer.neighborhood ?? "")}, ${String(issuer.city ?? "")}/${String(issuer.uf ?? "")} - CEP ${String(issuer.postalCode ?? "")}`,
    ),
    { x: 32, y, size: 8.5, font: fontRegular, color: muted },
  );

  y -= 16;
  page.drawLine({
    start: { x: 32, y },
    end: { x: width - 32, y },
    thickness: 0.75,
    color: line,
  });

  // Tomador
  y -= 18;
  page.drawText("TOMADOR DE SERVICOS", {
    x: 32,
    y,
    size: 8.5,
    font: fontBold,
    color: accent,
  });
  y -= 14;
  page.drawText(
    toWinAnsiSafe(
      `Nome: ${String(recipient.name ?? "Consumidor final")}   |   CPF/CNPJ: ${maskCpfForDisplay(typeof recipient.cpf === "string" ? recipient.cpf : null)}`,
    ),
    { x: 32, y, size: 9, font: fontRegular, color: ink },
  );

  y -= 16;
  page.drawLine({
    start: { x: 32, y },
    end: { x: width - 32, y },
    thickness: 0.75,
    color: line,
  });

  // Discriminação dos serviços
  y -= 18;
  page.drawText("DISCRIMINACAO DOS SERVICOS", {
    x: 32,
    y,
    size: 8.5,
    font: fontBold,
    color: accent,
  });
  y -= 14;
  page.drawText(
    toWinAnsiSafe(
      `CNAE: ${String(firstClass.cnae ?? issuer.cnae ?? "-")}  |  cTribNac: ${String(firstClass.cTribNac ?? "-")}  |  NBS: ${String(firstClass.nbsCode ?? "-")}`,
    ),
    { x: 32, y, size: 8.5, font: fontRegular, color: muted },
  );
  y -= 16;

  // Cabeçalho da tabela de itens
  page.drawText("Item", { x: 32, y, size: 8, font: fontBold, color: muted });
  page.drawText("Descrição do Serviço", { x: 64, y, size: 8, font: fontBold, color: muted });
  page.drawText("Qtd", { x: 365, y, size: 8, font: fontBold, color: muted });
  page.drawText("Desconto", { x: 415, y, size: 8, font: fontBold, color: muted });
  page.drawText("Valor Líquido", { x: 488, y, size: 8, font: fontBold, color: muted });
  y -= 6;
  page.drawLine({
    start: { x: 32, y },
    end: { x: width - 32, y },
    thickness: 0.5,
    color: line,
  });
  y -= 14;

  for (const item of doc.items) {
    const qtyStr = String(item.quantityMilli / 1000);
    const totalItemDisc = item.itemDiscountCents + item.globalDiscountShareCents;
    page.drawText(String(item.lineNumber).padStart(2, "0"), {
      x: 32,
      y,
      size: 8.5,
      font: fontRegular,
      color: ink,
    });
    page.drawText(toWinAnsiSafe(item.description.slice(0, 56)), {
      x: 64,
      y,
      size: 8.5,
      font: fontRegular,
      color: ink,
    });
    page.drawText(qtyStr, { x: 368, y, size: 8.5, font: fontRegular, color: ink });
    page.drawText(formatBrl(totalItemDisc), {
      x: 415,
      y,
      size: 8.5,
      font: fontRegular,
      color: muted,
    });
    page.drawText(formatBrl(item.netCents), {
      x: 488,
      y,
      size: 8.5,
      font: fontBold,
      color: ink,
    });
    y -= 15;
    if (y < 210) break;
  }

  y -= 12;
  page.drawLine({
    start: { x: 32, y },
    end: { x: width - 32, y },
    thickness: 0.75,
    color: line,
  });

  // Resumo de Valores e Tributos
  y -= 18;
  page.drawText("VALORES E TRIBUTOS", {
    x: 32,
    y,
    size: 8.5,
    font: fontBold,
    color: accent,
  });
  y -= 16;

  const summaryPairs: Array<[string, string]> = [
    ["Valor Bruto dos Serviços", formatBrl(taxes.grossCents)],
    ["Desconto Incondicionado", formatBrl(taxes.unconditionalDiscountCents)],
    ["Base de Cálculo ISS", formatBrl(taxes.calculationBaseCents)],
    ["Alíquota ISS", `${bpsToXmlPercent(taxes.issRateBps).replace(".", ",")}%`],
    [
      "Valor ISS (informativo/retido)",
      `${formatBrl(taxes.issCents)}${taxes.issRetained ? " (Retido)" : ""}`,
    ],
    ["Valor Líquido da NFS-e", formatBrl(taxes.netPayableCents)],
  ];

  for (let i = 0; i < summaryPairs.length; i += 2) {
    const left = summaryPairs[i]!;
    const right = summaryPairs[i + 1];
    page.drawText(toWinAnsiSafe(`${left[0]}:`), {
      x: 32,
      y,
      size: 8.5,
      font: fontRegular,
      color: muted,
    });
    page.drawText(toWinAnsiSafe(left[1]), {
      x: 175,
      y,
      size: 9,
      font: fontBold,
      color: ink,
    });
    if (right) {
      page.drawText(toWinAnsiSafe(`${right[0]}:`), {
        x: 310,
        y,
        size: 8.5,
        font: fontRegular,
        color: muted,
      });
      page.drawText(toWinAnsiSafe(right[1]), {
        x: 462,
        y,
        size: 9,
        font: fontBold,
        color: ink,
      });
    }
    y -= 16;
  }

  if (doc.layoutVersion === "nt009") {
    y -= 6;
    page.drawText(
      toWinAnsiSafe(
        `NT 009 (IBS/CBS informativo): CST ${String(firstClass.ibsCbsCst ?? "000")} | cClassTrib ${String(firstClass.ibsCbsClassTrib ?? "000001")} | cIndOp ${String(firstClass.cIndOp ?? "050101")}`,
      ),
      { x: 32, y, size: 8, font: fontRegular, color: muted },
    );
  }

  // Rodapé
  page.drawLine({
    start: { x: 32, y: 56 },
    end: { x: width - 32, y: 56 },
    thickness: 0.5,
    color: line,
  });
  page.drawText(
    toWinAnsiSafe(
      isNonProd
        ? "DOCUMENTO GERADO EM SIMULACAO/HOMOLOGACAO PELO KI BELEZA — SEM VALOR FISCAL. Valide enquadramento com seu contador."
        : "Consulte a autenticidade deste DANFSe no Portal Nacional da NFS-e utilizando a chave de acesso ou QR Code.",
    ),
    { x: 32, y: 40, size: 7.5, font: fontRegular, color: muted },
  );

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}

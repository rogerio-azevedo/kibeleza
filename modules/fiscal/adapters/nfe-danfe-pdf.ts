import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import QRCode from "qrcode";
import type { FiscalDocumentRecordForAdapter } from "../adapter-contract";
import { getUfFiscalMeta } from "../catalogs";
import { formatAccessKeyGroups } from "./nfe-access-key";
import { calculateMerchandiseTaxes } from "./nfe-tax";
import { toWinAnsiSafe } from "./nfse-danfse-pdf";
import { centsToXmlDecimal } from "./nfse-tax";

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

function formatPaymentLabel(tPag: string, xPag: string | null): string {
  switch (tPag) {
    case "01":
      return "Dinheiro";
    case "03":
      return "Cartão de Crédito";
    case "04":
      return "Cartão de Débito";
    case "05":
      return "Crédito Loja";
    case "17":
      return "PIX";
    case "18":
      return "Transferência";
    default:
      return xPag ?? "Outros";
  }
}

/**
 * Gera DANFE NF-e Modelo 55 em formato A4 Retrato (595.28 x 841.89 pt).
 * Separado do DANFE-NFC-e térmico modelo 65.
 */
export async function generateDanfe55Pdf(params: {
  doc: FiscalDocumentRecordForAdapter;
  protocolNumber: string;
  authorizedAt: Date;
  accessKey: string;
}): Promise<Buffer> {
  const { doc } = params;
  const issuer = doc.issuerSnapshot;
  const recipient = doc.recipientSnapshot;
  const addr = (recipient.address ?? {}) as Record<string, unknown>;
  const taxes = calculateMerchandiseTaxes(doc);
  const isNonProd = doc.environment !== "producao" || doc.isSimulation;

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(toWinAnsiSafe(`DANFE NF-e 55 No ${doc.documentNumber} - Ki Beleza`));
  pdfDoc.setProducer("Ki Beleza Fiscal 04G.4 (NF-e 55)");

  const page = pdfDoc.addPage([595.28, 841.89]);
  const { width, height } = page.getSize();
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const ink = rgb(0.11, 0.09, 0.08);
  const muted = rgb(0.38, 0.34, 0.31);
  const line = rgb(0.84, 0.8, 0.76);
  const accent = rgb(0.62, 0.31, 0.21);
  const warnBg = rgb(0.99, 0.94, 0.88);
  const warnText = rgb(0.68, 0.24, 0.14);

  let y = height - 34;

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
        "AMBIENTE DE HOMOLOGACAO / SIMULACAO — NF-e MODELO 55 SEM VALOR FISCAL",
      ),
      { x: 74, y: y - 8, size: 9.5, font: fontBold, color: warnText },
    );
    y -= 34;
  }

  page.drawText(
    toWinAnsiSafe("DANFE — Documento Auxiliar da Nota Fiscal Eletrônica (Modelo 55)"),
    { x: 32, y, size: 13.5, font: fontBold, color: ink },
  );
  y -= 16;
  page.drawText(
    toWinAnsiSafe(
      `NF-e nº ${String(doc.documentNumber).padStart(9, "0")}  |  Série ${doc.series}  |  Saída (1)  |  Comanda #${String(doc.commandSnapshot.commandNumber ?? "-")}`,
    ),
    { x: 32, y, size: 9, font: fontRegular, color: muted },
  );
  y -= 15;
  page.drawText(
    toWinAnsiSafe(`CHAVE DE ACESSO: ${formatAccessKeyGroups(params.accessKey)}`),
    { x: 32, y, size: 8.5, font: fontBold, color: ink },
  );
  y -= 13;
  page.drawText(
    toWinAnsiSafe(
      `Protocolo de Autorização: ${params.protocolNumber}  |  Data: ${params.authorizedAt.toLocaleString("pt-BR", { timeZone: "America/Cuiaba" })}`,
    ),
    { x: 32, y, size: 8.5, font: fontRegular, color: muted },
  );

  y -= 14;
  page.drawLine({ start: { x: 32, y }, end: { x: width - 32, y }, thickness: 1, color: line });

  // Emitente
  y -= 16;
  page.drawText("EMITENTE", { x: 32, y, size: 8.5, font: fontBold, color: accent });
  y -= 13;
  page.drawText(toWinAnsiSafe(String(issuer.legalName ?? "")), {
    x: 32,
    y,
    size: 10,
    font: fontBold,
    color: ink,
  });
  y -= 13;
  page.drawText(
    toWinAnsiSafe(
      `CNPJ: ${formatCnpjDisplay(String(issuer.cnpj ?? ""))}  |  IE: ${String(issuer.stateRegistration ?? "-")}  |  CRT: ${taxes.crt}`,
    ),
    { x: 32, y, size: 8.5, font: fontRegular, color: ink },
  );
  y -= 12;
  page.drawText(
    toWinAnsiSafe(
      `${String(issuer.street ?? "")}, ${String(issuer.number ?? "")} - ${String(issuer.neighborhood ?? "")}, ${String(issuer.city ?? "")}/${String(issuer.uf ?? "")} - CEP ${String(issuer.postalCode ?? "")}`,
    ),
    { x: 32, y, size: 8.5, font: fontRegular, color: muted },
  );

  y -= 14;
  page.drawLine({ start: { x: 32, y }, end: { x: width - 32, y }, thickness: 0.75, color: line });

  // Destinatário (completo e obrigatório na 55)
  y -= 16;
  page.drawText("DESTINATARIO / REMETENTE", { x: 32, y, size: 8.5, font: fontBold, color: accent });
  y -= 13;
  page.drawText(
    toWinAnsiSafe(
      `${String(recipient.name ?? "")}  |  CPF/CNPJ: ${String(recipient.cpf ?? "-")}`,
    ),
    { x: 32, y, size: 9, font: fontBold, color: ink },
  );
  y -= 12;
  page.drawText(
    toWinAnsiSafe(
      `${String(addr.street ?? "")}, ${String(addr.number ?? "")} - ${String(addr.neighborhood ?? "")}, ${String(addr.city ?? "")}/${String(addr.state ?? "")} - CEP ${String(addr.cep ?? "")}`,
    ),
    { x: 32, y, size: 8.5, font: fontRegular, color: muted },
  );

  y -= 14;
  page.drawLine({ start: { x: 32, y }, end: { x: width - 32, y }, thickness: 0.75, color: line });

  // Itens da NF-e
  y -= 16;
  page.drawText("DADOS DOS PRODUTOS / MERCADORIAS", {
    x: 32,
    y,
    size: 8.5,
    font: fontBold,
    color: accent,
  });
  y -= 14;
  page.drawText("Cód.", { x: 32, y, size: 7.5, font: fontBold, color: muted });
  page.drawText("Descrição", { x: 88, y, size: 7.5, font: fontBold, color: muted });
  page.drawText("NCM", { x: 280, y, size: 7.5, font: fontBold, color: muted });
  page.drawText("CFOP", { x: 332, y, size: 7.5, font: fontBold, color: muted });
  page.drawText("CSOSN", { x: 368, y, size: 7.5, font: fontBold, color: muted });
  page.drawText("Qtd", { x: 408, y, size: 7.5, font: fontBold, color: muted });
  page.drawText("Desc.", { x: 444, y, size: 7.5, font: fontBold, color: muted });
  page.drawText("Total", { x: 500, y, size: 7.5, font: fontBold, color: muted });
  y -= 6;
  page.drawLine({ start: { x: 32, y }, end: { x: width - 32, y }, thickness: 0.5, color: line });
  y -= 13;

  for (const it of taxes.items) {
    page.drawText(toWinAnsiSafe(it.cProd.slice(0, 10)), { x: 32, y, size: 8, font: fontRegular, color: ink });
    page.drawText(toWinAnsiSafe(it.xProd.slice(0, 34)), { x: 88, y, size: 8, font: fontRegular, color: ink });
    page.drawText(it.ncm, { x: 280, y, size: 8, font: fontRegular, color: muted });
    page.drawText(it.cfop, { x: 332, y, size: 8, font: fontRegular, color: muted });
    page.drawText(it.csosn, { x: 368, y, size: 8, font: fontRegular, color: muted });
    page.drawText(`${it.qComMilli / 1000} ${it.uCom}`, { x: 408, y, size: 8, font: fontRegular, color: ink });
    page.drawText(formatBrl(it.vDescCents), { x: 444, y, size: 8, font: fontRegular, color: muted });
    page.drawText(formatBrl(it.vLiqCents), { x: 500, y, size: 8, font: fontBold, color: ink });
    y -= 14;
    if (y < 190) break;
  }

  y -= 10;
  page.drawLine({ start: { x: 32, y }, end: { x: width - 32, y }, thickness: 0.75, color: line });

  // Totais e Pagamentos
  y -= 16;
  page.drawText(
    toWinAnsiSafe(
      `Valor Produtos: ${formatBrl(taxes.vProdCents)}   |   Desconto: ${formatBrl(taxes.vDescCents)}   |   ICMS: ${formatBrl(taxes.vIcmsCents)}   |   TOTAL NF-e: ${formatBrl(taxes.vNfCents)}`,
    ),
    { x: 32, y, size: 9, font: fontBold, color: ink },
  );
  y -= 16;
  const payText = taxes.payments
    .map((p) => `${formatPaymentLabel(p.tPag, p.xPag)}: ${formatBrl(p.vPagCents)}`)
    .join("  |  ");
  page.drawText(
    toWinAnsiSafe(
      `Pagamentos: ${payText}${taxes.vTrocoCents > 0 ? `  |  Troco: ${formatBrl(taxes.vTrocoCents)}` : ""}`,
    ),
    { x: 32, y, size: 8.5, font: fontRegular, color: muted },
  );

  page.drawLine({ start: { x: 32, y: 54 }, end: { x: width - 32, y: 54 }, thickness: 0.5, color: line });
  page.drawText(
    toWinAnsiSafe(
      isNonProd
        ? "DANFE NF-e 55 GERADO EM SIMULACAO/HOMOLOGACAO — SEM VALOR FISCAL."
        : "Consulte a autenticidade desta NF-e no portal nacional (www.nfe.fazenda.gov.br) usando a chave de acesso.",
    ),
    { x: 32, y: 38, size: 7.5, font: fontRegular, color: muted },
  );

  return Buffer.from(await pdfDoc.save());
}

/**
 * Gera DANFE-NFC-e Modelo 65 em formato cupom térmico 80mm (226.77 pt de largura)
 * com QR Code v2 embutido e URL de consulta SEFAZ estadual — NUNCA reutiliza DANFE A4!
 */
export async function generateDanfeNfce65Pdf(params: {
  doc: FiscalDocumentRecordForAdapter;
  protocolNumber: string;
  authorizedAt: Date;
  accessKey: string;
  qrCodeUrl: string;
}): Promise<Buffer> {
  const { doc } = params;
  const issuer = doc.issuerSnapshot;
  const recipient = doc.recipientSnapshot;
  const uf = String(issuer.uf ?? "MT").toUpperCase();
  const meta = getUfFiscalMeta(uf);
  const taxes = calculateMerchandiseTaxes(doc);
  const isNonProd = doc.environment !== "producao" || doc.isSimulation;

  const width = 226.77; // 80mm em pontos PDF (80 / 25.4 * 72)
  const height = Math.max(460, 390 + taxes.items.length * 22 + taxes.payments.length * 14);

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(toWinAnsiSafe(`DANFE NFC-e 65 No ${doc.documentNumber} - Ki Beleza`));
  pdfDoc.setProducer("Ki Beleza Fiscal 04G.4 (NFC-e 65 80mm)");

  const page = pdfDoc.addPage([width, height]);
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const ink = rgb(0.08, 0.08, 0.08);
  const muted = rgb(0.32, 0.32, 0.32);
  const warnText = rgb(0.68, 0.2, 0.12);
  const line = rgb(0.7, 0.7, 0.7);
  const m = 10;

  let y = height - 16;

  const drawCentered = (text: string, size: number, bold = false, color = ink) => {
    const safe = toWinAnsiSafe(text);
    const f = bold ? fontBold : fontRegular;
    const w = f.widthOfTextAtSize(safe, size);
    page.drawText(safe, {
      x: Math.max(m, (width - w) / 2),
      y,
      size,
      font: f,
      color,
    });
    y -= size + 4;
  };

  const drawSep = () => {
    page.drawLine({
      start: { x: m, y: y + 2 },
      end: { x: width - m, y: y + 2 },
      thickness: 0.5,
      color: line,
    });
    y -= 8;
  };

  // Cabeçalho do Emitente (cupom 80mm)
  drawCentered(String(issuer.tradeName || issuer.legalName || "").slice(0, 34), 8.5, true);
  drawCentered(
    `CNPJ: ${formatCnpjDisplay(String(issuer.cnpj ?? ""))}  IE: ${String(issuer.stateRegistration ?? "-")}`,
    6.8,
  );
  drawCentered(
    `${String(issuer.street ?? "")}, ${String(issuer.number ?? "")} - ${String(issuer.city ?? "")}/${uf}`.slice(
      0,
      44,
    ),
    6.5,
    false,
    muted,
  );
  drawSep();

  drawCentered("DANFE NFC-e — Documento Auxiliar", 7.5, true);
  drawCentered("Nota Fiscal de Consumidor Eletrônica", 7, false, muted);
  if (isNonProd) {
    drawCentered("EMITIDA EM HOMOLOGACAO / SIMULACAO", 7.2, true, warnText);
    drawCentered("SEM VALOR FISCAL", 7.5, true, warnText);
  }
  drawSep();

  // Cabeçalho itens
  page.drawText("ITEM / DESCRICAO", { x: m, y, size: 6.5, font: fontBold, color: muted });
  page.drawText("TOTAL", { x: width - m - 36, y, size: 6.5, font: fontBold, color: muted });
  y -= 10;

  for (const it of taxes.items) {
    page.drawText(
      toWinAnsiSafe(`${String(it.lineNumber).padStart(2, "0")} ${it.xProd.slice(0, 32)}`),
      { x: m, y, size: 7, font: fontBold, color: ink },
    );
    y -= 9;
    const detail = `${it.qComMilli / 1000} ${it.uCom} x ${formatBrl(it.vUnComCents)}${it.vDescCents > 0 ? ` (-${formatBrl(it.vDescCents)})` : ""}`;
    page.drawText(toWinAnsiSafe(detail), { x: m + 4, y, size: 6.5, font: fontRegular, color: muted });
    const valStr = formatBrl(it.vLiqCents);
    const valW = fontBold.widthOfTextAtSize(valStr, 7);
    page.drawText(valStr, { x: width - m - valW, y, size: 7, font: fontBold, color: ink });
    y -= 11;
  }

  drawSep();

  // Totais
  const drawRow = (left: string, right: string, bold = false) => {
    const f = bold ? fontBold : fontRegular;
    const s = bold ? 7.5 : 7;
    page.drawText(toWinAnsiSafe(left), { x: m, y, size: s, font: f, color: ink });
    const rw = f.widthOfTextAtSize(toWinAnsiSafe(right), s);
    page.drawText(toWinAnsiSafe(right), { x: width - m - rw, y, size: s, font: f, color: ink });
    y -= 10;
  };

  drawRow("Qtd. total de itens", String(taxes.items.length));
  drawRow("Valor total R$", formatBrl(taxes.vProdCents));
  if (taxes.vDescCents > 0) {
    drawRow("Descontos R$", `-${formatBrl(taxes.vDescCents)}`);
  }
  drawRow("VALOR A PAGAR R$", formatBrl(taxes.vNfCents), true);
  y -= 2;

  for (const p of taxes.payments) {
    drawRow(formatPaymentLabel(p.tPag, p.xPag), formatBrl(p.vPagCents));
  }
  if (taxes.vTrocoCents > 0) {
    drawRow("Troco R$", formatBrl(taxes.vTrocoCents));
  }

  drawSep();

  // Consulta pela Chave de Acesso
  const consultUrl =
    doc.environment === "producao"
      ? meta.nfceConsultationUrlProd
      : meta.nfceConsultationUrlHomolog;
  drawCentered("Consulte pela Chave de Acesso em:", 6.5, true);
  drawCentered(consultUrl.replace(/^https?:\/\//, "").slice(0, 44), 6.2, false, muted);
  const grouped = formatAccessKeyGroups(params.accessKey);
  drawCentered(grouped.slice(0, 29), 6.4, true);
  drawCentered(grouped.slice(30), 6.4, true);

  drawSep();

  // Consumidor
  const rawCpf = typeof recipient.cpf === "string" ? recipient.cpf.replace(/\D/g, "") : "";
  if (rawCpf.length === 11 || rawCpf.length === 14) {
    drawCentered(`CONSUMIDOR CPF/CNPJ: ${rawCpf}`, 6.8, true);
  } else {
    drawCentered("CONSUMIDOR NAO IDENTIFICADO", 6.8, true);
  }
  drawCentered(
    `NFC-e nº ${doc.documentNumber} Série ${doc.series} — ${params.authorizedAt.toLocaleString("pt-BR", { timeZone: "America/Cuiaba" })}`,
    6.4,
    false,
    muted,
  );
  drawCentered(`Protocolo: ${params.protocolNumber}`, 6.5, false, muted);

  // QR Code v2 embutido (escaneável no cupom 80mm!)
  const qrPng = await QRCode.toBuffer(params.qrCodeUrl, {
    type: "png",
    margin: 1,
    width: 112,
  });
  const qrImg = await pdfDoc.embedPng(qrPng);
  const qrSize = 94;
  y -= qrSize + 2;
  page.drawImage(qrImg, {
    x: (width - qrSize) / 2,
    y: Math.max(18, y),
    width: qrSize,
    height: qrSize,
  });

  return Buffer.from(await pdfDoc.save());
}

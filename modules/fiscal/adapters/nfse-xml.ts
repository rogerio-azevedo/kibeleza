import crypto from "node:crypto";
import type { FiscalTaxRegime } from "@/db/schema/fiscal";
import type { FiscalDocumentRecordForAdapter } from "../adapter-contract";
import { getUfFiscalMeta } from "../catalogs";
import {
  bpsToXmlPercent,
  calculateNfseTaxes,
  centsToXmlDecimal,
  type NfseTaxResult,
} from "./nfse-tax";

const NFSE_NATIONAL_XMLNS = "http://www.sped.fazenda.gov.br/nfse";

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function formatIsoWithUfOffset(date: Date, uf: string): string {
  const meta = getUfFiscalMeta(uf);
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(meta.tzOffset);
  const sign = match?.[1] === "+" ? 1 : -1;
  const offsetMin =
    sign * (Number(match?.[2] ?? 4) * 60 + Number(match?.[3] ?? 0));
  const shifted = new Date(date.getTime() + offsetMin * 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const y = shifted.getUTCFullYear();
  const m = pad(shifted.getUTCMonth() + 1);
  const d = pad(shifted.getUTCDate());
  const hh = pad(shifted.getUTCHours());
  const mm = pad(shifted.getUTCMinutes());
  const ss = pad(shifted.getUTCSeconds());
  return `${y}-${m}-${d}T${hh}:${mm}:${ss}${meta.tzOffset}`;
}

export function formatDateYmdForUf(date: Date, uf: string): string {
  return formatIsoWithUfOffset(date, uf).slice(0, 10);
}

/**
 * Monta o identificador oficial da DPS no Padrão Nacional (45 caracteres):
 * "DPS" + cLocEmi(7) + tpInsc(1) + inscFed(14) + serie(5) + nDPS(15)
 */
export function buildDpsId(params: {
  ibgeMunicipalityCode: string;
  issuerCnpj: string;
  series: string;
  dpsNumber: number;
}): string {
  const cLoc = params.ibgeMunicipalityCode.replace(/\D/g, "").padStart(7, "0").slice(0, 7);
  const cnpj = params.issuerCnpj.replace(/[^0-9A-Za-z]/g, "").toUpperCase().padStart(14, "0").slice(0, 14);
  const serieDigits = params.series.replace(/\D/g, "") || "1";
  const serie5 = serieDigits.padStart(5, "0").slice(-5);
  const nDps15 = String(Math.max(1, Math.trunc(params.dpsNumber))).padStart(15, "0");
  return `DPS${cLoc}2${cnpj}${serie5}${nDps15}`;
}

/**
 * Monta chave determinística de 50 dígitos da NFS-e Nacional (para consulta/conciliação e eventos).
 */
export function buildNfseAccessKey(params: {
  ibgeMunicipalityCode: string;
  issuerCnpj: string;
  environment: "homologacao" | "producao";
  series: string;
  dpsNumber: number;
}): string {
  const cLoc = params.ibgeMunicipalityCode.replace(/\D/g, "").padStart(7, "0").slice(0, 7);
  const cnpjDigits = params.issuerCnpj
    .replace(/[^0-9A-Za-z]/g, "")
    .toUpperCase()
    .replace(/[A-Z]/g, (ch) => String(ch.charCodeAt(0) % 10))
    .padStart(14, "0")
    .slice(0, 14);
  const amb = params.environment === "producao" ? "1" : "2";
  const serie5 = (params.series.replace(/\D/g, "") || "1").padStart(5, "0").slice(-5);
  const n15 = String(Math.max(1, Math.trunc(params.dpsNumber))).padStart(15, "0");
  const suffixHash = crypto
    .createHash("sha256")
    .update(`${cLoc}:${cnpjDigits}:${amb}:${serie5}:${n15}`)
    .digest("hex")
    .replace(/[a-f]/g, (c) => String(parseInt(c, 16) % 10))
    .slice(0, 7);
  return `${cLoc}2${cnpjDigits}${amb}${serie5}${n15}${suffixHash}`;
}

export type BuiltNfseDpsResult = {
  dpsId: string;
  accessKey: string;
  dpsXml: string;
  layoutVersion: "nt004" | "nt009";
  schemaVersion: "1.00" | "1.01";
  taxes: NfseTaxResult;
  qrCodeUrl: string;
};

export function validateNfseSnapshot(doc: FiscalDocumentRecordForAdapter): {
  valid: true;
} | {
  valid: false;
  code: string;
  message: string;
} {
  const issuer = doc.issuerSnapshot;
  const cnpj = String(issuer.cnpj ?? "").replace(/[^0-9A-Za-z]/g, "");
  const cLoc = String(issuer.ibgeMunicipalityCode ?? "").replace(/\D/g, "");
  if (cnpj.length !== 14) {
    return {
      valid: false,
      code: "E0101",
      message: "CNPJ do prestador ausente ou inválido no snapshot fiscal.",
    };
  }
  if (cLoc.length !== 7) {
    return {
      valid: false,
      code: "E0102",
      message: "Código IBGE do município do prestador inválido (7 dígitos obrigatórios).",
    };
  }
  if (doc.items.length === 0 || doc.netCents <= 0) {
    return {
      valid: false,
      code: "E0110",
      message: "NFS-e requer ao menos um serviço com valor líquido positivo.",
    };
  }
  const firstClass = doc.items[0]!.fiscalClassificationSnapshot;
  const cTribNac = String(firstClass.cTribNac ?? "").replace(/\D/g, "");
  if (cTribNac.length !== 6) {
    return {
      valid: false,
      code: "E0160",
      message:
        "Código de Tributação Nacional (cTribNac) ausente ou inválido no perfil fiscal do serviço.",
    };
  }
  return { valid: true };
}

/**
 * Monta XML DPS (Declaração de Prestação de Serviços) do Padrão Nacional NFS-e
 * com suporte versionado a leiaute `nt004` (1.00) e `nt009` (1.01 com bloco IBS/CBS).
 */
export function buildNfseDpsXml(params: {
  doc: FiscalDocumentRecordForAdapter;
  issuedAt?: Date;
}): BuiltNfseDpsResult {
  const { doc } = params;
  const issuedAt = params.issuedAt ?? new Date();
  const issuer = doc.issuerSnapshot;
  const recipient = doc.recipientSnapshot;
  const firstClass = doc.items[0]?.fiscalClassificationSnapshot ?? {};

  const uf = String(issuer.uf ?? "MT").toUpperCase();
  const cLocEmi = String(issuer.ibgeMunicipalityCode ?? "5103403").replace(/\D/g, "");
  const cnpj = String(issuer.cnpj ?? "").replace(/[^0-9A-Za-z]/g, "").toUpperCase();
  const im = issuer.municipalRegistration
    ? String(issuer.municipalRegistration).trim()
    : null;
  const taxRegime = (String(issuer.taxRegime ?? "simples_nacional") as FiscalTaxRegime);

  const layoutVersion: "nt004" | "nt009" =
    doc.layoutVersion === "nt004" ? "nt004" : "nt009";
  const schemaVersion: "1.00" | "1.01" =
    layoutVersion === "nt009" ? "1.01" : "1.00";

  const dpsNumber = doc.dpsNumber ?? doc.documentNumber;
  const series = (doc.series.replace(/\D/g, "") || "1").slice(0, 5);
  const dpsId = buildDpsId({
    ibgeMunicipalityCode: cLocEmi,
    issuerCnpj: cnpj,
    series,
    dpsNumber,
  });
  const accessKey =
    doc.accessKey ??
    buildNfseAccessKey({
      ibgeMunicipalityCode: cLocEmi,
      issuerCnpj: cnpj,
      environment: doc.environment,
      series,
      dpsNumber,
    });

  const issRateBps = Number(firstClass.issRateBps ?? doc.taxSummarySnapshot.issRateBps ?? 0);
  const issRetained = Boolean(firstClass.issRetained ?? doc.taxSummarySnapshot.issRetained ?? false);

  const taxes = calculateNfseTaxes({
    grossCents: doc.grossCents,
    unconditionalDiscountCents: doc.discountCents,
    issRateBps,
    issRetained,
    taxRegime,
  });

  const tpAmb = doc.environment === "producao" ? "1" : "2";
  const dhEmi = formatIsoWithUfOffset(issuedAt, uf);
  const dCompet = formatDateYmdForUf(issuedAt, uf);

  // Tomador: só inclui documento fiscal quando CPF/CNPJ realmente existir (jamais fabrica CPF/endereço!)
  const rawCpf = typeof recipient.cpf === "string" ? recipient.cpf.replace(/\D/g, "") : "";
  const recipientName =
    typeof recipient.name === "string" && recipient.name.trim().length > 0
      ? recipient.name.trim()
      : null;
  const recipientEmail =
    typeof recipient.email === "string" && recipient.email.trim().length > 0
      ? recipient.email.trim()
      : null;

  let tomaXml = "";
  if (rawCpf.length === 11 || rawCpf.length === 14) {
    const idTag = rawCpf.length === 14 ? `<CNPJ>${rawCpf}</CNPJ>` : `<CPF>${rawCpf}</CPF>`;
    const nameTag = recipientName
      ? `<xNome>${escapeXml(recipientName.slice(0, 150))}</xNome>`
      : "";
    const emailTag = recipientEmail
      ? `<email>${escapeXml(recipientEmail.slice(0, 80))}</email>`
      : "";
    tomaXml = `<toma>${idTag}${nameTag}${emailTag}</toma>`;
  }

  // Discriminação consolidada dos serviços deste grupo fiscal
  const cmdNum = doc.commandSnapshot.commandNumber;
  const descLines = doc.items.map((it) => {
    const qty = it.quantityMilli / 1000;
    return `${it.description} (${qty}x R$ ${centsToXmlDecimal(it.netCents).replace(".", ",")})`;
  });
  const xDescServ = `${descLines.join("; ")}${cmdNum ? ` — Ref. Comanda #${String(cmdNum)}` : ""}`.slice(
    0,
    2000,
  );

  const cTribNac = String(firstClass.cTribNac ?? "060101").replace(/\D/g, "").padStart(6, "0").slice(0, 6);
  const cTribMun =
    typeof firstClass.cTribMun === "string" && firstClass.cTribMun.trim()
      ? `<cTribMun>${escapeXml(firstClass.cTribMun.trim())}</cTribMun>`
      : "";
  const cNbs =
    typeof firstClass.nbsCode === "string" && firstClass.nbsCode.trim()
      ? `<cNBS>${escapeXml(firstClass.nbsCode.replace(/\D/g, "").slice(0, 9))}</cNBS>`
      : "";

  const vDescXml =
    taxes.unconditionalDiscountCents > 0
      ? `<vDescCondIncond><vDescIncond>${centsToXmlDecimal(taxes.unconditionalDiscountCents)}</vDescIncond></vDescCondIncond>`
      : "";

  const pAliqXml =
    taxes.issRateBps > 0 && (taxes.opSimpNac === "1" || taxes.issRetained)
      ? `<pAliq>${bpsToXmlPercent(taxes.issRateBps)}</pAliq>`
      : "";

  const regApTribSnXml = taxes.regApTribSN
    ? `<regApTribSN>${taxes.regApTribSN}</regApTribSN>`
    : "";

  // Bloco IBS/CBS versionado (Nota Técnica 009 — Reforma Tributária 2026)
  let ibsCbsXml = "";
  if (layoutVersion === "nt009") {
    const finNfse = escapeXml(String(firstClass.finNfse ?? "0"));
    const indFinal = escapeXml(String(firstClass.indFinal ?? "1"));
    const cIndOp = escapeXml(String(firstClass.cIndOp ?? "050101"));
    const indDest = escapeXml(String(firstClass.indDest ?? "0"));
    const cst = escapeXml(String(firstClass.ibsCbsCst ?? "000"));
    const cClassTrib = escapeXml(String(firstClass.ibsCbsClassTrib ?? "000001"));
    ibsCbsXml = `<IBSCBS><finNFSe>${finNfse}</finNFSe><indFinal>${indFinal}</indFinal><cIndOp>${cIndOp}</cIndOp><indDest>${indDest}</indDest><valores><trib><gIBSCBS><CST>${cst}</CST><cClassTrib>${cClassTrib}</cClassTrib></gIBSCBS></trib></valores></IBSCBS>`;
  }

  const dpsXml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<DPS xmlns="${NFSE_NATIONAL_XMLNS}" versao="${schemaVersion}">`,
    `<infDPS Id="${dpsId}">`,
    `<tpAmb>${tpAmb}</tpAmb>`,
    `<dhEmi>${dhEmi}</dhEmi>`,
    `<verAplic>KiBeleza-04G3</verAplic>`,
    `<serie>${escapeXml(series)}</serie>`,
    `<nDPS>${dpsNumber}</nDPS>`,
    `<dCompet>${dCompet}</dCompet>`,
    `<tpEmit>1</tpEmit>`,
    `<cLocEmi>${cLocEmi}</cLocEmi>`,
    `<prest>`,
    `<CNPJ>${cnpj}</CNPJ>`,
    im ? `<IM>${escapeXml(im)}</IM>` : "",
    `<regTrib><opSimpNac>${taxes.opSimpNac}</opSimpNac>${regApTribSnXml}<regEspTrib>${taxes.regEspTrib}</regEspTrib></regTrib>`,
    `</prest>`,
    tomaXml,
    `<serv>`,
    `<locPrest><cLocPrest>${cLocEmi}</cLocPrest></locPrest>`,
    `<cServ><cTribNac>${cTribNac}</cTribNac>${cTribMun}<xDescServ>${escapeXml(xDescServ)}</xDescServ>${cNbs}</cServ>`,
    `</serv>`,
    `<valores>`,
    `<vServPrest><vServ>${centsToXmlDecimal(taxes.grossCents)}</vServ></vServPrest>`,
    vDescXml,
    `<trib>`,
    `<tribMun><tribISSQN>${taxes.tribIssqn}</tribISSQN><tpRetISSQN>${taxes.tpRetIssqn}</tpRetISSQN>${pAliqXml}</tribMun>`,
    `<totTrib><indTotTrib>0</indTotTrib></totTrib>`,
    `</trib>`,
    `</valores>`,
    ibsCbsXml,
    `</infDPS>`,
    `</DPS>`,
  ].join("");

  const portalHost =
    doc.environment === "producao"
      ? "https://www.nfse.gov.br/ConsultaPublica"
      : "https://www.producaorestrita.nfse.gov.br/ConsultaPublica";
  const qrCodeUrl = `${portalHost}/?tpc=1&chave=${accessKey}`;

  return {
    dpsId,
    accessKey,
    dpsXml,
    layoutVersion,
    schemaVersion,
    taxes,
    qrCodeUrl,
  };
}

/**
 * Envelopa a DPS assinada no documento `<NFSe>` autorizado (formato Padrão Nacional).
 */
export function buildNfseAuthorizedXml(params: {
  doc: FiscalDocumentRecordForAdapter;
  signedDpsXml: string;
  accessKey: string;
  protocolNumber: string;
  verificationCode: string;
  authorizedAt: Date;
  schemaVersion: "1.00" | "1.01";
}): string {
  const issuer = params.doc.issuerSnapshot;
  const uf = String(issuer.uf ?? "MT").toUpperCase();
  const dhProc = formatIsoWithUfOffset(params.authorizedAt, uf);
  const strippedDps = params.signedDpsXml.replace(/^<\?xml[^>]*\?>\s*/i, "");
  const ambGer = params.doc.environment === "producao" ? "1" : "2";
  const xLocEmi = escapeXml(String(issuer.city ?? "Cuiabá"));
  const xNomePrest = escapeXml(String(issuer.legalName ?? ""));
  const cnpj = escapeXml(String(issuer.cnpj ?? ""));

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<NFSe xmlns="${NFSE_NATIONAL_XMLNS}" versao="${params.schemaVersion}">`,
    `<infNFSe Id="NFS${params.accessKey}">`,
    `<xLocEmi>${xLocEmi}</xLocEmi>`,
    `<xLocPrestacao>${xLocEmi}</xLocPrestacao>`,
    `<nNFSe>${params.doc.documentNumber}</nNFSe>`,
    `<verAplic>SEFIN-NACIONAL-SIM-${params.doc.isSimulation ? "HOMOLOG" : "LIVE"}</verAplic>`,
    `<ambGer>${ambGer}</ambGer>`,
    `<tpEmis>1</tpEmis>`,
    `<procEmi>1</procEmi>`,
    `<cStat>100</cStat>`,
    `<dhProc>${dhProc}</dhProc>`,
    `<nProt>${escapeXml(params.protocolNumber)}</nProt>`,
    `<cVerif>${escapeXml(params.verificationCode)}</cVerif>`,
    `<emit><CNPJ>${cnpj}</CNPJ><xNome>${xNomePrest}</xNome></emit>`,
    `<valores><vLiq>${centsToXmlDecimal(params.doc.netCents)}</vLiq></valores>`,
    strippedDps,
    `</infNFSe>`,
    `</NFSe>`,
  ].join("");
}

/**
 * Monta XML `<pedRegEvento>` de cancelamento da NFS-e Nacional (evento `e101101`) pronto para assinatura XMLDSig em `infPedReg`.
 */
export function buildNfseCancelRequestXml(params: {
  doc: FiscalDocumentRecordForAdapter;
  accessKey: string;
  reason: string;
  eventDate?: Date;
}): string {
  const issuer = params.doc.issuerSnapshot;
  const uf = String(issuer.uf ?? "MT").toUpperCase();
  const cnpj = String(issuer.cnpj ?? "").replace(/[^0-9A-Za-z]/g, "").toUpperCase();
  const tpAmb = params.doc.environment === "producao" ? "1" : "2";
  const dhEvento = formatIsoWithUfOffset(params.eventDate ?? new Date(), uf);
  const preId = `PRE${params.accessKey}101101001`;
  const cleanReason = params.reason.trim().slice(0, 255);

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<pedRegEvento xmlns="${NFSE_NATIONAL_XMLNS}" versao="1.00">`,
    `<infPedReg Id="${preId}">`,
    `<tpAmb>${tpAmb}</tpAmb>`,
    `<verAplic>KiBeleza-04G3</verAplic>`,
    `<dhEvento>${dhEvento}</dhEvento>`,
    `<CNPJAutor>${cnpj}</CNPJAutor>`,
    `<chNFSe>${escapeXml(params.accessKey)}</chNFSe>`,
    `<nPedRegEvento>001</nPedRegEvento>`,
    `<e101101>`,
    `<xDesc>Cancelamento de NFS-e</xDesc>`,
    `<cMotivo>2</cMotivo>`,
    `<xMotivo>${escapeXml(cleanReason)}</xMotivo>`,
    `</e101101>`,
    `</infPedReg>`,
    `</pedRegEvento>`,
  ].join("");
}

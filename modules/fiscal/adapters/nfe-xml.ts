import type { FiscalDocumentRecordForAdapter } from "../adapter-contract";
import { getUfFiscalMeta } from "../catalogs";
import {
  buildNfeAccessKey,
  buildNfceQrCodeV2,
  type BuiltAccessKey,
} from "./nfe-access-key";
import {
  calculateMerchandiseTaxes,
  type MerchandiseTaxSummary,
} from "./nfe-tax";
import {
  bpsToXmlPercent,
  centsToXmlDecimal,
  milliToXmlQuantity,
} from "./nfse-tax";
import { escapeXml, formatIsoWithUfOffset } from "./nfse-xml";

const NFE_XMLNS = "http://www.portalfiscal.inf.br/nfe";
const HOMOLOG_DEST_NAME =
  "NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL";

export type MerchandiseValidationResult =
  | { valid: true }
  | { valid: false; code: string; message: string };

/**
 * Validação local rigorosa por modelo (NF-e 55 vs NFC-e 65).
 * Nunca inventa CPF, endereço ou CSC.
 */
export function validateMerchandiseSnapshot(
  doc: FiscalDocumentRecordForAdapter,
): MerchandiseValidationResult {
  const issuer = doc.issuerSnapshot;
  const cnpj = String(issuer.cnpj ?? "").replace(/[^0-9A-Za-z]/g, "");
  const ie = String(issuer.stateRegistration ?? "").replace(/\D/g, "");
  const cMun = String(issuer.ibgeMunicipalityCode ?? "").replace(/\D/g, "");

  if (cnpj.length !== 14) {
    return {
      valid: false,
      code: "207",
      message: "CNPJ do emitente inválido no snapshot fiscal.",
    };
  }
  if (!ie || ie.length < 6) {
    return {
      valid: false,
      code: "209",
      message:
        "Inscrição Estadual (IE) do estabelecimento obrigatória para emissão de mercadorias.",
    };
  }
  if (cMun.length !== 7) {
    return {
      valid: false,
      code: "270",
      message: "Código IBGE do município do emitente inválido (7 dígitos).",
    };
  }
  if (doc.items.length === 0 || doc.netCents <= 0) {
    return {
      valid: false,
      code: "610",
      message: "Documento de mercadoria requer ao menos um item com valor líquido positivo.",
    };
  }

  let itemsNetSum = 0;
  for (const item of doc.items) {
    const cls = item.fiscalClassificationSnapshot;
    const ncm = String(cls.ncm ?? "").replace(/\D/g, "");
    const cfop = String(cls.cfopInternal ?? "").replace(/\D/g, "");
    const csosn = String(cls.csosn ?? "").replace(/\D/g, "");
    if (ncm.length !== 8) {
      return {
        valid: false,
        code: "778",
        message: `NCM inválido (8 dígitos obrigatórios) no produto "${item.description}".`,
      };
    }
    if (cfop.length !== 4) {
      return {
        valid: false,
        code: "508",
        message: `CFOP inválido (4 dígitos obrigatórios) no produto "${item.description}".`,
      };
    }
    if (csosn.length !== 3) {
      return {
        valid: false,
        code: "384",
        message: `CSOSN inválido no produto "${item.description}".`,
      };
    }
    itemsNetSum += item.netCents;
  }

  if (itemsNetSum !== doc.netCents) {
    return {
      valid: false,
      code: "610",
      message: `Divergência de totais entre itens (${itemsNetSum}c) e total da nota (${doc.netCents}c).`,
    };
  }

  if (doc.documentType === "nfce_65") {
    if (!doc.nfceCscId?.trim() || !doc.nfceCscToken?.trim()) {
      return {
        valid: false,
        code: "NFCE_CSC_MISSING",
        message:
          "NFC-e (modelo 65) exige ID e Token CSC configurados e criptografados no estabelecimento emissor.",
      };
    }
  } else if (doc.documentType === "nfe_55") {
    const rawDoc = String(doc.recipientSnapshot.cpf ?? "").replace(/\D/g, "");
    const addr = (doc.recipientSnapshot.address ?? null) as Record<
      string,
      unknown
    > | null;
    const hasAddr =
      Boolean(addr && String(addr.street ?? "").trim()) &&
      Boolean(addr && String(addr.number ?? "").trim()) &&
      Boolean(addr && String(addr.neighborhood ?? "").trim()) &&
      Boolean(addr && String(addr.city ?? "").trim()) &&
      Boolean(addr && String(addr.state ?? "").trim().length === 2) &&
      Boolean(addr && String(addr.cep ?? "").replace(/\D/g, "").length === 8);
    if ((rawDoc.length !== 11 && rawDoc.length !== 14) || !hasAddr) {
      return {
        valid: false,
        code: "NFE55_RECIPIENT_INCOMPLETE",
        message:
          "NF-e (modelo 55) exige CPF/CNPJ e endereço completo do destinatário na ficha do cliente.",
      };
    }
  }

  return { valid: true };
}

export type BuiltMerchandiseXml = {
  model: "55" | "65";
  accessKeyInfo: BuiltAccessKey;
  unsignedNfeXml: string;
  infNFeSuplXml: string | null;
  qrCodeUrl: string | null;
  urlChave: string | null;
  taxes: MerchandiseTaxSummary;
};

function renderEmitBlock(issuer: Record<string, unknown>): string {
  const cnpj = String(issuer.cnpj ?? "").replace(/[^0-9A-Za-z]/g, "").toUpperCase();
  const xNome = escapeXml(String(issuer.legalName ?? "").slice(0, 60));
  const xFant = issuer.tradeName
    ? `<xFant>${escapeXml(String(issuer.tradeName).slice(0, 60))}</xFant>`
    : "";
  const ie = escapeXml(String(issuer.stateRegistration ?? "").replace(/\D/g, ""));
  const crt = String(Number(issuer.crt ?? 1));
  const cep = escapeXml(String(issuer.postalCode ?? "").replace(/\D/g, ""));
  const cMun = escapeXml(String(issuer.ibgeMunicipalityCode ?? "").replace(/\D/g, ""));
  const uf = escapeXml(String(issuer.uf ?? "MT").toUpperCase());

  return [
    `<emit>`,
    `<CNPJ>${cnpj}</CNPJ>`,
    `<xNome>${xNome}</xNome>`,
    xFant,
    `<enderEmit>`,
    `<xLgr>${escapeXml(String(issuer.street ?? "").slice(0, 60))}</xLgr>`,
    `<nro>${escapeXml(String(issuer.number ?? "S/N").slice(0, 20))}</nro>`,
    issuer.complement
      ? `<xCpl>${escapeXml(String(issuer.complement).slice(0, 60))}</xCpl>`
      : "",
    `<xBairro>${escapeXml(String(issuer.neighborhood ?? "").slice(0, 60))}</xBairro>`,
    `<cMun>${cMun}</cMun>`,
    `<xMun>${escapeXml(String(issuer.city ?? "").slice(0, 60))}</xMun>`,
    `<UF>${uf}</UF>`,
    `<CEP>${cep}</CEP>`,
    `<cPais>1058</cPais>`,
    `<xPais>BRASIL</xPais>`,
    `</enderEmit>`,
    `<IE>${ie}</IE>`,
    `<CRT>${crt}</CRT>`,
    `</emit>`,
  ].join("");
}

function renderDetItems(
  taxes: MerchandiseTaxSummary,
  isHomologation: boolean,
): string {
  return taxes.items
    .map((it) => {
      const prodName =
        isHomologation && it.lineNumber === 1
          ? "NOTA FISCAL EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL"
          : it.xProd;

      const icmsXml =
        taxes.crt === 3
          ? it.icmsCst === "00"
            ? `<ICMS><ICMS00><orig>${it.orig}</orig><CST>00</CST><modBC>3</modBC><vBC>${centsToXmlDecimal(it.icmsBaseCents)}</vBC><pICMS>${bpsToXmlPercent(it.icmsRateBps)}</pICMS><vICMS>${centsToXmlDecimal(it.icmsCents)}</vICMS></ICMS00></ICMS>`
            : `<ICMS><ICMS40><orig>${it.orig}</orig><CST>${it.icmsCst ?? "40"}</CST></ICMS40></ICMS>`
          : it.csosn === "500"
            ? `<ICMS><ICMSSN500><orig>${it.orig}</orig><CSOSN>500</CSOSN></ICMSSN500></ICMS>`
            : it.csosn === "101"
              ? `<ICMS><ICMSSN101><orig>${it.orig}</orig><CSOSN>101</CSOSN><pCredSN>0.00</pCredSN><vCredICMSSN>0.00</vCredICMSSN></ICMSSN101></ICMS>`
              : `<ICMS><ICMSSN102><orig>${it.orig}</orig><CSOSN>${it.csosn}</CSOSN></ICMSSN102></ICMS>`;

      const pisXml = `<PIS><PISOutr><CST>${it.pisCst}</CST><vBC>0.00</vBC><pPIS>0.00</pPIS><vPIS>0.00</vPIS></PISOutr></PIS>`;
      const cofinsXml = `<COFINS><COFINSOutr><CST>${it.cofinsCst}</CST><vBC>0.00</vBC><pCOFINS>0.00</pCOFINS><vCOFINS>0.00</vCOFINS></COFINSOutr></COFINS>`;

      return [
        `<det nItem="${it.lineNumber}">`,
        `<prod>`,
        `<cProd>${escapeXml(it.cProd)}</cProd>`,
        `<cEAN>${it.cEAN}</cEAN>`,
        `<xProd>${escapeXml(prodName)}</xProd>`,
        `<NCM>${it.ncm}</NCM>`,
        it.cest ? `<CEST>${it.cest}</CEST>` : "",
        `<CFOP>${it.cfop}</CFOP>`,
        `<uCom>${escapeXml(it.uCom)}</uCom>`,
        `<qCom>${milliToXmlQuantity(it.qComMilli)}</qCom>`,
        `<vUnCom>${centsToXmlDecimal(it.vUnComCents)}00</vUnCom>`,
        `<vProd>${centsToXmlDecimal(it.vProdCents)}</vProd>`,
        `<cEANTrib>${it.cEAN}</cEANTrib>`,
        `<uTrib>${escapeXml(it.uCom)}</uTrib>`,
        `<qTrib>${milliToXmlQuantity(it.qComMilli)}</qTrib>`,
        `<vUnTrib>${centsToXmlDecimal(it.vUnComCents)}00</vUnTrib>`,
        it.vDescCents > 0 ? `<vDesc>${centsToXmlDecimal(it.vDescCents)}</vDesc>` : "",
        `<indTot>1</indTot>`,
        `</prod>`,
        `<imposto>`,
        icmsXml,
        pisXml,
        cofinsXml,
        `</imposto>`,
        `</det>`,
      ].join("");
    })
    .join("");
}

function renderTotalBlock(taxes: MerchandiseTaxSummary): string {
  return [
    `<total><ICMSTot>`,
    `<vBC>${centsToXmlDecimal(taxes.vBcIcmsCents)}</vBC>`,
    `<vICMS>${centsToXmlDecimal(taxes.vIcmsCents)}</vICMS>`,
    `<vICMSDeson>0.00</vICMSDeson>`,
    `<vFCP>0.00</vFCP>`,
    `<vBCST>0.00</vBCST>`,
    `<vST>0.00</vST>`,
    `<vFCPST>0.00</vFCPST>`,
    `<vFCPSTRet>0.00</vFCPSTRet>`,
    `<vProd>${centsToXmlDecimal(taxes.vProdCents)}</vProd>`,
    `<vFrete>0.00</vFrete>`,
    `<vSeg>0.00</vSeg>`,
    `<vDesc>${centsToXmlDecimal(taxes.vDescCents)}</vDesc>`,
    `<vII>0.00</vII>`,
    `<vIPI>0.00</vIPI>`,
    `<vIPIDevol>0.00</vIPIDevol>`,
    `<vPIS>${centsToXmlDecimal(taxes.vPisCents)}</vPIS>`,
    `<vCOFINS>${centsToXmlDecimal(taxes.vCofinsCents)}</vCOFINS>`,
    `<vOutro>0.00</vOutro>`,
    `<vNF>${centsToXmlDecimal(taxes.vNfCents)}</vNF>`,
    `</ICMSTot></total>`,
  ].join("");
}

function renderPagBlock(taxes: MerchandiseTaxSummary): string {
  const detPags = taxes.payments
    .map((p) => {
      const cardBlock = p.isCard
        ? `<card><tpIntegra>2</tpIntegra>${p.tBand ? `<tBand>${p.tBand}</tBand>` : ""}</card>`
        : "";
      const xPagBlock = p.xPag ? `<xPag>${escapeXml(p.xPag)}</xPag>` : "";
      return `<detPag><indPag>0</indPag><tPag>${p.tPag}</tPag>${xPagBlock}<vPag>${centsToXmlDecimal(p.vPagCents)}</vPag>${cardBlock}</detPag>`;
    })
    .join("");
  const troco =
    taxes.vTrocoCents > 0
      ? `<vTroco>${centsToXmlDecimal(taxes.vTrocoCents)}</vTroco>`
      : "";
  return `<pag>${detPags}${troco}</pag>`;
}

/**
 * Monta XML NF-e Modelo 55 (destinatário completo obrigatório, `<tpImp>1</tpImp>`, `<cobr>`, sem `<infNFeSupl>`).
 */
export function buildNfe55Xml(params: {
  doc: FiscalDocumentRecordForAdapter;
  issuedAt?: Date;
}): BuiltMerchandiseXml {
  const { doc } = params;
  const issuedAt = params.issuedAt ?? new Date();
  const issuer = doc.issuerSnapshot;
  const recipient = doc.recipientSnapshot;
  const uf = String(issuer.uf ?? "MT").toUpperCase();
  const meta = getUfFiscalMeta(uf);
  const taxes = calculateMerchandiseTaxes(doc);
  const isHomolog = doc.environment !== "producao";

  const accessKeyInfo = buildNfeAccessKey({
    uf,
    issuedAt,
    issuerCnpj: String(issuer.cnpj ?? ""),
    model: "55",
    series: doc.series,
    documentNumber: doc.documentNumber,
    cnfSeed: `${doc.id}:55:${doc.documentNumber}`,
  });

  const dhEmi = formatIsoWithUfOffset(issuedAt, uf);
  const tpAmb = isHomolog ? "2" : "1";
  const cMunFg = String(issuer.ibgeMunicipalityCode ?? "5103403").replace(/\D/g, "");

  const addr = (recipient.address ?? {}) as Record<string, unknown>;
  const destUf = String(addr.state ?? uf).trim().toUpperCase();
  const idDest = destUf !== uf ? "2" : "1";
  const rawDoc = String(recipient.cpf ?? "").replace(/\D/g, "");
  const destDocTag =
    rawDoc.length === 14 ? `<CNPJ>${rawDoc}</CNPJ>` : `<CPF>${rawDoc}</CPF>`;
  const destName = isHomolog
    ? HOMOLOG_DEST_NAME
    : escapeXml(String(recipient.name ?? "").slice(0, 60));

  const destXml = [
    `<dest>`,
    destDocTag,
    `<xNome>${destName}</xNome>`,
    `<enderDest>`,
    `<xLgr>${escapeXml(String(addr.street ?? "").slice(0, 60))}</xLgr>`,
    `<nro>${escapeXml(String(addr.number ?? "S/N").slice(0, 20))}</nro>`,
    addr.complement
      ? `<xCpl>${escapeXml(String(addr.complement).slice(0, 60))}</xCpl>`
      : "",
    `<xBairro>${escapeXml(String(addr.neighborhood ?? "").slice(0, 60))}</xBairro>`,
    `<cMun>${cMunFg}</cMun>`,
    `<xMun>${escapeXml(String(addr.city ?? "").slice(0, 60))}</xMun>`,
    `<UF>${escapeXml(destUf)}</UF>`,
    `<CEP>${escapeXml(String(addr.cep ?? "").replace(/\D/g, ""))}</CEP>`,
    `<cPais>1058</cPais>`,
    `<xPais>BRASIL</xPais>`,
    `</enderDest>`,
    `<indIEDest>9</indIEDest>`,
    recipient.email
      ? `<email>${escapeXml(String(recipient.email).slice(0, 60))}</email>`
      : "",
    `</dest>`,
  ].join("");

  const cobrXml = `<cobr><fat><nFat>${doc.documentNumber}</nFat><vOrig>${centsToXmlDecimal(taxes.vProdCents)}</vOrig><vDesc>${centsToXmlDecimal(taxes.vDescCents)}</vDesc><vLiq>${centsToXmlDecimal(taxes.vNfCents)}</vLiq></fat></cobr>`;

  const unsignedNfeXml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<NFe xmlns="${NFE_XMLNS}">`,
    `<infNFe Id="NFe${accessKeyInfo.accessKey}" versao="4.00">`,
    `<ide>`,
    `<cUF>${meta.cUF}</cUF>`,
    `<cNF>${accessKeyInfo.cNF}</cNF>`,
    `<natOp>VENDA DE MERCADORIA</natOp>`,
    `<mod>55</mod>`,
    `<serie>${accessKeyInfo.series}</serie>`,
    `<nNF>${doc.documentNumber}</nNF>`,
    `<dhEmi>${dhEmi}</dhEmi>`,
    `<tpNF>1</tpNF>`,
    `<idDest>${idDest}</idDest>`,
    `<cMunFG>${cMunFg}</cMunFG>`,
    `<tpImp>1</tpImp>`,
    `<tpEmis>1</tpEmis>`,
    `<cDV>${accessKeyInfo.cDV}</cDV>`,
    `<tpAmb>${tpAmb}</tpAmb>`,
    `<finNFe>1</finNFe>`,
    `<indFinal>1</indFinal>`,
    `<indPres>1</indPres>`,
    `<procEmi>0</procEmi>`,
    `<verProc>KiBeleza-04G4-55</verProc>`,
    `</ide>`,
    renderEmitBlock(issuer),
    destXml,
    renderDetItems(taxes, isHomolog),
    renderTotalBlock(taxes),
    `<transp><modFrete>9</modFrete></transp>`,
    cobrXml,
    renderPagBlock(taxes),
    `<infAdic><infCpl>${escapeXml(`Ref. Comanda #${String(doc.commandSnapshot.commandNumber ?? "")}${doc.isSimulation ? " | SIMULACAO HOMOLOGACAO SEM VALOR FISCAL" : ""}`)}</infCpl></infAdic>`,
    `</infNFe>`,
    `</NFe>`,
  ].join("");

  return {
    model: "55",
    accessKeyInfo,
    unsignedNfeXml,
    infNFeSuplXml: null,
    qrCodeUrl: null,
    urlChave: null,
    taxes,
  };
}

/**
 * Monta XML NFC-e Modelo 65 (varejo presencial a consumidor final):
 * - `<mod>65</mod>`, `<tpImp>4</tpImp>`, `<idDest>1</idDest>`, `<indFinal>1</indFinal>`, `<indPres>1</indPres>`
 * - `<dest>` OPCIONAL (nunca inclui endereço fake nem CPF inventado!)
 * - Sem `<cobr>` (proibido no modelo 65)
 * - `<infNFeSupl>` obrigatório com QR Code v2 (SHA-1 + CSC) e `<urlChave>` da SEFAZ estadual
 */
export function buildNfce65Xml(params: {
  doc: FiscalDocumentRecordForAdapter;
  issuedAt?: Date;
}): BuiltMerchandiseXml {
  const { doc } = params;
  const issuedAt = params.issuedAt ?? new Date();
  const issuer = doc.issuerSnapshot;
  const recipient = doc.recipientSnapshot;
  const uf = String(issuer.uf ?? "MT").toUpperCase();
  const meta = getUfFiscalMeta(uf);
  const taxes = calculateMerchandiseTaxes(doc);
  const isHomolog = doc.environment !== "producao";

  const accessKeyInfo = buildNfeAccessKey({
    uf,
    issuedAt,
    issuerCnpj: String(issuer.cnpj ?? ""),
    model: "65",
    series: doc.series,
    documentNumber: doc.documentNumber,
    cnfSeed: `${doc.id}:65:${doc.documentNumber}`,
  });

  const qr = buildNfceQrCodeV2({
    accessKey: accessKeyInfo.accessKey,
    environment: doc.environment,
    uf,
    cscId: doc.nfceCscId ?? "1",
    cscToken: doc.nfceCscToken ?? "",
  });

  const dhEmi = formatIsoWithUfOffset(issuedAt, uf);
  const tpAmb = isHomolog ? "2" : "1";
  const cMunFg = String(issuer.ibgeMunicipalityCode ?? "5103403").replace(/\D/g, "");

  // Destinatário na NFC-e 65: estritamente opcional (somente quando CPF/CNPJ real existir)
  const rawDoc = String(recipient.cpf ?? "").replace(/\D/g, "");
  let destXml = "";
  if (rawDoc.length === 11 || rawDoc.length === 14) {
    const idTag =
      rawDoc.length === 14 ? `<CNPJ>${rawDoc}</CNPJ>` : `<CPF>${rawDoc}</CPF>`;
    const nameTag = isHomolog
      ? `<xNome>${HOMOLOG_DEST_NAME}</xNome>`
      : recipient.name
        ? `<xNome>${escapeXml(String(recipient.name).slice(0, 60))}</xNome>`
        : "";
    destXml = `<dest>${idTag}${nameTag}<indIEDest>9</indIEDest></dest>`;
  }

  const unsignedNfeXml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<NFe xmlns="${NFE_XMLNS}">`,
    `<infNFe Id="NFe${accessKeyInfo.accessKey}" versao="4.00">`,
    `<ide>`,
    `<cUF>${meta.cUF}</cUF>`,
    `<cNF>${accessKeyInfo.cNF}</cNF>`,
    `<natOp>VENDA A CONSUMIDOR</natOp>`,
    `<mod>65</mod>`,
    `<serie>${accessKeyInfo.series}</serie>`,
    `<nNF>${doc.documentNumber}</nNF>`,
    `<dhEmi>${dhEmi}</dhEmi>`,
    `<tpNF>1</tpNF>`,
    `<idDest>1</idDest>`,
    `<cMunFG>${cMunFg}</cMunFG>`,
    `<tpImp>4</tpImp>`,
    `<tpEmis>1</tpEmis>`,
    `<cDV>${accessKeyInfo.cDV}</cDV>`,
    `<tpAmb>${tpAmb}</tpAmb>`,
    `<finNFe>1</finNFe>`,
    `<indFinal>1</indFinal>`,
    `<indPres>1</indPres>`,
    `<procEmi>0</procEmi>`,
    `<verProc>KiBeleza-04G4-65</verProc>`,
    `</ide>`,
    renderEmitBlock(issuer),
    destXml,
    renderDetItems(taxes, isHomolog),
    renderTotalBlock(taxes),
    `<transp><modFrete>9</modFrete></transp>`,
    renderPagBlock(taxes),
    `<infAdic><infCpl>${escapeXml(`NFC-e Comanda #${String(doc.commandSnapshot.commandNumber ?? "")}${doc.isSimulation ? " | SIMULACAO HOMOLOGACAO SEM VALOR FISCAL" : ""}`)}</infCpl></infAdic>`,
    `</infNFe>`,
    `</NFe>`,
  ].join("");

  const infNFeSuplXml = `<infNFeSupl><qrCode><![CDATA[${qr.qrCodeUrl}]]></qrCode><urlChave>${escapeXml(qr.urlChave)}</urlChave></infNFeSupl>`;

  return {
    model: "65",
    accessKeyInfo,
    unsignedNfeXml,
    infNFeSuplXml,
    qrCodeUrl: qr.qrCodeUrl,
    urlChave: qr.urlChave,
    taxes,
  };
}

/**
 * Insere `<infNFeSupl>` na posição exata do schema SEFAZ (`</infNFe><infNFeSupl>...</infNFeSupl><Signature...`)
 * preservando integralmente o digest criptográfico de `<infNFe>`.
 */
export function injectInfNFeSuplBeforeSignature(
  signedNfeXml: string,
  infNFeSuplXml: string,
): string {
  const idx = signedNfeXml.indexOf("<Signature");
  if (idx === -1) {
    return signedNfeXml.replace("</NFe>", `${infNFeSuplXml}</NFe>`);
  }
  return `${signedNfeXml.slice(0, idx)}${infNFeSuplXml}${signedNfeXml.slice(idx)}`;
}

/**
 * Monta XML distribuível `<nfeProc versao="4.00">` combinando `<NFe>` assinado e `<protNFe>`.
 */
export function buildNfeProcXml(params: {
  doc: FiscalDocumentRecordForAdapter;
  signedNfeXml: string;
  accessKey: string;
  protocolNumber: string;
  authorizedAt: Date;
}): string {
  const uf = String(params.doc.issuerSnapshot.uf ?? "MT").toUpperCase();
  const dhRecbto = formatIsoWithUfOffset(params.authorizedAt, uf);
  const tpAmb = params.doc.environment === "producao" ? "1" : "2";
  const strippedNfe = params.signedNfeXml.replace(/^<\?xml[^>]*\?>\s*/i, "");

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<nfeProc xmlns="${NFE_XMLNS}" versao="4.00">`,
    strippedNfe,
    `<protNFe versao="4.00">`,
    `<infProt Id="ID${params.protocolNumber}">`,
    `<tpAmb>${tpAmb}</tpAmb>`,
    `<verAplic>SEFAZ-${uf}-SIM-${params.doc.documentType === "nfce_65" ? "65" : "55"}</verAplic>`,
    `<chNFe>${params.accessKey}</chNFe>`,
    `<dhRecbto>${dhRecbto}</dhRecbto>`,
    `<nProt>${escapeXml(params.protocolNumber)}</nProt>`,
    `<cStat>100</cStat>`,
    `<xMotivo>Autorizado o uso da ${params.doc.documentType === "nfce_65" ? "NFC-e" : "NF-e"} (SIMULACAO HOMOLOGACAO)</xMotivo>`,
    `</infProt>`,
    `</protNFe>`,
    `</nfeProc>`,
  ].join("");
}

/**
 * Monta evento de cancelamento SEFAZ (tpEvento `110111`) para assinatura XMLDSig em `infEvento`.
 */
export function buildNfeCancelEventXml(params: {
  doc: FiscalDocumentRecordForAdapter;
  accessKey: string;
  protocolNumber: string;
  reason: string;
  eventDate?: Date;
}): string {
  const issuer = params.doc.issuerSnapshot;
  const uf = String(issuer.uf ?? "MT").toUpperCase();
  const meta = getUfFiscalMeta(uf);
  const cnpj = String(issuer.cnpj ?? "").replace(/[^0-9A-Za-z]/g, "").toUpperCase();
  const tpAmb = params.doc.environment === "producao" ? "1" : "2";
  const dhEvento = formatIsoWithUfOffset(params.eventDate ?? new Date(), uf);
  const evtId = `ID110111${params.accessKey}01`;
  const xJust = params.reason.trim().slice(0, 255);

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<evento xmlns="${NFE_XMLNS}" versao="1.00">`,
    `<infEvento Id="${evtId}">`,
    `<cOrgao>${meta.cUF}</cOrgao>`,
    `<tpAmb>${tpAmb}</tpAmb>`,
    `<CNPJ>${cnpj}</CNPJ>`,
    `<chNFe>${params.accessKey}</chNFe>`,
    `<dhEvento>${dhEvento}</dhEvento>`,
    `<tpEvento>110111</tpEvento>`,
    `<nSeqEvento>1</nSeqEvento>`,
    `<verEvento>1.00</verEvento>`,
    `<detEvento versao="1.00">`,
    `<descEvento>Cancelamento</descEvento>`,
    `<nProt>${escapeXml(params.protocolNumber)}</nProt>`,
    `<xJust>${escapeXml(xJust)}</xJust>`,
    `</detEvento>`,
    `</infEvento>`,
    `</evento>`,
  ].join("");
}

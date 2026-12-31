import { calculateBpsCents } from "@/lib/money";
import type { FiscalDocumentRecordForAdapter } from "../adapter-contract";

export type MerchandisePaymentXmlEntry = {
  tPag: string;
  xPag: string | null;
  vPagCents: number;
  isCard: boolean;
  tBand: string | null;
};

export type MerchandiseTaxItemCalculation = {
  lineNumber: number;
  cProd: string;
  cEAN: string;
  xProd: string;
  ncm: string;
  cest: string | null;
  cfop: string;
  uCom: string;
  qComMilli: number;
  vUnComCents: number;
  vProdCents: number;
  vDescCents: number;
  vLiqCents: number;
  orig: string;
  csosn: string;
  icmsCst: string | null;
  icmsBaseCents: number;
  icmsRateBps: number;
  icmsCents: number;
  pisCst: string;
  cofinsCst: string;
};

export type MerchandiseTaxSummary = {
  crt: number;
  items: MerchandiseTaxItemCalculation[];
  vProdCents: number;
  vDescCents: number;
  vNfCents: number;
  vBcIcmsCents: number;
  vIcmsCents: number;
  vPisCents: number;
  vCofinsCents: number;
  vTotTribCents: number;
  payments: MerchandisePaymentXmlEntry[];
  vTrocoCents: number;
};

function mapCardBrandToTBand(brand: string | null | undefined): string {
  const b = (brand ?? "").trim().toLowerCase();
  if (b.includes("visa")) return "01";
  if (b.includes("master")) return "02";
  if (b.includes("amex") || b.includes("american")) return "03";
  if (b.includes("elo")) return "06";
  if (b.includes("hiper")) return "07";
  return "99";
}

/**
 * Mapeia meio de pagamento da comanda Ki Beleza para o código oficial SEFAZ `<tPag>` (NT 2023.004).
 */
export function mapPaymentMethodToSefazTPag(
  methodType: string,
  methodName?: string | null,
): { tPag: string; xPag: string | null; isCard: boolean } {
  switch (methodType) {
    case "cash":
      return { tPag: "01", xPag: null, isCard: false };
    case "credit_card":
      return { tPag: "03", xPag: null, isCard: true };
    case "debit_card":
      return { tPag: "04", xPag: null, isCard: true };
    case "credit_receivable":
      return { tPag: "05", xPag: null, isCard: false };
    case "pix":
      return { tPag: "17", xPag: null, isCard: false };
    case "bank_transfer":
      return { tPag: "18", xPag: null, isCard: false };
    case "voucher":
      return {
        tPag: "99",
        xPag: (methodName?.trim() || "Vale ou Voucher").slice(0, 60),
        isCard: false,
      };
    default:
      return {
        tPag: "99",
        xPag: (methodName?.trim() || "Outros meios").slice(0, 60),
        isCard: false,
      };
  }
}

/**
 * Motor fiscal determinístico em centavos inteiros para NF-e (55) e NFC-e (65).
 * Referência adaptada de `tax-engine.ts` do Facila sem ponto flutuante e com
 * suporte a pagamentos múltiplos + troco em dinheiro (`<vTroco>`).
 */
export function calculateMerchandiseTaxes(
  doc: FiscalDocumentRecordForAdapter,
): MerchandiseTaxSummary {
  const crt = Number(doc.issuerSnapshot.crt ?? 1);
  const isInterstate =
    doc.documentType === "nfe_55" &&
    typeof doc.recipientSnapshot.address === "object" &&
    doc.recipientSnapshot.address !== null &&
    String(
      (doc.recipientSnapshot.address as Record<string, unknown>).state ?? "",
    )
      .trim()
      .toUpperCase() !== String(doc.issuerSnapshot.uf ?? "MT").toUpperCase() &&
    Boolean(
      (doc.recipientSnapshot.address as Record<string, unknown>).state,
    );

  const items: MerchandiseTaxItemCalculation[] = doc.items.map((item) => {
    const cls = item.fiscalClassificationSnapshot;
    const totalDisc = item.itemDiscountCents + item.globalDiscountShareCents;
    const vLiq = item.grossCents - totalDisc;
    const cfop = isInterstate
      ? String(cls.cfopInterstate ?? "6102").replace(/\D/g, "").slice(0, 4)
      : String(cls.cfopInternal ?? "5102").replace(/\D/g, "").slice(0, 4);
    const csosn = String(cls.csosn ?? "102").replace(/\D/g, "").slice(0, 3);
    const icmsCst =
      typeof cls.icmsCst === "string" && cls.icmsCst.trim()
        ? cls.icmsCst.replace(/\D/g, "").slice(0, 2)
        : null;

    // Regime Normal (CRT 3): se CST 00 informado, calcula ICMS padrão (17% interno MT somente quando configurado; sem inventar alíquota arbitrária = 0 se não informado)
    const isNormalTaxed = crt === 3 && icmsCst === "00";
    const icmsRateBps = isNormalTaxed ? 1700 : 0;
    const icmsBaseCents = isNormalTaxed ? vLiq : 0;
    const icmsCents = isNormalTaxed ? calculateBpsCents(vLiq, icmsRateBps) : 0;

    const rawGtin = typeof cls.gtin === "string" ? cls.gtin.replace(/\D/g, "") : "";
    const cEAN =
      rawGtin.length === 8 ||
      rawGtin.length === 12 ||
      rawGtin.length === 13 ||
      rawGtin.length === 14
        ? rawGtin
        : "SEM GTIN";

    return {
      lineNumber: item.lineNumber,
      cProd: String(cls.sku ?? `PROD${item.lineNumber}`).slice(0, 60),
      cEAN,
      xProd: item.description.slice(0, 120),
      ncm: String(cls.ncm ?? "").replace(/\D/g, "").slice(0, 8),
      cest:
        typeof cls.cest === "string" && cls.cest.replace(/\D/g, "").length === 7
          ? cls.cest.replace(/\D/g, "")
          : null,
      cfop,
      uCom: String(cls.commercialUnit ?? item.unit ?? "UN")
        .toUpperCase()
        .slice(0, 6),
      qComMilli: item.quantityMilli,
      vUnComCents: item.unitPriceCents,
      vProdCents: item.grossCents,
      vDescCents: totalDisc,
      vLiqCents: vLiq,
      orig: String(Number(cls.origin ?? 0)),
      csosn,
      icmsCst,
      icmsBaseCents,
      icmsRateBps,
      icmsCents,
      pisCst: String(cls.pisCst ?? "49").replace(/\D/g, "").slice(0, 2),
      cofinsCst: String(cls.cofinsCst ?? "49").replace(/\D/g, "").slice(0, 2),
    };
  });

  const vProdCents = items.reduce((acc, i) => acc + i.vProdCents, 0);
  const vDescCents = items.reduce((acc, i) => acc + i.vDescCents, 0);
  const vNfCents = vProdCents - vDescCents;
  const vBcIcmsCents = items.reduce((acc, i) => acc + i.icmsBaseCents, 0);
  const vIcmsCents = items.reduce((acc, i) => acc + i.icmsCents, 0);

  // Pagamentos + troco (somente em dinheiro e respeitando sum(vPag) - vTroco === vNF)
  let vTrocoCents = 0;
  const rawPayments = doc.paymentsSnapshot ?? [];
  const payments: MerchandisePaymentXmlEntry[] = [];

  for (const p of rawPayments) {
    const methodType = String(p.methodType ?? "other");
    const methodName = typeof p.methodName === "string" ? p.methodName : null;
    const appliedCents = Math.max(0, Math.trunc(Number(p.amountCents ?? 0)));
    const changeCents =
      methodType === "cash"
        ? Math.max(0, Math.trunc(Number(p.changeCents ?? 0)))
        : 0;
    if (appliedCents <= 0 && rawPayments.length > 1) continue;

    const mapped = mapPaymentMethodToSefazTPag(methodType, methodName);
    vTrocoCents += changeCents;
    payments.push({
      tPag: mapped.tPag,
      xPag: mapped.xPag,
      vPagCents: appliedCents + changeCents,
      isCard: mapped.isCard,
      tBand: mapped.isCard
        ? mapCardBrandToTBand(typeof p.cardBrand === "string" ? p.cardBrand : null)
        : null,
    });
  }

  if (payments.length === 0) {
    payments.push({
      tPag: "90",
      xPag: null,
      vPagCents: 0,
      isCard: false,
      tBand: null,
    });
  }

  // Reconcilia eventual diferença de 1 centavo para satisfazer regra SEFAZ sum(vPag) - vTroco === vNF
  const sumVPag = payments.reduce((acc, p) => acc + p.vPagCents, 0);
  const expectedSumVPag = vNfCents + vTrocoCents;
  if (payments[0]!.tPag !== "90" && sumVPag !== expectedSumVPag) {
    const diff = expectedSumVPag - sumVPag;
    payments[0]!.vPagCents = Math.max(0, payments[0]!.vPagCents + diff);
  }

  return {
    crt,
    items,
    vProdCents,
    vDescCents,
    vNfCents,
    vBcIcmsCents,
    vIcmsCents,
    vPisCents: 0,
    vCofinsCents: 0,
    vTotTribCents: vIcmsCents,
    payments,
    vTrocoCents,
  };
}

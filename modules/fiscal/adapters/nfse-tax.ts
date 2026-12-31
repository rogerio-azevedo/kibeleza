import type { FiscalTaxRegime } from "@/db/schema/fiscal";
import { calculateBpsCents } from "@/lib/money";

export type NfseTaxInput = {
  grossCents: number;
  unconditionalDiscountCents: number;
  issRateBps: number;
  issRetained: boolean;
  taxRegime: FiscalTaxRegime;
  pisRetainedBps?: number;
  cofinsRetainedBps?: number;
  csllRetainedBps?: number;
  irrfRetainedBps?: number;
  inssRetainedBps?: number;
};

export type NfseTaxResult = {
  grossCents: number;
  unconditionalDiscountCents: number;
  calculationBaseCents: number;
  issRateBps: number;
  issCents: number;
  issRetained: boolean;
  pisRetainedCents: number;
  cofinsRetainedCents: number;
  csllRetainedCents: number;
  irrfRetainedCents: number;
  inssRetainedCents: number;
  totalWithheldCents: number;
  netPayableCents: number;
  opSimpNac: "1" | "2" | "3";
  regApTribSN: "1" | null;
  regEspTrib: "0";
  tribIssqn: "1";
  tpRetIssqn: "1" | "2";
};

/**
 * Formata centavos inteiros para decimal XML fixo com 2 casas (`"120.50"`) sem usar float.
 */
export function centsToXmlDecimal(cents: number): string {
  const safe = Math.trunc(cents);
  const sign = safe < 0 ? "-" : "";
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  return `${sign}${whole}.${String(frac).padStart(2, "0")}`;
}

/**
 * Formata basis points (100 bps = 1,00%) para percentual XML com 2 casas (`"2.00"`) sem float.
 */
export function bpsToXmlPercent(bps: number): string {
  return centsToXmlDecimal(Math.max(0, Math.trunc(bps)));
}

/**
 * Formata quantidade em milésimos (escala 1000) para decimal XML com 4 casas (`"1.0000"`) sem float.
 */
export function milliToXmlQuantity(milli: number): string {
  const abs = Math.max(0, Math.trunc(milli));
  const whole = Math.floor(abs / 1000);
  const frac = abs % 1000;
  return `${whole}.${String(frac).padStart(3, "0")}0`;
}

/**
 * Motor puro em centavos inteiros para cálculo de tributos da NFS-e Nacional.
 * Referência adaptada de `nfse-tax-calculator.ts` do Facila sem ponto flutuante.
 */
export function calculateNfseTaxes(input: NfseTaxInput): NfseTaxResult {
  const grossCents = Math.max(0, Math.trunc(input.grossCents));
  const unconditionalDiscountCents = Math.min(
    grossCents,
    Math.max(0, Math.trunc(input.unconditionalDiscountCents)),
  );
  const calculationBaseCents = grossCents - unconditionalDiscountCents;

  const isMei = input.taxRegime === "mei";
  const isSimples = input.taxRegime === "simples_nacional";

  const opSimpNac: "1" | "2" | "3" = isMei ? "2" : isSimples ? "3" : "1";
  const regApTribSN: "1" | null = isSimples ? "1" : null;

  const effectiveIssRateBps = isMei ? 0 : Math.max(0, Math.trunc(input.issRateBps));
  const issCents =
    effectiveIssRateBps > 0
      ? calculateBpsCents(calculationBaseCents, effectiveIssRateBps)
      : 0;
  const effectiveIssRetained = !isMei && input.issRetained && issCents > 0;

  // Retenções federais (não incidem no Simples Nacional / MEI por padrão)
  const applyFederal = !isMei && !isSimples;
  const pisRetainedCents = applyFederal
    ? calculateBpsCents(calculationBaseCents, input.pisRetainedBps ?? 0)
    : 0;
  const cofinsRetainedCents = applyFederal
    ? calculateBpsCents(calculationBaseCents, input.cofinsRetainedBps ?? 0)
    : 0;
  const csllRetainedCents = applyFederal
    ? calculateBpsCents(calculationBaseCents, input.csllRetainedBps ?? 0)
    : 0;
  const irrfRetainedCents = applyFederal
    ? calculateBpsCents(calculationBaseCents, input.irrfRetainedBps ?? 0)
    : 0;
  const inssRetainedCents = applyFederal
    ? calculateBpsCents(calculationBaseCents, input.inssRetainedBps ?? 0)
    : 0;

  const totalWithheldCents =
    (effectiveIssRetained ? issCents : 0) +
    pisRetainedCents +
    cofinsRetainedCents +
    csllRetainedCents +
    irrfRetainedCents +
    inssRetainedCents;

  const netPayableCents = Math.max(0, calculationBaseCents - totalWithheldCents);

  return {
    grossCents,
    unconditionalDiscountCents,
    calculationBaseCents,
    issRateBps: effectiveIssRateBps,
    issCents,
    issRetained: effectiveIssRetained,
    pisRetainedCents,
    cofinsRetainedCents,
    csllRetainedCents,
    irrfRetainedCents,
    inssRetainedCents,
    totalWithheldCents,
    netPayableCents,
    opSimpNac,
    regApTribSN,
    regEspTrib: "0",
    tribIssqn: "1",
    tpRetIssqn: effectiveIssRetained ? "2" : "1",
  };
}

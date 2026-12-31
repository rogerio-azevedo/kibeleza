/**
 * Motor determinístico de quantidades em precisão fixa (mili-unidades, escala 1000),
 * conversão entre unidades compatíveis e custo médio ponderado em centavos inteiros.
 * NUNCA usa ponto flutuante para acumular, converter ou arredondar saldos e custos.
 */

export const QUANTITY_SCALE = 1000;
export const QUANTITY_SCALE_BIG = BigInt(1000);

export const PRODUCT_UNITS = ["un", "fr", "cx", "ml", "l", "g", "kg"] as const;
export type ProductUnit = (typeof PRODUCT_UNITS)[number];

export type UnitDimension = "count" | "volume" | "mass";

export const UNIT_META: Record<
  ProductUnit,
  { label: string; shortLabel: string; dimension: UnitDimension; baseMultiplier: number }
> = {
  un: { label: "Unidade (un)", shortLabel: "un", dimension: "count", baseMultiplier: 1 },
  fr: { label: "Frasco (fr)", shortLabel: "fr", dimension: "count", baseMultiplier: 1 },
  cx: { label: "Caixa (cx)", shortLabel: "cx", dimension: "count", baseMultiplier: 1 },
  ml: { label: "Mililitro (ml)", shortLabel: "ml", dimension: "volume", baseMultiplier: 1 },
  l: { label: "Litro (L)", shortLabel: "L", dimension: "volume", baseMultiplier: 1000 },
  g: { label: "Grama (g)", shortLabel: "g", dimension: "mass", baseMultiplier: 1 },
  kg: { label: "Quilograma (kg)", shortLabel: "kg", dimension: "mass", baseMultiplier: 1000 },
};

export function isProductUnit(value: string): value is ProductUnit {
  return (PRODUCT_UNITS as readonly string[]).includes(value);
}

/**
 * Valida compatibilidade dimensional entre unidade de estoque e unidade de consumo,
 * retornando o fator de conversão canônico em mili-unidades de consumo por 1 unidade de estoque.
 *
 * Regras:
 * - Volume (ml, L) NUNCA converte para massa (g, kg) e vice-versa.
 * - Contínuo (ml, L, g, kg) NUNCA converte para discreto (un, fr, cx).
 * - Discreto (un, fr, cx) pode converter para discreto, volume ou massa mediante fator > 0 explícito
 *   (ex.: 1 frasco = 500 ml, 1 tubo/un = 60 g).
 * - Mesma unidade exige fator exatamente 1 (1000 milli).
 * - Mesma dimensão contínua (L -> ml, kg -> g, ml -> L, g -> kg) valida o fator físico exato.
 */
export function validateAndResolveUnitConversion(params: {
  stockUnit: ProductUnit;
  consumptionUnit: ProductUnit;
  conversionFactorMilli?: number | null;
}): { ok: true; conversionFactorMilli: number } | { ok: false; error: string } {
  const { stockUnit, consumptionUnit } = params;
  const stockMeta = UNIT_META[stockUnit];
  const consMeta = UNIT_META[consumptionUnit];

  if (stockUnit === consumptionUnit) {
    if (
      params.conversionFactorMilli !== undefined &&
      params.conversionFactorMilli !== null &&
      params.conversionFactorMilli !== QUANTITY_SCALE
    ) {
      return {
        ok: false,
        error: `Quando unidade de estoque e consumo são iguais (${stockMeta.shortLabel}), o fator de conversão deve ser 1.`,
      };
    }
    return { ok: true, conversionFactorMilli: QUANTITY_SCALE };
  }

  // Incompatibilidade estrita entre volume e massa
  if (
    (stockMeta.dimension === "volume" && consMeta.dimension === "mass") ||
    (stockMeta.dimension === "mass" && consMeta.dimension === "volume")
  ) {
    return {
      ok: false,
      error: `Conversão proibida entre dimensões incompatíveis: ${stockMeta.label} (${stockMeta.dimension === "volume" ? "volume" : "massa"}) para ${consMeta.label} (${consMeta.dimension === "volume" ? "volume" : "massa"}).`,
    };
  }

  // Unidade contínua não pode converter para embalagem discreta
  if (stockMeta.dimension !== "count" && consMeta.dimension === "count") {
    return {
      ok: false,
      error: `Conversão proibida de unidade contínua (${stockMeta.label}) para unidade discreta (${consMeta.label}).`,
    };
  }

  // Mesma dimensão contínua (L <-> ml ou kg <-> g): fator físico exato
  if (
    stockMeta.dimension === consMeta.dimension &&
    stockMeta.dimension !== "count"
  ) {
    // quantas unidades de consumo cabem em 1 unidade de estoque (em milli)
    // Ex.: L -> ml: (1000 / 1) * 1000 = 1_000_000
    // Ex.: ml -> L: (1 / 1000) * 1000 = 1
    const exactFactor = Math.trunc(
      (stockMeta.baseMultiplier * QUANTITY_SCALE) / consMeta.baseMultiplier,
    );
    if (exactFactor < 1) {
      return {
        ok: false,
        error: `Fator físico entre ${stockMeta.label} e ${consMeta.label} abaixo da precisão suportada.`,
      };
    }
    if (
      params.conversionFactorMilli !== undefined &&
      params.conversionFactorMilli !== null &&
      params.conversionFactorMilli !== exactFactor
    ) {
      return {
        ok: false,
        error: `O fator físico entre ${stockMeta.label} e ${consMeta.label} deve ser exatamente ${formatQuantityMilliPtBr(exactFactor)}.`,
      };
    }
    return { ok: true, conversionFactorMilli: exactFactor };
  }

  // Embalagem discreta (un/fr/cx) -> consumo (un/fr/cx/ml/L/g/kg) exige fator positivo explícito
  const provided = params.conversionFactorMilli;
  if (
    provided === undefined ||
    provided === null ||
    !Number.isInteger(provided) ||
    provided < 1 ||
    provided > 1_000_000_000
  ) {
    return {
      ok: false,
      error: `Informe um fator de conversão positivo válido entre ${stockMeta.label} e ${consMeta.label} (ex.: quantos ${consMeta.shortLabel} há em 1 ${stockMeta.shortLabel}).`,
    };
  }

  return { ok: true, conversionFactorMilli: provided };
}

/**
 * Converte string decimal ("2", "0,5", "25,500", "1.250,25") em mili-unidades inteiras (escala 1000).
 * Retorna `null` se vazio ou `NaN` se inválido/negativo/exceder 3 casas decimais.
 */
export function parseQuantityToMilli(raw: string | number): number | null {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) return Number.NaN;
    const str = raw.toFixed(3);
    return parseQuantityToMilli(str);
  }

  const cleaned = raw.trim().replace(/\s+/g, "");
  if (!cleaned) return null;

  let normalized = cleaned;
  if (cleaned.includes(",") && cleaned.includes(".")) {
    if (!/^\d{1,3}(\.\d{3})+(,\d{1,3})?$/.test(cleaned)) {
      return Number.NaN;
    }
    normalized = cleaned.replace(/\./g, "").replace(",", ".");
  } else if (cleaned.includes(",")) {
    normalized = cleaned.replace(",", ".");
  }

  const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(normalized);
  if (!match) return Number.NaN;

  const intPart = BigInt(match[1]!);
  const fracPart = BigInt((match[2] ?? "").padEnd(3, "0"));
  const milliBig = intPart * QUANTITY_SCALE_BIG + fracPart;

  if (milliBig < BigInt(0) || milliBig > BigInt(1_000_000_000_000)) {
    return Number.NaN;
  }
  return Number(milliBig);
}

/**
 * Formata mili-unidades inteiras em pt-BR sem perder precisão fixa.
 * Ex.: 1000 -> "1", 500 -> "0,5", 25500 -> "25,5", 125 -> "0,125".
 */
export function formatQuantityMilliPtBr(milli: number): string {
  const safe = Number.isFinite(milli) ? Math.trunc(milli) : 0;
  const negative = safe < 0;
  const abs = Math.abs(safe);
  const intPart = Math.trunc(abs / QUANTITY_SCALE);
  const frac = abs % QUANTITY_SCALE;

  const formattedInt = new Intl.NumberFormat("pt-BR").format(intPart);
  if (frac === 0) {
    return `${negative ? "−" : ""}${formattedInt}`;
  }
  const fracStr = String(frac).padStart(3, "0").replace(/0+$/, "");
  return `${negative ? "−" : ""}${formattedInt},${fracStr}`;
}

/**
 * Converte uma quantidade informada em `consumptionUnit` (em mili-unidades)
 * para a quantidade equivalente em `stockUnit` (em mili-unidades) usando BigInt half-up.
 * Se `consumptionQtyMilli > 0`, garante mínimo de 1 mili-unidade para evitar perda silenciosa.
 */
export function convertConsumptionMilliToStockMilli(params: {
  consumptionQtyMilli: number;
  conversionFactorMilli: number;
}): number {
  if (
    !Number.isInteger(params.consumptionQtyMilli) ||
    params.consumptionQtyMilli < 0
  ) {
    throw new Error("Quantidade de consumo deve ser inteiro não negativo em mili-unidades.");
  }
  if (
    !Number.isInteger(params.conversionFactorMilli) ||
    params.conversionFactorMilli < 1
  ) {
    throw new Error("Fator de conversão inválido.");
  }
  if (params.consumptionQtyMilli === 0) return 0;

  const num = BigInt(params.consumptionQtyMilli) * QUANTITY_SCALE_BIG;
  const den = BigInt(params.conversionFactorMilli);
  const rounded = (num + den / BigInt(2)) / den;
  return Number(rounded > BigInt(0) ? rounded : BigInt(1));
}

/**
 * Converte uma quantidade em `stockUnit` (em mili-unidades) para `consumptionUnit` (em mili-unidades).
 */
export function convertStockMilliToConsumptionMilli(params: {
  stockQtyMilli: number;
  conversionFactorMilli: number;
}): number {
  if (!Number.isInteger(params.stockQtyMilli) || params.stockQtyMilli < 0) {
    throw new Error("Quantidade de estoque deve ser inteiro não negativo em mili-unidades.");
  }
  if (
    !Number.isInteger(params.conversionFactorMilli) ||
    params.conversionFactorMilli < 1
  ) {
    throw new Error("Fator de conversão inválido.");
  }
  if (params.stockQtyMilli === 0) return 0;

  const num = BigInt(params.stockQtyMilli) * BigInt(params.conversionFactorMilli);
  const rounded = (num + QUANTITY_SCALE_BIG / BigInt(2)) / QUANTITY_SCALE_BIG;
  return Number(rounded);
}

/**
 * Calcula o custo total em centavos inteiros para `quantityMilli` (em stockUnit)
 * dado o custo unitário `unitCostCents` por 1 stockUnit (1000 mili-unidades).
 * Usa BigInt half-up.
 */
export function computeMovementTotalCostCents(
  quantityMilli: number,
  unitCostCents: number,
): number {
  if (!Number.isInteger(quantityMilli) || quantityMilli < 0) {
    throw new Error("Quantidade em mili-unidades inválida.");
  }
  if (!Number.isInteger(unitCostCents) || unitCostCents < 0) {
    throw new Error("Custo unitário em centavos inválido.");
  }
  if (quantityMilli === 0 || unitCostCents === 0) return 0;
  const num = BigInt(quantityMilli) * BigInt(unitCostCents);
  const rounded = (num + QUANTITY_SCALE_BIG / BigInt(2)) / QUANTITY_SCALE_BIG;
  return Number(rounded);
}

/**
 * Recalcula custo médio ponderado (em centavos inteiros por 1 stockUnit) após uma entrada.
 * 100% determinístico em BigInt (half-up).
 */
export function computeWeightedAverageCostCents(params: {
  currentQtyMilli: number;
  currentAvgCostCents: number;
  incomingQtyMilli: number;
  incomingUnitCostCents: number;
}): number {
  if (
    !Number.isInteger(params.currentQtyMilli) ||
    params.currentQtyMilli < 0 ||
    !Number.isInteger(params.incomingQtyMilli) ||
    params.incomingQtyMilli < 0 ||
    !Number.isInteger(params.currentAvgCostCents) ||
    params.currentAvgCostCents < 0 ||
    !Number.isInteger(params.incomingUnitCostCents) ||
    params.incomingUnitCostCents < 0
  ) {
    throw new Error("Parâmetros de custo médio ponderado inválidos.");
  }

  const totalQty = BigInt(params.currentQtyMilli) + BigInt(params.incomingQtyMilli);
  if (totalQty === BigInt(0)) return params.incomingUnitCostCents;
  if (params.currentQtyMilli === 0) return params.incomingUnitCostCents;
  if (params.incomingQtyMilli === 0) return params.currentAvgCostCents;

  const currentVal = BigInt(params.currentQtyMilli) * BigInt(params.currentAvgCostCents);
  const incomingVal = BigInt(params.incomingQtyMilli) * BigInt(params.incomingUnitCostCents);
  const avg = (currentVal + incomingVal + totalQty / BigInt(2)) / totalQty;
  return Number(avg);
}

/**
 * Calcula margem bruta percentual em pontos-base (0..10000) dado preço de venda e custo em centavos.
 * Retorna `null` se preço de venda for 0.
 */
export function computeGrossMarginBps(
  priceCents: number,
  costCents: number,
): number | null {
  if (!Number.isInteger(priceCents) || priceCents <= 0) return null;
  if (!Number.isInteger(costCents) || costCents < 0) return null;
  const profit = BigInt(priceCents - costCents);
  const price = BigInt(priceCents);
  const sign = profit < BigInt(0) ? BigInt(-1) : BigInt(1);
  const absProfit = profit < BigInt(0) ? -profit : profit;
  const bps = (absProfit * BigInt(10000) + price / BigInt(2)) / price;
  return Number(sign * bps);
}

/**
 * Utilitários financeiros determinísticos em centavos inteiros (BRL / pt-BR).
 * Nunca usar ponto flutuante para acumular, ratear ou arredondar valores monetários.
 */

export function formatCurrencyCentsPtBr(cents: number): string {
  const safe = Number.isFinite(cents) ? Math.trunc(cents) : 0;
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(safe / 100);
}

/**
 * Formata pontos-base (0..10000) como percentual pt-BR.
 * Ex.: 4000 -> "40%", 249 -> "2,49%", 1250 -> "12,5%".
 */
export function formatBpsPercentPtBr(bps: number): string {
  const safe = Number.isFinite(bps) ? Math.trunc(bps) : 0;
  const percent = safe / 100;
  return `${new Intl.NumberFormat("pt-BR", {
    minimumFractionDigits: safe % 100 === 0 ? 0 : safe % 10 === 0 ? 1 : 2,
    maximumFractionDigits: 2,
  }).format(percent)}%`;
}

/**
 * Converte string de valor em reais ("190", "190,50", "R$ 1.250,00") em centavos inteiros
 * usando parsing puramente decimal (sem `float * 100`).
 * Retorna `null` se vazio ou `NaN` se formato inválido/negativo.
 */
export function parseMoneyReaisToCents(raw: string): number | null {
  const cleaned = raw
    .trim()
    .replace(/^R\$\s*/i, "")
    .replace(/\s+/g, "");
  if (!cleaned) return null;

  let normalized = cleaned;
  if (cleaned.includes(",") && cleaned.includes(".")) {
    // Ex.: "1.250,50" -> "1250.50"
    if (!/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(cleaned)) {
      return Number.NaN;
    }
    normalized = cleaned.replace(/\./g, "").replace(",", ".");
  } else if (cleaned.includes(",")) {
    normalized = cleaned.replace(",", ".");
  }

  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) return Number.NaN;

  const integerPart = match[1]!;
  const fracPart = (match[2] ?? "").padEnd(2, "0");
  const cents = Number(integerPart) * 100 + Number(fracPart);

  if (!Number.isSafeInteger(cents) || cents < 0 || cents > 100_000_000) {
    return Number.NaN;
  }
  return cents;
}

/**
 * Converte string percentual ("40", "2,49", "12.5%") em pontos-base inteiros (0..10000).
 * Ex.: "40" -> 4000, "2,49" -> 249, "0" -> 0.
 */
export function parsePercentToBps(raw: string): number | null {
  const cleaned = raw.trim().replace(/%/g, "").replace(/\s+/g, "");
  if (!cleaned) return null;

  const normalized = cleaned.replace(",", ".");
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) return Number.NaN;

  const integerPart = Number(match[1]!);
  const fracPart = Number((match[2] ?? "").padEnd(2, "0"));
  const bps = integerPart * 100 + fracPart;

  if (!Number.isSafeInteger(bps) || bps < 0 || bps > 10_000) {
    return Number.NaN;
  }
  return bps;
}

/**
 * Calcula percentual em centavos inteiros com arredondamento meio-para-cima (half-up) determinístico
 * usando BigInt para evitar qualquer imprecisão de ponto flutuante.
 */
export function calculateBpsCents(baseCents: number, rateBps: number): number {
  if (!Number.isInteger(baseCents) || !Number.isInteger(rateBps)) {
    throw new Error("Base monetária e taxa em bps devem ser números inteiros.");
  }
  if (rateBps < 0 || rateBps > 10_000) {
    throw new Error("Taxa em pontos-base fora da faixa válida (0..10000).");
  }
  if (baseCents === 0 || rateBps === 0) return 0;

  const sign = baseCents < 0 ? BigInt(-1) : BigInt(1);
  const absBase = BigInt(Math.abs(baseCents));
  const bps = BigInt(rateBps);
  const rounded = (absBase * bps + BigInt(5000)) / BigInt(10000);
  return Number(sign * rounded);
}

/**
 * Rateia um valor inteiro `totalCents` proporcionalmente aos pesos positivos `weights`
 * conservando exatamente a soma (`sum(result) === totalCents`).
 * Usa método dos maiores restos (Hamilton / largest remainder) com desempate determinístico por índice.
 */
export function allocateProportionally(
  totalCents: number,
  weights: readonly number[],
): number[] {
  if (!Number.isInteger(totalCents) || totalCents < 0) {
    throw new Error("Valor para rateio deve ser inteiro não negativo.");
  }
  if (weights.length === 0) return [];
  const cleanWeights = weights.map((w) => {
    if (!Number.isInteger(w) || w < 0) {
      throw new Error("Pesos de rateio devem ser inteiros não negativos.");
    }
    return w;
  });

  const weightSum = cleanWeights.reduce((acc, w) => acc + w, 0);
  if (totalCents === 0 || weightSum === 0) {
    return cleanWeights.map(() => 0);
  }

  const totalBig = BigInt(totalCents);
  const sumBig = BigInt(weightSum);

  const floors: number[] = [];
  const remainders: Array<{ index: number; rem: bigint }> = [];
  let allocated = 0;

  for (let i = 0; i < cleanWeights.length; i++) {
    const num = totalBig * BigInt(cleanWeights[i]!);
    const fl = Number(num / sumBig);
    const rem = num % sumBig;
    floors.push(fl);
    remainders.push({ index: i, rem });
    allocated += fl;
  }

  let leftover = totalCents - allocated;
  remainders.sort((a, b) => {
    if (b.rem !== a.rem) return b.rem > a.rem ? 1 : -1;
    return a.index - b.index;
  });

  for (let i = 0; i < remainders.length && leftover > 0; i++) {
    const target = remainders[i]!;
    if (cleanWeights[target.index]! > 0) {
      floors[target.index] = floors[target.index]! + 1;
      leftover -= 1;
    }
  }

  return floors;
}

/**
 * Divide `totalCents` em `installmentsCount` parcelas inteiras determinísticas,
 * onde a ÚLTIMA parcela absorve os centavos de diferença (invariante: soma == totalCents).
 */
export function splitInstallmentsLastAbsorbs(
  totalCents: number,
  installmentsCount: number,
): number[] {
  if (!Number.isInteger(totalCents) || totalCents < 0) {
    throw new Error("Valor total para parcelamento deve ser inteiro não negativo.");
  }
  if (!Number.isInteger(installmentsCount) || installmentsCount < 1) {
    throw new Error("Quantidade de parcelas deve ser inteiro >= 1.");
  }

  const base = Math.floor(totalCents / installmentsCount);
  const remainder = totalCents - base * installmentsCount;
  const parts = Array.from({ length: installmentsCount }, () => base);
  parts[installmentsCount - 1] = base + remainder;
  return parts;
}

export type CommandTotalsInputItem = {
  itemType: "service" | "product" | "tip";
  unitPriceCents: number;
  quantity: number;
  discountCents: number;
};

export type CommandTotalsSummary = {
  subtotalServicesCents: number;
  subtotalProductsCents: number;
  subtotalTipsCents: number;
  itemDiscountsCents: number;
  discountableSubtotalCents: number;
  globalDiscountCents: number;
  grossSubtotalCents: number;
  totalDiscountCents: number;
  netTotalCents: number;
};

/**
 * Fonte única de cálculo dos totais de uma comanda (reutilizada por 04A, 04B, 04C e 04D/04E).
 * - Todos os valores são inteiros em centavos.
 * - Desconto global incide apenas sobre serviços e produtos líquidos de desconto de item
 *   (nunca sobre gorjetas e nunca excede o subtotal descontável).
 */
export function computeCommandTotals(
  activeItems: readonly CommandTotalsInputItem[],
  globalDiscountCents: number,
): CommandTotalsSummary {
  if (!Number.isInteger(globalDiscountCents) || globalDiscountCents < 0) {
    throw new Error("Desconto global deve ser um inteiro em centavos não negativo.");
  }

  let subtotalServicesCents = 0;
  let subtotalProductsCents = 0;
  let subtotalTipsCents = 0;
  let itemDiscountsCents = 0;

  for (const item of activeItems) {
    if (
      !Number.isInteger(item.unitPriceCents) ||
      item.unitPriceCents < 0 ||
      !Number.isInteger(item.quantity) ||
      item.quantity < 1 ||
      !Number.isInteger(item.discountCents) ||
      item.discountCents < 0
    ) {
      throw new Error("Item da comanda com valores monetários ou quantidade inválidos.");
    }

    const gross = item.unitPriceCents * item.quantity;
    if (item.discountCents > gross) {
      throw new Error("Desconto do item não pode ultrapassar o valor bruto do item.");
    }
    if (item.itemType === "tip" && item.discountCents > 0) {
      throw new Error("Gorjeta não pode receber desconto.");
    }

    if (item.itemType === "service") {
      subtotalServicesCents += gross;
    } else if (item.itemType === "product") {
      subtotalProductsCents += gross;
    } else {
      subtotalTipsCents += gross;
    }

    itemDiscountsCents += item.discountCents;
  }

  const discountableSubtotalCents =
    subtotalServicesCents + subtotalProductsCents - itemDiscountsCents;

  if (globalDiscountCents > discountableSubtotalCents) {
    throw new Error(
      "Desconto global não pode superar o subtotal descontável de serviços e produtos.",
    );
  }

  const grossSubtotalCents =
    subtotalServicesCents + subtotalProductsCents + subtotalTipsCents;
  const totalDiscountCents = itemDiscountsCents + globalDiscountCents;
  const netTotalCents = grossSubtotalCents - totalDiscountCents;

  return {
    subtotalServicesCents,
    subtotalProductsCents,
    subtotalTipsCents,
    itemDiscountsCents,
    discountableSubtotalCents,
    globalDiscountCents,
    grossSubtotalCents,
    totalDiscountCents,
    netTotalCents,
  };
}

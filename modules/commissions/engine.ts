import type {
  CommercialConditionMode,
  CommercialPricingSnapshot,
} from "@/db/schema/commercial-conditions";
import type {
  CommissionCalculationBase,
  CommissionRecognitionPolicy,
  CommissionRuleKind,
  CommissionRuleScope,
  CommissionRuleSnapshotKind,
  CommissionRuleSnapshotScope,
} from "@/db/schema/commissions";
import { allocateProportionally, calculateBpsCents } from "@/lib/money";

export type CandidateCommissionRule = {
  id: string;
  scopeType: CommissionRuleScope;
  locationId: string | null;
  serviceId: string | null;
  professionalProfileId: string | null;
  ruleKind: CommissionRuleKind;
  rateBps: number | null;
  fixedCents: number | null;
  calculationBaseOverride: CommissionCalculationBase | null;
  effectiveFrom: string;
  effectiveUntil: string | null;
  status: "active" | "inactive";
};

export type CommandItemForCommission = {
  commandItemId: string;
  itemType: "service" | "product" | "tip";
  servicePerformed: boolean;
  serviceId: string | null;
  professionalProfileId: string | null;
  descriptionSnapshot: string;
  professionalNameSnapshot: string | null;
  quantity: number;
  grossAmountCents: number;
  discountCents: number;
  netAmountCents: number;
  commercialConditionMode?: CommercialConditionMode;
  commercialConditionRevisionId?: string | null;
  commercialDiscountBpsSnapshot?: number;
  commercialCommissionOnlySnapshot?: boolean;
  commercialOriginalCommissionCents?: number | null;
  commercialExecutorCommissionCents?: number | null;
  commercialEffectiveCommissionBps?: number | null;
  commercialSalonShareCents?: number | null;
  commercialPricingSnapshot?: CommercialPricingSnapshot | null;
};

export type ComputedCommissionItem = {
  commandItemId: string;
  professionalProfileId: string;
  professionalNameSnapshot: string;
  serviceId: string | null;
  serviceNameSnapshot: string;
  quantity: number;
  grossServiceCents: number;
  itemDiscountCents: number;
  globalDiscountShareCents: number;
  paymentFeeShareCents: number;
  calculationBaseCents: number;
  calculationBasePolicy: CommissionCalculationBase;
  ruleId: string | null;
  ruleScopeSnapshot: CommissionRuleSnapshotScope;
  ruleKindSnapshot: CommissionRuleSnapshotKind;
  rateBpsSnapshot: number | null;
  fixedCentsSnapshot: number | null;
  ruleEffectiveFromSnapshot: string | null;
  ruleEffectiveUntilSnapshot: string | null;
  unconfigured: boolean;
  commercialConditionMode: CommercialConditionMode;
  commercialConditionRevisionId: string | null;
  commercialDiscountBpsSnapshot: number;
  commercialCommissionOnlySnapshot: boolean;
  commercialOriginalCommissionCents: number | null;
  commercialEffectiveCommissionBps: number | null;
  commercialSalonShareCents: number | null;
  commissionCents: number;
  forecastCents: number;
  dueCents: number;
  status: "forecast" | "due";
};

export type ComputedTipItem = {
  commandItemId: string;
  professionalProfileId: string;
  professionalNameSnapshot: string;
  descriptionSnapshot: string;
  amountCents: number;
};

/**
 * Verifica se dois intervalos de vigência [fromA, untilA] e [fromB, untilB] se sobrepõem.
 * `null` em `until` significa vigência em aberto (+infinito).
 */
export function hasDateRangeOverlap(
  fromA: string,
  untilA: string | null,
  fromB: string,
  untilB: string | null,
): boolean {
  const aStartsAfterBEnds = untilB !== null && fromA > untilB;
  const bStartsAfterAEnds = untilA !== null && fromB > untilA;
  return !aStartsAfterBEnds && !bStartsAfterAEnds;
}

/**
 * Verifica se uma regra está vigente na data informada (YYYY-MM-DD no fuso da unidade).
 */
export function isRuleEffectiveOnDate(
  rule: Pick<CandidateCommissionRule, "status" | "effectiveFrom" | "effectiveUntil">,
  targetDateIso: string,
): boolean {
  if (rule.status !== "active") return false;
  if (rule.effectiveFrom > targetDateIso) return false;
  if (rule.effectiveUntil !== null && rule.effectiveUntil < targetDateIso) {
    return false;
  }
  return true;
}

/**
 * Motor único de precedência de comissões (Planos 04D e 04E).
 *
 * Ordem estrita SEM acumular nem somar percentuais:
 * 1. `professional_service` (unidade específica > todas as unidades)
 * 2. `service_default` (unidade específica > todas as unidades)
 * 3. `professional_default` (unidade específica > todas as unidades)
 * 4. `organization_default` (unidade específica > todas as unidades)
 * 5. Caso nenhuma regra ativa vigente exista -> `null` ("não configurada").
 *
 * IMPORTANTE: Uma regra explícita com zero (`rule_kind = 'none'`, `0%` ou `R$ 0,00`)
 * INTERROMPE o fallback e retorna aquela regra — nunca cai para nível inferior.
 */
export function resolveEffectiveCommissionRule(params: {
  rules: readonly CandidateCommissionRule[];
  locationId: string;
  serviceId: string | null;
  professionalProfileId: string | null;
  targetDateIso: string;
}): CandidateCommissionRule | null {
  const activeOnDate = params.rules.filter((rule) =>
    isRuleEffectiveOnDate(rule, params.targetDateIso),
  );

  const pickBest = (
    matches: CandidateCommissionRule[],
  ): CandidateCommissionRule | null => {
    if (matches.length === 0) return null;
    // Prioriza especificidade de unidade (locationId === target) sobre org-wide (locationId === null)
    const unitSpecific = matches.filter(
      (r) => r.locationId === params.locationId,
    );
    const pool =
      unitSpecific.length > 0
        ? unitSpecific
        : matches.filter((r) => r.locationId === null);
    if (pool.length === 0) return null;
    // Desempate determinístico por vigência mais recente (conflitos ativos são bloqueados no cadastro)
    return [...pool].sort((a, b) =>
      b.effectiveFrom.localeCompare(a.effectiveFrom),
    )[0]!;
  };

  if (params.serviceId && params.professionalProfileId) {
    const level1 = pickBest(
      activeOnDate.filter(
        (r) =>
          r.scopeType === "professional_service" &&
          r.serviceId === params.serviceId &&
          r.professionalProfileId === params.professionalProfileId,
      ),
    );
    if (level1) return level1;
  }

  if (params.serviceId) {
    const level2 = pickBest(
      activeOnDate.filter(
        (r) =>
          r.scopeType === "service_default" &&
          r.serviceId === params.serviceId &&
          r.professionalProfileId === null,
      ),
    );
    if (level2) return level2;
  }

  if (params.professionalProfileId) {
    const level3 = pickBest(
      activeOnDate.filter(
        (r) =>
          r.scopeType === "professional_default" &&
          r.professionalProfileId === params.professionalProfileId &&
          r.serviceId === null,
      ),
    );
    if (level3) return level3;
  }

  const level4 = pickBest(
    activeOnDate.filter(
      (r) =>
        r.scopeType === "organization_default" &&
        r.serviceId === null &&
        r.professionalProfileId === null,
    ),
  );
  if (level4) return level4;

  return null;
}

/**
 * Calcula quantos centavos de `commissionCents` já estão reconhecidos como devidos
 * sob a política de reconhecimento configurada (`on_close` vs `on_settlement`).
 */
export function splitRecognitionCents(params: {
  commissionCents: number;
  recognitionPolicy: CommissionRecognitionPolicy;
  settledNumerator: number;
  settledDenominator: number;
  allReceivablesSettled: boolean;
}): { dueCents: number; forecastCents: number; status: "forecast" | "due" } {
  const {
    commissionCents,
    recognitionPolicy,
    settledNumerator,
    settledDenominator,
    allReceivablesSettled,
  } = params;

  if (recognitionPolicy === "on_close" || allReceivablesSettled) {
    return { dueCents: commissionCents, forecastCents: 0, status: "due" };
  }

  if (commissionCents <= 0) {
    return { dueCents: 0, forecastCents: 0, status: "forecast" };
  }

  if (settledDenominator <= 0 || settledNumerator <= 0) {
    return { dueCents: 0, forecastCents: commissionCents, status: "forecast" };
  }

  if (settledNumerator >= settledDenominator) {
    return { dueCents: commissionCents, forecastCents: 0, status: "due" };
  }

  // Proporção inteira determinística (half-up) usando BigInt
  const commBig = BigInt(commissionCents);
  const numBig = BigInt(settledNumerator);
  const denBig = BigInt(settledDenominator);
  const due = Number((commBig * numBig + denBig / BigInt(2)) / denBig);
  const clampedDue = Math.max(0, Math.min(commissionCents, due));
  const forecast = commissionCents - clampedDue;

  return {
    dueCents: clampedDue,
    forecastCents: forecast,
    status: forecast > 0 ? "forecast" : "due",
  };
}

/**
 * Calcula integralmente comissões de serviços realizados e gorjetas separadas
 * para uma comanda em fechamento, conservando centavos em todos os rateios.
 */
export function computeCommandCommissionPlan(params: {
  items: readonly CommandItemForCommission[];
  globalDiscountCents: number;
  totalPaymentFeesCents: number;
  locationId: string;
  occurredDateIso: string;
  defaultCalculationBase: CommissionCalculationBase;
  recognitionPolicy: CommissionRecognitionPolicy;
  settledNumerator: number;
  settledDenominator: number;
  allReceivablesSettled: boolean;
  rules: readonly CandidateCommissionRule[];
}): {
  commissions: ComputedCommissionItem[];
  tips: ComputedTipItem[];
} {
  // 1) Rateio do desconto global exclusivamente entre itens elegíveis a desconto (serviços e produtos; NUNCA gorjetas)
  const discountableIndices: number[] = [];
  const discountableWeights: number[] = [];
  params.items.forEach((item, idx) => {
    if (item.itemType === "service" || item.itemType === "product") {
      discountableIndices.push(idx);
      discountableWeights.push(Math.max(0, item.netAmountCents));
    }
  });

  const globalDiscountAlloc = allocateProportionally(
    Math.max(0, params.globalDiscountCents),
    discountableWeights,
  );
  const globalDiscountByIdx = new Map<number, number>();
  discountableIndices.forEach((itemIdx, pos) => {
    globalDiscountByIdx.set(itemIdx, globalDiscountAlloc[pos] ?? 0);
  });

  // 2) Rateio das taxas de pagamento proporcional ao valor líquido final de cada item na comanda
  const postDiscountNets = params.items.map((item, idx) => {
    const gd = globalDiscountByIdx.get(idx) ?? 0;
    return Math.max(0, item.netAmountCents - gd);
  });
  const feeAlloc = allocateProportionally(
    Math.max(0, params.totalPaymentFeesCents),
    postDiscountNets,
  );

  const commissions: ComputedCommissionItem[] = [];
  const tips: ComputedTipItem[] = [];

  params.items.forEach((item, idx) => {
    // Gorjeta SEMPRE separada por beneficiário e NUNCA entra em base de comissão
    if (item.itemType === "tip") {
      if (item.professionalProfileId && item.netAmountCents > 0) {
        tips.push({
          commandItemId: item.commandItemId,
          professionalProfileId: item.professionalProfileId,
          professionalNameSnapshot:
            item.professionalNameSnapshot ?? "Profissional",
          descriptionSnapshot: item.descriptionSnapshot,
          amountCents: item.netAmountCents,
        });
      }
      return;
    }

    // Produtos e serviços não realizados não geram comissão de serviço
    if (
      item.itemType !== "service" ||
      !item.servicePerformed ||
      !item.professionalProfileId
    ) {
      return;
    }

    const globalDiscountShareCents = globalDiscountByIdx.get(idx) ?? 0;
    const paymentFeeShareCents = feeAlloc[idx] ?? 0;

    const matchedRule = resolveEffectiveCommissionRule({
      rules: params.rules,
      locationId: params.locationId,
      serviceId: item.serviceId,
      professionalProfileId: item.professionalProfileId,
      targetDateIso: params.occurredDateIso,
    });

    const calculationBasePolicy: CommissionCalculationBase =
      matchedRule?.calculationBaseOverride ?? params.defaultCalculationBase;

    const commercialMode: CommercialConditionMode =
      item.commercialConditionMode ?? "none";

    let calculationBaseCents: number;
    let commissionCents = 0;

    if (
      commercialMode !== "none" &&
      item.commercialExecutorCommissionCents !== null &&
      item.commercialExecutorCommissionCents !== undefined
    ) {
      // Plano 04K: usa exatamente a apuração congelada pelo motor comercial por item.
      // Jamais aplica o percentual normal uma segunda vez sobre a cobrança especial,
      // preservando `rateBpsSnapshot` como a regra original (ex.: 50%) separada de
      // `commercialEffectiveCommissionBps` (ex.: 100% em Somente comissão).
      calculationBaseCents = Math.max(
        0,
        item.grossAmountCents - item.discountCents - globalDiscountShareCents,
      );
      commissionCents = item.commercialExecutorCommissionCents;
    } else {
      calculationBaseCents =
        calculationBasePolicy === "gross_service"
          ? item.grossAmountCents
          : calculationBasePolicy === "net_after_fees"
            ? Math.max(
                0,
                item.grossAmountCents -
                  item.discountCents -
                  globalDiscountShareCents -
                  paymentFeeShareCents,
              )
            : Math.max(
                0,
                item.grossAmountCents -
                  item.discountCents -
                  globalDiscountShareCents,
              );

      if (matchedRule) {
        if (matchedRule.ruleKind === "none") {
          commissionCents = 0;
        } else if (
          matchedRule.ruleKind === "percentage" &&
          matchedRule.rateBps !== null
        ) {
          commissionCents = calculateBpsCents(
            calculationBaseCents,
            matchedRule.rateBps,
          );
        } else if (
          matchedRule.ruleKind === "fixed" &&
          matchedRule.fixedCents !== null
        ) {
          commissionCents = matchedRule.fixedCents * item.quantity;
        }
      }
    }

    const recognition = splitRecognitionCents({
      commissionCents,
      recognitionPolicy: params.recognitionPolicy,
      settledNumerator: params.settledNumerator,
      settledDenominator: params.settledDenominator,
      allReceivablesSettled: params.allReceivablesSettled,
    });

    commissions.push({
      commandItemId: item.commandItemId,
      professionalProfileId: item.professionalProfileId,
      professionalNameSnapshot: item.professionalNameSnapshot ?? "Profissional",
      serviceId: item.serviceId,
      serviceNameSnapshot: item.descriptionSnapshot,
      quantity: item.quantity,
      grossServiceCents: item.grossAmountCents,
      itemDiscountCents: item.discountCents,
      globalDiscountShareCents,
      paymentFeeShareCents,
      calculationBaseCents,
      calculationBasePolicy,
      ruleId: matchedRule?.id ?? null,
      ruleScopeSnapshot: matchedRule?.scopeType ?? "unconfigured",
      ruleKindSnapshot: matchedRule?.ruleKind ?? "unconfigured",
      rateBpsSnapshot: matchedRule?.rateBps ?? null,
      fixedCentsSnapshot: matchedRule?.fixedCents ?? null,
      ruleEffectiveFromSnapshot: matchedRule?.effectiveFrom ?? null,
      ruleEffectiveUntilSnapshot: matchedRule?.effectiveUntil ?? null,
      unconfigured: matchedRule === null,
      commercialConditionMode: commercialMode,
      commercialConditionRevisionId: item.commercialConditionRevisionId ?? null,
      commercialDiscountBpsSnapshot: item.commercialDiscountBpsSnapshot ?? 0,
      commercialCommissionOnlySnapshot:
        item.commercialCommissionOnlySnapshot ?? false,
      commercialOriginalCommissionCents:
        item.commercialOriginalCommissionCents ?? null,
      commercialEffectiveCommissionBps:
        item.commercialEffectiveCommissionBps ?? null,
      commercialSalonShareCents: item.commercialSalonShareCents ?? null,
      commissionCents,
      forecastCents: recognition.forecastCents,
      dueCents: recognition.dueCents,
      status: recognition.status,
    });
  });

  return { commissions, tips };
}

import type { CommandKind } from "@/db/schema/commands";
import type {
  CommercialConditionMode,
  CommercialPricingSnapshot,
} from "@/db/schema/commercial-conditions";
import type { CommissionCalculationBase } from "@/db/schema/commissions";
import { calculateBpsCents, formatBpsPercentPtBr } from "@/lib/money";
import {
  resolveEffectiveCommissionRule,
  type CandidateCommissionRule,
} from "@/modules/commissions/engine";

export type VersionedCandidateCommissionRule = CandidateCommissionRule & {
  version: number;
};

export type ActivePersonCommercialCondition = {
  conditionId: string;
  revisionId: string;
  version: number;
  permanentDiscountBps: number;
  commissionOnly: boolean;
};

export type CommercialConditionEvaluationInput = {
  commandKind: CommandKind;
  condition: ActivePersonCommercialCondition | null;
  catalogUnitPriceCents: number | null;
  quantity: number;
  locationId: string;
  serviceId: string;
  professionalProfileId: string;
  evaluatedDateIso: string;
  defaultCalculationBase: CommissionCalculationBase;
  rules: readonly VersionedCandidateCommissionRule[];
};

export type CommercialConditionEvaluationResult =
  | {
      ok: true;
      isSpecialCondition: false;
      mode: "none";
      catalogUnitPriceCents: number;
      catalogGrossCents: number;
      commercialDiscountCents: number;
      finalChargeCents: number;
      discountReason: null;
      snapshot: null;
    }
  | {
      ok: true;
      isSpecialCondition: true;
      mode: Exclude<CommercialConditionMode, "none">;
      catalogUnitPriceCents: number;
      catalogGrossCents: number;
      commercialDiscountCents: number;
      finalChargeCents: number;
      originalCommissionCents: number;
      executorCommissionCents: number;
      effectiveCommissionBps: number | null;
      salonShareCents: number;
      discountReason: string;
      matchedRule: VersionedCandidateCommissionRule;
      snapshot: CommercialPricingSnapshot;
    }
  | {
      ok: false;
      code:
        | "MISSING_CATALOG_PRICE"
        | "INVALID_QUANTITY"
        | "FULL_COURTESY_BLOCKED"
        | "COMMISSION_ONLY_FORBIDDEN_FOR_PROFESSIONAL_CONSUMPTION"
        | "MISSING_COMMISSION_RULE"
        | "INCOMPATIBLE_CALCULATION_BASE"
        | "ZERO_ORIGINAL_COMMISSION_INCOMPATIBLE"
        | "FIXED_RULE_EXCEEDS_CATALOG"
        | "FIXED_RULE_WITH_PERMANENT_DISCOUNT_UNDEFINED"
        | "ZERO_FINAL_CHARGE_BLOCKED";
      message: string;
    };

export function resolveCommercialConditionMode(
  permanentDiscountBps: number,
  commissionOnly: boolean,
): CommercialConditionMode {
  if (commissionOnly && permanentDiscountBps > 0) {
    return "commission_only_with_discount";
  }
  if (commissionOnly) {
    return "commission_only";
  }
  if (permanentDiscountBps > 0) {
    return "permanent_discount";
  }
  return "none";
}

export function formatCommercialConditionBadge(params: {
  permanentDiscountBps: number;
  commissionOnly: boolean;
}): string {
  const mode = resolveCommercialConditionMode(
    params.permanentDiscountBps,
    params.commissionOnly,
  );
  const pct = formatBpsPercentPtBr(params.permanentDiscountBps);
  switch (mode) {
    case "none":
      return "Padrão (sem condição especial)";
    case "permanent_discount":
      return `Desconto permanente ${pct}`;
    case "commission_only":
      return "Somente comissão";
    case "commission_only_with_discount":
      return `Somente comissão + desconto ${pct}`;
  }
}

/**
 * Motor determinístico 04K de precificação e repasse por item de serviço.
 *
 * Regras absolutas (centavos inteiros, arredondamento half-up via BigInt):
 * 1) Normal (0%, Somente comissão OFF):
 *    cliente paga = tabela; executor = comissão normal sobre tabela; salão = tabela - executor.
 * 2) Somente desconto permanente (d%, Somente comissão OFF):
 *    desconto = d% sobre tabela; cliente paga = tabela - desconto;
 *    executor = regra percentual original sobre valor cobrado; salão = cobrado - executor.
 * 3) Somente comissão (0%, Somente comissão ON):
 *    comissão original = regra original sobre tabela;
 *    cliente paga = comissão original; executor = 100% do cobrado (= comissão original); salão = 0.
 * 4) Ambas (d%, Somente comissão ON):
 *    PRIMEIRO calcula comissão original sobre tabela;
 *    DEPOIS aplica desconto d% SOBRE a comissão original;
 *    cliente paga = comissão original - desconto; executor = 100% do cobrado; salão = 0.
 *
 * NUNCA aplica o percentual normal uma segunda vez sobre a cobrança especial.
 * Casos sem regra definida ou incompatíveis bloqueiam explicitamente e exigem decisão.
 */
export function evaluateCommercialConditionForServiceItem(
  input: CommercialConditionEvaluationInput,
): CommercialConditionEvaluationResult {
  if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 100) {
    return {
      ok: false,
      code: "INVALID_QUANTITY",
      message: "Quantidade do serviço inválida para cálculo comercial.",
    };
  }

  const mode = input.condition
    ? resolveCommercialConditionMode(
        input.condition.permanentDiscountBps,
        input.condition.commissionOnly,
      )
    : "none";

  if (mode === "none") {
    if (input.catalogUnitPriceCents === null) {
      return {
        ok: false,
        code: "MISSING_CATALOG_PRICE",
        message: "Serviço sem preço definido no catálogo.",
      };
    }
    const gross = input.catalogUnitPriceCents * input.quantity;
    return {
      ok: true,
      isSpecialCondition: false,
      mode: "none",
      catalogUnitPriceCents: input.catalogUnitPriceCents,
      catalogGrossCents: gross,
      commercialDiscountCents: 0,
      finalChargeCents: gross,
      discountReason: null,
      snapshot: null,
    };
  }

  const cond = input.condition!;

  if (cond.permanentDiscountBps >= 10_000) {
    return {
      ok: false,
      code: "FULL_COURTESY_BLOCKED",
      message:
        "Desconto permanente de 100% (cortesia integral) não possui regra definida e bloqueia o lançamento até decisão da gestão.",
    };
  }

  if (input.commandKind === "professional_consumption" && cond.commissionOnly) {
    return {
      ok: false,
      code: "COMMISSION_ONLY_FORBIDDEN_FOR_PROFESSIONAL_CONSUMPTION",
      message:
        "Consumo profissional exige 'Somente comissão' desligado. Ajuste a condição comercial com a gestão antes de prosseguir.",
    };
  }

  if (input.catalogUnitPriceCents === null || input.catalogUnitPriceCents <= 0) {
    return {
      ok: false,
      code: "MISSING_CATALOG_PRICE",
      message:
        "Serviço sem preço de tabela positivo definido não pode usar condição comercial automática. Defina o preço no catálogo.",
    };
  }

  const catalogUnitPriceCents = input.catalogUnitPriceCents;
  const catalogGrossCents = catalogUnitPriceCents * input.quantity;

  const matched = resolveEffectiveCommissionRule({
    rules: input.rules,
    locationId: input.locationId,
    serviceId: input.serviceId,
    professionalProfileId: input.professionalProfileId,
    targetDateIso: input.evaluatedDateIso,
  });

  if (!matched) {
    return {
      ok: false,
      code: "MISSING_COMMISSION_RULE",
      message:
        "Serviço sem regra de comissão vigente para este profissional. Cadastre uma regra de comissão antes de aplicar condição comercial especial.",
    };
  }

  const matchedRule = input.rules.find((r) => r.id === matched.id);
  if (!matchedRule) {
    return {
      ok: false,
      code: "MISSING_COMMISSION_RULE",
      message: "Regra de comissão vigente não encontrada.",
    };
  }

  const calculationBasePolicy: CommissionCalculationBase =
    matchedRule.calculationBaseOverride ?? input.defaultCalculationBase;

  if (calculationBasePolicy !== "net_service") {
    return {
      ok: false,
      code: "INCOMPATIBLE_CALCULATION_BASE",
      message:
        "Condição comercial especial exige base de cálculo líquida do serviço ('net_service'). Base bruta ou dedução de taxas exige decisão da gestão.",
    };
  }

  // 1) Calcula sempre a comissão original sobre o preço de tabela bruto do item
  let originalCommissionCents = 0;
  if (matchedRule.ruleKind === "none") {
    originalCommissionCents = 0;
  } else if (
    matchedRule.ruleKind === "percentage" &&
    matchedRule.rateBps !== null
  ) {
    originalCommissionCents = calculateBpsCents(
      catalogGrossCents,
      matchedRule.rateBps,
    );
  } else if (
    matchedRule.ruleKind === "fixed" &&
    matchedRule.fixedCents !== null
  ) {
    originalCommissionCents = matchedRule.fixedCents * input.quantity;
    if (originalCommissionCents > catalogGrossCents) {
      return {
        ok: false,
        code: "FIXED_RULE_EXCEEDS_CATALOG",
        message:
          "A comissão fixa configurada ultrapassa o valor de tabela do serviço. Revise a regra de comissão antes de prosseguir.",
      };
    }
  } else {
    return {
      ok: false,
      code: "MISSING_COMMISSION_RULE",
      message: "Regra de comissão incompleta para cálculo comercial.",
    };
  }

  let finalChargeCents = catalogGrossCents;
  let executorCommissionCents = 0;
  let effectiveCommissionBps: number | null = null;
  let salonShareCents = 0;

  if (mode === "permanent_discount") {
    // Caso 2: Desconto permanente somente (Somente comissão OFF)
    // Regra fixa + desconto permanente sem Somente comissão exige decisão gerencial
    if (matchedRule.ruleKind === "fixed" && (matchedRule.fixedCents ?? 0) > 0) {
      return {
        ok: false,
        code: "FIXED_RULE_WITH_PERMANENT_DISCOUNT_UNDEFINED",
        message:
          "Regra de comissão fixa combinada com desconto permanente (sem 'Somente comissão') exige decisão da gestão sobre manter o valor fixo ou reduzir proporcionalmente.",
      };
    }

    const discountOnCatalog = calculateBpsCents(
      catalogGrossCents,
      cond.permanentDiscountBps,
    );
    finalChargeCents = catalogGrossCents - discountOnCatalog;
    if (finalChargeCents <= 0) {
      return {
        ok: false,
        code: "ZERO_FINAL_CHARGE_BLOCKED",
        message:
          "O desconto permanente resultou em valor final zerado, exigindo decisão da gestão.",
      };
    }

    if (matchedRule.ruleKind === "none" || matchedRule.ruleKind === "fixed") {
      executorCommissionCents = 0;
      effectiveCommissionBps = 0;
    } else {
      executorCommissionCents = calculateBpsCents(
        finalChargeCents,
        matchedRule.rateBps!,
      );
      effectiveCommissionBps = matchedRule.rateBps!;
    }
    salonShareCents = finalChargeCents - executorCommissionCents;
  } else if (mode === "commission_only") {
    // Caso 3: Somente comissão (desconto permanente 0%)
    if (originalCommissionCents <= 0) {
      return {
        ok: false,
        code: "ZERO_ORIGINAL_COMMISSION_INCOMPATIBLE",
        message:
          "Não é possível aplicar 'Somente comissão' quando a comissão original do serviço é R$ 0,00.",
      };
    }
    finalChargeCents = originalCommissionCents;
    executorCommissionCents = finalChargeCents;
    effectiveCommissionBps = 10_000;
    salonShareCents = 0;
  } else {
    // Caso 4: Ambas (Somente comissão ON + Desconto permanente > 0%)
    // PRIMEIRO comissão original sobre tabela, DEPOIS desconto % sobre essa comissão original!
    if (originalCommissionCents <= 0) {
      return {
        ok: false,
        code: "ZERO_ORIGINAL_COMMISSION_INCOMPATIBLE",
        message:
          "Não é possível aplicar 'Somente comissão' com desconto quando a comissão original do serviço é R$ 0,00.",
      };
    }
    const discountOnCommission = calculateBpsCents(
      originalCommissionCents,
      cond.permanentDiscountBps,
    );
    finalChargeCents = originalCommissionCents - discountOnCommission;
    if (finalChargeCents <= 0) {
      return {
        ok: false,
        code: "ZERO_FINAL_CHARGE_BLOCKED",
        message:
          "A combinação de 'Somente comissão' com este desconto resultou em valor cobrado zerado, exigindo decisão da gestão.",
      };
    }
    executorCommissionCents = finalChargeCents;
    effectiveCommissionBps = 10_000;
    salonShareCents = 0;
  }

  const commercialDiscountCents = catalogGrossCents - finalChargeCents;
  const discountReason = `Condição comercial: ${formatCommercialConditionBadge({
    permanentDiscountBps: cond.permanentDiscountBps,
    commissionOnly: cond.commissionOnly,
  })}`;

  const snapshot: CommercialPricingSnapshot = {
    mode,
    conditionId: cond.conditionId,
    conditionRevisionId: cond.revisionId,
    conditionVersion: cond.version,
    permanentDiscountBps: cond.permanentDiscountBps,
    commissionOnly: cond.commissionOnly,
    catalogUnitPriceCents,
    quantity: input.quantity,
    catalogGrossCents,
    ruleId: matchedRule.id,
    ruleVersion: matchedRule.version,
    ruleScope: matchedRule.scopeType,
    ruleKind: matchedRule.ruleKind,
    ruleRateBps: matchedRule.rateBps,
    ruleFixedCents: matchedRule.fixedCents,
    calculationBasePolicy,
    originalCommissionCents,
    commercialDiscountCents,
    finalChargeCents,
    executorCommissionCents,
    effectiveCommissionBps,
    salonShareCents,
    evaluatedDateIso: input.evaluatedDateIso,
  };

  return {
    ok: true,
    isSpecialCondition: true,
    mode,
    catalogUnitPriceCents,
    catalogGrossCents,
    commercialDiscountCents,
    finalChargeCents,
    originalCommissionCents,
    executorCommissionCents,
    effectiveCommissionBps,
    salonShareCents,
    discountReason,
    matchedRule,
    snapshot,
  };
}

/**
 * Compara o snapshot persistido em um item de comanda com uma nova avaliação
 * atualizada (usado na prévia e no fechamento atômico para detectar mudança de
 * condição comercial, versão, preço ou regra de comissão).
 */
export function hasCommercialPricingDrifted(params: {
  stored: {
    commercialConditionMode: CommercialConditionMode;
    commercialConditionId: string | null;
    commercialConditionRevisionId: string | null;
    commercialConditionVersion: number | null;
    commercialRuleIdSnapshot: string | null;
    commercialRuleVersionSnapshot: number | null;
    commercialExecutorCommissionCents: number | null;
    unitPriceCents: number;
    discountCents: number;
    netAmountCents: number;
  };
  fresh: Extract<CommercialConditionEvaluationResult, { ok: true }>;
}): boolean {
  const { stored, fresh } = params;
  if (stored.commercialConditionMode !== fresh.mode) return true;

  if (!fresh.isSpecialCondition) {
    return (
      stored.commercialConditionId !== null ||
      stored.commercialConditionRevisionId !== null ||
      stored.commercialConditionVersion !== null
    );
  }

  const snap = fresh.snapshot;
  return (
    stored.commercialConditionId !== snap.conditionId ||
    stored.commercialConditionRevisionId !== snap.conditionRevisionId ||
    stored.commercialConditionVersion !== snap.conditionVersion ||
    stored.commercialRuleIdSnapshot !== snap.ruleId ||
    stored.commercialRuleVersionSnapshot !== snap.ruleVersion ||
    stored.unitPriceCents !== snap.catalogUnitPriceCents ||
    stored.discountCents !== snap.commercialDiscountCents ||
    stored.netAmountCents !== snap.finalChargeCents ||
    stored.commercialExecutorCommissionCents !== snap.executorCommissionCents
  );
}

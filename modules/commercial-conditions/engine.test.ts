import { describe, expect, it } from "vitest";
import { computeCommandCommissionPlan } from "@/modules/commissions/engine";
import {
  evaluateCommercialConditionForServiceItem,
  hasCommercialPricingDrifted,
  type ActivePersonCommercialCondition,
  type VersionedCandidateCommissionRule,
} from "./engine";

function makeRule(
  overrides: Partial<VersionedCandidateCommissionRule> & {
    id: string;
    scopeType: VersionedCandidateCommissionRule["scopeType"];
    ruleKind: VersionedCandidateCommissionRule["ruleKind"];
  },
): VersionedCandidateCommissionRule {
  return {
    locationId: null,
    serviceId: null,
    professionalProfileId: null,
    rateBps: null,
    fixedCents: null,
    calculationBaseOverride: null,
    effectiveFrom: "2026-01-01",
    effectiveUntil: null,
    status: "active",
    version: 1,
    ...overrides,
  };
}

function makeCondition(
  permanentDiscountBps: number,
  commissionOnly: boolean,
  overrides: Partial<ActivePersonCommercialCondition> = {},
): ActivePersonCommercialCondition {
  return {
    conditionId: "cond-1",
    revisionId: "rev-1",
    version: 1,
    permanentDiscountBps,
    commissionOnly,
    ...overrides,
  };
}

describe("Motor 04K — Condições comerciais especiais (4 casos + invariantes)", () => {
  const baseRule50 = makeRule({
    id: "rule-50",
    scopeType: "service_default",
    serviceId: "svc-1",
    ruleKind: "percentage",
    rateBps: 5000,
    version: 1,
  });

  it("Caso 1 (Normal): R$ 100, comissão 50%, sem condição -> cliente paga R$ 100, executor R$ 50, salão R$ 50", () => {
    const evalResult = evaluateCommercialConditionForServiceItem({
      commandKind: "customer",
      condition: null,
      catalogUnitPriceCents: 10000,
      quantity: 1,
      locationId: "loc-1",
      serviceId: "svc-1",
      professionalProfileId: "prof-1",
      evaluatedDateIso: "2026-12-31",
      defaultCalculationBase: "net_service",
      rules: [baseRule50],
    });
    expect(evalResult.ok).toBe(true);
    if (!evalResult.ok || evalResult.isSpecialCondition) throw new Error("unexpected");
    expect(evalResult.mode).toBe("none");
    expect(evalResult.finalChargeCents).toBe(10000);
    expect(evalResult.commercialDiscountCents).toBe(0);

    const commPlan = computeCommandCommissionPlan({
      items: [
        {
          commandItemId: "item-1",
          itemType: "service",
          servicePerformed: true,
          serviceId: "svc-1",
          professionalProfileId: "prof-1",
          descriptionSnapshot: "Serviço Exemplo",
          professionalNameSnapshot: "Profissional A",
          quantity: 1,
          grossAmountCents: evalResult.catalogGrossCents,
          discountCents: evalResult.commercialDiscountCents,
          netAmountCents: evalResult.finalChargeCents,
        },
      ],
      globalDiscountCents: 0,
      totalPaymentFeesCents: 0,
      locationId: "loc-1",
      occurredDateIso: "2026-12-31",
      defaultCalculationBase: "net_service",
      recognitionPolicy: "on_close",
      settledNumerator: 10000,
      settledDenominator: 10000,
      allReceivablesSettled: true,
      rules: [baseRule50],
    });
    expect(commPlan.commissions[0]!.commissionCents).toBe(5000);
    expect(commPlan.commissions[0]!.rateBpsSnapshot).toBe(5000);
    expect(commPlan.commissions[0]!.commercialConditionMode).toBe("none");
  });

  it("Caso 2 (Desconto somente 20%): R$ 100, comissão 50% -> cliente paga R$ 80, executor R$ 40, salão R$ 40", () => {
    const evalResult = evaluateCommercialConditionForServiceItem({
      commandKind: "customer",
      condition: makeCondition(2000, false),
      catalogUnitPriceCents: 10000,
      quantity: 1,
      locationId: "loc-1",
      serviceId: "svc-1",
      professionalProfileId: "prof-1",
      evaluatedDateIso: "2026-12-31",
      defaultCalculationBase: "net_service",
      rules: [baseRule50],
    });

    expect(evalResult.ok).toBe(true);
    if (!evalResult.ok || !evalResult.isSpecialCondition) throw new Error("unexpected");
    expect(evalResult.mode).toBe("permanent_discount");
    expect(evalResult.catalogGrossCents).toBe(10000);
    expect(evalResult.commercialDiscountCents).toBe(2000);
    expect(evalResult.finalChargeCents).toBe(8000);
    expect(evalResult.originalCommissionCents).toBe(5000);
    expect(evalResult.executorCommissionCents).toBe(4000);
    expect(evalResult.effectiveCommissionBps).toBe(5000);
    expect(evalResult.salonShareCents).toBe(4000);

    const commPlan = computeCommandCommissionPlan({
      items: [
        {
          commandItemId: "item-2",
          itemType: "service",
          servicePerformed: true,
          serviceId: "svc-1",
          professionalProfileId: "prof-1",
          descriptionSnapshot: "Serviço Exemplo",
          professionalNameSnapshot: "Profissional A",
          quantity: 1,
          grossAmountCents: evalResult.catalogGrossCents,
          discountCents: evalResult.commercialDiscountCents,
          netAmountCents: evalResult.finalChargeCents,
          commercialConditionMode: evalResult.mode,
          commercialConditionRevisionId: evalResult.snapshot.conditionRevisionId,
          commercialDiscountBpsSnapshot: evalResult.snapshot.permanentDiscountBps,
          commercialCommissionOnlySnapshot: evalResult.snapshot.commissionOnly,
          commercialOriginalCommissionCents: evalResult.originalCommissionCents,
          commercialExecutorCommissionCents: evalResult.executorCommissionCents,
          commercialEffectiveCommissionBps: evalResult.effectiveCommissionBps,
          commercialSalonShareCents: evalResult.salonShareCents,
          commercialPricingSnapshot: evalResult.snapshot,
        },
      ],
      globalDiscountCents: 0,
      totalPaymentFeesCents: 0,
      locationId: "loc-1",
      occurredDateIso: "2026-12-31",
      defaultCalculationBase: "net_service",
      recognitionPolicy: "on_close",
      settledNumerator: 8000,
      settledDenominator: 8000,
      allReceivablesSettled: true,
      rules: [baseRule50],
    });
    expect(commPlan.commissions[0]!.calculationBaseCents).toBe(8000);
    expect(commPlan.commissions[0]!.commissionCents).toBe(4000);
    expect(commPlan.commissions[0]!.rateBpsSnapshot).toBe(5000);
    expect(commPlan.commissions[0]!.commercialEffectiveCommissionBps).toBe(5000);
    expect(commPlan.commissions[0]!.commercialSalonShareCents).toBe(4000);
  });

  it("Caso 3 (Somente comissão): R$ 100, comissão 50% -> cliente paga R$ 50, executor R$ 50 (100% do cobrado), salão R$ 0; regra original permanece 50%", () => {
    const evalResult = evaluateCommercialConditionForServiceItem({
      commandKind: "customer",
      condition: makeCondition(0, true),
      catalogUnitPriceCents: 10000,
      quantity: 1,
      locationId: "loc-1",
      serviceId: "svc-1",
      professionalProfileId: "prof-1",
      evaluatedDateIso: "2026-12-31",
      defaultCalculationBase: "net_service",
      rules: [baseRule50],
    });

    expect(evalResult.ok).toBe(true);
    if (!evalResult.ok || !evalResult.isSpecialCondition) throw new Error("unexpected");
    expect(evalResult.mode).toBe("commission_only");
    expect(evalResult.finalChargeCents).toBe(5000);
    expect(evalResult.commercialDiscountCents).toBe(5000);
    expect(evalResult.originalCommissionCents).toBe(5000);
    expect(evalResult.executorCommissionCents).toBe(5000);
    expect(evalResult.effectiveCommissionBps).toBe(10000);
    expect(evalResult.salonShareCents).toBe(0);

    // Jamais reaplicar 50% sobre os R$ 50 (jamais virar R$ 25!)
    const commPlan = computeCommandCommissionPlan({
      items: [
        {
          commandItemId: "item-3",
          itemType: "service",
          servicePerformed: true,
          serviceId: "svc-1",
          professionalProfileId: "prof-1",
          descriptionSnapshot: "Serviço Exemplo",
          professionalNameSnapshot: "Profissional A",
          quantity: 1,
          grossAmountCents: evalResult.catalogGrossCents,
          discountCents: evalResult.commercialDiscountCents,
          netAmountCents: evalResult.finalChargeCents,
          commercialConditionMode: evalResult.mode,
          commercialConditionRevisionId: evalResult.snapshot.conditionRevisionId,
          commercialDiscountBpsSnapshot: evalResult.snapshot.permanentDiscountBps,
          commercialCommissionOnlySnapshot: evalResult.snapshot.commissionOnly,
          commercialOriginalCommissionCents: evalResult.originalCommissionCents,
          commercialExecutorCommissionCents: evalResult.executorCommissionCents,
          commercialEffectiveCommissionBps: evalResult.effectiveCommissionBps,
          commercialSalonShareCents: evalResult.salonShareCents,
          commercialPricingSnapshot: evalResult.snapshot,
        },
      ],
      globalDiscountCents: 0,
      totalPaymentFeesCents: 0,
      locationId: "loc-1",
      occurredDateIso: "2026-12-31",
      defaultCalculationBase: "net_service",
      recognitionPolicy: "on_close",
      settledNumerator: 5000,
      settledDenominator: 5000,
      allReceivablesSettled: true,
      rules: [baseRule50],
    });
    const entry = commPlan.commissions[0]!;
    expect(entry.commissionCents).toBe(5000);
    expect(entry.calculationBaseCents).toBe(5000);
    expect(entry.rateBpsSnapshot).toBe(5000); // Regra original preservada!
    expect(entry.commercialEffectiveCommissionBps).toBe(10000); // Efetivo 100% separado!
    expect(entry.commercialSalonShareCents).toBe(0);
  });

  it("Caso 4 (Ambas): R$ 100, comissão 50%, desconto 20% -> primeiro comissão 50, depois -20% nos 50 => cliente R$ 40, executor R$ 40, salão R$ 0", () => {
    const evalResult = evaluateCommercialConditionForServiceItem({
      commandKind: "customer",
      condition: makeCondition(2000, true),
      catalogUnitPriceCents: 10000,
      quantity: 1,
      locationId: "loc-1",
      serviceId: "svc-1",
      professionalProfileId: "prof-1",
      evaluatedDateIso: "2026-12-31",
      defaultCalculationBase: "net_service",
      rules: [baseRule50],
    });

    expect(evalResult.ok).toBe(true);
    if (!evalResult.ok || !evalResult.isSpecialCondition) throw new Error("unexpected");
    expect(evalResult.mode).toBe("commission_only_with_discount");
    expect(evalResult.originalCommissionCents).toBe(5000);
    expect(evalResult.finalChargeCents).toBe(4000);
    expect(evalResult.commercialDiscountCents).toBe(6000);
    expect(evalResult.executorCommissionCents).toBe(4000);
    expect(evalResult.effectiveCommissionBps).toBe(10000);
    expect(evalResult.salonShareCents).toBe(0);

    const commPlan = computeCommandCommissionPlan({
      items: [
        {
          commandItemId: "item-4",
          itemType: "service",
          servicePerformed: true,
          serviceId: "svc-1",
          professionalProfileId: "prof-1",
          descriptionSnapshot: "Serviço Exemplo",
          professionalNameSnapshot: "Profissional A",
          quantity: 1,
          grossAmountCents: evalResult.catalogGrossCents,
          discountCents: evalResult.commercialDiscountCents,
          netAmountCents: evalResult.finalChargeCents,
          commercialConditionMode: evalResult.mode,
          commercialConditionRevisionId: evalResult.snapshot.conditionRevisionId,
          commercialDiscountBpsSnapshot: evalResult.snapshot.permanentDiscountBps,
          commercialCommissionOnlySnapshot: evalResult.snapshot.commissionOnly,
          commercialOriginalCommissionCents: evalResult.originalCommissionCents,
          commercialExecutorCommissionCents: evalResult.executorCommissionCents,
          commercialEffectiveCommissionBps: evalResult.effectiveCommissionBps,
          commercialSalonShareCents: evalResult.salonShareCents,
          commercialPricingSnapshot: evalResult.snapshot,
        },
      ],
      globalDiscountCents: 0,
      totalPaymentFeesCents: 0,
      locationId: "loc-1",
      occurredDateIso: "2026-12-31",
      defaultCalculationBase: "net_service",
      recognitionPolicy: "on_close",
      settledNumerator: 4000,
      settledDenominator: 4000,
      allReceivablesSettled: true,
      rules: [baseRule50],
    });
    const entry = commPlan.commissions[0]!;
    expect(entry.commissionCents).toBe(4000);
    expect(entry.rateBpsSnapshot).toBe(5000);
    expect(entry.commercialOriginalCommissionCents).toBe(5000);
    expect(entry.commercialEffectiveCommissionBps).toBe(10000);
    expect(entry.commercialSalonShareCents).toBe(0);
  });

  it("Caso 04J (Profissional consumidor 50% desc, Somente comissão OFF): R$ 100, comissão 50% -> consome R$ 50, executor R$ 25, salão R$ 25", () => {
    const evalResult = evaluateCommercialConditionForServiceItem({
      commandKind: "professional_consumption",
      condition: makeCondition(5000, false),
      catalogUnitPriceCents: 10000,
      quantity: 1,
      locationId: "loc-1",
      serviceId: "svc-1",
      professionalProfileId: "prof-exec",
      evaluatedDateIso: "2026-12-31",
      defaultCalculationBase: "net_service",
      rules: [baseRule50],
    });
    expect(evalResult.ok).toBe(true);
    if (!evalResult.ok || !evalResult.isSpecialCondition) throw new Error("unexpected");
    expect(evalResult.finalChargeCents).toBe(5000);
    expect(evalResult.executorCommissionCents).toBe(2500);
    expect(evalResult.salonShareCents).toBe(2500);
    expect(evalResult.effectiveCommissionBps).toBe(5000);
  });

  it("trata regras específicas (exceção profissional+serviço), regras fixas, centavos ímpares e múltiplas quantidades", () => {
    const specific60 = makeRule({
      id: "rule-spec-60",
      scopeType: "professional_service",
      serviceId: "svc-1",
      professionalProfileId: "prof-spec",
      ruleKind: "percentage",
      rateBps: 6000,
      version: 2,
    });
    const fixed45 = makeRule({
      id: "rule-fixed-45",
      scopeType: "service_default",
      serviceId: "svc-fixed",
      ruleKind: "fixed",
      fixedCents: 4500,
      version: 1,
    });

    // Exceção 60% com Somente comissão + 15% em R$ 99,99 x 3 = R$ 299,97 (29997c)
    // origComm = round(29997 * 6000 / 10000) = round(17998.2) = 17998c
    // disc = round(17998 * 1500 / 10000) = round(2699.7) = 2700c
    // finalCharge = 17998 - 2700 = 15298c; executor = 15298c; salon = 0; commercialDiscount = 29997 - 15298 = 14699c
    const oddCents = evaluateCommercialConditionForServiceItem({
      commandKind: "customer",
      condition: makeCondition(1500, true),
      catalogUnitPriceCents: 9999,
      quantity: 3,
      locationId: "loc-1",
      serviceId: "svc-1",
      professionalProfileId: "prof-spec",
      evaluatedDateIso: "2026-12-31",
      defaultCalculationBase: "net_service",
      rules: [baseRule50, specific60],
    });
    expect(oddCents.ok).toBe(true);
    if (!oddCents.ok || !oddCents.isSpecialCondition) throw new Error("unexpected");
    expect(oddCents.matchedRule.id).toBe("rule-spec-60");
    expect(oddCents.originalCommissionCents).toBe(17998);
    expect(oddCents.finalChargeCents).toBe(15298);
    expect(oddCents.executorCommissionCents).toBe(15298);
    expect(oddCents.salonShareCents).toBe(0);
    expect(oddCents.finalChargeCents + oddCents.commercialDiscountCents).toBe(29997);

    // Regra fixa R$ 45,00 em serviço R$ 100,00 com Somente comissão + 20% desconto -> 45 - 9 = R$ 36,00
    const fixedBoth = evaluateCommercialConditionForServiceItem({
      commandKind: "customer",
      condition: makeCondition(2000, true),
      catalogUnitPriceCents: 10000,
      quantity: 2,
      locationId: "loc-1",
      serviceId: "svc-fixed",
      professionalProfileId: "prof-1",
      evaluatedDateIso: "2026-12-31",
      defaultCalculationBase: "net_service",
      rules: [fixed45],
    });
    expect(fixedBoth.ok).toBe(true);
    if (!fixedBoth.ok || !fixedBoth.isSpecialCondition) throw new Error("unexpected");
    expect(fixedBoth.originalCommissionCents).toBe(9000);
    expect(fixedBoth.finalChargeCents).toBe(7200);
    expect(fixedBoth.executorCommissionCents).toBe(7200);
    expect(fixedBoth.salonShareCents).toBe(0);
  });

  it("bloqueia explicitamente casos sem regra definida ou incompatíveis", () => {
    // 1) Sem regra vigente
    const noRule = evaluateCommercialConditionForServiceItem({
      commandKind: "customer",
      condition: makeCondition(2000, false),
      catalogUnitPriceCents: 10000,
      quantity: 1,
      locationId: "loc-1",
      serviceId: "svc-1",
      professionalProfileId: "prof-1",
      evaluatedDateIso: "2026-12-31",
      defaultCalculationBase: "net_service",
      rules: [],
    });
    expect(noRule.ok).toBe(false);
    if (!noRule.ok) expect(noRule.code).toBe("MISSING_COMMISSION_RULE");

    // 2) Somente comissão com regra zero explícito
    const zeroRule = makeRule({
      id: "rule-zero",
      scopeType: "service_default",
      serviceId: "svc-1",
      ruleKind: "none",
    });
    const zeroCommOnly = evaluateCommercialConditionForServiceItem({
      commandKind: "customer",
      condition: makeCondition(0, true),
      catalogUnitPriceCents: 10000,
      quantity: 1,
      locationId: "loc-1",
      serviceId: "svc-1",
      professionalProfileId: "prof-1",
      evaluatedDateIso: "2026-12-31",
      defaultCalculationBase: "net_service",
      rules: [zeroRule],
    });
    expect(zeroCommOnly.ok).toBe(false);
    if (!zeroCommOnly.ok) expect(zeroCommOnly.code).toBe("ZERO_ORIGINAL_COMMISSION_INCOMPATIBLE");

    // 3) Consumo profissional com Somente comissão ON
    const profCommOnly = evaluateCommercialConditionForServiceItem({
      commandKind: "professional_consumption",
      condition: makeCondition(5000, true),
      catalogUnitPriceCents: 10000,
      quantity: 1,
      locationId: "loc-1",
      serviceId: "svc-1",
      professionalProfileId: "prof-1",
      evaluatedDateIso: "2026-12-31",
      defaultCalculationBase: "net_service",
      rules: [baseRule50],
    });
    expect(profCommOnly.ok).toBe(false);
    if (!profCommOnly.ok) {
      expect(profCommOnly.code).toBe(
        "COMMISSION_ONLY_FORBIDDEN_FOR_PROFESSIONAL_CONSUMPTION",
      );
    }

    // 4) Base gross_service ou net_after_fees com condição ativa
    const grossBase = evaluateCommercialConditionForServiceItem({
      commandKind: "customer",
      condition: makeCondition(2000, false),
      catalogUnitPriceCents: 10000,
      quantity: 1,
      locationId: "loc-1",
      serviceId: "svc-1",
      professionalProfileId: "prof-1",
      evaluatedDateIso: "2026-12-31",
      defaultCalculationBase: "net_after_fees",
      rules: [baseRule50],
    });
    expect(grossBase.ok).toBe(false);
    if (!grossBase.ok) expect(grossBase.code).toBe("INCOMPATIBLE_CALCULATION_BASE");

    // 5) Regra fixa + desconto permanente (sem Somente comissão)
    const fixedRule = makeRule({
      id: "r-fix",
      scopeType: "service_default",
      serviceId: "svc-1",
      ruleKind: "fixed",
      fixedCents: 4000,
    });
    const fixedWithDisc = evaluateCommercialConditionForServiceItem({
      commandKind: "customer",
      condition: makeCondition(2000, false),
      catalogUnitPriceCents: 10000,
      quantity: 1,
      locationId: "loc-1",
      serviceId: "svc-1",
      professionalProfileId: "prof-1",
      evaluatedDateIso: "2026-12-31",
      defaultCalculationBase: "net_service",
      rules: [fixedRule],
    });
    expect(fixedWithDisc.ok).toBe(false);
    if (!fixedWithDisc.ok) {
      expect(fixedWithDisc.code).toBe(
        "FIXED_RULE_WITH_PERMANENT_DISCOUNT_UNDEFINED",
      );
    }

    // 6) Desconto 100% (cortesia integral)
    const courtesy = evaluateCommercialConditionForServiceItem({
      commandKind: "customer",
      condition: makeCondition(10000, false),
      catalogUnitPriceCents: 10000,
      quantity: 1,
      locationId: "loc-1",
      serviceId: "svc-1",
      professionalProfileId: "prof-1",
      evaluatedDateIso: "2026-12-31",
      defaultCalculationBase: "net_service",
      rules: [baseRule50],
    });
    expect(courtesy.ok).toBe(false);
    if (!courtesy.ok) expect(courtesy.code).toBe("FULL_COURTESY_BLOCKED");
  });

  it("detecta drift de versão de condição ou regra na revalidação", () => {
    const initial = evaluateCommercialConditionForServiceItem({
      commandKind: "customer",
      condition: makeCondition(2000, true, { version: 1, revisionId: "rev-1" }),
      catalogUnitPriceCents: 10000,
      quantity: 1,
      locationId: "loc-1",
      serviceId: "svc-1",
      professionalProfileId: "prof-1",
      evaluatedDateIso: "2026-12-31",
      defaultCalculationBase: "net_service",
      rules: [baseRule50],
    });
    if (!initial.ok || !initial.isSpecialCondition) throw new Error("unexpected");

    const stored = {
      commercialConditionMode: initial.mode,
      commercialConditionId: initial.snapshot.conditionId,
      commercialConditionRevisionId: initial.snapshot.conditionRevisionId,
      commercialConditionVersion: initial.snapshot.conditionVersion,
      commercialRuleIdSnapshot: initial.snapshot.ruleId,
      commercialRuleVersionSnapshot: initial.snapshot.ruleVersion,
      commercialExecutorCommissionCents: initial.executorCommissionCents,
      unitPriceCents: initial.catalogUnitPriceCents,
      discountCents: initial.commercialDiscountCents,
      netAmountCents: initial.finalChargeCents,
    };

    expect(hasCommercialPricingDrifted({ stored, fresh: initial })).toBe(false);

    const updatedRule = { ...baseRule50, rateBps: 6000, version: 2 };
    const afterRuleChange = evaluateCommercialConditionForServiceItem({
      commandKind: "customer",
      condition: makeCondition(2000, true, { version: 1, revisionId: "rev-1" }),
      catalogUnitPriceCents: 10000,
      quantity: 1,
      locationId: "loc-1",
      serviceId: "svc-1",
      professionalProfileId: "prof-1",
      evaluatedDateIso: "2026-12-31",
      defaultCalculationBase: "net_service",
      rules: [updatedRule],
    });
    if (!afterRuleChange.ok) throw new Error("unexpected");
    expect(hasCommercialPricingDrifted({ stored, fresh: afterRuleChange })).toBe(true);
  });
});

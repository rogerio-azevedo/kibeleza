import { describe, expect, it } from "vitest";
import {
  computeCommandCommissionPlan,
  hasDateRangeOverlap,
  resolveEffectiveCommissionRule,
  type CandidateCommissionRule,
} from "./engine";

function makeRule(
  overrides: Partial<CandidateCommissionRule> & {
    id: string;
    scopeType: CandidateCommissionRule["scopeType"];
    ruleKind: CandidateCommissionRule["ruleKind"];
  },
): CandidateCommissionRule {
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
    ...overrides,
  };
}

describe("Motor determinístico de comissões (Planos 04D/04E)", () => {
  it("calcula gate 04D exato: serviço R$ 100 com desconto R$ 10 a 40% -> R$ 36,00 (líquido) e R$ 40,00 (bruto)", () => {
    const rule = makeRule({
      id: "r-svc",
      scopeType: "service_default",
      serviceId: "svc-1",
      ruleKind: "percentage",
      rateBps: 4000,
    });

    const netPlan = computeCommandCommissionPlan({
      items: [
        {
          commandItemId: "item-1",
          itemType: "service",
          servicePerformed: true,
          serviceId: "svc-1",
          professionalProfileId: "prof-1",
          descriptionSnapshot: "Corte Feminino",
          professionalNameSnapshot: "Patrícia",
          quantity: 1,
          grossAmountCents: 10000,
          discountCents: 1000,
          netAmountCents: 9000,
        },
      ],
      globalDiscountCents: 0,
      totalPaymentFeesCents: 404,
      locationId: "loc-1",
      occurredDateIso: "2026-12-30",
      defaultCalculationBase: "net_service",
      recognitionPolicy: "on_close",
      settledNumerator: 9000,
      settledDenominator: 9000,
      allReceivablesSettled: true,
      rules: [rule],
    });

    expect(netPlan.commissions).toHaveLength(1);
    expect(netPlan.commissions[0]!.calculationBaseCents).toBe(9000);
    expect(netPlan.commissions[0]!.commissionCents).toBe(3600);
    expect(netPlan.commissions[0]!.dueCents).toBe(3600);
    expect(netPlan.commissions[0]!.status).toBe("due");

    const grossPlan = computeCommandCommissionPlan({
      items: [
        {
          commandItemId: "item-1",
          itemType: "service",
          servicePerformed: true,
          serviceId: "svc-1",
          professionalProfileId: "prof-1",
          descriptionSnapshot: "Corte Feminino",
          professionalNameSnapshot: "Patrícia",
          quantity: 1,
          grossAmountCents: 10000,
          discountCents: 1000,
          netAmountCents: 9000,
        },
      ],
      globalDiscountCents: 0,
      totalPaymentFeesCents: 404,
      locationId: "loc-1",
      occurredDateIso: "2026-12-30",
      defaultCalculationBase: "gross_service",
      recognitionPolicy: "on_close",
      settledNumerator: 9000,
      settledDenominator: 9000,
      allReceivablesSettled: true,
      rules: [rule],
    });
    expect(grossPlan.commissions[0]!.calculationBaseCents).toBe(10000);
    expect(grossPlan.commissions[0]!.commissionCents).toBe(4000);

    const afterFeesPlan = computeCommandCommissionPlan({
      items: [
        {
          commandItemId: "item-1",
          itemType: "service",
          servicePerformed: true,
          serviceId: "svc-1",
          professionalProfileId: "prof-1",
          descriptionSnapshot: "Corte Feminino",
          professionalNameSnapshot: "Patrícia",
          quantity: 1,
          grossAmountCents: 10000,
          discountCents: 1000,
          netAmountCents: 9000,
        },
      ],
      globalDiscountCents: 0,
      totalPaymentFeesCents: 404,
      locationId: "loc-1",
      occurredDateIso: "2026-12-30",
      defaultCalculationBase: "net_after_fees",
      recognitionPolicy: "on_close",
      settledNumerator: 9000,
      settledDenominator: 9000,
      allReceivablesSettled: true,
      rules: [rule],
    });
    // Base = 9000 - 404 = 8596; 40% de 8596 = 3438,4 -> 3438 centavos
    expect(afterFeesPlan.commissions[0]!.calculationBaseCents).toBe(8596);
    expect(afterFeesPlan.commissions[0]!.commissionCents).toBe(3438);
  });

  it("rateia desconto global conservando centavos, separa gorjetas e suporta fixo/zero/não configurado", () => {
    const rules: CandidateCommissionRule[] = [
      makeRule({
        id: "r-fixed",
        scopeType: "service_default",
        serviceId: "svc-fixed",
        ruleKind: "fixed",
        fixedCents: 2500,
      }),
      makeRule({
        id: "r-zero",
        scopeType: "service_default",
        serviceId: "svc-zero",
        ruleKind: "none",
      }),
    ];

    const plan = computeCommandCommissionPlan({
      items: [
        {
          commandItemId: "i1",
          itemType: "service",
          servicePerformed: true,
          serviceId: "svc-fixed",
          professionalProfileId: "prof-a",
          descriptionSnapshot: "Escova",
          professionalNameSnapshot: "Ana",
          quantity: 2,
          grossAmountCents: 10000,
          discountCents: 0,
          netAmountCents: 10000,
        },
        {
          commandItemId: "i2",
          itemType: "service",
          servicePerformed: true,
          serviceId: "svc-zero",
          professionalProfileId: "prof-b",
          descriptionSnapshot: "Avaliação gratuita",
          professionalNameSnapshot: "Bia",
          quantity: 1,
          grossAmountCents: 10000,
          discountCents: 0,
          netAmountCents: 10000,
        },
        {
          commandItemId: "i3",
          itemType: "service",
          servicePerformed: true,
          serviceId: "svc-unconf",
          professionalProfileId: "prof-b",
          descriptionSnapshot: "Serviço sem regra",
          professionalNameSnapshot: "Bia",
          quantity: 1,
          grossAmountCents: 10000,
          discountCents: 0,
          netAmountCents: 10000,
        },
        {
          commandItemId: "i4",
          itemType: "tip",
          servicePerformed: true,
          serviceId: null,
          professionalProfileId: "prof-a",
          descriptionSnapshot: "Gorjeta Ana",
          professionalNameSnapshot: "Ana",
          quantity: 1,
          grossAmountCents: 1500,
          discountCents: 0,
          netAmountCents: 1500,
        },
        {
          commandItemId: "i5",
          itemType: "service",
          servicePerformed: false,
          serviceId: "svc-fixed",
          professionalProfileId: "prof-a",
          descriptionSnapshot: "Não realizado",
          professionalNameSnapshot: "Ana",
          quantity: 1,
          grossAmountCents: 5000,
          discountCents: 0,
          netAmountCents: 5000,
        },
      ],
      globalDiscountCents: 1000, // 3 itens iguais + 1 não realizado (pesos 10k,10k,10k,5k)
      totalPaymentFeesCents: 0,
      locationId: "loc-1",
      occurredDateIso: "2026-12-30",
      defaultCalculationBase: "net_service",
      recognitionPolicy: "on_settlement",
      settledNumerator: 9000,
      settledDenominator: 19000,
      allReceivablesSettled: false,
      rules,
    });

    // Serviço não realizado NÃO entra em comissões; gorjeta sai separada
    expect(plan.commissions).toHaveLength(3);
    expect(plan.tips).toHaveLength(1);
    expect(plan.tips[0]!.amountCents).toBe(1500);

    // Fixo * qty = 2500 * 2 = 5000; sob on_settlement com 9000/19000 -> due=2368, forecast=2632
    const fixedEntry = plan.commissions[0]!;
    expect(fixedEntry.commissionCents).toBe(5000);
    expect(fixedEntry.dueCents + fixedEntry.forecastCents).toBe(5000);
    expect(fixedEntry.status).toBe("forecast");
    expect(fixedEntry.unconfigured).toBe(false);

    // Zero explícito != não configurado
    const zeroEntry = plan.commissions[1]!;
    expect(zeroEntry.commissionCents).toBe(0);
    expect(zeroEntry.unconfigured).toBe(false);
    expect(zeroEntry.ruleKindSnapshot).toBe("none");

    const unconfEntry = plan.commissions[2]!;
    expect(unconfEntry.commissionCents).toBe(0);
    expect(unconfEntry.unconfigured).toBe(true);
    expect(unconfEntry.ruleScopeSnapshot).toBe("unconfigured");
  });

  it("aplica precedência estrita sem somar percentuais e zero explícito interrompe fallback", () => {
    const rules: CandidateCommissionRule[] = [
      makeRule({
        id: "r-org",
        scopeType: "organization_default",
        ruleKind: "percentage",
        rateBps: 2500,
      }),
      makeRule({
        id: "r-prof",
        scopeType: "professional_default",
        professionalProfileId: "prof-a",
        ruleKind: "percentage",
        rateBps: 3500,
      }),
      makeRule({
        id: "r-svc-org",
        scopeType: "service_default",
        serviceId: "svc-corte",
        ruleKind: "percentage",
        rateBps: 4000,
      }),
      makeRule({
        id: "r-svc-loc2",
        scopeType: "service_default",
        locationId: "loc-2",
        serviceId: "svc-corte",
        ruleKind: "percentage",
        rateBps: 4200,
      }),
      makeRule({
        id: "r-override-a",
        scopeType: "professional_service",
        serviceId: "svc-corte",
        professionalProfileId: "prof-a",
        ruleKind: "percentage",
        rateBps: 5000,
      }),
      makeRule({
        id: "r-zero-override",
        scopeType: "professional_service",
        serviceId: "svc-corte",
        professionalProfileId: "prof-c",
        ruleKind: "none",
      }),
    ];

    // Prof A no corte -> 50% (não soma 50 + 40 + 35 + 25!)
    expect(
      resolveEffectiveCommissionRule({
        rules,
        locationId: "loc-1",
        serviceId: "svc-corte",
        professionalProfileId: "prof-a",
        targetDateIso: "2026-12-30",
      })?.id,
    ).toBe("r-override-a");

    // Prof B no corte na loc-1 -> 40% (padrão do serviço)
    expect(
      resolveEffectiveCommissionRule({
        rules,
        locationId: "loc-1",
        serviceId: "svc-corte",
        professionalProfileId: "prof-b",
        targetDateIso: "2026-12-30",
      })?.id,
    ).toBe("r-svc-org");

    // Prof B no corte na loc-2 -> 42% (especificidade de unidade)
    expect(
      resolveEffectiveCommissionRule({
        rules,
        locationId: "loc-2",
        serviceId: "svc-corte",
        professionalProfileId: "prof-b",
        targetDateIso: "2026-12-30",
      })?.id,
    ).toBe("r-svc-loc2");

    // Prof C no corte -> zero explícito INTERROMPE fallback (não cai para 40%)
    const zeroResolved = resolveEffectiveCommissionRule({
      rules,
      locationId: "loc-1",
      serviceId: "svc-corte",
      professionalProfileId: "prof-c",
      targetDateIso: "2026-12-30",
    });
    expect(zeroResolved?.id).toBe("r-zero-override");
    expect(zeroResolved?.ruleKind).toBe("none");

    // Prof A em serviço sem regra -> cai para padrão do profissional (35%)
    expect(
      resolveEffectiveCommissionRule({
        rules,
        locationId: "loc-1",
        serviceId: "svc-outro",
        professionalProfileId: "prof-a",
        targetDateIso: "2026-12-30",
      })?.id,
    ).toBe("r-prof");

    // Prof B em serviço sem regra -> cai para padrão da organização (25%)
    expect(
      resolveEffectiveCommissionRule({
        rules,
        locationId: "loc-1",
        serviceId: "svc-outro",
        professionalProfileId: "prof-b",
        targetDateIso: "2026-12-30",
      })?.id,
    ).toBe("r-org");
  });

  it("detecta sobreposição de vigências corretamente", () => {
    expect(hasDateRangeOverlap("2026-01-01", "2026-06-30", "2026-07-01", null)).toBe(false);
    expect(hasDateRangeOverlap("2026-01-01", "2026-06-30", "2026-06-30", null)).toBe(true);
    expect(hasDateRangeOverlap("2026-01-01", null, "2027-01-01", null)).toBe(true);
    expect(hasDateRangeOverlap("2026-05-01", "2026-05-10", "2026-04-01", "2026-04-30")).toBe(false);
  });
});

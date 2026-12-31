import { describe, expect, it } from "vitest";
import {
  buildAdvanceInstallmentPlan,
  compareFortnightKeys,
  computeFortnightlySettlementPlan,
  getFortnightKeyForDate,
  nextFortnightKey,
  parseFortnightKey,
  previousFortnightKey,
} from "./engine";

describe("Motor determinístico de quinzenas, adiantamentos e acerto (Plano 04J)", () => {
  it("calcula quinzenas corretamente incluindo fevereiro comum, bissexto e virada de ano", () => {
    expect(parseFortnightKey("2026-02-Q1")).toMatchObject({
      startDate: "2026-02-01",
      endDate: "2026-02-15",
    });
    expect(parseFortnightKey("2026-02-Q2")).toMatchObject({
      startDate: "2026-02-16",
      endDate: "2026-02-28",
    });
    expect(parseFortnightKey("2028-02-Q2")).toMatchObject({
      startDate: "2028-02-16",
      endDate: "2028-02-29",
    });
    expect(getFortnightKeyForDate("2026-12-15")).toBe("2026-12-Q1");
    expect(getFortnightKeyForDate("2026-12-16")).toBe("2026-12-Q2");
    expect(nextFortnightKey("2026-12-Q2")).toBe("2027-01-Q1");
    expect(previousFortnightKey("2027-01-Q1")).toBe("2026-12-Q2");
    expect(compareFortnightKeys("2026-12-Q1", "2026-12-Q2")).toBe(-1);
  });

  it("divide adiantamentos com centavos determinísticos (última parcela absorve o resto)", () => {
    const plan = buildAdvanceInstallmentPlan({
      totalAmountCents: 10000, // R$ 100,00
      installmentsCount: 3,
      firstFortnightKey: "2026-12-Q1",
    });
    expect(plan).toEqual([
      {
        installmentNumber: 1,
        totalInstallments: 3,
        targetFortnightKey: "2026-12-Q1",
        amountCents: 3333,
      },
      {
        installmentNumber: 2,
        totalInstallments: 3,
        targetFortnightKey: "2026-12-Q2",
        amountCents: 3333,
      },
      {
        installmentNumber: 3,
        totalInstallments: 3,
        targetFortnightKey: "2027-01-Q1",
        amountCents: 3334,
      },
    ]);
    expect(plan.reduce((acc, item) => acc + item.amountCents, 0)).toBe(10000);
  });

  it("calcula acerto quinzenal completo: comissão + gorjetas + créditos - consumos - parcelas vencidas = líquido", () => {
    const result = computeFortnightlySettlementPlan({
      fortnightKey: "2027-01-Q1",
      commissionEntries: [
        {
          id: "c1",
          commandNumber: 10,
          occurredDate: "2027-01-05",
          serviceName: "Escova",
          dueCents: 20000,
          isLegacyImport: false,
        },
        {
          id: "c2",
          commandNumber: 11,
          occurredDate: "2027-01-12",
          serviceName: "Corte",
          dueCents: 10000,
          isLegacyImport: false,
        },
      ],
      tipEntries: [
        {
          id: "t1",
          commandNumber: 10,
          occurredDate: "2027-01-05",
          description: "Gorjeta",
          amountCents: 2500,
        },
      ],
      openAdjustments: [
        {
          id: "adj1",
          adjustmentKind: "consumption_refund_credit",
          occurredDate: "2027-01-08",
          signedAmountCents: 1500,
          reason: "Estorno consumo anterior",
        },
      ],
      openConsumptionDebits: [
        {
          id: "d1",
          commandId: "cmd-1",
          commandNumber: 12,
          occurredDate: "2027-01-09",
          remainingAmountCents: 5000,
        },
      ],
      openAdvanceInstallments: [
        {
          id: "a1",
          advanceId: "adv-1",
          installmentNumber: 1,
          totalInstallments: 2,
          targetFortnightKey: "2027-01-Q1",
          remainingCents: 7500,
        },
        {
          id: "a2",
          advanceId: "adv-1",
          installmentNumber: 2,
          totalInstallments: 2,
          targetFortnightKey: "2027-01-Q2", // futura: não entra!
          remainingCents: 7500,
        },
      ],
    });

    expect(result.canConfirm).toBe(true);
    expect(result.totalCommissionCents).toBe(30000);
    expect(result.totalTipsCents).toBe(2500);
    expect(result.totalAdjustmentsCents).toBe(1500);
    expect(result.totalGrossRemunerationCents).toBe(34000);
    expect(result.totalConsumptionDeductionsCents).toBe(5000);
    expect(result.totalAdvanceDeductionsCents).toBe(7500);
    expect(result.totalPayoutCents).toBe(21500);
    expect(result.carryForwardDebtCents).toBe(0);
    expect(result.futureAdvanceInstallmentsCents).toBe(7500);
    expect(result.advanceDeductions).toHaveLength(1);
    expect(result.advanceDeductions[0]?.advanceInstallmentId).toBe("a1");
  });

  it("nunca gera líquido negativo: amortiza FIFO e carrega saldo remanescente para a próxima quinzena", () => {
    const result = computeFortnightlySettlementPlan({
      fortnightKey: "2027-01-Q1",
      commissionEntries: [
        {
          id: "c1",
          commandNumber: 20,
          occurredDate: "2027-01-03",
          serviceName: "Escova",
          dueCents: 6000, // R$ 60,00
          isLegacyImport: false,
        },
      ],
      tipEntries: [],
      openAdjustments: [],
      openConsumptionDebits: [
        {
          id: "d1",
          commandId: "cmd-1",
          commandNumber: 21,
          occurredDate: "2027-01-04",
          remainingAmountCents: 4000, // R$ 40,00 -> integralmente abatido
        },
        {
          id: "d2",
          commandId: "cmd-2",
          commandNumber: 22,
          occurredDate: "2027-01-05",
          remainingAmountCents: 5000, // R$ 50,00 -> R$ 20,00 abatido, R$ 30,00 carregado
        },
      ],
      openAdvanceInstallments: [
        {
          id: "a1",
          advanceId: "adv-1",
          installmentNumber: 1,
          totalInstallments: 2,
          targetFortnightKey: "2027-01-Q1",
          remainingCents: 3000, // R$ 30,00 -> R$ 0 abatido, R$ 30,00 carregado
        },
      ],
    });

    expect(result.canConfirm).toBe(true);
    expect(result.totalPayoutCents).toBe(0);
    expect(result.totalConsumptionDeductionsCents).toBe(6000);
    expect(result.totalAdvanceDeductionsCents).toBe(0);
    expect(result.carryForwardConsumptionCents).toBe(3000);
    expect(result.carryForwardAdvanceCents).toBe(3000);
    expect(result.carryForwardDebtCents).toBe(6000);
    expect(result.consumptionDeductions).toEqual([
      expect.objectContaining({
        consumptionDebitId: "d1",
        appliedCents: 4000,
        balanceAfterCents: 0,
        nextStatus: "settled",
      }),
      expect.objectContaining({
        consumptionDebitId: "d2",
        appliedCents: 2000,
        balanceAfterCents: 3000,
        nextStatus: "partially_deducted",
      }),
    ]);
  });

  it("bloqueia acerto quando existem comissões legadas retidas (proteção 16-31/12)", () => {
    const result = computeFortnightlySettlementPlan({
      fortnightKey: "2026-12-Q2",
      commissionEntries: [
        {
          id: "leg-1",
          commandNumber: 900,
          occurredDate: "2026-12-18",
          serviceName: "Escova Legada",
          dueCents: 5000,
          isLegacyImport: true,
        },
        {
          id: "op-1",
          commandNumber: 901,
          occurredDate: "2026-12-20",
          serviceName: "Escova Nova",
          dueCents: 5000,
          isLegacyImport: false,
        },
      ],
      tipEntries: [],
      openAdjustments: [],
      openConsumptionDebits: [],
      openAdvanceInstallments: [],
    });

    expect(result.canConfirm).toBe(false);
    expect(result.legacyDueHeldCount).toBe(1);
    expect(result.legacyDueHeldCents).toBe(5000);
    expect(result.blockReason).toMatch(/legadas retidas/i);
  });

  it("altera previewDigest deterministicamente quando qualquer item muda", () => {
    const baseInput = {
      fortnightKey: "2027-01-Q1",
      commissionEntries: [
        {
          id: "c1",
          commandNumber: 1,
          occurredDate: "2027-01-05",
          serviceName: "Corte",
          dueCents: 5000,
          isLegacyImport: false,
        },
      ],
      tipEntries: [],
      openAdjustments: [],
      openConsumptionDebits: [],
      openAdvanceInstallments: [],
    };
    const p1 = computeFortnightlySettlementPlan(baseInput);
    const p2 = computeFortnightlySettlementPlan(baseInput);
    const p3 = computeFortnightlySettlementPlan({
      ...baseInput,
      openConsumptionDebits: [
        {
          id: "d1",
          commandId: "cmd-1",
          commandNumber: 2,
          occurredDate: "2027-01-06",
          remainingAmountCents: 1000,
        },
      ],
    });

    expect(p1.previewDigest).toBe(p2.previewDigest);
    expect(p1.previewDigest).not.toBe(p3.previewDigest);
  });
});

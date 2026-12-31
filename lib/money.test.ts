import { describe, expect, it } from "vitest";
import {
  allocateProportionally,
  calculateBpsCents,
  computeCommandTotals,
  formatBpsPercentPtBr,
  formatCurrencyCentsPtBr,
  parseMoneyReaisToCents,
  parsePercentToBps,
  splitInstallmentsLastAbsorbs,
} from "./money";

describe("Utilitários financeiros em centavos inteiros (lib/money)", () => {
  it("converte strings BRL em centavos sem erro de ponto flutuante", () => {
    expect(parseMoneyReaisToCents("19,99")).toBe(1999);
    expect(parseMoneyReaisToCents("R$ 1.250,50")).toBe(125050);
    expect(parseMoneyReaisToCents("190")).toBe(19000);
    expect(parseMoneyReaisToCents("0,01")).toBe(1);
    expect(parseMoneyReaisToCents("0")).toBe(0);
    expect(parseMoneyReaisToCents("")).toBeNull();
    expect(Number.isNaN(parseMoneyReaisToCents("-10,00"))).toBe(true);
    expect(Number.isNaN(parseMoneyReaisToCents("10,999"))).toBe(true);
  });

  it("converte e formata percentuais em pontos-base (bps)", () => {
    expect(parsePercentToBps("40")).toBe(4000);
    expect(parsePercentToBps("2,49%")).toBe(249);
    expect(parsePercentToBps("12,5")).toBe(1250);
    expect(parsePercentToBps("0")).toBe(0);
    expect(parsePercentToBps("100")).toBe(10000);
    expect(Number.isNaN(parsePercentToBps("101"))).toBe(true);
    expect(formatBpsPercentPtBr(4000)).toBe("40%");
    expect(formatBpsPercentPtBr(249)).toBe("2,49%");
    expect(formatBpsPercentPtBr(1250)).toBe("12,5%");
    expect(formatCurrencyCentsPtBr(19050)).toContain("190,50");
  });

  it("calcula percentuais com precisão inteira e arredondamento meio-para-cima", () => {
    expect(calculateBpsCents(10000, 4000)).toBe(4000);
    expect(calculateBpsCents(9000, 4000)).toBe(3600);
    expect(calculateBpsCents(10000, 249)).toBe(249);
    // 10001 * 50% = 5000.5 -> 5001 (half-up)
    expect(calculateBpsCents(10001, 5000)).toBe(5001);
    expect(calculateBpsCents(1, 5000)).toBe(1);
    expect(calculateBpsCents(1, 4999)).toBe(0);
  });

  it("rateia centavos proporcionalmente conservando soma exata", () => {
    // R$ 10,00 dividido em 3 serviços iguais -> 334, 333, 333 (soma = 1000)
    const equal3 = allocateProportionally(1000, [10000, 10000, 10000]);
    expect(equal3).toEqual([334, 333, 333]);
    expect(equal3.reduce((a, b) => a + b, 0)).toBe(1000);

    // Pesos assimétricos com zeros
    const mixed = allocateProportionally(100, [7000, 0, 3000]);
    expect(mixed).toEqual([70, 0, 30]);

    // Soma invariável em cenários de dízima
    const tricky = allocateProportionally(1000, [3333, 3333, 3333]);
    expect(tricky.reduce((a, b) => a + b, 0)).toBe(1000);
  });

  it("parcela determinísticamente com última parcela absorvendo diferença", () => {
    expect(splitInstallmentsLastAbsorbs(10000, 2)).toEqual([5000, 5000]);
    expect(splitInstallmentsLastAbsorbs(10000, 3)).toEqual([3333, 3333, 3334]);
    expect(splitInstallmentsLastAbsorbs(10001, 3)).toEqual([3333, 3333, 3335]);
    expect(splitInstallmentsLastAbsorbs(10000, 1)).toEqual([10000]);
  });

  it("calcula totais da comanda protegendo gorjeta e limite de desconto", () => {
    const totals = computeCommandTotals(
      [
        { itemType: "service", unitPriceCents: 10000, quantity: 1, discountCents: 1000 },
        { itemType: "product", unitPriceCents: 5000, quantity: 2, discountCents: 0 },
        { itemType: "tip", unitPriceCents: 2000, quantity: 1, discountCents: 0 },
      ],
      1500,
    );

    expect(totals).toEqual({
      subtotalServicesCents: 10000,
      subtotalProductsCents: 10000,
      subtotalTipsCents: 2000,
      itemDiscountsCents: 1000,
      discountableSubtotalCents: 19000,
      globalDiscountCents: 1500,
      grossSubtotalCents: 22000,
      totalDiscountCents: 2500,
      netTotalCents: 19500,
    });

    // Rejeita desconto global maior que subtotal descontável (mesmo havendo gorjeta)
    expect(() =>
      computeCommandTotals(
        [
          { itemType: "service", unitPriceCents: 10000, quantity: 1, discountCents: 1000 },
          { itemType: "tip", unitPriceCents: 5000, quantity: 1, discountCents: 0 },
        ],
        9500,
      ),
    ).toThrow(/subtotal descontável/);

    // Rejeita desconto maior que o item
    expect(() =>
      computeCommandTotals(
        [{ itemType: "service", unitPriceCents: 5000, quantity: 1, discountCents: 5001 }],
        0,
      ),
    ).toThrow(/ultrapassar/);
  });
});

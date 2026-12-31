import { describe, expect, it } from "vitest";
import {
  computeGrossMarginBps,
  computeMovementTotalCostCents,
  computeWeightedAverageCostCents,
  convertConsumptionMilliToStockMilli,
  convertStockMilliToConsumptionMilli,
  formatQuantityMilliPtBr,
  parseQuantityToMilli,
  validateAndResolveUnitConversion,
} from "./units";

describe("Motor determinístico de unidades, precisão fixa e custo médio ponderado (04F)", () => {
  it("converte strings decimais pt-BR para mili-unidades sem ponto flutuante", () => {
    expect(parseQuantityToMilli("1")).toBe(1000);
    expect(parseQuantityToMilli("0,5")).toBe(500);
    expect(parseQuantityToMilli("25,5")).toBe(25500);
    expect(parseQuantityToMilli("1.250,125")).toBe(1_250_125);
    expect(parseQuantityToMilli("0")).toBe(0);
    expect(parseQuantityToMilli("")).toBeNull();
    expect(Number.isNaN(parseQuantityToMilli("-5"))).toBe(true);
    expect(Number.isNaN(parseQuantityToMilli("1,2345"))).toBe(true);

    expect(formatQuantityMilliPtBr(1000)).toBe("1");
    expect(formatQuantityMilliPtBr(500)).toBe("0,5");
    expect(formatQuantityMilliPtBr(25500)).toBe("25,5");
    expect(formatQuantityMilliPtBr(1_250_125)).toBe("1.250,125");
  });

  it("bloqueia conversões entre dimensões incompatíveis e valida fatores físicos exatos", () => {
    // Volume <-> massa proibido
    expect(
      validateAndResolveUnitConversion({
        stockUnit: "ml",
        consumptionUnit: "g",
        conversionFactorMilli: 1000,
      }).ok,
    ).toBe(false);

    expect(
      validateAndResolveUnitConversion({
        stockUnit: "kg",
        consumptionUnit: "l",
        conversionFactorMilli: 1000,
      }).ok,
    ).toBe(false);

    // Contínuo -> discreto proibido
    expect(
      validateAndResolveUnitConversion({
        stockUnit: "ml",
        consumptionUnit: "un",
        conversionFactorMilli: 1000,
      }).ok,
    ).toBe(false);

    // Mesma dimensão contínua: L -> ml = 1000
    expect(
      validateAndResolveUnitConversion({
        stockUnit: "l",
        consumptionUnit: "ml",
      }),
    ).toEqual({ ok: true, conversionFactorMilli: 1_000_000 });

    // Rejeita fator incorreto para L -> ml
    expect(
      validateAndResolveUnitConversion({
        stockUnit: "l",
        consumptionUnit: "ml",
        conversionFactorMilli: 500_000,
      }).ok,
    ).toBe(false);

    // Embalagem discreta (fr -> ml, ex.: 1 frasco = 500 ml) aceita fator explícito
    expect(
      validateAndResolveUnitConversion({
        stockUnit: "fr",
        consumptionUnit: "ml",
        conversionFactorMilli: 500_000,
      }),
    ).toEqual({ ok: true, conversionFactorMilli: 500_000 });

    // Embalagem discreta sem fator explícito falha
    expect(
      validateAndResolveUnitConversion({
        stockUnit: "un",
        consumptionUnit: "g",
      }).ok,
    ).toBe(false);
  });

  it("converte consumo fracionado para baixa em unidade de estoque com exatidão", () => {
    // 1 tubo (un) = 60 g (conversionFactorMilli = 60_000)
    // Consumo de 30 g (30_000 milli) = 0,5 un (500 milli)
    const halfTube = convertConsumptionMilliToStockMilli({
      consumptionQtyMilli: 30_000,
      conversionFactorMilli: 60_000,
    });
    expect(halfTube).toBe(500);
    expect(
      convertStockMilliToConsumptionMilli({
        stockQtyMilli: halfTube,
        conversionFactorMilli: 60_000,
      }),
    ).toBe(30_000);

    // Consumo de 15 g = 0,25 un (250 milli)
    expect(
      convertConsumptionMilliToStockMilli({
        consumptionQtyMilli: 15_000,
        conversionFactorMilli: 60_000,
      }),
    ).toBe(250);
  });

  it("calcula custo médio ponderado, custo de movimento fracionado e margem bruta", () => {
    // 2 un a R$ 30,00 + 3 un a R$ 40,00 = (6000 + 12000) / 5 = R$ 36,00 (3600 cents)
    expect(
      computeWeightedAverageCostCents({
        currentQtyMilli: 2000,
        currentAvgCostCents: 3000,
        incomingQtyMilli: 3000,
        incomingUnitCostCents: 4000,
      }),
    ).toBe(3600);

    // Baixa de 0,5 un com custo unitário de R$ 36,00 = R$ 18,00 (1800 cents)
    expect(computeMovementTotalCostCents(500, 3600)).toBe(1800);

    // Margem bruta: venda R$ 80,00, custo R$ 36,00 -> lucro R$ 44,00 -> 55% (5500 bps)
    expect(computeGrossMarginBps(8000, 3600)).toBe(5500);
    expect(computeGrossMarginBps(0, 1000)).toBeNull();
  });
});

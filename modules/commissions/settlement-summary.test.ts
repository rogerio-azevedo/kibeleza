import { describe, expect, it } from "vitest";
import { calculateCommissionSettlementSummary as calculate } from "./settlement-summary";

const base = {commissionCents:409120,dueCents:409120,openConsumptionCents:18750,openAdvanceCents:0,confirmedConsumptionCents:0,confirmedAdvanceCents:0};
describe("resumo quinzenal de comissões", () => {
  it("apresenta consumo e parcela separados e líquido correto", () => {
    expect(calculate(base)).toEqual({consumptionCents:18750,advanceCents:0,netCents:390370});
    expect(calculate({...base,openAdvanceCents:10000})).toEqual({consumptionCents:18750,advanceCents:10000,netCents:380370});
  });
  it("inclui gorjetas e ajustes somente quando existem, sem ocultar saldo negativo", () => {
    expect(calculate({...base,commissionCents:5000,dueCents:5000,pendingTipsCents:1000,openConsumptionCents:5000,openAdvanceCents:3333})).toEqual({consumptionCents:5000,advanceCents:1000,netCents:0,otherCreditsCents:1000});
    expect(calculate({...base,commissionCents:5000,dueCents:0,settledTipsCents:1000,confirmedConsumptionCents:5000,confirmedAdvanceCents:1000})).toEqual({consumptionCents:5000,advanceCents:1000,netCents:0,otherCreditsCents:1000});
  });
  it("não abate além do saldo devido ou novamente após repasse", () => {
    expect(calculate({...base,dueCents:20000,openAdvanceCents:10000})).toEqual({consumptionCents:18750,advanceCents:1250,netCents:389120});
    expect(calculate({...base,dueCents:0,confirmedConsumptionCents:18750,confirmedAdvanceCents:10000})).toEqual({consumptionCents:18750,advanceCents:10000,netCents:380370});
  });
});

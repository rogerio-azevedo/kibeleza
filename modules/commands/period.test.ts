import { describe, expect, it } from "vitest";
import { currentCommandMonth, resolveCommandPeriod, validCommandDateRange } from "./period";

describe("Período de comandas por calendário da unidade", () => {
  const tz = "America/Cuiaba";
  const beforeNewYear = new Date("2027-01-01T03:59:59.999Z");
  const afterNewYear = new Date("2027-01-01T04:00:00.000Z");

  it("usa dezembro até a virada local, depois janeiro", () => {
    expect(currentCommandMonth(tz, beforeNewYear)).toEqual({
      mode: "month", from: "2026-12-01", to: "2026-12-31",
    });
    expect(currentCommandMonth(tz, afterNewYear)).toEqual({
      mode: "month", from: "2027-01-01", to: "2027-01-31",
    });
  });

  it("respeita fevereiro bissexto e não bissexto", () => {
    expect(currentCommandMonth(tz, new Date("2028-02-15T00:00:00Z")).to).toBe("2028-02-29");
    expect(currentCommandMonth(tz, new Date("2027-02-15T00:00:00Z")).to).toBe("2027-02-28");
    expect(validCommandDateRange("2028-02-29", "2028-02-29")).toBe(true);
    expect(validCommandDateRange("2027-02-29", "2027-03-01")).toBe(false);
  });

  it("somente sem período explícito abre o mês corrente; todos e personalizado persistem", () => {
    expect(resolveCommandPeriod({}, tz, beforeNewYear).period).toEqual(currentCommandMonth(tz, beforeNewYear));
    expect(resolveCommandPeriod({ periodo: "todos" }, tz, beforeNewYear).period).toEqual({ mode: "all", from: null, to: null });
    expect(resolveCommandPeriod({ periodo: "personalizado", inicio: "2025-10-01", fim: "2026-11-30" }, tz, beforeNewYear).period).toEqual({
      mode: "custom", from: "2025-10-01", to: "2026-11-30",
    });
    expect(resolveCommandPeriod({ data: "2025-10-31" }, tz, beforeNewYear).period).toEqual({
      mode: "custom", from: "2025-10-31", to: "2025-10-31",
    });
  });

  it("não abre todo o histórico se o intervalo estiver faltando, inválido ou invertido", () => {
    for (const query of [
      { periodo: "personalizado", inicio: "2026-11-01" },
      { periodo: "personalizado", inicio: "2026-11-31", fim: "2026-12-01" },
      { periodo: "personalizado", inicio: "2026-12-31", fim: "2026-12-01" },
      { periodo: "personalizado", inicio: ["2026-12-01", "2026-11-01"], fim: "2026-12-31" },
      { data: "impossível" },
    ]) {
      const result = resolveCommandPeriod(query, tz, beforeNewYear);
      expect(result.period).toEqual(currentCommandMonth(tz, beforeNewYear));
      expect(result.error).toBeTruthy();
    }
    expect(resolveCommandPeriod({ periodo: "inexistente" }, tz, beforeNewYear).period.mode).toBe("month");
  });
});

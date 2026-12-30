import { describe, expect, it } from "vitest";
import {
  computeCandidateStartMinutes,
  formatMinutesToHHMM,
  intersectIntervals,
  isRangeCoveredByIntervals,
  layoutOverlappingIntervals,
  parsePriceReaisToCents,
  subtractIntervals,
  utcToZonedDateMinute,
  validateNonOverlappingIntervals,
  zonedDateMinuteToUtc,
} from "./time-slots";

describe("lib/time-slots — álgebra de intervalos, duração real e fuso horário", () => {
  it("respeita jornada 08–12 e 13–19: pausa bloqueada e serviço 60 min não inicia às 11:30", () => {
    const work = [
      { startMinute: 8 * 60, endMinute: 12 * 60 },
      { startMinute: 13 * 60, endMinute: 19 * 60 },
    ];
    const starts60 = computeCandidateStartMinutes(work, 60, 15);
    const formatted = starts60.map(formatMinutesToHHMM);

    expect(formatted).toContain("08:00");
    expect(formatted).toContain("11:00");
    expect(formatted).not.toContain("11:15");
    expect(formatted).not.toContain("11:30");
    expect(formatted).not.toContain("12:00");
    expect(formatted).not.toContain("12:30");
    expect(formatted).toContain("13:00");
    expect(formatted).toContain("18:00");
    expect(formatted).not.toContain("18:15");

    expect(isRangeCoveredByIntervals(work, 11 * 60 + 30, 12 * 60 + 30)).toBe(
      false,
    );
    expect(isRangeCoveredByIntervals(work, 11 * 60, 12 * 60)).toBe(true);
  });

  it("intersecta unidade com profissional, subtrai bloqueio parcial e valida sobreposição", () => {
    const unit = [{ startMinute: 8 * 60, endMinute: 20 * 60 }];
    const prof = [{ startMinute: 7 * 60, endMinute: 18 * 60 }];
    const base = intersectIntervals(unit, prof);
    expect(base).toEqual([{ startMinute: 8 * 60, endMinute: 18 * 60 }]);

    const free = subtractIntervals(base, [
      { startMinute: 14 * 60, endMinute: 15 * 60 + 30 },
    ]);
    expect(free).toEqual([
      { startMinute: 8 * 60, endMinute: 14 * 60 },
      { startMinute: 15 * 60 + 30, endMinute: 18 * 60 },
    ]);

    expect(
      validateNonOverlappingIntervals([
        { startMinute: 600, endMinute: 540 },
      ]).ok,
    ).toBe(false);
    expect(
      validateNonOverlappingIntervals([
        { startMinute: 480, endMinute: 720 },
        { startMinute: 700, endMinute: 840 },
      ]).ok,
    ).toBe(false);
  });

  it("converte ida e volta com precisão em America/Cuiaba (UTC-4) e converte preços em centavos", () => {
    const utc = zonedDateMinuteToUtc("2026-07-15", 9 * 60 + 30, "America/Cuiaba");
    expect(utc.toISOString()).toBe("2026-07-15T13:30:00.000Z");

    const back = utcToZonedDateMinute(utc, "America/Cuiaba");
    expect(back.dateIso).toBe("2026-07-15");
    expect(back.minuteOfDay).toBe(9 * 60 + 30);

    expect(parsePriceReaisToCents("85,50")).toBe(8550);
    expect(parsePriceReaisToCents("R$ 1.250,00")).toBe(125000);
    expect(parsePriceReaisToCents("")).toBeNull();
    expect(Number.isNaN(parsePriceReaisToCents("-10"))).toBe(true);
  });

  it("posiciona encaixes sobrepostos lado a lado sem afetar horários livres", () => {
    const layout = layoutOverlappingIntervals([
      { id: "a", startMinute: 9 * 60, endMinute: 10 * 60 },
      { id: "b", startMinute: 13 * 60 + 30, endMinute: 14 * 60 + 30 },
      { id: "c", startMinute: 13 * 60 + 45, endMinute: 14 * 60 + 30 },
      { id: "d", startMinute: 14 * 60 + 30, endMinute: 15 * 60 + 30 },
    ]);

    expect(layout.get("a")).toEqual({ laneIndex: 0, laneCount: 1 });
    expect(layout.get("b")).toEqual({ laneIndex: 0, laneCount: 2 });
    expect(layout.get("c")).toEqual({ laneIndex: 1, laneCount: 2 });
    expect(layout.get("d")).toEqual({ laneIndex: 0, laneCount: 1 });
  });
});

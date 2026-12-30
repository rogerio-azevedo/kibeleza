export type MinuteInterval = {
  startMinute: number;
  endMinute: number;
};

export const WEEKDAY_LABELS: Record<number, string> = {
  0: "Domingo",
  1: "Segunda-feira",
  2: "Terça-feira",
  3: "Quarta-feira",
  4: "Quinta-feira",
  5: "Sexta-feira",
  6: "Sábado",
};

export const WEEKDAY_SHORT_LABELS: Record<number, string> = {
  0: "Dom",
  1: "Seg",
  2: "Ter",
  3: "Qua",
  4: "Qui",
  5: "Sex",
  6: "Sáb",
};

export function parseTimeHHMMToMinutes(raw: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(raw.trim());
  if (!match) {
    if (raw.trim() === "24:00") return 1440;
    return null;
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

export function formatMinutesToHHMM(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(1440, Math.floor(totalMinutes)));
  const hours = Math.floor(clamped / 60);
  const mins = clamped % 60;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

export function formatPriceCentsPtBr(priceCents: number | null): string {
  if (priceCents === null || priceCents === undefined) return "Sob consulta";
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(priceCents / 100);
}

export function parsePriceReaisToCents(raw: string): number | null {
  const cleaned = raw
    .trim()
    .replace(/^R\$\s*/i, "")
    .replace(/\s+/g, "");
  if (!cleaned) return null;

  // Aceita "85", "85,50", "1.250,00" ou "85.50"
  let normalized = cleaned;
  if (cleaned.includes(",") && cleaned.includes(".")) {
    normalized = cleaned.replace(/\./g, "").replace(",", ".");
  } else if (cleaned.includes(",")) {
    normalized = cleaned.replace(",", ".");
  }

  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) {
    return Number.NaN;
  }
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0 || value > 1000000) {
    return Number.NaN;
  }
  return Math.round(value * 100);
}

export function isValidIsoDateString(dateIso: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIso);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Retorna o dia da semana (0=Domingo .. 6=Sábado) para uma data calendário YYYY-MM-DD.
 */
export function getWeekdayForIsoDate(dateIso: string): number {
  const [y, m, d] = dateIso.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
}

export function addDaysToIsoDate(dateIso: string, deltaDays: number): string {
  const [y, m, d] = dateIso.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function getTodayIsoInTimeZone(timeZone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);

  const year = parts.find((p) => p.type === "year")?.value ?? "2026";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

function getZonedParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const map = new Map(parts.map((p) => [p.type, p.value]));
  const year = Number(map.get("year"));
  const month = Number(map.get("month"));
  const day = Number(map.get("day"));
  const hour = Number(map.get("hour")) % 24;
  const minute = Number(map.get("minute"));
  const second = Number(map.get("second"));
  return { year, month, day, hour, minute, second };
}

/**
 * Converte data local (YYYY-MM-DD) + minuto do dia [0..1440] no fuso IANA informado
 * para um instante UTC preciso (lidando corretamente com offset e mudanças de DST).
 */
export function zonedDateMinuteToUtc(
  dateIso: string,
  minuteOfDay: number,
  timeZone: string,
): Date {
  const extraDays = Math.floor(minuteOfDay / 1440);
  const normalizedMinute = ((minuteOfDay % 1440) + 1440) % 1440;
  const effectiveDateIso =
    extraDays === 0 ? dateIso : addDaysToIsoDate(dateIso, extraDays);

  const [year, month, day] = effectiveDateIso.split("-").map(Number);
  const hour = Math.floor(normalizedMinute / 60);
  const minute = normalizedMinute % 60;

  const targetAsUtcMs = Date.UTC(year!, month! - 1, day!, hour, minute, 0, 0);
  let guessMs = targetAsUtcMs;

  // 2 iterações convergem com exatidão inclusive em fronteiras de horário de verão
  for (let i = 0; i < 3; i++) {
    const observed = getZonedParts(new Date(guessMs), timeZone);
    const observedAsUtcMs = Date.UTC(
      observed.year,
      observed.month - 1,
      observed.day,
      observed.hour,
      observed.minute,
      observed.second,
      0,
    );
    const diffMs = targetAsUtcMs - observedAsUtcMs;
    if (diffMs === 0) break;
    guessMs += diffMs;
  }

  return new Date(guessMs);
}

/**
 * Converte um instante UTC para a data calendário e minuto local no fuso da unidade.
 */
export function utcToZonedDateMinute(
  date: Date,
  timeZone: string,
): { dateIso: string; minuteOfDay: number; weekday: number } {
  const parts = getZonedParts(date, timeZone);
  const dateIso = `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
  return {
    dateIso,
    minuteOfDay: parts.hour * 60 + parts.minute,
    weekday: getWeekdayForIsoDate(dateIso),
  };
}

/**
 * Valida que nenhum intervalo está invertido, fora de [0..1440] ou sobreposto.
 */
export function validateNonOverlappingIntervals(
  intervals: MinuteInterval[],
): { ok: true; sorted: MinuteInterval[] } | { ok: false; error: string } {
  for (const item of intervals) {
    if (
      !Number.isInteger(item.startMinute) ||
      !Number.isInteger(item.endMinute) ||
      item.startMinute < 0 ||
      item.endMinute > 1440 ||
      item.endMinute <= item.startMinute
    ) {
      return {
        ok: false,
        error:
          "Cada intervalo precisa ter horário final posterior ao horário inicial (entre 00:00 e 24:00).",
      };
    }
  }

  const sorted = [...intervals].sort((a, b) => a.startMinute - b.startMinute);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.startMinute < sorted[i - 1]!.endMinute) {
      return {
        ok: false,
        error: `Os intervalos ${formatMinutesToHHMM(sorted[i - 1]!.startMinute)}–${formatMinutesToHHMM(sorted[i - 1]!.endMinute)} e ${formatMinutesToHHMM(sorted[i]!.startMinute)}–${formatMinutesToHHMM(sorted[i]!.endMinute)} se sobrepõem.`,
      };
    }
  }

  return { ok: true, sorted };
}

export function unionIntervals(intervals: MinuteInterval[]): MinuteInterval[] {
  const valid = intervals
    .filter((i) => i.endMinute > i.startMinute)
    .sort((a, b) => a.startMinute - b.startMinute);
  if (valid.length === 0) return [];

  const merged: MinuteInterval[] = [{ ...valid[0]! }];
  for (let i = 1; i < valid.length; i++) {
    const cur = valid[i]!;
    const last = merged[merged.length - 1]!;
    if (cur.startMinute <= last.endMinute) {
      last.endMinute = Math.max(last.endMinute, cur.endMinute);
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

export function intersectIntervals(
  aList: MinuteInterval[],
  bList: MinuteInterval[],
): MinuteInterval[] {
  const a = unionIntervals(aList);
  const b = unionIntervals(bList);
  const out: MinuteInterval[] = [];

  for (const ia of a) {
    for (const ib of b) {
      const start = Math.max(ia.startMinute, ib.startMinute);
      const end = Math.min(ia.endMinute, ib.endMinute);
      if (end > start) {
        out.push({ startMinute: start, endMinute: end });
      }
    }
  }
  return unionIntervals(out);
}

export function subtractIntervals(
  baseList: MinuteInterval[],
  exclusions: MinuteInterval[],
): MinuteInterval[] {
  let current = unionIntervals(baseList);
  const ex = unionIntervals(exclusions);

  for (const block of ex) {
    const next: MinuteInterval[] = [];
    for (const seg of current) {
      if (block.endMinute <= seg.startMinute || block.startMinute >= seg.endMinute) {
        next.push(seg);
        continue;
      }
      if (block.startMinute > seg.startMinute) {
        next.push({ startMinute: seg.startMinute, endMinute: block.startMinute });
      }
      if (block.endMinute < seg.endMinute) {
        next.push({ startMinute: block.endMinute, endMinute: seg.endMinute });
      }
    }
    current = next;
  }

  return current;
}

export function isRangeCoveredByIntervals(
  freeIntervals: MinuteInterval[],
  startMinute: number,
  endMinute: number,
): boolean {
  if (endMinute <= startMinute) return false;
  return freeIntervals.some(
    (seg) => seg.startMinute <= startMinute && seg.endMinute >= endMinute,
  );
}

/**
 * Gera horários de início candidatos com passo visual configurável (padrão 15 min),
 * respeitando a duração real em minutos de cada serviço sem jamais ultrapassar o fim do bloco.
 */
export function computeCandidateStartMinutes(
  freeIntervals: MinuteInterval[],
  durationMinutes: number,
  stepMinutes: number = 15,
): number[] {
  if (durationMinutes <= 0 || stepMinutes <= 0) return [];
  const starts: number[] = [];

  for (const seg of unionIntervals(freeIntervals)) {
    const firstAligned =
      seg.startMinute % stepMinutes === 0
        ? seg.startMinute
        : Math.ceil(seg.startMinute / stepMinutes) * stepMinutes;

    // Inclui também o início exato do segmento caso não esteja alinhado à grade
    if (
      seg.startMinute < firstAligned &&
      seg.startMinute + durationMinutes <= seg.endMinute
    ) {
      starts.push(seg.startMinute);
    }

    for (
      let cursor = firstAligned;
      cursor + durationMinutes <= seg.endMinute;
      cursor += stepMinutes
    ) {
      starts.push(cursor);
    }
  }

  return starts;
}

export type OverlapLanePlacement = {
  laneIndex: number;
  laneCount: number;
};

/**
 * Calcula posicionamento lado a lado (colunas internas) para agendamentos
 * que se sobrepõem no tempo na mesma coluna de profissional (ex.: Encaixes).
 * - Cartões sem sobreposição recebem `laneIndex: 0, laneCount: 1` (largura total).
 * - Cartões sobrepostos no mesmo grupo dividem a largura igualmente sem esconder um ao outro.
 */
export function layoutOverlappingIntervals<
  T extends { id: string; startMinute: number; endMinute: number },
>(items: T[]): Map<string, OverlapLanePlacement> {
  const result = new Map<string, OverlapLanePlacement>();
  if (items.length === 0) return result;

  const sorted = [...items].sort((a, b) => {
    if (a.startMinute !== b.startMinute) return a.startMinute - b.startMinute;
    if (a.endMinute !== b.endMinute) return b.endMinute - a.endMinute;
    return a.id.localeCompare(b.id);
  });

  // Agrupa em clusters conectados por sobreposição temporal
  const clusters: T[][] = [];
  let currentCluster: T[] = [];
  let clusterMaxEnd = -1;

  for (const item of sorted) {
    const safeEnd = Math.max(item.startMinute + 1, item.endMinute);
    if (currentCluster.length === 0 || item.startMinute < clusterMaxEnd) {
      currentCluster.push(item);
      clusterMaxEnd = Math.max(clusterMaxEnd, safeEnd);
    } else {
      clusters.push(currentCluster);
      currentCluster = [item];
      clusterMaxEnd = safeEnd;
    }
  }
  if (currentCluster.length > 0) {
    clusters.push(currentCluster);
  }

  for (const cluster of clusters) {
    const laneEndMinutes: number[] = [];
    const assigned: Array<{ id: string; laneIndex: number }> = [];

    for (const item of cluster) {
      const safeEnd = Math.max(item.startMinute + 1, item.endMinute);
      let chosenLane = -1;
      for (let lane = 0; lane < laneEndMinutes.length; lane++) {
        if (laneEndMinutes[lane]! <= item.startMinute) {
          chosenLane = lane;
          break;
        }
      }
      if (chosenLane === -1) {
        chosenLane = laneEndMinutes.length;
        laneEndMinutes.push(safeEnd);
      } else {
        laneEndMinutes[chosenLane] = safeEnd;
      }
      assigned.push({ id: item.id, laneIndex: chosenLane });
    }

    const laneCount = Math.max(1, laneEndMinutes.length);
    for (const entry of assigned) {
      result.set(entry.id, { laneIndex: entry.laneIndex, laneCount });
    }
  }

  return result;
}

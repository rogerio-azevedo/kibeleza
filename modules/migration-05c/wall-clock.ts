import { DomainError } from "@/lib/errors";
import {
  addDaysToIsoDate,
  getWeekdayForIsoDate,
  isValidIsoDateString,
  parseTimeHHMMToMinutes,
  utcToZonedDateMinute,
  zonedDateMinuteToUtc,
} from "@/lib/time-slots";
import { DEFAULT_05C_TIMEZONE } from "./types";

const ISO_WALL_CLOCK_RE =
  /^(\d{4}-\d{2}-\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i;

const BR_WALL_CLOCK_RE =
  /^(\d{2})\/(\d{2})\/(\d{4})(?:[T\s]+(\d{2}):(\d{2})(?::(\d{2}))?)?$/;

const TIME_HHMMSS_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

export type ParsedWallClockPoint = {
  dateIso: string;
  minuteOfDay: number;
  sourceOffsetRaw: string | null;
};

export type ResolvedWallClockRange = {
  dateIso: string;
  weekday: number;
  startMinute: number;
  endMinute: number;
  rawDurationMinutes: number;
  clampedDurationMinutes: number;
  durationClamped: boolean;
  startsAtUtc: Date;
  endsAtUtc: Date;
  timezone: string;
  sourceOffsetRaw: string | null;
  wallClockOffsetAdjusted: boolean;
  isFullDay: boolean;
};

function normalizeOffsetString(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toUpperCase();
  if (trimmed === "Z") return "+00:00";
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(trimmed);
  if (!m) return trimmed;
  return `${m[1]}${m[2]}:${m[3]}`;
}

/**
 * Calcula o offset efetivo (em formato `±HH:MM`) de um fuso IANA para o instante UTC dado.
 * Para `America/Cuiaba`, retorna `-04:00`.
 */
export function getZoneOffsetStringAt(utcDate: Date, timeZone: string): string {
  const local = utcToZonedDateMinute(utcDate, timeZone);
  const [y, m, d] = local.dateIso.split("-").map(Number);
  const localAsUtcMs = Date.UTC(
    y!,
    m! - 1,
    d!,
    Math.floor(local.minuteOfDay / 60),
    local.minuteOfDay % 60,
    0,
    0,
  );
  // Descarta eventuais segundos residuais da data UTC para arredondar para minutos exatos
  const utcMinutesMs = Math.floor(utcDate.getTime() / 60000) * 60000;
  const diffMinutes = Math.round((localAsUtcMs - utcMinutesMs) / 60000);
  const sign = diffMinutes < 0 ? "-" : "+";
  const abs = Math.abs(diffMinutes);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return `${sign}${hh}:${mm}`;
}

export function parseFlexibleTimeToMinutes(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isInteger(raw)) {
    return raw >= 0 && raw <= 1440 ? raw : null;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "--:--" || trimmed === "-") return null;

  const exact = parseTimeHHMMToMinutes(trimmed);
  if (exact !== null) return exact;

  const m = TIME_HHMMSS_RE.exec(trimmed);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh === 24 && mm === 0) return 1440;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

export function parseFlexibleDateIso(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const datePart = trimmed.split(/[\sT]/)[0] ?? "";
  if (isValidIsoDateString(datePart)) return datePart;

  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(datePart);
  if (br) {
    const candidate = `${br[3]}-${br[2]}-${br[1]}`;
    return isValidIsoDateString(candidate) ? candidate : null;
  }
  return null;
}

/**
 * Extrai a HORA DE PAREDE literal de uma string de data/hora, SEM deixar o runtime
 * deslocar a hora caso o servidor legado tenha serializado `-03:00` (Brasília)
 * para um salão que opera em `America/Cuiaba` (`-04:00`).
 */
export function parseWallClockPoint(raw: unknown): ParsedWallClockPoint | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const iso = ISO_WALL_CLOCK_RE.exec(trimmed);
  if (iso) {
    const dateIso = iso[1]!;
    if (!isValidIsoDateString(dateIso)) return null;
    const hh = Number(iso[2]);
    const mm = Number(iso[3]);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    return {
      dateIso,
      minuteOfDay: hh * 60 + mm,
      sourceOffsetRaw: normalizeOffsetString(iso[5] ?? null),
    };
  }

  const br = BR_WALL_CLOCK_RE.exec(trimmed);
  if (br) {
    const dateIso = `${br[3]}-${br[2]}-${br[1]}`;
    if (!isValidIsoDateString(dateIso)) return null;
    const hh = br[4] ? Number(br[4]) : 0;
    const mm = br[5] ? Number(br[5]) : 0;
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    return {
      dateIso,
      minuteOfDay: hh * 60 + mm,
      sourceOffsetRaw: null,
    };
  }

  return null;
}

/**
 * Resolve o intervalo temporal de um registro de agenda preservando estritamente
 * a HORA DE PAREDE em `targetTimezone` (padrão `America/Cuiaba`).
 *
 * Exemplo real da 05C:
 * - Fonte AppBeleza: `start = "2026-12-31T09:00:00-03:00"`, `end = "2026-12-31T10:00:00-03:00"`
 * - Conversão preservando parede em `America/Cuiaba` (`-04:00`):
 *   - `startsAtUtc = 2026-12-31T13:00:00.000Z` -> exibe `09:00` em Cuiabá (NÃO `08:00`!)
 *   - `endsAtUtc   = 2026-12-31T14:00:00.000Z` -> exibe `10:00` em Cuiabá (NÃO `09:00`!)
 *   - `wallClockOffsetAdjusted = true`, `sourceOffsetRaw = "-03:00"`
 */
export function resolveWallClockRangeInTimezone(params: {
  rawStart?: unknown;
  rawEnd?: unknown;
  rawDate?: unknown;
  rawStartTime?: unknown;
  rawEndTime?: unknown;
  rawDurationMinutes?: unknown;
  isFullDayHint?: boolean;
  targetTimezone?: string;
}): ResolvedWallClockRange {
  const timezone = params.targetTimezone?.trim() || DEFAULT_05C_TIMEZONE;

  const parsedStartPoint = parseWallClockPoint(params.rawStart);
  const parsedEndPoint = parseWallClockPoint(params.rawEnd);
  const explicitDate = parseFlexibleDateIso(params.rawDate);
  const explicitStartMin = parseFlexibleTimeToMinutes(params.rawStartTime);
  const explicitEndMin = parseFlexibleTimeToMinutes(params.rawEndTime);

  const dateIso = explicitDate ?? parsedStartPoint?.dateIso ?? null;
  if (!dateIso) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Registro de agenda sem data calendário válida.",
    );
  }

  const sourceOffsetRaw =
    parsedStartPoint?.sourceOffsetRaw ?? parsedEndPoint?.sourceOffsetRaw ?? null;

  let startMinute: number | null =
    explicitStartMin ?? parsedStartPoint?.minuteOfDay ?? null;
  let endMinute: number | null = explicitEndMin;

  if (endMinute === null && parsedEndPoint) {
    if (parsedEndPoint.dateIso === dateIso) {
      endMinute = parsedEndPoint.minuteOfDay;
    } else if (
      parsedEndPoint.dateIso === addDaysToIsoDate(dateIso, 1) &&
      parsedEndPoint.minuteOfDay === 0
    ) {
      endMinute = 1440;
    } else if (parsedEndPoint.dateIso > dateIso) {
      endMinute = 1440;
    }
  }

  const parsedDurationNum =
    typeof params.rawDurationMinutes === "number"
      ? params.rawDurationMinutes
      : typeof params.rawDurationMinutes === "string" &&
          params.rawDurationMinutes.trim() !== ""
        ? Number(params.rawDurationMinutes.trim().replace(",", "."))
        : null;

  if (startMinute === null && params.isFullDayHint) {
    startMinute = 0;
    endMinute = 1440;
  }

  if (startMinute === null) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Registro de agenda sem horário de início válido.",
    );
  }

  if (
    endMinute === null &&
    parsedDurationNum !== null &&
    Number.isFinite(parsedDurationNum) &&
    parsedDurationNum > 0
  ) {
    endMinute = Math.min(1440, startMinute + Math.round(parsedDurationNum));
  }

  if (endMinute === null) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Registro de agenda sem horário final ou duração válida.",
    );
  }

  if (endMinute <= startMinute) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Horário final do registro de agenda precisa ser posterior ao horário inicial.",
    );
  }

  const rawDurationMinutes = endMinute - startMinute;
  const clampedDurationMinutes = Math.max(5, Math.min(600, rawDurationMinutes));
  const durationClamped = clampedDurationMinutes !== rawDurationMinutes;

  const startsAtUtc = zonedDateMinuteToUtc(dateIso, startMinute, timezone);
  const endsAtUtc = zonedDateMinuteToUtc(dateIso, endMinute, timezone);

  // Verifica se o offset informado pela fonte difere do offset real do fuso alvo
  const actualZoneOffset = getZoneOffsetStringAt(startsAtUtc, timezone);
  const wallClockOffsetAdjusted = Boolean(
    sourceOffsetRaw && sourceOffsetRaw !== actualZoneOffset,
  );

  // Sanity check: round-trip garante que a hora de parede não foi deslocada!
  const roundTripStart = utcToZonedDateMinute(startsAtUtc, timezone);
  if (
    roundTripStart.dateIso !== dateIso ||
    roundTripStart.minuteOfDay !== startMinute
  ) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `Falha ao preservar hora de parede (${dateIso} min=${startMinute}) em ${timezone}.`,
    );
  }

  const isFullDay =
    Boolean(params.isFullDayHint) || (startMinute === 0 && endMinute === 1440);

  return {
    dateIso,
    weekday: getWeekdayForIsoDate(dateIso),
    startMinute,
    endMinute,
    rawDurationMinutes,
    clampedDurationMinutes,
    durationClamped,
    startsAtUtc,
    endsAtUtc,
    timezone,
    sourceOffsetRaw,
    wallClockOffsetAdjusted,
    isFullDay,
  };
}

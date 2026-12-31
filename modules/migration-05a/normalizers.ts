import crypto from "node:crypto";
import { z } from "zod";
import type { PersonAddress } from "@/db/schema/people";
import {
  extractDigits,
  formatPhoneForDisplay,
  normalizeAndValidateCpf,
  normalizeCep,
  normalizeSearchText,
} from "@/lib/br-format";
import { parseMoneyReaisToCents, parsePercentToBps } from "@/lib/money";
import { isValidIsoDateString, zonedDateMinuteToUtc } from "@/lib/time-slots";
import {
  ACQUISITION_ORIGINS,
  BR_UF_CODES,
  type AcquisitionOrigin,
} from "@/modules/customers/schemas";
import { DEFAULT_LEGACY_TIMEZONE } from "./constants";

export type LegacyPhoneResult =
  | {
      kind: "valid";
      ddi: string;
      e164: string;
      formatted: string;
    }
  | {
      kind: "empty";
    }
  | {
      kind: "too_short";
      ddi: string;
      digitsLength: number;
    }
  | {
      kind: "invalid";
      ddi: string;
      digitsLength: number;
    };

/**
 * Normaliza telefone legado preservando DDI explícito (ex.: 55 ou 1) e SEM jamais
 * inventar DDD ou completar dígitos faltantes.
 */
export function normalizeLegacyPhone(
  ddiRaw: string,
  phoneRaw: string,
): LegacyPhoneResult {
  const cleanPhone = phoneRaw.trim();
  const cleanDdi = extractDigits(ddiRaw);
  const effectiveDdi = cleanDdi || "55";

  if (!cleanPhone) {
    return { kind: "empty" };
  }

  const hasExplicitPlus = cleanPhone.startsWith("+");
  const phoneDigits = extractDigits(cleanPhone);

  if (!phoneDigits) {
    return { kind: "invalid", ddi: effectiveDdi, digitsLength: 0 };
  }

  if (hasExplicitPlus) {
    if (phoneDigits.length < 8) {
      return {
        kind: "too_short",
        ddi: effectiveDdi,
        digitsLength: phoneDigits.length,
      };
    }
    if (phoneDigits.length > 15 || phoneDigits.startsWith("0")) {
      return {
        kind: "invalid",
        ddi: effectiveDdi,
        digitsLength: phoneDigits.length,
      };
    }
    const e164 = `+${phoneDigits}`;
    return {
      kind: "valid",
      ddi: phoneDigits.startsWith("55")
        ? "55"
        : phoneDigits.startsWith("1")
          ? "1"
          : effectiveDdi,
      e164,
      formatted: formatPhoneForDisplay(e164),
    };
  }

  // Caso Brasil (DDI 55)
  if (effectiveDdi === "55") {
    let national = phoneDigits;
    if (
      national.startsWith("0") &&
      (national.length === 11 || national.length === 12)
    ) {
      national = national.slice(1);
    }
    if (
      national.startsWith("55") &&
      (national.length === 12 || national.length === 13)
    ) {
      national = national.slice(2);
    }

    if (national.length < 10) {
      return {
        kind: "too_short",
        ddi: "55",
        digitsLength: national.length,
      };
    }
    if (national.length > 11) {
      return {
        kind: "invalid",
        ddi: "55",
        digitsLength: national.length,
      };
    }

    const ddd = Number(national.slice(0, 2));
    if (!Number.isInteger(ddd) || ddd < 11 || ddd > 99) {
      return {
        kind: "invalid",
        ddi: "55",
        digitsLength: national.length,
      };
    }

    const e164 = `+55${national}`;
    return {
      kind: "valid",
      ddi: "55",
      e164,
      formatted: formatPhoneForDisplay(e164),
    };
  }

  // Caso internacional com DDI explícito (ex.: DDI 1 EUA/Canadá -> 10 dígitos nacionais)
  let nationalIntl = phoneDigits;
  if (
    nationalIntl.startsWith(effectiveDdi) &&
    nationalIntl.length >= effectiveDdi.length + 7
  ) {
    nationalIntl = nationalIntl.slice(effectiveDdi.length);
  }

  const combined = `${effectiveDdi}${nationalIntl}`;
  if (combined.length < 8) {
    return {
      kind: "too_short",
      ddi: effectiveDdi,
      digitsLength: nationalIntl.length,
    };
  }
  if (
    combined.length > 15 ||
    combined.startsWith("0") ||
    (effectiveDdi === "1" && nationalIntl.length !== 10)
  ) {
    return {
      kind: "invalid",
      ddi: effectiveDdi,
      digitsLength: nationalIntl.length,
    };
  }

  const e164 = `+${combined}`;
  return {
    kind: "valid",
    ddi: effectiveDdi,
    e164,
    formatted: formatPhoneForDisplay(e164),
  };
}

export type LegacyCpfResult =
  | { kind: "empty"; cpf: null }
  | { kind: "valid"; cpf: string }
  | { kind: "invalid"; cpf: null };

export function normalizeLegacyCpf(raw: string): LegacyCpfResult {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "empty", cpf: null };

  const digits = extractDigits(trimmed);
  if (!digits) return { kind: "invalid", cpf: null };

  const validated = normalizeAndValidateCpf(digits);
  if (!validated) return { kind: "invalid", cpf: null };

  return { kind: "valid", cpf: validated };
}

export type LegacyEmailResult =
  | { kind: "empty"; email: null }
  | { kind: "valid"; email: string }
  | { kind: "invalid"; email: null };

const strictEmailSchema = z.string().email().max(160);

export function normalizeLegacyEmail(raw: string): LegacyEmailResult {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "empty", email: null };
  const canonical = trimmed.toLowerCase();
  if (!strictEmailSchema.safeParse(canonical).success) {
    return { kind: "invalid", email: null };
  }
  return { kind: "valid", email: canonical };
}

export type LegacyCalendarDateResult =
  | { kind: "empty"; isoDate: null }
  | { kind: "valid"; isoDate: string; year: number }
  | { kind: "invalid"; isoDate: null };

/**
 * Converte data calendário em formato pt-BR (`dd/mm/aaaa`) ou ISO (`aaaa-mm-dd`).
 * Rejeita datas impossíveis (ex.: 31/02/2026).
 */
export function parseLegacyCalendarDate(raw: string): LegacyCalendarDateResult {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "empty", isoDate: null };

  // Remove parte de hora se presente (ex.: "19/10/2163 00:00" ou "2026-10-19T00:00:00")
  const datePart = trimmed.split(/[\sT]/)[0] ?? "";

  let isoCandidate: string | null = null;
  const brMatch = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(datePart);
  if (brMatch) {
    isoCandidate = `${brMatch[3]}-${brMatch[2]}-${brMatch[1]}`;
  } else {
    const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(datePart);
    if (isoMatch) {
      isoCandidate = `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
    }
  }

  if (!isoCandidate || !isValidIsoDateString(isoCandidate)) {
    return { kind: "invalid", isoDate: null };
  }

  const year = Number(isoCandidate.slice(0, 4));
  return { kind: "valid", isoDate: isoCandidate, year };
}

export function normalizeLegacyBirthDate(
  raw: string,
  referenceDate: Date = new Date(),
): LegacyCalendarDateResult {
  const parsed = parseLegacyCalendarDate(raw);
  if (parsed.kind !== "valid") return parsed;

  const todayUtc = Date.UTC(
    referenceDate.getUTCFullYear(),
    referenceDate.getUTCMonth(),
    referenceDate.getUTCDate(),
  );
  const [y, m, d] = parsed.isoDate.split("-").map(Number);
  const birthUtc = Date.UTC(y!, m! - 1, d!);

  if (parsed.year < 1900 || birthUtc > todayUtc) {
    return { kind: "invalid", isoDate: null };
  }

  return parsed;
}

export type LegacyTimestampResult =
  | { kind: "empty"; utcIso: null }
  | { kind: "valid"; utcIso: string; dateIso: string }
  | { kind: "invalid"; utcIso: null };

/**
 * Converte data/hora de cadastro legada (`dd/mm/aaaa HH:mm[:ss]` ou ISO)
 * interpretando no fuso da unidade (padrão `America/Cuiaba`), precisão de minuto.
 */
export function normalizeLegacyTimestamp(
  raw: string,
  timeZone: string = DEFAULT_LEGACY_TIMEZONE,
): LegacyTimestampResult {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "empty", utcIso: null };

  const brDateTime =
    /^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(
      trimmed,
    );
  if (brDateTime) {
    const dateIso = `${brDateTime[3]}-${brDateTime[2]}-${brDateTime[1]}`;
    if (!isValidIsoDateString(dateIso)) {
      return { kind: "invalid", utcIso: null };
    }
    const hour = brDateTime[4] ? Number(brDateTime[4]) : 0;
    const minute = brDateTime[5] ? Number(brDateTime[5]) : 0;
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      return { kind: "invalid", utcIso: null };
    }
    const utcDate = zonedDateMinuteToUtc(dateIso, hour * 60 + minute, timeZone);
    return { kind: "valid", utcIso: utcDate.toISOString(), dateIso };
  }

  const isoDateTime =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(
      trimmed,
    );
  if (isoDateTime) {
    const dateIso = `${isoDateTime[1]}-${isoDateTime[2]}-${isoDateTime[3]}`;
    if (!isValidIsoDateString(dateIso)) {
      return { kind: "invalid", utcIso: null };
    }
    if (isoDateTime[7]) {
      const parsed = new Date(trimmed);
      if (Number.isNaN(parsed.getTime())) {
        return { kind: "invalid", utcIso: null };
      }
      return { kind: "valid", utcIso: parsed.toISOString(), dateIso };
    }
    const hour = isoDateTime[4] ? Number(isoDateTime[4]) : 0;
    const minute = isoDateTime[5] ? Number(isoDateTime[5]) : 0;
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      return { kind: "invalid", utcIso: null };
    }
    const utcDate = zonedDateMinuteToUtc(dateIso, hour * 60 + minute, timeZone);
    return { kind: "valid", utcIso: utcDate.toISOString(), dateIso };
  }

  return { kind: "invalid", utcIso: null };
}

export type LegacyMoneyResult =
  | { kind: "empty"; cents: null }
  | { kind: "valid"; cents: number }
  | { kind: "invalid"; cents: null };

export function normalizeLegacyMoneyCents(raw: string): LegacyMoneyResult {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "empty", cents: null };

  const parsed = parseMoneyReaisToCents(trimmed);
  if (parsed === null) return { kind: "empty", cents: null };
  if (Number.isNaN(parsed)) return { kind: "invalid", cents: null };
  return { kind: "valid", cents: parsed };
}

export type LegacyDurationResult =
  | { kind: "empty"; minutes: null }
  | { kind: "valid"; minutes: number }
  | { kind: "out_of_range"; minutes: number }
  | { kind: "invalid"; minutes: null };

export function normalizeLegacyDurationMinutes(
  raw: string,
): LegacyDurationResult {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "empty", minutes: null };

  // Formato HH:MM ou HH:MM:SS
  const hhmm = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?$/.exec(trimmed);
  let minutes: number | null = null;
  if (hhmm) {
    minutes = Number(hhmm[1]) * 60 + Number(hhmm[2]);
  } else {
    // Formato "60", "60 min", "60m", "60,0"
    const numeric = /^(\d+)(?:[.,]0+)?(?:\s*(?:min|mins|minutos|m))?$/i.exec(
      trimmed,
    );
    if (numeric) {
      minutes = Number(numeric[1]);
    }
  }

  if (minutes === null || !Number.isInteger(minutes)) {
    return { kind: "invalid", minutes: null };
  }
  if (minutes < 5 || minutes > 600) {
    return { kind: "out_of_range", minutes };
  }
  return { kind: "valid", minutes };
}

export type LegacyCommissionResult =
  | { kind: "empty"; bps: null }
  | { kind: "valid"; bps: number }
  | { kind: "invalid"; bps: null };

export function normalizeLegacyCommissionBps(
  raw: string,
): LegacyCommissionResult {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "empty", bps: null };

  const parsed = parsePercentToBps(trimmed);
  if (parsed === null) return { kind: "empty", bps: null };
  if (Number.isNaN(parsed)) return { kind: "invalid", bps: null };
  return { kind: "valid", bps: parsed };
}

export function normalizeLegacyInteger(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^-?\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isSafeInteger(num) ? num : null;
}

export function normalizeLegacyBooleanFlag(raw: string): boolean | null {
  const norm = normalizeSearchText(raw);
  if (!norm) return null;
  if (["sim", "s", "1", "true", "yes", "y", "ativo", "ativa"].includes(norm)) {
    return true;
  }
  if (["nao", "n", "0", "false", "no", "inativo", "inativa"].includes(norm)) {
    return false;
  }
  return null;
}

export function normalizeLegacyAcquisitionOrigin(raw: string): {
  origin: AcquisitionOrigin | null;
  rawFallbackNote: string | null;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { origin: null, rawFallbackNote: null };

  const norm = normalizeSearchText(trimmed);
  if ((ACQUISITION_ORIGINS as readonly string[]).includes(norm)) {
    return { origin: norm as AcquisitionOrigin, rawFallbackNote: null };
  }
  if (norm.includes("indic") || norm.includes("amigo") || norm.includes("parente")) {
    return { origin: "indicacao", rawFallbackNote: trimmed };
  }
  if (norm.includes("insta")) {
    return { origin: "instagram", rawFallbackNote: null };
  }
  if (norm.includes("whats") || norm.includes("zap")) {
    return { origin: "whatsapp", rawFallbackNote: null };
  }
  if (norm.includes("google") || norm.includes("maps") || norm.includes("busca")) {
    return { origin: "google", rawFallbackNote: null };
  }
  if (norm.includes("passa") || norm.includes("frente") || norm.includes("fachada")) {
    return { origin: "passante", rawFallbackNote: null };
  }
  if (norm.includes("retorn") || norm.includes("antig")) {
    return { origin: "retorno", rawFallbackNote: null };
  }
  return { origin: "outro", rawFallbackNote: trimmed.slice(0, 160) };
}

export function normalizeLegacyAddress(raw: {
  cep: string;
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
}): {
  address: PersonAddress | null;
  invalidCep: boolean;
  invalidState: boolean;
} {
  const cepTrim = raw.cep.trim();
  const streetTrim = raw.street.trim();
  const numberTrim = raw.number.trim();
  const complementTrim = raw.complement.trim();
  const neighborhoodTrim = raw.neighborhood.trim();
  const cityTrim = raw.city.trim();
  const stateTrim = raw.state.trim().toUpperCase();

  let cepNorm: string | null = null;
  let invalidCep = false;
  if (cepTrim) {
    cepNorm = normalizeCep(cepTrim);
    if (!cepNorm) invalidCep = true;
  }

  let stateNorm: string | null = null;
  let invalidState = false;
  if (stateTrim) {
    if ((BR_UF_CODES as readonly string[]).includes(stateTrim)) {
      stateNorm = stateTrim;
    } else {
      invalidState = true;
    }
  }

  const normalized: PersonAddress = {
    cep: cepNorm,
    street: streetTrim ? streetTrim.slice(0, 140) : null,
    number: numberTrim ? numberTrim.slice(0, 24) : null,
    complement: complementTrim ? complementTrim.slice(0, 80) : null,
    neighborhood: neighborhoodTrim ? neighborhoodTrim.slice(0, 80) : null,
    city: cityTrim ? cityTrim.slice(0, 80) : null,
    state: stateNorm,
  };

  const hasAny = Object.values(normalized).some(
    (v) => v !== null && v !== undefined && v !== "",
  );
  return {
    address: hasAny ? normalized : null,
    invalidCep,
    invalidState,
  };
}

/**
 * Valida identificador oficial do legado (rejeita vazio, `DT_RowId`, prefixo `provisional:` e HTML).
 */
export function normalizeOfficialLegacyId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^provisional:/i.test(trimmed)) return null;
  if (/[<>]/.test(trimmed)) return null;
  if (trimmed.length > 80) return null;
  return trimmed;
}

export function computeCanonicalFingerprint(
  payload: Record<string, unknown>,
): string {
  const sortedKeys = Object.keys(payload).sort();
  const canonical: Record<string, unknown> = {};
  for (const key of sortedKeys) {
    canonical[key] = payload[key];
  }
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonical))
    .digest("hex");
}

import crypto from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type {
  AppointmentStatus,
  BookingSource,
  LegacyAppointmentExceptionFlag,
} from "@/db/schema/appointments";
import type {
  LegacyBatchKind,
  LegacyDataset,
  LegacySourceFileMetadata,
} from "@/db/schema/migration";
import type { PaymentMethodType } from "@/db/schema/payments";
import { normalizeSearchText } from "@/lib/br-format";
import { DomainError } from "@/lib/errors";
import {
  isRangeCoveredByIntervals,
  unionIntervals,
  type MinuteInterval,
} from "@/lib/time-slots";
import {
  isForbiddenLegacyColumn,
  MAX_SOURCE_FILE_BYTES,
  normalizeColumnKey,
  REASON_CODES,
} from "@/modules/migration-05a/constants";
import {
  computeCanonicalFingerprint,
  normalizeLegacyCommissionBps,
  normalizeLegacyMoneyCents,
  normalizeOfficialLegacyId,
} from "@/modules/migration-05a/normalizers";
import {
  CANONICAL_PAYMENT_METHOD_SLUGS_05C,
  DEFAULT_05C_TIMEZONE,
  DEFAULT_PROPOSAL_EFFECTIVE_FROM,
  MIGRATION_05C_PARSER_VERSION,
  type Analyzed05CPlan,
  type BaseServiceCommissionSource05C,
  type InputPaths05C,
  type NormalizedAgendaAppointment05C,
  type NormalizedAgendaBlock05C,
  type NormalizedCommissionProposal05C,
  type NormalizedLocationOperatingHour05C,
  type NormalizedPaymentType05C,
  type NormalizedProfessionalScheduleGroup05C,
  type NormalizedProfessionalServiceLink05C,
  type NormalizedScheduleInterval05C,
  type OfficialPaymentTypeKey05C,
  type PreflightParityCheck05C,
  type PreflightReferenceMetrics05C,
  type Preview05CAggregatedSummary,
} from "./types";
import {
  parseFlexibleTimeToMinutes,
  resolveWallClockRangeInTimezone,
} from "./wall-clock";

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function stripHtml(raw: string): string {
  if (!raw.includes("<")) return raw.trim();
  return raw.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function asNonEmptyString(val: unknown): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "string") return stripHtml(val);
  if (typeof val === "number" || typeof val === "boolean") {
    return String(val).trim();
  }
  return "";
}

function asOptionalBoolean(val: unknown): boolean | null {
  if (typeof val === "boolean") return val;
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
    return null;
  }
  if (typeof val === "string") {
    const norm = normalizeSearchText(val);
    if (["1", "true", "sim", "s", "yes", "y", "ativo", "confirmado"].includes(norm)) {
      return true;
    }
    if (["0", "false", "nao", "n", "no", "inativo"].includes(norm)) {
      return false;
    }
  }
  return null;
}

/**
 * Monta mapa normalizado (sem acento/caixa/pontuação) ignorando campos proibidos
 * (senhas, tokens, cookies, sessões, dt_rowid, fotos).
 */
function buildSafeFieldMap(
  record: Record<string, unknown>,
): Map<string, unknown> {
  const map = new Map<string, unknown>();
  for (const [key, val] of Object.entries(record)) {
    if (isForbiddenLegacyColumn(key)) continue;
    const norm = normalizeColumnKey(key);
    if (!norm) continue;
    if (!map.has(norm) || map.get(norm) === null || map.get(norm) === "") {
      map.set(norm, val);
    }
  }
  return map;
}

function pickFromSafeMap(
  map: ReadonlyMap<string, unknown>,
  aliases: readonly string[],
): unknown {
  for (const alias of aliases) {
    const norm = normalizeColumnKey(alias);
    if (map.has(norm)) {
      const val = map.get(norm);
      if (val !== undefined && val !== null && val !== "") {
        return val;
      }
    }
  }
  return undefined;
}

function pickNestedObjectField(
  record: Record<string, unknown>,
  parentAliases: readonly string[],
  childAliases: readonly string[],
): unknown {
  const map = buildSafeFieldMap(record);
  for (const parent of parentAliases) {
    const rawParent = map.get(normalizeColumnKey(parent));
    if (isPlainObject(rawParent)) {
      const childMap = buildSafeFieldMap(rawParent);
      const found = pickFromSafeMap(childMap, childAliases);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function flattenWithExtendedProps(
  record: Record<string, unknown>,
): Map<string, unknown> {
  const combined = new Map<string, unknown>();
  // Prioridade: campos raiz primeiro, depois sub-objetos comuns de FullCalendar/staging
  const rootMap = buildSafeFieldMap(record);
  for (const [k, v] of rootMap.entries()) {
    combined.set(k, v);
  }
  for (const nestedKey of [
    "extendedprops",
    "extended_props",
    "props",
    "dados",
    "detalhes",
    "reconciliacao",
    "reconciled",
    "vinculos",
    "links",
    "raw",
    "meta",
    "metadata",
  ]) {
    const sub = rootMap.get(nestedKey);
    if (isPlainObject(sub)) {
      const subMap = buildSafeFieldMap(sub);
      for (const [k, v] of subMap.entries()) {
        if (!combined.has(k) || combined.get(k) === null || combined.get(k) === "") {
          combined.set(k, v);
        }
      }
    }
  }
  return combined;
}

async function readSafeJsonFile(
  filePath: string,
  dataset: LegacyDataset,
): Promise<{
  parsed: unknown;
  meta: LegacySourceFileMetadata;
}> {
  const st = await stat(filePath);
  if (!st.isFile()) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `Caminho não é um arquivo regular (${path.basename(filePath)}).`,
    );
  }
  if (st.size > MAX_SOURCE_FILE_BYTES) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `Arquivo excede limite máximo permitido (${Math.floor(MAX_SOURCE_FILE_BYTES / (1024 * 1024))} MB).`,
    );
  }
  const buf = await readFile(filePath);
  let parsed: unknown;
  try {
    parsed = JSON.parse(buf.toString("utf8"));
  } catch {
    throw new DomainError(
      "VALIDATION_ERROR",
      `Arquivo JSON malformado (${path.basename(filePath)}).`,
    );
  }

  let capturedAt: string | null = null;
  if (isPlainObject(parsed)) {
    const top = buildSafeFieldMap(parsed);
    const rawCap = asNonEmptyString(
      pickFromSafeMap(top, [
        "captured_at",
        "capturedAt",
        "coletado_em",
        "generated_at",
        "generatedAt",
        "timestamp",
      ]),
    );
    if (rawCap) capturedAt = rawCap;
  }

  return {
    parsed,
    meta: {
      dataset,
      filename: path.basename(filePath),
      format: "json",
      sha256: sha256Buffer(buf),
      byteSize: buf.length,
      rowCount: 0,
      capturedAt,
    },
  };
}

function extractArrayByKeys(
  parsed: unknown,
  candidateKeys: readonly string[],
): unknown[] | null {
  if (Array.isArray(parsed)) return parsed;
  if (!isPlainObject(parsed)) return null;
  const map = buildSafeFieldMap(parsed);
  for (const key of candidateKeys) {
    const found = map.get(normalizeColumnKey(key));
    if (Array.isArray(found)) return found;
  }
  return null;
}

// ============================================================================
// 1) PARSER DE TIPOS DE PAGAMENTO OFICIAIS (tipos_pagamento_2026-12-31.json)
// ============================================================================

const PAYMENT_TYPE_DEFAULTS: Record<
  OfficialPaymentTypeKey05C,
  {
    name: string;
    methodType: PaymentMethodType;
    destinationLabel: string;
    requiresOpenCashSession: boolean;
    sortOrder: number;
  }
> = {
  cash: {
    name: "Dinheiro",
    methodType: "cash",
    destinationLabel: "Caixa da unidade",
    requiresOpenCashSession: true,
    sortOrder: 10,
  },
  pix: {
    name: "PIX",
    methodType: "pix",
    destinationLabel: "Conta bancária",
    requiresOpenCashSession: false,
    sortOrder: 20,
  },
  debit_card: {
    name: "Cartão de Débito",
    methodType: "debit_card",
    destinationLabel: "Adquirente cartão",
    requiresOpenCashSession: false,
    sortOrder: 30,
  },
  credit_card: {
    name: "Cartão de Crédito",
    methodType: "credit_card",
    destinationLabel: "Adquirente cartão",
    requiresOpenCashSession: false,
    sortOrder: 40,
  },
  professional_discount: {
    name: "Desconto de Comissão",
    methodType: "other",
    destinationLabel: "Compensação de comissão",
    requiresOpenCashSession: false,
    sortOrder: 50,
  },
};

function classifyOfficialPaymentType(
  rawName: string,
  rawKind: string,
): OfficialPaymentTypeKey05C | "excluded_historical_other" | null {
  const norm = normalizeSearchText(`${rawKind} ${rawName}`);
  if (!norm) return null;
  if (norm.includes("desconto") && norm.includes("comiss")) {
    return "professional_discount";
  }
  if (norm === "desconto_comissao" || norm === "professional_discount") {
    return "professional_discount";
  }
  if (norm.includes("dinheiro") || norm.includes("especie") || norm === "cash") {
    return "cash";
  }
  if (norm.includes("pix")) {
    return "pix";
  }
  if (norm.includes("debito") || norm.includes("debit")) {
    return "debit_card";
  }
  if (norm.includes("credito") || norm.includes("credit")) {
    return "credit_card";
  }
  if (norm.includes("outro") || norm === "other") {
    return "excluded_historical_other";
  }
  return null;
}

export function parsePaymentTypes05CPayload(parsed: unknown): {
  paymentTypes: NormalizedPaymentType05C[];
  totalInFile: number;
  excludedHistoricalOtherCount: number;
  warnings: string[];
} {
  const rawList = extractArrayByKeys(parsed, [
    "tipos_pagamento",
    "tiposPagamento",
    "payment_types",
    "paymentTypes",
    "payment_methods",
    "paymentMethods",
    "meios_pagamento",
    "meiosPagamento",
    "items",
    "records",
    "rows",
    "data",
    "registros",
  ]);

  if (!rawList) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Estrutura JSON não reconhecida para tipos_pagamento_2026-12-31.json.",
    );
  }

  const out: NormalizedPaymentType05C[] = [];
  const seenKeys = new Set<OfficialPaymentTypeKey05C>();
  const warnings: string[] = [];
  let excludedHistoricalOtherCount = 0;

  for (let i = 0; i < rawList.length; i += 1) {
    const rawItem = rawList[i];
    let name = "";
    let kindRaw = "";
    let sourceOfficialId: string | null = null;
    let isHistoricalOrInferred = false;
    let explicitActive: boolean | null = null;
    let explicitOrder: number | null = null;
    let explicitBrands: string[] = [];

    if (typeof rawItem === "string") {
      name = stripHtml(rawItem);
    } else if (isPlainObject(rawItem)) {
      const m = buildSafeFieldMap(rawItem);
      name = asNonEmptyString(
        pickFromSafeMap(m, [
          "nome",
          "name",
          "descricao",
          "label",
          "titulo",
          "tipo_pagamento",
          "tipoPagamento",
          "tipo",
        ]),
      );
      kindRaw = asNonEmptyString(
        pickFromSafeMap(m, [
          "method_type",
          "methodType",
          "tipo_normalizado",
          "canonical_key",
          "canonicalKey",
          "kind",
          "categoria",
          "slug",
          "key",
        ]),
      );
      sourceOfficialId = normalizeOfficialLegacyId(
        asNonEmptyString(
          pickFromSafeMap(m, [
            "legacy_payment_type_id",
            "legacyPaymentTypeId",
            "tipo_pagamento_id",
            "tpa_codigo",
            "codigo",
            "id",
          ]),
        ),
      );
      isHistoricalOrInferred =
        asOptionalBoolean(
          pickFromSafeMap(m, [
            "historico",
            "historical",
            "inferido",
            "inferred",
            "legacy_only",
          ]),
        ) === true;
      explicitActive = asOptionalBoolean(
        pickFromSafeMap(m, ["ativo", "active", "status"]),
      );
      const rawOrder = pickFromSafeMap(m, ["ordem", "sort_order", "sortOrder"]);
      if (rawOrder !== undefined && Number.isInteger(Number(rawOrder))) {
        explicitOrder = Number(rawOrder);
      }
      const rawBrands = pickFromSafeMap(m, [
        "bandeiras",
        "allowed_brands",
        "allowedBrands",
        "brands",
      ]);
      if (Array.isArray(rawBrands)) {
        explicitBrands = rawBrands
          .map((b) => asNonEmptyString(b))
          .filter((b) => b.length >= 2);
      }
    } else {
      continue;
    }

    const classified = classifyOfficialPaymentType(name, kindRaw);
    if (classified === "excluded_historical_other" || isHistoricalOrInferred) {
      excludedHistoricalOtherCount += 1;
      warnings.push(
        "Tipo de pagamento histórico/inferido excluído automaticamente do checkout vivo 05C.",
      );
      continue;
    }
    if (!classified) {
      warnings.push(
        `Tipo de pagamento na posição ${i + 1} não reconhecido no catálogo oficial e ignorado.`,
      );
      continue;
    }
    if (seenKeys.has(classified)) continue;
    seenKeys.add(classified);

    const spec = PAYMENT_TYPE_DEFAULTS[classified];
    const canonicalLegacyId = CANONICAL_PAYMENT_METHOD_SLUGS_05C[classified];
    const displayName = name || spec.name;
    const isCard =
      spec.methodType === "debit_card" || spec.methodType === "credit_card";

    // Regra 05C: NUNCA inventar bandeiras, taxas ou prazos quando não comprovados na fonte.
    const allowedBrands = isCard ? explicitBrands : [];
    const acceptsCardBrand = isCard && allowedBrands.length > 0;
    const status: "active" | "inactive" =
      explicitActive === false ? "inactive" : "active";

    out.push({
      canonicalKey: classified,
      canonicalLegacyId,
      sourceOfficialId,
      rowNumber: i + 1,
      name: displayName,
      methodType: spec.methodType,
      destinationLabel: spec.destinationLabel,
      requiresOpenCashSession: spec.requiresOpenCashSession,
      acceptsCardBrand,
      allowedBrands,
      maxInstallments: 1,
      defaultSettlementDays: 0,
      defaultFeeBps: 0,
      status,
      sortOrder: explicitOrder ?? spec.sortOrder,
      feesAndTermsConfirmed: false,
      rowFingerprint: computeCanonicalFingerprint({
        dataset: "payment_types_05c",
        canonicalLegacyId,
        sourceOfficialId,
        methodType: spec.methodType,
        name: normalizeSearchText(displayName),
      }),
      legacyMetadata: {
        canonicalKey: classified,
        sourceOfficialId,
        feesAndTermsConfirmed: false,
        brandsConfirmed: allowedBrands.length > 0,
        importedBy: "05c",
      },
    });
  }

  return {
    paymentTypes: out,
    totalInFile: rawList.length,
    excludedHistoricalOtherCount,
    warnings,
  };
}

// ============================================================================
// 2) PARSER DE JORNADAS SEMANAIS (jornadas_profissionais_2026-12-31.json)
// ============================================================================

const WEEKDAY_NAME_MAP: Record<string, number> = {
  dom: 0,
  domingo: 0,
  sun: 0,
  sunday: 0,
  seg: 1,
  segunda: 1,
  "segunda-feira": 1,
  segundafeira: 1,
  mon: 1,
  monday: 1,
  ter: 2,
  terca: 2,
  "terca-feira": 2,
  tercafeira: 2,
  tue: 2,
  tuesday: 2,
  qua: 3,
  quarta: 3,
  "quarta-feira": 3,
  quartafeira: 3,
  wed: 3,
  wednesday: 3,
  qui: 4,
  quinta: 4,
  "quinta-feira": 4,
  quintafeira: 4,
  thu: 4,
  thursday: 4,
  sex: 5,
  sexta: 5,
  "sexta-feira": 5,
  sextafeira: 5,
  fri: 5,
  friday: 5,
  sab: 6,
  sabado: 6,
  sat: 6,
  saturday: 6,
};

export function parseWeekdayValue(
  rawNamed: unknown,
  rawNumeric: unknown,
  numericOneBasedDomingo?: boolean,
): number | null {
  const namedStr = asNonEmptyString(rawNamed);
  if (namedStr) {
    const clean = normalizeSearchText(namedStr).replace(/\s+/g, "");
    if (clean in WEEKDAY_NAME_MAP) {
      return WEEKDAY_NAME_MAP[clean]!;
    }
    // Tenta também prefixo de 3 letras (ex.: "qui.")
    const prefix = clean.replace(/[^a-z]/g, "").slice(0, 3);
    if (prefix in WEEKDAY_NAME_MAP) {
      return WEEKDAY_NAME_MAP[prefix]!;
    }
  }

  const candidate = rawNumeric ?? rawNamed;
  if (candidate === undefined || candidate === null || candidate === "") {
    return null;
  }
  const num = Number(candidate);
  if (!Number.isInteger(num)) return null;
  if (numericOneBasedDomingo) {
    // Convenção AppBeleza / SQL 1=Domingo .. 7=Sábado
    if (num >= 1 && num <= 7) return num - 1;
    return null;
  }
  if (num >= 0 && num <= 6) return num;
  if (num === 7) return 0; // ISO 7=Domingo
  return null;
}

function extractDayIntervalsFromScheduleEntry(
  entry: Record<string, unknown>,
): MinuteInterval[] {
  const m = buildSafeFieldMap(entry);

  // Contrato do staging oficial: dois períodos opcionais por dia.
  // Não confundir um horário malformado com folga.
  if (["start1", "end1", "start2", "end2"].some((key) => m.has(key))) {
    const intervals: MinuteInterval[] = [];
    for (const [start, end] of [["start1", "end1"], ["start2", "end2"]]) {
      const rawStart = m.get(start!);
      const rawEnd = m.get(end!);
      if (!asNonEmptyString(rawStart) && !asNonEmptyString(rawEnd)) continue;
      const startMinute = parseFlexibleTimeToMinutes(rawStart);
      const endMinute = parseFlexibleTimeToMinutes(rawEnd);
      if (startMinute === null || endMinute === null || endMinute <= startMinute) {
        throw new DomainError("VALIDATION_ERROR", "Jornada com período inválido.");
      }
      intervals.push({ startMinute, endMinute });
    }
    return unionIntervals(intervals);
  }

  // Checa se dia está marcado como folga/inativo
  const activeFlag = asOptionalBoolean(
    pickFromSafeMap(m, ["ativo", "active", "trabalha", "habilitado", "enabled"]),
  );
  if (activeFlag === false) return [];

  const offFlag = asOptionalBoolean(
    pickFromSafeMap(m, ["folga", "fechado", "day_off", "dayOff", "off"]),
  );
  if (offFlag === true) return [];

  // Forma 1: lista explícita de turnos/intervalos/períodos no dia
  const nestedTurns = pickFromSafeMap(m, [
    "turnos",
    "intervalos",
    "periodos",
    "blocos",
    "slots",
    "ranges",
    "horarios",
  ]);
  if (Array.isArray(nestedTurns) && nestedTurns.length > 0) {
    const out: MinuteInterval[] = [];
    for (const turn of nestedTurns) {
      if (!isPlainObject(turn)) continue;
      const tm = buildSafeFieldMap(turn);
      const s = parseFlexibleTimeToMinutes(
        pickFromSafeMap(tm, [
          "inicio",
          "start",
          "start_time",
          "startTime",
          "hora_inicio",
          "entrada",
          "start_minute",
          "startMinute",
        ]),
      );
      const e = parseFlexibleTimeToMinutes(
        pickFromSafeMap(tm, [
          "fim",
          "end",
          "end_time",
          "endTime",
          "hora_fim",
          "saida",
          "end_minute",
          "endMinute",
        ]),
      );
      if (s !== null && e !== null && e > s) {
        out.push({ startMinute: s, endMinute: e });
      }
    }
    return unionIntervals(out);
  }

  // Forma 2: 2 períodos explícitos (entrada1/saida1 + entrada2/saida2 ou manha/tarde)
  const e1 = parseFlexibleTimeToMinutes(
    pickFromSafeMap(m, [
      "entrada1",
      "entrada_1",
      "inicio1",
      "inicio_1",
      "manha_inicio",
      "turno1_inicio",
    ]),
  );
  const s1 = parseFlexibleTimeToMinutes(
    pickFromSafeMap(m, [
      "saida1",
      "saida_1",
      "fim1",
      "fim_1",
      "manha_fim",
      "turno1_fim",
    ]),
  );
  const e2 = parseFlexibleTimeToMinutes(
    pickFromSafeMap(m, [
      "entrada2",
      "entrada_2",
      "inicio2",
      "inicio_2",
      "tarde_inicio",
      "turno2_inicio",
    ]),
  );
  const s2 = parseFlexibleTimeToMinutes(
    pickFromSafeMap(m, [
      "saida2",
      "saida_2",
      "fim2",
      "fim_2",
      "tarde_fim",
      "turno2_fim",
    ]),
  );
  if ((e1 !== null && s1 !== null) || (e2 !== null && s2 !== null)) {
    const out: MinuteInterval[] = [];
    if (e1 !== null && s1 !== null && s1 > e1) {
      out.push({ startMinute: e1, endMinute: s1 });
    }
    if (e2 !== null && s2 !== null && s2 > e2) {
      out.push({ startMinute: e2, endMinute: s2 });
    }
    return unionIntervals(out);
  }

  // Forma 3: inicio/fim + intervalo opcional (almoço/pausa)
  const startMin = parseFlexibleTimeToMinutes(
    pickFromSafeMap(m, [
      "inicio",
      "hora_inicio",
      "horaInicio",
      "start",
      "start_time",
      "startTime",
      "entrada",
      "start_minute",
      "startMinute",
      "abertura",
    ]),
  );
  const endMin = parseFlexibleTimeToMinutes(
    pickFromSafeMap(m, [
      "fim",
      "hora_fim",
      "horaFim",
      "end",
      "end_time",
      "endTime",
      "saida",
      "end_minute",
      "endMinute",
      "fechamento",
    ]),
  );

  if (startMin === null || endMin === null || endMin <= startMin) {
    return [];
  }

  const breakStart = parseFlexibleTimeToMinutes(
    pickFromSafeMap(m, [
      "intervalo_inicio",
      "intervaloInicio",
      "pausa_inicio",
      "pausaInicio",
      "almoco_inicio",
      "almocoInicio",
      "break_start",
      "breakStart",
    ]),
  );
  const breakEnd = parseFlexibleTimeToMinutes(
    pickFromSafeMap(m, [
      "intervalo_fim",
      "intervaloFim",
      "pausa_fim",
      "pausaFim",
      "almoco_fim",
      "almocoFim",
      "break_end",
      "breakEnd",
    ]),
  );

  if (
    breakStart !== null &&
    breakEnd !== null &&
    breakEnd > breakStart &&
    breakStart > startMin &&
    breakEnd < endMin
  ) {
    return [
      { startMinute: startMin, endMinute: breakStart },
      { startMinute: breakEnd, endMinute: endMin },
    ];
  }

  return [{ startMinute: startMin, endMinute: endMin }];
}

export function parseProfessionalSchedules05CPayload(parsed: unknown): {
  groups: NormalizedProfessionalScheduleGroup05C[];
  intervals: NormalizedScheduleInterval05C[];
  totalScheduleEntries: number;
  invalidEntriesCount: number;
  warnings: string[];
} {
  const warnings: string[] = [];
  let invalidEntriesCount = 0;

  let numericOneBasedDomingo = false;
  if (isPlainObject(parsed)) {
    const top = buildSafeFieldMap(parsed);
    const base = pickFromSafeMap(top, ["weekday_base", "dia_semana_base"]);
    if (Number(base) === 1) numericOneBasedDomingo = true;
  }

  const profArray = extractArrayByKeys(parsed, [
    "profissionais",
    "professionals",
    "jornadas_profissionais",
    "jornadas",
    "schedules",
    "items",
    "records",
    "rows",
    "data",
    "registros",
  ]);

  if (!profArray) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Estrutura JSON não reconhecida para jornadas_profissionais_2026-12-31.json.",
    );
  }

  const groupMap = new Map<
    string,
    {
      rawDayEntriesCount: number;
      byWeekday: Map<number, MinuteInterval[]>;
      sourceHadEmptyFlag: boolean;
    }
  >();

  const ensureGroup = (profId: string) => {
    let g = groupMap.get(profId);
    if (!g) {
      g = {
        rawDayEntriesCount: 0,
        byWeekday: new Map(),
        sourceHadEmptyFlag: false,
      };
      groupMap.set(profId, g);
    }
    return g;
  };

  let totalScheduleEntries = 0;

  for (let i = 0; i < profArray.length; i += 1) {
    const item = profArray[i];
    if (!isPlainObject(item)) {
      invalidEntriesCount += 1;
      continue;
    }
    const m = buildSafeFieldMap(item);
    const profId = normalizeOfficialLegacyId(
      asNonEmptyString(
        pickFromSafeMap(m, [
          "legacy_professional_id",
          "legacyProfessionalId",
          "legacyPersonId",
          "profissional_id",
          "professional_id",
          "professionalId",
          "pes_codigo",
          "Pes_Codigo",
          "pro_codigo",
          "codigo",
          "id",
        ]) ??
          pickNestedObjectField(
            item,
            ["profissional", "professional"],
            ["legacy_id", "legacyId", "pes_codigo", "codigo", "id"],
          ),
      ),
    );

    if (!profId) {
      invalidEntriesCount += 1;
      warnings.push(
        `Registro de jornada na posição ${i + 1} sem ID oficial de profissional.`,
      );
      continue;
    }

    const group = ensureGroup(profId);

    // Forma A: objeto de profissional com array interno de jornadas/dias
    const nestedDays = pickFromSafeMap(m, [
      "jornadas",
      "horarios",
      "schedules",
      "weekly_schedules",
      "weeklySchedules",
      "dias",
      "days",
      "expediente",
      "expedientes",
      "escala",
    ]);

    if (Array.isArray(nestedDays)) {
      if (nestedDays.length === 0) {
        group.sourceHadEmptyFlag = true;
      }
      for (const dayItem of nestedDays) {
        if (!isPlainObject(dayItem)) {
          invalidEntriesCount += 1;
          continue;
        }
        const dm = buildSafeFieldMap(dayItem);
        const iso = dm.get("dayofweekiso");
        const weekday = iso !== undefined
          ? Number.isInteger(Number(iso)) && Number(iso) >= 1 && Number(iso) <= 7 ? Number(iso) % 7 : null
          : parseWeekdayValue(
          pickFromSafeMap(dm, [
            "dia_semana_nome",
            "dia_nome",
            "weekday_name",
            "weekdayName",
            "dia_semana",
            "diaSemana",
            "dia",
            "day",
          ]),
          pickFromSafeMap(dm, [
            "weekday",
            "dia_semana_codigo",
            "dia_codigo",
            "day_of_week",
            "dayOfWeek",
            "dia_semana",
            "dia",
          ]),
          numericOneBasedDomingo,
        );
        if (weekday === null) {
          invalidEntriesCount += 1;
          continue;
        }
        let dayIntervals: MinuteInterval[];
        try {
          dayIntervals = extractDayIntervalsFromScheduleEntry(dayItem);
        } catch {
          invalidEntriesCount += 1;
          continue;
        }
        if (dayIntervals.length === 0) continue;
        totalScheduleEntries += 1;
        group.rawDayEntriesCount += 1;
        const list = group.byWeekday.get(weekday) ?? [];
        list.push(...dayIntervals);
        group.byWeekday.set(weekday, list);
      }
      continue;
    }

    // Forma B: linha plana representando 1 dia/intervalo (ou profissional marcado sem jornada)
    const semJornada = asOptionalBoolean(
      pickFromSafeMap(m, ["sem_jornada", "semJornada", "empty", "vazio"]),
    );
    if (semJornada === true) {
      group.sourceHadEmptyFlag = true;
      continue;
    }

    const weekday = parseWeekdayValue(
      pickFromSafeMap(m, [
        "dia_semana_nome",
        "dia_nome",
        "weekday_name",
        "weekdayName",
        "dia_semana",
        "diaSemana",
        "dia",
        "day",
      ]),
      pickFromSafeMap(m, [
        "weekday",
        "dia_semana_codigo",
        "dia_codigo",
        "day_of_week",
        "dayOfWeek",
        "dia_semana",
        "dia",
      ]),
      numericOneBasedDomingo,
    );
    if (weekday === null) {
      // Pode ser um profissional listado sem campo `jornadas` (vazio)
      group.sourceHadEmptyFlag = true;
      continue;
    }

    const dayIntervals = extractDayIntervalsFromScheduleEntry(item);
    if (dayIntervals.length === 0) continue;
    totalScheduleEntries += 1;
    group.rawDayEntriesCount += 1;
    const list = group.byWeekday.get(weekday) ?? [];
    list.push(...dayIntervals);
    group.byWeekday.set(weekday, list);
  }

  const groups: NormalizedProfessionalScheduleGroup05C[] = [];
  const allIntervals: NormalizedScheduleInterval05C[] = [];

  for (const [profId, data] of [...groupMap.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    const profIntervals: NormalizedScheduleInterval05C[] = [];
    for (const weekday of [...data.byWeekday.keys()].sort((a, b) => a - b)) {
      const merged = unionIntervals(data.byWeekday.get(weekday) ?? []);
      for (const seg of merged) {
        const legacyScheduleKey = `sched:${profId}:d${weekday}:${seg.startMinute}-${seg.endMinute}`;
        const intervalObj: NormalizedScheduleInterval05C = {
          legacyScheduleKey,
          legacyProfessionalId: profId,
          weekday,
          startMinute: seg.startMinute,
          endMinute: seg.endMinute,
          sourceEntryIndex: profIntervals.length + 1,
          rowFingerprint: computeCanonicalFingerprint({
            dataset: "professional_schedules_05c",
            legacyScheduleKey,
          }),
          legacyMetadata: {
            legacyProfessionalId: profId,
            weekday,
            startMinute: seg.startMinute,
            endMinute: seg.endMinute,
          },
        };
        profIntervals.push(intervalObj);
        allIntervals.push(intervalObj);
      }
    }

    groups.push({
      legacyProfessionalId: profId,
      hasSchedule: profIntervals.length > 0,
      rawDayEntriesCount: data.rawDayEntriesCount,
      intervals: profIntervals,
      legacyMetadata: {
        rawDayEntriesCount: data.rawDayEntriesCount,
        normalizedIntervalsCount: profIntervals.length,
        sourceHadEmptyFlag: data.sourceHadEmptyFlag,
      },
    });
  }

  return {
    groups,
    intervals: allIntervals,
    totalScheduleEntries,
    invalidEntriesCount,
    warnings,
  };
}

// ============================================================================
// 3) PARSER DE HABILITAÇÕES E OVERRIDE DE COMISSÃO (habilitacoes_profissionais)
// ============================================================================

function parseCommissionOverrideRaw(
  rawVal: unknown,
  isBpsField: boolean,
): {
  bps: number | null;
  wasBlank: boolean;
  is100Percent: boolean;
} {
  if (rawVal === null || rawVal === undefined) {
    return { bps: null, wasBlank: true, is100Percent: false };
  }
  const str = asNonEmptyString(rawVal);
  if (!str) {
    return { bps: null, wasBlank: true, is100Percent: false };
  }
  const norm = normalizeSearchText(str);
  if (
    ["-", "—", "padrao", "herdar", "default", "n/a", "null", "vazio"].includes(
      norm,
    )
  ) {
    return { bps: null, wasBlank: true, is100Percent: false };
  }

  if (isBpsField) {
    const num = Number(str);
    if (Number.isInteger(num) && num >= 0 && num <= 10000) {
      return { bps: num, wasBlank: false, is100Percent: num === 10000 };
    }
    return { bps: null, wasBlank: true, is100Percent: false };
  }

  const parsed = normalizeLegacyCommissionBps(str);
  if (parsed.kind === "valid") {
    return {
      bps: parsed.bps,
      wasBlank: false,
      is100Percent: parsed.bps === 10000,
    };
  }
  return { bps: null, wasBlank: true, is100Percent: false };
}

export function parseProfessionalServices05CPayload(parsed: unknown): {
  links: NormalizedProfessionalServiceLink05C[];
  distinctProfessionalsInFileCount: number;
  invalidLinksCount: number;
  warnings: string[];
} {
  const warnings: string[] = [];
  let invalidLinksCount = 0;

  const rawList = extractArrayByKeys(parsed, [
    "profissionais",
    "professionals",
    "habilitacoes",
    "habilitacoes_profissionais",
    "vinculos",
    "associacoes",
    "links",
    "professional_services",
    "professionalServices",
    "servicos",
    "items",
    "records",
    "rows",
    "data",
    "registros",
  ]);

  if (!rawList) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Estrutura JSON não reconhecida para habilitacoes_profissionais_2026-12-31.json.",
    );
  }

  const seenPairs = new Set<string>();
  const seenProfessionalsInFile = new Set<string>();
  const links: NormalizedProfessionalServiceLink05C[] = [];
  let rowCounter = 0;

  const pushLink = (
    profId: string,
    svcId: string,
    linkObj: Record<string, unknown>,
  ) => {
    const pairKey = `${profId}:${svcId}`;
    if (seenPairs.has(pairKey)) return;
    seenPairs.add(pairKey);
    rowCounter += 1;

    const lm = buildSafeFieldMap(linkObj);
    const bpsVal = pickFromSafeMap(lm, [
      "comissao_bps",
      "commission_bps",
      "commissionBps",
      "override_rate_bps",
      "rate_bps",
      "rateBps",
    ]);
    const pctVal = pickFromSafeMap(lm, [
      "comissao",
      "comissao_override",
      "comissaoOverride",
      "commission",
      "commission_override",
      "commissionOverride",
      "commission_percent",
      "commissionPercent",
      "percentual_comissao",
      "override_comissao",
      "valor_comissao",
    ]);

    const comm =
      bpsVal !== undefined
        ? parseCommissionOverrideRaw(bpsVal, true)
        : parseCommissionOverrideRaw(pctVal, false);

    const rawDur = pickFromSafeMap(lm, [
      "custom_duration_minutes",
      "customDurationMinutes",
      "duracao_personalizada",
      "duracao_override",
    ]);
    const durNum =
      rawDur !== undefined && rawDur !== "" ? Number(rawDur) : Number.NaN;
    const customDurationMinutes =
      Number.isInteger(durNum) && durNum >= 5 && durNum <= 600 ? durNum : null;

    const rawPrice = pickFromSafeMap(lm, [
      "custom_price_cents",
      "customPriceCents",
      "preco_personalizado",
      "valor_personalizado",
    ]);
    let customPriceCents: number | null = null;
    if (rawPrice !== undefined && rawPrice !== "") {
      if (
        typeof rawPrice === "number" &&
        Number.isInteger(rawPrice) &&
        rawPrice >= 0 &&
        (lm.has("custom_price_cents") || lm.has("custompricecents"))
      ) {
        customPriceCents = rawPrice;
      } else {
        const parsedMoney = normalizeLegacyMoneyCents(asNonEmptyString(rawPrice));
        if (parsedMoney.kind === "valid") {
          customPriceCents = parsedMoney.cents;
        }
      }
    }

    const activeFlag = asOptionalBoolean(
      pickFromSafeMap(lm, ["ativo", "active", "habilitado", "enabled", "status"]),
    );
    const status: "active" | "inactive" =
      activeFlag === false ? "inactive" : "active";

    const legacyLinkKey = `profsvc:${profId}:${svcId}`;
    links.push({
      legacyLinkKey,
      legacyProfessionalId: profId,
      legacyServiceId: svcId,
      rowNumber: rowCounter,
      customDurationMinutes,
      customPriceCents,
      commissionOverrideBps: comm.bps,
      commissionOverrideWasBlank: comm.wasBlank,
      commissionOverrideIs100Percent: comm.is100Percent,
      status,
      rowFingerprint: computeCanonicalFingerprint({
        dataset: "professional_services_05c",
        legacyLinkKey,
        commissionOverrideBps: comm.bps,
        customDurationMinutes,
        customPriceCents,
        status,
      }),
      legacyMetadata: {
        legacyProfessionalId: profId,
        legacyServiceId: svcId,
        commissionOverrideBps: comm.bps,
        commissionOverrideWasBlank: comm.wasBlank,
        commissionOverrideIs100Percent: comm.is100Percent,
      },
    });
  };

  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    if (!isPlainObject(item)) {
      invalidLinksCount += 1;
      continue;
    }
    const m = buildSafeFieldMap(item);
    const profId = normalizeOfficialLegacyId(
      asNonEmptyString(
        pickFromSafeMap(m, [
          "legacy_professional_id",
          "legacyProfessionalId",
          "profissional_id",
          "professional_id",
          "professionalId",
          "pes_codigo",
          "Pes_Codigo",
          "pro_codigo",
          "codigo_profissional",
          "codigo",
          "id",
        ]) ??
          pickNestedObjectField(
            item,
            ["profissional", "professional"],
            ["legacy_id", "legacyId", "pes_codigo", "codigo", "id"],
          ),
      ),
    );

    if (!profId) {
      invalidLinksCount += 1;
      warnings.push(
        `Registro de habilitação na posição ${i + 1} sem ID oficial de profissional.`,
      );
      continue;
    }
    seenProfessionalsInFile.add(profId);

    // Forma A: profissional com lista interna de serviços habilitados
    const nestedServices = pickFromSafeMap(m, [
      "servicos",
      "services",
      "habilitacoes",
      "vinculos",
      "associacoes",
      "links",
      "items",
    ]);

    if (Array.isArray(nestedServices)) {
      for (const svcEntry of nestedServices) {
        if (typeof svcEntry === "string" || typeof svcEntry === "number") {
          const svcId = normalizeOfficialLegacyId(String(svcEntry));
          if (!svcId) {
            invalidLinksCount += 1;
            continue;
          }
          pushLink(profId, svcId, {});
          continue;
        }
        if (!isPlainObject(svcEntry)) {
          invalidLinksCount += 1;
          continue;
        }
        const sm = buildSafeFieldMap(svcEntry);
        const svcId = normalizeOfficialLegacyId(
          asNonEmptyString(
            pickFromSafeMap(sm, [
              "legacy_service_id",
              "legacyServiceId",
              "servico_id",
              "service_id",
              "serviceId",
              "ser_codigo",
              "Ser_Codigo",
              "codigo_servico",
              "codigo",
              "id",
            ]) ??
              pickNestedObjectField(
                svcEntry,
                ["servico", "service"],
                ["legacy_id", "legacyId", "ser_codigo", "codigo", "id"],
              ),
          ),
        );
        if (!svcId) {
          invalidLinksCount += 1;
          continue;
        }
        pushLink(profId, svcId, svcEntry);
      }
      continue;
    }

    // Forma B: linha plana (profissional + serviço)
    const svcId = normalizeOfficialLegacyId(
      asNonEmptyString(
        pickFromSafeMap(m, [
          "legacy_service_id",
          "legacyServiceId",
          "servico_id",
          "service_id",
          "serviceId",
          "ser_codigo",
          "Ser_Codigo",
          "codigo_servico",
        ]) ??
          pickNestedObjectField(
            item,
            ["servico", "service"],
            ["legacy_id", "legacyId", "ser_codigo", "codigo", "id"],
          ),
      ),
    );
    if (!svcId) {
      // Pode ser profissional com lista vazia de habilitações (ex.: contabilidade)
      continue;
    }
    pushLink(profId, svcId, item);
  }

  return {
    links,
    distinctProfessionalsInFileCount: seenProfessionalsInFile.size,
    invalidLinksCount,
    warnings,
  };
}

// ============================================================================
// 4) PARSER DE AGENDA OPERACIONAL (agenda_2026-12-31_operacional.json)
// ============================================================================

function mapLegacyAppointmentStatus(
  rawStatus: string,
  confirmedFlag: boolean,
): { status: AppointmentStatus; promotedByConfirmedFlag: boolean } {
  const norm = normalizeSearchText(rawStatus);

  if (
    norm.includes("cancel") ||
    norm.includes("desmarc") ||
    norm.includes("exclu")
  ) {
    return { status: "cancelled", promotedByConfirmedFlag: false };
  }
  if (
    norm.includes("falt") ||
    norm.includes("ausenc") ||
    norm.includes("nao comparec") ||
    norm === "no_show" ||
    norm === "noshow"
  ) {
    return { status: "no_show", promotedByConfirmedFlag: false };
  }
  if (
    norm.includes("concl") ||
    norm.includes("finaliz") ||
    norm.includes("atendid") ||
    norm.includes("fechad") ||
    norm === "completed" ||
    norm === "realizado"
  ) {
    return { status: "completed", promotedByConfirmedFlag: false };
  }
  if (norm.includes("confirm")) {
    return { status: "confirmed", promotedByConfirmedFlag: false };
  }
  if (confirmedFlag) {
    return { status: "confirmed", promotedByConfirmedFlag: true };
  }
  return { status: "scheduled", promotedByConfirmedFlag: false };
}

function mapLegacyBookingSource(
  rawSource: string,
  onlineFlag: boolean | null,
): BookingSource {
  if (onlineFlag === true) return "online";
  const norm = normalizeSearchText(rawSource);
  if (norm.includes("online") || norm.includes("site") || norm.includes("cliente")) {
    return "online";
  }
  if (
    norm.includes("profissional") ||
    norm.includes("professional") ||
    norm.includes("app")
  ) {
    return "professional";
  }
  return "reception";
}

function classifyRecordIsBlock(
  flat: ReadonlyMap<string, unknown>,
  explicitBucket?: "appointment" | "block",
): boolean {
  if (explicitBucket === "block") return true;
  if (explicitBucket === "appointment") return false;

  const blockBool = asOptionalBoolean(
    pickFromSafeMap(flat, [
      "is_block",
      "isBlock",
      "bloqueio",
      "eh_bloqueio",
      "ehBloqueio",
      "age_bloqueio",
      "bloquear_agenda",
      "bloqueado",
    ]),
  );
  if (blockBool !== null) return blockBool;

  const status = normalizeSearchText(asNonEmptyString(pickFromSafeMap(flat, ["status", "statusLabel"])));
  if (status === "bloqueado") return true;
  const kindStr = normalizeSearchText(
    asNonEmptyString(
      pickFromSafeMap(flat, [
        "tipo",
        "tipo_registro",
        "tipoRegistro",
        "record_type",
        "recordType",
        "kind",
        "categoria",
        "entry_type",
        "entryType",
      ]),
    ),
  );
  if (
    kindStr.includes("bloq") ||
    kindStr === "block" ||
    kindStr === "day_off" ||
    kindStr === "folga" ||
    kindStr === "pausa" ||
    kindStr === "indisponivel"
  ) {
    return true;
  }
  if (
    kindStr.includes("agend") ||
    kindStr === "appointment" ||
    kindStr === "reserva" ||
    kindStr === "atendimento"
  ) {
    return false;
  }

  return false;
}

export function parseAgendaOperational05CPayload(params: {
  parsed: unknown;
  timezone: string;
}): {
  appointments: NormalizedAgendaAppointment05C[];
  blocks: NormalizedAgendaBlock05C[];
  duplicateLegacyIdsSkipped: number;
  invalidRecordsCount: number;
  warnings: string[];
} {
  const { parsed, timezone } = params;
  const warnings: string[] = [];
  let duplicateLegacyIdsSkipped = 0;
  let invalidRecordsCount = 0;

  // Eventual mapa de recursos FullCalendar (`resourceId` -> `legacyProfessionalId`)
  const resourceToProfId = new Map<string, string>();
  if (isPlainObject(parsed)) {
    const top = buildSafeFieldMap(parsed);
    const rawResources = pickFromSafeMap(top, ["recursos", "resources"]);
    if (Array.isArray(rawResources)) {
      for (const r of rawResources) {
        if (!isPlainObject(r)) continue;
        const rm = buildSafeFieldMap(r);
        const resId = asNonEmptyString(
          pickFromSafeMap(rm, ["resource_id", "resourceId", "recurso_id", "id"]),
        );
        const profId = normalizeOfficialLegacyId(
          asNonEmptyString(
            pickFromSafeMap(rm, [
              "legacy_professional_id",
              "legacyProfessionalId",
              "pes_codigo",
              "profissional_id",
              "professional_id",
              "codigo",
              "id",
            ]),
          ),
        );
        if (resId && profId) {
          resourceToProfId.set(resId, profId);
        }
      }
    }
  }

  // Extrai lista unificada ou listas separadas (`agendamentos` + `bloqueios`)
  const taggedItems: Array<{
    record: Record<string, unknown>;
    bucket?: "appointment" | "block";
  }> = [];

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (isPlainObject(item)) taggedItems.push({ record: item });
      else invalidRecordsCount += 1;
    }
  } else if (isPlainObject(parsed)) {
    const top = buildSafeFieldMap(parsed);
    const apptsArr = pickFromSafeMap(top, ["agendamentos", "appointments"]);
    const blocksArr = pickFromSafeMap(top, ["bloqueios", "blocks"]);

    if (Array.isArray(apptsArr) || Array.isArray(blocksArr)) {
      if (Array.isArray(apptsArr)) {
        for (const item of apptsArr) {
          if (isPlainObject(item)) {
            taggedItems.push({ record: item, bucket: "appointment" });
          } else invalidRecordsCount += 1;
        }
      }
      if (Array.isArray(blocksArr)) {
        for (const item of blocksArr) {
          if (isPlainObject(item)) {
            taggedItems.push({ record: item, bucket: "block" });
          } else invalidRecordsCount += 1;
        }
      }
    } else {
      const unified = extractArrayByKeys(parsed, [
        "registros",
        "eventos",
        "events",
        "agenda",
        "items",
        "records",
        "rows",
        "data",
      ]);
      if (!unified) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Estrutura JSON não reconhecida para agenda_2026-12-31_operacional.json.",
        );
      }
      for (const item of unified) {
        if (isPlainObject(item)) taggedItems.push({ record: item });
      else invalidRecordsCount += 1;
      }
    }
  } else {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Estrutura JSON inválida para agenda_2026-12-31_operacional.json.",
    );
  }

  const seenLegacyIds = new Set<string>();
  const appointmentsOut: NormalizedAgendaAppointment05C[] = [];
  const blocksOut: NormalizedAgendaBlock05C[] = [];

  for (let i = 0; i < taggedItems.length; i += 1) {
    const { record, bucket } = taggedItems[i]!;
    const flat = flattenWithExtendedProps(record);

    const legacyId = normalizeOfficialLegacyId(
      asNonEmptyString(
        pickFromSafeMap(flat, [
          "legacy_appointment_id",
          "legacyAppointmentId",
          "legacy_id",
          "legacyId",
          "age_codigo",
          "Age_Codigo",
          "AgeCodigo",
          "agendamento_id",
          "agendamentoId",
          "registro_id",
          "event_id",
          "codigo",
          "id",
        ]),
      ),
    );

    if (!legacyId) {
      invalidRecordsCount += 1;
      warnings.push(
        `Registro de agenda na posição ${i + 1} sem ID legado oficial.`,
      );
      continue;
    }

    if (seenLegacyIds.has(legacyId)) {
      duplicateLegacyIdsSkipped += 1;
      continue;
    }
    seenLegacyIds.add(legacyId);

    // Profissional / recurso
    const rawProfVal =
      pickFromSafeMap(flat, [
        "legacy_professional_id",
        "legacyProfessionalId",
        "profissional_id",
        "professional_id",
        "professionalId",
        "pes_codigo_profissional",
        "profissional_codigo",
        "pro_codigo",
        "recurso_id",
        "resource_id",
        "resourceId",
        "resources",
      ]) ??
      pickNestedObjectField(
        record,
        ["profissional", "professional", "recurso", "resource"],
        ["legacy_id", "legacyId", "pes_codigo", "codigo", "id"],
      );
    const rawProfStr = asNonEmptyString(rawProfVal);
    const legacyProfessionalId =
      resourceToProfId.get(rawProfStr) ?? normalizeOfficialLegacyId(rawProfStr);

    if (!legacyProfessionalId) {
      invalidRecordsCount += 1;
      warnings.push(
        `Registro de agenda na posição ${i + 1} sem identificador de profissional reconciliado.`,
      );
      continue;
    }

    const isBlock = classifyRecordIsBlock(flat, bucket);
    const isFullDayHint =
      asOptionalBoolean(
        pickFromSafeMap(flat, ["dia_inteiro", "diaInteiro", "all_day", "allDay"]),
      ) === true;

    let range;
    try {
      range = resolveWallClockRangeInTimezone({
        rawStart: pickFromSafeMap(flat, [
          "inicio_parede",
          "inicio_local",
          "wall_start",
          "inicio",
          "start",
          "start_at",
          "starts_at",
          "startsAt",
          "data_hora_inicio",
          "dataHoraInicio",
          "age_inicio",
          "inicio_iso",
          "start_iso",
        ]),
        rawEnd: pickFromSafeMap(flat, [
          "fim_parede",
          "fim_local",
          "wall_end",
          "fim",
          "end",
          "end_at",
          "ends_at",
          "endsAt",
          "data_hora_fim",
          "dataHoraFim",
          "age_fim",
          "fim_iso",
          "end_iso",
        ]),
        rawDate: pickFromSafeMap(flat, [
          "data",
          "date",
          "date_iso",
          "dateIso",
          "data_agendamento",
          "age_data",
        ]),
        rawStartTime: pickFromSafeMap(flat, [
          "hora_inicio_parede",
          "hora_inicio",
          "horaInicio",
          "start_time",
          "startTime",
          "horario_inicio",
        ]),
        rawEndTime: pickFromSafeMap(flat, [
          "hora_fim_parede",
          "hora_fim",
          "horaFim",
          "end_time",
          "endTime",
          "horario_fim",
        ]),
        rawDurationMinutes: pickFromSafeMap(flat, [
          "duracao_minutos",
          "duracaoMinutos",
          "duration_minutes",
          "durationMinutes",
          "duracao",
          "duration",
        ]),
        isFullDayHint: isBlock && isFullDayHint,
        targetTimezone: timezone,
      });
    } catch {
      invalidRecordsCount += 1;
      warnings.push(
        `Registro de agenda na posição ${i + 1} com intervalo de data/hora inválido.`,
      );
      continue;
    }

    if (isBlock) {
      const reasonRaw = asNonEmptyString(
        pickFromSafeMap(flat, [
          "motivo",
          "reason",
          "observacao",
          "observacoes",
          "obs",
          "descricao",
          "description",
          "titulo",
          "title",
          "notes",
        ]),
      );
      const kind: "block" | "day_off" =
        range.isFullDay && isFullDayHint ? "day_off" : "block";
      const startMinute = kind === "day_off" ? null : range.startMinute;
      const endMinute = kind === "day_off" ? null : range.endMinute;

      blocksOut.push({
        legacyExceptionId: legacyId,
        rowNumber: i + 1,
        legacyProfessionalId,
        exceptionDate: range.dateIso,
        weekday: range.weekday,
        kind,
        startMinute,
        endMinute,
        reason: reasonRaw ? reasonRaw.slice(0, 240) : "Bloqueio importado (AppBeleza)",
        sourceOffsetRaw: range.sourceOffsetRaw,
        wallClockOffsetAdjusted: range.wallClockOffsetAdjusted,
        rowFingerprint: computeCanonicalFingerprint({
          dataset: "agenda_blocks_05c",
          legacyExceptionId: legacyId,
          legacyProfessionalId,
          exceptionDate: range.dateIso,
          kind,
          startMinute,
          endMinute,
        }),
        legacyMetadata: {
          legacyExceptionId: legacyId,
          legacyProfessionalId,
          exceptionDate: range.dateIso,
          kind,
          startMinute,
          endMinute,
          sourceOffsetRaw: range.sourceOffsetRaw,
          wallClockOffsetAdjusted: range.wallClockOffsetAdjusted,
        },
      });
      continue;
    }

    // Agendamento real
    const legacyCustomerId = normalizeOfficialLegacyId(
      asNonEmptyString(
        pickFromSafeMap(flat, [
          "legacy_customer_id",
          "legacyCustomerId",
          "cliente_id",
          "customer_id",
          "customerId",
          "cli_codigo",
          "codCliente",
          "cliente_codigo",
          "pes_codigo_cliente",
        ]) ??
          pickNestedObjectField(
            record,
            ["cliente", "customer"],
            ["legacy_id", "legacyId", "pes_codigo", "codigo", "id"],
          ),
      ),
    );

    const legacyServiceId = normalizeOfficialLegacyId(
      asNonEmptyString(
        pickFromSafeMap(flat, [
          "legacy_service_id",
          "legacyServiceId",
          "servico_id",
          "service_id",
          "serviceId",
          "ser_codigo",
          "sercodigo",
          "servico_codigo",
          "cod_ser_pro",
          "codserpro",
        ]) ??
          pickNestedObjectField(
            record,
            ["servico", "service"],
            ["legacy_id", "legacyId", "ser_codigo", "codigo", "id"],
          ),
      ),
    );

    if (!legacyCustomerId || !legacyServiceId) {
      invalidRecordsCount += 1;
      warnings.push(
        `Agendamento na posição ${i + 1} sem cliente ou serviço reconciliado por ID.`,
      );
      continue;
    }

    const serviceNameFromSource =
      asNonEmptyString(
        pickFromSafeMap(flat, [
          "servico_nome",
          "service_name",
          "serviceName",
          "nome_servico",
          "ser_descricao",
          "servico",
        ]) ??
          pickNestedObjectField(
            record,
            ["servico", "service"],
            ["nome", "name", "descricao"],
          ),
      ) || null;

    let priceCentsFromSource: number | null = null;
    const rawPriceCents = pickFromSafeMap(flat, [
      "price_cents",
      "priceCents",
      "valor_cents",
      "valorCents",
    ]);
    if (
      typeof rawPriceCents === "number" &&
      Number.isInteger(rawPriceCents) &&
      rawPriceCents >= 0
    ) {
      priceCentsFromSource = rawPriceCents;
    } else {
      const rawPrice = pickFromSafeMap(flat, [
        "valor",
        "preco",
        "price",
        "ser_valor",
      ]);
      if (rawPrice !== undefined && rawPrice !== "") {
        const parsedMoney = normalizeLegacyMoneyCents(asNonEmptyString(rawPrice));
        if (parsedMoney.kind === "valid") {
          priceCentsFromSource = parsedMoney.cents;
        }
      }
    }

    const legacyStatusRaw =
      asNonEmptyString(
        pickFromSafeMap(flat, [
          "status",
          "situacao",
          "estado",
          "age_status",
          "status_legado",
          "legacy_status",
          "status_nome",
          "statusLabel",
        ]),
      ) || null;

    const confirmedFlagFromSource =
      asOptionalBoolean(
        pickFromSafeMap(flat, [
          "confirmado",
          "confirmed",
          "is_confirmed",
          "isConfirmed",
          "age_confirmado",
        ]),
      ) === true;

    const mappedStatus = mapLegacyAppointmentStatus(
      legacyStatusRaw ?? "",
      confirmedFlagFromSource,
    );

    const onlineFlag = asOptionalBoolean(
      pickFromSafeMap(flat, ["agendamento_online", "agendamentoOnline", "online"]),
    );
    const bookingSource = mapLegacyBookingSource(
      asNonEmptyString(
        pickFromSafeMap(flat, [
          "origem",
          "booking_source",
          "bookingSource",
          "Age_Origem",
          "canal",
        ]),
      ),
      onlineFlag,
    );

    // Preserva observações operacionais sem jamais copiar título com nome de cliente para notes
    const notesRaw = asNonEmptyString(
      pickFromSafeMap(flat, [
        "observacao",
        "observacoes",
        "obs",
        "notes",
        "nota",
        "notas",
        "age_observacao",
        "age_obs",
      ]),
    );
    const notes = notesRaw ? notesRaw.slice(0, 2000) : null;

    const legacyCommandCode = normalizeOfficialLegacyId(
      asNonEmptyString(
        pickFromSafeMap(flat, [
          "legacy_command_code",
          "legacyCommandCode",
          "comanda_id",
          "comandaId",
          "comanda_codigo",
          "comandaCodigo",
          "com_codigo",
          "comcodigo",
          "numero_comanda",
          "command_id",
        ]) ??
          pickNestedObjectField(
            record,
            ["comanda", "command"],
            ["legacy_id", "legacyId", "com_codigo", "codigo", "id"],
          ),
      ),
    );

    const legacyCommandItemId = normalizeOfficialLegacyId(
      asNonEmptyString(
        pickFromSafeMap(flat, [
          "legacy_command_item_id",
          "legacyCommandItemId",
          "comanda_item_id",
          "item_comanda_id",
          "cod_item",
          "CIt_Codigo",
          "coditem",
          "item_id",
        ]) ??
          pickNestedObjectField(
            record,
            ["comanda_item", "command_item", "item"],
            ["cod_item", "codigo", "id"],
          ),
      ),
    );

    const rawPackageId = asNonEmptyString(
      pickFromSafeMap(flat, [
        "legacy_package_ref",
        "legacyPackageRef",
        "pacote_ref",
        "pacote_id",
        "pacoteId",
        "venda_pacote_id",
        "pacote_codigo",
        "pacote_nome",
      ]) ??
        pickNestedObjectField(
          record,
          ["pacote", "package"],
          ["legacy_id", "codigo", "id", "nome"],
        ),
    );
    const rawPackageFlag = asOptionalBoolean(
      pickFromSafeMap(flat, [
        "existe_pacote",
        "existepacote",
        "eh_pacote",
        "is_package",
        "isPackage",
        "isPacote",
        "usa_pacote",
        "usaPacote",
        "pacote",
      ]),
    );
    const hasLegacyPackage = Boolean(rawPackageId) || rawPackageFlag === true;
    const legacyPackageRef = rawPackageId
      ? rawPackageId.slice(0, 120)
      : rawPackageFlag === true
        ? "pacote_legado"
        : null;

    const exceptionFlags: LegacyAppointmentExceptionFlag[] = [];
    if (range.wallClockOffsetAdjusted) {
      exceptionFlags.push("wall_clock_offset_adjusted");
    }
    if (range.durationClamped) {
      exceptionFlags.push("duration_clamped");
    }
    if (legacyCommandCode) {
      exceptionFlags.push("legacy_command_referenced");
    }
    if (hasLegacyPackage) {
      exceptionFlags.push("legacy_package_referenced");
    }

    appointmentsOut.push({
      legacyAppointmentId: legacyId,
      rowNumber: i + 1,
      legacyCustomerId,
      legacyProfessionalId,
      legacyServiceId,
      serviceNameFromSource,
      priceCentsFromSource,
      dateIso: range.dateIso,
      weekday: range.weekday,
      startMinute: range.startMinute,
      endMinute: range.endMinute,
      durationMinutes: range.clampedDurationMinutes,
      rawDurationMinutes: range.rawDurationMinutes,
      startsAtUtc: range.startsAtUtc.toISOString(),
      endsAtUtc: range.endsAtUtc.toISOString(),
      timezone,
      sourceOffsetRaw: range.sourceOffsetRaw,
      wallClockOffsetAdjusted: range.wallClockOffsetAdjusted,
      status: mappedStatus.status,
      legacyStatusRaw,
      confirmedFlagFromSource,
      confirmedPromoted: mappedStatus.promotedByConfirmedFlag,
      bookingSource,
      notes,
      legacyCommandCode,
      legacyCommandItemId,
      legacyPackageRef,
      hasLegacyPackage,
      isSqueezeIn: asOptionalBoolean(pickFromSafeMap(flat, ["Encaixe", "isSqueezeIn", "Age_Encaixe"])) === true,
      exceptionFlags,
      overlappingPeerLegacyIds: [],
      provenServiceLink: null,
      rowFingerprint: computeCanonicalFingerprint({
        dataset: "agenda_appointments_05c",
        legacyAppointmentId: legacyId,
        legacyCustomerId,
        legacyProfessionalId,
        legacyServiceId,
        startsAtUtc: range.startsAtUtc.toISOString(),
        endsAtUtc: range.endsAtUtc.toISOString(),
        status: mappedStatus.status,
        legacyCommandCode,
        legacyCommandItemId,
        legacyPackageRef,
      }),
      legacyMetadata: {
        legacyAppointmentId: legacyId,
        legacyCustomerId,
        legacyProfessionalId,
        legacyServiceId,
        dateIso: range.dateIso,
        startMinute: range.startMinute,
        endMinute: range.endMinute,
        rawDurationMinutes: range.rawDurationMinutes,
        sourceOffsetRaw: range.sourceOffsetRaw,
        wallClockOffsetAdjusted: range.wallClockOffsetAdjusted,
        legacyStatusRaw,
        confirmedFlagFromSource,
        legacyCommandCode,
        legacyCommandItemId,
        legacyPackageRef,
        hasLegacyPackage,
      },
    });
  }

  return {
    appointments: appointmentsOut,
    blocks: blocksOut,
    duplicateLegacyIdsSkipped,
    invalidRecordsCount,
    warnings,
  };
}

// ============================================================================
// 5) PARSER DE REFERÊNCIA PREFLIGHT (agenda_2026-12-31_preflight_05c.json)
// ============================================================================

function pickOptionalInt(
  maps: readonly ReadonlyMap<string, unknown>[],
  aliases: readonly string[],
): number | null {
  for (const m of maps) {
    const val = pickFromSafeMap(m, aliases);
    if (val === undefined) continue;
    if (typeof val === "number" && Number.isInteger(val) && val >= 0) {
      return val;
    }
    if (typeof val === "string" && /^\d+$/.test(val.trim())) {
      return Number(val.trim());
    }
    if (Array.isArray(val)) {
      return val.length;
    }
  }
  return null;
}

export function parsePreflightReference05CPayload(
  parsed: unknown,
): PreflightReferenceMetrics05C {
  if (!isPlainObject(parsed)) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Estrutura JSON inválida para agenda_2026-12-31_preflight_05c.json.",
    );
  }
  const top = buildSafeFieldMap(parsed);
  const candidateMaps: Map<string, unknown>[] = [top];
  for (const key of [
    "summary",
    "totals",
    "resumo",
    "contagens",
    "counts",
    "agenda",
    "preflight",
    "metricas",
    "metrics",
    "reconciliacao",
    "anomalias",
    "exceptions",
  ]) {
    const sub = top.get(key);
    if (isPlainObject(sub)) {
      candidateMaps.push(buildSafeFieldMap(sub));
      for (const child of ["status", "flags"]) {
        if (isPlainObject(sub[child])) candidateMaps.push(buildSafeFieldMap(sub[child]));
      }
    }
  }

  return {
    rowsCount: pickOptionalInt(candidateMaps, ["rowsCount", "rows"]),
    totalUniqueRecords: pickOptionalInt(candidateMaps, [
      "total_unique_records",
      "totalUniqueRecords",
      "total_registros",
      "total_ids",
      "unique_ids",
      "uniqueIds",
      "ids_unicos",
      "total",
    ]),
    appointmentsCount: pickOptionalInt(candidateMaps, [
      "appointments_count",
      "appointmentsCount",
      "agendamentos",
      "agendados",
      "appointments",
      "total_agendamentos",
      "Agendado",
    ]),
    blocksCount: pickOptionalInt(candidateMaps, [
      "blocks_count",
      "blocksCount",
      "bloqueios",
      "blocks",
      "total_bloqueios",
      "Bloqueado",
    ]),
    distinctCustomerIdsCount: pickOptionalInt(candidateMaps, [
      "distinct_customers",
      "distinctCustomerIdsCount",
      "clientes",
      "clientes_unicos",
      "customers",
    ]),
    distinctProfessionalIdsCount: pickOptionalInt(candidateMaps, [
      "distinct_professionals",
      "distinctProfessionalIdsCount",
      "recursos",
      "resources",
      "profissionais",
      "profissionais_unicos",
    ]),
    distinctServiceIdsCount: pickOptionalInt(candidateMaps, [
      "distinct_services",
      "distinctServiceIdsCount",
      "servicos",
      "servicos_unicos",
      "services",
    ]),
    associatedCommandsCount: pickOptionalInt(candidateMaps, [
      "associated_commands",
      "associatedCommandsCount",
      "comandas_associadas",
      "comandas",
      "commands",
    ]),
    appointmentsOutsideWeeklyScheduleCount: pickOptionalInt(candidateMaps, [
      "outside_weekly_schedule",
      "appointmentsOutsideWeeklyScheduleCount",
      "fora_da_jornada",
      "fora_jornada",
      "outside_schedule",
      "agendamentos_fora_jornada",
      "outside_weekly_intervals",
    ]),
    overlappingPairsCount: pickOptionalInt(candidateMaps, [
      "overlapping_pairs",
      "overlappingPairsCount",
      "pares_sobrepostos",
      "overlaps_pairs",
      "overlapPairs",
    ]),
    overlappingRecordsCount: pickOptionalInt(candidateMaps, [
      "overlapping_records",
      "overlappingRecordsCount",
      "registros_sobrepostos",
      "overlaps_records",
      "overlap",
    ]),
    unprovenServiceLinkCount: pickOptionalInt(candidateMaps, [
      "unproven_service_links",
      "unprovenServiceLinkCount",
      "vinculos_nao_comprovados",
      "excecoes_vinculo_servico",
    ]),
  };
}

// ============================================================================
// 6) PARSER OPCIONAL DE COMISSÕES BASE DE SERVIÇOS (OFFLINE)
// ============================================================================

export function parseBaseServiceCommissions05CPayload(
  parsed: unknown,
): BaseServiceCommissionSource05C[] {
  const rawList = extractArrayByKeys(parsed, [
    "servicos",
    "services",
    "items",
    "records",
    "rows",
    "data",
    "registros",
  ]);
  if (!rawList) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Estrutura JSON não reconhecida para comissões base de serviços.",
    );
  }
  const out: BaseServiceCommissionSource05C[] = [];
  const seen = new Set<string>();

  for (const item of rawList) {
    if (!isPlainObject(item)) throw new DomainError("VALIDATION_ERROR", "Registro de comissão base inválido.");
    const m = buildSafeFieldMap(item);
    const svcId = normalizeOfficialLegacyId(
      asNonEmptyString(
        pickFromSafeMap(m, [
          "legacy_service_id",
          "legacyServiceId",
          "ser_codigo",
          "Ser_Codigo",
          "servico_id",
          "service_id",
          "codigo",
          "id",
        ]),
      ),
    );
    if (!svcId || seen.has(svcId)) throw new DomainError("VALIDATION_ERROR", "ID de comissão base ausente ou duplicado.");
    seen.add(svcId);

    const bpsVal = pickFromSafeMap(m, [
      "legacy_commission_bps",
      "legacyCommissionBps",
      "commission_bps",
      "commissionBps",
      "comissao_bps",
    ]);
    const pctVal = pickFromSafeMap(m, [
      "comissao",
      "commission",
      "percentual_comissao",
      "commission_percent",
      "commissionRaw",
    ]);
    const parsedComm =
      bpsVal !== undefined
        ? parseCommissionOverrideRaw(bpsVal, true)
        : parseCommissionOverrideRaw(pctVal, false);

    if ((bpsVal !== undefined || pctVal !== undefined) && parsedComm.wasBlank) {
      const raw = normalizeSearchText(asNonEmptyString(bpsVal ?? pctVal));
      if (raw && !["-", "—", "padrao", "herdar", "default", "n/a", "null", "vazio"].includes(raw)) {
        throw new DomainError("VALIDATION_ERROR", "Percentual de comissão base inválido.");
      }
    }
    out.push({
      legacyServiceId: svcId,
      commissionBps: parsedComm.bps,
      commissionWasEmpty: parsedComm.wasBlank,
    });
  }

  return out;
}

// ============================================================================
// ORQUESTRADOR DE ANÁLISE E RECONCILIAÇÃO 05C (ZERO ESCRITA, ZERO PII)
// ============================================================================

export function buildAnalyzed05CPlan(params: {
  batchKind: Extract<LegacyBatchKind, "operational_05c" | "delta_05c">;
  timezone: string;
  proposalEffectiveFrom: string;
  sourceFiles: LegacySourceFileMetadata[];
  paymentTypesResult?: ReturnType<typeof parsePaymentTypes05CPayload> | null;
  schedulesResult?: ReturnType<typeof parseProfessionalSchedules05CPayload> | null;
  habilitacoesResult?: ReturnType<typeof parseProfessionalServices05CPayload> | null;
  agendaResult?: ReturnType<typeof parseAgendaOperational05CPayload> | null;
  preflightReference?: PreflightReferenceMetrics05C | null;
  baseServiceCommissions?: readonly BaseServiceCommissionSource05C[] | null;
  knownCustomerLegacyIds?: ReadonlySet<string> | null;
  knownProfessionalLegacyIds?: ReadonlySet<string> | null;
  knownServiceLegacyIds?: ReadonlySet<string> | null;
  existingWeeklyIntervalsByProfWeekday?: ReadonlyMap<
    string,
    MinuteInterval[]
  > | null;
  existingServiceLinksByPair?: ReadonlySet<string> | null;
}): Analyzed05CPlan {
  const warnings: string[] = [];
  const blockingErrors: string[] = [];

  const paymentTypes = params.paymentTypesResult?.paymentTypes ?? [];
  const scheduleGroups = params.schedulesResult?.groups ?? [];
  const scheduleIntervals = params.schedulesResult?.intervals ?? [];
  const professionalServiceLinks = params.habilitacoesResult?.links ?? [];
  const appointments = (params.agendaResult?.appointments ?? []).map((a) => ({
    ...a,
    exceptionFlags: [...a.exceptionFlags],
    overlappingPeerLegacyIds: [...a.overlappingPeerLegacyIds],
  }));
  const blocks = params.agendaResult?.blocks ?? [];

  if (params.paymentTypesResult) warnings.push(...params.paymentTypesResult.warnings);
  if (params.schedulesResult) warnings.push(...params.schedulesResult.warnings);
  if (params.habilitacoesResult) warnings.push(...params.habilitacoesResult.warnings);
  if (params.agendaResult) warnings.push(...params.agendaResult.warnings);

  // 1) Deriva horários comerciais potenciais da unidade (união por dia da semana)
  const intervalsByWeekdayNum = new Map<number, MinuteInterval[]>();
  const intervalsByWeekdayCount: Record<string, number> = {};
  for (const seg of scheduleIntervals) {
    const list = intervalsByWeekdayNum.get(seg.weekday) ?? [];
    list.push({ startMinute: seg.startMinute, endMinute: seg.endMinute });
    intervalsByWeekdayNum.set(seg.weekday, list);
    intervalsByWeekdayCount[String(seg.weekday)] =
      (intervalsByWeekdayCount[String(seg.weekday)] ?? 0) + 1;
  }

  const derivedLocationOperatingHours: NormalizedLocationOperatingHour05C[] = [];
  for (const weekday of [...intervalsByWeekdayNum.keys()].sort((a, b) => a - b)) {
    const merged = unionIntervals(intervalsByWeekdayNum.get(weekday) ?? []);
    for (const seg of merged) {
      const legacyKey = `lochour:d${weekday}:${seg.startMinute}-${seg.endMinute}`;
      derivedLocationOperatingHours.push({
        legacyKey,
        weekday,
        startMinute: seg.startMinute,
        endMinute: seg.endMinute,
        rowFingerprint: computeCanonicalFingerprint({
          dataset: "location_operating_hours_05c",
          legacyKey,
        }),
      });
    }
  }

  // 2) Constrói lookup combinado de jornadas (input 05C + eventuais jornadas já no DB)
  const weeklyIntervalsByProfWeekday = new Map<string, MinuteInterval[]>();
  if (params.existingWeeklyIntervalsByProfWeekday) {
    for (const [key, segs] of params.existingWeeklyIntervalsByProfWeekday.entries()) {
      weeklyIntervalsByProfWeekday.set(key, [...segs]);
    }
  }
  for (const seg of scheduleIntervals) {
    const key = `${seg.legacyProfessionalId}:${seg.weekday}`;
    const list = weeklyIntervalsByProfWeekday.get(key) ?? [];
    list.push({ startMinute: seg.startMinute, endMinute: seg.endMinute });
    weeklyIntervalsByProfWeekday.set(key, unionIntervals(list));
  }

  // 3) Constrói lookup combinado de vínculos profissional x serviço comprovados
  const provenPairs = new Set<string>(params.existingServiceLinksByPair ?? []);
  for (const link of professionalServiceLinks) {
    if (link.status === "active") {
      provenPairs.add(`${link.legacyProfessionalId}:${link.legacyServiceId}`);
    }
  }
  const hasServiceLinkContext =
    Boolean(params.habilitacoesResult) ||
    Boolean(params.existingServiceLinksByPair && params.existingServiceLinksByPair.size > 0);
  const hasScheduleContext =
    Boolean(params.schedulesResult) ||
    Boolean(
      params.existingWeeklyIntervalsByProfWeekday &&
        params.existingWeeklyIntervalsByProfWeekday.size > 0,
    );

  // 4) Analisa exceções e sobreposições na agenda (auditável, sem afrouxar novas reservas!)
  const blocksByProfDate = new Map<string, NormalizedAgendaBlock05C[]>();
  for (const blk of blocks) {
    const key = `${blk.legacyProfessionalId}:${blk.exceptionDate}`;
    const list = blocksByProfDate.get(key) ?? [];
    list.push(blk);
    blocksByProfDate.set(key, list);
  }

  const occupyingByProfDate = new Map<string, NormalizedAgendaAppointment05C[]>();
  for (const appt of appointments) {
    // 4a) Checa jornada semanal
    if (hasScheduleContext) {
      const profDayIntervals =
        weeklyIntervalsByProfWeekday.get(
          `${appt.legacyProfessionalId}:${appt.weekday}`,
        ) ?? [];
      if (profDayIntervals.length === 0) {
        if (!appt.exceptionFlags.includes("professional_without_schedule")) {
          appt.exceptionFlags.push("professional_without_schedule");
        }
        if (!appt.exceptionFlags.includes("outside_weekly_schedule")) {
          appt.exceptionFlags.push("outside_weekly_schedule");
        }
      } else if (
        !isRangeCoveredByIntervals(
          profDayIntervals,
          appt.startMinute,
          appt.endMinute,
        )
      ) {
        if (!appt.exceptionFlags.includes("outside_weekly_schedule")) {
          appt.exceptionFlags.push("outside_weekly_schedule");
        }
      }
    }

    // 4b) Checa sobreposição com bloqueios reais do mesmo profissional/data
    const profBlocks =
      blocksByProfDate.get(`${appt.legacyProfessionalId}:${appt.dateIso}`) ?? [];
    const hitsBlock = profBlocks.some((blk) => {
      if (blk.kind === "day_off") return true;
      if (blk.startMinute === null || blk.endMinute === null) return false;
      return appt.startMinute < blk.endMinute && blk.startMinute < appt.endMinute;
    });
    if (hitsBlock && !appt.exceptionFlags.includes("overlaps_block")) {
      appt.exceptionFlags.push("overlaps_block");
    }

    // 4c) Checa habilitação profissional x serviço
    if (hasServiceLinkContext) {
      appt.provenServiceLink = provenPairs.has(
        `${appt.legacyProfessionalId}:${appt.legacyServiceId}`,
      );
    }

    // Agrupa ocupantes para detecção de pares sobrepostos
    if (
      appt.status === "scheduled" ||
      appt.status === "confirmed" ||
      appt.status === "completed"
    ) {
      const key = `${appt.legacyProfessionalId}:${appt.dateIso}`;
      const list = occupyingByProfDate.get(key) ?? [];
      list.push(appt);
      occupyingByProfDate.set(key, list);
    }
  }

  let overlappingPairsCount = 0;
  const overlappingRecordIdSet = new Set<string>();

  for (const list of occupyingByProfDate.values()) {
    list.sort((a, b) => {
      if (a.startMinute !== b.startMinute) return a.startMinute - b.startMinute;
      return a.legacyAppointmentId.localeCompare(b.legacyAppointmentId);
    });
    for (let i = 0; i < list.length; i += 1) {
      const a = list[i]!;
      for (let j = i + 1; j < list.length; j += 1) {
        const b = list[j]!;
        if (a.startMinute < b.endMinute && b.startMinute < a.endMinute) {
          overlappingPairsCount += 1;
          overlappingRecordIdSet.add(a.legacyAppointmentId);
          overlappingRecordIdSet.add(b.legacyAppointmentId);
          if (!a.overlappingPeerLegacyIds.includes(b.legacyAppointmentId)) {
            a.overlappingPeerLegacyIds.push(b.legacyAppointmentId);
          }
          if (!b.overlappingPeerLegacyIds.includes(a.legacyAppointmentId)) {
            b.overlappingPeerLegacyIds.push(a.legacyAppointmentId);
          }
          if (!a.exceptionFlags.includes("overlapping_appointment")) {
            a.exceptionFlags.push("overlapping_appointment");
          }
          if (!b.exceptionFlags.includes("overlapping_appointment")) {
            b.exceptionFlags.push("overlapping_appointment");
          }
        }
      }
    }
  }

  // Marca `isSqueezeIn = true` apenas nos agendamentos com exceção de agenda real
  // (para renderização lado a lado e sinalização visual fiel na Agenda)
  for (const appt of appointments) {
    if (
      appt.exceptionFlags.includes("outside_weekly_schedule") ||
      appt.exceptionFlags.includes("overlapping_appointment") ||
      appt.exceptionFlags.includes("overlaps_block")
    ) {
      appt.isSqueezeIn = true;
    }
    appt.legacyMetadata = {
      ...appt.legacyMetadata,
      exceptionFlags: appt.exceptionFlags,
      overlappingPeerLegacyIds: appt.overlappingPeerLegacyIds,
      provenServiceLink: appt.provenServiceLink,
    };
  }

  // 5) Monta propostas de comissão (SEMPRE inativas; 100% e em branco retidos em staging!)
  const commissionProposals: NormalizedCommissionProposal05C[] = [];
  let baseProposalsInactiveCount = 0;
  let base100PercentHeldForReviewCount = 0;
  let baseBlankUnconfiguredCount = 0;
  let baseZeroExplicitCount = 0;
  let overrideProposalsInactiveCount = 0;
  let override100PercentHeldForReviewCount = 0;

  const baseSources = params.baseServiceCommissions ?? [];
  for (const src of baseSources) {
    const legacyRuleKey = `svc-base:${src.legacyServiceId}`;
    if (src.commissionWasEmpty || src.commissionBps === null) {
      baseBlankUnconfiguredCount += 1;
      commissionProposals.push({
        legacyRuleKey,
        scopeType: "service_default",
        legacyServiceId: src.legacyServiceId,
        legacyProfessionalId: null,
        rateBps: null,
        disposition: "staged_blank_unconfigured",
        reasonCodes: [
          REASON_CODES.COMMISSION_EMPTY_UNCONFIGURED,
          REASON_CODES.COMMISSION_RULE_DEFERRED_PENDING_POLICY,
        ],
        effectiveFrom: params.proposalEffectiveFrom,
        notes:
          "Comissão base em branco no AppBeleza (não é zero) — aguardando definição de regra e vigência.",
        rowFingerprint: computeCanonicalFingerprint({
          dataset: "commission_proposals_05c",
          legacyRuleKey,
          disposition: "staged_blank_unconfigured",
        }),
        legacyMetadata: {
          legacyServiceId: src.legacyServiceId,
          commissionWasEmpty: true,
        },
      });
    } else if (src.commissionBps === 10000) {
      base100PercentHeldForReviewCount += 1;
      commissionProposals.push({
        legacyRuleKey,
        scopeType: "service_default",
        legacyServiceId: src.legacyServiceId,
        legacyProfessionalId: null,
        rateBps: 10000,
        disposition: "staged_100_percent_review",
        reasonCodes: [
          REASON_CODES.COMMISSION_100_REQUIRES_REVIEW,
          REASON_CODES.COMMISSION_RULE_DEFERRED_PENDING_POLICY,
        ],
        effectiveFrom: params.proposalEffectiveFrom,
        notes:
          "Comissão base de 100% no AppBeleza — retida em staging até confirmação expressa da gestão.",
        rowFingerprint: computeCanonicalFingerprint({
          dataset: "commission_proposals_05c",
          legacyRuleKey,
          rateBps: 10000,
          disposition: "staged_100_percent_review",
        }),
        legacyMetadata: {
          legacyServiceId: src.legacyServiceId,
          rateBps: 10000,
          requiresReview: true,
        },
      });
    } else {
      baseProposalsInactiveCount += 1;
      if (src.commissionBps === 0) {
        baseZeroExplicitCount += 1;
      }
      commissionProposals.push({
        legacyRuleKey,
        scopeType: "service_default",
        legacyServiceId: src.legacyServiceId,
        legacyProfessionalId: null,
        rateBps: src.commissionBps,
        disposition: "proposal_inactive_rule",
        reasonCodes: [REASON_CODES.COMMISSION_RULE_DEFERRED_PENDING_POLICY],
        effectiveFrom: params.proposalEffectiveFrom,
        notes:
          "Proposta base importada 05C (AppBeleza) — inativa até confirmação de regra, base de cálculo e vigência.",
        rowFingerprint: computeCanonicalFingerprint({
          dataset: "commission_proposals_05c",
          legacyRuleKey,
          rateBps: src.commissionBps,
          effectiveFrom: params.proposalEffectiveFrom,
        }),
        legacyMetadata: {
          legacyServiceId: src.legacyServiceId,
          rateBps: src.commissionBps,
          proposalOnly: true,
        },
      });
    }
  }

  for (const link of professionalServiceLinks) {
    if (link.commissionOverrideWasBlank || link.commissionOverrideBps === null) {
      continue;
    }
    const legacyRuleKey = `profsvc-override:${link.legacyProfessionalId}:${link.legacyServiceId}`;
    if (link.commissionOverrideIs100Percent) {
      override100PercentHeldForReviewCount += 1;
      commissionProposals.push({
        legacyRuleKey,
        scopeType: "professional_service",
        legacyServiceId: link.legacyServiceId,
        legacyProfessionalId: link.legacyProfessionalId,
        rateBps: 10000,
        disposition: "staged_100_percent_review",
        reasonCodes: [
          REASON_CODES.COMMISSION_100_REQUIRES_REVIEW,
          REASON_CODES.COMMISSION_RULE_DEFERRED_PENDING_POLICY,
        ],
        effectiveFrom: params.proposalEffectiveFrom,
        notes:
          "Override 100% profissional×serviço no AppBeleza — retido em staging até confirmação.",
        rowFingerprint: computeCanonicalFingerprint({
          dataset: "commission_proposals_05c",
          legacyRuleKey,
          rateBps: 10000,
        }),
        legacyMetadata: {
          legacyProfessionalId: link.legacyProfessionalId,
          legacyServiceId: link.legacyServiceId,
          rateBps: 10000,
          requiresReview: true,
        },
      });
    } else {
      overrideProposalsInactiveCount += 1;
      commissionProposals.push({
        legacyRuleKey,
        scopeType: "professional_service",
        legacyServiceId: link.legacyServiceId,
        legacyProfessionalId: link.legacyProfessionalId,
        rateBps: link.commissionOverrideBps,
        disposition: "proposal_inactive_rule",
        reasonCodes: [REASON_CODES.COMMISSION_RULE_DEFERRED_PENDING_POLICY],
        effectiveFrom: params.proposalEffectiveFrom,
        notes:
          "Proposta override 05C (AppBeleza) — inativa até confirmação de regra, base de cálculo e vigência.",
        rowFingerprint: computeCanonicalFingerprint({
          dataset: "commission_proposals_05c",
          legacyRuleKey,
          rateBps: link.commissionOverrideBps,
          effectiveFrom: params.proposalEffectiveFrom,
        }),
        legacyMetadata: {
          legacyProfessionalId: link.legacyProfessionalId,
          legacyServiceId: link.legacyServiceId,
          rateBps: link.commissionOverrideBps,
          proposalOnly: true,
        },
      });
    }
  }

  // 6) Checagem de pré-requisitos quando IDs do banco (05A/05B) foram informados
  const missingSchedProfIds = new Set<string>();
  const missingHabProfIds = new Set<string>();
  const missingHabSvcIds = new Set<string>();
  const missingAgendaCustIds = new Set<string>();
  const missingAgendaProfIds = new Set<string>();
  const missingAgendaSvcIds = new Set<string>();

  if (params.knownProfessionalLegacyIds) {
    for (const g of scheduleGroups) {
      if (!params.knownProfessionalLegacyIds.has(g.legacyProfessionalId)) {
        missingSchedProfIds.add(g.legacyProfessionalId);
      }
    }
    for (const l of professionalServiceLinks) {
      if (!params.knownProfessionalLegacyIds.has(l.legacyProfessionalId)) {
        missingHabProfIds.add(l.legacyProfessionalId);
      }
    }
    for (const a of appointments) {
      if (!params.knownProfessionalLegacyIds.has(a.legacyProfessionalId)) {
        missingAgendaProfIds.add(a.legacyProfessionalId);
      }
    }
    for (const b of blocks) {
      if (!params.knownProfessionalLegacyIds.has(b.legacyProfessionalId)) {
        missingAgendaProfIds.add(b.legacyProfessionalId);
      }
    }
  }

  if (params.knownServiceLegacyIds) {
    for (const l of professionalServiceLinks) {
      if (!params.knownServiceLegacyIds.has(l.legacyServiceId)) {
        missingHabSvcIds.add(l.legacyServiceId);
      }
    }
    for (const a of appointments) {
      if (!params.knownServiceLegacyIds.has(a.legacyServiceId)) {
        missingAgendaSvcIds.add(a.legacyServiceId);
      }
    }
  }

  if (params.knownCustomerLegacyIds) {
    for (const a of appointments) {
      if (!params.knownCustomerLegacyIds.has(a.legacyCustomerId)) {
        missingAgendaCustIds.add(a.legacyCustomerId);
      }
    }
  }

  if (missingSchedProfIds.size > 0) {
    blockingErrors.push(
      `Jornadas referenciam ${missingSchedProfIds.size} profissional(is) sem mapeamento 05A no banco alvo.`,
    );
  }
  if (missingHabProfIds.size > 0 || missingHabSvcIds.size > 0) {
    blockingErrors.push(
      `Habilitações referenciam ${missingHabProfIds.size} profissional(is) e ${missingHabSvcIds.size} serviço(s) sem mapeamento 05A no banco alvo.`,
    );
  }
  if (
    missingAgendaCustIds.size > 0 ||
    missingAgendaProfIds.size > 0 ||
    missingAgendaSvcIds.size > 0
  ) {
    blockingErrors.push(
      `Agenda referencia IDs ausentes no banco alvo (clientes=${missingAgendaCustIds.size}, profissionais=${missingAgendaProfIds.size}, serviços=${missingAgendaSvcIds.size}).`,
    );
  }

  // 7) Agregados finais (100% ZERO PII)
  const targetDates = Array.from(
    new Set([
      ...appointments.map((a) => a.dateIso),
      ...blocks.map((b) => b.exceptionDate),
    ]),
  ).sort();

  const distinctCustomerIds = new Set(appointments.map((a) => a.legacyCustomerId));
  const distinctAgendaProfIds = new Set([
    ...appointments.map((a) => a.legacyProfessionalId),
    ...blocks.map((b) => b.legacyProfessionalId),
  ]);
  const distinctAgendaServiceIds = new Set(
    appointments.map((a) => a.legacyServiceId),
  );
  const distinctAssociatedCommands = new Set(
    appointments
      .map((a) => a.legacyCommandCode)
      .filter((c): c is string => Boolean(c)),
  );
  const associatedCommandItemsCount = appointments.filter(
    (a) => a.legacyCommandItemId !== null,
  ).length;
  const associatedPackageRecordsCount = appointments.filter(
    (a) => a.hasLegacyPackage,
  ).length;

  const statusBreakdown: Record<AppointmentStatus, number> = {
    scheduled: 0,
    confirmed: 0,
    completed: 0,
    cancelled: 0,
    no_show: 0,
  };
  for (const a of appointments) {
    statusBreakdown[a.status] += 1;
  }

  const appointmentsOutsideWeeklyScheduleCount = appointments.filter((a) =>
    a.exceptionFlags.includes("outside_weekly_schedule"),
  ).length;
  const appointmentsOverlappingBlockCount = appointments.filter((a) =>
    a.exceptionFlags.includes("overlaps_block"),
  ).length;
  const unprovenServiceLinkCount = appointments.filter(
    (a) => a.provenServiceLink === false,
  ).length;
  const wallClockOffsetAdjustedCount =
    appointments.filter((a) => a.wallClockOffsetAdjusted).length +
    blocks.filter((b) => b.wallClockOffsetAdjusted).length;

  const agendaTotalUniqueRecords = appointments.length + blocks.length;

  // 8) Comparação opcional com preflight de referência (agenda_2026-12-31_preflight_05c.json)
  const preflightChecks: PreflightParityCheck05C[] = [];
  if (params.preflightReference) {
    const ref = params.preflightReference;
    const addCheck = (
      metric: string,
      expected: number | null | undefined,
      actual: number,
    ) => {
      if (expected === null || expected === undefined) return;
      preflightChecks.push({
        metric,
        expected,
        actual,
        matched: expected === actual,
      });
    };
    addCheck("rowsCount", ref.rowsCount, agendaTotalUniqueRecords + (params.agendaResult?.duplicateLegacyIdsSkipped ?? 0) + (params.agendaResult?.invalidRecordsCount ?? 0));
    addCheck(
      "totalUniqueRecords",
      ref.totalUniqueRecords,
      agendaTotalUniqueRecords,
    );
    addCheck("appointmentsCount", ref.appointmentsCount, appointments.length);
    addCheck("blocksCount", ref.blocksCount, blocks.length);
    addCheck(
      "distinctCustomerIdsCount",
      ref.distinctCustomerIdsCount,
      distinctCustomerIds.size,
    );
    addCheck(
      "distinctProfessionalIdsCount",
      ref.distinctProfessionalIdsCount,
      distinctAgendaProfIds.size,
    );
    addCheck(
      "distinctServiceIdsCount",
      ref.distinctServiceIdsCount,
      distinctAgendaServiceIds.size,
    );
    addCheck(
      "associatedCommandsCount",
      ref.associatedCommandsCount,
      distinctAssociatedCommands.size,
    );
    addCheck(
      "appointmentsOutsideWeeklyScheduleCount",
      ref.appointmentsOutsideWeeklyScheduleCount,
      appointmentsOutsideWeeklyScheduleCount,
    );
    addCheck(
      "overlappingPairsCount",
      ref.overlappingPairsCount,
      overlappingPairsCount,
    );
    addCheck(
      "overlappingRecordsCount",
      ref.overlappingRecordsCount,
      overlappingRecordIdSet.size,
    );
    addCheck(
      "unprovenServiceLinkCount",
      ref.unprovenServiceLinkCount,
      unprovenServiceLinkCount,
    );

    const mismatched = preflightChecks.filter((c) => !c.matched);
    if (preflightChecks.length === 0) blockingErrors.push("Preflight de referência sem métricas reconhecidas.");
    if (mismatched.length > 0) {
      blockingErrors.push("Preflight de referência divergente.");
      warnings.push(
        `Divergência em ${mismatched.length} métrica(s) comparadas com o preflight de referência (${mismatched.map((m) => m.metric).join(", ")}).`,
      );
    }
  }

  if (params.schedulesResult?.invalidEntriesCount) blockingErrors.push("Jornadas contêm registros inválidos.");
  if (params.habilitacoesResult?.invalidLinksCount) blockingErrors.push("Habilitações contêm registros inválidos.");
  if (params.agendaResult?.invalidRecordsCount) blockingErrors.push("Agenda contém registros inválidos.");
  if (params.agendaResult?.duplicateLegacyIdsSkipped) blockingErrors.push("Agenda contém IDs duplicados.");
  const baseRateCounts: Record<string, number> = {};
  for (const src of baseSources) {
    const key = src.commissionWasEmpty || src.commissionBps === null ? "blank" : String(src.commissionBps);
    baseRateCounts[key] = (baseRateCounts[key] ?? 0) + 1;
  }
  const manifestChecksum = computeCanonicalFingerprint({
    parserVersion: MIGRATION_05C_PARSER_VERSION,
    batchKind: params.batchKind,
    timezone: params.timezone,
    proposalEffectiveFrom: params.proposalEffectiveFrom,
    sourceFiles: params.sourceFiles.map((f) => ({
      dataset: f.dataset,
      sha256: f.sha256,
      rowCount: f.rowCount,
    })),
    baseCommissionProposalKeys: commissionProposals
      .filter((p) => p.scopeType === "service_default")
      .map((p) => `${p.legacyRuleKey}:${p.rateBps ?? "blank"}`)
      .sort(),
  });

  const summary: Preview05CAggregatedSummary = {
    parserVersion: MIGRATION_05C_PARSER_VERSION,
    batchKind: params.batchKind,
    manifestChecksum,
    timezone: params.timezone,
    proposalEffectiveFrom: params.proposalEffectiveFrom,
    sourceFilesCount: params.sourceFiles.length,
    sourceFiles: params.sourceFiles,
    paymentTypes: {
      provided: Boolean(params.paymentTypesResult),
      totalInFile: params.paymentTypesResult?.totalInFile ?? 0,
      officialCount: paymentTypes.length,
      matchedCanonicalKeys: paymentTypes.map((p) => p.canonicalKey),
      withUnconfirmedFeesOrTermsCount: paymentTypes.filter(
        (p) => !p.feesAndTermsConfirmed,
      ).length,
      excludedHistoricalOtherCount:
        params.paymentTypesResult?.excludedHistoricalOtherCount ?? 0,
    },
    schedules: {
      provided: Boolean(params.schedulesResult),
      totalProfessionalsInFile: scheduleGroups.length,
      professionalsWithSchedulesCount: scheduleGroups.filter((g) => g.hasSchedule)
        .length,
      professionalsEmptyCount: scheduleGroups.filter((g) => !g.hasSchedule).length,
      totalScheduleEntries: params.schedulesResult?.totalScheduleEntries ?? 0,
      totalNormalizedIntervals: scheduleIntervals.length,
      intervalsByWeekday: intervalsByWeekdayCount,
      derivedLocationOperatingHoursCount: derivedLocationOperatingHours.length,
      invalidEntriesCount: params.schedulesResult?.invalidEntriesCount ?? 0,
      missingProfessionalIdsCount: missingSchedProfIds.size,
    },
    habilitacoes: {
      provided: Boolean(params.habilitacoesResult),
      totalProfessionalsInFile:
        params.habilitacoesResult?.distinctProfessionalsInFileCount ?? 0,
      totalLinks: professionalServiceLinks.length,
      distinctProfessionalsCount: new Set(
        professionalServiceLinks.map((l) => l.legacyProfessionalId),
      ).size,
      distinctServicesCount: new Set(
        professionalServiceLinks.map((l) => l.legacyServiceId),
      ).size,
      explicitCommissionOverridesCount: professionalServiceLinks.filter(
        (l) => !l.commissionOverrideWasBlank && l.commissionOverrideBps !== null,
      ).length,
      blankCommissionOverridesCount: professionalServiceLinks.filter(
        (l) => l.commissionOverrideWasBlank,
      ).length,
      override100PercentReviewCount: professionalServiceLinks.filter(
        (l) => l.commissionOverrideIs100Percent,
      ).length,
      invalidLinksCount: params.habilitacoesResult?.invalidLinksCount ?? 0,
      missingProfessionalIdsCount: missingHabProfIds.size,
      missingServiceIdsCount: missingHabSvcIds.size,
    },
    commissionProposals: {
      baseServicesEvaluated: baseSources.length,
      baseRateCounts,
      baseProposalsInactiveCount,
      base100PercentHeldForReviewCount,
      baseBlankUnconfiguredCount,
      baseZeroExplicitCount,
      overrideProposalsInactiveCount,
      override100PercentHeldForReviewCount,
      activeCommissionRulesCreated: 0,
      pastCommissionsRecalculated: 0,
    },
    agenda: {
      provided: Boolean(params.agendaResult),
      targetDates,
      totalUniqueRecords: agendaTotalUniqueRecords,
      appointmentsCount: appointments.length,
      blocksCount: blocks.length,
      distinctCustomerIdsCount: distinctCustomerIds.size,
      distinctProfessionalIdsCount: distinctAgendaProfIds.size,
      distinctServiceIdsCount: distinctAgendaServiceIds.size,
      associatedCommandsCount: distinctAssociatedCommands.size,
      associatedCommandItemsCount,
      associatedPackageRecordsCount,
      statusBreakdown,
      confirmedPromotedCount: appointments.filter((a) => a.confirmedPromoted)
        .length,
      wallClockOffsetAdjustedCount,
      appointmentsWithNotesCount: appointments.filter((a) => Boolean(a.notes))
        .length,
      appointmentsOutsideWeeklyScheduleCount,
      overlappingPairsCount,
      overlappingRecordsCount: overlappingRecordIdSet.size,
      appointmentsOverlappingBlockCount,
      squeezeInMarkedCount: appointments.filter((a) => a.isSqueezeIn).length,
      unprovenServiceLinkCount,
      duplicateLegacyIdsSkipped:
        params.agendaResult?.duplicateLegacyIdsSkipped ?? 0,
      invalidRecordsCount: params.agendaResult?.invalidRecordsCount ?? 0,
      missingCustomerIdsCount: missingAgendaCustIds.size,
      missingProfessionalIdsCount: missingAgendaProfIds.size,
      missingServiceIdsCount: missingAgendaSvcIds.size,
    },
    preflightReferenceComparison: {
      provided: Boolean(params.preflightReference),
      matchesAllExpected:
        preflightChecks.length > 0 && preflightChecks.every((c) => c.matched),
      checks: preflightChecks,
    },
    safetyInvariants: {
      activatesProfessionalBookings: false,
      activatesInternalServices: false,
      createsAuthUsersOrInvitations: false,
      createsCommandsOrBilling: false,
      createsPaymentsOrLedger: false,
      createsStockMovements: false,
      createsFiscalDocumentsOrJobs: false,
      sendsCustomerNotifications: false,
      recalculatesPastCommissions: false,
      weakensLiveBookingValidation: false,
    },
    warnings: Array.from(new Set(warnings)),
    blockingErrors,
  };

  return {
    batchKind: params.batchKind,
    parserVersion: MIGRATION_05C_PARSER_VERSION,
    manifestChecksum,
    timezone: params.timezone,
    proposalEffectiveFrom: params.proposalEffectiveFrom,
    sourceFiles: params.sourceFiles,
    paymentTypes,
    scheduleGroups,
    scheduleIntervals,
    derivedLocationOperatingHours,
    professionalServiceLinks,
    commissionProposals,
    appointments,
    blocks,
    summary,
  };
}

export async function analyzeCutover05CFromDisk(
  input: InputPaths05C,
): Promise<Analyzed05CPlan> {
  const timezone = input.timezone?.trim() || DEFAULT_05C_TIMEZONE;
  const proposalEffectiveFrom =
    input.proposalEffectiveFrom?.trim() || DEFAULT_PROPOSAL_EFFECTIVE_FROM;
  const batchKind = input.batchKind ?? "operational_05c";

  if (!/^\d{4}-\d{2}-\d{2}$/.test(proposalEffectiveFrom)) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Data de vigência da proposta inválida. Informe YYYY-MM-DD.",
    );
  }

  const hasAnyFile = Boolean(
    input.paymentTypesJsonPath ||
      input.schedulesJsonPath ||
      input.habilitacoesJsonPath ||
      input.agendaJsonPath ||
      input.servicesCommissionsJsonPath,
  );
  if (!hasAnyFile) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Informe ao menos um arquivo de entrada 05C (--payment-types, --schedules, --habilitacoes, --agenda ou --services-commissions).",
    );
  }

  const sourceFiles: LegacySourceFileMetadata[] = [];
  let paymentTypesResult: ReturnType<typeof parsePaymentTypes05CPayload> | null =
    null;
  let schedulesResult: ReturnType<
    typeof parseProfessionalSchedules05CPayload
  > | null = null;
  let habilitacoesResult: ReturnType<
    typeof parseProfessionalServices05CPayload
  > | null = null;
  let agendaResult: ReturnType<typeof parseAgendaOperational05CPayload> | null =
    null;
  let preflightReference: PreflightReferenceMetrics05C | null = null;
  let baseServiceCommissions: BaseServiceCommissionSource05C[] | null = input
    .baseServiceCommissionsFromDb
    ? [...input.baseServiceCommissionsFromDb]
    : null;

  if (input.paymentTypesJsonPath) {
    const loaded = await readSafeJsonFile(
      input.paymentTypesJsonPath,
      "payment_types_05c",
    );
    paymentTypesResult = parsePaymentTypes05CPayload(loaded.parsed);
    loaded.meta.rowCount = paymentTypesResult.totalInFile;
    sourceFiles.push(loaded.meta);
  }

  if (input.schedulesJsonPath) {
    const loaded = await readSafeJsonFile(
      input.schedulesJsonPath,
      "professional_schedules_05c",
    );
    schedulesResult = parseProfessionalSchedules05CPayload(loaded.parsed);
    loaded.meta.rowCount = schedulesResult.totalScheduleEntries;
    sourceFiles.push(loaded.meta);
  }

  if (input.habilitacoesJsonPath) {
    const loaded = await readSafeJsonFile(
      input.habilitacoesJsonPath,
      "professional_services_05c",
    );
    habilitacoesResult = parseProfessionalServices05CPayload(loaded.parsed);
    loaded.meta.rowCount = habilitacoesResult.links.length;
    sourceFiles.push(loaded.meta);
  }

  if (input.agendaJsonPath) {
    const loaded = await readSafeJsonFile(
      input.agendaJsonPath,
      "agenda_appointments_05c",
    );
    agendaResult = parseAgendaOperational05CPayload({
      parsed: loaded.parsed,
      timezone,
    });
    loaded.meta.rowCount =
      agendaResult.appointments.length + agendaResult.blocks.length;
    sourceFiles.push(loaded.meta);
  }

  if (input.preflightReferenceJsonPath) {
    const loaded = await readSafeJsonFile(
      input.preflightReferenceJsonPath,
      "agenda_appointments_05c",
    );
    preflightReference = parsePreflightReference05CPayload(loaded.parsed);
    // Preflight de referência é arquivo de conferência, não entra como payload de carga
  }

  if (input.servicesCommissionsJsonPath) {
    const loaded = await readSafeJsonFile(
      input.servicesCommissionsJsonPath,
      "commission_proposals_05c",
    );
    const fromFile = parseBaseServiceCommissions05CPayload(loaded.parsed);
    loaded.meta.rowCount = fromFile.length;
    sourceFiles.push(loaded.meta);
    baseServiceCommissions = fromFile;
  }

  return buildAnalyzed05CPlan({
    batchKind,
    timezone,
    proposalEffectiveFrom,
    sourceFiles,
    paymentTypesResult,
    schedulesResult,
    habilitacoesResult,
    agendaResult,
    preflightReference,
    baseServiceCommissions,
    knownCustomerLegacyIds: input.knownCustomerLegacyIds,
    knownProfessionalLegacyIds: input.knownProfessionalLegacyIds,
    knownServiceLegacyIds: input.knownServiceLegacyIds,
    existingWeeklyIntervalsByProfWeekday:
      input.existingWeeklyIntervalsByProfWeekday,
    existingServiceLinksByPair: input.existingServiceLinksByPair,
  });
}

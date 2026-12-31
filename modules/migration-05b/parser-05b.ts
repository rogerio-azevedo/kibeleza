import crypto from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type {
  CommandFinancialStatus,
  CommandKind,
  CommandStatus,
} from "@/db/schema/commands";
import type {
  LegacyFiscalDocumentKind,
  LegacyFiscalDocumentStatus,
  LegacySourceFileMetadata,
} from "@/db/schema/migration";
import { normalizeSearchText } from "@/lib/br-format";
import { DomainError } from "@/lib/errors";
import {
  computeCanonicalFingerprint,
  normalizeLegacyCommissionBps,
  normalizeLegacyMoneyCents,
  normalizeLegacyTimestamp,
  normalizeOfficialLegacyId,
  parseLegacyCalendarDate,
} from "@/modules/migration-05a/normalizers";
import { parseXlsxBuffer } from "@/modules/migration-05a/xlsx-reader";
import { discoverMonthlyFolders } from "./parser-r2";
import {
  DEFAULT_05B_TIMEZONE,
  MIGRATION_05B_PARSER_VERSION,
  type Analyzed05BPlan,
  type History05BOptions,
  type LegacyPaymentMethodKey,
  type MonthAggregatedReport05B,
  type NormalizedLegacyCommand,
  type NormalizedLegacyCommandItem,
  type NormalizedLegacyCommission,
  type NormalizedLegacyFiscalDoc,
  type NormalizedLegacyPayment,
} from "./types";

const COMANDA_ID_RE = /^\d{6,12}$/;
const EMBEDDED_COMANDA_ID_RE = /\b(\d{8,10})\b/;

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function asString(val: unknown): string {
  if (val === null || val === undefined) return "";
  return String(val).trim();
}

function parseCentsOrZero(raw: string): number {
  const res = normalizeLegacyMoneyCents(raw);
  return res.kind === "valid" ? res.cents : 0;
}

function parseCentsOrNull(raw: string): number | null {
  const res = normalizeLegacyMoneyCents(raw);
  return res.kind === "valid" ? res.cents : null;
}

function mapLegacyCommandStatus(raw: string): CommandStatus {
  const norm = normalizeSearchText(raw);
  if (norm === "fechada" || norm === "finalizada" || norm === "closed") {
    return "closed";
  }
  if (norm === "cancelada" || norm === "cancelled" || norm === "canceled") {
    return "cancelled";
  }
  return "open";
}

export function mapLegacyPaymentMethod(raw: string): {
  key: LegacyPaymentMethodKey;
  cardBrand: string | null;
} {
  const trimmed = raw.trim();
  const norm = normalizeSearchText(trimmed);

  // Extrai eventual bandeira após "/" (ex.: "Cartão de Crédito / Visa")
  let cardBrand: string | null = null;
  if (trimmed.includes("/")) {
    const parts = trimmed.split("/").map((p) => p.trim());
    if (parts[1] && parts[1].length >= 2) {
      cardBrand = parts[1].slice(0, 40);
    }
  }

  if (norm.includes("desconto comiss")) {
    return { key: "professional_discount", cardBrand: null };
  }
  if (norm.includes("dinheiro") || norm.includes("especie") || norm === "cash") {
    return { key: "cash", cardBrand: null };
  }
  if (norm.includes("pix")) {
    return { key: "pix", cardBrand: null };
  }
  if (norm.includes("debito") || norm.includes("debit")) {
    return { key: "debit_card", cardBrand };
  }
  if (norm.includes("credito") || norm.includes("credit")) {
    return { key: "credit_card", cardBrand };
  }
  return { key: "other", cardBrand: null };
}

function mapLegacyFiscalStatus(raw: string): LegacyFiscalDocumentStatus {
  const norm = normalizeSearchText(raw);
  if (norm === "autorizada") return "authorized";
  if (norm === "cancelada") return "cancelled";
  if (norm.includes("cancelamento") && norm.includes("negado")) {
    return "cancellation_denied";
  }
  if (norm.includes("negada")) return "denied";
  return "pending";
}

function mapLegacyFiscalKind(raw: string): LegacyFiscalDocumentKind {
  const norm = normalizeSearchText(raw);
  if (norm.includes("pacote")) return "package_service";
  if (norm.includes("produto")) return "product";
  if (norm.includes("servico")) return "service";
  return "other";
}

function buildNormalizedItem(
  rawItem: Record<string, unknown>,
  parentCommandCode: string,
  timezone: string,
): NormalizedLegacyCommandItem | null {
  const legacyItemId = normalizeOfficialLegacyId(asString(rawItem.CodItem));
  const legacyServiceOrProductId = normalizeOfficialLegacyId(
    asString(rawItem.CodSerPro),
  );
  if (!legacyItemId || !legacyServiceOrProductId) return null;

  const tipoItem = asString(rawItem.TipoItem);
  const itemType: "service" | "product" = tipoItem === "0" ? "product" : "service";
  const rawProfId = normalizeOfficialLegacyId(
    asString(rawItem.Profissional_Codigo),
  );
  // Nos 24 itens de produto sem profissional comissionado, CodigoProfissionalComissao é vazio
  // e Profissional_Codigo pode trazer um código genérico de balcão: manter null quando não há comissão de venda em produto.
  const hasProductCommissionProf = Boolean(
    asString(rawItem.CodigoProfissionalComissao),
  );
  const legacyProfessionalId =
    itemType === "product" && !hasProductCommissionProf ? null : rawProfId;

  const legacyCustomerId = normalizeOfficialLegacyId(
    asString(rawItem.ClienteCodigo),
  );
  const legacyAppointmentId = normalizeOfficialLegacyId(
    asString(rawItem.AgeCodigo),
  );

  const qtyRaw = Number.parseInt(asString(rawItem.Quantidade) || "1", 10);
  const quantity =
    Number.isInteger(qtyRaw) && qtyRaw >= 1 && qtyRaw <= 100 ? qtyRaw : 1;

  const valorItemCents = parseCentsOrZero(asString(rawItem.Valor));
  const valorUnRawCents = parseCentsOrNull(asString(rawItem.ValorUn));
  const valorOrigRawCents = parseCentsOrNull(asString(rawItem.ValorOriginal));
  const legacyDescontoRawCents = parseCentsOrZero(asString(rawItem.Desconto));

  // Regra validada nos 15 meses: `item.Desconto` já vem refletido em `item.Valor` (nunca subtrair 2x).
  // Garantir invariante DB `command_items_totals_chk`:
  //   gross = unitPrice * qty, 0 <= discount <= gross, net = gross - discount === valorItemCents.
  let unitPriceCents =
    valorUnRawCents !== null
      ? valorUnRawCents
      : Math.floor(valorItemCents / quantity);
  let grossAmountCents = unitPriceCents * quantity;
  let discountCents = 0;
  let discountReason: string | null = null;
  const netAmountCents = valorItemCents;

  if (grossAmountCents > netAmountCents) {
    discountCents = grossAmountCents - netAmountCents;
    discountReason = "Desconto de item histórico AppBeleza";
  } else if (grossAmountCents < netAmountCents) {
    // Se Valor > ValorUn * qty, ajusta unitPriceCents para preservar netAmountCents exato sem violar CHECK
    unitPriceCents = Math.floor(netAmountCents / quantity);
    grossAmountCents = unitPriceCents * quantity;
    if (grossAmountCents !== netAmountCents) {
      // Fallback raro para qty > 1 não divisível: força qty=1 mantendo valor exato
      unitPriceCents = netAmountCents;
      grossAmountCents = netAmountCents;
    }
  }

  const desc = asString(rawItem.Item) || `Item legado ${legacyServiceOrProductId}`;
  const profName = asString(rawItem.Profissional) || null;
  const tsRes = normalizeLegacyTimestamp(asString(rawItem.Data), timezone);

  return {
    legacyItemId,
    legacyCommandCode: parentCommandCode,
    itemType,
    legacyServiceOrProductId,
    legacyProfessionalId,
    legacyCustomerId,
    legacyAppointmentId,
    descriptionSnapshot: desc,
    professionalNameSnapshot: profName,
    quantity: grossAmountCents === unitPriceCents * quantity ? quantity : 1,
    catalogUnitPriceCents: valorOrigRawCents,
    unitPriceCents,
    grossAmountCents,
    discountCents,
    discountReason,
    netAmountCents,
    isCourtesy: asString(rawItem.Cortesia) === "1",
    hasPackageFlag: asString(rawItem.ExistePacote) === "1",
    occurredAtUtc: tsRes.kind === "valid" ? tsRes.utcIso : null,
    rowFingerprint: computeCanonicalFingerprint({
      legacyItemId,
      parentCommandCode,
      itemType,
      legacyServiceOrProductId,
      legacyProfessionalId,
      netAmountCents,
    }),
    legacyMetadata: {
      legacyRawValorUnCents: valorUnRawCents,
      legacyRawValorOriginalCents: valorOrigRawCents,
      legacyRawDescontoCents: legacyDescontoRawCents,
      legacyRawValorTotalRepeated: asString(rawItem.ValorTotal) || null,
      legacyRawProfissionalCodigo: rawProfId,
      legacyAppointmentId,
      legacyComissaoRaw: asString(rawItem.Comissao) || null,
      legacyComissaoPadraoRaw: asString(rawItem.ComissaoPadrao) || null,
      legacyComissaoPrincipalRaw: asString(rawItem.ComissaoPrincipal) || null,
      legacyCodigoProfissionalComissao:
        asString(rawItem.CodigoProfissionalComissao) || null,
      legacyTipoUnidade: asString(rawItem.TipoUnidade) || null,
      legacyProGorjeta: asString(rawItem.ProGorjeta) || null,
      legacyVenda: asString(rawItem.Venda) || null,
      isCourtesy: asString(rawItem.Cortesia) === "1",
      hasPackageFlag: asString(rawItem.ExistePacote) === "1",
    },
  };
}

function buildNormalizedCommand(params: {
  monthKey: string;
  rawCmd: Record<string, unknown>;
  timezone: string;
}): NormalizedLegacyCommand | null {
  const { monthKey, rawCmd, timezone } = params;
  const legacyCommandCode = normalizeOfficialLegacyId(asString(rawCmd.Codigo));
  if (!legacyCommandCode) return null;

  const tipoComanda = asString(rawCmd.TipoComanda);
  const commandKind: CommandKind =
    tipoComanda === "3" ? "professional_consumption" : "customer";
  const status = mapLegacyCommandStatus(asString(rawCmd.Status));

  const rawClientCode = normalizeOfficialLegacyId(
    asString(rawCmd.CodigoCliente),
  );
  const legacyCustomerId = commandKind === "customer" ? rawClientCode : null;
  const legacyConsumerProfessionalId =
    commandKind === "professional_consumption" ? rawClientCode : null;

  const openedRes = normalizeLegacyTimestamp(
    asString(rawCmd.DataCadastro) || asString(rawCmd.DataInsercao),
    timezone,
  );
  if (openedRes.kind !== "valid") {
    throw new DomainError(
      "VALIDATION_ERROR",
      `DataCadastro inválida em comanda do mês ${monthKey}.`,
    );
  }
  const closedRes = normalizeLegacyTimestamp(
    asString(rawCmd.DataFinaliza),
    timezone,
  );
  const cashDateRes = parseLegacyCalendarDate(asString(rawCmd.FCaData));

  const headerValorCents = parseCentsOrZero(asString(rawCmd.Valor));
  const headerValorPagoCents = parseCentsOrNull(asString(rawCmd.ValorPago));
  const headerTipoPagamento = asString(rawCmd.TipoPagamento) || null;
  const obs = asString(rawCmd.Obs) || null;

  const rawItens = Array.isArray(rawCmd.Itens)
    ? (rawCmd.Itens as Array<Record<string, unknown>>)
    : null;
  const hadNullItemsPayload = rawItens === null;

  const items: NormalizedLegacyCommandItem[] = [];
  const seenItems = new Set<string>();
  if (rawItens) {
    for (const rawIt of rawItens) {
      const built = buildNormalizedItem(rawIt, legacyCommandCode, timezone);
      if (!built || seenItems.has(built.legacyItemId)) continue;
      seenItems.add(built.legacyItemId);
      items.push(built);
    }
  }

  const subtotalServicesCents = items
    .filter((i) => i.itemType === "service")
    .reduce((acc, i) => acc + i.grossAmountCents, 0);
  const subtotalProductsCents = items
    .filter((i) => i.itemType === "product")
    .reduce((acc, i) => acc + i.grossAmountCents, 0);
  const subtotalTipsCents = 0;
  const itemDiscountsCents = items.reduce((acc, i) => acc + i.discountCents, 0);
  const grossSubtotalCents =
    subtotalServicesCents + subtotalProductsCents + subtotalTipsCents;
  const sumNetItemsCents = grossSubtotalCents - itemDiscountsCents;

  let globalDiscountCents = 0;
  let globalDiscountReason: string | null = null;
  let globalSurchargeCents = 0;
  let globalSurchargeReason: string | null = null;
  let netTotalCents = sumNetItemsCents;

  if (items.length > 0) {
    if (headerValorCents < sumNetItemsCents) {
      globalDiscountCents = sumNetItemsCents - headerValorCents;
      globalDiscountReason = "Desconto global histórico AppBeleza";
      netTotalCents = headerValorCents;
    } else if (headerValorCents > sumNetItemsCents) {
      globalSurchargeCents = headerValorCents - sumNetItemsCents;
      globalSurchargeReason = "Ajuste de fechamento histórico AppBeleza";
      netTotalCents = headerValorCents;
    }
  } else if (status === "closed" && headerValorCents > 0) {
    // Caso raro (2 fechadas em 15 meses com Itens: null): preserva total histórico sem violar equação CHECK
    globalSurchargeCents = headerValorCents;
    globalSurchargeReason =
      "Comanda fechada legada sem itens detalhados no JSON";
    netTotalCents = headerValorCents;
  } else {
    // Comandas canceladas/abertas vazias (0 itens): netTotalCents = 0, valor original preservado em legacyMetadata
    netTotalCents = 0;
  }

  const totalDiscountCents = itemDiscountsCents + globalDiscountCents;

  // Status financeiro: canceladas e abertas nunca ficam settled; fechadas ficam settled.
  const financialStatus: CommandFinancialStatus =
    status === "closed" ? "settled" : "pending";

  const hasAppointmentOrigin =
    items.some((i) => i.legacyAppointmentId !== null) ||
    Boolean(obs && normalizeSearchText(obs).includes("agendamento"));

  const closedAtUtc =
    status === "closed"
      ? closedRes.kind === "valid"
        ? closedRes.utcIso
        : openedRes.utcIso
      : null;
  const cancelledAtUtc =
    status === "cancelled"
      ? closedRes.kind === "valid"
        ? closedRes.utcIso
        : openedRes.utcIso
      : null;

  return {
    monthKey,
    legacyCommandCode,
    legacyExternalCode: asString(rawCmd.CodigoExterno) || null,
    commandKind,
    legacyCustomerId,
    legacyConsumerProfessionalId,
    status,
    financialStatus,
    originType: hasAppointmentOrigin ? "appointment" : "walk_in",
    openedAtUtc: openedRes.utcIso,
    closedAtUtc,
    cancelledAtUtc,
    cancellationReason:
      status === "cancelled" ? "Cancelada no sistema legado AppBeleza" : null,
    headerValorCents,
    headerValorPagoCents,
    headerTipoPagamento,
    headerCashDateIso: cashDateRes.kind === "valid" ? cashDateRes.isoDate : null,
    subtotalServicesCents,
    subtotalProductsCents,
    subtotalTipsCents,
    itemDiscountsCents,
    globalDiscountCents,
    globalDiscountReason,
    globalSurchargeCents,
    globalSurchargeReason,
    grossSubtotalCents,
    totalDiscountCents,
    netTotalCents,
    notes: obs,
    hadNullItemsPayload,
    reconstructedFromCommissions: false,
    items,
    rowFingerprint: computeCanonicalFingerprint({
      legacyCommandCode,
      commandKind,
      status,
      netTotalCents,
      itemCount: items.length,
    }),
    legacyMetadata: {
      monthKey,
      tipoComanda,
      consultaStatus: asString(rawCmd.Consulta) || null,
      hadNullItemsPayload,
      headerValorCents,
      headerValorPagoCents,
      headerTipoPagamento,
      headerCashDateIso: cashDateRes.kind === "valid" ? cashDateRes.isoDate : null,
      legacyCnfCodigoRaw: asString(rawCmd.CNFCodigo) || null,
      legacyDataInsercao: asString(rawCmd.DataInsercao) || null,
      legacyUsuCadastro: asString(rawCmd.UsuCadastro) || null,
      legacyUsuFinaliza: asString(rawCmd.UsuFinaliza) || null,
      legacyProfissionalResumo: asString(rawCmd.Profissional) || null,
    },
  };
}

function recomputeCommandTotalsAfterItemFilter(cmd: NormalizedLegacyCommand) {
  const subtotalServicesCents = cmd.items
    .filter((i) => i.itemType === "service")
    .reduce((acc, i) => acc + i.grossAmountCents, 0);
  const subtotalProductsCents = cmd.items
    .filter((i) => i.itemType === "product")
    .reduce((acc, i) => acc + i.grossAmountCents, 0);
  const itemDiscountsCents = cmd.items.reduce(
    (acc, i) => acc + i.discountCents,
    0,
  );
  const grossSubtotalCents =
    subtotalServicesCents + subtotalProductsCents + cmd.subtotalTipsCents;
  const sumNetItemsCents = grossSubtotalCents - itemDiscountsCents;

  let globalDiscountCents = 0;
  let globalDiscountReason: string | null = null;
  let globalSurchargeCents = 0;
  let globalSurchargeReason: string | null = null;
  let netTotalCents = sumNetItemsCents;

  if (cmd.items.length > 0) {
    if (cmd.headerValorCents < sumNetItemsCents) {
      globalDiscountCents = sumNetItemsCents - cmd.headerValorCents;
      globalDiscountReason = "Desconto global histórico AppBeleza";
      netTotalCents = cmd.headerValorCents;
    } else if (cmd.headerValorCents > sumNetItemsCents) {
      globalSurchargeCents = cmd.headerValorCents - sumNetItemsCents;
      globalSurchargeReason = "Ajuste de fechamento histórico AppBeleza";
      netTotalCents = cmd.headerValorCents;
    }
  } else if (cmd.status === "closed" && cmd.headerValorCents > 0) {
    globalSurchargeCents = cmd.headerValorCents;
    globalSurchargeReason =
      "Comanda fechada legada sem itens detalhados no JSON";
    netTotalCents = cmd.headerValorCents;
  } else {
    netTotalCents = 0;
  }

  cmd.subtotalServicesCents = subtotalServicesCents;
  cmd.subtotalProductsCents = subtotalProductsCents;
  cmd.itemDiscountsCents = itemDiscountsCents;
  cmd.grossSubtotalCents = grossSubtotalCents;
  cmd.globalDiscountCents = globalDiscountCents;
  cmd.globalDiscountReason = globalDiscountReason;
  cmd.globalSurchargeCents = globalSurchargeCents;
  cmd.globalSurchargeReason = globalSurchargeReason;
  cmd.totalDiscountCents = itemDiscountsCents + globalDiscountCents;
  cmd.netTotalCents = netTotalCents;
}

/**
 * Analisa todos os meses de `data/Comandas/YYYY/MM-YYYY/` de forma 100% offline,
 * sem tocar no banco e produzindo resumo estritamente agregado (zero PII).
 */
export async function analyzeHistory05BFromDisk(
  options: History05BOptions,
): Promise<Analyzed05BPlan> {
  const timezone = options.timezone ?? DEFAULT_05B_TIMEZONE;
  const includeOpen = Boolean(options.includeOpen);
  const includeDeniedFiscal = Boolean(options.includeDeniedFiscal);
  const fallbackNullClosedFromCommissions = Boolean(
    options.fallbackNullClosedFromCommissions,
  );

  const monthFolders = await discoverMonthlyFolders(
    options.comandasRootDir,
    options.months ?? null,
  );
  if (monthFolders.length === 0) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Nenhuma pasta mensal (MM-YYYY) encontrada no diretório informado.",
    );
  }

  const sourceFiles: LegacySourceFileMetadata[] = [];
  const warnings: string[] = [];

  const allCommandsByCode = new Map<string, NormalizedLegacyCommand>();
  const excludedOpenByCode = new Map<string, NormalizedLegacyCommand>();
  const globalSeenItemIds = new Set<string>();
  let duplicateCommandIdsSkipped = 0;
  let duplicateItemIdsSkipped = 0;

  type RawPaymentEntry = {
    monthKey: string;
    rowIndex: number;
    comandaCode: string;
    methodRaw: string;
    grossCents: number;
    feeCents: number;
    netCents: number;
    movementDateIso: string;
  };
  type RawCommissionEntry = {
    monthKey: string;
    rowIndex: number;
    comandaCode: string;
    profName: string;
    itemName: string;
    occurredDateIso: string;
    finalizedAtRaw: string;
    commissionCents: number;
    itemValueCents: number;
    rateBps: number;
    paidFlag: boolean;
    paymentLabel: string;
  };
  type RawFiscalEntry = {
    monthKey: string;
    rowIndex: number;
    tipoRaw: string;
    numeroRaw: string;
    itemRaw: string;
    statusRaw: string;
    valorCents: number;
    criadoRaw: string;
    cancelamentoRaw: string;
    motivoRaw: string;
  };

  const rawPayments: RawPaymentEntry[] = [];
  const rawCommissions: RawCommissionEntry[] = [];
  const rawEmissions: RawFiscalEntry[] = [];
  let commissionsWithoutCommandIdCount = 0;

  const monthReportsMap = new Map<string, MonthAggregatedReport05B>();

  for (const { monthKey, dirPath } of monthFolders) {
    const dirEntries = await readdir(dirPath);
    const entryByNfc = new Map(
      dirEntries
        .filter((f) => !f.startsWith("."))
        .map((f) => [f.normalize("NFC"), path.join(dirPath, f)]),
    );

    const mReport: MonthAggregatedReport05B = {
      monthKey,
      customerCommandsTotal: 0,
      customerCommandsIncluded: 0,
      customerCommandsExcludedOpen: 0,
      customerClosedCount: 0,
      customerCancelledCount: 0,
      customerOpenCount: 0,
      customerClosedNetTotalCents: 0,
      professionalCommandsTotal: 0,
      professionalCommandsIncluded: 0,
      professionalCommandsExcludedOpen: 0,
      professionalClosedCount: 0,
      professionalCancelledCount: 0,
      professionalOpenCount: 0,
      professionalClosedNetTotalCents: 0,
      itemsIncludedCount: 0,
      paymentsCount: 0,
      paymentsGrossTotalCents: 0,
      paymentsFeeTotalCents: 0,
      commissionsCount: 0,
      commissionsPaidFlagTrueCount: 0,
      commissionsPaidFlagFalseCount: 0,
      commissionsTotalCents: 0,
      fiscalAuthorizedCount: 0,
      fiscalCancelledCount: 0,
      fiscalCancellationDeniedCount: 0,
      fiscalPendingCount: 0,
      fiscalDeniedCount: 0,
      closedNullItemsCount: 0,
      headerGtItemsCount: 0,
      headerLtItemsCount: 0,
    };
    monthReportsMap.set(monthKey, mReport);

    // 1) JSONs de Comandas (Clientes e Profissionais)
    for (const [nfcName, fullPath] of [...entryByNfc.entries()].sort((a, b) =>
      a[0].localeCompare(b[0]),
    )) {
      if (!nfcName.toLowerCase().endsWith(".json")) continue;
      const buf = await readFile(fullPath);
      const parsed = JSON.parse(buf.toString("utf8")) as {
        esperadas?: number;
        comandas?: Array<Record<string, unknown>>;
      };
      const cmds = Array.isArray(parsed.comandas) ? parsed.comandas : [];
      const isProFile = nfcName.toLowerCase().includes("profissionais");
      sourceFiles.push({
        dataset: isProFile ? "commands_professionals" : "commands_customers",
        filename: `${monthKey}/${nfcName}`,
        format: "json",
        sha256: sha256Buffer(buf),
        byteSize: buf.length,
        rowCount: cmds.length,
      });

      if (
        typeof parsed.esperadas === "number" &&
        parsed.esperadas !== cmds.length
      ) {
        warnings.push(
          `Mês ${monthKey} (${nfcName}): esperadas=${parsed.esperadas} difere de len(comandas)=${cmds.length}.`,
        );
      }

      for (const rawCmd of cmds) {
        const built = buildNormalizedCommand({ monthKey, rawCmd, timezone });
        if (!built) continue;

        if (built.commandKind === "customer") {
          mReport.customerCommandsTotal += 1;
        } else {
          mReport.professionalCommandsTotal += 1;
        }

        if (built.status === "open" && !includeOpen) {
          excludedOpenByCode.set(built.legacyCommandCode, built);
          if (built.commandKind === "customer") {
            mReport.customerCommandsExcludedOpen += 1;
          } else {
            mReport.professionalCommandsExcludedOpen += 1;
          }
          continue;
        }

        if (allCommandsByCode.has(built.legacyCommandCode)) {
          duplicateCommandIdsSkipped += 1;
          continue;
        }

        // Deduplicação global de CodItem entre todos os meses
        const dedupItems: NormalizedLegacyCommandItem[] = [];
        for (const it of built.items) {
          if (globalSeenItemIds.has(it.legacyItemId)) {
            duplicateItemIdsSkipped += 1;
            continue;
          }
          globalSeenItemIds.add(it.legacyItemId);
          dedupItems.push(it);
        }
        if (dedupItems.length !== built.items.length) {
          built.items = dedupItems;
          recomputeCommandTotalsAfterItemFilter(built);
        }

        allCommandsByCode.set(built.legacyCommandCode, built);

        if (built.commandKind === "customer") {
          mReport.customerCommandsIncluded += 1;
          if (built.status === "closed") {
            mReport.customerClosedCount += 1;
            mReport.customerClosedNetTotalCents += built.netTotalCents;
          } else if (built.status === "cancelled") {
            mReport.customerCancelledCount += 1;
          } else {
            mReport.customerOpenCount += 1;
          }
        } else {
          mReport.professionalCommandsIncluded += 1;
          if (built.status === "closed") {
            mReport.professionalClosedCount += 1;
            mReport.professionalClosedNetTotalCents += built.netTotalCents;
          } else if (built.status === "cancelled") {
            mReport.professionalCancelledCount += 1;
          } else {
            mReport.professionalOpenCount += 1;
          }
        }

        mReport.itemsIncludedCount += built.items.length;
        if (built.status === "closed" && built.hadNullItemsPayload) {
          mReport.closedNullItemsCount += 1;
        }
        if (built.globalSurchargeCents > 0 && built.items.length > 0) {
          mReport.headerGtItemsCount += 1;
        }
        if (built.globalDiscountCents > 0) {
          mReport.headerLtItemsCount += 1;
        }
      }
    }

    // 2) Analitico Pagamentos MM-YYYY.xlsx
    const pagName = [...entryByNfc.keys()].find(
      (n) =>
        n.toLowerCase().endsWith(".xlsx") &&
        normalizeSearchText(n).includes("pagamento"),
    );
    if (pagName) {
      const buf = await readFile(entryByNfc.get(pagName)!);
      const parsed = parseXlsxBuffer(buf);
      sourceFiles.push({
        dataset: "command_payments",
        filename: `${monthKey}/${pagName}`,
        format: "xlsx",
        sha256: sha256Buffer(buf),
        byteSize: buf.length,
        rowCount: parsed.rows.length,
      });

      for (const row of parsed.rows) {
        const comandaCode = asString(row.cells["Comanda"]);
        if (!COMANDA_ID_RE.test(comandaCode)) continue;
        const grossCents = parseCentsOrZero(asString(row.cells["Valor Bruto"]));
        if (grossCents <= 0) continue;
        const taxaRaw = asString(row.cells["Taxa"]);
        const netRaw = parseCentsOrNull(asString(row.cells["Valor Líquido"]));
        let feeCents = 0;
        if (taxaRaw.includes("%")) {
          if (netRaw !== null && netRaw >= 0 && netRaw <= grossCents) {
            feeCents = grossCents - netRaw;
          } else {
            const bpsRes = normalizeLegacyCommissionBps(taxaRaw);
            feeCents =
              bpsRes.kind === "valid"
                ? Math.round((grossCents * bpsRes.bps) / 10_000)
                : 0;
          }
        } else {
          feeCents = parseCentsOrZero(taxaRaw);
        }
        const safeFee = Math.min(feeCents, grossCents);
        const netCents =
          netRaw !== null && netRaw === grossCents - safeFee
            ? netRaw
            : grossCents - safeFee;
        const dtRes = parseLegacyCalendarDate(
          asString(row.cells["Data da Movimentação"]),
        );
        const movementDateIso =
          dtRes.kind === "valid"
            ? dtRes.isoDate
            : `${monthKey.slice(3, 7)}-${monthKey.slice(0, 2)}-01`;

        rawPayments.push({
          monthKey,
          rowIndex: row.rowNumber,
          comandaCode,
          methodRaw: asString(row.cells["Tipo Pagamento / Bandeira"]),
          grossCents,
          feeCents: safeFee,
          netCents,
          movementDateIso,
        });
      }
    }

    // 3) Comissões MM-YYYY.xlsx
    const comName = [...entryByNfc.keys()].find(
      (n) =>
        n.toLowerCase().endsWith(".xlsx") &&
        normalizeSearchText(n).includes("comiss"),
    );
    if (comName) {
      const buf = await readFile(entryByNfc.get(comName)!);
      const parsed = parseXlsxBuffer(buf);
      sourceFiles.push({
        dataset: "commissions_history",
        filename: `${monthKey}/${comName}`,
        format: "xlsx",
        sha256: sha256Buffer(buf),
        byteSize: buf.length,
        rowCount: parsed.rows.length,
      });

      for (const row of parsed.rows) {
        const pagoRaw = asString(row.cells["Pago"]);
        if (pagoRaw !== "0" && pagoRaw !== "1") continue;
        const comandaCode = asString(row.cells["Comanda"]);
        if (!COMANDA_ID_RE.test(comandaCode)) {
          commissionsWithoutCommandIdCount += 1;
          continue;
        }
        const dtRes = parseLegacyCalendarDate(asString(row.cells["Data"]));
        const occurredDateIso =
          dtRes.kind === "valid"
            ? dtRes.isoDate
            : `${monthKey.slice(3, 7)}-${monthKey.slice(0, 2)}-01`;
        const rateRes = normalizeLegacyCommissionBps(asString(row.cells["%"]));

        rawCommissions.push({
          monthKey,
          rowIndex: row.rowNumber,
          comandaCode,
          profName: asString(row.cells["Profissional"]),
          itemName: asString(row.cells["Serviço/Produto/Pacote"]),
          occurredDateIso,
          finalizedAtRaw: asString(row.cells["Data de Finalização"]),
          commissionCents: parseCentsOrZero(asString(row.cells["Valor"])),
          itemValueCents: parseCentsOrZero(asString(row.cells["Valor Item"])),
          rateBps: rateRes.kind === "valid" ? rateRes.bps : 0,
          paidFlag: pagoRaw === "1",
          paymentLabel: asString(row.cells["Pagamento"]),
        });
      }
    }

    // 4) Emissões MM-YYYY.xlsx
    const emiName = [...entryByNfc.keys()].find(
      (n) =>
        n.toLowerCase().endsWith(".xlsx") &&
        normalizeSearchText(n).includes("emiss"),
    );
    if (emiName) {
      const buf = await readFile(entryByNfc.get(emiName)!);
      const parsed = parseXlsxBuffer(buf);
      sourceFiles.push({
        dataset: "fiscal_emissions_history",
        filename: `${monthKey}/${emiName}`,
        format: "xlsx",
        sha256: sha256Buffer(buf),
        byteSize: buf.length,
        rowCount: parsed.rows.length,
      });

      for (const row of parsed.rows) {
        const statusRaw = asString(row.cells["Status"]);
        if (!statusRaw) continue;
        rawEmissions.push({
          monthKey,
          rowIndex: row.rowNumber,
          tipoRaw: asString(row.cells["Tipo"]),
          numeroRaw: asString(row.cells["Número"]),
          itemRaw: asString(row.cells["Item"]),
          statusRaw,
          valorCents: parseCentsOrZero(asString(row.cells["Valor"])),
          criadoRaw:
            asString(row.cells["Criado"]) ||
            asString(row.cells["Criação"]) ||
            asString(row.cells["Cadastro"]),
          cancelamentoRaw: asString(row.cells["Cancelamento"]),
          motivoRaw: asString(row.cells["Motivo"]),
        });
      }
    }
  }

  // =========================================================================
  // RECONCILIAÇÃO GLOBAL DE PAGAMENTOS (resolve pagamentos cross-month!)
  // =========================================================================
  const paymentsByCommand = new Map<string, RawPaymentEntry[]>();
  for (const rp of rawPayments) {
    const list = paymentsByCommand.get(rp.comandaCode) ?? [];
    list.push(rp);
    paymentsByCommand.set(rp.comandaCode, list);
  }

  const normalizedPayments: NormalizedLegacyPayment[] = [];
  let paymentsFromAnaliticoCount = 0;
  let paymentsFromHeaderFallbackCount = 0;
  let paymentsSplitCommandCount = 0;
  let paymentsCrossMonthMatchedCount = 0;
  let paymentsOrphanCount = 0;
  let paymentsGrossTotalCents = 0;
  let paymentsFeeTotalCents = 0;

  // Primeiro: pagamentos que vieram no Analitico Pagamentos
  for (const [cmdCode, entries] of paymentsByCommand.entries()) {
    const cmd = allCommandsByCode.get(cmdCode);
    if (!cmd) {
      if (!excludedOpenByCode.has(cmdCode)) {
        paymentsOrphanCount += entries.length;
      }
      continue;
    }
    if (cmd.status !== "closed") continue;
    if (entries.length > 1) paymentsSplitCommandCount += 1;

    entries.forEach((e, idx) => {
      if (e.monthKey !== cmd.monthKey) paymentsCrossMonthMatchedCount += 1;
      const mapped = mapLegacyPaymentMethod(e.methodRaw);
      const feeBps =
        e.grossCents > 0
          ? Math.min(10_000, Math.round((e.feeCents * 10_000) / e.grossCents))
          : 0;
      const key = `pay:analitico:${cmdCode}:${idx + 1}`;
      normalizedPayments.push({
        legacyPaymentKey: key,
        legacyCommandCode: cmdCode,
        source: "analitico_pagamentos",
        paymentMethodKey: mapped.key,
        methodLabelRaw: e.methodRaw || "Pagamento legado",
        cardBrand: mapped.cardBrand,
        appliedAmountCents: e.grossCents,
        feeAmountCents: e.feeCents,
        netAmountCents: e.netCents,
        feeBpsSnapshot: feeBps,
        movementDateIso: e.movementDateIso,
        rowFingerprint: computeCanonicalFingerprint({
          key,
          cmdCode,
          grossCents: e.grossCents,
          feeCents: e.feeCents,
          methodKey: mapped.key,
        }),
        legacyMetadata: {
          sourceMonthKey: e.monthKey,
          commandMonthKey: cmd.monthKey,
          crossMonthPayment: e.monthKey !== cmd.monthKey,
          rawMethodLabel: e.methodRaw,
        },
      });
      paymentsFromAnaliticoCount += 1;
      paymentsGrossTotalCents += e.grossCents;
      paymentsFeeTotalCents += e.feeCents;
      const mr = monthReportsMap.get(cmd.monthKey);
      if (mr) {
        mr.paymentsCount += 1;
        mr.paymentsGrossTotalCents += e.grossCents;
        mr.paymentsFeeTotalCents += e.feeCents;
      }
    });
  }

  // Segundo: fallback de cabeçalho para comandas fechadas com valor > 0 ausentes no Analitico Pagamentos
  // (ex.: fechadas sem Data Caixa e comandas de consumo de profissionais com Desconto Comissão)
  for (const cmd of allCommandsByCode.values()) {
    if (cmd.status !== "closed" || cmd.netTotalCents <= 0) continue;
    if (paymentsByCommand.has(cmd.legacyCommandCode)) continue;

    const rawLabel =
      cmd.headerTipoPagamento ||
      (cmd.commandKind === "professional_consumption"
        ? "Desconto Comissão"
        : "Outros (Legado)");
    const mapped = mapLegacyPaymentMethod(rawLabel);
    const amountCents =
      cmd.headerValorPagoCents && cmd.headerValorPagoCents > 0
        ? cmd.headerValorPagoCents
        : cmd.netTotalCents;
    const movementDateIso =
      cmd.headerCashDateIso ??
      (cmd.closedAtUtc ? cmd.closedAtUtc.slice(0, 10) : cmd.openedAtUtc.slice(0, 10));
    const key = `pay:header:${cmd.legacyCommandCode}:1`;

    normalizedPayments.push({
      legacyPaymentKey: key,
      legacyCommandCode: cmd.legacyCommandCode,
      source: "command_header_summary",
      paymentMethodKey: mapped.key,
      methodLabelRaw: rawLabel,
      cardBrand: mapped.cardBrand,
      appliedAmountCents: amountCents,
      feeAmountCents: 0,
      netAmountCents: amountCents,
      feeBpsSnapshot: 0,
      movementDateIso,
      rowFingerprint: computeCanonicalFingerprint({
        key,
        cmdCode: cmd.legacyCommandCode,
        amountCents,
        methodKey: mapped.key,
      }),
      legacyMetadata: {
        source: "command_header_summary",
        commandKind: cmd.commandKind,
        withoutCashSessionDate: cmd.headerCashDateIso === null,
      },
    });
    paymentsFromHeaderFallbackCount += 1;
    paymentsGrossTotalCents += amountCents;
    const mr = monthReportsMap.get(cmd.monthKey);
    if (mr) {
      mr.paymentsCount += 1;
      mr.paymentsGrossTotalCents += amountCents;
    }
  }

  // =========================================================================
  // RECONCILIAÇÃO GLOBAL DE COMISSÕES (preserva Pago original, ZERO dívida!)
  // =========================================================================
  const normalizedCommissions: NormalizedLegacyCommission[] = [];
  const consumedItemIdsForCommission = new Set<string>();
  let commissionsMatchedToItemCount = 0;
  let commissionsOrphanCommandCount = 0;
  let commissionsSettledLegacyPaidCount = 0;
  let commissionsPendingReconciliationCount = 0;
  let commissionsTotalCents = 0;
  let commissionsPaidTotalCents = 0;
  let commissionsPendingReconciliationTotalCents = 0;
  let closedReconstructedFromCommissionsCount = 0;

  // Agrupa comissões por comanda para casamento 1:1 com os itens
  const commByCmd = new Map<string, RawCommissionEntry[]>();
  for (const rc of rawCommissions) {
    const list = commByCmd.get(rc.comandaCode) ?? [];
    list.push(rc);
    commByCmd.set(rc.comandaCode, list);
  }

  for (const [cmdCode, cEntries] of commByCmd.entries()) {
    const cmd = allCommandsByCode.get(cmdCode);
    if (!cmd) {
      if (!excludedOpenByCode.has(cmdCode)) {
        commissionsOrphanCommandCount += cEntries.length;
      }
      continue;
    }

    if (
      fallbackNullClosedFromCommissions &&
      cmd.status === "closed" &&
      cmd.hadNullItemsPayload &&
      cmd.items.length === 0
    ) {
      cmd.reconstructedFromCommissions = true;
      closedReconstructedFromCommissionsCount += 1;
    }

    cEntries.forEach((rc, idx) => {
      const targetProfNorm = normalizeSearchText(rc.profName);
      const targetItemNorm = normalizeSearchText(rc.itemName);

      // Passo 1: match exato (prof + item + valor)
      let matchedItem = cmd.items.find(
        (it) =>
          !consumedItemIdsForCommission.has(it.legacyItemId) &&
          normalizeSearchText(it.professionalNameSnapshot ?? "") === targetProfNorm &&
          normalizeSearchText(it.descriptionSnapshot) === targetItemNorm &&
          Math.abs(it.netAmountCents - rc.itemValueCents) <= 1,
      );
      let matchMode: NormalizedLegacyCommission["matchMode"] = "exact_item";

      // Passo 2: match relaxado dentro da mesma comanda (prof + item)
      if (!matchedItem) {
        matchedItem = cmd.items.find(
          (it) =>
            !consumedItemIdsForCommission.has(it.legacyItemId) &&
            normalizeSearchText(it.professionalNameSnapshot ?? "") === targetProfNorm &&
            normalizeSearchText(it.descriptionSnapshot) === targetItemNorm,
        );
        if (matchedItem) matchMode = "relaxed_item";
      }

      // Passo 3: match por item livre na mesma comanda (mesmo profissional ou único item restante)
      if (!matchedItem) {
        const remainingItems = cmd.items.filter(
          (it) => !consumedItemIdsForCommission.has(it.legacyItemId),
        );
        if (remainingItems.length === 1) {
          matchedItem = remainingItems[0];
          matchMode = "relaxed_item";
        }
      }

      if (matchedItem) {
        consumedItemIdsForCommission.add(matchedItem.legacyItemId);
        commissionsMatchedToItemCount += 1;
      } else {
        matchMode = "unmatched_no_item";
      }

      const finTs = normalizeLegacyTimestamp(rc.finalizedAtRaw, timezone);
      const closedAtUtc =
        finTs.kind === "valid"
          ? finTs.utcIso
          : (cmd.closedAtUtc ?? cmd.openedAtUtc);
      const targetStatus = rc.paidFlag
        ? ("settled" as const)
        : ("legacy_pending_reconciliation" as const);
      const key = matchedItem
        ? `comm:item:${matchedItem.legacyItemId}`
        : `comm:cmd:${cmdCode}:${idx + 1}`;

      normalizedCommissions.push({
        legacyCommissionKey: key,
        legacyCommandCode: cmdCode,
        matchedLegacyItemId: matchedItem?.legacyItemId ?? null,
        matchMode,
        professionalNameRaw: rc.profName,
        itemNameRaw: rc.itemName,
        occurredDateIso: rc.occurredDateIso,
        closedAtUtc,
        itemValueCents: rc.itemValueCents,
        commissionCents: rc.commissionCents,
        rateBpsSnapshot: rc.rateBps,
        legacyPaidFlag: rc.paidFlag,
        targetStatus,
        paymentLabelRaw: rc.paymentLabel,
        rowFingerprint: computeCanonicalFingerprint({
          key,
          cmdCode,
          itemValueCents: rc.itemValueCents,
          commissionCents: rc.commissionCents,
          rateBps: rc.rateBps,
          paidFlag: rc.paidFlag,
        }),
        legacyMetadata: {
          sourceMonthKey: rc.monthKey,
          matchMode,
          legacyPaidFlag: rc.paidFlag,
          rawPaymentLabel: rc.paymentLabel,
          commandKind: cmd.commandKind,
        },
      });

      commissionsTotalCents += rc.commissionCents;
      if (rc.paidFlag) {
        commissionsSettledLegacyPaidCount += 1;
        commissionsPaidTotalCents += rc.commissionCents;
      } else {
        commissionsPendingReconciliationCount += 1;
        commissionsPendingReconciliationTotalCents += rc.commissionCents;
      }

      const mr = monthReportsMap.get(cmd.monthKey);
      if (mr) {
        mr.commissionsCount += 1;
        mr.commissionsTotalCents += rc.commissionCents;
        if (rc.paidFlag) mr.commissionsPaidFlagTrueCount += 1;
        else mr.commissionsPaidFlagFalseCount += 1;
      }
    });
  }

  // =========================================================================
  // HISTÓRICO FISCAL ISOLADO (Emissões -> legacy_fiscal_documents)
  // =========================================================================
  const normalizedFiscalDocs: NormalizedLegacyFiscalDoc[] = [];
  const seenFiscalKeys = new Set<string>();
  let fiscalAuthorizedCount = 0;
  let fiscalCancelledCount = 0;
  let fiscalCancellationDeniedCount = 0;
  let fiscalPendingCount = 0;
  let fiscalDeniedSkippedCount = 0;
  let fiscalLinkedToCommandCount = 0;
  let fiscalPackageWithoutCommandCount = 0;
  let fiscalOrphanCommandCount = 0;

  for (const reItem of rawEmissions) {
    const legacyStatus = mapLegacyFiscalStatus(reItem.statusRaw);
    const mr = monthReportsMap.get(reItem.monthKey);
    if (mr) {
      if (legacyStatus === "authorized") mr.fiscalAuthorizedCount += 1;
      else if (legacyStatus === "cancelled") mr.fiscalCancelledCount += 1;
      else if (legacyStatus === "cancellation_denied") {
        mr.fiscalCancellationDeniedCount += 1;
      } else if (legacyStatus === "pending") mr.fiscalPendingCount += 1;
      else mr.fiscalDeniedCount += 1;
    }

    if (legacyStatus === "denied" && !includeDeniedFiscal) {
      fiscalDeniedSkippedCount += 1;
      continue;
    }

    const docKind = mapLegacyFiscalKind(reItem.tipoRaw);
    const numClean = /^\d+$/.test(reItem.numeroRaw) ? reItem.numeroRaw : null;
    const cmdMatch = EMBEDDED_COMANDA_ID_RE.exec(reItem.itemRaw);
    const legacyCommandCode = cmdMatch ? cmdMatch[1]! : null;

    const fp = computeCanonicalFingerprint({
      monthKey: reItem.monthKey,
      rowIndex: reItem.rowIndex,
      numero: numClean,
      cmd: legacyCommandCode,
      status: legacyStatus,
      valorCents: reItem.valorCents,
    });
    const key = numClean
      ? `nf:${docKind}:${numClean}`
      : `unnumbered:${reItem.monthKey}:${fp.slice(0, 16)}`;

    if (seenFiscalKeys.has(key)) continue;
    seenFiscalKeys.add(key);

    if (legacyStatus === "authorized") fiscalAuthorizedCount += 1;
    else if (legacyStatus === "cancelled") fiscalCancelledCount += 1;
    else if (legacyStatus === "cancellation_denied") {
      fiscalCancellationDeniedCount += 1;
    } else if (legacyStatus === "pending") fiscalPendingCount += 1;

    if (legacyCommandCode) {
      if (allCommandsByCode.has(legacyCommandCode)) {
        fiscalLinkedToCommandCount += 1;
      } else if (!excludedOpenByCode.has(legacyCommandCode)) {
        fiscalOrphanCommandCount += 1;
      }
    } else if (docKind === "package_service") {
      fiscalPackageWithoutCommandCount += 1;
    }

    const issuedRes = normalizeLegacyTimestamp(reItem.criadoRaw, timezone);
    const cancelRes = normalizeLegacyTimestamp(reItem.cancelamentoRaw, timezone);

    normalizedFiscalDocs.push({
      legacyDocumentKey: key,
      legacyDocumentNumber: numClean,
      legacyCommandCode,
      legacyItemLabel: reItem.itemRaw || null,
      documentKind: docKind,
      legacyStatus,
      amountCents: reItem.valorCents,
      issuedAtUtc: issuedRes.kind === "valid" ? issuedRes.utcIso : null,
      cancelledAtUtc: cancelRes.kind === "valid" ? cancelRes.utcIso : null,
      cancellationReason: reItem.motivoRaw || null,
      monthKey: reItem.monthKey,
      rowFingerprint: fp,
      legacyMetadata: {
        monthKey: reItem.monthKey,
        rawTipo: reItem.tipoRaw,
        rawStatus: reItem.statusRaw,
        rawNumero: reItem.numeroRaw || null,
      },
    });
  }

  // Ordena comandas cronologicamente para numeração sequencial limpa
  const commands = [...allCommandsByCode.values()].sort((a, b) => {
    const cmp = a.openedAtUtc.localeCompare(b.openedAtUtc);
    if (cmp !== 0) return cmp;
    return a.legacyCommandCode.localeCompare(b.legacyCommandCode);
  });

  // Coleta IDs distintos referenciados (somente contagens agregadas)
  const customerIds = new Set<string>();
  const consumerProfIds = new Set<string>();
  const itemProfIds = new Set<string>();
  const serviceIds = new Set<string>();
  const productIds = new Set<string>();
  const appointmentIds = new Set<string>();

  let customerWalkInWithoutClientCount = 0;
  let customerClosedIncluded = 0;
  let customerCancelledIncluded = 0;
  let customerOpenIncluded = 0;
  let customerClosedNetTotalCents = 0;
  let professionalClosedIncluded = 0;
  let professionalCancelledIncluded = 0;
  let professionalOpenIncluded = 0;
  let professionalClosedNetTotalCents = 0;
  let serviceItemsIncluded = 0;
  let productItemsIncluded = 0;
  let closedNullItemsCount = 0;
  let headerGtItemsCount = 0;
  let headerLtItemsCount = 0;

  for (const c of commands) {
    if (c.commandKind === "customer") {
      if (c.legacyCustomerId) customerIds.add(c.legacyCustomerId);
      else customerWalkInWithoutClientCount += 1;
      if (c.status === "closed") {
        customerClosedIncluded += 1;
        customerClosedNetTotalCents += c.netTotalCents;
      } else if (c.status === "cancelled") {
        customerCancelledIncluded += 1;
      } else {
        customerOpenIncluded += 1;
      }
    } else {
      if (c.legacyConsumerProfessionalId) {
        consumerProfIds.add(c.legacyConsumerProfessionalId);
      }
      if (c.status === "closed") {
        professionalClosedIncluded += 1;
        professionalClosedNetTotalCents += c.netTotalCents;
      } else if (c.status === "cancelled") {
        professionalCancelledIncluded += 1;
      } else {
        professionalOpenIncluded += 1;
      }
    }

    if (c.status === "closed" && c.hadNullItemsPayload) closedNullItemsCount += 1;
    if (c.globalSurchargeCents > 0 && c.items.length > 0) headerGtItemsCount += 1;
    if (c.globalDiscountCents > 0) headerLtItemsCount += 1;

    for (const it of c.items) {
      if (it.itemType === "service") {
        serviceItemsIncluded += 1;
        serviceIds.add(it.legacyServiceOrProductId);
      } else {
        productItemsIncluded += 1;
        productIds.add(it.legacyServiceOrProductId);
      }
      if (it.legacyProfessionalId) itemProfIds.add(it.legacyProfessionalId);
      if (it.legacyAppointmentId) appointmentIds.add(it.legacyAppointmentId);
    }
  }

  if (excludedOpenByCode.size > 0) {
    warnings.push(
      `${excludedOpenByCode.size} comanda(s) com status Aberta foram excluídas deste lote histórico (includeOpen=false) para revisão no legado antes da virada 05C.`,
    );
  }
  if (closedNullItemsCount > 0) {
    warnings.push(
      `${closedNullItemsCount} comanda(s) fechada(s) vieram com Itens: null no JSON (preservadas com total histórico auditável e respaldo em Comissões).`,
    );
  }
  if (commissionsPendingReconciliationCount > 0) {
    warnings.push(
      `${commissionsPendingReconciliationCount} comissão(ões) com Pago=0 entrarão como 'legacy_pending_reconciliation' (due_cents=0) até confirmação da última folha efetivamente paga.`,
    );
  }

  const manifestChecksum = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        parserVersion: MIGRATION_05B_PARSER_VERSION,
        includeOpen,
        includeDeniedFiscal,
        fallbackNullClosedFromCommissions,
        files: sourceFiles
          .map((f) => ({
            dataset: f.dataset,
            filename: f.filename,
            sha256: f.sha256,
          }))
          .sort((a, b) => a.filename.localeCompare(b.filename)),
      }),
    )
    .digest("hex");

  const monthsProcessed = monthFolders.map((m) => m.monthKey);
  const byMonth = monthsProcessed.map((mk) => monthReportsMap.get(mk)!);

  const summary = {
    parserVersion: MIGRATION_05B_PARSER_VERSION,
    manifestChecksum,
    monthsProcessed,
    includeOpen,
    includeDeniedFiscal,
    fallbackNullClosedFromCommissions,
    sourceFilesCount: sourceFiles.length,
    totals: {
      commandsTotalInFiles: commands.length + excludedOpenByCode.size,
      commandsIncluded: commands.length,
      commandsExcludedOpen: excludedOpenByCode.size,
      customerCommandsIncluded:
        customerClosedIncluded + customerCancelledIncluded + customerOpenIncluded,
      customerClosedIncluded,
      customerCancelledIncluded,
      customerOpenIncluded,
      customerWalkInWithoutClientCount,
      customerClosedNetTotalCents,
      professionalCommandsIncluded:
        professionalClosedIncluded +
        professionalCancelledIncluded +
        professionalOpenIncluded,
      professionalClosedIncluded,
      professionalCancelledIncluded,
      professionalOpenIncluded,
      professionalClosedNetTotalCents,
      itemsIncluded: serviceItemsIncluded + productItemsIncluded,
      serviceItemsIncluded,
      productItemsIncluded,
      paymentsIncluded: normalizedPayments.length,
      paymentsFromAnaliticoCount,
      paymentsFromHeaderFallbackCount,
      paymentsSplitCommandCount,
      paymentsCrossMonthMatchedCount,
      paymentsOrphanCount,
      paymentsGrossTotalCents,
      paymentsFeeTotalCents,
      commissionsIncluded: normalizedCommissions.length,
      commissionsMatchedToItemCount,
      commissionsWithoutCommandIdCount,
      commissionsOrphanCommandCount,
      commissionsSettledLegacyPaidCount,
      commissionsPendingReconciliationCount,
      commissionsTotalCents,
      commissionsPaidTotalCents,
      commissionsPendingReconciliationTotalCents,
      fiscalDocumentsIncluded: normalizedFiscalDocs.length,
      fiscalAuthorizedCount,
      fiscalCancelledCount,
      fiscalCancellationDeniedCount,
      fiscalPendingCount,
      fiscalDeniedSkippedCount,
      fiscalLinkedToCommandCount,
      fiscalPackageWithoutCommandCount,
      fiscalOrphanCommandCount,
      closedNullItemsCount,
      closedReconstructedFromCommissionsCount,
      headerGtItemsCount,
      headerLtItemsCount,
      duplicateCommandIdsSkipped,
      duplicateItemIdsSkipped,
    },
    distinctEntityIdsReferenced: {
      customerIds: customerIds.size,
      consumerProfessionalIds: consumerProfIds.size,
      itemProfessionalIds: itemProfIds.size,
      serviceIds: serviceIds.size,
      productIds: productIds.size,
      appointmentIds: appointmentIds.size,
    },
    byMonth,
    warnings,
  };

  return {
    batchKind: includeOpen ? "delta_05c" : "history_05b",
    parserVersion: MIGRATION_05B_PARSER_VERSION,
    manifestChecksum,
    sourceFiles,
    commands,
    payments: normalizedPayments,
    commissions: normalizedCommissions,
    fiscalDocuments: normalizedFiscalDocs,
    summary,
  };
}

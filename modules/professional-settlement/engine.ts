import { createHash } from "node:crypto";
import type {
  AdvanceInstallmentStatus,
  ConsumptionDebitStatus,
  SettlementAdjustmentKind,
} from "@/db/schema/professional-settlement";
import { FORTNIGHT_KEY_REGEX, type FortnightOptionDTO } from "./schemas";

export interface ParsedFortnight {
  fortnightKey: string;
  year: number;
  month: number;
  half: 1 | 2;
  startDate: string;
  endDate: string;
  label: string;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function formatDateBr(isoDate: string): string {
  const [y, m, d] = isoDate.split("-");
  return `${d}/${m}/${y}`;
}

export function parseFortnightKey(fortnightKey: string): ParsedFortnight {
  const trimmed = fortnightKey.trim();
  const match = FORTNIGHT_KEY_REGEX.exec(trimmed);
  if (!match) {
    throw new Error(
      `Quinzena inválida "${fortnightKey}". Use o formato AAAA-MM-Q1 ou AAAA-MM-Q2.`,
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const half = trimmed.endsWith("Q1") ? 1 : 2;
  const startDay = half === 1 ? 1 : 16;
  const endDay = half === 1 ? 15 : lastDayOfMonth(year, month);
  const startDate = `${year}-${pad2(month)}-${pad2(startDay)}`;
  const endDate = `${year}-${pad2(month)}-${pad2(endDay)}`;
  return {
    fortnightKey: trimmed,
    year,
    month,
    half,
    startDate,
    endDate,
    label: `${half}ª quinzena · ${formatDateBr(startDate)} a ${formatDateBr(endDate)}`,
  };
}

export function getFortnightKeyForDate(isoDate: string): string {
  const parts = isoDate.split("-");
  if (parts.length !== 3) {
    throw new Error(`Data ISO inválida: "${isoDate}".`);
  }
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    throw new Error(`Data ISO inválida: "${isoDate}".`);
  }
  const half = day <= 15 ? "Q1" : "Q2";
  return `${year}-${pad2(month)}-${half}`;
}

export function nextFortnightKey(fortnightKey: string): string {
  const parsed = parseFortnightKey(fortnightKey);
  if (parsed.half === 1) {
    return `${parsed.year}-${pad2(parsed.month)}-Q2`;
  }
  const nextMonth = parsed.month === 12 ? 1 : parsed.month + 1;
  const nextYear = parsed.month === 12 ? parsed.year + 1 : parsed.year;
  return `${nextYear}-${pad2(nextMonth)}-Q1`;
}

export function previousFortnightKey(fortnightKey: string): string {
  const parsed = parseFortnightKey(fortnightKey);
  if (parsed.half === 2) {
    return `${parsed.year}-${pad2(parsed.month)}-Q1`;
  }
  const prevMonth = parsed.month === 1 ? 12 : parsed.month - 1;
  const prevYear = parsed.month === 1 ? parsed.year - 1 : parsed.year;
  return `${prevYear}-${pad2(prevMonth)}-Q2`;
}

export function compareFortnightKeys(a: string, b: string): number {
  parseFortnightKey(a);
  parseFortnightKey(b);
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function listFortnightOptionsAroundDate(
  referenceIsoDate: string,
  pastCount = 6,
  futureCount = 6,
): FortnightOptionDTO[] {
  const current = getFortnightKeyForDate(referenceIsoDate);
  const keys: string[] = [];
  let cursor = current;
  for (let i = 0; i < pastCount; i += 1) {
    cursor = previousFortnightKey(cursor);
    keys.unshift(cursor);
  }
  keys.push(current);
  cursor = current;
  for (let i = 0; i < futureCount; i += 1) {
    cursor = nextFortnightKey(cursor);
    keys.push(cursor);
  }
  return keys.map((key) => {
    const parsed = parseFortnightKey(key);
    return {
      fortnightKey: parsed.fortnightKey,
      startDate: parsed.startDate,
      endDate: parsed.endDate,
      label: parsed.label,
    };
  });
}

export interface PlannedAdvanceInstallment {
  installmentNumber: number;
  totalInstallments: number;
  targetFortnightKey: string;
  amountCents: number;
}

/**
 * Divide um adiantamento em parcelas determinísticas por quinzena.
 * A última parcela absorve o resto de centavos (ex.: R$ 100,00 em 3x = 33,33 + 33,33 + 33,34).
 */
export function buildAdvanceInstallmentPlan(params: {
  totalAmountCents: number;
  installmentsCount: number;
  firstFortnightKey: string;
}): PlannedAdvanceInstallment[] {
  const { totalAmountCents, installmentsCount, firstFortnightKey } = params;
  if (!Number.isInteger(totalAmountCents) || totalAmountCents <= 0) {
    throw new Error("Valor do adiantamento deve ser inteiro positivo em centavos.");
  }
  if (
    !Number.isInteger(installmentsCount) ||
    installmentsCount < 1 ||
    installmentsCount > 24
  ) {
    throw new Error("Quantidade de parcelas deve estar entre 1 e 24.");
  }
  if (totalAmountCents < installmentsCount) {
    throw new Error(
      "O valor total do adiantamento precisa ser de pelo menos R$ 0,01 por parcela.",
    );
  }
  parseFortnightKey(firstFortnightKey);

  const base = Math.floor(totalAmountCents / installmentsCount);
  const remainder = totalAmountCents - base * installmentsCount;
  const plan: PlannedAdvanceInstallment[] = [];
  let fortnightCursor = firstFortnightKey;

  for (let idx = 1; idx <= installmentsCount; idx += 1) {
    const amountCents =
      idx === installmentsCount ? base + remainder : base;
    plan.push({
      installmentNumber: idx,
      totalInstallments: installmentsCount,
      targetFortnightKey: fortnightCursor,
      amountCents,
    });
    fortnightCursor = nextFortnightKey(fortnightCursor);
  }

  return plan;
}

export interface SettlementCommissionInput {
  id: string;
  commandNumber: number;
  occurredDate: string;
  serviceName: string;
  dueCents: number;
  isLegacyImport: boolean;
}

export interface SettlementTipInput {
  id: string;
  commandNumber: number;
  occurredDate: string;
  description: string;
  amountCents: number;
}

export interface SettlementAdjustmentInput {
  id: string;
  adjustmentKind: SettlementAdjustmentKind;
  occurredDate: string;
  signedAmountCents: number;
  reason: string;
}

export interface SettlementConsumptionDebitInput {
  id: string;
  commandId: string;
  commandNumber: number;
  occurredDate: string;
  remainingAmountCents: number;
}

export interface SettlementAdvanceInstallmentInput {
  id: string;
  advanceId: string;
  installmentNumber: number;
  totalInstallments: number;
  targetFortnightKey: string;
  remainingCents: number;
}

export interface PlannedConsumptionDeduction {
  consumptionDebitId: string;
  commandId: string;
  commandNumber: number;
  occurredDate: string;
  balanceBeforeCents: number;
  appliedCents: number;
  balanceAfterCents: number;
  nextStatus: ConsumptionDebitStatus;
}

export interface PlannedAdvanceDeduction {
  advanceInstallmentId: string;
  advanceId: string;
  installmentNumber: number;
  totalInstallments: number;
  targetFortnightKey: string;
  balanceBeforeCents: number;
  appliedCents: number;
  balanceAfterCents: number;
  nextStatus: AdvanceInstallmentStatus;
}

export interface PlannedAdjustmentApplication {
  id: string;
  adjustmentKind: SettlementAdjustmentKind;
  occurredDate: string;
  signedAmountCents: number;
  reason: string;
  applied: boolean;
}

export interface FortnightlySettlementPlan {
  fortnightKey: string;
  periodStartDate: string;
  periodEndDate: string;
  fortnightLabel: string;
  canConfirm: boolean;
  blockReason: string | null;
  legacyDueHeldCount: number;
  legacyDueHeldCents: number;
  commissionEntries: Array<{
    id: string;
    commandNumber: number;
    occurredDate: string;
    serviceName: string;
    dueCents: number;
  }>;
  tipEntries: Array<{
    id: string;
    commandNumber: number;
    occurredDate: string;
    description: string;
    amountCents: number;
  }>;
  adjustments: PlannedAdjustmentApplication[];
  consumptionDeductions: PlannedConsumptionDeduction[];
  advanceDeductions: PlannedAdvanceDeduction[];
  totalCommissionCents: number;
  totalTipsCents: number;
  totalAdjustmentsCents: number;
  totalGrossRemunerationCents: number;
  totalConsumptionDeductionsCents: number;
  totalAdvanceDeductionsCents: number;
  totalDeductionsCents: number;
  totalPayoutCents: number;
  carryForwardConsumptionCents: number;
  carryForwardAdvanceCents: number;
  carryForwardDebtCents: number;
  futureAdvanceInstallmentsCents: number;
  previewDigest: string;
}

/**
 * Motor determinístico de acerto quinzenal (Plano 04J):
 *   líquido = comissões apuradas + gorjetas + ajustes compensatórios
 *             − abatimentos de consumo − parcelas de adiantamentos vencidas (<= quinzena)
 *
 * Regras invariantes:
 * 1. Lançamentos legados (isLegacyImport = true) NUNCA entram no acerto automático: são bloqueados/reportados à parte.
 * 2. Nunca gera líquido negativo: quando o total de débitos excede o disponível, amortiza FIFO
 *    (consumos abertos primeiro, depois parcelas de adiantamentos vencidas até a quinzena) e carrega o saldo
 *    remanescente para as próximas quinzenas (`carryForwardDebtCents`).
 * 3. Parcelas de adiantamentos com `targetFortnightKey > fortnightKey` não entram nesta quinzena.
 * 4. Gera `previewDigest` SHA-256 para garantir proteção otimista/versionada entre Prévia e Confirmação.
 */
export function computeFortnightlySettlementPlan(params: {
  fortnightKey: string;
  commissionEntries: SettlementCommissionInput[];
  tipEntries: SettlementTipInput[];
  openAdjustments: SettlementAdjustmentInput[];
  openConsumptionDebits: SettlementConsumptionDebitInput[];
  openAdvanceInstallments: SettlementAdvanceInstallmentInput[];
}): FortnightlySettlementPlan {
  const parsed = parseFortnightKey(params.fortnightKey);

  // 1) Separa legados retidos dos lançamentos operacionais elegíveis
  let legacyDueHeldCount = 0;
  let legacyDueHeldCents = 0;
  const eligibleCommissions: SettlementCommissionInput[] = [];

  for (const entry of params.commissionEntries) {
    if (entry.isLegacyImport) {
      if (entry.dueCents > 0) {
        legacyDueHeldCount += 1;
        legacyDueHeldCents += entry.dueCents;
      }
      continue;
    }
    if (
      entry.occurredDate >= parsed.startDate &&
      entry.occurredDate <= parsed.endDate &&
      entry.dueCents !== 0
    ) {
      eligibleCommissions.push(entry);
    }
  }
  eligibleCommissions.sort((a, b) =>
    a.occurredDate !== b.occurredDate
      ? a.occurredDate.localeCompare(b.occurredDate)
      : a.commandNumber !== b.commandNumber
        ? a.commandNumber - b.commandNumber
        : a.id.localeCompare(b.id),
  );

  // 2) Gorjetas elegíveis no período
  const eligibleTips = params.tipEntries
    .filter(
      (t) =>
        t.occurredDate >= parsed.startDate &&
        t.occurredDate <= parsed.endDate &&
        t.amountCents > 0,
    )
    .sort((a, b) =>
      a.occurredDate !== b.occurredDate
        ? a.occurredDate.localeCompare(b.occurredDate)
        : a.commandNumber !== b.commandNumber
          ? a.commandNumber - b.commandNumber
          : a.id.localeCompare(b.id),
    );

  const totalCommissionCents = eligibleCommissions.reduce(
    (sum, item) => sum + item.dueCents,
    0,
  );
  const totalTipsCents = eligibleTips.reduce(
    (sum, item) => sum + item.amountCents,
    0,
  );

  // 3) Ajustes compensatórios (até o fim da quinzena): aplica créditos primeiro; débitos manuais só se houver saldo.
  const periodAdjustments = params.openAdjustments
    .filter((adj) => adj.occurredDate <= parsed.endDate && adj.signedAmountCents !== 0)
    .sort((a, b) => {
      const aPositive = a.signedAmountCents > 0 ? 0 : 1;
      const bPositive = b.signedAmountCents > 0 ? 0 : 1;
      if (aPositive !== bPositive) return aPositive - bPositive;
      if (a.occurredDate !== b.occurredDate) {
        return a.occurredDate.localeCompare(b.occurredDate);
      }
      return a.id.localeCompare(b.id);
    });

  let runningAvailable = totalCommissionCents + totalTipsCents;
  let totalAdjustmentsCents = 0;
  let deferredManualDebitsCents = 0;
  const plannedAdjustments: PlannedAdjustmentApplication[] = [];

  for (const adj of periodAdjustments) {
    if (adj.signedAmountCents > 0) {
      runningAvailable += adj.signedAmountCents;
      totalAdjustmentsCents += adj.signedAmountCents;
      plannedAdjustments.push({ ...adj, applied: true });
    } else if (runningAvailable + adj.signedAmountCents >= 0) {
      runningAvailable += adj.signedAmountCents;
      totalAdjustmentsCents += adj.signedAmountCents;
      plannedAdjustments.push({ ...adj, applied: true });
    } else {
      deferredManualDebitsCents += Math.abs(adj.signedAmountCents);
      plannedAdjustments.push({ ...adj, applied: false });
    }
  }

  const totalGrossRemunerationCents =
    totalCommissionCents + totalTipsCents + totalAdjustmentsCents;

  // 4) Abatimentos de consumo profissional abertos até o fim da quinzena (FIFO)
  const eligibleConsumptions = params.openConsumptionDebits
    .filter(
      (d) => d.occurredDate <= parsed.endDate && d.remainingAmountCents > 0,
    )
    .sort((a, b) =>
      a.occurredDate !== b.occurredDate
        ? a.occurredDate.localeCompare(b.occurredDate)
        : a.commandNumber !== b.commandNumber
          ? a.commandNumber - b.commandNumber
          : a.id.localeCompare(b.id),
    );

  let remainingPool = Math.max(0, runningAvailable);
  const consumptionDeductions: PlannedConsumptionDeduction[] = [];
  let totalConsumptionDeductionsCents = 0;
  let carryForwardConsumptionCents = 0;

  for (const debit of eligibleConsumptions) {
    const appliedCents = Math.min(remainingPool, debit.remainingAmountCents);
    const balanceAfterCents = debit.remainingAmountCents - appliedCents;
    if (appliedCents > 0) {
      remainingPool -= appliedCents;
      totalConsumptionDeductionsCents += appliedCents;
      consumptionDeductions.push({
        consumptionDebitId: debit.id,
        commandId: debit.commandId,
        commandNumber: debit.commandNumber,
        occurredDate: debit.occurredDate,
        balanceBeforeCents: debit.remainingAmountCents,
        appliedCents,
        balanceAfterCents,
        nextStatus: balanceAfterCents === 0 ? "settled" : "partially_deducted",
      });
    }
    carryForwardConsumptionCents += balanceAfterCents;
  }

  // 5) Parcelas de adiantamento: vencidas até a quinzena (FIFO) vs futuras (excluídas)
  const dueInstallments: SettlementAdvanceInstallmentInput[] = [];
  let futureAdvanceInstallmentsCents = 0;

  for (const inst of params.openAdvanceInstallments) {
    if (inst.remainingCents <= 0) continue;
    if (compareFortnightKeys(inst.targetFortnightKey, parsed.fortnightKey) <= 0) {
      dueInstallments.push(inst);
    } else {
      futureAdvanceInstallmentsCents += inst.remainingCents;
    }
  }

  dueInstallments.sort((a, b) =>
    a.targetFortnightKey !== b.targetFortnightKey
      ? a.targetFortnightKey.localeCompare(b.targetFortnightKey)
      : a.installmentNumber !== b.installmentNumber
        ? a.installmentNumber - b.installmentNumber
        : a.id.localeCompare(b.id),
  );

  const advanceDeductions: PlannedAdvanceDeduction[] = [];
  let totalAdvanceDeductionsCents = 0;
  let carryForwardAdvanceCents = 0;

  for (const inst of dueInstallments) {
    const appliedCents = Math.min(remainingPool, inst.remainingCents);
    const balanceAfterCents = inst.remainingCents - appliedCents;
    if (appliedCents > 0) {
      remainingPool -= appliedCents;
      totalAdvanceDeductionsCents += appliedCents;
      advanceDeductions.push({
        advanceInstallmentId: inst.id,
        advanceId: inst.advanceId,
        installmentNumber: inst.installmentNumber,
        totalInstallments: inst.totalInstallments,
        targetFortnightKey: inst.targetFortnightKey,
        balanceBeforeCents: inst.remainingCents,
        appliedCents,
        balanceAfterCents,
        nextStatus: balanceAfterCents === 0 ? "settled" : "partially_deducted",
      });
    }
    carryForwardAdvanceCents += balanceAfterCents;
  }

  const totalDeductionsCents =
    totalConsumptionDeductionsCents + totalAdvanceDeductionsCents;
  const totalPayoutCents = totalGrossRemunerationCents - totalDeductionsCents;
  const carryForwardDebtCents =
    carryForwardConsumptionCents +
    carryForwardAdvanceCents +
    deferredManualDebitsCents;

  // 6) Validações de confirmação
  let canConfirm = true;
  let blockReason: string | null = null;
  const appliedAdjustments = plannedAdjustments.filter((a) => a.applied);

  if (legacyDueHeldCount > 0) {
    canConfirm = false;
    blockReason =
      "Existem comissões legadas retidas aguardando conciliação autorizada antes da liberação de acerto para este profissional.";
  } else if (totalGrossRemunerationCents < 0 || totalPayoutCents < 0) {
    canConfirm = false;
    blockReason =
      "O acerto não pode resultar em líquido negativo. Revise estornos/ajustes pendentes.";
  } else if (
    eligibleCommissions.length === 0 &&
    eligibleTips.length === 0 &&
    appliedAdjustments.length === 0
  ) {
    canConfirm = false;
    blockReason =
      carryForwardDebtCents > 0
        ? "Sem comissões, gorjetas ou créditos elegíveis nesta quinzena; os débitos permanecem em aberto para a próxima quinzena."
        : "Não há lançamentos elegíveis para acerto nesta quinzena.";
  }

  const digestPayload = {
    fortnightKey: parsed.fortnightKey,
    legacyDueHeldCount,
    legacyDueHeldCents,
    commissionEntries: eligibleCommissions.map((c) => [c.id, c.dueCents]),
    tipEntries: eligibleTips.map((t) => [t.id, t.amountCents]),
    adjustments: appliedAdjustments.map((a) => [a.id, a.signedAmountCents]),
    consumptionDeductions: consumptionDeductions.map((d) => [
      d.consumptionDebitId,
      d.balanceBeforeCents,
      d.appliedCents,
    ]),
    advanceDeductions: advanceDeductions.map((d) => [
      d.advanceInstallmentId,
      d.balanceBeforeCents,
      d.appliedCents,
    ]),
    totals: {
      totalCommissionCents,
      totalTipsCents,
      totalAdjustmentsCents,
      totalConsumptionDeductionsCents,
      totalAdvanceDeductionsCents,
      totalPayoutCents,
      carryForwardDebtCents,
    },
  };

  const previewDigest = createHash("sha256")
    .update(JSON.stringify(digestPayload))
    .digest("hex");

  return {
    fortnightKey: parsed.fortnightKey,
    periodStartDate: parsed.startDate,
    periodEndDate: parsed.endDate,
    fortnightLabel: parsed.label,
    canConfirm,
    blockReason,
    legacyDueHeldCount,
    legacyDueHeldCents,
    commissionEntries: eligibleCommissions.map((c) => ({
      id: c.id,
      commandNumber: c.commandNumber,
      occurredDate: c.occurredDate,
      serviceName: c.serviceName,
      dueCents: c.dueCents,
    })),
    tipEntries: eligibleTips.map((t) => ({
      id: t.id,
      commandNumber: t.commandNumber,
      occurredDate: t.occurredDate,
      description: t.description,
      amountCents: t.amountCents,
    })),
    adjustments: plannedAdjustments,
    consumptionDeductions,
    advanceDeductions,
    totalCommissionCents,
    totalTipsCents,
    totalAdjustmentsCents,
    totalGrossRemunerationCents,
    totalConsumptionDeductionsCents,
    totalAdvanceDeductionsCents,
    totalDeductionsCents,
    totalPayoutCents,
    carryForwardConsumptionCents,
    carryForwardAdvanceCents,
    carryForwardDebtCents,
    futureAdvanceInstallmentsCents,
    previewDigest,
  };
}

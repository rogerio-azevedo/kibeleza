import { z } from "zod";
import {
  ADVANCE_INSTALLMENT_STATUSES,
  CONSUMPTION_DEBIT_STATUSES,
  PROFESSIONAL_ADVANCE_STATUSES,
  SETTLEMENT_ADJUSTMENT_KINDS,
  SETTLEMENT_ADJUSTMENT_STATUSES,
  type AdvanceInstallmentStatus,
  type ConsumptionDebitStatus,
  type ProfessionalAdvanceStatus,
  type SettlementAdjustmentKind,
  type SettlementAdjustmentStatus,
} from "@/db/schema/professional-settlement";
import type { CommissionPayoutStatus } from "@/db/schema/commissions";

export const FORTNIGHT_KEY_REGEX = /^(\d{4})-(0[1-9]|1[0-2])-Q([12])$/;
export const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const fortnightKeySchema = z
  .string()
  .trim()
  .regex(
    FORTNIGHT_KEY_REGEX,
    "Informe uma quinzena válida no formato AAAA-MM-Q1 ou AAAA-MM-Q2.",
  );

export const createProfessionalAdvanceSchema = z.object({
  professionalProfileId: z.string().uuid("Selecione um profissional válido."),
  totalAmountCents: z
    .number()
    .int()
    .min(1, "O valor do adiantamento deve ser maior que zero.")
    .max(50_000_000, "O valor do adiantamento excede o limite permitido."),
  installmentsCount: z
    .number()
    .int()
    .min(1, "Informe ao menos 1 parcela.")
    .max(24, "O adiantamento suporta no máximo 24 quinzenas."),
  firstFortnightKey: fortnightKeySchema,
  disbursementDate: z
    .string()
    .trim()
    .regex(ISO_DATE_REGEX, "Informe a data de desembolso válida (AAAA-MM-DD)."),
  financialAccountId: z.string().uuid().optional().nullable(),
  paymentReference: z.string().trim().max(120).optional().nullable(),
  reason: z
    .string()
    .trim()
    .min(3, "Informe o motivo do adiantamento (mínimo 3 caracteres).")
    .max(240),
  idempotencyKey: z.string().trim().min(4).max(120).optional().nullable(),
});

export type CreateProfessionalAdvanceInput = z.infer<
  typeof createProfessionalAdvanceSchema
>;

export const cancelProfessionalAdvanceSchema = z.object({
  advanceId: z.string().uuid(),
  reason: z
    .string()
    .trim()
    .min(3, "Informe o motivo do cancelamento (mínimo 3 caracteres).")
    .max(240),
});

export const previewFortnightlySettlementSchema = z.object({
  professionalProfileId: z.string().uuid("Selecione um profissional válido."),
  fortnightKey: fortnightKeySchema,
});

export const confirmFortnightlySettlementSchema = z.object({
  professionalProfileId: z.string().uuid("Selecione um profissional válido."),
  fortnightKey: fortnightKeySchema,
  previewDigest: z
    .string()
    .trim()
    .min(16, "Recarregue a prévia do acerto antes de confirmar."),
  paymentReference: z.string().trim().max(120).optional().nullable(),
  notes: z.string().trim().max(400).optional().nullable(),
  idempotencyKey: z.string().trim().min(4).max(120).optional().nullable(),
});

export type ConfirmFortnightlySettlementInput = z.infer<
  typeof confirmFortnightlySettlementSchema
>;

export const reverseFortnightlySettlementSchema = z.object({
  payoutId: z.string().uuid(),
  reason: z
    .string()
    .trim()
    .min(3, "Informe o motivo do estorno do acerto (mínimo 3 caracteres).")
    .max(240),
});

export const createProfessionalSettlementAdjustmentSchema = z.object({
  professionalProfileId: z.string().uuid("Selecione um profissional válido."),
  adjustmentKind: z.enum(["manual_credit", "manual_debit"]),
  amountCents: z
    .number()
    .int()
    .min(1, "Informe um valor maior que zero.")
    .max(50_000_000),
  occurredDate: z
    .string()
    .trim()
    .regex(ISO_DATE_REGEX, "Informe uma data válida (AAAA-MM-DD)."),
  reason: z
    .string()
    .trim()
    .min(3, "Informe o motivo do ajuste (mínimo 3 caracteres).")
    .max(240),
});

export const CONSUMPTION_DEBIT_STATUS_LABELS: Record<
  ConsumptionDebitStatus,
  string
> = {
  open: "Em aberto",
  partially_deducted: "Parcialmente abatido",
  settled: "Abatido",
  reversed: "Estornado",
};

export const PROFESSIONAL_ADVANCE_STATUS_LABELS: Record<
  ProfessionalAdvanceStatus,
  string
> = {
  active: "Ativo",
  settled: "Quitado",
  cancelled: "Cancelado",
};

export const ADVANCE_INSTALLMENT_STATUS_LABELS: Record<
  AdvanceInstallmentStatus,
  string
> = {
  open: "A abater",
  partially_deducted: "Parcial",
  settled: "Abatida",
  cancelled: "Cancelada",
};

export const SETTLEMENT_ADJUSTMENT_KIND_LABELS: Record<
  SettlementAdjustmentKind,
  string
> = {
  consumption_refund_credit: "Crédito por estorno de consumo",
  manual_credit: "Crédito compensatório",
  manual_debit: "Débito compensatório",
};

export const SETTLEMENT_ADJUSTMENT_STATUS_LABELS: Record<
  SettlementAdjustmentStatus,
  string
> = {
  open: "Pendente",
  settled: "Aplicado",
  cancelled: "Cancelado",
};

export {
  ADVANCE_INSTALLMENT_STATUSES,
  CONSUMPTION_DEBIT_STATUSES,
  PROFESSIONAL_ADVANCE_STATUSES,
  SETTLEMENT_ADJUSTMENT_KINDS,
  SETTLEMENT_ADJUSTMENT_STATUSES,
};

export interface FortnightOptionDTO {
  fortnightKey: string;
  startDate: string;
  endDate: string;
  label: string;
}

export interface ConsumptionDebitItemDTO {
  id: string;
  professionalProfileId: string;
  professionalName: string;
  commandId: string;
  commandNumber: number;
  occurredDate: string;
  originalAmountCents: number;
  deductedAmountCents: number;
  remainingAmountCents: number;
  status: ConsumptionDebitStatus;
  reversalReason: string | null;
}

export interface AdvanceInstallmentItemDTO {
  id: string;
  advanceId: string;
  installmentNumber: number;
  totalInstallments: number;
  targetFortnightKey: string;
  amountCents: number;
  deductedCents: number;
  remainingCents: number;
  status: AdvanceInstallmentStatus;
}

export interface ProfessionalAdvanceItemDTO {
  id: string;
  professionalProfileId: string;
  professionalName: string;
  totalAmountCents: number;
  deductedTotalCents: number;
  remainingTotalCents: number;
  installmentsCount: number;
  firstFortnightKey: string;
  disbursementDate: string;
  financialAccountId: string | null;
  financialAccountName: string | null;
  ledgerEntryId: string | null;
  paymentReference: string | null;
  reason: string;
  status: ProfessionalAdvanceStatus;
  cancellationReason: string | null;
  canCancel: boolean;
  installments: AdvanceInstallmentItemDTO[];
}

export interface SettlementAdjustmentItemDTO {
  id: string;
  professionalProfileId: string;
  adjustmentKind: SettlementAdjustmentKind;
  signedAmountCents: number;
  status: SettlementAdjustmentStatus;
  occurredDate: string;
  reason: string;
  sourceCommandId: string | null;
  appliedPayoutId: string | null;
}

export interface FortnightlySettlementPreviewDTO {
  professionalProfileId: string;
  professionalName: string;
  fortnightKey: string;
  fortnightLabel: string;
  periodStartDate: string;
  periodEndDate: string;
  previewDigest: string;
  canConfirm: boolean;
  blockReason: string | null;
  legacyDueHeldCount: number;
  legacyDueHeldCents: number;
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
  adjustments: Array<{
    id: string;
    adjustmentKind: SettlementAdjustmentKind;
    occurredDate: string;
    signedAmountCents: number;
    reason: string;
    applied: boolean;
  }>;
  consumptionDeductions: Array<{
    consumptionDebitId: string;
    commandId: string;
    commandNumber: number;
    occurredDate: string;
    balanceBeforeCents: number;
    appliedCents: number;
    balanceAfterCents: number;
  }>;
  advanceDeductions: Array<{
    advanceInstallmentId: string;
    advanceId: string;
    installmentNumber: number;
    totalInstallments: number;
    targetFortnightKey: string;
    balanceBeforeCents: number;
    appliedCents: number;
    balanceAfterCents: number;
  }>;
}

export interface FortnightlySettlementHistoryItemDTO {
  id: string;
  professionalProfileId: string;
  professionalName: string;
  fortnightKey: string | null;
  periodStartDate: string | null;
  periodEndDate: string | null;
  totalCommissionCents: number;
  totalTipsCents: number;
  totalAdjustmentsCents: number;
  totalConsumptionDeductionsCents: number;
  totalAdvanceDeductionsCents: number;
  carryForwardDebtCents: number;
  totalPayoutCents: number;
  status: CommissionPayoutStatus;
  paymentReference: string | null;
  notes: string | null;
  reversalReason: string | null;
  paidAt: string;
  reversedAt: string | null;
  deductionsCount: number;
}

export interface ProfessionalSettlementWorkspaceDTO {
  defaultFortnightKey: string;
  fortnightOptions: FortnightOptionDTO[];
  professionals: Array<{ id: string; name: string }>;
  financialAccounts: Array<{
    id: string;
    name: string;
    accountType: string;
  }>;
  openConsumptionDebits: ConsumptionDebitItemDTO[];
  advances: ProfessionalAdvanceItemDTO[];
  openAdjustments: SettlementAdjustmentItemDTO[];
  settlementHistory: FortnightlySettlementHistoryItemDTO[];
}

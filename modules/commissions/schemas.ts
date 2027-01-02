import { z } from "zod";
import type { CommercialConditionMode } from "@/db/schema/commercial-conditions";
import {
  COMMISSION_CALCULATION_BASES,
  COMMISSION_ENTRY_KINDS,
  COMMISSION_ENTRY_STATUSES,
  COMMISSION_RECOGNITION_POLICIES,
  COMMISSION_RULE_KINDS,
  COMMISSION_RULE_SCOPES,
  type CommissionCalculationBase,
  type CommissionEntryKind,
  type CommissionEntryStatus,
  type CommissionRecognitionPolicy,
  type CommissionRuleKind,
  type CommissionRuleScope,
  type CommissionRuleSnapshotKind,
  type CommissionRuleSnapshotScope,
  type TipEntryKind,
  type TipEntryStatus,
} from "@/db/schema/commissions";

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

export const COMMISSION_CALCULATION_BASE_LABELS: Record<
  CommissionCalculationBase,
  string
> = {
  net_service: "Base líquida do serviço (após descontos, sem gorjeta/taxas)",
  gross_service: "Base bruta do serviço (antes de descontos)",
  net_after_fees: "Base líquida após descontos e rateio de taxas de pagamento",
};

export const COMMISSION_RECOGNITION_POLICY_LABELS: Record<
  CommissionRecognitionPolicy,
  string
> = {
  on_close: "No fechamento da comanda (devida imediatamente)",
  on_settlement:
    "No efetivo recebimento (prevista até quitação das parcelas/recebíveis)",
};

export const COMMISSION_RULE_SCOPE_LABELS: Record<
  CommissionRuleSnapshotScope,
  string
> = {
  professional_service: "Exceção profissional + serviço",
  service_default: "Padrão do serviço",
  professional_default: "Padrão do profissional",
  organization_default: "Padrão do salão",
  package_paid_session: "Sessão de pacote pré-pago",
  unconfigured: "Não configurada",
};

export const COMMISSION_RULE_KIND_LABELS: Record<
  CommissionRuleSnapshotKind,
  string
> = {
  none: "Sem comissão (0% explícito)",
  percentage: "Percentual",
  fixed: "Valor fixo por unidade",
  unconfigured: "Não configurada",
};

export const COMMISSION_ENTRY_STATUS_LABELS: Record<
  CommissionEntryStatus,
  string
> = {
  forecast: "Prevista",
  due: "Devida",
  settled: "Liquidada",
  adjusted: "Ajustada",
  reversed: "Estornada",
  legacy_pending_reconciliation: "Legado (aguardando conciliação)",
};

export const COMMISSION_ENTRY_KIND_LABELS: Record<
  CommissionEntryKind,
  string
> = {
  original: "Apuração original",
  adjustment: "Ajuste compensatório",
  reversal: "Estorno compensatório",
};

export const TIP_ENTRY_STATUS_LABELS: Record<TipEntryStatus, string> = {
  due: "A repassar",
  settled: "Repassada",
  reversed: "Estornada",
};

export const updateCommissionSettingsSchema = z.object({
  calculationBase: z.enum(COMMISSION_CALCULATION_BASES),
  recognitionPolicy: z.enum(COMMISSION_RECOGNITION_POLICIES),
  expectedVersion: z.number().int().min(1).optional(),
});

export const createCommissionRuleSchema = z
  .object({
    scopeType: z.enum(COMMISSION_RULE_SCOPES),
    locationScope: z.enum(["all_locations", "current_location"]).default("all_locations"),
    serviceId: z.string().uuid().nullable().optional(),
    professionalProfileId: z.string().uuid().nullable().optional(),
    ruleKind: z.enum(COMMISSION_RULE_KINDS),
    rateBps: z.number().int().min(0).max(10_000).nullable().optional(),
    fixedCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
    calculationBaseOverride: z
      .enum(COMMISSION_CALCULATION_BASES)
      .nullable()
      .optional(),
    effectiveFrom: z.string().regex(isoDateRegex, "Data inicial inválida."),
    effectiveUntil: z
      .string()
      .regex(isoDateRegex, "Data final inválida.")
      .nullable()
      .optional(),
    notes: z.string().trim().max(300).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.scopeType === "service_default" && !data.serviceId) {
      ctx.addIssue({
        code: "custom",
        path: ["serviceId"],
        message: "Informe o serviço para regra padrão do serviço.",
      });
    }
    if (data.scopeType === "professional_default" && !data.professionalProfileId) {
      ctx.addIssue({
        code: "custom",
        path: ["professionalProfileId"],
        message: "Informe o profissional para regra padrão do profissional.",
      });
    }
    if (
      data.scopeType === "professional_service" &&
      (!data.serviceId || !data.professionalProfileId)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["professionalProfileId"],
        message: "Informe profissional e serviço para regra específica.",
      });
    }
    if (data.ruleKind === "percentage" && (data.rateBps === null || data.rateBps === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["rateBps"],
        message: "Informe o percentual da comissão.",
      });
    }
    if (data.ruleKind === "fixed" && (data.fixedCents === null || data.fixedCents === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["fixedCents"],
        message: "Informe o valor fixo da comissão em centavos.",
      });
    }
    if (data.effectiveUntil && data.effectiveUntil < data.effectiveFrom) {
      ctx.addIssue({
        code: "custom",
        path: ["effectiveUntil"],
        message: "A data final de vigência não pode ser anterior à data inicial.",
      });
    }
  });

export const updateCommissionRuleSchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    ruleKind: z.enum(COMMISSION_RULE_KINDS).optional(),
    rateBps: z.number().int().min(0).max(10_000).nullable().optional(),
    fixedCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
    calculationBaseOverride: z
      .enum(COMMISSION_CALCULATION_BASES)
      .nullable()
      .optional(),
    effectiveFrom: z.string().regex(isoDateRegex).optional(),
    effectiveUntil: z.string().regex(isoDateRegex).nullable().optional(),
    status: z.enum(["active", "inactive"]).optional(),
    notes: z.string().trim().max(300).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.effectiveFrom &&
      data.effectiveUntil &&
      data.effectiveUntil < data.effectiveFrom
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["effectiveUntil"],
        message: "A data final de vigência não pode ser anterior à data inicial.",
      });
    }
  });

export const adjustCommissionEntrySchema = z.object({
  deltaCents: z
    .number()
    .int()
    .min(-100_000_000)
    .max(100_000_000)
    .refine((v) => v !== 0, "O ajuste deve ser diferente de zero."),
  reason: z
    .string()
    .trim()
    .min(3, "Informe o motivo do ajuste (mínimo 3 caracteres).")
    .max(300),
});

export const payoutExpectationSchema = z.object({
  id: z.string().uuid(),
  amountCents: z.number().int().min(-2_147_483_648).max(2_147_483_647),
  version: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export type PayoutExpectation = z.infer<typeof payoutExpectationSchema>;

export const createCommissionPayoutSchema = z.object({
  professionalProfileId: z.string().uuid(),
  entryIds: z.array(z.string().uuid()).max(1000).default([]),
  tipIds: z.array(z.string().uuid()).max(1000).default([]),
  // Opcionais apenas na decodificação para devolver 409 amigável a clientes antigos;
  // o serviço exige expectativas completas antes de qualquer repasse.
  expectedEntries: z.array(payoutExpectationSchema).max(1000).optional(),
  expectedTips: z.array(payoutExpectationSchema).max(1000).optional(),
  paymentReference: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(300).nullable().optional(),
});

export type CommissionSettingsDTO = {
  id: string | null;
  calculationBase: CommissionCalculationBase;
  recognitionPolicy: CommissionRecognitionPolicy;
  version: number;
  isDefaultProposal: boolean;
};

export type CommissionRuleDTO = {
  id: string;
  scopeType: CommissionRuleScope;
  locationId: string | null;
  locationName: string | null;
  serviceId: string | null;
  serviceName: string | null;
  professionalProfileId: string | null;
  professionalName: string | null;
  ruleKind: CommissionRuleKind;
  rateBps: number | null;
  fixedCents: number | null;
  calculationBaseOverride: CommissionCalculationBase | null;
  effectiveFrom: string;
  effectiveUntil: string | null;
  status: "active" | "inactive";
  notes: string | null;
  version: number;
  updatedAt: string;
};

export type CommissionEntryDTO = {
  id: string;
  payoutVersion: string;
  commandId: string;
  commandNumber: number;
  /** Contexto da comanda, disponível somente na consulta gerencial. */
  consumer?: { kind: "customer" | "professional_consumption"; name: string | null };
  commandItemId: string;
  professionalProfileId: string;
  professionalName: string;
  serviceId: string | null;
  serviceName: string;
  entryKind: CommissionEntryKind;
  referenceEntryId: string | null;
  payoutId: string | null;
  quantity: number;
  grossServiceCents: number;
  itemDiscountCents: number;
  globalDiscountShareCents: number;
  paymentFeeShareCents: number;
  calculationBaseCents: number;
  calculationBasePolicy: CommissionCalculationBase;
  ruleId: string | null;
  ruleScopeSnapshot: CommissionRuleSnapshotScope;
  ruleKindSnapshot: CommissionRuleSnapshotKind;
  rateBpsSnapshot: number | null;
  fixedCentsSnapshot: number | null;
  ruleEffectiveFromSnapshot: string | null;
  ruleEffectiveUntilSnapshot: string | null;
  recognitionPolicySnapshot: CommissionRecognitionPolicy;
  unconfigured: boolean;
  commercialConditionMode?: CommercialConditionMode;
  commercialDiscountBpsSnapshot?: number;
  commercialCommissionOnlySnapshot?: boolean;
  commercialOriginalCommissionCents?: number | null;
  commercialEffectiveCommissionBps?: number | null;
  commercialSalonShareCents?: number | null;
  commissionCents: number;
  forecastCents: number;
  dueCents: number;
  status: CommissionEntryStatus;
  occurredDate: string;
  closedAt: string;
  reason: string | null;
  legacyDeclaredPaid?: boolean;
  legacyHeldForDeduction?: boolean;
};

export type TipPayoutEntryDTO = {
  id: string;
  payoutVersion: string;
  commandId: string;
  commandNumber: number;
  commandItemId: string;
  professionalProfileId: string;
  professionalName: string;
  description: string;
  entryKind: TipEntryKind;
  referenceTipId: string | null;
  amountCents: number;
  status: TipEntryStatus;
  payoutId: string | null;
  occurredDate: string;
  reason: string | null;
};

export type CommissionPayoutDTO = {
  id: string;
  professionalProfileId: string;
  professionalName: string;
  totalCommissionCents: number;
  totalTipsCents: number;
  totalPayoutCents: number;
  paymentReference: string | null;
  notes: string | null;
  paidAt: string;
  recordedByName: string | null;
};

export type CommissionProfessionalSummaryDTO = {
  professionalProfileId: string;
  isActiveInUnit: boolean;
  professionalName: string;
  servicesCount: number;
  unconfiguredCount: number;
  grossBaseCents: number;
  commissionNetCents: number;
  forecastCents: number;
  duePendingCents: number;
  settledCents: number;
  reversedNetCents: number;
  legacyPendingCents: number;
  legacyPendingCount: number;
  legacyDueHeldCents?: number;
  /** Preview for a complete fortnight (confirmed deductions + eligible open balances). */
  settlementSummary?: {
    consumptionCents: number;
    /** Abatimentos de ajustes negativos, além do consumo. */
    adjustmentDebitCents?: number;
    advanceCents: number;
    netCents: number;
    otherCreditsCents?: number;
  };
  payableEntryCount: number;
  payableTipCount: number;
  tipsDueCents: number;
  tipsSettledCents: number;
};

export type CommissionReportPageDTO = {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};

export type CommissionsReportDTO = {
  periodOptions: { current: { startDate: string; endDate: string }; previous: { startDate: string; endDate: string } };
  periodWarning: string | null;
  mode: "all" | "own";
  settings: CommissionSettingsDTO;
  canManageRules: boolean;
  canManagePayouts: boolean;
  canAdjust: boolean;
  filters: {
    period: "current" | "previous" | "custom";
    startDate: string;
    endDate: string;
    professionalProfileId: string | null;
    serviceId: string | null;
    status: CommissionEntryStatus | "all";
  };
  totals: {
    totalBaseCents: number;
    totalCommissionNetCents: number;
    totalForecastCents: number;
    totalDuePendingCents: number;
    totalSettledCents: number;
    totalLegacyPendingCents: number;
    legacyPendingCount: number;
    totalTipsDueCents: number;
    totalTipsSettledCents: number;
    unconfiguredCount: number;
  };
  byProfessional: CommissionProfessionalSummaryDTO[];
  pagination: { entries: CommissionReportPageDTO; tips: CommissionReportPageDTO };
  entries: CommissionEntryDTO[];
  tips: TipPayoutEntryDTO[];
  payouts: CommissionPayoutDTO[];
  rules: CommissionRuleDTO[];
  professionals: Array<{ id: string; displayName: string; isActiveInUnit: boolean }>;
  services: Array<{ id: string; name: string; priceCents: number | null }>;
};

export const COMMISSION_ENTRY_STATUS_LIST = COMMISSION_ENTRY_STATUSES;
export const COMMISSION_ENTRY_KIND_LIST = COMMISSION_ENTRY_KINDS;

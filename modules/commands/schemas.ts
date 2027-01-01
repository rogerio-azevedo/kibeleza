import { z } from "zod";
import {
  COMMAND_KINDS,
  type CommandFinancialStatus,
  type CommandHistoryEventType,
  type CommandItemOrigin,
  type CommandItemStatus,
  type CommandItemType,
  type CommandKind,
  type CommandOrigin,
  type CommandStatus,
  type ConsumptionSettlementMode,
} from "@/db/schema/commands";
import type {
  CommercialConditionMode,
  CommercialPricingSnapshot,
} from "@/db/schema/commercial-conditions";
import type { PersonStatus } from "@/db/schema/people";
import { parseMoneyReaisToCents } from "@/lib/money";

export const COMMAND_STATUS_LABELS: Record<CommandStatus, string> = {
  open: "Aberta",
  ready_for_payment: "Pronta para receber",
  closed: "Encerrada",
  cancelled: "Cancelada",
};

export type CommandDisplayStatus = CommandStatus | "refunded";
export const COMMAND_DISPLAY_STATUS_LABELS: Record<CommandDisplayStatus, string> = {
  ...COMMAND_STATUS_LABELS,
  refunded: "Estornada",
};
export function getCommandDisplayStatus(command: { status: CommandStatus; financialStatus: CommandFinancialStatus }): CommandDisplayStatus {
  return command.status === "closed" && command.financialStatus === "refunded" ? "refunded" : command.status;
}

export const COMMAND_FINANCIAL_STATUS_LABELS: Record<
  CommandFinancialStatus,
  string
> = {
  pending: "A receber / pendente",
  partially_settled: "Parcialmente liquidada",
  settled: "Quitada",
  refunded: "Estornada",
};

export const COMMAND_ORIGIN_LABELS: Record<CommandOrigin, string> = {
  appointment: "Agenda",
  walk_in: "Avulsa",
};

export const COMMAND_ITEM_TYPE_LABELS: Record<CommandItemType, string> = {
  service: "Serviço",
  product: "Produto",
  tip: "Gorjeta",
};

const optionalTrimmed = (max: number) =>
  z
    .string()
    .optional()
    .nullable()
    .transform((v) => {
      if (v === undefined || v === null) return null;
      const t = v.trim();
      return t.length > 0 ? t : null;
    })
    .refine((v) => v === null || v.length <= max, {
      message: `Informe no máximo ${max} caracteres.`,
    });

const requiredMoneyCentsSchema = z
  .union([z.number(), z.string()])
  .transform((val, ctx) => {
    if (typeof val === "number") {
      if (!Number.isInteger(val) || val < 0 || val > 100_000_000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Informe um valor monetário inteiro válido em centavos.",
        });
        return z.NEVER;
      }
      return val;
    }
    const parsed = parseMoneyReaisToCents(val);
    if (parsed === null || Number.isNaN(parsed)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Informe um valor válido em reais (ex.: 85,00).",
      });
      return z.NEVER;
    }
    return parsed;
  });

const optionalMoneyCentsSchema = z
  .union([z.number(), z.string(), z.null()])
  .optional()
  .transform((val, ctx) => {
    if (val === undefined) return undefined;
    if (val === null || val === "") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "O preço não pode ser nulo ou vazio.",
      });
      return z.NEVER;
    }
    if (typeof val === "number") {
      if (!Number.isInteger(val) || val < 0 || val > 100_000_000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Informe um valor monetário inteiro válido em centavos.",
        });
        return z.NEVER;
      }
      return val;
    }
    const parsed = parseMoneyReaisToCents(val);
    if (parsed === null || Number.isNaN(parsed)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Informe um valor válido em reais (ex.: 85,00).",
      });
      return z.NEVER;
    }
    return parsed;
  });

const discountCentsSchema = z
  .union([z.number(), z.string(), z.null()])
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val === null || val === "") return 0;
    if (typeof val === "number") {
      if (!Number.isInteger(val) || val < 0 || val > 100_000_000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Informe um desconto válido em centavos (não negativo).",
        });
        return z.NEVER;
      }
      return val;
    }
    const parsed = parseMoneyReaisToCents(val);
    if (parsed === null || Number.isNaN(parsed)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Informe um desconto válido em reais (ex.: 10,00).",
      });
      return z.NEVER;
    }
    return parsed;
  });

export const createProductSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Informe o nome do produto (mínimo 2 caracteres).")
    .max(120, "Informe no máximo 120 caracteres."),
  sku: optionalTrimmed(40),
  description: optionalTrimmed(400),
  priceCents: requiredMoneyCentsSchema,
});

export const updateProductSchema = z.object({
  expectedVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão do produto inválida."),
  name: z
    .string()
    .trim()
    .min(2, "Informe o nome do produto (mínimo 2 caracteres).")
    .max(120, "Informe no máximo 120 caracteres."),
  sku: optionalTrimmed(40),
  description: optionalTrimmed(400),
  priceCents: requiredMoneyCentsSchema,
  status: z
    .enum(["active", "inactive"] as const satisfies readonly PersonStatus[])
    .optional(),
});

export const openCommandSchema = z
  .object({
    commandKind: z.enum(COMMAND_KINDS).optional(),
    customerProfileId: z
      .string()
      .optional()
      .nullable()
      .transform((v) => (v && v.trim() ? v.trim() : null))
      .refine(
        (v) => v === null || z.string().uuid().safeParse(v).success,
        "Selecione um cliente válido.",
      ),
    consumerProfessionalProfileId: z
      .string()
      .optional()
      .nullable()
      .transform((v) => (v && v.trim() ? v.trim() : null))
      .refine(
        (v) => v === null || z.string().uuid().safeParse(v).success,
        "Selecione um profissional consumidor válido.",
      ),
    appointmentIds: z
      .array(z.string().uuid("Agendamento inválido."))
      .max(20, "Selecione no máximo 20 agendamentos por vez.")
      .optional()
      .default([]),
    notes: optionalTrimmed(500),
    idempotencyKey: optionalTrimmed(120),
    confirmLegacyCutover: z.boolean().optional().default(false),
    packageAppointmentApprovalId:z.string().uuid().optional().nullable(),
  })
  .superRefine((data, ctx) => {
    if (data.customerProfileId && data.consumerProfessionalProfileId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Informe cliente OU profissional consumidor, nunca ambos simultaneamente.",
      });
    }
    if (
      data.customerProfileId === null &&
      data.consumerProfessionalProfileId === null &&
      data.appointmentIds.length === 0
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Selecione um cliente, um profissional consumidor ou ao menos um agendamento.",
      });
    }
    if (
      data.commandKind === "professional_consumption" &&
      data.customerProfileId !== null
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Comanda de consumo profissional não aceita cliente vinculado.",
      });
    }
    if (
      data.commandKind === "customer" &&
      data.consumerProfessionalProfileId !== null
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Comanda de cliente não aceita profissional consumidor vinculado.",
      });
    }
  });

export const linkAppointmentsSchema = z.object({
  expectedVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão da comanda inválida."),
  appointmentIds: z
    .array(z.string().uuid("Agendamento inválido."))
    .min(1, "Selecione ao menos um agendamento para agrupar.")
    .max(20, "Selecione no máximo 20 agendamentos por vez."),
});

export const addCommandItemSchema = z.discriminatedUnion("itemType", [
  z.object({
    expectedVersion: z.coerce
      .number()
      .int()
      .min(1, "Versão da comanda inválida."),
    itemType: z.literal("service"),
    serviceId: z.string().uuid("Selecione um serviço válido."),
    professionalProfileId: z
      .string()
      .uuid("Selecione um profissional habilitado válido."),
    quantity: z.coerce
      .number()
      .int("Informe quantidade inteira.")
      .min(1, "Quantidade mínima é 1.")
      .max(100, "Quantidade máxima é 100.")
      .optional()
      .default(1),
    unitPriceCents: optionalMoneyCentsSchema,
    priceOverrideReason: optionalTrimmed(240),
    discountCents: discountCentsSchema,
    discountReason: optionalTrimmed(240),
    servicePerformed: z.boolean().optional().default(true),
    notes: optionalTrimmed(300),
  }),
  z.object({
    expectedVersion: z.coerce
      .number()
      .int()
      .min(1, "Versão da comanda inválida."),
    itemType: z.literal("product"),
    productId: z.string().uuid("Selecione um produto válido."),
    professionalProfileId: z
      .string()
      .optional()
      .nullable()
      .transform((v) => (v && v.trim() ? v.trim() : null))
      .refine(
        (v) => v === null || z.string().uuid().safeParse(v).success,
        "Selecione um profissional válido.",
      ),
    quantity: z.coerce
      .number()
      .int("Informe quantidade inteira.")
      .min(1, "Quantidade mínima é 1.")
      .max(100, "Quantidade máxima é 100.")
      .optional()
      .default(1),
    unitPriceCents: optionalMoneyCentsSchema,
    priceOverrideReason: optionalTrimmed(240),
    discountCents: discountCentsSchema,
    discountReason: optionalTrimmed(240),
    notes: optionalTrimmed(300),
  }),
  z.object({
    expectedVersion: z.coerce
      .number()
      .int()
      .min(1, "Versão da comanda inválida."),
    itemType: z.literal("tip"),
    professionalProfileId: z
      .string()
      .uuid("Selecione o profissional beneficiário da gorjeta."),
    unitPriceCents: requiredMoneyCentsSchema.refine(
      (v) => v > 0,
      "O valor da gorjeta deve ser maior que zero.",
    ),
    description: optionalTrimmed(120),
    notes: optionalTrimmed(300),
  }),
]);

export const updateCommandItemSchema = z.object({
  expectedVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão da comanda inválida."),
  quantity: z.coerce
    .number()
    .int("Informe quantidade inteira.")
    .min(1, "Quantidade mínima é 1.")
    .max(100, "Quantidade máxima é 100.")
    .optional(),
  unitPriceCents: optionalMoneyCentsSchema,
  priceOverrideReason: optionalTrimmed(240),
  professionalProfileId: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v === undefined ? undefined : v && v.trim() ? v.trim() : null))
    .refine(
      (v) => v === undefined || v === null || z.string().uuid().safeParse(v).success,
      "Profissional inválido.",
    ),
  professionalChangeReason: optionalTrimmed(240),
  discountCents: z
    .union([z.number(), z.string()])
    .optional()
    .transform((val, ctx) => {
      if (val === undefined) return undefined;
      if (typeof val === "number") {
        if (!Number.isInteger(val) || val < 0 || val > 100_000_000) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Desconto inválido.",
          });
          return z.NEVER;
        }
        return val;
      }
      const parsed = parseMoneyReaisToCents(val);
      if (parsed === null || Number.isNaN(parsed)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Informe um desconto válido em reais.",
        });
        return z.NEVER;
      }
      return parsed;
    }),
  discountReason: optionalTrimmed(240),
  servicePerformed: z.boolean().optional(),
  notes: optionalTrimmed(300),
});

export const removeCommandItemSchema = z.object({
  expectedVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão da comanda inválida."),
  reason: z
    .string()
    .trim()
    .min(3, "Informe o motivo da remoção (mínimo 3 caracteres).")
    .max(240, "Informe no máximo 240 caracteres."),
});

export const updateGlobalDiscountSchema = z.object({
  expectedVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão da comanda inválida."),
  globalDiscountCents: requiredMoneyCentsSchema,
  reason: optionalTrimmed(240),
});

export const updateCommandNotesSchema = z.object({
  expectedVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão da comanda inválida."),
  notes: optionalTrimmed(500),
});

export const transitionCommandStatusSchema = z.object({
  expectedVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão da comanda inválida."),
  status: z.enum(["open", "ready_for_payment", "cancelled"] as const),
  reason: optionalTrimmed(240),
});

export const uuidParamSchema = z.string().uuid();

export type ProductDTO = {
  id: string;
  sku: string | null;
  barcode?: string | null;
  brand?: string | null;
  name: string;
  description: string | null;
  purpose?: "resale" | "internal_consumption" | "both";
  stockUnit?: "un" | "fr" | "cx" | "ml" | "l" | "g" | "kg";
  consumptionUnit?: "un" | "fr" | "cx" | "ml" | "l" | "g" | "kg";
  conversionFactorMilli?: number;
  priceCents: number;
  availableQtyMilli?: number;
  minimumQtyMilli?: number;
  belowMinimum?: boolean;
  status: PersonStatus;
  version: number;
};

export type CommandItemDTO = {
  id: string;
  itemType: CommandItemType;
  originType: CommandItemOrigin;
  status: CommandItemStatus;
  appointmentId: string | null;
  appointmentDateIso: string | null;
  appointmentStartMinute: number | null;
  appointmentStatus: string | null;
  serviceId: string | null;
  productId: string | null;
  professionalProfileId: string | null;
  descriptionSnapshot: string;
  professionalNameSnapshot: string | null;
  quantity: number;
  catalogUnitPriceCents: number | null;
  unitPriceCents: number;
  priceOverrideReason: string | null;
  grossAmountCents: number;
  discountCents: number;
  discountReason: string | null;
  netAmountCents: number;
  specialPricingApplied?: boolean;
  specialPricingLabel?: string;
  commercialSplit?: {
    mode: CommercialConditionMode;
    permanentDiscountBps: number;
    originalCents: number | null;
    executorCents: number | null;
    effectiveBps: number | null;
    salonShareCents: number | null;
    pricingSnapshot?: CommercialPricingSnapshot | null;
  };
  servicePerformed: boolean;
  notes: string | null;
  removalReason: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CommandHistoryEventDTO = {
  id: string;
  eventType: CommandHistoryEventType;
  actorName: string | null;
  reason: string | null;
  summary: string;
  beforeSnapshot: Record<string, unknown> | null;
  afterSnapshot: Record<string, unknown> | null;
  createdAt: string;
};

export type GroupableAppointmentDTO = {
  id: string;
  dateIso: string;
  startMinute: number;
  endMinute: number;
  serviceId: string;
  serviceNameSnapshot: string;
  professionalProfileId: string;
  professionalDisplayName: string;
  priceCentsSnapshot: number | null;
  status: string;
};

export type CommandSummaryDTO = {
  id: string;
  commandNumber: number;
  commandKind?: CommandKind;
  isLegacyImport?: boolean;
  legacyCommandCode?: string | null;
  fiscalCutoverHold?: boolean;
  locationId: string;
  locationName: string;
  customerProfileId: string | null;
  consumerProfessionalProfileId?: string | null;
  consumptionSettlementMode?: ConsumptionSettlementMode;
  customerName: string;
  customerPhoneDisplay: string | null;
  originType: CommandOrigin;
  status: CommandStatus;
  financialStatus: CommandFinancialStatus;
  openedAt: string;
  readyAt: string | null;
  closedAt: string | null;
  cancelledAt: string | null;
  attendantName: string | null;
  activeItemsCount: number;
  unperformedServicesCount: number;
  professionalNames: string[];
  subtotalServicesCents: number;
  subtotalProductsCents: number;
  subtotalTipsCents: number;
  itemDiscountsCents: number;
  globalDiscountCents: number;
  globalSurchargeCents?: number;
  grossSubtotalCents: number;
  totalDiscountCents: number;
  netTotalCents: number;
  version: number;
};

export type CommandListFilters = {
  search?: string | null;
  status?: CommandDisplayStatus | "all" | null;
  commandKind?: CommandKind | "all" | null;
  dateIso?: string | null;
  dateFrom?: string | null;
  dateTo?: string | null;
  professionalProfileId?: string | null;
};

export type CommandListPageDTO = {
  items: CommandSummaryDTO[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  counts: Record<CommandDisplayStatus | "all", number>;
  professionalOptions: { professionalProfileId: string; displayName: string }[];
};

export type CommandDetailDTO = CommandSummaryDTO & {
  organizationName: string;
  locationTimezone: string;
  notes: string | null;
  globalDiscountReason: string | null;
  cancellationReason: string | null;
  refundReason: string | null;
  refundedAt: string | null;
  discountableSubtotalCents: number;
  items: CommandItemDTO[];
  removedItems: CommandItemDTO[];
  history: CommandHistoryEventDTO[];
  groupableAppointments: GroupableAppointmentDTO[];
  consumerCommercialCondition?: {
    active: boolean;
    permanentDiscountBps: number;
    version: number;
    label: string;
  };
  commercialRevalidationRequired?: boolean;
  commercialRevalidationMessage?: string;
  canViewCommercialSplit?: boolean;
  permissions: {
    canManage: boolean;
    canDiscount: boolean;
    canCancel: boolean;
    canClose: boolean;
    canRefund: boolean;
  };
};

/**
 * Projeção mínima para profissionais autorizados com `commands:view_own`.
 * Nunca expõe descontos globais, outros profissionais, dados financeiros do caixa ou remuneração.
 */
export type OwnCommandItemDTO = {
  id: string;
  commandId: string;
  commandNumber: number;
  commandStatus: CommandStatus;
  openedAt: string;
  customerName: string;
  itemType: CommandItemType;
  descriptionSnapshot: string;
  quantity: number;
  servicePerformed: boolean;
};

export type LinkedCommandBadgeDTO = {
  id: string;
  commandNumber: number;
  status: CommandStatus;
};

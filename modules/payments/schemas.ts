import { z } from "zod";
import {
  PAYMENT_METHOD_TYPES,
  type CommandPaymentStatus,
  type PaymentInstallmentStatus,
  type PaymentMethodType,
} from "@/db/schema/payments";
import type { FinancialAccountType } from "@/db/schema/finance";
import type { PersonStatus } from "@/db/schema/people";
import { parseMoneyReaisToCents, parsePercentToBps } from "@/lib/money";
import { isValidIsoDateString } from "@/lib/time-slots";

export const PAYMENT_METHOD_TYPE_LABELS: Record<PaymentMethodType, string> = {
  cash: "Dinheiro",
  pix: "PIX",
  debit_card: "Cartão de débito",
  credit_card: "Cartão de crédito",
  bank_transfer: "Transferência bancária",
  credit_receivable: "Pagamento a prazo (conta a receber)",
  other: "Outros",
};

export const COMMAND_PAYMENT_STATUS_LABELS: Record<CommandPaymentStatus, string> = {
  staged: "Lançado (aguardando fechamento)",
  confirmed: "Confirmado no fechamento",
  reversed: "Estornado",
  voided: "Removido antes do fechamento",
};

export const PAYMENT_INSTALLMENT_STATUS_LABELS: Record<
  PaymentInstallmentStatus,
  string
> = {
  planned: "Prevista",
  receivable: "A receber",
  settled: "Liquidada",
  reversed: "Estornada",
};

export const DEFAULT_CARD_BRANDS = [
  "Visa",
  "Mastercard",
  "Elo",
  "Amex",
  "Hipercard",
] as const;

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

const requiredPositiveCentsSchema = z
  .union([z.number(), z.string()])
  .transform((val, ctx) => {
    if (typeof val === "number") {
      if (!Number.isInteger(val) || val <= 0 || val > 100_000_000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Informe um valor maior que zero em centavos.",
        });
        return z.NEVER;
      }
      return val;
    }
    const parsed = parseMoneyReaisToCents(val);
    if (parsed === null || Number.isNaN(parsed) || parsed <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Informe um valor válido maior que zero (ex.: 90,00).",
      });
      return z.NEVER;
    }
    return parsed;
  });

const optionalPositiveCentsSchema = z
  .union([z.number(), z.string(), z.null()])
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val === null || val === "") return undefined;
    if (typeof val === "number") {
      if (!Number.isInteger(val) || val <= 0 || val > 100_000_000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Valor recebido inválido.",
        });
        return z.NEVER;
      }
      return val;
    }
    const parsed = parseMoneyReaisToCents(val);
    if (parsed === null || Number.isNaN(parsed) || parsed <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Informe um valor recebido válido em reais.",
      });
      return z.NEVER;
    }
    return parsed;
  });

const requiredFeeBpsSchema = z
  .union([z.number(), z.string()])
  .transform((val, ctx) => {
    if (typeof val === "number") {
      if (!Number.isInteger(val) || val < 0 || val > 10_000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Informe uma taxa válida entre 0% e 100%.",
        });
        return z.NEVER;
      }
      return val;
    }
    const parsed = parsePercentToBps(val);
    if (parsed === null || Number.isNaN(parsed)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Informe uma taxa percentual válida (ex.: 2,49).",
      });
      return z.NEVER;
    }
    return parsed;
  });

const optionalIsoDateSchema = z
  .string()
  .optional()
  .nullable()
  .transform((v) => (v && v.trim() ? v.trim() : null))
  .refine(
    (v) => v === null || isValidIsoDateString(v),
    "Informe uma data válida (AAAA-MM-DD).",
  );

/**
 * Bloqueia números de cartão (PAN 13..19 dígitos) em referências externas/notas.
 */
export function containsPotentialCardPan(raw: string | null): boolean {
  if (!raw) return false;
  const digitRuns = raw.match(/(?:\d[\s-]?){13,19}/g);
  if (!digitRuns) return false;
  return digitRuns.some((run) => {
    const digits = run.replace(/\D+/g, "");
    return digits.length >= 13 && digits.length <= 19;
  });
}

export const createPaymentMethodSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Informe o nome de exibição do meio (mínimo 2 caracteres).")
      .max(80, "Informe no máximo 80 caracteres."),
    methodType: z.enum(PAYMENT_METHOD_TYPES),
    destinationLabel: z
      .string()
      .trim()
      .min(2, "Informe o destino/conta do recebimento.")
      .max(100, "Informe no máximo 100 caracteres.")
      .optional(),
    destinationAccountId: z.string().uuid("Conta de destino inválida.").nullable().optional(),
    requiresOpenCashSession: z.boolean().optional(),
    allowedBrands: z
      .array(z.string().trim().min(1).max(40))
      .max(15)
      .optional()
      .default([]),
    maxInstallments: z.coerce
      .number()
      .int("Informe o máximo de parcelas como número inteiro.")
      .min(1, "Mínimo de 1 parcela.")
      .max(24, "Máximo de 24 parcelas.")
      .optional()
      .default(1),
    defaultSettlementDays: z.coerce
      .number()
      .int("Informe o prazo de liquidação em dias inteiros.")
      .min(0, "Prazo mínimo é 0 dias.")
      .max(365, "Prazo máximo é 365 dias.")
      .optional()
      .default(0),
    defaultFeeBps: requiredFeeBpsSchema.optional().default(0),
    sortOrder: z.coerce.number().int().min(0).max(999).optional().default(0),
    effectiveFrom: optionalIsoDateSchema,
    effectiveUntil: optionalIsoDateSchema,
  })
  .superRefine((data, ctx) => {
    const isCard =
      data.methodType === "debit_card" || data.methodType === "credit_card";
    if (!isCard && data.allowedBrands.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Bandeiras só podem ser configuradas para cartões.",
      });
    }
    const allowsInstallments =
      data.methodType === "credit_card" ||
      data.methodType === "credit_receivable";
    if (!allowsInstallments && data.maxInstallments > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Parcelamento acima de 1x só é permitido para cartão de crédito ou pagamento a prazo.",
      });
    }
    if (
      data.effectiveFrom &&
      data.effectiveUntil &&
      data.effectiveUntil < data.effectiveFrom
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A data final de vigência deve ser igual ou posterior à inicial.",
      });
    }
  });

export const updatePaymentMethodSchema = createPaymentMethodSchema.extend({
  expectedVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão da configuração inválida."),
  status: z
    .enum(["active", "inactive"] as const satisfies readonly PersonStatus[])
    .optional(),
});

export const createPaymentMethodRuleSchema = z
  .object({
    cardBrand: optionalTrimmed(40),
    minInstallments: z.coerce.number().int().min(1).max(24),
    maxInstallments: z.coerce.number().int().min(1).max(24),
    feeBps: requiredFeeBpsSchema,
    settlementDays: z.coerce.number().int().min(0).max(365),
    effectiveFrom: optionalIsoDateSchema,
    effectiveUntil: optionalIsoDateSchema,
  })
  .superRefine((data, ctx) => {
    if (data.maxInstallments < data.minInstallments) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "A parcela final da faixa precisa ser maior ou igual à parcela inicial.",
      });
    }
    if (
      data.effectiveFrom &&
      data.effectiveUntil &&
      data.effectiveUntil < data.effectiveFrom
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A data final de vigência deve ser igual ou posterior à inicial.",
      });
    }
  });

export const updatePaymentMethodRuleSchema = createPaymentMethodRuleSchema.extend({
  expectedVersion: z.coerce.number().int().min(1),
  status: z
    .enum(["active", "inactive"] as const satisfies readonly PersonStatus[])
    .optional(),
});

export const recordCommandPaymentSchema = z
  .object({
    expectedCommandVersion: z.coerce
      .number()
      .int()
      .min(1, "Versão da comanda inválida."),
    paymentMethodId: z.string().uuid("Selecione um meio de pagamento válido."),
    appliedAmountCents: requiredPositiveCentsSchema,
    tenderedAmountCents: optionalPositiveCentsSchema,
    cardBrand: optionalTrimmed(40),
    installmentsCount: z.coerce
      .number()
      .int("Informe a quantidade de parcelas inteira.")
      .min(1, "Mínimo 1 parcela.")
      .max(24, "Máximo 24 parcelas.")
      .optional()
      .default(1),
    dueDate: optionalIsoDateSchema,
    externalReference: optionalTrimmed(80),
    notes: optionalTrimmed(300),
    idempotencyKey: optionalTrimmed(120),
  })
  .superRefine((data, ctx) => {
    if (containsPotentialCardPan(data.externalReference)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Não informe número de cartão ou dados sensíveis na referência externa.",
      });
    }
    if (containsPotentialCardPan(data.notes)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Não informe número de cartão ou CVV nas observações.",
      });
    }
  });

export const cancelOrReversePaymentSchema = z.object({
  expectedCommandVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão da comanda inválida."),
  mode: z.enum(["void", "reverse"] as const).optional().default("void"),
  reason: z
    .string()
    .trim()
    .min(3, "Informe o motivo (mínimo 3 caracteres).")
    .max(240, "Informe no máximo 240 caracteres."),
});

export type PaymentMethodRuleDTO = {
  id: string;
  paymentMethodId: string;
  cardBrand: string | null;
  minInstallments: number;
  maxInstallments: number;
  feeBps: number;
  settlementDays: number;
  effectiveFrom: string;
  effectiveUntil: string | null;
  status: PersonStatus;
  version: number;
};

export type PaymentDestinationAccountDTO = {
  id: string;
  name: string;
  accountType: FinancialAccountType;
};

export type PaymentMethodDTO = {
  id: string;
  name: string;
  methodType: PaymentMethodType;
  destinationLabel: string;
  destinationAccountId: string | null;
  requiresOpenCashSession: boolean;
  acceptsCardBrand: boolean;
  allowedBrands: string[];
  maxInstallments: number;
  defaultSettlementDays: number;
  defaultFeeBps: number;
  status: PersonStatus;
  sortOrder: number;
  effectiveFrom: string;
  effectiveUntil: string | null;
  version: number;
  rules: PaymentMethodRuleDTO[];
};

export type CommandPaymentInstallmentDTO = {
  id: string;
  installmentNumber: number;
  totalInstallments: number;
  grossCents: number;
  feeCents: number;
  netCents: number;
  expectedSettlementDate: string;
  status: PaymentInstallmentStatus;
};

export type CommandPaymentDTO = {
  id: string;
  paymentMethodId: string;
  methodNameSnapshot: string;
  methodTypeSnapshot: PaymentMethodType;
  destinationLabelSnapshot: string;
  cardBrand: string | null;
  installmentsCount: number;
  appliedAmountCents: number;
  tenderedAmountCents: number;
  changeCents: number;
  feeBpsSnapshot: number;
  feeAmountCents: number;
  netAmountCents: number;
  settlementDaysSnapshot: number;
  expectedSettlementDate: string;
  isCreditReceivable: boolean;
  dueDate: string | null;
  externalReference: string | null;
  status: CommandPaymentStatus;
  reversalReason: string | null;
  recordedByName: string | null;
  notes: string | null;
  createdAt: string;
  installments: CommandPaymentInstallmentDTO[];
};

export type CommandPaymentsSummaryDTO = {
  commandId: string;
  commandNetTotalCents: number;
  totalAppliedCents: number;
  totalTenderedCents: number;
  totalChangeCents: number;
  totalFeeCents: number;
  totalNetExpectedCents: number;
  totalImmediateCents: number;
  totalReceivableCents: number;
  remainingCents: number;
  hasCreditReceivable: boolean;
  isFullyAllocated: boolean;
  payments: CommandPaymentDTO[];
  permissions: {
    canRecord: boolean;
    canCreditSale: boolean;
    canReverse: boolean;
  };
};

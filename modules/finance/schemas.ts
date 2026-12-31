import { z } from "zod";
import {
  EXPENSE_CATEGORY_KINDS,
  FINANCIAL_ACCOUNT_TYPES,
  type CashSessionStatus,
  type ExpenseCategoryKind,
  type FinancialAccountType,
  type LedgerDirection,
  type LedgerEntryType,
  type PayableStatus,
  type ReceivableSourceType,
  type ReceivableStatus,
} from "@/db/schema/finance";
import type { PersonStatus } from "@/db/schema/people";
import { parseMoneyReaisToCents } from "@/lib/money";
import { isValidIsoDateString } from "@/lib/time-slots";

export const FINANCIAL_ACCOUNT_TYPE_LABELS: Record<
  FinancialAccountType,
  string
> = {
  cash_register: "Caixa físico",
  bank_account: "Conta bancária",
  acquirer_wallet: "Carteira / recebíveis adquirente",
  other: "Outra conta",
};

export const LEDGER_ENTRY_TYPE_LABELS: Record<LedgerEntryType, string> = {
  opening_balance: "Saldo inicial",
  command_receipt: "Recebimento de comanda",
  cash_supply: "Suprimento de caixa",
  cash_withdrawal: "Sangria de caixa",
  transfer_out: "Transferência (saída)",
  transfer_in: "Transferência (entrada)",
  receivable_settlement: "Baixa de conta a receber",
  payable_settlement: "Pagamento de conta a pagar",
  professional_advance: "Adiantamento a profissional",
  refund: "Estorno compensatório",
  adjustment: "Ajuste autorizado",
};

export const RECEIVABLE_STATUS_LABELS: Record<ReceivableStatus, string> = {
  open: "Em aberto",
  partially_settled: "Parcialmente liquidado",
  settled: "Liquidado",
  reversed: "Estornado",
};

export const RECEIVABLE_SOURCE_LABELS: Record<ReceivableSourceType, string> = {
  card_installment: "Parcela de cartão",
  credit_sale: "Venda a prazo",
  manual: "Lançamento manual",
};

export const PAYABLE_STATUS_LABELS: Record<PayableStatus, string> = {
  open: "Em aberto",
  partially_settled: "Parcialmente pago",
  settled: "Pago",
  cancelled: "Cancelado",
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

const nonNegativeCentsSchema = z
  .union([z.number(), z.string(), z.null()])
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val === null || val === "") return 0;
    if (typeof val === "number") {
      if (!Number.isInteger(val) || val < 0 || val > 100_000_000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Informe um valor inteiro não negativo em centavos.",
        });
        return z.NEVER;
      }
      return val;
    }
    const parsed = parseMoneyReaisToCents(val);
    if (parsed === null || Number.isNaN(parsed) || parsed < 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Informe um valor válido em reais (ex.: 150,00).",
      });
      return z.NEVER;
    }
    return parsed;
  });

const positiveCentsSchema = z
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
        message: "Informe um valor maior que zero (ex.: 100,00).",
      });
      return z.NEVER;
    }
    return parsed;
  });

export const createFinancialAccountSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Informe o nome da conta (mínimo 2 caracteres).")
    .max(80, "Informe no máximo 80 caracteres."),
  accountType: z.enum(FINANCIAL_ACCOUNT_TYPES),
  isDefaultCash: z.boolean().optional().default(false),
  description: optionalTrimmed(300),
  openingBalanceCents: nonNegativeCentsSchema,
});

export const createExpenseCategorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Informe o nome da categoria.")
    .max(64, "Informe no máximo 64 caracteres."),
  kind: z.enum(EXPENSE_CATEGORY_KINDS).optional().default("expense"),
});

export const openCashSessionSchema = z.object({
  financialAccountId: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v && v.trim() ? v.trim() : null))
    .refine(
      (v) => v === null || z.string().uuid().safeParse(v).success,
      "Conta de caixa inválida.",
    ),
  terminalCode: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .optional()
    .default("caixa-principal"),
  openingFloatCents: nonNegativeCentsSchema,
});

export const recordCashMovementSchema = z.object({
  expectedSessionVersion: z.coerce.number().int().min(1),
  movementType: z.enum(["cash_supply", "cash_withdrawal"] as const),
  amountCents: positiveCentsSchema,
  expenseCategoryId: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v && v.trim() ? v.trim() : null))
    .refine(
      (v) => v === null || z.string().uuid().safeParse(v).success,
      "Categoria inválida.",
    ),
  reason: z
    .string()
    .trim()
    .min(3, "Informe o motivo da movimentação (mínimo 3 caracteres).")
    .max(240, "Informe no máximo 240 caracteres."),
  idempotencyKey: optionalTrimmed(120),
});

export const closeCashSessionSchema = z.object({
  expectedSessionVersion: z.coerce.number().int().min(1),
  countedCashCents: nonNegativeCentsSchema,
  discrepancyReason: optionalTrimmed(240),
});

export const closeCommandCheckoutSchema = z.object({
  expectedCommandVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão da comanda inválida."),
  checkoutIdempotencyKey: optionalTrimmed(120),
  packageSelections:z.array(z.object({commandItemId:z.uuid(),eligibilityId:z.uuid(),expectedItemQuantity:z.number().int().min(1).max(100),expectedLegacyPackageRef:z.string().max(120).nullable().optional(),reason:z.string().trim().min(8).max(240)}).strict()).max(100).default([]),
  expectedPayableCents:z.number().int().nonnegative().optional(),
  settlementMode: z
    .enum(["standard_payment", "commission_deduction"] as const)
    .optional()
    .default("standard_payment"),
  terminalCode: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .optional()
    .default("caixa-principal"),
});

export const refundClosedCommandSchema = z.object({
  packageReversals:z.array(z.object({redemptionId:z.uuid(),confirmServiceNotPerformed:z.literal(true)}).strict()).max(100).default([]),
  expectedCommandVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão da comanda inválida."),
  reason: z
    .string()
    .trim()
    .min(3, "Informe o motivo obrigatório do estorno (mínimo 3 caracteres).")
    .max(240, "Informe no máximo 240 caracteres."),
  terminalCode: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .optional()
    .default("caixa-principal"),
});

export const recordAccountTransferSchema = z
  .object({
    fromAccountId: z.string().uuid("Selecione a conta de origem."),
    toAccountId: z.string().uuid("Selecione a conta de destino."),
    amountCents: positiveCentsSchema,
    reason: z
      .string()
      .trim()
      .min(3, "Informe o motivo da transferência (mínimo 3 caracteres).")
      .max(240),
    idempotencyKey: optionalTrimmed(120),
  })
  .refine((d) => d.fromAccountId !== d.toAccountId, {
    message: "A conta de destino deve ser diferente da conta de origem.",
  });

export const settleReceivableSchema = z.object({
  expectedVersion: z.coerce.number().int().min(1),
  financialAccountId: z.string().uuid("Selecione a conta de recebimento."),
  settledAmountCents: positiveCentsSchema,
  settlementDate: z
    .string()
    .trim()
    .refine(isValidIsoDateString, "Informe uma data de liquidação válida."),
  notes: optionalTrimmed(240),
});

export const createPayableSchema = z.object({
  payeeName: z
    .string()
    .trim()
    .min(2, "Informe o favorecido (mínimo 2 caracteres).")
    .max(120),
  description: z
    .string()
    .trim()
    .min(2, "Informe a descrição da despesa/título.")
    .max(200),
  expenseCategoryId: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v && v.trim() ? v.trim() : null))
    .refine(
      (v) => v === null || z.string().uuid().safeParse(v).success,
      "Categoria inválida.",
    ),
  dueDate: z
    .string()
    .trim()
    .refine(isValidIsoDateString, "Informe uma data de vencimento válida."),
  amountCents: positiveCentsSchema,
  notes: optionalTrimmed(300),
});

export const settlePayableSchema = z.object({
  expectedVersion: z.coerce.number().int().min(1),
  financialAccountId: z.string().uuid("Selecione a conta de pagamento."),
  settledAmountCents: positiveCentsSchema,
  settlementDate: z
    .string()
    .trim()
    .refine(isValidIsoDateString, "Informe uma data de baixa válida."),
  notes: optionalTrimmed(240),
});

export type FinancialAccountDTO = {
  id: string;
  name: string;
  accountType: FinancialAccountType;
  isDefaultCash: boolean;
  description: string | null;
  status: PersonStatus;
  balanceCents: number;
  version: number;
};

export type ExpenseCategoryDTO = {
  id: string;
  name: string;
  kind: ExpenseCategoryKind;
  status: PersonStatus;
};

export type LedgerEntryDTO = {
  id: string;
  financialAccountId: string;
  financialAccountName: string;
  cashSessionId: string | null;
  commandId: string | null;
  commandNumber: number | null;
  entryType: LedgerEntryType;
  direction: LedgerDirection;
  amountCents: number;
  signedAmountCents: number;
  affectsRevenue: boolean;
  transferGroupId: string | null;
  referenceEntryId: string | null;
  description: string;
  reason: string | null;
  occurredAt: string;
  recordedByName: string | null;
};

export type CashSessionSummaryByMethodDTO = {
  methodType: string;
  methodName: string;
  count: number;
  totalAppliedCents: number;
  totalFeeCents: number;
  totalNetCents: number;
};

export type CashSessionDTO = {
  id: string;
  financialAccountId: string;
  financialAccountName: string;
  terminalCode: string;
  status: CashSessionStatus;
  openingFloatCents: number;
  cashReceiptsCents: number;
  cashSuppliesCents: number;
  cashWithdrawalsCents: number;
  cashRefundsCents: number;
  expectedCashCents: number;
  countedCashCents: number | null;
  discrepancyCents: number | null;
  discrepancyReason: string | null;
  byMethod: CashSessionSummaryByMethodDTO[];
  openedByName: string | null;
  closedByName: string | null;
  openedAt: string;
  closedAt: string | null;
  version: number;
};

export type ReceivableDTO = {
  id: string;
  commandId: string | null;
  commandNumber: number | null;
  customerName: string | null;
  destinationAccountId: string | null;
  destinationAccountName: string | null;
  sourceType: ReceivableSourceType;
  description: string;
  grossCents: number;
  feeCents: number;
  netCents: number;
  settledCents: number;
  openCents: number;
  dueDate: string;
  status: ReceivableStatus;
  version: number;
};

export type PayableDTO = {
  id: string;
  payeeName: string;
  description: string;
  categoryName: string | null;
  dueDate: string;
  amountCents: number;
  settledCents: number;
  openCents: number;
  status: PayableStatus;
  notes: string | null;
  version: number;
};

export type FinanceDashboardDTO = {
  /** Recepção vê apenas caixa físico da unidade; contas bancárias e financeiro amplo exigem `finance:view` */
  canOperateCash: boolean;
  canManageCash: boolean;
  canViewFinance: boolean;
  canManageFinance: boolean;
  canTransfer: boolean;
  activeCashSession: CashSessionDTO | null;
  recentCashSessions: CashSessionDTO[];
  cashSessionEntries: LedgerEntryDTO[];
  /** Apenas populado quando `canViewFinance === true` */
  accounts: FinancialAccountDTO[];
  expenseCategories: ExpenseCategoryDTO[];
  receivables: ReceivableDTO[];
  payables: PayableDTO[];
  recentLedgerEntries: LedgerEntryDTO[];
  /** Indicadores reconciliados sem duplicar receita */
  metrics: {
    salesRevenueCents: number;
    refundedRevenueCents: number;
    netSalesRevenueCents: number;
    tipsTotalCents: number;
    availableCashAndBankCents: number;
    openReceivablesNetCents: number;
    openPayablesCents: number;
  } | null;
};

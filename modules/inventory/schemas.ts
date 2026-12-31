import { z } from "zod";
import type {
  InventoryCountStatus,
  ProductPurpose,
  StockMovementDirection,
  StockMovementSource,
  StockMovementType,
} from "@/db/schema/inventory";
import type { PersonStatus } from "@/db/schema/people";
import { parseMoneyReaisToCents } from "@/lib/money";
import {
  PRODUCT_UNITS,
  parseQuantityToMilli,
  type ProductUnit,
} from "./units";

export const PRODUCT_PURPOSE_LABELS: Record<ProductPurpose, string> = {
  resale: "Revenda",
  internal_consumption: "Consumo interno",
  both: "Revenda e consumo interno",
};

export const STOCK_MOVEMENT_TYPE_LABELS: Record<StockMovementType, string> = {
  opening_balance: "Saldo inicial",
  purchase_entry: "Entrada por compra",
  transfer_out: "Transferência (saída)",
  transfer_in: "Transferência (entrada)",
  sale_out: "Baixa por venda",
  internal_consumption: "Consumo interno",
  physical_return: "Devolução física",
  loss_discard: "Perda / descarte",
  inventory_adjustment: "Ajuste de inventário",
  reversal_compensation: "Estorno compensatório",
};

export const INVENTORY_COUNT_STATUS_LABELS: Record<
  InventoryCountStatus,
  string
> = {
  pending_approval: "Aguardando aprovação",
  approved: "Aprovada",
  rejected: "Rejeitada",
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

const optionalUuid = z
  .string()
  .optional()
  .nullable()
  .transform((v) => (v && v.trim() ? v.trim() : null))
  .refine(
    (v) => v === null || z.string().uuid().safeParse(v).success,
    "Identificador inválido.",
  );

const nonNegativeMoneyCentsSchema = z
  .union([z.number(), z.string(), z.null(), z.undefined()])
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val === null || val === "") return 0;
    if (typeof val === "number") {
      if (!Number.isInteger(val) || val < 0 || val > 100_000_000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Informe um valor inteiro válido em centavos (não negativo).",
        });
        return z.NEVER;
      }
      return val;
    }
    const parsed = parseMoneyReaisToCents(val);
    if (parsed === null || Number.isNaN(parsed)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Informe um valor válido em reais (ex.: 45,90).",
      });
      return z.NEVER;
    }
    return parsed;
  });

const positiveQuantityMilliSchema = z
  .union([z.number(), z.string()])
  .transform((val, ctx) => {
    const parsed = parseQuantityToMilli(val);
    if (parsed === null || Number.isNaN(parsed) || parsed <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Informe uma quantidade positiva válida com até 3 casas decimais (ex.: 1 ou 25,5).",
      });
      return z.NEVER;
    }
    return parsed;
  });

const nonNegativeQuantityMilliSchema = z
  .union([z.number(), z.string(), z.null(), z.undefined()])
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val === null || val === "") return 0;
    const parsed = parseQuantityToMilli(val);
    if (parsed === null || Number.isNaN(parsed) || parsed < 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Informe uma quantidade não negativa válida com até 3 casas decimais.",
      });
      return z.NEVER;
    }
    return parsed;
  });

const optionalPositiveConversionFactorMilliSchema = z
  .union([z.number(), z.string(), z.null(), z.undefined()])
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val === null || val === "") return undefined;
    const parsed = parseQuantityToMilli(val);
    if (parsed === null || Number.isNaN(parsed) || parsed <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Informe um fator de conversão positivo válido.",
      });
      return z.NEVER;
    }
    return parsed;
  });

export const createProductCategorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Informe o nome da categoria (mínimo 2 caracteres).")
    .max(80, "Informe no máximo 80 caracteres."),
  sortOrder: z.coerce.number().int().min(0).max(9999).optional().default(0),
});

export const createProduct04FSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Informe o nome do produto (mínimo 2 caracteres).")
    .max(120, "Informe no máximo 120 caracteres."),
  sku: optionalTrimmed(40),
  barcode: optionalTrimmed(60),
  brand: optionalTrimmed(80),
  categoryId: optionalUuid,
  description: optionalTrimmed(400),
  purpose: z
    .enum(["resale", "internal_consumption", "both"] as const)
    .optional()
    .default("resale"),
  stockUnit: z.enum(PRODUCT_UNITS).optional().default("un"),
  consumptionUnit: z.enum(PRODUCT_UNITS).optional().default("un"),
  conversionFactor: optionalPositiveConversionFactorMilliSchema,
  conversionFactorMilli: z.coerce.number().int().min(1).optional(),
  referenceCostCents: nonNegativeMoneyCentsSchema,
  priceCents: nonNegativeMoneyCentsSchema,
  minimumQty: nonNegativeQuantityMilliSchema,
  tracksExpiration: z.boolean().optional().default(false),
  expirationNotes: optionalTrimmed(240),
  initialStockQty: nonNegativeQuantityMilliSchema,
  initialUnitCostCents: nonNegativeMoneyCentsSchema,
  initialStockReason: optionalTrimmed(240),
});

export const updateProduct04FSchema = z.object({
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
  barcode: optionalTrimmed(60),
  brand: optionalTrimmed(80),
  categoryId: optionalUuid,
  description: optionalTrimmed(400),
  purpose: z
    .enum(["resale", "internal_consumption", "both"] as const)
    .optional(),
  stockUnit: z.enum(PRODUCT_UNITS).optional(),
  consumptionUnit: z.enum(PRODUCT_UNITS).optional(),
  conversionFactor: optionalPositiveConversionFactorMilliSchema,
  conversionFactorMilli: z.coerce.number().int().min(1).optional(),
  referenceCostCents: z
    .union([z.number(), z.string()])
    .optional()
    .transform((val, ctx) => {
      if (val === undefined) return undefined;
      if (typeof val === "number") {
        if (!Number.isInteger(val) || val < 0 || val > 100_000_000) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Custo de referência inválido.",
          });
          return z.NEVER;
        }
        return val;
      }
      const parsed = parseMoneyReaisToCents(val);
      if (parsed === null || Number.isNaN(parsed)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Informe um custo válido em reais.",
        });
        return z.NEVER;
      }
      return parsed;
    }),
  priceCents: nonNegativeMoneyCentsSchema,
  minimumQty: z
    .union([z.number(), z.string()])
    .optional()
    .transform((val, ctx) => {
      if (val === undefined) return undefined;
      const parsed = parseQuantityToMilli(val);
      if (parsed === null || Number.isNaN(parsed) || parsed < 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Estoque mínimo inválido.",
        });
        return z.NEVER;
      }
      return parsed;
    }),
  tracksExpiration: z.boolean().optional(),
  expirationNotes: optionalTrimmed(240),
  status: z
    .enum(["active", "inactive"] as const satisfies readonly PersonStatus[])
    .optional(),
});

export const updateMinimumStockSchema = z.object({
  productId: z.string().uuid("Produto inválido."),
  minimumQty: nonNegativeQuantityMilliSchema,
});

export const recordStockMovementSchema = z.object({
  productId: z.string().uuid("Selecione um produto válido."),
  movementType: z.enum([
    "opening_balance",
    "purchase_entry",
    "loss_discard",
    "reversal_compensation",
  ] as const),
  quantity: positiveQuantityMilliSchema,
  unitCostCents: nonNegativeMoneyCentsSchema,
  payableId: optionalUuid,
  referenceMovementId: optionalUuid,
  documentReference: optionalTrimmed(120),
  reason: z
    .string()
    .trim()
    .min(3, "Informe o motivo da movimentação (mínimo 3 caracteres).")
    .max(240, "Informe no máximo 240 caracteres."),
  idempotencyKey: optionalTrimmed(120),
});

export const transferStockSchema = z.object({
  productId: z.string().uuid("Selecione um produto válido."),
  destinationLocationId: z
    .string()
    .uuid("Selecione a unidade de destino válida."),
  quantity: positiveQuantityMilliSchema,
  documentReference: optionalTrimmed(120),
  reason: z
    .string()
    .trim()
    .min(3, "Informe o motivo da transferência (mínimo 3 caracteres).")
    .max(240, "Informe no máximo 240 caracteres."),
  idempotencyKey: optionalTrimmed(120),
});

export const recordInternalConsumptionSchema = z.object({
  productId: z.string().uuid("Selecione um material válido."),
  quantity: positiveQuantityMilliSchema,
  commandId: optionalUuid,
  serviceId: optionalUuid,
  professionalProfileId: optionalUuid,
  reason: z
    .string()
    .trim()
    .min(3, "Informe a descrição/motivo do consumo (mínimo 3 caracteres).")
    .max(240, "Informe no máximo 240 caracteres."),
  idempotencyKey: optionalTrimmed(120),
});

export const recordPhysicalReturnSchema = z.object({
  commandId: z.string().uuid("Comanda inválida."),
  commandItemId: z.string().uuid("Item de produto da comanda inválido."),
  quantity: z.coerce
    .number()
    .int("Informe quantidade inteira devolvida.")
    .min(1, "Quantidade mínima devolvida é 1.")
    .max(100, "Quantidade máxima devolvida é 100."),
  condition: z.enum(["resale_ready", "damaged"] as const),
  reason: z
    .string()
    .trim()
    .min(3, "Informe o motivo e a conferência física da devolução (mínimo 3 caracteres).")
    .max(240, "Informe no máximo 240 caracteres."),
  idempotencyKey: optionalTrimmed(120),
});

export const createInventoryCountSchema = z.object({
  productId: z.string().uuid("Selecione um produto válido."),
  countedQty: z
    .union([z.number(), z.string()])
    .transform((val, ctx) => {
      const parsed = parseQuantityToMilli(val);
      if (parsed === null || Number.isNaN(parsed) || parsed < 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "Informe a quantidade observada (não negativa, até 3 casas decimais).",
        });
        return z.NEVER;
      }
      return parsed;
    }),
  reason: z
    .string()
    .trim()
    .min(3, "Informe o motivo da recontagem (mínimo 3 caracteres).")
    .max(240, "Informe no máximo 240 caracteres."),
});

export const resolveInventoryCountSchema = z.object({
  decision: z.enum(["approve", "reject"] as const),
  approvalNotes: optionalTrimmed(240),
});

export const upsertServiceMaterialTemplateSchema = z.object({
  serviceId: z.string().uuid("Serviço inválido."),
  productId: z.string().uuid("Produto inválido."),
  suggestedQty: positiveQuantityMilliSchema,
  notes: optionalTrimmed(240),
});

// ============================================================================
// DTOs
// ============================================================================

export type ProductCategoryDTO = {
  id: string;
  name: string;
  sortOrder: number;
  status: PersonStatus;
};

export type ProductCatalogItemDTO = {
  id: string;
  categoryId: string | null;
  categoryName: string | null;
  sku: string | null;
  barcode: string | null;
  brand: string | null;
  name: string;
  description: string | null;
  purpose: ProductPurpose;
  stockUnit: ProductUnit;
  consumptionUnit: ProductUnit;
  conversionFactorMilli: number;
  priceCents: number;
  tracksExpiration: boolean;
  expirationNotes: string | null;
  status: PersonStatus;
  version: number;
  // Saldo da unidade ativa
  availableQtyMilli: number;
  minimumQtyMilli: number;
  belowMinimum: boolean;
  lastMovementAt: string | null;
  // Campos estritamente redigidos para `null` quando o ator NÃO possui `products:cost_view`
  referenceCostCents: number | null;
  weightedAvgCostCents: number | null;
  stockValueCents: number | null;
  grossMarginBps: number | null;
};

export type StockMovementDTO = {
  id: string;
  productId: string;
  productName: string;
  productSku: string | null;
  stockUnit: ProductUnit;
  movementType: StockMovementType;
  direction: StockMovementDirection;
  quantityMilli: number;
  signedQuantityMilli: number;
  balanceAfterMilli: number;
  enteredUnit: string;
  enteredQtyMilli: number;
  // Campos de custo redigidos para `null` quando o ator NÃO possui `products:cost_view`
  unitCostCents: number | null;
  totalCostCents: number | null;
  weightedAvgCostAfterCents: number | null;
  sourceType: StockMovementSource;
  sourceId: string | null;
  commandId: string | null;
  commandNumber: number | null;
  commandItemId: string | null;
  serviceId: string | null;
  serviceName: string | null;
  professionalProfileId: string | null;
  professionalName: string | null;
  counterpartLocationId: string | null;
  counterpartLocationName: string | null;
  transferGroupId: string | null;
  referenceMovementId: string | null;
  payableId: string | null;
  documentReference: string | null;
  reason: string;
  occurredAt: string;
  recordedByName: string | null;
};

export type InventoryCountDTO = {
  id: string;
  productId: string;
  productName: string;
  stockUnit: ProductUnit;
  systemQtyMilli: number;
  countedQtyMilli: number;
  differenceQtyMilli: number;
  status: InventoryCountStatus;
  reason: string;
  approvalNotes: string | null;
  adjustmentMovementId: string | null;
  countedByName: string | null;
  approvedByName: string | null;
  countedAt: string;
  resolvedAt: string | null;
};

export type ServiceMaterialSuggestionDTO = {
  id: string;
  serviceId: string;
  serviceName: string;
  productId: string;
  productName: string;
  consumptionUnit: ProductUnit;
  stockUnit: ProductUnit;
  conversionFactorMilli: number;
  suggestedQtyMilli: number;
  availableStockQtyMilli: number;
  notes: string | null;
};

export type InventoryDashboardDTO = {
  categories: ProductCategoryDTO[];
  products: ProductCatalogItemDTO[];
  movements: StockMovementDTO[];
  counts: InventoryCountDTO[];
  authorizedTransferLocations: Array<{
    id: string;
    slug: string;
    name: string;
  }>;
  openPayablesForLinking: Array<{
    id: string;
    payeeName: string;
    description: string;
    amountCents: number;
    dueDate: string;
  }>;
  kpis: {
    activeProductsCount: number;
    resaleProductsCount: number;
    consumableProductsCount: number;
    lowStockCount: number;
    pendingCountsCount: number;
    totalStockValueCents: number | null;
    monthlyConsumptionCostCents: number | null;
  };
  permissions: {
    canManageProducts: boolean;
    canViewCost: boolean;
    canViewInventory: boolean;
    canManageInventory: boolean;
    canConsume: boolean;
  };
};

export type CommandProductReconciliationItemDTO = {
  commandItemId: string;
  productId: string;
  productName: string;
  stockUnit: ProductUnit;
  soldQuantity: number;
  deductedSaleQtyMilli: number;
  returnedResaleQtyMilli: number;
  returnedDamagedQtyMilli: number;
  returnableQuantity: number;
  saleMovementId: string | null;
};

export type CommandInventoryContextDTO = {
  reconciliationItems: CommandProductReconciliationItemDTO[];
  internalConsumptions: StockMovementDTO[];
  consumableProducts: ProductCatalogItemDTO[];
  suggestedMaterials: ServiceMaterialSuggestionDTO[];
  permissions: {
    canConsume: boolean;
    canManageInventory: boolean;
    canViewCost: boolean;
  };
};

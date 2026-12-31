import { z } from "zod";
import type {
  CommercialConditionMode,
  CommercialPricingSnapshot,
} from "@/db/schema/commercial-conditions";
import { parsePercentToBps } from "@/lib/money";

export const COMMERCIAL_CONDITION_MODE_LABELS: Record<
  CommercialConditionMode,
  string
> = {
  none: "Padrão (sem condição especial)",
  permanent_discount: "Desconto permanente",
  commission_only: "Somente comissão",
  commission_only_with_discount: "Somente comissão + desconto permanente",
};

const permanentDiscountBpsInputSchema = z
  .union([z.number(), z.string(), z.null(), z.undefined()])
  .transform((val, ctx) => {
    if (val === undefined || val === null || val === "") return 0;
    if (typeof val === "number") {
      if (!Number.isInteger(val) || val < 0 || val > 10_000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Informe um percentual válido entre 0% e 99,99%.",
        });
        return z.NEVER;
      }
      if (val === 10_000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "Desconto permanente de 100% (cortesia integral) exige regra específica da gestão e não é permitido nesta configuração.",
        });
        return z.NEVER;
      }
      return val;
    }
    const parsed = parsePercentToBps(val);
    if (parsed === null) return 0;
    if (Number.isNaN(parsed) || parsed < 0 || parsed > 10_000) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Informe um desconto percentual válido (ex.: 20 ou 50).",
      });
      return z.NEVER;
    }
    if (parsed === 10_000) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Desconto permanente de 100% (cortesia integral) exige regra específica da gestão e não é permitido nesta configuração.",
      });
      return z.NEVER;
    }
    return parsed;
  });

export const upsertPersonCommercialConditionSchema = z.object({
  personId: z.string().uuid("Pessoa inválida."),
  expectedVersion: z.coerce.number().int().min(0).optional(),
  permanentDiscountBps: permanentDiscountBpsInputSchema,
  commissionOnly: z.boolean().default(false),
  reason: z
    .string()
    .trim()
    .min(3, "Informe o motivo da alteração comercial (mínimo 3 caracteres).")
    .max(300, "Informe no máximo 300 caracteres para o motivo."),
  notes: z
    .string()
    .optional()
    .nullable()
    .transform((v) => {
      if (!v) return null;
      const t = v.trim();
      return t.length > 0 ? t.slice(0, 500) : null;
    }),
});

export const previewCommercialConditionItemSchema = z.object({
  commandId: z.string().uuid(),
  serviceId: z.string().uuid(),
  professionalProfileId: z.string().uuid(),
  quantity: z.coerce.number().int().min(1).max(100).default(1),
});

export type CommercialConditionRevisionDTO = {
  id: string;
  version: number;
  permanentDiscountBps: number;
  commissionOnly: boolean;
  reason: string;
  changedByName: string | null;
  createdAt: string;
};

export type PersonCommercialConditionDTO = {
  id: string | null;
  personId: string;
  mode: CommercialConditionMode;
  permanentDiscountBps: number;
  commissionOnly: boolean;
  isActive: boolean;
  notes: string | null;
  version: number;
  latestRevisionId: string | null;
  updatedAt: string | null;
  updatedByName: string | null;
  revisions: CommercialConditionRevisionDTO[];
  canManage: boolean;
};

export type CommercialItemPreviewDTO = {
  mode: CommercialConditionMode;
  blocked: boolean;
  blockReason: string | null;
  catalogUnitPriceCents: number | null;
  catalogGrossCents: number | null;
  commercialDiscountCents: number;
  finalChargeCents: number | null;
  permanentDiscountBps: number;
  commissionOnly: boolean;
  summaryLabel: string;
  /** Exibido apenas para perfis com acesso à apuração/regras de comissão */
  commissionBreakdown: {
    ruleSummary: string;
    originalCommissionCents: number;
    executorCommissionCents: number;
    effectiveCommissionBps: number | null;
    salonShareCents: number;
  } | null;
  snapshot: CommercialPricingSnapshot | null;
};

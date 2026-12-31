import { z } from "zod";
import type { PersonStatus } from "@/db/schema/people";
import { parsePriceReaisToCents } from "@/lib/time-slots";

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

const optionalPriceCentsSchema = z
  .union([z.number().int().min(0).max(100000000), z.string(), z.null()])
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val === null || val === "") return null;
    if (typeof val === "number") {
      if (!Number.isInteger(val) || val < 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Informe um preço válido em centavos (não negativo).",
        });
        return z.NEVER;
      }
      return val;
    }
    const parsed = parsePriceReaisToCents(val);
    if (parsed !== null && Number.isNaN(parsed)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Informe um preço válido (ex.: 85,00) ou deixe em branco.",
      });
      return z.NEVER;
    }
    return parsed;
  });

const optionalDurationSchema = z
  .union([z.number(), z.string(), z.null()])
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val === null || val === "") return null;
    const num = Number(val);
    if (!Number.isInteger(num) || num < 5 || num > 600) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A duração personalizada deve estar entre 5 e 600 minutos.",
      });
      return z.NEVER;
    }
    return num;
  });

const optionalSuggestedReturnDaysSchema = z
  .union([z.number(), z.string(), z.null()])
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val === null || val === "") return null;
    const num = Number(val);
    if (!Number.isInteger(num) || num < 1 || num > 365) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A sugestão de retorno deve estar entre 1 e 365 dias.",
      });
      return z.NEVER;
    }
    return num;
  });

export const createServiceCategorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Informe o nome da categoria (mínimo 2 caracteres).")
    .max(64, "Informe no máximo 64 caracteres."),
});

export const createServiceSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Informe o nome do serviço (mínimo 2 caracteres).")
    .max(100, "Informe no máximo 100 caracteres."),
  categoryId: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : null))
    .refine(
      (v) => v === null || z.string().uuid().safeParse(v).success,
      "Categoria inválida.",
    ),
  description: optionalTrimmed(400),
  durationMinutes: z.coerce
    .number()
    .int("Informe a duração em minutos inteiros.")
    .min(5, "A duração mínima de um serviço é de 5 minutos.")
    .max(600, "A duração máxima de um serviço é de 600 minutos."),
  priceCents: optionalPriceCentsSchema,
  suggestedReturnDays: optionalSuggestedReturnDaysSchema,
  bookable: z.boolean().optional().default(true),
});

export const updateServiceSchema = createServiceSchema.extend({
  expectedVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão do serviço inválida."),
});

export const setServiceStatusSchema = z.object({
  expectedVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão do serviço inválida."),
  status: z.enum(["active", "inactive"] as const satisfies readonly PersonStatus[]),
});

export const upsertProfessionalServiceSchema = z.object({
  professionalProfileId: z.string().uuid("Profissional inválido."),
  serviceId: z.string().uuid("Serviço inválido."),
  enabled: z.boolean(),
  customDurationMinutes: optionalDurationSchema,
  customPriceCents: optionalPriceCentsSchema,
});

export const serviceIdParamSchema = z.string().uuid();

export type ServiceCategoryDTO = {
  id: string;
  name: string;
  sortOrder: number;
  status: PersonStatus;
};

export type ServiceCatalogItemDTO = {
  id: string;
  name: string;
  description: string | null;
  categoryId: string | null;
  categoryName: string | null;
  durationMinutes: number;
  priceCents: number | null;
  suggestedReturnDays: number | null;
  bookable: boolean;
  status: PersonStatus;
  version: number;
  enabledProfessionalsCount: number;
};

export type ProfessionalServiceLinkDTO = {
  id: string;
  professionalProfileId: string;
  professionalDisplayName: string;
  serviceId: string;
  serviceName: string;
  baseDurationMinutes: number;
  basePriceCents: number | null;
  customDurationMinutes: number | null;
  customPriceCents: number | null;
  effectiveDurationMinutes: number;
  effectivePriceCents: number | null;
  status: PersonStatus;
};

export type ServiceEnabledProfessionalDTO = {
  professionalProfileId: string;
  displayName: string;
  specialty: string | null;
  colorToken: string;
  effectiveDurationMinutes: number;
  effectivePriceCents: number | null;
};

export type LocationServicesCatalogDTO = {
  categories: ServiceCategoryDTO[];
  services: ServiceCatalogItemDTO[];
  professionalLinks: ProfessionalServiceLinkDTO[];
};

import { z } from "zod";
import { DEFAULT_TIMEZONE } from "@/lib/format";
import {
  canonicalEmailSchema,
  passwordPolicySchema,
} from "@/modules/auth/schemas";

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "Identificador (slug) deve conter apenas letras minúsculas, números e hífen.",
  )
  .min(2, "Identificador deve ter pelo menos 2 caracteres.")
  .max(64, "Identificador deve ter no máximo 64 caracteres.");

export const bootstrapSuperadminInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "SUPERADMIN_NAME deve ter pelo menos 2 caracteres.")
    .max(120, "SUPERADMIN_NAME muito longo."),
  email: canonicalEmailSchema,
  password: passwordPolicySchema,
  allowPromoteExistingAccount: z.boolean().default(false),
});

export const provisionSalonInputSchema = z.object({
  organizationName: z
    .string()
    .trim()
    .min(2, "Informe o nome do salão.")
    .max(120, "Nome do salão muito longo."),
  organizationSlug: slugSchema,
  initialLocationName: z
    .string()
    .trim()
    .min(2, "Informe o nome da unidade inicial.")
    .max(120, "Nome da unidade muito longo."),
  initialLocationSlug: slugSchema,
  initialLocationTimezone: z
    .string()
    .trim()
    .min(3, "Informe o fuso horário da unidade.")
    .max(64)
    .default(DEFAULT_TIMEZONE),
  ownerEmail: canonicalEmailSchema,
  expiresInHours: z.coerce
    .number()
    .int()
    .min(1, "Validade mínima de 1 hora.")
    .max(168, "Validade máxima de 7 dias.")
    .default(72),
});

export const updateOrganizationStatusInputSchema = z.object({
  status: z.enum(["active", "suspended"], {
    message: "Status inválido para a empresa.",
  }),
});

export const reissueOwnerInvitationInputSchema = z.object({
  email: canonicalEmailSchema,
  initialLocationId: z.string().uuid().nullable().optional(),
  expiresInHours: z.coerce
    .number()
    .int()
    .min(1, "Validade mínima de 1 hora.")
    .max(168, "Validade máxima de 7 dias.")
    .default(72),
});

export const listPlatformSalonsQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  status: z.enum(["all", "active", "suspended"]).default("all"),
});

export type BootstrapSuperadminInput = z.infer<
  typeof bootstrapSuperadminInputSchema
>;
export type ProvisionSalonInput = z.infer<typeof provisionSalonInputSchema>;
export type UpdateOrganizationStatusInput = z.infer<
  typeof updateOrganizationStatusInputSchema
>;
export type ReissueOwnerInvitationInput = z.infer<
  typeof reissueOwnerInvitationInputSchema
>;

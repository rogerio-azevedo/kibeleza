import { z } from "zod";
import type { PersonStatus } from "@/db/schema/people";
import {
  ALLOWED_CUSTOM_PROFILE_PERMISSIONS,
  isPermissionCode,
  isReservedRoleSlug,
  type PermissionCode,
  type RoleCode,
} from "@/modules/authorization/permissions";

export function toProfileSlug(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

const validatedPermissionsSchema = z
  .array(z.string())
  .min(1, "Selecione pelo menos uma permissão operacional para o perfil.")
  .max(20)
  .transform((codes, ctx) => {
    const valid: PermissionCode[] = [];
    for (const code of codes) {
      if (
        !isPermissionCode(code) ||
        !ALLOWED_CUSTOM_PROFILE_PERMISSIONS.has(code)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "Uma ou mais permissões selecionadas não são permitidas em perfis personalizáveis.",
        });
        return z.NEVER;
      }
      valid.push(code);
    }
    // Base mínima operacional de unidade sempre garantida
    const merged = new Set<PermissionCode>([
      "operations:view",
      "profile:view_own",
      ...valid,
    ]);
    return Array.from(merged);
  });

export const createAccessProfileInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Informe um nome com pelo menos 2 caracteres.")
      .max(64, "Informe no máximo 64 caracteres para o nome do perfil."),
    description: z
      .string()
      .trim()
      .min(4, "Descreva brevemente o objetivo deste perfil.")
      .max(240, "Informe no máximo 240 caracteres na descrição."),
    permissions: validatedPermissionsSchema,
  })
  .superRefine((data, ctx) => {
    const slug = toProfileSlug(data.name);
    if (!slug || slug.length < 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["name"],
        message: "Use letras ou números válidos no nome do perfil.",
      });
      return;
    }
    if (isReservedRoleSlug(slug)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["name"],
        message:
          "Este nome é reservado para os papéis padrão do sistema. Escolha outro nome.",
      });
    }
  });

export const updateAccessProfileInputSchema = z
  .object({
    expectedVersion: z.coerce
      .number()
      .int()
      .min(1, "Versão do perfil inválida."),
    name: z
      .string()
      .trim()
      .min(2, "Informe um nome com pelo menos 2 caracteres.")
      .max(64, "Informe no máximo 64 caracteres para o nome do perfil."),
    description: z
      .string()
      .trim()
      .min(4, "Descreva brevemente o objetivo deste perfil.")
      .max(240, "Informe no máximo 240 caracteres na descrição."),
    permissions: validatedPermissionsSchema,
  })
  .superRefine((data, ctx) => {
    const slug = toProfileSlug(data.name);
    if (!slug || isReservedRoleSlug(slug)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["name"],
        message:
          "Este nome é reservado para os papéis padrão do sistema. Escolha outro nome.",
      });
    }
  });

export const setAccessProfileStatusInputSchema = z.object({
  expectedVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão do perfil inválida."),
  status: z.enum(["active", "inactive"] as const satisfies readonly PersonStatus[]),
  revokeExistingAssignments: z.boolean().optional().default(true),
});

export const assignAccessProfileInputSchema = z.object({
  profileId: z.string().uuid("Identificador de perfil inválido."),
});

export const revokeAccessProfileAssignmentInputSchema = z.object({
  profileId: z.string().uuid("Identificador de perfil inválido."),
});

export const accessProfileIdParamSchema = z.string().uuid();

export type ReservedRoleCatalogDTO = {
  code: RoleCode;
  name: string;
  description: string;
  permissions: PermissionCode[];
};

export type TenantAccessProfileDTO = {
  id: string;
  slug: string;
  name: string;
  description: string;
  status: PersonStatus;
  version: number;
  permissions: PermissionCode[];
  activeAssignmentsCount: number;
  createdAt: string;
  updatedAt: string;
  deactivatedAt: string | null;
};

export type OrganizationAccessProfilesDTO = {
  organizationId: string;
  organizationSlug: string;
  organizationName: string;
  reservedRoles: ReservedRoleCatalogDTO[];
  customProfiles: TenantAccessProfileDTO[];
};

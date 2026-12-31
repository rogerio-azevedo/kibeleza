import { z } from "zod";
import {
  type PersonAddress,
  type PersonContactStatus,
  type PersonStatus,
} from "@/db/schema/people";
import {
  PROFESSIONAL_COLOR_TOKENS,
  type ProfessionalColorToken,
} from "@/db/schema/team";
import {
  normalizeAndValidateCpf,
  normalizePhoneNumber,
} from "@/lib/br-format";
import { personAddressInputSchema } from "@/modules/customers/schemas";
import {
  PERSON_PENDING_FILTERS,
  type PersonPendingFilter,
  type PersonRegistrationPendingDTO,
} from "@/modules/people/pendings-schemas";

export const PROFESSIONAL_COLOR_LABELS: Record<ProfessionalColorToken, string> =
  {
    terracotta: "Terracota",
    sage: "Sálvia",
    amber: "Âmbar",
    plum: "Ameixa",
    slate: "Ardósia",
    espresso: "Café",
  };

export const PROFESSIONAL_COLOR_SWATCH_CLASSES: Record<
  ProfessionalColorToken,
  { badge: string; dot: string; border: string; surface: string }
> = {
  terracotta: {
    badge: "bg-[#F5E4DA] text-[#6E3B25] border-[#DFB9A4]",
    dot: "bg-[#A85A3A]",
    border: "border-l-[#A85A3A]",
    surface: "bg-[#FBF3EE]",
  },
  sage: {
    badge: "bg-[#E4EFEA] text-[#23543F] border-[#B4D1C4]",
    dot: "bg-[#2F7255]",
    border: "border-l-[#2F7255]",
    surface: "bg-[#F2F8F5]",
  },
  amber: {
    badge: "bg-[#F7EEDB] text-[#724C14] border-[#DEC48C]",
    dot: "bg-[#AD771E]",
    border: "border-l-[#AD771E]",
    surface: "bg-[#FCF8EE]",
  },
  plum: {
    badge: "bg-[#F1E6EE] text-[#5F2E50] border-[#D4B3CA]",
    dot: "bg-[#874372]",
    border: "border-l-[#874372]",
    surface: "bg-[#FAF3F8]",
  },
  slate: {
    badge: "bg-[#E8EDF2] text-[#2C4257] border-[#BAC8D6]",
    dot: "bg-[#436585]",
    border: "border-l-[#436585]",
    surface: "bg-[#F3F6FA]",
  },
  espresso: {
    badge: "bg-[#EDE5DF] text-[#453128] border-[#CBB9AE]",
    dot: "bg-[#594136]",
    border: "border-l-[#594136]",
    surface: "bg-[#F7F3F0]",
  },
};

export const TEAM_STATUS_FILTERS = ["active", "inactive", "all"] as const;
export type TeamStatusFilter = (typeof TEAM_STATUS_FILTERS)[number];

export const TEAM_ROLE_FILTERS = [
  "all",
  "professional",
  "non_professional",
] as const;
export type TeamRoleFilter = (typeof TEAM_ROLE_FILTERS)[number];

export const TEAM_LOCATION_FILTERS = ["current", "all_org"] as const;
export type TeamLocationFilter = (typeof TEAM_LOCATION_FILTERS)[number];

const optionalTrimmedString = (max: number) =>
  z
    .string()
    .optional()
    .nullable()
    .transform((value) => {
      if (value === undefined || value === null) return null;
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    })
    .refine((value) => value === null || value.length <= max, {
      message: `Informe no máximo ${max} caracteres.`,
    });

const requiredPhoneSchema = z
  .string()
  .trim()
  .min(8, "Informe o celular ou telefone principal com DDD.")
  .max(30, "Telefone muito longo.")
  .transform((raw, ctx) => {
    const normalized = normalizePhoneNumber(raw);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Informe um telefone válido com DDD (ex.: (65) 99999-1234) ou formato internacional (+55...).",
      });
      return z.NEVER;
    }
    return {
      raw: normalized.formatted,
      e164: normalized.e164,
    };
  });

const optionalEmailSchema = z
  .string()
  .optional()
  .nullable()
  .transform((raw, ctx) => {
    if (!raw || raw.trim().length === 0) return null;
    const canonical = raw.trim().toLowerCase();
    const parsed = z.string().email().max(160).safeParse(canonical);
    if (!parsed.success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Informe um e-mail válido ou deixe o campo em branco.",
      });
      return z.NEVER;
    }
    return parsed.data;
  });

const optionalCpfSchema = z
  .string()
  .optional()
  .nullable()
  .transform((raw, ctx) => {
    if (!raw || raw.trim().length === 0) return null;
    const normalized = normalizeAndValidateCpf(raw);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "CPF inválido. Confira os 11 dígitos ou deixe em branco.",
      });
      return z.NEVER;
    }
    return normalized;
  });

const professionalFieldsSchema = z.object({
  isProfessional: z.boolean().default(false),
  displayName: optionalTrimmedString(80),
  specialty: optionalTrimmedString(100),
  colorToken: z
    .enum(PROFESSIONAL_COLOR_TOKENS)
    .optional()
    .default("terracotta"),
  acceptsBookings: z.boolean().optional().default(true),
});

export const createTeamMemberInputSchema = z
  .object({
    existingPersonId: z.string().uuid().optional().nullable(),
    fullName: z
      .string()
      .trim()
      .max(120, "Informe no máximo 120 caracteres para o nome.")
      .optional()
      .nullable(),
    phone: z.string().optional().nullable(),
    email: optionalEmailSchema,
    cpf: optionalCpfSchema,
    jobTitle: optionalTrimmedString(80),
    notes: optionalTrimmedString(1000),
    address: personAddressInputSchema,
    locationIds: z
      .array(z.string().uuid("Identificador de unidade inválido."))
      .max(30)
      .optional()
      .default([]),
  })
  .merge(professionalFieldsSchema)
  .superRefine((data, ctx) => {
    if (!data.existingPersonId) {
      if (!data.fullName || data.fullName.trim().length < 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["fullName"],
          message: "Informe o nome completo do colaborador.",
        });
      }
      if (!data.phone || !normalizePhoneNumber(data.phone)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["phone"],
          message:
            "Informe um telefone válido com DDD (ex.: (65) 99999-1234).",
        });
      }
    }
  });

export const updateTeamMemberInputSchema = z
  .object({
    expectedVersion: z.coerce
      .number()
      .int()
      .min(1, "Versão do cadastro inválida."),
    fullName: z
      .string()
      .trim()
      .min(2, "Informe o nome completo do colaborador.")
      .max(120, "Informe no máximo 120 caracteres para o nome."),
    phone: requiredPhoneSchema,
    email: optionalEmailSchema,
    cpf: optionalCpfSchema,
    jobTitle: optionalTrimmedString(80),
    notes: optionalTrimmedString(1000),
    address: personAddressInputSchema,
    locationIds: z
      .array(z.string().uuid("Identificador de unidade inválido."))
      .min(1, "Vincule o colaborador a pelo menos uma unidade.")
      .max(30),
  })
  .merge(professionalFieldsSchema);

export const setTeamMemberStatusInputSchema = z.object({
  expectedVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão do cadastro inválida."),
  status: z.enum(["active", "inactive"] as const satisfies readonly PersonStatus[]),
});

export const TEAM_PENDING_FILTERS = PERSON_PENDING_FILTERS;
export type TeamPendingFilter = PersonPendingFilter;

export const listTeamQuerySchema = z.object({
  search: z
    .string()
    .optional()
    .default("")
    .transform((v) => v.trim().slice(0, 120)),
  status: z.enum(TEAM_STATUS_FILTERS).optional().default("active"),
  roleFilter: z.enum(TEAM_ROLE_FILTERS).optional().default("all"),
  locationFilter: z.enum(TEAM_LOCATION_FILTERS).optional().default("current"),
  pendingFilter: z.enum(PERSON_PENDING_FILTERS).optional().default("all"),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(5).max(50).optional().default(20),
});

export const teamMemberIdParamSchema = z.string().uuid();

export type StaffLocationSummaryDTO = {
  locationId: string;
  locationName: string;
  locationSlug: string;
};

export type ProfessionalProfileSummaryDTO = {
  id: string;
  displayName: string;
  specialty: string | null;
  colorToken: ProfessionalColorToken;
  acceptsBookings: boolean;
  status: PersonStatus;
  version: number;
};

export type TeamMemberSummaryDTO = {
  id: string;
  personId: string;
  fullName: string;
  phoneDisplay: string;
  phoneE164: string | null;
  contactStatus: PersonContactStatus;
  hasPendingCorrection: boolean;
  openPendingsCount: number;
  openPendingLabels: string[];
  email: string | null;
  jobTitle: string | null;
  status: PersonStatus;
  version: number;
  hasLinkedUserAccount: boolean;
  isAlsoCustomer: boolean;
  locations: StaffLocationSummaryDTO[];
  professional: ProfessionalProfileSummaryDTO | null;
  createdAt: string;
  updatedAt: string;
  inactivatedAt: string | null;
};

export type TeamMemberDetailDTO = TeamMemberSummaryDTO & {
  cpfDisplay: string | null;
  cpfRaw: string | null;
  notes: string | null;
  address: PersonAddress | null;
  customerProfileId: string | null;
  organizationLocations: StaffLocationSummaryDTO[];
  openPendings: PersonRegistrationPendingDTO[];
  resolvedPendings: PersonRegistrationPendingDTO[];
};

export type ListTeamResultDTO = {
  items: TeamMemberSummaryDTO[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  counts: {
    active: number;
    inactive: number;
    professionalsActive: number;
    pendingCorrection: number;
  };
  organizationLocations: StaffLocationSummaryDTO[];
};

export type LinkablePersonDTO = {
  personId: string;
  fullName: string;
  phoneDisplay: string;
  email: string | null;
  isCustomer: boolean;
};

export type EligibleProfessionalDTO = {
  professionalProfileId: string;
  staffMemberId: string;
  personId: string;
  userId: string | null;
  displayName: string;
  fullName: string;
  specialty: string | null;
  colorToken: ProfessionalColorToken;
};

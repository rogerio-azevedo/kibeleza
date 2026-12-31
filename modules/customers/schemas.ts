import { z } from "zod";
import {
  CONSENT_CHANNELS,
  CONSENT_PURPOSES,
  CONSENT_STATUSES,
  type ConsentChannel,
  type ConsentPurpose,
  type ConsentStatus,
  type PersonAddress,
  type PersonContactStatus,
  type PersonStatus,
} from "@/db/schema/people";
import {
  normalizeAndValidateCpf,
  normalizeCep,
  normalizePhoneNumber,
} from "@/lib/br-format";
import {
  PERSON_PENDING_FILTERS,
  type PersonPendingFilter,
  type PersonRegistrationPendingDTO,
} from "@/modules/people/pendings-schemas";

export const ACQUISITION_ORIGINS = [
  "indicacao",
  "instagram",
  "whatsapp",
  "google",
  "passante",
  "retorno",
  "outro",
] as const;

export type AcquisitionOrigin = (typeof ACQUISITION_ORIGINS)[number];

export const ACQUISITION_ORIGIN_LABELS: Record<AcquisitionOrigin, string> = {
  indicacao: "Indicação",
  instagram: "Instagram",
  whatsapp: "WhatsApp",
  google: "Google / Maps",
  passante: "Passou em frente",
  retorno: "Cliente de retorno",
  outro: "Outro",
};

export const CONSENT_CHANNEL_LABELS: Record<ConsentChannel, string> = {
  whatsapp: "WhatsApp",
  sms: "SMS",
  email: "E-mail",
};

export const CONSENT_PURPOSE_LABELS: Record<ConsentPurpose, string> = {
  transactional: "Avisos de agendamento e lembretes",
  marketing: "Novidades e campanhas promocionais",
};

export const CONSENT_STATUS_LABELS: Record<ConsentStatus, string> = {
  granted: "Autorizado",
  revoked: "Recusado (opt-out)",
};

export const CONSENT_COLLECTION_SOURCES = [
  "recepcao_balcao",
  "ficha_cliente",
  "whatsapp_solicitacao",
  "atualizacao_cadastral",
] as const;

export type ConsentCollectionSource =
  (typeof CONSENT_COLLECTION_SOURCES)[number];

export const CONSENT_COLLECTION_SOURCE_LABELS: Record<
  ConsentCollectionSource,
  string
> = {
  recepcao_balcao: "Cadastro na recepção",
  ficha_cliente: "Ficha do cliente",
  whatsapp_solicitacao: "Solicitação via WhatsApp",
  atualizacao_cadastral: "Atualização cadastral",
};

export const CUSTOMER_STATUS_FILTERS = ["active", "inactive", "all"] as const;
export type CustomerStatusFilter = (typeof CUSTOMER_STATUS_FILTERS)[number];

export const BR_UF_CODES = [
  "AC",
  "AL",
  "AP",
  "AM",
  "BA",
  "CE",
  "DF",
  "ES",
  "GO",
  "MA",
  "MT",
  "MS",
  "MG",
  "PA",
  "PB",
  "PR",
  "PE",
  "PI",
  "RJ",
  "RN",
  "RS",
  "RO",
  "RR",
  "SC",
  "SP",
  "SE",
  "TO",
] as const;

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

function isValidIsoCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return false;
  }
  const now = new Date();
  const todayUtc = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  return date.getTime() <= todayUtc;
}

export const personAddressInputSchema = z
  .object({
    cep: optionalTrimmedString(20),
    street: optionalTrimmedString(140),
    number: optionalTrimmedString(24),
    complement: optionalTrimmedString(80),
    neighborhood: optionalTrimmedString(80),
    city: optionalTrimmedString(80),
    state: optionalTrimmedString(4),
  })
  .optional()
  .nullable()
  .superRefine((val, ctx) => {
    if (!val) return;
    if (val.cep && !normalizeCep(val.cep)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["cep"],
        message: "Informe um CEP válido com 8 dígitos.",
      });
    }
    if (val.state) {
      const upper = val.state.toUpperCase();
      if (!(BR_UF_CODES as readonly string[]).includes(upper)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["state"],
          message: "Informe uma sigla de UF brasileira válida (ex.: MT, SP).",
        });
      }
    }
  })
  .transform((val): PersonAddress | null => {
    if (!val) return null;
    const normalized: PersonAddress = {
      cep: val.cep ? normalizeCep(val.cep) : null,
      street: val.street ?? null,
      number: val.number ?? null,
      complement: val.complement ?? null,
      neighborhood: val.neighborhood ?? null,
      city: val.city ?? null,
      state: val.state ? val.state.toUpperCase() : null,
    };
    const hasAnyValue = Object.values(normalized).some(
      (field) => field !== null && field !== undefined && field !== "",
    );
    return hasAnyValue ? normalized : null;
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

const optionalPhoneSchema = z
  .string()
  .optional()
  .nullable()
  .transform((raw, ctx) => {
    if (!raw || raw.trim().length === 0) return null;
    const normalized = normalizePhoneNumber(raw);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Informe um telefone secundário válido com DDD ou deixe o campo em branco.",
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

const optionalBirthDateSchema = z
  .string()
  .optional()
  .nullable()
  .transform((raw, ctx) => {
    if (!raw || raw.trim().length === 0) return null;
    const trimmed = raw.trim();
    if (!isValidIsoCalendarDate(trimmed)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Informe uma data de nascimento válida (não pode estar no futuro).",
      });
      return z.NEVER;
    }
    return trimmed;
  });

const optionalAcquisitionOriginSchema = z
  .string()
  .optional()
  .nullable()
  .transform((raw, ctx) => {
    if (!raw || raw.trim().length === 0) return null;
    const trimmed = raw.trim();
    if (!(ACQUISITION_ORIGINS as readonly string[]).includes(trimmed)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Selecione uma origem de cadastro válida.",
      });
      return z.NEVER;
    }
    return trimmed as AcquisitionOrigin;
  });

export const initialConsentInputSchema = z.object({
  channel: z.enum(CONSENT_CHANNELS),
  purpose: z.enum(CONSENT_PURPOSES),
  status: z.enum(CONSENT_STATUSES),
  collectionSource: z
    .enum(CONSENT_COLLECTION_SOURCES)
    .default("recepcao_balcao"),
});

export const createCustomerInputSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, "Informe o nome completo do cliente (mínimo de 2 caracteres).")
    .max(120, "Informe no máximo 120 caracteres para o nome."),
  phone: requiredPhoneSchema,
  secondaryPhone: optionalPhoneSchema,
  email: optionalEmailSchema,
  cpf: optionalCpfSchema,
  birthDate: optionalBirthDateSchema,
  acquisitionOrigin: optionalAcquisitionOriginSchema,
  referralNote: optionalTrimmedString(160),
  notes: optionalTrimmedString(1000),
  address: personAddressInputSchema,
  consents: z.array(initialConsentInputSchema).max(6).optional().default([]),
  confirmDuplicate: z.boolean().optional().default(false),
});

export const updateCustomerInputSchema = z.object({
  expectedVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão do cadastro inválida."),
  fullName: z
    .string()
    .trim()
    .min(2, "Informe o nome completo do cliente (mínimo de 2 caracteres).")
    .max(120, "Informe no máximo 120 caracteres para o nome."),
  phone: requiredPhoneSchema,
  secondaryPhone: optionalPhoneSchema,
  email: optionalEmailSchema,
  cpf: optionalCpfSchema,
  birthDate: optionalBirthDateSchema,
  acquisitionOrigin: optionalAcquisitionOriginSchema,
  referralNote: optionalTrimmedString(160),
  notes: optionalTrimmedString(1000),
  address: personAddressInputSchema,
});

export const setCustomerStatusInputSchema = z.object({
  expectedVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão do cadastro inválida."),
  status: z.enum(["active", "inactive"] as const satisfies readonly PersonStatus[]),
});

export const recordCustomerConsentInputSchema = z.object({
  channel: z.enum(CONSENT_CHANNELS),
  purpose: z.enum(CONSENT_PURPOSES),
  status: z.enum(CONSENT_STATUSES),
  collectionSource: z
    .enum(CONSENT_COLLECTION_SOURCES)
    .default("ficha_cliente"),
});

export const listCustomersQuerySchema = z.object({
  search: z
    .string()
    .optional()
    .default("")
    .transform((v) => v.trim().slice(0, 120)),
  status: z.enum(CUSTOMER_STATUS_FILTERS).optional().default("active"),
  pendingFilter: z.enum(PERSON_PENDING_FILTERS).optional().default("all"),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(5).max(50).optional().default(20),
});

export type CustomerPendingFilter = PersonPendingFilter;
export const CUSTOMER_PENDING_FILTERS = PERSON_PENDING_FILTERS;

export const customerIdParamSchema = z.string().uuid();

export type CustomerSummaryDTO = {
  id: string;
  personId: string;
  fullName: string;
  phoneDisplay: string;
  phoneE164: string | null;
  contactStatus: PersonContactStatus;
  hasPendingCorrection: boolean;
  openPendingsCount: number;
  openPendingLabels: string[];
  secondaryPhoneDisplay: string | null;
  email: string | null;
  cpfDisplay: string | null;
  birthDate: string | null;
  acquisitionOrigin: AcquisitionOrigin | null;
  originLocationName: string | null;
  status: PersonStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
  inactivatedAt: string | null;
};

export type CustomerConsentEventDTO = {
  id: string;
  channel: ConsentChannel;
  purpose: ConsentPurpose;
  status: ConsentStatus;
  collectionSource: string;
  recordedByName: string | null;
  recordedAt: string;
};

export type CustomerEffectiveConsentDTO = {
  channel: ConsentChannel;
  purpose: ConsentPurpose;
  status: ConsentStatus | null;
  collectionSource: string | null;
  recordedAt: string | null;
};

export type CustomerDetailDTO = CustomerSummaryDTO & {
  secondaryPhoneE164: string | null;
  cpfRaw: string | null;
  referralNote: string | null;
  notes: string | null;
  address: PersonAddress | null;
  hasLinkedUserAccount: boolean;
  effectiveConsents: CustomerEffectiveConsentDTO[];
  consentHistory: CustomerConsentEventDTO[];
  openPendings: PersonRegistrationPendingDTO[];
  resolvedPendings: PersonRegistrationPendingDTO[];
};

export type DuplicateCustomerMatchDTO = {
  id: string;
  fullName: string;
  phoneDisplay: string;
  email: string | null;
  status: PersonStatus;
  matchReasons: string[];
};

export type CreateCustomerResultDTO =
  | {
      created: true;
      customer: CustomerDetailDTO;
    }
  | {
      created: false;
      duplicateMatches: DuplicateCustomerMatchDTO[];
    };

export type ListCustomersResultDTO = {
  items: CustomerSummaryDTO[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  counts: {
    active: number;
    inactive: number;
    all: number;
    pendingCorrection: number;
  };
};

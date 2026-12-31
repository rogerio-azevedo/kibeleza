import { z } from "zod";
import type {
  FiscalArtifactKind,
  FiscalCertStatus,
  FiscalDocumentType,
  FiscalEnvironment,
  FiscalMerchandiseModel,
  FiscalNfseLayout,
  FiscalNotificationSeverity,
  FiscalOfficialStatus,
  FiscalPdfStatus,
  FiscalProcessingStatus,
  FiscalProviderMode,
  FiscalTaxRegime,
} from "@/db/schema/fiscal";
import type { PersonStatus } from "@/db/schema/people";
import { parsePercentToBps } from "@/lib/money";
import { isValidCnpjShape, normalizeCnpj } from "./certificate-parser";

export const FISCAL_TAX_REGIME_LABELS: Record<FiscalTaxRegime, string> = {
  simples_nacional: "Simples Nacional",
  mei: "MEI (Microempreendedor Individual)",
  lucro_presumido: "Lucro Presumido",
  lucro_real: "Lucro Real",
};

export const FISCAL_ENVIRONMENT_LABELS: Record<FiscalEnvironment, string> = {
  homologacao: "Homologação (sem valor fiscal)",
  producao: "Produção",
};

export const FISCAL_DOCUMENT_TYPE_LABELS: Record<FiscalDocumentType, string> = {
  nfse: "NFS-e (Serviços)",
  nfe_55: "NF-e (Modelo 55)",
  nfce_65: "NFC-e (Modelo 65)",
};

export const FISCAL_OFFICIAL_STATUS_LABELS: Record<FiscalOfficialStatus, string> =
  {
    draft: "Rascunho",
    pending: "Pendente",
    authorized: "Autorizada",
    rejected_fixable: "Rejeitada (corrigível)",
    rejected_final: "Rejeitada (final)",
    cancellation_requested: "Cancelamento solicitado",
    cancelled: "Cancelada",
  };

export const FISCAL_PROCESSING_STATUS_LABELS: Record<
  FiscalProcessingStatus,
  string
> = {
  queued: "Na fila",
  processing: "Processando",
  awaiting_authority: "Aguardando autoridade",
  completed: "Concluída",
  retry_scheduled: "Nova tentativa agendada",
  reconciliation_required: "Conciliação necessária",
  manual_review: "Revisão manual",
  failed: "Falha",
};

export const FISCAL_MERCHANDISE_MODEL_LABELS: Record<
  FiscalMerchandiseModel,
  string
> = {
  none: "Desativado (não emitir mercadoria)",
  "65": "NFC-e (Modelo 65 — varejo presencial)",
  "55": "NF-e (Modelo 55 — destinatário completo)",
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

/**
 * Variante para PATCH: preserva `undefined` quando omitido para não apagar campos existentes
 * (ex.: Inscrição Estadual, Inscrição Municipal ou token CSC já salvos).
 */
const patchOptionalTrimmed = (max: number) =>
  z
    .union([z.string(), z.null()])
    .optional()
    .transform((v) => {
      if (v === undefined) return undefined;
      if (v === null) return null;
      const t = v.trim();
      return t.length > 0 ? t : null;
    })
    .refine((v) => v === undefined || v === null || v.length <= max, {
      message: `Informe no máximo ${max} caracteres.`,
    });

const cnpjSchema = z
  .string()
  .trim()
  .transform((v) => normalizeCnpj(v))
  .refine(
    (v) => isValidCnpjShape(v),
    "Informe um CNPJ válido com 14 caracteres (somente dígitos ou alfanumérico 2026).",
  );

const digitsLenSchema = (len: number, label: string) =>
  z
    .string()
    .trim()
    .transform((v) => v.replace(/\D/g, ""))
    .refine((v) => v.length === len, `Informe ${label} com exatamente ${len} dígitos.`);

const issRateBpsSchema = z
  .union([z.number(), z.string()])
  .optional()
  .default(0)
  .transform((val, ctx) => {
    if (typeof val === "number") {
      if (!Number.isInteger(val) || val < 0 || val > 5000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Alíquota de ISS deve estar entre 0% e 5% (0 a 5000 bps).",
        });
        return z.NEVER;
      }
      return val;
    }
    const parsed = parsePercentToBps(val);
    if (parsed === null || Number.isNaN(parsed) || parsed > 5000) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Informe uma alíquota de ISS válida entre 0% e 5% (ex.: 2 ou 5).",
      });
      return z.NEVER;
    }
    return parsed;
  });

export const createFiscalIssuerSchema = z.object({
  cnpj: cnpjSchema,
  legalName: z.string().trim().min(3, "Informe a razão social.").max(120),
  tradeName: optionalTrimmed(120),
  email: optionalTrimmed(120),
  phone: optionalTrimmed(24),
  postalCode: digitsLenSchema(8, "CEP"),
  street: z.string().trim().min(2, "Informe o logradouro.").max(120),
  number: z.string().trim().min(1, "Informe o número do endereço.").max(20),
  complement: optionalTrimmed(80),
  neighborhood: z.string().trim().min(2, "Informe o bairro.").max(80),
  city: z.string().trim().min(2, "Informe a cidade.").max(80),
  uf: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, "Informe a UF com 2 letras (ex.: MT)."),
  ibgeMunicipalityCode: digitsLenSchema(7, "código IBGE do município"),
  municipalRegistration: optionalTrimmed(30),
  stateRegistration: optionalTrimmed(30),
  cnae: digitsLenSchema(7, "CNAE principal"),
  taxRegime: z
    .enum(["simples_nacional", "mei", "lucro_presumido", "lucro_real"] as const)
    .default("simples_nacional"),
  crt: z.coerce.number().int().min(1).max(4).optional(),
  defaultNfseSeries: z.string().trim().min(1).max(10).optional().default("1"),
  defaultNfe55Series: z.coerce.number().int().min(1).max(999).optional().default(1),
  defaultNfce65Series: z.coerce.number().int().min(1).max(999).optional().default(1),
  bindToCurrentLocation: z.boolean().optional().default(true),
  isDefaultForServices: z.boolean().optional().default(true),
  isDefaultForMerchandise: z.boolean().optional().default(true),
});

export const updateFiscalIssuerSchema = z.object({
  expectedVersion: z.coerce.number().int().min(1),
  legalName: z.string().trim().min(3).max(120).optional(),
  tradeName: patchOptionalTrimmed(120),
  email: patchOptionalTrimmed(120),
  phone: patchOptionalTrimmed(24),
  postalCode: digitsLenSchema(8, "CEP").optional(),
  street: z.string().trim().min(2).max(120).optional(),
  number: z.string().trim().min(1).max(20).optional(),
  complement: patchOptionalTrimmed(80),
  neighborhood: z.string().trim().min(2).max(80).optional(),
  city: z.string().trim().min(2).max(80).optional(),
  uf: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/)
    .optional(),
  ibgeMunicipalityCode: digitsLenSchema(7, "código IBGE do município").optional(),
  municipalRegistration: patchOptionalTrimmed(30),
  stateRegistration: patchOptionalTrimmed(30),
  cnae: digitsLenSchema(7, "CNAE principal").optional(),
  taxRegime: z
    .enum(["simples_nacional", "mei", "lucro_presumido", "lucro_real"] as const)
    .optional(),
  crt: z.coerce.number().int().min(1).max(4).optional(),
  emissionEnabled: z.boolean().optional(),
  nfseEnabled: z.boolean().optional(),
  nfseEnvironment: z.enum(["homologacao", "producao"] as const).optional(),
  nfseLayoutVersion: z.enum(["nt004", "nt009"] as const).optional(),
  nfseProviderMode: z.enum(["simulator", "sefin_nacional"] as const).optional(),
  merchandiseModel: z.enum(["none", "65", "55"] as const).optional(),
  nfe55Enabled: z.boolean().optional(),
  nfce65Enabled: z.boolean().optional(),
  nfce65Homologated: z.boolean().optional(),
  merchandiseEnvironment: z.enum(["homologacao", "producao"] as const).optional(),
  merchandiseProviderMode: z.enum(["simulator", "sefaz"] as const).optional(),
  nfceCscId: patchOptionalTrimmed(20),
  nfceCscToken: patchOptionalTrimmed(120),
  defaultNfseSeries: z.string().trim().min(1).max(10).optional(),
  defaultNfe55Series: z.coerce.number().int().min(1).max(999).optional(),
  defaultNfce65Series: z.coerce.number().int().min(1).max(999).optional(),
  status: z.enum(["active", "inactive"] as const).optional(),
  locationBinding: z
    .object({
      locationId: z.string().uuid(),
      isDefaultForServices: z.boolean(),
      isDefaultForMerchandise: z.boolean(),
      status: z.enum(["active", "inactive"] as const).optional().default("active"),
    })
    .optional(),
});

export const uploadCertificateA1Schema = z.object({
  pfxBase64: z
    .string()
    .trim()
    .min(32, "Envie o arquivo de certificado digital A1 (.pfx ou .p12)."),
  password: z
    .string()
    .min(1, "Informe a senha do certificado A1.")
    .max(128),
});

export const upsertFiscalServiceProfileSchema = z.object({
  issuerId: z.string().uuid("Selecione o estabelecimento emissor."),
  serviceId: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v && v.trim() ? v.trim() : null))
    .refine((v) => v === null || z.string().uuid().safeParse(v).success),
  name: z.string().trim().min(2, "Informe o nome do perfil fiscal.").max(120),
  catalogVersion: z.string().trim().min(2).max(80),
  catalogSource: z.string().trim().min(2).max(120),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Vigência inicial inválida."),
  effectiveUntil: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v && v.trim() ? v.trim() : null))
    .refine((v) => v === null || /^\d{4}-\d{2}-\d{2}$/.test(v), "Vigência final inválida."),
  cnae: digitsLenSchema(7, "CNAE"),
  cTribNac: digitsLenSchema(6, "código tributário nacional (cTribNac)"),
  cTribMun: optionalTrimmed(20),
  nbsCode: optionalTrimmed(20),
  serviceDescriptionTemplate: optionalTrimmed(400),
  issRateBps: issRateBpsSchema,
  issRetained: z.boolean().optional().default(false),
  issExigibility: z.string().trim().min(1).max(4).optional().default("1"),
  ibsCbsCst: digitsLenSchema(3, "CST IBS/CBS").optional().default("000"),
  ibsCbsClassTrib: digitsLenSchema(6, "cClassTrib IBS/CBS").optional().default("000001"),
  cIndOp: digitsLenSchema(6, "cIndOp").optional().default("050101"),
  finNfse: z.string().trim().min(1).max(2).optional().default("0"),
  indFinal: z.enum(["0", "1"] as const).optional().default("1"),
  indDest: z.enum(["0", "1"] as const).optional().default("0"),
  groupingKey: z.string().trim().min(1).max(60).optional(),
});

export const upsertFiscalProductProfileSchema = z.object({
  productId: z.string().uuid("Selecione um produto."),
  ncm: digitsLenSchema(8, "NCM"),
  cest: z
    .string()
    .optional()
    .nullable()
    .transform((v) => {
      const d = (v ?? "").replace(/\D/g, "");
      return d.length > 0 ? d : null;
    })
    .refine((v) => v === null || v.length === 7, "CEST deve ter 7 dígitos."),
  gtin: optionalTrimmed(20),
  origin: z.coerce.number().int().min(0).max(8).default(0),
  commercialUnit: z.string().trim().min(1).max(6).toUpperCase().default("UN"),
  cfopInternal: digitsLenSchema(4, "CFOP interno").default("5102"),
  cfopInterstate: digitsLenSchema(4, "CFOP interestadual").default("6102"),
  csosn: digitsLenSchema(3, "CSOSN").default("102"),
  icmsCst: optionalTrimmed(3),
  pisCst: digitsLenSchema(2, "CST PIS").default("49"),
  cofinsCst: digitsLenSchema(2, "CST COFINS").default("49"),
  catalogVersion: z.string().trim().min(2).max(80),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Vigência inicial inválida."),
});

// ============================================================================
// DTOs PÚBLICOS (ESTRITAMENTE LIVRES DE SEGREDOS, PFX, SENHA E CSC!)
// ============================================================================

export type FiscalCertificateMetadataDTO = {
  id: string;
  issuerId: string;
  status: FiscalCertStatus;
  sha256Fingerprint: string;
  subjectCnMasked: string;
  holderCnpjMasked: string;
  issuerAuthority: string;
  serialNumber: string;
  validFrom: string;
  validUntil: string;
  expiryStatus: "valid" | "expiring_soon" | "expired";
  encryptionKeyVersion: string;
  isSynthetic: boolean;
  lastTestedAt: string | null;
  lastTestOutcome: string | null;
  lastTestMessage: string | null;
  createdAt: string;
};

export type FiscalIssuerDTO = {
  id: string;
  cnpj: string;
  legalName: string;
  tradeName: string | null;
  email: string | null;
  phone: string | null;
  postalCode: string;
  street: string;
  number: string;
  complement: string | null;
  neighborhood: string;
  city: string;
  uf: string;
  ibgeMunicipalityCode: string;
  municipalRegistration: string | null;
  stateRegistration: string | null;
  cnae: string;
  taxRegime: FiscalTaxRegime;
  crt: number;
  emissionEnabled: boolean;
  nfseEnabled: boolean;
  nfseEnvironment: FiscalEnvironment;
  nfseLayoutVersion: FiscalNfseLayout;
  nfseProviderMode: FiscalProviderMode;
  merchandiseModel: FiscalMerchandiseModel;
  nfe55Enabled: boolean;
  nfce65Enabled: boolean;
  nfce65Homologated: boolean;
  merchandiseEnvironment: FiscalEnvironment;
  merchandiseProviderMode: FiscalProviderMode;
  hasNfceCscConfigured: boolean;
  nfceCscId: string | null;
  defaultNfseSeries: string;
  defaultNfe55Series: number;
  defaultNfce65Series: number;
  status: PersonStatus;
  version: number;
  activeCertificate: FiscalCertificateMetadataDTO | null;
  certificateHistoryCount: number;
  locationBindings: Array<{
    locationId: string;
    locationName: string;
    isDefaultForServices: boolean;
    isDefaultForMerchandise: boolean;
    status: PersonStatus;
  }>;
};

export type FiscalServiceProfileDTO = {
  id: string;
  issuerId: string;
  issuerName: string;
  serviceId: string | null;
  serviceName: string | null;
  name: string;
  catalogVersion: string;
  catalogSource: string;
  effectiveFrom: string;
  effectiveUntil: string | null;
  cnae: string;
  cTribNac: string;
  cTribMun: string | null;
  nbsCode: string | null;
  serviceDescriptionTemplate: string | null;
  issRateBps: number;
  issRetained: boolean;
  issExigibility: string;
  ibsCbsCst: string;
  ibsCbsClassTrib: string;
  cIndOp: string;
  finNfse: string;
  indFinal: string;
  indDest: string;
  groupingKey: string;
  status: PersonStatus;
  version: number;
};

export type FiscalProductProfileDTO = {
  id: string;
  productId: string;
  productName: string;
  productSku: string | null;
  ncm: string;
  cest: string | null;
  gtin: string | null;
  origin: number;
  commercialUnit: string;
  cfopInternal: string;
  cfopInterstate: string;
  csosn: string;
  icmsCst: string | null;
  pisCst: string;
  cofinsCst: string;
  catalogVersion: string;
  effectiveFrom: string;
  status: PersonStatus;
  version: number;
};

export type FiscalArtifactSummaryDTO = {
  id: string;
  artifactKind: FiscalArtifactKind;
  contentType: string;
  filename: string;
  sha256Hash: string;
  byteSize: number;
  isSimulation: boolean;
  createdAt: string;
};

export type FiscalDocumentSummaryDTO = {
  id: string;
  commandId: string;
  commandNumber: number;
  locationId: string;
  locationName: string;
  issuerId: string;
  issuerLegalName: string;
  issuerCnpjMasked: string;
  documentType: FiscalDocumentType;
  environment: FiscalEnvironment;
  providerMode: FiscalProviderMode;
  layoutVersion: string;
  processingStatus: FiscalProcessingStatus;
  officialStatus: FiscalOfficialStatus;
  series: string | null;
  documentNumber: number | null;
  dpsNumber: number | null;
  accessKey: string | null;
  protocolNumber: string | null;
  verificationCode: string | null;
  rejectionCode: string | null;
  rejectionMessage: string | null;
  cancellationReason: string | null;
  cancellationProtocol: string | null;
  pdfStatus: FiscalPdfStatus;
  grossCents: number;
  discountCents: number;
  netCents: number;
  taxTotalCents: number;
  qrCodeUrl: string | null;
  isSimulation: boolean;
  authorizedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
  artifacts: FiscalArtifactSummaryDTO[];
};

export type FiscalNotificationDTO = {
  id: string;
  commandId: string;
  fiscalDocumentId: string | null;
  dedupeKey: string;
  severity: FiscalNotificationSeverity;
  title: string;
  message: string;
  actionHref: string;
  actionLabel: string;
  readAt: string | null;
  toastDisplayedAt: string | null;
  createdAt: string;
};

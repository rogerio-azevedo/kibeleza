import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { commandItems, commands, products } from "./commands";
import type { PersonStatus } from "./people";
import { services } from "./services";
import { locations, organizations } from "./tenants";

export const FISCAL_ENVIRONMENTS = ["homologacao", "producao"] as const;
export type FiscalEnvironment = (typeof FISCAL_ENVIRONMENTS)[number];

export const FISCAL_TAX_REGIMES = [
  "simples_nacional",
  "mei",
  "lucro_presumido",
  "lucro_real",
] as const;
export type FiscalTaxRegime = (typeof FISCAL_TAX_REGIMES)[number];

export const FISCAL_DOCUMENT_TYPES = ["nfse", "nfe_55", "nfce_65"] as const;
export type FiscalDocumentType = (typeof FISCAL_DOCUMENT_TYPES)[number];

export const FISCAL_MERCHANDISE_MODELS = ["none", "65", "55"] as const;
export type FiscalMerchandiseModel = (typeof FISCAL_MERCHANDISE_MODELS)[number];

export const FISCAL_PROVIDER_MODES = [
  "simulator",
  "sefin_nacional",
  "sefaz",
] as const;
export type FiscalProviderMode = (typeof FISCAL_PROVIDER_MODES)[number];

export const FISCAL_NFSE_LAYOUTS = ["nt004", "nt009"] as const;
export type FiscalNfseLayout = (typeof FISCAL_NFSE_LAYOUTS)[number];

export const FISCAL_CERT_STATUSES = [
  "active",
  "replaced",
  "expired",
  "revoked",
] as const;
export type FiscalCertStatus = (typeof FISCAL_CERT_STATUSES)[number];

export const FISCAL_PROCESSING_STATUSES = [
  "queued",
  "processing",
  "awaiting_authority",
  "completed",
  "retry_scheduled",
  "reconciliation_required",
  "manual_review",
  "failed",
] as const;
export type FiscalProcessingStatus = (typeof FISCAL_PROCESSING_STATUSES)[number];

export const FISCAL_OFFICIAL_STATUSES = [
  "draft",
  "pending",
  "authorized",
  "rejected_fixable",
  "rejected_final",
  "cancellation_requested",
  "cancelled",
] as const;
export type FiscalOfficialStatus = (typeof FISCAL_OFFICIAL_STATUSES)[number];

export const FISCAL_PDF_STATUSES = ["pending", "ready", "failed"] as const;
export type FiscalPdfStatus = (typeof FISCAL_PDF_STATUSES)[number];

export const FISCAL_JOB_TYPES = [
  "emit",
  "reconcile",
  "cancel",
  "regenerate_pdf",
] as const;
export type FiscalJobType = (typeof FISCAL_JOB_TYPES)[number];

export const FISCAL_JOB_STATUSES = [
  "queued",
  "claimed",
  "completed",
  "retry_scheduled",
  "dead_letter",
] as const;
export type FiscalJobStatus = (typeof FISCAL_JOB_STATUSES)[number];

export const FISCAL_ARTIFACT_KINDS = [
  "dps_xml",
  "signed_xml",
  "authorized_xml",
  "cancel_xml",
  "danfse_pdf",
  "danfe_55_pdf",
  "danfe_nfce_65_pdf",
] as const;
export type FiscalArtifactKind = (typeof FISCAL_ARTIFACT_KINDS)[number];

export const FISCAL_NOTIFICATION_SEVERITIES = [
  "info",
  "success",
  "warning",
  "destructive",
] as const;
export type FiscalNotificationSeverity =
  (typeof FISCAL_NOTIFICATION_SEVERITIES)[number];

/**
 * Estabelecimentos emissores fiscais da organização (suporta 1 ou N CNPJs por organização).
 * Emissão vem DESLIGADA por padrão (`emission_enabled = false`, `nfse_enabled = false`, etc.).
 */
export const fiscalIssuers = pgTable(
  "fiscal_issuers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    cnpj: text("cnpj").notNull(),
    legalName: text("legal_name").notNull(),
    tradeName: text("trade_name"),
    email: text("email"),
    phone: text("phone"),
    postalCode: text("postal_code").notNull(),
    street: text("street").notNull(),
    number: text("number").notNull(),
    complement: text("complement"),
    neighborhood: text("neighborhood").notNull(),
    city: text("city").notNull(),
    uf: text("uf").notNull(),
    ibgeMunicipalityCode: text("ibge_municipality_code").notNull(),
    municipalRegistration: text("municipal_registration"),
    stateRegistration: text("state_registration"),
    cnae: text("cnae").notNull(),
    taxRegime: text("tax_regime")
      .$type<FiscalTaxRegime>()
      .notNull()
      .default("simples_nacional"),
    crt: integer("crt").notNull().default(1),
    // Governança de ativação (OFF por padrão)
    emissionEnabled: boolean("emission_enabled").notNull().default(false),
    nfseEnabled: boolean("nfse_enabled").notNull().default(false),
    nfseEnvironment: text("nfse_environment")
      .$type<FiscalEnvironment>()
      .notNull()
      .default("homologacao"),
    nfseLayoutVersion: text("nfse_layout_version")
      .$type<FiscalNfseLayout>()
      .notNull()
      .default("nt009"),
    nfseProviderMode: text("nfse_provider_mode")
      .$type<FiscalProviderMode>()
      .notNull()
      .default("simulator"),
    merchandiseModel: text("merchandise_model")
      .$type<FiscalMerchandiseModel>()
      .notNull()
      .default("none"),
    nfe55Enabled: boolean("nfe55_enabled").notNull().default(false),
    nfce65Enabled: boolean("nfce65_enabled").notNull().default(false),
    nfce65Homologated: boolean("nfce65_homologated").notNull().default(false),
    merchandiseEnvironment: text("merchandise_environment")
      .$type<FiscalEnvironment>()
      .notNull()
      .default("homologacao"),
    merchandiseProviderMode: text("merchandise_provider_mode")
      .$type<FiscalProviderMode>()
      .notNull()
      .default("simulator"),
    nfceCscId: text("nfce_csc_id"),
    nfceCscTokenEncrypted: text("nfce_csc_token_encrypted"),
    nfceCscKeyVersion: text("nfce_csc_key_version"),
    defaultNfseSeries: text("default_nfse_series").notNull().default("1"),
    defaultNfe55Series: integer("default_nfe55_series").notNull().default(1),
    defaultNfce65Series: integer("default_nfce65_series").notNull().default(1),
    status: text("status").$type<PersonStatus>().notNull().default("active"),
    version: integer("version").notNull().default(1),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    updatedByUserId: text("updated_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("fiscal_issuers_org_id_uq").on(table.organizationId, table.id),
    unique("fiscal_issuers_org_cnpj_uq").on(table.organizationId, table.cnpj),
    index("fiscal_issuers_org_status_idx").on(
      table.organizationId,
      table.status,
    ),
    check(
      "fiscal_issuers_cnpj_chk",
      sql`${table.cnpj} ~ '^[0-9A-Z]{12}[0-9]{2}$'`,
    ),
    check("fiscal_issuers_uf_chk", sql`${table.uf} ~ '^[A-Z]{2}$'`),
    check(
      "fiscal_issuers_ibge_chk",
      sql`${table.ibgeMunicipalityCode} ~ '^[0-9]{7}$'`,
    ),
    check(
      "fiscal_issuers_tax_regime_chk",
      sql`${table.taxRegime} IN ('simples_nacional', 'mei', 'lucro_presumido', 'lucro_real')`,
    ),
    check("fiscal_issuers_crt_chk", sql`${table.crt} IN (1, 2, 3, 4)`),
    check(
      "fiscal_issuers_nfse_env_chk",
      sql`${table.nfseEnvironment} IN ('homologacao', 'producao')`,
    ),
    check(
      "fiscal_issuers_nfse_layout_chk",
      sql`${table.nfseLayoutVersion} IN ('nt004', 'nt009')`,
    ),
    check(
      "fiscal_issuers_merch_model_chk",
      sql`${table.merchandiseModel} IN ('none', '65', '55')`,
    ),
    check(
      "fiscal_issuers_merch_env_chk",
      sql`${table.merchandiseEnvironment} IN ('homologacao', 'producao')`,
    ),
    check(
      "fiscal_issuers_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
    check("fiscal_issuers_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Vínculo explícito entre estabelecimento emissor e unidade(s) autorizadas.
 * Permite múltiplos CNPJs na organização sem assumir "primeiro registro".
 */
export const fiscalIssuerLocations = pgTable(
  "fiscal_issuer_locations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    issuerId: uuid("issuer_id").notNull(),
    locationId: uuid("location_id").notNull(),
    isDefaultForServices: boolean("is_default_for_services")
      .notNull()
      .default(false),
    isDefaultForMerchandise: boolean("is_default_for_merchandise")
      .notNull()
      .default(false),
    status: text("status").$type<PersonStatus>().notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("fiscal_issuer_locs_org_issuer_loc_uq").on(
      table.organizationId,
      table.issuerId,
      table.locationId,
    ),
    foreignKey({
      name: "fiscal_issuer_locs_issuer_fk",
      columns: [table.organizationId, table.issuerId],
      foreignColumns: [fiscalIssuers.organizationId, fiscalIssuers.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "fiscal_issuer_locs_location_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    check(
      "fiscal_issuer_locs_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
  ],
);

/**
 * Certificados digitais A1 (PFX/P12) criptografados com AES-256-GCM e versionamento de chave.
 * Renovação marca o anterior como `replaced`, preservando histórico e artefatos anteriores.
 * Senha e PFX cifrados jamais são retornados pela API/UI.
 */
export const fiscalCertificates = pgTable(
  "fiscal_certificates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    issuerId: uuid("issuer_id").notNull(),
    status: text("status")
      .$type<FiscalCertStatus>()
      .notNull()
      .default("active"),
    storageKey: text("storage_key").notNull(),
    pfxCiphertextBase64: text("pfx_ciphertext_base64").notNull(),
    passwordCiphertext: text("password_ciphertext").notNull(),
    encryptionKeyVersion: text("encryption_key_version").notNull(),
    sha256Fingerprint: text("sha256_fingerprint").notNull(),
    subjectCnMasked: text("subject_cn_masked").notNull(),
    holderCnpj: text("holder_cnpj").notNull(),
    issuerAuthority: text("issuer_authority").notNull(),
    serialNumber: text("serial_number").notNull(),
    validFrom: timestamp("valid_from", { withTimezone: true }).notNull(),
    validUntil: timestamp("valid_until", { withTimezone: true }).notNull(),
    isSynthetic: boolean("is_synthetic").notNull().default(false),
    lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
    lastTestOutcome: text("last_test_outcome"),
    lastTestMessage: text("last_test_message"),
    uploadedByUserId: text("uploaded_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    replacedAt: timestamp("replaced_at", { withTimezone: true }),
  },
  (table) => [
    unique("fiscal_certs_org_id_uq").on(table.organizationId, table.id),
    uniqueIndex("fiscal_certs_one_active_per_issuer_uidx")
      .on(table.organizationId, table.issuerId)
      .where(sql`${table.status} = 'active'`),
    foreignKey({
      name: "fiscal_certs_issuer_fk",
      columns: [table.organizationId, table.issuerId],
      foreignColumns: [fiscalIssuers.organizationId, fiscalIssuers.id],
    }).onDelete("restrict"),
    index("fiscal_certs_org_issuer_created_idx").on(
      table.organizationId,
      table.issuerId,
      table.createdAt,
    ),
    check(
      "fiscal_certs_status_chk",
      sql`${table.status} IN ('active', 'replaced', 'expired', 'revoked')`,
    ),
  ],
);

/**
 * Perfis fiscais de serviço por estabelecimento emissor (CNAE, cTribNac, NBS, ISS e IBS/CBS).
 * Vinculáveis a um serviço específico ou ao padrão do estabelecimento sem alterar histórico.
 */
export const fiscalServiceProfiles = pgTable(
  "fiscal_service_profiles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    issuerId: uuid("issuer_id").notNull(),
    serviceId: uuid("service_id"),
    name: text("name").notNull(),
    catalogVersion: text("catalog_version").notNull(),
    catalogSource: text("catalog_source").notNull(),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    effectiveUntil: date("effective_until", { mode: "string" }),
    cnae: text("cnae").notNull(),
    cTribNac: text("c_trib_nac").notNull(),
    cTribMun: text("c_trib_mun"),
    nbsCode: text("nbs_code"),
    serviceDescriptionTemplate: text("service_description_template"),
    issRateBps: integer("iss_rate_bps").notNull().default(0),
    issRetained: boolean("iss_retained").notNull().default(false),
    issExigibility: text("iss_exigibility").notNull().default("1"),
    ibsCbsCst: text("ibs_cbs_cst").notNull().default("000"),
    ibsCbsClassTrib: text("ibs_cbs_class_trib").notNull().default("000001"),
    cIndOp: text("c_ind_op").notNull().default("050101"),
    finNfse: text("fin_nfse").notNull().default("0"),
    indFinal: text("ind_final").notNull().default("1"),
    indDest: text("ind_dest").notNull().default("0"),
    groupingKey: text("grouping_key").notNull(),
    status: text("status").$type<PersonStatus>().notNull().default("active"),
    version: integer("version").notNull().default(1),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("fiscal_svc_profiles_org_id_uq").on(table.organizationId, table.id),
    uniqueIndex("fiscal_svc_profiles_issuer_service_uidx")
      .on(table.organizationId, table.issuerId, table.serviceId)
      .where(sql`${table.serviceId} IS NOT NULL AND ${table.status} = 'active'`),
    uniqueIndex("fiscal_svc_profiles_issuer_default_uidx")
      .on(table.organizationId, table.issuerId)
      .where(sql`${table.serviceId} IS NULL AND ${table.status} = 'active'`),
    foreignKey({
      name: "fiscal_svc_profiles_issuer_fk",
      columns: [table.organizationId, table.issuerId],
      foreignColumns: [fiscalIssuers.organizationId, fiscalIssuers.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "fiscal_svc_profiles_service_fk",
      columns: [table.organizationId, table.serviceId],
      foreignColumns: [services.organizationId, services.id],
    }).onDelete("restrict"),
    check(
      "fiscal_svc_profiles_iss_rate_chk",
      sql`${table.issRateBps} >= 0 AND ${table.issRateBps} <= 5000`,
    ),
    check(
      "fiscal_svc_profiles_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
    check("fiscal_svc_profiles_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Classificação fiscal de mercadorias acoplada ao catálogo único 04F (`products`), sem duplicar produto.
 */
export const fiscalProductProfiles = pgTable(
  "fiscal_product_profiles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    productId: uuid("product_id").notNull(),
    ncm: text("ncm").notNull(),
    cest: text("cest"),
    gtin: text("gtin"),
    origin: integer("origin").notNull().default(0),
    commercialUnit: text("commercial_unit").notNull().default("UN"),
    cfopInternal: text("cfop_internal").notNull().default("5102"),
    cfopInterstate: text("cfop_interstate").notNull().default("6102"),
    csosn: text("csosn").notNull().default("102"),
    icmsCst: text("icms_cst"),
    pisCst: text("pis_cst").notNull().default("49"),
    cofinsCst: text("cofins_cst").notNull().default("49"),
    catalogVersion: text("catalog_version").notNull(),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    status: text("status").$type<PersonStatus>().notNull().default("active"),
    version: integer("version").notNull().default(1),
    updatedByUserId: text("updated_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("fiscal_prod_profiles_org_prod_uq").on(
      table.organizationId,
      table.productId,
    ),
    foreignKey({
      name: "fiscal_prod_profiles_prod_fk",
      columns: [table.organizationId, table.productId],
      foreignColumns: [products.organizationId, products.id],
    }).onDelete("restrict"),
    check("fiscal_prod_profiles_ncm_chk", sql`${table.ncm} ~ '^[0-9]{8}$'`),
    check(
      "fiscal_prod_profiles_cest_chk",
      sql`${table.cest} IS NULL OR ${table.cest} ~ '^[0-9]{7}$'`,
    ),
    check(
      "fiscal_prod_profiles_origin_chk",
      sql`${table.origin} >= 0 AND ${table.origin} <= 8`,
    ),
    check(
      "fiscal_prod_profiles_cfop_chk",
      sql`${table.cfopInternal} ~ '^[0-9]{4}$' AND ${table.cfopInterstate} ~ '^[0-9]{4}$'`,
    ),
    check(
      "fiscal_prod_profiles_status_chk",
      sql`${table.status} IN ('active', 'inactive')`,
    ),
    check("fiscal_prod_profiles_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Sequências fiscais concorrentes e isoladas por (organização, emissor, ambiente, modelo, série).
 * Nunca mistura numeração de homologação com produção nem renumera cegamente.
 */
export const fiscalSequences = pgTable(
  "fiscal_sequences",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    issuerId: uuid("issuer_id").notNull(),
    environment: text("environment").$type<FiscalEnvironment>().notNull(),
    documentType: text("document_type").$type<FiscalDocumentType>().notNull(),
    series: text("series").notNull(),
    lastNumber: integer("last_number").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("fiscal_seq_scope_uq").on(
      table.organizationId,
      table.issuerId,
      table.environment,
      table.documentType,
      table.series,
    ),
    foreignKey({
      name: "fiscal_seq_issuer_fk",
      columns: [table.organizationId, table.issuerId],
      foreignColumns: [fiscalIssuers.organizationId, fiscalIssuers.id],
    }).onDelete("restrict"),
    check("fiscal_seq_last_num_chk", sql`${table.lastNumber} >= 0`),
    check(
      "fiscal_seq_env_chk",
      sql`${table.environment} IN ('homologacao', 'producao')`,
    ),
    check(
      "fiscal_seq_doc_type_chk",
      sql`${table.documentType} IN ('nfse', 'nfe_55', 'nfce_65')`,
    ),
  ],
);

/**
 * Documentos fiscais (NFS-e, NF-e 55 e NFC-e 65) nascidos a partir de snapshots do fechamento.
 * Separa explicitamente `processing_status` (fila/técnico) de `official_status` (autoridade fiscal).
 */
export const fiscalDocuments = pgTable(
  "fiscal_documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    commandId: uuid("command_id").notNull(),
    issuerId: uuid("issuer_id").notNull(),
    certificateId: uuid("certificate_id"),
    documentType: text("document_type").$type<FiscalDocumentType>().notNull(),
    environment: text("environment").$type<FiscalEnvironment>().notNull(),
    providerMode: text("provider_mode").$type<FiscalProviderMode>().notNull(),
    layoutVersion: text("layout_version").notNull(),
    fiscalGroupKey: text("fiscal_group_key").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    processingStatus: text("processing_status")
      .$type<FiscalProcessingStatus>()
      .notNull()
      .default("queued"),
    officialStatus: text("official_status")
      .$type<FiscalOfficialStatus>()
      .notNull()
      .default("pending"),
    series: text("series"),
    documentNumber: integer("document_number"),
    dpsNumber: integer("dps_number"),
    accessKey: text("access_key"),
    protocolNumber: text("protocol_number"),
    verificationCode: text("verification_code"),
    authorizedAt: timestamp("authorized_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancellationReason: text("cancellation_reason"),
    cancellationProtocol: text("cancellation_protocol"),
    rejectionCode: text("rejection_code"),
    rejectionMessage: text("rejection_message"),
    pdfStatus: text("pdf_status")
      .$type<FiscalPdfStatus>()
      .notNull()
      .default("pending"),
    grossCents: integer("gross_cents").notNull(),
    discountCents: integer("discount_cents").notNull().default(0),
    netCents: integer("net_cents").notNull(),
    taxTotalCents: integer("tax_total_cents").notNull().default(0),
    issuerSnapshot: jsonb("issuer_snapshot")
      .$type<Record<string, unknown>>()
      .notNull(),
    recipientSnapshot: jsonb("recipient_snapshot")
      .$type<Record<string, unknown>>()
      .notNull(),
    paymentsSnapshot: jsonb("payments_snapshot")
      .$type<Array<Record<string, unknown>>>()
      .notNull(),
    taxSummarySnapshot: jsonb("tax_summary_snapshot")
      .$type<Record<string, unknown>>()
      .notNull(),
    commandSnapshot: jsonb("command_snapshot")
      .$type<Record<string, unknown>>()
      .notNull(),
    qrCodeUrl: text("qr_code_url"),
    isSimulation: boolean("is_simulation").notNull().default(true),
    version: integer("version").notNull().default(1),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("fiscal_docs_org_id_uq").on(table.organizationId, table.id),
    unique("fiscal_docs_org_idem_uq").on(
      table.organizationId,
      table.idempotencyKey,
    ),
    foreignKey({
      name: "fiscal_docs_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "fiscal_docs_org_loc_cmd_fk",
      columns: [table.organizationId, table.locationId, table.commandId],
      foreignColumns: [
        commands.organizationId,
        commands.locationId,
        commands.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "fiscal_docs_issuer_fk",
      columns: [table.organizationId, table.issuerId],
      foreignColumns: [fiscalIssuers.organizationId, fiscalIssuers.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "fiscal_docs_cert_fk",
      columns: [table.organizationId, table.certificateId],
      foreignColumns: [fiscalCertificates.organizationId, fiscalCertificates.id],
    }).onDelete("restrict"),
    index("fiscal_docs_org_loc_created_idx").on(
      table.organizationId,
      table.locationId,
      table.createdAt,
    ),
    index("fiscal_docs_org_cmd_idx").on(table.organizationId, table.commandId),
    index("fiscal_docs_org_status_idx").on(
      table.organizationId,
      table.locationId,
      table.officialStatus,
      table.processingStatus,
    ),
    check(
      "fiscal_docs_type_chk",
      sql`${table.documentType} IN ('nfse', 'nfe_55', 'nfce_65')`,
    ),
    check(
      "fiscal_docs_env_chk",
      sql`${table.environment} IN ('homologacao', 'producao')`,
    ),
    check(
      "fiscal_docs_proc_status_chk",
      sql`${table.processingStatus} IN ('queued', 'processing', 'awaiting_authority', 'completed', 'retry_scheduled', 'reconciliation_required', 'manual_review', 'failed')`,
    ),
    check(
      "fiscal_docs_official_status_chk",
      sql`${table.officialStatus} IN ('draft', 'pending', 'authorized', 'rejected_fixable', 'rejected_final', 'cancellation_requested', 'cancelled')`,
    ),
    check(
      "fiscal_docs_pdf_status_chk",
      sql`${table.pdfStatus} IN ('pending', 'ready', 'failed')`,
    ),
    check(
      "fiscal_docs_amounts_chk",
      sql`${table.grossCents} >= 0 AND ${table.discountCents} >= 0 AND ${table.netCents} >= 0 AND ${table.netCents} = ${table.grossCents} - ${table.discountCents} AND ${table.taxTotalCents} >= 0`,
    ),
    check("fiscal_docs_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Itens imutáveis de um documento fiscal com rateio determinístico de desconto global.
 */
export const fiscalDocumentItems = pgTable(
  "fiscal_document_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    fiscalDocumentId: uuid("fiscal_document_id").notNull(),
    commandItemId: uuid("command_item_id").notNull(),
    lineNumber: integer("line_number").notNull(),
    itemKind: text("item_kind").$type<"service" | "product">().notNull(),
    description: text("description").notNull(),
    quantityMilli: bigint("quantity_milli", { mode: "number" }).notNull(),
    unit: text("unit").notNull(),
    unitPriceCents: integer("unit_price_cents").notNull(),
    grossCents: integer("gross_cents").notNull(),
    itemDiscountCents: integer("item_discount_cents").notNull().default(0),
    globalDiscountShareCents: integer("global_discount_share_cents")
      .notNull()
      .default(0),
    netCents: integer("net_cents").notNull(),
    fiscalClassificationSnapshot: jsonb("fiscal_classification_snapshot")
      .$type<Record<string, unknown>>()
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "fiscal_doc_items_doc_fk",
      columns: [table.organizationId, table.fiscalDocumentId],
      foreignColumns: [fiscalDocuments.organizationId, fiscalDocuments.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "fiscal_doc_items_cmd_item_fk",
      columns: [table.organizationId, table.commandItemId],
      foreignColumns: [commandItems.organizationId, commandItems.id],
    }).onDelete("restrict"),
    index("fiscal_doc_items_doc_line_idx").on(
      table.fiscalDocumentId,
      table.lineNumber,
    ),
    check(
      "fiscal_doc_items_kind_chk",
      sql`${table.itemKind} IN ('service', 'product')`,
    ),
    check(
      "fiscal_doc_items_amounts_chk",
      sql`${table.quantityMilli} > 0 AND ${table.unitPriceCents} >= 0 AND ${table.grossCents} >= 0 AND ${table.itemDiscountCents} >= 0 AND ${table.globalDiscountShareCents} >= 0 AND ${table.netCents} >= 0 AND ${table.netCents} = ${table.grossCents} - ${table.itemDiscountCents} - ${table.globalDiscountShareCents}`,
    ),
  ],
);

/**
 * Fila durável (outbox) no PostgreSQL com claim transacional (`FOR UPDATE SKIP LOCKED`),
 * lease recuperável após queda/restart, backoff exponencial e teto de tentativas.
 */
export const fiscalJobs = pgTable(
  "fiscal_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    fiscalDocumentId: uuid("fiscal_document_id").notNull(),
    commandId: uuid("command_id").notNull(),
    jobType: text("job_type").$type<FiscalJobType>().notNull().default("emit"),
    status: text("status")
      .$type<FiscalJobStatus>()
      .notNull()
      .default("queued"),
    idempotencyKey: text("idempotency_key").notNull(),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    availableAt: timestamp("available_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    claimedBy: text("claimed_by"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    latencyMs: integer("latency_ms"),
    lastErrorCode: text("last_error_code"),
    lastErrorMessage: text("last_error_message"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("fiscal_jobs_org_id_uq").on(table.organizationId, table.id),
    unique("fiscal_jobs_org_idem_uq").on(
      table.organizationId,
      table.idempotencyKey,
    ),
    foreignKey({
      name: "fiscal_jobs_doc_fk",
      columns: [table.organizationId, table.fiscalDocumentId],
      foreignColumns: [fiscalDocuments.organizationId, fiscalDocuments.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "fiscal_jobs_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    index("fiscal_jobs_claim_idx").on(
      table.status,
      table.availableAt,
      table.leaseExpiresAt,
    ),
    index("fiscal_jobs_org_doc_idx").on(
      table.organizationId,
      table.fiscalDocumentId,
    ),
    check(
      "fiscal_jobs_type_chk",
      sql`${table.jobType} IN ('emit', 'reconcile', 'cancel', 'regenerate_pdf')`,
    ),
    check(
      "fiscal_jobs_status_chk",
      sql`${table.status} IN ('queued', 'claimed', 'completed', 'retry_scheduled', 'dead_letter')`,
    ),
    check(
      "fiscal_jobs_attempts_chk",
      sql`${table.attempts} >= 0 AND ${table.maxAttempts} >= 1`,
    ),
  ],
);

/**
 * Registro imutável de cada tentativa técnica/fiscal com autoridade ou simulador.
 */
export const fiscalAttempts = pgTable(
  "fiscal_attempts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    fiscalDocumentId: uuid("fiscal_document_id").notNull(),
    fiscalJobId: uuid("fiscal_job_id"),
    attemptNumber: integer("attempt_number").notNull(),
    operation: text("operation")
      .$type<"emit" | "query" | "cancel" | "pdf">()
      .notNull(),
    providerMode: text("provider_mode").$type<FiscalProviderMode>().notNull(),
    outcome: text("outcome").notNull(),
    httpStatus: integer("http_status"),
    authorityCode: text("authority_code"),
    authorityMessage: text("authority_message"),
    requestHash: text("request_hash"),
    responseHash: text("response_hash"),
    latencyMs: integer("latency_ms"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "fiscal_attempts_doc_fk",
      columns: [table.organizationId, table.fiscalDocumentId],
      foreignColumns: [fiscalDocuments.organizationId, fiscalDocuments.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "fiscal_attempts_job_fk",
      columns: [table.organizationId, table.fiscalJobId],
      foreignColumns: [fiscalJobs.organizationId, fiscalJobs.id],
    }).onDelete("set null"),
    index("fiscal_attempts_doc_created_idx").on(
      table.fiscalDocumentId,
      table.createdAt,
    ),
  ],
);

/**
 * Linha do tempo append-only de eventos fiscais (emissão, número reservado, consulta, cancelamento, PDF).
 */
export const fiscalEvents = pgTable(
  "fiscal_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    fiscalDocumentId: uuid("fiscal_document_id").notNull(),
    eventType: text("event_type").notNull(),
    actorUserId: text("actor_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    summary: text("summary").notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown> | null>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "fiscal_events_doc_fk",
      columns: [table.organizationId, table.fiscalDocumentId],
      foreignColumns: [fiscalDocuments.organizationId, fiscalDocuments.id],
    }).onDelete("cascade"),
    index("fiscal_events_doc_created_idx").on(
      table.fiscalDocumentId,
      table.createdAt,
    ),
  ],
);

/**
 * Artefatos fiscais privados (XML DPS, XML assinado, XML autorizado, cancelamento e PDFs DANFSe/DANFE).
 * Nunca expostos em URL pública: servidos apenas por rota autenticada, autorizada e auditada.
 */
export const fiscalArtifacts = pgTable(
  "fiscal_artifacts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    fiscalDocumentId: uuid("fiscal_document_id").notNull(),
    artifactKind: text("artifact_kind").$type<FiscalArtifactKind>().notNull(),
    contentType: text("content_type").notNull(),
    filename: text("filename").notNull(),
    sha256Hash: text("sha256_hash").notNull(),
    byteSize: integer("byte_size").notNull(),
    storageKey: text("storage_key").notNull(),
    contentBase64: text("content_base64").notNull(),
    isSimulation: boolean("is_simulation").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("fiscal_artifacts_doc_kind_uq").on(
      table.organizationId,
      table.fiscalDocumentId,
      table.artifactKind,
    ),
    foreignKey({
      name: "fiscal_artifacts_doc_fk",
      columns: [table.organizationId, table.fiscalDocumentId],
      foreignColumns: [fiscalDocuments.organizationId, fiscalDocuments.id],
    }).onDelete("cascade"),
    index("fiscal_artifacts_doc_idx").on(table.fiscalDocumentId),
    check(
      "fiscal_artifacts_kind_chk",
      sql`${table.artifactKind} IN ('dps_xml', 'signed_xml', 'authorized_xml', 'cancel_xml', 'danfse_pdf', 'danfe_55_pdf', 'danfe_nfce_65_pdf')`,
    ),
    check("fiscal_artifacts_size_chk", sql`${table.byteSize} > 0`),
  ],
);

/**
 * Notificações fiscais persistentes e deduplicadas por usuário autorizado + documento + transição.
 * Garante toast sem duplicidade entre 2 abas e entrega persistente após reload/fechamento da aba.
 */
export const fiscalNotifications = pgTable(
  "fiscal_notifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    commandId: uuid("command_id").notNull(),
    fiscalDocumentId: uuid("fiscal_document_id"),
    dedupeKey: text("dedupe_key").notNull(),
    severity: text("severity")
      .$type<FiscalNotificationSeverity>()
      .notNull()
      .default("info"),
    title: text("title").notNull(),
    message: text("message").notNull(),
    actionHref: text("action_href").notNull(),
    actionLabel: text("action_label").notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    toastDisplayedAt: timestamp("toast_displayed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("fiscal_notif_org_user_dedupe_uq").on(
      table.organizationId,
      table.userId,
      table.dedupeKey,
    ),
    foreignKey({
      name: "fiscal_notif_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "fiscal_notif_doc_fk",
      columns: [table.organizationId, table.fiscalDocumentId],
      foreignColumns: [fiscalDocuments.organizationId, fiscalDocuments.id],
    }).onDelete("cascade"),
    index("fiscal_notif_user_unread_idx").on(
      table.organizationId,
      table.locationId,
      table.userId,
      table.readAt,
      table.createdAt,
    ),
    check(
      "fiscal_notif_severity_chk",
      sql`${table.severity} IN ('info', 'success', 'warning', 'destructive')`,
    ),
  ],
);

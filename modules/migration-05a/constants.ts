import type { LegacyDataset, LegacyEntityType } from "@/db/schema/migration";

export const MIGRATION_05A_PARSER_VERSION = "05a-v1";
export const MIGRATION_05A_SOURCE_SYSTEM = "appbeleza" as const;

export const MAX_SOURCE_FILE_BYTES = 25 * 1024 * 1024; // 25 MiB
export const MAX_XLSX_UNCOMPRESSED_BYTES = 80 * 1024 * 1024; // 80 MiB
export const MAX_XLSX_ENTRIES = 200;
export const MAX_ROWS_PER_DATASET = 50_000;

export const DEFAULT_LEGACY_TIMEZONE = "America/Cuiaba";

export const DEMO_ORGANIZATION_SLUGS: ReadonlySet<string> = new Set([
  "escovato-demo",
  "atelie-brisa-demo",
]);

/**
 * Colunas sensíveis ou de apresentação/autenticação do legado que NUNCA podem ser
 * importadas, armazenadas como credencial/HTML ou usadas como ID de entidade.
 */
export const FORBIDDEN_LEGACY_COLUMNS: ReadonlySet<string> = new Set([
  "senha",
  "password",
  "pass",
  "hash",
  "token",
  "cookie",
  "session",
  "sessao",
  "login",
  "usuario",
  "user",
  "username",
  "dt_rowid",
  "dtrowid",
  "acoes",
  "actions",
  "botoes",
  "buttons",
  "html",
  "foto",
  "imagem",
  "avatar",
  "url_foto",
  "photo_url",
]);

/**
 * Colunas de metadados legados sem destino operacional direto (registradas como
 * não mapeadas para transparência e LGPD/política de necessidade).
 */
export const UNMAPPED_METADATA_COLUMNS: ReadonlySet<string> = new Set([
  "rg",
  "sexo",
  "genero",
  "imagem",
  "foto",
  "avatar",
  "login",
  "usuario",
  "pontos",
  "ultima_visita",
  "ultimo_atendimento",
  "dt_rowid",
  "disp",
  "disponivel",
  "ser_dis_apresentacao",
  "gestor",
  "pes_gestor",
  "tca_codigo",
  "tca_descricao",
  "categoria",
]);

export const DATASET_PRIMARY_ENTITY: Record<LegacyDataset, LegacyEntityType> = {
  customers_active: "customer_profile",
  customers_removed: "customer_profile",
  professionals_active: "professional_profile",
  professionals_removed: "professional_profile",
  services: "service",
  services_removed_from_history: "service",
  products_catalog: "product",
  products_removed_from_history: "product",
  payment_methods_base: "payment_method",
  packages_catalog: "package_definition",
  combos_catalog: "combo_definition",
  package_sales: "package_sale",
  commands_customers: "command",
  commands_professionals: "command",
  command_items: "command_item",
  command_payments: "command_payment",
  commissions_history: "commission_entry",
  fiscal_emissions_history: "legacy_fiscal_document",
  payment_types_05c: "payment_method",
  location_operating_hours_05c: "location_operating_hour",
  professional_schedules_05c: "professional_weekly_schedule",
  professional_services_05c: "professional_service",
  commission_proposals_05c: "commission_rule",
  agenda_appointments_05c: "appointment",
  agenda_blocks_05c: "schedule_exception",
};

export const REASON_CODES = {
  // Identidade e proveniência
  MISSING_LEGACY_ID_PROVISIONAL: "MISSING_LEGACY_ID_PROVISIONAL",
  DUPLICATE_LEGACY_ID_IN_BATCH: "DUPLICATE_LEGACY_ID_IN_BATCH",
  EXPORT_WITHOUT_ID_REQUIRES_REVIEW: "EXPORT_WITHOUT_ID_REQUIRES_REVIEW",
  EXISTING_MAPPING_UNCHANGED: "EXISTING_MAPPING_UNCHANGED",
  EXISTING_MAPPING_CHANGED_PROPOSED_UPDATE:
    "EXISTING_MAPPING_CHANGED_PROPOSED_UPDATE",
  UNMATCHED_ID_RECONCILIATION: "UNMATCHED_ID_RECONCILIATION",
  FORMULA_CELL_TREATED_AS_DATA: "FORMULA_CELL_TREATED_AS_DATA",

  // Clientes
  MISSING_FULL_NAME: "MISSING_FULL_NAME",
  INVALID_PHONE_MISSING: "INVALID_PHONE_MISSING",
  INVALID_PHONE_TOO_SHORT: "INVALID_PHONE_TOO_SHORT",
  INVALID_PHONE_FORMAT: "INVALID_PHONE_FORMAT",
  INVALID_SECONDARY_PHONE: "INVALID_SECONDARY_PHONE",
  INVALID_CPF: "INVALID_CPF",
  INVALID_EMAIL: "INVALID_EMAIL",
  INVALID_BIRTH_DATE: "INVALID_BIRTH_DATE",
  INVALID_ADDRESS_CEP: "INVALID_ADDRESS_CEP",
  INVALID_ADDRESS_STATE: "INVALID_ADDRESS_STATE",
  INVALID_REGISTERED_AT: "INVALID_REGISTERED_AT",
  DUPLICATE_CPF_IN_BATCH: "DUPLICATE_CPF_IN_BATCH",
  CPF_CONFLICT_WITH_EXISTING: "CPF_CONFLICT_WITH_EXISTING",
  SHARED_TUPLE_DISTINCT_LEGACY_ID: "SHARED_TUPLE_DISTINCT_LEGACY_ID",
  SHARED_PHONE_FAMILY_CANDIDATE: "SHARED_PHONE_FAMILY_CANDIDATE",
  HOMONYM_CANDIDATE: "HOMONYM_CANDIDATE",
  REMOVED_CUSTOMER_PRESERVED_INACTIVE: "REMOVED_CUSTOMER_PRESERVED_INACTIVE",
  REMOVED_HELD_FOR_LATER_DECISION: "REMOVED_HELD_FOR_LATER_DECISION",
  REMOVED_CANDIDATE_OVERLAP_WITH_ACTIVE:
    "REMOVED_CANDIDATE_OVERLAP_WITH_ACTIVE",
  CONFLICT_REMOVED_ACTIVE_CPF_OVERLAP: "CONFLICT_REMOVED_ACTIVE_CPF_OVERLAP",
  LEGACY_POINTS_METADATA_ONLY: "LEGACY_POINTS_METADATA_ONLY",
  LEGACY_LOGIN_IGNORED_NO_AUTH: "LEGACY_LOGIN_IGNORED_NO_AUTH",
  LEGACY_PHONE_PENDING_CORRECTION: "LEGACY_PHONE_PENDING_CORRECTION",
  PENDING_MANIFEST_ATTACHED: "PENDING_MANIFEST_ATTACHED",

  // Profissionais
  LEGACY_MANAGER_FLAG_NOT_GRANTED: "LEGACY_MANAGER_FLAG_NOT_GRANTED",
  REMOVED_PROFESSIONAL_PRESERVED_INACTIVE:
    "REMOVED_PROFESSIONAL_PRESERVED_INACTIVE",
  SCHEDULE_AND_SERVICES_PENDING_CONFIRMATION:
    "SCHEDULE_AND_SERVICES_PENDING_CONFIRMATION",
  PERSON_MATCH_BY_VALID_CPF: "PERSON_MATCH_BY_VALID_CPF",
  PERSON_MATCH_BY_OFFICIAL_ID: "PERSON_MATCH_BY_OFFICIAL_ID",
  CANDIDATE_EXISTING_CUSTOMER_NEEDS_REVIEW:
    "CANDIDATE_EXISTING_CUSTOMER_NEEDS_REVIEW",
  SEPARATE_IDENTITY_CONTACT_OVERLAP_FLAGGED:
    "SEPARATE_IDENTITY_CONTACT_OVERLAP_FLAGGED",
  DISP_EMPTY_NOT_INFERRED: "DISP_EMPTY_NOT_INFERRED",

  // Serviços e comissões
  MISSING_SERVICE_NAME: "MISSING_SERVICE_NAME",
  INVALID_PRICE_FORMAT: "INVALID_PRICE_FORMAT",
  INVALID_DURATION_FORMAT: "INVALID_DURATION_FORMAT",
  INVALID_DURATION_OUT_OF_RANGE: "INVALID_DURATION_OUT_OF_RANGE",
  INVALID_COMMISSION_FORMAT: "INVALID_COMMISSION_FORMAT",
  MISSING_CATEGORY_PENDING: "MISSING_CATEGORY_PENDING",
  BOOKABLE_PENDING_CONFIRMATION: "BOOKABLE_PENDING_CONFIRMATION",
  COMMISSION_EMPTY_UNCONFIGURED: "COMMISSION_EMPTY_UNCONFIGURED",
  COMMISSION_100_REQUIRES_REVIEW: "COMMISSION_100_REQUIRES_REVIEW",
  COMMISSION_RULE_DEFERRED_PENDING_POLICY:
    "COMMISSION_RULE_DEFERRED_PENDING_POLICY",
  SERVICE_NAME_CONFLICT_WITH_EXISTING: "SERVICE_NAME_CONFLICT_WITH_EXISTING",
  SERVICE_DUPLICATE_NAME_IN_BATCH: "SERVICE_DUPLICATE_NAME_IN_BATCH",

  // Pacotes, combos e vendas (somente prévia em staging)
  PACKAGE_COMPOSITION_PENDING: "PACKAGE_COMPOSITION_PENDING",
  COMBO_COMPOSITION_PENDING: "COMBO_COMPOSITION_PENDING",
  PACKAGE_SALE_PREVIEW_ONLY_NO_FINANCIAL_POSTING:
    "PACKAGE_SALE_PREVIEW_ONLY_NO_FINANCIAL_POSTING",
  PACKAGE_USAGE_HISTORY_PENDING: "PACKAGE_USAGE_HISTORY_PENDING",
  ORPHAN_CUSTOMER_LEGACY_ID: "ORPHAN_CUSTOMER_LEGACY_ID",
  ORPHAN_PACKAGE_LEGACY_ID: "ORPHAN_PACKAGE_LEGACY_ID",
  SESSION_COUNT_MISMATCH: "SESSION_COUNT_MISMATCH",
  ANOMALOUS_EXPIRY_DATE_REQUIRES_REVIEW:
    "ANOMALOUS_EXPIRY_DATE_REQUIRES_REVIEW",
  INVALID_EXPIRY_DATE: "INVALID_EXPIRY_DATE",
  ORIGINAL_CREDIT_PRESERVED_NON_PROPORTIONAL:
    "ORIGINAL_CREDIT_PRESERVED_NON_PROPORTIONAL",
} as const;

export type ReasonCode = (typeof REASON_CODES)[keyof typeof REASON_CODES];

export function normalizeColumnKey(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function isForbiddenLegacyColumn(rawKey: string): boolean {
  const norm = normalizeColumnKey(rawKey);
  if (FORBIDDEN_LEGACY_COLUMNS.has(norm)) return true;
  return /(senha|password|secret|token|cookie|sessao|session|dt_rowid)/i.test(
    norm,
  );
}

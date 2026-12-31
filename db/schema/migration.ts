import { sql } from "drizzle-orm";
import {
  boolean,
  check,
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
import { commands } from "./commands";
import { locations, organizations } from "./tenants";

export const LEGACY_SOURCE_SYSTEMS = ["appbeleza"] as const;
export type LegacySourceSystem = (typeof LEGACY_SOURCE_SYSTEMS)[number];

export const LEGACY_BATCH_KINDS = [
  "base_05a",
  "base_05a_r2",
  "customers_active",
  "customers_removed",
  "professionals_active",
  "professionals_removed",
  "services",
  "products_catalog",
  "packages_catalog",
  "combos_catalog",
  "package_sales",
  "history_05b",
  "operational_05c",
  "delta_05c",
] as const;
export type LegacyBatchKind = (typeof LEGACY_BATCH_KINDS)[number];

export const LEGACY_BATCH_MODES = ["dry_run", "stage", "apply"] as const;
export type LegacyBatchMode = (typeof LEGACY_BATCH_MODES)[number];

export const LEGACY_BATCH_STATUSES = [
  "staging",
  "previewed",
  "applying",
  "applied",
  "failed",
  "rolled_back",
] as const;
export type LegacyBatchStatus = (typeof LEGACY_BATCH_STATUSES)[number];

export const LEGACY_DATASETS = [
  "customers_active",
  "customers_removed",
  "professionals_active",
  "professionals_removed",
  "services",
  "services_removed_from_history",
  "products_catalog",
  "products_removed_from_history",
  "payment_methods_base",
  "packages_catalog",
  "combos_catalog",
  "package_sales",
  "commands_customers",
  "commands_professionals",
  "command_items",
  "command_payments",
  "commissions_history",
  "fiscal_emissions_history",
  "payment_types_05c",
  "location_operating_hours_05c",
  "professional_schedules_05c",
  "professional_services_05c",
  "commission_proposals_05c",
  "agenda_appointments_05c",
  "agenda_blocks_05c",
] as const;
export type LegacyDataset = (typeof LEGACY_DATASETS)[number];

export const LEGACY_ENTITY_TYPES = [
  "person",
  "customer_profile",
  "staff_member",
  "professional_profile",
  "service",
  "product",
  "payment_method",
  "commission_rule",
  "package_definition",
  "combo_definition",
  "package_sale",
  "command",
  "command_item",
  "command_payment",
  "commission_entry",
  "legacy_fiscal_document",
  "location_operating_hour",
  "professional_weekly_schedule",
  "professional_service",
  "schedule_exception",
  "appointment",
] as const;
export type LegacyEntityType = (typeof LEGACY_ENTITY_TYPES)[number];

export const LEGACY_FISCAL_DOCUMENT_KINDS = [
  "service",
  "package_service",
  "product",
  "other",
] as const;
export type LegacyFiscalDocumentKind =
  (typeof LEGACY_FISCAL_DOCUMENT_KINDS)[number];

export const LEGACY_FISCAL_DOCUMENT_STATUSES = [
  "authorized",
  "cancelled",
  "cancellation_denied",
  "denied",
  "pending",
] as const;
export type LegacyFiscalDocumentStatus =
  (typeof LEGACY_FISCAL_DOCUMENT_STATUSES)[number];

export const LEGACY_ID_KINDS = ["official_id", "provisional_row"] as const;
export type LegacyIdKind = (typeof LEGACY_ID_KINDS)[number];

export const LEGACY_MAPPING_STATUSES = [
  "active",
  "linked_alias",
  "provisional",
  "promoted",
  "rolled_back",
] as const;
export type LegacyMappingStatus = (typeof LEGACY_MAPPING_STATUSES)[number];

export const LEGACY_STAGING_CLASSIFICATIONS = [
  "valid_new",
  "linkable_existing",
  "proposed_update",
  "duplicate_tuple_distinct_id",
  "duplicate_in_batch",
  "conflict_requires_review",
  "invalid_data",
  "unimportable",
  "staged_preview_only",
] as const;
export type LegacyStagingClassification =
  (typeof LEGACY_STAGING_CLASSIFICATIONS)[number];

export const LEGACY_STAGING_ACTIONS = [
  "pending",
  "created",
  "linked",
  "updated",
  "skipped_unchanged",
  "skipped_review",
  "skipped_invalid",
  "staged_only",
  "rolled_back",
] as const;
export type LegacyStagingAction = (typeof LEGACY_STAGING_ACTIONS)[number];

export const LEGACY_RESOLUTION_DECISIONS = [
  "create_separate",
  "link_to_existing",
  "update_existing",
  "ignore_row",
] as const;
export type LegacyResolutionDecision =
  (typeof LEGACY_RESOLUTION_DECISIONS)[number];

export type LegacySourceFileMetadata = {
  dataset: LegacyDataset;
  filename: string;
  format: "xlsx" | "json";
  sha256: string;
  byteSize: number;
  rowCount: number;
  idFileFilename?: string | null;
  idFileSha256?: string | null;
  capturedAt?: string | null;
};

export type LegacyConflictCandidate = {
  candidateType: "existing_db" | "same_batch";
  targetEntityId?: string | null;
  otherRowNumber?: number | null;
  otherDataset?: LegacyDataset | null;
  otherLegacyId?: string | null;
  matchKinds: string[];
};

/**
 * Lotes versionados de migração legada (Plano 05A/05B), escopados por organização e unidade.
 * - Registra checksum dos arquivos, versão do parser, resumo estritamente agregado (zero PII)
 *   e trilha de aplicação/rollback.
 * - Índice único parcial impede aplicação concorrente ou duplicada do mesmo checksum.
 */
export const legacyMigrationBatches = pgTable(
  "legacy_migration_batches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    sourceSystem: text("source_system")
      .$type<LegacySourceSystem>()
      .notNull()
      .default("appbeleza"),
    batchKind: text("batch_kind")
      .$type<LegacyBatchKind>()
      .notNull()
      .default("base_05a"),
    mode: text("mode")
      .$type<LegacyBatchMode>()
      .notNull()
      .default("dry_run"),
    status: text("status")
      .$type<LegacyBatchStatus>()
      .notNull()
      .default("previewed"),
    parserVersion: text("parser_version").notNull(),
    manifestChecksum: text("manifest_checksum").notNull(),
    sourceFilesMetadata: jsonb("source_files_metadata")
      .$type<LegacySourceFileMetadata[]>()
      .notNull()
      .default([]),
    capturedAt: timestamp("captured_at", { withTimezone: true }),
    summary: jsonb("summary")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    optionsSnapshot: jsonb("options_snapshot")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    version: integer("version").notNull().default(1),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    appliedByUserId: text("applied_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    rolledBackByUserId: text("rolled_back_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    rollbackReason: text("rollback_reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    appliedAt: timestamp("applied_at", { withTimezone: true }),
    rolledBackAt: timestamp("rolled_back_at", { withTimezone: true }),
  },
  (table) => [
    unique("legacy_batches_org_id_uq").on(table.organizationId, table.id),
    foreignKey({
      name: "legacy_batches_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    uniqueIndex("legacy_batches_org_active_checksum_uidx")
      .on(
        table.organizationId,
        table.sourceSystem,
        table.batchKind,
        table.manifestChecksum,
      )
      .where(sql`${table.status} IN ('applying', 'applied')`),
    index("legacy_batches_org_status_created_idx").on(
      table.organizationId,
      table.status,
      table.createdAt,
    ),
    check(
      "legacy_batches_source_chk",
      sql`${table.sourceSystem} IN ('appbeleza')`,
    ),
    check(
      "legacy_batches_kind_chk",
      sql`${table.batchKind} IN ('base_05a', 'base_05a_r2', 'customers_active', 'customers_removed', 'professionals_active', 'professionals_removed', 'services', 'products_catalog', 'packages_catalog', 'combos_catalog', 'package_sales', 'history_05b', 'operational_05c', 'delta_05c')`,
    ),
    check(
      "legacy_batches_mode_chk",
      sql`${table.mode} IN ('dry_run', 'stage', 'apply')`,
    ),
    check(
      "legacy_batches_status_chk",
      sql`${table.status} IN ('staging', 'previewed', 'applying', 'applied', 'failed', 'rolled_back')`,
    ),
    check("legacy_batches_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Tabela canônica de mapeamento tenant + origem + entidade + ID legado -> UUID destino.
 * - Preserva IDs oficiais do AppBeleza (Codigo, Pes_Codigo, Ser_Codigo, CBo_Codigo, PPa_Codigo)
 *   para reconciliação 05A e histórico futuro 05B.
 * - Separa explicitamente `official_id` de `provisional_row`, permitindo promoção controlada.
 * - Rastreia `created_target_in_batch` para rollback cirúrgico sem jamais apagar entidades pré-existentes.
 */
export const legacyEntityMappings = pgTable(
  "legacy_entity_mappings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    sourceSystem: text("source_system")
      .$type<LegacySourceSystem>()
      .notNull()
      .default("appbeleza"),
    entityType: text("entity_type").$type<LegacyEntityType>().notNull(),
    legacyId: text("legacy_id").notNull(),
    idKind: text("id_kind")
      .$type<LegacyIdKind>()
      .notNull()
      .default("official_id"),
    sourceDataset: text("source_dataset").$type<LegacyDataset>().notNull(),
    sourceIdField: text("source_id_field"),
    targetEntityId: uuid("target_entity_id"),
    targetTable: text("target_table"),
    createdByBatchId: uuid("created_by_batch_id"),
    createdTargetInBatch: boolean("created_target_in_batch")
      .notNull()
      .default(false),
    lastSeenBatchId: uuid("last_seen_batch_id"),
    rowFingerprint: text("row_fingerprint").notNull(),
    resolutionStatus: text("resolution_status")
      .$type<LegacyMappingStatus>()
      .notNull()
      .default("active"),
    promotedToLegacyId: text("promoted_to_legacy_id"),
    legacyMetadata: jsonb("legacy_metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("legacy_mappings_org_id_uq").on(table.organizationId, table.id),
    foreignKey({
      name: "legacy_mappings_org_created_batch_fk",
      columns: [table.organizationId, table.createdByBatchId],
      foreignColumns: [
        legacyMigrationBatches.organizationId,
        legacyMigrationBatches.id,
      ],
    }).onDelete("set null"),
    foreignKey({
      name: "legacy_mappings_org_seen_batch_fk",
      columns: [table.organizationId, table.lastSeenBatchId],
      foreignColumns: [
        legacyMigrationBatches.organizationId,
        legacyMigrationBatches.id,
      ],
    }).onDelete("set null"),
    uniqueIndex("legacy_mappings_org_src_entity_legacy_uidx")
      .on(
        table.organizationId,
        table.sourceSystem,
        table.entityType,
        table.legacyId,
      )
      .where(sql`${table.resolutionStatus} <> 'rolled_back'`),
    index("legacy_mappings_org_target_idx").on(
      table.organizationId,
      table.entityType,
      table.targetEntityId,
    ),
    index("legacy_mappings_org_batch_idx").on(
      table.organizationId,
      table.createdByBatchId,
    ),
    check(
      "legacy_mappings_source_chk",
      sql`${table.sourceSystem} IN ('appbeleza')`,
    ),
    check(
      "legacy_mappings_entity_type_chk",
      sql`${table.entityType} IN ('person', 'customer_profile', 'staff_member', 'professional_profile', 'service', 'product', 'payment_method', 'commission_rule', 'package_definition', 'combo_definition', 'package_sale', 'command', 'command_item', 'command_payment', 'commission_entry', 'legacy_fiscal_document', 'location_operating_hour', 'professional_weekly_schedule', 'professional_service', 'schedule_exception', 'appointment')`,
    ),
    check(
      "legacy_mappings_id_kind_chk",
      sql`${table.idKind} IN ('official_id', 'provisional_row')`,
    ),
    check(
      "legacy_mappings_dataset_chk",
      sql`${table.sourceDataset} IN ('customers_active', 'customers_removed', 'professionals_active', 'professionals_removed', 'services', 'services_removed_from_history', 'products_catalog', 'products_removed_from_history', 'payment_methods_base', 'packages_catalog', 'combos_catalog', 'package_sales', 'commands_customers', 'commands_professionals', 'command_items', 'command_payments', 'commissions_history', 'fiscal_emissions_history', 'payment_types_05c', 'location_operating_hours_05c', 'professional_schedules_05c', 'professional_services_05c', 'commission_proposals_05c', 'agenda_appointments_05c', 'agenda_blocks_05c')`,
    ),
    check(
      "legacy_mappings_status_chk",
      sql`${table.resolutionStatus} IN ('active', 'linked_alias', 'provisional', 'promoted', 'rolled_back')`,
    ),
    check(
      "legacy_mappings_legacy_id_chk",
      sql`length(btrim(${table.legacyId})) > 0 AND (${table.idKind} = 'provisional_row' OR ${table.legacyId} NOT LIKE 'provisional:%')`,
    ),
    check("legacy_mappings_version_chk", sql`${table.version} >= 1`),
  ],
);

/**
 * Registros de staging por linha de origem (ambiente protegido da organização).
 * - Contabiliza 100% das linhas sem descarte silencioso.
 * - Registra classificação, códigos de motivo, campos não mapeados, candidatos de conflito
 *   e decisão humana auditável de resolução.
 */
export const legacyStagingRecords = pgTable(
  "legacy_staging_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    batchId: uuid("batch_id").notNull(),
    dataset: text("dataset").$type<LegacyDataset>().notNull(),
    entityType: text("entity_type").$type<LegacyEntityType>().notNull(),
    rowNumber: integer("row_number").notNull(),
    sourceSheet: text("source_sheet"),
    legacyId: text("legacy_id"),
    sourceIdField: text("source_id_field"),
    rowFingerprint: text("row_fingerprint").notNull(),
    classification: text("classification")
      .$type<LegacyStagingClassification>()
      .notNull(),
    actionTaken: text("action_taken")
      .$type<LegacyStagingAction>()
      .notNull()
      .default("pending"),
    reasonCodes: jsonb("reason_codes").$type<string[]>().notNull().default([]),
    unmappedFields: jsonb("unmapped_fields")
      .$type<string[]>()
      .notNull()
      .default([]),
    normalizedPayload: jsonb("normalized_payload")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    conflictCandidates: jsonb("conflict_candidates")
      .$type<LegacyConflictCandidate[]>()
      .notNull()
      .default([]),
    resolutionDecision: text("resolution_decision").$type<
      LegacyResolutionDecision | null
    >(),
    resolutionTargetId: uuid("resolution_target_id"),
    resolutionNotes: text("resolution_notes"),
    resolvedByUserId: text("resolved_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    targetEntityId: uuid("target_entity_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("legacy_staging_batch_dataset_row_uq").on(
      table.batchId,
      table.dataset,
      table.rowNumber,
    ),
    foreignKey({
      name: "legacy_staging_org_batch_fk",
      columns: [table.organizationId, table.batchId],
      foreignColumns: [
        legacyMigrationBatches.organizationId,
        legacyMigrationBatches.id,
      ],
    }).onDelete("cascade"),
    index("legacy_staging_org_batch_class_idx").on(
      table.organizationId,
      table.batchId,
      table.classification,
    ),
    index("legacy_staging_org_entity_legacy_idx").on(
      table.organizationId,
      table.entityType,
      table.legacyId,
    ),
    check(
      "legacy_staging_dataset_chk",
      sql`${table.dataset} IN ('customers_active', 'customers_removed', 'professionals_active', 'professionals_removed', 'services', 'services_removed_from_history', 'products_catalog', 'products_removed_from_history', 'payment_methods_base', 'packages_catalog', 'combos_catalog', 'package_sales', 'commands_customers', 'commands_professionals', 'command_items', 'command_payments', 'commissions_history', 'fiscal_emissions_history', 'payment_types_05c', 'location_operating_hours_05c', 'professional_schedules_05c', 'professional_services_05c', 'commission_proposals_05c', 'agenda_appointments_05c', 'agenda_blocks_05c')`,
    ),
    check(
      "legacy_staging_entity_type_chk",
      sql`${table.entityType} IN ('person', 'customer_profile', 'staff_member', 'professional_profile', 'service', 'product', 'payment_method', 'commission_rule', 'package_definition', 'combo_definition', 'package_sale', 'command', 'command_item', 'command_payment', 'commission_entry', 'legacy_fiscal_document', 'location_operating_hour', 'professional_weekly_schedule', 'professional_service', 'schedule_exception', 'appointment')`,
    ),
    check("legacy_staging_row_number_chk", sql`${table.rowNumber} >= 1`),
    check(
      "legacy_staging_class_chk",
      sql`${table.classification} IN ('valid_new', 'linkable_existing', 'proposed_update', 'duplicate_tuple_distinct_id', 'duplicate_in_batch', 'conflict_requires_review', 'invalid_data', 'unimportable', 'staged_preview_only')`,
    ),
    check(
      "legacy_staging_action_chk",
      sql`${table.actionTaken} IN ('pending', 'created', 'linked', 'updated', 'skipped_unchanged', 'skipped_review', 'skipped_invalid', 'staged_only', 'rolled_back')`,
    ),
    check(
      "legacy_staging_resolution_chk",
      sql`${table.resolutionDecision} IS NULL OR ${table.resolutionDecision} IN ('create_separate', 'link_to_existing', 'update_existing', 'ignore_row')`,
    ),
  ],
);

/**
 * Arquivo histórico fiscal somente leitura (Plano 05B).
 * - Fisicamente isolado de `fiscal_documents`, `fiscal_jobs`, `fiscal_issuers` e `fiscal_sequences`.
 * - Impossibilidade estrutural de reemissão, fila ou transmissão de notas antigas do sistema legado.
 */
export const legacyFiscalDocuments = pgTable(
  "legacy_fiscal_documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id").notNull(),
    batchId: uuid("batch_id"),
    commandId: uuid("command_id"),
    sourceSystem: text("source_system")
      .$type<LegacySourceSystem>()
      .notNull()
      .default("appbeleza"),
    legacyDocumentKey: text("legacy_document_key").notNull(),
    legacyDocumentNumber: text("legacy_document_number"),
    legacyCommandCode: text("legacy_command_code"),
    legacyItemLabel: text("legacy_item_label"),
    documentKind: text("document_kind")
      .$type<LegacyFiscalDocumentKind>()
      .notNull()
      .default("service"),
    legacyStatus: text("legacy_status")
      .$type<LegacyFiscalDocumentStatus>()
      .notNull(),
    amountCents: integer("amount_cents").notNull().default(0),
    issuedAt: timestamp("issued_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancellationReason: text("cancellation_reason"),
    xmlSha256: text("xml_sha256"),
    legacyMetadata: jsonb("legacy_metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("legacy_fiscal_docs_org_id_uq").on(table.organizationId, table.id),
    uniqueIndex("legacy_fiscal_docs_org_src_key_uidx").on(
      table.organizationId,
      table.sourceSystem,
      table.legacyDocumentKey,
    ),
    foreignKey({
      name: "legacy_fiscal_docs_org_loc_fk",
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "legacy_fiscal_docs_org_batch_fk",
      columns: [table.organizationId, table.batchId],
      foreignColumns: [
        legacyMigrationBatches.organizationId,
        legacyMigrationBatches.id,
      ],
    }).onDelete("set null"),
    foreignKey({
      name: "legacy_fiscal_docs_org_loc_cmd_fk",
      columns: [table.organizationId, table.locationId, table.commandId],
      foreignColumns: [
        commands.organizationId,
        commands.locationId,
        commands.id,
      ],
    }).onDelete("set null"),
    index("legacy_fiscal_docs_org_loc_status_idx").on(
      table.organizationId,
      table.locationId,
      table.legacyStatus,
      table.issuedAt,
    ),
    index("legacy_fiscal_docs_org_cmd_idx").on(
      table.organizationId,
      table.commandId,
    ),
    index("legacy_fiscal_docs_org_batch_idx").on(
      table.organizationId,
      table.batchId,
    ),
    check(
      "legacy_fiscal_docs_source_chk",
      sql`${table.sourceSystem} IN ('appbeleza')`,
    ),
    check(
      "legacy_fiscal_docs_kind_chk",
      sql`${table.documentKind} IN ('service', 'package_service', 'product', 'other')`,
    ),
    check(
      "legacy_fiscal_docs_status_chk",
      sql`${table.legacyStatus} IN ('authorized', 'cancelled', 'cancellation_denied', 'denied', 'pending')`,
    ),
    check(
      "legacy_fiscal_docs_amount_chk",
      sql`${table.amountCents} >= 0`,
    ),
    check(
      "legacy_fiscal_docs_key_chk",
      sql`length(btrim(${table.legacyDocumentKey})) > 0`,
    ),
  ],
);

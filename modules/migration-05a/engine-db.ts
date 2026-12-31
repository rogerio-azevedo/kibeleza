import crypto from "node:crypto";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "@/db/schema";
import {
  appointments,
  auditEvents,
  commandItems,
  commands,
  commissionEntries,
  commissionPayouts,
  commissionRules,
  customerProfiles,
  fiscalDocuments,
  fiscalServiceProfiles,
  legacyEntityMappings,
  legacyMigrationBatches,
  legacyStagingRecords,
  locations,
  organizations,
  personRegistrationPendings,
  persons,
  professionalProfiles,
  professionalScheduleExceptions,
  professionalServices,
  professionalWeeklySchedules,
  receivables,
  serviceMaterialTemplates,
  services,
  staffLocationLinks,
  staffMembers,
  tipPayoutEntries,
  type LegacyDataset,
  type LegacyEntityType,
  type LegacyResolutionDecision,
  type LegacyStagingAction,
  type ProfessionalColorToken,
  PROFESSIONAL_COLOR_TOKENS,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import {
  recordAuditEventInputSchema,
  sanitizeAuditMetadata,
  type AuditAction,
} from "@/modules/audit/schemas";
import {
  analyzeMigrationSources,
  type AggregatedPreviewReport,
  type AnalyzedMigrationPlan,
  type DatasetSourcePair,
  type ExistingTenantSnapshot,
  type NormalizedCustomerPayload,
  type NormalizedProfessionalPayload,
  type NormalizedServicePayload,
  type PlannedRegistrationPending,
  type StagedRowPlan,
} from "./analyzer";
import {
  DEMO_ORGANIZATION_SLUGS,
  MIGRATION_05A_PARSER_VERSION,
  MIGRATION_05A_SOURCE_SYSTEM,
} from "./constants";
import { normalizeOfficialLegacyId } from "./normalizers";
import type { LoadedPendingsManifest } from "./pendings-manifest";

export type MigrationDb = NodePgDatabase<typeof schema>;
type DbOrTx = Pick<MigrationDb, "select" | "insert" | "update" | "delete" | "execute">;

export type MigrationScope = {
  organizationId: string;
  organizationSlug: string;
  locationId: string;
  locationSlug: string;
  locationTimezone: string;
  actorUserId: string | null;
};

export type MigrationExecutionPath = "bulk_clean_new" | "row_by_row";

export type ApplyMigrationOptions = {
  approveUpdates?: boolean;
  allowDemoOrganization?: boolean;
  holdRemoved?: boolean;
  allowIncompleteLegacyPhone?: boolean;
  allowSeparateProfessionalContact?: boolean;
  pendingsManifest?: LoadedPendingsManifest | null;
  confirmedCommissionPolicy?: {
    createServiceDefaultRules: boolean;
    effectiveFrom: string;
  };
  /**
   * Validação executada DENTRO da transação após adquirir o advisory lock do tenant
   * (impede TOCTOU entre preflight aprovado e aplicação real em produção).
   */
  validatePlanInsideLock?: (
    plan: AnalyzedMigrationPlan,
    alreadyAppliedBatchId: string | null,
    snapshot: ExistingTenantSnapshot,
  ) => void;
  /** Quando true, registra evento de auditoria também em reexecução idempotente (zero writes operacionais). */
  recordIdempotentRetryAudit?: boolean;
  /** Metadados extras sem PII gravados em optionsSnapshot do lote. */
  extraOptionsSnapshot?: Record<string, unknown>;
  /** Metadados extras sem PII gravados em audit_events. */
  extraAuditMetadata?: Record<string, unknown>;
  /** Desabilita explicitamente o fast path bulk (uso em testes de paridade / diagnóstico). */
  disableBulkFastPath?: boolean;
  /** Hook exclusivo de testes de falha parcial e retry idempotente (caminho linha-a-linha). */
  _testInjectFailureAfterDataset?: LegacyDataset;
  /** Hook exclusivo de testes de falha parcial no meio do fast path bulk. */
  _testInjectFailureInBulkAfterTable?:
    | "persons"
    | "customer_profiles"
    | "services"
    | "legacy_entity_mappings";
};

export type ApplyMigrationResultDTO = {
  batchId: string;
  alreadyApplied: boolean;
  executionPath?: MigrationExecutionPath;
  manifestChecksum: string;
  report: AggregatedPreviewReport;
  executionCounts: {
    customersCreated: number;
    customersUpdated: number;
    customersLinked: number;
    professionalsCreated: number;
    professionalsUpdated: number;
    professionalsLinked: number;
    servicesCreated: number;
    servicesUpdated: number;
    commissionRulesCreated: number;
    pendingsOpened: number;
    stagedPreviewOnly: number;
    skippedUnchanged: number;
    skippedReview: number;
    skippedInvalid: number;
  };
};

export type RollbackMigrationResultDTO = {
  batchId: string;
  status: "rolled_back";
  deletedCounts: {
    registrationPendings: number;
    commissionRules: number;
    services: number;
    professionalProfiles: number;
    staffMembers: number;
    customerProfiles: number;
    persons: number;
  };
  preservedInUseCounts: {
    commissionRules: number;
    services: number;
    professionalProfiles: number;
    customerProfiles: number;
    persons: number;
  };
  mappingsRolledBack: number;
};

async function insertMigrationAudit(
  dbClient: DbOrTx,
  params: {
    organizationId: string;
    locationId: string;
    actorUserId: string | null;
    action: AuditAction;
    targetType: string;
    targetId: string | null;
    outcome: "succeeded" | "denied" | "failed";
    metadata: Record<string, unknown>;
  },
): Promise<void> {
  const parsed = recordAuditEventInputSchema.parse(params);
  await dbClient.insert(auditEvents).values({
    organizationId: parsed.organizationId ?? null,
    locationId: parsed.locationId ?? null,
    actorUserId: parsed.actorUserId ?? null,
    action: parsed.action,
    targetType: parsed.targetType,
    targetId: parsed.targetId ?? null,
    outcome: parsed.outcome,
    metadata: sanitizeAuditMetadata(parsed.metadata),
  });
}

async function acquireOrganizationMigrationLock(
  tx: DbOrTx,
  organizationId: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`migration_05a:${organizationId}`}))`,
  );
}

/**
 * Carrega snapshot somente-leitura do tenant para análise de conflitos e idempotência.
 * Estritamente isolado por `organizationId`.
 */
export async function loadExistingTenantSnapshot(
  db: DbOrTx,
  organizationId: string,
): Promise<ExistingTenantSnapshot> {
  const mappingRows = await db
    .select({
      id: legacyEntityMappings.id,
      entityType: legacyEntityMappings.entityType,
      legacyId: legacyEntityMappings.legacyId,
      idKind: legacyEntityMappings.idKind,
      sourceDataset: legacyEntityMappings.sourceDataset,
      targetEntityId: legacyEntityMappings.targetEntityId,
      rowFingerprint: legacyEntityMappings.rowFingerprint,
      resolutionStatus: legacyEntityMappings.resolutionStatus,
    })
    .from(legacyEntityMappings)
    .where(
      and(
        eq(legacyEntityMappings.organizationId, organizationId),
        eq(legacyEntityMappings.sourceSystem, MIGRATION_05A_SOURCE_SYSTEM),
        ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
      ),
    );
  const personRows = await db
    .select({
      id: persons.id,
      fullNameNormalized: persons.fullNameNormalized,
      phoneE164: persons.phoneE164,
      email: persons.email,
      cpf: persons.cpf,
      status: persons.status,
    })
    .from(persons)
    .where(eq(persons.organizationId, organizationId));
  const customerRows = await db
    .select({
      id: customerProfiles.id,
      personId: customerProfiles.personId,
    })
    .from(customerProfiles)
    .where(eq(customerProfiles.organizationId, organizationId));
  const staffRows = await db
    .select({
      id: staffMembers.id,
      personId: staffMembers.personId,
    })
    .from(staffMembers)
    .where(eq(staffMembers.organizationId, organizationId));
  const profRows = await db
    .select({
      id: professionalProfiles.id,
      personId: professionalProfiles.personId,
    })
    .from(professionalProfiles)
    .where(eq(professionalProfiles.organizationId, organizationId));
  const serviceRows = await db
    .select({
      id: services.id,
      nameNormalized: services.nameNormalized,
      priceCents: services.priceCents,
      durationMinutes: services.durationMinutes,
      status: services.status,
    })
    .from(services)
    .where(eq(services.organizationId, organizationId));

  const customerByPerson = new Map(customerRows.map((c) => [c.personId, c.id]));
  const staffByPerson = new Map(staffRows.map((s) => [s.personId, s.id]));
  const profByPerson = new Map(profRows.map((p) => [p.personId, p.id]));

  const snapshot: ExistingTenantSnapshot = {
    mappingsByEntityAndLegacyId: new Map(),
    hasAnyMappingsByDataset: new Set(),
    personsByCpf: new Map(),
    personsByPhone: new Map(),
    personsByEmail: new Map(),
    personsByName: new Map(),
    servicesByNameNormalized: new Map(),
    baselineCounts: {
      persons: personRows.length,
      customers: customerRows.length,
      staff: staffRows.length,
      professionals: profRows.length,
      services: serviceRows.length,
      activeMappings: mappingRows.length,
    },
  };

  for (const m of mappingRows) {
    snapshot.mappingsByEntityAndLegacyId.set(`${m.entityType}:${m.legacyId}`, {
      mappingId: m.id,
      entityType: m.entityType,
      legacyId: m.legacyId,
      idKind: m.idKind,
      targetEntityId: m.targetEntityId,
      rowFingerprint: m.rowFingerprint,
      resolutionStatus: m.resolutionStatus,
    });
    snapshot.hasAnyMappingsByDataset.add(m.sourceDataset);
  }

  for (const p of personRows) {
    const customerProfileId = customerByPerson.get(p.id) ?? null;
    const staffMemberId = staffByPerson.get(p.id) ?? null;
    const professionalProfileId = profByPerson.get(p.id) ?? null;

    if (p.cpf) {
      snapshot.personsByCpf.set(p.cpf, {
        personId: p.id,
        customerProfileId,
        staffMemberId,
        professionalProfileId,
        status: p.status,
      });
    }

    if (p.phoneE164) {
      const phoneList = snapshot.personsByPhone.get(p.phoneE164) ?? [];
      phoneList.push({
        personId: p.id,
        fullNameNormalized: p.fullNameNormalized,
        customerProfileId,
        staffMemberId,
        status: p.status,
      });
      snapshot.personsByPhone.set(p.phoneE164, phoneList);
    }

    if (p.email) {
      const emailList = snapshot.personsByEmail.get(p.email) ?? [];
      emailList.push({
        personId: p.id,
        fullNameNormalized: p.fullNameNormalized,
        customerProfileId,
        staffMemberId,
        status: p.status,
      });
      snapshot.personsByEmail.set(p.email, emailList);
    }

    const nameList = snapshot.personsByName.get(p.fullNameNormalized) ?? [];
    nameList.push({
      personId: p.id,
      phoneE164: p.phoneE164,
      customerProfileId,
      staffMemberId,
      status: p.status,
    });
    snapshot.personsByName.set(p.fullNameNormalized, nameList);
  }

  for (const svc of serviceRows) {
    snapshot.servicesByNameNormalized.set(svc.nameNormalized, {
      serviceId: svc.id,
      priceCents: svc.priceCents,
      durationMinutes: svc.durationMinutes,
      status: svc.status,
    });
  }

  return snapshot;
}

/**
 * Resolve escopo de organização + unidade por slugs (uso exclusivo de CLI local).
 */
export async function resolveTenantScopeForLocalCli(
  db: MigrationDb,
  params: {
    organizationSlug: string;
    locationSlug: string;
    allowDemoOrganization?: boolean;
  },
): Promise<MigrationScope> {
  if (
    !params.allowDemoOrganization &&
    DEMO_ORGANIZATION_SLUGS.has(params.organizationSlug.trim().toLowerCase())
  ) {
    throw new DomainError(
      "CONFLICT",
      `A organização "${params.organizationSlug}" é um ambiente demo local. Preserve o demo ou informe explicitamente --allow-demo-org se desejar apenas inspecionar.`,
    );
  }

  const [row] = await db
    .select({
      organizationId: organizations.id,
      organizationSlug: organizations.slug,
      locationId: locations.id,
      locationSlug: locations.slug,
      locationTimezone: locations.timezone,
    })
    .from(organizations)
    .innerJoin(
      locations,
      and(
        eq(locations.organizationId, organizations.id),
        eq(locations.slug, params.locationSlug),
        eq(locations.status, "active"),
      ),
    )
    .where(
      and(
        eq(organizations.slug, params.organizationSlug),
        eq(organizations.status, "active"),
      ),
    )
    .limit(1);

  if (!row) {
    throw new DomainError(
      "NOT_FOUND",
      `Organização "${params.organizationSlug}" / unidade "${params.locationSlug}" não encontrada ou inativa.`,
    );
  }

  return {
    ...row,
    actorUserId: null,
  };
}

function buildEffectiveLegacyId(
  batchId: string,
  plan: StagedRowPlan,
): { legacyId: string; idKind: "official_id" | "provisional_row" } {
  if (plan.legacyId && plan.idKind === "official_id") {
    return { legacyId: plan.legacyId, idKind: "official_id" };
  }
  return {
    legacyId: `provisional:${batchId}:${plan.dataset}:${plan.rowNumber}`,
    idKind: "provisional_row",
  };
}

function pickColorToken(index: number): ProfessionalColorToken {
  return PROFESSIONAL_COLOR_TOKENS[index % PROFESSIONAL_COLOR_TOKENS.length]!;
}

export async function executePreviewForScope(
  db: MigrationDb,
  params: {
    scope: MigrationScope;
    sources: Partial<Record<LegacyDataset, DatasetSourcePair>>;
    referenceDate?: Date;
    holdRemoved?: boolean;
    allowIncompleteLegacyPhone?: boolean;
    allowSeparateProfessionalContact?: boolean;
    pendingsManifest?: LoadedPendingsManifest | null;
  },
): Promise<AnalyzedMigrationPlan> {
  const snapshot = await loadExistingTenantSnapshot(
    db,
    params.scope.organizationId,
  );
  return analyzeMigrationSources({
    sources: params.sources,
    existingTenant: snapshot,
    timezone: params.scope.locationTimezone,
    referenceDate: params.referenceDate,
    holdRemoved: params.holdRemoved,
    allowIncompleteLegacyPhone: params.allowIncompleteLegacyPhone,
    allowSeparateProfessionalContact: params.allowSeparateProfessionalContact,
    pendingsManifest: params.pendingsManifest,
  });
}

export async function executeStageForScope(
  db: MigrationDb,
  params: {
    scope: MigrationScope;
    sources: Partial<Record<LegacyDataset, DatasetSourcePair>>;
    referenceDate?: Date;
    holdRemoved?: boolean;
    allowIncompleteLegacyPhone?: boolean;
    allowSeparateProfessionalContact?: boolean;
    pendingsManifest?: LoadedPendingsManifest | null;
  },
): Promise<{ batchId: string; plan: AnalyzedMigrationPlan }> {
  return db.transaction(async (tx) => {
    await acquireOrganizationMigrationLock(tx, params.scope.organizationId);
    const snapshot = await loadExistingTenantSnapshot(
      tx,
      params.scope.organizationId,
    );
    const plan = analyzeMigrationSources({
      sources: params.sources,
      existingTenant: snapshot,
      timezone: params.scope.locationTimezone,
      referenceDate: params.referenceDate,
      holdRemoved: params.holdRemoved,
      allowIncompleteLegacyPhone: params.allowIncompleteLegacyPhone,
      allowSeparateProfessionalContact: params.allowSeparateProfessionalContact,
      pendingsManifest: params.pendingsManifest,
    });

    const [batch] = await tx
      .insert(legacyMigrationBatches)
      .values({
        organizationId: params.scope.organizationId,
        locationId: params.scope.locationId,
        sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
        batchKind: plan.batchKind,
        mode: "stage",
        status: "staging",
        parserVersion: MIGRATION_05A_PARSER_VERSION,
        manifestChecksum: plan.manifestChecksum,
        sourceFilesMetadata: plan.sourceFiles,
        summary: plan.report as unknown as Record<string, unknown>,
        optionsSnapshot: {
          mode: "stage",
          timezone: params.scope.locationTimezone,
        },
        createdByUserId: params.scope.actorUserId,
      })
      .returning();

    if (plan.rows.length > 0) {
      await tx.insert(legacyStagingRecords).values(
        plan.rows.map((row) => ({
          organizationId: params.scope.organizationId,
          batchId: batch!.id,
          dataset: row.dataset,
          entityType: row.entityType,
          rowNumber: row.rowNumber,
          sourceSheet: row.sourceSheet,
          legacyId: row.legacyId,
          sourceIdField: row.sourceIdField,
          rowFingerprint: row.rowFingerprint,
          classification: row.classification,
          actionTaken: (row.classification === "staged_preview_only"
            ? "staged_only"
            : "pending") as LegacyStagingAction,
          reasonCodes: row.reasonCodes,
          unmappedFields: row.unmappedFields,
          normalizedPayload: row.normalizedPayload as unknown as Record<
            string,
            unknown
          >,
          conflictCandidates: row.conflictCandidates,
          targetEntityId: row.existingTargetEntityId,
        })),
      );
    }

    await insertMigrationAudit(tx, {
      organizationId: params.scope.organizationId,
      locationId: params.scope.locationId,
      actorUserId: params.scope.actorUserId,
      action: "migration.batch_staged",
      targetType: "legacy_migration_batch",
      targetId: batch!.id,
      outcome: "succeeded",
      metadata: {
        batchKind: plan.batchKind,
        totalRows: plan.report.totalRowsAllDatasets,
        importableBaseRows: plan.report.importReadiness.importableBaseRows,
        blockedOrReviewRows: plan.report.importReadiness.blockedOrReviewRows,
        invalidRows: plan.report.importReadiness.invalidRows,
        stagedPreviewOnlyRows:
          plan.report.importReadiness.stagedPreviewOnlyRows,
      },
    });

    return { batchId: batch!.id, plan };
  });
}

async function applyPlansInTransaction(params: {
  tx: DbOrTx;
  scope: MigrationScope;
  batchId: string;
  plans: StagedRowPlan[];
  resolutionsByDatasetAndRow?: Map<
    string,
    {
      decision: LegacyResolutionDecision;
      targetId: string | null;
      stagingId: string;
    }
  >;
  options?: ApplyMigrationOptions;
}): Promise<ApplyMigrationResultDTO["executionCounts"]> {
  const { tx, scope, batchId, plans, options } = params;
  const now = new Date();
  const counts: ApplyMigrationResultDTO["executionCounts"] = {
    customersCreated: 0,
    customersUpdated: 0,
    customersLinked: 0,
    professionalsCreated: 0,
    professionalsUpdated: 0,
    professionalsLinked: 0,
    servicesCreated: 0,
    servicesUpdated: 0,
    commissionRulesCreated: 0,
    pendingsOpened: 0,
    stagedPreviewOnly: 0,
    skippedUnchanged: 0,
    skippedReview: 0,
    skippedInvalid: 0,
  };

  async function recordRegistrationPendings(args: {
    personId: string;
    entityScope: "customer" | "professional";
    dataset: LegacyDataset;
    legacyId: string | null;
    pendings: readonly PlannedRegistrationPending[];
  }): Promise<void> {
    if (args.pendings.length === 0) return;
    for (const item of args.pendings) {
      const inserted = await tx
        .insert(personRegistrationPendings)
        .values({
          organizationId: scope.organizationId,
          personId: args.personId,
          entityScope: args.entityScope,
          reasonCode: item.reasonCode,
          sourceDataset: args.dataset,
          legacyId: args.legacyId,
          batchId,
          description: item.description.slice(0, 240),
          status: "open",
          createdByUserId: scope.actorUserId,
        })
        .onConflictDoNothing()
        .returning({ id: personRegistrationPendings.id });
      if (inserted.length > 0) {
        counts.pendingsOpened += 1;
      }
    }
  }

  const createdPersonByCustomerLegacyId = new Map<string, string>();
  const createdPersonByCpf = new Map<string, string>();
  let professionalColorCounter = 0;

  const datasetOrder: LegacyDataset[] = [
    "customers_active",
    "customers_removed",
    "professionals_active",
    "professionals_removed",
    "services",
    "packages_catalog",
    "combos_catalog",
    "package_sales",
  ];

  const plansByDataset = new Map<LegacyDataset, StagedRowPlan[]>();
  for (const ds of datasetOrder) {
    plansByDataset.set(ds, []);
  }
  for (const p of plans) {
    plansByDataset.get(p.dataset)?.push(p);
  }

  for (const dataset of datasetOrder) {
    const dsPlans = plansByDataset.get(dataset) ?? [];
    if (dsPlans.length === 0) continue;

    for (const plan of dsPlans) {
      const resolution = params.resolutionsByDatasetAndRow?.get(
        `${plan.dataset}:${plan.rowNumber}`,
      );
      const effectiveId = buildEffectiveLegacyId(batchId, plan);
      let actionTaken: LegacyStagingAction = "pending";
      let resultingTargetId: string | null = plan.existingTargetEntityId;

      if (resolution?.decision === "ignore_row") {
        actionTaken = "skipped_review";
        counts.skippedReview += 1;
      } else if (
        dataset === "customers_active" ||
        dataset === "customers_removed"
      ) {
        const payload = plan.normalizedPayload as NormalizedCustomerPayload;
        const legacyMeta = {
          legacyRegisteredAtUtc: payload.legacyRegisteredAtUtc,
          legacyLastVisitDateIso: payload.legacyLastVisitDateIso,
          legacyPoints: payload.legacyPoints,
          hadLegacyLogin: payload.hadLegacyLogin,
          legacyStatus: payload.targetStatus,
          unmappedFields: plan.unmappedFields,
        };

        if (
          plan.classification === "invalid_data" ||
          plan.classification === "unimportable"
        ) {
          actionTaken = "skipped_invalid";
          counts.skippedInvalid += 1;
        } else if (plan.classification === "duplicate_in_batch") {
          actionTaken = "skipped_review";
          counts.skippedReview += 1;
        } else if (
          plan.classification === "linkable_existing" &&
          plan.existingTargetEntityId
        ) {
          actionTaken = "skipped_unchanged";
          counts.skippedUnchanged += 1;
          await tx
            .update(legacyEntityMappings)
            .set({ lastSeenBatchId: batchId, updatedAt: now })
            .where(
              and(
                eq(legacyEntityMappings.organizationId, scope.organizationId),
                eq(
                  legacyEntityMappings.sourceSystem,
                  MIGRATION_05A_SOURCE_SYSTEM,
                ),
                eq(legacyEntityMappings.entityType, "customer_profile"),
                eq(legacyEntityMappings.legacyId, effectiveId.legacyId),
                ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
              ),
            );
          if (payload.autoPendings.length > 0) {
            const [existingCustForPending] = await tx
              .select({ personId: customerProfiles.personId })
              .from(customerProfiles)
              .where(
                and(
                  eq(customerProfiles.organizationId, scope.organizationId),
                  eq(customerProfiles.id, plan.existingTargetEntityId),
                ),
              )
              .limit(1);
            if (existingCustForPending) {
              await recordRegistrationPendings({
                personId: existingCustForPending.personId,
                entityScope: "customer",
                dataset,
                legacyId: plan.legacyId,
                pendings: payload.autoPendings,
              });
            }
          }
        } else if (
          plan.classification === "proposed_update" &&
          plan.existingTargetEntityId
        ) {
          if (
            options?.approveUpdates ||
            resolution?.decision === "update_existing"
          ) {
            const [existingCust] = await tx
              .select({
                id: customerProfiles.id,
                personId: customerProfiles.personId,
              })
              .from(customerProfiles)
              .where(
                and(
                  eq(customerProfiles.organizationId, scope.organizationId),
                  eq(customerProfiles.id, plan.existingTargetEntityId),
                ),
              )
              .limit(1);

            const canWritePhone =
              (payload.contactStatus === "valid" &&
                payload.phoneRaw !== null &&
                payload.phoneE164 !== null) ||
              (payload.contactStatus === "pending_phone" &&
                payload.phoneRaw === null &&
                payload.phoneE164 === null);

            if (existingCust && canWritePhone) {
              await tx
                .update(persons)
                .set({
                  fullName: payload.fullName,
                  fullNameNormalized: payload.fullNameNormalized,
                  phoneRaw: payload.phoneRaw,
                  phoneE164: payload.phoneE164,
                  contactStatus: payload.contactStatus,
                  secondaryPhoneRaw: payload.secondaryPhoneRaw,
                  secondaryPhoneE164: payload.secondaryPhoneE164,
                  email: payload.email,
                  birthDate: payload.birthDate,
                  address: payload.address,
                  updatedAt: now,
                  version: sql`${persons.version} + 1`,
                })
                .where(
                  and(
                    eq(persons.organizationId, scope.organizationId),
                    eq(persons.id, existingCust.personId),
                  ),
                );

              await recordRegistrationPendings({
                personId: existingCust.personId,
                entityScope: "customer",
                dataset,
                legacyId: plan.legacyId,
                pendings: payload.autoPendings,
              });

              await tx
                .update(customerProfiles)
                .set({
                  acquisitionOrigin: payload.acquisitionOrigin,
                  referralNote: payload.referralNote,
                  notes: payload.notes,
                  updatedByUserId: scope.actorUserId,
                  updatedAt: now,
                  version: sql`${customerProfiles.version} + 1`,
                })
                .where(
                  and(
                    eq(customerProfiles.organizationId, scope.organizationId),
                    eq(customerProfiles.id, existingCust.id),
                  ),
                );

              await tx
                .update(legacyEntityMappings)
                .set({
                  rowFingerprint: plan.rowFingerprint,
                  lastSeenBatchId: batchId,
                  legacyMetadata: legacyMeta,
                  updatedAt: now,
                  version: sql`${legacyEntityMappings.version} + 1`,
                })
                .where(
                  and(
                    eq(
                      legacyEntityMappings.organizationId,
                      scope.organizationId,
                    ),
                    eq(legacyEntityMappings.entityType, "customer_profile"),
                    eq(legacyEntityMappings.legacyId, effectiveId.legacyId),
                    ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
                  ),
                );

              actionTaken = "updated";
              resultingTargetId = existingCust.id;
              counts.customersUpdated += 1;
            } else {
              actionTaken = "skipped_review";
              counts.skippedReview += 1;
            }
          } else {
            actionTaken = "skipped_review";
            counts.skippedReview += 1;
          }
        } else if (
          plan.classification === "conflict_requires_review" &&
          !resolution
        ) {
          actionTaken = "skipped_review";
          counts.skippedReview += 1;
        } else if (
          resolution?.decision === "link_to_existing" &&
          resolution.targetId
        ) {
          const [existingTarget] = await tx
            .select({
              id: customerProfiles.id,
              personId: customerProfiles.personId,
            })
            .from(customerProfiles)
            .where(
              and(
                eq(customerProfiles.organizationId, scope.organizationId),
                eq(customerProfiles.id, resolution.targetId),
              ),
            )
            .limit(1);

          if (!existingTarget) {
            throw new DomainError(
              "NOT_FOUND",
              "Entidade destino informada na resolução manual não pertence a esta organização.",
            );
          }

          await tx.insert(legacyEntityMappings).values({
            organizationId: scope.organizationId,
            sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
            entityType: "customer_profile",
            legacyId: effectiveId.legacyId,
            idKind: effectiveId.idKind,
            sourceDataset: dataset,
            sourceIdField: plan.sourceIdField,
            targetEntityId: existingTarget.id,
            targetTable: "customer_profiles",
            createdByBatchId: batchId,
            createdTargetInBatch: false,
            lastSeenBatchId: batchId,
            rowFingerprint: plan.rowFingerprint,
            resolutionStatus: "linked_alias",
            legacyMetadata: legacyMeta,
          });

          actionTaken = "linked";
          resultingTargetId = existingTarget.id;
          counts.customersLinked += 1;
        } else if (
          (plan.classification === "valid_new" ||
            plan.classification === "duplicate_tuple_distinct_id" ||
            resolution?.decision === "create_separate") &&
          ((payload.contactStatus === "valid" &&
            payload.phoneRaw !== null &&
            payload.phoneE164 !== null) ||
            (payload.contactStatus === "pending_phone" &&
              payload.phoneRaw === null &&
              payload.phoneE164 === null))
        ) {
          const isInactive = payload.targetStatus === "inactive";
          const cpfToStore =
            plan.classification === "conflict_requires_review"
              ? null
              : payload.cpf;

          const [createdPerson] = await tx
            .insert(persons)
            .values({
              organizationId: scope.organizationId,
              userId: null,
              fullName: payload.fullName,
              fullNameNormalized: payload.fullNameNormalized,
              phoneRaw: payload.phoneRaw,
              phoneE164: payload.phoneE164,
              contactStatus: payload.contactStatus,
              secondaryPhoneRaw: payload.secondaryPhoneRaw,
              secondaryPhoneE164: payload.secondaryPhoneE164,
              email: payload.email,
              cpf: cpfToStore,
              birthDate: payload.birthDate,
              photoUrl: null,
              address: payload.address,
              status: payload.targetStatus,
              version: 1,
              inactivatedAt: isInactive ? now : null,
            })
            .returning();

          await recordRegistrationPendings({
            personId: createdPerson!.id,
            entityScope: "customer",
            dataset,
            legacyId: plan.legacyId,
            pendings: payload.autoPendings,
          });

          const [createdCustomer] = await tx
            .insert(customerProfiles)
            .values({
              organizationId: scope.organizationId,
              personId: createdPerson!.id,
              originLocationId: scope.locationId,
              acquisitionOrigin: payload.acquisitionOrigin,
              referralNote: payload.referralNote,
              notes: payload.notes,
              status: payload.targetStatus,
              legacyExternalId:
                effectiveId.idKind === "official_id"
                  ? effectiveId.legacyId
                  : null,
              version: 1,
              createdByUserId: scope.actorUserId,
              updatedByUserId: scope.actorUserId,
              inactivatedAt: isInactive ? now : null,
            })
            .returning();

          await tx.insert(legacyEntityMappings).values([
            {
              organizationId: scope.organizationId,
              sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
              entityType: "person",
              legacyId: effectiveId.legacyId,
              idKind: effectiveId.idKind,
              sourceDataset: dataset,
              sourceIdField: plan.sourceIdField,
              targetEntityId: createdPerson!.id,
              targetTable: "persons",
              createdByBatchId: batchId,
              createdTargetInBatch: true,
              lastSeenBatchId: batchId,
              rowFingerprint: plan.rowFingerprint,
              resolutionStatus:
                effectiveId.idKind === "official_id" ? "active" : "provisional",
              legacyMetadata: legacyMeta,
            },
            {
              organizationId: scope.organizationId,
              sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
              entityType: "customer_profile",
              legacyId: effectiveId.legacyId,
              idKind: effectiveId.idKind,
              sourceDataset: dataset,
              sourceIdField: plan.sourceIdField,
              targetEntityId: createdCustomer!.id,
              targetTable: "customer_profiles",
              createdByBatchId: batchId,
              createdTargetInBatch: true,
              lastSeenBatchId: batchId,
              rowFingerprint: plan.rowFingerprint,
              resolutionStatus:
                effectiveId.idKind === "official_id" ? "active" : "provisional",
              legacyMetadata: legacyMeta,
            },
          ]);

          if (effectiveId.idKind === "official_id") {
            createdPersonByCustomerLegacyId.set(
              effectiveId.legacyId,
              createdPerson!.id,
            );
          }
          if (cpfToStore) {
            createdPersonByCpf.set(cpfToStore, createdPerson!.id);
          }

          actionTaken = "created";
          resultingTargetId = createdCustomer!.id;
          counts.customersCreated += 1;
        } else {
          actionTaken = "skipped_review";
          counts.skippedReview += 1;
        }
      } else if (
        dataset === "professionals_active" ||
        dataset === "professionals_removed"
      ) {
        const payload = plan.normalizedPayload as NormalizedProfessionalPayload;
        const legacyMeta = {
          legacyIsManagerFlag: payload.legacyIsManagerFlag,
          legacyDispRaw: payload.legacyDispRaw,
          legacyStatus: payload.targetStatus,
          rolesGrantedAutomatically: false,
          acceptsBookings: false,
          unmappedFields: plan.unmappedFields,
        };

        if (
          plan.classification === "invalid_data" ||
          plan.classification === "unimportable"
        ) {
          actionTaken = "skipped_invalid";
          counts.skippedInvalid += 1;
        } else if (plan.classification === "duplicate_in_batch") {
          actionTaken = "skipped_review";
          counts.skippedReview += 1;
        } else if (
          plan.classification === "linkable_existing" &&
          plan.existingTargetEntityId
        ) {
          actionTaken = "skipped_unchanged";
          counts.skippedUnchanged += 1;
          await tx
            .update(legacyEntityMappings)
            .set({ lastSeenBatchId: batchId, updatedAt: now })
            .where(
              and(
                eq(legacyEntityMappings.organizationId, scope.organizationId),
                eq(legacyEntityMappings.entityType, "professional_profile"),
                eq(legacyEntityMappings.legacyId, effectiveId.legacyId),
                ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
              ),
            );
          if (payload.autoPendings.length > 0) {
            const [existingProfForPending] = await tx
              .select({ personId: professionalProfiles.personId })
              .from(professionalProfiles)
              .where(
                and(
                  eq(professionalProfiles.organizationId, scope.organizationId),
                  eq(professionalProfiles.id, plan.existingTargetEntityId),
                ),
              )
              .limit(1);
            if (existingProfForPending) {
              await recordRegistrationPendings({
                personId: existingProfForPending.personId,
                entityScope: "professional",
                dataset,
                legacyId: plan.legacyId,
                pendings: payload.autoPendings,
              });
            }
          }
        } else if (
          plan.classification === "proposed_update" &&
          plan.existingTargetEntityId
        ) {
          if (
            options?.approveUpdates ||
            resolution?.decision === "update_existing"
          ) {
            const [existingProf] = await tx
              .select({
                id: professionalProfiles.id,
                personId: professionalProfiles.personId,
                staffMemberId: professionalProfiles.staffMemberId,
              })
              .from(professionalProfiles)
              .where(
                and(
                  eq(professionalProfiles.organizationId, scope.organizationId),
                  eq(professionalProfiles.id, plan.existingTargetEntityId),
                ),
              )
              .limit(1);

            if (existingProf && payload.phoneRaw && payload.phoneE164) {
              await tx
                .update(persons)
                .set({
                  fullName: payload.fullName,
                  fullNameNormalized: payload.fullNameNormalized,
                  phoneRaw: payload.phoneRaw,
                  phoneE164: payload.phoneE164,
                  email: payload.email,
                  updatedAt: now,
                  version: sql`${persons.version} + 1`,
                })
                .where(
                  and(
                    eq(persons.organizationId, scope.organizationId),
                    eq(persons.id, existingProf.personId),
                  ),
                );

              await tx
                .update(professionalProfiles)
                .set({
                  displayName: payload.displayName,
                  updatedByUserId: scope.actorUserId,
                  updatedAt: now,
                  version: sql`${professionalProfiles.version} + 1`,
                })
                .where(
                  and(
                    eq(
                      professionalProfiles.organizationId,
                      scope.organizationId,
                    ),
                    eq(professionalProfiles.id, existingProf.id),
                  ),
                );

              await tx
                .update(legacyEntityMappings)
                .set({
                  rowFingerprint: plan.rowFingerprint,
                  lastSeenBatchId: batchId,
                  legacyMetadata: legacyMeta,
                  updatedAt: now,
                  version: sql`${legacyEntityMappings.version} + 1`,
                })
                .where(
                  and(
                    eq(
                      legacyEntityMappings.organizationId,
                      scope.organizationId,
                    ),
                    eq(legacyEntityMappings.entityType, "professional_profile"),
                    eq(legacyEntityMappings.legacyId, effectiveId.legacyId),
                    ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
                  ),
                );

              actionTaken = "updated";
              resultingTargetId = existingProf.id;
              counts.professionalsUpdated += 1;
            } else {
              actionTaken = "skipped_review";
              counts.skippedReview += 1;
            }
          } else {
            actionTaken = "skipped_review";
            counts.skippedReview += 1;
          }
        } else if (
          plan.classification === "conflict_requires_review" &&
          !resolution
        ) {
          actionTaken = "skipped_review";
          counts.skippedReview += 1;
        } else if (payload.phoneRaw && payload.phoneE164) {
          let personIdToUse: string | null =
            resolution?.decision === "link_to_existing" && resolution.targetId
              ? resolution.targetId
              : payload.matchedPersonId ??
                (payload.matchedBatchCustomerLegacyId
                  ? createdPersonByCustomerLegacyId.get(
                      payload.matchedBatchCustomerLegacyId,
                    ) ?? null
                  : null) ??
                (payload.cpf ? createdPersonByCpf.get(payload.cpf) ?? null : null);

          let personCreatedHere = false;
          const isInactive = payload.targetStatus === "inactive";

          if (personIdToUse) {
            const [verifiedPerson] = await tx
              .select({ id: persons.id })
              .from(persons)
              .where(
                and(
                  eq(persons.organizationId, scope.organizationId),
                  eq(persons.id, personIdToUse),
                ),
              )
              .limit(1);
            if (!verifiedPerson) {
              throw new DomainError(
                "NOT_FOUND",
                "Pessoa destino informada na vinculação do profissional não pertence a esta organização.",
              );
            }
          } else {
            const [createdPerson] = await tx
              .insert(persons)
              .values({
                organizationId: scope.organizationId,
                userId: null,
                fullName: payload.fullName,
                fullNameNormalized: payload.fullNameNormalized,
                phoneRaw: payload.phoneRaw,
                phoneE164: payload.phoneE164,
                email: payload.email,
                cpf: payload.cpf,
                status: payload.targetStatus,
                version: 1,
                inactivatedAt: isInactive ? now : null,
              })
              .returning();
            personIdToUse = createdPerson!.id;
            personCreatedHere = true;
          }

          const [createdStaff] = await tx
            .insert(staffMembers)
            .values({
              organizationId: scope.organizationId,
              personId: personIdToUse,
              jobTitle: null,
              notes: null,
              status: payload.targetStatus,
              version: 1,
              createdByUserId: scope.actorUserId,
              updatedByUserId: scope.actorUserId,
              inactivatedAt: isInactive ? now : null,
            })
            .returning();

          await tx.insert(staffLocationLinks).values({
            organizationId: scope.organizationId,
            staffMemberId: createdStaff!.id,
            locationId: scope.locationId,
            status: payload.targetStatus,
          });

          const [createdProf] = await tx
            .insert(professionalProfiles)
            .values({
              organizationId: scope.organizationId,
              personId: personIdToUse,
              staffMemberId: createdStaff!.id,
              displayName: payload.displayName,
              specialty: null,
              colorToken: pickColorToken(professionalColorCounter++),
              acceptsBookings: false,
              status: payload.targetStatus,
              version: 1,
              createdByUserId: scope.actorUserId,
              updatedByUserId: scope.actorUserId,
              inactivatedAt: isInactive ? now : null,
            })
            .returning();

          const mappingsToInsert: Array<
            typeof legacyEntityMappings.$inferInsert
          > = [
            {
              organizationId: scope.organizationId,
              sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
              entityType: "staff_member",
              legacyId: effectiveId.legacyId,
              idKind: effectiveId.idKind,
              sourceDataset: dataset,
              sourceIdField: plan.sourceIdField,
              targetEntityId: createdStaff!.id,
              targetTable: "staff_members",
              createdByBatchId: batchId,
              createdTargetInBatch: true,
              lastSeenBatchId: batchId,
              rowFingerprint: plan.rowFingerprint,
              resolutionStatus:
                effectiveId.idKind === "official_id" ? "active" : "provisional",
              legacyMetadata: legacyMeta,
            },
            {
              organizationId: scope.organizationId,
              sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
              entityType: "professional_profile",
              legacyId: effectiveId.legacyId,
              idKind: effectiveId.idKind,
              sourceDataset: dataset,
              sourceIdField: plan.sourceIdField,
              targetEntityId: createdProf!.id,
              targetTable: "professional_profiles",
              createdByBatchId: batchId,
              createdTargetInBatch: true,
              lastSeenBatchId: batchId,
              rowFingerprint: plan.rowFingerprint,
              resolutionStatus:
                effectiveId.idKind === "official_id" ? "active" : "provisional",
              legacyMetadata: legacyMeta,
            },
          ];

          const [existingPersonMap] = await tx
            .select({ id: legacyEntityMappings.id })
            .from(legacyEntityMappings)
            .where(
              and(
                eq(legacyEntityMappings.organizationId, scope.organizationId),
                eq(
                  legacyEntityMappings.sourceSystem,
                  MIGRATION_05A_SOURCE_SYSTEM,
                ),
                eq(legacyEntityMappings.entityType, "person"),
                eq(legacyEntityMappings.legacyId, effectiveId.legacyId),
                ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
              ),
            )
            .limit(1);

          if (!existingPersonMap) {
            mappingsToInsert.push({
              organizationId: scope.organizationId,
              sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
              entityType: "person",
              legacyId: effectiveId.legacyId,
              idKind: effectiveId.idKind,
              sourceDataset: dataset,
              sourceIdField: plan.sourceIdField,
              targetEntityId: personIdToUse,
              targetTable: "persons",
              createdByBatchId: batchId,
              createdTargetInBatch: personCreatedHere,
              lastSeenBatchId: batchId,
              rowFingerprint: plan.rowFingerprint,
              resolutionStatus: personCreatedHere
                ? effectiveId.idKind === "official_id"
                  ? "active"
                  : "provisional"
                : "linked_alias",
              legacyMetadata: legacyMeta,
            });
          }

          await tx.insert(legacyEntityMappings).values(mappingsToInsert);

          await recordRegistrationPendings({
            personId: personIdToUse,
            entityScope: "professional",
            dataset,
            legacyId: plan.legacyId,
            pendings: payload.autoPendings,
          });

          actionTaken = personCreatedHere ? "created" : "linked";
          resultingTargetId = createdProf!.id;
          if (personCreatedHere) {
            counts.professionalsCreated += 1;
          } else {
            counts.professionalsLinked += 1;
          }
        } else {
          actionTaken = "skipped_invalid";
          counts.skippedInvalid += 1;
        }
      } else if (dataset === "services") {
        const payload = plan.normalizedPayload as NormalizedServicePayload;
        const legacyMeta = {
          legacyCommissionBps: payload.commissionBps,
          commissionWasEmpty: payload.commissionWasEmpty,
          legacyCategoryCode: payload.legacyCategoryCode,
          legacyCategoryName: payload.legacyCategoryName,
          legacyAvailabilityRaw: payload.legacyAvailabilityRaw,
          legacyPresentationFlag: payload.legacyPresentationFlag,
          bookable: false,
          unmappedFields: plan.unmappedFields,
        };

        if (
          plan.classification === "invalid_data" ||
          plan.classification === "unimportable"
        ) {
          actionTaken = "skipped_invalid";
          counts.skippedInvalid += 1;
        } else if (plan.classification === "duplicate_in_batch") {
          actionTaken = "skipped_review";
          counts.skippedReview += 1;
        } else if (
          plan.classification === "linkable_existing" &&
          plan.existingTargetEntityId
        ) {
          actionTaken = "skipped_unchanged";
          counts.skippedUnchanged += 1;
          await tx
            .update(legacyEntityMappings)
            .set({ lastSeenBatchId: batchId, updatedAt: now })
            .where(
              and(
                eq(legacyEntityMappings.organizationId, scope.organizationId),
                eq(legacyEntityMappings.entityType, "service"),
                eq(legacyEntityMappings.legacyId, effectiveId.legacyId),
                ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
              ),
            );
        } else if (
          plan.classification === "proposed_update" &&
          plan.existingTargetEntityId
        ) {
          if (
            (options?.approveUpdates ||
              resolution?.decision === "update_existing") &&
            payload.durationMinutes !== null
          ) {
            await tx
              .update(services)
              .set({
                name: payload.name,
                nameNormalized: payload.nameNormalized,
                durationMinutes: payload.durationMinutes,
                priceCents: payload.priceCents,
                updatedByUserId: scope.actorUserId,
                updatedAt: now,
                version: sql`${services.version} + 1`,
              })
              .where(
                and(
                  eq(services.organizationId, scope.organizationId),
                  eq(services.id, plan.existingTargetEntityId),
                ),
              );

            await tx
              .update(legacyEntityMappings)
              .set({
                rowFingerprint: plan.rowFingerprint,
                lastSeenBatchId: batchId,
                legacyMetadata: legacyMeta,
                updatedAt: now,
                version: sql`${legacyEntityMappings.version} + 1`,
              })
              .where(
                and(
                  eq(legacyEntityMappings.organizationId, scope.organizationId),
                  eq(legacyEntityMappings.entityType, "service"),
                  eq(legacyEntityMappings.legacyId, effectiveId.legacyId),
                  ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
                ),
              );

            actionTaken = "updated";
            resultingTargetId = plan.existingTargetEntityId;
            counts.servicesUpdated += 1;
          } else {
            actionTaken = "skipped_review";
            counts.skippedReview += 1;
          }
        } else if (
          plan.classification === "conflict_requires_review" &&
          !resolution
        ) {
          actionTaken = "skipped_review";
          counts.skippedReview += 1;
        } else if (
          resolution?.decision === "link_to_existing" &&
          resolution.targetId
        ) {
          const [existingSvc] = await tx
            .select({ id: services.id })
            .from(services)
            .where(
              and(
                eq(services.organizationId, scope.organizationId),
                eq(services.id, resolution.targetId),
              ),
            )
            .limit(1);
          if (!existingSvc) {
            throw new DomainError(
              "NOT_FOUND",
              "Serviço destino da resolução manual não pertence a esta organização.",
            );
          }
          await tx.insert(legacyEntityMappings).values({
            organizationId: scope.organizationId,
            sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
            entityType: "service",
            legacyId: effectiveId.legacyId,
            idKind: effectiveId.idKind,
            sourceDataset: dataset,
            sourceIdField: plan.sourceIdField,
            targetEntityId: existingSvc.id,
            targetTable: "services",
            createdByBatchId: batchId,
            createdTargetInBatch: false,
            lastSeenBatchId: batchId,
            rowFingerprint: plan.rowFingerprint,
            resolutionStatus: "linked_alias",
            legacyMetadata: legacyMeta,
          });
          actionTaken = "linked";
          resultingTargetId = existingSvc.id;
        } else if (payload.durationMinutes !== null) {
          const [createdSvc] = await tx
            .insert(services)
            .values({
              organizationId: scope.organizationId,
              categoryId: null,
              name: payload.name,
              nameNormalized: payload.nameNormalized,
              description: null,
              durationMinutes: payload.durationMinutes,
              priceCents: payload.priceCents,
              suggestedReturnDays: null,
              bookable: false,
              status: "active",
              version: 1,
              createdByUserId: scope.actorUserId,
              updatedByUserId: scope.actorUserId,
            })
            .returning();

          await tx.insert(legacyEntityMappings).values({
            organizationId: scope.organizationId,
            sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
            entityType: "service",
            legacyId: effectiveId.legacyId,
            idKind: effectiveId.idKind,
            sourceDataset: dataset,
            sourceIdField: plan.sourceIdField,
            targetEntityId: createdSvc!.id,
            targetTable: "services",
            createdByBatchId: batchId,
            createdTargetInBatch: true,
            lastSeenBatchId: batchId,
            rowFingerprint: plan.rowFingerprint,
            resolutionStatus:
              effectiveId.idKind === "official_id" ? "active" : "provisional",
            legacyMetadata: legacyMeta,
          });

          if (
            options?.confirmedCommissionPolicy?.createServiceDefaultRules &&
            payload.commissionBps !== null
          ) {
            const is100Percent = payload.commissionBps === 10_000;
            const [createdRule] = await tx
              .insert(commissionRules)
              .values({
                organizationId: scope.organizationId,
                scopeType: "service_default",
                locationId: null,
                serviceId: createdSvc!.id,
                professionalProfileId: null,
                ruleKind: "percentage",
                rateBps: payload.commissionBps,
                fixedCents: null,
                calculationBaseOverride: null,
                effectiveFrom: options.confirmedCommissionPolicy.effectiveFrom,
                effectiveUntil: null,
                status: is100Percent ? "inactive" : "active",
                notes: is100Percent
                  ? "Importação 05A: 100% mantida inativa aguardando revisão da gestão."
                  : "Importação 05A: percentual migrado após confirmação de política.",
                version: 1,
                createdByUserId: scope.actorUserId,
                updatedByUserId: scope.actorUserId,
                inactivatedAt: is100Percent ? now : null,
              })
              .returning();

            await tx.insert(legacyEntityMappings).values({
              organizationId: scope.organizationId,
              sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
              entityType: "commission_rule",
              legacyId: `${effectiveId.legacyId}:service_default`,
              idKind: effectiveId.idKind,
              sourceDataset: dataset,
              sourceIdField: plan.sourceIdField,
              targetEntityId: createdRule!.id,
              targetTable: "commission_rules",
              createdByBatchId: batchId,
              createdTargetInBatch: true,
              lastSeenBatchId: batchId,
              rowFingerprint: plan.rowFingerprint,
              resolutionStatus:
                effectiveId.idKind === "official_id" ? "active" : "provisional",
              legacyMetadata: {
                rateBps: payload.commissionBps,
                requiresReview: is100Percent,
              },
            });

            counts.commissionRulesCreated += 1;
          }

          actionTaken = "created";
          resultingTargetId = createdSvc!.id;
          counts.servicesCreated += 1;
        } else {
          actionTaken = "skipped_invalid";
          counts.skippedInvalid += 1;
        }
      } else {
        actionTaken =
          plan.classification === "invalid_data"
            ? "skipped_invalid"
            : "staged_only";
        if (actionTaken === "skipped_invalid") {
          counts.skippedInvalid += 1;
        } else {
          counts.stagedPreviewOnly += 1;

          const [existingStageMap] = await tx
            .select({ id: legacyEntityMappings.id })
            .from(legacyEntityMappings)
            .where(
              and(
                eq(legacyEntityMappings.organizationId, scope.organizationId),
                eq(
                  legacyEntityMappings.sourceSystem,
                  MIGRATION_05A_SOURCE_SYSTEM,
                ),
                eq(legacyEntityMappings.entityType, plan.entityType),
                eq(legacyEntityMappings.legacyId, effectiveId.legacyId),
                ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
              ),
            )
            .limit(1);

          if (!existingStageMap && plan.classification !== "duplicate_in_batch") {
            await tx.insert(legacyEntityMappings).values({
              organizationId: scope.organizationId,
              sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
              entityType: plan.entityType,
              legacyId: effectiveId.legacyId,
              idKind: effectiveId.idKind,
              sourceDataset: dataset,
              sourceIdField: plan.sourceIdField,
              targetEntityId: null,
              targetTable: null,
              createdByBatchId: batchId,
              createdTargetInBatch: false,
              lastSeenBatchId: batchId,
              rowFingerprint: plan.rowFingerprint,
              resolutionStatus:
                effectiveId.idKind === "official_id" ? "active" : "provisional",
              legacyMetadata: {
                previewOnly: true,
                reasonCodes: plan.reasonCodes,
                ...(plan.normalizedPayload.kind === "package_sale"
                  ? {
                      customerLegacyId: plan.normalizedPayload.customerLegacyId,
                      packageLegacyId: plan.normalizedPayload.packageLegacyId,
                      contractedSessions:
                        plan.normalizedPayload.contractedSessions,
                      usedSessions: plan.normalizedPayload.usedSessions,
                      remainingSessions:
                        plan.normalizedPayload.remainingSessions,
                      originalCreditCents:
                        plan.normalizedPayload.originalCreditCents,
                      reportedSaleValueCents:
                        plan.normalizedPayload.reportedSaleValueCents,
                      expiryDateIso: plan.normalizedPayload.expiryDateIso,
                      expiryAnomalous: plan.normalizedPayload.expiryAnomalous,
                    }
                  : {}),
              },
            });
          }
        }
      }

      if (resolution?.stagingId) {
        await tx
          .update(legacyStagingRecords)
          .set({
            actionTaken,
            targetEntityId: resultingTargetId,
            updatedAt: now,
          })
          .where(
            and(
              eq(legacyStagingRecords.organizationId, scope.organizationId),
              eq(legacyStagingRecords.id, resolution.stagingId),
            ),
          );
      } else {
        await tx
          .insert(legacyStagingRecords)
          .values({
            organizationId: scope.organizationId,
            batchId,
            dataset: plan.dataset,
            entityType: plan.entityType,
            rowNumber: plan.rowNumber,
            sourceSheet: plan.sourceSheet,
            legacyId: plan.legacyId,
            sourceIdField: plan.sourceIdField,
            rowFingerprint: plan.rowFingerprint,
            classification: plan.classification,
            actionTaken,
            reasonCodes: plan.reasonCodes,
            unmappedFields: plan.unmappedFields,
            normalizedPayload: plan.normalizedPayload as unknown as Record<
              string,
              unknown
            >,
            conflictCandidates: plan.conflictCandidates,
            targetEntityId: resultingTargetId,
          })
          .onConflictDoUpdate({
            target: [
              legacyStagingRecords.batchId,
              legacyStagingRecords.dataset,
              legacyStagingRecords.rowNumber,
            ],
            set: {
              actionTaken,
              targetEntityId: resultingTargetId,
              updatedAt: now,
            },
          });
      }
    }

    if (options?._testInjectFailureAfterDataset === dataset) {
      throw new DomainError(
        "CONFLICT",
        `Falha simulada após processamento de ${dataset} para validação de atomicidade e retry.`,
      );
    }
  }

  return counts;
}

// ============================================================
// Fast Path Bulk Transacional (lote novo limpo, 0 updates/links/conflitos)
// Limite PostgreSQL: 65.535 parâmetros por statement; todos os chunks abaixo
// ficam estritamente abaixo de 5.000 parâmetros (<8% do limite).
// ============================================================

const BULK_CHUNK_PERSONS = 250; // 18 cols -> <= 4.500 params
const BULK_CHUNK_CUSTOMERS = 250; // 12 cols -> <= 3.000 params
const BULK_CHUNK_STAFF = 250; // 9 cols -> <= 2.250 params
const BULK_CHUNK_STAFF_LINKS = 250; // 4 cols -> <= 1.000 params
const BULK_CHUNK_PROFESSIONALS = 250; // 13 cols -> <= 3.250 params
const BULK_CHUNK_SERVICES = 250; // 13 cols -> <= 3.250 params
const BULK_CHUNK_MAPPINGS = 300; // 15 cols -> <= 4.500 params
const BULK_CHUNK_PENDINGS = 250; // 10 cols -> <= 2.500 params
const BULK_CHUNK_STAGING = 200; // 15 cols + JSONB -> <= 3.000 params

function chunkArray<T>(items: readonly T[], chunkSize: number): T[][] {
  if (items.length === 0) return [];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * Gate fail-closed: libera o fast path bulk SOMENTE para lotes 100% novos e limpos
 * (zero updates, zero links, zero conflitos, zero inválidos, zero IDs provisórios,
 * zero fusões de pessoa, zero regras de comissão, zero datasets de prévia).
 * Qualquer outro caso recai integralmente no caminho linha-a-linha existente.
 */
export function isEligibleForCleanNewBulkFastPath(params: {
  plans: readonly StagedRowPlan[];
  snapshot: ExistingTenantSnapshot;
  options?: ApplyMigrationOptions;
  hasManualResolutions?: boolean;
}): boolean {
  const { plans, snapshot, options, hasManualResolutions } = params;

  if (options?.disableBulkFastPath) return false;
  if (options?._testInjectFailureAfterDataset) return false;
  if (options?.confirmedCommissionPolicy?.createServiceDefaultRules) {
    return false;
  }
  if (hasManualResolutions) return false;
  if (plans.length === 0) return false;

  const seenDatasetRows = new Set<string>();
  const seenPersonLegacyIds = new Set<string>();
  const seenCustomerLegacyIds = new Set<string>();
  const seenStaffLegacyIds = new Set<string>();
  const seenProfessionalLegacyIds = new Set<string>();
  const seenServiceLegacyIds = new Set<string>();
  const seenCpfs = new Set<string>();

  for (const plan of plans) {
    if (plan.existingTargetEntityId !== null) return false;
    if (plan.idKind !== "official_id" || !plan.legacyId) return false;

    const dsRowKey = `${plan.dataset}:${plan.rowNumber}`;
    if (seenDatasetRows.has(dsRowKey)) return false;
    seenDatasetRows.add(dsRowKey);

    const legacyId = plan.legacyId;

    if (
      plan.dataset === "customers_active" ||
      plan.dataset === "customers_removed"
    ) {
      if (
        plan.classification !== "valid_new" &&
        plan.classification !== "duplicate_tuple_distinct_id"
      ) {
        return false;
      }
      if (plan.normalizedPayload.kind !== "customer") return false;
      const payload = plan.normalizedPayload;

      const phoneConsistent =
        (payload.contactStatus === "valid" &&
          payload.phoneRaw !== null &&
          payload.phoneE164 !== null) ||
        (payload.contactStatus === "pending_phone" &&
          payload.phoneRaw === null &&
          payload.phoneE164 === null);
      if (!phoneConsistent) return false;

      if (
        seenPersonLegacyIds.has(legacyId) ||
        seenCustomerLegacyIds.has(legacyId) ||
        snapshot.mappingsByEntityAndLegacyId.has(`person:${legacyId}`) ||
        snapshot.mappingsByEntityAndLegacyId.has(`customer_profile:${legacyId}`)
      ) {
        return false;
      }
      seenPersonLegacyIds.add(legacyId);
      seenCustomerLegacyIds.add(legacyId);

      if (payload.cpf) {
        if (seenCpfs.has(payload.cpf) || snapshot.personsByCpf.has(payload.cpf)) {
          return false;
        }
        seenCpfs.add(payload.cpf);
      }
    } else if (
      plan.dataset === "professionals_active" ||
      plan.dataset === "professionals_removed"
    ) {
      if (plan.classification !== "valid_new") return false;
      if (plan.normalizedPayload.kind !== "professional") return false;
      const payload = plan.normalizedPayload;

      if (!payload.phoneRaw || !payload.phoneE164) return false;
      if (
        payload.matchedPersonId !== null ||
        payload.matchedBatchCustomerLegacyId !== null
      ) {
        return false;
      }

      if (
        seenPersonLegacyIds.has(legacyId) ||
        seenStaffLegacyIds.has(legacyId) ||
        seenProfessionalLegacyIds.has(legacyId) ||
        snapshot.mappingsByEntityAndLegacyId.has(`person:${legacyId}`) ||
        snapshot.mappingsByEntityAndLegacyId.has(`staff_member:${legacyId}`) ||
        snapshot.mappingsByEntityAndLegacyId.has(
          `professional_profile:${legacyId}`,
        )
      ) {
        return false;
      }
      seenPersonLegacyIds.add(legacyId);
      seenStaffLegacyIds.add(legacyId);
      seenProfessionalLegacyIds.add(legacyId);

      if (payload.cpf) {
        if (seenCpfs.has(payload.cpf) || snapshot.personsByCpf.has(payload.cpf)) {
          return false;
        }
        seenCpfs.add(payload.cpf);
      }
    } else if (plan.dataset === "services") {
      if (plan.classification !== "valid_new") return false;
      if (plan.normalizedPayload.kind !== "service") return false;
      const payload = plan.normalizedPayload;

      if (payload.durationMinutes === null) return false;
      if (
        seenServiceLegacyIds.has(legacyId) ||
        snapshot.mappingsByEntityAndLegacyId.has(`service:${legacyId}`)
      ) {
        return false;
      }
      seenServiceLegacyIds.add(legacyId);
    } else {
      // Datasets somente de prévia (pacotes/combos/vendas) ficam no caminho padrão
      return false;
    }
  }

  return true;
}

async function applyCleanNewBulkInTransaction(params: {
  tx: DbOrTx;
  scope: MigrationScope;
  batchId: string;
  plans: readonly StagedRowPlan[];
  options?: ApplyMigrationOptions;
}): Promise<ApplyMigrationResultDTO["executionCounts"]> {
  const { tx, scope, batchId, plans, options } = params;
  const now = new Date();

  const counts: ApplyMigrationResultDTO["executionCounts"] = {
    customersCreated: 0,
    customersUpdated: 0,
    customersLinked: 0,
    professionalsCreated: 0,
    professionalsUpdated: 0,
    professionalsLinked: 0,
    servicesCreated: 0,
    servicesUpdated: 0,
    commissionRulesCreated: 0,
    pendingsOpened: 0,
    stagedPreviewOnly: 0,
    skippedUnchanged: 0,
    skippedReview: 0,
    skippedInvalid: 0,
  };

  const datasetOrder: LegacyDataset[] = [
    "customers_active",
    "customers_removed",
    "professionals_active",
    "professionals_removed",
    "services",
  ];
  const plansByDataset = new Map<LegacyDataset, StagedRowPlan[]>();
  for (const ds of datasetOrder) {
    plansByDataset.set(ds, []);
  }
  for (const p of plans) {
    plansByDataset.get(p.dataset)?.push(p);
  }

  const personsToInsert: Array<typeof persons.$inferInsert> = [];
  const customersToInsert: Array<typeof customerProfiles.$inferInsert> = [];
  const staffToInsert: Array<typeof staffMembers.$inferInsert> = [];
  const staffLinksToInsert: Array<typeof staffLocationLinks.$inferInsert> = [];
  const professionalsToInsert: Array<typeof professionalProfiles.$inferInsert> =
    [];
  const servicesToInsert: Array<typeof services.$inferInsert> = [];
  const mappingsToInsert: Array<typeof legacyEntityMappings.$inferInsert> = [];
  const pendingsToInsert: Array<typeof personRegistrationPendings.$inferInsert> =
    [];
  const stagingToInsert: Array<typeof legacyStagingRecords.$inferInsert> = [];

  const seenPendingKeys = new Set<string>();
  let professionalColorCounter = 0;

  function queuePendings(args: {
    personId: string;
    entityScope: "customer" | "professional";
    dataset: LegacyDataset;
    legacyId: string;
    pendings: readonly PlannedRegistrationPending[];
  }) {
    for (const item of args.pendings) {
      const dedupKey = `${args.personId}:${args.entityScope}:${item.reasonCode}`;
      if (seenPendingKeys.has(dedupKey)) continue;
      seenPendingKeys.add(dedupKey);
      pendingsToInsert.push({
        organizationId: scope.organizationId,
        personId: args.personId,
        entityScope: args.entityScope,
        reasonCode: item.reasonCode,
        sourceDataset: args.dataset,
        legacyId: args.legacyId,
        batchId,
        description: item.description.slice(0, 240),
        status: "open",
        createdByUserId: scope.actorUserId,
      });
    }
  }

  for (const dataset of datasetOrder) {
    const dsPlans = plansByDataset.get(dataset) ?? [];
    for (const plan of dsPlans) {
      const legacyId = plan.legacyId!;

      if (dataset === "customers_active" || dataset === "customers_removed") {
        const payload = plan.normalizedPayload as NormalizedCustomerPayload;
        const isInactive = payload.targetStatus === "inactive";
        const personId = crypto.randomUUID();
        const customerId = crypto.randomUUID();

        const legacyMeta = {
          legacyRegisteredAtUtc: payload.legacyRegisteredAtUtc,
          legacyLastVisitDateIso: payload.legacyLastVisitDateIso,
          legacyPoints: payload.legacyPoints,
          hadLegacyLogin: payload.hadLegacyLogin,
          legacyStatus: payload.targetStatus,
          unmappedFields: plan.unmappedFields,
        };

        personsToInsert.push({
          id: personId,
          organizationId: scope.organizationId,
          userId: null,
          fullName: payload.fullName,
          fullNameNormalized: payload.fullNameNormalized,
          phoneRaw: payload.phoneRaw,
          phoneE164: payload.phoneE164,
          contactStatus: payload.contactStatus,
          secondaryPhoneRaw: payload.secondaryPhoneRaw,
          secondaryPhoneE164: payload.secondaryPhoneE164,
          email: payload.email,
          cpf: payload.cpf,
          birthDate: payload.birthDate,
          photoUrl: null,
          address: payload.address,
          status: payload.targetStatus,
          version: 1,
          inactivatedAt: isInactive ? now : null,
        });

        customersToInsert.push({
          id: customerId,
          organizationId: scope.organizationId,
          personId,
          originLocationId: scope.locationId,
          acquisitionOrigin: payload.acquisitionOrigin,
          referralNote: payload.referralNote,
          notes: payload.notes,
          status: payload.targetStatus,
          legacyExternalId: legacyId,
          version: 1,
          createdByUserId: scope.actorUserId,
          updatedByUserId: scope.actorUserId,
          inactivatedAt: isInactive ? now : null,
        });

        mappingsToInsert.push(
          {
            organizationId: scope.organizationId,
            sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
            entityType: "person",
            legacyId,
            idKind: "official_id",
            sourceDataset: dataset,
            sourceIdField: plan.sourceIdField,
            targetEntityId: personId,
            targetTable: "persons",
            createdByBatchId: batchId,
            createdTargetInBatch: true,
            lastSeenBatchId: batchId,
            rowFingerprint: plan.rowFingerprint,
            resolutionStatus: "active",
            legacyMetadata: legacyMeta,
          },
          {
            organizationId: scope.organizationId,
            sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
            entityType: "customer_profile",
            legacyId,
            idKind: "official_id",
            sourceDataset: dataset,
            sourceIdField: plan.sourceIdField,
            targetEntityId: customerId,
            targetTable: "customer_profiles",
            createdByBatchId: batchId,
            createdTargetInBatch: true,
            lastSeenBatchId: batchId,
            rowFingerprint: plan.rowFingerprint,
            resolutionStatus: "active",
            legacyMetadata: legacyMeta,
          },
        );

        queuePendings({
          personId,
          entityScope: "customer",
          dataset,
          legacyId,
          pendings: payload.autoPendings,
        });

        stagingToInsert.push({
          organizationId: scope.organizationId,
          batchId,
          dataset: plan.dataset,
          entityType: plan.entityType,
          rowNumber: plan.rowNumber,
          sourceSheet: plan.sourceSheet,
          legacyId,
          sourceIdField: plan.sourceIdField,
          rowFingerprint: plan.rowFingerprint,
          classification: plan.classification,
          actionTaken: "created",
          reasonCodes: plan.reasonCodes,
          unmappedFields: plan.unmappedFields,
          normalizedPayload: plan.normalizedPayload as unknown as Record<
            string,
            unknown
          >,
          conflictCandidates: plan.conflictCandidates,
          targetEntityId: customerId,
        });

        counts.customersCreated += 1;
      } else if (
        dataset === "professionals_active" ||
        dataset === "professionals_removed"
      ) {
        const payload = plan.normalizedPayload as NormalizedProfessionalPayload;
        const isInactive = payload.targetStatus === "inactive";
        const personId = crypto.randomUUID();
        const staffId = crypto.randomUUID();
        const professionalId = crypto.randomUUID();

        const legacyMeta = {
          legacyIsManagerFlag: payload.legacyIsManagerFlag,
          legacyDispRaw: payload.legacyDispRaw,
          legacyStatus: payload.targetStatus,
          rolesGrantedAutomatically: false,
          acceptsBookings: false,
          unmappedFields: plan.unmappedFields,
        };

        personsToInsert.push({
          id: personId,
          organizationId: scope.organizationId,
          userId: null,
          fullName: payload.fullName,
          fullNameNormalized: payload.fullNameNormalized,
          phoneRaw: payload.phoneRaw,
          phoneE164: payload.phoneE164,
          contactStatus: "valid",
          secondaryPhoneRaw: null,
          secondaryPhoneE164: null,
          email: payload.email,
          cpf: payload.cpf,
          birthDate: null,
          photoUrl: null,
          address: null,
          status: payload.targetStatus,
          version: 1,
          inactivatedAt: isInactive ? now : null,
        });

        staffToInsert.push({
          id: staffId,
          organizationId: scope.organizationId,
          personId,
          jobTitle: null,
          notes: null,
          status: payload.targetStatus,
          version: 1,
          createdByUserId: scope.actorUserId,
          updatedByUserId: scope.actorUserId,
          inactivatedAt: isInactive ? now : null,
        });

        staffLinksToInsert.push({
          organizationId: scope.organizationId,
          staffMemberId: staffId,
          locationId: scope.locationId,
          status: payload.targetStatus,
        });

        professionalsToInsert.push({
          id: professionalId,
          organizationId: scope.organizationId,
          personId,
          staffMemberId: staffId,
          displayName: payload.displayName,
          specialty: null,
          colorToken: pickColorToken(professionalColorCounter++),
          acceptsBookings: false,
          status: payload.targetStatus,
          version: 1,
          createdByUserId: scope.actorUserId,
          updatedByUserId: scope.actorUserId,
          inactivatedAt: isInactive ? now : null,
        });

        mappingsToInsert.push(
          {
            organizationId: scope.organizationId,
            sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
            entityType: "staff_member",
            legacyId,
            idKind: "official_id",
            sourceDataset: dataset,
            sourceIdField: plan.sourceIdField,
            targetEntityId: staffId,
            targetTable: "staff_members",
            createdByBatchId: batchId,
            createdTargetInBatch: true,
            lastSeenBatchId: batchId,
            rowFingerprint: plan.rowFingerprint,
            resolutionStatus: "active",
            legacyMetadata: legacyMeta,
          },
          {
            organizationId: scope.organizationId,
            sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
            entityType: "professional_profile",
            legacyId,
            idKind: "official_id",
            sourceDataset: dataset,
            sourceIdField: plan.sourceIdField,
            targetEntityId: professionalId,
            targetTable: "professional_profiles",
            createdByBatchId: batchId,
            createdTargetInBatch: true,
            lastSeenBatchId: batchId,
            rowFingerprint: plan.rowFingerprint,
            resolutionStatus: "active",
            legacyMetadata: legacyMeta,
          },
          {
            organizationId: scope.organizationId,
            sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
            entityType: "person",
            legacyId,
            idKind: "official_id",
            sourceDataset: dataset,
            sourceIdField: plan.sourceIdField,
            targetEntityId: personId,
            targetTable: "persons",
            createdByBatchId: batchId,
            createdTargetInBatch: true,
            lastSeenBatchId: batchId,
            rowFingerprint: plan.rowFingerprint,
            resolutionStatus: "active",
            legacyMetadata: legacyMeta,
          },
        );

        queuePendings({
          personId,
          entityScope: "professional",
          dataset,
          legacyId,
          pendings: payload.autoPendings,
        });

        stagingToInsert.push({
          organizationId: scope.organizationId,
          batchId,
          dataset: plan.dataset,
          entityType: plan.entityType,
          rowNumber: plan.rowNumber,
          sourceSheet: plan.sourceSheet,
          legacyId,
          sourceIdField: plan.sourceIdField,
          rowFingerprint: plan.rowFingerprint,
          classification: plan.classification,
          actionTaken: "created",
          reasonCodes: plan.reasonCodes,
          unmappedFields: plan.unmappedFields,
          normalizedPayload: plan.normalizedPayload as unknown as Record<
            string,
            unknown
          >,
          conflictCandidates: plan.conflictCandidates,
          targetEntityId: professionalId,
        });

        counts.professionalsCreated += 1;
      } else if (dataset === "services") {
        const payload = plan.normalizedPayload as NormalizedServicePayload;
        const serviceId = crypto.randomUUID();
        const legacyMeta = {
          legacyCommissionBps: payload.commissionBps,
          commissionWasEmpty: payload.commissionWasEmpty,
          legacyCategoryCode: payload.legacyCategoryCode,
          legacyCategoryName: payload.legacyCategoryName,
          legacyAvailabilityRaw: payload.legacyAvailabilityRaw,
          legacyPresentationFlag: payload.legacyPresentationFlag,
          bookable: false,
          unmappedFields: plan.unmappedFields,
        };

        servicesToInsert.push({
          id: serviceId,
          organizationId: scope.organizationId,
          categoryId: null,
          name: payload.name,
          nameNormalized: payload.nameNormalized,
          description: null,
          durationMinutes: payload.durationMinutes!,
          priceCents: payload.priceCents,
          suggestedReturnDays: null,
          bookable: false,
          status: "active",
          version: 1,
          createdByUserId: scope.actorUserId,
          updatedByUserId: scope.actorUserId,
        });

        mappingsToInsert.push({
          organizationId: scope.organizationId,
          sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
          entityType: "service",
          legacyId,
          idKind: "official_id",
          sourceDataset: dataset,
          sourceIdField: plan.sourceIdField,
          targetEntityId: serviceId,
          targetTable: "services",
          createdByBatchId: batchId,
          createdTargetInBatch: true,
          lastSeenBatchId: batchId,
          rowFingerprint: plan.rowFingerprint,
          resolutionStatus: "active",
          legacyMetadata: legacyMeta,
        });

        stagingToInsert.push({
          organizationId: scope.organizationId,
          batchId,
          dataset: plan.dataset,
          entityType: plan.entityType,
          rowNumber: plan.rowNumber,
          sourceSheet: plan.sourceSheet,
          legacyId,
          sourceIdField: plan.sourceIdField,
          rowFingerprint: plan.rowFingerprint,
          classification: plan.classification,
          actionTaken: "created",
          reasonCodes: plan.reasonCodes,
          unmappedFields: plan.unmappedFields,
          normalizedPayload: plan.normalizedPayload as unknown as Record<
            string,
            unknown
          >,
          conflictCandidates: plan.conflictCandidates,
          targetEntityId: serviceId,
        });

        counts.servicesCreated += 1;
      }
    }
  }

  // Inserções sequenciais em chunks respeitando rigorosamente a ordem de FKs
  for (const chunk of chunkArray(personsToInsert, BULK_CHUNK_PERSONS)) {
    await tx.insert(persons).values(chunk);
  }
  if (options?._testInjectFailureInBulkAfterTable === "persons") {
    throw new DomainError(
      "CONFLICT",
      "Falha simulada no fast path bulk após persons para validação de atomicidade.",
    );
  }

  for (const chunk of chunkArray(customersToInsert, BULK_CHUNK_CUSTOMERS)) {
    await tx.insert(customerProfiles).values(chunk);
  }
  if (options?._testInjectFailureInBulkAfterTable === "customer_profiles") {
    throw new DomainError(
      "CONFLICT",
      "Falha simulada no fast path bulk após customer_profiles para validação de atomicidade.",
    );
  }

  for (const chunk of chunkArray(staffToInsert, BULK_CHUNK_STAFF)) {
    await tx.insert(staffMembers).values(chunk);
  }
  for (const chunk of chunkArray(staffLinksToInsert, BULK_CHUNK_STAFF_LINKS)) {
    await tx.insert(staffLocationLinks).values(chunk);
  }
  for (const chunk of chunkArray(
    professionalsToInsert,
    BULK_CHUNK_PROFESSIONALS,
  )) {
    await tx.insert(professionalProfiles).values(chunk);
  }

  for (const chunk of chunkArray(servicesToInsert, BULK_CHUNK_SERVICES)) {
    await tx.insert(services).values(chunk);
  }
  if (options?._testInjectFailureInBulkAfterTable === "services") {
    throw new DomainError(
      "CONFLICT",
      "Falha simulada no fast path bulk após services para validação de atomicidade.",
    );
  }

  for (const chunk of chunkArray(mappingsToInsert, BULK_CHUNK_MAPPINGS)) {
    await tx.insert(legacyEntityMappings).values(chunk);
  }
  if (
    options?._testInjectFailureInBulkAfterTable === "legacy_entity_mappings"
  ) {
    throw new DomainError(
      "CONFLICT",
      "Falha simulada no fast path bulk após legacy_entity_mappings para validação de atomicidade.",
    );
  }

  for (const chunk of chunkArray(pendingsToInsert, BULK_CHUNK_PENDINGS)) {
    const inserted = await tx
      .insert(personRegistrationPendings)
      .values(chunk)
      .onConflictDoNothing()
      .returning({ id: personRegistrationPendings.id });
    counts.pendingsOpened += inserted.length;
  }

  for (const chunk of chunkArray(stagingToInsert, BULK_CHUNK_STAGING)) {
    await tx.insert(legacyStagingRecords).values(chunk);
  }

  return counts;
}

export async function executeApplyForScope(
  db: MigrationDb,
  params: {
    scope: MigrationScope;
    sources: Partial<Record<LegacyDataset, DatasetSourcePair>>;
    options?: ApplyMigrationOptions;
    referenceDate?: Date;
  },
): Promise<ApplyMigrationResultDTO> {
  if (
    !params.options?.allowDemoOrganization &&
    DEMO_ORGANIZATION_SLUGS.has(params.scope.organizationSlug)
  ) {
    throw new DomainError(
      "CONFLICT",
      "Importação bloqueada na organização demo local. Use um tenant isolado de testes.",
    );
  }

  return db.transaction(async (tx) => {
    await acquireOrganizationMigrationLock(tx, params.scope.organizationId);

    const snapshot = await loadExistingTenantSnapshot(
      tx,
      params.scope.organizationId,
    );
    const plan = analyzeMigrationSources({
      sources: params.sources,
      existingTenant: snapshot,
      timezone: params.scope.locationTimezone,
      referenceDate: params.referenceDate,
      holdRemoved: params.options?.holdRemoved,
      allowIncompleteLegacyPhone: params.options?.allowIncompleteLegacyPhone,
      allowSeparateProfessionalContact:
        params.options?.allowSeparateProfessionalContact,
      pendingsManifest: params.options?.pendingsManifest,
    });

    const [alreadyAppliedBatch] = await tx
      .select({
        id: legacyMigrationBatches.id,
      })
      .from(legacyMigrationBatches)
      .where(
        and(
          eq(legacyMigrationBatches.organizationId, params.scope.organizationId),
          eq(legacyMigrationBatches.sourceSystem, MIGRATION_05A_SOURCE_SYSTEM),
          eq(legacyMigrationBatches.batchKind, plan.batchKind),
          eq(legacyMigrationBatches.manifestChecksum, plan.manifestChecksum),
          eq(legacyMigrationBatches.status, "applied"),
        ),
      )
      .limit(1);

    params.options?.validatePlanInsideLock?.(
      plan,
      alreadyAppliedBatch?.id ?? null,
      snapshot,
    );

    if (alreadyAppliedBatch) {
      if (params.options?.recordIdempotentRetryAudit) {
        await insertMigrationAudit(tx, {
          organizationId: params.scope.organizationId,
          locationId: params.scope.locationId,
          actorUserId: params.scope.actorUserId,
          action: "migration.batch_applied",
          targetType: "legacy_migration_batch",
          targetId: alreadyAppliedBatch.id,
          outcome: "succeeded",
          metadata: {
            idempotentRetry: true,
            batchKind: plan.batchKind,
            manifestChecksum: plan.manifestChecksum,
            totalRows: plan.report.totalRowsAllDatasets,
            ...(params.options.extraAuditMetadata ?? {}),
          },
        });
      }
      return {
        batchId: alreadyAppliedBatch.id,
        alreadyApplied: true,
        manifestChecksum: plan.manifestChecksum,
        report: plan.report,
        executionCounts: {
          customersCreated: 0,
          customersUpdated: 0,
          customersLinked: 0,
          professionalsCreated: 0,
          professionalsUpdated: 0,
          professionalsLinked: 0,
          servicesCreated: 0,
          servicesUpdated: 0,
          commissionRulesCreated: 0,
          pendingsOpened: 0,
          stagedPreviewOnly: 0,
          skippedUnchanged: plan.rows.length,
          skippedReview: 0,
          skippedInvalid: 0,
        },
      };
    }

    const useBulkFastPath = isEligibleForCleanNewBulkFastPath({
      plans: plan.rows,
      snapshot,
      options: params.options,
      hasManualResolutions: false,
    });
    const executionPath: MigrationExecutionPath = useBulkFastPath
      ? "bulk_clean_new"
      : "row_by_row";

    const [batch] = await tx
      .insert(legacyMigrationBatches)
      .values({
        organizationId: params.scope.organizationId,
        locationId: params.scope.locationId,
        sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
        batchKind: plan.batchKind,
        mode: "apply",
        status: "applying",
        parserVersion: MIGRATION_05A_PARSER_VERSION,
        manifestChecksum: plan.manifestChecksum,
        sourceFilesMetadata: plan.sourceFiles,
        summary: plan.report as unknown as Record<string, unknown>,
        optionsSnapshot: {
          executionPath,
          approveUpdates: Boolean(params.options?.approveUpdates),
          holdRemoved: Boolean(params.options?.holdRemoved),
          allowIncompleteLegacyPhone: Boolean(
            params.options?.allowIncompleteLegacyPhone,
          ),
          allowSeparateProfessionalContact: Boolean(
            params.options?.allowSeparateProfessionalContact,
          ),
          hasPendingsManifest: Boolean(params.options?.pendingsManifest),
          confirmedCommissionRules: Boolean(
            params.options?.confirmedCommissionPolicy
              ?.createServiceDefaultRules,
          ),
          timezone: params.scope.locationTimezone,
          ...(params.options?.extraOptionsSnapshot ?? {}),
        },
        createdByUserId: params.scope.actorUserId,
      })
      .returning();

    const executionCounts = useBulkFastPath
      ? await applyCleanNewBulkInTransaction({
          tx,
          scope: params.scope,
          batchId: batch!.id,
          plans: plan.rows,
          options: params.options,
        })
      : await applyPlansInTransaction({
          tx,
          scope: params.scope,
          batchId: batch!.id,
          plans: plan.rows,
          options: params.options,
        });

    const appliedAt = new Date();
    await tx
      .update(legacyMigrationBatches)
      .set({
        status: "applied",
        appliedByUserId: params.scope.actorUserId,
        appliedAt,
        updatedAt: appliedAt,
        version: sql`${legacyMigrationBatches.version} + 1`,
      })
      .where(
        and(
          eq(legacyMigrationBatches.organizationId, params.scope.organizationId),
          eq(legacyMigrationBatches.id, batch!.id),
        ),
      );

    await insertMigrationAudit(tx, {
      organizationId: params.scope.organizationId,
      locationId: params.scope.locationId,
      actorUserId: params.scope.actorUserId,
      action: "migration.batch_applied",
      targetType: "legacy_migration_batch",
      targetId: batch!.id,
      outcome: "succeeded",
      metadata: {
        executionPath,
        batchKind: plan.batchKind,
        totalRows: plan.report.totalRowsAllDatasets,
        customersCreated: executionCounts.customersCreated,
        professionalsCreated: executionCounts.professionalsCreated,
        servicesCreated: executionCounts.servicesCreated,
        commissionRulesCreated: executionCounts.commissionRulesCreated,
        pendingsOpened: executionCounts.pendingsOpened,
        stagedPreviewOnly: executionCounts.stagedPreviewOnly,
        skippedReview: executionCounts.skippedReview,
        skippedInvalid: executionCounts.skippedInvalid,
        ...(params.options?.extraAuditMetadata ?? {}),
      },
    });

    return {
      batchId: batch!.id,
      alreadyApplied: false,
      executionPath,
      manifestChecksum: plan.manifestChecksum,
      report: plan.report,
      executionCounts,
    };
  });
}

export async function executeApplyStagedBatchForScope(
  db: MigrationDb,
  params: {
    scope: MigrationScope;
    batchId: string;
    options?: ApplyMigrationOptions;
  },
): Promise<ApplyMigrationResultDTO> {
  return db.transaction(async (tx) => {
    await acquireOrganizationMigrationLock(tx, params.scope.organizationId);

    const [batch] = await tx
      .select()
      .from(legacyMigrationBatches)
      .where(
        and(
          eq(legacyMigrationBatches.organizationId, params.scope.organizationId),
          eq(legacyMigrationBatches.id, params.batchId),
        ),
      )
      .for("update")
      .limit(1);

    if (!batch) {
      throw new DomainError(
        "NOT_FOUND",
        "Lote de staging não encontrado nesta organização.",
      );
    }

    if (batch.status === "applied") {
      return {
        batchId: batch.id,
        alreadyApplied: true,
        manifestChecksum: batch.manifestChecksum,
        report: batch.summary as unknown as AggregatedPreviewReport,
        executionCounts: {
          customersCreated: 0,
          customersUpdated: 0,
          customersLinked: 0,
          professionalsCreated: 0,
          professionalsUpdated: 0,
          professionalsLinked: 0,
          servicesCreated: 0,
          servicesUpdated: 0,
          commissionRulesCreated: 0,
          pendingsOpened: 0,
          stagedPreviewOnly: 0,
          skippedUnchanged: 0,
          skippedReview: 0,
          skippedInvalid: 0,
        },
      };
    }

    if (batch.status !== "staging") {
      throw new DomainError(
        "CONFLICT",
        `Lote em status "${batch.status}" não pode ser aplicado a partir de staging.`,
      );
    }

    const stagingRows = await tx
      .select()
      .from(legacyStagingRecords)
      .where(
        and(
          eq(legacyStagingRecords.organizationId, params.scope.organizationId),
          eq(legacyStagingRecords.batchId, batch.id),
        ),
      );

    const plans: StagedRowPlan[] = [];
    const resolutionsMap = new Map<
      string,
      {
        decision: LegacyResolutionDecision;
        targetId: string | null;
        stagingId: string;
      }
    >();

    for (const row of stagingRows) {
      plans.push({
        dataset: row.dataset,
        entityType: row.entityType,
        rowNumber: row.rowNumber,
        sourceSheet: row.sourceSheet ?? "",
        legacyId: row.legacyId,
        idKind: row.legacyId ? "official_id" : "provisional_row",
        sourceIdField: row.sourceIdField,
        rowFingerprint: row.rowFingerprint,
        classification: row.classification,
        reasonCodes: row.reasonCodes as StagedRowPlan["reasonCodes"],
        unmappedFields: row.unmappedFields,
        normalizedPayload:
          row.normalizedPayload as unknown as StagedRowPlan["normalizedPayload"],
        conflictCandidates: row.conflictCandidates,
        existingTargetEntityId: row.targetEntityId,
      });

      if (row.resolutionDecision) {
        resolutionsMap.set(`${row.dataset}:${row.rowNumber}`, {
          decision: row.resolutionDecision,
          targetId: row.resolutionTargetId,
          stagingId: row.id,
        });
      }
    }

    const executionCounts = await applyPlansInTransaction({
      tx,
      scope: params.scope,
      batchId: batch.id,
      plans,
      resolutionsByDatasetAndRow: resolutionsMap,
      options: params.options,
    });

    const now = new Date();
    await tx
      .update(legacyMigrationBatches)
      .set({
        mode: "apply",
        status: "applied",
        appliedByUserId: params.scope.actorUserId,
        appliedAt: now,
        updatedAt: now,
        version: sql`${legacyMigrationBatches.version} + 1`,
      })
      .where(
        and(
          eq(legacyMigrationBatches.organizationId, params.scope.organizationId),
          eq(legacyMigrationBatches.id, batch.id),
        ),
      );

    await insertMigrationAudit(tx, {
      organizationId: params.scope.organizationId,
      locationId: params.scope.locationId,
      actorUserId: params.scope.actorUserId,
      action: "migration.batch_applied",
      targetType: "legacy_migration_batch",
      targetId: batch.id,
      outcome: "succeeded",
      metadata: {
        fromStaging: true,
        customersCreated: executionCounts.customersCreated,
        customersLinked: executionCounts.customersLinked,
        professionalsCreated: executionCounts.professionalsCreated,
        servicesCreated: executionCounts.servicesCreated,
      },
    });

    return {
      batchId: batch.id,
      alreadyApplied: false,
      manifestChecksum: batch.manifestChecksum,
      report: batch.summary as unknown as AggregatedPreviewReport,
      executionCounts,
    };
  });
}

export async function executeRollbackForScope(
  db: MigrationDb,
  params: {
    scope: MigrationScope;
    batchId: string;
    reason: string;
    extraAuditMetadata?: Record<string, unknown>;
  },
): Promise<RollbackMigrationResultDTO> {
  const cleanReason = params.reason.trim();
  if (cleanReason.length < 3) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Informe um motivo descritivo (mínimo 3 caracteres) para o rollback do lote.",
    );
  }

  return db.transaction(async (tx) => {
    await acquireOrganizationMigrationLock(tx, params.scope.organizationId);

    const [batch] = await tx
      .select()
      .from(legacyMigrationBatches)
      .where(
        and(
          eq(legacyMigrationBatches.organizationId, params.scope.organizationId),
          eq(legacyMigrationBatches.id, params.batchId),
        ),
      )
      .for("update")
      .limit(1);

    if (!batch) {
      throw new DomainError(
        "NOT_FOUND",
        "Lote de migração não encontrado nesta organização.",
      );
    }

    if (batch.status !== "applied") {
      throw new DomainError(
        "CONFLICT",
        `Somente lotes aplicados podem sofrer rollback (status atual: ${batch.status}).`,
      );
    }

    const batchMappings = await tx
      .select()
      .from(legacyEntityMappings)
      .where(
        and(
          eq(legacyEntityMappings.organizationId, params.scope.organizationId),
          eq(legacyEntityMappings.createdByBatchId, batch.id),
          ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
        ),
      );

    const createdIdsByType = (type: LegacyEntityType): string[] =>
      Array.from(
        new Set(
          batchMappings
            .filter(
              (m) =>
                m.entityType === type &&
                m.createdTargetInBatch &&
                m.targetEntityId !== null,
            )
            .map((m) => m.targetEntityId!),
        ),
      );

    const createdRuleIds = createdIdsByType("commission_rule");
    const createdServiceIds = createdIdsByType("service");
    const createdProfIds = createdIdsByType("professional_profile");
    const createdStaffIds = createdIdsByType("staff_member");
    const createdCustomerIds = createdIdsByType("customer_profile");
    const createdPersonIds = createdIdsByType("person");

    const deletedCounts = {
      registrationPendings: 0,
      commissionRules: 0,
      services: 0,
      professionalProfiles: 0,
      staffMembers: 0,
      customerProfiles: 0,
      persons: 0,
    };
    const preservedInUseCounts = {
      commissionRules: 0,
      services: 0,
      professionalProfiles: 0,
      customerProfiles: 0,
      persons: 0,
    };

    const preservedEntityIds = new Set<string>();
    const orgId = params.scope.organizationId;

    if (createdRuleIds.length > 0) {
      const usedRules = await tx
        .select({ ruleId: commissionEntries.ruleId })
        .from(commissionEntries)
        .where(
          and(
            eq(commissionEntries.organizationId, orgId),
            inArray(commissionEntries.ruleId, createdRuleIds),
          ),
        );
      const usedRuleSet = new Set(
        usedRules.map((r) => r.ruleId).filter(Boolean) as string[],
      );
      const deletableRules = createdRuleIds.filter((id) => !usedRuleSet.has(id));
      for (const id of usedRuleSet) preservedEntityIds.add(id);
      preservedInUseCounts.commissionRules = usedRuleSet.size;

      if (deletableRules.length > 0) {
        const res = await tx
          .delete(commissionRules)
          .where(
            and(
              eq(commissionRules.organizationId, orgId),
              inArray(commissionRules.id, deletableRules),
            ),
          )
          .returning({ id: commissionRules.id });
        deletedCounts.commissionRules = res.length;
      }
    }

    if (createdServiceIds.length > 0) {
      const svcAppts = await tx
        .select({ id: appointments.serviceId })
        .from(appointments)
        .where(
          and(
            eq(appointments.organizationId, orgId),
            inArray(appointments.serviceId, createdServiceIds),
          ),
        );
      const svcItems = await tx
        .select({ id: commandItems.serviceId })
        .from(commandItems)
        .where(
          and(
            eq(commandItems.organizationId, orgId),
            inArray(commandItems.serviceId, createdServiceIds),
          ),
        );
      const svcProfLinks = await tx
        .select({ id: professionalServices.serviceId })
        .from(professionalServices)
        .where(
          and(
            eq(professionalServices.organizationId, orgId),
            inArray(professionalServices.serviceId, createdServiceIds),
          ),
        );
      const svcRules = await tx
        .select({ id: commissionRules.serviceId })
        .from(commissionRules)
        .where(
          and(
            eq(commissionRules.organizationId, orgId),
            inArray(commissionRules.serviceId, createdServiceIds),
          ),
        );
      const svcCommEntries = await tx
        .select({ id: commissionEntries.serviceId })
        .from(commissionEntries)
        .where(
          and(
            eq(commissionEntries.organizationId, orgId),
            inArray(commissionEntries.serviceId, createdServiceIds),
          ),
        );
      const svcMaterials = await tx
        .select({ id: serviceMaterialTemplates.serviceId })
        .from(serviceMaterialTemplates)
        .where(
          and(
            eq(serviceMaterialTemplates.organizationId, orgId),
            inArray(serviceMaterialTemplates.serviceId, createdServiceIds),
          ),
        );
      const svcFiscal = await tx
        .select({ id: fiscalServiceProfiles.serviceId })
        .from(fiscalServiceProfiles)
        .where(
          and(
            eq(fiscalServiceProfiles.organizationId, orgId),
            inArray(fiscalServiceProfiles.serviceId, createdServiceIds),
          ),
        );

      const usedSvcSet = new Set<string>();
      for (const list of [
        svcAppts,
        svcItems,
        svcProfLinks,
        svcRules,
        svcCommEntries,
        svcMaterials,
        svcFiscal,
      ]) {
        for (const r of list) {
          if (r.id) usedSvcSet.add(r.id);
        }
      }
      for (const id of usedSvcSet) preservedEntityIds.add(id);
      preservedInUseCounts.services = usedSvcSet.size;

      const deletableSvcs = createdServiceIds.filter(
        (id) => !usedSvcSet.has(id),
      );
      if (deletableSvcs.length > 0) {
        const res = await tx
          .delete(services)
          .where(
            and(
              eq(services.organizationId, orgId),
              inArray(services.id, deletableSvcs),
            ),
          )
          .returning({ id: services.id });
        deletedCounts.services = res.length;
      }
    }

    const preservedStaffIds = new Set<string>();
    if (createdProfIds.length > 0) {
      const pAppts = await tx
        .select({ id: appointments.professionalProfileId })
        .from(appointments)
        .where(
          and(
            eq(appointments.organizationId, orgId),
            inArray(appointments.professionalProfileId, createdProfIds),
          ),
        );
      const pItems = await tx
        .select({ id: commandItems.professionalProfileId })
        .from(commandItems)
        .where(
          and(
            eq(commandItems.organizationId, orgId),
            inArray(commandItems.professionalProfileId, createdProfIds),
          ),
        );
      const pSvcs = await tx
        .select({ id: professionalServices.professionalProfileId })
        .from(professionalServices)
        .where(
          and(
            eq(professionalServices.organizationId, orgId),
            inArray(professionalServices.professionalProfileId, createdProfIds),
          ),
        );
      const pWeekly = await tx
        .select({ id: professionalWeeklySchedules.professionalProfileId })
        .from(professionalWeeklySchedules)
        .where(
          and(
            eq(professionalWeeklySchedules.organizationId, orgId),
            inArray(
              professionalWeeklySchedules.professionalProfileId,
              createdProfIds,
            ),
          ),
        );
      const pExceptions = await tx
        .select({ id: professionalScheduleExceptions.professionalProfileId })
        .from(professionalScheduleExceptions)
        .where(
          and(
            eq(professionalScheduleExceptions.organizationId, orgId),
            inArray(
              professionalScheduleExceptions.professionalProfileId,
              createdProfIds,
            ),
          ),
        );
      const pRules = await tx
        .select({ id: commissionRules.professionalProfileId })
        .from(commissionRules)
        .where(
          and(
            eq(commissionRules.organizationId, orgId),
            inArray(commissionRules.professionalProfileId, createdProfIds),
          ),
        );
      const pEntries = await tx
        .select({ id: commissionEntries.professionalProfileId })
        .from(commissionEntries)
        .where(
          and(
            eq(commissionEntries.organizationId, orgId),
            inArray(commissionEntries.professionalProfileId, createdProfIds),
          ),
        );
      const pPayouts = await tx
        .select({ id: commissionPayouts.professionalProfileId })
        .from(commissionPayouts)
        .where(
          and(
            eq(commissionPayouts.organizationId, orgId),
            inArray(commissionPayouts.professionalProfileId, createdProfIds),
          ),
        );
      const pTips = await tx
        .select({ id: tipPayoutEntries.professionalProfileId })
        .from(tipPayoutEntries)
        .where(
          and(
            eq(tipPayoutEntries.organizationId, orgId),
            inArray(tipPayoutEntries.professionalProfileId, createdProfIds),
          ),
        );

      const usedProfSet = new Set<string>();
      for (const list of [
        pAppts,
        pItems,
        pSvcs,
        pWeekly,
        pExceptions,
        pRules,
        pEntries,
        pPayouts,
        pTips,
      ]) {
        for (const r of list) {
          if (r.id) usedProfSet.add(r.id);
        }
      }

      if (usedProfSet.size > 0) {
        const preservedProfs = await tx
          .select({
            id: professionalProfiles.id,
            staffMemberId: professionalProfiles.staffMemberId,
          })
          .from(professionalProfiles)
          .where(
            and(
              eq(professionalProfiles.organizationId, orgId),
              inArray(professionalProfiles.id, Array.from(usedProfSet)),
            ),
          );
        for (const p of preservedProfs) {
          preservedEntityIds.add(p.id);
          preservedEntityIds.add(p.staffMemberId);
          preservedStaffIds.add(p.staffMemberId);
        }
      }
      preservedInUseCounts.professionalProfiles = usedProfSet.size;

      const deletableProfs = createdProfIds.filter(
        (id) => !usedProfSet.has(id),
      );
      if (deletableProfs.length > 0) {
        const res = await tx
          .delete(professionalProfiles)
          .where(
            and(
              eq(professionalProfiles.organizationId, orgId),
              inArray(professionalProfiles.id, deletableProfs),
            ),
          )
          .returning({ id: professionalProfiles.id });
        deletedCounts.professionalProfiles = res.length;
      }
    }

    if (createdStaffIds.length > 0) {
      const deletableStaff = createdStaffIds.filter(
        (id) => !preservedStaffIds.has(id),
      );
      if (deletableStaff.length > 0) {
        await tx
          .delete(staffLocationLinks)
          .where(
            and(
              eq(staffLocationLinks.organizationId, orgId),
              inArray(staffLocationLinks.staffMemberId, deletableStaff),
            ),
          );
        const res = await tx
          .delete(staffMembers)
          .where(
            and(
              eq(staffMembers.organizationId, orgId),
              inArray(staffMembers.id, deletableStaff),
            ),
          )
          .returning({ id: staffMembers.id });
        deletedCounts.staffMembers = res.length;
      }
    }

    if (createdCustomerIds.length > 0) {
      const cAppts = await tx
        .select({ id: appointments.customerProfileId })
        .from(appointments)
        .where(
          and(
            eq(appointments.organizationId, orgId),
            inArray(appointments.customerProfileId, createdCustomerIds),
          ),
        );
      const cCmds = await tx
        .select({ id: commands.customerProfileId })
        .from(commands)
        .where(
          and(
            eq(commands.organizationId, orgId),
            inArray(commands.customerProfileId, createdCustomerIds),
          ),
        );
      const cRecv = await tx
        .select({ id: receivables.customerProfileId })
        .from(receivables)
        .where(
          and(
            eq(receivables.organizationId, orgId),
            inArray(receivables.customerProfileId, createdCustomerIds),
          ),
        );

      const usedCustSet = new Set<string>();
      for (const list of [cAppts, cCmds, cRecv]) {
        for (const r of list) {
          if (r.id) usedCustSet.add(r.id);
        }
      }
      if (usedCustSet.size > 0) {
        await tx
          .select({ id: fiscalDocuments.id })
          .from(fiscalDocuments)
          .where(eq(fiscalDocuments.organizationId, orgId))
          .limit(1);
      }

      for (const id of usedCustSet) preservedEntityIds.add(id);
      preservedInUseCounts.customerProfiles = usedCustSet.size;

      const deletableCustomers = createdCustomerIds.filter(
        (id) => !usedCustSet.has(id),
      );
      if (deletableCustomers.length > 0) {
        const res = await tx
          .delete(customerProfiles)
          .where(
            and(
              eq(customerProfiles.organizationId, orgId),
              inArray(customerProfiles.id, deletableCustomers),
            ),
          )
          .returning({ id: customerProfiles.id });
        deletedCounts.customerProfiles = res.length;
      }
    }

    if (createdPersonIds.length > 0) {
      const stillCustomer = await tx
        .select({ personId: customerProfiles.personId })
        .from(customerProfiles)
        .where(
          and(
            eq(customerProfiles.organizationId, orgId),
            inArray(customerProfiles.personId, createdPersonIds),
          ),
        );
      const stillStaff = await tx
        .select({ personId: staffMembers.personId })
        .from(staffMembers)
        .where(
          and(
            eq(staffMembers.organizationId, orgId),
            inArray(staffMembers.personId, createdPersonIds),
          ),
        );
      const withUser = await tx
        .select({ id: persons.id, userId: persons.userId })
        .from(persons)
        .where(
          and(
            eq(persons.organizationId, orgId),
            inArray(persons.id, createdPersonIds),
          ),
        );

      const blockedPersonSet = new Set<string>();
      for (const c of stillCustomer) blockedPersonSet.add(c.personId);
      for (const s of stillStaff) blockedPersonSet.add(s.personId);
      for (const p of withUser) {
        if (p.userId !== null) blockedPersonSet.add(p.id);
      }

      for (const id of blockedPersonSet) preservedEntityIds.add(id);
      preservedInUseCounts.persons = blockedPersonSet.size;

      // Remove pendências abertas pelo lote ANTES de deletar `persons` (para
      // contabilizar explicitamente e não depender apenas do ON DELETE CASCADE).
      const batchPendings = await tx
        .select({
          id: personRegistrationPendings.id,
          personId: personRegistrationPendings.personId,
        })
        .from(personRegistrationPendings)
        .where(
          and(
            eq(personRegistrationPendings.organizationId, orgId),
            eq(personRegistrationPendings.batchId, batch.id),
          ),
        );
      const deletablePendingIds = batchPendings
        .filter((p) => !preservedEntityIds.has(p.personId))
        .map((p) => p.id);
      if (deletablePendingIds.length > 0) {
        const deletedPends = await tx
          .delete(personRegistrationPendings)
          .where(
            and(
              eq(personRegistrationPendings.organizationId, orgId),
              inArray(personRegistrationPendings.id, deletablePendingIds),
            ),
          )
          .returning({ id: personRegistrationPendings.id });
        deletedCounts.registrationPendings = deletedPends.length;
      }

      const deletablePersons = createdPersonIds.filter(
        (id) => !blockedPersonSet.has(id),
      );
      if (deletablePersons.length > 0) {
        const res = await tx
          .delete(persons)
          .where(
            and(
              eq(persons.organizationId, orgId),
              inArray(persons.id, deletablePersons),
            ),
          )
          .returning({ id: persons.id });
        deletedCounts.persons = res.length;
      }
    } else {
      const batchPendings = await tx
        .select({
          id: personRegistrationPendings.id,
          personId: personRegistrationPendings.personId,
        })
        .from(personRegistrationPendings)
        .where(
          and(
            eq(personRegistrationPendings.organizationId, orgId),
            eq(personRegistrationPendings.batchId, batch.id),
          ),
        );
      const deletablePendingIds = batchPendings
        .filter((p) => !preservedEntityIds.has(p.personId))
        .map((p) => p.id);
      if (deletablePendingIds.length > 0) {
        const deletedPends = await tx
          .delete(personRegistrationPendings)
          .where(
            and(
              eq(personRegistrationPendings.organizationId, orgId),
              inArray(personRegistrationPendings.id, deletablePendingIds),
            ),
          )
          .returning({ id: personRegistrationPendings.id });
        deletedCounts.registrationPendings = deletedPends.length;
      }
    }

    const now = new Date();
    const mappingIdsToRollback = batchMappings
      .filter(
        (m) =>
          m.targetEntityId === null ||
          !preservedEntityIds.has(m.targetEntityId),
      )
      .map((m) => m.id);

    if (mappingIdsToRollback.length > 0) {
      await tx
        .update(legacyEntityMappings)
        .set({
          resolutionStatus: "rolled_back",
          updatedAt: now,
          version: sql`${legacyEntityMappings.version} + 1`,
        })
        .where(
          and(
            eq(legacyEntityMappings.organizationId, orgId),
            inArray(legacyEntityMappings.id, mappingIdsToRollback),
          ),
        );
    }

    await tx
      .update(legacyStagingRecords)
      .set({ actionTaken: "rolled_back", updatedAt: now })
      .where(
        and(
          eq(legacyStagingRecords.organizationId, orgId),
          eq(legacyStagingRecords.batchId, batch.id),
        ),
      );

    await tx
      .update(legacyMigrationBatches)
      .set({
        status: "rolled_back",
        rolledBackByUserId: params.scope.actorUserId,
        rollbackReason: cleanReason.slice(0, 300),
        rolledBackAt: now,
        updatedAt: now,
        version: sql`${legacyMigrationBatches.version} + 1`,
      })
      .where(
        and(
          eq(legacyMigrationBatches.organizationId, orgId),
          eq(legacyMigrationBatches.id, batch.id),
        ),
      );

    await insertMigrationAudit(tx, {
      organizationId: orgId,
      locationId: params.scope.locationId,
      actorUserId: params.scope.actorUserId,
      action: "migration.batch_rolled_back",
      targetType: "legacy_migration_batch",
      targetId: batch.id,
      outcome: "succeeded",
      metadata: {
        deletedCustomers: deletedCounts.customerProfiles,
        deletedProfessionals: deletedCounts.professionalProfiles,
        deletedServices: deletedCounts.services,
        deletedPersons: deletedCounts.persons,
        deletedRegistrationPendings: deletedCounts.registrationPendings,
        preservedInUseCustomers: preservedInUseCounts.customerProfiles,
        preservedInUseProfessionals: preservedInUseCounts.professionalProfiles,
        preservedInUseServices: preservedInUseCounts.services,
        mappingsRolledBack: mappingIdsToRollback.length,
        ...(params.extraAuditMetadata ?? {}),
      },
    });

    return {
      batchId: batch.id,
      status: "rolled_back",
      deletedCounts,
      preservedInUseCounts,
      mappingsRolledBack: mappingIdsToRollback.length,
    };
  });
}

export async function executePromoteProvisionalForScope(
  db: MigrationDb,
  params: {
    scope: MigrationScope;
    provisionalMappingId: string;
    verifiedOfficialLegacyId: string;
    sourceIdField: string;
  },
): Promise<{ newMappingId: string; officialLegacyId: string }> {
  const cleanOfficialId = normalizeOfficialLegacyId(
    params.verifiedOfficialLegacyId,
  );
  if (!cleanOfficialId) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Identificador legado oficial inválido para promoção.",
    );
  }

  return db.transaction(async (tx) => {
    await acquireOrganizationMigrationLock(tx, params.scope.organizationId);

    const [prov] = await tx
      .select()
      .from(legacyEntityMappings)
      .where(
        and(
          eq(legacyEntityMappings.organizationId, params.scope.organizationId),
          eq(legacyEntityMappings.id, params.provisionalMappingId),
          eq(legacyEntityMappings.idKind, "provisional_row"),
          eq(legacyEntityMappings.resolutionStatus, "provisional"),
        ),
      )
      .for("update")
      .limit(1);

    if (!prov) {
      throw new DomainError(
        "NOT_FOUND",
        "Mapeamento provisório elegível para promoção não encontrado nesta organização.",
      );
    }

    const [collision] = await tx
      .select({ id: legacyEntityMappings.id })
      .from(legacyEntityMappings)
      .where(
        and(
          eq(legacyEntityMappings.organizationId, params.scope.organizationId),
          eq(legacyEntityMappings.sourceSystem, prov.sourceSystem),
          eq(legacyEntityMappings.entityType, prov.entityType),
          eq(legacyEntityMappings.legacyId, cleanOfficialId),
          ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
        ),
      )
      .limit(1);

    if (collision) {
      throw new DomainError(
        "CONFLICT",
        "Este identificador legado oficial já está mapeado nesta organização.",
      );
    }

    const now = new Date();
    await tx
      .update(legacyEntityMappings)
      .set({
        resolutionStatus: "promoted",
        promotedToLegacyId: cleanOfficialId,
        updatedAt: now,
        version: sql`${legacyEntityMappings.version} + 1`,
      })
      .where(eq(legacyEntityMappings.id, prov.id));

    const [promoted] = await tx
      .insert(legacyEntityMappings)
      .values({
        organizationId: params.scope.organizationId,
        sourceSystem: prov.sourceSystem,
        entityType: prov.entityType,
        legacyId: cleanOfficialId,
        idKind: "official_id",
        sourceDataset: prov.sourceDataset,
        sourceIdField: params.sourceIdField.trim().slice(0, 60),
        targetEntityId: prov.targetEntityId,
        targetTable: prov.targetTable,
        createdByBatchId: prov.createdByBatchId,
        createdTargetInBatch: prov.createdTargetInBatch,
        lastSeenBatchId: prov.lastSeenBatchId,
        rowFingerprint: prov.rowFingerprint,
        resolutionStatus: "active",
        legacyMetadata: {
          ...prov.legacyMetadata,
          promotedFromProvisionalId: prov.legacyId,
        },
      })
      .returning({ id: legacyEntityMappings.id });

    if (prov.entityType === "customer_profile" && prov.targetEntityId) {
      await tx
        .update(customerProfiles)
        .set({
          legacyExternalId: cleanOfficialId,
          updatedByUserId: params.scope.actorUserId,
          updatedAt: now,
          version: sql`${customerProfiles.version} + 1`,
        })
        .where(
          and(
            eq(customerProfiles.organizationId, params.scope.organizationId),
            eq(customerProfiles.id, prov.targetEntityId),
          ),
        );
    }

    await insertMigrationAudit(tx, {
      organizationId: params.scope.organizationId,
      locationId: params.scope.locationId,
      actorUserId: params.scope.actorUserId,
      action: "migration.provisional_promoted",
      targetType: "legacy_entity_mapping",
      targetId: promoted!.id,
      outcome: "succeeded",
      metadata: {
        entityType: prov.entityType,
        sourceDataset: prov.sourceDataset,
      },
    });

    return {
      newMappingId: promoted!.id,
      officialLegacyId: cleanOfficialId,
    };
  });
}

export async function listBatchesForOrganization(
  db: MigrationDb,
  organizationId: string,
) {
  return db
    .select({
      id: legacyMigrationBatches.id,
      batchKind: legacyMigrationBatches.batchKind,
      mode: legacyMigrationBatches.mode,
      status: legacyMigrationBatches.status,
      parserVersion: legacyMigrationBatches.parserVersion,
      manifestChecksum: legacyMigrationBatches.manifestChecksum,
      sourceFilesMetadata: legacyMigrationBatches.sourceFilesMetadata,
      summary: legacyMigrationBatches.summary,
      createdAt: legacyMigrationBatches.createdAt,
      appliedAt: legacyMigrationBatches.appliedAt,
      rolledBackAt: legacyMigrationBatches.rolledBackAt,
    })
    .from(legacyMigrationBatches)
    .where(eq(legacyMigrationBatches.organizationId, organizationId))
    .orderBy(desc(legacyMigrationBatches.createdAt))
    .limit(50);
}

import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  legacyStagingRecords,
  type LegacyDataset,
  type LegacyResolutionDecision,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAuditEvent } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { requireLocationAccess } from "@/modules/authorization/service";
import type {
  AggregatedPreviewReport,
  DatasetSourcePair,
} from "./analyzer";
import type { LoadedPendingsManifest } from "./pendings-manifest";
import {
  executeApplyForScope,
  executeApplyStagedBatchForScope,
  executePreviewForScope,
  executePromoteProvisionalForScope,
  executeRollbackForScope,
  executeStageForScope,
  listBatchesForOrganization,
  type ApplyMigrationOptions,
  type ApplyMigrationResultDTO,
  type RollbackMigrationResultDTO,
} from "./engine-db";

export type {
  ApplyMigrationOptions,
  ApplyMigrationResultDTO,
  RollbackMigrationResultDTO,
} from "./engine-db";

export async function previewMigration05A(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  sources: Partial<Record<LegacyDataset, DatasetSourcePair>>;
  options?: {
    holdRemoved?: boolean;
    allowIncompleteLegacyPhone?: boolean;
    allowSeparateProfessionalContact?: boolean;
    pendingsManifest?: LoadedPendingsManifest | null;
  };
  referenceDate?: Date;
}): Promise<AggregatedPreviewReport> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "migrations:view",
  });

  const analyzed = await executePreviewForScope(getDb(), {
    scope: {
      organizationId: scope.organizationId,
      organizationSlug: scope.organizationSlug,
      locationId: scope.locationId,
      locationSlug: scope.locationSlug,
      locationTimezone: scope.locationTimezone,
      actorUserId: params.actor.userId,
    },
    sources: params.sources,
    referenceDate: params.referenceDate,
    holdRemoved: params.options?.holdRemoved,
    allowIncompleteLegacyPhone: params.options?.allowIncompleteLegacyPhone,
    allowSeparateProfessionalContact:
      params.options?.allowSeparateProfessionalContact,
    pendingsManifest: params.options?.pendingsManifest,
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "migration.batch_previewed",
    targetType: "legacy_migration_preview",
    targetId: analyzed.manifestChecksum.slice(0, 32),
    outcome: "succeeded",
    metadata: {
      batchKind: analyzed.batchKind,
      totalRows: analyzed.report.totalRowsAllDatasets,
      importableBaseRows: analyzed.report.importReadiness.importableBaseRows,
      blockedOrReviewRows: analyzed.report.importReadiness.blockedOrReviewRows,
      invalidRows: analyzed.report.importReadiness.invalidRows,
    },
  });

  return analyzed.report;
}

export async function stageMigration05A(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  sources: Partial<Record<LegacyDataset, DatasetSourcePair>>;
  options?: {
    holdRemoved?: boolean;
    allowIncompleteLegacyPhone?: boolean;
    allowSeparateProfessionalContact?: boolean;
    pendingsManifest?: LoadedPendingsManifest | null;
  };
  referenceDate?: Date;
}): Promise<{ batchId: string; report: AggregatedPreviewReport }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "migrations:manage",
  });

  const result = await executeStageForScope(getDb(), {
    scope: {
      organizationId: scope.organizationId,
      organizationSlug: scope.organizationSlug,
      locationId: scope.locationId,
      locationSlug: scope.locationSlug,
      locationTimezone: scope.locationTimezone,
      actorUserId: params.actor.userId,
    },
    sources: params.sources,
    referenceDate: params.referenceDate,
    holdRemoved: params.options?.holdRemoved,
    allowIncompleteLegacyPhone: params.options?.allowIncompleteLegacyPhone,
    allowSeparateProfessionalContact:
      params.options?.allowSeparateProfessionalContact,
    pendingsManifest: params.options?.pendingsManifest,
  });

  return { batchId: result.batchId, report: result.plan.report };
}

export async function resolveStagingConflict(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  stagingRecordId: string;
  decision: LegacyResolutionDecision;
  targetEntityId?: string | null;
  notes?: string | null;
}): Promise<{ id: string; decision: LegacyResolutionDecision }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "migrations:manage",
  });

  if (
    (params.decision === "link_to_existing" ||
      params.decision === "update_existing") &&
    !params.targetEntityId
  ) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "A decisão de vínculo ou atualização exige informar `targetEntityId` válido.",
    );
  }

  const db = getDb();
  const now = new Date();

  const [updated] = await db
    .update(legacyStagingRecords)
    .set({
      resolutionDecision: params.decision,
      resolutionTargetId: params.targetEntityId ?? null,
      resolutionNotes: params.notes?.trim().slice(0, 300) ?? null,
      resolvedByUserId: params.actor.userId,
      resolvedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(legacyStagingRecords.organizationId, scope.organizationId),
        eq(legacyStagingRecords.id, params.stagingRecordId),
      ),
    )
    .returning({ id: legacyStagingRecords.id });

  if (!updated) {
    throw new DomainError(
      "NOT_FOUND",
      "Registro de staging não encontrado nesta organização.",
    );
  }

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "migration.conflict_resolved",
    targetType: "legacy_staging_record",
    targetId: updated.id,
    outcome: "succeeded",
    metadata: {
      decision: params.decision,
      hasTargetEntityId: Boolean(params.targetEntityId),
    },
  });

  return { id: updated.id, decision: params.decision };
}

export async function applyMigration05A(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  sources: Partial<Record<LegacyDataset, DatasetSourcePair>>;
  options?: ApplyMigrationOptions;
  referenceDate?: Date;
}): Promise<ApplyMigrationResultDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "migrations:manage",
  });

  return executeApplyForScope(getDb(), {
    scope: {
      organizationId: scope.organizationId,
      organizationSlug: scope.organizationSlug,
      locationId: scope.locationId,
      locationSlug: scope.locationSlug,
      locationTimezone: scope.locationTimezone,
      actorUserId: params.actor.userId,
    },
    sources: params.sources,
    options: params.options,
    referenceDate: params.referenceDate,
  });
}

export async function applyStagedBatch05A(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  batchId: string;
  options?: ApplyMigrationOptions;
}): Promise<ApplyMigrationResultDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "migrations:manage",
  });

  return executeApplyStagedBatchForScope(getDb(), {
    scope: {
      organizationId: scope.organizationId,
      organizationSlug: scope.organizationSlug,
      locationId: scope.locationId,
      locationSlug: scope.locationSlug,
      locationTimezone: scope.locationTimezone,
      actorUserId: params.actor.userId,
    },
    batchId: params.batchId,
    options: params.options,
  });
}

export async function promoteProvisionalMapping(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  provisionalMappingId: string;
  verifiedOfficialLegacyId: string;
  sourceIdField: string;
}): Promise<{ newMappingId: string; officialLegacyId: string }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "migrations:manage",
  });

  return executePromoteProvisionalForScope(getDb(), {
    scope: {
      organizationId: scope.organizationId,
      organizationSlug: scope.organizationSlug,
      locationId: scope.locationId,
      locationSlug: scope.locationSlug,
      locationTimezone: scope.locationTimezone,
      actorUserId: params.actor.userId,
    },
    provisionalMappingId: params.provisionalMappingId,
    verifiedOfficialLegacyId: params.verifiedOfficialLegacyId,
    sourceIdField: params.sourceIdField,
  });
}

export async function rollbackMigrationBatch(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  batchId: string;
  reason: string;
}): Promise<RollbackMigrationResultDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "migrations:manage",
  });

  return executeRollbackForScope(getDb(), {
    scope: {
      organizationId: scope.organizationId,
      organizationSlug: scope.organizationSlug,
      locationId: scope.locationId,
      locationSlug: scope.locationSlug,
      locationTimezone: scope.locationTimezone,
      actorUserId: params.actor.userId,
    },
    batchId: params.batchId,
    reason: params.reason,
  });
}

export async function listMigrationBatches(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
}) {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "migrations:view",
  });

  return listBatchesForOrganization(getDb(), scope.organizationId);
}

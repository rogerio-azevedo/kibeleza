import crypto from "node:crypto";
import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "@/db/schema";
import {
  appointments,
  auditEvents,
  commandItems,
  commandPayments,
  commissionEntries,
  commissionRules,
  legacyEntityMappings,
  legacyMigrationBatches,
  legacyStagingRecords,
  locationOperatingHours,
  locations,
  organizations,
  paymentMethodRules,
  paymentMethods,
  professionalProfiles,
  professionalScheduleExceptions,
  professionalServices,
  professionalWeeklySchedules,
  services,
  type LegacyDataset,
  type LegacyEntityType,
} from "@/db/schema";
import type { PaymentMethodType } from "@/db/schema/payments";
import { normalizeSearchText } from "@/lib/br-format";
import { DomainError } from "@/lib/errors";
import type { MinuteInterval } from "@/lib/time-slots";
import {
  recordAuditEventInputSchema,
  sanitizeAuditMetadata,
  type AuditAction,
} from "@/modules/audit/schemas";
import { DEMO_ORGANIZATION_SLUGS } from "@/modules/migration-05a/constants";
import {
  BULK_INSERT_CHUNK_SIZE_05C,
  MIGRATION_05C_SOURCE_SYSTEM,
  type Analyzed05CPlan,
  type Apply05COptions,
  type Apply05CResult,
  type BaseServiceCommissionSource05C,
  type OfficialPaymentTypeKey05C,
  type Rollback05CResult,
} from "./types";

export type Migration05CDb = NodePgDatabase<typeof schema>;
type DbOrTx = Pick<
  Migration05CDb,
  "select" | "selectDistinct" | "insert" | "update" | "delete" | "execute"
>;

function chunkArray<T>(
  items: readonly T[],
  size = BULK_INSERT_CHUNK_SIZE_05C,
): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

async function acquireOrgLock05C(
  tx: DbOrTx,
  organizationId: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`migration_05c:${organizationId}`}))`,
  );
}

async function insertAudit05C(
  tx: DbOrTx,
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
  await tx.insert(auditEvents).values({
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

export async function resolveTenantScopeFor05C(params: {
  db: Migration05CDb;
  orgSlug: string;
  locationSlug: string;
  allowDemoOrg?: boolean;
}): Promise<{
  organizationId: string;
  organizationSlug: string;
  locationId: string;
  locationSlug: string;
  timezone: string;
}> {
  const orgSlug = params.orgSlug.trim().toLowerCase();
  const locationSlug = params.locationSlug.trim().toLowerCase();

  if (!params.allowDemoOrg && DEMO_ORGANIZATION_SLUGS.has(orgSlug)) {
    throw new DomainError(
      "CONFLICT",
      `A organização "${orgSlug}" é de demonstração e é recusada por padrão (use --allow-demo-org somente em ensaios isolados).`,
    );
  }

  const [org] = await params.db
    .select({ id: organizations.id, slug: organizations.slug })
    .from(organizations)
    .where(eq(organizations.slug, orgSlug))
    .limit(1);

  if (!org) {
    throw new DomainError(
      "NOT_FOUND",
      `Organização "${orgSlug}" não encontrada no banco alvo.`,
    );
  }

  const [loc] = await params.db
    .select({
      id: locations.id,
      slug: locations.slug,
      timezone: locations.timezone,
    })
    .from(locations)
    .where(
      and(
        eq(locations.organizationId, org.id),
        eq(locations.slug, locationSlug),
      ),
    )
    .limit(1);

  if (!loc) {
    throw new DomainError(
      "NOT_FOUND",
      `Unidade "${locationSlug}" não encontrada na organização "${orgSlug}".`,
    );
  }

  return {
    organizationId: org.id,
    organizationSlug: org.slug,
    locationId: loc.id,
    locationSlug: loc.slug,
    timezone: loc.timezone,
  };
}

type PaymentMethodRowInfo = {
  id: string;
  name: string;
  methodType: PaymentMethodType;
  status: "active" | "inactive";
};

function findExistingPaymentMethodMatch(
  key: OfficialPaymentTypeKey05C,
  rows: readonly PaymentMethodRowInfo[],
): PaymentMethodRowInfo | null {
  if (
    key === "cash" ||
    key === "pix" ||
    key === "debit_card" ||
    key === "credit_card"
  ) {
    return (
      rows.find((r) => r.methodType === key && r.status === "active") ??
      rows.find((r) => r.methodType === key) ??
      null
    );
  }
  return (
    rows.find(
      (r) =>
        r.methodType === "other" &&
        normalizeSearchText(r.name).includes("desconto") &&
        normalizeSearchText(r.name).includes("comiss"),
    ) ?? null
  );
}

export type ExistingTenantState05C = {
  customerByLegacyId: Map<string, string>;
  professionalByLegacyId: Map<string, string>;
  legacyIdByProfessionalId: Map<string, string>;
  serviceByLegacyId: Map<string, string>;
  legacyIdByServiceId: Map<string, string>;
  serviceDetailsById: Map<
    string,
    { name: string; priceCents: number | null; durationMinutes: number }
  >;
  commandItemByLegacyId: Map<string, string>;
  paymentMethodByLegacyId: Map<string, string>;
  allPaymentMethodsInLocation: PaymentMethodRowInfo[];
  existingLocationOperatingHoursCount: number;
  existingLocationOperatingHourKeys: Set<string>;
  existingWeeklyIntervalsByProfWeekday: Map<string, MinuteInterval[]>;
  existingWeeklyScheduleKeys: Set<string>;
  existingServiceLinksByPair: Set<string>;
  existingServiceLinkPairsByUuid: Set<string>;
  existingCommissionRuleKeys: Set<string>;
  existingAppointmentByLegacyId: Map<string, string>;
  existingExceptionByLegacyId: Map<string, string>;
  activeMappingKeys: Set<string>;
  baseServiceCommissionsFrom05A: BaseServiceCommissionSource05C[];
};

export async function loadExistingTenantStateFor05C(params: {
  db: DbOrTx;
  organizationId: string;
  locationId: string;
}): Promise<ExistingTenantState05C> {
  const { db, organizationId, locationId } = params;

  const mappingRows = await db
    .select({
      entityType: legacyEntityMappings.entityType,
      legacyId: legacyEntityMappings.legacyId,
      targetEntityId: legacyEntityMappings.targetEntityId,
      sourceDataset: legacyEntityMappings.sourceDataset,
      legacyMetadata: legacyEntityMappings.legacyMetadata,
    })
    .from(legacyEntityMappings)
    .where(
      and(
        eq(legacyEntityMappings.organizationId, organizationId),
        eq(legacyEntityMappings.sourceSystem, MIGRATION_05C_SOURCE_SYSTEM),
        ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
      ),
    );
  const serviceRows = await db
    .select({
      id: services.id,
      name: services.name,
      priceCents: services.priceCents,
      durationMinutes: services.durationMinutes,
    })
    .from(services)
    .where(eq(services.organizationId, organizationId));
  const pmRows = await db
    .select({
      id: paymentMethods.id,
      name: paymentMethods.name,
      methodType: paymentMethods.methodType,
      status: paymentMethods.status,
    })
    .from(paymentMethods)
    .where(
      and(
        eq(paymentMethods.organizationId, organizationId),
        eq(paymentMethods.locationId, locationId),
      ),
    );
  const locHourRows = await db
    .select({
      weekday: locationOperatingHours.weekday,
      startMinute: locationOperatingHours.startMinute,
      endMinute: locationOperatingHours.endMinute,
    })
    .from(locationOperatingHours)
    .where(
      and(
        eq(locationOperatingHours.organizationId, organizationId),
        eq(locationOperatingHours.locationId, locationId),
      ),
    );
  const weeklyRows = await db
    .select({
      professionalProfileId: professionalWeeklySchedules.professionalProfileId,
      weekday: professionalWeeklySchedules.weekday,
      startMinute: professionalWeeklySchedules.startMinute,
      endMinute: professionalWeeklySchedules.endMinute,
    })
    .from(professionalWeeklySchedules)
    .where(
      and(
        eq(professionalWeeklySchedules.organizationId, organizationId),
        eq(professionalWeeklySchedules.locationId, locationId),
      ),
    );
  const profSvcRows = await db
    .select({
      professionalProfileId: professionalServices.professionalProfileId,
      serviceId: professionalServices.serviceId,
      status: professionalServices.status,
    })
    .from(professionalServices)
    .where(
      and(
        eq(professionalServices.organizationId, organizationId),
        eq(professionalServices.locationId, locationId),
      ),
    );
  const apptRows = await db
    .select({
      id: appointments.id,
      legacyAppointmentId: appointments.legacyAppointmentId,
    })
    .from(appointments)
    .where(
      and(
        eq(appointments.organizationId, organizationId),
        isNotNull(appointments.legacyAppointmentId),
      ),
    );
  const excRows = await db
    .select({
      id: professionalScheduleExceptions.id,
      legacyExceptionId: professionalScheduleExceptions.legacyExceptionId,
    })
    .from(professionalScheduleExceptions)
    .where(
      and(
        eq(professionalScheduleExceptions.organizationId, organizationId),
        isNotNull(professionalScheduleExceptions.legacyExceptionId),
      ),
    );

  const customerByLegacyId = new Map<string, string>();
  const professionalByLegacyId = new Map<string, string>();
  const legacyIdByProfessionalId = new Map<string, string>();
  const serviceByLegacyId = new Map<string, string>();
  const legacyIdByServiceId = new Map<string, string>();
  const commandItemByLegacyId = new Map<string, string>();
  const paymentMethodByLegacyId = new Map<string, string>();
  const existingCommissionRuleKeys = new Set<string>();
  const activeMappingKeys = new Set<string>();
  const baseServiceCommissionsFrom05A: BaseServiceCommissionSource05C[] = [];
  const seenBaseCommSvcIds = new Set<string>();

  for (const row of mappingRows) {
    activeMappingKeys.add(`${row.entityType}:${row.legacyId}`);
    if (!row.targetEntityId) continue;
    switch (row.entityType) {
      case "customer_profile":
        customerByLegacyId.set(row.legacyId, row.targetEntityId);
        break;
      case "professional_profile":
        professionalByLegacyId.set(row.legacyId, row.targetEntityId);
        legacyIdByProfessionalId.set(row.targetEntityId, row.legacyId);
        break;
      case "service": {
        serviceByLegacyId.set(row.legacyId, row.targetEntityId);
        legacyIdByServiceId.set(row.targetEntityId, row.legacyId);
        // Extrai comissões base preservadas pela 05A em legacy_metadata (somente dataset `services`)
        if (
          row.sourceDataset === "services" &&
          !seenBaseCommSvcIds.has(row.legacyId) &&
          row.legacyMetadata &&
          typeof row.legacyMetadata === "object"
        ) {
          const meta = row.legacyMetadata as Record<string, unknown>;
          const hasField =
            "legacyCommissionBps" in meta || "commissionWasEmpty" in meta;
          if (hasField) {
            seenBaseCommSvcIds.add(row.legacyId);
            const rawBps = meta.legacyCommissionBps;
            const commissionBps =
              typeof rawBps === "number" &&
              Number.isInteger(rawBps) &&
              rawBps >= 0 &&
              rawBps <= 10000
                ? rawBps
                : null;
            const commissionWasEmpty =
              meta.commissionWasEmpty === true || commissionBps === null;
            baseServiceCommissionsFrom05A.push({
              legacyServiceId: row.legacyId,
              commissionBps,
              commissionWasEmpty,
            });
          }
        }
        break;
      }
      case "command_item":
        commandItemByLegacyId.set(row.legacyId, row.targetEntityId);
        break;
      case "payment_method":
        paymentMethodByLegacyId.set(row.legacyId, row.targetEntityId);
        break;
      case "commission_rule":
        existingCommissionRuleKeys.add(row.legacyId);
        break;
      default:
        break;
    }
  }

  const serviceDetailsById = new Map(
    serviceRows.map((s) => [
      s.id,
      {
        name: s.name,
        priceCents: s.priceCents,
        durationMinutes: s.durationMinutes,
      },
    ]),
  );

  const existingLocationOperatingHourKeys = new Set(
    locHourRows.map((h) => `d${h.weekday}:${h.startMinute}-${h.endMinute}`),
  );

  const existingWeeklyIntervalsByProfWeekday = new Map<string, MinuteInterval[]>();
  const existingWeeklyScheduleKeys = new Set<string>();
  for (const w of weeklyRows) {
    existingWeeklyScheduleKeys.add(
      `${w.professionalProfileId}:d${w.weekday}:${w.startMinute}-${w.endMinute}`,
    );
    const legProf = legacyIdByProfessionalId.get(w.professionalProfileId);
    if (legProf) {
      const k = `${legProf}:${w.weekday}`;
      const list = existingWeeklyIntervalsByProfWeekday.get(k) ?? [];
      list.push({ startMinute: w.startMinute, endMinute: w.endMinute });
      existingWeeklyIntervalsByProfWeekday.set(k, list);
    }
  }

  const existingServiceLinksByPair = new Set<string>();
  const existingServiceLinkPairsByUuid = new Set<string>();
  for (const ps of profSvcRows) {
    existingServiceLinkPairsByUuid.add(`${ps.professionalProfileId}:${ps.serviceId}`);
    if (ps.status === "active") {
      const legProf = legacyIdByProfessionalId.get(ps.professionalProfileId);
      const legSvc = legacyIdByServiceId.get(ps.serviceId);
      if (legProf && legSvc) {
        existingServiceLinksByPair.add(`${legProf}:${legSvc}`);
      }
    }
  }

  const existingAppointmentByLegacyId = new Map<string, string>();
  for (const a of apptRows) {
    if (a.legacyAppointmentId) {
      existingAppointmentByLegacyId.set(a.legacyAppointmentId, a.id);
    }
  }

  const existingExceptionByLegacyId = new Map<string, string>();
  for (const e of excRows) {
    if (e.legacyExceptionId) {
      existingExceptionByLegacyId.set(e.legacyExceptionId, e.id);
    }
  }

  return {
    customerByLegacyId,
    professionalByLegacyId,
    legacyIdByProfessionalId,
    serviceByLegacyId,
    legacyIdByServiceId,
    serviceDetailsById,
    commandItemByLegacyId,
    paymentMethodByLegacyId,
    allPaymentMethodsInLocation: pmRows,
    existingLocationOperatingHoursCount: locHourRows.length,
    existingLocationOperatingHourKeys,
    existingWeeklyIntervalsByProfWeekday,
    existingWeeklyScheduleKeys,
    existingServiceLinksByPair,
    existingServiceLinkPairsByUuid,
    existingCommissionRuleKeys,
    existingAppointmentByLegacyId,
    existingExceptionByLegacyId,
    activeMappingKeys,
    baseServiceCommissionsFrom05A,
  };
}

/**
 * Aplica o lote operacional 05C de forma transacional, idempotente e fail-closed:
 * - Zero criação de comandas, itens, pagamentos de comanda, lançamentos de caixa/razão,
 *   recebíveis, movimentações de estoque, documentos/jobs fiscais, usuários/convites ou notificações.
 * - Comissões base e overrides entram APENAS como proposta inativa (`status = 'inactive'`);
 *   regras 100% e em branco ficam retidas exclusivamente em `legacy_staging_records`.
 * - Jornadas e habilitações NUNCA ativam `acceptsBookings` ou `services.bookable`.
 */
export async function executeApply05C(params: {
  db: Migration05CDb;
  organizationId: string;
  locationId: string;
  plan: Analyzed05CPlan;
  options?: Apply05COptions;
}): Promise<Apply05CResult> {
  const { db, organizationId, locationId, plan } = params;
  if (plan.summary.blockingErrors.length > 0) {
    throw new DomainError("VALIDATION_ERROR", "Aplicação 05C bloqueada por erros de prévia.");
  }
  const opts = params.options ?? {};
  const actorUserId = opts.actorUserId ?? null;
  const deriveLocHours = Boolean(opts.deriveLocationOperatingHoursIfEmpty);
  const reconcileCmdItems = opts.reconcileExistingCommandItemLinks ?? true;
  const enableBookingsAllowlist = new Set(
    (opts.enableBookingsForLegacyProfessionalIds ?? [])
      .map((s) => s.trim())
      .filter(Boolean),
  );

  return db.transaction(async (tx) => {
    await acquireOrgLock05C(tx, organizationId);

    // 1) Deduplicação idempotente por checksum do manifesto
    const [existingBatch] = await tx
      .select({
        id: legacyMigrationBatches.id,
        status: legacyMigrationBatches.status,
      })
      .from(legacyMigrationBatches)
      .where(
        and(
          eq(legacyMigrationBatches.organizationId, organizationId),
          eq(legacyMigrationBatches.sourceSystem, MIGRATION_05C_SOURCE_SYSTEM),
          eq(legacyMigrationBatches.batchKind, plan.batchKind),
          eq(legacyMigrationBatches.manifestChecksum, plan.manifestChecksum),
          inArray(legacyMigrationBatches.status, ["applying", "applied"]),
        ),
      )
      .limit(1);

    if (existingBatch) {
      if (existingBatch.status === "applying") {
        throw new DomainError(
          "CONFLICT",
          "Já existe uma aplicação 05C em andamento para o mesmo manifesto.",
        );
      }
      return {
        batchId: existingBatch.id,
        batchKind: plan.batchKind,
        status: "applied",
        deduplicated: true,
        manifestChecksum: plan.manifestChecksum,
        created: {
          paymentMethods: 0,
          locationOperatingHours: 0,
          professionalWeeklySchedules: 0,
          professionalServices: 0,
          commissionRuleProposalsInactive: 0,
          scheduleExceptions: 0,
          appointments: 0,
          stagingRecords: 0,
          mappings: 0,
        },
        reusedExisting: {
          paymentMethods: 0,
          locationOperatingHours: 0,
          professionalWeeklySchedules: 0,
          professionalServices: 0,
          commissionRuleProposals: 0,
          scheduleExceptions: 0,
          appointments: 0,
        },
        reconciledExistingCommandItems: 0,
        enabledBookingsCount: 0,
        summary: plan.summary,
      };
    }

    // 2) Carrega estado real do tenant DENTRO do lock e valida 100% dos pré-requisitos (fail-closed)
    const state = await loadExistingTenantStateFor05C({
      db: tx,
      organizationId,
      locationId,
    });

    const missingProfs = new Set<string>();
    const missingSvcs = new Set<string>();
    const missingCusts = new Set<string>();

    for (const g of plan.scheduleGroups) {
      if (!state.professionalByLegacyId.has(g.legacyProfessionalId)) {
        missingProfs.add(g.legacyProfessionalId);
      }
    }
    for (const l of plan.professionalServiceLinks) {
      if (!state.professionalByLegacyId.has(l.legacyProfessionalId)) {
        missingProfs.add(l.legacyProfessionalId);
      }
      if (!state.serviceByLegacyId.has(l.legacyServiceId)) {
        missingSvcs.add(l.legacyServiceId);
      }
    }
    for (const prop of plan.commissionProposals) {
      if (!state.serviceByLegacyId.has(prop.legacyServiceId)) {
        missingSvcs.add(prop.legacyServiceId);
      }
      if (
        prop.legacyProfessionalId &&
        !state.professionalByLegacyId.has(prop.legacyProfessionalId)
      ) {
        missingProfs.add(prop.legacyProfessionalId);
      }
    }
    for (const b of plan.blocks) {
      if (!state.professionalByLegacyId.has(b.legacyProfessionalId)) {
        missingProfs.add(b.legacyProfessionalId);
      }
    }
    for (const a of plan.appointments) {
      if (!state.customerByLegacyId.has(a.legacyCustomerId)) {
        missingCusts.add(a.legacyCustomerId);
      }
      if (!state.professionalByLegacyId.has(a.legacyProfessionalId)) {
        missingProfs.add(a.legacyProfessionalId);
      }
      if (!state.serviceByLegacyId.has(a.legacyServiceId)) {
        missingSvcs.add(a.legacyServiceId);
      }
    }

    if (missingCusts.size > 0 || missingProfs.size > 0 || missingSvcs.size > 0) {
      throw new DomainError(
        "CONFLICT",
        `Aplicação 05C bloqueada (fail-closed): pré-requisitos 05A/05B ausentes no banco alvo (clientes=${missingCusts.size}, profissionais=${missingProfs.size}, serviços=${missingSvcs.size}).`,
      );
    }

    const now = new Date();
    const [batch] = await tx
      .insert(legacyMigrationBatches)
      .values({
        organizationId,
        locationId,
        sourceSystem: MIGRATION_05C_SOURCE_SYSTEM,
        batchKind: plan.batchKind,
        mode: "apply",
        status: "applying",
        parserVersion: plan.parserVersion,
        manifestChecksum: plan.manifestChecksum,
        sourceFilesMetadata: plan.sourceFiles,
        summary: plan.summary as Record<string, unknown>,
        optionsSnapshot: {
          deriveLocationOperatingHoursIfEmpty: deriveLocHours,
          reconcileExistingCommandItemLinks: reconcileCmdItems,
          enableBookingsAllowlistCount: enableBookingsAllowlist.size,
          proposalEffectiveFrom: plan.proposalEffectiveFrom,
        },
        createdByUserId: actorUserId,
      })
      .returning({ id: legacyMigrationBatches.id });

    const batchId = batch!.id;

    const mappingsToInsert: Array<typeof legacyEntityMappings.$inferInsert> = [];
    const stagingToInsert: Array<typeof legacyStagingRecords.$inferInsert> = [];
    const stagingRowByDataset = new Map<LegacyDataset, number>();

    const nextStagingRow = (dataset: LegacyDataset): number => {
      const next = (stagingRowByDataset.get(dataset) ?? 0) + 1;
      stagingRowByDataset.set(dataset, next);
      return next;
    };

    const pushMappingIfAbsent = (
      entry: typeof legacyEntityMappings.$inferInsert,
    ) => {
      const key = `${entry.entityType}:${entry.legacyId}`;
      if (state.activeMappingKeys.has(key)) return;
      state.activeMappingKeys.add(key);
      mappingsToInsert.push(entry);
    };

    const reusedExisting = {
      paymentMethods: 0,
      locationOperatingHours: 0,
      professionalWeeklySchedules: 0,
      professionalServices: 0,
      commissionRuleProposals: 0,
      scheduleExceptions: 0,
      appointments: 0,
    };

    // ------------------------------------------------------------------------
    // ETAPA 1: 5 Tipos de pagamento oficiais (sem inventar taxas/prazos/bandeiras)
    // ------------------------------------------------------------------------
    const paymentMethodsToInsert: Array<typeof paymentMethods.$inferInsert> = [];
    for (const pt of plan.paymentTypes) {
      const alreadyMappedId = state.paymentMethodByLegacyId.get(
        pt.canonicalLegacyId,
      );
      if (alreadyMappedId) {
        reusedExisting.paymentMethods += 1;
        continue;
      }

      const fallback = findExistingPaymentMethodMatch(
        pt.canonicalKey,
        state.allPaymentMethodsInLocation,
      );
      if (fallback) {
        reusedExisting.paymentMethods += 1;
        state.paymentMethodByLegacyId.set(pt.canonicalLegacyId, fallback.id);
        pushMappingIfAbsent({
          organizationId,
          sourceSystem: MIGRATION_05C_SOURCE_SYSTEM,
          entityType: "payment_method",
          legacyId: pt.canonicalLegacyId,
          idKind: "official_id",
          sourceDataset: "payment_types_05c",
          sourceIdField: pt.sourceOfficialId ? "sourceOfficialId" : "canonicalKey",
          targetEntityId: fallback.id,
          targetTable: "payment_methods",
          createdByBatchId: batchId,
          createdTargetInBatch: false,
          lastSeenBatchId: batchId,
          rowFingerprint: pt.rowFingerprint,
          resolutionStatus: "linked_alias",
          legacyMetadata: {
            ...pt.legacyMetadata,
            reusedExistingOperationalMethod: true,
          },
        });
        continue;
      }

      const pmId = crypto.randomUUID();
      paymentMethodsToInsert.push({
        id: pmId,
        organizationId,
        locationId,
        name: pt.name,
        methodType: pt.methodType,
        destinationLabel: pt.destinationLabel,
        requiresOpenCashSession: pt.requiresOpenCashSession,
        acceptsCardBrand: pt.acceptsCardBrand,
        allowedBrands: pt.allowedBrands,
        maxInstallments: pt.maxInstallments,
        defaultSettlementDays: pt.defaultSettlementDays,
        defaultFeeBps: pt.defaultFeeBps,
        status: pt.status,
        sortOrder: pt.sortOrder,
        createdByUserId: actorUserId,
        updatedByUserId: actorUserId,
        createdAt: now,
        updatedAt: now,
        inactivatedAt: pt.status === "inactive" ? now : null,
      });

      state.paymentMethodByLegacyId.set(pt.canonicalLegacyId, pmId);
      pushMappingIfAbsent({
        organizationId,
        sourceSystem: MIGRATION_05C_SOURCE_SYSTEM,
        entityType: "payment_method",
        legacyId: pt.canonicalLegacyId,
        idKind: "official_id",
        sourceDataset: "payment_types_05c",
        sourceIdField: pt.sourceOfficialId ? "sourceOfficialId" : "canonicalKey",
        targetEntityId: pmId,
        targetTable: "payment_methods",
        createdByBatchId: batchId,
        createdTargetInBatch: true,
        lastSeenBatchId: batchId,
        rowFingerprint: pt.rowFingerprint,
        resolutionStatus: "active",
        legacyMetadata: pt.legacyMetadata,
      });
    }

    for (const chunk of chunkArray(paymentMethodsToInsert)) {
      await tx.insert(paymentMethods).values(chunk);
    }

    if (opts._testInjectFailureAfterStep === "payment_methods") {
      throw new Error("INJECTED_TEST_FAILURE_AFTER_PAYMENT_METHODS");
    }

    // ------------------------------------------------------------------------
    // ETAPA 2: Horário comercial da unidade (opcional e SOMENTE se vazio!)
    // ------------------------------------------------------------------------
    const locHoursToInsert: Array<typeof locationOperatingHours.$inferInsert> = [];
    if (
      deriveLocHours &&
      state.existingLocationOperatingHoursCount === 0 &&
      plan.derivedLocationOperatingHours.length > 0
    ) {
      for (const h of plan.derivedLocationOperatingHours) {
        const naturalKey = `d${h.weekday}:${h.startMinute}-${h.endMinute}`;
        if (state.existingLocationOperatingHourKeys.has(naturalKey)) {
          reusedExisting.locationOperatingHours += 1;
          continue;
        }
        const id = crypto.randomUUID();
        locHoursToInsert.push({
          id,
          organizationId,
          locationId,
          weekday: h.weekday,
          startMinute: h.startMinute,
          endMinute: h.endMinute,
          createdAt: now,
          updatedAt: now,
        });
        state.existingLocationOperatingHourKeys.add(naturalKey);
        pushMappingIfAbsent({
          organizationId,
          sourceSystem: MIGRATION_05C_SOURCE_SYSTEM,
          entityType: "location_operating_hour",
          legacyId: h.legacyKey,
          idKind: "official_id",
          sourceDataset: "location_operating_hours_05c",
          sourceIdField: "derivedFromSchedules",
          targetEntityId: id,
          targetTable: "location_operating_hours",
          createdByBatchId: batchId,
          createdTargetInBatch: true,
          lastSeenBatchId: batchId,
          rowFingerprint: h.rowFingerprint,
          resolutionStatus: "active",
          legacyMetadata: {
            derivedFromProfessionalSchedules: true,
            weekday: h.weekday,
            startMinute: h.startMinute,
            endMinute: h.endMinute,
          },
        });
      }
    } else if (
      deriveLocHours &&
      state.existingLocationOperatingHoursCount > 0 &&
      plan.derivedLocationOperatingHours.length > 0
    ) {
      reusedExisting.locationOperatingHours =
        state.existingLocationOperatingHoursCount;
    }

    for (const chunk of chunkArray(locHoursToInsert)) {
      await tx.insert(locationOperatingHours).values(chunk);
    }

    // ------------------------------------------------------------------------
    // ETAPA 3: Jornadas semanais dos profissionais (96 jornadas em 17; 5 vazios)
    // NUNCA ativa `acceptsBookings` nem concede acessos/papéis!
    // ------------------------------------------------------------------------
    const weeklySchedulesToInsert: Array<
      typeof professionalWeeklySchedules.$inferInsert
    > = [];
    for (const seg of plan.scheduleIntervals) {
      const profId = state.professionalByLegacyId.get(seg.legacyProfessionalId)!;
      const naturalKey = `${profId}:d${seg.weekday}:${seg.startMinute}-${seg.endMinute}`;
      if (state.existingWeeklyScheduleKeys.has(naturalKey)) {
        reusedExisting.professionalWeeklySchedules += 1;
        continue;
      }
      const id = crypto.randomUUID();
      weeklySchedulesToInsert.push({
        id,
        organizationId,
        locationId,
        professionalProfileId: profId,
        weekday: seg.weekday,
        startMinute: seg.startMinute,
        endMinute: seg.endMinute,
        effectiveFrom: null,
        effectiveUntil: null,
        createdAt: now,
        updatedAt: now,
      });
      state.existingWeeklyScheduleKeys.add(naturalKey);
      pushMappingIfAbsent({
        organizationId,
        sourceSystem: MIGRATION_05C_SOURCE_SYSTEM,
        entityType: "professional_weekly_schedule",
        legacyId: seg.legacyScheduleKey,
        idKind: "official_id",
        sourceDataset: "professional_schedules_05c",
        sourceIdField: "legacyScheduleKey",
        targetEntityId: id,
        targetTable: "professional_weekly_schedules",
        createdByBatchId: batchId,
        createdTargetInBatch: true,
        lastSeenBatchId: batchId,
        rowFingerprint: seg.rowFingerprint,
        resolutionStatus: "active",
        legacyMetadata: seg.legacyMetadata,
      });
    }

    for (const chunk of chunkArray(weeklySchedulesToInsert)) {
      await tx.insert(professionalWeeklySchedules).values(chunk);
    }

    if (opts._testInjectFailureAfterStep === "schedules") {
      throw new Error("INJECTED_TEST_FAILURE_AFTER_SCHEDULES");
    }

    // ------------------------------------------------------------------------
    // ETAPA 4: Habilitações profissional × serviço (597 vínculos)
    // NUNCA ativa `acceptsBookings` nem `services.bookable`!
    // ------------------------------------------------------------------------
    const profServicesToInsert: Array<typeof professionalServices.$inferInsert> =
      [];
    for (const link of plan.professionalServiceLinks) {
      const profId = state.professionalByLegacyId.get(link.legacyProfessionalId)!;
      const serviceId = state.serviceByLegacyId.get(link.legacyServiceId)!;
      const uuidPair = `${profId}:${serviceId}`;

      if (state.existingServiceLinkPairsByUuid.has(uuidPair)) {
        reusedExisting.professionalServices += 1;
        continue;
      }

      const id = crypto.randomUUID();
      profServicesToInsert.push({
        id,
        organizationId,
        locationId,
        professionalProfileId: profId,
        serviceId,
        customDurationMinutes: link.customDurationMinutes,
        customPriceCents: link.customPriceCents,
        status: link.status,
        createdAt: now,
        updatedAt: now,
      });
      state.existingServiceLinkPairsByUuid.add(uuidPair);
      pushMappingIfAbsent({
        organizationId,
        sourceSystem: MIGRATION_05C_SOURCE_SYSTEM,
        entityType: "professional_service",
        legacyId: link.legacyLinkKey,
        idKind: "official_id",
        sourceDataset: "professional_services_05c",
        sourceIdField: "legacyLinkKey",
        targetEntityId: id,
        targetTable: "professional_services",
        createdByBatchId: batchId,
        createdTargetInBatch: true,
        lastSeenBatchId: batchId,
        rowFingerprint: link.rowFingerprint,
        resolutionStatus: "active",
        legacyMetadata: link.legacyMetadata,
      });
    }

    for (const chunk of chunkArray(profServicesToInsert)) {
      await tx.insert(professionalServices).values(chunk);
    }

    if (opts._testInjectFailureAfterStep === "professional_services") {
      throw new Error("INJECTED_TEST_FAILURE_AFTER_PROFESSIONAL_SERVICES");
    }

    // ------------------------------------------------------------------------
    // ETAPA 5: Propostas de comissão (SEMPRE inativas; 100% e em branco em staging!)
    // ZERO escritas em `commission_entries` ou `organization_commission_settings`!
    // ------------------------------------------------------------------------
    const commissionRulesToInsert: Array<typeof commissionRules.$inferInsert> = [];
    for (const prop of plan.commissionProposals) {
      const serviceId = state.serviceByLegacyId.get(prop.legacyServiceId)!;
      const profId = prop.legacyProfessionalId
        ? state.professionalByLegacyId.get(prop.legacyProfessionalId)!
        : null;

      if (prop.disposition !== "proposal_inactive_rule") {
        // 100% e em branco JAMAIS entram como regra ativa (nem na tabela commission_rules):
        // ficam auditáveis em legacy_staging_records até decisão humana explícita.
        stagingToInsert.push({
          organizationId,
          batchId,
          dataset: "commission_proposals_05c",
          entityType: "commission_rule",
          rowNumber: nextStagingRow("commission_proposals_05c"),
          legacyId: prop.legacyRuleKey,
          sourceIdField: "legacyRuleKey",
          rowFingerprint: prop.rowFingerprint,
          classification:
            prop.disposition === "staged_100_percent_review"
              ? "conflict_requires_review"
              : "staged_preview_only",
          actionTaken: "staged_only",
          reasonCodes: prop.reasonCodes,
          normalizedPayload: {
            scopeType: prop.scopeType,
            legacyServiceId: prop.legacyServiceId,
            legacyProfessionalId: prop.legacyProfessionalId,
            rateBps: prop.rateBps,
            disposition: prop.disposition,
            effectiveFrom: prop.effectiveFrom,
          },
          targetEntityId: serviceId,
        });
        continue;
      }

      if (state.existingCommissionRuleKeys.has(prop.legacyRuleKey)) {
        reusedExisting.commissionRuleProposals += 1;
        continue;
      }

      const ruleId = crypto.randomUUID();
      const isExplicitZero = prop.rateBps === 0;
      commissionRulesToInsert.push({
        id: ruleId,
        organizationId,
        scopeType: prop.scopeType,
        locationId: prop.scopeType === "professional_service" ? locationId : null,
        serviceId,
        professionalProfileId: profId,
        ruleKind: isExplicitZero ? "none" : "percentage",
        rateBps: isExplicitZero ? null : prop.rateBps!,
        fixedCents: null,
        calculationBaseOverride: null,
        effectiveFrom: prop.effectiveFrom,
        effectiveUntil: null,
        status: "inactive",
        notes: prop.notes,
        version: 1,
        createdByUserId: actorUserId,
        updatedByUserId: actorUserId,
        createdAt: now,
        updatedAt: now,
        inactivatedAt: now,
      });

      state.existingCommissionRuleKeys.add(prop.legacyRuleKey);
      pushMappingIfAbsent({
        organizationId,
        sourceSystem: MIGRATION_05C_SOURCE_SYSTEM,
        entityType: "commission_rule",
        legacyId: prop.legacyRuleKey,
        idKind: "official_id",
        sourceDataset: "commission_proposals_05c",
        sourceIdField: "legacyRuleKey",
        targetEntityId: ruleId,
        targetTable: "commission_rules",
        createdByBatchId: batchId,
        createdTargetInBatch: true,
        lastSeenBatchId: batchId,
        rowFingerprint: prop.rowFingerprint,
        resolutionStatus: "active",
        legacyMetadata: prop.legacyMetadata,
      });
    }

    for (const chunk of chunkArray(commissionRulesToInsert)) {
      await tx.insert(commissionRules).values(chunk);
    }

    if (opts._testInjectFailureAfterStep === "commission_proposals") {
      throw new Error("INJECTED_TEST_FAILURE_AFTER_COMMISSION_PROPOSALS");
    }

    // ------------------------------------------------------------------------
    // ETAPA 6: Bloqueios reais da agenda (6 bloqueios -> professional_schedule_exceptions)
    // ------------------------------------------------------------------------
    const exceptionsToInsert: Array<
      typeof professionalScheduleExceptions.$inferInsert
    > = [];
    for (const blk of plan.blocks) {
      const existingId = state.existingExceptionByLegacyId.get(
        blk.legacyExceptionId,
      );
      if (existingId) {
        reusedExisting.scheduleExceptions += 1;
        pushMappingIfAbsent({
          organizationId,
          sourceSystem: MIGRATION_05C_SOURCE_SYSTEM,
          entityType: "schedule_exception",
          legacyId: blk.legacyExceptionId,
          idKind: "official_id",
          sourceDataset: "agenda_blocks_05c",
          sourceIdField: "legacyExceptionId",
          targetEntityId: existingId,
          targetTable: "professional_schedule_exceptions",
          createdByBatchId: batchId,
          createdTargetInBatch: false,
          lastSeenBatchId: batchId,
          rowFingerprint: blk.rowFingerprint,
          resolutionStatus: "linked_alias",
          legacyMetadata: blk.legacyMetadata,
        });
        continue;
      }

      const profId = state.professionalByLegacyId.get(blk.legacyProfessionalId)!;
      const excId = crypto.randomUUID();
      exceptionsToInsert.push({
        id: excId,
        organizationId,
        locationId,
        professionalProfileId: profId,
        exceptionDate: blk.exceptionDate,
        kind: blk.kind,
        startMinute: blk.startMinute,
        endMinute: blk.endMinute,
        reason: blk.reason,
        isLegacyImport: true,
        legacyExceptionId: blk.legacyExceptionId,
        createdByUserId: actorUserId,
        createdAt: now,
        updatedAt: now,
      });

      state.existingExceptionByLegacyId.set(blk.legacyExceptionId, excId);
      pushMappingIfAbsent({
        organizationId,
        sourceSystem: MIGRATION_05C_SOURCE_SYSTEM,
        entityType: "schedule_exception",
        legacyId: blk.legacyExceptionId,
        idKind: "official_id",
        sourceDataset: "agenda_blocks_05c",
        sourceIdField: "legacyExceptionId",
        targetEntityId: excId,
        targetTable: "professional_schedule_exceptions",
        createdByBatchId: batchId,
        createdTargetInBatch: true,
        lastSeenBatchId: batchId,
        rowFingerprint: blk.rowFingerprint,
        resolutionStatus: "active",
        legacyMetadata: blk.legacyMetadata,
      });
    }

    for (const chunk of chunkArray(exceptionsToInsert)) {
      await tx.insert(professionalScheduleExceptions).values(chunk);
    }

    if (opts._testInjectFailureAfterStep === "blocks") {
      throw new Error("INJECTED_TEST_FAILURE_AFTER_BLOCKS");
    }

    // ------------------------------------------------------------------------
    // ETAPA 7: Agendamentos reais (31 agendamentos -> appointments)
    // Preserva hora de parede America/Cuiaba, exceções/overlaps auditáveis,
    // observações/status/confirmado e relação comanda/item/pacote SEM faturar!
    // ------------------------------------------------------------------------
    const appointmentsToInsert: Array<typeof appointments.$inferInsert> = [];
    const candidateCmdItemLinks: Array<{
      appointmentId: string;
      legacyAppointmentId: string;
      legacyCommandItemId: string;
      commandItemId: string;
      serviceId: string;
      professionalProfileId: string;
    }> = [];

    for (const appt of plan.appointments) {
      const existingApptId = state.existingAppointmentByLegacyId.get(
        appt.legacyAppointmentId,
      );
      if (existingApptId) {
        reusedExisting.appointments += 1;
        pushMappingIfAbsent({
          organizationId,
          sourceSystem: MIGRATION_05C_SOURCE_SYSTEM,
          entityType: "appointment",
          legacyId: appt.legacyAppointmentId,
          idKind: "official_id",
          sourceDataset: "agenda_appointments_05c",
          sourceIdField: "legacyAppointmentId",
          targetEntityId: existingApptId,
          targetTable: "appointments",
          createdByBatchId: batchId,
          createdTargetInBatch: false,
          lastSeenBatchId: batchId,
          rowFingerprint: appt.rowFingerprint,
          resolutionStatus: "linked_alias",
          legacyMetadata: appt.legacyMetadata,
        });
        continue;
      }

      const customerProfileId = state.customerByLegacyId.get(
        appt.legacyCustomerId,
      )!;
      const professionalProfileId = state.professionalByLegacyId.get(
        appt.legacyProfessionalId,
      )!;
      const serviceId = state.serviceByLegacyId.get(appt.legacyServiceId)!;
      const svcDetail = state.serviceDetailsById.get(serviceId);

      const apptId = crypto.randomUUID();
      const serviceNameSnapshot =
        svcDetail?.name ??
        appt.serviceNameFromSource ??
        `Serviço legado ${appt.legacyServiceId}`;
      const priceCentsSnapshot =
        appt.priceCentsFromSource ?? svcDetail?.priceCents ?? null;

      appointmentsToInsert.push({
        id: apptId,
        organizationId,
        locationId,
        customerProfileId,
        professionalProfileId,
        serviceId,
        startsAt: new Date(appt.startsAtUtc),
        endsAt: new Date(appt.endsAtUtc),
        timezone: appt.timezone,
        serviceNameSnapshot,
        durationMinutesSnapshot: appt.durationMinutes,
        priceCentsSnapshot,
        status: appt.status,
        bookingSource: appt.bookingSource,
        isSqueezeIn: appt.isSqueezeIn,
        isLegacyImport: true,
        legacyAppointmentId: appt.legacyAppointmentId,
        legacyCommandCode: appt.legacyCommandCode,
        legacyCommandItemId: appt.legacyCommandItemId,
        legacyPackageRef: appt.legacyPackageRef,
        legacyExceptionFlags: appt.exceptionFlags,
        notes: appt.notes,
        cancellationReason:
          appt.status === "cancelled"
            ? "Cancelado no AppBeleza (importação 05C)"
            : null,
        cancelledAt: appt.status === "cancelled" ? now : null,
        idempotencyKey: `05c:appt:${appt.legacyAppointmentId}`,
        version: 1,
        createdByUserId: actorUserId,
        updatedByUserId: actorUserId,
        createdAt: now,
        updatedAt: now,
      });

      state.existingAppointmentByLegacyId.set(appt.legacyAppointmentId, apptId);

      if (reconcileCmdItems && appt.legacyCommandItemId) {
        const mappedCmdItemId = state.commandItemByLegacyId.get(
          appt.legacyCommandItemId,
        );
        if (mappedCmdItemId) {
          candidateCmdItemLinks.push({
            appointmentId: apptId,
            legacyAppointmentId: appt.legacyAppointmentId,
            legacyCommandItemId: appt.legacyCommandItemId,
            commandItemId: mappedCmdItemId,
            serviceId,
            professionalProfileId,
          });
        }
      }

      // Trilha auditável sem PII para exceções, sobreposições e referências de comanda/pacote
      if (
        appt.exceptionFlags.length > 0 ||
        appt.legacyCommandCode !== null ||
        appt.hasLegacyPackage
      ) {
        stagingToInsert.push({
          organizationId,
          batchId,
          dataset: "agenda_appointments_05c",
          entityType: "appointment",
          rowNumber: nextStagingRow("agenda_appointments_05c"),
          legacyId: appt.legacyAppointmentId,
          sourceIdField: "legacyAppointmentId",
          rowFingerprint: appt.rowFingerprint,
          classification:
            appt.exceptionFlags.includes("outside_weekly_schedule") ||
            appt.exceptionFlags.includes("overlapping_appointment") ||
            appt.exceptionFlags.includes("overlaps_block")
              ? "conflict_requires_review"
              : "valid_new",
          actionTaken: "created",
          reasonCodes: appt.exceptionFlags,
          normalizedPayload: {
            legacyAppointmentId: appt.legacyAppointmentId,
            legacyProfessionalId: appt.legacyProfessionalId,
            legacyServiceId: appt.legacyServiceId,
            dateIso: appt.dateIso,
            startMinute: appt.startMinute,
            endMinute: appt.endMinute,
            durationMinutes: appt.durationMinutes,
            status: appt.status,
            isSqueezeIn: appt.isSqueezeIn,
            exceptionFlags: appt.exceptionFlags,
            overlappingPeerLegacyIds: appt.overlappingPeerLegacyIds,
            legacyCommandCode: appt.legacyCommandCode,
            legacyCommandItemId: appt.legacyCommandItemId,
            hasLegacyPackage: appt.hasLegacyPackage,
            wallClockOffsetAdjusted: appt.wallClockOffsetAdjusted,
          },
          targetEntityId: apptId,
        });
      }

      pushMappingIfAbsent({
        organizationId,
        sourceSystem: MIGRATION_05C_SOURCE_SYSTEM,
        entityType: "appointment",
        legacyId: appt.legacyAppointmentId,
        idKind: "official_id",
        sourceDataset: "agenda_appointments_05c",
        sourceIdField: "legacyAppointmentId",
        targetEntityId: apptId,
        targetTable: "appointments",
        createdByBatchId: batchId,
        createdTargetInBatch: true,
        lastSeenBatchId: batchId,
        rowFingerprint: appt.rowFingerprint,
        resolutionStatus: "active",
        legacyMetadata: appt.legacyMetadata,
      });
    }

    for (const chunk of chunkArray(appointmentsToInsert)) {
      await tx.insert(appointments).values(chunk);
    }

    if (opts._testInjectFailureAfterStep === "appointments") {
      throw new Error("INJECTED_TEST_FAILURE_AFTER_APPOINTMENTS");
    }

    // Reconciliação de ponteiro somente-leitura com `command_items` pré-existentes (05B)
    // SEM criar comandas, SEM recalcular valores, pagamentos, comissões, estoque ou fiscal!
    const reconciledCommandItemIds: string[] = [];
    for (const link of candidateCmdItemLinks) {
      const updated = await tx
        .update(commandItems)
        .set({
          appointmentId: link.appointmentId,
          appointmentLinkActive: true,
          updatedAt: now,
        })
        .where(
          and(
            eq(commandItems.organizationId, organizationId),
            eq(commandItems.locationId, locationId),
            eq(commandItems.id, link.commandItemId),
            eq(commandItems.status, "active"),
            eq(commandItems.itemType, "service"),
            eq(commandItems.serviceId, link.serviceId),
            eq(commandItems.professionalProfileId, link.professionalProfileId),
            sql`${commandItems.appointmentId} IS NULL`,
          ),
        )
        .returning({ id: commandItems.id });

      if (updated.length > 0) {
        reconciledCommandItemIds.push(updated[0]!.id);
      }
    }

    // Allowlist explícita opcional de profissionais agendáveis (padrão = VAZIO)
    const enabledBookingsProfIds: string[] = [];
    if (enableBookingsAllowlist.size > 0) {
      const targetProfUuids: string[] = [];
      for (const legId of enableBookingsAllowlist) {
        const uuid = state.professionalByLegacyId.get(legId);
        if (uuid) targetProfUuids.push(uuid);
      }
      if (targetProfUuids.length > 0) {
        const updatedProfs = await tx
          .update(professionalProfiles)
          .set({ acceptsBookings: true, updatedAt: now })
          .where(
            and(
              eq(professionalProfiles.organizationId, organizationId),
              eq(professionalProfiles.status, "active"),
              eq(professionalProfiles.acceptsBookings, false),
              inArray(professionalProfiles.id, targetProfUuids),
            ),
          )
          .returning({ id: professionalProfiles.id });
        for (const r of updatedProfs) {
          enabledBookingsProfIds.push(r.id);
        }
      }
    }

    // Insere mapeamentos e registros de staging auditáveis em chunks
    for (const chunk of chunkArray(mappingsToInsert)) {
      await tx.insert(legacyEntityMappings).values(chunk);
    }
    for (const chunk of chunkArray(stagingToInsert)) {
      await tx.insert(legacyStagingRecords).values(chunk);
    }

    const created = {
      paymentMethods: paymentMethodsToInsert.length,
      locationOperatingHours: locHoursToInsert.length,
      professionalWeeklySchedules: weeklySchedulesToInsert.length,
      professionalServices: profServicesToInsert.length,
      commissionRuleProposalsInactive: commissionRulesToInsert.length,
      scheduleExceptions: exceptionsToInsert.length,
      appointments: appointmentsToInsert.length,
      stagingRecords: stagingToInsert.length,
      mappings: mappingsToInsert.length,
    };

    const effectiveSummary = {
      ...plan.summary,
      safetyInvariants: {
        ...plan.summary.safetyInvariants,
        activatesProfessionalBookings: enabledBookingsProfIds.length > 0,
      },
    };

    await tx
      .update(legacyMigrationBatches)
      .set({
        status: "applied",
        appliedAt: now,
        appliedByUserId: actorUserId,
        updatedAt: now,
        optionsSnapshot: {
          deriveLocationOperatingHoursIfEmpty: deriveLocHours,
          reconcileExistingCommandItemLinks: reconcileCmdItems,
          enableBookingsAllowlistCount: enableBookingsAllowlist.size,
          proposalEffectiveFrom: plan.proposalEffectiveFrom,
          reconciledCommandItemIds,
          enabledBookingsProfIds,
        },
        summary: {
          ...effectiveSummary,
          created,
          reusedExisting,
          reconciledExistingCommandItems: reconciledCommandItemIds.length,
          enabledBookingsCount: enabledBookingsProfIds.length,
        },
      })
      .where(
        and(
          eq(legacyMigrationBatches.organizationId, organizationId),
          eq(legacyMigrationBatches.id, batchId),
        ),
      );

    await insertAudit05C(tx, {
      organizationId,
      locationId,
      actorUserId,
      action: "migration.batch_applied",
      targetType: "legacy_migration_batch",
      targetId: batchId,
      outcome: "succeeded",
      metadata: {
        wave: "05c",
        batchKind: plan.batchKind,
        manifestChecksum: plan.manifestChecksum,
        paymentMethodsCreated: created.paymentMethods,
        weeklySchedulesCreated: created.professionalWeeklySchedules,
        professionalServicesCreated: created.professionalServices,
        commissionProposalsInactiveCreated:
          created.commissionRuleProposalsInactive,
        scheduleExceptionsCreated: created.scheduleExceptions,
        appointmentsCreated: created.appointments,
        reconciledCommandItems: reconciledCommandItemIds.length,
      },
    });

    return {
      batchId,
      batchKind: plan.batchKind,
      status: "applied",
      deduplicated: false,
      manifestChecksum: plan.manifestChecksum,
      created,
      reusedExisting,
      reconciledExistingCommandItems: reconciledCommandItemIds.length,
      enabledBookingsCount: enabledBookingsProfIds.length,
      summary: effectiveSummary,
    };
  });
}

async function selectReferencedIds05C(
  tx: DbOrTx,
  ids: readonly string[],
  queryFn: (chunk: string[]) => Promise<Array<{ id: string | null }>>,
): Promise<Set<string>> {
  const used = new Set<string>();
  for (const chunk of chunkArray(ids, 500)) {
    const rows = await queryFn(chunk);
    for (const r of rows) {
      if (r.id) used.add(r.id);
    }
  }
  return used;
}

/**
 * Rollback cirúrgico transacional de um lote 05C (`operational_05c` ou `delta_05c`):
 * - Remove APENAS entidades criadas por este lote (`createdTargetInBatch = true`)
 *   que não estejam referenciadas por operações posteriores.
 * - Desfaz ponteiros `command_items.appointment_id` reconciliados por este lote
 *   sem alterar valores ou status de comandas históricas.
 * - Restaura `acceptsBookings = false` caso a allowlist opcional tenha sido usada.
 */
export async function executeRollback05C(params: {
  db: Migration05CDb;
  organizationId: string;
  locationId: string;
  batchId: string;
  reason: string;
  actorUserId?: string | null;
}): Promise<Rollback05CResult> {
  const reason = params.reason.trim();
  if (reason.length < 3) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Informe um motivo com ao menos 3 caracteres para o rollback 05C.",
    );
  }

  return params.db.transaction(async (tx) => {
    await acquireOrgLock05C(tx, params.organizationId);

    const [batch] = await tx
      .select()
      .from(legacyMigrationBatches)
      .where(
        and(
          eq(legacyMigrationBatches.organizationId, params.organizationId),
          eq(legacyMigrationBatches.locationId, params.locationId),
          eq(legacyMigrationBatches.id, params.batchId),
        ),
      )
      .limit(1);

    if (!batch) {
      throw new DomainError(
        "NOT_FOUND",
        "Lote 05C não encontrado para esta organização/unidade.",
      );
    }
    if (batch.batchKind !== "operational_05c" && batch.batchKind !== "delta_05c") {
      throw new DomainError(
        "VALIDATION_ERROR",
        `O lote informado (${batch.batchKind}) não pertence à frente 05C.`,
      );
    }
    if (batch.status === "rolled_back") {
      throw new DomainError(
        "CONFLICT",
        "Este lote 05C já foi revertido anteriormente.",
      );
    }
    if (batch.status !== "applied") {
      throw new DomainError(
        "CONFLICT",
        `Somente lotes aplicados podem ser revertidos (status atual: ${batch.status}).`,
      );
    }

    const now = new Date();
    const orgId = params.organizationId;
    const optsSnap = (batch.optionsSnapshot ?? {}) as Record<string, unknown>;
    const reconciledCmdItemIds = Array.isArray(optsSnap.reconciledCommandItemIds)
      ? optsSnap.reconciledCommandItemIds.filter(
          (x): x is string => typeof x === "string",
        )
      : [];
    const enabledBookingsProfIds = Array.isArray(optsSnap.enabledBookingsProfIds)
      ? optsSnap.enabledBookingsProfIds.filter(
          (x): x is string => typeof x === "string",
        )
      : [];

    const createdMappings = await tx
      .select({
        entityType: legacyEntityMappings.entityType,
        targetEntityId: legacyEntityMappings.targetEntityId,
      })
      .from(legacyEntityMappings)
      .where(
        and(
          eq(legacyEntityMappings.organizationId, orgId),
          eq(legacyEntityMappings.createdByBatchId, params.batchId),
          eq(legacyEntityMappings.createdTargetInBatch, true),
          ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
          isNotNull(legacyEntityMappings.targetEntityId),
        ),
      );

    const byType = new Map<LegacyEntityType, string[]>();
    for (const m of createdMappings) {
      if (!m.targetEntityId) continue;
      const list = byType.get(m.entityType) ?? [];
      list.push(m.targetEntityId);
      byType.set(m.entityType, list);
    }

    const deleted = {
      appointments: 0,
      scheduleExceptions: 0,
      commissionRuleProposals: 0,
      professionalServices: 0,
      professionalWeeklySchedules: 0,
      locationOperatingHours: 0,
      paymentMethods: 0,
    };
    const preservedInUse = {
      appointments: 0,
      commissionRuleProposals: 0,
      paymentMethods: 0,
    };

    // 1) Desvincula ponteiros command_items.appointment_id reconciliados exclusivamente por este lote
    let unlinkedCommandItems = 0;
    if (reconciledCmdItemIds.length > 0) {
      for (const chunk of chunkArray(reconciledCmdItemIds, 500)) {
        const res = await tx
          .update(commandItems)
          .set({
            appointmentId: null,
            appointmentLinkActive: false,
            updatedAt: now,
          })
          .where(
            and(
              eq(commandItems.organizationId, orgId),
              inArray(commandItems.id, chunk),
            ),
          )
          .returning({ id: commandItems.id });
        unlinkedCommandItems += res.length;
      }
    }

    // 2) Remove appointments criados por este lote (preservando se vinculados a comanda posterior!)
    const apptIds = byType.get("appointment") ?? [];
    if (apptIds.length > 0) {
      const usedApptIds = await selectReferencedIds05C(tx, apptIds, (c) =>
        tx
          .select({ id: commandItems.appointmentId })
          .from(commandItems)
          .where(
            and(
              eq(commandItems.organizationId, orgId),
              inArray(commandItems.appointmentId, c),
            ),
          ),
      );
      const deletableAppts = apptIds.filter((id) => !usedApptIds.has(id));
      preservedInUse.appointments = apptIds.length - deletableAppts.length;
      for (const chunk of chunkArray(deletableAppts, 500)) {
        const res = await tx
          .delete(appointments)
          .where(
            and(
              eq(appointments.organizationId, orgId),
              inArray(appointments.id, chunk),
            ),
          )
          .returning({ id: appointments.id });
        deleted.appointments += res.length;
      }
    }

    // 3) Remove bloqueios (professional_schedule_exceptions) criados por este lote
    const excIds = byType.get("schedule_exception") ?? [];
    for (const chunk of chunkArray(excIds, 500)) {
      const res = await tx
        .delete(professionalScheduleExceptions)
        .where(
          and(
            eq(professionalScheduleExceptions.organizationId, orgId),
            inArray(professionalScheduleExceptions.id, chunk),
          ),
        )
        .returning({ id: professionalScheduleExceptions.id });
      deleted.scheduleExceptions += res.length;
    }

    // 4) Remove propostas de commission_rules criadas por este lote (preservando se usadas em apuração!)
    const ruleIds = byType.get("commission_rule") ?? [];
    if (ruleIds.length > 0) {
      const usedRuleIds = await selectReferencedIds05C(tx, ruleIds, (c) =>
        tx
          .select({ id: commissionEntries.ruleId })
          .from(commissionEntries)
          .where(
            and(
              eq(commissionEntries.organizationId, orgId),
              inArray(commissionEntries.ruleId, c),
            ),
          ),
      );
      const deletableRules = ruleIds.filter((id) => !usedRuleIds.has(id));
      preservedInUse.commissionRuleProposals =
        ruleIds.length - deletableRules.length;
      for (const chunk of chunkArray(deletableRules, 500)) {
        const res = await tx
          .delete(commissionRules)
          .where(
            and(
              eq(commissionRules.organizationId, orgId),
              inArray(commissionRules.id, chunk),
            ),
          )
          .returning({ id: commissionRules.id });
        deleted.commissionRuleProposals += res.length;
      }
    }

    // 5) Remove professional_services criados por este lote
    const profSvcIds = byType.get("professional_service") ?? [];
    for (const chunk of chunkArray(profSvcIds, 500)) {
      const res = await tx
        .delete(professionalServices)
        .where(
          and(
            eq(professionalServices.organizationId, orgId),
            inArray(professionalServices.id, chunk),
          ),
        )
        .returning({ id: professionalServices.id });
      deleted.professionalServices += res.length;
    }

    // 6) Remove professional_weekly_schedules criados por este lote
    const schedIds = byType.get("professional_weekly_schedule") ?? [];
    for (const chunk of chunkArray(schedIds, 500)) {
      const res = await tx
        .delete(professionalWeeklySchedules)
        .where(
          and(
            eq(professionalWeeklySchedules.organizationId, orgId),
            inArray(professionalWeeklySchedules.id, chunk),
          ),
        )
        .returning({ id: professionalWeeklySchedules.id });
      deleted.professionalWeeklySchedules += res.length;
    }

    // 7) Remove location_operating_hours derivados criados por este lote
    const locHourIds = byType.get("location_operating_hour") ?? [];
    for (const chunk of chunkArray(locHourIds, 500)) {
      const res = await tx
        .delete(locationOperatingHours)
        .where(
          and(
            eq(locationOperatingHours.organizationId, orgId),
            inArray(locationOperatingHours.id, chunk),
          ),
        )
        .returning({ id: locationOperatingHours.id });
      deleted.locationOperatingHours += res.length;
    }

    // 8) Remove payment_methods criados por este lote (preservando se usados em pagamentos/regras!)
    const pmIds = byType.get("payment_method") ?? [];
    if (pmIds.length > 0) {
      const usedInPay = await selectReferencedIds05C(tx, pmIds, (c) =>
        tx
          .select({ id: commandPayments.paymentMethodId })
          .from(commandPayments)
          .where(
            and(
              eq(commandPayments.organizationId, orgId),
              inArray(commandPayments.paymentMethodId, c),
            ),
          ),
      );
      const usedInRules = await selectReferencedIds05C(tx, pmIds, (c) =>
        tx
          .select({ id: paymentMethodRules.paymentMethodId })
          .from(paymentMethodRules)
          .where(
            and(
              eq(paymentMethodRules.organizationId, orgId),
              inArray(paymentMethodRules.paymentMethodId, c),
            ),
          ),
      );
      const deletablePms = pmIds.filter(
        (id) => !usedInPay.has(id) && !usedInRules.has(id),
      );
      preservedInUse.paymentMethods = pmIds.length - deletablePms.length;
      for (const chunk of chunkArray(deletablePms, 500)) {
        const res = await tx
          .delete(paymentMethods)
          .where(
            and(
              eq(paymentMethods.organizationId, orgId),
              inArray(paymentMethods.id, chunk),
            ),
          )
          .returning({ id: paymentMethods.id });
        deleted.paymentMethods += res.length;
      }
    }

    // 9) Restaura acceptsBookings caso a allowlist opcional tenha sido usada
    let restoredBookingsFlags = 0;
    if (enabledBookingsProfIds.length > 0) {
      const restored = await tx
        .update(professionalProfiles)
        .set({ acceptsBookings: false, updatedAt: now })
        .where(
          and(
            eq(professionalProfiles.organizationId, orgId),
            inArray(professionalProfiles.id, enabledBookingsProfIds),
          ),
        )
        .returning({ id: professionalProfiles.id });
      restoredBookingsFlags = restored.length;
    }

    // 10) Marca mapeamentos, staging e lote como rolled_back + auditoria
    const updatedMappings = await tx
      .update(legacyEntityMappings)
      .set({ resolutionStatus: "rolled_back", updatedAt: now })
      .where(
        and(
          eq(legacyEntityMappings.organizationId, orgId),
          eq(legacyEntityMappings.createdByBatchId, params.batchId),
          ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
        ),
      )
      .returning({ id: legacyEntityMappings.id });

    await tx
      .update(legacyStagingRecords)
      .set({ actionTaken: "rolled_back", updatedAt: now })
      .where(
        and(
          eq(legacyStagingRecords.organizationId, orgId),
          eq(legacyStagingRecords.batchId, params.batchId),
        ),
      );

    await tx
      .update(legacyMigrationBatches)
      .set({
        status: "rolled_back",
        rolledBackAt: now,
        rolledBackByUserId: params.actorUserId ?? null,
        rollbackReason: reason,
        updatedAt: now,
      })
      .where(
        and(
          eq(legacyMigrationBatches.organizationId, orgId),
          eq(legacyMigrationBatches.id, params.batchId),
        ),
      );

    await insertAudit05C(tx, {
      organizationId: orgId,
      locationId: params.locationId,
      actorUserId: params.actorUserId ?? null,
      action: "migration.batch_rolled_back",
      targetType: "legacy_migration_batch",
      targetId: params.batchId,
      outcome: "succeeded",
      metadata: {
        wave: "05c",
        batchKind: batch.batchKind,
        deletedAppointments: deleted.appointments,
        deletedBlocks: deleted.scheduleExceptions,
        deletedCommissionProposals: deleted.commissionRuleProposals,
        deletedProfServices: deleted.professionalServices,
        deletedWeeklySchedules: deleted.professionalWeeklySchedules,
        deletedLocationHours: deleted.locationOperatingHours,
        deletedPaymentMethods: deleted.paymentMethods,
        unlinkedCommandItems,
        mappingsRolledBack: updatedMappings.length,
      },
    });

    return {
      batchId: params.batchId,
      batchKind: batch.batchKind,
      status: "rolled_back",
      deleted,
      preservedInUse,
      unlinkedCommandItems,
      restoredBookingsFlags,
      mappingsRolledBack: updatedMappings.length,
    };
  });
}

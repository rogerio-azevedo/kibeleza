import { assertNoOperationalCutoverOverlap } from "./cutover-guard";
import crypto from "node:crypto";
import { and, eq, gt, inArray, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import type { Database } from "@/db";
import {
  appointments,
  auditEvents,
  cashSessions,
  commandHistoryEvents,
  commandItems,
  commandPayments,
  commands,
  commissionEntries,
  commissionPayouts,
  commissionRules,
  customerProfiles,
  fiscalDocumentItems,
  fiscalDocuments,
  fiscalJobs,
  fiscalProductProfiles,
  fiscalServiceProfiles,
  inventoryCounts,
  invitations,
  ledgerEntries,
  legacyEntityMappings,
  legacyFiscalDocuments,
  legacyMigrationBatches,
  legacyStagingRecords,
  locationCommandCounters,
  locations,
  organizations,
  paymentMethodRules,
  paymentMethods,
  persons,
  productLocationStocks,
  products,
  professionalProfiles,
  professionalServices,
  receivables,
  serviceMaterialTemplates,
  services,
  staffLocationLinks,
  staffMembers,
  stockMovements,
  tipPayoutEntries,
} from "@/db/schema";
import type { PaymentMethodType } from "@/db/schema/payments";
import { normalizeSearchText } from "@/lib/br-format";
import { DomainError } from "@/lib/errors";
import {
  recordAuditEventInputSchema,
  sanitizeAuditMetadata,
  type AuditAction,
} from "@/modules/audit/schemas";
import { DEMO_ORGANIZATION_SLUGS } from "@/modules/migration-05a/constants";
import {
  BASE_PAYMENT_METHOD_SPECS,
  BULK_INSERT_CHUNK_SIZE,
  LEGACY_PAYMENT_METHOD_SLUGS,
  MIGRATION_05B_SOURCE_SYSTEM,
  type Analyzed05BPlan,
  type AnalyzedRound2Plan,
  type ApplyHistory05BResult,
  type ApplyRound2Result,
  type ExistingTenantIdsFor05B,
  type LegacyPaymentMethodKey,
  type PromoteLegacyCommissionsResult,
  type Rollback05BResult,
} from "./types";

export type DbOrTx05B = Pick<
  Database,
  "select" | "selectDistinct" | "insert" | "update" | "delete" | "execute"
>;

type DbOrTx = DbOrTx05B;

export type BaselineCounts05B = {
  persons: number;
  customersActive: number;
  customersInactive: number;
  professionalsActive: number;
  professionalsInactive: number;
  servicesActive: number;
  servicesInactive: number;
  productsActive: number;
  productsInactive: number;
  paymentMethods: number;
  commandsCustomer: number;
  commandsProfessionalConsumption: number;
  commandItems: number;
  commandPayments: number;
  commissionEntriesSettled: number;
  commissionEntriesPendingReconciliation: number;
  commissionEntriesDueCentsSum: number;
  legacyFiscalDocuments: number;
  activeMappings: number;
  fiscalDocuments: number;
  fiscalJobs: number;
  stockMovements: number;
  cashSessions: number;
  ledgerEntries: number;
  receivables: number;
  commissionPayouts: number;
  invitations: number;
};

export async function acquireOrganization05BLock(
  tx: DbOrTx,
  organizationId: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`migration_05b:${organizationId}`}))`,
  );
}

async function insert05BAuditEvent(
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

/**
 * Coleta contagens estritamente agregadas do tenant/unidade (zero PII) para
 * preflight, revalidação TOCTOU dentro do lock e conferência pós-escrita.
 */
export async function loadBaselineCountsFor05B(
  tx: DbOrTx,
  organizationId: string,
  locationId: string,
): Promise<BaselineCounts05B> {
  const countOne = async (query: Promise<Array<{ cnt: number }>>): Promise<number> => {
    const [row] = await query;
    return Number(row?.cnt ?? 0);
  };

  const personsCnt = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(persons)
      .where(eq(persons.organizationId, organizationId)),
  );
  const customersActive = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(customerProfiles)
      .where(
        and(
          eq(customerProfiles.organizationId, organizationId),
          eq(customerProfiles.status, "active"),
        ),
      ),
  );
  const customersInactive = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(customerProfiles)
      .where(
        and(
          eq(customerProfiles.organizationId, organizationId),
          eq(customerProfiles.status, "inactive"),
        ),
      ),
  );
  const professionalsActive = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(professionalProfiles)
      .where(
        and(
          eq(professionalProfiles.organizationId, organizationId),
          eq(professionalProfiles.status, "active"),
        ),
      ),
  );
  const professionalsInactive = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(professionalProfiles)
      .where(
        and(
          eq(professionalProfiles.organizationId, organizationId),
          eq(professionalProfiles.status, "inactive"),
        ),
      ),
  );
  const servicesActive = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(services)
      .where(
        and(
          eq(services.organizationId, organizationId),
          eq(services.status, "active"),
        ),
      ),
  );
  const servicesInactive = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(services)
      .where(
        and(
          eq(services.organizationId, organizationId),
          eq(services.status, "inactive"),
        ),
      ),
  );
  const productsActive = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(products)
      .where(
        and(
          eq(products.organizationId, organizationId),
          eq(products.status, "active"),
        ),
      ),
  );
  const productsInactive = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(products)
      .where(
        and(
          eq(products.organizationId, organizationId),
          eq(products.status, "inactive"),
        ),
      ),
  );
  const paymentMethodsCnt = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(paymentMethods)
      .where(
        and(
          eq(paymentMethods.organizationId, organizationId),
          eq(paymentMethods.locationId, locationId),
        ),
      ),
  );
  const commandsCustomer = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(commands)
      .where(
        and(
          eq(commands.organizationId, organizationId),
          eq(commands.locationId, locationId),
          eq(commands.commandKind, "customer"),
        ),
      ),
  );
  const commandsProfessionalConsumption = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(commands)
      .where(
        and(
          eq(commands.organizationId, organizationId),
          eq(commands.locationId, locationId),
          eq(commands.commandKind, "professional_consumption"),
        ),
      ),
  );
  const commandItemsCnt = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(commandItems)
      .where(
        and(
          eq(commandItems.organizationId, organizationId),
          eq(commandItems.locationId, locationId),
        ),
      ),
  );
  const commandPaymentsCnt = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(commandPayments)
      .where(
        and(
          eq(commandPayments.organizationId, organizationId),
          eq(commandPayments.locationId, locationId),
        ),
      ),
  );
  const commissionEntriesSettled = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(commissionEntries)
      .where(
        and(
          eq(commissionEntries.organizationId, organizationId),
          eq(commissionEntries.locationId, locationId),
          eq(commissionEntries.status, "settled"),
        ),
      ),
  );
  const commissionEntriesPendingReconciliation = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(commissionEntries)
      .where(
        and(
          eq(commissionEntries.organizationId, organizationId),
          eq(commissionEntries.locationId, locationId),
          eq(commissionEntries.status, "legacy_pending_reconciliation"),
        ),
      ),
  );
  const [dueAgg] = await tx
    .select({
      total: sql<number>`coalesce(sum(${commissionEntries.dueCents}), 0)::bigint`,
    })
    .from(commissionEntries)
    .where(
      and(
        eq(commissionEntries.organizationId, organizationId),
        eq(commissionEntries.locationId, locationId),
      ),
    );
  const legacyFiscalDocumentsCnt = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(legacyFiscalDocuments)
      .where(
        and(
          eq(legacyFiscalDocuments.organizationId, organizationId),
          eq(legacyFiscalDocuments.locationId, locationId),
        ),
      ),
  );
  const activeMappings = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(legacyEntityMappings)
      .where(
        and(
          eq(legacyEntityMappings.organizationId, organizationId),
          eq(legacyEntityMappings.sourceSystem, MIGRATION_05B_SOURCE_SYSTEM),
          ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
        ),
      ),
  );
  const fiscalDocumentsCnt = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(fiscalDocuments)
      .where(eq(fiscalDocuments.organizationId, organizationId)),
  );
  const fiscalJobsCnt = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(fiscalJobs)
      .where(eq(fiscalJobs.organizationId, organizationId)),
  );
  const stockMovementsCnt = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(stockMovements)
      .where(eq(stockMovements.organizationId, organizationId)),
  );
  const cashSessionsCnt = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(cashSessions)
      .where(eq(cashSessions.organizationId, organizationId)),
  );
  const ledgerEntriesCnt = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.organizationId, organizationId)),
  );
  const receivablesCnt = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(receivables)
      .where(eq(receivables.organizationId, organizationId)),
  );
  const commissionPayoutsCnt = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(commissionPayouts)
      .where(eq(commissionPayouts.organizationId, organizationId)),
  );
  const invitationsCnt = await countOne(
    tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(invitations)
      .where(eq(invitations.organizationId, organizationId)),
  );

  return {
    persons: personsCnt,
    customersActive,
    customersInactive,
    professionalsActive,
    professionalsInactive,
    servicesActive,
    servicesInactive,
    productsActive,
    productsInactive,
    paymentMethods: paymentMethodsCnt,
    commandsCustomer,
    commandsProfessionalConsumption,
    commandItems: commandItemsCnt,
    commandPayments: commandPaymentsCnt,
    commissionEntriesSettled,
    commissionEntriesPendingReconciliation,
    commissionEntriesDueCentsSum: Number(dueAgg?.total ?? 0),
    legacyFiscalDocuments: legacyFiscalDocumentsCnt,
    activeMappings,
    fiscalDocuments: fiscalDocumentsCnt,
    fiscalJobs: fiscalJobsCnt,
    stockMovements: stockMovementsCnt,
    cashSessions: cashSessionsCnt,
    ledgerEntries: ledgerEntriesCnt,
    receivables: receivablesCnt,
    commissionPayouts: commissionPayoutsCnt,
    invitations: invitationsCnt,
  };
}

function chunkArray<T>(items: readonly T[], size = BULK_INSERT_CHUNK_SIZE): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export async function resolveTenantScopeFor05B(params: {
  db: Database;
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

type PaymentMethodDbInfo = {
  id: string;
  name: string;
  methodType: PaymentMethodType;
  destinationLabel: string;
  status: "active" | "inactive";
};

function matchFallbackPaymentMethod(
  key: LegacyPaymentMethodKey,
  rows: readonly PaymentMethodDbInfo[],
): PaymentMethodDbInfo | null {
  if (key === "cash" || key === "pix" || key === "debit_card" || key === "credit_card") {
    const activeMatch = rows.find((r) => r.methodType === key && r.status === "active");
    if (activeMatch) return activeMatch;
    return rows.find((r) => r.methodType === key) ?? null;
  }
  if (key === "professional_discount") {
    return (
      rows.find(
        (r) =>
          r.methodType === "other" &&
          normalizeSearchText(r.name).includes("desconto comiss"),
      ) ?? null
    );
  }
  return (
    rows.find(
      (r) =>
        r.methodType === "other" &&
        normalizeSearchText(r.name).startsWith("outros"),
    ) ?? null
  );
}

const SLUG_TO_PAYMENT_KEY = new Map<string, LegacyPaymentMethodKey>(
  (Object.entries(LEGACY_PAYMENT_METHOD_SLUGS) as Array<[LegacyPaymentMethodKey, string]>).map(
    ([key, slug]) => [slug, key],
  ),
);

async function loadTenantIdsInternal(
  tx: DbOrTx,
  organizationId: string,
  locationId: string,
): Promise<
  ExistingTenantIdsFor05B & {
    paymentMethodInfoById: Map<string, PaymentMethodDbInfo>;
    allPaymentMethodsInLocation: PaymentMethodDbInfo[];
  }
> {
  const mappingRows = await tx
    .select({
      entityType: legacyEntityMappings.entityType,
      legacyId: legacyEntityMappings.legacyId,
      targetEntityId: legacyEntityMappings.targetEntityId,
    })
    .from(legacyEntityMappings)
    .where(
      and(
        eq(legacyEntityMappings.organizationId, organizationId),
        eq(legacyEntityMappings.sourceSystem, MIGRATION_05B_SOURCE_SYSTEM),
        ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
        inArray(legacyEntityMappings.entityType, [
          "customer_profile",
          "professional_profile",
          "service",
          "product",
          "payment_method",
        ]),
        isNotNull(legacyEntityMappings.targetEntityId),
      ),
    );

  const customerByLegacyId = new Map<string, string>();
  const professionalByLegacyId = new Map<string, string>();
  const serviceByLegacyId = new Map<string, string>();
  const productByLegacyId = new Map<string, string>();
  const paymentMethodByKey = new Map<LegacyPaymentMethodKey, string>();

  for (const row of mappingRows) {
    if (!row.targetEntityId) continue;
    switch (row.entityType) {
      case "customer_profile":
        customerByLegacyId.set(row.legacyId, row.targetEntityId);
        break;
      case "professional_profile":
        professionalByLegacyId.set(row.legacyId, row.targetEntityId);
        break;
      case "service":
        serviceByLegacyId.set(row.legacyId, row.targetEntityId);
        break;
      case "product":
        productByLegacyId.set(row.legacyId, row.targetEntityId);
        break;
      case "payment_method": {
        const key = SLUG_TO_PAYMENT_KEY.get(row.legacyId);
        if (key) paymentMethodByKey.set(key, row.targetEntityId);
        break;
      }
      default:
        break;
    }
  }

  const pmRows = await tx
    .select({
      id: paymentMethods.id,
      name: paymentMethods.name,
      methodType: paymentMethods.methodType,
      destinationLabel: paymentMethods.destinationLabel,
      status: paymentMethods.status,
    })
    .from(paymentMethods)
    .where(
      and(
        eq(paymentMethods.organizationId, organizationId),
        eq(paymentMethods.locationId, locationId),
      ),
    );

  const paymentMethodInfoById = new Map<string, PaymentMethodDbInfo>();
  for (const pm of pmRows) {
    paymentMethodInfoById.set(pm.id, pm);
  }

  // Fallback seguro: se um meio de pagamento operacional já existir na unidade sem mapeamento legado,
  // reutiliza-o para os snapshots de pagamento histórico.
  for (const spec of BASE_PAYMENT_METHOD_SPECS) {
    const mappedId = paymentMethodByKey.get(spec.legacyKey);
    if (mappedId && paymentMethodInfoById.has(mappedId)) continue;
    const fallback = matchFallbackPaymentMethod(spec.legacyKey, pmRows);
    if (fallback) {
      paymentMethodByKey.set(spec.legacyKey, fallback.id);
    }
  }

  return {
    customerByLegacyId,
    professionalByLegacyId,
    serviceByLegacyId,
    productByLegacyId,
    paymentMethodByKey,
    paymentMethodInfoById,
    allPaymentMethodsInLocation: pmRows,
  };
}

export async function loadExistingTenantIdsFor05B(params: {
  db: DbOrTx;
  organizationId: string;
  locationId: string;
}): Promise<ExistingTenantIdsFor05B> {
  const loaded = await loadTenantIdsInternal(
    params.db,
    params.organizationId,
    params.locationId,
  );
  return {
    customerByLegacyId: loaded.customerByLegacyId,
    professionalByLegacyId: loaded.professionalByLegacyId,
    serviceByLegacyId: loaded.serviceByLegacyId,
    productByLegacyId: loaded.productByLegacyId,
    paymentMethodByKey: loaded.paymentMethodByKey,
  };
}

export type ExecuteApplyRound2Hooks = {
  extraOptionsSnapshot?: Record<string, unknown>;
  extraAuditMetadata?: Record<string, unknown>;
  recordAudit?: boolean;
  validateInsideLock?: (ctx: {
    tx: DbOrTx;
    loaded: ExistingTenantIdsFor05B;
    baselineCounts: BaselineCounts05B;
    alreadyAppliedBatchId: string | null;
  }) => void | Promise<void>;
  verifyPostWriteInsideTx?: (ctx: {
    preCounts: BaselineCounts05B;
    postCounts: BaselineCounts05B;
    created: ApplyRound2Result["created"];
    reusedExisting: ApplyRound2Result["reusedExisting"];
  }) => void;
  _testInjectFailureAfterTable?: "products" | "services";
};

/**
 * Executa a Onda 1 (05A Rodada 2) em transação única e chunked:
 * - Clientes removidos (`inactive`) sem alterar ativos e limpando eventual CPF conflitante
 *   (reutiliza 100% quando já presentes via 05A);
 * - Profissionais removidos (`inactive`, `acceptsBookings: false`, ZERO login/convite/papel/agenda;
 *   reutiliza 100% quando já presentes via 05A);
 * - Serviços removidos descobertos no histórico (`inactive`, `bookable: false`);
 * - Produtos oficiais (`active`) + produto removido do histórico (`inactive`, ZERO `stock_movements`);
 * - Meios de pagamento base (reutiliza existentes quando já configurados na unidade).
 */
export async function executeApplyRound2(params: {
  db: Database;
  organizationId: string;
  locationId: string;
  actorUserId?: string | null;
  plan: AnalyzedRound2Plan;
  hooks?: ExecuteApplyRound2Hooks;
}): Promise<ApplyRound2Result> {
  const { db, organizationId, locationId, plan, hooks } = params;
  const actorUserId = params.actorUserId ?? null;

  return db.transaction(async (tx) => {
    await acquireOrganization05BLock(tx, organizationId);

    const [existingBatch] = await tx
      .select({
        id: legacyMigrationBatches.id,
        status: legacyMigrationBatches.status,
      })
      .from(legacyMigrationBatches)
      .where(
        and(
          eq(legacyMigrationBatches.organizationId, organizationId),
          eq(legacyMigrationBatches.sourceSystem, MIGRATION_05B_SOURCE_SYSTEM),
          eq(legacyMigrationBatches.batchKind, "base_05a_r2"),
          eq(legacyMigrationBatches.manifestChecksum, plan.manifestChecksum),
          inArray(legacyMigrationBatches.status, ["applying", "applied"]),
        ),
      )
      .limit(1);

    if (existingBatch?.status === "applying") {
      throw new DomainError(
        "CONFLICT",
        "Já existe uma aplicação 05A-R2 em andamento com o mesmo manifesto.",
      );
    }

    const loaded = await loadTenantIdsInternal(tx, organizationId, locationId);
    const preCounts =
      hooks?.validateInsideLock || hooks?.verifyPostWriteInsideTx
        ? await loadBaselineCountsFor05B(tx, organizationId, locationId)
        : null;

    if (hooks?.validateInsideLock) {
      await hooks.validateInsideLock({
        tx,
        loaded,
        baselineCounts: preCounts!,
        alreadyAppliedBatchId: existingBatch?.id ?? null,
      });
    }

    if (existingBatch) {
      if (hooks?.recordAudit) {
        await insert05BAuditEvent(tx, {
          organizationId,
          locationId,
          actorUserId,
          action: "migration.batch_applied",
          targetType: "legacy_migration_batch",
          targetId: existingBatch.id,
          outcome: "succeeded",
          metadata: {
            wave: "05a_r2",
            deduplicated: true,
            manifestChecksum: plan.manifestChecksum,
            ...(hooks.extraAuditMetadata ?? {}),
          },
        });
      }
      return {
        batchId: existingBatch.id,
        status: "applied",
        deduplicated: true,
        created: {
          customersRemoved: 0,
          professionalsRemoved: 0,
          servicesRemoved: 0,
          products: 0,
          paymentMethods: 0,
          mappings: 0,
        },
        reusedExisting: {
          customers: 0,
          professionals: 0,
          services: 0,
          products: 0,
          paymentMethods: 0,
        },
        skippedConflicts: {
          cpfClearedOnRemovedCustomer: 0,
          cpfClearedOnRemovedProfessional: 0,
        },
        summary: plan.summary,
      };
    }

    const now = new Date();
    const [batch] = await tx
      .insert(legacyMigrationBatches)
      .values({
        organizationId,
        locationId,
        sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
        batchKind: "base_05a_r2",
        mode: "apply",
        status: "applying",
        parserVersion: plan.parserVersion,
        manifestChecksum: plan.manifestChecksum,
        sourceFilesMetadata: plan.sourceFiles,
        summary: plan.summary as Record<string, unknown>,
        optionsSnapshot: {
          wave: "05a_r2",
          ...(hooks?.extraOptionsSnapshot ?? {}),
        },
        createdByUserId: actorUserId,
      })
      .returning({ id: legacyMigrationBatches.id });

    const batchId = batch!.id;

    // CPFs já existentes na organização (evita violação persons_org_cpf_uidx sem jamais mesclar)
    const cpfRows = await tx
      .select({ cpf: persons.cpf })
      .from(persons)
      .where(and(eq(persons.organizationId, organizationId), isNotNull(persons.cpf)));
    const existingCpfs = new Set<string>();
    for (const r of cpfRows) {
      if (r.cpf) existingCpfs.add(r.cpf);
    }

    // customer_profiles.legacy_external_id já existentes (proteção extra)
    const extCustRows = await tx
      .select({
        id: customerProfiles.id,
        legacyExternalId: customerProfiles.legacyExternalId,
      })
      .from(customerProfiles)
      .where(
        and(
          eq(customerProfiles.organizationId, organizationId),
          isNotNull(customerProfiles.legacyExternalId),
        ),
      );
    const existingCustomerByExtId = new Map<string, string>();
    for (const r of extCustRows) {
      if (r.legacyExternalId) existingCustomerByExtId.set(r.legacyExternalId, r.id);
    }

    // Mapeamentos explícitos já existentes para payment_method
    const existingPmMappedRows = await tx
      .select({ legacyId: legacyEntityMappings.legacyId })
      .from(legacyEntityMappings)
      .where(
        and(
          eq(legacyEntityMappings.organizationId, organizationId),
          eq(legacyEntityMappings.sourceSystem, MIGRATION_05B_SOURCE_SYSTEM),
          eq(legacyEntityMappings.entityType, "payment_method"),
          ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
        ),
      );
    const existingPmMappedSlugs = new Set(existingPmMappedRows.map((r) => r.legacyId));

    const personsToInsert: Array<typeof persons.$inferInsert> = [];
    const customersToInsert: Array<typeof customerProfiles.$inferInsert> = [];
    const staffToInsert: Array<typeof staffMembers.$inferInsert> = [];
    const staffLinksToInsert: Array<typeof staffLocationLinks.$inferInsert> = [];
    const profsToInsert: Array<typeof professionalProfiles.$inferInsert> = [];
    const servicesToInsert: Array<typeof services.$inferInsert> = [];
    const productsToInsert: Array<typeof products.$inferInsert> = [];
    const paymentMethodsToInsert: Array<typeof paymentMethods.$inferInsert> = [];
    const mappingsToInsert: Array<typeof legacyEntityMappings.$inferInsert> = [];

    const reusedExisting = {
      customers: 0,
      professionals: 0,
      services: 0,
      products: 0,
      paymentMethods: 0,
    };
    const skippedConflicts = {
      cpfClearedOnRemovedCustomer: 0,
      cpfClearedOnRemovedProfessional: 0,
    };

    // 1) Clientes removidos (inativos)
    for (const c of plan.customersRemoved) {
      if (loaded.customerByLegacyId.has(c.legacyId)) {
        reusedExisting.customers += 1;
        continue;
      }
      const existingExtId = existingCustomerByExtId.get(c.legacyId);
      if (existingExtId) {
        reusedExisting.customers += 1;
        mappingsToInsert.push({
          organizationId,
          sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
          entityType: "customer_profile",
          legacyId: c.legacyId,
          idKind: "official_id",
          sourceDataset: "customers_removed",
          sourceIdField: "Pes_Codigo",
          targetEntityId: existingExtId,
          targetTable: "customer_profiles",
          createdByBatchId: batchId,
          createdTargetInBatch: false,
          lastSeenBatchId: batchId,
          rowFingerprint: c.rowFingerprint,
          resolutionStatus: "linked_alias",
          legacyMetadata: c.legacyMetadata,
        });
        continue;
      }

      let cpfToUse = c.cpf;
      let cpfCleared = false;
      if (cpfToUse) {
        if (existingCpfs.has(cpfToUse)) {
          cpfToUse = null;
          cpfCleared = true;
          skippedConflicts.cpfClearedOnRemovedCustomer += 1;
        } else {
          existingCpfs.add(cpfToUse);
        }
      }

      const personId = crypto.randomUUID();
      const customerProfileId = crypto.randomUUID();
      const createdTs = c.registeredAtUtc ? new Date(c.registeredAtUtc) : now;

      personsToInsert.push({
        id: personId,
        organizationId,
        fullName: c.fullName,
        fullNameNormalized: c.fullNameNormalized,
        phoneRaw: c.phoneRaw,
        phoneE164: c.phoneE164,
        contactStatus: c.contactStatus,
        email: c.email,
        cpf: cpfToUse,
        birthDate: c.birthDate,
        address: c.address,
        status: "inactive",
        inactivatedAt: now,
        createdAt: createdTs,
        updatedAt: now,
      });
      customersToInsert.push({
        id: customerProfileId,
        organizationId,
        personId,
        originLocationId: locationId,
        acquisitionOrigin: "appbeleza_removed_05a_r2",
        status: "inactive",
        legacyExternalId: c.legacyId,
        createdByUserId: actorUserId,
        updatedByUserId: actorUserId,
        createdAt: createdTs,
        updatedAt: now,
        inactivatedAt: now,
      });

      const meta = {
        ...c.legacyMetadata,
        ...(cpfCleared ? { cpfClearedDueToConflict: true } : {}),
      };
      mappingsToInsert.push(
        {
          organizationId,
          sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
          entityType: "person",
          legacyId: `cust:${c.legacyId}`,
          idKind: "official_id",
          sourceDataset: "customers_removed",
          sourceIdField: "Pes_Codigo",
          targetEntityId: personId,
          targetTable: "persons",
          createdByBatchId: batchId,
          createdTargetInBatch: true,
          lastSeenBatchId: batchId,
          rowFingerprint: c.rowFingerprint,
          resolutionStatus: "active",
          legacyMetadata: meta,
        },
        {
          organizationId,
          sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
          entityType: "customer_profile",
          legacyId: c.legacyId,
          idKind: "official_id",
          sourceDataset: "customers_removed",
          sourceIdField: "Pes_Codigo",
          targetEntityId: customerProfileId,
          targetTable: "customer_profiles",
          createdByBatchId: batchId,
          createdTargetInBatch: true,
          lastSeenBatchId: batchId,
          rowFingerprint: c.rowFingerprint,
          resolutionStatus: "active",
          legacyMetadata: meta,
        },
      );
      loaded.customerByLegacyId.set(c.legacyId, customerProfileId);
    }

    // 2) Profissionais removidos (inativos, sem agenda, sem login/convite/papel)
    for (const p of plan.professionalsRemoved) {
      if (loaded.professionalByLegacyId.has(p.legacyId)) {
        reusedExisting.professionals += 1;
        continue;
      }

      let cpfToUse = p.cpf;
      let cpfCleared = false;
      if (cpfToUse) {
        if (existingCpfs.has(cpfToUse)) {
          cpfToUse = null;
          cpfCleared = true;
          skippedConflicts.cpfClearedOnRemovedProfessional += 1;
        } else {
          existingCpfs.add(cpfToUse);
        }
      }

      const personId = crypto.randomUUID();
      const staffMemberId = crypto.randomUUID();
      const profProfileId = crypto.randomUUID();

      personsToInsert.push({
        id: personId,
        organizationId,
        fullName: p.fullName,
        fullNameNormalized: p.fullNameNormalized,
        phoneRaw: p.phoneRaw,
        phoneE164: p.phoneE164,
        contactStatus: p.contactStatus,
        email: p.email,
        cpf: cpfToUse,
        status: "inactive",
        inactivatedAt: now,
        createdAt: now,
        updatedAt: now,
      });
      staffToInsert.push({
        id: staffMemberId,
        organizationId,
        personId,
        jobTitle: "Profissional (histórico legado)",
        status: "inactive",
        createdByUserId: actorUserId,
        updatedByUserId: actorUserId,
        createdAt: now,
        updatedAt: now,
        inactivatedAt: now,
      });
      staffLinksToInsert.push({
        id: crypto.randomUUID(),
        organizationId,
        staffMemberId,
        locationId,
        status: "inactive",
        createdAt: now,
        updatedAt: now,
      });
      profsToInsert.push({
        id: profProfileId,
        organizationId,
        personId,
        staffMemberId,
        displayName: p.displayName,
        colorToken: "slate",
        acceptsBookings: false,
        status: "inactive",
        createdByUserId: actorUserId,
        updatedByUserId: actorUserId,
        createdAt: now,
        updatedAt: now,
        inactivatedAt: now,
      });

      const meta = {
        ...p.legacyMetadata,
        ...(cpfCleared ? { cpfClearedDueToConflict: true } : {}),
      };
      mappingsToInsert.push(
        {
          organizationId,
          sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
          entityType: "person",
          legacyId: `prof:${p.legacyId}`,
          idKind: "official_id",
          sourceDataset: "professionals_removed",
          sourceIdField: "Pes_Codigo",
          targetEntityId: personId,
          targetTable: "persons",
          createdByBatchId: batchId,
          createdTargetInBatch: true,
          lastSeenBatchId: batchId,
          rowFingerprint: p.rowFingerprint,
          resolutionStatus: "active",
          legacyMetadata: meta,
        },
        {
          organizationId,
          sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
          entityType: "staff_member",
          legacyId: p.legacyId,
          idKind: "official_id",
          sourceDataset: "professionals_removed",
          sourceIdField: "Pes_Codigo",
          targetEntityId: staffMemberId,
          targetTable: "staff_members",
          createdByBatchId: batchId,
          createdTargetInBatch: true,
          lastSeenBatchId: batchId,
          rowFingerprint: p.rowFingerprint,
          resolutionStatus: "active",
          legacyMetadata: meta,
        },
        {
          organizationId,
          sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
          entityType: "professional_profile",
          legacyId: p.legacyId,
          idKind: "official_id",
          sourceDataset: "professionals_removed",
          sourceIdField: "Pes_Codigo",
          targetEntityId: profProfileId,
          targetTable: "professional_profiles",
          createdByBatchId: batchId,
          createdTargetInBatch: true,
          lastSeenBatchId: batchId,
          rowFingerprint: p.rowFingerprint,
          resolutionStatus: "active",
          legacyMetadata: meta,
        },
      );
      loaded.professionalByLegacyId.set(p.legacyId, profProfileId);
    }

    // 3) Serviços removidos descobertos no histórico (inativos, não agendáveis)
    for (const s of plan.servicesRemoved) {
      if (loaded.serviceByLegacyId.has(s.legacyId)) {
        reusedExisting.services += 1;
        continue;
      }
      const serviceId = crypto.randomUUID();
      servicesToInsert.push({
        id: serviceId,
        organizationId,
        name: s.name,
        nameNormalized: s.nameNormalized,
        durationMinutes: s.durationMinutes,
        priceCents: s.priceCents,
        bookable: false,
        status: "inactive",
        createdByUserId: actorUserId,
        updatedByUserId: actorUserId,
        createdAt: now,
        updatedAt: now,
        inactivatedAt: now,
      });
      mappingsToInsert.push({
        organizationId,
        sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
        entityType: "service",
        legacyId: s.legacyId,
        idKind: "official_id",
        sourceDataset: "services_removed_from_history",
        sourceIdField: "CodSerPro",
        targetEntityId: serviceId,
        targetTable: "services",
        createdByBatchId: batchId,
        createdTargetInBatch: true,
        lastSeenBatchId: batchId,
        rowFingerprint: s.rowFingerprint,
        resolutionStatus: "active",
        legacyMetadata: s.legacyMetadata,
      });
      loaded.serviceByLegacyId.set(s.legacyId, serviceId);
    }

    // 4) Produtos oficiais + removidos do histórico (ZERO stock_movements)
    for (const prod of plan.products) {
      if (loaded.productByLegacyId.has(prod.legacyId)) {
        reusedExisting.products += 1;
        continue;
      }
      const productId = crypto.randomUUID();
      productsToInsert.push({
        id: productId,
        organizationId,
        brand: prod.brand,
        name: prod.name,
        nameNormalized: prod.nameNormalized,
        purpose: "resale",
        stockUnit: prod.stockUnit,
        consumptionUnit: prod.consumptionUnit,
        conversionFactorMilli: 1000,
        referenceCostCents: 0,
        priceCents: prod.priceCents,
        status: prod.status,
        createdByUserId: actorUserId,
        updatedByUserId: actorUserId,
        createdAt: now,
        updatedAt: now,
        inactivatedAt: prod.status === "inactive" ? now : null,
      });
      mappingsToInsert.push({
        organizationId,
        sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
        entityType: "product",
        legacyId: prod.legacyId,
        idKind: "official_id",
        sourceDataset: prod.sourceDataset,
        sourceIdField:
          prod.sourceDataset === "products_catalog" ? "Codigo" : "CodSerPro",
        targetEntityId: productId,
        targetTable: "products",
        createdByBatchId: batchId,
        createdTargetInBatch: true,
        lastSeenBatchId: batchId,
        rowFingerprint: prod.rowFingerprint,
        resolutionStatus: "active",
        legacyMetadata: prod.legacyMetadata,
      });
      loaded.productByLegacyId.set(prod.legacyId, productId);
    }

    // 5) Meios de pagamento base (reutiliza existentes se já configurados na unidade)
    for (const spec of plan.paymentMethods) {
      if (existingPmMappedSlugs.has(spec.legacyId)) {
        reusedExisting.paymentMethods += 1;
        continue;
      }
      const existingPm = matchFallbackPaymentMethod(
        spec.legacyKey,
        loaded.allPaymentMethodsInLocation,
      );
      const pmFp = crypto
        .createHash("sha256")
        .update(JSON.stringify({ legacyId: spec.legacyId, methodType: spec.methodType }))
        .digest("hex");

      if (existingPm) {
        reusedExisting.paymentMethods += 1;
        mappingsToInsert.push({
          organizationId,
          sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
          entityType: "payment_method",
          legacyId: spec.legacyId,
          idKind: "official_id",
          sourceDataset: "payment_methods_base",
          sourceIdField: "legacyKey",
          targetEntityId: existingPm.id,
          targetTable: "payment_methods",
          createdByBatchId: batchId,
          createdTargetInBatch: false,
          lastSeenBatchId: batchId,
          rowFingerprint: pmFp,
          resolutionStatus: "linked_alias",
          legacyMetadata: { reusedExistingOperationalMethod: true },
        });
        continue;
      }

      const pmId = crypto.randomUUID();
      paymentMethodsToInsert.push({
        id: pmId,
        organizationId,
        locationId,
        name: spec.name,
        methodType: spec.methodType,
        destinationLabel: spec.destinationLabel,
        acceptsCardBrand: spec.acceptsCardBrand,
        maxInstallments: spec.maxInstallments,
        status: spec.status,
        sortOrder: spec.sortOrder,
        createdByUserId: actorUserId,
        updatedByUserId: actorUserId,
        createdAt: now,
        updatedAt: now,
        inactivatedAt: spec.status === "inactive" ? now : null,
      });
      mappingsToInsert.push({
        organizationId,
        sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
        entityType: "payment_method",
        legacyId: spec.legacyId,
        idKind: "official_id",
        sourceDataset: "payment_methods_base",
        sourceIdField: "legacyKey",
        targetEntityId: pmId,
        targetTable: "payment_methods",
        createdByBatchId: batchId,
        createdTargetInBatch: true,
        lastSeenBatchId: batchId,
        rowFingerprint: pmFp,
        resolutionStatus: "active",
        legacyMetadata: { legacyKey: spec.legacyKey },
      });
    }

    // Inserções em massa (chunks de 250) respeitando ordem de FKs
    for (const chunk of chunkArray(personsToInsert)) {
      await tx.insert(persons).values(chunk);
    }
    for (const chunk of chunkArray(customersToInsert)) {
      await tx.insert(customerProfiles).values(chunk);
    }
    for (const chunk of chunkArray(staffToInsert)) {
      await tx.insert(staffMembers).values(chunk);
    }
    for (const chunk of chunkArray(staffLinksToInsert)) {
      await tx.insert(staffLocationLinks).values(chunk);
    }
    for (const chunk of chunkArray(profsToInsert)) {
      await tx.insert(professionalProfiles).values(chunk);
    }
    for (const chunk of chunkArray(servicesToInsert)) {
      await tx.insert(services).values(chunk);
    }
    if (hooks?._testInjectFailureAfterTable === "services") {
      throw new DomainError(
        "CONFLICT",
        "Falha sintética injetada após services para teste de atomicidade R2.",
      );
    }
    for (const chunk of chunkArray(productsToInsert)) {
      await tx.insert(products).values(chunk);
    }
    if (hooks?._testInjectFailureAfterTable === "products") {
      throw new DomainError(
        "CONFLICT",
        "Falha sintética injetada após products para teste de atomicidade R2.",
      );
    }
    for (const chunk of chunkArray(paymentMethodsToInsert)) {
      await tx.insert(paymentMethods).values(chunk);
    }
    for (const chunk of chunkArray(mappingsToInsert)) {
      await tx.insert(legacyEntityMappings).values(chunk);
    }

    const created = {
      customersRemoved: customersToInsert.length,
      professionalsRemoved: profsToInsert.length,
      servicesRemoved: servicesToInsert.length,
      products: productsToInsert.length,
      paymentMethods: paymentMethodsToInsert.length,
      mappings: mappingsToInsert.length,
    };

    await tx
      .update(legacyMigrationBatches)
      .set({
        status: "applied",
        appliedAt: now,
        appliedByUserId: actorUserId,
        updatedAt: now,
        summary: {
          ...plan.summary,
          created,
          reusedExisting,
          skippedConflicts,
        },
      })
      .where(
        and(
          eq(legacyMigrationBatches.organizationId, organizationId),
          eq(legacyMigrationBatches.id, batchId),
        ),
      );

    if (hooks?.verifyPostWriteInsideTx) {
      const postCounts = await loadBaselineCountsFor05B(
        tx,
        organizationId,
        locationId,
      );
      hooks.verifyPostWriteInsideTx({
        preCounts: preCounts!,
        postCounts,
        created,
        reusedExisting,
      });
    }

    if (hooks?.recordAudit) {
      await insert05BAuditEvent(tx, {
        organizationId,
        locationId,
        actorUserId,
        action: "migration.batch_applied",
        targetType: "legacy_migration_batch",
        targetId: batchId,
        outcome: "succeeded",
        metadata: {
          wave: "05a_r2",
          deduplicated: false,
          manifestChecksum: plan.manifestChecksum,
          customersRemovedCreated: created.customersRemoved,
          customersReused: reusedExisting.customers,
          professionalsRemovedCreated: created.professionalsRemoved,
          professionalsReused: reusedExisting.professionals,
          servicesRemovedCreated: created.servicesRemoved,
          productsCreated: created.products,
          paymentMethodsCreated: created.paymentMethods,
          mappingsCreated: created.mappings,
          ...(hooks.extraAuditMetadata ?? {}),
        },
      });
    }

    return {
      batchId,
      status: "applied",
      deduplicated: false,
      created,
      reusedExisting,
      skippedConflicts,
      summary: plan.summary,
    };
  });
}

export type ExecuteApplyHistory05BHooks = {
  extraOptionsSnapshot?: Record<string, unknown>;
  extraAuditMetadata?: Record<string, unknown>;
  recordAudit?: boolean;
  validateInsideLock?: (ctx: {
    tx: DbOrTx;
    loaded: ExistingTenantIdsFor05B;
    baselineCounts: BaselineCounts05B;
    alreadyAppliedBatchId: string | null;
  }) => void | Promise<void>;
  verifyPostWriteInsideTx?: (ctx: {
    preCounts: BaselineCounts05B;
    postCounts: BaselineCounts05B;
    created: ApplyHistory05BResult["created"];
  }) => void;
  _testInjectFailureAfterTable?: "commands" | "command_items";
};

/**
 * Executa a Onda 3 (05B Histórico Integral ou 05C Delta) em transação única e chunked:
 * - Valida 100% dos pré-requisitos (fail-closed) antes de qualquer escrita;
 * - Aloca faixa contígua de `command_number` em `location_command_counters`;
 * - Insere `commands`, `command_items`, `command_payments`, `commission_entries` e `legacy_fiscal_documents`;
 * - ZERO escritas em `fiscal_documents`, `fiscal_jobs`, `stock_movements`, `cash_sessions`,
 *   `ledger_entries`, `receivables` ou `commission_payouts`.
 */
export async function executeApplyHistory05B(params: {
  db: Database;
  organizationId: string;
  locationId: string;
  actorUserId?: string | null;
  plan: Analyzed05BPlan;
  hooks?: ExecuteApplyHistory05BHooks;
}): Promise<ApplyHistory05BResult> {
  const { db, organizationId, locationId, plan, hooks } = params;
  const actorUserId = params.actorUserId ?? null;

  return db.transaction(async (tx) => {
    await acquireOrganization05BLock(tx, organizationId);
    await assertNoOperationalCutoverOverlap(tx,organizationId,plan);

    const [existingBatch] = await tx
      .select({
        id: legacyMigrationBatches.id,
        status: legacyMigrationBatches.status,
      })
      .from(legacyMigrationBatches)
      .where(
        and(
          eq(legacyMigrationBatches.organizationId, organizationId),
          eq(legacyMigrationBatches.sourceSystem, MIGRATION_05B_SOURCE_SYSTEM),
          eq(legacyMigrationBatches.batchKind, plan.batchKind),
          eq(legacyMigrationBatches.manifestChecksum, plan.manifestChecksum),
          inArray(legacyMigrationBatches.status, ["applying", "applied"]),
        ),
      )
      .limit(1);

    if (existingBatch?.status === "applying") {
      throw new DomainError(
        "CONFLICT",
        "Já existe uma importação 05B em andamento com o mesmo manifesto.",
      );
    }

    const loaded = await loadTenantIdsInternal(tx, organizationId, locationId);
    const preCounts =
      hooks?.validateInsideLock || hooks?.verifyPostWriteInsideTx
        ? await loadBaselineCountsFor05B(tx, organizationId, locationId)
        : null;

    if (hooks?.validateInsideLock) {
      await hooks.validateInsideLock({
        tx,
        loaded,
        baselineCounts: preCounts!,
        alreadyAppliedBatchId: existingBatch?.id ?? null,
      });
    }

    if (existingBatch) {
      if (hooks?.recordAudit) {
        await insert05BAuditEvent(tx, {
          organizationId,
          locationId,
          actorUserId,
          action: "migration.batch_applied",
          targetType: "legacy_migration_batch",
          targetId: existingBatch.id,
          outcome: "succeeded",
          metadata: {
            wave: "05b",
            batchKind: plan.batchKind,
            deduplicated: true,
            manifestChecksum: plan.manifestChecksum,
            ...(hooks.extraAuditMetadata ?? {}),
          },
        });
      }
      return {
        batchId: existingBatch.id,
        status: "applied",
        deduplicated: true,
        missingPrerequisites: {
          missingCustomerIds: 0,
          missingConsumerProfessionalIds: 0,
          missingItemProfessionalIds: 0,
          missingServiceIds: 0,
          missingProductIds: 0,
          missingPaymentMethodKeys: [],
        },
        created: {
          commands: 0,
          commandItems: 0,
          commandPayments: 0,
          commissionEntries: 0,
          stagedUnmatchedCommissions: 0,
          legacyFiscalDocuments: 0,
          mappings: 0,
        },
        skippedExisting: {
          commands: 0,
          commandItems: 0,
          commandPayments: 0,
          commissionEntries: 0,
          legacyFiscalDocuments: 0,
        },
        commandNumberRange: { first: null, last: null },
        summary: plan.summary,
      };
    }

    // Carrega comandas legadas já importadas nesta organização (permite delta idempotente)
    const existingCmdRows = await tx
      .select({
        id: commands.id,
        legacyCommandCode: commands.legacyCommandCode,
        commandNumber: commands.commandNumber,
      })
      .from(commands)
      .where(
        and(
          eq(commands.organizationId, organizationId),
          isNotNull(commands.legacyCommandCode),
        ),
      );
    const commandIdByLegacyCode = new Map<string, string>();
    const commandNumberByLegacyCode = new Map<string, number>();
    for (const row of existingCmdRows) {
      if (!row.legacyCommandCode) continue;
      commandIdByLegacyCode.set(row.legacyCommandCode, row.id);
      commandNumberByLegacyCode.set(row.legacyCommandCode, row.commandNumber);
    }

    // Carrega mapeamentos existentes das entidades 05B
    const existing05BMappings = await tx
      .select({
        entityType: legacyEntityMappings.entityType,
        legacyId: legacyEntityMappings.legacyId,
        targetEntityId: legacyEntityMappings.targetEntityId,
      })
      .from(legacyEntityMappings)
      .where(
        and(
          eq(legacyEntityMappings.organizationId, organizationId),
          eq(legacyEntityMappings.sourceSystem, MIGRATION_05B_SOURCE_SYSTEM),
          ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
          inArray(legacyEntityMappings.entityType, [
            "command_item",
            "command_payment",
            "commission_entry",
            "legacy_fiscal_document",
          ]),
        ),
      );

    const existingItemMap = new Map<string, string>();
    const existingPaymentKeys = new Set<string>();
    const existingCommissionKeys = new Set<string>();
    const existingFiscalMappingKeys = new Set<string>();

    for (const row of existing05BMappings) {
      if (row.entityType === "command_item" && row.targetEntityId) {
        existingItemMap.set(row.legacyId, row.targetEntityId);
      } else if (row.entityType === "command_payment") {
        existingPaymentKeys.add(row.legacyId);
      } else if (row.entityType === "commission_entry") {
        existingCommissionKeys.add(row.legacyId);
      } else if (row.entityType === "legacy_fiscal_document") {
        existingFiscalMappingKeys.add(row.legacyId);
      }
    }

    const existingFiscalRows = await tx
      .select({ legacyDocumentKey: legacyFiscalDocuments.legacyDocumentKey })
      .from(legacyFiscalDocuments)
      .where(
        and(
          eq(legacyFiscalDocuments.organizationId, organizationId),
          eq(legacyFiscalDocuments.sourceSystem, MIGRATION_05B_SOURCE_SYSTEM),
        ),
      );
    const existingFiscalKeys = new Set(existingFiscalRows.map((r) => r.legacyDocumentKey));

    // Carrega command_item_ids que já possuem commission_entry original (previne colisão unique)
    const existingOrigCommRows = await tx
      .select({ commandItemId: commissionEntries.commandItemId })
      .from(commissionEntries)
      .where(
        and(
          eq(commissionEntries.organizationId, organizationId),
          eq(commissionEntries.entryKind, "original"),
        ),
      );
    const usedCommissionCommandItemIds = new Set(
      existingOrigCommRows.map((r) => r.commandItemId),
    );

    // Índice auxiliar por nome normalizado de profissional (apenas fallback em comissão de produto sem código)
    const profNameRows = await tx
      .select({
        id: professionalProfiles.id,
        displayName: professionalProfiles.displayName,
        fullNameNormalized: persons.fullNameNormalized,
      })
      .from(professionalProfiles)
      .innerJoin(
        persons,
        and(
          eq(persons.organizationId, professionalProfiles.organizationId),
          eq(persons.id, professionalProfiles.personId),
        ),
      )
      .where(eq(professionalProfiles.organizationId, organizationId));
    const profByNormalizedName = new Map<string, string>();
    for (const r of profNameRows) {
      profByNormalizedName.set(r.fullNameNormalized, r.id);
      profByNormalizedName.set(normalizeSearchText(r.displayName), r.id);
    }

    // -----------------------------------------------------------------------
    // VALIDAÇÃO FAIL-CLOSED DE PRÉ-REQUISITOS ANTES DE QUALQUER ESCRITA
    // -----------------------------------------------------------------------
    const missingCustomerIds = new Set<string>();
    const missingConsumerProfIds = new Set<string>();
    const missingItemProfIds = new Set<string>();
    const missingServiceIds = new Set<string>();
    const missingProductIds = new Set<string>();
    const missingPaymentMethodKeys = new Set<LegacyPaymentMethodKey>();

    const newCommands = plan.commands.filter(
      (c) => !commandIdByLegacyCode.has(c.legacyCommandCode),
    );
    const includedCommandCodes = new Set(plan.commands.map((c) => c.legacyCommandCode));

    for (const c of newCommands) {
      if (c.commandKind === "customer") {
        if (c.legacyCustomerId && !loaded.customerByLegacyId.has(c.legacyCustomerId)) {
          missingCustomerIds.add(c.legacyCustomerId);
        }
      } else {
        if (
          !c.legacyConsumerProfessionalId ||
          !loaded.professionalByLegacyId.has(c.legacyConsumerProfessionalId)
        ) {
          missingConsumerProfIds.add(c.legacyConsumerProfessionalId ?? "empty");
        }
      }

      for (const it of c.items) {
        if (it.itemType === "service") {
          if (!loaded.serviceByLegacyId.has(it.legacyServiceOrProductId)) {
            missingServiceIds.add(it.legacyServiceOrProductId);
          }
          if (
            !it.legacyProfessionalId ||
            !loaded.professionalByLegacyId.has(it.legacyProfessionalId)
          ) {
            missingItemProfIds.add(it.legacyProfessionalId ?? "empty");
          }
        } else {
          if (!loaded.productByLegacyId.has(it.legacyServiceOrProductId)) {
            missingProductIds.add(it.legacyServiceOrProductId);
          }
          if (
            it.legacyProfessionalId &&
            !loaded.professionalByLegacyId.has(it.legacyProfessionalId)
          ) {
            missingItemProfIds.add(it.legacyProfessionalId);
          }
        }
      }
    }

    for (const pay of plan.payments) {
      if (
        !includedCommandCodes.has(pay.legacyCommandCode) &&
        !commandIdByLegacyCode.has(pay.legacyCommandCode)
      ) {
        continue;
      }
      if (!loaded.paymentMethodByKey.has(pay.paymentMethodKey)) {
        missingPaymentMethodKeys.add(pay.paymentMethodKey);
      }
    }

    if (
      missingCustomerIds.size > 0 ||
      missingConsumerProfIds.size > 0 ||
      missingItemProfIds.size > 0 ||
      missingServiceIds.size > 0 ||
      missingProductIds.size > 0 ||
      missingPaymentMethodKeys.size > 0
    ) {
      throw new DomainError(
        "CONFLICT",
        `Pré-requisitos ausentes para importação 05B (execute 05A + 05A-R2 antes): ` +
          `clientes=${missingCustomerIds.size}, ` +
          `profissionais_consumo=${missingConsumerProfIds.size}, ` +
          `profissionais_itens=${missingItemProfIds.size}, ` +
          `servicos=${missingServiceIds.size}, ` +
          `produtos=${missingProductIds.size}, ` +
          `meios_pagamento=[${[...missingPaymentMethodKeys].join(",")}].`,
      );
    }

    const now = new Date();
    const [batch] = await tx
      .insert(legacyMigrationBatches)
      .values({
        organizationId,
        locationId,
        sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
        batchKind: plan.batchKind,
        mode: "apply",
        status: "applying",
        parserVersion: plan.parserVersion,
        manifestChecksum: plan.manifestChecksum,
        sourceFilesMetadata: plan.sourceFiles,
        summary: plan.summary as Record<string, unknown>,
        optionsSnapshot: {
          includeOpen: plan.summary.includeOpen,
          includeDeniedFiscal: plan.summary.includeDeniedFiscal,
          monthsProcessed: plan.summary.monthsProcessed,
          ...(hooks?.extraOptionsSnapshot ?? {}),
        },
        createdByUserId: actorUserId,
      })
      .returning({ id: legacyMigrationBatches.id });
    const batchId = batch!.id;

    // -----------------------------------------------------------------------
    // ALOCAÇÃO ATÔMICA DE FAIXA DE command_number EM location_command_counters
    // -----------------------------------------------------------------------
    let firstCommandNumber: number | null = null;
    let lastCommandNumber: number | null = null;

    if (newCommands.length > 0) {
      await tx
        .insert(locationCommandCounters)
        .values({ organizationId, locationId, lastNumber: 0 })
        .onConflictDoNothing();

      const [counterRow] = await tx
        .select({ lastNumber: locationCommandCounters.lastNumber })
        .from(locationCommandCounters)
        .where(
          and(
            eq(locationCommandCounters.organizationId, organizationId),
            eq(locationCommandCounters.locationId, locationId),
          ),
        )
        .for("update")
        .limit(1);

      const [maxCmdRow] = await tx
        .select({
          maxNum: sql<number>`COALESCE(MAX(${commands.commandNumber}), 0)::int`,
        })
        .from(commands)
        .where(
          and(
            eq(commands.organizationId, organizationId),
            eq(commands.locationId, locationId),
          ),
        );

      const baseNumber = Math.max(counterRow?.lastNumber ?? 0, maxCmdRow?.maxNum ?? 0);
      firstCommandNumber = baseNumber + 1;
      lastCommandNumber = baseNumber + newCommands.length;

      await tx
        .update(locationCommandCounters)
        .set({ lastNumber: lastCommandNumber, updatedAt: now })
        .where(
          and(
            eq(locationCommandCounters.organizationId, organizationId),
            eq(locationCommandCounters.locationId, locationId),
          ),
        );
    }

    const skippedExisting = {
      commands: plan.commands.length - newCommands.length,
      commandItems: 0,
      commandPayments: 0,
      commissionEntries: 0,
      legacyFiscalDocuments: 0,
    };

    const commandsToInsert: Array<typeof commands.$inferInsert> = [];
    const itemsToInsert: Array<typeof commandItems.$inferInsert> = [];
    const paymentsToInsert: Array<typeof commandPayments.$inferInsert> = [];
    const commissionsToInsert: Array<typeof commissionEntries.$inferInsert> = [];
    const fiscalToInsert: Array<typeof legacyFiscalDocuments.$inferInsert> = [];
    const mappingsToInsert: Array<typeof legacyEntityMappings.$inferInsert> = [];
    const stagingToInsert: Array<typeof legacyStagingRecords.$inferInsert> = [];

    type InsertedItemMeta = {
      id: string;
      commandId: string;
      commandNumber: number;
      serviceId: string | null;
      professionalProfileId: string | null;
      rawProfCode: string | null;
      descriptionSnapshot: string;
      professionalNameSnapshot: string | null;
      quantity: number;
      grossAmountCents: number;
      discountCents: number;
    };
    const itemInfoByLegacyItemId = new Map<string, InsertedItemMeta>();

    // 1) Preparar commands + command_items
    newCommands.forEach((c, idx) => {
      const commandId = crypto.randomUUID();
      const commandNumber = (firstCommandNumber ?? 1) + idx;
      commandIdByLegacyCode.set(c.legacyCommandCode, commandId);
      commandNumberByLegacyCode.set(c.legacyCommandCode, commandNumber);

      const customerProfileId =
        c.commandKind === "customer" && c.legacyCustomerId
          ? (loaded.customerByLegacyId.get(c.legacyCustomerId) ?? null)
          : null;
      const consumerProfessionalProfileId =
        c.commandKind === "professional_consumption" && c.legacyConsumerProfessionalId
          ? (loaded.professionalByLegacyId.get(c.legacyConsumerProfessionalId) ?? null)
          : null;

      const openedAt = new Date(c.openedAtUtc);
      const closedAt = c.closedAtUtc ? new Date(c.closedAtUtc) : null;
      const cancelledAt = c.cancelledAtUtc ? new Date(c.cancelledAtUtc) : null;
      const updatedAt = closedAt ?? cancelledAt ?? openedAt;

      commandsToInsert.push({
        id: commandId,
        organizationId,
        locationId,
        commandNumber,
        commandKind: c.commandKind,
        customerProfileId,
        consumerProfessionalProfileId,
        isLegacyImport: true,
        legacyCommandCode: c.legacyCommandCode,
        originType: c.originType,
        status: c.status,
        financialStatus: c.financialStatus,
        openedAt,
        closedAt,
        cancelledAt,
        openedByUserId: actorUserId,
        closedByUserId: c.status === "closed" ? actorUserId : null,
        cancelledByUserId: c.status === "cancelled" ? actorUserId : null,
        cancellationReason: c.cancellationReason,
        globalDiscountCents: c.globalDiscountCents,
        globalDiscountReason: c.globalDiscountReason,
        globalSurchargeCents: c.globalSurchargeCents,
        globalSurchargeReason: c.globalSurchargeReason,
        subtotalServicesCents: c.subtotalServicesCents,
        subtotalProductsCents: c.subtotalProductsCents,
        subtotalTipsCents: c.subtotalTipsCents,
        itemDiscountsCents: c.itemDiscountsCents,
        grossSubtotalCents: c.grossSubtotalCents,
        totalDiscountCents: c.totalDiscountCents,
        netTotalCents: c.netTotalCents,
        notes: c.notes,
        createdAt: openedAt,
        updatedAt,
      });

      mappingsToInsert.push({
        organizationId,
        sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
        entityType: "command",
        legacyId: c.legacyCommandCode,
        idKind: "official_id",
        sourceDataset:
          c.commandKind === "customer"
            ? "commands_customers"
            : "commands_professionals",
        sourceIdField: "Codigo",
        targetEntityId: commandId,
        targetTable: "commands",
        createdByBatchId: batchId,
        createdTargetInBatch: true,
        lastSeenBatchId: batchId,
        rowFingerprint: c.rowFingerprint,
        resolutionStatus: "active",
        legacyMetadata: c.legacyMetadata,
      });

      for (const it of c.items) {
        if (existingItemMap.has(it.legacyItemId)) {
          skippedExisting.commandItems += 1;
          continue;
        }
        const itemId = crypto.randomUUID();
        const serviceId =
          it.itemType === "service"
            ? (loaded.serviceByLegacyId.get(it.legacyServiceOrProductId) ?? null)
            : null;
        const productId =
          it.itemType === "product"
            ? (loaded.productByLegacyId.get(it.legacyServiceOrProductId) ?? null)
            : null;
        const profId = it.legacyProfessionalId
          ? (loaded.professionalByLegacyId.get(it.legacyProfessionalId) ?? null)
          : null;
        const itemTs = it.occurredAtUtc ? new Date(it.occurredAtUtc) : openedAt;

        itemsToInsert.push({
          id: itemId,
          organizationId,
          locationId,
          commandId,
          itemType: it.itemType,
          originType: "manual",
          status: "active",
          appointmentId: null,
          appointmentLinkActive: false,
          serviceId,
          productId,
          professionalProfileId: profId,
          descriptionSnapshot: it.descriptionSnapshot,
          professionalNameSnapshot: it.professionalNameSnapshot,
          quantity: it.quantity,
          catalogUnitPriceCents: it.catalogUnitPriceCents,
          unitPriceCents: it.unitPriceCents,
          grossAmountCents: it.grossAmountCents,
          discountCents: it.discountCents,
          discountReason: it.discountReason,
          netAmountCents: it.netAmountCents,
          servicePerformed: c.status !== "cancelled",
          createdByUserId: actorUserId,
          updatedByUserId: actorUserId,
          createdAt: itemTs,
          updatedAt: itemTs,
        });

        mappingsToInsert.push({
          organizationId,
          sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
          entityType: "command_item",
          legacyId: it.legacyItemId,
          idKind: "official_id",
          sourceDataset: "command_items",
          sourceIdField: "CodItem",
          targetEntityId: itemId,
          targetTable: "command_items",
          createdByBatchId: batchId,
          createdTargetInBatch: true,
          lastSeenBatchId: batchId,
          rowFingerprint: it.rowFingerprint,
          resolutionStatus: "active",
          legacyMetadata: it.legacyMetadata,
        });

        const rawProfCode =
          typeof it.legacyMetadata.legacyRawProfissionalCodigo === "string"
            ? it.legacyMetadata.legacyRawProfissionalCodigo
            : null;
        itemInfoByLegacyItemId.set(it.legacyItemId, {
          id: itemId,
          commandId,
          commandNumber,
          serviceId,
          professionalProfileId: profId,
          rawProfCode,
          descriptionSnapshot: it.descriptionSnapshot,
          professionalNameSnapshot: it.professionalNameSnapshot,
          quantity: it.quantity,
          grossAmountCents: it.grossAmountCents,
          discountCents: it.discountCents,
        });
      }
    });

    // Se algum comando já existia no DB (delta), carrega seus command_items mapeados para vincular comissões/pagamentos novos
    if (skippedExisting.commands > 0 && existingItemMap.size > 0) {
      const existingIds = [...existingItemMap.values()];
      const legacyIdByDbItemId = new Map<string, string>();
      for (const [legId, dbId] of existingItemMap.entries()) {
        legacyIdByDbItemId.set(dbId, legId);
      }
      for (const idChunk of chunkArray(existingIds, 500)) {
        const dbItems = await tx
          .select({
            id: commandItems.id,
            commandId: commandItems.commandId,
            commandNumber: commands.commandNumber,
            serviceId: commandItems.serviceId,
            professionalProfileId: commandItems.professionalProfileId,
            descriptionSnapshot: commandItems.descriptionSnapshot,
            professionalNameSnapshot: commandItems.professionalNameSnapshot,
            quantity: commandItems.quantity,
            grossAmountCents: commandItems.grossAmountCents,
            discountCents: commandItems.discountCents,
          })
          .from(commandItems)
          .innerJoin(
            commands,
            and(
              eq(commands.organizationId, commandItems.organizationId),
              eq(commands.id, commandItems.commandId),
            ),
          )
          .where(
            and(
              eq(commandItems.organizationId, organizationId),
              inArray(commandItems.id, idChunk),
            ),
          );
        for (const row of dbItems) {
          const legId = legacyIdByDbItemId.get(row.id);
          if (!legId || itemInfoByLegacyItemId.has(legId)) continue;
          itemInfoByLegacyItemId.set(legId, {
            ...row,
            rawProfCode: null,
          });
        }
      }
    }

    // 2) Preparar command_payments (status confirmed, zero caixa/ledger/recebíveis!)
    for (const pay of plan.payments) {
      if (existingPaymentKeys.has(pay.legacyPaymentKey)) {
        skippedExisting.commandPayments += 1;
        continue;
      }
      const commandId = commandIdByLegacyCode.get(pay.legacyCommandCode);
      if (!commandId) continue;

      const pmId = loaded.paymentMethodByKey.get(pay.paymentMethodKey)!;
      const pmInfo = loaded.paymentMethodInfoById.get(pmId)!;
      const cardBrand =
        pmInfo.methodType === "debit_card" || pmInfo.methodType === "credit_card"
          ? pay.cardBrand
          : null;

      const paymentId = crypto.randomUUID();
      paymentsToInsert.push({
        id: paymentId,
        organizationId,
        locationId,
        commandId,
        paymentMethodId: pmId,
        methodNameSnapshot: pmInfo.name,
        methodTypeSnapshot: pmInfo.methodType,
        destinationLabelSnapshot: pmInfo.destinationLabel,
        cardBrand,
        installmentsCount: 1,
        appliedAmountCents: pay.appliedAmountCents,
        tenderedAmountCents: pay.appliedAmountCents,
        changeCents: 0,
        feeBpsSnapshot: pay.feeBpsSnapshot,
        feeAmountCents: pay.feeAmountCents,
        netAmountCents: pay.netAmountCents,
        settlementDaysSnapshot: 0,
        expectedSettlementDate: pay.movementDateIso,
        isCreditReceivable: false,
        status: "confirmed",
        recordedByUserId: actorUserId,
        notes:
          pay.methodLabelRaw && pay.methodLabelRaw !== pmInfo.name
            ? `Legado: ${pay.methodLabelRaw}`
            : null,
      });

      mappingsToInsert.push({
        organizationId,
        sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
        entityType: "command_payment",
        legacyId: pay.legacyPaymentKey,
        idKind: "official_id",
        sourceDataset: "command_payments",
        sourceIdField: "legacyPaymentKey",
        targetEntityId: paymentId,
        targetTable: "command_payments",
        createdByBatchId: batchId,
        createdTargetInBatch: true,
        lastSeenBatchId: batchId,
        rowFingerprint: pay.rowFingerprint,
        resolutionStatus: "active",
        legacyMetadata: pay.legacyMetadata,
      });
      existingPaymentKeys.add(pay.legacyPaymentKey);
    }

    // 3) Preparar commission_entries (preserva Pago original; Pago=0 -> legacy_pending_reconciliation com due=0!)
    let stagingRowNum = 0;
    for (const comm of plan.commissions) {
      if (existingCommissionKeys.has(comm.legacyCommissionKey)) {
        skippedExisting.commissionEntries += 1;
        continue;
      }
      const commandId = commandIdByLegacyCode.get(comm.legacyCommandCode);
      if (!commandId) continue;

      const itemInfo = comm.matchedLegacyItemId
        ? itemInfoByLegacyItemId.get(comm.matchedLegacyItemId)
        : undefined;

      if (!itemInfo || usedCommissionCommandItemIds.has(itemInfo.id)) {
        stagingRowNum += 1;
        stagingToInsert.push({
          organizationId,
          batchId,
          dataset: "commissions_history",
          entityType: "commission_entry",
          rowNumber: stagingRowNum,
          legacyId: comm.legacyCommissionKey,
          sourceIdField: "legacyCommissionKey",
          rowFingerprint: comm.rowFingerprint,
          classification: "staged_preview_only",
          actionTaken: "staged_only",
          reasonCodes: [
            itemInfo
              ? "duplicate_commission_for_item"
              : "commission_without_command_item",
          ],
          normalizedPayload: {
            legacyCommandCode: comm.legacyCommandCode,
            occurredDateIso: comm.occurredDateIso,
            commissionCents: comm.commissionCents,
            itemValueCents: comm.itemValueCents,
            rateBpsSnapshot: comm.rateBpsSnapshot,
            legacyPaidFlag: comm.legacyPaidFlag,
            matchMode: comm.matchMode,
          },
        });
        continue;
      }

      const resolvedProfId =
        itemInfo.professionalProfileId ??
        (itemInfo.rawProfCode
          ? loaded.professionalByLegacyId.get(itemInfo.rawProfCode)
          : undefined) ??
        profByNormalizedName.get(normalizeSearchText(comm.professionalNameRaw));

      if (!resolvedProfId) {
        stagingRowNum += 1;
        stagingToInsert.push({
          organizationId,
          batchId,
          dataset: "commissions_history",
          entityType: "commission_entry",
          rowNumber: stagingRowNum,
          legacyId: comm.legacyCommissionKey,
          sourceIdField: "legacyCommissionKey",
          rowFingerprint: comm.rowFingerprint,
          classification: "staged_preview_only",
          actionTaken: "staged_only",
          reasonCodes: ["commission_without_resolved_professional"],
          normalizedPayload: {
            legacyCommandCode: comm.legacyCommandCode,
            occurredDateIso: comm.occurredDateIso,
            commissionCents: comm.commissionCents,
            legacyPaidFlag: comm.legacyPaidFlag,
          },
        });
        continue;
      }

      usedCommissionCommandItemIds.add(itemInfo.id);
      const commId = crypto.randomUUID();

      commissionsToInsert.push({
        id: commId,
        organizationId,
        locationId,
        commandId,
        commandItemId: itemInfo.id,
        professionalProfileId: resolvedProfId,
        serviceId: itemInfo.serviceId,
        entryKind: "original",
        payoutId: null,
        commandNumberSnapshot: itemInfo.commandNumber,
        serviceNameSnapshot: itemInfo.descriptionSnapshot,
        professionalNameSnapshot:
          itemInfo.professionalNameSnapshot ?? comm.professionalNameRaw,
        quantitySnapshot: itemInfo.quantity,
        grossServiceCents: itemInfo.grossAmountCents,
        itemDiscountCents: itemInfo.discountCents,
        globalDiscountShareCents: 0,
        paymentFeeShareCents: 0,
        calculationBaseCents: comm.itemValueCents,
        calculationBasePolicy: "net_service",
        ruleId: null,
        ruleScopeSnapshot: "unconfigured",
        ruleKindSnapshot: "percentage",
        rateBpsSnapshot: comm.rateBpsSnapshot,
        fixedCentsSnapshot: null,
        recognitionPolicySnapshot: "on_close",
        unconfigured: false,
        commissionCents: comm.commissionCents,
        forecastCents: 0,
        dueCents: 0,
        status: comm.targetStatus,
        isLegacyImport: true,
        legacyPaidFlag: comm.legacyPaidFlag,
        occurredDate: comm.occurredDateIso,
        closedAt: new Date(comm.closedAtUtc),
        recordedByUserId: actorUserId,
      });

      mappingsToInsert.push({
        organizationId,
        sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
        entityType: "commission_entry",
        legacyId: comm.legacyCommissionKey,
        idKind: "official_id",
        sourceDataset: "commissions_history",
        sourceIdField: "legacyCommissionKey",
        targetEntityId: commId,
        targetTable: "commission_entries",
        createdByBatchId: batchId,
        createdTargetInBatch: true,
        lastSeenBatchId: batchId,
        rowFingerprint: comm.rowFingerprint,
        resolutionStatus: "active",
        legacyMetadata: comm.legacyMetadata,
      });
      existingCommissionKeys.add(comm.legacyCommissionKey);
    }

    // 4) Preparar legacy_fiscal_documents (arquivo histórico isolado — ZERO fiscal_documents/fiscal_jobs!)
    for (const fdoc of plan.fiscalDocuments) {
      if (
        existingFiscalKeys.has(fdoc.legacyDocumentKey) ||
        existingFiscalMappingKeys.has(fdoc.legacyDocumentKey)
      ) {
        skippedExisting.legacyFiscalDocuments += 1;
        continue;
      }

      const fdocId = crypto.randomUUID();
      const commandId = fdoc.legacyCommandCode
        ? (commandIdByLegacyCode.get(fdoc.legacyCommandCode) ?? null)
        : null;

      fiscalToInsert.push({
        id: fdocId,
        organizationId,
        locationId,
        batchId,
        commandId,
        sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
        legacyDocumentKey: fdoc.legacyDocumentKey,
        legacyDocumentNumber: fdoc.legacyDocumentNumber,
        legacyCommandCode: fdoc.legacyCommandCode,
        legacyItemLabel: fdoc.legacyItemLabel,
        documentKind: fdoc.documentKind,
        legacyStatus: fdoc.legacyStatus,
        amountCents: fdoc.amountCents,
        issuedAt: fdoc.issuedAtUtc ? new Date(fdoc.issuedAtUtc) : null,
        cancelledAt: fdoc.cancelledAtUtc ? new Date(fdoc.cancelledAtUtc) : null,
        cancellationReason: fdoc.cancellationReason,
        legacyMetadata: fdoc.legacyMetadata,
      });

      mappingsToInsert.push({
        organizationId,
        sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
        entityType: "legacy_fiscal_document",
        legacyId: fdoc.legacyDocumentKey,
        idKind: "official_id",
        sourceDataset: "fiscal_emissions_history",
        sourceIdField: "legacyDocumentKey",
        targetEntityId: fdocId,
        targetTable: "legacy_fiscal_documents",
        createdByBatchId: batchId,
        createdTargetInBatch: true,
        lastSeenBatchId: batchId,
        rowFingerprint: fdoc.rowFingerprint,
        resolutionStatus: "active",
        legacyMetadata: fdoc.legacyMetadata,
      });
      existingFiscalKeys.add(fdoc.legacyDocumentKey);
    }

    // Inserções em massa (chunks de 250) respeitando ordem de FKs
    for (const chunk of chunkArray(commandsToInsert)) {
      await tx.insert(commands).values(chunk);
    }
    if (hooks?._testInjectFailureAfterTable === "commands") {
      throw new DomainError(
        "CONFLICT",
        "Falha sintética injetada após commands para teste de atomicidade 05B.",
      );
    }
    for (const chunk of chunkArray(itemsToInsert)) {
      await tx.insert(commandItems).values(chunk);
    }
    if (hooks?._testInjectFailureAfterTable === "command_items") {
      throw new DomainError(
        "CONFLICT",
        "Falha sintética injetada após command_items para teste de atomicidade 05B.",
      );
    }
    for (const chunk of chunkArray(paymentsToInsert)) {
      await tx.insert(commandPayments).values(chunk);
    }
    for (const chunk of chunkArray(commissionsToInsert)) {
      await tx.insert(commissionEntries).values(chunk);
    }
    for (const chunk of chunkArray(fiscalToInsert)) {
      await tx.insert(legacyFiscalDocuments).values(chunk);
    }
    for (const chunk of chunkArray(mappingsToInsert)) {
      await tx.insert(legacyEntityMappings).values(chunk);
    }
    for (const chunk of chunkArray(stagingToInsert)) {
      await tx.insert(legacyStagingRecords).values(chunk);
    }

    const created = {
      commands: commandsToInsert.length,
      commandItems: itemsToInsert.length,
      commandPayments: paymentsToInsert.length,
      commissionEntries: commissionsToInsert.length,
      stagedUnmatchedCommissions: stagingToInsert.length,
      legacyFiscalDocuments: fiscalToInsert.length,
      mappings: mappingsToInsert.length,
    };

    await tx
      .update(legacyMigrationBatches)
      .set({
        status: "applied",
        appliedAt: now,
        appliedByUserId: actorUserId,
        updatedAt: now,
        summary: {
          ...plan.summary,
          created,
          skippedExisting,
          commandNumberRange: {
            first: firstCommandNumber,
            last: lastCommandNumber,
          },
        },
      })
      .where(
        and(
          eq(legacyMigrationBatches.organizationId, organizationId),
          eq(legacyMigrationBatches.id, batchId),
        ),
      );

    if (hooks?.verifyPostWriteInsideTx) {
      const postCounts = await loadBaselineCountsFor05B(
        tx,
        organizationId,
        locationId,
      );
      hooks.verifyPostWriteInsideTx({
        preCounts: preCounts!,
        postCounts,
        created,
      });
    }

    if (hooks?.recordAudit) {
      await insert05BAuditEvent(tx, {
        organizationId,
        locationId,
        actorUserId,
        action: "migration.batch_applied",
        targetType: "legacy_migration_batch",
        targetId: batchId,
        outcome: "succeeded",
        metadata: {
          wave: "05b",
          batchKind: plan.batchKind,
          deduplicated: false,
          manifestChecksum: plan.manifestChecksum,
          commandsCreated: created.commands,
          commandItemsCreated: created.commandItems,
          commandPaymentsCreated: created.commandPayments,
          commissionEntriesCreated: created.commissionEntries,
          stagedUnmatchedCommissions: created.stagedUnmatchedCommissions,
          legacyFiscalDocumentsCreated: created.legacyFiscalDocuments,
          mappingsCreated: created.mappings,
          ...(hooks.extraAuditMetadata ?? {}),
        },
      });
    }

    return {
      batchId,
      status: "applied",
      deduplicated: false,
      missingPrerequisites: {
        missingCustomerIds: 0,
        missingConsumerProfessionalIds: 0,
        missingItemProfessionalIds: 0,
        missingServiceIds: 0,
        missingProductIds: 0,
        missingPaymentMethodKeys: [],
      },
      created,
      skippedExisting,
      commandNumberRange: {
        first: firstCommandNumber,
        last: lastCommandNumber,
      },
      summary: plan.summary,
    };
  });
}

async function selectReferencedIds(
  tx: DbOrTx,
  candidates: readonly string[],
  fetchFn: (chunk: string[]) => Promise<Array<{ id: string | null }>>,
): Promise<Set<string>> {
  const referenced = new Set<string>();
  if (candidates.length === 0) return referenced;
  for (const chunk of chunkArray(candidates, 500)) {
    const rows = await fetchFn(chunk);
    for (const r of rows) {
      if (r.id) referenced.add(r.id);
    }
  }
  return referenced;
}

/**
 * Rollback cirúrgico de um lote `base_05a_r2`, `history_05b` ou `delta_05c`:
 * - Apaga somente alvos com `created_target_in_batch = true` no lote informado;
 * - Preserva qualquer entidade que já tenha sido referenciada por operações nativas
 *   pós-virada (nunca apaga comandas novas, agendamentos, estoque, caixa ou NF-e ativa).
 */
export async function executeRollback05B(params: {
  db: Database;
  organizationId: string;
  locationId: string;
  batchId: string;
  actorUserId?: string | null;
  reason: string;
  recordAudit?: boolean;
  extraAuditMetadata?: Record<string, unknown>;
}): Promise<Rollback05BResult> {
  const reason = params.reason.trim();
  if (reason.length < 3) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Motivo de rollback obrigatório (mínimo de 3 caracteres).",
    );
  }

  return params.db.transaction(async (tx) => {
    await acquireOrganization05BLock(tx, params.organizationId);

    const [batch] = await tx
      .select({
        id: legacyMigrationBatches.id,
        batchKind: legacyMigrationBatches.batchKind,
        status: legacyMigrationBatches.status,
      })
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
        "Lote de migração não encontrado para esta organização/unidade.",
      );
    }
    if (batch.status === "rolled_back") {
      throw new DomainError("CONFLICT", "Este lote já foi revertido.");
    }

    const mappings = await tx
      .select({
        id: legacyEntityMappings.id,
        entityType: legacyEntityMappings.entityType,
        targetEntityId: legacyEntityMappings.targetEntityId,
        createdTargetInBatch: legacyEntityMappings.createdTargetInBatch,
      })
      .from(legacyEntityMappings)
      .where(
        and(
          eq(legacyEntityMappings.organizationId, params.organizationId),
          eq(legacyEntityMappings.createdByBatchId, params.batchId),
          ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
        ),
      );

    const byType = new Map<string, string[]>();
    for (const m of mappings) {
      if (!m.createdTargetInBatch || !m.targetEntityId) continue;
      const list = byType.get(m.entityType) ?? [];
      list.push(m.targetEntityId);
      byType.set(m.entityType, list);
    }

    const deleted = {
      legacyFiscalDocuments: 0,
      commissionEntries: 0,
      commandPayments: 0,
      commandItems: 0,
      commands: 0,
      products: 0,
      services: 0,
      paymentMethods: 0,
      professionalProfiles: 0,
      staffLocationLinks: 0,
      staffMembers: 0,
      customerProfiles: 0,
      persons: 0,
    };
    const preservedInUse = {
      persons: 0,
      services: 0,
      products: 0,
      paymentMethods: 0,
      commands: 0,
    };

    const orgId = params.organizationId;

    // 1) legacy_fiscal_documents
    const fdocIds = byType.get("legacy_fiscal_document") ?? [];
    for (const chunk of chunkArray(fdocIds, 500)) {
      const res = await tx
        .delete(legacyFiscalDocuments)
        .where(
          and(
            eq(legacyFiscalDocuments.organizationId, orgId),
            inArray(legacyFiscalDocuments.id, chunk),
          ),
        )
        .returning({ id: legacyFiscalDocuments.id });
      deleted.legacyFiscalDocuments += res.length;
    }

    // 2) commission_entries (somente sem payout operacional vinculado)
    const commIds = byType.get("commission_entry") ?? [];
    for (const chunk of chunkArray(commIds, 500)) {
      const res = await tx
        .delete(commissionEntries)
        .where(
          and(
            eq(commissionEntries.organizationId, orgId),
            inArray(commissionEntries.id, chunk),
            isNull(commissionEntries.payoutId),
          ),
        )
        .returning({ id: commissionEntries.id });
      deleted.commissionEntries += res.length;
    }

    // 3) command_payments (somente sem receivables / ledgerEntries vinculados)
    const payIds = byType.get("command_payment") ?? [];
    if (payIds.length > 0) {
      const usedInReceivables = await selectReferencedIds(tx, payIds, (c) =>
        tx
          .select({ id: receivables.commandPaymentId })
          .from(receivables)
          .where(
            and(
              eq(receivables.organizationId, orgId),
              inArray(receivables.commandPaymentId, c),
            ),
          ),
      );
      const usedInLedger = await selectReferencedIds(tx, payIds, (c) =>
        tx
          .select({ id: ledgerEntries.commandPaymentId })
          .from(ledgerEntries)
          .where(
            and(
              eq(ledgerEntries.organizationId, orgId),
              inArray(ledgerEntries.commandPaymentId, c),
            ),
          ),
      );
      const deletablePays = payIds.filter(
        (id) => !usedInReceivables.has(id) && !usedInLedger.has(id),
      );
      for (const chunk of chunkArray(deletablePays, 500)) {
        const res = await tx
          .delete(commandPayments)
          .where(
            and(
              eq(commandPayments.organizationId, orgId),
              inArray(commandPayments.id, chunk),
            ),
          )
          .returning({ id: commandPayments.id });
        deleted.commandPayments += res.length;
      }
    }

    // 4) command_items (somente sem commission_entries / tip_payout_entries / stock_movements / fiscal_document_items)
    const itemIds = byType.get("command_item") ?? [];
    if (itemIds.length > 0) {
      const uComm = await selectReferencedIds(tx, itemIds, (c) =>
        tx
          .select({ id: commissionEntries.commandItemId })
          .from(commissionEntries)
          .where(
            and(
              eq(commissionEntries.organizationId, orgId),
              inArray(commissionEntries.commandItemId, c),
            ),
          ),
      );
      const uTip = await selectReferencedIds(tx, itemIds, (c) =>
        tx
          .select({ id: tipPayoutEntries.commandItemId })
          .from(tipPayoutEntries)
          .where(
            and(
              eq(tipPayoutEntries.organizationId, orgId),
              inArray(tipPayoutEntries.commandItemId, c),
            ),
          ),
      );
      const uStock = await selectReferencedIds(tx, itemIds, (c) =>
        tx
          .select({ id: stockMovements.commandItemId })
          .from(stockMovements)
          .where(
            and(
              eq(stockMovements.organizationId, orgId),
              inArray(stockMovements.commandItemId, c),
            ),
          ),
      );
      const uFiscItem = await selectReferencedIds(tx, itemIds, (c) =>
        tx
          .select({ id: fiscalDocumentItems.commandItemId })
          .from(fiscalDocumentItems)
          .where(
            and(
              eq(fiscalDocumentItems.organizationId, orgId),
              inArray(fiscalDocumentItems.commandItemId, c),
            ),
          ),
      );
      const deletableItems = itemIds.filter(
        (id) => !uComm.has(id) && !uTip.has(id) && !uStock.has(id) && !uFiscItem.has(id),
      );
      for (const chunk of chunkArray(deletableItems, 500)) {
        const res = await tx
          .delete(commandItems)
          .where(
            and(
              eq(commandItems.organizationId, orgId),
              inArray(commandItems.id, chunk),
            ),
          )
          .returning({ id: commandItems.id });
        deleted.commandItems += res.length;
      }
    }

    // 5) commands (preserva se ainda referenciada por qualquer registro operacional)
    const cmdIds = byType.get("command") ?? [];
    if (cmdIds.length > 0) {
      const uItems = await selectReferencedIds(tx, cmdIds, (c) =>
        tx
          .select({ id: commandItems.commandId })
          .from(commandItems)
          .where(
            and(
              eq(commandItems.organizationId, orgId),
              inArray(commandItems.commandId, c),
            ),
          ),
      );
      const uPays = await selectReferencedIds(tx, cmdIds, (c) =>
        tx
          .select({ id: commandPayments.commandId })
          .from(commandPayments)
          .where(
            and(
              eq(commandPayments.organizationId, orgId),
              inArray(commandPayments.commandId, c),
            ),
          ),
      );
      const uComm = await selectReferencedIds(tx, cmdIds, (c) =>
        tx
          .select({ id: commissionEntries.commandId })
          .from(commissionEntries)
          .where(
            and(
              eq(commissionEntries.organizationId, orgId),
              inArray(commissionEntries.commandId, c),
            ),
          ),
      );
      const uHist = await selectReferencedIds(tx, cmdIds, (c) =>
        tx
          .select({ id: commandHistoryEvents.commandId })
          .from(commandHistoryEvents)
          .where(
            and(
              eq(commandHistoryEvents.organizationId, orgId),
              inArray(commandHistoryEvents.commandId, c),
            ),
          ),
      );
      const uRec = await selectReferencedIds(tx, cmdIds, (c) =>
        tx
          .select({ id: receivables.commandId })
          .from(receivables)
          .where(
            and(
              eq(receivables.organizationId, orgId),
              inArray(receivables.commandId, c),
            ),
          ),
      );
      const uLed = await selectReferencedIds(tx, cmdIds, (c) =>
        tx
          .select({ id: ledgerEntries.commandId })
          .from(ledgerEntries)
          .where(
            and(
              eq(ledgerEntries.organizationId, orgId),
              inArray(ledgerEntries.commandId, c),
            ),
          ),
      );
      const uFDoc = await selectReferencedIds(tx, cmdIds, (c) =>
        tx
          .select({ id: fiscalDocuments.commandId })
          .from(fiscalDocuments)
          .where(
            and(
              eq(fiscalDocuments.organizationId, orgId),
              inArray(fiscalDocuments.commandId, c),
            ),
          ),
      );
      const uFJob = await selectReferencedIds(tx, cmdIds, (c) =>
        tx
          .select({ id: fiscalJobs.commandId })
          .from(fiscalJobs)
          .where(
            and(
              eq(fiscalJobs.organizationId, orgId),
              inArray(fiscalJobs.commandId, c),
            ),
          ),
      );
      const deletableCmds = cmdIds.filter(
        (id) =>
          !uItems.has(id) &&
          !uPays.has(id) &&
          !uComm.has(id) &&
          !uHist.has(id) &&
          !uRec.has(id) &&
          !uLed.has(id) &&
          !uFDoc.has(id) &&
          !uFJob.has(id),
      );
      preservedInUse.commands = cmdIds.length - deletableCmds.length;
      for (const chunk of chunkArray(deletableCmds, 500)) {
        const res = await tx
          .delete(commands)
          .where(
            and(eq(commands.organizationId, orgId), inArray(commands.id, chunk)),
          )
          .returning({ id: commands.id });
        deleted.commands += res.length;
      }
    }

    // 6) products (se criados em lote R2 e sem uso operacional)
    const prodIds = byType.get("product") ?? [];
    if (prodIds.length > 0) {
      const uCI = await selectReferencedIds(tx, prodIds, (c) =>
        tx
          .select({ id: commandItems.productId })
          .from(commandItems)
          .where(
            and(
              eq(commandItems.organizationId, orgId),
              inArray(commandItems.productId, c),
            ),
          ),
      );
      const uStk = await selectReferencedIds(tx, prodIds, (c) =>
        tx
          .select({ id: productLocationStocks.productId })
          .from(productLocationStocks)
          .where(
            and(
              eq(productLocationStocks.organizationId, orgId),
              inArray(productLocationStocks.productId, c),
            ),
          ),
      );
      const uMov = await selectReferencedIds(tx, prodIds, (c) =>
        tx
          .select({ id: stockMovements.productId })
          .from(stockMovements)
          .where(
            and(
              eq(stockMovements.organizationId, orgId),
              inArray(stockMovements.productId, c),
            ),
          ),
      );
      const uCnt = await selectReferencedIds(tx, prodIds, (c) =>
        tx
          .select({ id: inventoryCounts.productId })
          .from(inventoryCounts)
          .where(
            and(
              eq(inventoryCounts.organizationId, orgId),
              inArray(inventoryCounts.productId, c),
            ),
          ),
      );
      const uTpl = await selectReferencedIds(tx, prodIds, (c) =>
        tx
          .select({ id: serviceMaterialTemplates.productId })
          .from(serviceMaterialTemplates)
          .where(
            and(
              eq(serviceMaterialTemplates.organizationId, orgId),
              inArray(serviceMaterialTemplates.productId, c),
            ),
          ),
      );
      const uFP = await selectReferencedIds(tx, prodIds, (c) =>
        tx
          .select({ id: fiscalProductProfiles.productId })
          .from(fiscalProductProfiles)
          .where(
            and(
              eq(fiscalProductProfiles.organizationId, orgId),
              inArray(fiscalProductProfiles.productId, c),
            ),
          ),
      );
      const deletableProds = prodIds.filter(
        (id) =>
          !uCI.has(id) &&
          !uStk.has(id) &&
          !uMov.has(id) &&
          !uCnt.has(id) &&
          !uTpl.has(id) &&
          !uFP.has(id),
      );
      preservedInUse.products = prodIds.length - deletableProds.length;
      for (const chunk of chunkArray(deletableProds, 500)) {
        const res = await tx
          .delete(products)
          .where(
            and(eq(products.organizationId, orgId), inArray(products.id, chunk)),
          )
          .returning({ id: products.id });
        deleted.products += res.length;
      }
    }

    // 7) services (se criados em lote R2 e sem uso)
    const svcIds = byType.get("service") ?? [];
    if (svcIds.length > 0) {
      const uCI = await selectReferencedIds(tx, svcIds, (c) =>
        tx
          .select({ id: commandItems.serviceId })
          .from(commandItems)
          .where(
            and(
              eq(commandItems.organizationId, orgId),
              inArray(commandItems.serviceId, c),
            ),
          ),
      );
      const uAppt = await selectReferencedIds(tx, svcIds, (c) =>
        tx
          .select({ id: appointments.serviceId })
          .from(appointments)
          .where(
            and(
              eq(appointments.organizationId, orgId),
              inArray(appointments.serviceId, c),
            ),
          ),
      );
      const uPS = await selectReferencedIds(tx, svcIds, (c) =>
        tx
          .select({ id: professionalServices.serviceId })
          .from(professionalServices)
          .where(
            and(
              eq(professionalServices.organizationId, orgId),
              inArray(professionalServices.serviceId, c),
            ),
          ),
      );
      const uCR = await selectReferencedIds(tx, svcIds, (c) =>
        tx
          .select({ id: commissionRules.serviceId })
          .from(commissionRules)
          .where(
            and(
              eq(commissionRules.organizationId, orgId),
              inArray(commissionRules.serviceId, c),
            ),
          ),
      );
      const uCE = await selectReferencedIds(tx, svcIds, (c) =>
        tx
          .select({ id: commissionEntries.serviceId })
          .from(commissionEntries)
          .where(
            and(
              eq(commissionEntries.organizationId, orgId),
              inArray(commissionEntries.serviceId, c),
            ),
          ),
      );
      const uSM = await selectReferencedIds(tx, svcIds, (c) =>
        tx
          .select({ id: stockMovements.serviceId })
          .from(stockMovements)
          .where(
            and(
              eq(stockMovements.organizationId, orgId),
              inArray(stockMovements.serviceId, c),
            ),
          ),
      );
      const uTpl = await selectReferencedIds(tx, svcIds, (c) =>
        tx
          .select({ id: serviceMaterialTemplates.serviceId })
          .from(serviceMaterialTemplates)
          .where(
            and(
              eq(serviceMaterialTemplates.organizationId, orgId),
              inArray(serviceMaterialTemplates.serviceId, c),
            ),
          ),
      );
      const uFS = await selectReferencedIds(tx, svcIds, (c) =>
        tx
          .select({ id: fiscalServiceProfiles.serviceId })
          .from(fiscalServiceProfiles)
          .where(
            and(
              eq(fiscalServiceProfiles.organizationId, orgId),
              inArray(fiscalServiceProfiles.serviceId, c),
            ),
          ),
      );
      const deletableSvcs = svcIds.filter(
        (id) =>
          !uCI.has(id) &&
          !uAppt.has(id) &&
          !uPS.has(id) &&
          !uCR.has(id) &&
          !uCE.has(id) &&
          !uSM.has(id) &&
          !uTpl.has(id) &&
          !uFS.has(id),
      );
      preservedInUse.services = svcIds.length - deletableSvcs.length;
      for (const chunk of chunkArray(deletableSvcs, 500)) {
        const res = await tx
          .delete(services)
          .where(
            and(eq(services.organizationId, orgId), inArray(services.id, chunk)),
          )
          .returning({ id: services.id });
        deleted.services += res.length;
      }
    }

    // 8) payment_methods (somente se criados no lote e sem uso em command_payments / rules)
    const pmIds = byType.get("payment_method") ?? [];
    if (pmIds.length > 0) {
      const uCP = await selectReferencedIds(tx, pmIds, (c) =>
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
      const uRules = await selectReferencedIds(tx, pmIds, (c) =>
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
      const deletablePms = pmIds.filter((id) => !uCP.has(id) && !uRules.has(id));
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

    // 9) professional_profiles -> staff_location_links -> staff_members
    const profIds = byType.get("professional_profile") ?? [];
    if (profIds.length > 0) {
      const uCmd = await selectReferencedIds(tx, profIds, (c) =>
        tx
          .select({ id: commands.consumerProfessionalProfileId })
          .from(commands)
          .where(
            and(
              eq(commands.organizationId, orgId),
              inArray(commands.consumerProfessionalProfileId, c),
            ),
          ),
      );
      const uCI = await selectReferencedIds(tx, profIds, (c) =>
        tx
          .select({ id: commandItems.professionalProfileId })
          .from(commandItems)
          .where(
            and(
              eq(commandItems.organizationId, orgId),
              inArray(commandItems.professionalProfileId, c),
            ),
          ),
      );
      const uAppt = await selectReferencedIds(tx, profIds, (c) =>
        tx
          .select({ id: appointments.professionalProfileId })
          .from(appointments)
          .where(
            and(
              eq(appointments.organizationId, orgId),
              inArray(appointments.professionalProfileId, c),
            ),
          ),
      );
      const uCE = await selectReferencedIds(tx, profIds, (c) =>
        tx
          .select({ id: commissionEntries.professionalProfileId })
          .from(commissionEntries)
          .where(
            and(
              eq(commissionEntries.organizationId, orgId),
              inArray(commissionEntries.professionalProfileId, c),
            ),
          ),
      );
      const uCPay = await selectReferencedIds(tx, profIds, (c) =>
        tx
          .select({ id: commissionPayouts.professionalProfileId })
          .from(commissionPayouts)
          .where(
            and(
              eq(commissionPayouts.organizationId, orgId),
              inArray(commissionPayouts.professionalProfileId, c),
            ),
          ),
      );
      const uCR = await selectReferencedIds(tx, profIds, (c) =>
        tx
          .select({ id: commissionRules.professionalProfileId })
          .from(commissionRules)
          .where(
            and(
              eq(commissionRules.organizationId, orgId),
              inArray(commissionRules.professionalProfileId, c),
            ),
          ),
      );
      const uTip = await selectReferencedIds(tx, profIds, (c) =>
        tx
          .select({ id: tipPayoutEntries.professionalProfileId })
          .from(tipPayoutEntries)
          .where(
            and(
              eq(tipPayoutEntries.organizationId, orgId),
              inArray(tipPayoutEntries.professionalProfileId, c),
            ),
          ),
      );
      const deletableProfs = profIds.filter(
        (id) =>
          !uCmd.has(id) &&
          !uCI.has(id) &&
          !uAppt.has(id) &&
          !uCE.has(id) &&
          !uCPay.has(id) &&
          !uCR.has(id) &&
          !uTip.has(id),
      );
      for (const chunk of chunkArray(deletableProfs, 500)) {
        const res = await tx
          .delete(professionalProfiles)
          .where(
            and(
              eq(professionalProfiles.organizationId, orgId),
              inArray(professionalProfiles.id, chunk),
            ),
          )
          .returning({ id: professionalProfiles.id });
        deleted.professionalProfiles += res.length;
      }
    }

    const staffIds = byType.get("staff_member") ?? [];
    if (staffIds.length > 0) {
      const stillInProfs = await selectReferencedIds(tx, staffIds, (c) =>
        tx
          .select({ id: professionalProfiles.staffMemberId })
          .from(professionalProfiles)
          .where(
            and(
              eq(professionalProfiles.organizationId, orgId),
              inArray(professionalProfiles.staffMemberId, c),
            ),
          ),
      );
      const deletableStaff = staffIds.filter((id) => !stillInProfs.has(id));
      for (const chunk of chunkArray(deletableStaff, 500)) {
        const linksRes = await tx
          .delete(staffLocationLinks)
          .where(
            and(
              eq(staffLocationLinks.organizationId, orgId),
              inArray(staffLocationLinks.staffMemberId, chunk),
            ),
          )
          .returning({ id: staffLocationLinks.id });
        deleted.staffLocationLinks += linksRes.length;

        const staffRes = await tx
          .delete(staffMembers)
          .where(
            and(
              eq(staffMembers.organizationId, orgId),
              inArray(staffMembers.id, chunk),
            ),
          )
          .returning({ id: staffMembers.id });
        deleted.staffMembers += staffRes.length;
      }
    }

    // 10) customer_profiles
    const custIds = byType.get("customer_profile") ?? [];
    if (custIds.length > 0) {
      const uCmd = await selectReferencedIds(tx, custIds, (c) =>
        tx
          .select({ id: commands.customerProfileId })
          .from(commands)
          .where(
            and(
              eq(commands.organizationId, orgId),
              inArray(commands.customerProfileId, c),
            ),
          ),
      );
      const uAppt = await selectReferencedIds(tx, custIds, (c) =>
        tx
          .select({ id: appointments.customerProfileId })
          .from(appointments)
          .where(
            and(
              eq(appointments.organizationId, orgId),
              inArray(appointments.customerProfileId, c),
            ),
          ),
      );
      const uRec = await selectReferencedIds(tx, custIds, (c) =>
        tx
          .select({ id: receivables.customerProfileId })
          .from(receivables)
          .where(
            and(
              eq(receivables.organizationId, orgId),
              inArray(receivables.customerProfileId, c),
            ),
          ),
      );
      const deletableCusts = custIds.filter(
        (id) => !uCmd.has(id) && !uAppt.has(id) && !uRec.has(id),
      );
      for (const chunk of chunkArray(deletableCusts, 500)) {
        const res = await tx
          .delete(customerProfiles)
          .where(
            and(
              eq(customerProfiles.organizationId, orgId),
              inArray(customerProfiles.id, chunk),
            ),
          )
          .returning({ id: customerProfiles.id });
        deleted.customerProfiles += res.length;
      }
    }

    // 11) persons (apenas se não referenciadas por nenhum customer_profile ou staff_member remanescente)
    const personIds = byType.get("person") ?? [];
    if (personIds.length > 0) {
      const uCust = await selectReferencedIds(tx, personIds, (c) =>
        tx
          .select({ id: customerProfiles.personId })
          .from(customerProfiles)
          .where(
            and(
              eq(customerProfiles.organizationId, orgId),
              inArray(customerProfiles.personId, c),
            ),
          ),
      );
      const uStaff = await selectReferencedIds(tx, personIds, (c) =>
        tx
          .select({ id: staffMembers.personId })
          .from(staffMembers)
          .where(
            and(
              eq(staffMembers.organizationId, orgId),
              inArray(staffMembers.personId, c),
            ),
          ),
      );
      const deletablePersons = personIds.filter(
        (id) => !uCust.has(id) && !uStaff.has(id),
      );
      preservedInUse.persons = personIds.length - deletablePersons.length;
      for (const chunk of chunkArray(deletablePersons, 500)) {
        const res = await tx
          .delete(persons)
          .where(
            and(eq(persons.organizationId, orgId), inArray(persons.id, chunk)),
          )
          .returning({ id: persons.id });
        deleted.persons += res.length;
      }
    }

    const now = new Date();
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

    if (params.recordAudit) {
      await insert05BAuditEvent(tx, {
        organizationId: orgId,
        locationId: params.locationId,
        actorUserId: params.actorUserId ?? null,
        action: "migration.batch_rolled_back",
        targetType: "legacy_migration_batch",
        targetId: params.batchId,
        outcome: "succeeded",
        metadata: {
          batchKind: batch.batchKind,
          deletedCommands: deleted.commands,
          deletedCommandItems: deleted.commandItems,
          deletedCommandPayments: deleted.commandPayments,
          deletedCommissionEntries: deleted.commissionEntries,
          deletedLegacyFiscalDocuments: deleted.legacyFiscalDocuments,
          deletedProducts: deleted.products,
          deletedServices: deleted.services,
          deletedPaymentMethods: deleted.paymentMethods,
          deletedPersons: deleted.persons,
          preservedCommands: preservedInUse.commands,
          preservedPersons: preservedInUse.persons,
          mappingsRolledBack: updatedMappings.length,
          ...(params.extraAuditMetadata ?? {}),
        },
      });
    }

    return {
      batchId: params.batchId,
      batchKind: batch.batchKind,
      status: "rolled_back",
      deleted,
      preservedInUse,
      mappingsRolledBack: updatedMappings.length,
    };
  });
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Promove explicitamente comissões legadas `legacy_pending_reconciliation` após o proprietário
 * confirmar a data da última folha efetivamente paga (`cutoffDateIso`):
 * - `occurred_date <= cutoffDateIso`: promove para `settled` (`due_cents = 0`, histórico já pago);
 * - `occurred_date > cutoffDateIso`: promove para `due` (`due_cents = commission_cents`, a pagar).
 * Também retorna a contagem e soma agregada das comandas fechadas de `professional_consumption`
 * posteriores ao corte para conferência de abatimento na folha (sem contabilizar 2x).
 */
export async function promoteLegacyCommissionsByCutoff(params: {
  db: Database;
  organizationId: string;
  locationId: string;
  cutoffDateIso: string;
}): Promise<PromoteLegacyCommissionsResult> {
  const cutoff = params.cutoffDateIso.trim();
  if (!ISO_DATE_RE.test(cutoff)) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Data de corte inválida. Informe no formato YYYY-MM-DD.",
    );
  }

  return params.db.transaction(async (tx) => {
    const now = new Date();

    const settledRows = await tx
      .update(commissionEntries)
      .set({
        status: "settled",
        dueCents: 0,
        forecastCents: 0,
        updatedAt: now,
      })
      .where(
        and(
          eq(commissionEntries.organizationId, params.organizationId),
          eq(commissionEntries.locationId, params.locationId),
          eq(commissionEntries.isLegacyImport, true),
          eq(commissionEntries.status, "legacy_pending_reconciliation"),
          lte(commissionEntries.occurredDate, cutoff),
        ),
      )
      .returning({ id: commissionEntries.id });

    const dueRows = await tx
      .update(commissionEntries)
      .set({
        status: "due",
        dueCents: sql`${commissionEntries.commissionCents}`,
        forecastCents: 0,
        updatedAt: now,
      })
      .where(
        and(
          eq(commissionEntries.organizationId, params.organizationId),
          eq(commissionEntries.locationId, params.locationId),
          eq(commissionEntries.isLegacyImport, true),
          eq(commissionEntries.status, "legacy_pending_reconciliation"),
          gt(commissionEntries.occurredDate, cutoff),
        ),
      )
      .returning({
        id: commissionEntries.id,
        commissionCents: commissionEntries.commissionCents,
      });

    const cutoffEndUtc = new Date(`${cutoff}T23:59:59.999Z`);
    const [proConsAgg] = await tx
      .select({
        cnt: sql<number>`count(*)::int`,
        totalCents: sql<number>`coalesce(sum(${commands.netTotalCents}), 0)::int`,
      })
      .from(commands)
      .where(
        and(
          eq(commands.organizationId, params.organizationId),
          eq(commands.locationId, params.locationId),
          eq(commands.isLegacyImport, true),
          eq(commands.commandKind, "professional_consumption"),
          eq(commands.status, "closed"),
          gt(commands.openedAt, cutoffEndUtc),
        ),
      );

    return {
      cutoffDateIso: cutoff,
      promotedToSettledCount: settledRows.length,
      promotedToDueCount: dueRows.length,
      promotedToDueTotalCents: dueRows.reduce((acc, r) => acc + r.commissionCents, 0),
      professionalConsumptionPostCutoffCount: proConsAgg?.cnt ?? 0,
      professionalConsumptionPostCutoffCents: proConsAgg?.totalCents ?? 0,
    };
  });
}

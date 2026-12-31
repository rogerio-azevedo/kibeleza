import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import {
  commandItems,
  commands,
  commissionRules,
  customerProfiles,
  organizationCommissionSettings,
  personCommercialConditionRevisions,
  personCommercialConditions,
  persons,
  professionalProfiles,
  professionalServices,
  services,
  user,
} from "@/db/schema";
import type { CommandKind } from "@/db/schema/commands";
import type { CommercialConditionMode } from "@/db/schema/commercial-conditions";
import type { CommissionCalculationBase } from "@/db/schema/commissions";
import { DomainError } from "@/lib/errors";
import { formatBpsPercentPtBr, formatCurrencyCentsPtBr } from "@/lib/money";
import { getTodayIsoInTimeZone } from "@/lib/time-slots";
import { recordAuditEvent } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import {
  checkLocationAccess,
  requireLocationAccess,
} from "@/modules/authorization/service";
import {
  evaluateCommercialConditionForServiceItem,
  formatCommercialConditionBadge,
  hasCommercialPricingDrifted,
  resolveCommercialConditionMode,
  type ActivePersonCommercialCondition,
  type CommercialConditionEvaluationResult,
  type VersionedCandidateCommissionRule,
} from "./engine";
import {
  previewCommercialConditionItemSchema,
  upsertPersonCommercialConditionSchema,
  type CommercialItemPreviewDTO,
  type PersonCommercialConditionDTO,
} from "./schemas";

type DbOrTx = Pick<Database, "select" | "insert" | "update">;

export async function loadActivePersonCommercialConditionTx(params: {
  tx: DbOrTx;
  organizationId: string;
  personId: string;
}): Promise<ActivePersonCommercialCondition | null> {
  const [cond] = await params.tx
    .select()
    .from(personCommercialConditions)
    .where(
      and(
        eq(personCommercialConditions.organizationId, params.organizationId),
        eq(personCommercialConditions.personId, params.personId),
      ),
    )
    .limit(1);

  if (!cond) return null;
  if (cond.permanentDiscountBps === 0 && !cond.commissionOnly) {
    return null;
  }

  const [rev] = await params.tx
    .select({ id: personCommercialConditionRevisions.id })
    .from(personCommercialConditionRevisions)
    .where(
      and(
        eq(
          personCommercialConditionRevisions.organizationId,
          params.organizationId,
        ),
        eq(personCommercialConditionRevisions.conditionId, cond.id),
        eq(personCommercialConditionRevisions.version, cond.version),
      ),
    )
    .limit(1);

  if (!rev) {
    throw new DomainError(
      "CONFLICT",
      "Revisão ativa da condição comercial não encontrada. Regrave a condição com a gestão.",
    );
  }

  return {
    conditionId: cond.id,
    revisionId: rev.id,
    version: cond.version,
    permanentDiscountBps: cond.permanentDiscountBps,
    commissionOnly: cond.commissionOnly,
  };
}

export async function resolveCommandConsumerPersonIdTx(params: {
  tx: DbOrTx;
  organizationId: string;
  commandKind: CommandKind;
  customerProfileId: string | null;
  consumerProfessionalProfileId: string | null;
}): Promise<string | null> {
  if (
    params.commandKind === "professional_consumption" &&
    params.consumerProfessionalProfileId
  ) {
    const [prof] = await params.tx
      .select({ personId: professionalProfiles.personId })
      .from(professionalProfiles)
      .where(
        and(
          eq(professionalProfiles.organizationId, params.organizationId),
          eq(professionalProfiles.id, params.consumerProfessionalProfileId),
        ),
      )
      .limit(1);
    return prof?.personId ?? null;
  }

  if (params.commandKind === "customer" && params.customerProfileId) {
    const [cust] = await params.tx
      .select({ personId: customerProfiles.personId })
      .from(customerProfiles)
      .where(
        and(
          eq(customerProfiles.organizationId, params.organizationId),
          eq(customerProfiles.id, params.customerProfileId),
        ),
      )
      .limit(1);
    return cust?.personId ?? null;
  }

  return null;
}

export async function loadCommissionContextForCommercialTx(params: {
  tx: DbOrTx;
  organizationId: string;
}): Promise<{
  defaultCalculationBase: CommissionCalculationBase;
  rules: VersionedCandidateCommissionRule[];
}> {
  const [[settings], activeRules] = await Promise.all([
    params.tx
      .select({
        calculationBase: organizationCommissionSettings.calculationBase,
      })
      .from(organizationCommissionSettings)
      .where(
        eq(
          organizationCommissionSettings.organizationId,
          params.organizationId,
        ),
      )
      .limit(1),
    params.tx
      .select()
      .from(commissionRules)
      .where(
        and(
          eq(commissionRules.organizationId, params.organizationId),
          eq(commissionRules.status, "active"),
        ),
      ),
  ]);

  return {
    defaultCalculationBase: settings?.calculationBase ?? "net_service",
    rules: activeRules.map((r) => ({
      id: r.id,
      scopeType: r.scopeType,
      locationId: r.locationId,
      serviceId: r.serviceId,
      professionalProfileId: r.professionalProfileId,
      ruleKind: r.ruleKind,
      rateBps: r.rateBps,
      fixedCents: r.fixedCents,
      calculationBaseOverride: r.calculationBaseOverride,
      effectiveFrom: r.effectiveFrom,
      effectiveUntil: r.effectiveUntil,
      status: r.status,
      version: r.version,
    })),
  };
}

export async function loadServiceCatalogPriceTx(params: {
  tx: DbOrTx;
  organizationId: string;
  locationId: string;
  serviceId: string;
  professionalProfileId: string;
}): Promise<number | null> {
  const [[svc], [link]] = await Promise.all([
    params.tx
      .select({ priceCents: services.priceCents })
      .from(services)
      .where(
        and(
          eq(services.organizationId, params.organizationId),
          eq(services.id, params.serviceId),
        ),
      )
      .limit(1),
    params.tx
      .select({ customPriceCents: professionalServices.customPriceCents })
      .from(professionalServices)
      .where(
        and(
          eq(professionalServices.organizationId, params.organizationId),
          eq(professionalServices.locationId, params.locationId),
          eq(
            professionalServices.professionalProfileId,
            params.professionalProfileId,
          ),
          eq(professionalServices.serviceId, params.serviceId),
          eq(professionalServices.status, "active"),
        ),
      )
      .limit(1),
  ]);

  return link?.customPriceCents ?? svc?.priceCents ?? null;
}

export function buildCommandItemCommercialColumns(
  evaluated: Extract<CommercialConditionEvaluationResult, { ok: true }>,
) {
  if (!evaluated.isSpecialCondition) {
    return {
      commercialConditionMode: "none" as CommercialConditionMode,
      commercialConditionId: null,
      commercialConditionRevisionId: null,
      commercialConditionVersion: null,
      commercialDiscountBpsSnapshot: 0,
      commercialCommissionOnlySnapshot: false,
      commercialRuleIdSnapshot: null,
      commercialRuleVersionSnapshot: null,
      commercialOriginalCommissionCents: null,
      commercialExecutorCommissionCents: null,
      commercialEffectiveCommissionBps: null,
      commercialSalonShareCents: null,
      commercialPricingSnapshot: null,
    };
  }

  return {
    commercialConditionMode: evaluated.mode,
    commercialConditionId: evaluated.snapshot.conditionId,
    commercialConditionRevisionId: evaluated.snapshot.conditionRevisionId,
    commercialConditionVersion: evaluated.snapshot.conditionVersion,
    commercialDiscountBpsSnapshot: evaluated.snapshot.permanentDiscountBps,
    commercialCommissionOnlySnapshot: evaluated.snapshot.commissionOnly,
    commercialRuleIdSnapshot: evaluated.snapshot.ruleId,
    commercialRuleVersionSnapshot: evaluated.snapshot.ruleVersion,
    commercialOriginalCommissionCents: evaluated.originalCommissionCents,
    commercialExecutorCommissionCents: evaluated.executorCommissionCents,
    commercialEffectiveCommissionBps: evaluated.effectiveCommissionBps,
    commercialSalonShareCents: evaluated.salonShareCents,
    commercialPricingSnapshot: evaluated.snapshot,
  };
}

export type CommandCommercialInspection = {
  consumerCondition: ActivePersonCommercialCondition | null;
  requiresRevalidation: boolean;
  blockedReason: string | null;
  driftedItems: Array<{
    itemId: string;
    evaluated: Extract<CommercialConditionEvaluationResult, { ok: true }>;
  }>;
};

/**
 * Inspeciona todos os itens ativos de uma comanda frente à condição comercial
 * atual da pessoa e às regras de comissão vigentes na data informada.
 * Usado na visualização de detalhe, na ação explícita de revalidação e sob lock no checkout.
 */
export async function inspectCommandCommercialConditionsTx(params: {
  tx: DbOrTx;
  organizationId: string;
  locationId: string;
  command: {
    id: string;
    commandKind: CommandKind;
    customerProfileId: string | null;
    consumerProfessionalProfileId: string | null;
    globalDiscountCents: number;
    isLegacyImport: boolean;
  };
  evaluatedDateIso: string;
}): Promise<CommandCommercialInspection> {
  if (params.command.isLegacyImport) {
    return {
      consumerCondition: null,
      requiresRevalidation: false,
      blockedReason: null,
      driftedItems: [],
    };
  }

  const personId = await resolveCommandConsumerPersonIdTx({
    tx: params.tx,
    organizationId: params.organizationId,
    commandKind: params.command.commandKind,
    customerProfileId: params.command.customerProfileId,
    consumerProfessionalProfileId: params.command.consumerProfessionalProfileId,
  });

  const consumerCondition = personId
    ? await loadActivePersonCommercialConditionTx({
        tx: params.tx,
        organizationId: params.organizationId,
        personId,
      })
    : null;

  const activeItems = await params.tx
    .select()
    .from(commandItems)
    .where(
      and(
        eq(commandItems.organizationId, params.organizationId),
        eq(commandItems.locationId, params.locationId),
        eq(commandItems.commandId, params.command.id),
        eq(commandItems.status, "active"),
      ),
    );

  const hasAnySpecialItem = activeItems.some(
    (it) => it.commercialConditionMode !== "none",
  );

  if (!consumerCondition && !hasAnySpecialItem) {
    return {
      consumerCondition: null,
      requiresRevalidation: false,
      blockedReason: null,
      driftedItems: [],
    };
  }

  if (consumerCondition && params.command.globalDiscountCents > 0) {
    return {
      consumerCondition,
      requiresRevalidation: true,
      blockedReason:
        "Desconto global não pode ser acumulado sobre condição comercial especial automática. Remova o desconto global antes de fechar.",
      driftedItems: [],
    };
  }

  if (
    consumerCondition &&
    activeItems.some((it) => it.itemType === "product")
  ) {
    return {
      consumerCondition,
      requiresRevalidation: true,
      blockedReason:
        "Produtos de revenda não possuem regra definida para condição comercial especial. Remova o produto desta comanda ou lance em comanda separada.",
      driftedItems: [],
    };
  }

  const commCtx = await loadCommissionContextForCommercialTx({
    tx: params.tx,
    organizationId: params.organizationId,
  });

  const serviceItems = activeItems.filter((it) => it.itemType === "service");
  const serviceIds = Array.from(
    new Set(
      serviceItems
        .map((it) => it.serviceId)
        .filter((id): id is string => Boolean(id)),
    ),
  );
  const profIds = Array.from(
    new Set(
      serviceItems
        .map((it) => it.professionalProfileId)
        .filter((id): id is string => Boolean(id)),
    ),
  );

  const [svcRows, profSvcRows] = await Promise.all([
    serviceIds.length > 0
      ? params.tx
          .select({ id: services.id, priceCents: services.priceCents })
          .from(services)
          .where(
            and(
              eq(services.organizationId, params.organizationId),
              inArray(services.id, serviceIds),
            ),
          )
      : Promise.resolve([]),
    serviceIds.length > 0 && profIds.length > 0
      ? params.tx
          .select({
            serviceId: professionalServices.serviceId,
            professionalProfileId: professionalServices.professionalProfileId,
            customPriceCents: professionalServices.customPriceCents,
          })
          .from(professionalServices)
          .where(
            and(
              eq(professionalServices.organizationId, params.organizationId),
              eq(professionalServices.locationId, params.locationId),
              eq(professionalServices.status, "active"),
              inArray(professionalServices.serviceId, serviceIds),
              inArray(professionalServices.professionalProfileId, profIds),
            ),
          )
      : Promise.resolve([]),
  ]);

  const svcPriceMap = new Map(svcRows.map((s) => [s.id, s.priceCents]));
  const customPriceMap = new Map(
    profSvcRows.map((ps) => [
      `${ps.professionalProfileId}:${ps.serviceId}`,
      ps.customPriceCents,
    ]),
  );

  const driftedItems: CommandCommercialInspection["driftedItems"] = [];

  for (const item of serviceItems) {
    if (!item.serviceId || !item.professionalProfileId) continue;
    const customPrice =
      customPriceMap.get(`${item.professionalProfileId}:${item.serviceId}`) ??
      null;
    const baseCatalogPrice =
      customPrice ??
      svcPriceMap.get(item.serviceId) ??
      item.catalogUnitPriceCents ??
      item.unitPriceCents;

    const evaluated = evaluateCommercialConditionForServiceItem({
      commandKind: params.command.commandKind,
      condition: consumerCondition,
      catalogUnitPriceCents: baseCatalogPrice,
      quantity: item.quantity,
      locationId: params.locationId,
      serviceId: item.serviceId,
      professionalProfileId: item.professionalProfileId,
      evaluatedDateIso: params.evaluatedDateIso,
      defaultCalculationBase: commCtx.defaultCalculationBase,
      rules: commCtx.rules,
    });

    if (!evaluated.ok) {
      return {
        consumerCondition,
        requiresRevalidation: true,
        blockedReason: `Item "${item.descriptionSnapshot}": ${evaluated.message}`,
        driftedItems: [],
      };
    }

    if (
      hasCommercialPricingDrifted({
        stored: {
          commercialConditionMode: item.commercialConditionMode,
          commercialConditionId: item.commercialConditionId,
          commercialConditionRevisionId: item.commercialConditionRevisionId,
          commercialConditionVersion: item.commercialConditionVersion,
          commercialRuleIdSnapshot: item.commercialRuleIdSnapshot,
          commercialRuleVersionSnapshot: item.commercialRuleVersionSnapshot,
          commercialExecutorCommissionCents:
            item.commercialExecutorCommissionCents,
          unitPriceCents: item.unitPriceCents,
          discountCents: item.discountCents,
          netAmountCents: item.netAmountCents,
        },
        fresh: evaluated,
      })
    ) {
      driftedItems.push({ itemId: item.id, evaluated });
    }
  }

  return {
    consumerCondition,
    requiresRevalidation: driftedItems.length > 0,
    blockedReason: null,
    driftedItems,
  };
}

export async function getPersonCommercialCondition(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  personId: string;
}): Promise<PersonCommercialConditionDTO> {
  const scope = await checkLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "operations:view",
  });

  if (
    !scope ||
    (!scope.permissions.includes("commercial_conditions:manage") &&
      !scope.permissions.includes("clients:view") &&
      !scope.permissions.includes("team:view"))
  ) {
    throw new DomainError(
      "FORBIDDEN",
      "Você não tem permissão para consultar condições comerciais nesta unidade.",
    );
  }

  const canManage = scope.permissions.includes("commercial_conditions:manage");
  const db = getDb();

  const [personRow] = await db
    .select({ id: persons.id })
    .from(persons)
    .where(
      and(
        eq(persons.organizationId, scope.organizationId),
        eq(persons.id, params.personId),
      ),
    )
    .limit(1);

  if (!personRow) {
    throw new DomainError("NOT_FOUND", "Pessoa não encontrada neste salão.");
  }

  const [cond] = await db
    .select({
      condition: personCommercialConditions,
      updatedByName: user.name,
    })
    .from(personCommercialConditions)
    .leftJoin(user, eq(user.id, personCommercialConditions.updatedByUserId))
    .where(
      and(
        eq(personCommercialConditions.organizationId, scope.organizationId),
        eq(personCommercialConditions.personId, params.personId),
      ),
    )
    .limit(1);

  if (!cond) {
    return {
      id: null,
      personId: params.personId,
      mode: "none",
      permanentDiscountBps: 0,
      commissionOnly: false,
      isActive: false,
      notes: null,
      version: 0,
      latestRevisionId: null,
      updatedAt: null,
      updatedByName: null,
      revisions: [],
      canManage,
    };
  }

  const revRows = canManage
    ? await db
        .select({
          rev: personCommercialConditionRevisions,
          changedByName: user.name,
        })
        .from(personCommercialConditionRevisions)
        .leftJoin(
          user,
          eq(user.id, personCommercialConditionRevisions.changedByUserId),
        )
        .where(
          and(
            eq(
              personCommercialConditionRevisions.organizationId,
              scope.organizationId,
            ),
            eq(
              personCommercialConditionRevisions.conditionId,
              cond.condition.id,
            ),
          ),
        )
        .orderBy(desc(personCommercialConditionRevisions.version))
        .limit(20)
    : [];

  const mode = resolveCommercialConditionMode(
    cond.condition.permanentDiscountBps,
    cond.condition.commissionOnly,
  );

  return {
    id: cond.condition.id,
    personId: params.personId,
    mode,
    permanentDiscountBps: cond.condition.permanentDiscountBps,
    commissionOnly: cond.condition.commissionOnly,
    isActive: mode !== "none",
    notes: canManage ? cond.condition.notes : null,
    version: cond.condition.version,
    latestRevisionId: revRows[0]?.rev.id ?? null,
    updatedAt: cond.condition.updatedAt.toISOString(),
    updatedByName: canManage ? (cond.updatedByName ?? null) : null,
    revisions: revRows.map((r) => ({
      id: r.rev.id,
      version: r.rev.version,
      permanentDiscountBps: r.rev.permanentDiscountBps,
      commissionOnly: r.rev.commissionOnly,
      reason: r.rev.reason,
      changedByName: r.changedByName ?? null,
      createdAt: r.rev.createdAt.toISOString(),
    })),
    canManage,
  };
}

export async function upsertPersonCommercialCondition(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<PersonCommercialConditionDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commercial_conditions:manage",
  });

  const parsed = upsertPersonCommercialConditionSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ??
        "Dados da condição comercial inválidos.",
    );
  }

  const data = parsed.data;
  const db = getDb();

  const auditMeta = await db.transaction(async (tx) => {
    const [personRow] = await tx
      .select({ id: persons.id })
      .from(persons)
      .where(
        and(
          eq(persons.organizationId, scope.organizationId),
          eq(persons.id, data.personId),
        ),
      )
      .for("share")
      .limit(1);

    if (!personRow) {
      throw new DomainError("NOT_FOUND", "Pessoa não encontrada neste salão.");
    }

    const [existing] = await tx
      .select()
      .from(personCommercialConditions)
      .where(
        and(
          eq(personCommercialConditions.organizationId, scope.organizationId),
          eq(personCommercialConditions.personId, data.personId),
        ),
      )
      .for("update")
      .limit(1);

    const now = new Date();
    if (!existing) {
      if (data.expectedVersion !== undefined && data.expectedVersion !== 0) {
        throw new DomainError(
          "CONFLICT",
          "Versão da condição comercial divergente. Recarregue antes de salvar.",
        );
      }
      const [created] = await tx
        .insert(personCommercialConditions)
        .values({
          organizationId: scope.organizationId,
          personId: data.personId,
          permanentDiscountBps: data.permanentDiscountBps,
          commissionOnly: data.commissionOnly,
          notes: data.notes,
          version: 1,
          updatedByUserId: params.actor.userId,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      const [rev] = await tx
        .insert(personCommercialConditionRevisions)
        .values({
          organizationId: scope.organizationId,
          conditionId: created!.id,
          personId: data.personId,
          version: 1,
          permanentDiscountBps: data.permanentDiscountBps,
          commissionOnly: data.commissionOnly,
          reason: data.reason,
          changedByUserId: params.actor.userId,
          createdAt: now,
        })
        .returning();

      return {
        conditionId: created!.id,
        revisionId: rev!.id,
        previousVersion: 0,
        newVersion: 1,
        previousDiscountBps: 0,
        newDiscountBps: data.permanentDiscountBps,
        previousCommissionOnly: false,
        newCommissionOnly: data.commissionOnly,
      };
    }

    if (
      data.expectedVersion !== undefined &&
      data.expectedVersion !== existing.version
    ) {
      throw new DomainError(
        "CONFLICT",
        "Esta condição comercial foi alterada por outra pessoa. Recarregue antes de salvar novamente.",
      );
    }

    const nextVersion = existing.version + 1;
    await tx
      .update(personCommercialConditions)
      .set({
        permanentDiscountBps: data.permanentDiscountBps,
        commissionOnly: data.commissionOnly,
        notes: data.notes,
        version: nextVersion,
        updatedByUserId: params.actor.userId,
        updatedAt: now,
      })
      .where(
        and(
          eq(personCommercialConditions.organizationId, scope.organizationId),
          eq(personCommercialConditions.id, existing.id),
        ),
      );

    const [rev] = await tx
      .insert(personCommercialConditionRevisions)
      .values({
        organizationId: scope.organizationId,
        conditionId: existing.id,
        personId: data.personId,
        version: nextVersion,
        permanentDiscountBps: data.permanentDiscountBps,
        commissionOnly: data.commissionOnly,
        reason: data.reason,
        changedByUserId: params.actor.userId,
        createdAt: now,
      })
      .returning();

    return {
      conditionId: existing.id,
      revisionId: rev!.id,
      previousVersion: existing.version,
      newVersion: nextVersion,
      previousDiscountBps: existing.permanentDiscountBps,
      newDiscountBps: data.permanentDiscountBps,
      previousCommissionOnly: existing.commissionOnly,
      newCommissionOnly: data.commissionOnly,
    };
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "commercial_condition.updated",
    targetType: "person_commercial_condition",
    targetId: auditMeta.conditionId,
    outcome: "succeeded",
    metadata: {
      personId: data.personId,
      revisionId: auditMeta.revisionId,
      previousVersion: auditMeta.previousVersion,
      newVersion: auditMeta.newVersion,
      previousDiscountBps: auditMeta.previousDiscountBps,
      newDiscountBps: auditMeta.newDiscountBps,
      previousCommissionOnly: auditMeta.previousCommissionOnly,
      newCommissionOnly: auditMeta.newCommissionOnly,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return getPersonCommercialCondition({
    actor: params.actor,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    personId: data.personId,
  });
}

export async function previewCommandCommercialItem(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
}): Promise<CommercialItemPreviewDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:view",
  });

  const parsed = previewCommercialConditionItemSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Parâmetros inválidos para prévia.",
    );
  }

  const canSeeCommissionSplit =
    scope.permissions.includes("commissions:view_all") ||
    scope.permissions.includes("commissions:rules_manage") ||
    scope.permissions.includes("commercial_conditions:manage");

  const db = getDb();
  const [cmd] = await db
    .select({
      id: commands.id,
      commandKind: commands.commandKind,
      customerProfileId: commands.customerProfileId,
      consumerProfessionalProfileId: commands.consumerProfessionalProfileId,
    })
    .from(commands)
    .where(
      and(
        eq(commands.organizationId, scope.organizationId),
        eq(commands.locationId, scope.locationId),
        eq(commands.id, parsed.data.commandId),
      ),
    )
    .limit(1);

  if (!cmd) {
    throw new DomainError("NOT_FOUND", "Comanda não encontrada nesta unidade.");
  }

  const personId = await resolveCommandConsumerPersonIdTx({
    tx: db,
    organizationId: scope.organizationId,
    commandKind: cmd.commandKind,
    customerProfileId: cmd.customerProfileId,
    consumerProfessionalProfileId: cmd.consumerProfessionalProfileId,
  });

  const [condition, catalogUnitPriceCents, commCtx] = await Promise.all([
    personId
      ? loadActivePersonCommercialConditionTx({
          tx: db,
          organizationId: scope.organizationId,
          personId,
        })
      : Promise.resolve(null),
    loadServiceCatalogPriceTx({
      tx: db,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      serviceId: parsed.data.serviceId,
      professionalProfileId: parsed.data.professionalProfileId,
    }),
    loadCommissionContextForCommercialTx({
      tx: db,
      organizationId: scope.organizationId,
    }),
  ]);

  const todayIso = getTodayIsoInTimeZone(scope.locationTimezone);
  const evaluated = evaluateCommercialConditionForServiceItem({
    commandKind: cmd.commandKind,
    condition,
    catalogUnitPriceCents,
    quantity: parsed.data.quantity,
    locationId: scope.locationId,
    serviceId: parsed.data.serviceId,
    professionalProfileId: parsed.data.professionalProfileId,
    evaluatedDateIso: todayIso,
    defaultCalculationBase: commCtx.defaultCalculationBase,
    rules: commCtx.rules,
  });

  const mode = condition
    ? resolveCommercialConditionMode(
        condition.permanentDiscountBps,
        condition.commissionOnly,
      )
    : "none";

  if (!evaluated.ok) {
    return {
      mode,
      blocked: true,
      blockReason: evaluated.message,
      catalogUnitPriceCents,
      catalogGrossCents:
        catalogUnitPriceCents !== null
          ? catalogUnitPriceCents * parsed.data.quantity
          : null,
      commercialDiscountCents: 0,
      finalChargeCents: null,
      permanentDiscountBps: condition?.permanentDiscountBps ?? 0,
      commissionOnly: condition?.commissionOnly ?? false,
      summaryLabel: formatCommercialConditionBadge({
        permanentDiscountBps: condition?.permanentDiscountBps ?? 0,
        commissionOnly: condition?.commissionOnly ?? false,
      }),
      commissionBreakdown: null,
      snapshot: null,
    };
  }

  if (!evaluated.isSpecialCondition) {
    return {
      mode: "none",
      blocked: false,
      blockReason: null,
      catalogUnitPriceCents: evaluated.catalogUnitPriceCents,
      catalogGrossCents: evaluated.catalogGrossCents,
      commercialDiscountCents: 0,
      finalChargeCents: evaluated.finalChargeCents,
      permanentDiscountBps: 0,
      commissionOnly: false,
      summaryLabel: "Tabela padrão",
      commissionBreakdown: null,
      snapshot: null,
    };
  }

  const ruleSummary =
    evaluated.matchedRule.ruleKind === "percentage"
      ? `Regra original ${formatBpsPercentPtBr(evaluated.matchedRule.rateBps ?? 0)}`
      : evaluated.matchedRule.ruleKind === "fixed"
        ? `Regra fixa ${formatCurrencyCentsPtBr(evaluated.matchedRule.fixedCents ?? 0)}/un.`
        : "Sem comissão (0% explícito)";

  return {
    mode: evaluated.mode,
    blocked: false,
    blockReason: null,
    catalogUnitPriceCents: evaluated.catalogUnitPriceCents,
    catalogGrossCents: evaluated.catalogGrossCents,
    commercialDiscountCents: evaluated.commercialDiscountCents,
    finalChargeCents: evaluated.finalChargeCents,
    permanentDiscountBps: evaluated.snapshot.permanentDiscountBps,
    commissionOnly: evaluated.snapshot.commissionOnly,
    summaryLabel: formatCommercialConditionBadge({
      permanentDiscountBps: evaluated.snapshot.permanentDiscountBps,
      commissionOnly: evaluated.snapshot.commissionOnly,
    }),
    commissionBreakdown: canSeeCommissionSplit
      ? {
          ruleSummary,
          originalCommissionCents: evaluated.originalCommissionCents,
          executorCommissionCents: evaluated.executorCommissionCents,
          effectiveCommissionBps: evaluated.effectiveCommissionBps,
          salonShareCents: evaluated.salonShareCents,
        }
      : null,
    snapshot: evaluated.snapshot,
  };
}

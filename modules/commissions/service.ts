import { DECLARED_SETTLED_REASON } from "./legacy-cutoff-labels";
import "server-only";
import { resolveActiveOwnProfessional } from "@/modules/professional-portal/service";
import { and, asc, desc, eq, exists, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  commissionEntries,
  commands,
  customerProfiles,
  COMMISSION_ENTRY_STATUSES,
  commissionPayouts,
  commissionRules,
  locations,
  organizationCommissionSettings,
  persons,
  professionalProfiles,
  professionalConsumptionDebits,
  professionalAdvanceInstallments,
  professionalSettlementAdjustments,
  services,
  staffLocationLinks,
  staffMembers,
  tipPayoutEntries,
  user,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAuditEvent } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import {
  checkLocationAccess,
  requireLocationAccess,
} from "@/modules/authorization/service";
import { uuidParamSchema } from "@/modules/commands/schemas";
import { hasDateRangeOverlap } from "./engine";
import { commissionPayoutVersion, tipPayoutVersion } from "./payout-version";
import { resolveCommissionReportPeriod } from "./period";
import { getFortnightKeyForDate, parseFortnightKey } from "@/modules/professional-settlement/engine";
import { calculateCommissionSettlementSummary } from "./settlement-summary";
import {
  adjustCommissionEntrySchema,
  createCommissionPayoutSchema,
  createCommissionRuleSchema,
  updateCommissionRuleSchema,
  updateCommissionSettingsSchema,
  type CommissionEntryDTO,
  type CommissionPayoutDTO,
  type PayoutExpectation,
  type CommissionProfessionalSummaryDTO,
  type CommissionReportPageDTO,
  type CommissionRuleDTO,
  type CommissionSettingsDTO,
  type CommissionsReportDTO,
  type TipPayoutEntryDTO,
} from "./schemas";

type AuditRequestContext = {
  ipAddress?: string | null;
  userAgent?: string | null;
};

function isUuidValid(id: string): boolean {
  return uuidParamSchema.safeParse(id).success;
}

export async function getOrganizationCommissionSettings(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
}): Promise<CommissionSettingsDTO> {
  const scope = await checkLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "operations:view",
  });

  if (
    !scope ||
    (!scope.permissions.includes("commissions:view_all") &&
      !scope.permissions.includes("commissions:rules_manage") &&
      !scope.permissions.includes("commissions:view_own"))
  ) {
    throw new DomainError(
      "FORBIDDEN",
      "Seu perfil nesta unidade não possui permissão para consultar configurações de comissão.",
    );
  }

  const db = getDb();
  const [row] = await db
    .select()
    .from(organizationCommissionSettings)
    .where(
      eq(organizationCommissionSettings.organizationId, scope.organizationId),
    )
    .limit(1);

  if (!row) {
    return {
      id: null,
      calculationBase: "net_service",
      recognitionPolicy: "on_close",
      version: 1,
      isDefaultProposal: true,
    };
  }

  return {
    id: row.id,
    calculationBase: row.calculationBase,
    recognitionPolicy: row.recognitionPolicy,
    version: row.version,
    isDefaultProposal: false,
  };
}

export async function updateOrganizationCommissionSettings(
  params: {
    actor: AuthenticatedActor;
    organizationSlug: string;
    locationSlug: string;
    input: unknown;
  } & AuditRequestContext,
): Promise<CommissionSettingsDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commissions:rules_manage",
  });

  const parsed = updateCommissionSettingsSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Política de comissão inválida.",
    );
  }

  const db = getDb();
  const saved = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(organizationCommissionSettings)
      .where(
        eq(organizationCommissionSettings.organizationId, scope.organizationId),
      )
      .for("update")
      .limit(1);

    if (!existing) {
      const [inserted] = await tx
        .insert(organizationCommissionSettings)
        .values({
          organizationId: scope.organizationId,
          calculationBase: parsed.data.calculationBase,
          recognitionPolicy: parsed.data.recognitionPolicy,
          version: 1,
          updatedByUserId: params.actor.userId,
        })
        .returning();
      return inserted!;
    }

    if (
      parsed.data.expectedVersion !== undefined &&
      existing.version !== parsed.data.expectedVersion
    ) {
      throw new DomainError(
        "CONFLICT",
        "A política de comissão foi alterada por outro usuário. Atualize a página antes de salvar.",
      );
    }

    const [updated] = await tx
      .update(organizationCommissionSettings)
      .set({
        calculationBase: parsed.data.calculationBase,
        recognitionPolicy: parsed.data.recognitionPolicy,
        version: existing.version + 1,
        updatedByUserId: params.actor.userId,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(organizationCommissionSettings.organizationId, scope.organizationId),
          eq(organizationCommissionSettings.id, existing.id),
        ),
      )
      .returning();

    return updated!;
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "commission_settings.updated",
    targetType: "organization_commission_settings",
    targetId: saved.id,
    outcome: "succeeded",
    metadata: {
      calculationBase: saved.calculationBase,
      recognitionPolicy: saved.recognitionPolicy,
      version: saved.version,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    id: saved.id,
    calculationBase: saved.calculationBase,
    recognitionPolicy: saved.recognitionPolicy,
    version: saved.version,
    isDefaultProposal: false,
  };
}

export async function listCommissionRules(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  serviceId?: string;
  professionalProfileId?: string;
  includeInactive?: boolean;
}): Promise<CommissionRuleDTO[]> {
  const scope = await checkLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "operations:view",
  });

  if (
    !scope ||
    (!scope.permissions.includes("commissions:view_all") &&
      !scope.permissions.includes("commissions:rules_manage"))
  ) {
    throw new DomainError(
      "FORBIDDEN",
      "Seu perfil não possui permissão para visualizar regras de comissão.",
    );
  }

  const db = getDb();
  const conditions = [
    eq(commissionRules.organizationId, scope.organizationId),
    // Mostra regras válidas para toda a organização ou específicas desta unidade
    or(
      isNull(commissionRules.locationId),
      eq(commissionRules.locationId, scope.locationId),
    ),
  ];

  if (!params.includeInactive) {
    conditions.push(eq(commissionRules.status, "active"));
  }
  if (params.serviceId && isUuidValid(params.serviceId)) {
    conditions.push(eq(commissionRules.serviceId, params.serviceId));
  }
  if (params.professionalProfileId && isUuidValid(params.professionalProfileId)) {
    conditions.push(
      eq(commissionRules.professionalProfileId, params.professionalProfileId),
    );
  }

  const rows = await db
    .select({
      rule: commissionRules,
      locationName: locations.name,
      serviceName: services.name,
      professionalName: professionalProfiles.displayName,
    })
    .from(commissionRules)
    .leftJoin(
      locations,
      and(
        eq(locations.organizationId, commissionRules.organizationId),
        eq(locations.id, commissionRules.locationId),
      ),
    )
    .leftJoin(
      services,
      and(
        eq(services.organizationId, commissionRules.organizationId),
        eq(services.id, commissionRules.serviceId),
      ),
    )
    .leftJoin(
      professionalProfiles,
      and(
        eq(
          professionalProfiles.organizationId,
          commissionRules.organizationId,
        ),
        eq(professionalProfiles.id, commissionRules.professionalProfileId),
      ),
    )
    .where(and(...conditions))
    .orderBy(
      asc(commissionRules.scopeType),
      desc(commissionRules.effectiveFrom),
      desc(commissionRules.updatedAt),
    );

  return rows.map((r) => ({
    id: r.rule.id,
    scopeType: r.rule.scopeType,
    locationId: r.rule.locationId,
    locationName: r.locationName ?? null,
    serviceId: r.rule.serviceId,
    serviceName: r.serviceName ?? null,
    professionalProfileId: r.rule.professionalProfileId,
    professionalName: r.professionalName ?? null,
    ruleKind: r.rule.ruleKind,
    rateBps: r.rule.rateBps,
    fixedCents: r.rule.fixedCents,
    calculationBaseOverride: r.rule.calculationBaseOverride,
    effectiveFrom: r.rule.effectiveFrom,
    effectiveUntil: r.rule.effectiveUntil,
    status: r.rule.status,
    notes: r.rule.notes,
    version: r.rule.version,
    updatedAt: r.rule.updatedAt.toISOString(),
  }));
}

export async function createCommissionRule(
  params: {
    actor: AuthenticatedActor;
    organizationSlug: string;
    locationSlug: string;
    input: unknown;
  } & AuditRequestContext,
): Promise<CommissionRuleDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commissions:rules_manage",
  });

  const parsed = createCommissionRuleSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados da regra de comissão inválidos.",
    );
  }

  const data = parsed.data;
  const targetLocationId =
    data.locationScope === "current_location" ? scope.locationId : null;
  const targetServiceId =
    data.scopeType === "service_default" ||
    data.scopeType === "professional_service"
      ? (data.serviceId ?? null)
      : null;
  const targetProfId =
    data.scopeType === "professional_default" ||
    data.scopeType === "professional_service"
      ? (data.professionalProfileId ?? null)
      : null;

  const normalizedRateBps =
    data.ruleKind === "percentage" ? (data.rateBps ?? 0) : null;
  const normalizedFixedCents =
    data.ruleKind === "fixed" ? (data.fixedCents ?? 0) : null;

  const db = getDb();

  const created = await db.transaction(async (tx) => {
    // Valida pertencimento ao tenant
    if (targetServiceId) {
      const [svc] = await tx
        .select({ id: services.id })
        .from(services)
        .where(
          and(
            eq(services.organizationId, scope.organizationId),
            eq(services.id, targetServiceId),
          ),
        )
        .limit(1);
      if (!svc) {
        throw new DomainError(
          "NOT_FOUND",
          "Serviço informado não pertence a este salão.",
        );
      }
    }

    if (targetProfId) {
      const [prof] = await tx
        .select({ id: professionalProfiles.id })
        .from(professionalProfiles)
        .where(
          and(
            eq(professionalProfiles.organizationId, scope.organizationId),
            eq(professionalProfiles.id, targetProfId),
          ),
        )
        .limit(1);
      if (!prof) {
        throw new DomainError(
          "NOT_FOUND",
          "Profissional informado não pertence a este salão.",
        );
      }
    }

    // Serializa mutações concorrentes no mesmo escopo exato para impedir vigências sobrepostas em corrida
    const lockKey = `comm-rule:${scope.organizationId}:${data.scopeType}:${targetLocationId ?? "all"}:${targetServiceId ?? "none"}:${targetProfId ?? "none"}`;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

    // Trava e verifica conflito de vigência ativa no mesmo escopo exato
    const sameScopeConditions = [
      eq(commissionRules.organizationId, scope.organizationId),
      eq(commissionRules.scopeType, data.scopeType),
      eq(commissionRules.status, "active"),
      targetLocationId
        ? eq(commissionRules.locationId, targetLocationId)
        : isNull(commissionRules.locationId),
      targetServiceId
        ? eq(commissionRules.serviceId, targetServiceId)
        : isNull(commissionRules.serviceId),
      targetProfId
        ? eq(commissionRules.professionalProfileId, targetProfId)
        : isNull(commissionRules.professionalProfileId),
    ];

    const existingActive = await tx
      .select()
      .from(commissionRules)
      .where(and(...sameScopeConditions))
      .for("update");

    for (const other of existingActive) {
      if (
        hasDateRangeOverlap(
          data.effectiveFrom,
          data.effectiveUntil ?? null,
          other.effectiveFrom,
          other.effectiveUntil,
        )
      ) {
        throw new DomainError(
          "CONFLICT",
          `Já existe uma regra ativa conflitante neste escopo com vigência a partir de ${other.effectiveFrom}. Encerre ou inative a regra anterior antes de criar uma nova vigência sobreposta.`,
        );
      }
    }

    const [inserted] = await tx
      .insert(commissionRules)
      .values({
        organizationId: scope.organizationId,
        scopeType: data.scopeType,
        locationId: targetLocationId,
        serviceId: targetServiceId,
        professionalProfileId: targetProfId,
        ruleKind: data.ruleKind,
        rateBps: normalizedRateBps,
        fixedCents: normalizedFixedCents,
        calculationBaseOverride: data.calculationBaseOverride ?? null,
        effectiveFrom: data.effectiveFrom,
        effectiveUntil: data.effectiveUntil ?? null,
        status: "active",
        notes: data.notes ?? null,
        version: 1,
        createdByUserId: params.actor.userId,
        updatedByUserId: params.actor.userId,
      })
      .returning();

    return inserted!;
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "commission_rule.created",
    targetType: "commission_rule",
    targetId: created.id,
    outcome: "succeeded",
    metadata: {
      scopeType: created.scopeType,
      ruleKind: created.ruleKind,
      rateBps: created.rateBps,
      fixedCents: created.fixedCents,
      unitScoped: created.locationId !== null,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  const all = await listCommissionRules({
    actor: params.actor,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    includeInactive: true,
  });
  return all.find((r) => r.id === created.id)!;
}

export async function updateCommissionRule(
  params: {
    actor: AuthenticatedActor;
    organizationSlug: string;
    locationSlug: string;
    ruleId: string;
    input: unknown;
  } & AuditRequestContext,
): Promise<CommissionRuleDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commissions:rules_manage",
  });

  if (!isUuidValid(params.ruleId)) {
    throw new DomainError("NOT_FOUND", "Regra de comissão não encontrada.");
  }

  const parsed = updateCommissionRuleSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Atualização de regra inválida.",
    );
  }

  const db = getDb();
  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(commissionRules)
      .where(
        and(
          eq(commissionRules.organizationId, scope.organizationId),
          eq(commissionRules.id, params.ruleId),
        ),
      )
      .for("update")
      .limit(1);

    if (!existing) {
      throw new DomainError("NOT_FOUND", "Regra de comissão não encontrada.");
    }

    // Impede editar regra exclusiva de outra unidade sem acesso a ela
    if (existing.locationId && existing.locationId !== scope.locationId) {
      throw new DomainError(
        "FORBIDDEN",
        "Esta regra pertence exclusivamente a outra unidade.",
      );
    }

    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError(
        "CONFLICT",
        "Esta regra de comissão foi alterada simultaneamente por outro usuário. Atualize antes de salvar.",
      );
    }

    const nextKind = parsed.data.ruleKind ?? existing.ruleKind;
    const nextRateBps =
      nextKind === "percentage"
        ? (parsed.data.rateBps ?? existing.rateBps ?? 0)
        : null;
    const nextFixedCents =
      nextKind === "fixed"
        ? (parsed.data.fixedCents ?? existing.fixedCents ?? 0)
        : null;
    const nextEffectiveFrom =
      parsed.data.effectiveFrom ?? existing.effectiveFrom;
    const nextEffectiveUntil =
      parsed.data.effectiveUntil !== undefined
        ? parsed.data.effectiveUntil
        : existing.effectiveUntil;
    const nextStatus = parsed.data.status ?? existing.status;

    if (nextEffectiveUntil && nextEffectiveUntil < nextEffectiveFrom) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "A data final de vigência não pode ser anterior à data inicial.",
      );
    }

    if (nextStatus === "active") {
      const lockKey = `comm-rule:${scope.organizationId}:${existing.scopeType}:${existing.locationId ?? "all"}:${existing.serviceId ?? "none"}:${existing.professionalProfileId ?? "none"}`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

      const sameScopeConditions = [
        eq(commissionRules.organizationId, scope.organizationId),
        eq(commissionRules.scopeType, existing.scopeType),
        eq(commissionRules.status, "active"),
        existing.locationId
          ? eq(commissionRules.locationId, existing.locationId)
          : isNull(commissionRules.locationId),
        existing.serviceId
          ? eq(commissionRules.serviceId, existing.serviceId)
          : isNull(commissionRules.serviceId),
        existing.professionalProfileId
          ? eq(
              commissionRules.professionalProfileId,
              existing.professionalProfileId,
            )
          : isNull(commissionRules.professionalProfileId),
      ];
      const others = await tx
        .select()
        .from(commissionRules)
        .where(and(...sameScopeConditions))
        .for("update");

      for (const other of others) {
        if (other.id === existing.id) continue;
        if (
          hasDateRangeOverlap(
            nextEffectiveFrom,
            nextEffectiveUntil,
            other.effectiveFrom,
            other.effectiveUntil,
          )
        ) {
          throw new DomainError(
            "CONFLICT",
            `Conflito de vigência com outra regra ativa (${other.effectiveFrom}).`,
          );
        }
      }
    }

    const now = new Date();
    const [row] = await tx
      .update(commissionRules)
      .set({
        ruleKind: nextKind,
        rateBps: nextRateBps,
        fixedCents: nextFixedCents,
        calculationBaseOverride:
          parsed.data.calculationBaseOverride !== undefined
            ? parsed.data.calculationBaseOverride
            : existing.calculationBaseOverride,
        effectiveFrom: nextEffectiveFrom,
        effectiveUntil: nextEffectiveUntil,
        status: nextStatus,
        notes:
          parsed.data.notes !== undefined ? parsed.data.notes : existing.notes,
        version: existing.version + 1,
        updatedByUserId: params.actor.userId,
        updatedAt: now,
        inactivatedAt:
          nextStatus === "inactive" ? (existing.inactivatedAt ?? now) : null,
      })
      .where(
        and(
          eq(commissionRules.organizationId, scope.organizationId),
          eq(commissionRules.id, existing.id),
        ),
      )
      .returning();

    return row!;
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action:
      updated.status === "inactive"
        ? "commission_rule.inactivated"
        : "commission_rule.updated",
    targetType: "commission_rule",
    targetId: updated.id,
    outcome: "succeeded",
    metadata: {
      scopeType: updated.scopeType,
      ruleKind: updated.ruleKind,
      status: updated.status,
      version: updated.version,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  const all = await listCommissionRules({
    actor: params.actor,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    includeInactive: true,
  });
  return all.find((r) => r.id === updated.id)!;
}

export async function getCommissionsReport(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  period?: string;
  startDate?: string;
  endDate?: string;
  professionalProfileId?: string;
  serviceId?: string;
  status?: string;
  entryPage?: number;
  tipPage?: number;
  pageSize?: 25 | 50;
}): Promise<CommissionsReportDTO> {
  const scope = await checkLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "operations:view",
  });

  const canViewAll = Boolean(scope?.permissions.includes("commissions:view_all"));
  const canViewOwn = Boolean(scope?.permissions.includes("commissions:view_own"));

  if (!scope || (!canViewAll && !canViewOwn)) {
    throw new DomainError(
      "FORBIDDEN",
      "Seu perfil nesta unidade não possui permissão para visualizar comissões.",
    );
  }

  const resolvedPeriod = resolveCommissionReportPeriod({
    period: params.period, startDate: params.startDate, endDate: params.endDate, timeZone: scope.locationTimezone,
  });
  const { startDate, endDate } = resolvedPeriod.range;
  const { period, options: periodOptions, warning: periodWarning } = resolvedPeriod;

  let forcedProfId: string | null = null;
  if (!canViewAll) {
    forcedProfId = (await resolveActiveOwnProfessional({organizationId:scope.organizationId, locationId:scope.locationId, userId:params.actor.userId}))?.id ?? null;
  }

  const filterProfId = canViewAll
    ? params.professionalProfileId && isUuidValid(params.professionalProfileId)
      ? params.professionalProfileId
      : null
    : forcedProfId;

  const filterServiceId =
    params.serviceId && isUuidValid(params.serviceId) ? params.serviceId : null;
  const filterStatus =
    params.status &&
    (COMMISSION_ENTRY_STATUSES as readonly string[]).includes(params.status)
      ? (params.status as CommissionsReportDTO["filters"]["status"])
      : "all";

  const settings = await getOrganizationCommissionSettings({
    actor: params.actor,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
  });

  const db = getDb();

  // API anterior mantém limites padrão dos detalhes; a interface usa 25/50.
  // Os totais são sempre calculados em TODOS os registros filtrados.
  const detailPageSize = params.pageSize === 25 || params.pageSize === 50 ? params.pageSize : null;
  const pageInfo = (total: number, size: number, requested?: number): CommissionReportPageDTO => {
    const totalPages = Math.max(1, Math.ceil(total / size));
    const page = Math.min(totalPages, Math.max(1, Number.isFinite(requested) ? Math.floor(requested!) : 1));
    return { page, pageSize: size, total, totalPages };
  };

  // Se modo próprio mas o usuário não possui perfil profissional vinculado, retorna vazio (sem vazar dados)
  if (!canViewAll && !forcedProfId) {
    return {
      mode: "own",
      settings,
      periodOptions,
      periodWarning,
      canManageRules: false,
      canManagePayouts: false,
      canAdjust: false,
      filters: {
        period,
        startDate,
        endDate,
        professionalProfileId: null,
        serviceId: filterServiceId,
        status: filterStatus,
      },
      totals: {
        totalBaseCents: 0,
        totalCommissionNetCents: 0,
        totalForecastCents: 0,
        totalDuePendingCents: 0,
        totalSettledCents: 0,
        totalLegacyPendingCents: 0,
        legacyPendingCount: 0,
        totalTipsDueCents: 0,
        totalTipsSettledCents: 0,
        unconfiguredCount: 0,
      },
      byProfessional: [],
      pagination: { entries: pageInfo(0, detailPageSize ?? 400), tips: pageInfo(0, detailPageSize ?? 300) },
      entries: [],
      tips: [],
      payouts: [],
      rules: [],
      professionals: [],
      services: [],
    };
  }

  const entryConditions = [
    eq(commissionEntries.organizationId, scope.organizationId),
    eq(commissionEntries.locationId, scope.locationId),
    gte(commissionEntries.occurredDate, startDate),
    lte(commissionEntries.occurredDate, endDate),
  ];
  if (filterProfId) {
    entryConditions.push(
      eq(commissionEntries.professionalProfileId, filterProfId),
    );
  }
  if (filterServiceId) {
    entryConditions.push(eq(commissionEntries.serviceId, filterServiceId));
  }
  if (filterStatus !== "all") {
    entryConditions.push(eq(commissionEntries.status, filterStatus));
  }

  const tipConditions = [
    eq(tipPayoutEntries.organizationId, scope.organizationId),
    eq(tipPayoutEntries.locationId, scope.locationId),
    gte(tipPayoutEntries.occurredDate, startDate),
    lte(tipPayoutEntries.occurredDate, endDate),
  ];
  if (filterProfId) {
    tipConditions.push(eq(tipPayoutEntries.professionalProfileId, filterProfId));
  }

  const payoutConditions = [
    eq(commissionPayouts.organizationId, scope.organizationId),
    eq(commissionPayouts.locationId, scope.locationId),
  ];
  if (filterProfId) {
    payoutConditions.push(
      eq(commissionPayouts.professionalProfileId, filterProfId),
    );
  }

  // Agregação no banco, antes de LIMIT/OFFSET, e detalhes na mesma visão
  // transacional (read-only repeatable read). A soma histórica a conciliar é
  // deliberadamente separada de previsão/dívida, inclusive em filtros de status.
  // Deduções têm competência quinzenal; não atribuir uma quinzena inteira a
  // um dia, serviço ou status filtrado. Nenhuma ampliação de acesso.
  const summaryFortnight = parseFortnightKey(getFortnightKeyForDate(startDate));
  const includeSettlement = canViewAll && !filterServiceId && filterStatus === "all" &&
    summaryFortnight.startDate === startDate && summaryFortnight.endDate === endDate;
  const paged = await db.transaction(async (tx) => {
    const e = commissionEntries;
    const t = tipPayoutEntries;
    const toNumber = (query: ReturnType<typeof sql<number>>) => query.mapWith(Number);
    const entryAgg = await tx.select({
      id: e.professionalProfileId,
      name: sql<string>`(array_agg(${e.professionalNameSnapshot} order by ${e.closedAt} desc,${e.createdAt} desc,${e.id} desc))[1]`,
      rowCount: toNumber(sql<number>`count(*)`),
      net: toNumber(sql<number>`coalesce(sum(${e.commissionCents}),0)`),
      servicesCount: toNumber(sql<number>`count(*) filter (where ${e.entryKind}='original')`),
      grossBaseCents: toNumber(sql<number>`coalesce(sum(${e.calculationBaseCents}) filter (where ${e.entryKind}='original' and ${e.status}<>'reversed'),0)`),
      unconfiguredCount: toNumber(sql<number>`count(*) filter (where ${e.entryKind}='original' and ${e.status}<>'reversed' and ${e.unconfigured})`),
      settledCents: toNumber(sql<number>`coalesce(sum(${e.commissionCents}) filter (where ${e.status}='settled'),0)`),
      reversedNetCents: toNumber(sql<number>`coalesce(sum(${e.commissionCents}) filter (where ${e.status}='reversed'),0)`),
      legacyPendingCents: toNumber(sql<number>`coalesce(sum(${e.commissionCents}) filter (where ${e.status}='legacy_pending_reconciliation'),0)`),
      legacyPendingCount: toNumber(sql<number>`count(*) filter (where ${e.status}='legacy_pending_reconciliation')`),
      forecastCents: toNumber(sql<number>`coalesce(sum(${e.forecastCents}) filter (where ${e.status} not in ('settled','reversed','legacy_pending_reconciliation')),0)`),
      duePendingCents: toNumber(sql<number>`coalesce(sum(${e.dueCents}) filter (where ${e.status} not in ('settled','reversed','legacy_pending_reconciliation') and ${e.payoutId} is null),0)`),
      legacyDueHeldCents: toNumber(sql<number>`coalesce(sum(${e.dueCents}) filter (where ${e.isLegacyImport} and ${e.status}='due' and ${e.payoutId} is null),0)`),
      payableEntryCount: toNumber(sql<number>`count(*) filter (where not ${e.isLegacyImport} and ${e.status} in ('due','adjusted') and ${e.payoutId} is null and ${e.dueCents}<>0)`),
    }).from(e).where(and(...entryConditions)).groupBy(e.professionalProfileId);
    const tipAgg = await tx.select({
      id: t.professionalProfileId,
      name: sql<string>`(array_agg(${t.professionalNameSnapshot} order by ${t.createdAt} desc,${t.id} desc))[1]`,
      rowCount: toNumber(sql<number>`count(*)`),
      tipsDueCents: toNumber(sql<number>`coalesce(sum(${t.amountCents}) filter (where ${t.entryKind}='original' and ${t.status}='due' and ${t.payoutId} is null),0)`),
      tipsSettledCents: toNumber(sql<number>`coalesce(sum(${t.amountCents}) filter (where ${t.entryKind}='original' and ${t.status}='settled'),0)`),
      payableTipCount: toNumber(sql<number>`count(*) filter (where ${t.entryKind}='original' and ${t.status}='due' and ${t.payoutId} is null and ${t.amountCents}>0)`),
    }).from(t).where(and(...tipConditions)).groupBy(t.professionalProfileId);
    const entryPage = pageInfo(entryAgg.reduce((n,r)=>n+r.rowCount,0), detailPageSize ?? 400, params.entryPage);
    const tipPage = pageInfo(tipAgg.reduce((n,r)=>n+r.rowCount,0), detailPageSize ?? 300, params.tipPage);
    const entryRows = await tx.select().from(e).where(and(...entryConditions))
      .orderBy(desc(e.closedAt), desc(e.createdAt), desc(e.id))
      .limit(entryPage.pageSize).offset((entryPage.page-1)*entryPage.pageSize);
    // Enriquecimento da página, sem alterar agregações, filtros ou apurações.
    // A identidade de quem consumiu só é enviada à consulta gerencial.
    const commandIds = [...new Set(entryRows.map(row => row.commandId))];
    const consumerRows = canViewAll && commandIds.length > 0 ? await tx.select({
      commandId: commands.id,
      kind: commands.commandKind,
      customerName: persons.fullName,
      professionalName: professionalProfiles.displayName,
    }).from(commands)
      .leftJoin(customerProfiles, and(eq(customerProfiles.organizationId, commands.organizationId),
        eq(customerProfiles.id, commands.customerProfileId)))
      .leftJoin(persons, and(eq(persons.organizationId, customerProfiles.organizationId),
        eq(persons.id, customerProfiles.personId)))
      .leftJoin(professionalProfiles, and(eq(professionalProfiles.organizationId, commands.organizationId),
        eq(professionalProfiles.id, commands.consumerProfessionalProfileId)))
      .where(and(eq(commands.organizationId, scope.organizationId),
        eq(commands.locationId, scope.locationId), inArray(commands.id, commandIds))) : [];
    const consumerByCommand = new Map(consumerRows.map(row => [row.commandId, {
      kind: row.kind,
      name: row.kind === "professional_consumption" ? row.professionalName : row.customerName,
    }]));
    const tipRows = await tx.select().from(t).where(and(...tipConditions))
      .orderBy(desc(t.createdAt), desc(t.id))
      .limit(tipPage.pageSize).offset((tipPage.page-1)*tipPage.pageSize);
    const debit = professionalConsumptionDebits;
    const advance = professionalAdvanceInstallments;
    const payout = commissionPayouts;
    const adjustment = professionalSettlementAdjustments;
    const consumptionRows = includeSettlement ? await tx.select({
      id: debit.professionalProfileId,
      cents: toNumber(sql<number>`coalesce(sum(${debit.remainingAmountCents}),0)`),
    }).from(debit).where(and(
      eq(debit.organizationId, scope.organizationId), eq(debit.locationId, scope.locationId),
      filterProfId ? eq(debit.professionalProfileId, filterProfId) : undefined,
      inArray(debit.status, ["open", "partially_deducted"]), lte(debit.occurredDate, endDate),
    )).groupBy(debit.professionalProfileId) : [];
    const advanceRows = includeSettlement ? await tx.select({
      id: advance.professionalProfileId,
      cents: toNumber(sql<number>`coalesce(sum(${advance.remainingCents}),0)`),
    }).from(advance).where(and(
      eq(advance.organizationId, scope.organizationId), eq(advance.locationId, scope.locationId),
      filterProfId ? eq(advance.professionalProfileId, filterProfId) : undefined,
      inArray(advance.status, ["open", "partially_deducted"]),
      lte(advance.targetFortnightKey, summaryFortnight.fortnightKey),
    )).groupBy(advance.professionalProfileId) : [];
    const confirmedRows = includeSettlement ? await tx.select({
      id: payout.professionalProfileId,
      consumption: toNumber(sql<number>`coalesce(sum(${payout.totalConsumptionDeductionsCents}),0)`),
      advance: toNumber(sql<number>`coalesce(sum(${payout.totalAdvanceDeductionsCents}),0)`),
      adjustments: toNumber(sql<number>`coalesce(sum(${payout.totalAdjustmentsCents}),0)`),
    }).from(payout).where(and(
      eq(payout.organizationId, scope.organizationId), eq(payout.locationId, scope.locationId),
      filterProfId ? eq(payout.professionalProfileId, filterProfId) : undefined,
      eq(payout.status, "confirmed"), eq(payout.fortnightKey, summaryFortnight.fortnightKey),
    )).groupBy(payout.professionalProfileId) : [];
    // O total líquido do repasse não distingue créditos e débitos compensatórios.
    // Leia os débitos confirmados pela relação com o repasse, sem multiplicar
    // as somas de consumo/adiantamento do próprio repasse.
    const confirmedAdjustmentDebits = includeSettlement ? await tx.select({
      id: adjustment.professionalProfileId,
      cents: toNumber(sql<number>`coalesce(sum(-${adjustment.signedAmountCents}),0)`),
    }).from(adjustment).innerJoin(payout, and(
      eq(payout.organizationId, adjustment.organizationId),
      eq(payout.locationId, adjustment.locationId),
      eq(payout.professionalProfileId, adjustment.professionalProfileId),
      eq(payout.id, adjustment.appliedPayoutId),
    )).where(and(
      eq(adjustment.organizationId, scope.organizationId),
      eq(adjustment.locationId, scope.locationId),
      filterProfId ? eq(adjustment.professionalProfileId, filterProfId) : undefined,
      eq(adjustment.status, "settled"), sql`${adjustment.signedAmountCents} < 0`,
      eq(payout.status, "confirmed"), eq(payout.fortnightKey, summaryFortnight.fortnightKey),
    )).groupBy(adjustment.professionalProfileId) : [];
    const adjustmentRows = includeSettlement ? await tx.select({
      id: adjustment.professionalProfileId,
      amount: adjustment.signedAmountCents,
    }).from(adjustment).where(and(
      eq(adjustment.organizationId, scope.organizationId), eq(adjustment.locationId, scope.locationId),
      filterProfId ? eq(adjustment.professionalProfileId, filterProfId) : undefined,
      eq(adjustment.status, "open"), lte(adjustment.occurredDate, endDate),
    )).orderBy(asc(adjustment.occurredDate), asc(adjustment.id)) : [];
    return { entryAgg, tipAgg, entryRows, consumerByCommand, tipRows, consumptionRows, advanceRows, confirmedRows, confirmedAdjustmentDebits, adjustmentRows, pagination: { entries: entryPage, tips: tipPage } };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
  const { entryRows, consumerByCommand, tipRows, entryAgg, tipAgg, pagination } = paged;

  const [payoutRows, unitProfs, orgServices, rules] = await Promise.all([
      db
        .select({
          payout: commissionPayouts,
          recordedByName: user.name,
        })
        .from(commissionPayouts)
        .leftJoin(user, eq(user.id, commissionPayouts.recordedByUserId))
        .where(and(...payoutConditions))
        .orderBy(desc(commissionPayouts.paidAt))
        .limit(100),
      canViewAll
        ? db
            .select({
              id: professionalProfiles.id,
              displayName: professionalProfiles.displayName,
              isActiveInUnit: sql<boolean>`(
                ${professionalProfiles.status} = 'active'
                AND ${staffMembers.status} = 'active'
                AND ${persons.status} = 'active'
                AND ${exists(db.select({ id: staffLocationLinks.id }).from(staffLocationLinks).where(and(
                  eq(staffLocationLinks.organizationId, professionalProfiles.organizationId),
                  eq(staffLocationLinks.staffMemberId, professionalProfiles.staffMemberId),
                  eq(staffLocationLinks.locationId, scope.locationId),
                  eq(staffLocationLinks.status, "active"),
                )))}
              )`,
            })
            .from(professionalProfiles)
            .innerJoin(staffMembers, and(eq(staffMembers.organizationId, professionalProfiles.organizationId), eq(staffMembers.id, professionalProfiles.staffMemberId)))
            .innerJoin(persons, and(eq(persons.organizationId, professionalProfiles.organizationId), eq(persons.id, professionalProfiles.personId)))
            .where(and(
              eq(professionalProfiles.organizationId, scope.organizationId),
              or(
                exists(db.select({id: staffLocationLinks.id}).from(staffLocationLinks).where(and(
                  eq(staffLocationLinks.organizationId, professionalProfiles.organizationId),
                  eq(staffLocationLinks.staffMemberId, professionalProfiles.staffMemberId),
                  eq(staffLocationLinks.locationId, scope.locationId),
                ))),
                exists(db.select({id:commissionEntries.id}).from(commissionEntries).where(and(
                  eq(commissionEntries.organizationId, professionalProfiles.organizationId),
                  eq(commissionEntries.professionalProfileId, professionalProfiles.id),
                  eq(commissionEntries.locationId, scope.locationId),
                  gte(commissionEntries.occurredDate,startDate),lte(commissionEntries.occurredDate,endDate),
                ))),
                exists(db.select({id:tipPayoutEntries.id}).from(tipPayoutEntries).where(and(
                  eq(tipPayoutEntries.organizationId,professionalProfiles.organizationId),
                  eq(tipPayoutEntries.professionalProfileId,professionalProfiles.id),
                  eq(tipPayoutEntries.locationId,scope.locationId),
                  gte(tipPayoutEntries.occurredDate,startDate),lte(tipPayoutEntries.occurredDate,endDate),
                ))),
              ),
            ))
            .orderBy(asc(professionalProfiles.displayName))
        : Promise.resolve([]),
      canViewAll
        ? db
            .select({
              id: services.id,
              name: services.name,
              priceCents: services.priceCents,
            })
            .from(services)
            .where(eq(services.organizationId, scope.organizationId))
            .orderBy(asc(services.name))
        : Promise.resolve([]),
      canViewAll
        ? listCommissionRules({
            actor: params.actor,
            organizationSlug: params.organizationSlug,
            locationSlug: params.locationSlug,
            includeInactive: true,
          })
        : Promise.resolve([]),
    ]);

  const entries: CommissionEntryDTO[] = entryRows.map((e) => ({
    id: e.id,
    payoutVersion: commissionPayoutVersion(e),
    commandId: e.commandId,
    commandNumber: e.commandNumberSnapshot,
    consumer: consumerByCommand.get(e.commandId),
    commandItemId: e.commandItemId,
    professionalProfileId: e.professionalProfileId,
    professionalName: e.professionalNameSnapshot,
    serviceId: e.serviceId,
    serviceName: e.serviceNameSnapshot,
    entryKind: e.entryKind,
    referenceEntryId: e.referenceEntryId,
    payoutId: e.payoutId,
    quantity: e.quantitySnapshot,
    grossServiceCents: e.grossServiceCents,
    itemDiscountCents: e.itemDiscountCents,
    globalDiscountShareCents: e.globalDiscountShareCents,
    paymentFeeShareCents: e.paymentFeeShareCents,
    calculationBaseCents: e.calculationBaseCents,
    calculationBasePolicy: e.calculationBasePolicy,
    ruleId: e.ruleId,
    ruleScopeSnapshot: e.ruleScopeSnapshot,
    ruleKindSnapshot: e.ruleKindSnapshot,
    rateBpsSnapshot: e.rateBpsSnapshot,
    fixedCentsSnapshot: e.fixedCentsSnapshot,
    ruleEffectiveFromSnapshot: e.ruleEffectiveFromSnapshot,
    ruleEffectiveUntilSnapshot: e.ruleEffectiveUntilSnapshot,
    recognitionPolicySnapshot: e.recognitionPolicySnapshot,
    unconfigured: e.unconfigured,
    commercialConditionMode: e.commercialConditionMode,
    commercialDiscountBpsSnapshot: e.commercialDiscountBpsSnapshot,
    commercialCommissionOnlySnapshot: e.commercialCommissionOnlySnapshot,
    commercialOriginalCommissionCents: e.commercialOriginalCommissionCents,
    commercialEffectiveCommissionBps: e.commercialEffectiveCommissionBps,
    commercialSalonShareCents: e.commercialSalonShareCents,
    commissionCents: e.commissionCents,
    forecastCents: e.forecastCents,
    dueCents: e.dueCents,
    status: e.status,
    occurredDate: e.occurredDate,
    closedAt: e.closedAt.toISOString(),
    reason: e.reason,
    legacyDeclaredPaid: e.isLegacyImport && e.legacyPaidFlag === false && e.status === "settled" && e.payoutId === null && Boolean(e.reason?.startsWith(DECLARED_SETTLED_REASON)),
    legacyHeldForDeduction: e.isLegacyImport && e.status === "due" && e.payoutId === null,
  }));

  const tips: TipPayoutEntryDTO[] = tipRows.map((t) => ({
    id: t.id,
    payoutVersion: tipPayoutVersion(t),
    commandId: t.commandId,
    commandNumber: t.commandNumberSnapshot,
    commandItemId: t.commandItemId,
    professionalProfileId: t.professionalProfileId,
    professionalName: t.professionalNameSnapshot,
    description: t.descriptionSnapshot,
    entryKind: t.entryKind,
    referenceTipId: t.referenceTipId,
    amountCents: t.amountCents,
    status: t.status,
    payoutId: t.payoutId,
    occurredDate: t.occurredDate,
    reason: t.reason,
  }));

  const payouts: CommissionPayoutDTO[] = payoutRows.map((p) => ({
    id: p.payout.id,
    professionalProfileId: p.payout.professionalProfileId,
    professionalName: p.payout.professionalNameSnapshot,
    totalCommissionCents: p.payout.totalCommissionCents,
    totalTipsCents: p.payout.totalTipsCents,
    totalPayoutCents: p.payout.totalPayoutCents,
    paymentReference: p.payout.paymentReference,
    notes: p.payout.notes,
    paidAt: p.payout.paidAt.toISOString(),
    recordedByName: p.recordedByName ?? null,
  }));

  // Agrega resumo por profissional
  const profMap = new Map<string, CommissionProfessionalSummaryDTO>();
  const unitProfessionalsById = new Map(unitProfs.map(p => [p.id, p]));
  const ensureProf = (id: string, name: string) => {
    let item = profMap.get(id);
    if (!item) {
      item = {
        professionalProfileId: id,
        professionalName: name,
        // A visão própria continua mostrando o histórico mesmo com perfil inativo.
        isActiveInUnit: !canViewAll || (unitProfessionalsById.get(id)?.isActiveInUnit ?? false),
        servicesCount: 0,
        unconfiguredCount: 0,
        grossBaseCents: 0,
        commissionNetCents: 0,
        forecastCents: 0,
        duePendingCents: 0,
        settledCents: 0,
        reversedNetCents: 0,
        legacyPendingCents: 0,
        legacyPendingCount: 0,
        payableEntryCount: 0,
        payableTipCount: 0,
        tipsDueCents: 0,
        tipsSettledCents: 0,
      };
      profMap.set(id, item);
    }
    return item;
  };

  const totals: CommissionsReportDTO["totals"] = {
    totalBaseCents: 0, totalCommissionNetCents: 0, totalForecastCents: 0,
    totalDuePendingCents: 0, totalSettledCents: 0,
    totalLegacyPendingCents: 0, legacyPendingCount: 0,
    totalTipsDueCents: 0, totalTipsSettledCents: 0, unconfiguredCount: 0,
  };
  for (const e of entryAgg) {
    const item = ensureProf(e.id, e.name);
    // Mantém o DTO de resumo independente dos detalhes paginados.
    item.servicesCount = e.servicesCount;
    item.grossBaseCents = e.grossBaseCents;
    item.commissionNetCents = e.net;
    item.unconfiguredCount = e.unconfiguredCount;
    item.settledCents = e.settledCents;
    item.reversedNetCents = e.reversedNetCents;
    item.legacyPendingCents = e.legacyPendingCents;
    item.legacyPendingCount = e.legacyPendingCount;
    item.forecastCents = e.forecastCents;
    item.duePendingCents = e.duePendingCents;
    item.payableEntryCount = e.payableEntryCount;
    item.legacyDueHeldCents = e.legacyDueHeldCents;
    totals.totalCommissionNetCents += e.net;
    totals.totalBaseCents += e.grossBaseCents;
    totals.totalForecastCents += e.forecastCents;
    totals.totalDuePendingCents += e.duePendingCents;
    totals.totalSettledCents += e.settledCents;
    totals.totalLegacyPendingCents += e.legacyPendingCents;
    totals.legacyPendingCount += e.legacyPendingCount;
    totals.unconfiguredCount += e.unconfiguredCount;
  }
  for (const t of tipAgg) {
    const item = ensureProf(t.id, t.name);
    item.tipsDueCents = t.tipsDueCents;
    item.tipsSettledCents = t.tipsSettledCents;
    item.payableTipCount = t.payableTipCount;
    totals.totalTipsDueCents += t.tipsDueCents;
    totals.totalTipsSettledCents += t.tipsSettledCents;
  }

  // Visão gerencial: todos os profissionais elegíveis ao contexto, inclusive
  // os que não têm apuração no recorte. Não amplia o filtro de profissional
  // nem a visão própria.
  if (canViewAll) {
    for (const p of unitProfs) {
      if (!filterProfId || p.id === filterProfId) ensureProf(p.id, p.displayName);
    }
  }

  if (includeSettlement) {
    const consumptionByProf = new Map(paged.consumptionRows.map(row => [row.id, row.cents]));
    const advanceByProf = new Map(paged.advanceRows.map(row => [row.id, row.cents]));
    const confirmedByProf = new Map(paged.confirmedRows.map(row => [row.id, row]));
    const confirmedAdjustmentDebitByProf = new Map(paged.confirmedAdjustmentDebits.map(row => [row.id, row.cents]));
    const adjustmentsByProf = new Map<string, number[]>();
    for (const row of paged.adjustmentRows) {
      const values = adjustmentsByProf.get(row.id) ?? [];
      values.push(row.amount);
      adjustmentsByProf.set(row.id, values);
    }
    for (const item of profMap.values()) {
      const id = item.professionalProfileId;
      const confirmed = confirmedByProf.get(id);
      item.settlementSummary = calculateCommissionSettlementSummary({
        commissionCents: item.commissionNetCents,
        dueCents: item.duePendingCents,
        pendingTipsCents: item.tipsDueCents,
        settledTipsCents: item.tipsSettledCents,
        confirmedAdjustmentCents: confirmed?.adjustments ?? 0,
        confirmedAdjustmentDebitCents: confirmedAdjustmentDebitByProf.get(id) ?? 0,
        openAdjustments: adjustmentsByProf.get(id),
        openConsumptionCents: consumptionByProf.get(id) ?? 0,
        openAdvanceCents: advanceByProf.get(id) ?? 0,
        confirmedConsumptionCents: confirmed?.consumption ?? 0,
        confirmedAdvanceCents: confirmed?.advance ?? 0,
      });
    }
  }

  return {
    mode: canViewAll ? "all" : "own",
    settings,
    periodOptions,
    periodWarning,
    canManageRules:
      canViewAll && scope.permissions.includes("commissions:rules_manage"),
    canManagePayouts:
      canViewAll && scope.permissions.includes("commissions:payout_manage"),
    canAdjust: canViewAll && scope.permissions.includes("commissions:adjust"),
    filters: {
      period,
      startDate,
      endDate,
      professionalProfileId: filterProfId,
      serviceId: filterServiceId,
      status: filterStatus,
    },
    totals,
    pagination,
    byProfessional: [...profMap.values()].sort((a, b) =>
      a.professionalName.localeCompare(b.professionalName, "pt-BR"),
    ),
    entries,
    tips,
    payouts,
    rules,
    professionals: unitProfs,
    services: orgServices,
  };
}

export async function adjustCommissionEntry(
  params: {
    actor: AuthenticatedActor;
    organizationSlug: string;
    locationSlug: string;
    entryId: string;
    input: unknown;
  } & AuditRequestContext,
): Promise<CommissionEntryDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commissions:adjust",
  });

  if (!isUuidValid(params.entryId)) {
    throw new DomainError("NOT_FOUND", "Lançamento de comissão não encontrado.");
  }

  const parsed = adjustCommissionEntrySchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do ajuste inválidos.",
    );
  }

  const db = getDb();
  const inserted = await db.transaction(async (tx) => {
    const [orig] = await tx
      .select()
      .from(commissionEntries)
      .where(
        and(
          eq(commissionEntries.organizationId, scope.organizationId),
          eq(commissionEntries.locationId, scope.locationId),
          eq(commissionEntries.id, params.entryId),
        ),
      )
      .for("update")
      .limit(1);

    if (!orig) {
      throw new DomainError(
        "NOT_FOUND",
        "Lançamento de comissão não encontrado nesta unidade.",
      );
    }

    if (orig.isLegacyImport && orig.status === "due") {
      throw new DomainError("CONFLICT", "Comissão legada devida aguarda conferência de consumo interno antes de ajuste ou repasse.");
    }
    if (orig.status === "legacy_pending_reconciliation") {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Comissão legada aguardando conciliação não permite ajustes operacionais antes da revisão da última folha paga.",
      );
    }

    if (orig.entryKind !== "original") {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Selecione o lançamento original de comissão para registrar um ajuste compensatório.",
      );
    }

    const [adj] = await tx
      .insert(commissionEntries)
      .values({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        commandId: orig.commandId,
        commandItemId: orig.commandItemId,
        professionalProfileId: orig.professionalProfileId,
        serviceId: orig.serviceId,
        entryKind: "adjustment",
        referenceEntryId: orig.id,
        commandNumberSnapshot: orig.commandNumberSnapshot,
        serviceNameSnapshot: orig.serviceNameSnapshot,
        professionalNameSnapshot: orig.professionalNameSnapshot,
        quantitySnapshot: orig.quantitySnapshot,
        grossServiceCents: orig.grossServiceCents,
        itemDiscountCents: orig.itemDiscountCents,
        globalDiscountShareCents: orig.globalDiscountShareCents,
        paymentFeeShareCents: orig.paymentFeeShareCents,
        calculationBaseCents: orig.calculationBaseCents,
        calculationBasePolicy: orig.calculationBasePolicy,
        ruleId: orig.ruleId,
        ruleScopeSnapshot: orig.ruleScopeSnapshot,
        ruleKindSnapshot: orig.ruleKindSnapshot,
        rateBpsSnapshot: orig.rateBpsSnapshot,
        fixedCentsSnapshot: orig.fixedCentsSnapshot,
        ruleEffectiveFromSnapshot: orig.ruleEffectiveFromSnapshot,
        ruleEffectiveUntilSnapshot: orig.ruleEffectiveUntilSnapshot,
        recognitionPolicySnapshot: orig.recognitionPolicySnapshot,
        unconfigured: orig.unconfigured,
        commercialConditionMode: orig.commercialConditionMode,
        commercialConditionRevisionId: orig.commercialConditionRevisionId,
        commercialDiscountBpsSnapshot: orig.commercialDiscountBpsSnapshot,
        commercialCommissionOnlySnapshot: orig.commercialCommissionOnlySnapshot,
        commercialOriginalCommissionCents: orig.commercialOriginalCommissionCents,
        commercialEffectiveCommissionBps: orig.commercialEffectiveCommissionBps,
        commercialSalonShareCents: orig.commercialSalonShareCents,
        commissionCents: parsed.data.deltaCents,
        forecastCents: 0,
        dueCents: parsed.data.deltaCents,
        status: "adjusted",
        occurredDate: orig.occurredDate,
        closedAt: orig.closedAt,
        reason: parsed.data.reason,
        recordedByUserId: params.actor.userId,
      })
      .returning();

    return adj!;
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "commission_entry.adjusted",
    targetType: "commission_entry",
    targetId: inserted.id,
    outcome: "succeeded",
    metadata: {
      referenceEntryId: params.entryId,
      deltaCents: inserted.commissionCents,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    id: inserted.id,
    payoutVersion: commissionPayoutVersion(inserted),
    commandId: inserted.commandId,
    commandNumber: inserted.commandNumberSnapshot,
    commandItemId: inserted.commandItemId,
    professionalProfileId: inserted.professionalProfileId,
    professionalName: inserted.professionalNameSnapshot,
    serviceId: inserted.serviceId,
    serviceName: inserted.serviceNameSnapshot,
    entryKind: inserted.entryKind,
    referenceEntryId: inserted.referenceEntryId,
    payoutId: inserted.payoutId,
    quantity: inserted.quantitySnapshot,
    grossServiceCents: inserted.grossServiceCents,
    itemDiscountCents: inserted.itemDiscountCents,
    globalDiscountShareCents: inserted.globalDiscountShareCents,
    paymentFeeShareCents: inserted.paymentFeeShareCents,
    calculationBaseCents: inserted.calculationBaseCents,
    calculationBasePolicy: inserted.calculationBasePolicy,
    ruleId: inserted.ruleId,
    ruleScopeSnapshot: inserted.ruleScopeSnapshot,
    ruleKindSnapshot: inserted.ruleKindSnapshot,
    rateBpsSnapshot: inserted.rateBpsSnapshot,
    fixedCentsSnapshot: inserted.fixedCentsSnapshot,
    ruleEffectiveFromSnapshot: inserted.ruleEffectiveFromSnapshot,
    ruleEffectiveUntilSnapshot: inserted.ruleEffectiveUntilSnapshot,
    recognitionPolicySnapshot: inserted.recognitionPolicySnapshot,
    unconfigured: inserted.unconfigured,
    commercialConditionMode: inserted.commercialConditionMode,
    commercialDiscountBpsSnapshot: inserted.commercialDiscountBpsSnapshot,
    commercialCommissionOnlySnapshot: inserted.commercialCommissionOnlySnapshot,
    commercialOriginalCommissionCents: inserted.commercialOriginalCommissionCents,
    commercialEffectiveCommissionBps: inserted.commercialEffectiveCommissionBps,
    commercialSalonShareCents: inserted.commercialSalonShareCents,
    commissionCents: inserted.commissionCents,
    forecastCents: inserted.forecastCents,
    dueCents: inserted.dueCents,
    status: inserted.status,
    occurredDate: inserted.occurredDate,
    closedAt: inserted.closedAt.toISOString(),
    reason: inserted.reason,
  };
}

export async function createCommissionPayout(
  params: {
    actor: AuthenticatedActor;
    organizationSlug: string;
    locationSlug: string;
    input: unknown;
  } & AuditRequestContext,
): Promise<CommissionPayoutDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commissions:payout_manage",
  });

  const parsed = createCommissionPayoutSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do repasse manual inválidos.",
    );
  }

  const { professionalProfileId, entryIds, tipIds, paymentReference, notes, expectedEntries, expectedTips } =
    parsed.data;

  if (entryIds.length === 0 && tipIds.length === 0) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Selecione ao menos uma comissão devida ou gorjeta para registrar o repasse manual.",
    );
  }

  const db = getDb();
  const payout = await db.transaction(async (tx) => {
    const [prof] = await tx
      .select({
        id: professionalProfiles.id,
        displayName: professionalProfiles.displayName,
      })
      .from(professionalProfiles)
      .where(
        and(
          eq(professionalProfiles.organizationId, scope.organizationId),
          eq(professionalProfiles.id, professionalProfileId),
        ),
      )
      .limit(1);

    if (!prof) {
      throw new DomainError(
        "NOT_FOUND",
        "Profissional não encontrado neste salão.",
      );
    }

    const [legacyHeld] = await tx.select({ id: commissionEntries.id }).from(commissionEntries).where(and(
      eq(commissionEntries.organizationId, scope.organizationId), eq(commissionEntries.locationId, scope.locationId),
      eq(commissionEntries.professionalProfileId, professionalProfileId), eq(commissionEntries.isLegacyImport, true),
      eq(commissionEntries.status, "due"), isNull(commissionEntries.payoutId),
      sql`${commissionEntries.dueCents} > 0`
    )).limit(1);
    if (legacyHeld) throw new DomainError("CONFLICT", "Repasse aguarda a conferência dos descontos de consumo interno do legado.");
    const lockedEntries =
      entryIds.length > 0
        ? await tx
            .select()
            .from(commissionEntries)
            .where(
              and(
                eq(commissionEntries.organizationId, scope.organizationId),
                eq(commissionEntries.locationId, scope.locationId),
                eq(
                  commissionEntries.professionalProfileId,
                  professionalProfileId,
                ),
                inArray(commissionEntries.id, entryIds),
              ),
            )
            .orderBy(asc(commissionEntries.id))
            .for("update")
        : [];

    if (lockedEntries.length !== entryIds.length) {
      throw new DomainError(
        "NOT_FOUND",
        "Um ou mais lançamentos de comissão não foram encontrados para este profissional nesta unidade.",
      );
    }

    for (const e of lockedEntries) {
      if (e.isLegacyImport && e.status === "due") throw new DomainError("CONFLICT", "Comissão legada devida aguarda conferência dos descontos de consumo interno.");
      if (e.payoutId !== null || e.status === "settled") {
        throw new DomainError(
          "CONFLICT",
          "Um dos lançamentos selecionados já foi liquidado em outro repasse.",
        );
      }
      if (e.status === "legacy_pending_reconciliation") {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Comissão legada aguardando conciliação da última folha paga não pode entrar em repasse operacional.",
        );
      }
      if (e.status === "forecast") {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Não é permitido dar baixa em comissão apenas prevista; aguarde o recebimento das parcelas.",
        );
      }
      if (e.status === "reversed" && e.dueCents === 0) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Lançamento estornado sem saldo devido não pode entrar em repasse.",
        );
      }
    }

    const lockedTips =
      tipIds.length > 0
        ? await tx
            .select()
            .from(tipPayoutEntries)
            .where(
              and(
                eq(tipPayoutEntries.organizationId, scope.organizationId),
                eq(tipPayoutEntries.locationId, scope.locationId),
                eq(tipPayoutEntries.professionalProfileId, professionalProfileId),
                inArray(tipPayoutEntries.id, tipIds),
              ),
            )
            .orderBy(asc(tipPayoutEntries.id))
            .for("update")
        : [];

    if (lockedTips.length !== tipIds.length) {
      throw new DomainError(
        "NOT_FOUND",
        "Uma ou mais gorjetas selecionadas não foram encontradas para este profissional.",
      );
    }

    for (const t of lockedTips) {
      if (t.payoutId !== null || t.status !== "due" || t.amountCents <= 0) {
        throw new DomainError(
          "CONFLICT",
          "Uma das gorjetas selecionadas já foi repassada ou estornada.",
        );
      }
    }

    // Compare seleção e valores exatos dentro dos mesmos bloqueios que precedem
    // a baixa. Clientes de versão antiga que não enviam prova jamais pagam um
    // lançamento recalculado inadvertidamente; devem recarregar a tela.
    function verifyExpected(
      actual: PayoutExpectation[],
      expected: PayoutExpectation[] | undefined,
    ) {
      if (actual.length === 0 && (!expected || expected.length === 0)) return;
      const values = new Map(expected?.map(e => [e.id, e]));
      if (!expected || expected.length !== actual.length || values.size !== actual.length ||
          actual.some(e => {
            const shown = values.get(e.id);
            return !shown || shown.amountCents !== e.amountCents || shown.version !== e.version;
          })) {
        throw new DomainError("CONFLICT",
          "Os valores ou a seleção do repasse mudaram (ou a tela está desatualizada). Atualize as comissões e confira o repasse novamente antes de confirmar.");
      }
    }
    verifyExpected(lockedEntries.map(e => ({ id: e.id, amountCents: e.dueCents, version: commissionPayoutVersion(e) })), expectedEntries);
    verifyExpected(lockedTips.map(t => ({ id: t.id, amountCents: t.amountCents, version: tipPayoutVersion(t) })), expectedTips);

    const totalCommissionCents = lockedEntries.reduce(
      (acc, e) => acc + e.dueCents,
      0,
    );
    const totalTipsCents = lockedTips.reduce((acc, t) => acc + t.amountCents, 0);
    const totalPayoutCents = totalCommissionCents + totalTipsCents;

    if (totalPayoutCents < 0) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "O valor líquido do repasse manual não pode ser negativo.",
      );
    }

    const now = new Date();
    const [created] = await tx
      .insert(commissionPayouts)
      .values({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        professionalProfileId,
        professionalNameSnapshot: prof.displayName,
        totalCommissionCents,
        totalTipsCents,
        totalPayoutCents,
        paymentReference: paymentReference ?? null,
        notes: notes ?? null,
        paidAt: now,
        recordedByUserId: params.actor.userId,
      })
      .returning();

    if (lockedEntries.length > 0) {
      await tx
        .update(commissionEntries)
        .set({
          payoutId: created!.id,
          status: "settled",
          updatedAt: now,
        })
        .where(
          and(
            eq(commissionEntries.organizationId, scope.organizationId),
            inArray(
              commissionEntries.id,
              lockedEntries.map((e) => e.id),
            ),
          ),
        );
    }

    if (lockedTips.length > 0) {
      await tx
        .update(tipPayoutEntries)
        .set({
          payoutId: created!.id,
          status: "settled",
          updatedAt: now,
        })
        .where(
          and(
            eq(tipPayoutEntries.organizationId, scope.organizationId),
            inArray(
              tipPayoutEntries.id,
              lockedTips.map((t) => t.id),
            ),
          ),
        );
    }

    return created!;
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "commission_payout.recorded",
    targetType: "commission_payout",
    targetId: payout.id,
    outcome: "succeeded",
    metadata: {
      professionalProfileId,
      totalCommissionCents: payout.totalCommissionCents,
      totalTipsCents: payout.totalTipsCents,
      totalPayoutCents: payout.totalPayoutCents,
      entriesCount: entryIds.length,
      tipsCount: tipIds.length,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    id: payout.id,
    professionalProfileId: payout.professionalProfileId,
    professionalName: payout.professionalNameSnapshot,
    totalCommissionCents: payout.totalCommissionCents,
    totalTipsCents: payout.totalTipsCents,
    totalPayoutCents: payout.totalPayoutCents,
    paymentReference: payout.paymentReference,
    notes: payout.notes,
    paidAt: payout.paidAt.toISOString(),
    recordedByName: params.actor.name,
  };
}

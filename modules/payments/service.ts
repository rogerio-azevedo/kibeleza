import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import {
  commandHistoryEvents,
  commandPaymentInstallments,
  commandPayments,
  commands,
  financialAccounts,
  paymentMethodRules,
  paymentMethods,
  user,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import {
  calculateBpsCents,
  formatBpsPercentPtBr,
  formatCurrencyCentsPtBr,
  splitInstallmentsLastAbsorbs,
} from "@/lib/money";
import { addDaysToIsoDate, getTodayIsoInTimeZone } from "@/lib/time-slots";
import { recordAuditEvent } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import {
  checkLocationAccess,
  requireLocationAccess,
} from "@/modules/authorization/service";
import type { PaymentMethodType } from "@/db/schema/payments";
import { uuidParamSchema } from "@/modules/commands/schemas";
import {
  cancelOrReversePaymentSchema,
  createPaymentMethodRuleSchema,
  createPaymentMethodSchema,
  recordCommandPaymentSchema,
  updatePaymentMethodRuleSchema,
  updatePaymentMethodSchema,
  type CommandPaymentDTO,
  type CommandPaymentInstallmentDTO,
  type CommandPaymentsSummaryDTO,
  type PaymentDestinationAccountDTO,
  type PaymentMethodDTO,
  type PaymentMethodRuleDTO,
} from "./schemas";

import { isCompatiblePaymentDestination } from "./destination-accounts";

type DbOrTx = Pick<Database, "select" | "insert" | "update">;

async function resolveConfiguredPaymentDestination(params: {
  db: DbOrTx;
  organizationId: string;
  locationId: string;
  methodType: PaymentMethodType;
  accountId: string | null;
  legacyLabel?: string;
}): Promise<{ destinationAccountId: string | null; destinationLabel: string }> {
  if (!params.accountId) {
    const label = params.legacyLabel ?? (params.methodType === "cash" ? "Caixa da sessão aberta" : null);
    if (!label) {
      throw new DomainError("VALIDATION_ERROR", "Selecione uma conta de destino.");
    }
    return { destinationAccountId: null, destinationLabel: label };
  }
  const [account] = await params.db
    .select({ id: financialAccounts.id, name: financialAccounts.name, accountType: financialAccounts.accountType })
    .from(financialAccounts)
    .where(and(
      eq(financialAccounts.id, params.accountId),
      eq(financialAccounts.organizationId, params.organizationId),
      eq(financialAccounts.locationId, params.locationId),
      eq(financialAccounts.status, "active"),
    ))
    .limit(1);
  if (!account || !isCompatiblePaymentDestination(params.methodType, account.accountType)) {
    throw new DomainError("VALIDATION_ERROR", "Selecione uma conta financeira ativa e compatível com o meio de pagamento desta unidade.");
  }
  return { destinationAccountId: account.id, destinationLabel: account.name };
}

/** Somente nomes, tipos e identificadores; não expõe saldos nem movimentos. */
export async function listPaymentDestinationAccounts(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
}): Promise<PaymentDestinationAccountDTO[]> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "payments:config_manage",
  });
  return getDb().select({
    id: financialAccounts.id,
    name: financialAccounts.name,
    accountType: financialAccounts.accountType,
  }).from(financialAccounts).where(and(
    eq(financialAccounts.organizationId, scope.organizationId),
    eq(financialAccounts.locationId, scope.locationId),
    eq(financialAccounts.status, "active"),
  )).orderBy(asc(financialAccounts.name));
}

function getPgErrorCode(error: unknown): { code?: string; constraint?: string } {
  if (!error || typeof error !== "object") return {};
  const err = error as {
    code?: string;
    constraint?: string;
    cause?: { code?: string; constraint?: string };
  };
  return {
    code: err.code ?? err.cause?.code,
    constraint: err.constraint ?? err.cause?.constraint,
  };
}

function isRuleEffectiveOnDate(
  rule: { effectiveFrom: string; effectiveUntil: string | null },
  dateIso: string,
): boolean {
  if (rule.effectiveFrom > dateIso) return false;
  if (rule.effectiveUntil && rule.effectiveUntil < dateIso) return false;
  return true;
}

/**
 * Resolve determinísticamente a regra vigente de taxa e prazo para um pagamento:
 * 1) Regra ativa vigente que casa faixa de parcelas + bandeira exata
 * 2) Regra ativa vigente que casa faixa de parcelas sem bandeira (genérica)
 * 3) Padrão configurado no próprio meio de pagamento
 */
export function resolveEffectivePaymentFeeAndSettlement(params: {
  method: {
    defaultFeeBps: number;
    defaultSettlementDays: number;
  };
  rules: ReadonlyArray<{
    cardBrand: string | null;
    minInstallments: number;
    maxInstallments: number;
    feeBps: number;
    settlementDays: number;
    effectiveFrom: string;
    effectiveUntil: string | null;
    status: "active" | "inactive";
  }>;
  cardBrand: string | null;
  installmentsCount: number;
  referenceDateIso: string;
}): { feeBps: number; settlementDays: number } {
  const matching = params.rules.filter(
    (r) =>
      r.status === "active" &&
      isRuleEffectiveOnDate(r, params.referenceDateIso) &&
      params.installmentsCount >= r.minInstallments &&
      params.installmentsCount <= r.maxInstallments &&
      (r.cardBrand === null ||
        (params.cardBrand !== null &&
          r.cardBrand.toLowerCase() === params.cardBrand.toLowerCase())),
  );

  if (matching.length === 0) {
    return {
      feeBps: params.method.defaultFeeBps,
      settlementDays: params.method.defaultSettlementDays,
    };
  }

  matching.sort((a, b) => {
    const aExact = a.cardBrand !== null ? 1 : 0;
    const bExact = b.cardBrand !== null ? 1 : 0;
    if (bExact !== aExact) return bExact - aExact;
    const aSpan = a.maxInstallments - a.minInstallments;
    const bSpan = b.maxInstallments - b.minInstallments;
    if (aSpan !== bSpan) return aSpan - bSpan;
    return b.effectiveFrom.localeCompare(a.effectiveFrom);
  });

  const best = matching[0]!;
  return {
    feeBps: best.feeBps,
    settlementDays: best.settlementDays,
  };
}

/**
 * Calcula parcelas determinísticas com conservação exata de centavos
 * (última parcela absorve diferenças de bruto e de taxa).
 */
export function buildDeterministicInstallmentSchedule(params: {
  appliedAmountCents: number;
  feeBps: number;
  installmentsCount: number;
  settlementDays: number;
  referenceDateIso: string;
  dueDateIso: string | null;
  isCreditReceivable: boolean;
}): {
  feeAmountCents: number;
  netAmountCents: number;
  firstExpectedSettlementDate: string;
  installments: Array<{
    installmentNumber: number;
    totalInstallments: number;
    grossCents: number;
    feeCents: number;
    netCents: number;
    expectedSettlementDate: string;
  }>;
} {
  const feeAmountCents = calculateBpsCents(
    params.appliedAmountCents,
    params.feeBps,
  );
  const netAmountCents = params.appliedAmountCents - feeAmountCents;
  const grossParts = splitInstallmentsLastAbsorbs(
    params.appliedAmountCents,
    params.installmentsCount,
  );
  const feeParts = splitInstallmentsLastAbsorbs(
    feeAmountCents,
    params.installmentsCount,
  );

  const installments = grossParts.map((gross, idx) => {
    const instNum = idx + 1;
    const fee = feeParts[idx]!;
    let expectedDate: string;
    if (params.isCreditReceivable && params.dueDateIso) {
      expectedDate = addDaysToIsoDate(params.dueDateIso, idx * 30);
    } else if (params.installmentsCount > 1) {
      const stepDays = params.settlementDays > 0 ? params.settlementDays : 30;
      expectedDate = addDaysToIsoDate(
        params.referenceDateIso,
        stepDays * instNum,
      );
    } else {
      expectedDate = addDaysToIsoDate(
        params.referenceDateIso,
        params.settlementDays,
      );
    }

    return {
      installmentNumber: instNum,
      totalInstallments: params.installmentsCount,
      grossCents: gross,
      feeCents: fee,
      netCents: gross - fee,
      expectedSettlementDate: expectedDate,
    };
  });

  return {
    feeAmountCents,
    netAmountCents,
    firstExpectedSettlementDate:
      installments[0]?.expectedSettlementDate ?? params.referenceDateIso,
    installments,
  };
}

// ============================================================================
// CONFIGURAÇÃO DE MEIOS E REGRAS DE PAGAMENTO (GERENCIAL)
// ============================================================================

export async function listPaymentMethods(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  includeInactive?: boolean;
}): Promise<PaymentMethodDTO[]> {
  const scope = await checkLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "operations:view",
  });

  if (
    !scope ||
    (!scope.permissions.includes("payments:config_view") &&
      !scope.permissions.includes("payments:record") &&
      !scope.permissions.includes("commands:view"))
  ) {
    throw new DomainError(
      "FORBIDDEN",
      "Você não tem permissão para consultar meios de pagamento nesta unidade.",
    );
  }

  const db = getDb();
  const canSeeInactive =
    Boolean(params.includeInactive) &&
    scope.permissions.includes("payments:config_view");

  const conditions = [
    eq(paymentMethods.organizationId, scope.organizationId),
    eq(paymentMethods.locationId, scope.locationId),
  ];
  if (!canSeeInactive) {
    conditions.push(eq(paymentMethods.status, "active"));
  }

  const methods = await db
    .select()
    .from(paymentMethods)
    .where(and(...conditions))
    .orderBy(asc(paymentMethods.sortOrder), asc(paymentMethods.name));

  if (methods.length === 0) return [];

  const ruleRows = await db
    .select()
    .from(paymentMethodRules)
    .where(
      and(
        eq(paymentMethodRules.organizationId, scope.organizationId),
        eq(paymentMethodRules.locationId, scope.locationId),
        inArray(
          paymentMethodRules.paymentMethodId,
          methods.map((m) => m.id),
        ),
        ...(canSeeInactive ? [] : [eq(paymentMethodRules.status, "active")]),
      ),
    )
    .orderBy(
      asc(paymentMethodRules.minInstallments),
      asc(paymentMethodRules.cardBrand),
    );

  const rulesByMethod = new Map<string, PaymentMethodRuleDTO[]>();
  for (const r of ruleRows) {
    const arr = rulesByMethod.get(r.paymentMethodId) ?? [];
    arr.push({
      id: r.id,
      paymentMethodId: r.paymentMethodId,
      cardBrand: r.cardBrand,
      minInstallments: r.minInstallments,
      maxInstallments: r.maxInstallments,
      feeBps: r.feeBps,
      settlementDays: r.settlementDays,
      effectiveFrom: r.effectiveFrom,
      effectiveUntil: r.effectiveUntil,
      status: r.status,
      version: r.version,
    });
    rulesByMethod.set(r.paymentMethodId, arr);
  }

  return methods.map((m) => ({
    id: m.id,
    name: m.name,
    methodType: m.methodType,
    destinationLabel: m.destinationLabel,
    destinationAccountId: m.destinationAccountId,
    requiresOpenCashSession: m.requiresOpenCashSession,
    acceptsCardBrand: m.acceptsCardBrand,
    allowedBrands: m.allowedBrands,
    maxInstallments: m.maxInstallments,
    defaultSettlementDays: m.defaultSettlementDays,
    defaultFeeBps: m.defaultFeeBps,
    status: m.status,
    sortOrder: m.sortOrder,
    effectiveFrom: m.effectiveFrom,
    effectiveUntil: m.effectiveUntil,
    version: m.version,
    rules: rulesByMethod.get(m.id) ?? [],
  }));
}

export async function createPaymentMethod(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<PaymentMethodDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "payments:config_manage",
  });

  const parsed = createPaymentMethodSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do meio de pagamento inválidos.",
    );
  }

  const data = parsed.data;
  const isCard =
    data.methodType === "debit_card" || data.methodType === "credit_card";
  const todayIso = getTodayIsoInTimeZone(scope.locationTimezone);

  const db = getDb();
  const destination = await resolveConfiguredPaymentDestination({
    db,
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    methodType: data.methodType,
    accountId: data.destinationAccountId ?? null,
    legacyLabel: data.destinationLabel,
  });
  const [inserted] = await db
    .insert(paymentMethods)
    .values({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      name: data.name,
      methodType: data.methodType,
      ...destination,
      requiresOpenCashSession:
        data.requiresOpenCashSession ?? data.methodType === "cash",
      acceptsCardBrand: isCard,
      allowedBrands: isCard ? Array.from(new Set(data.allowedBrands)) : [],
      maxInstallments: data.maxInstallments,
      defaultSettlementDays: data.defaultSettlementDays,
      defaultFeeBps: data.defaultFeeBps,
      status: "active",
      sortOrder: data.sortOrder,
      effectiveFrom: data.effectiveFrom ?? todayIso,
      effectiveUntil: data.effectiveUntil,
      version: 1,
      createdByUserId: params.actor.userId,
      updatedByUserId: params.actor.userId,
    })
    .returning();

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "payment_method.created",
    targetType: "payment_method",
    targetId: inserted!.id,
    outcome: "succeeded",
    metadata: {
      methodType: inserted!.methodType,
      defaultFeeBps: inserted!.defaultFeeBps,
      maxInstallments: inserted!.maxInstallments,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    id: inserted!.id,
    name: inserted!.name,
    methodType: inserted!.methodType,
    destinationLabel: inserted!.destinationLabel,
    destinationAccountId: inserted!.destinationAccountId,
    requiresOpenCashSession: inserted!.requiresOpenCashSession,
    acceptsCardBrand: inserted!.acceptsCardBrand,
    allowedBrands: inserted!.allowedBrands,
    maxInstallments: inserted!.maxInstallments,
    defaultSettlementDays: inserted!.defaultSettlementDays,
    defaultFeeBps: inserted!.defaultFeeBps,
    status: inserted!.status,
    sortOrder: inserted!.sortOrder,
    effectiveFrom: inserted!.effectiveFrom,
    effectiveUntil: inserted!.effectiveUntil,
    version: inserted!.version,
    rules: [],
  };
}

export async function updatePaymentMethod(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  paymentMethodId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<PaymentMethodDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "payments:config_manage",
  });

  if (!uuidParamSchema.safeParse(params.paymentMethodId).success) {
    throw new DomainError("NOT_FOUND", "Meio de pagamento não encontrado.");
  }

  const parsed = updatePaymentMethodSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados inválidos para o meio de pagamento.",
    );
  }

  const db = getDb();
  const [existing] = await db
    .select()
    .from(paymentMethods)
    .where(
      and(
        eq(paymentMethods.organizationId, scope.organizationId),
        eq(paymentMethods.locationId, scope.locationId),
        eq(paymentMethods.id, params.paymentMethodId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new DomainError(
      "NOT_FOUND",
      "Meio de pagamento não encontrado nesta unidade.",
    );
  }

  if (existing.version !== parsed.data.expectedVersion) {
    throw new DomainError(
      "CONFLICT",
      "Este meio de pagamento foi alterado por outra pessoa. Recarregue antes de salvar.",
    );
  }

  const data = parsed.data;
  const isCard =
    data.methodType === "debit_card" || data.methodType === "credit_card";
  const nextStatus = data.status ?? existing.status;
  const accountId =
    data.destinationAccountId === undefined ? existing.destinationAccountId : data.destinationAccountId;
  // Inativar um meio é sempre possível, inclusive se a conta vinculada já foi inativada.
  const statusOnlyInactivation =
    nextStatus === "inactive" && data.destinationAccountId === undefined &&
    data.methodType === existing.methodType;
  const destination = statusOnlyInactivation
    ? { destinationAccountId: existing.destinationAccountId, destinationLabel: existing.destinationLabel }
    : await resolveConfiguredPaymentDestination({
      db,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      methodType: data.methodType,
      accountId,
      legacyLabel: data.destinationLabel ?? existing.destinationLabel,
    });

  // Não redirecionar silenciosamente pagamentos já lançados com um destino explícito.
  if (existing.destinationAccountId && existing.destinationAccountId !== destination.destinationAccountId) {
    const [staged] = await db.select({ id: commandPayments.id }).from(commandPayments).where(and(
      eq(commandPayments.organizationId, scope.organizationId),
      eq(commandPayments.locationId, scope.locationId),
      eq(commandPayments.paymentMethodId, existing.id),
      eq(commandPayments.status, "staged"),
    )).limit(1);
    if (staged) {
      throw new DomainError("CONFLICT", "Há pagamentos ainda não fechados neste meio. Finalize ou remova os lançamentos antes de trocar a conta de destino.");
    }
  }

  const [updated] = await db
    .update(paymentMethods)
    .set({
      name: data.name,
      methodType: data.methodType,
      ...destination,
      requiresOpenCashSession:
        data.requiresOpenCashSession ?? existing.requiresOpenCashSession,
      acceptsCardBrand: isCard,
      allowedBrands: isCard ? Array.from(new Set(data.allowedBrands)) : [],
      maxInstallments: data.maxInstallments,
      defaultSettlementDays: data.defaultSettlementDays,
      defaultFeeBps: data.defaultFeeBps,
      status: nextStatus,
      inactivatedAt:
        nextStatus === "inactive" ? existing.inactivatedAt ?? new Date() : null,
      sortOrder: data.sortOrder,
      effectiveFrom: data.effectiveFrom ?? existing.effectiveFrom,
      effectiveUntil: data.effectiveUntil,
      version: existing.version + 1,
      updatedByUserId: params.actor.userId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(paymentMethods.organizationId, scope.organizationId),
        eq(paymentMethods.locationId, scope.locationId),
        eq(paymentMethods.id, existing.id),
        eq(paymentMethods.version, existing.version),
      ),
    )
    .returning();

  if (!updated) {
    throw new DomainError(
      "CONFLICT",
      "Conflito de versão ao atualizar meio de pagamento.",
    );
  }

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action:
      nextStatus !== existing.status
        ? nextStatus === "inactive"
          ? "payment_method.inactivated"
          : "payment_method.restored"
        : "payment_method.updated",
    targetType: "payment_method",
    targetId: updated.id,
    outcome: "succeeded",
    metadata: {
      previousFeeBps: existing.defaultFeeBps,
      newFeeBps: updated.defaultFeeBps,
      status: updated.status,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  const all = await listPaymentMethods({
    actor: params.actor,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    includeInactive: true,
  });
  return all.find((m) => m.id === updated.id)!;
}

export async function createPaymentMethodRule(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  paymentMethodId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<PaymentMethodRuleDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "payments:config_manage",
  });

  if (!uuidParamSchema.safeParse(params.paymentMethodId).success) {
    throw new DomainError("NOT_FOUND", "Meio de pagamento não encontrado.");
  }

  const parsed = createPaymentMethodRuleSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados da regra de taxa inválidos.",
    );
  }

  const db = getDb();
  const [method] = await db
    .select()
    .from(paymentMethods)
    .where(
      and(
        eq(paymentMethods.organizationId, scope.organizationId),
        eq(paymentMethods.locationId, scope.locationId),
        eq(paymentMethods.id, params.paymentMethodId),
      ),
    )
    .limit(1);

  if (!method) {
    throw new DomainError(
      "NOT_FOUND",
      "Meio de pagamento não encontrado nesta unidade.",
    );
  }

  if (parsed.data.maxInstallments > method.maxInstallments) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `A faixa de parcelas (${parsed.data.maxInstallments}x) ultrapassa o limite configurado no meio (${method.maxInstallments}x).`,
    );
  }

  if (parsed.data.cardBrand && !method.acceptsCardBrand) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Bandeira específica só pode ser configurada em cartões.",
    );
  }

  const todayIso = getTodayIsoInTimeZone(scope.locationTimezone);

  const [inserted] = await db
    .insert(paymentMethodRules)
    .values({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      paymentMethodId: method.id,
      cardBrand: parsed.data.cardBrand,
      minInstallments: parsed.data.minInstallments,
      maxInstallments: parsed.data.maxInstallments,
      feeBps: parsed.data.feeBps,
      settlementDays: parsed.data.settlementDays,
      effectiveFrom: parsed.data.effectiveFrom ?? todayIso,
      effectiveUntil: parsed.data.effectiveUntil,
      status: "active",
      version: 1,
      createdByUserId: params.actor.userId,
      updatedByUserId: params.actor.userId,
    })
    .returning();

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "payment_method_rule.created",
    targetType: "payment_method_rule",
    targetId: inserted!.id,
    outcome: "succeeded",
    metadata: {
      paymentMethodId: method.id,
      feeBps: inserted!.feeBps,
      settlementDays: inserted!.settlementDays,
      minInstallments: inserted!.minInstallments,
      maxInstallments: inserted!.maxInstallments,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    id: inserted!.id,
    paymentMethodId: inserted!.paymentMethodId,
    cardBrand: inserted!.cardBrand,
    minInstallments: inserted!.minInstallments,
    maxInstallments: inserted!.maxInstallments,
    feeBps: inserted!.feeBps,
    settlementDays: inserted!.settlementDays,
    effectiveFrom: inserted!.effectiveFrom,
    effectiveUntil: inserted!.effectiveUntil,
    status: inserted!.status,
    version: inserted!.version,
  };
}

export async function updatePaymentMethodRule(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  paymentMethodId: string;
  ruleId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<PaymentMethodRuleDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "payments:config_manage",
  });

  if (
    !uuidParamSchema.safeParse(params.paymentMethodId).success ||
    !uuidParamSchema.safeParse(params.ruleId).success
  ) {
    throw new DomainError("NOT_FOUND", "Regra de pagamento não encontrada.");
  }

  const parsed = updatePaymentMethodRuleSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados inválidos para a regra.",
    );
  }

  const db = getDb();
  const [existing] = await db
    .select()
    .from(paymentMethodRules)
    .where(
      and(
        eq(paymentMethodRules.organizationId, scope.organizationId),
        eq(paymentMethodRules.locationId, scope.locationId),
        eq(paymentMethodRules.paymentMethodId, params.paymentMethodId),
        eq(paymentMethodRules.id, params.ruleId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new DomainError("NOT_FOUND", "Regra não encontrada nesta unidade.");
  }

  if (existing.version !== parsed.data.expectedVersion) {
    throw new DomainError(
      "CONFLICT",
      "Esta regra foi atualizada por outra pessoa.",
    );
  }

  const [updated] = await db
    .update(paymentMethodRules)
    .set({
      cardBrand: parsed.data.cardBrand,
      minInstallments: parsed.data.minInstallments,
      maxInstallments: parsed.data.maxInstallments,
      feeBps: parsed.data.feeBps,
      settlementDays: parsed.data.settlementDays,
      effectiveFrom: parsed.data.effectiveFrom ?? existing.effectiveFrom,
      effectiveUntil: parsed.data.effectiveUntil,
      status: parsed.data.status ?? existing.status,
      version: existing.version + 1,
      updatedByUserId: params.actor.userId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(paymentMethodRules.organizationId, scope.organizationId),
        eq(paymentMethodRules.id, existing.id),
        eq(paymentMethodRules.version, existing.version),
      ),
    )
    .returning();

  if (!updated) {
    throw new DomainError("CONFLICT", "Conflito ao atualizar regra.");
  }

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "payment_method_rule.updated",
    targetType: "payment_method_rule",
    targetId: updated.id,
    outcome: "succeeded",
    metadata: {
      feeBps: updated.feeBps,
      settlementDays: updated.settlementDays,
      status: updated.status,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    id: updated.id,
    paymentMethodId: updated.paymentMethodId,
    cardBrand: updated.cardBrand,
    minInstallments: updated.minInstallments,
    maxInstallments: updated.maxInstallments,
    feeBps: updated.feeBps,
    settlementDays: updated.settlementDays,
    effectiveFrom: updated.effectiveFrom,
    effectiveUntil: updated.effectiveUntil,
    status: updated.status,
    version: updated.version,
  };
}

// ============================================================================
// LANÇAMENTO DE PAGAMENTOS NA COMANDA (DIVIDIDO, TROCO, PARCELAS, A PRAZO)
// ============================================================================

export async function loadCommandPaymentsSummaryInternal(params: {
  db: DbOrTx;
  organizationId: string;
  locationId: string;
  commandId: string;
  commandNetTotalCents: number;
  permissions: {
    canRecord: boolean;
    canCreditSale: boolean;
    canReverse: boolean;
  };
}): Promise<CommandPaymentsSummaryDTO> {
  const payRows = await params.db
    .select({
      id: commandPayments.id,
      paymentMethodId: commandPayments.paymentMethodId,
      methodNameSnapshot: commandPayments.methodNameSnapshot,
      methodTypeSnapshot: commandPayments.methodTypeSnapshot,
      destinationLabelSnapshot: commandPayments.destinationLabelSnapshot,
      cardBrand: commandPayments.cardBrand,
      installmentsCount: commandPayments.installmentsCount,
      appliedAmountCents: commandPayments.appliedAmountCents,
      tenderedAmountCents: commandPayments.tenderedAmountCents,
      changeCents: commandPayments.changeCents,
      feeBpsSnapshot: commandPayments.feeBpsSnapshot,
      feeAmountCents: commandPayments.feeAmountCents,
      netAmountCents: commandPayments.netAmountCents,
      settlementDaysSnapshot: commandPayments.settlementDaysSnapshot,
      expectedSettlementDate: commandPayments.expectedSettlementDate,
      isCreditReceivable: commandPayments.isCreditReceivable,
      dueDate: commandPayments.dueDate,
      externalReference: commandPayments.externalReference,
      status: commandPayments.status,
      reversalReason: commandPayments.reversalReason,
      recordedByName: user.name,
      notes: commandPayments.notes,
      createdAt: commandPayments.createdAt,
    })
    .from(commandPayments)
    .leftJoin(user, eq(user.id, commandPayments.recordedByUserId))
    .where(
      and(
        eq(commandPayments.organizationId, params.organizationId),
        eq(commandPayments.locationId, params.locationId),
        eq(commandPayments.commandId, params.commandId),
      ),
    )
    .orderBy(asc(commandPayments.createdAt));

  const instRows =
    payRows.length > 0
      ? await params.db
          .select()
          .from(commandPaymentInstallments)
          .where(
            and(
              eq(commandPaymentInstallments.organizationId, params.organizationId),
              inArray(
                commandPaymentInstallments.commandPaymentId,
                payRows.map((p) => p.id),
              ),
            ),
          )
          .orderBy(asc(commandPaymentInstallments.installmentNumber))
      : [];

  const instByPayment = new Map<string, CommandPaymentInstallmentDTO[]>();
  for (const r of instRows) {
    const arr = instByPayment.get(r.commandPaymentId) ?? [];
    arr.push({
      id: r.id,
      installmentNumber: r.installmentNumber,
      totalInstallments: r.totalInstallments,
      grossCents: r.grossCents,
      feeCents: r.feeCents,
      netCents: r.netCents,
      expectedSettlementDate: r.expectedSettlementDate,
      status: r.status,
    });
    instByPayment.set(r.commandPaymentId, arr);
  }

  let totalAppliedCents = 0;
  let totalTenderedCents = 0;
  let totalChangeCents = 0;
  let totalFeeCents = 0;
  let totalNetExpectedCents = 0;
  let totalImmediateCents = 0;
  let totalReceivableCents = 0;
  let hasCreditReceivable = false;

  const payments: CommandPaymentDTO[] = payRows.map((p) => {
    const isActive = p.status === "staged" || p.status === "confirmed";
    if (isActive) {
      totalAppliedCents += p.appliedAmountCents;
      totalTenderedCents += p.tenderedAmountCents;
      totalChangeCents += p.changeCents;
      totalFeeCents += p.feeAmountCents;
      totalNetExpectedCents += p.netAmountCents;
      if (
        p.isCreditReceivable ||
        p.methodTypeSnapshot === "credit_card" ||
        p.settlementDaysSnapshot > 0
      ) {
        totalReceivableCents += p.appliedAmountCents;
      } else {
        totalImmediateCents += p.appliedAmountCents;
      }
      if (p.isCreditReceivable) {
        hasCreditReceivable = true;
      }
    }

    return {
      id: p.id,
      paymentMethodId: p.paymentMethodId,
      methodNameSnapshot: p.methodNameSnapshot,
      methodTypeSnapshot: p.methodTypeSnapshot,
      destinationLabelSnapshot: p.destinationLabelSnapshot,
      cardBrand: p.cardBrand,
      installmentsCount: p.installmentsCount,
      appliedAmountCents: p.appliedAmountCents,
      tenderedAmountCents: p.tenderedAmountCents,
      changeCents: p.changeCents,
      feeBpsSnapshot: p.feeBpsSnapshot,
      feeAmountCents: p.feeAmountCents,
      netAmountCents: p.netAmountCents,
      settlementDaysSnapshot: p.settlementDaysSnapshot,
      expectedSettlementDate: p.expectedSettlementDate,
      isCreditReceivable: p.isCreditReceivable,
      dueDate: p.dueDate,
      externalReference: p.externalReference,
      status: p.status,
      reversalReason: p.reversalReason,
      recordedByName: p.recordedByName ?? null,
      notes: p.notes,
      createdAt: p.createdAt.toISOString(),
      installments: instByPayment.get(p.id) ?? [],
    };
  });

  const remainingCents = Math.max(0, params.commandNetTotalCents - totalAppliedCents);
  const isFullyAllocated =
    params.commandNetTotalCents > 0 &&
    totalAppliedCents === params.commandNetTotalCents;

  return {
    commandId: params.commandId,
    commandNetTotalCents: params.commandNetTotalCents,
    totalAppliedCents,
    totalTenderedCents,
    totalChangeCents,
    totalFeeCents,
    totalNetExpectedCents,
    totalImmediateCents,
    totalReceivableCents,
    remainingCents,
    hasCreditReceivable,
    isFullyAllocated,
    payments,
    permissions: params.permissions,
  };
}

export async function getCommandPaymentsSummary(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
}): Promise<CommandPaymentsSummaryDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:view",
  });

  if (!uuidParamSchema.safeParse(params.commandId).success) {
    throw new DomainError("NOT_FOUND", "Comanda não encontrada.");
  }

  const db = getDb();
  const [cmd] = await db
    .select({ id: commands.id, netTotalCents: commands.netTotalCents })
    .from(commands)
    .where(
      and(
        eq(commands.organizationId, scope.organizationId),
        eq(commands.locationId, scope.locationId),
        eq(commands.id, params.commandId),
      ),
    )
    .limit(1);

  if (!cmd) {
    throw new DomainError("NOT_FOUND", "Comanda não encontrada nesta unidade.");
  }

  return loadCommandPaymentsSummaryInternal({
    db,
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    commandId: cmd.id,
    commandNetTotalCents: cmd.netTotalCents,
    permissions: {
      canRecord: scope.permissions.includes("payments:record"),
      canCreditSale: scope.permissions.includes("payments:credit_sale"),
      canReverse: scope.permissions.includes("payments:reverse"),
    },
  });
}

export async function recordCommandPayment(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{
  summary: CommandPaymentsSummaryDTO;
  commandVersion: number;
  deduplicated: boolean;
}> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "payments:record",
  });

  if (!uuidParamSchema.safeParse(params.commandId).success) {
    throw new DomainError("NOT_FOUND", "Comanda não encontrada.");
  }

  const parsed = recordCommandPaymentSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do pagamento inválidos.",
    );
  }

  const data = parsed.data;
  const db = getDb();
  const todayIso = getTodayIsoInTimeZone(scope.locationTimezone);

  const permissions = {
    canRecord: scope.permissions.includes("payments:record"),
    canCreditSale: scope.permissions.includes("payments:credit_sale"),
    canReverse: scope.permissions.includes("payments:reverse"),
  };

  if (data.idempotencyKey) {
    const [existing] = await db
      .select({ id: commandPayments.id })
      .from(commandPayments)
      .where(
        and(
          eq(commandPayments.organizationId, scope.organizationId),
          eq(commandPayments.commandId, params.commandId),
          eq(commandPayments.idempotencyKey, data.idempotencyKey),
        ),
      )
      .limit(1);
    if (existing) {
      const [cmd] = await db
        .select({
          netTotalCents: commands.netTotalCents,
          version: commands.version,
        })
        .from(commands)
        .where(
          and(
            eq(commands.organizationId, scope.organizationId),
            eq(commands.locationId, scope.locationId),
            eq(commands.id, params.commandId),
          ),
        )
        .limit(1);
      if (cmd) {
        const summary = await loadCommandPaymentsSummaryInternal({
          db,
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          commandId: params.commandId,
          commandNetTotalCents: cmd.netTotalCents,
          permissions,
        });
        return { summary, commandVersion: cmd.version, deduplicated: true };
      }
    }
  }

  try {
    const txResult = await db.transaction(async (tx) => {
      const [cmd] = await tx
        .select()
        .from(commands)
        .where(
          and(
            eq(commands.organizationId, scope.organizationId),
            eq(commands.locationId, scope.locationId),
            eq(commands.id, params.commandId),
          ),
        )
        .for("update")
        .limit(1);

      if (!cmd) {
        throw new DomainError(
          "NOT_FOUND",
          "Comanda não encontrada nesta unidade.",
        );
      }

      if (data.idempotencyKey) {
        const [dup] = await tx
          .select({ id: commandPayments.id })
          .from(commandPayments)
          .where(
            and(
              eq(commandPayments.organizationId, scope.organizationId),
              eq(commandPayments.commandId, cmd.id),
              eq(commandPayments.idempotencyKey, data.idempotencyKey),
            ),
          )
          .limit(1);
        if (dup) {
          return {
            paymentId: dup.id,
            netTotalCents: cmd.netTotalCents,
            commandVersion: cmd.version,
            deduplicated: true,
          };
        }
      }

      if (cmd.status === "closed" || cmd.status === "cancelled") {
        throw new DomainError(
          "CONFLICT",
          "Não é possível lançar pagamentos em uma comanda encerrada ou cancelada.",
        );
      }

      if (cmd.version !== data.expectedCommandVersion) {
        throw new DomainError(
          "CONFLICT",
          "Esta comanda foi atualizada por outra pessoa. Recarregue antes de lançar o pagamento.",
        );
      }

      if (cmd.netTotalCents <= 0) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "A comanda precisa ter valor líquido maior que zero para receber pagamentos.",
        );
      }

      const [method] = await tx
        .select()
        .from(paymentMethods)
        .where(
          and(
            eq(paymentMethods.organizationId, scope.organizationId),
            eq(paymentMethods.locationId, scope.locationId),
            eq(paymentMethods.id, data.paymentMethodId),
          ),
        )
        .limit(1);

      if (!method) {
        throw new DomainError(
          "NOT_FOUND",
          "Meio de pagamento não encontrado nesta unidade.",
        );
      }
      if (method.status !== "active") {
        throw new DomainError(
          "VALIDATION_ERROR",
          `O meio de pagamento "${method.name}" está inativo e não pode ser utilizado.`,
        );
      }
      if (!isRuleEffectiveOnDate(method, todayIso)) {
        throw new DomainError(
          "VALIDATION_ERROR",
          `O meio de pagamento "${method.name}" está fora da vigência atual.`,
        );
      }

      const isCreditReceivable = method.methodType === "credit_receivable";
      if (isCreditReceivable) {
        if (cmd.commandKind === "professional_consumption") {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Para consumo profissional sem pagamento imediato, utilize a opção 'Descontar da comissão' no fechamento da comanda.",
          );
        }
        if (!permissions.canCreditSale) {
          throw new DomainError(
            "FORBIDDEN",
            "Seu perfil não possui permissão para registrar saldo a prazo (conta a receber).",
          );
        }
        if (!data.dueDate) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Informe a data de vencimento para pagamento a prazo.",
          );
        }
      }

      // Valida bandeira (apenas cartões!)
      if (!method.acceptsCardBrand && data.cardBrand) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Bandeira só é permitida para pagamentos em cartão de débito ou crédito.",
        );
      }
      let resolvedBrand: string | null = null;
      if (method.acceptsCardBrand) {
        if (method.allowedBrands.length > 0) {
          if (!data.cardBrand) {
            throw new DomainError(
              "VALIDATION_ERROR",
              `Selecione a bandeira do cartão para "${method.name}".`,
            );
          }
          const matchedBrand = method.allowedBrands.find(
            (b) => b.toLowerCase() === data.cardBrand!.toLowerCase(),
          );
          if (!matchedBrand) {
            throw new DomainError(
              "VALIDATION_ERROR",
              `A bandeira "${data.cardBrand}" não está habilitada para "${method.name}".`,
            );
          }
          resolvedBrand = matchedBrand;
        } else {
          resolvedBrand = data.cardBrand;
        }
      }

      // Valida parcelas
      if (data.installmentsCount > method.maxInstallments) {
        throw new DomainError(
          "VALIDATION_ERROR",
          `O meio "${method.name}" aceita no máximo ${method.maxInstallments} parcela(s).`,
        );
      }
      if (
        data.installmentsCount > 1 &&
        method.methodType !== "credit_card" &&
        method.methodType !== "credit_receivable"
      ) {
        throw new DomainError(
          "VALIDATION_ERROR",
          `O meio "${method.name}" não aceita parcelamento.`,
        );
      }

      // Verifica saldo restante da comanda (impede sobrepagamento!)
      const activeExisting = await tx
        .select({ appliedAmountCents: commandPayments.appliedAmountCents })
        .from(commandPayments)
        .where(
          and(
            eq(commandPayments.organizationId, scope.organizationId),
            eq(commandPayments.commandId, cmd.id),
            inArray(commandPayments.status, ["staged", "confirmed"]),
          ),
        );

      const alreadyApplied = activeExisting.reduce(
        (acc, p) => acc + p.appliedAmountCents,
        0,
      );
      const remaining = cmd.netTotalCents - alreadyApplied;

      if (remaining <= 0) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "O valor total da comanda já foi integralmente destinado nos pagamentos lançados.",
        );
      }

      if (data.appliedAmountCents > remaining) {
        throw new DomainError(
          "VALIDATION_ERROR",
          `O valor aplicado (${formatCurrencyCentsPtBr(data.appliedAmountCents)}) excede o saldo restante da comanda (${formatCurrencyCentsPtBr(remaining)}).`,
        );
      }

      // Valida valor recebido e troco (TROCO EXCLUSIVO EM DINHEIRO!)
      const tenderedAmountCents =
        data.tenderedAmountCents ?? data.appliedAmountCents;
      if (tenderedAmountCents < data.appliedAmountCents) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "O valor recebido não pode ser menor que o valor aplicado na comanda.",
        );
      }
      const changeCents = tenderedAmountCents - data.appliedAmountCents;
      if (changeCents > 0 && method.methodType !== "cash") {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Troco só é permitido em pagamentos em dinheiro. Em cartão, PIX ou outros meios o valor recebido deve ser exato.",
        );
      }

      const methodRules = await tx
        .select()
        .from(paymentMethodRules)
        .where(
          and(
            eq(paymentMethodRules.organizationId, scope.organizationId),
            eq(paymentMethodRules.locationId, scope.locationId),
            eq(paymentMethodRules.paymentMethodId, method.id),
            eq(paymentMethodRules.status, "active"),
          ),
        );

      const effectiveRule = resolveEffectivePaymentFeeAndSettlement({
        method,
        rules: methodRules,
        cardBrand: resolvedBrand,
        installmentsCount: data.installmentsCount,
        referenceDateIso: todayIso,
      });

      const schedule = buildDeterministicInstallmentSchedule({
        appliedAmountCents: data.appliedAmountCents,
        feeBps: effectiveRule.feeBps,
        installmentsCount: data.installmentsCount,
        settlementDays: effectiveRule.settlementDays,
        referenceDateIso: todayIso,
        dueDateIso: isCreditReceivable ? data.dueDate : null,
        isCreditReceivable,
      });

      const [inserted] = await tx
        .insert(commandPayments)
        .values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          commandId: cmd.id,
          paymentMethodId: method.id,
          methodNameSnapshot: method.name,
          methodTypeSnapshot: method.methodType,
          destinationLabelSnapshot: method.destinationLabel,
          cardBrand: resolvedBrand,
          installmentsCount: data.installmentsCount,
          appliedAmountCents: data.appliedAmountCents,
          tenderedAmountCents,
          changeCents,
          feeBpsSnapshot: effectiveRule.feeBps,
          feeAmountCents: schedule.feeAmountCents,
          netAmountCents: schedule.netAmountCents,
          settlementDaysSnapshot: effectiveRule.settlementDays,
          expectedSettlementDate: schedule.firstExpectedSettlementDate,
          isCreditReceivable,
          dueDate: isCreditReceivable ? data.dueDate : null,
          externalReference: data.externalReference,
          status: "staged",
          recordedByUserId: params.actor.userId,
          idempotencyKey: data.idempotencyKey,
          notes: data.notes,
        })
        .returning({ id: commandPayments.id });

      await tx.insert(commandPaymentInstallments).values(
        schedule.installments.map((inst) => ({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          commandPaymentId: inserted!.id,
          installmentNumber: inst.installmentNumber,
          totalInstallments: inst.totalInstallments,
          grossCents: inst.grossCents,
          feeCents: inst.feeCents,
          netCents: inst.netCents,
          expectedSettlementDate: inst.expectedSettlementDate,
          status: "planned" as const,
        })),
      );

      const nextVersion = cmd.version + 1;
      await tx
        .update(commands)
        .set({
          version: nextVersion,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(commands.organizationId, scope.organizationId),
            eq(commands.id, cmd.id),
          ),
        );

      const instLabel =
        data.installmentsCount > 1 ? ` em ${data.installmentsCount}x` : "";
      const brandLabel = resolvedBrand ? ` (${resolvedBrand})` : "";
      const changeLabel =
        changeCents > 0
          ? ` · troco ${formatCurrencyCentsPtBr(changeCents)}`
          : "";
      const feeLabel =
        effectiveRule.feeBps > 0
          ? ` · taxa ${formatBpsPercentPtBr(effectiveRule.feeBps)}`
          : "";

      await tx.insert(commandHistoryEvents).values({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        commandId: cmd.id,
        eventType: "item_updated",
        actorUserId: params.actor.userId,
        summary: `Pagamento lançado: ${method.name}${brandLabel}${instLabel} no valor de ${formatCurrencyCentsPtBr(data.appliedAmountCents)}${changeLabel}${feeLabel} (aguardando fechamento).`,
        afterSnapshot: {
          paymentId: inserted!.id,
          methodType: method.methodType,
          appliedAmountCents: data.appliedAmountCents,
          changeCents,
          feeAmountCents: schedule.feeAmountCents,
          netAmountCents: schedule.netAmountCents,
          installmentsCount: data.installmentsCount,
        },
      });

      return {
        paymentId: inserted!.id,
        netTotalCents: cmd.netTotalCents,
        commandVersion: nextVersion,
        deduplicated: false,
      };
    });

    if (!txResult.deduplicated) {
      await recordAuditEvent({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "command_payment.recorded",
        targetType: "command_payment",
        targetId: txResult.paymentId,
        outcome: "succeeded",
        metadata: {
          commandId: params.commandId,
          appliedAmountCents: data.appliedAmountCents,
          installmentsCount: data.installmentsCount,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      });
    }

    const summary = await loadCommandPaymentsSummaryInternal({
      db,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      commandId: params.commandId,
      commandNetTotalCents: txResult.netTotalCents,
      permissions,
    });

    return {
      summary,
      commandVersion: txResult.commandVersion,
      deduplicated: txResult.deduplicated,
    };
  } catch (error) {
    const pgErr = getPgErrorCode(error);
    if (
      pgErr.code === "23505" &&
      pgErr.constraint === "command_payments_cmd_idempotency_uidx" &&
      data.idempotencyKey
    ) {
      const [cmd] = await db
        .select({
          netTotalCents: commands.netTotalCents,
          version: commands.version,
        })
        .from(commands)
        .where(
          and(
            eq(commands.organizationId, scope.organizationId),
            eq(commands.locationId, scope.locationId),
            eq(commands.id, params.commandId),
          ),
        )
        .limit(1);
      if (cmd) {
        const summary = await loadCommandPaymentsSummaryInternal({
          db,
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          commandId: params.commandId,
          commandNetTotalCents: cmd.netTotalCents,
          permissions,
        });
        return { summary, commandVersion: cmd.version, deduplicated: true };
      }
    }
    throw error;
  }
}

export async function cancelOrReverseCommandPayment(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  paymentId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ summary: CommandPaymentsSummaryDTO; commandVersion: number }> {
  if (
    !uuidParamSchema.safeParse(params.commandId).success ||
    !uuidParamSchema.safeParse(params.paymentId).success
  ) {
    throw new DomainError("NOT_FOUND", "Lançamento de pagamento não encontrado.");
  }

  const parsed = cancelOrReversePaymentSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Informe o motivo válido.",
    );
  }

  const requiredPerm =
    parsed.data.mode === "reverse" ? "payments:reverse" : "payments:record";

  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: requiredPerm,
  });

  const db = getDb();
  const txResult = await db.transaction(async (tx) => {
    const [cmd] = await tx
      .select()
      .from(commands)
      .where(
        and(
          eq(commands.organizationId, scope.organizationId),
          eq(commands.locationId, scope.locationId),
          eq(commands.id, params.commandId),
        ),
      )
      .for("update")
      .limit(1);

    if (!cmd) {
      throw new DomainError("NOT_FOUND", "Comanda não encontrada nesta unidade.");
    }
    if (cmd.status === "closed" || cmd.status === "cancelled") {
      throw new DomainError(
        "CONFLICT",
        "Pagamentos de comandas encerradas exigem estorno transacional de fechamento (04C).",
      );
    }
    if (cmd.version !== parsed.data.expectedCommandVersion) {
      throw new DomainError(
        "CONFLICT",
        "Esta comanda foi atualizada por outra pessoa. Recarregue antes de continuar.",
      );
    }

    const [payment] = await tx
      .select()
      .from(commandPayments)
      .where(
        and(
          eq(commandPayments.organizationId, scope.organizationId),
          eq(commandPayments.locationId, scope.locationId),
          eq(commandPayments.commandId, cmd.id),
          eq(commandPayments.id, params.paymentId),
        ),
      )
      .for("update")
      .limit(1);

    if (!payment) {
      throw new DomainError(
        "NOT_FOUND",
        "Lançamento de pagamento não encontrado nesta comanda.",
      );
    }
    if (payment.status !== "staged") {
      throw new DomainError(
        "CONFLICT",
        "Este lançamento de pagamento já foi removido ou estornado.",
      );
    }

    const nextStatus = parsed.data.mode === "reverse" ? "reversed" : "voided";
    const now = new Date();

    await tx
      .update(commandPayments)
      .set({
        status: nextStatus,
        reversalReason: parsed.data.reason,
        reversedAt: now,
        reversedByUserId: params.actor.userId,
        updatedAt: now,
      })
      .where(
        and(
          eq(commandPayments.organizationId, scope.organizationId),
          eq(commandPayments.id, payment.id),
        ),
      );

    await tx
      .update(commandPaymentInstallments)
      .set({
        status: "reversed",
        updatedAt: now,
      })
      .where(
        and(
          eq(commandPaymentInstallments.organizationId, scope.organizationId),
          eq(commandPaymentInstallments.commandPaymentId, payment.id),
        ),
      );

    const nextVersion = cmd.version + 1;
    await tx
      .update(commands)
      .set({
        version: nextVersion,
        updatedAt: now,
      })
      .where(
        and(
          eq(commands.organizationId, scope.organizationId),
          eq(commands.id, cmd.id),
        ),
      );

    await tx.insert(commandHistoryEvents).values({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      commandId: cmd.id,
      eventType: "item_updated",
      actorUserId: params.actor.userId,
      reason: parsed.data.reason,
      summary:
        nextStatus === "reversed"
          ? `Pagamento estornado: ${payment.methodNameSnapshot} (${formatCurrencyCentsPtBr(payment.appliedAmountCents)}).`
          : `Pagamento pendente removido: ${payment.methodNameSnapshot} (${formatCurrencyCentsPtBr(payment.appliedAmountCents)}).`,
      beforeSnapshot: {
        paymentId: payment.id,
        status: payment.status,
        appliedAmountCents: payment.appliedAmountCents,
      },
      afterSnapshot: {
        paymentId: payment.id,
        status: nextStatus,
      },
    });

    return {
      netTotalCents: cmd.netTotalCents,
      commandVersion: nextVersion,
      nextStatus,
    };
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action:
      txResult.nextStatus === "reversed"
        ? "command_payment.reversed"
        : "command_payment.voided",
    targetType: "command_payment",
    targetId: params.paymentId,
    outcome: "succeeded",
    metadata: { commandId: params.commandId },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  const summary = await loadCommandPaymentsSummaryInternal({
    db,
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    commandId: params.commandId,
    commandNetTotalCents: txResult.netTotalCents,
    permissions: {
      canRecord: scope.permissions.includes("payments:record"),
      canCreditSale: scope.permissions.includes("payments:credit_sale"),
      canReverse: scope.permissions.includes("payments:reverse"),
    },
  });

  return { summary, commandVersion: txResult.commandVersion };
}

/**
 * Helper interno para verificar o total de pagamentos ativos numa comanda
 * (usado pelo domínio 04A para impedir reduzir comanda abaixo dos pagamentos já lançados).
 */
export async function getActivePaymentsTotalForCommandTx(params: {
  tx: DbOrTx;
  organizationId: string;
  commandId: string;
}): Promise<number> {
  const rows = await params.tx
    .select({
      total: sql<string>`COALESCE(SUM(${commandPayments.appliedAmountCents}), 0)::text`,
    })
    .from(commandPayments)
    .where(
      and(
        eq(commandPayments.organizationId, params.organizationId),
        eq(commandPayments.commandId, params.commandId),
        inArray(commandPayments.status, ["staged", "confirmed"]),
      ),
    );
  return Number(rows[0]?.total ?? 0);
}

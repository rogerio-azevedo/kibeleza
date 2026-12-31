import "server-only";
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import {
  cashSessions,
  commissionEntries,
  commissionPayouts,
  financialAccounts,
  ledgerEntries,
  persons,
  professionalAdvanceInstallments,
  professionalAdvances,
  professionalConsumptionDebits,
  professionalProfiles,
  professionalSettlementAdjustments,
  professionalSettlementDeductions,
  staffLocationLinks,
  staffMembers,
  tipPayoutEntries,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { formatCurrencyCentsPtBr } from "@/lib/money";
import { getTodayIsoInTimeZone } from "@/lib/time-slots";
import { recordAuditEvent } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { requireLocationAccess } from "@/modules/authorization/service";
import {
  buildAdvanceInstallmentPlan,
  computeFortnightlySettlementPlan,
  getFortnightKeyForDate,
  listFortnightOptionsAroundDate,
  parseFortnightKey,
} from "./engine";
import {
  cancelProfessionalAdvanceSchema,
  confirmFortnightlySettlementSchema,
  createProfessionalAdvanceSchema,
  createProfessionalSettlementAdjustmentSchema,
  previewFortnightlySettlementSchema,
  reverseFortnightlySettlementSchema,
  type FortnightlySettlementHistoryItemDTO,
  type FortnightlySettlementPreviewDTO,
  type ProfessionalAdvanceItemDTO,
  type ProfessionalSettlementWorkspaceDTO,
} from "./schemas";

type DbOrTx = Pick<
  Database,
  "select" | "insert" | "update" | "execute"
>;

function getPgError(error: unknown): { code?: string; constraint?: string } {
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

async function lockProfessionalSettlementScopeTx(
  tx: DbOrTx,
  organizationId: string,
  locationId: string,
  professionalProfileId: string,
) {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`prof_settlement:${organizationId}:${locationId}:${professionalProfileId}`}))`,
  );
}

async function loadActiveProfessionalInLocationTx(params: {
  tx: DbOrTx;
  organizationId: string;
  locationId: string;
  professionalProfileId: string;
}) {
  const [row] = await params.tx
    .select({
      id: professionalProfiles.id,
      displayName: professionalProfiles.displayName,
      personId: professionalProfiles.personId,
    })
    .from(professionalProfiles)
    .innerJoin(
      staffMembers,
      and(
        eq(staffMembers.id, professionalProfiles.staffMemberId),
        eq(staffMembers.organizationId, professionalProfiles.organizationId),
        eq(staffMembers.status, "active"),
      ),
    )
    .innerJoin(
      staffLocationLinks,
      and(
        eq(staffLocationLinks.staffMemberId, staffMembers.id),
        eq(staffLocationLinks.organizationId, staffMembers.organizationId),
        eq(staffLocationLinks.locationId, params.locationId),
        eq(staffLocationLinks.status, "active"),
      ),
    )
    .innerJoin(
      persons,
      and(
        eq(persons.id, professionalProfiles.personId),
        eq(persons.organizationId, professionalProfiles.organizationId),
        eq(persons.status, "active"),
      ),
    )
    .where(
      and(
        eq(professionalProfiles.organizationId, params.organizationId),
        eq(professionalProfiles.id, params.professionalProfileId),
        eq(professionalProfiles.status, "active"),
      ),
    )
    .limit(1);

  if (!row) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Profissional não encontrado ou inativo nesta unidade.",
    );
  }
  return row;
}

async function loadProfessionalNameInOrgTx(params: {
  tx: DbOrTx;
  organizationId: string;
  professionalProfileId: string;
}) {
  const [row] = await params.tx
    .select({
      id: professionalProfiles.id,
      displayName: professionalProfiles.displayName,
    })
    .from(professionalProfiles)
    .where(
      and(
        eq(professionalProfiles.organizationId, params.organizationId),
        eq(professionalProfiles.id, params.professionalProfileId),
      ),
    )
    .limit(1);

  if (!row) {
    throw new DomainError(
      "NOT_FOUND",
      "Profissional não encontrado neste salão.",
    );
  }
  return row;
}

/**
 * Carrega o painel completo de acertos quinzenais, consumos em aberto e adiantamentos da unidade.
 * Acesso restrito a perfis gerenciais (`commissions:view_all`).
 */
export async function getProfessionalSettlementWorkspace(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
}): Promise<ProfessionalSettlementWorkspaceDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commissions:view_all",
  });

  const db = getDb();
  const todayIso = getTodayIsoInTimeZone(scope.locationTimezone);
  const defaultFortnightKey = getFortnightKeyForDate(todayIso);
  const fortnightOptions = listFortnightOptionsAroundDate(todayIso, 6, 6);

  const [
    profRows,
    accountRows,
    debitRows,
    advanceRows,
    installmentRows,
    adjustmentRows,
    payoutRows,
    deductionCountRows,
  ] = await Promise.all([
    db
      .select({
        id: professionalProfiles.id,
        name: professionalProfiles.displayName,
      })
      .from(professionalProfiles)
      .innerJoin(
        staffMembers,
        and(
          eq(staffMembers.id, professionalProfiles.staffMemberId),
          eq(staffMembers.organizationId, professionalProfiles.organizationId),
          eq(staffMembers.status, "active"),
        ),
      )
      .innerJoin(
        staffLocationLinks,
        and(
          eq(staffLocationLinks.staffMemberId, staffMembers.id),
          eq(staffLocationLinks.organizationId, staffMembers.organizationId),
          eq(staffLocationLinks.locationId, scope.locationId),
          eq(staffLocationLinks.status, "active"),
        ),
      )
      .where(
        and(
          eq(professionalProfiles.organizationId, scope.organizationId),
          eq(professionalProfiles.status, "active"),
        ),
      )
      .orderBy(asc(professionalProfiles.displayName)),
    db
      .select({
        id: financialAccounts.id,
        name: financialAccounts.name,
        accountType: financialAccounts.accountType,
      })
      .from(financialAccounts)
      .where(
        and(
          eq(financialAccounts.organizationId, scope.organizationId),
          eq(financialAccounts.locationId, scope.locationId),
          eq(financialAccounts.status, "active"),
        ),
      )
      .orderBy(asc(financialAccounts.accountType), asc(financialAccounts.name)),
    db
      .select()
      .from(professionalConsumptionDebits)
      .where(
        and(
          eq(professionalConsumptionDebits.organizationId, scope.organizationId),
          eq(professionalConsumptionDebits.locationId, scope.locationId),
          inArray(professionalConsumptionDebits.status, [
            "open",
            "partially_deducted",
          ]),
        ),
      )
      .orderBy(
        asc(professionalConsumptionDebits.occurredDate),
        asc(professionalConsumptionDebits.commandNumberSnapshot),
      )
      .limit(200),
    db
      .select({
        advance: professionalAdvances,
        accountName: financialAccounts.name,
      })
      .from(professionalAdvances)
      .leftJoin(
        financialAccounts,
        and(
          eq(financialAccounts.id, professionalAdvances.financialAccountId),
          eq(
            financialAccounts.organizationId,
            professionalAdvances.organizationId,
          ),
        ),
      )
      .where(
        and(
          eq(professionalAdvances.organizationId, scope.organizationId),
          eq(professionalAdvances.locationId, scope.locationId),
        ),
      )
      .orderBy(desc(professionalAdvances.createdAt))
      .limit(100),
    db
      .select()
      .from(professionalAdvanceInstallments)
      .where(
        and(
          eq(
            professionalAdvanceInstallments.organizationId,
            scope.organizationId,
          ),
          eq(professionalAdvanceInstallments.locationId, scope.locationId),
        ),
      )
      .orderBy(
        asc(professionalAdvanceInstallments.targetFortnightKey),
        asc(professionalAdvanceInstallments.installmentNumber),
      ),
    db
      .select()
      .from(professionalSettlementAdjustments)
      .where(
        and(
          eq(
            professionalSettlementAdjustments.organizationId,
            scope.organizationId,
          ),
          eq(professionalSettlementAdjustments.locationId, scope.locationId),
          eq(professionalSettlementAdjustments.status, "open"),
        ),
      )
      .orderBy(desc(professionalSettlementAdjustments.createdAt))
      .limit(100),
    db
      .select()
      .from(commissionPayouts)
      .where(
        and(
          eq(commissionPayouts.organizationId, scope.organizationId),
          eq(commissionPayouts.locationId, scope.locationId),
        ),
      )
      .orderBy(desc(commissionPayouts.paidAt))
      .limit(80),
    db
      .select({
        payoutId: professionalSettlementDeductions.payoutId,
        count: sql<number>`count(*)`.mapWith(Number),
      })
      .from(professionalSettlementDeductions)
      .where(
        and(
          eq(
            professionalSettlementDeductions.organizationId,
            scope.organizationId,
          ),
          eq(professionalSettlementDeductions.locationId, scope.locationId),
        ),
      )
      .groupBy(professionalSettlementDeductions.payoutId),
  ]);

  const installmentsByAdvance = new Map<
    string,
    Array<typeof professionalAdvanceInstallments.$inferSelect>
  >();
  for (const inst of installmentRows) {
    const arr = installmentsByAdvance.get(inst.advanceId) ?? [];
    arr.push(inst);
    installmentsByAdvance.set(inst.advanceId, arr);
  }

  const deductionsCountMap = new Map(
    deductionCountRows.map((r) => [r.payoutId, r.count]),
  );

  const advances: ProfessionalAdvanceItemDTO[] = advanceRows.map(
    ({ advance, accountName }) => {
      const insts = installmentsByAdvance.get(advance.id) ?? [];
      const deductedTotalCents = insts.reduce(
        (sum, i) => sum + i.deductedCents,
        0,
      );
      const remainingTotalCents = insts.reduce(
        (sum, i) => sum + i.remainingCents,
        0,
      );
      return {
        id: advance.id,
        professionalProfileId: advance.professionalProfileId,
        professionalName: advance.professionalNameSnapshot,
        totalAmountCents: advance.totalAmountCents,
        deductedTotalCents,
        remainingTotalCents,
        installmentsCount: advance.installmentsCount,
        firstFortnightKey: advance.firstFortnightKey,
        disbursementDate: advance.disbursementDate,
        financialAccountId: advance.financialAccountId,
        financialAccountName: accountName ?? null,
        ledgerEntryId: advance.ledgerEntryId,
        paymentReference: advance.paymentReference,
        reason: advance.reason,
        status: advance.status,
        cancellationReason: advance.cancellationReason,
        canCancel:
          advance.status === "active" && deductedTotalCents === 0,
        installments: insts.map((i) => ({
          id: i.id,
          advanceId: i.advanceId,
          installmentNumber: i.installmentNumber,
          totalInstallments: i.totalInstallments,
          targetFortnightKey: i.targetFortnightKey,
          amountCents: i.amountCents,
          deductedCents: i.deductedCents,
          remainingCents: i.remainingCents,
          status: i.status,
        })),
      };
    },
  );

  const settlementHistory: FortnightlySettlementHistoryItemDTO[] =
    payoutRows.map((p) => ({
      id: p.id,
      professionalProfileId: p.professionalProfileId,
      professionalName: p.professionalNameSnapshot,
      fortnightKey: p.fortnightKey,
      periodStartDate: p.periodStartDate,
      periodEndDate: p.periodEndDate,
      totalCommissionCents: p.totalCommissionCents,
      totalTipsCents: p.totalTipsCents,
      totalAdjustmentsCents: p.totalAdjustmentsCents,
      totalConsumptionDeductionsCents: p.totalConsumptionDeductionsCents,
      totalAdvanceDeductionsCents: p.totalAdvanceDeductionsCents,
      carryForwardDebtCents: p.carryForwardDebtCents,
      totalPayoutCents: p.totalPayoutCents,
      status: p.status,
      paymentReference: p.paymentReference,
      notes: p.notes,
      reversalReason: p.reversalReason,
      paidAt: p.paidAt.toISOString(),
      reversedAt: p.reversedAt ? p.reversedAt.toISOString() : null,
      deductionsCount: deductionsCountMap.get(p.id) ?? 0,
    }));

  return {
    defaultFortnightKey,
    fortnightOptions,
    professionals: profRows,
    financialAccounts: accountRows,
    openConsumptionDebits: debitRows.map((d) => ({
      id: d.id,
      professionalProfileId: d.professionalProfileId,
      professionalName: d.professionalNameSnapshot,
      commandId: d.commandId,
      commandNumber: d.commandNumberSnapshot,
      occurredDate: d.occurredDate,
      originalAmountCents: d.originalAmountCents,
      deductedAmountCents: d.deductedAmountCents,
      remainingAmountCents: d.remainingAmountCents,
      status: d.status,
      reversalReason: d.reversalReason,
    })),
    advances,
    openAdjustments: adjustmentRows.map((a) => ({
      id: a.id,
      professionalProfileId: a.professionalProfileId,
      adjustmentKind: a.adjustmentKind,
      signedAmountCents: a.signedAmountCents,
      status: a.status,
      occurredDate: a.occurredDate,
      reason: a.reason,
      sourceCommandId: a.sourceCommandId,
      appliedPayoutId: a.appliedPayoutId,
    })),
    settlementHistory,
  };
}

/**
 * Registra adiantamento ao profissional:
 * - Desembolso financeiro efetivo único opcional em `ledger_entries` (`professional_advance`, `affectsRevenue = false`).
 * - Parcelamento determinístico por quinzena (última parcela absorve centavos).
 * - Idempotente via `idempotencyKey`.
 */
export async function createProfessionalAdvance(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ advance: ProfessionalAdvanceItemDTO; deduplicated: boolean }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commissions:payout_manage",
  });

  const parsed = createProfessionalAdvanceSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do adiantamento inválidos.",
    );
  }
  const data = parsed.data;
  if (data.totalAmountCents < data.installmentsCount) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "O valor do adiantamento precisa ser de pelo menos R$ 0,01 por parcela.",
    );
  }

  let plan;
  try {
    plan = buildAdvanceInstallmentPlan({
      totalAmountCents: data.totalAmountCents,
      installmentsCount: data.installmentsCount,
      firstFortnightKey: data.firstFortnightKey,
    });
  } catch (error) {
    throw new DomainError(
      "VALIDATION_ERROR",
      error instanceof Error ? error.message : "Plano de parcelas inválido.",
    );
  }

  const db = getDb();

  const loadAdvanceDto = async (tx: DbOrTx, advanceId: string) => {
    const [row] = await tx
      .select({
        advance: professionalAdvances,
        accountName: financialAccounts.name,
      })
      .from(professionalAdvances)
      .leftJoin(
        financialAccounts,
        and(
          eq(financialAccounts.id, professionalAdvances.financialAccountId),
          eq(
            financialAccounts.organizationId,
            professionalAdvances.organizationId,
          ),
        ),
      )
      .where(
        and(
          eq(professionalAdvances.organizationId, scope.organizationId),
          eq(professionalAdvances.id, advanceId),
        ),
      )
      .limit(1);
    const insts = await tx
      .select()
      .from(professionalAdvanceInstallments)
      .where(
        and(
          eq(
            professionalAdvanceInstallments.organizationId,
            scope.organizationId,
          ),
          eq(professionalAdvanceInstallments.advanceId, advanceId),
        ),
      )
      .orderBy(asc(professionalAdvanceInstallments.installmentNumber));

    const adv = row!.advance;
    const deductedTotalCents = insts.reduce((s, i) => s + i.deductedCents, 0);
    const remainingTotalCents = insts.reduce((s, i) => s + i.remainingCents, 0);

    return {
      id: adv.id,
      professionalProfileId: adv.professionalProfileId,
      professionalName: adv.professionalNameSnapshot,
      totalAmountCents: adv.totalAmountCents,
      deductedTotalCents,
      remainingTotalCents,
      installmentsCount: adv.installmentsCount,
      firstFortnightKey: adv.firstFortnightKey,
      disbursementDate: adv.disbursementDate,
      financialAccountId: adv.financialAccountId,
      financialAccountName: row!.accountName ?? null,
      ledgerEntryId: adv.ledgerEntryId,
      paymentReference: adv.paymentReference,
      reason: adv.reason,
      status: adv.status,
      cancellationReason: adv.cancellationReason,
      canCancel: adv.status === "active" && deductedTotalCents === 0,
      installments: insts.map((i) => ({
        id: i.id,
        advanceId: i.advanceId,
        installmentNumber: i.installmentNumber,
        totalInstallments: i.totalInstallments,
        targetFortnightKey: i.targetFortnightKey,
        amountCents: i.amountCents,
        deductedCents: i.deductedCents,
        remainingCents: i.remainingCents,
        status: i.status,
      })),
    };
  };

  try {
    const result = await db.transaction(async (tx) => {
      await lockProfessionalSettlementScopeTx(
        tx,
        scope.organizationId,
        scope.locationId,
        data.professionalProfileId,
      );

      if (data.idempotencyKey) {
        const [existing] = await tx
          .select({ id: professionalAdvances.id })
          .from(professionalAdvances)
          .where(
            and(
              eq(professionalAdvances.organizationId, scope.organizationId),
              eq(professionalAdvances.locationId, scope.locationId),
              eq(professionalAdvances.idempotencyKey, data.idempotencyKey),
            ),
          )
          .limit(1);
        if (existing) {
          return {
            advance: await loadAdvanceDto(tx, existing.id),
            deduplicated: true,
          };
        }
      }

      const prof = await loadActiveProfessionalInLocationTx({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        professionalProfileId: data.professionalProfileId,
      });

      const now = new Date();
      let ledgerEntryId: string | null = null;

      if (data.financialAccountId) {
        const [acc] = await tx
          .select()
          .from(financialAccounts)
          .where(
            and(
              eq(financialAccounts.organizationId, scope.organizationId),
              eq(financialAccounts.locationId, scope.locationId),
              eq(financialAccounts.id, data.financialAccountId),
              eq(financialAccounts.status, "active"),
            ),
          )
          .limit(1);
        if (!acc) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Conta financeira de saída não encontrada ou inativa nesta unidade.",
          );
        }

        let cashSessionId: string | null = null;
        if (acc.accountType === "cash_register") {
          const [openSession] = await tx
            .select({ id: cashSessions.id })
            .from(cashSessions)
            .where(
              and(
                eq(cashSessions.organizationId, scope.organizationId),
                eq(cashSessions.locationId, scope.locationId),
                eq(cashSessions.financialAccountId, acc.id),
                eq(cashSessions.status, "open"),
              ),
            )
            .for("update")
            .limit(1);
          if (!openSession) {
            throw new DomainError(
              "CONFLICT",
              "Abra o turno de caixa físico desta unidade antes de registrar saída de adiantamento pelo caixa.",
            );
          }
          cashSessionId = openSession.id;
        }

        const [ledger] = await tx
          .insert(ledgerEntries)
          .values({
            organizationId: scope.organizationId,
            locationId: scope.locationId,
            financialAccountId: acc.id,
            cashSessionId,
            entryType: "professional_advance",
            direction: "out",
            amountCents: data.totalAmountCents,
            signedAmountCents: -data.totalAmountCents,
            affectsRevenue: false,
            description: `Adiantamento · ${prof.displayName} (${data.installmentsCount}x a partir de ${data.firstFortnightKey})`,
            reason: data.reason,
            occurredAt: now,
            recordedByUserId: params.actor.userId,
            idempotencyKey: data.idempotencyKey
              ? `prof_adv:${data.idempotencyKey}`
              : null,
          })
          .returning({ id: ledgerEntries.id });
        ledgerEntryId = ledger!.id;
      }

      const [inserted] = await tx
        .insert(professionalAdvances)
        .values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          professionalProfileId: prof.id,
          professionalNameSnapshot: prof.displayName,
          totalAmountCents: data.totalAmountCents,
          installmentsCount: data.installmentsCount,
          firstFortnightKey: data.firstFortnightKey,
          disbursementDate: data.disbursementDate,
          disbursedAt: now,
          financialAccountId: data.financialAccountId ?? null,
          ledgerEntryId,
          paymentReference: data.paymentReference?.trim() || null,
          reason: data.reason,
          status: "active",
          idempotencyKey: data.idempotencyKey ?? null,
          version: 1,
          recordedByUserId: params.actor.userId,
        })
        .returning({ id: professionalAdvances.id });

      await tx.insert(professionalAdvanceInstallments).values(
        plan.map((item) => ({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          advanceId: inserted!.id,
          professionalProfileId: prof.id,
          installmentNumber: item.installmentNumber,
          totalInstallments: item.totalInstallments,
          targetFortnightKey: item.targetFortnightKey,
          amountCents: item.amountCents,
          deductedCents: 0,
          remainingCents: item.amountCents,
          status: "open" as const,
          version: 1,
        })),
      );

      await recordAuditEvent(
        {
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          actorUserId: params.actor.userId,
          action: "professional_advance.created",
          targetType: "professional_advance",
          targetId: inserted!.id,
          outcome: "succeeded",
          metadata: {
            professionalProfileId: prof.id,
            totalAmountCents: data.totalAmountCents,
            installmentsCount: data.installmentsCount,
            firstFortnightKey: data.firstFortnightKey,
            hasLedgerOutflow: Boolean(ledgerEntryId),
          },
          ipAddress: params.ipAddress,
          userAgent: params.userAgent,
        },
        tx,
      );

      return {
        advance: await loadAdvanceDto(tx, inserted!.id),
        deduplicated: false,
      };
    });

    return result;
  } catch (error) {
    const pgErr = getPgError(error);
    if (
      pgErr.code === "23505" &&
      pgErr.constraint === "prof_advances_org_loc_idem_uidx" &&
      data.idempotencyKey
    ) {
      const [existing] = await db
        .select({ id: professionalAdvances.id })
        .from(professionalAdvances)
        .where(
          and(
            eq(professionalAdvances.organizationId, scope.organizationId),
            eq(professionalAdvances.locationId, scope.locationId),
            eq(professionalAdvances.idempotencyKey, data.idempotencyKey),
          ),
        )
        .limit(1);
      if (existing) {
        return {
          advance: await loadAdvanceDto(db, existing.id),
          deduplicated: true,
        };
      }
    }
    throw error;
  }
}

/**
 * Cancela adiantamento que ainda não teve nenhuma parcela abatida,
 * gerando lançamento compensatório se houve saída efetiva em conta/caixa.
 */
export async function cancelProfessionalAdvance(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ cancelled: true }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commissions:payout_manage",
  });

  const parsed = cancelProfessionalAdvanceSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados de cancelamento inválidos.",
    );
  }

  const db = getDb();
  await db.transaction(async (tx) => {
    const [adv] = await tx
      .select()
      .from(professionalAdvances)
      .where(
        and(
          eq(professionalAdvances.organizationId, scope.organizationId),
          eq(professionalAdvances.locationId, scope.locationId),
          eq(professionalAdvances.id, parsed.data.advanceId),
        ),
      )
      .for("update")
      .limit(1);

    if (!adv) {
      throw new DomainError(
        "NOT_FOUND",
        "Adiantamento não encontrado nesta unidade.",
      );
    }

    await lockProfessionalSettlementScopeTx(
      tx,
      scope.organizationId,
      scope.locationId,
      adv.professionalProfileId,
    );

    if (adv.status !== "active") {
      throw new DomainError(
        "CONFLICT",
        "Somente adiantamentos ativos podem ser cancelados.",
      );
    }

    const insts = await tx
      .select()
      .from(professionalAdvanceInstallments)
      .where(
        and(
          eq(
            professionalAdvanceInstallments.organizationId,
            scope.organizationId,
          ),
          eq(professionalAdvanceInstallments.advanceId, adv.id),
        ),
      )
      .for("update");

    if (insts.some((i) => i.deductedCents > 0)) {
      throw new DomainError(
        "CONFLICT",
        "Este adiantamento já possui parcela abatida em acerto quinzenal. Estorne o acerto antes ou lance ajuste compensatório.",
      );
    }

    const now = new Date();
    if (adv.ledgerEntryId) {
      const [origLedger] = await tx
        .select({
          entry: ledgerEntries,
          accountType: financialAccounts.accountType,
        })
        .from(ledgerEntries)
        .innerJoin(
          financialAccounts,
          and(
            eq(financialAccounts.id, ledgerEntries.financialAccountId),
            eq(financialAccounts.organizationId, ledgerEntries.organizationId),
          ),
        )
        .where(
          and(
            eq(ledgerEntries.organizationId, scope.organizationId),
            eq(ledgerEntries.id, adv.ledgerEntryId),
          ),
        )
        .limit(1);

      if (origLedger) {
        let cashSessionId: string | null = null;
        if (origLedger.accountType === "cash_register") {
          const [openSession] = await tx
            .select({ id: cashSessions.id })
            .from(cashSessions)
            .where(
              and(
                eq(cashSessions.organizationId, scope.organizationId),
                eq(cashSessions.locationId, scope.locationId),
                eq(
                  cashSessions.financialAccountId,
                  origLedger.entry.financialAccountId,
                ),
                eq(cashSessions.status, "open"),
              ),
            )
            .for("update")
            .limit(1);
          if (!openSession) {
            throw new DomainError(
              "CONFLICT",
              "Abra o turno de caixa físico para registrar o estorno compensatório do adiantamento cancelado.",
            );
          }
          cashSessionId = openSession.id;
        }

        await tx.insert(ledgerEntries).values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          financialAccountId: origLedger.entry.financialAccountId,
          cashSessionId,
          referenceEntryId: origLedger.entry.id,
          entryType: "adjustment",
          direction: "in",
          amountCents: origLedger.entry.amountCents,
          signedAmountCents: origLedger.entry.amountCents,
          affectsRevenue: false,
          description: `Cancelamento de adiantamento · ${adv.professionalNameSnapshot}`,
          reason: parsed.data.reason,
          occurredAt: now,
          recordedByUserId: params.actor.userId,
        });
      }
    }

    await tx
      .update(professionalAdvanceInstallments)
      .set({
        status: "cancelled",
        remainingCents: 0,
        version: sql`${professionalAdvanceInstallments.version} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(
            professionalAdvanceInstallments.organizationId,
            scope.organizationId,
          ),
          eq(professionalAdvanceInstallments.advanceId, adv.id),
        ),
      );

    await tx
      .update(professionalAdvances)
      .set({
        status: "cancelled",
        cancelledAt: now,
        cancelledByUserId: params.actor.userId,
        cancellationReason: parsed.data.reason,
        version: adv.version + 1,
        updatedAt: now,
      })
      .where(
        and(
          eq(professionalAdvances.organizationId, scope.organizationId),
          eq(professionalAdvances.id, adv.id),
        ),
      );

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "professional_advance.cancelled",
        targetType: "professional_advance",
        targetId: adv.id,
        outcome: "succeeded",
        metadata: {
          professionalProfileId: adv.professionalProfileId,
          totalAmountCents: adv.totalAmountCents,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );
  });

  return { cancelled: true };
}

/**
 * Registra ajuste compensatório manual (crédito ou débito) para compor o próximo acerto.
 */
export async function createProfessionalSettlementAdjustment(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ id: string }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commissions:payout_manage",
  });

  if (!scope.permissions.includes("commissions:adjust")) {
    throw new DomainError(
      "FORBIDDEN",
      "Seu perfil não possui permissão para lançar ajustes compensatórios no acerto.",
    );
  }

  const parsed = createProfessionalSettlementAdjustmentSchema.safeParse(
    params.input,
  );
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do ajuste inválidos.",
    );
  }
  const data = parsed.data;
  const db = getDb();

  const createdId = await db.transaction(async (tx) => {
    const prof = await loadProfessionalNameInOrgTx({
      tx,
      organizationId: scope.organizationId,
      professionalProfileId: data.professionalProfileId,
    });

    const signedAmountCents =
      data.adjustmentKind === "manual_credit"
        ? data.amountCents
        : -data.amountCents;

    const [inserted] = await tx
      .insert(professionalSettlementAdjustments)
      .values({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        professionalProfileId: prof.id,
        adjustmentKind: data.adjustmentKind,
        signedAmountCents,
        status: "open",
        occurredDate: data.occurredDate,
        reason: data.reason,
        version: 1,
        recordedByUserId: params.actor.userId,
      })
      .returning({ id: professionalSettlementAdjustments.id });

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "professional_settlement.adjustment_created",
        targetType: "professional_settlement_adjustment",
        targetId: inserted!.id,
        outcome: "succeeded",
        metadata: {
          professionalProfileId: prof.id,
          adjustmentKind: data.adjustmentKind,
          signedAmountCents,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    return inserted!.id;
  });

  return { id: createdId };
}

async function loadSettlementInputsTx(params: {
  tx: DbOrTx;
  organizationId: string;
  locationId: string;
  professionalProfileId: string;
  fortnightKey: string;
  forUpdate: boolean;
}) {
  const parsed = parseFortnightKey(params.fortnightKey);

  const commQuery = params.tx
    .select({
      id: commissionEntries.id,
      commandNumber: commissionEntries.commandNumberSnapshot,
      occurredDate: commissionEntries.occurredDate,
      serviceName: commissionEntries.serviceNameSnapshot,
      dueCents: commissionEntries.dueCents,
      isLegacyImport: commissionEntries.isLegacyImport,
    })
    .from(commissionEntries)
    .where(
      and(
        eq(commissionEntries.organizationId, params.organizationId),
        eq(commissionEntries.locationId, params.locationId),
        eq(
          commissionEntries.professionalProfileId,
          params.professionalProfileId,
        ),
        inArray(commissionEntries.status, ["due", "adjusted"]),
        isNull(commissionEntries.payoutId),
        gte(commissionEntries.occurredDate, parsed.startDate),
        lte(commissionEntries.occurredDate, parsed.endDate),
      ),
    )
    .orderBy(asc(commissionEntries.occurredDate), asc(commissionEntries.id));

  const tipQuery = params.tx
    .select({
      id: tipPayoutEntries.id,
      commandNumber: tipPayoutEntries.commandNumberSnapshot,
      occurredDate: tipPayoutEntries.occurredDate,
      description: tipPayoutEntries.descriptionSnapshot,
      amountCents: tipPayoutEntries.amountCents,
    })
    .from(tipPayoutEntries)
    .where(
      and(
        eq(tipPayoutEntries.organizationId, params.organizationId),
        eq(tipPayoutEntries.locationId, params.locationId),
        eq(
          tipPayoutEntries.professionalProfileId,
          params.professionalProfileId,
        ),
        eq(tipPayoutEntries.entryKind, "original"),
        eq(tipPayoutEntries.status, "due"),
        isNull(tipPayoutEntries.payoutId),
        gte(tipPayoutEntries.occurredDate, parsed.startDate),
        lte(tipPayoutEntries.occurredDate, parsed.endDate),
      ),
    )
    .orderBy(asc(tipPayoutEntries.occurredDate), asc(tipPayoutEntries.id));

  const adjQuery = params.tx
    .select({
      id: professionalSettlementAdjustments.id,
      adjustmentKind: professionalSettlementAdjustments.adjustmentKind,
      occurredDate: professionalSettlementAdjustments.occurredDate,
      signedAmountCents: professionalSettlementAdjustments.signedAmountCents,
      reason: professionalSettlementAdjustments.reason,
    })
    .from(professionalSettlementAdjustments)
    .where(
      and(
        eq(
          professionalSettlementAdjustments.organizationId,
          params.organizationId,
        ),
        eq(professionalSettlementAdjustments.locationId, params.locationId),
        eq(
          professionalSettlementAdjustments.professionalProfileId,
          params.professionalProfileId,
        ),
        eq(professionalSettlementAdjustments.status, "open"),
        lte(professionalSettlementAdjustments.occurredDate, parsed.endDate),
      ),
    )
    .orderBy(
      asc(professionalSettlementAdjustments.occurredDate),
      asc(professionalSettlementAdjustments.id),
    );

  const debitQuery = params.tx
    .select({
      id: professionalConsumptionDebits.id,
      commandId: professionalConsumptionDebits.commandId,
      commandNumber: professionalConsumptionDebits.commandNumberSnapshot,
      occurredDate: professionalConsumptionDebits.occurredDate,
      remainingAmountCents: professionalConsumptionDebits.remainingAmountCents,
    })
    .from(professionalConsumptionDebits)
    .where(
      and(
        eq(professionalConsumptionDebits.organizationId, params.organizationId),
        eq(professionalConsumptionDebits.locationId, params.locationId),
        eq(
          professionalConsumptionDebits.professionalProfileId,
          params.professionalProfileId,
        ),
        inArray(professionalConsumptionDebits.status, [
          "open",
          "partially_deducted",
        ]),
        lte(professionalConsumptionDebits.occurredDate, parsed.endDate),
      ),
    )
    .orderBy(
      asc(professionalConsumptionDebits.occurredDate),
      asc(professionalConsumptionDebits.id),
    );

  const instQuery = params.tx
    .select({
      id: professionalAdvanceInstallments.id,
      advanceId: professionalAdvanceInstallments.advanceId,
      installmentNumber: professionalAdvanceInstallments.installmentNumber,
      totalInstallments: professionalAdvanceInstallments.totalInstallments,
      targetFortnightKey: professionalAdvanceInstallments.targetFortnightKey,
      remainingCents: professionalAdvanceInstallments.remainingCents,
    })
    .from(professionalAdvanceInstallments)
    .where(
      and(
        eq(
          professionalAdvanceInstallments.organizationId,
          params.organizationId,
        ),
        eq(professionalAdvanceInstallments.locationId, params.locationId),
        eq(
          professionalAdvanceInstallments.professionalProfileId,
          params.professionalProfileId,
        ),
        inArray(professionalAdvanceInstallments.status, [
          "open",
          "partially_deducted",
        ]),
      ),
    )
    .orderBy(
      asc(professionalAdvanceInstallments.targetFortnightKey),
      asc(professionalAdvanceInstallments.installmentNumber),
      asc(professionalAdvanceInstallments.id),
    );

  if (params.forUpdate) {
    // Execução sequencial determinística para evitar deadlocks quando em modo FOR UPDATE
    const commRows = await commQuery.for("update");
    const tipRows = await tipQuery.for("update");
    const adjRows = await adjQuery.for("update");
    const debitRows = await debitQuery.for("update");
    const instRows = await instQuery.for("update");
    return { commRows, tipRows, adjRows, debitRows, instRows };
  }

  // Execução sequencial na mesma conexão transacional (evita concorrência no mesmo client pg)
  const commRows = await commQuery;
  const tipRows = await tipQuery;
  const adjRows = await adjQuery;
  const debitRows = await debitQuery;
  const instRows = await instQuery;
  return { commRows, tipRows, adjRows, debitRows, instRows };
}

/**
 * Prévia transacional somente leitura do acerto quinzenal do profissional.
 */
export async function previewFortnightlySettlement(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
}): Promise<FortnightlySettlementPreviewDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commissions:view_all",
  });

  const parsed = previewFortnightlySettlementSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Parâmetros de prévia inválidos.",
    );
  }

  const db = getDb();
  return db.transaction(
    async (tx) => {
      const prof = await loadProfessionalNameInOrgTx({
        tx,
        organizationId: scope.organizationId,
        professionalProfileId: parsed.data.professionalProfileId,
      });

      const inputs = await loadSettlementInputsTx({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        professionalProfileId: prof.id,
        fortnightKey: parsed.data.fortnightKey,
        forUpdate: false,
      });

      const plan = computeFortnightlySettlementPlan({
        fortnightKey: parsed.data.fortnightKey,
        commissionEntries: inputs.commRows,
        tipEntries: inputs.tipRows,
        openAdjustments: inputs.adjRows,
        openConsumptionDebits: inputs.debitRows,
        openAdvanceInstallments: inputs.instRows,
      });

      return {
        professionalProfileId: prof.id,
        professionalName: prof.displayName,
        ...plan,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/**
 * Confirma o acerto quinzenal sob lock exclusivo, validando previewDigest e idempotência.
 * NÃO simula transferência bancária nem cria saída fictícia no caixa.
 */
export async function confirmFortnightlySettlement(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{
  settlement: FortnightlySettlementHistoryItemDTO;
  deduplicated: boolean;
}> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commissions:payout_manage",
  });

  const parsed = confirmFortnightlySettlementSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do acerto inválidos.",
    );
  }
  const data = parsed.data;
  const db = getDb();

  const mapPayoutDto = async (
    tx: DbOrTx,
    payout: typeof commissionPayouts.$inferSelect,
  ): Promise<FortnightlySettlementHistoryItemDTO> => {
    const [dedCount] = await tx
      .select({ count: sql<number>`count(*)`.mapWith(Number) })
      .from(professionalSettlementDeductions)
      .where(
        and(
          eq(
            professionalSettlementDeductions.organizationId,
            scope.organizationId,
          ),
          eq(professionalSettlementDeductions.payoutId, payout.id),
        ),
      );
    return {
      id: payout.id,
      professionalProfileId: payout.professionalProfileId,
      professionalName: payout.professionalNameSnapshot,
      fortnightKey: payout.fortnightKey,
      periodStartDate: payout.periodStartDate,
      periodEndDate: payout.periodEndDate,
      totalCommissionCents: payout.totalCommissionCents,
      totalTipsCents: payout.totalTipsCents,
      totalAdjustmentsCents: payout.totalAdjustmentsCents,
      totalConsumptionDeductionsCents: payout.totalConsumptionDeductionsCents,
      totalAdvanceDeductionsCents: payout.totalAdvanceDeductionsCents,
      carryForwardDebtCents: payout.carryForwardDebtCents,
      totalPayoutCents: payout.totalPayoutCents,
      status: payout.status,
      paymentReference: payout.paymentReference,
      notes: payout.notes,
      reversalReason: payout.reversalReason,
      paidAt: payout.paidAt.toISOString(),
      reversedAt: payout.reversedAt ? payout.reversedAt.toISOString() : null,
      deductionsCount: dedCount?.count ?? 0,
    };
  };

  try {
    return await db.transaction(async (tx) => {
      await lockProfessionalSettlementScopeTx(
        tx,
        scope.organizationId,
        scope.locationId,
        data.professionalProfileId,
      );

      if (data.idempotencyKey) {
        const [existing] = await tx
          .select()
          .from(commissionPayouts)
          .where(
            and(
              eq(commissionPayouts.organizationId, scope.organizationId),
              eq(commissionPayouts.locationId, scope.locationId),
              eq(commissionPayouts.idempotencyKey, data.idempotencyKey),
            ),
          )
          .limit(1);
        if (existing) {
          if (
            existing.professionalProfileId !== data.professionalProfileId ||
            existing.fortnightKey !== data.fortnightKey
          ) {
            throw new DomainError(
              "CONFLICT",
              "A chave de idempotência já foi utilizada para outro acerto.",
            );
          }
          return {
            settlement: await mapPayoutDto(tx, existing),
            deduplicated: true,
          };
        }
      }

      const prof = await loadProfessionalNameInOrgTx({
        tx,
        organizationId: scope.organizationId,
        professionalProfileId: data.professionalProfileId,
      });

      const inputs = await loadSettlementInputsTx({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        professionalProfileId: prof.id,
        fortnightKey: data.fortnightKey,
        forUpdate: true,
      });

      const plan = computeFortnightlySettlementPlan({
        fortnightKey: data.fortnightKey,
        commissionEntries: inputs.commRows,
        tipEntries: inputs.tipRows,
        openAdjustments: inputs.adjRows,
        openConsumptionDebits: inputs.debitRows,
        openAdvanceInstallments: inputs.instRows,
      });

      if (!plan.canConfirm) {
        throw new DomainError(
          "CONFLICT",
          plan.blockReason ?? "Não há lançamentos elegíveis para confirmar este acerto.",
        );
      }

      if (plan.previewDigest !== data.previewDigest) {
        throw new DomainError(
          "CONFLICT",
          "Os lançamentos de comissão, consumo ou adiantamentos mudaram após a prévia. Atualize a prévia antes de confirmar o acerto.",
        );
      }

      const now = new Date();
      const [payout] = await tx
        .insert(commissionPayouts)
        .values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          professionalProfileId: prof.id,
          professionalNameSnapshot: prof.displayName,
          fortnightKey: plan.fortnightKey,
          periodStartDate: plan.periodStartDate,
          periodEndDate: plan.periodEndDate,
          totalCommissionCents: plan.totalCommissionCents,
          totalTipsCents: plan.totalTipsCents,
          totalAdjustmentsCents: plan.totalAdjustmentsCents,
          totalConsumptionDeductionsCents: plan.totalConsumptionDeductionsCents,
          totalAdvanceDeductionsCents: plan.totalAdvanceDeductionsCents,
          carryForwardDebtCents: plan.carryForwardDebtCents,
          totalPayoutCents: plan.totalPayoutCents,
          status: "confirmed",
          previewDigest: plan.previewDigest,
          idempotencyKey: data.idempotencyKey ?? null,
          paymentReference: data.paymentReference?.trim() || null,
          notes: data.notes?.trim() || null,
          paidAt: now,
          recordedByUserId: params.actor.userId,
        })
        .returning();

      const payoutId = payout!.id;

      if (plan.commissionEntries.length > 0) {
        await tx
          .update(commissionEntries)
          .set({
            status: "settled",
            payoutId,
            updatedAt: now,
          })
          .where(
            and(
              eq(commissionEntries.organizationId, scope.organizationId),
              eq(commissionEntries.locationId, scope.locationId),
              inArray(
                commissionEntries.id,
                plan.commissionEntries.map((c) => c.id),
              ),
              isNull(commissionEntries.payoutId),
            ),
          );
      }

      if (plan.tipEntries.length > 0) {
        await tx
          .update(tipPayoutEntries)
          .set({
            status: "settled",
            payoutId,
            updatedAt: now,
          })
          .where(
            and(
              eq(tipPayoutEntries.organizationId, scope.organizationId),
              eq(tipPayoutEntries.locationId, scope.locationId),
              inArray(
                tipPayoutEntries.id,
                plan.tipEntries.map((t) => t.id),
              ),
              isNull(tipPayoutEntries.payoutId),
            ),
          );
      }

      const appliedAdjustmentIds = plan.adjustments
        .filter((a) => a.applied)
        .map((a) => a.id);
      if (appliedAdjustmentIds.length > 0) {
        await tx
          .update(professionalSettlementAdjustments)
          .set({
            status: "settled",
            appliedPayoutId: payoutId,
            version: sql`${professionalSettlementAdjustments.version} + 1`,
            updatedAt: now,
          })
          .where(
            and(
              eq(
                professionalSettlementAdjustments.organizationId,
                scope.organizationId,
              ),
              eq(
                professionalSettlementAdjustments.locationId,
                scope.locationId,
              ),
              inArray(
                professionalSettlementAdjustments.id,
                appliedAdjustmentIds,
              ),
            ),
          );
      }

      for (const ded of plan.consumptionDeductions) {
        await tx.insert(professionalSettlementDeductions).values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          payoutId,
          professionalProfileId: prof.id,
          deductionKind: "consumption_debit",
          consumptionDebitId: ded.consumptionDebitId,
          advanceInstallmentId: null,
          amountCents: ded.appliedCents,
          balanceBeforeCents: ded.balanceBeforeCents,
          balanceAfterCents: ded.balanceAfterCents,
        });

        await tx
          .update(professionalConsumptionDebits)
          .set({
            deductedAmountCents: sql`${professionalConsumptionDebits.deductedAmountCents} + ${ded.appliedCents}`,
            remainingAmountCents: ded.balanceAfterCents,
            status: ded.nextStatus,
            version: sql`${professionalConsumptionDebits.version} + 1`,
            updatedAt: now,
          })
          .where(
            and(
              eq(
                professionalConsumptionDebits.organizationId,
                scope.organizationId,
              ),
              eq(professionalConsumptionDebits.id, ded.consumptionDebitId),
            ),
          );
      }

      const touchedAdvanceIds = new Set<string>();
      for (const ded of plan.advanceDeductions) {
        touchedAdvanceIds.add(ded.advanceId);
        await tx.insert(professionalSettlementDeductions).values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          payoutId,
          professionalProfileId: prof.id,
          deductionKind: "advance_installment",
          consumptionDebitId: null,
          advanceInstallmentId: ded.advanceInstallmentId,
          amountCents: ded.appliedCents,
          balanceBeforeCents: ded.balanceBeforeCents,
          balanceAfterCents: ded.balanceAfterCents,
        });

        await tx
          .update(professionalAdvanceInstallments)
          .set({
            deductedCents: sql`${professionalAdvanceInstallments.deductedCents} + ${ded.appliedCents}`,
            remainingCents: ded.balanceAfterCents,
            status: ded.nextStatus,
            version: sql`${professionalAdvanceInstallments.version} + 1`,
            updatedAt: now,
          })
          .where(
            and(
              eq(
                professionalAdvanceInstallments.organizationId,
                scope.organizationId,
              ),
              eq(
                professionalAdvanceInstallments.id,
                ded.advanceInstallmentId,
              ),
            ),
          );
      }

      // Atualiza status do adiantamento-pai para 'settled' quando todas as parcelas estiverem quitadas
      for (const advId of touchedAdvanceIds) {
        const [stillOpen] = await tx
          .select({ id: professionalAdvanceInstallments.id })
          .from(professionalAdvanceInstallments)
          .where(
            and(
              eq(
                professionalAdvanceInstallments.organizationId,
                scope.organizationId,
              ),
              eq(professionalAdvanceInstallments.advanceId, advId),
              inArray(professionalAdvanceInstallments.status, [
                "open",
                "partially_deducted",
              ]),
            ),
          )
          .limit(1);
        if (!stillOpen) {
          await tx
            .update(professionalAdvances)
            .set({
              status: "settled",
              version: sql`${professionalAdvances.version} + 1`,
              updatedAt: now,
            })
            .where(
              and(
                eq(professionalAdvances.organizationId, scope.organizationId),
                eq(professionalAdvances.id, advId),
                eq(professionalAdvances.status, "active"),
              ),
            );
        }
      }

      await recordAuditEvent(
        {
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          actorUserId: params.actor.userId,
          action: "professional_settlement.confirmed",
          targetType: "commission_payout",
          targetId: payoutId,
          outcome: "succeeded",
          metadata: {
            professionalProfileId: prof.id,
            fortnightKey: plan.fortnightKey,
            totalCommissionCents: plan.totalCommissionCents,
            totalTipsCents: plan.totalTipsCents,
            totalAdjustmentsCents: plan.totalAdjustmentsCents,
            totalConsumptionDeductionsCents:
              plan.totalConsumptionDeductionsCents,
            totalAdvanceDeductionsCents: plan.totalAdvanceDeductionsCents,
            carryForwardDebtCents: plan.carryForwardDebtCents,
            totalPayoutCents: plan.totalPayoutCents,
          },
          ipAddress: params.ipAddress,
          userAgent: params.userAgent,
        },
        tx,
      );

      return {
        settlement: await mapPayoutDto(tx, payout!),
        deduplicated: false,
      };
    });
  } catch (error) {
    const pgErr = getPgError(error);
    if (
      pgErr.code === "23505" &&
      pgErr.constraint === "commission_payouts_org_loc_idem_uidx" &&
      data.idempotencyKey
    ) {
      const [existing] = await db
        .select()
        .from(commissionPayouts)
        .where(
          and(
            eq(commissionPayouts.organizationId, scope.organizationId),
            eq(commissionPayouts.locationId, scope.locationId),
            eq(commissionPayouts.idempotencyKey, data.idempotencyKey),
          ),
        )
        .limit(1);
      if (existing) {
        return {
          settlement: await mapPayoutDto(db, existing),
          deduplicated: true,
        };
      }
    }
    throw error;
  }
}

/**
 * Estorna um acerto quinzenal confirmado de forma compensatória e auditada,
 * preservando o registro histórico do repasse (`status = 'reversed'`) e reabrindo
 * comissões, gorjetas, ajustes, débitos de consumo e parcelas de adiantamentos.
 */
export async function reverseFortnightlySettlement(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ reversed: true }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commissions:payout_manage",
  });

  if (!scope.permissions.includes("commissions:adjust")) {
    throw new DomainError(
      "FORBIDDEN",
      "Seu perfil não possui permissão para estornar acertos confirmados.",
    );
  }

  const parsed = reverseFortnightlySettlementSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do estorno inválidos.",
    );
  }

  const db = getDb();
  const todayIso = getTodayIsoInTimeZone(scope.locationTimezone);

  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(commissionPayouts)
      .where(
        and(
          eq(commissionPayouts.organizationId, scope.organizationId),
          eq(commissionPayouts.locationId, scope.locationId),
          eq(commissionPayouts.id, parsed.data.payoutId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new DomainError("NOT_FOUND", "Acerto não encontrado nesta unidade.");
    }

    await lockProfessionalSettlementScopeTx(
      tx,
      scope.organizationId,
      scope.locationId,
      existing.professionalProfileId,
    );

    const [payout] = await tx
      .select()
      .from(commissionPayouts)
      .where(
        and(
          eq(commissionPayouts.organizationId, scope.organizationId),
          eq(commissionPayouts.locationId, scope.locationId),
          eq(commissionPayouts.id, existing.id),
        ),
      )
      .for("update")
      .limit(1);

    if (!payout || payout.status !== "confirmed") {
      throw new DomainError(
        "CONFLICT",
        "Este acerto já foi estornado anteriormente.",
      );
    }

    const now = new Date();
    const deductions = await tx
      .select()
      .from(professionalSettlementDeductions)
      .where(
        and(
          eq(
            professionalSettlementDeductions.organizationId,
            scope.organizationId,
          ),
          eq(professionalSettlementDeductions.payoutId, payout.id),
        ),
      )
      .orderBy(asc(professionalSettlementDeductions.id));

    // 1) Marca payout como estornado (mantém registro imutável para auditoria)
    await tx
      .update(commissionPayouts)
      .set({
        status: "reversed",
        reversedAt: now,
        reversedByUserId: params.actor.userId,
        reversalReason: parsed.data.reason,
      })
      .where(
        and(
          eq(commissionPayouts.organizationId, scope.organizationId),
          eq(commissionPayouts.id, payout.id),
        ),
      );

    // 2) Reabre comissões vinculadas
    await tx
      .update(commissionEntries)
      .set({
        payoutId: null,
        status: sql`CASE WHEN ${commissionEntries.entryKind} = 'adjustment' THEN 'adjusted' ELSE 'due' END`,
        updatedAt: now,
      })
      .where(
        and(
          eq(commissionEntries.organizationId, scope.organizationId),
          eq(commissionEntries.payoutId, payout.id),
          ne(commissionEntries.status, "reversed"),
        ),
      );

    // 3) Reabre gorjetas vinculadas
    await tx
      .update(tipPayoutEntries)
      .set({
        payoutId: null,
        status: "due",
        updatedAt: now,
      })
      .where(
        and(
          eq(tipPayoutEntries.organizationId, scope.organizationId),
          eq(tipPayoutEntries.payoutId, payout.id),
          ne(tipPayoutEntries.status, "reversed"),
        ),
      );

    // 4) Reabre ajustes aplicados neste acerto
    await tx
      .update(professionalSettlementAdjustments)
      .set({
        appliedPayoutId: null,
        status: "open",
        version: sql`${professionalSettlementAdjustments.version} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(
            professionalSettlementAdjustments.organizationId,
            scope.organizationId,
          ),
          eq(professionalSettlementAdjustments.appliedPayoutId, payout.id),
        ),
      );

    // 5) Reverte cada abatimento de consumo e parcela de adiantamento
    const touchedAdvanceIds = new Set<string>();
    for (const ded of deductions) {
      if (ded.deductionKind === "consumption_debit" && ded.consumptionDebitId) {
        const [debit] = await tx
          .select()
          .from(professionalConsumptionDebits)
          .where(
            and(
              eq(
                professionalConsumptionDebits.organizationId,
                scope.organizationId,
              ),
              eq(professionalConsumptionDebits.id, ded.consumptionDebitId),
            ),
          )
          .for("update")
          .limit(1);

        if (debit) {
          if (debit.status === "reversed") {
            // A comanda já havia sido estornada e gerou crédito compensatório: compensa o crédito aberto ou lança débito compensatório
            const [openCredit] = await tx
              .select()
              .from(professionalSettlementAdjustments)
              .where(
                and(
                  eq(
                    professionalSettlementAdjustments.organizationId,
                    scope.organizationId,
                  ),
                  eq(professionalSettlementAdjustments.sourceDebitId, debit.id),
                  eq(
                    professionalSettlementAdjustments.adjustmentKind,
                    "consumption_refund_credit",
                  ),
                  eq(professionalSettlementAdjustments.status, "open"),
                ),
              )
              .for("update")
              .limit(1);
            if (openCredit && openCredit.signedAmountCents === ded.amountCents) {
              await tx
                .update(professionalSettlementAdjustments)
                .set({
                  status: "cancelled",
                  version: openCredit.version + 1,
                  updatedAt: now,
                })
                .where(eq(professionalSettlementAdjustments.id, openCredit.id));
            } else {
              await tx.insert(professionalSettlementAdjustments).values({
                organizationId: scope.organizationId,
                locationId: scope.locationId,
                professionalProfileId: payout.professionalProfileId,
                adjustmentKind: "manual_debit",
                sourceDebitId: debit.id,
                signedAmountCents: -ded.amountCents,
                status: "open",
                occurredDate: todayIso,
                reason: `Compensação por estorno de acerto (consumo #${debit.commandNumberSnapshot} já estornado)`,
                version: 1,
                recordedByUserId: params.actor.userId,
              });
            }
          } else {
            const nextDeducted = Math.max(
              0,
              debit.deductedAmountCents - ded.amountCents,
            );
            const nextRemaining = debit.originalAmountCents - nextDeducted;
            const nextStatus =
              nextDeducted === 0 ? "open" : "partially_deducted";
            await tx
              .update(professionalConsumptionDebits)
              .set({
                deductedAmountCents: nextDeducted,
                remainingAmountCents: nextRemaining,
                status: nextStatus,
                version: debit.version + 1,
                updatedAt: now,
              })
              .where(eq(professionalConsumptionDebits.id, debit.id));
          }
        }
      } else if (
        ded.deductionKind === "advance_installment" &&
        ded.advanceInstallmentId
      ) {
        const [inst] = await tx
          .select()
          .from(professionalAdvanceInstallments)
          .where(
            and(
              eq(
                professionalAdvanceInstallments.organizationId,
                scope.organizationId,
              ),
              eq(
                professionalAdvanceInstallments.id,
                ded.advanceInstallmentId,
              ),
            ),
          )
          .for("update")
          .limit(1);

        if (inst) {
          touchedAdvanceIds.add(inst.advanceId);
          const nextDeducted = Math.max(0, inst.deductedCents - ded.amountCents);
          const nextRemaining = inst.amountCents - nextDeducted;
          const nextStatus =
            nextDeducted === 0 ? "open" : "partially_deducted";
          await tx
            .update(professionalAdvanceInstallments)
            .set({
              deductedCents: nextDeducted,
              remainingCents: nextRemaining,
              status: nextStatus,
              version: inst.version + 1,
              updatedAt: now,
            })
            .where(eq(professionalAdvanceInstallments.id, inst.id));
        }
      }
    }

    for (const advId of touchedAdvanceIds) {
      await tx
        .update(professionalAdvances)
        .set({
          status: "active",
          version: sql`${professionalAdvances.version} + 1`,
          updatedAt: now,
        })
        .where(
          and(
            eq(professionalAdvances.organizationId, scope.organizationId),
            eq(professionalAdvances.id, advId),
            eq(professionalAdvances.status, "settled"),
          ),
        );
    }

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "professional_settlement.reversed",
        targetType: "commission_payout",
        targetId: payout.id,
        outcome: "succeeded",
        metadata: {
          professionalProfileId: payout.professionalProfileId,
          fortnightKey: payout.fortnightKey,
          totalPayoutCents: payout.totalPayoutCents,
          restoredDeductionsCount: deductions.length,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );
  });

  return { reversed: true };
}

/**
 * Helper transacional chamado no `closeCommandCheckout` quando uma comanda de consumo profissional
 * é encerrada na modalidade "Descontar da comissão".
 * - Cria EXATAMENTE UM débito por comanda (`UNIQUE(organization_id, command_id)`).
 * - Pertence exclusivamente ao profissional CONSUMIDOR.
 * - Não cria entrada fictícia no caixa.
 */
export async function recordProfessionalConsumptionDebitOnCloseTx(params: {
  tx: DbOrTx;
  organizationId: string;
  locationId: string;
  commandId: string;
  commandNumber: number;
  consumerProfessionalProfileId: string;
  occurredDate: string;
  amountCents: number;
  actorUserId: string;
}): Promise<{ debitId: string; consumerName: string }> {
  if (params.amountCents <= 0) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "O valor do consumo profissional a abater da comissão deve ser maior que zero.",
    );
  }

  const prof = await loadProfessionalNameInOrgTx({
    tx: params.tx,
    organizationId: params.organizationId,
    professionalProfileId: params.consumerProfessionalProfileId,
  });

  const [inserted] = await params.tx
    .insert(professionalConsumptionDebits)
    .values({
      organizationId: params.organizationId,
      locationId: params.locationId,
      professionalProfileId: prof.id,
      professionalNameSnapshot: prof.displayName,
      commandId: params.commandId,
      commandNumberSnapshot: params.commandNumber,
      occurredDate: params.occurredDate,
      originalAmountCents: params.amountCents,
      deductedAmountCents: 0,
      remainingAmountCents: params.amountCents,
      status: "open",
      version: 1,
      createdByUserId: params.actorUserId,
    })
    .returning({ id: professionalConsumptionDebits.id });

  await recordAuditEvent(
    {
      organizationId: params.organizationId,
      locationId: params.locationId,
      actorUserId: params.actorUserId,
      action: "professional_consumption.debited",
      targetType: "professional_consumption_debit",
      targetId: inserted!.id,
      outcome: "succeeded",
      metadata: {
        commandId: params.commandId,
        commandNumber: params.commandNumber,
        consumerProfessionalProfileId: prof.id,
        amountCents: params.amountCents,
      },
    },
    params.tx,
  );

  return { debitId: inserted!.id, consumerName: prof.displayName };
}

/**
 * Helper transacional chamado em `refundClosedCommand` quando uma comanda encerrada por
 * "Descontar da comissão" é estornada:
 * - Se ainda não abatida: marca débito como `reversed` com `remainingAmountCents = 0`.
 * - Se parcial ou integralmente abatida em acerto anterior: marca débito como `reversed`
 *   e gera crédito compensatório (`consumption_refund_credit`) no valor já abatido,
 *   sem mutar acertos passados!
 */
export async function reverseProfessionalConsumptionDebitOnRefundTx(params: {
  tx: DbOrTx;
  organizationId: string;
  locationId: string;
  commandId: string;
  occurredDate: string;
  reason: string;
  actorUserId: string;
}): Promise<{ compensatoryCreditCents: number }> {
  const [debit] = await params.tx
    .select()
    .from(professionalConsumptionDebits)
    .where(
      and(
        eq(professionalConsumptionDebits.organizationId, params.organizationId),
        eq(professionalConsumptionDebits.locationId, params.locationId),
        eq(professionalConsumptionDebits.commandId, params.commandId),
      ),
    )
    .for("update")
    .limit(1);

  if (!debit || debit.status === "reversed") {
    return { compensatoryCreditCents: 0 };
  }

  await lockProfessionalSettlementScopeTx(
    params.tx,
    params.organizationId,
    params.locationId,
    debit.professionalProfileId,
  );

  const now = new Date();
  await params.tx
    .update(professionalConsumptionDebits)
    .set({
      status: "reversed",
      remainingAmountCents: 0,
      reversedAt: now,
      reversedByUserId: params.actorUserId,
      reversalReason: params.reason,
      version: debit.version + 1,
      updatedAt: now,
    })
    .where(eq(professionalConsumptionDebits.id, debit.id));

  let compensatoryCreditCents = 0;
  if (debit.deductedAmountCents > 0) {
    compensatoryCreditCents = debit.deductedAmountCents;
    await params.tx.insert(professionalSettlementAdjustments).values({
      organizationId: params.organizationId,
      locationId: params.locationId,
      professionalProfileId: debit.professionalProfileId,
      adjustmentKind: "consumption_refund_credit",
      sourceCommandId: params.commandId,
      sourceDebitId: debit.id,
      signedAmountCents: compensatoryCreditCents,
      status: "open",
      occurredDate: params.occurredDate,
      reason: `Crédito compensatório pelo estorno da comanda de consumo #${debit.commandNumberSnapshot} (${formatCurrencyCentsPtBr(compensatoryCreditCents)}): ${params.reason}`.slice(
        0,
        240,
      ),
      version: 1,
      recordedByUserId: params.actorUserId,
    });
  }

  await recordAuditEvent(
    {
      organizationId: params.organizationId,
      locationId: params.locationId,
      actorUserId: params.actorUserId,
      action: "professional_consumption.debit_reversed",
      targetType: "professional_consumption_debit",
      targetId: debit.id,
      outcome: "succeeded",
      metadata: {
        commandId: params.commandId,
        originalAmountCents: debit.originalAmountCents,
        deductedAmountCents: debit.deductedAmountCents,
        compensatoryCreditCents,
      },
    },
    params.tx,
  );

  return { compensatoryCreditCents };
}

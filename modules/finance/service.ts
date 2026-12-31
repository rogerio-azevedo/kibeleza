import "server-only";
import type { PaymentMethodType } from "@/db/schema/payments";
import { isCompatiblePaymentDestination } from "@/modules/payments/destination-accounts";
import crypto from "node:crypto";
import { and, asc, desc, eq, gte, inArray, lte, ne, sql } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import {
  appointments,
  cashSessions,
  commandHistoryEvents,
  commandItems,
  commandPaymentInstallments,
  commandPayments,
  commands,
  customerProfiles,
  expenseCategories,
  financialAccounts,
  financialSettlements,
  ledgerEntries,
  payables,
  paymentMethods,
  persons,
  receivables,
  user,
} from "@/db/schema";
import type {
  PayableStatus,
  ReceivableStatus,
} from "@/db/schema/finance";
import { normalizeSearchText } from "@/lib/br-format";
import { DomainError } from "@/lib/errors";
import { formatCurrencyCentsPtBr } from "@/lib/money";
import { getTodayIsoInTimeZone } from "@/lib/time-slots";
import { recordAuditEvent } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import {
  checkLocationAccess,
  requireLocationAccess,
} from "@/modules/authorization/service";
import { uuidParamSchema, type CommandDetailDTO } from "@/modules/commands/schemas";
import { getCommandDetail } from "@/modules/commands/service";
import {
  handleCommandClosedCommissionsTx,
  handleCommandRefundedCommissionsTx,
  handleReceivableSettledCommissionsTx,
} from "@/modules/commissions/lifecycle";
import { inspectCommandCommercialConditionsTx } from "@/modules/commercial-conditions/service";
import {
  recordProfessionalConsumptionDebitOnCloseTx,
  reverseProfessionalConsumptionDebitOnRefundTx,
} from "@/modules/professional-settlement/service";
import { enqueueFiscalDocumentsOnCommandCloseTx } from "@/modules/fiscal/checkout-hook";
import {applyPackageCheckoutTx,verifyPackageCheckoutRetryTx,validatePackageRefundTx,reversePackageRefundTx} from "@/modules/package-balances/checkout";
import { dispatchFiscalJobsBestEffort } from "@/modules/fiscal/worker";
import { handleCommandClosedInventoryTx } from "@/modules/inventory/lifecycle";
import { getFinanceLifecycleHooks } from "./hooks";
import {
  closeCashSessionSchema,
  closeCommandCheckoutSchema,
  createExpenseCategorySchema,
  createFinancialAccountSchema,
  createPayableSchema,
  openCashSessionSchema,
  recordAccountTransferSchema,
  recordCashMovementSchema,
  refundClosedCommandSchema,
  settlePayableSchema,
  settleReceivableSchema,
  type CashSessionDTO,
  type CashSessionSummaryByMethodDTO,
  type ExpenseCategoryDTO,
  type FinanceDashboardDTO,
  type FinancialAccountDTO,
  type LedgerEntryDTO,
  type PayableDTO,
  type ReceivableDTO,
} from "./schemas";

type DbOrTx = Pick<Database, "select" | "insert" | "update">;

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

async function computeCashSessionMetricsTx(params: {
  tx: DbOrTx;
  organizationId: string;
  locationId: string;
  sessionId: string;
  openingFloatCents: number;
  openedAt: Date;
  endAt: Date;
}): Promise<{
  cashReceiptsCents: number;
  cashSuppliesCents: number;
  cashWithdrawalsCents: number;
  cashRefundsCents: number;
  expectedCashCents: number;
  byMethod: CashSessionSummaryByMethodDTO[];
}> {
  const entries = await params.tx
    .select({
      entryType: ledgerEntries.entryType,
      direction: ledgerEntries.direction,
      amountCents: ledgerEntries.amountCents,
      signedAmountCents: ledgerEntries.signedAmountCents,
    })
    .from(ledgerEntries)
    .where(
      and(
        eq(ledgerEntries.organizationId, params.organizationId),
        eq(ledgerEntries.locationId, params.locationId),
        eq(ledgerEntries.cashSessionId, params.sessionId),
      ),
    );

  let cashReceiptsCents = 0;
  let cashSuppliesCents = 0;
  let cashWithdrawalsCents = 0;
  let cashRefundsCents = 0;
  let netSessionLedgerCents = 0;

  for (const e of entries) {
    netSessionLedgerCents += e.signedAmountCents;
    if (e.entryType === "command_receipt" || e.entryType === "receivable_settlement") {
      cashReceiptsCents += e.amountCents;
    } else if (e.entryType === "cash_supply" || e.entryType === "transfer_in") {
      cashSuppliesCents += e.amountCents;
    } else if (
      e.entryType === "cash_withdrawal" ||
      e.entryType === "transfer_out" ||
      e.entryType === "payable_settlement"
    ) {
      cashWithdrawalsCents += e.amountCents;
    } else if (e.entryType === "refund") {
      cashRefundsCents += e.amountCents;
    }
  }

  const expectedCashCents = params.openingFloatCents + netSessionLedgerCents;

  // Totais por forma de pagamento das comandas encerradas durante o período do turno na unidade
  const closedCmdPayments = await params.tx
    .select({
      methodType: commandPayments.methodTypeSnapshot,
      methodName: commandPayments.methodNameSnapshot,
      appliedAmountCents: commandPayments.appliedAmountCents,
      feeAmountCents: commandPayments.feeAmountCents,
      netAmountCents: commandPayments.netAmountCents,
    })
    .from(commandPayments)
    .innerJoin(
      commands,
      and(
        eq(commands.id, commandPayments.commandId),
        eq(commands.organizationId, commandPayments.organizationId),
        eq(commands.locationId, commandPayments.locationId),
      ),
    )
    .where(
      and(
        eq(commands.organizationId, params.organizationId),
        eq(commands.locationId, params.locationId),
        eq(commands.status, "closed"),
        gte(commands.closedAt, params.openedAt),
        lte(commands.closedAt, params.endAt),
        eq(commandPayments.status, "confirmed"),
      ),
    );

  const methodAgg = new Map<string, CashSessionSummaryByMethodDTO>();
  for (const p of closedCmdPayments) {
    const key = `${p.methodType}:${p.methodName}`;
    const cur = methodAgg.get(key) ?? {
      methodType: p.methodType,
      methodName: p.methodName,
      count: 0,
      totalAppliedCents: 0,
      totalFeeCents: 0,
      totalNetCents: 0,
    };
    cur.count += 1;
    cur.totalAppliedCents += p.appliedAmountCents;
    cur.totalFeeCents += p.feeAmountCents;
    cur.totalNetCents += p.netAmountCents;
    methodAgg.set(key, cur);
  }

  return {
    cashReceiptsCents,
    cashSuppliesCents,
    cashWithdrawalsCents,
    cashRefundsCents,
    expectedCashCents,
    byMethod: Array.from(methodAgg.values()),
  };
}

async function resolveDestinationAccountForPaymentTx(params: {
  tx: DbOrTx;
  organizationId: string;
  locationId: string;
  methodType: PaymentMethodType;
  configuredAccountId: string | null;
  openCashAccountId: string | null;
}): Promise<string> {
  const scopedAccounts = await params.tx
    .select({
      id: financialAccounts.id,
      accountType: financialAccounts.accountType,
    })
    .from(financialAccounts)
    .where(and(
      eq(financialAccounts.organizationId, params.organizationId),
      eq(financialAccounts.locationId, params.locationId),
      eq(financialAccounts.status, "active"),
    ));
  const compatible = scopedAccounts.filter((account) =>
    isCompatiblePaymentDestination(params.methodType, account.accountType),
  );

  if (params.configuredAccountId &&
    !compatible.some((account) => account.id === params.configuredAccountId)) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "A conta de destino configurada para este meio está indisponível ou incompatível. Revise Meios de pagamento.",
    );
  }

  if (params.methodType === "cash") {
    if (!params.openCashAccountId ||
      !compatible.some((account) => account.id === params.openCashAccountId)) {
      throw new DomainError("CONFLICT", "Abra um turno em uma conta de caixa ativa desta unidade.");
    }
    if (params.configuredAccountId && params.configuredAccountId !== params.openCashAccountId) {
      throw new DomainError("CONFLICT", "A conta de caixa deste meio não corresponde à sessão aberta. Revise a sessão ou o meio de pagamento.");
    }
    return params.openCashAccountId;
  }

  if (params.configuredAccountId) return params.configuredAccountId;

  // Compatibilidade com meios antigos sem vínculo: nunca escolher arbitrariamente.
  if (compatible.length === 1) return compatible[0]!.id;
  if (compatible.length > 1) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Há mais de uma conta financeira compatível. Selecione a conta de destino do meio em Meios de pagamento antes de fechar a comanda.",
    );
  }
  throw new DomainError(
    "VALIDATION_ERROR",
    "Configure uma conta financeira ativa e compatível nesta unidade antes de finalizar o fechamento.",
  );
}

// ============================================================================
// CONTAS FINANCEIRAS E CATEGORIAS DE DESPESA
// ============================================================================

export async function createFinancialAccount(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<FinancialAccountDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "finance:manage",
  });

  const parsed = createFinancialAccountSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados da conta financeira inválidos.",
    );
  }

  const db = getDb();
  const created = await db.transaction(async (tx) => {
    const [acc] = await tx
      .insert(financialAccounts)
      .values({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        name: parsed.data.name,
        accountType: parsed.data.accountType,
        isDefaultCash:
          parsed.data.accountType === "cash_register"
            ? parsed.data.isDefaultCash
            : false,
        description: parsed.data.description,
        status: "active",
        version: 1,
        createdByUserId: params.actor.userId,
        updatedByUserId: params.actor.userId,
      })
      .returning();

    if (parsed.data.openingBalanceCents > 0) {
      await tx.insert(ledgerEntries).values({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        financialAccountId: acc!.id,
        entryType: "opening_balance",
        direction: "in",
        amountCents: parsed.data.openingBalanceCents,
        signedAmountCents: parsed.data.openingBalanceCents,
        affectsRevenue: false,
        description: `Saldo inicial da conta ${acc!.name}`,
        recordedByUserId: params.actor.userId,
      });
    }

    return acc!;
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "financial_account.created",
    targetType: "financial_account",
    targetId: created.id,
    outcome: "succeeded",
    metadata: {
      accountType: created.accountType,
      openingBalanceCents: parsed.data.openingBalanceCents,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    id: created.id,
    name: created.name,
    accountType: created.accountType,
    isDefaultCash: created.isDefaultCash,
    description: created.description,
    status: created.status,
    balanceCents: parsed.data.openingBalanceCents,
    version: created.version,
  };
}

export async function createExpenseCategory(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<ExpenseCategoryDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "finance:manage",
  });

  const parsed = createExpenseCategorySchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Categoria inválida.",
    );
  }

  const db = getDb();
  try {
    const [inserted] = await db
      .insert(expenseCategories)
      .values({
        organizationId: scope.organizationId,
        name: parsed.data.name,
        nameNormalized: normalizeSearchText(parsed.data.name),
        kind: parsed.data.kind,
        status: "active",
      })
      .returning();

    await recordAuditEvent({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      actorUserId: params.actor.userId,
      action: "expense_category.created",
      targetType: "expense_category",
      targetId: inserted!.id,
      outcome: "succeeded",
      metadata: { kind: inserted!.kind },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    return {
      id: inserted!.id,
      name: inserted!.name,
      kind: inserted!.kind,
      status: inserted!.status,
    };
  } catch (error) {
    const pgErr = getPgErrorCode(error);
    if (pgErr.code === "23505") {
      throw new DomainError(
        "CONFLICT",
        "Já existe uma categoria de despesa com este nome neste salão.",
      );
    }
    throw error;
  }
}

// ============================================================================
// CAIXA DIÁRIO (ABERTURA, SUPRIMENTO, SANGRIA E FECHAMENTO)
// ============================================================================

export async function openCashSession(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<CashSessionDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "cash:operate",
  });

  const parsed = openCashSessionSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados para abertura de caixa inválidos.",
    );
  }

  const db = getDb();
  try {
    const sessionRow = await db.transaction(async (tx) => {
      // Verifica se já existe turno aberto neste terminal
      const [existingOpen] = await tx
        .select({ id: cashSessions.id })
        .from(cashSessions)
        .where(
          and(
            eq(cashSessions.organizationId, scope.organizationId),
            eq(cashSessions.locationId, scope.locationId),
            eq(cashSessions.terminalCode, parsed.data.terminalCode),
            eq(cashSessions.status, "open"),
          ),
        )
        .limit(1);

      if (existingOpen) {
        throw new DomainError(
          "CONFLICT",
          `Já existe um turno de caixa aberto para o terminal "${parsed.data.terminalCode}" nesta unidade.`,
        );
      }

      let cashAccountId = parsed.data.financialAccountId;
      let cashAccountName = "";

      if (cashAccountId) {
        const [acc] = await tx
          .select({
            id: financialAccounts.id,
            name: financialAccounts.name,
            accountType: financialAccounts.accountType,
            status: financialAccounts.status,
          })
          .from(financialAccounts)
          .where(
            and(
              eq(financialAccounts.organizationId, scope.organizationId),
              eq(financialAccounts.locationId, scope.locationId),
              eq(financialAccounts.id, cashAccountId),
            ),
          )
          .limit(1);
        if (!acc || acc.status !== "active" || acc.accountType !== "cash_register") {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Selecione uma conta ativa do tipo Caixa físico nesta unidade.",
          );
        }
        cashAccountName = acc.name;
      } else {
        const [defaultAcc] = await tx
          .select({ id: financialAccounts.id, name: financialAccounts.name })
          .from(financialAccounts)
          .where(
            and(
              eq(financialAccounts.organizationId, scope.organizationId),
              eq(financialAccounts.locationId, scope.locationId),
              eq(financialAccounts.accountType, "cash_register"),
              eq(financialAccounts.status, "active"),
            ),
          )
          .orderBy(desc(financialAccounts.isDefaultCash), asc(financialAccounts.name))
          .limit(1);
        if (!defaultAcc) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Nenhuma conta de Caixa físico ativa cadastrada nesta unidade. Solicite ao gestor cadastrar uma conta de caixa.",
          );
        }
        cashAccountId = defaultAcc.id;
        cashAccountName = defaultAcc.name;
      }

      const [inserted] = await tx
        .insert(cashSessions)
        .values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          financialAccountId: cashAccountId,
          terminalCode: parsed.data.terminalCode,
          status: "open",
          openingFloatCents: parsed.data.openingFloatCents,
          openedByUserId: params.actor.userId,
          version: 1,
        })
        .returning();

      return { session: inserted!, accountName: cashAccountName };
    });

    await recordAuditEvent({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      actorUserId: params.actor.userId,
      action: "cash_session.opened",
      targetType: "cash_session",
      targetId: sessionRow.session.id,
      outcome: "succeeded",
      metadata: {
        terminalCode: sessionRow.session.terminalCode,
        openingFloatCents: sessionRow.session.openingFloatCents,
      },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    return {
      id: sessionRow.session.id,
      financialAccountId: sessionRow.session.financialAccountId,
      financialAccountName: sessionRow.accountName,
      terminalCode: sessionRow.session.terminalCode,
      status: sessionRow.session.status,
      openingFloatCents: sessionRow.session.openingFloatCents,
      cashReceiptsCents: 0,
      cashSuppliesCents: 0,
      cashWithdrawalsCents: 0,
      cashRefundsCents: 0,
      expectedCashCents: sessionRow.session.openingFloatCents,
      countedCashCents: null,
      discrepancyCents: null,
      discrepancyReason: null,
      byMethod: [],
      openedByName: params.actor.name,
      closedByName: null,
      openedAt: sessionRow.session.openedAt.toISOString(),
      closedAt: null,
      version: sessionRow.session.version,
    };
  } catch (error) {
    const pgErr = getPgErrorCode(error);
    if (
      pgErr.code === "23505" &&
      pgErr.constraint === "cash_sessions_one_open_per_terminal_uidx"
    ) {
      throw new DomainError(
        "CONFLICT",
        "Já existe um turno de caixa aberto para este terminal.",
      );
    }
    throw error;
  }
}

export async function recordCashSessionMovement(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  sessionId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<CashSessionDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "cash:operate",
  });

  if (!uuidParamSchema.safeParse(params.sessionId).success) {
    throw new DomainError("NOT_FOUND", "Turno de caixa não encontrado.");
  }

  const parsed = recordCashMovementSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados da movimentação inválidos.",
    );
  }

  const db = getDb();
  await db.transaction(async (tx) => {
    const [session] = await tx
      .select()
      .from(cashSessions)
      .where(
        and(
          eq(cashSessions.organizationId, scope.organizationId),
          eq(cashSessions.locationId, scope.locationId),
          eq(cashSessions.id, params.sessionId),
        ),
      )
      .for("update")
      .limit(1);

    if (!session) {
      throw new DomainError(
        "NOT_FOUND",
        "Turno de caixa não encontrado nesta unidade.",
      );
    }
    if (session.status !== "open") {
      throw new DomainError(
        "CONFLICT",
        "Não é possível lançar movimentações em um turno de caixa já encerrado.",
      );
    }
    if (session.version !== parsed.data.expectedSessionVersion) {
      throw new DomainError(
        "CONFLICT",
        "Este turno de caixa foi atualizado por outra pessoa. Recarregue antes de continuar.",
      );
    }

    const metrics = await computeCashSessionMetricsTx({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      sessionId: session.id,
      openingFloatCents: session.openingFloatCents,
      openedAt: session.openedAt,
      endAt: new Date(),
    });

    if (
      parsed.data.movementType === "cash_withdrawal" &&
      parsed.data.amountCents > metrics.expectedCashCents
    ) {
      throw new DomainError(
        "VALIDATION_ERROR",
        `Saldo em dinheiro no turno (${formatCurrencyCentsPtBr(metrics.expectedCashCents)}) insuficiente para sangria de ${formatCurrencyCentsPtBr(parsed.data.amountCents)}.`,
      );
    }

    const isSupply = parsed.data.movementType === "cash_supply";
    await tx.insert(ledgerEntries).values({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      financialAccountId: session.financialAccountId,
      cashSessionId: session.id,
      expenseCategoryId: parsed.data.expenseCategoryId,
      entryType: parsed.data.movementType,
      direction: isSupply ? "in" : "out",
      amountCents: parsed.data.amountCents,
      signedAmountCents: isSupply
        ? parsed.data.amountCents
        : -parsed.data.amountCents,
      affectsRevenue: false,
      description: isSupply
        ? `Suprimento de caixa: ${parsed.data.reason}`
        : `Sangria de caixa: ${parsed.data.reason}`,
      reason: parsed.data.reason,
      recordedByUserId: params.actor.userId,
      idempotencyKey: parsed.data.idempotencyKey,
    });

    await tx
      .update(cashSessions)
      .set({
        version: session.version + 1,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(cashSessions.organizationId, scope.organizationId),
          eq(cashSessions.id, session.id),
        ),
      );
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "cash_session.movement",
    targetType: "cash_session",
    targetId: params.sessionId,
    outcome: "succeeded",
    metadata: {
      movementType: parsed.data.movementType,
      amountCents: parsed.data.amountCents,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  const dash = await getFinanceDashboard({
    actor: params.actor,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
  });
  return dash.activeCashSession!;
}

export async function closeCashSession(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  sessionId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<CashSessionDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "cash:operate",
  });

  if (!uuidParamSchema.safeParse(params.sessionId).success) {
    throw new DomainError("NOT_FOUND", "Turno de caixa não encontrado.");
  }

  const parsed = closeCashSessionSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados de fechamento inválidos.",
    );
  }

  const db = getDb();
  const closed = await db.transaction(async (tx) => {
    const [session] = await tx
      .select()
      .from(cashSessions)
      .where(
        and(
          eq(cashSessions.organizationId, scope.organizationId),
          eq(cashSessions.locationId, scope.locationId),
          eq(cashSessions.id, params.sessionId),
        ),
      )
      .for("update")
      .limit(1);

    if (!session) {
      throw new DomainError("NOT_FOUND", "Turno de caixa não encontrado.");
    }
    if (session.status !== "open") {
      throw new DomainError(
        "CONFLICT",
        "Este turno de caixa já foi encerrado.",
      );
    }
    if (session.version !== parsed.data.expectedSessionVersion) {
      throw new DomainError(
        "CONFLICT",
        "Este turno de caixa foi atualizado por outra pessoa. Recarregue antes de fechar.",
      );
    }

    const now = new Date();
    const metrics = await computeCashSessionMetricsTx({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      sessionId: session.id,
      openingFloatCents: session.openingFloatCents,
      openedAt: session.openedAt,
      endAt: now,
    });

    const discrepancyCents =
      parsed.data.countedCashCents - metrics.expectedCashCents;
    if (
      discrepancyCents !== 0 &&
      (!parsed.data.discrepancyReason ||
        parsed.data.discrepancyReason.length < 3)
    ) {
      throw new DomainError(
        "VALIDATION_ERROR",
        `Há divergência de ${formatCurrencyCentsPtBr(discrepancyCents)} entre o esperado (${formatCurrencyCentsPtBr(metrics.expectedCashCents)}) e o contado (${formatCurrencyCentsPtBr(parsed.data.countedCashCents)}). Informe a justificativa obrigatória.`,
      );
    }

    const snapshot = {
      cashReceiptsCents: metrics.cashReceiptsCents,
      cashSuppliesCents: metrics.cashSuppliesCents,
      cashWithdrawalsCents: metrics.cashWithdrawalsCents,
      cashRefundsCents: metrics.cashRefundsCents,
      byMethod: metrics.byMethod,
    };

    const [updated] = await tx
      .update(cashSessions)
      .set({
        status: "closed",
        expectedCashCents: metrics.expectedCashCents,
        countedCashCents: parsed.data.countedCashCents,
        discrepancyCents,
        discrepancyReason:
          discrepancyCents !== 0 ? parsed.data.discrepancyReason : null,
        closingSummarySnapshot: snapshot,
        closedByUserId: params.actor.userId,
        closedAt: now,
        version: session.version + 1,
        updatedAt: now,
      })
      .where(
        and(
          eq(cashSessions.organizationId, scope.organizationId),
          eq(cashSessions.id, session.id),
        ),
      )
      .returning();

    const [acc] = await tx
      .select({ name: financialAccounts.name })
      .from(financialAccounts)
      .where(eq(financialAccounts.id, session.financialAccountId))
      .limit(1);

    return { updated: updated!, metrics, accountName: acc?.name ?? "Caixa" };
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "cash_session.closed",
    targetType: "cash_session",
    targetId: closed.updated.id,
    outcome: "succeeded",
    metadata: {
      expectedCashCents: closed.updated.expectedCashCents,
      countedCashCents: closed.updated.countedCashCents,
      discrepancyCents: closed.updated.discrepancyCents,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    id: closed.updated.id,
    financialAccountId: closed.updated.financialAccountId,
    financialAccountName: closed.accountName,
    terminalCode: closed.updated.terminalCode,
    status: closed.updated.status,
    openingFloatCents: closed.updated.openingFloatCents,
    cashReceiptsCents: closed.metrics.cashReceiptsCents,
    cashSuppliesCents: closed.metrics.cashSuppliesCents,
    cashWithdrawalsCents: closed.metrics.cashWithdrawalsCents,
    cashRefundsCents: closed.metrics.cashRefundsCents,
    expectedCashCents: closed.metrics.expectedCashCents,
    countedCashCents: closed.updated.countedCashCents,
    discrepancyCents: closed.updated.discrepancyCents,
    discrepancyReason: closed.updated.discrepancyReason,
    byMethod: closed.metrics.byMethod,
    openedByName: null,
    closedByName: params.actor.name,
    openedAt: closed.updated.openedAt.toISOString(),
    closedAt: closed.updated.closedAt?.toISOString() ?? null,
    version: closed.updated.version,
  };
}

// ============================================================================
// CHECKOUT ATÔMICO E ESTORNO COMPENSATÓRIO DE COMANDA
// ============================================================================

export async function closeCommandCheckout(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ command: CommandDetailDTO; deduplicated: boolean }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:close",
  });

  if (!uuidParamSchema.safeParse(params.commandId).success) {
    throw new DomainError("NOT_FOUND", "Comanda não encontrada.");
  }

  const parsed = closeCommandCheckoutSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados de fechamento inválidos.",
    );
  }

  const db = getDb();
  const todayIso = getTodayIsoInTimeZone(scope.locationTimezone);

  try {
    const result = await db.transaction(async (tx) => {
      let [cmd] = await tx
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

      // Idempotência: se já encerrada com a mesma checkoutIdempotencyKey, retorna sem duplicar
      if (
        cmd.status === "closed" &&
        parsed.data.checkoutIdempotencyKey &&
        cmd.checkoutIdempotencyKey === parsed.data.checkoutIdempotencyKey
      ) {
        const expectedMode =
          parsed.data.settlementMode === "commission_deduction"
            ? "commission_deduction"
            : cmd.commandKind === "professional_consumption"
              ? "direct_payment"
              : "none";
        if (cmd.consumptionSettlementMode !== expectedMode) {
          throw new DomainError(
            "CONFLICT",
            "Esta chave de fechamento já foi utilizada com outra modalidade de quitação.",
          );
        }
        await verifyPackageCheckoutRetryTx(tx,{organizationId:scope.organizationId,locationId:scope.locationId,actorUserId:params.actor.userId},cmd,parsed.data.packageSelections,parsed.data.checkoutIdempotencyKey,parsed.data.expectedPayableCents);
        return { deduplicated: true };
      }

      if (cmd.status === "closed") {
        throw new DomainError(
          "CONFLICT",
          "Esta comanda já foi encerrada anteriormente.",
        );
      }
      if (cmd.status === "cancelled") {
        throw new DomainError(
          "CONFLICT",
          "Não é possível fechar uma comanda cancelada.",
        );
      }
      if (cmd.version !== parsed.data.expectedCommandVersion) {
        throw new DomainError(
          "CONFLICT",
          "Esta comanda foi alterada simultaneamente. Recarregue antes de finalizar o fechamento.",
        );
      }

      const activeItems = await tx
        .select({ id: commandItems.id, itemType: commandItems.itemType,
          servicePerformed: commandItems.servicePerformed, appointmentId: commandItems.appointmentId })
        .from(commandItems)
        .where(
          and(
            eq(commandItems.organizationId, scope.organizationId),
            eq(commandItems.locationId, scope.locationId),
            eq(commandItems.commandId, cmd.id),
            eq(commandItems.status, "active"),
          ),
        );

      // Pagar/encerrar é a confirmação explícita da recepção de que os
      // serviços ativos foram realizados. Nunca ressuscite agendamento
      // cancelado/ausente; ajuste/remova o item antes de fechar.
      const serviceItems = activeItems.filter(item => item.itemType === "service");
      const appointmentIds = [...new Set(serviceItems.flatMap(item => item.appointmentId ? [item.appointmentId] : []))];
      if (appointmentIds.length) {
        const linked = await tx.select({id:appointments.id,status:appointments.status})
          .from(appointments).where(and(eq(appointments.organizationId,scope.organizationId),
            eq(appointments.locationId,scope.locationId),inArray(appointments.id,appointmentIds)))
          .orderBy(asc(appointments.id)).for("share");
        if (linked.length !== appointmentIds.length || linked.some(a=>a.status==="cancelled"||a.status==="no_show")) {
          throw new DomainError("CONFLICT","Remova da comanda os serviços de agendamentos cancelados ou ausentes antes de fechar.");
        }
      }

      // A sessão pré-paga exige item realizado no seu guard/trigger. A intenção
      // explícita de fechar autoriza marcar antes do resgate, no mesmo TX:
      // qualquer falha de saldo/pagamento/fiscal desfaz também a realização.
      const now = new Date();
      const autoRealized = serviceItems.filter(item => !item.servicePerformed);
      if (autoRealized.length) {
        const updated = await tx.update(commandItems).set({
          servicePerformed: true, updatedAt: now, updatedByUserId: params.actor.userId,
        }).where(and(eq(commandItems.organizationId,scope.organizationId),eq(commandItems.locationId,scope.locationId),
          eq(commandItems.commandId,cmd.id),eq(commandItems.itemType,"service"),eq(commandItems.status,"active"),
          inArray(commandItems.id,autoRealized.map(item=>item.id)),eq(commandItems.servicePerformed,false)))
          .returning({id:commandItems.id});
        if(updated.length!==autoRealized.length)throw new DomainError("CONFLICT","A realização dos serviços mudou; confira a comanda novamente.");
        for(const item of updated)await recordAuditEvent({
          organizationId:scope.organizationId,locationId:scope.locationId,actorUserId:params.actor.userId,
          action:"command_item.auto_realized_on_checkout",targetType:"command_item",targetId:item.id,
          outcome:"succeeded",metadata:{commandId:cmd.id,before:false,after:true},
          ipAddress:params.ipAddress,userAgent:params.userAgent,
        },tx);
      }

      const commercialCheck = await inspectCommandCommercialConditionsTx({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        command: {
          id: cmd.id,
          commandKind: cmd.commandKind,
          customerProfileId: cmd.customerProfileId,
          consumerProfessionalProfileId: cmd.consumerProfessionalProfileId,
          globalDiscountCents: cmd.globalDiscountCents,
          isLegacyImport: cmd.isLegacyImport,
        },
        evaluatedDateIso: todayIso,
      });
      if (commercialCheck.blockedReason) {
        throw new DomainError("CONFLICT", commercialCheck.blockedReason);
      }
      if (commercialCheck.requiresRevalidation) {
        throw new DomainError(
          "CONFLICT",
          "As condições comerciais ou regras de comissão mudaram após o lançamento dos itens. Revalide os valores da comanda antes de finalizar o fechamento.",
        );
      }

      // =========================================================================
      // MODALIDADE 04J: CONSUMO PROFISSIONAL -> "DESCONTAR DA COMISSÃO"
      // Cria débito único do consumidor sem entrada fictícia no caixa e sem fiscal.
      // =========================================================================
      if (parsed.data.settlementMode === "commission_deduction") {
        if (
          cmd.commandKind !== "professional_consumption" ||
          !cmd.consumerProfessionalProfileId
        ) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "A modalidade 'Descontar da comissão' é exclusiva para comandas de consumo profissional.",
          );
        }
        if (parsed.data.packageSelections.length > 0) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Comandas de consumo profissional não permitem resgate de pacotes.",
          );
        }
        if (activeItems.length === 0 || cmd.netTotalCents <= 0) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "A comanda precisa ter serviços ativos com total líquido maior que zero para ser fechada.",
          );
        }
        if (activeItems.some((item) => item.itemType !== "service")) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Comandas de consumo profissional para desconto em comissão suportam apenas serviços.",
          );
        }

        const existingStaged = await tx
          .select({ id: commandPayments.id })
          .from(commandPayments)
          .where(
            and(
              eq(commandPayments.organizationId, scope.organizationId),
              eq(commandPayments.locationId, scope.locationId),
              eq(commandPayments.commandId, cmd.id),
              eq(commandPayments.status, "staged"),
            ),
          )
          .limit(1);

        if (existingStaged.length > 0) {
          throw new DomainError(
            "CONFLICT",
            "Remova os pagamentos lançados antes de encerrar como 'Descontar da comissão' para evitar cobrança duplicada.",
          );
        }

        const debit = await recordProfessionalConsumptionDebitOnCloseTx({
          tx,
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          commandId: cmd.id,
          commandNumber: cmd.commandNumber,
          consumerProfessionalProfileId: cmd.consumerProfessionalProfileId,
          occurredDate: todayIso,
          amountCents: cmd.netTotalCents,
          actorUserId: params.actor.userId,
        });

        await tx
          .update(commands)
          .set({
            status: "closed",
            financialStatus: "settled",
            consumptionSettlementMode: "commission_deduction",
            closedAt: now,
            closedByUserId: params.actor.userId,
            checkoutIdempotencyKey: parsed.data.checkoutIdempotencyKey,
            version: cmd.version + 1,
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
          eventType: "closed",
          actorUserId: params.actor.userId,
          summary: `Comanda #${cmd.commandNumber} de consumo profissional encerrada para desconto em comissão de ${debit.consumerName} (${formatCurrencyCentsPtBr(cmd.netTotalCents)} · sem entrada no caixa).`,
          beforeSnapshot: {
            status: cmd.status,
            financialStatus: cmd.financialStatus,
          },
          afterSnapshot: {
            status: "closed",
            financialStatus: "settled",
            consumptionSettlementMode: "commission_deduction",
            consumptionDebitId: debit.debitId,
            netTotalCents: cmd.netTotalCents,
            servicesAutoRealized: autoRealized.length,
          },
        });

        const closedHookPayload = {
          tx,
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          locationTimezone: scope.locationTimezone,
          commandId: cmd.id,
          actorUserId: params.actor.userId,
          closedAt: now,
          closedDateIso: todayIso,
          allPaymentsImmediate: true,
          settledRatioNumerator: cmd.netTotalCents,
          settledRatioDenominator: cmd.netTotalCents,
        };
        await handleCommandClosedInventoryTx(closedHookPayload);
        await handleCommandClosedCommissionsTx(closedHookPayload);
        // Fiscal estritamente omitido para consumo profissional (sem emissão nem simulação).

        const hooks = getFinanceLifecycleHooks();
        if (hooks.onCommandClosed) {
          await hooks.onCommandClosed(closedHookPayload);
        }

        return {
          deduplicated: false,
          enqueuedFiscalDocumentIds: [] as string[],
        };
      }

      const packageResult=await applyPackageCheckoutTx(tx,{organizationId:scope.organizationId,locationId:scope.locationId,actorUserId:params.actor.userId},cmd,parsed.data.packageSelections,parsed.data.checkoutIdempotencyKey??undefined,parsed.data.expectedPayableCents,todayIso,now);
      cmd=packageResult.command;
      if (activeItems.length === 0 || (cmd.netTotalCents <= 0 && packageResult.coveredCount===0)) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "A comanda precisa ter itens ativos com total líquido maior que zero para ser fechada.",
        );
      }

      const stagedPayments = await tx
        .select({
          payment: commandPayments,
          requiresOpenCashSession: paymentMethods.requiresOpenCashSession,
          destinationAccountId: paymentMethods.destinationAccountId,
        })
        .from(commandPayments)
        .innerJoin(
          paymentMethods,
          and(
            eq(paymentMethods.id, commandPayments.paymentMethodId),
            eq(paymentMethods.organizationId, commandPayments.organizationId),
            eq(paymentMethods.locationId, commandPayments.locationId),
          ),
        )
        .where(
          and(
            eq(commandPayments.organizationId, scope.organizationId),
            eq(commandPayments.locationId, scope.locationId),
            eq(commandPayments.commandId, cmd.id),
            eq(commandPayments.status, "staged"),
          ),
        )
        .orderBy(asc(commandPayments.createdAt));

      if (stagedPayments.length === 0 && cmd.netTotalCents > 0) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Lance os meios de pagamento até destinar 100% do valor líquido antes de fechar a comanda.",
        );
      }

      const totalApplied = stagedPayments.reduce(
        (acc, p) => acc + p.payment.appliedAmountCents,
        0,
      );
      if (totalApplied !== cmd.netTotalCents) {
        throw new DomainError(
          "VALIDATION_ERROR",
          `O valor lançado nos pagamentos (${formatCurrencyCentsPtBr(totalApplied)}) precisa igualar exatamente o total líquido da comanda (${formatCurrencyCentsPtBr(cmd.netTotalCents)}).`,
        );
      }

      const needsCashSession = stagedPayments.some(
        (row) =>
          row.payment.methodTypeSnapshot === "cash" ||
          row.requiresOpenCashSession,
      );

      let openSession: typeof cashSessions.$inferSelect | null = null;
      if (needsCashSession) {
        const [sess] = await tx
          .select()
          .from(cashSessions)
          .where(
            and(
              eq(cashSessions.organizationId, scope.organizationId),
              eq(cashSessions.locationId, scope.locationId),
              eq(cashSessions.terminalCode, parsed.data.terminalCode),
              eq(cashSessions.status, "open"),
            ),
          )
          .for("update")
          .limit(1);

        if (!sess) {
          throw new DomainError(
            "CONFLICT",
            "É necessário abrir o turno de caixa desta unidade antes de finalizar uma comanda com pagamento em dinheiro.",
          );
        }

        const totalChangeNeeded = stagedPayments.reduce(
          (acc, row) => acc + row.payment.changeCents,
          0,
        );
        if (totalChangeNeeded > 0) {
          const currentMetrics = await computeCashSessionMetricsTx({
            tx,
            organizationId: scope.organizationId,
            locationId: scope.locationId,
            sessionId: sess.id,
            openingFloatCents: sess.openingFloatCents,
            openedAt: sess.openedAt,
            endAt: new Date(),
          });
          if (currentMetrics.expectedCashCents < totalChangeNeeded) {
            throw new DomainError(
              "VALIDATION_ERROR",
              `Saldo em dinheiro no caixa (${formatCurrencyCentsPtBr(currentMetrics.expectedCashCents)}) insuficiente para devolver troco de ${formatCurrencyCentsPtBr(totalChangeNeeded)}. Faça um suprimento ou ajuste o pagamento.`,
            );
          }
        }

        openSession = sess;
      }

      const allInstallments = await tx
        .select()
        .from(commandPaymentInstallments)
        .where(
          and(
            eq(commandPaymentInstallments.organizationId, scope.organizationId),
            inArray(
              commandPaymentInstallments.commandPaymentId,
              stagedPayments.map((r) => r.payment.id),
            ),
          ),
        )
        .orderBy(asc(commandPaymentInstallments.installmentNumber));

      const instByPaymentId = new Map<
        string,
        Array<typeof commandPaymentInstallments.$inferSelect>
      >();
      for (const inst of allInstallments) {
        const arr = instByPaymentId.get(inst.commandPaymentId) ?? [];
        arr.push(inst);
        instByPaymentId.set(inst.commandPaymentId, arr);
      }

      let immediateAppliedTotal = 0;
      let receivableCount = 0;

      for (const row of stagedPayments) {
        const pay = row.payment;
        const destAccountId = await resolveDestinationAccountForPaymentTx({
          tx,
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          methodType: pay.methodTypeSnapshot,
          configuredAccountId: row.destinationAccountId,
          openCashAccountId: openSession?.financialAccountId ?? null,
        });

        await tx
          .update(commandPayments)
          .set({ status: "confirmed", updatedAt: now })
          .where(
            and(
              eq(commandPayments.organizationId, scope.organizationId),
              eq(commandPayments.id, pay.id),
            ),
          );

        const isCash = pay.methodTypeSnapshot === "cash";
        const isImmediateNonCash =
          !isCash &&
          !pay.isCreditReceivable &&
          pay.methodTypeSnapshot !== "credit_card" &&
          pay.settlementDaysSnapshot === 0 &&
          pay.installmentsCount === 1;

        const payInsts = instByPaymentId.get(pay.id) ?? [];

        if (isCash) {
          immediateAppliedTotal += pay.appliedAmountCents;
          await tx.insert(ledgerEntries).values({
            organizationId: scope.organizationId,
            locationId: scope.locationId,
            financialAccountId: openSession!.financialAccountId,
            cashSessionId: openSession!.id,
            commandId: cmd.id,
            commandPaymentId: pay.id,
            entryType: "command_receipt",
            direction: "in",
            amountCents: pay.appliedAmountCents,
            signedAmountCents: pay.appliedAmountCents,
            affectsRevenue: cmd.commandKind === "customer",
            description: `Comanda #${cmd.commandNumber} · ${pay.methodNameSnapshot}`,
            occurredAt: now,
            recordedByUserId: params.actor.userId,
          });
          if (payInsts.length > 0) {
            await tx
              .update(commandPaymentInstallments)
              .set({ status: "settled", updatedAt: now })
              .where(
                and(
                  eq(commandPaymentInstallments.organizationId, scope.organizationId),
                  eq(commandPaymentInstallments.commandPaymentId, pay.id),
                ),
              );
          }
        } else if (isImmediateNonCash) {
          immediateAppliedTotal += pay.appliedAmountCents;
          // Entra direto na conta bancária/destino configurada, SEM inflar caixa físico!
          await tx.insert(ledgerEntries).values({
            organizationId: scope.organizationId,
            locationId: scope.locationId,
            financialAccountId: destAccountId,
            cashSessionId: null,
            commandId: cmd.id,
            commandPaymentId: pay.id,
            entryType: "command_receipt",
            direction: "in",
            amountCents: pay.netAmountCents,
            signedAmountCents: pay.netAmountCents,
            affectsRevenue: cmd.commandKind === "customer",
            description: `Comanda #${cmd.commandNumber} · ${pay.methodNameSnapshot}`,
            occurredAt: now,
            recordedByUserId: params.actor.userId,
          });
          if (payInsts.length > 0) {
            await tx
              .update(commandPaymentInstallments)
              .set({ status: "settled", updatedAt: now })
              .where(
                and(
                  eq(commandPaymentInstallments.organizationId, scope.organizationId),
                  eq(commandPaymentInstallments.commandPaymentId, pay.id),
                ),
              );
          }
        } else {
          // Gera contas a receber (uma por parcela de cartão ou venda a prazo)
          const sourceType = pay.isCreditReceivable
            ? "credit_sale"
            : "card_installment";
          for (const inst of payInsts) {
            receivableCount += 1;
            const brandSuffix = pay.cardBrand ? ` ${pay.cardBrand}` : "";
            const instSuffix =
              inst.totalInstallments > 1
                ? ` (${inst.installmentNumber}/${inst.totalInstallments})`
                : "";
            await tx.insert(receivables).values({
              organizationId: scope.organizationId,
              locationId: scope.locationId,
              commandId: cmd.id,
              commandPaymentId: pay.id,
              commandPaymentInstallmentId: inst.id,
              customerProfileId: cmd.customerProfileId,
              destinationAccountId: destAccountId,
              sourceType,
              description: `Comanda #${cmd.commandNumber} · ${pay.methodNameSnapshot}${brandSuffix}${instSuffix}`,
              grossCents: inst.grossCents,
              feeCents: inst.feeCents,
              netCents: inst.netCents,
              settledCents: 0,
              dueDate: inst.expectedSettlementDate,
              status: "open",
              version: 1,
            });
          }
          if (payInsts.length > 0) {
            await tx
              .update(commandPaymentInstallments)
              .set({ status: "receivable", updatedAt: now })
              .where(
                and(
                  eq(commandPaymentInstallments.organizationId, scope.organizationId),
                  eq(commandPaymentInstallments.commandPaymentId, pay.id),
                ),
              );
          }
        }
      }

      const financialStatus =
        receivableCount === 0
          ? "settled"
          : immediateAppliedTotal > 0
            ? "partially_settled"
            : "pending";

      await tx
        .update(commands)
        .set({
          status: "closed",
          financialStatus,
          consumptionSettlementMode:
            cmd.commandKind === "professional_consumption"
              ? "direct_payment"
              : "none",
          closedAt: now,
          closedByUserId: params.actor.userId,
          checkoutIdempotencyKey: parsed.data.checkoutIdempotencyKey,
          version: cmd.version + 1,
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
        eventType: "closed",
        actorUserId: params.actor.userId,
        summary: `Comanda #${cmd.commandNumber} encerrada com sucesso (${formatCurrencyCentsPtBr(cmd.netTotalCents)} · ${stagedPayments.length} meio(s)).`,
        beforeSnapshot: { status: cmd.status, financialStatus: cmd.financialStatus },
        afterSnapshot: {
          status: "closed",
          financialStatus,
          netTotalCents: cmd.netTotalCents,
          receivablesGenerated: receivableCount,
          servicesAutoRealized: autoRealized.length,
        },
      });

      // Apuração atômica de comissões/gorjetas (04D/04E) e baixa atômica de estoque (04F) no mesmo commit
      const closedHookPayload = {
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        locationTimezone: scope.locationTimezone,
        commandId: cmd.id,
        actorUserId: params.actor.userId,
        closedAt: now,
        closedDateIso: todayIso,
        allPaymentsImmediate: receivableCount === 0,
        settledRatioNumerator: immediateAppliedTotal,
        settledRatioDenominator: cmd.netTotalCents,
      };
      await handleCommandClosedInventoryTx(closedHookPayload);
      await handleCommandClosedCommissionsTx(closedHookPayload);
      const fiscalResult =
        await enqueueFiscalDocumentsOnCommandCloseTx(closedHookPayload);

      const hooks = getFinanceLifecycleHooks();
      if (hooks.onCommandClosed) {
        await hooks.onCommandClosed(closedHookPayload);
      }

      return {
        deduplicated: false,
        enqueuedFiscalDocumentIds: fiscalResult.enqueuedDocumentIds,
      };
    });

    if (!result.deduplicated) {
      if (
        result.enqueuedFiscalDocumentIds &&
        result.enqueuedFiscalDocumentIds.length > 0
      ) {
        dispatchFiscalJobsBestEffort({
          organizationId: scope.organizationId,
          commandId: params.commandId,
        });
      }
      await recordAuditEvent({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "command.closed",
        targetType: "command",
        targetId: params.commandId,
        outcome: "succeeded",
        metadata: { terminalCode: parsed.data.terminalCode },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      });
    }

    const command = await getCommandDetail({
      actor: params.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      commandId: params.commandId,
    });
    return { command, deduplicated: result.deduplicated };
  } catch (error) {
    const pgErr = getPgErrorCode(error);
    if (
      pgErr.code === "23505" &&
      pgErr.constraint === "commands_org_loc_checkout_idem_uidx" && parsed.data.packageSelections.length===0
    ) {
      const command = await getCommandDetail({
        actor: params.actor,
        organizationSlug: params.organizationSlug,
        locationSlug: params.locationSlug,
        commandId: params.commandId,
      });
      return { command, deduplicated: true };
    }
    throw error;
  }
}

export async function refundClosedCommand(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<CommandDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:refund",
  });

  if (!uuidParamSchema.safeParse(params.commandId).success) {
    throw new DomainError("NOT_FOUND", "Comanda não encontrada.");
  }

  const parsed = refundClosedCommandSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do estorno inválidos.",
    );
  }

  const db = getDb();
  await db.transaction(async (tx) => {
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
    if (cmd.isLegacyImport) {
      throw new DomainError(
        "CONFLICT",
        "Comandas importadas do histórico legado não devem ser estornadas pelo caixa operacional.",
      );
    }
    if (cmd.status !== "closed") {
      throw new DomainError(
        "CONFLICT",
        "Somente comandas já encerradas podem ser estornadas por esta operação.",
      );
    }
    if (cmd.financialStatus === "refunded") {
      throw new DomainError(
        "CONFLICT",
        "Esta comanda já foi estornada anteriormente.",
      );
    }
    if (cmd.version !== parsed.data.expectedCommandVersion) {
      throw new DomainError(
        "CONFLICT",
        "Esta comanda foi atualizada por outra pessoa. Recarregue antes de estornar.",
      );
    }

    const packagePrior=await validatePackageRefundTx(tx,{organizationId:scope.organizationId,locationId:scope.locationId,actorUserId:params.actor.userId},cmd,parsed.data.packageReversals);
    const now = new Date();
    // Busca lançamentos de entrada (command_receipt e receivable_settlement ligados aos recebíveis desta comanda)
    const cmdReceivables = await tx
      .select()
      .from(receivables)
      .where(
        and(
          eq(receivables.organizationId, scope.organizationId),
          eq(receivables.locationId, scope.locationId),
          eq(receivables.commandId, cmd.id),
        ),
      )
      .for("update");

    const receiptEntries = await tx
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
          eq(ledgerEntries.locationId, scope.locationId),
          eq(ledgerEntries.commandId, cmd.id),
          eq(ledgerEntries.entryType, "command_receipt"),
        ),
      );

    const settlementEntries =
      cmdReceivables.length > 0
        ? await tx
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
                eq(ledgerEntries.locationId, scope.locationId),
                inArray(
                  ledgerEntries.receivableId,
                  cmdReceivables.map((r) => r.id),
                ),
                eq(ledgerEntries.entryType, "receivable_settlement"),
              ),
            )
        : [];

    const allToCompensate = [...receiptEntries, ...settlementEntries];
    const needsOpenCashSession = allToCompensate.some(
      (row) => row.accountType === "cash_register",
    );

    let currentOpenSessionId: string | null = null;
    if (needsOpenCashSession) {
      const [openSess] = await tx
        .select({ id: cashSessions.id })
        .from(cashSessions)
        .where(
          and(
            eq(cashSessions.organizationId, scope.organizationId),
            eq(cashSessions.locationId, scope.locationId),
            eq(cashSessions.terminalCode, parsed.data.terminalCode),
            eq(cashSessions.status, "open"),
          ),
        )
        .for("update")
        .limit(1);

      if (!openSess) {
        throw new DomainError(
          "CONFLICT",
          "Abra um turno de caixa atual para registrar o lançamento compensatório em dinheiro do estorno (turnos encerrados mantêm seus totais históricos).",
        );
      }
      currentOpenSessionId = openSess.id;
    }

    // Insere lançamentos compensatórios imutáveis (NUNCA deleta originais!)
    for (const row of allToCompensate) {
      const orig = row.entry;
      await tx.insert(ledgerEntries).values({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        financialAccountId: orig.financialAccountId,
        cashSessionId:
          row.accountType === "cash_register" ? currentOpenSessionId : null,
        commandId: cmd.id,
        commandPaymentId: orig.commandPaymentId,
        receivableId: orig.receivableId,
        referenceEntryId: orig.id,
        entryType: "refund",
        direction: "out",
        amountCents: orig.amountCents,
        signedAmountCents: -orig.amountCents,
        affectsRevenue: false,
        description: `Estorno Comanda #${cmd.commandNumber} (ref. lançamento original)`,
        reason: parsed.data.reason,
        occurredAt: now,
        recordedByUserId: params.actor.userId,
      });
    }

    // Marca recebíveis da comanda como estornados
    if (cmdReceivables.length > 0) {
      await tx
        .update(receivables)
        .set({
          status: "reversed",
          version: sql`${receivables.version} + 1`,
          updatedAt: now,
        })
        .where(
          and(
            eq(receivables.organizationId, scope.organizationId),
            inArray(
              receivables.id,
              cmdReceivables.map((r) => r.id),
            ),
          ),
        );
    }

    // Marca pagamentos e parcelas como estornados (preservando originais)
    const payIds = (
      await tx
        .update(commandPayments)
        .set({
          status: "reversed",
          reversalReason: parsed.data.reason,
          reversedAt: now,
          reversedByUserId: params.actor.userId,
          updatedAt: now,
        })
        .where(
          and(
            eq(commandPayments.organizationId, scope.organizationId),
            eq(commandPayments.commandId, cmd.id),
            eq(commandPayments.status, "confirmed"),
          ),
        )
        .returning({ id: commandPayments.id })
    ).map((p) => p.id);

    if (payIds.length > 0) {
      await tx
        .update(commandPaymentInstallments)
        .set({ status: "reversed", updatedAt: now })
        .where(
          and(
            eq(commandPaymentInstallments.organizationId, scope.organizationId),
            inArray(commandPaymentInstallments.commandPaymentId, payIds),
          ),
        );
    }

    await tx
      .update(commands)
      .set({
        financialStatus: "refunded",
        refundedAt: now,
        refundedByUserId: params.actor.userId,
        refundReason: parsed.data.reason,
        version: cmd.version + 1,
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
      eventType: "refunded",
      actorUserId: params.actor.userId,
      reason: parsed.data.reason,
      summary: `Comanda #${cmd.commandNumber} estornada com lançamentos compensatórios (sem devolução automática externa).`,
      beforeSnapshot: { financialStatus: cmd.financialStatus },
      afterSnapshot: {
        financialStatus: "refunded",
        compensatoryEntriesCount: allToCompensate.length,
      },
    });

    const refundHookPayload = {
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      commandId: cmd.id,
      actorUserId: params.actor.userId,
      reason: parsed.data.reason,
    };
    if (cmd.consumptionSettlementMode === "commission_deduction") {
      await reverseProfessionalConsumptionDebitOnRefundTx({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        commandId: cmd.id,
        occurredDate: getTodayIsoInTimeZone(scope.locationTimezone),
        reason: parsed.data.reason,
        actorUserId: params.actor.userId,
      });
    }
    await reversePackageRefundTx(tx,{organizationId:scope.organizationId,locationId:scope.locationId,actorUserId:params.actor.userId},cmd.id,packagePrior,parsed.data.reason);
    await handleCommandRefundedCommissionsTx(refundHookPayload);

    const hooks = getFinanceLifecycleHooks();
    if (hooks.onCommandRefunded) {
      await hooks.onCommandRefunded(refundHookPayload);
    }
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "command.refunded",
    targetType: "command",
    targetId: params.commandId,
    outcome: "succeeded",
    metadata: {},
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return getCommandDetail({
    actor: params.actor,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    commandId: params.commandId,
  });
}

// ============================================================================
// TRANSFERÊNCIAS ESPELHADAS, CONTAS A RECEBER E CONTAS A PAGAR
// ============================================================================

export async function recordAccountTransfer(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ transferGroupId: string }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "finance:transfer",
  });

  const parsed = recordAccountTransferSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados da transferência inválidos.",
    );
  }

  const db = getDb();
  const transferGroupId = crypto.randomUUID();

  await db.transaction(async (tx) => {
    const accounts = await tx
      .select()
      .from(financialAccounts)
      .where(
        and(
          eq(financialAccounts.organizationId, scope.organizationId),
          eq(financialAccounts.locationId, scope.locationId),
          inArray(financialAccounts.id, [
            parsed.data.fromAccountId,
            parsed.data.toAccountId,
          ]),
          eq(financialAccounts.status, "active"),
        ),
      );

    const fromAcc = accounts.find((a) => a.id === parsed.data.fromAccountId);
    const toAcc = accounts.find((a) => a.id === parsed.data.toAccountId);
    if (!fromAcc || !toAcc) {
      throw new DomainError(
        "NOT_FOUND",
        "Ambas as contas da transferência precisam estar ativas nesta unidade.",
      );
    }

    let fromSessionId: string | null = null;
    if (fromAcc.accountType === "cash_register") {
      const [openSess] = await tx
        .select()
        .from(cashSessions)
        .where(
          and(
            eq(cashSessions.organizationId, scope.organizationId),
            eq(cashSessions.locationId, scope.locationId),
            eq(cashSessions.financialAccountId, fromAcc.id),
            eq(cashSessions.status, "open"),
          ),
        )
        .for("update")
        .limit(1);
      if (openSess) {
        const metrics = await computeCashSessionMetricsTx({
          tx,
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          sessionId: openSess.id,
          openingFloatCents: openSess.openingFloatCents,
          openedAt: openSess.openedAt,
          endAt: new Date(),
        });
        if (parsed.data.amountCents > metrics.expectedCashCents) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Saldo em dinheiro no turno aberto insuficiente para transferir este valor.",
          );
        }
        fromSessionId = openSess.id;
      }
    }

    const now = new Date();
    // Lançamentos espelhados com affectsRevenue = false (NUNCA receita/despesa!)
    await tx.insert(ledgerEntries).values([
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        financialAccountId: fromAcc.id,
        cashSessionId: fromSessionId,
        transferGroupId,
        entryType: "transfer_out",
        direction: "out",
        amountCents: parsed.data.amountCents,
        signedAmountCents: -parsed.data.amountCents,
        affectsRevenue: false,
        description: `Transferência para ${toAcc.name}`,
        reason: parsed.data.reason,
        occurredAt: now,
        recordedByUserId: params.actor.userId,
        idempotencyKey: parsed.data.idempotencyKey
          ? `${parsed.data.idempotencyKey}:out`
          : null,
      },
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        financialAccountId: toAcc.id,
        cashSessionId: null,
        transferGroupId,
        entryType: "transfer_in",
        direction: "in",
        amountCents: parsed.data.amountCents,
        signedAmountCents: parsed.data.amountCents,
        affectsRevenue: false,
        description: `Transferência de ${fromAcc.name}`,
        reason: parsed.data.reason,
        occurredAt: now,
        recordedByUserId: params.actor.userId,
        idempotencyKey: parsed.data.idempotencyKey
          ? `${parsed.data.idempotencyKey}:in`
          : null,
      },
    ]);
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "financial_transfer.recorded",
    targetType: "transfer_group",
    targetId: transferGroupId,
    outcome: "succeeded",
    metadata: { amountCents: parsed.data.amountCents },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return { transferGroupId };
}

export async function settleReceivable(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  receivableId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<ReceivableDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "finance:manage",
  });

  if (!uuidParamSchema.safeParse(params.receivableId).success) {
    throw new DomainError("NOT_FOUND", "Conta a receber não encontrada.");
  }

  const parsed = settleReceivableSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados da liquidação inválidos.",
    );
  }

  const db = getDb();
  const updatedRec = await db.transaction(async (tx) => {
    const [rec] = await tx
      .select()
      .from(receivables)
      .where(
        and(
          eq(receivables.organizationId, scope.organizationId),
          eq(receivables.locationId, scope.locationId),
          eq(receivables.id, params.receivableId),
        ),
      )
      .for("update")
      .limit(1);

    if (!rec) {
      throw new DomainError(
        "NOT_FOUND",
        "Conta a receber não encontrada nesta unidade.",
      );
    }
    if (rec.status !== "open" && rec.status !== "partially_settled") {
      throw new DomainError(
        "CONFLICT",
        "Esta conta a receber já foi liquidada ou estornada.",
      );
    }
    if (rec.version !== parsed.data.expectedVersion) {
      throw new DomainError(
        "CONFLICT",
        "Esta conta a receber foi alterada simultaneamente. Recarregue antes de baixar.",
      );
    }

    const remaining = rec.netCents - rec.settledCents;
    if (parsed.data.settledAmountCents > remaining) {
      throw new DomainError(
        "VALIDATION_ERROR",
        `O valor da liquidação (${formatCurrencyCentsPtBr(parsed.data.settledAmountCents)}) excede o saldo em aberto (${formatCurrencyCentsPtBr(remaining)}).`,
      );
    }

    const [acc] = await tx
      .select()
      .from(financialAccounts)
      .where(
        and(
          eq(financialAccounts.organizationId, scope.organizationId),
          eq(financialAccounts.locationId, scope.locationId),
          eq(financialAccounts.id, parsed.data.financialAccountId),
          eq(financialAccounts.status, "active"),
        ),
      )
      .limit(1);

    if (!acc) {
      throw new DomainError(
        "NOT_FOUND",
        "Conta financeira de destino não encontrada ou inativa nesta unidade.",
      );
    }

    let cashSessionId: string | null = null;
    if (acc.accountType === "cash_register") {
      const [openSess] = await tx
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
        .limit(1);
      if (!openSess) {
        throw new DomainError(
          "CONFLICT",
          "Abra um turno de caixa para liquidar um recebível diretamente no caixa físico.",
        );
      }
      cashSessionId = openSess.id;
    }

    const now = new Date();
    // affectsRevenue = false -> NÃO duplica a receita já reconhecida no fechamento da comanda!
    const [entry] = await tx
      .insert(ledgerEntries)
      .values({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        financialAccountId: acc.id,
        cashSessionId,
        commandId: rec.commandId,
        commandPaymentId: rec.commandPaymentId,
        receivableId: rec.id,
        entryType: "receivable_settlement",
        direction: "in",
        amountCents: parsed.data.settledAmountCents,
        signedAmountCents: parsed.data.settledAmountCents,
        affectsRevenue: false,
        description: `Liquidação recebível: ${rec.description}`,
        reason: parsed.data.notes,
        occurredAt: now,
        recordedByUserId: params.actor.userId,
      })
      .returning();

    await tx.insert(financialSettlements).values({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      targetType: "receivable",
      receivableId: rec.id,
      payableId: null,
      financialAccountId: acc.id,
      ledgerEntryId: entry!.id,
      settledAmountCents: parsed.data.settledAmountCents,
      settlementDate: parsed.data.settlementDate,
      notes: parsed.data.notes,
      recordedByUserId: params.actor.userId,
    });

    const newSettled = rec.settledCents + parsed.data.settledAmountCents;
    const nextStatus: ReceivableStatus =
      newSettled === rec.netCents ? "settled" : "partially_settled";

    const [saved] = await tx
      .update(receivables)
      .set({
        settledCents: newSettled,
        status: nextStatus,
        version: rec.version + 1,
        updatedAt: now,
      })
      .where(
        and(
          eq(receivables.organizationId, scope.organizationId),
          eq(receivables.id, rec.id),
        ),
      )
      .returning();

    if (nextStatus === "settled" && rec.commandPaymentInstallmentId) {
      await tx
        .update(commandPaymentInstallments)
        .set({ status: "settled", updatedAt: now })
        .where(
          and(
            eq(commandPaymentInstallments.organizationId, scope.organizationId),
            eq(commandPaymentInstallments.id, rec.commandPaymentInstallmentId),
          ),
        );
    }

    if (rec.commandId) {
      const openSiblings = await tx
        .select({ id: receivables.id })
        .from(receivables)
        .where(
          and(
            eq(receivables.organizationId, scope.organizationId),
            eq(receivables.commandId, rec.commandId),
            inArray(receivables.status, ["open", "partially_settled"]),
          ),
        );
      const allSettled = openSiblings.length === 0;
      await tx
        .update(commands)
        .set({
          financialStatus: allSettled ? "settled" : "partially_settled",
          updatedAt: now,
        })
        .where(
          and(
            eq(commands.organizationId, scope.organizationId),
            eq(commands.id, rec.commandId),
            ne(commands.financialStatus, "refunded"),
          ),
        );

      const settledHookPayload = {
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        commandId: rec.commandId,
        actorUserId: params.actor.userId,
        allCommandReceivablesSettled: allSettled,
      };
      await handleReceivableSettledCommissionsTx(settledHookPayload);

      const hooks = getFinanceLifecycleHooks();
      if (hooks.onReceivableSettled) {
        await hooks.onReceivableSettled(settledHookPayload);
      }
    }

    return { saved: saved!, accountName: acc.name };
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "receivable.settled",
    targetType: "receivable",
    targetId: updatedRec.saved.id,
    outcome: "succeeded",
    metadata: {
      settledAmountCents: parsed.data.settledAmountCents,
      status: updatedRec.saved.status,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    id: updatedRec.saved.id,
    commandId: updatedRec.saved.commandId,
    commandNumber: null,
    customerName: null,
    destinationAccountId: updatedRec.saved.destinationAccountId,
    destinationAccountName: updatedRec.accountName,
    sourceType: updatedRec.saved.sourceType,
    description: updatedRec.saved.description,
    grossCents: updatedRec.saved.grossCents,
    feeCents: updatedRec.saved.feeCents,
    netCents: updatedRec.saved.netCents,
    settledCents: updatedRec.saved.settledCents,
    openCents: updatedRec.saved.netCents - updatedRec.saved.settledCents,
    dueDate: updatedRec.saved.dueDate,
    status: updatedRec.saved.status,
    version: updatedRec.saved.version,
  };
}

export async function createPayable(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<PayableDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "finance:manage",
  });

  const parsed = createPayableSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados da conta a pagar inválidos.",
    );
  }

  const db = getDb();
  const [inserted] = await db
    .insert(payables)
    .values({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      expenseCategoryId: parsed.data.expenseCategoryId,
      payeeName: parsed.data.payeeName,
      description: parsed.data.description,
      dueDate: parsed.data.dueDate,
      amountCents: parsed.data.amountCents,
      settledCents: 0,
      status: "open",
      notes: parsed.data.notes,
      version: 1,
      createdByUserId: params.actor.userId,
    })
    .returning();

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "payable.created",
    targetType: "payable",
    targetId: inserted!.id,
    outcome: "succeeded",
    metadata: { amountCents: inserted!.amountCents },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    id: inserted!.id,
    payeeName: inserted!.payeeName,
    description: inserted!.description,
    categoryName: null,
    dueDate: inserted!.dueDate,
    amountCents: inserted!.amountCents,
    settledCents: 0,
    openCents: inserted!.amountCents,
    status: inserted!.status,
    notes: inserted!.notes,
    version: inserted!.version,
  };
}

export async function settlePayable(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  payableId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<PayableDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "finance:manage",
  });

  if (!uuidParamSchema.safeParse(params.payableId).success) {
    throw new DomainError("NOT_FOUND", "Conta a pagar não encontrada.");
  }

  const parsed = settlePayableSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados da baixa inválidos.",
    );
  }

  const db = getDb();
  const saved = await db.transaction(async (tx) => {
    const [pay] = await tx
      .select()
      .from(payables)
      .where(
        and(
          eq(payables.organizationId, scope.organizationId),
          eq(payables.locationId, scope.locationId),
          eq(payables.id, params.payableId),
        ),
      )
      .for("update")
      .limit(1);

    if (!pay) {
      throw new DomainError("NOT_FOUND", "Conta a pagar não encontrada nesta unidade.");
    }
    if (pay.status !== "open" && pay.status !== "partially_settled") {
      throw new DomainError(
        "CONFLICT",
        "Esta conta a pagar já foi liquidada ou cancelada.",
      );
    }
    if (pay.version !== parsed.data.expectedVersion) {
      throw new DomainError(
        "CONFLICT",
        "Esta conta a pagar foi atualizada simultaneamente.",
      );
    }

    const remaining = pay.amountCents - pay.settledCents;
    if (parsed.data.settledAmountCents > remaining) {
      throw new DomainError(
        "VALIDATION_ERROR",
        `O valor pago (${formatCurrencyCentsPtBr(parsed.data.settledAmountCents)}) supera o saldo restante (${formatCurrencyCentsPtBr(remaining)}).`,
      );
    }

    const [acc] = await tx
      .select()
      .from(financialAccounts)
      .where(
        and(
          eq(financialAccounts.organizationId, scope.organizationId),
          eq(financialAccounts.locationId, scope.locationId),
          eq(financialAccounts.id, parsed.data.financialAccountId),
          eq(financialAccounts.status, "active"),
        ),
      )
      .limit(1);

    if (!acc) {
      throw new DomainError("NOT_FOUND", "Conta financeira de origem inválida.");
    }

    let cashSessionId: string | null = null;
    if (acc.accountType === "cash_register") {
      const [openSess] = await tx
        .select()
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
      if (!openSess) {
        throw new DomainError(
          "CONFLICT",
          "Abra um turno de caixa para pagar uma despesa diretamente com dinheiro do caixa físico.",
        );
      }
      const metrics = await computeCashSessionMetricsTx({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        sessionId: openSess.id,
        openingFloatCents: openSess.openingFloatCents,
        openedAt: openSess.openedAt,
        endAt: new Date(),
      });
      if (parsed.data.settledAmountCents > metrics.expectedCashCents) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Saldo disponível no caixa físico insuficiente para pagar esta despesa.",
        );
      }
      cashSessionId = openSess.id;
    }

    const now = new Date();
    const [entry] = await tx
      .insert(ledgerEntries)
      .values({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        financialAccountId: acc.id,
        cashSessionId,
        payableId: pay.id,
        expenseCategoryId: pay.expenseCategoryId,
        entryType: "payable_settlement",
        direction: "out",
        amountCents: parsed.data.settledAmountCents,
        signedAmountCents: -parsed.data.settledAmountCents,
        affectsRevenue: false,
        description: `Pagamento despesa: ${pay.payeeName} — ${pay.description}`,
        reason: parsed.data.notes,
        occurredAt: now,
        recordedByUserId: params.actor.userId,
      })
      .returning();

    await tx.insert(financialSettlements).values({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      targetType: "payable",
      receivableId: null,
      payableId: pay.id,
      financialAccountId: acc.id,
      ledgerEntryId: entry!.id,
      settledAmountCents: parsed.data.settledAmountCents,
      settlementDate: parsed.data.settlementDate,
      notes: parsed.data.notes,
      recordedByUserId: params.actor.userId,
    });

    const newSettled = pay.settledCents + parsed.data.settledAmountCents;
    const nextStatus: PayableStatus =
      newSettled === pay.amountCents ? "settled" : "partially_settled";

    const [updated] = await tx
      .update(payables)
      .set({
        settledCents: newSettled,
        status: nextStatus,
        version: pay.version + 1,
        updatedAt: now,
      })
      .where(
        and(
          eq(payables.organizationId, scope.organizationId),
          eq(payables.id, pay.id),
        ),
      )
      .returning();

    return updated!;
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "payable.settled",
    targetType: "payable",
    targetId: saved.id,
    outcome: "succeeded",
    metadata: {
      settledAmountCents: parsed.data.settledAmountCents,
      status: saved.status,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    id: saved.id,
    payeeName: saved.payeeName,
    description: saved.description,
    categoryName: null,
    dueDate: saved.dueDate,
    amountCents: saved.amountCents,
    settledCents: saved.settledCents,
    openCents: saved.amountCents - saved.settledCents,
    status: saved.status,
    notes: saved.notes,
    version: saved.version,
  };
}

// ============================================================================
// PAINEL CONSOLIDADO DE CAIXA E CONTAS (COM ISOLAMENTO POR PERFIL)
// ============================================================================

export async function getFinanceDashboard(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
}): Promise<FinanceDashboardDTO> {
  const scope = await checkLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "operations:view",
  });

  const canOperateCash = Boolean(scope?.permissions.includes("cash:operate"));
  const canManageCash = Boolean(scope?.permissions.includes("cash:manage"));
  const canViewFinance = Boolean(scope?.permissions.includes("finance:view"));
  const canManageFinance = Boolean(scope?.permissions.includes("finance:manage"));
  const canTransfer = Boolean(scope?.permissions.includes("finance:transfer"));

  if (!scope || (!canOperateCash && !canManageCash && !canViewFinance)) {
    throw new DomainError(
      "FORBIDDEN",
      "Seu perfil não possui permissão para acessar o caixa ou o financeiro desta unidade.",
    );
  }

  const db = getDb();

  // Sessões de caixa da unidade (recepção vê o caixa físico atual e histórico operacional do seu terminal)
  const sessionRows = await db
    .select({
      session: cashSessions,
      accountName: financialAccounts.name,
    })
    .from(cashSessions)
    .innerJoin(
      financialAccounts,
      and(
        eq(financialAccounts.id, cashSessions.financialAccountId),
        eq(financialAccounts.organizationId, cashSessions.organizationId),
      ),
    )
    .where(
      and(
        eq(cashSessions.organizationId, scope.organizationId),
        eq(cashSessions.locationId, scope.locationId),
      ),
    )
    .orderBy(desc(cashSessions.openedAt))
    .limit(15);

  const userIds = Array.from(
    new Set(
      sessionRows
        .flatMap((r) => [r.session.openedByUserId, r.session.closedByUserId])
        .filter((id): id is string => Boolean(id)),
    ),
  );
  const userMap = new Map<string, string>();
  if (userIds.length > 0) {
    const uRows = await db
      .select({ id: user.id, name: user.name })
      .from(user)
      .where(inArray(user.id, userIds));
    for (const u of uRows) userMap.set(u.id, u.name);
  }

  const formattedSessions: CashSessionDTO[] = [];
  for (const row of sessionRows) {
    const s = row.session;
    if (s.status === "open") {
      const m = await computeCashSessionMetricsTx({
        tx: db,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        sessionId: s.id,
        openingFloatCents: s.openingFloatCents,
        openedAt: s.openedAt,
        endAt: new Date(),
      });
      formattedSessions.push({
        id: s.id,
        financialAccountId: s.financialAccountId,
        financialAccountName: row.accountName,
        terminalCode: s.terminalCode,
        status: s.status,
        openingFloatCents: s.openingFloatCents,
        cashReceiptsCents: m.cashReceiptsCents,
        cashSuppliesCents: m.cashSuppliesCents,
        cashWithdrawalsCents: m.cashWithdrawalsCents,
        cashRefundsCents: m.cashRefundsCents,
        expectedCashCents: m.expectedCashCents,
        countedCashCents: null,
        discrepancyCents: null,
        discrepancyReason: null,
        byMethod: m.byMethod,
        openedByName: s.openedByUserId
          ? (userMap.get(s.openedByUserId) ?? null)
          : null,
        closedByName: null,
        openedAt: s.openedAt.toISOString(),
        closedAt: null,
        version: s.version,
      });
    } else {
      const snap = (s.closingSummarySnapshot ?? {}) as {
        cashReceiptsCents?: number;
        cashSuppliesCents?: number;
        cashWithdrawalsCents?: number;
        cashRefundsCents?: number;
        byMethod?: CashSessionSummaryByMethodDTO[];
      };
      formattedSessions.push({
        id: s.id,
        financialAccountId: s.financialAccountId,
        financialAccountName: row.accountName,
        terminalCode: s.terminalCode,
        status: s.status,
        openingFloatCents: s.openingFloatCents,
        cashReceiptsCents: snap.cashReceiptsCents ?? 0,
        cashSuppliesCents: snap.cashSuppliesCents ?? 0,
        cashWithdrawalsCents: snap.cashWithdrawalsCents ?? 0,
        cashRefundsCents: snap.cashRefundsCents ?? 0,
        expectedCashCents: s.expectedCashCents ?? s.openingFloatCents,
        countedCashCents: s.countedCashCents,
        discrepancyCents: s.discrepancyCents,
        discrepancyReason: s.discrepancyReason,
        byMethod: snap.byMethod ?? [],
        openedByName: s.openedByUserId
          ? (userMap.get(s.openedByUserId) ?? null)
          : null,
        closedByName: s.closedByUserId
          ? (userMap.get(s.closedByUserId) ?? null)
          : null,
        openedAt: s.openedAt.toISOString(),
        closedAt: s.closedAt ? s.closedAt.toISOString() : null,
        version: s.version,
      });
    }
  }

  const activeCashSession =
    formattedSessions.find((s) => s.status === "open") ?? null;

  const cashSessionEntries: LedgerEntryDTO[] = activeCashSession
    ? (
        await db
          .select({
            entry: ledgerEntries,
            accountName: financialAccounts.name,
            commandNumber: commands.commandNumber,
            actorName: user.name,
          })
          .from(ledgerEntries)
          .innerJoin(
            financialAccounts,
            and(
              eq(financialAccounts.id, ledgerEntries.financialAccountId),
              eq(financialAccounts.organizationId, ledgerEntries.organizationId),
            ),
          )
          .leftJoin(commands, eq(commands.id, ledgerEntries.commandId))
          .leftJoin(user, eq(user.id, ledgerEntries.recordedByUserId))
          .where(
            and(
              eq(ledgerEntries.organizationId, scope.organizationId),
              eq(ledgerEntries.locationId, scope.locationId),
              eq(ledgerEntries.cashSessionId, activeCashSession.id),
            ),
          )
          .orderBy(desc(ledgerEntries.occurredAt))
          .limit(60)
      ).map((r) => ({
        id: r.entry.id,
        financialAccountId: r.entry.financialAccountId,
        financialAccountName: r.accountName,
        cashSessionId: r.entry.cashSessionId,
        commandId: r.entry.commandId,
        commandNumber: r.commandNumber ?? null,
        entryType: r.entry.entryType,
        direction: r.entry.direction,
        amountCents: r.entry.amountCents,
        signedAmountCents: r.entry.signedAmountCents,
        affectsRevenue: r.entry.affectsRevenue,
        transferGroupId: r.entry.transferGroupId,
        referenceEntryId: r.entry.referenceEntryId,
        description: r.entry.description,
        reason: r.entry.reason,
        occurredAt: r.entry.occurredAt.toISOString(),
        recordedByName: r.actorName ?? null,
      }))
    : [];

  // Se o ator NÃO tem `finance:view` (ex.: Recepcionista), retorna SOMENTE dados do caixa físico!
  if (!canViewFinance) {
    return {
      canOperateCash,
      canManageCash,
      canViewFinance: false,
      canManageFinance: false,
      canTransfer: false,
      activeCashSession,
      recentCashSessions: formattedSessions,
      cashSessionEntries,
      accounts: [],
      expenseCategories: [],
      receivables: [],
      payables: [],
      recentLedgerEntries: [],
      metrics: null,
    };
  }

  // Visão gerencial completa (`finance:view`): contas, saldos, recebíveis, pagáveis e métricas reconciliadas
  const [
    accountRows,
    balanceRows,
    catRows,
    recRows,
    payRows,
    ledgerRows,
    closedCmdAgg,
  ] = await Promise.all([
    db
      .select()
      .from(financialAccounts)
      .where(
        and(
          eq(financialAccounts.organizationId, scope.organizationId),
          eq(financialAccounts.locationId, scope.locationId),
        ),
      )
      .orderBy(asc(financialAccounts.accountType), asc(financialAccounts.name)),
    db
      .select({
        financialAccountId: ledgerEntries.financialAccountId,
        balance: sql<string>`COALESCE(SUM(${ledgerEntries.signedAmountCents}), 0)::text`,
      })
      .from(ledgerEntries)
      .where(
        and(
          eq(ledgerEntries.organizationId, scope.organizationId),
          eq(ledgerEntries.locationId, scope.locationId),
        ),
      )
      .groupBy(ledgerEntries.financialAccountId),
    db
      .select()
      .from(expenseCategories)
      .where(eq(expenseCategories.organizationId, scope.organizationId))
      .orderBy(asc(expenseCategories.name)),
    db
      .select({
        rec: receivables,
        commandNumber: commands.commandNumber,
        customerName: persons.fullName,
        destAccName: financialAccounts.name,
      })
      .from(receivables)
      .leftJoin(commands, eq(commands.id, receivables.commandId))
      .leftJoin(
        customerProfiles,
        eq(customerProfiles.id, receivables.customerProfileId),
      )
      .leftJoin(persons, eq(persons.id, customerProfiles.personId))
      .leftJoin(
        financialAccounts,
        eq(financialAccounts.id, receivables.destinationAccountId),
      )
      .where(
        and(
          eq(receivables.organizationId, scope.organizationId),
          eq(receivables.locationId, scope.locationId),
        ),
      )
      .orderBy(asc(receivables.dueDate), desc(receivables.createdAt))
      .limit(100),
    db
      .select({
        pay: payables,
        categoryName: expenseCategories.name,
      })
      .from(payables)
      .leftJoin(
        expenseCategories,
        eq(expenseCategories.id, payables.expenseCategoryId),
      )
      .where(
        and(
          eq(payables.organizationId, scope.organizationId),
          eq(payables.locationId, scope.locationId),
        ),
      )
      .orderBy(asc(payables.dueDate), desc(payables.createdAt))
      .limit(100),
    db
      .select({
        entry: ledgerEntries,
        accountName: financialAccounts.name,
        commandNumber: commands.commandNumber,
        actorName: user.name,
      })
      .from(ledgerEntries)
      .innerJoin(
        financialAccounts,
        and(
          eq(financialAccounts.id, ledgerEntries.financialAccountId),
          eq(financialAccounts.organizationId, ledgerEntries.organizationId),
        ),
      )
      .leftJoin(commands, eq(commands.id, ledgerEntries.commandId))
      .leftJoin(user, eq(user.id, ledgerEntries.recordedByUserId))
      .where(
        and(
          eq(ledgerEntries.organizationId, scope.organizationId),
          eq(ledgerEntries.locationId, scope.locationId),
        ),
      )
      .orderBy(desc(ledgerEntries.occurredAt))
      .limit(80),
    db
      .select({
        financialStatus: commands.financialStatus,
        netTotalCents: commands.netTotalCents,
        subtotalTipsCents: commands.subtotalTipsCents,
      })
      .from(commands)
      .where(
        and(
          eq(commands.organizationId, scope.organizationId),
          eq(commands.locationId, scope.locationId),
          eq(commands.commandKind, "customer"),
          eq(commands.status, "closed"),
        ),
      ),
  ]);

  const balanceMap = new Map(
    balanceRows.map((b) => [b.financialAccountId, Number(b.balance)]),
  );

  const accounts: FinancialAccountDTO[] = accountRows.map((a) => ({
    id: a.id,
    name: a.name,
    accountType: a.accountType,
    isDefaultCash: a.isDefaultCash,
    description: a.description,
    status: a.status,
    balanceCents: balanceMap.get(a.id) ?? 0,
    version: a.version,
  }));

  const receivablesList: ReceivableDTO[] = recRows.map((r) => ({
    id: r.rec.id,
    commandId: r.rec.commandId,
    commandNumber: r.commandNumber ?? null,
    customerName: r.customerName ?? null,
    destinationAccountId: r.rec.destinationAccountId,
    destinationAccountName: r.destAccName ?? null,
    sourceType: r.rec.sourceType,
    description: r.rec.description,
    grossCents: r.rec.grossCents,
    feeCents: r.rec.feeCents,
    netCents: r.rec.netCents,
    settledCents: r.rec.settledCents,
    openCents: r.rec.netCents - r.rec.settledCents,
    dueDate: r.rec.dueDate,
    status: r.rec.status,
    version: r.rec.version,
  }));

  const payablesList: PayableDTO[] = payRows.map((r) => ({
    id: r.pay.id,
    payeeName: r.pay.payeeName,
    description: r.pay.description,
    categoryName: r.categoryName ?? null,
    dueDate: r.pay.dueDate,
    amountCents: r.pay.amountCents,
    settledCents: r.pay.settledCents,
    openCents: r.pay.amountCents - r.pay.settledCents,
    status: r.pay.status,
    notes: r.pay.notes,
    version: r.pay.version,
  }));

  const recentLedgerEntries: LedgerEntryDTO[] = ledgerRows.map((r) => ({
    id: r.entry.id,
    financialAccountId: r.entry.financialAccountId,
    financialAccountName: r.accountName,
    cashSessionId: r.entry.cashSessionId,
    commandId: r.entry.commandId,
    commandNumber: r.commandNumber ?? null,
    entryType: r.entry.entryType,
    direction: r.entry.direction,
    amountCents: r.entry.amountCents,
    signedAmountCents: r.entry.signedAmountCents,
    affectsRevenue: r.entry.affectsRevenue,
    transferGroupId: r.entry.transferGroupId,
    referenceEntryId: r.entry.referenceEntryId,
    description: r.entry.description,
    reason: r.entry.reason,
    occurredAt: r.entry.occurredAt.toISOString(),
    recordedByName: r.actorName ?? null,
  }));

  // Receita de vendas (competência) — SEM duplicar liquidação de recebíveis nem transferências!
  let salesRevenueCents = 0;
  let refundedRevenueCents = 0;
  let tipsTotalCents = 0;
  for (const c of closedCmdAgg) {
    const saleExTips = c.netTotalCents - c.subtotalTipsCents;
    salesRevenueCents += saleExTips;
    if (c.financialStatus === "refunded") {
      refundedRevenueCents += saleExTips;
    } else {
      tipsTotalCents += c.subtotalTipsCents;
    }
  }

  const availableCashAndBankCents = accounts
    .filter((a) => a.status === "active")
    .reduce((acc, a) => acc + a.balanceCents, 0);

  const openReceivablesNetCents = receivablesList
    .filter((r) => r.status === "open" || r.status === "partially_settled")
    .reduce((acc, r) => acc + r.openCents, 0);

  const openPayablesCents = payablesList
    .filter((p) => p.status === "open" || p.status === "partially_settled")
    .reduce((acc, p) => acc + p.openCents, 0);

  return {
    canOperateCash,
    canManageCash,
    canViewFinance: true,
    canManageFinance,
    canTransfer,
    activeCashSession,
    recentCashSessions: formattedSessions,
    cashSessionEntries,
    accounts,
    expenseCategories: catRows.map((c) => ({
      id: c.id,
      name: c.name,
      kind: c.kind,
      status: c.status,
    })),
    receivables: receivablesList,
    payables: payablesList,
    recentLedgerEntries,
    metrics: {
      salesRevenueCents,
      refundedRevenueCents,
      netSalesRevenueCents: salesRevenueCents - refundedRevenueCents,
      tipsTotalCents,
      availableCashAndBankCents,
      openReceivablesNetCents,
      openPayablesCents,
    },
  };
}

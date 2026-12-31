import "server-only";
import { createHash } from "node:crypto";
import { and, asc, eq, gte, inArray, lte, or, isNull, sql } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import {
  auditEvents, commandItems, commands, commissionEntries, commissionRules, packageSessionValueSnapshots,
  organizationCommissionSettings,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { calculateBpsCents } from "@/lib/money";
import { getTodayIsoInTimeZone } from "@/lib/time-slots";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { requireLocationAccess } from "@/modules/authorization/service";
import { resolveEffectiveCommissionRule } from "./engine";
import {
  recalculationRequestSchema, type RecalculationFilters,
  type RecalculationPreview, type RecalculationReceipt, type RecalculationRow,
} from "./recalculation-contract";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Entry = typeof commissionEntries.$inferSelect;
type Scope = { organizationId: string; locationId: string };
type Rule = typeof commissionRules.$inferSelect;
const MAX_ROWS = 1000;
const BATCH_ACTION = "commission_recalculation.applied";

function describe(rule: { kind: string; rate: number | null; cents: number | null; base: string }) {
  const rate = rule.kind === "none" ? "0% explícito" :
    rule.kind === "percentage" ? `${(rule.rate ?? 0) / 100}%` :
      rule.kind === "fixed" ? `R$ ${((rule.cents ?? 0) / 100).toFixed(2)}/un.` : "Sem regra";
  const base = rule.base === "gross_service" ? "bruto" :
    rule.base === "net_after_fees" ? "líquido após taxas" : "líquido";
  return `${rate} · ${base}`;
}

function snapshot(e: Entry) {
  return {
    ruleId: e.ruleId, ruleScopeSnapshot: e.ruleScopeSnapshot,
    ruleKindSnapshot: e.ruleKindSnapshot, rateBpsSnapshot: e.rateBpsSnapshot,
    fixedCentsSnapshot: e.fixedCentsSnapshot,
    ruleEffectiveFromSnapshot: e.ruleEffectiveFromSnapshot,
    ruleEffectiveUntilSnapshot: e.ruleEffectiveUntilSnapshot,
    calculationBasePolicy: e.calculationBasePolicy, calculationBaseCents: e.calculationBaseCents,
    unconfigured: e.unconfigured, commissionCents: e.commissionCents,
    dueCents: e.dueCents, forecastCents: e.forecastCents, status: e.status,
    updatedAt: e.updatedAt.toISOString(),
  };
}

async function plan(tx: Tx, scope: Scope, actorId: string, filters: RecalculationFilters, lock: boolean) {
  // IDs são filtros exclusivamente dos lançamentos da unidade: não revele
  // sequer a existência de um profissional ou serviço em outro contexto.
  const where = and(
    eq(commissionEntries.organizationId, scope.organizationId),
    eq(commissionEntries.locationId, scope.locationId),
    eq(commissionEntries.entryKind, "original"),
    gte(commissionEntries.occurredDate, filters.startDate),
    lte(commissionEntries.occurredDate, filters.endDate),
    filters.professionalProfileId ? eq(commissionEntries.professionalProfileId, filters.professionalProfileId) : undefined,
    filters.serviceId ? eq(commissionEntries.serviceId, filters.serviceId) : undefined,
  );
  // Ordem de bloqueio igual ao estorno: comanda antes da comissão.
  const commandIds = await tx.selectDistinct({ id: commissionEntries.commandId })
    .from(commissionEntries).where(where).limit(MAX_ROWS + 1);
  if (commandIds.length > MAX_ROWS) throw new DomainError("VALIDATION_ERROR", "Reduza o período ou os filtros: máximo de 1.000 lançamentos.");
  if (lock && commandIds.length) await tx.select({ id: commands.id }).from(commands)
    .where(and(eq(commands.organizationId, scope.organizationId), eq(commands.locationId, scope.locationId),
      inArray(commands.id, commandIds.map(c => c.id)))).orderBy(asc(commands.id)).for("update");

  const query = tx.select({ entry: commissionEntries, command: commands, item: commandItems })
    .from(commissionEntries)
    .innerJoin(commands, and(eq(commands.organizationId, commissionEntries.organizationId),
      eq(commands.locationId, commissionEntries.locationId), eq(commands.id, commissionEntries.commandId)))
    .leftJoin(commandItems, and(eq(commandItems.organizationId, commissionEntries.organizationId),
      eq(commandItems.locationId, commissionEntries.locationId), eq(commandItems.id, commissionEntries.commandItemId),
      eq(commandItems.commandId, commissionEntries.commandId)))
    .where(where).orderBy(asc(commissionEntries.id)).limit(MAX_ROWS + 1);
  const originals = await (lock ? query.for("update", { of: commissionEntries }) : query);
  if (originals.length > MAX_ROWS) throw new DomainError("VALIDATION_ERROR", "Reduza o período ou os filtros: máximo de 1.000 lançamentos.");

  const related = originals.length ? await tx.selectDistinct({ itemId: commissionEntries.commandItemId })
    .from(commissionEntries)
    .where(and(eq(commissionEntries.organizationId, scope.organizationId), eq(commissionEntries.locationId, scope.locationId),
      inArray(commissionEntries.commandItemId, originals.map(o => o.entry.commandItemId)),
      or(eq(commissionEntries.entryKind, "adjustment"), eq(commissionEntries.entryKind, "reversal")))) : [];
  const withAdjustment = new Set(related.map(r => r.itemId));
  const packageRows=originals.length?await tx.select({id:packageSessionValueSnapshots.commissionEntryId}).from(packageSessionValueSnapshots).where(and(eq(packageSessionValueSnapshots.organizationId,scope.organizationId),eq(packageSessionValueSnapshots.locationId,scope.locationId),inArray(packageSessionValueSnapshots.commissionEntryId,originals.map(o=>o.entry.id)))):[];
  const packageEntries=new Set(packageRows.map(p=>p.id));
  const settingsQuery = tx.select().from(organizationCommissionSettings)
    .where(eq(organizationCommissionSettings.organizationId, scope.organizationId)).limit(1);
  const [settings] = await (lock ? settingsQuery.for("share") : settingsQuery);
  const rulesQuery = tx.select().from(commissionRules).where(and(
    eq(commissionRules.organizationId, scope.organizationId), eq(commissionRules.status, "active"),
    or(isNull(commissionRules.locationId), eq(commissionRules.locationId, scope.locationId)),
    lte(commissionRules.effectiveFrom, filters.ruleDate),
    or(isNull(commissionRules.effectiveUntil), gte(commissionRules.effectiveUntil, filters.ruleDate)),
  )).orderBy(asc(commissionRules.id));
  const rules = await (lock ? rulesQuery.for("share") : rulesQuery);

  const changes: Array<{ old: Entry; next: Omit<ReturnType<typeof snapshot>, "updatedAt">; rule: Rule }> = [];
  const rows: RecalculationRow[] = [];
  for (const { entry: e, command, item } of originals) {
    const row: RecalculationRow = {
      entryId: e.id, commandNumber: e.commandNumberSnapshot, date: e.occurredDate,
      professionalName: e.professionalNameSnapshot, serviceName: e.serviceNameSnapshot,
      currentCents: e.commissionCents, proposedCents: null, differenceCents: null,
      currentRule: describe({ kind: e.ruleKindSnapshot, rate: e.rateBpsSnapshot, cents: e.fixedCentsSnapshot, base: e.calculationBasePolicy }),
      proposedRule: null, outcome: "held", explanation: "",
    };
    rows.push(row);
    if(packageEntries.has(e.id)){row.explanation="Sessão pré-paga: base líquida e repasse preservados; conciliação específica.";continue;}
    if (e.commercialConditionMode !== "none") {
      row.explanation = "Condição comercial especial (04K): snapshot preservado; exige revisão específica.";
      continue;
    }
    // Primeiro proteger histórico e repasses: não transformar o legado em dívida.
    if (e.isLegacyImport || command.isLegacyImport || e.status === "legacy_pending_reconciliation") {
      row.explanation = "Legado: exige conciliação separada."; continue;
    }
    if (e.payoutId || e.status === "settled" || e.status === "reversed" || command.status !== "closed" || command.financialStatus === "refunded") {
      row.explanation = "Liquidado, estornado ou comanda não fechada."; continue;
    }
    if (withAdjustment.has(e.commandItemId)) {
      row.explanation = "Possui ajuste ou estorno: exige revisão separada."; continue;
    }
    if (e.status !== "due" || e.forecastCents !== 0 || e.dueCents !== e.commissionCents ||
        e.recognitionPolicySnapshot !== "on_close" || e.commissionCents < 0) {
      row.explanation = "Previsto, parcialmente reconhecido ou dependente de recebimento."; continue;
    }
    if (command.commandKind !== "customer" || !item || item.itemType !== "service" || !item.servicePerformed ||
        item.status !== "active" || !e.serviceId || item.serviceId !== e.serviceId ||
        item.professionalProfileId !== e.professionalProfileId || item.quantity !== e.quantitySnapshot ||
        item.grossAmountCents !== e.grossServiceCents || item.discountCents !== e.itemDiscountCents) {
      row.explanation = "Base operacional divergente ou serviço não elegível."; continue;
    }
    const matched = resolveEffectiveCommissionRule({
      rules, locationId: scope.locationId, serviceId: e.serviceId,
      professionalProfileId: e.professionalProfileId, targetDateIso: filters.ruleDate,
    });
    const rule = matched && rules.find(r => r.id === matched.id);
    if (!rule) { row.explanation = "Nenhuma regra vigente na data escolhida."; continue; }
    const base = rule.calculationBaseOverride ?? settings?.calculationBase ?? "net_service";
    const baseCents = base === "gross_service" ? e.grossServiceCents :
      Math.max(0, e.grossServiceCents - e.itemDiscountCents - e.globalDiscountShareCents -
        (base === "net_after_fees" ? e.paymentFeeShareCents : 0));
    const newCents = rule.ruleKind === "none" ? 0 : rule.ruleKind === "percentage" ?
      calculateBpsCents(baseCents, rule.rateBps!) : rule.fixedCents! * e.quantitySnapshot;
    if (!Number.isSafeInteger(newCents) || newCents < 0 || newCents > 2_147_483_647) {
      row.explanation = "Valor fora dos limites monetários."; continue;
    }
    row.proposedCents = newCents;
    row.differenceCents = newCents - e.commissionCents;
    row.proposedRule = describe({ kind: rule.ruleKind, rate: rule.rateBps, cents: rule.fixedCents, base });
    row.outcome = row.differenceCents === 0 ? "unchanged" : "change";
    row.explanation = row.outcome === "change" ? "Elegível para recálculo" : "Valor já corresponde à regra";
    if (row.outcome === "change") {
      changes.push({ old: e, rule, next: {
        ruleId: rule.id, ruleScopeSnapshot: rule.scopeType, ruleKindSnapshot: rule.ruleKind,
        rateBpsSnapshot: rule.rateBps, fixedCentsSnapshot: rule.fixedCents,
        ruleEffectiveFromSnapshot: rule.effectiveFrom, ruleEffectiveUntilSnapshot: rule.effectiveUntil,
        calculationBasePolicy: base, calculationBaseCents: baseCents, unconfigured: false,
        commissionCents: newCents, dueCents: newCents, forecastCents: 0, status: "due",
      } });
    }
  }
  const changedCount = changes.length;
  const currentCents = changes.reduce((sum, c) => sum + c.old.commissionCents, 0);
  const proposedCents = changes.reduce((sum, c) => sum + c.next.commissionCents, 0);
  const previewToken = createHash("sha256").update(JSON.stringify({
    v: 1, scope, actorId, filters, rows, settingsVersion: settings?.version ?? 0,
    rules: rules.map(r => ({ id: r.id, version: r.version, base: r.calculationBaseOverride,
      kind: r.ruleKind, rate: r.rateBps, fixed: r.fixedCents, from: r.effectiveFrom, until: r.effectiveUntil })),
    originals: originals.map(o => ({ id: o.entry.id, snapshot: snapshot(o.entry), payoutId: o.entry.payoutId })),
    changes: changes.map(c => ({ id: c.old.id, next: c.next })),
  })).digest("hex");
  const preview: RecalculationPreview = {
    filters, previewToken, rows, changedCount, heldCount: rows.filter(r => r.outcome === "held").length,
    unchangedCount: rows.filter(r => r.outcome === "unchanged").length,
    currentCents, proposedCents, differenceCents: proposedCents - currentCents,
  };
  return { preview, changes };
}

export async function recalculateCommissions(params: {
  actor: AuthenticatedActor; organizationSlug: string; locationSlug: string;
  input: unknown; ipAddress?: string | null; userAgent?: string | null;
}): Promise<RecalculationPreview | RecalculationReceipt> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId, organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug, requiredPermission: "commissions:adjust",
  });
  if (!scope.permissions.includes("commissions:view_all") || !scope.permissions.includes("operations:view"))
    throw new DomainError("FORBIDDEN", "Apenas quem pode consultar todas as comissões e ajustá-las nesta unidade pode recalcular.");
  const parsed = recalculationRequestSchema.safeParse(params.input);
  if (!parsed.success) throw new DomainError("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Filtros inválidos.");
  const input = parsed.data;
  const nowDate = getTodayIsoInTimeZone(scope.locationTimezone);
  if (input.filters.ruleDate > nowDate || input.filters.endDate > nowDate)
    throw new DomainError("VALIDATION_ERROR", "A data de cálculo e o fim do período não podem estar no futuro.");
  const context: Scope = { organizationId: scope.organizationId, locationId: scope.locationId };
  const db = getDb();
  if (input.operation === "preview") {
    return db.transaction(async tx => (await plan(tx, context, params.actor.userId, input.filters, false)).preview,
      { isolationLevel: "repeatable read", accessMode: "read only" });
  }
  try {
    return await db.transaction(async tx => {
      // Serializa lotes da mesma unidade, incluindo repetição da mesma prévia.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"commission-recalculation:" + scope.locationId}, 0))`);
      const [prior] = await tx.select({ metadata: auditEvents.metadata }).from(auditEvents)
        .where(and(eq(auditEvents.organizationId, scope.organizationId), eq(auditEvents.locationId, scope.locationId),
          eq(auditEvents.action, BATCH_ACTION), eq(auditEvents.actorUserId, params.actor.userId),
          eq(auditEvents.targetId, input.previewToken), eq(auditEvents.outcome, "succeeded"))).limit(1);
      if (prior) {
        if (prior.metadata.filters !== JSON.stringify(input.filters))
          throw new DomainError("CONFLICT", "O comprovante não corresponde aos filtros selecionados.");
        return { appliedCount: Number(prior.metadata.appliedCount), differenceCents: Number(prior.metadata.differenceCents), alreadyApplied: true };
      }
      const { preview, changes } = await plan(tx, context, params.actor.userId, input.filters, true);
      if (preview.previewToken !== input.previewToken)
        throw new DomainError("CONFLICT", "As comissões ou regras mudaram. Gere uma nova prévia.");
      if (!changes.length) throw new DomainError("VALIDATION_ERROR", "Não há valores elegíveis para alterar.");
      const now = new Date();
      for (const change of changes) {
        // Preserva snapshot anterior integralmente na auditoria, na MESMA transação.
        await tx.insert(auditEvents).values({
          ...context, actorUserId: params.actor.userId, action: "commission_entry.recalculated",
          targetType: "commission_entry", targetId: change.old.id, outcome: "succeeded",
          metadata: { batch: input.previewToken, ruleDate: input.filters.ruleDate, reason: input.reason,
            before: JSON.stringify(snapshot(change.old)), after: JSON.stringify({ ...change.next, updatedAt: now.toISOString() }),
            ruleVersion: change.rule.version },
          ipAddress: params.ipAddress, userAgent: params.userAgent,
        });
        const updated = await tx.update(commissionEntries).set({ ...change.next, updatedAt: now })
          .where(and(eq(commissionEntries.organizationId, scope.organizationId), eq(commissionEntries.locationId, scope.locationId),
            eq(commissionEntries.id, change.old.id), eq(commissionEntries.status, "due"),
            isNull(commissionEntries.payoutId))).returning({ id: commissionEntries.id });
        if (updated.length !== 1) throw new DomainError("CONFLICT", "O lançamento mudou; gere uma nova prévia.");
      }
      await tx.insert(auditEvents).values({
        ...context, actorUserId: params.actor.userId, action: BATCH_ACTION,
        targetType: "commission_recalculation", targetId: input.previewToken, outcome: "succeeded",
        metadata: { filters: JSON.stringify(input.filters), reason: input.reason, appliedCount: preview.changedCount,
          heldCount: preview.heldCount, unchangedCount: preview.unchangedCount, currentCents: preview.currentCents,
          proposedCents: preview.proposedCents, differenceCents: preview.differenceCents },
        ipAddress: params.ipAddress, userAgent: params.userAgent,
      });
      return { appliedCount: preview.changedCount, differenceCents: preview.differenceCents, alreadyApplied: false };
    }, { isolationLevel: "serializable" });
  } catch (error) {
    const code = (error as { code?: string; cause?: { code?: string } }).cause?.code ?? (error as { code?: string }).code;
    if (code === "40001" || code === "40P01")
      throw new DomainError("CONFLICT", "Outra operação alterou os lançamentos. Confirme o resultado ou gere nova prévia.");
    throw error;
  }
}

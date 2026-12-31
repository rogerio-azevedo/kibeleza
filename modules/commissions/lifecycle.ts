import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import {
  commandItems,
  commandPayments,
  commands,
  commissionEntries,
  commissionRules,
  organizationCommissionSettings,
  packageSessionValueSnapshots,
  receivables,
  tipPayoutEntries,
} from "@/db/schema";
import type {
  CommandClosedHookPayload,
  CommandRefundedHookPayload,
  ReceivableSettledHookPayload,
} from "@/modules/finance/hooks";
import {
  computeCommandCommissionPlan,
  splitRecognitionCents,
} from "./engine";

/**
 * Executado DENTRO da mesma transação atômica do fechamento de comanda (04C).
 * Gera snapshots imutáveis de comissões e gorjetas de forma idempotente.
 */
export async function handleCommandClosedCommissionsTx(
  payload: CommandClosedHookPayload,
): Promise<void> {
  const { tx, organizationId, locationId, commandId } = payload;

  const [cmd] = await tx
    .select()
    .from(commands)
    .where(
      and(
        eq(commands.organizationId, organizationId),
        eq(commands.locationId, locationId),
        eq(commands.id, commandId),
      ),
    )
    .limit(1);

  if (!cmd) return;

  const allActiveItems = await tx
    .select()
    .from(commandItems)
    .where(
      and(
        eq(commandItems.organizationId, organizationId),
        eq(commandItems.commandId, commandId),
        eq(commandItems.status, "active"),
      ),
    );

  const covered=await tx.select({id:packageSessionValueSnapshots.commandItemId}).from(packageSessionValueSnapshots).where(and(eq(packageSessionValueSnapshots.organizationId,organizationId),eq(packageSessionValueSnapshots.locationId,locationId),eq(packageSessionValueSnapshots.commandId,commandId)));
  const coveredSet=new Set(covered.map(x=>x.id));
  const activeItems=allActiveItems.filter(i=>!coveredSet.has(i.id));
  if (activeItems.length === 0) return;

  const confirmedPayments = await tx
    .select()
    .from(commandPayments)
    .where(
      and(
        eq(commandPayments.organizationId, organizationId),
        eq(commandPayments.commandId, commandId),
        eq(commandPayments.status, "confirmed"),
      ),
    );

  const totalPaymentFeesCents = confirmedPayments.reduce(
    (acc, p) => acc + p.feeAmountCents,
    0,
  );

  const [settings] = await tx
    .select()
    .from(organizationCommissionSettings)
    .where(eq(organizationCommissionSettings.organizationId, organizationId))
    .limit(1);

  const defaultCalculationBase = settings?.calculationBase ?? "net_service";
  const recognitionPolicy = settings?.recognitionPolicy ?? "on_close";

  const activeRules = await tx
    .select()
    .from(commissionRules)
    .where(
      and(
        eq(commissionRules.organizationId, organizationId),
        eq(commissionRules.status, "active"),
      ),
    );

  const plan = computeCommandCommissionPlan({
    items: activeItems.map((it) => ({
      commandItemId: it.id,
      itemType: it.itemType,
      servicePerformed: it.servicePerformed,
      serviceId: it.serviceId,
      professionalProfileId: it.professionalProfileId,
      descriptionSnapshot: it.descriptionSnapshot,
      professionalNameSnapshot: it.professionalNameSnapshot,
      quantity: it.quantity,
      grossAmountCents: it.grossAmountCents,
      discountCents: it.discountCents,
      netAmountCents: it.netAmountCents,
      commercialConditionMode: it.commercialConditionMode,
      commercialConditionRevisionId: it.commercialConditionRevisionId,
      commercialDiscountBpsSnapshot: it.commercialDiscountBpsSnapshot,
      commercialCommissionOnlySnapshot: it.commercialCommissionOnlySnapshot,
      commercialOriginalCommissionCents: it.commercialOriginalCommissionCents,
      commercialExecutorCommissionCents: it.commercialExecutorCommissionCents,
      commercialEffectiveCommissionBps: it.commercialEffectiveCommissionBps,
      commercialSalonShareCents: it.commercialSalonShareCents,
      commercialPricingSnapshot: it.commercialPricingSnapshot,
    })),
    globalDiscountCents: cmd.globalDiscountCents,
    totalPaymentFeesCents,
    locationId,
    occurredDateIso: payload.closedDateIso,
    defaultCalculationBase,
    recognitionPolicy,
    settledNumerator: payload.settledRatioNumerator,
    settledDenominator: payload.settledRatioDenominator,
    allReceivablesSettled: payload.allPaymentsImmediate,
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
    })),
  });

  if (plan.commissions.length > 0) {
    await tx
      .insert(commissionEntries)
      .values(
        plan.commissions.map((c) => ({
          organizationId,
          locationId,
          commandId,
          commandItemId: c.commandItemId,
          professionalProfileId: c.professionalProfileId,
          serviceId: c.serviceId,
          entryKind: "original" as const,
          commandNumberSnapshot: cmd.commandNumber,
          serviceNameSnapshot: c.serviceNameSnapshot,
          professionalNameSnapshot: c.professionalNameSnapshot,
          quantitySnapshot: c.quantity,
          grossServiceCents: c.grossServiceCents,
          itemDiscountCents: c.itemDiscountCents,
          globalDiscountShareCents: c.globalDiscountShareCents,
          paymentFeeShareCents: c.paymentFeeShareCents,
          calculationBaseCents: c.calculationBaseCents,
          calculationBasePolicy: c.calculationBasePolicy,
          ruleId: c.ruleId,
          ruleScopeSnapshot: c.ruleScopeSnapshot,
          ruleKindSnapshot: c.ruleKindSnapshot,
          rateBpsSnapshot: c.rateBpsSnapshot,
          fixedCentsSnapshot: c.fixedCentsSnapshot,
          ruleEffectiveFromSnapshot: c.ruleEffectiveFromSnapshot,
          ruleEffectiveUntilSnapshot: c.ruleEffectiveUntilSnapshot,
          recognitionPolicySnapshot: recognitionPolicy,
          unconfigured: c.unconfigured,
          commercialConditionMode: c.commercialConditionMode,
          commercialConditionRevisionId: c.commercialConditionRevisionId,
          commercialDiscountBpsSnapshot: c.commercialDiscountBpsSnapshot,
          commercialCommissionOnlySnapshot: c.commercialCommissionOnlySnapshot,
          commercialOriginalCommissionCents: c.commercialOriginalCommissionCents,
          commercialEffectiveCommissionBps: c.commercialEffectiveCommissionBps,
          commercialSalonShareCents: c.commercialSalonShareCents,
          commissionCents: c.commissionCents,
          forecastCents: c.forecastCents,
          dueCents: c.dueCents,
          status: c.status,
          occurredDate: payload.closedDateIso,
          closedAt: payload.closedAt,
          recordedByUserId: payload.actorUserId,
        })),
      )
      .onConflictDoNothing();
  }

  if (plan.tips.length > 0) {
    await tx
      .insert(tipPayoutEntries)
      .values(
        plan.tips.map((t) => ({
          organizationId,
          locationId,
          commandId,
          commandItemId: t.commandItemId,
          professionalProfileId: t.professionalProfileId,
          commandNumberSnapshot: cmd.commandNumber,
          professionalNameSnapshot: t.professionalNameSnapshot,
          descriptionSnapshot: t.descriptionSnapshot,
          entryKind: "original" as const,
          amountCents: t.amountCents,
          status: "due" as const,
          occurredDate: payload.closedDateIso,
        })),
      )
      .onConflictDoNothing();
  }
}

/**
 * Executado DENTRO da mesma transação atômica do estorno de comanda (04C).
 * Nunca apaga snapshots originais: registra estornos compensatórios preservando histórico e repasses já liquidados.
 */
export async function handleCommandRefundedCommissionsTx(
  payload: CommandRefundedHookPayload,
): Promise<void> {
  const { tx, organizationId, locationId, commandId, actorUserId, reason } =
    payload;
  const now = new Date();

  const existingEntries = await tx
    .select()
    .from(commissionEntries)
    .where(
      and(
        eq(commissionEntries.organizationId, organizationId),
        eq(commissionEntries.commandId, commandId),
        eq(commissionEntries.entryKind, "original"),
      ),
    );

  for (const orig of existingEntries) {
    const alreadySettled = orig.status === "settled" || orig.payoutId !== null;
    if (!alreadySettled) {
      await tx
        .update(commissionEntries)
        .set({
          status: "reversed",
          dueCents: 0,
          forecastCents: 0,
          updatedAt: now,
        })
        .where(
          and(
            eq(commissionEntries.organizationId, organizationId),
            eq(commissionEntries.id, orig.id),
          ),
        );
    }

    if (orig.commissionCents !== 0) {
      await tx.insert(commissionEntries).values({
        organizationId,
        locationId,
        commandId,
        commandItemId: orig.commandItemId,
        professionalProfileId: orig.professionalProfileId,
        serviceId: orig.serviceId,
        entryKind: "reversal",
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
        commissionCents: -orig.commissionCents,
        forecastCents: 0,
        // Se já foi repassado ao profissional, gera débito compensatório negativo pendente de acerto
        dueCents: alreadySettled ? -orig.commissionCents : 0,
        status: alreadySettled ? "adjusted" : "reversed",
        occurredDate: orig.occurredDate,
        closedAt: orig.closedAt,
        reason: `Estorno da Comanda #${orig.commandNumberSnapshot}: ${reason}`,
        recordedByUserId: actorUserId,
      });
    }
  }

  const existingTips = await tx
    .select()
    .from(tipPayoutEntries)
    .where(
      and(
        eq(tipPayoutEntries.organizationId, organizationId),
        eq(tipPayoutEntries.commandId, commandId),
        eq(tipPayoutEntries.entryKind, "original"),
      ),
    );

  for (const tip of existingTips) {
    const alreadySettled = tip.status === "settled" || tip.payoutId !== null;
    if (!alreadySettled) {
      await tx
        .update(tipPayoutEntries)
        .set({ status: "reversed", updatedAt: now })
        .where(
          and(
            eq(tipPayoutEntries.organizationId, organizationId),
            eq(tipPayoutEntries.id, tip.id),
          ),
        );
    }
    if (tip.amountCents > 0) {
      await tx.insert(tipPayoutEntries).values({
        organizationId,
        locationId,
        commandId,
        commandItemId: tip.commandItemId,
        professionalProfileId: tip.professionalProfileId,
        commandNumberSnapshot: tip.commandNumberSnapshot,
        professionalNameSnapshot: tip.professionalNameSnapshot,
        descriptionSnapshot: tip.descriptionSnapshot,
        entryKind: "reversal",
        referenceTipId: tip.id,
        amountCents: -tip.amountCents,
        status: "reversed",
        occurredDate: tip.occurredDate,
        reason: `Estorno da Comanda #${tip.commandNumberSnapshot}: ${reason}`,
      });
    }
  }
}

/**
 * Executado DENTRO da mesma transação atômica da liquidação manual de contas a receber (04C).
 * Para comissões sob política `on_settlement`, atualiza `dueCents` / `forecastCents` e promove para `due`.
 */
export async function handleReceivableSettledCommissionsTx(
  payload: ReceivableSettledHookPayload,
): Promise<void> {
  const { tx, organizationId, commandId, allCommandReceivablesSettled } =
    payload;

  const forecastEntries = await tx
    .select()
    .from(commissionEntries)
    .where(
      and(
        eq(commissionEntries.organizationId, organizationId),
        eq(commissionEntries.commandId, commandId),
        eq(commissionEntries.entryKind, "original"),
        inArray(commissionEntries.status, ["forecast"]),
      ),
    );

  if (forecastEntries.length === 0) return;

  const [cmd] = await tx
    .select({ netTotalCents: commands.netTotalCents })
    .from(commands)
    .where(
      and(
        eq(commands.organizationId, organizationId),
        eq(commands.id, commandId),
      ),
    )
    .limit(1);

  if (!cmd) return;

  // Calcula proporção efetivamente liquidada: pagamentos imediatos + parcelas de recebíveis já liquidadas
  const cmdRecs = await tx
    .select()
    .from(receivables)
    .where(
      and(
        eq(receivables.organizationId, organizationId),
        eq(receivables.commandId, commandId),
      ),
    );

  const totalReceivableGross = cmdRecs.reduce((acc, r) => acc + r.grossCents, 0);
  const immediateGross = Math.max(0, cmd.netTotalCents - totalReceivableGross);

  let settledReceivableGross = 0;
  for (const r of cmdRecs) {
    if (r.status === "settled") {
      settledReceivableGross += r.grossCents;
    } else if (r.settledCents > 0 && r.netCents > 0) {
      settledReceivableGross += Number(
        (BigInt(r.grossCents) * BigInt(r.settledCents)) / BigInt(r.netCents),
      );
    }
  }

  const settledNumerator = immediateGross + settledReceivableGross;
  const now = new Date();

  for (const entry of forecastEntries) {
    const nextRec = splitRecognitionCents({
      commissionCents: entry.commissionCents,
      recognitionPolicy: entry.recognitionPolicySnapshot,
      settledNumerator,
      settledDenominator: cmd.netTotalCents,
      allReceivablesSettled: allCommandReceivablesSettled,
    });

    await tx
      .update(commissionEntries)
      .set({
        dueCents: nextRec.dueCents,
        forecastCents: nextRec.forecastCents,
        status: nextRec.status,
        updatedAt: now,
      })
      .where(
        and(
          eq(commissionEntries.organizationId, organizationId),
          eq(commissionEntries.id, entry.id),
        ),
      );
  }
}

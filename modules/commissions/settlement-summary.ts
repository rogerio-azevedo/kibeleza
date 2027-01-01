/** Read-only fortnight estimate. Actual settlement remains in its own workflow.
 * Apply adjustments in the same priority as settlement (credits, then debits
 * affordable in full); consumption precedes advances. Confirmed deductions
 * are counted once and open deductions only consume outstanding remuneration.
 */
export function calculateCommissionSettlementSummary(p: {
  commissionCents: number;
  dueCents: number;
  pendingTipsCents?: number;
  settledTipsCents?: number;
  openAdjustments?: number[];
  confirmedAdjustmentCents?: number;
  openConsumptionCents: number;
  openAdvanceCents: number;
  confirmedConsumptionCents: number;
  confirmedAdvanceCents: number;
}) {
  let available = p.dueCents + (p.pendingTipsCents ?? 0);
  let appliedAdjustments = 0;
  // Caller orders debits by competence/id, credits are always applied first.
  const adjustments = p.openAdjustments ?? [];
  for (const amount of [...adjustments.filter(n => n > 0), ...adjustments.filter(n => n < 0)]) {
    if (amount > 0 || available + amount >= 0) {
      available += amount;
      appliedAdjustments += amount;
    }
  }
  available = Math.max(0, available);
  const consumption = Math.min(available, p.openConsumptionCents);
  const advances = Math.min(available - consumption, p.openAdvanceCents);
  const consumptionCents = p.confirmedConsumptionCents + consumption;
  const advanceCents = p.confirmedAdvanceCents + advances;
  const extras = (p.pendingTipsCents ?? 0) + (p.settledTipsCents ?? 0) +
    (p.confirmedAdjustmentCents ?? 0) + appliedAdjustments;
  return {
    consumptionCents, advanceCents,
    netCents: p.commissionCents + extras - consumptionCents - advanceCents,
    ...(extras !== 0 ? { otherCreditsCents: extras } : {}),
  };
}

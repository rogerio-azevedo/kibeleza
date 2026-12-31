import type { CommissionsReportDTO, CommissionProfessionalSummaryDTO } from "./schemas";

export function sumCommissionProfessionals(rows: CommissionProfessionalSummaryDTO[]): CommissionsReportDTO["totals"] {
  return rows.reduce((total, p) => ({
    totalBaseCents: total.totalBaseCents + p.grossBaseCents,
    totalCommissionNetCents: total.totalCommissionNetCents + p.commissionNetCents,
    totalForecastCents: total.totalForecastCents + p.forecastCents,
    totalDuePendingCents: total.totalDuePendingCents + p.duePendingCents,
    totalSettledCents: total.totalSettledCents + p.settledCents,
    totalLegacyPendingCents: total.totalLegacyPendingCents + p.legacyPendingCents,
    legacyPendingCount: total.legacyPendingCount + p.legacyPendingCount,
    totalTipsDueCents: total.totalTipsDueCents + p.tipsDueCents,
    totalTipsSettledCents: total.totalTipsSettledCents + p.tipsSettledCents,
    unconfiguredCount: total.unconfiguredCount + p.unconfiguredCount,
  }), {
    totalBaseCents: 0, totalCommissionNetCents: 0, totalForecastCents: 0,
    totalDuePendingCents: 0, totalSettledCents: 0, totalLegacyPendingCents: 0, legacyPendingCount: 0,
    totalTipsDueCents: 0, totalTipsSettledCents: 0, unconfiguredCount: 0,
  });
}

/** Filtering the summary only. Detailed history and server aggregates are untouched.
 * An explicitly selected inactive professional and the own-history view are never hidden. */
export function commissionSummaryVisibility(report: Pick<CommissionsReportDTO, "mode" | "filters" | "byProfessional" | "totals">, showInactive: boolean) {
  const hidden = report.mode === "all" && !showInactive
    ? report.byProfessional.filter(p => !p.isActiveInUnit && p.professionalProfileId !== report.filters.professionalProfileId)
    : [];
  const hiddenIds = new Set(hidden.map(p => p.professionalProfileId));
  const visible = report.byProfessional.filter(p => !hiddenIds.has(p.professionalProfileId));
  return {
    hidden, visible,
    totals: hidden.length ? sumCommissionProfessionals(visible) : report.totals,
    hiddenTotals: sumCommissionProfessionals(hidden),
    // Não mascarar saldo positivo com crédito negativo de outro profissional.
    hiddenWithPayableBalance: hidden.filter(p => p.duePendingCents > 0 || p.tipsDueCents > 0 || p.payableEntryCount > 0 || p.payableTipCount > 0).length,
  };
}

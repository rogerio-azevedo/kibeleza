"use client";

import {
  CheckCircle2,
  ArrowDown,
  ArrowUp,
  Calculator,
  ChevronLeft,
  ChevronRight,
  Coins,
  Filter,
  HandCoins,
  Ellipsis,
  Percent,
  ReceiptText,
  SlidersHorizontal,
  Sparkles,
  Users,
  Wallet,
} from "lucide-react";
import Link from "next/link";
import { Menu } from "@base-ui/react/menu";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import {
  adjustCommissionEntryAction,
  createCommissionPayoutAction,
} from "@/app/actions/commissions";
import { FortnightlySettlementPanel } from "@/components/commissions/fortnightly-settlement-panel";
import type { ProfessionalSettlementWorkspaceDTO } from "@/modules/professional-settlement/schemas";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { isValidIsoDateString } from "@/lib/time-slots";
import type { CommissionReportPeriod } from "@/modules/commissions/period";
import { commissionSummaryVisibility } from "@/modules/commissions/summary-visibility";
import type { CommissionEntryStatus } from "@/db/schema/commissions";
import { cn } from "@/lib/cn";
import {
  formatBpsPercentPtBr,
  formatCurrencyCentsPtBr,
  parseMoneyReaisToCents,
} from "@/lib/money";
import {
  COMMISSION_CALCULATION_BASE_LABELS,
  COMMISSION_ENTRY_KIND_LABELS,
  COMMISSION_ENTRY_STATUS_LABELS,
  COMMISSION_ENTRY_STATUS_LIST,
  COMMISSION_RECOGNITION_POLICY_LABELS,
  COMMISSION_RULE_SCOPE_LABELS,
  TIP_ENTRY_STATUS_LABELS,
  type CommissionEntryDTO,
  type TipPayoutEntryDTO,
  type CommissionProfessionalSummaryDTO,
  type CommissionsReportDTO,
} from "@/modules/commissions/schemas";

const selectClassName =
  "flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function formatDateTimePtBr(iso: string, tz: string): string {
  try {
    return new Intl.DateTimeFormat("pt-BR", {
      timeZone: tz,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 16);
  }
}

function entryStatusBadgeVariant(
  status: CommissionEntryStatus,
): "info" | "warning" | "success" | "secondary" | "destructive" {
  switch (status) {
    case "forecast":
      return "info";
    case "due":
      return "warning";
    case "settled":
      return "success";
    case "adjusted":
    case "legacy_pending_reconciliation":
      return "secondary";
    case "reversed":
      return "destructive";
  }
}

function describeRuleSnapshot(e: CommissionEntryDTO): string {
  const base =
    e.unconfigured || e.ruleKindSnapshot === "unconfigured"
      ? "Não configurada"
      : e.ruleKindSnapshot === "none"
        ? "Sem comissão (0% explícito)"
        : e.ruleKindSnapshot === "percentage"
          ? formatBpsPercentPtBr(e.rateBpsSnapshot ?? 0)
          : `${formatCurrencyCentsPtBr(e.fixedCentsSnapshot ?? 0)} fixo/un.`;

  if (
    e.commercialConditionMode &&
    e.commercialConditionMode !== "none"
  ) {
    if (e.commercialCommissionOnlySnapshot) {
      const eff = formatBpsPercentPtBr(
        e.commercialEffectiveCommissionBps ?? 10000,
      );
      return `Regra ${base} · Efetivo ${eff} (Somente comissão)`;
    }
    return `Regra ${base} · Desc. perm. ${formatBpsPercentPtBr(e.commercialDiscountBpsSnapshot ?? 0)}`;
  }

  return base;
}

export function CommissionsReportManager({
  organizationSlug,
  locationSlug,
  locationName,
  locationTimezone,
  todayIso,
  report,
  settlementWorkspace,
  initialTab = "summary",
  initialShowInactive = false,
}: {
  organizationSlug: string;
  locationSlug: string;
  locationName: string;
  locationTimezone: string;
  todayIso?: string;
  report: CommissionsReportDTO;
  settlementWorkspace?: ProfessionalSettlementWorkspaceDTO | null;
  initialTab?:
    | "summary"
    | "entries"
    | "tips"
    | "payouts"
    | "settlement"
    | "advances";
  initialShowInactive?: boolean;
}) {
  const router = useRouter();
  const unitBase = `/app/o/${organizationSlug}/u/${locationSlug}`;

  const periodId = useId();
  const startId = useId();
  const endId = useId();
  const profFilterId = useId();
  const svcFilterId = useId();
  const statusFilterId = useId();
  const adjSignId = useId();
  const adjValId = useId();
  const adjReasonId = useId();
  const payRefId = useId();
  const payNotesId = useId();

  const [activeTab, setActiveTab] = useState<
    "summary" | "entries" | "tips" | "payouts" | "settlement" | "advances"
  >(initialTab);
  const [settlementSelection, setSettlementSelection] = useState<{professionalId: string; fortnightKey: string} | null>(null);
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");
  const [showInactive, setShowInactive] = useState(initialShowInactive);
  const visibility = commissionSummaryVisibility(report, showInactive);
  const summaryTotals = visibility.totals;
  const settlementTotals = visibility.visible.every(p => p.settlementSummary !== undefined)
    ? visibility.visible.reduce((sum,p) => ({
        discountCents: sum.discountCents + p.settlementSummary!.consumptionCents + (p.settlementSummary!.adjustmentDebitCents ?? 0),
        advanceCents: sum.advanceCents + p.settlementSummary!.advanceCents,
        netCents: sum.netCents + p.settlementSummary!.netCents,
        otherCreditsCents: sum.otherCreditsCents + (p.settlementSummary!.otherCreditsCents ?? 0),
      }), {discountCents: 0, advanceCents: 0, netCents: 0, otherCreditsCents: 0})
    : undefined;
  const discountsOf = (p: CommissionProfessionalSummaryDTO) => p.settlementSummary
    ? p.settlementSummary.consumptionCents + (p.settlementSummary.adjustmentDebitCents ?? 0) : undefined;
  const moneyOrDash = (cents: number | undefined) => cents === undefined ? "—" : formatCurrencyCentsPtBr(cents);
  const sortedProfessionals = [...visibility.visible].sort((a,b)=>
    (sortDirection==="desc" ? b.commissionNetCents-a.commissionNetCents : a.commissionNetCents-b.commissionNetCents) ||
    a.professionalName.localeCompare(b.professionalName,"pt-BR") || a.professionalProfileId.localeCompare(b.professionalProfileId));
  function sortCommissionButton() {
    return <button type="button" className="inline-flex items-center justify-end gap-1 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={()=>setSortDirection(v=>v==="desc"?"asc":"desc")} aria-label={sortDirection==="desc"?"Ordenar comissão apurada: menor primeiro":"Ordenar comissão apurada: maior primeiro"}>
      Apurada {sortDirection==="desc"?<ArrowDown className="h-3 w-3" aria-hidden="true"/>:<ArrowUp className="h-3 w-3" aria-hidden="true"/>}
    </button>;
  }
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [period, setPeriod] = useState<CommissionReportPeriod>(report.filters.period);
  const [periodError, setPeriodError] = useState<string | null>(null);
  const [startDate, setStartDate] = useState(report.filters.startDate);
  const [endDate, setEndDate] = useState(report.filters.endDate);
  const [profId, setProfId] = useState(
    report.filters.professionalProfileId ?? "",
  );
  const [svcId, setSvcId] = useState(report.filters.serviceId ?? "");
  const [statusFilter, setStatusFilter] = useState<string>(
    report.filters.status,
  );
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Sheet: ajuste compensatório
  const [adjustTarget, setAdjustTarget] = useState<CommissionEntryDTO | null>(
    null,
  );
  const [adjDirection, setAdjDirection] = useState<"credit" | "debit">(
    "credit",
  );
  const [adjAmount, setAdjAmount] = useState("");
  const [adjReason, setAdjReason] = useState("");
  const [adjError, setAdjError] = useState<string | null>(null);

  // Sheet: repasse manual
  const [payoutProfId, setPayoutProfId] = useState<string | null>(null);
  // Snapshot exibido: uma atualização de props não troca valores em uma
  // folha já aberta sem nova confirmação do usuário.
  const [payoutSnapshot, setPayoutSnapshot] = useState<{
    entries: CommissionEntryDTO[]; tips: TipPayoutEntryDTO[];
  }>({ entries: [], tips: [] });
  const [selectedEntryIds, setSelectedEntryIds] = useState<string[]>([]);
  const [selectedTipIds, setSelectedTipIds] = useState<string[]>([]);
  const [payReference, setPayReference] = useState("");
  const [payNotes, setPayNotes] = useState("");
  const [payError, setPayError] = useState<string | null>(null);

  function changePeriod(next: CommissionReportPeriod) {
    setPeriod(next);
    setPeriodError(null);
    if (next !== "custom") {
      setStartDate(report.periodOptions[next].startDate);
      setEndDate(report.periodOptions[next].endDate);
    }
  }

  const appliedFilterLabels = [
    report.mode === "all" && report.filters.professionalProfileId
      ? report.professionals.find(p => p.id === report.filters.professionalProfileId)?.displayName ?? "Profissional selecionado" : null,
    report.filters.serviceId
      ? report.services.find(s => s.id === report.filters.serviceId)?.name ?? "Serviço selecionado" : null,
    report.filters.status !== "all" ? COMMISSION_ENTRY_STATUS_LABELS[report.filters.status] : null,
  ].filter((label): label is string => Boolean(label));
  const appliedPeriodLabel = (() => {
    const [startY, startM, startD] = report.filters.startDate.split("-");
    const [endY, endM, endD] = report.filters.endDate.split("-");
    if (startY === endY && startM === endM) return `${startD}–${endD}/${endM}/${endY}`;
    if (startY === endY) return `${startD}/${startM}–${endD}/${endM}/${endY}`;
    return `${startD}/${startM}/${startY}–${endD}/${endM}/${endY}`;
  })();
  function openFilters() {
    // Rascunho sempre parte dos filtros efetivamente aplicados no relatório.
    setPeriod(report.filters.period);
    setStartDate(report.filters.startDate);
    setEndDate(report.filters.endDate);
    setProfId(report.filters.professionalProfileId ?? "");
    setSvcId(report.filters.serviceId ?? "");
    setStatusFilter(report.filters.status);
    setPeriodError(null);
    setFiltersOpen(true);
  }
  function clearFilters() {
    changePeriod("current");
    setProfId("");
    setSvcId("");
    setStatusFilter("all");
    setShowInactive(false);
    navigateFilters(new URLSearchParams({ period: "current" }), false);
  }
  function toggleInactive(next: boolean) {
    setShowInactive(next);
    const params = new URLSearchParams({
      period: report.filters.period,
    });
    if (report.filters.period === "custom") {
      params.set("startDate", report.filters.startDate);
      params.set("endDate", report.filters.endDate);
    }
    if (report.mode === "all" && report.filters.professionalProfileId) params.set("professionalProfileId", report.filters.professionalProfileId);
    if (report.filters.serviceId) params.set("serviceId", report.filters.serviceId);
    if (report.filters.status !== "all") params.set("status", report.filters.status);
    navigateFilters(params, next);
  }
  function navigateFilters(params: URLSearchParams, includeInactive = showInactive) {
    params.set("tab", activeTab);
    params.set("pageSize", String(report.pagination.entries.pageSize));
    if (includeInactive) params.set("showInactive", "1");
    // Sem entryPage/tipPage: qualquer alteração de filtro retorna à página 1.
    setFiltersOpen(false);
    router.push(`${unitBase}/comissoes?${params.toString()}`);
  }
  function handleApplyFilters() {
    setPeriodError(null);
    if (period === "custom" && (!isValidIsoDateString(startDate) || !isValidIsoDateString(endDate) || startDate > endDate)) {
      setPeriodError("Informe as duas datas em ordem para o período personalizado.");
      return;
    }
    const params = new URLSearchParams();
    params.set("period", period);
    if (period === "custom") {
      params.set("startDate", startDate);
      params.set("endDate", endDate);
    }
    if (report.mode === "all" && profId) {
      params.set("professionalProfileId", profId);
    }
    if (svcId) params.set("serviceId", svcId);
    if (statusFilter && statusFilter !== "all") {
      params.set("status", statusFilter);
    }
    navigateFilters(params);
  }

  function openAdjustSheet(entry: CommissionEntryDTO) {
    setAdjustTarget(entry);
    setAdjDirection("credit");
    setAdjAmount("");
    setAdjReason("");
    setAdjError(null);
  }

  function handleConfirmAdjustment() {
    if (!adjustTarget) return;
    setAdjError(null);
    const cents = parseMoneyReaisToCents(adjAmount);
    if (cents === null || Number.isNaN(cents) || cents <= 0) {
      setAdjError("Informe um valor positivo em reais para o ajuste.");
      return;
    }
    if (adjReason.trim().length < 3) {
      setAdjError("Informe o motivo do ajuste (mínimo 3 caracteres).");
      return;
    }
    const deltaCents = adjDirection === "credit" ? cents : -cents;
    startTransition(async () => {
      const res = await adjustCommissionEntryAction({
        organizationSlug,
        locationSlug,
        entryId: adjustTarget.id,
        deltaCents,
        reason: adjReason.trim(),
      });
      if (!res.ok) {
        setAdjError(res.error ?? "Não foi possível registrar o ajuste.");
        return;
      }
      setAdjustTarget(null);
      setFeedback({
        type: "success",
        message:
          "Ajuste compensatório registrado preservando integralmente o snapshot original.",
      });
      router.refresh();
    });
  }

  function pagePayoutCandidates(professionalProfileId: string) {
    const entries = report.entries.filter(e =>
      e.professionalProfileId === professionalProfileId &&
      e.payoutId === null &&
      !e.legacyHeldForDeduction &&
      (e.status === "due" || e.status === "adjusted") &&
      e.dueCents !== 0,
    );
    const tips = report.tips.filter(t =>
      t.professionalProfileId === professionalProfileId &&
      t.payoutId === null && t.entryKind === "original" &&
      t.status === "due" && t.amountCents > 0,
    );
    return { entries, tips, count: entries.length + tips.length, cents: entries.reduce((sum,e)=>sum+e.dueCents,0)+tips.reduce((sum,t)=>sum+t.amountCents,0) };
  }

  function openPayoutSheetForProf(professionalProfileId: string) {
    const candidates = pagePayoutCandidates(professionalProfileId);
    if (!candidates.count) return;
    setPayoutProfId(professionalProfileId);
    setPayoutSnapshot({ entries: candidates.entries, tips: candidates.tips });
    setSelectedEntryIds(candidates.entries.map(e=>e.id));
    setSelectedTipIds(candidates.tips.map(t=>t.id));
    setPayReference("");
    setPayNotes("");
    setPayError(null);
  }

  const payoutCandidateEntries = payoutProfId ? payoutSnapshot.entries : [];
  const payoutCandidateTips = payoutProfId ? payoutSnapshot.tips : [];
  const payoutProfessional = report.byProfessional.find(p=>p.professionalProfileId===payoutProfId);
  const payoutWholeCount = (payoutProfessional?.payableEntryCount ?? 0)+(payoutProfessional?.payableTipCount ?? 0);
  const payoutPageCount = payoutCandidateEntries.length + payoutCandidateTips.length;

  function pageUrl(tab: "entries" | "tips", page: number, size?: number, professional?: string) {
    const query = new URLSearchParams({
      period: report.filters.period,
      tab,
      pageSize: String(size ?? report.pagination.entries.pageSize),
    });
    if (showInactive) query.set("showInactive", "1");
    if (report.filters.period === "custom") {
      query.set("startDate", report.filters.startDate);
      query.set("endDate", report.filters.endDate);
    }
    const currentProf = professional ?? report.filters.professionalProfileId;
    if (report.mode === "all" && currentProf) query.set("professionalProfileId", currentProf);
    if (report.filters.serviceId) query.set("serviceId", report.filters.serviceId);
    if (report.filters.status !== "all") query.set("status", report.filters.status);
    if (!size && !professional) {
      query.set("entryPage", String(tab==="entries"?page:report.pagination.entries.page));
      query.set("tipPage", String(tab==="tips"?page:report.pagination.tips.page));
    }
    return `${unitBase}/comissoes?${query.toString()}`;
  }

  function paginationBar(tab: "entries" | "tips") {
    const p = report.pagination[tab];
    const first = p.total === 0 ? 0 : (p.page-1)*p.pageSize+1;
    const last = Math.min(p.page*p.pageSize,p.total);
    const label = tab === "entries" ? "apurações" : "gorjetas";
    return (
      <nav aria-label={`Paginação de ${label}`} className="flex flex-wrap items-center justify-between gap-2 border-y border-border bg-muted/30 px-3 py-1.5 text-xs">
        <span className="text-muted-foreground">
          Mostrando <strong className="text-foreground">{first.toLocaleString("pt-BR")}–{last.toLocaleString("pt-BR")}</strong> de <strong className="text-foreground">{p.total.toLocaleString("pt-BR")}</strong> · Página {p.page} de {p.totalPages}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground">Por página:</span>
          {[25,50].map(size=>(
            <Link key={size} href={pageUrl(tab,1,size)} scroll={false} onClick={()=>setActiveTab(tab)}
              className={cn(buttonVariants({variant:p.pageSize===size?"primary":"outline",size:"sm"}),"min-h-9 md:min-h-8 px-2")}
              aria-current={p.pageSize===size?"page":undefined}>{size}</Link>
          ))}
          {p.page>1 ? (
            <Link href={pageUrl(tab,p.page-1)} scroll={false} onClick={()=>setActiveTab(tab)} className={buttonVariants({variant:"outline",size:"sm"})}>
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" /> Anterior
            </Link>
          ) : <Button disabled variant="outline" size="sm"><ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" /> Anterior</Button>}
          {p.page<p.totalPages ? (
            <Link href={pageUrl(tab,p.page+1)} scroll={false} onClick={()=>setActiveTab(tab)} className={buttonVariants({variant:"outline",size:"sm"})}>
              Próxima <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          ) : <Button disabled variant="outline" size="sm">Próxima <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" /></Button>}
        </div>
      </nav>
    );
  }

  function payoutControl(p: CommissionProfessionalSummaryDTO) {
    const held = (p.legacyDueHeldCents ?? 0) > 0;
    const page = pagePayoutCandidates(p.professionalProfileId);
    const totalCount = p.payableEntryCount + p.payableTipCount;
    const canOpenSettlement = settlementWorkspace?.professionals.some(prof => prof.id === p.professionalProfileId);
    const selectedFortnight = settlementWorkspace?.fortnightOptions.find(fn =>
      fn.startDate === report.filters.startDate && fn.endDate === report.filters.endDate);
    // Direct payouts are not a substitute for the fortnight settlement when
    // abatements or adjustments exist. Keep the legacy reconciliation gate.
    const canDirectPayout = report.canManagePayouts && !held &&
      p.settlementSummary !== undefined && discountsOf(p) === 0 &&
      p.settlementSummary.advanceCents === 0 && !p.settlementSummary.otherCreditsCents &&
      (p.duePendingCents > 0 || p.tipsDueCents > 0) && totalCount > 0 &&
      report.filters.status !== "legacy_pending_reconciliation" && page.count > 0;
    const itemClass = "flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-sm outline-none data-[highlighted]:bg-muted data-[disabled]:opacity-50";
    return (
      <Menu.Root modal={false}>
        <Menu.Trigger aria-label={`Ações de ${p.professionalName}`} className={cn(buttonVariants({variant:"ghost",size:"sm"}),"h-9 min-h-9 w-9 px-0")}>
          <Ellipsis className="h-4 w-4" aria-hidden="true" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-50">
            <Menu.Popup className="min-w-48 rounded-lg border border-border bg-card p-1 text-foreground shadow-lg outline-none">
              <Menu.Item className={itemClass} onClick={() => {router.push(pageUrl("entries",1,undefined,p.professionalProfileId),{scroll:false});setActiveTab("entries");}}>
                <ReceiptText className="h-4 w-4" aria-hidden="true"/> Ver apurações
              </Menu.Item>
              {canOpenSettlement ? (
                <Menu.Item className={itemClass} onClick={() => {
                  setSettlementSelection({professionalId:p.professionalProfileId,fortnightKey:selectedFortnight?.fortnightKey ?? settlementWorkspace!.defaultFortnightKey});
                  setActiveTab("settlement");
                }}>
                  <Calculator className="h-4 w-4" aria-hidden="true"/> Conferir abatimentos / acerto
                </Menu.Item>
              ) : null}
              {canDirectPayout ? (
                <Menu.Item className={itemClass} onClick={() => openPayoutSheetForProf(p.professionalProfileId)}>
                  <HandCoins className="h-4 w-4" aria-hidden="true"/>
                  {page.count === totalCount ? "Registrar repasse" : `Repasse da página (${page.count}/${totalCount})`}
                </Menu.Item>
              ) : null}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    );
  }

  const selectedCommTotal = payoutCandidateEntries
    .filter((e) => selectedEntryIds.includes(e.id))
    .reduce((acc, e) => acc + e.dueCents, 0);
  const selectedTipsTotal = payoutCandidateTips
    .filter((t) => selectedTipIds.includes(t.id))
    .reduce((acc, t) => acc + t.amountCents, 0);
  const selectedPayoutTotal = selectedCommTotal + selectedTipsTotal;

  function handleConfirmPayout() {
    if (!payoutProfId) return;
    setPayError(null);
    if (selectedEntryIds.length === 0 && selectedTipIds.length === 0) {
      setPayError("Selecione ao menos um item devido ou gorjeta.");
      return;
    }
    if (selectedPayoutTotal < 0) {
      setPayError("O valor líquido do repasse não pode ser negativo.");
      return;
    }

    startTransition(async () => {
      const res = await createCommissionPayoutAction({
        organizationSlug,
        locationSlug,
        professionalProfileId: payoutProfId,
        entryIds: selectedEntryIds,
        tipIds: selectedTipIds,
        expectedEntries: payoutCandidateEntries.filter(e => selectedEntryIds.includes(e.id))
          .map(e => ({ id: e.id, amountCents: e.dueCents, version: e.payoutVersion })),
        expectedTips: payoutCandidateTips.filter(t => selectedTipIds.includes(t.id))
          .map(t => ({ id: t.id, amountCents: t.amountCents, version: t.payoutVersion })),
        paymentReference: payReference.trim() || null,
        notes: payNotes.trim() || null,
      });
      if (!res.ok) {
        setPayError(res.error ?? "Não foi possível registrar o repasse manual.");
        return;
      }
      setPayoutProfId(null);
      setFeedback({
        type: "success",
        message:
          "Repasse manual registrado (baixa de controle interno, sem transferência bancária externa).",
      });
      router.refresh();
    });
  }

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-foreground md:text-2xl">
              {report.mode === "own"
                ? "Minhas comissões"
                : "Comissões"}
            </h1>
            <Badge variant={report.mode === "own" ? "info" : "secondary"}>
              {report.mode === "own" ? "Visão própria" : "Visão gerencial"}
            </Badge>
          </div>

        </div>

        <div className="flex flex-wrap items-center gap-2">
          {report.mode === "all" && report.canAdjust ? (
            <Link href={`${unitBase}/comissoes/recalcular`} className="inline-flex min-h-11 md:min-h-9 items-center justify-center gap-2 rounded-[10px] border border-border bg-card px-3 text-xs font-semibold text-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
              Recalcular comissões
            </Link>
          ) : null}
        {report.canManageRules ? (
          <Link
            href={`${unitBase}/servicos`}
            title={`${locationName}: ${COMMISSION_CALCULATION_BASE_LABELS[report.settings.calculationBase]} · ${COMMISSION_RECOGNITION_POLICY_LABELS[report.settings.recognitionPolicy]}`}
            className="inline-flex min-h-11 md:min-h-9 items-center justify-center gap-2 rounded-[10px] border border-border bg-card px-3 text-xs font-semibold text-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            Regras de comissão
          </Link>
        ) : null}
        </div>
      </div>

      {feedback ? (
        <Alert
          variant={feedback.type === "success" ? "success" : "destructive"}
        >
          {feedback.message}
        </Alert>
      ) : null}

      {report.periodWarning ? <Alert variant="warning">{report.periodWarning}</Alert> : null}

      {/* Abas e filtros na mesma faixa. No celular as abas rolam horizontalmente. */}
      <div className="border-b border-border pb-1.5">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1">
      <div
        role="tablist"
        aria-label="Seções de comissões"
        className="flex min-w-0 gap-1.5 overflow-x-auto whitespace-nowrap"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "summary"}
          onClick={() => setActiveTab("summary")}
          className={cn(
            "inline-flex min-h-10 shrink-0 items-center gap-2 rounded-[10px] px-3.5 py-2 text-sm font-medium cursor-pointer",
            activeTab === "summary"
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-foreground hover:bg-secondary",
          )}
        >
          <Users className="h-4 w-4" aria-hidden="true" />
          Resumo ({visibility.visible.length})
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "entries"}
          onClick={() => setActiveTab("entries")}
          className={cn(
            "inline-flex min-h-10 shrink-0 items-center gap-2 rounded-[10px] px-3.5 py-2 text-sm font-medium cursor-pointer",
            activeTab === "entries"
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-foreground hover:bg-secondary",
          )}
        >
          <Percent className="h-4 w-4" aria-hidden="true" />
          Apurações ({report.pagination.entries.total.toLocaleString("pt-BR")})
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "tips"}
          onClick={() => setActiveTab("tips")}
          className={cn(
            "inline-flex min-h-10 shrink-0 items-center gap-2 rounded-[10px] px-3.5 py-2 text-sm font-medium cursor-pointer",
            activeTab === "tips"
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-foreground hover:bg-secondary",
          )}
        >
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          Gorjetas ({report.pagination.tips.total.toLocaleString("pt-BR")})
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "payouts"}
          onClick={() => setActiveTab("payouts")}
          className={cn(
            "inline-flex min-h-10 shrink-0 items-center gap-2 rounded-[10px] px-3.5 py-2 text-sm font-medium cursor-pointer",
            activeTab === "payouts"
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-foreground hover:bg-secondary",
          )}
        >
          <HandCoins className="h-4 w-4" aria-hidden="true" />
          Repasses recentes ({report.payouts.length})
        </button>

        {settlementWorkspace ? (
          <>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "settlement"}
              onClick={() => setActiveTab("settlement")}
              className={cn(
                "inline-flex min-h-10 shrink-0 items-center gap-2 rounded-[10px] px-3.5 py-2 text-sm font-medium cursor-pointer",
                activeTab === "settlement"
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-foreground hover:bg-secondary",
              )}
            >
              <Calculator className="h-4 w-4" aria-hidden="true" />
              Acerto quinzenal
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "advances"}
              onClick={() => setActiveTab("advances")}
              className={cn(
                "inline-flex min-h-10 shrink-0 items-center gap-2 rounded-[10px] px-3.5 py-2 text-sm font-medium cursor-pointer",
                activeTab === "advances"
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-foreground hover:bg-secondary",
              )}
            >
              <Wallet className="h-4 w-4" aria-hidden="true" />
              Adiantamentos ({settlementWorkspace.advances.filter((a) => a.status === "active").length})
            </button>
          </>
        ) : null}
      </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="hidden text-xs font-medium tabular-nums text-muted-foreground xl:inline" aria-label="Período aplicado">{appliedPeriodLabel}</span>
            {report.mode === "all" ? <label className="hidden min-h-10 items-center gap-1.5 whitespace-nowrap text-xs font-medium text-foreground xl:flex">
              <input type="checkbox" checked={showInactive} onChange={event => toggleInactive(event.target.checked)} />
              Mostrar inativos
            </label> : null}
            <Button type="button" variant="outline" size="sm" aria-haspopup="dialog" aria-expanded={filtersOpen}
              onClick={openFilters}
              className={cn("min-h-10 gap-1.5 whitespace-nowrap", appliedFilterLabels.length > 0 && "border-primary/50 text-primary")}>
              <Filter className="h-4 w-4" aria-hidden="true" />
              Filtros{appliedFilterLabels.length > 0 ? <span aria-label={`${appliedFilterLabels.length} filtros aplicados`} className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground">{appliedFilterLabels.length}</span> : null}
            </Button>
          </div>
          <div className={cn("col-span-2 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground", appliedFilterLabels.length === 0 && "xl:hidden")}>
            <span className="font-medium tabular-nums xl:hidden" aria-label="Período aplicado">{appliedPeriodLabel}</span>
            {appliedFilterLabels.length > 0 ? <span className="min-w-0 break-words"><strong className="font-medium text-foreground">Filtros:</strong> {appliedFilterLabels.join(" · ")}</span> : null}
            {report.mode === "all" ? <label className="ml-auto flex min-h-7 shrink-0 items-center gap-1.5 font-medium text-foreground xl:hidden">
              <input type="checkbox" checked={showInactive} onChange={event => toggleInactive(event.target.checked)} />
              Mostrar inativos
            </label> : null}
          </div>
        </div>
      </div>

      <Sheet open={filtersOpen} onOpenChange={setFiltersOpen} title="Filtros de comissões" size="md">
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); handleApplyFilters(); }}>
          {periodError || report.periodWarning ? <Alert variant="warning">{periodError ?? report.periodWarning}</Alert> : null}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Período" htmlFor={periodId} className="col-span-2">
              <select id={periodId} className={cn(selectClassName,"md:min-h-9 md:h-9 md:py-1.5")} value={period} onChange={e=>changePeriod(e.target.value as CommissionReportPeriod)}>
                <option value="current">Quinzena atual</option>
                <option value="previous">Quinzena anterior</option>
                <option value="custom">Personalizado</option>
              </select>
            </Field>
            <Field label="De" htmlFor={startId}>
              <Input
                id={startId}
                className="min-w-0 md:min-h-9 md:h-9 md:py-1.5"
                type="date"
                readOnly={period!=="custom"}
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </Field>
            <Field label="Até" htmlFor={endId}>
              <Input
                id={endId}
                className="min-w-0 md:min-h-9 md:h-9 md:py-1.5"
                type="date"
                readOnly={period!=="custom"}
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </Field>

            {report.mode === "all" ? (
              <Field label="Profissional" htmlFor={profFilterId} className="col-span-2">
                <select
                  id={profFilterId}
                  className={cn(selectClassName,"md:min-h-9 md:h-9 md:py-1.5")}
                  value={profId}
                  onChange={(e) => setProfId(e.target.value)}
                >
                  <option value="">Todos</option>
                  {report.professionals.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName}{p.isActiveInUnit ? "" : " (inativo)"}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}

            {report.mode === "all" ? (
              <Field label="Serviço" htmlFor={svcFilterId} className="col-span-2">
                <select
                  id={svcFilterId}
                  className={cn(selectClassName,"md:min-h-9 md:h-9 md:py-1.5")}
                  value={svcId}
                  onChange={(e) => setSvcId(e.target.value)}
                >
                  <option value="">Todos</option>
                  {report.services.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}

            <Field label="Status da comissão" htmlFor={statusFilterId} className="col-span-2">
              <select
                id={statusFilterId}
                className={cn(selectClassName,"md:min-h-9 md:h-9 md:py-1.5")}
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
              >
                <option value="all">Todos</option>
                {COMMISSION_ENTRY_STATUS_LIST.map((st) => (
                  <option key={st} value={st}>
                    {COMMISSION_ENTRY_STATUS_LABELS[st]}
                  </option>
                ))}
              </select>
            </Field>

          </div>
          <div className="space-y-1 text-xs text-muted-foreground">
            <p>O resumo pode ocultar inativos; as apurações, gorjetas e repasses mantêm o histórico. Serviço e status filtram apurações; gorjetas seguem período e profissional.</p>
            <p>{locationName}: {COMMISSION_CALCULATION_BASE_LABELS[report.settings.calculationBase]} · {COMMISSION_RECOGNITION_POLICY_LABELS[report.settings.recognitionPolicy]}.</p>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={clearFilters}>Limpar filtros</Button>
            <Button type="submit" variant="primary">Aplicar filtros</Button>
          </div>
        </form>
      </Sheet>

      {/* Ocultar inativos é uma preferência de apresentação do resumo, nunca uma perda de dados. */}
      {activeTab === "summary" && visibility.hidden.length > 0 ? (
        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <span>{visibility.hidden.length} {visibility.hidden.length === 1 ? "inativo oculto" : "inativos ocultos"} · apurada {formatCurrencyCentsPtBr(visibility.hiddenTotals.totalCommissionNetCents)}</span>
          {visibility.hiddenTotals.totalLegacyPendingCents !== 0 ? <span>· legado {formatCurrencyCentsPtBr(visibility.hiddenTotals.totalLegacyPendingCents)} (não é dívida)</span> : null}
          {visibility.hiddenWithPayableBalance > 0 ? <strong className="text-warning">· {visibility.hiddenWithPayableBalance} com pendência de repasse: {formatCurrencyCentsPtBr(visibility.hiddenTotals.totalDuePendingCents)} em comissão e {formatCurrencyCentsPtBr(visibility.hiddenTotals.totalTipsDueCents)} em gorjetas</strong> : null}
        </p>
      ) : null}

      {activeTab === "summary" && (summaryTotals.legacyPendingCount > 0 || summaryTotals.totalForecastCents !== 0) ? (
        <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
          {summaryTotals.legacyPendingCount > 0 ? <span className="text-warning">{summaryTotals.legacyPendingCount} lançamentos legados a conciliar · {formatCurrencyCentsPtBr(summaryTotals.totalLegacyPendingCents)} (não é dívida)</span> : null}
          {summaryTotals.totalForecastCents !== 0 ? <span>Prevista, não devida: {formatCurrencyCentsPtBr(summaryTotals.totalForecastCents)}</span> : null}
          <Link href={pageUrl("entries", 1)} onClick={()=>setActiveTab("entries")} className="font-medium text-primary hover:underline">Ver apurações</Link>
        </p>
      ) : null}
      {/* ABA 1: RESUMO POR PROFISSIONAL */}
      {activeTab === "summary" ? (
        visibility.visible.length === 0 ? (
          <EmptyState
            icon={<Percent className="h-5 w-5" aria-hidden="true" />}
            title={visibility.hidden.length > 0 ? "Nenhum profissional ativo neste recorte" : "Nenhuma apuração de comissão neste período"}
            description="As comissões são geradas atomicamente no fechamento de comandas com serviços realizados."
          />
        ) : (
          <Card className="overflow-hidden">
            <Table aria-label="Resumo por profissional">
              <TableHeader>
                <TableRow>
                  <TableHead>Profissional</TableHead>
                  <TableHead className="lg:hidden" aria-sort={sortDirection==="desc"?"descending":"ascending"}>{sortCommissionButton()} / saldos</TableHead>
                  <TableHead className="hidden lg:table-cell text-right">Serviços</TableHead>
                  <TableHead className="hidden lg:table-cell text-right" title="Base de cálculo registrada no snapshot de cada serviço">Base apurada</TableHead>
                  <TableHead className="hidden lg:table-cell text-right" aria-sort={sortDirection==="desc"?"descending":"ascending"}>{sortCommissionButton()}</TableHead>
                  <TableHead className="hidden lg:table-cell text-right" title="Consumos e demais abatimentos da quinzena; motivo no acerto quinzenal">Descontos</TableHead>
                  <TableHead className="hidden lg:table-cell text-right" title="Parcelas de adiantamentos abatidas ou previstas na quinzena">Adiantamentos</TableHead>
                  <TableHead className="hidden lg:table-cell text-right" title="Apurada mais gorjetas e ajustes quando houver, menos descontos e adiantamentos">Líquido</TableHead>
                  <TableHead className="hidden lg:table-cell w-12 text-right"><span className="sr-only">Ações</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {/* Total do recorte integral, não soma da página de apurações. */}
                <TableRow aria-label={visibility.hidden.length ? "Total exibido" : "Total do período"} className="bg-muted/75 font-semibold">
                  <TableCell colSpan={2} className="lg:hidden">
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <strong>{visibility.hidden.length ? "Total exibido" : "Total do período"}</strong>
                      <span className="text-xs text-muted-foreground">{visibility.visible.reduce((n, p) => n + p.servicesCount, 0).toLocaleString("pt-BR")} serviços</span>
                    </div>
                    <dl className="grid grid-cols-2 gap-x-2 gap-y-1 text-xs sm:grid-cols-3">
                      {[
                        { label: "Base apurada", cents: summaryTotals.totalBaseCents },
                        { label: "Apurada", cents: summaryTotals.totalCommissionNetCents },
                        { label: "Descontos", cents: settlementTotals?.discountCents, color: "text-warning" },
                        { label: "Adiantamentos", cents: settlementTotals?.advanceCents, color: "text-warning" },
                        { label: "Líquido", cents: settlementTotals?.netCents, color: "text-foreground" },
                      ].map(t => <div key={t.label} className="min-w-0">
                        <dt className="font-normal text-muted-foreground">{t.label}</dt>
                        <dd className={cn("tabular-nums break-words", t.color)}>{moneyOrDash(t.cents)}</dd>
                      </div>)}
                    </dl>
                    {settlementTotals?.otherCreditsCents ? <p className="text-xs font-normal text-muted-foreground">Créditos inclusos no líquido: {moneyOrDash(settlementTotals.otherCreditsCents)}</p> : null}
                    {summaryTotals.unconfiguredCount > 0 ? <p className="mt-1 text-xs font-normal text-warning">{summaryTotals.unconfiguredCount} sem regra</p> : null}
                  </TableCell>
                  <TableCell className="hidden lg:table-cell whitespace-nowrap">
                    {visibility.hidden.length ? "Total exibido" : "Total do período"}
                    {summaryTotals.unconfiguredCount > 0 ? <p className="text-[11px] font-normal text-warning">{summaryTotals.unconfiguredCount} sem regra</p> : null}
                  </TableCell>
                  <TableCell className="hidden lg:table-cell text-right tabular-nums">{visibility.visible.reduce((n,p) => n+p.servicesCount,0).toLocaleString("pt-BR")}</TableCell>
                  <TableCell className="hidden lg:table-cell text-right tabular-nums whitespace-nowrap">{formatCurrencyCentsPtBr(summaryTotals.totalBaseCents)}</TableCell>
                  <TableCell className="hidden lg:table-cell text-right tabular-nums whitespace-nowrap">{formatCurrencyCentsPtBr(summaryTotals.totalCommissionNetCents)}</TableCell>
                  <TableCell className="hidden lg:table-cell text-right tabular-nums whitespace-nowrap text-warning">{moneyOrDash(settlementTotals?.discountCents)}</TableCell>
                  <TableCell className="hidden lg:table-cell text-right tabular-nums whitespace-nowrap text-warning">{moneyOrDash(settlementTotals?.advanceCents)}</TableCell>
                  <TableCell className="hidden lg:table-cell text-right tabular-nums whitespace-nowrap font-semibold">{moneyOrDash(settlementTotals?.netCents)}{settlementTotals?.otherCreditsCents ? <p className="text-[11px] font-normal text-muted-foreground" title="Gorjetas e ajustes inclusos no líquido">Créditos: {moneyOrDash(settlementTotals.otherCreditsCents)}</p> : null}</TableCell>
                  <TableCell className="hidden lg:table-cell" />
                </TableRow>
                {sortedProfessionals.map(p=>(
                  <TableRow key={p.professionalProfileId}>
                    <TableCell className="min-w-0 align-top lg:align-middle font-medium">
                      <p className="break-words">{p.professionalName}</p>
                      {!p.isActiveInUnit ? <Badge variant="secondary" className="mt-1">Inativo na unidade</Badge> : null}
                      {p.unconfiguredCount>0?<Badge variant="warning" className="mt-1">{p.unconfiguredCount} sem regra</Badge>:null}
                      <div className="mt-1 space-y-0.5 text-xs text-muted-foreground lg:hidden">
                        <p>{p.servicesCount} serviços</p>
                        <p>Base: {formatCurrencyCentsPtBr(p.grossBaseCents)}</p>
                      </div>
                    </TableCell>
                    <TableCell className="lg:hidden align-top text-xs">
                      <dl className="space-y-1">
                        {[
                          ["Apurada",p.commissionNetCents,"text-foreground"],
                          ["Descontos",discountsOf(p),"text-warning"],
                          ["Adiantamentos",p.settlementSummary?.advanceCents,"text-warning"],
                          ["Líquido",p.settlementSummary?.netCents,"text-foreground"],
                        ].map(([label,cents,tone])=>(
                          <div key={String(label)}>
                            <dt className="text-muted-foreground">{label}</dt>
                            <dd className={cn("font-semibold tabular-nums whitespace-nowrap",String(tone))}>{moneyOrDash(typeof cents === "number" ? cents : undefined)}</dd>
                          </div>
                        ))}
                      </dl>
                      {p.settlementSummary?.otherCreditsCents ? <p className="text-xs text-muted-foreground">Créditos: {moneyOrDash(p.settlementSummary.otherCreditsCents)}</p> : null}
                      <div className="mt-2">{payoutControl(p)}</div>
                    </TableCell>
                    <TableCell className="hidden lg:table-cell text-right tabular-nums">{p.servicesCount}</TableCell>
                    <TableCell className="hidden lg:table-cell text-right tabular-nums whitespace-nowrap">{formatCurrencyCentsPtBr(p.grossBaseCents)}</TableCell>
                    <TableCell className="hidden lg:table-cell text-right tabular-nums whitespace-nowrap font-semibold">{formatCurrencyCentsPtBr(p.commissionNetCents)}</TableCell>
                    <TableCell className="hidden lg:table-cell text-right tabular-nums whitespace-nowrap text-warning">{moneyOrDash(discountsOf(p))}</TableCell>
                    <TableCell className="hidden lg:table-cell text-right tabular-nums whitespace-nowrap text-warning">{moneyOrDash(p.settlementSummary?.advanceCents)}</TableCell>
                    <TableCell className="hidden lg:table-cell text-right tabular-nums whitespace-nowrap font-semibold">{moneyOrDash(p.settlementSummary?.netCents)}{p.settlementSummary?.otherCreditsCents ? <p className="text-[11px] font-normal text-muted-foreground" title="Gorjetas e ajustes inclusos no líquido">Créditos: {moneyOrDash(p.settlementSummary.otherCreditsCents)}</p> : null}</TableCell>
                    <TableCell className="hidden lg:table-cell w-12 text-right">{payoutControl(p)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="px-3 py-2 text-xs text-muted-foreground">
              {settlementTotals ? "Líquido após descontos e parcelas; inclui gorjetas e créditos quando houver. Abatimentos em aberto são estimativas; confira no acerto quinzenal." : "Descontos, adiantamentos e líquido disponíveis para uma quinzena completa, sem filtro de serviço ou status."}
            </p>
          </Card>
        )
      ) : null}

      {/* ABA 2: APURAÇÕES DETALHADAS */}
      {activeTab === "entries" ? (
        report.entries.length === 0 ? (
          <EmptyState
            icon={<ReceiptText className="h-5 w-5" aria-hidden="true" />}
            title="Nenhum lançamento encontrado"
            description="Ajuste o período ou filtros para consultar apurações e ajustes."
          />
        ) : (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                Apurações imutáveis e ajustes compensatórios
              </CardTitle>
              <CardDescription>
                Cada item preserva o snapshot da regra vigente no fechamento da
                comanda.
              </CardDescription>
            </CardHeader>
            {paginationBar("entries")}
            <CardContent className="divide-y divide-border p-0">
              {report.entries.map((e) => (
                <div
                  key={e.id}
                  className="flex flex-col gap-3 px-3 py-2 text-xs sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-foreground">
                        Comanda #{e.commandNumber} · {e.serviceName}
                        {e.quantity > 1 ? ` (${e.quantity}x)` : ""}
                      </span>
                      <Badge variant={entryStatusBadgeVariant(e.status)}>
                        {e.legacyDeclaredPaid ? "Quitado por declaração" : COMMISSION_ENTRY_STATUS_LABELS[e.status]}
                      </Badge>
                      {e.entryKind !== "original" ? (
                        <Badge variant="outline">
                          {COMMISSION_ENTRY_KIND_LABELS[e.entryKind]}
                        </Badge>
                      ) : null}
                      {e.unconfigured ? (
                        <Badge variant="warning">Não configurada</Badge>
                      ) : null}
                    </div>
                    {e.consumer ? (
                      <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                        <span>
                          {e.consumer.kind === "professional_consumption" ? "Consumo de: " : "Cliente: "}
                          <strong className="text-foreground">{e.consumer.name ?? "Não identificado"}</strong>
                        </span>
                        {e.consumer.kind === "professional_consumption" ? (
                          <Badge variant="info">Profissional</Badge>
                        ) : null}
                      </div>
                    ) : null}
                    <p className="text-muted-foreground">
                      Profissional: <strong>{e.professionalName}</strong> ·
                      Data: {e.occurredDate} · Origem:{" "}
                      <strong>
                        {COMMISSION_RULE_SCOPE_LABELS[e.ruleScopeSnapshot]}
                      </strong>{" "}
                      ({describeRuleSnapshot(e)})
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Bruto: {formatCurrencyCentsPtBr(e.grossServiceCents)}
                      {e.itemDiscountCents > 0
                        ? ` · Desc. item: −${formatCurrencyCentsPtBr(e.itemDiscountCents)}`
                        : ""}
                      {e.globalDiscountShareCents > 0
                        ? ` · Rateio desc. global: −${formatCurrencyCentsPtBr(e.globalDiscountShareCents)}`
                        : ""}
                      {e.paymentFeeShareCents > 0
                        ? ` · Rateio taxas: −${formatCurrencyCentsPtBr(e.paymentFeeShareCents)}`
                        : ""}
                      {" · "}
                      <strong>
                        Base: {formatCurrencyCentsPtBr(e.calculationBaseCents)}
                      </strong>
                    </p>
                    {e.forecastCents > 0 ? (
                      <p className="text-[11px] text-info">
                        Reconhecimento no recebimento: já liberada{" "}
                        <strong>{formatCurrencyCentsPtBr(e.dueCents)}</strong> ·
                        prevista{" "}
                        <strong>
                          {formatCurrencyCentsPtBr(e.forecastCents)}
                        </strong>
                      </p>
                    ) : null}
                    {e.reason ? (
                      <p className="text-[11px] text-warning">
                        Motivo: {e.reason}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 flex-row items-center justify-between gap-3 sm:flex-col sm:items-end">
                    <p
                      className={cn(
                        "text-base font-bold",
                        e.commissionCents < 0
                          ? "text-destructive"
                          : e.status === "settled"
                            ? "text-success"
                            : "text-foreground",
                      )}
                    >
                      {e.commissionCents < 0
                        ? "− "
                        : e.entryKind === "adjustment" && e.commissionCents > 0
                          ? "+ "
                          : ""}
                      {formatCurrencyCentsPtBr(Math.abs(e.commissionCents))}
                    </p>
                    {report.canAdjust && e.entryKind === "original" && e.status !== "legacy_pending_reconciliation" && !e.legacyHeldForDeduction ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => openAdjustSheet(e)}
                      >
                        Registrar ajuste
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </CardContent>
            {paginationBar("entries")}
          </Card>
        )
      ) : null}

      {/* ABA 3: GORJETAS SEPARADAS */}
      {activeTab === "tips" ? (
        report.tips.length === 0 ? (
          <EmptyState
            icon={<Sparkles className="h-5 w-5" aria-hidden="true" />}
            title="Nenhuma gorjeta registrada neste período"
            description="Gorjetas adicionadas na comanda aparecem aqui separadas da comissão de serviços."
          />
        ) : (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                Gorjetas separadas por beneficiário
              </CardTitle>
              <CardDescription>
                Valores repassados integralmente ao profissional beneficiário,
                sem incidência de percentual de comissão.
              </CardDescription>
            </CardHeader>
            {paginationBar("tips")}
            <CardContent className="divide-y divide-border p-0">
              {report.tips.map((t) => (
                <div
                  key={t.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                >
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-foreground">
                        Comanda #{t.commandNumber} · {t.description}
                      </span>
                      <Badge
                        variant={
                          t.status === "settled"
                            ? "success"
                            : t.status === "reversed"
                              ? "destructive"
                              : "warning"
                        }
                      >
                        {TIP_ENTRY_STATUS_LABELS[t.status]}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground">
                      Beneficiário: <strong>{t.professionalName}</strong> ·
                      Data: {t.occurredDate}
                      {t.reason ? ` · ${t.reason}` : ""}
                    </p>
                  </div>
                  <span
                    className={cn(
                      "text-sm font-bold",
                      t.amountCents < 0 ? "text-destructive" : "text-foreground",
                    )}
                  >
                    {t.amountCents < 0 ? "− " : ""}
                    {formatCurrencyCentsPtBr(Math.abs(t.amountCents))}
                  </span>
                </div>
              ))}
            </CardContent>
            {paginationBar("tips")}
          </Card>
        )
      ) : null}

      {/* ABA 4: REPASSES MANUAIS REGISTRADOS */}
      {activeTab === "payouts" ? (
        report.payouts.length === 0 ? (
          <EmptyState
            icon={<Coins className="h-5 w-5" aria-hidden="true" />}
            title="Nenhum repasse manual registrado ainda"
            description="Quando a gestão der baixa manual de comissões devidas e gorjetas, o recibo de controle interno ficará aqui."
          />
        ) : (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                Histórico de repasses manuais
              </CardTitle>
              <CardDescription>
                Últimos 100 repasses internos registrados pela gestão (sem transferências bancárias externas).
              </CardDescription>
            </CardHeader>
            <CardContent className="divide-y divide-border p-0">
              {report.payouts.map((pay) => (
                <div
                  key={pay.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 text-xs"
                >
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-foreground">
                        {pay.professionalName}
                      </span>
                      <Badge variant="success">
                        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                        Liquidado
                      </Badge>
                    </div>
                    <p className="text-muted-foreground">
                      Comissões:{" "}
                      {formatCurrencyCentsPtBr(pay.totalCommissionCents)} ·
                      Gorjetas: {formatCurrencyCentsPtBr(pay.totalTipsCents)} ·{" "}
                      {formatDateTimePtBr(pay.paidAt, locationTimezone)}
                      {pay.recordedByName ? ` por ${pay.recordedByName}` : ""}
                    </p>
                    {pay.paymentReference || pay.notes ? (
                      <p className="text-[11px] text-muted-foreground">
                        {pay.paymentReference
                          ? `Ref.: ${pay.paymentReference}`
                          : ""}
                        {pay.paymentReference && pay.notes ? " · " : ""}
                        {pay.notes ?? ""}
                      </p>
                    ) : null}
                  </div>
                  <span className="text-base font-bold text-success">
                    {formatCurrencyCentsPtBr(pay.totalPayoutCents)}
                  </span>
                </div>
              ))}
            </CardContent>
          </Card>
        )
      ) : null}

      {settlementWorkspace &&
      (activeTab === "settlement" || activeTab === "advances") ? (
        <FortnightlySettlementPanel
          key={settlementSelection ? `${settlementSelection.professionalId}:${settlementSelection.fortnightKey}` : "default"}
          initialProfessionalId={settlementSelection?.professionalId}
          initialFortnightKey={settlementSelection?.fortnightKey}
          organizationSlug={organizationSlug}
          locationSlug={locationSlug}
          locationTimezone={locationTimezone}
          todayIso={todayIso ?? report.filters.endDate}
          workspace={settlementWorkspace}
          mode={activeTab}
          canManagePayouts={report.canManagePayouts}
          canAdjust={report.canAdjust}
        />
      ) : null}

      {/* Sheet: Ajuste compensatório */}
      <Sheet
        open={adjustTarget !== null}
        onOpenChange={(o) => {
          if (!o) setAdjustTarget(null);
        }}
        size="sm"
        title="Registrar ajuste compensatório"
        description={
          adjustTarget
            ? `Referência: Comanda #${adjustTarget.commandNumber} · ${adjustTarget.serviceName} (${adjustTarget.professionalName}). O lançamento original permanece intacto.`
            : undefined
        }
      >
        <div className="space-y-4">
          {adjError ? <Alert variant="destructive">{adjError}</Alert> : null}
          <Field label="Natureza do ajuste" htmlFor={adjSignId}>
            <select
              id={adjSignId}
              className={selectClassName}
              value={adjDirection}
              onChange={(e) =>
                setAdjDirection(e.target.value as "credit" | "debit")
              }
            >
              <option value="credit">Acréscimo (+ crédito ao profissional)</option>
              <option value="debit">Desconto (− abatimento compensatório)</option>
            </select>
          </Field>
          <Field label="Valor do ajuste (R$)" htmlFor={adjValId} required>
            <Input
              id={adjValId}
              type="text"
              inputMode="decimal"
              placeholder="10,00"
              value={adjAmount}
              onChange={(e) => setAdjAmount(e.target.value)}
            />
          </Field>
          <Field label="Motivo obrigatório" htmlFor={adjReasonId} required>
            <Input
              id={adjReasonId}
              type="text"
              placeholder="Ex.: Correção de acordo de comissão"
              value={adjReason}
              onChange={(e) => setAdjReason(e.target.value)}
            />
          </Field>
          <Button
            variant="primary"
            size="md"
            className="w-full"
            disabled={pending}
            onClick={handleConfirmAdjustment}
          >
            {pending ? "Registrando..." : "Confirmar ajuste compensatório"}
          </Button>
        </div>
      </Sheet>

      {/* Sheet: Repasse manual */}
      <Sheet
        open={payoutProfId !== null}
        onOpenChange={(o) => {
          if (!o) setPayoutProfId(null);
        }}
        size="md"
        title="Registrar repasse manual"
        description="Baixa de controle interno das comissões devidas e gorjetas selecionadas. Nenhuma transferência bancária externa é executada."
      >
        <div className="space-y-4">
          {payoutPageCount < payoutWholeCount ? (
            <Alert variant="warning">Esta seleção inclui somente {payoutPageCount} de {payoutWholeCount} itens elegíveis no período. Revise os itens e o valor selecionado; não é a baixa integral do saldo.</Alert>
          ) : null}
          {payError ? <Alert variant="destructive">
            <p>{payError}</p>
            <Button type="button" variant="outline" size="sm" disabled={pending}
              onClick={() => { setPayoutProfId(null); router.refresh(); }}>
              Atualizar comissões e selecionar novamente
            </Button>
          </Alert> : null}

          <div className="rounded-[8px] border border-border bg-muted/40 p-3 text-xs space-y-1">
            <div className="flex justify-between">
              <span>Comissões selecionadas ({selectedEntryIds.length}):</span>
              <strong>{formatCurrencyCentsPtBr(selectedCommTotal)}</strong>
            </div>
            <div className="flex justify-between">
              <span>Gorjetas selecionadas ({selectedTipIds.length}):</span>
              <strong>{formatCurrencyCentsPtBr(selectedTipsTotal)}</strong>
            </div>
            <div className="flex justify-between border-t border-border pt-1 text-sm font-bold">
              <span>Total do repasse manual:</span>
              <span className="text-success">
                {formatCurrencyCentsPtBr(selectedPayoutTotal)}
              </span>
            </div>
          </div>

          {payoutCandidateEntries.length > 0 ? (
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-foreground">
                Comissões devidas / ajustes
              </p>
              <div className="max-h-48 space-y-1 overflow-y-auto rounded-[8px] border border-border p-2">
                {payoutCandidateEntries.map((e) => {
                  const checked = selectedEntryIds.includes(e.id);
                  return (
                    <label
                      key={e.id}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 text-xs hover:bg-muted/50"
                    >
                      <span className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(ev) => {
                            setSelectedEntryIds((prev) =>
                              ev.target.checked
                                ? [...prev, e.id]
                                : prev.filter((id) => id !== e.id),
                            );
                          }}
                        />
                        <span>
                          Comanda #{e.commandNumber} · {e.serviceName}
                          {e.entryKind !== "original" ? " (Ajuste)" : ""}
                        </span>
                      </span>
                      <strong>{formatCurrencyCentsPtBr(e.dueCents)}</strong>
                    </label>
                  );
                })}
              </div>
            </div>
          ) : null}

          {payoutCandidateTips.length > 0 ? (
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-foreground">
                Gorjetas a repassar
              </p>
              <div className="max-h-36 space-y-1 overflow-y-auto rounded-[8px] border border-border p-2">
                {payoutCandidateTips.map((t) => {
                  const checked = selectedTipIds.includes(t.id);
                  return (
                    <label
                      key={t.id}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 text-xs hover:bg-muted/50"
                    >
                      <span className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(ev) => {
                            setSelectedTipIds((prev) =>
                              ev.target.checked
                                ? [...prev, t.id]
                                : prev.filter((id) => id !== t.id),
                            );
                          }}
                        />
                        <span>
                          Comanda #{t.commandNumber} · {t.description}
                        </span>
                      </span>
                      <strong>{formatCurrencyCentsPtBr(t.amountCents)}</strong>
                    </label>
                  );
                })}
              </div>
            </div>
          ) : null}

          <Field
            label="Referência interna (opcional)"
            htmlFor={payRefId}
            hint="Ex.: Recibo manual #04 ou PIX conferido"
          >
            <Input
              id={payRefId}
              type="text"
              value={payReference}
              onChange={(e) => setPayReference(e.target.value)}
            />
          </Field>

          <Field label="Observações (opcional)" htmlFor={payNotesId}>
            <Input
              id={payNotesId}
              type="text"
              value={payNotes}
              onChange={(e) => setPayNotes(e.target.value)}
            />
          </Field>

          <Button
            variant="primary"
            size="md"
            className="w-full"
            disabled={pending}
            onClick={handleConfirmPayout}
          >
            {pending ? "Confirmando..." : "Confirmar baixa manual de repasse"}
          </Button>
        </div>
      </Sheet>
    </div>
  );
}

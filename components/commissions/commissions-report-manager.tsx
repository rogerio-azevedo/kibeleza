"use client";

import {
  AlertTriangle,
  CheckCircle2,
  Coins,
  Filter,
  HandCoins,
  Percent,
  ReceiptText,
  SlidersHorizontal,
  Sparkles,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import {
  adjustCommissionEntryAction,
  createCommissionPayoutAction,
} from "@/app/actions/commissions";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
  if (e.unconfigured || e.ruleKindSnapshot === "unconfigured") {
    return "Não configurada";
  }
  if (e.ruleKindSnapshot === "none") {
    return "Sem comissão (0% explícito)";
  }
  if (e.ruleKindSnapshot === "percentage") {
    return formatBpsPercentPtBr(e.rateBpsSnapshot ?? 0);
  }
  return `${formatCurrencyCentsPtBr(e.fixedCentsSnapshot ?? 0)} fixo/un.`;
}

export function CommissionsReportManager({
  organizationSlug,
  locationSlug,
  locationName,
  locationTimezone,
  report,
}: {
  organizationSlug: string;
  locationSlug: string;
  locationName: string;
  locationTimezone: string;
  report: CommissionsReportDTO;
}) {
  const router = useRouter();
  const unitBase = `/app/o/${organizationSlug}/u/${locationSlug}`;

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
    "summary" | "entries" | "tips" | "payouts"
  >("summary");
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
  const [selectedEntryIds, setSelectedEntryIds] = useState<string[]>([]);
  const [selectedTipIds, setSelectedTipIds] = useState<string[]>([]);
  const [payReference, setPayReference] = useState("");
  const [payNotes, setPayNotes] = useState("");
  const [payError, setPayError] = useState<string | null>(null);

  function handleApplyFilters() {
    const params = new URLSearchParams();
    if (startDate) params.set("startDate", startDate);
    if (endDate) params.set("endDate", endDate);
    if (report.mode === "all" && profId) {
      params.set("professionalProfileId", profId);
    }
    if (svcId) params.set("serviceId", svcId);
    if (statusFilter && statusFilter !== "all") {
      params.set("status", statusFilter);
    }
    router.push(`${unitBase}/comissoes?${params.toString()}`);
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

  function openPayoutSheetForProf(professionalProfileId: string) {
    const eligibleEntries = report.entries
      .filter(
        (e) =>
          e.professionalProfileId === professionalProfileId &&
          e.payoutId === null &&
          (e.status === "due" || e.status === "adjusted") &&
          e.dueCents !== 0,
      )
      .map((e) => e.id);
    const eligibleTips = report.tips
      .filter(
        (t) =>
          t.professionalProfileId === professionalProfileId &&
          t.payoutId === null &&
          t.entryKind === "original" &&
          t.status === "due" &&
          t.amountCents > 0,
      )
      .map((t) => t.id);

    setPayoutProfId(professionalProfileId);
    setSelectedEntryIds(eligibleEntries);
    setSelectedTipIds(eligibleTips);
    setPayReference("");
    setPayNotes("");
    setPayError(null);
  }

  const payoutCandidateEntries = payoutProfId
    ? report.entries.filter(
        (e) =>
          e.professionalProfileId === payoutProfId &&
          e.payoutId === null &&
          (e.status === "due" || e.status === "adjusted") &&
          e.dueCents !== 0,
      )
    : [];
  const payoutCandidateTips = payoutProfId
    ? report.tips.filter(
        (t) =>
          t.professionalProfileId === payoutProfId &&
          t.payoutId === null &&
          t.entryKind === "original" &&
          t.status === "due" &&
          t.amountCents > 0,
      )
    : [];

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
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">
              {report.mode === "own"
                ? "Minhas comissões e gorjetas"
                : "Comissões e repasses"}
            </h1>
            <Badge variant={report.mode === "own" ? "info" : "secondary"}>
              {report.mode === "own" ? "Visão própria" : "Visão gerencial"}
            </Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {report.mode === "own"
              ? `Acompanhe seus serviços realizados, comissões apuradas e gorjetas separadas em ${locationName}.`
              : `Apuração transacional por serviço realizado em ${locationName}, com snapshots imutáveis e baixas manuais.`}
          </p>
        </div>

        {report.canManageRules ? (
          <Link
            href={`${unitBase}/servicos`}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-[10px] border border-border bg-card px-4 py-2 text-sm font-semibold text-foreground hover:bg-muted"
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            Configurar regras em Serviços
          </Link>
        ) : null}
      </div>

      {/* Banner explícito da política ativa no salão */}
      <Alert variant="info">
        <div className="space-y-1 text-xs">
          <p>
            <strong>Política ativa neste salão:</strong>{" "}
            {COMMISSION_CALCULATION_BASE_LABELS[report.settings.calculationBase]}
            {" · "}
            {
              COMMISSION_RECOGNITION_POLICY_LABELS[
                report.settings.recognitionPolicy
              ]
            }
          </p>
          <p className="text-muted-foreground">
            Gorjetas são registradas separadamente por beneficiário e nunca
            integram a base de comissão. Repasses são baixas manuais de controle
            interno (nenhuma transferência bancária externa é executada).
          </p>
        </div>
      </Alert>

      {feedback ? (
        <Alert
          variant={feedback.type === "success" ? "success" : "destructive"}
        >
          {feedback.message}
        </Alert>
      ) : null}

      {report.totals.unconfiguredCount > 0 ? (
        <Alert variant="warning">
          Existem <strong>{report.totals.unconfiguredCount}</strong> serviço(s)
          realizado(s) no período sem regra de comissão configurada (marcados
          como &ldquo;Não configurada&rdquo;).
        </Alert>
      ) : null}

      {/* KPIs */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">
              Comissão devida (a repassar)
            </p>
            <p className="mt-1 text-xl font-bold text-warning">
              {formatCurrencyCentsPtBr(report.totals.totalDuePendingCents)}
            </p>
            <p className="text-[11px] text-muted-foreground">
              Pronta para baixa manual
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">
              Comissão prevista (a receber)
            </p>
            <p className="mt-1 text-xl font-bold text-info">
              {formatCurrencyCentsPtBr(report.totals.totalForecastCents)}
            </p>
            <p className="text-[11px] text-muted-foreground">
              Aguardando quitação de parcelas
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">
              Comissão liquidada (repassada)
            </p>
            <p className="mt-1 text-xl font-bold text-success">
              {formatCurrencyCentsPtBr(report.totals.totalSettledCents)}
            </p>
            <p className="text-[11px] text-muted-foreground">
              Base líquida apurada:{" "}
              {formatCurrencyCentsPtBr(report.totals.totalBaseCents)}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">
              Gorjetas separadas (a repassar)
            </p>
            <p className="mt-1 text-xl font-bold text-foreground">
              {formatCurrencyCentsPtBr(report.totals.totalTipsDueCents)}
            </p>
            <p className="text-[11px] text-muted-foreground">
              Já repassadas:{" "}
              {formatCurrencyCentsPtBr(report.totals.totalTipsSettledCents)}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Filtros */}
      <Card>
        <CardContent className="p-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
            <Field label="De" htmlFor={startId}>
              <Input
                id={startId}
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </Field>
            <Field label="Até" htmlFor={endId}>
              <Input
                id={endId}
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </Field>

            {report.mode === "all" ? (
              <Field label="Profissional" htmlFor={profFilterId}>
                <select
                  id={profFilterId}
                  className={selectClassName}
                  value={profId}
                  onChange={(e) => setProfId(e.target.value)}
                >
                  <option value="">Todos</option>
                  {report.professionals.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}

            {report.mode === "all" ? (
              <Field label="Serviço" htmlFor={svcFilterId}>
                <select
                  id={svcFilterId}
                  className={selectClassName}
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

            <Field label="Status" htmlFor={statusFilterId}>
              <select
                id={statusFilterId}
                className={selectClassName}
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

            <div className="flex items-end">
              <Button
                variant="primary"
                size="md"
                className="w-full"
                onClick={handleApplyFilters}
              >
                <Filter className="h-4 w-4" aria-hidden="true" />
                Filtrar
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Abas */}
      <div
        role="tablist"
        aria-label="Seções de comissões"
        className="flex flex-wrap gap-2 border-b border-border pb-2"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "summary"}
          onClick={() => setActiveTab("summary")}
          className={cn(
            "inline-flex min-h-10 items-center gap-2 rounded-[10px] px-3.5 py-2 text-sm font-medium cursor-pointer",
            activeTab === "summary"
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-foreground hover:bg-secondary",
          )}
        >
          <Users className="h-4 w-4" aria-hidden="true" />
          Resumo ({report.byProfessional.length})
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "entries"}
          onClick={() => setActiveTab("entries")}
          className={cn(
            "inline-flex min-h-10 items-center gap-2 rounded-[10px] px-3.5 py-2 text-sm font-medium cursor-pointer",
            activeTab === "entries"
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-foreground hover:bg-secondary",
          )}
        >
          <Percent className="h-4 w-4" aria-hidden="true" />
          Apurações ({report.entries.length})
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "tips"}
          onClick={() => setActiveTab("tips")}
          className={cn(
            "inline-flex min-h-10 items-center gap-2 rounded-[10px] px-3.5 py-2 text-sm font-medium cursor-pointer",
            activeTab === "tips"
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-foreground hover:bg-secondary",
          )}
        >
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          Gorjetas ({report.tips.length})
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "payouts"}
          onClick={() => setActiveTab("payouts")}
          className={cn(
            "inline-flex min-h-10 items-center gap-2 rounded-[10px] px-3.5 py-2 text-sm font-medium cursor-pointer",
            activeTab === "payouts"
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-foreground hover:bg-secondary",
          )}
        >
          <HandCoins className="h-4 w-4" aria-hidden="true" />
          Repasses ({report.payouts.length})
        </button>
      </div>

      {/* ABA 1: RESUMO POR PROFISSIONAL */}
      {activeTab === "summary" ? (
        report.byProfessional.length === 0 ? (
          <EmptyState
            icon={<Percent className="h-5 w-5" aria-hidden="true" />}
            title="Nenhuma apuração de comissão neste período"
            description="As comissões são geradas atomicamente no fechamento de comandas com serviços realizados."
          />
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {report.byProfessional.map((p) => {
              const hasPayable = p.duePendingCents > 0 || p.tipsDueCents > 0;
              return (
                <Card key={p.professionalProfileId}>
                  <CardHeader className="pb-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CardTitle className="text-base">
                        {p.professionalName}
                      </CardTitle>
                      <div className="flex flex-wrap gap-1.5">
                        <Badge variant="outline">
                          {p.servicesCount} serviço(s)
                        </Badge>
                        {p.unconfiguredCount > 0 ? (
                          <Badge variant="warning">
                            <AlertTriangle
                              className="h-3 w-3"
                              aria-hidden="true"
                            />
                            {p.unconfiguredCount} sem regra
                          </Badge>
                        ) : null}
                      </div>
                    </div>
                    <CardDescription>
                      Base líquida apurada:{" "}
                      {formatCurrencyCentsPtBr(p.grossBaseCents)}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className="rounded-[8px] border border-border bg-muted/35 p-2.5">
                        <p className="text-muted-foreground">
                          Comissão devida
                        </p>
                        <p className="mt-0.5 text-sm font-bold text-warning">
                          {formatCurrencyCentsPtBr(p.duePendingCents)}
                        </p>
                      </div>
                      <div className="rounded-[8px] border border-border bg-muted/35 p-2.5">
                        <p className="text-muted-foreground">
                          Prevista (parcelas)
                        </p>
                        <p className="mt-0.5 text-sm font-bold text-info">
                          {formatCurrencyCentsPtBr(p.forecastCents)}
                        </p>
                      </div>
                      <div className="rounded-[8px] border border-border bg-muted/35 p-2.5">
                        <p className="text-muted-foreground">Já liquidada</p>
                        <p className="mt-0.5 text-sm font-bold text-success">
                          {formatCurrencyCentsPtBr(p.settledCents)}
                        </p>
                      </div>
                      <div className="rounded-[8px] border border-border bg-muted/35 p-2.5">
                        <p className="text-muted-foreground">
                          Gorjetas a repassar
                        </p>
                        <p className="mt-0.5 text-sm font-bold text-foreground">
                          {formatCurrencyCentsPtBr(p.tipsDueCents)}
                        </p>
                      </div>
                    </div>

                    {report.canManagePayouts && hasPayable ? (
                      <Button
                        variant="primary"
                        size="md"
                        className="w-full"
                        onClick={() =>
                          openPayoutSheetForProf(p.professionalProfileId)
                        }
                      >
                        <HandCoins className="h-4 w-4" aria-hidden="true" />
                        Registrar repasse manual (
                        {formatCurrencyCentsPtBr(
                          Math.max(0, p.duePendingCents) + p.tipsDueCents,
                        )}
                        )
                      </Button>
                    ) : null}
                  </CardContent>
                </Card>
              );
            })}
          </div>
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
            <CardContent className="divide-y divide-border p-0">
              {report.entries.map((e) => (
                <div
                  key={e.id}
                  className="flex flex-col gap-3 px-5 py-4 text-xs sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-foreground">
                        Comanda #{e.commandNumber} · {e.serviceName}
                        {e.quantity > 1 ? ` (${e.quantity}x)` : ""}
                      </span>
                      <Badge variant={entryStatusBadgeVariant(e.status)}>
                        {COMMISSION_ENTRY_STATUS_LABELS[e.status]}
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
                    {report.canAdjust && e.entryKind === "original" ? (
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
            <CardContent className="divide-y divide-border p-0">
              {report.tips.map((t) => (
                <div
                  key={t.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-xs"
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
                Baixas internas registradas pela gestão (sem transferências
                bancárias externas).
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
          {payError ? <Alert variant="destructive">{payError}</Alert> : null}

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

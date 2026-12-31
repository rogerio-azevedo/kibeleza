"use client";

import {
  AlertTriangle,
  ArrowRight,
  Cake,
  CalendarClock,
  CalendarPlus,
  Check,
  Clock,
  Copy,
  Flame,
  Landmark,
  MessageCircle,
  Percent,
  ReceiptText,
  RefreshCw,
  Sparkles,
  TrendingUp,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import {
  MessageComposerSheet,
  type MessageComposerTarget,
} from "@/components/dashboard/message-composer-sheet";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Sheet } from "@/components/ui/sheet";
import { cn } from "@/lib/cn";
import { formatCurrencyCentsPtBr } from "@/lib/money";
import type {
  BirthdayCustomerDTO,
  InactiveCustomerDTO,
  NewCustomerBriefDTO,
  OverdueServiceReturnDTO,
  UnitHomeDashboardDTO,
} from "@/modules/dashboard/schemas";

function formatShortDatePtBr(iso: string): string {
  const parts = iso.split("-");
  if (parts.length !== 3) return iso;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function formatTodayHeaderPtBr(todayIso: string, tz: string): string {
  try {
    const [y, m, d] = todayIso.split("-").map(Number);
    const dt = new Date(Date.UTC(y!, m! - 1, d!, 15, 0, 0));
    const formatted = new Intl.DateTimeFormat("pt-BR", {
      timeZone: tz,
      weekday: "long",
      day: "numeric",
      month: "long",
    }).format(dt);
    return formatted.charAt(0).toUpperCase() + formatted.slice(1);
  } catch {
    return formatShortDatePtBr(todayIso);
  }
}

function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? fullName;
}

function buildQuickReturnMessage(
  item: OverdueServiceReturnDTO,
  salonName: string,
): string {
  const nome = firstName(item.customerName);
  const when =
    item.daysOverdue > 0
      ? `já faz ${item.daysSince} dias do seu último atendimento de ${item.serviceName}`
      : `já está chegando a hora da manutenção de ${item.serviceName}`;
  return `Oi, ${nome}! Tudo bem? Aqui é do ${salonName}. Passando para lembrar que ${when}. Quer que eu já reserve um horário bom para você?`;
}

function buildQuickReactivationMessage(
  customer: InactiveCustomerDTO,
  salonName: string,
  tier: "30" | "60" | "90",
): string {
  const nome = firstName(customer.fullName);
  const svcPart = customer.lastServiceName
    ? ` (${customer.lastServiceName})`
    : "";
  if (tier === "90") {
    return `Oi, ${nome}! Faz um tempinho que não te vemos aqui no ${salonName} e estamos com saudade! Que tal agendar um horário para voltar a se cuidar${svcPart}?`;
  }
  return `Oi, ${nome}! Tudo bem? Aqui é do ${salonName}. Faz ${customer.daysSince} dias da sua última visita${svcPart} e lembramos de você! Vamos reservar um horário essa semana?`;
}

function buildQuickWelcomeMessage(
  customer: NewCustomerBriefDTO,
  salonName: string,
): string {
  const nome = firstName(customer.fullName);
  return `Oi, ${nome}! Que alegria ter você no ${salonName}! Como foi sua experiência com a gente? Quando quiser agendar o próximo atendimento, é só chamar por aqui.`;
}

function appointmentStatusBadge(
  status: "scheduled" | "confirmed" | "completed",
) {
  if (status === "confirmed") {
    return <Badge variant="success">Confirmado</Badge>;
  }
  if (status === "completed") {
    return <Badge variant="secondary">Concluído</Badge>;
  }
  return <Badge variant="warning">A confirmar</Badge>;
}

export function UnitHomeDashboard({
  organizationSlug,
  locationSlug,
  actorName,
  dashboard,
}: {
  organizationSlug: string;
  locationSlug: string;
  actorName: string;
  dashboard: UnitHomeDashboardDTO;
}) {
  const unitBase = `/app/o/${organizationSlug}/u/${locationSlug}`;

  // Bolinho de aniversariantes (drawer)
  const [birthdaysOpen, setBirthdaysOpen] = useState(false);
  const [birthdayTab, setBirthdayTab] = useState<"today" | "week">(
    dashboard.birthdaysToday.length > 0 ? "today" : "week",
  );

  // Banner flutuante de pendências (fechável temporariamente; reaparece até ser concluído!)
  const [floatingDismissed, setFloatingDismissed] = useState(false);
  const [pendingSheetOpen, setPendingSheetOpen] = useState(false);

  // Composer unificado de mensagem WhatsApp + Gemini
  const [composerTarget, setComposerTarget] =
    useState<MessageComposerTarget | null>(null);

  // Radar de clientes
  const [radarTab, setRadarTab] = useState<"30" | "60" | "90" | "new10">(() => {
    if (dashboard.reactivation.days30Count > 0) return "30";
    if (dashboard.reactivation.days60Count > 0) return "60";
    if (dashboard.reactivation.days90PlusCount > 0) return "90";
    return "new10";
  });
  const [copiedId, setCopiedId] = useState<string | null>(null);

  async function copyMessage(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === key ? null : prev));
      }, 2000);
    } catch {
      // Fallback silencioso
    }
  }

  function openBirthdayComposer(b: BirthdayCustomerDTO) {
    const isAbsentLong =
      b.daysSinceLastVisit !== null && b.daysSinceLastVisit >= 45;
    const badges: string[] = [
      b.daysUntil === 0
        ? `Aniversário hoje (${b.dayMonthLabel})`
        : `Aniversário em ${b.daysUntil}d (${b.dayMonthLabel})`,
    ];
    if (b.daysSinceLastVisit !== null) {
      badges.push(`Última visita há ${b.daysSinceLastVisit} dias`);
    }
    if (b.totalVisits > 0) {
      badges.push(`${b.totalVisits} visita(s) no salão`);
    }
    if (b.lastServiceName) {
      badges.push(`Último serviço: ${b.lastServiceName}`);
    }

    setBirthdaysOpen(false);
    setComposerTarget({
      customerProfileId: b.customerProfileId,
      customerName: b.fullName,
      phoneDisplay: b.phoneDisplay,
      phoneE164: b.phoneE164,
      occasion: "birthday",
      defaultTone: isAbsentLong ? "miss_you" : "warm",
      serviceName: b.lastServiceName,
      daysSinceLastVisit: b.daysSinceLastVisit,
      totalVisits: b.totalVisits,
      contextBadges: badges,
    });
  }

  function openReturnComposer(item: OverdueServiceReturnDTO) {
    const badges = [
      `${item.serviceName} (retorno ${item.suggestedReturnDays}d)`,
      item.daysOverdue > 0
        ? `Venceu há ${item.daysOverdue} dias`
        : item.daysOverdue === 0
          ? "Vence hoje"
          : `Vence em ${Math.abs(item.daysOverdue)} dias`,
    ];
    if (item.totalVisits > 0) {
      badges.push(`${item.totalVisits} visita(s)`);
    }
    setComposerTarget({
      customerProfileId: item.customerProfileId,
      customerName: item.customerName,
      phoneDisplay: item.phoneDisplay,
      phoneE164: item.phoneE164,
      occasion: "overdue_return",
      defaultTone: item.daysOverdue >= 30 ? "miss_you" : "warm",
      serviceName: item.serviceName,
      daysSinceLastVisit: item.daysSince,
      daysOverdue: item.daysOverdue,
      suggestedReturnDays: item.suggestedReturnDays,
      totalVisits: item.totalVisits,
      contextBadges: badges,
    });
  }

  function openReactivationComposer(
    c: InactiveCustomerDTO,
    tier: "30" | "60" | "90",
  ) {
    const badges = [`Sem retorno há ${c.daysSince} dias`];
    if (c.lastServiceName) badges.push(`Último: ${c.lastServiceName}`);
    if (c.totalVisits > 0) badges.push(`${c.totalVisits} visita(s)`);
    setComposerTarget({
      customerProfileId: c.customerProfileId,
      customerName: c.fullName,
      phoneDisplay: c.phoneDisplay,
      phoneE164: c.phoneE164,
      occasion: "reactivation",
      defaultTone: tier === "30" ? "warm" : "miss_you",
      serviceName: c.lastServiceName,
      daysSinceLastVisit: c.daysSince,
      totalVisits: c.totalVisits,
      contextBadges: badges,
    });
  }

  function openWelcomeComposer(c: NewCustomerBriefDTO) {
    const badges = [
      c.daysAgo === 0 ? "Cadastrada hoje" : `Cadastrada há ${c.daysAgo}d`,
    ];
    if (c.lastServiceName) badges.push(`Serviço: ${c.lastServiceName}`);
    setComposerTarget({
      customerProfileId: c.customerProfileId,
      customerName: c.fullName,
      phoneDisplay: c.phoneDisplay,
      phoneE164: c.phoneE164,
      occasion: "welcome",
      defaultTone: "warm",
      serviceName: c.lastServiceName,
      daysSinceLastVisit: c.daysAgo,
      totalVisits: c.totalVisits,
      contextBadges: badges,
    });
  }

  const todayHeader = formatTodayHeaderPtBr(
    dashboard.todayIso,
    dashboard.locationTimezone,
  );
  const greetingName = firstName(actorName);

  // =========================================================================
  // VISÃO PROFISSIONAL (enxuta: meu dia + próprias comissões se autorizadas)
  // =========================================================================
  if (dashboard.viewMode === "professional") {
    const profDay = dashboard.professionalDay;
    const appts = profDay?.todayAppointments ?? [];

    return (
      <div className="space-y-6">
        <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {todayHeader}
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
              Olá, {greetingName}
            </h1>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              href={`${unitBase}/agenda`}
              className={buttonVariants({ variant: "primary", size: "md" })}
            >
              <CalendarClock className="h-4 w-4" aria-hidden="true" />
              Minha agenda
            </Link>
            {dashboard.capabilities.canViewOwnCommissions ? (
              <Link
                href={`${unitBase}/comissoes`}
                className={buttonVariants({ variant: "outline", size: "md" })}
              >
                <Percent className="h-4 w-4" aria-hidden="true" />
                Minhas comissões
              </Link>
            ) : null}
          </div>
        </header>

        <div className="grid gap-3 sm:grid-cols-3">
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">
                Atendimentos hoje
              </p>
              <p className="mt-1 text-2xl font-bold text-foreground">
                {appts.length}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {dashboard.pulse.appointmentsTodayCompleted} concluído(s) ·{" "}
                {dashboard.pulse.appointmentsTodayConfirmed} confirmado(s)
              </p>
            </CardContent>
          </Card>

          {dashboard.capabilities.canViewOwnCommissions && profDay ? (
            <>
              <Card>
                <CardContent className="p-4">
                  <p className="text-xs text-muted-foreground">
                    Comissão a receber
                  </p>
                  <p className="mt-1 text-2xl font-bold text-primary">
                    {formatCurrencyCentsPtBr(
                      profDay.ownCommissionsDueCents ?? 0,
                    )}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    Prevista:{" "}
                    {formatCurrencyCentsPtBr(
                      profDay.ownCommissionsForecastCents ?? 0,
                    )}
                  </p>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-4">
                  <p className="text-xs text-muted-foreground">
                    Gorjetas a repassar
                  </p>
                  <p className="mt-1 text-2xl font-bold text-success">
                    {formatCurrencyCentsPtBr(profDay.ownTipsDueCents ?? 0)}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    Registradas separadamente
                  </p>
                </CardContent>
              </Card>
            </>
          ) : null}
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Seus horários de hoje</CardTitle>
            <CardDescription>
              Lista direta dos seus atendimentos agendados em{" "}
              {dashboard.locationName}.
            </CardDescription>
          </CardHeader>
          <CardContent className="divide-y divide-border p-0">
            {appts.length === 0 ? (
              <p className="px-5 py-6 text-sm text-muted-foreground">
                Nenhum atendimento agendado para hoje até o momento.
              </p>
            ) : (
              appts.map((a) => (
                <div
                  key={a.appointmentId}
                  className="flex items-center justify-between gap-2 px-5 py-3.5 text-sm"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <span className="inline-flex min-w-14 shrink-0 justify-center rounded-[8px] bg-secondary px-2 py-1 text-xs font-bold text-foreground">
                      {a.startTimeLabel}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-foreground">
                        {a.customerName}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {a.serviceName}
                      </p>
                    </div>
                  </div>
                  <div className="shrink-0">
                    {appointmentStatusBadge(a.status)}
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  // =========================================================================
  // VISÃO RECEPÇÃO & GESTÃO ("ALÔ, TEM DINHEIRO AQUI!")
  // =========================================================================
  const prevCmdCount = dashboard.alerts.previousDayOpenCommands.length;
  const prevCmdTotalCents = dashboard.alerts.previousDayOpenCommands.reduce(
    (acc, c) => acc + c.netTotalCents,
    0,
  );
  const unbilledCount = dashboard.alerts.completedTodayWithoutCommand.length;
  const totalPendingAlerts = prevCmdCount + unbilledCount;

  const birthdaysTodayCount = dashboard.birthdaysToday.length;
  const birthdaysWeekCount = dashboard.birthdaysNext7Days.length;
  const displayedBirthdays =
    birthdayTab === "today"
      ? dashboard.birthdaysToday
      : dashboard.birthdaysNext7Days;

  const radarInactiveList: InactiveCustomerDTO[] =
    radarTab === "30"
      ? dashboard.reactivation.days30
      : radarTab === "60"
        ? dashboard.reactivation.days60
        : dashboard.reactivation.days90Plus;

  return (
    <div className="space-y-6 pb-20 sm:pb-6">
      {/* Cabeçalho limpo com Bolinho 🎂 de aniversariantes + Caixa + CTAs */}
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            {todayHeader}
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
            Olá, {greetingName}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Chip discreto de pendências caso a recepcionista tenha fechado o banner flutuante */}
          {totalPendingAlerts > 0 && floatingDismissed ? (
            <button
              type="button"
              onClick={() => setPendingSheetOpen(true)}
              className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-[10px] border border-destructive/35 bg-destructive/10 px-3 py-1.5 text-xs font-semibold text-destructive transition-colors hover:bg-destructive/15"
            >
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              {totalPendingAlerts} pendência{totalPendingAlerts > 1 ? "s" : ""}
            </button>
          ) : null}

          {/* BOLINHO 🎂 DE ANIVERSARIANTES COM BADGE DE NOTIFICAÇÃO */}
          {dashboard.capabilities.canViewClients ? (
            <button
              type="button"
              onClick={() => {
                setBirthdayTab(birthdaysTodayCount > 0 ? "today" : "week");
                setBirthdaysOpen(true);
              }}
              aria-label={
                birthdaysTodayCount > 0
                  ? `Aniversariantes: ${birthdaysTodayCount} hoje`
                  : `Aniversariantes: ${birthdaysWeekCount} nos próximos 7 dias`
              }
              title={
                birthdaysTodayCount > 0
                  ? `${birthdaysTodayCount} aniversariante(s) hoje`
                  : `${birthdaysWeekCount} aniversariante(s) nos próximos 7 dias`
              }
              className={cn(
                "relative inline-flex min-h-10 min-w-10 cursor-pointer items-center justify-center rounded-[10px] border px-2.5 transition-colors",
                birthdaysTodayCount > 0
                  ? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15"
                  : "border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <Cake className="h-4 w-4" aria-hidden="true" />
              {birthdaysTodayCount > 0 ? (
                <span className="absolute -right-1.5 -top-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-bold leading-none text-primary-foreground shadow-xs">
                  {birthdaysTodayCount}
                </span>
              ) : birthdaysWeekCount > 0 ? (
                <span className="absolute -right-1.5 -top-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-secondary px-1 text-[10px] font-bold leading-none text-foreground ring-1 ring-border">
                  {birthdaysWeekCount}
                </span>
              ) : null}
            </button>
          ) : null}

          {dashboard.alerts.cashSession.checked ? (
            <Link
              href={`${unitBase}/caixa`}
              className={cn(
                "inline-flex min-h-10 items-center gap-1.5 rounded-[10px] border px-3 py-1.5 text-xs font-semibold transition-colors",
                dashboard.alerts.cashSession.isOpen
                  ? "border-success/30 bg-success/10 text-success hover:bg-success/15"
                  : "border-warning/40 bg-warning/10 text-warning hover:bg-warning/20",
              )}
            >
              <Landmark className="h-3.5 w-3.5" aria-hidden="true" />
              {dashboard.alerts.cashSession.isOpen
                ? "Caixa aberto"
                : "Caixa fechado · Abrir"}
            </Link>
          ) : null}

          {dashboard.capabilities.canSchedule ? (
            <Link
              href={`${unitBase}/agenda`}
              className={buttonVariants({ variant: "primary", size: "md" })}
            >
              <CalendarPlus className="h-4 w-4" aria-hidden="true" />
              Novo agendamento
            </Link>
          ) : null}

          {dashboard.capabilities.canManageCommands ? (
            <Link
              href={`${unitBase}/comandas`}
              className={buttonVariants({ variant: "outline", size: "md" })}
            >
              <ReceiptText className="h-4 w-4" aria-hidden="true" />
              Nova comanda
            </Link>
          ) : null}
        </div>
      </header>

      {/* FAIXA EXECUTIVA (SOMENTE GESTOR / PROPRIETÁRIO — NUNCA EXIBIDA PARA RECEPÇÃO) */}
      {dashboard.executiveFinance || dashboard.executiveCommissions ? (
        <section
          aria-label="Resumo financeiro gerencial"
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
        >
          {dashboard.executiveFinance ? (
            <>
              <Link
                href={`${unitBase}/caixa`}
                className="group rounded-[14px] border border-border bg-card p-4 transition-colors hover:border-primary/40"
              >
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>Vendas líquidas hoje</span>
                  <TrendingUp
                    className="h-4 w-4 shrink-0 text-primary"
                    aria-hidden="true"
                  />
                </div>
                <p className="mt-1.5 text-2xl font-bold text-foreground">
                  {formatCurrencyCentsPtBr(
                    dashboard.executiveFinance.todayNetSalesCents,
                  )}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Mês atual:{" "}
                  <strong className="text-foreground">
                    {formatCurrencyCentsPtBr(
                      dashboard.executiveFinance.monthNetSalesCents,
                    )}
                  </strong>
                </p>
              </Link>

              <Link
                href={`${unitBase}/caixa`}
                className="group rounded-[14px] border border-border bg-card p-4 transition-colors hover:border-primary/40"
              >
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>A receber em aberto</span>
                  <Landmark
                    className="h-4 w-4 shrink-0 text-info"
                    aria-hidden="true"
                  />
                </div>
                <p className="mt-1.5 text-2xl font-bold text-info">
                  {formatCurrencyCentsPtBr(
                    dashboard.executiveFinance.openReceivablesNetCents,
                  )}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Vence em 7 dias:{" "}
                  {formatCurrencyCentsPtBr(
                    dashboard.executiveFinance.receivablesDueNext7DaysCents,
                  )}
                </p>
              </Link>
            </>
          ) : null}

          {dashboard.executiveCommissions ? (
            <>
              <Link
                href={`${unitBase}/comissoes`}
                className="group rounded-[14px] border border-border bg-card p-4 transition-colors hover:border-primary/40"
              >
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>Comissões devidas</span>
                  <Percent
                    className="h-4 w-4 shrink-0 text-warning"
                    aria-hidden="true"
                  />
                </div>
                <p className="mt-1.5 text-2xl font-bold text-warning">
                  {formatCurrencyCentsPtBr(
                    dashboard.executiveCommissions.commissionsDuePendingCents,
                  )}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Previstas:{" "}
                  {formatCurrencyCentsPtBr(
                    dashboard.executiveCommissions.commissionsForecastCents,
                  )}
                </p>
              </Link>

              <Link
                href={`${unitBase}/comissoes`}
                className="group rounded-[14px] border border-border bg-card p-4 transition-colors hover:border-primary/40"
              >
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>Gorjetas a repassar</span>
                  <Sparkles
                    className="h-4 w-4 shrink-0 text-success"
                    aria-hidden="true"
                  />
                </div>
                <p className="mt-1.5 text-2xl font-bold text-foreground">
                  {formatCurrencyCentsPtBr(
                    dashboard.executiveCommissions.tipsDuePendingCents,
                  )}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Separadas da comissão
                </p>
              </Link>
            </>
          ) : null}
        </section>
      ) : null}

      {/* PULSO DO DIA E DA BASE — LOGO NA PRIMEIRA DOBRA! */}
      <section
        aria-label="Indicadores comerciais do dia"
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
      >
        <Card className="border-primary/25 bg-primary/[0.03]">
          <CardContent className="p-4">
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>Oportunidades para chamar hoje</span>
              <Flame
                className="h-4 w-4 shrink-0 text-primary"
                aria-hidden="true"
              />
            </div>
            <p className="mt-1.5 text-2xl font-bold text-primary">
              {dashboard.pulse.opportunitiesTodayCount}
            </p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {birthdaysTodayCount > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setBirthdayTab("today");
                    setBirthdaysOpen(true);
                  }}
                  className="cursor-pointer font-semibold text-primary hover:underline"
                >
                  {birthdaysTodayCount} aniversariante(s)
                </button>
              ) : (
                "0 aniversariante"
              )}
              {" · "}
              {dashboard.overdueReturnsTotalCount} manutenção(ões)
              {dashboard.pulse.potentialReturnRevenueCents > 0
                ? ` (~${formatCurrencyCentsPtBr(dashboard.pulse.potentialReturnRevenueCents)})`
                : ""}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>Agenda de hoje</span>
              <CalendarClock
                className="h-4 w-4 shrink-0 text-primary"
                aria-hidden="true"
              />
            </div>
            <p className="mt-1.5 text-2xl font-bold text-foreground">
              {dashboard.pulse.appointmentsTodayTotal}
            </p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {dashboard.pulse.appointmentsTodayPending > 0 ? (
                <strong className="text-warning">
                  {dashboard.pulse.appointmentsTodayPending} a confirmar
                </strong>
              ) : (
                "Tudo confirmado"
              )}
              {" · "}
              {dashboard.pulse.appointmentsTodayCompleted} concluído(s)
            </p>
          </CardContent>
        </Card>

        <Link
          href={`${unitBase}/clientes`}
          className="rounded-[14px] border border-border bg-card p-4 transition-colors hover:border-primary/40"
        >
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>Clientes cadastradas</span>
            <Users
              className="h-4 w-4 shrink-0 text-primary"
              aria-hidden="true"
            />
          </div>
          <p className="mt-1.5 text-2xl font-bold text-foreground">
            {dashboard.pulse.totalActiveCustomersCount}
          </p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            Base ativa do salão · ver todas →
          </p>
        </Link>

        <button
          type="button"
          onClick={() => setRadarTab("new10")}
          className="flex cursor-pointer flex-col justify-start rounded-[14px] border border-border bg-card p-4 text-left transition-colors hover:border-primary/40"
        >
          <div className="flex w-full items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>Novas clientes (10 dias)</span>
            <UserPlus
              className="h-4 w-4 shrink-0 text-success"
              aria-hidden="true"
            />
          </div>
          <p className="mt-1.5 text-2xl font-bold text-success">
            {dashboard.pulse.newCustomersLast10DaysCount}
          </p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            Chame para garantir a 2ª visita
          </p>
        </button>
      </section>

      {/* ÁREA NOBRE DE VENDAS E RETENÇÃO: 2 COLUNAS */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* COLUNA ESQUERDA (7/12): MANUTENÇÕES E RETORNOS VENCIDOS POR SERVIÇO */}
        <div className="min-w-0 space-y-6 lg:col-span-7">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <RefreshCw
                      className="h-4 w-4 text-primary"
                      aria-hidden="true"
                    />
                    Manutenções e retornos na hora certa
                  </CardTitle>
                  <CardDescription>
                    Clientes que atingiram o prazo sugerido de retorno e ainda
                    não têm novo agendamento marcado.
                  </CardDescription>
                </div>
                {dashboard.pulse.potentialReturnRevenueCents > 0 ? (
                  <Badge variant="success">
                    Potencial:{" "}
                    {formatCurrencyCentsPtBr(
                      dashboard.pulse.potentialReturnRevenueCents,
                    )}
                  </Badge>
                ) : null}
              </div>
            </CardHeader>
            <CardContent className="p-0">
              {dashboard.overdueReturns.length === 0 ? (
                <div className="space-y-2 px-5 py-6 text-sm text-muted-foreground">
                  <p>
                    {dashboard.hasServicesWithReturnConfigured
                      ? "Nenhuma cliente com manutenção vencida sem agendamento futuro no momento."
                      : "Nenhum serviço ainda possui prazo de retorno sugerido configurado."}
                  </p>
                  {!dashboard.hasServicesWithReturnConfigured &&
                  dashboard.capabilities.canManageServices ? (
                    <Link
                      href={`${unitBase}/servicos`}
                      className={buttonVariants({
                        variant: "outline",
                        size: "sm",
                      })}
                    >
                      Configurar retorno sugerido em Serviços →
                    </Link>
                  ) : null}
                </div>
              ) : (
                <div className="divide-y divide-border">
                  {dashboard.overdueReturns.map((item) => {
                    const copyKey = `ret:${item.customerProfileId}:${item.serviceId}`;
                    const statusBadge =
                      item.daysOverdue > 0 ? (
                        <Badge variant="warning">
                          Venceu há {item.daysOverdue}d
                        </Badge>
                      ) : item.daysOverdue === 0 ? (
                        <Badge variant="info">Vence hoje</Badge>
                      ) : (
                        <Badge variant="outline">
                          Vence em {Math.abs(item.daysOverdue)}d
                        </Badge>
                      );

                    return (
                      <div
                        key={copyKey}
                        className="flex flex-col gap-3 px-5 py-3.5 text-xs sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link
                              href={`${unitBase}/clientes/${item.customerProfileId}`}
                              className="text-sm font-semibold text-foreground hover:text-primary hover:underline"
                            >
                              {item.customerName}
                            </Link>
                            <Badge variant="secondary">
                              {item.serviceName} ({item.suggestedReturnDays}d)
                            </Badge>
                            {statusBadge}
                          </div>
                          <p className="text-muted-foreground">
                            {item.phoneDisplay} · Última vez:{" "}
                            {formatShortDatePtBr(item.lastVisitDateIso)} (há{" "}
                            {item.daysSince} dias)
                            {item.estimatedPriceCents !== null
                              ? ` · ~${formatCurrencyCentsPtBr(item.estimatedPriceCents)}`
                              : ""}
                          </p>
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => openReturnComposer(item)}
                            className="border-success/35 text-success hover:bg-success/10"
                          >
                            <MessageCircle
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            WhatsApp
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Copiar mensagem para ${item.customerName}`}
                            title="Copiar mensagem rápida"
                            onClick={() =>
                              copyMessage(
                                copyKey,
                                buildQuickReturnMessage(
                                  item,
                                  dashboard.organizationName,
                                ),
                              )
                            }
                          >
                            {copiedId === copyKey ? (
                              <Check
                                className="h-3.5 w-3.5 text-success"
                                aria-hidden="true"
                              />
                            ) : (
                              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </Button>
                          {dashboard.capabilities.canSchedule ? (
                            <Link
                              href={`${unitBase}/agenda`}
                              className={buttonVariants({
                                variant: "primary",
                                size: "sm",
                              })}
                            >
                              Agendar
                            </Link>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* COLUNA DIREITA (5/12): RADAR DE REATIVAÇÃO (30 / 60 / 90+ DIAS) + AGENDA DE HOJE */}
        <div className="min-w-0 space-y-6 lg:col-span-5">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Users className="h-4 w-4 text-primary" aria-hidden="true" />
                Radar de clientes (reativação e novos)
              </CardTitle>
              <CardDescription>
                Clientes sem agendamento futuro marcadas pelo tempo desde a
                última visita.
              </CardDescription>

              <div
                role="tablist"
                aria-label="Faixas de reativação de clientes"
                className="flex flex-wrap gap-1.5 pt-2"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={radarTab === "30"}
                  onClick={() => setRadarTab("30")}
                  className={cn(
                    "min-h-9 cursor-pointer whitespace-nowrap rounded-[8px] px-2.5 text-xs font-semibold transition-colors",
                    radarTab === "30"
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-foreground hover:bg-secondary",
                  )}
                >
                  30+ dias ({dashboard.reactivation.days30Count})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={radarTab === "60"}
                  onClick={() => setRadarTab("60")}
                  className={cn(
                    "min-h-9 cursor-pointer whitespace-nowrap rounded-[8px] px-2.5 text-xs font-semibold transition-colors",
                    radarTab === "60"
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-foreground hover:bg-secondary",
                  )}
                >
                  60+ dias ({dashboard.reactivation.days60Count})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={radarTab === "90"}
                  onClick={() => setRadarTab("90")}
                  className={cn(
                    "min-h-9 cursor-pointer whitespace-nowrap rounded-[8px] px-2.5 text-xs font-semibold transition-colors",
                    radarTab === "90"
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-foreground hover:bg-secondary",
                  )}
                >
                  90+ dias ({dashboard.reactivation.days90PlusCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={radarTab === "new10"}
                  onClick={() => setRadarTab("new10")}
                  className={cn(
                    "min-h-9 cursor-pointer whitespace-nowrap rounded-[8px] px-2.5 text-xs font-semibold transition-colors",
                    radarTab === "new10"
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-foreground hover:bg-secondary",
                  )}
                >
                  Novos 10d ({dashboard.pulse.newCustomersLast10DaysCount})
                </button>
              </div>
            </CardHeader>

            <CardContent className="p-0">
              {radarTab === "new10" ? (
                dashboard.newCustomersLast10Days.length === 0 ? (
                  <p className="px-5 py-6 text-sm text-muted-foreground">
                    Nenhuma cliente nova cadastrada nos últimos 10 dias.
                  </p>
                ) : (
                  <div className="divide-y divide-border">
                    {dashboard.newCustomersLast10Days.map((c) => {
                      const copyKey = `new:${c.customerProfileId}`;
                      return (
                        <div
                          key={copyKey}
                          className="flex flex-col gap-2 px-5 py-3 text-xs sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Link
                                href={`${unitBase}/clientes/${c.customerProfileId}`}
                                className="text-sm font-semibold text-foreground hover:text-primary hover:underline"
                              >
                                {c.fullName}
                              </Link>
                              <Badge variant="success">
                                {c.daysAgo === 0 ? "Hoje" : `Há ${c.daysAgo}d`}
                              </Badge>
                            </div>
                            <p className="text-muted-foreground">
                              {c.phoneDisplay}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => openWelcomeComposer(c)}
                              className="border-success/35 text-success hover:bg-success/10"
                            >
                              <MessageCircle
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              WhatsApp
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`Copiar boas-vindas para ${c.fullName}`}
                              onClick={() =>
                                copyMessage(
                                  copyKey,
                                  buildQuickWelcomeMessage(
                                    c,
                                    dashboard.organizationName,
                                  ),
                                )
                              }
                            >
                              {copiedId === copyKey ? (
                                <Check
                                  className="h-3.5 w-3.5 text-success"
                                  aria-hidden="true"
                                />
                              ) : (
                                <Copy
                                  className="h-3.5 w-3.5"
                                  aria-hidden="true"
                                />
                              )}
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              ) : radarInactiveList.length === 0 ? (
                <p className="px-5 py-6 text-sm text-muted-foreground">
                  Nenhuma cliente nesta faixa sem agendamento futuro.
                </p>
              ) : (
                <div className="divide-y divide-border">
                  {radarInactiveList.map((c) => {
                    const copyKey = `inact:${radarTab}:${c.customerProfileId}`;
                    return (
                      <div
                        key={copyKey}
                        className="flex flex-col gap-2 px-5 py-3 text-xs sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link
                              href={`${unitBase}/clientes/${c.customerProfileId}`}
                              className="text-sm font-semibold text-foreground hover:text-primary hover:underline"
                            >
                              {c.fullName}
                            </Link>
                            <Badge
                              variant={
                                radarTab === "90"
                                  ? "destructive"
                                  : radarTab === "60"
                                    ? "warning"
                                    : "secondary"
                              }
                            >
                              Há {c.daysSince} dias
                            </Badge>
                          </div>
                          <p className="text-muted-foreground">
                            {c.phoneDisplay}
                            {c.lastServiceName
                              ? ` · Último: ${c.lastServiceName}`
                              : ""}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => openReactivationComposer(c, radarTab)}
                            className="border-success/35 text-success hover:bg-success/10"
                          >
                            <MessageCircle
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            WhatsApp
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Copiar mensagem para ${c.fullName}`}
                            onClick={() =>
                              copyMessage(
                                copyKey,
                                buildQuickReactivationMessage(
                                  c,
                                  dashboard.organizationName,
                                  radarTab,
                                ),
                              )
                            }
                          >
                            {copiedId === copyKey ? (
                              <Check
                                className="h-3.5 w-3.5 text-success"
                                aria-hidden="true"
                              />
                            ) : (
                              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          {/* PRÓXIMOS HORÁRIOS DE HOJE (COMPACTO) */}
          <Card>
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Clock className="h-4 w-4 text-primary" aria-hidden="true" />
                  Agenda de hoje ({dashboard.pulse.appointmentsTodayTotal})
                </CardTitle>
                <Link
                  href={`${unitBase}/agenda`}
                  className="shrink-0 whitespace-nowrap text-xs font-semibold text-primary hover:underline"
                >
                  Ver agenda →
                </Link>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              {dashboard.todaySchedule.length === 0 ? (
                <p className="px-5 py-5 text-sm text-muted-foreground">
                  Nenhum horário agendado para hoje nesta unidade.
                </p>
              ) : (
                <div className="divide-y divide-border">
                  {dashboard.todaySchedule.map((a) => (
                    <div
                      key={a.appointmentId}
                      className="flex items-center justify-between gap-2 px-5 py-2.5 text-xs"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <span className="inline-flex min-w-12 shrink-0 justify-center rounded-[6px] bg-secondary px-1.5 py-0.5 font-bold text-foreground">
                          {a.startTimeLabel}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-semibold text-foreground">
                            {a.customerName}
                          </p>
                          <p className="truncate text-muted-foreground">
                            {a.serviceName} · {a.professionalName}
                          </p>
                        </div>
                      </div>
                      <div className="shrink-0">
                        {appointmentStatusBadge(a.status)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      {/* BANNER FLUTUANTE FECHÁVEL: COMANDAS ABERTAS (ÚLTIMOS 30 DIAS) + EVENTUAL PENDÊNCIA */}
      {totalPendingAlerts > 0 && !floatingDismissed ? (
        <aside
          role="region"
          aria-label="Alerta flutuante de pendências financeiras"
          className="fixed bottom-4 left-4 right-4 z-40 sm:left-auto sm:right-6 sm:w-[400px]"
        >
          <div className="flex items-start gap-3 rounded-[14px] border border-destructive/35 bg-card p-3.5 shadow-lg ring-1 ring-destructive/15">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1 space-y-1 text-xs">
              <p className="font-semibold text-foreground">
                {prevCmdCount > 0
                  ? `${prevCmdCount} comanda${prevCmdCount > 1 ? "s" : ""} aberta${prevCmdCount > 1 ? "s" : ""} (últimos 30 dias)`
                  : `${unbilledCount} atendimento${unbilledCount > 1 ? "s" : ""} concluído${unbilledCount > 1 ? "s" : ""} sem comanda`}
              </p>
              <p className="text-muted-foreground">
                {prevCmdCount > 0 ? (
                  <>
                    Total em aberto:{" "}
                    <strong className="text-destructive">
                      {formatCurrencyCentsPtBr(prevCmdTotalCents)}
                    </strong>
                    {unbilledCount > 0
                      ? ` · +${unbilledCount} serviço concluído sem comanda`
                      : ""}
                  </>
                ) : (
                  "Serviço já marcado como concluído aguardando faturamento."
                )}
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => setPendingSheetOpen(true)}
                >
                  Ver pendências
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
                <button
                  type="button"
                  onClick={() => setFloatingDismissed(true)}
                  className="cursor-pointer text-[11px] font-medium text-muted-foreground hover:text-foreground"
                >
                  Lembrar depois
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setFloatingDismissed(true)}
              aria-label="Fechar alerta flutuante temporariamente"
              className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </aside>
      ) : null}

      {/* SHEET DO BOLINHO 🎂: ANIVERSARIANTES (HOJE / PRÓX. 7 DIAS) COM BOTÃO DE WHATSAPP + IA */}
      <Sheet
        open={birthdaysOpen}
        onOpenChange={setBirthdaysOpen}
        size="md"
        title="Aniversariantes do salão"
        description="Envie parabéns personalizados pelo WhatsApp usando o histórico real da cliente."
      >
        <div className="space-y-4">
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => setBirthdayTab("today")}
              className={cn(
                "min-h-9 cursor-pointer whitespace-nowrap rounded-[8px] px-3 text-xs font-semibold transition-colors",
                birthdayTab === "today"
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-foreground hover:bg-secondary",
              )}
            >
              Hoje ({birthdaysTodayCount})
            </button>
            <button
              type="button"
              onClick={() => setBirthdayTab("week")}
              className={cn(
                "min-h-9 cursor-pointer whitespace-nowrap rounded-[8px] px-3 text-xs font-semibold transition-colors",
                birthdayTab === "week"
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-foreground hover:bg-secondary",
              )}
            >
              Próximos 7 dias ({birthdaysWeekCount})
            </button>
          </div>

          {displayedBirthdays.length === 0 ? (
            <p className="rounded-[10px] border border-border bg-muted/30 px-4 py-6 text-sm text-muted-foreground">
              {birthdayTab === "today"
                ? "Nenhuma cliente cadastrada faz aniversário hoje."
                : "Nenhuma aniversariante nos próximos 7 dias."}
            </p>
          ) : (
            <div className="space-y-3">
              {displayedBirthdays.map((b) => {
                const isAbsentLong =
                  b.daysSinceLastVisit !== null && b.daysSinceLastVisit >= 45;
                return (
                  <div
                    key={b.customerProfileId}
                    className="space-y-2.5 rounded-[12px] border border-border bg-card p-3.5 text-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link
                            href={`${unitBase}/clientes/${b.customerProfileId}`}
                            onClick={() => setBirthdaysOpen(false)}
                            className="text-sm font-semibold text-foreground hover:text-primary hover:underline"
                          >
                            {b.fullName}
                          </Link>
                          <Badge
                            variant={b.daysUntil === 0 ? "success" : "info"}
                          >
                            {b.daysUntil === 0
                              ? `Hoje · ${b.dayMonthLabel}`
                              : `Em ${b.daysUntil}d · ${b.dayMonthLabel}`}
                          </Badge>
                          {isAbsentLong ? (
                            <Badge variant="warning">
                              Sumida há {b.daysSinceLastVisit}d — ótimo gancho!
                            </Badge>
                          ) : b.totalVisits >= 2 ? (
                            <Badge variant="secondary">
                              Cliente fiel ({b.totalVisits} visitas)
                            </Badge>
                          ) : null}
                        </div>
                        <p className="text-muted-foreground">
                          {b.phoneDisplay}
                          {b.lastVisitDateIso
                            ? ` · Última visita: ${formatShortDatePtBr(b.lastVisitDateIso)}`
                            : " · Ainda sem visita concluída"}
                          {b.lastServiceName ? ` (${b.lastServiceName})` : ""}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => openBirthdayComposer(b)}
                        className="bg-success text-white hover:bg-success/90"
                      >
                        <MessageCircle
                          className="h-3.5 w-3.5"
                          aria-hidden="true"
                        />
                        {dashboard.aiSuggestionsConfigured
                          ? "Mensagem IA + WhatsApp"
                          : "WhatsApp personalizado"}
                      </Button>
                      {dashboard.capabilities.canSchedule ? (
                        <Link
                          href={`${unitBase}/agenda`}
                          onClick={() => setBirthdaysOpen(false)}
                          className={buttonVariants({
                            variant: "outline",
                            size: "sm",
                          })}
                        >
                          Agendar horário
                        </Link>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Sheet>

      {/* SHEET DE PENDÊNCIAS (COMANDAS ABERTAS DOS ÚLTIMOS 30 DIAS + SERVIÇOS SEM COMANDA) */}
      <Sheet
        open={pendingSheetOpen}
        onOpenChange={setPendingSheetOpen}
        size="md"
        title="Pendências financeiras da unidade"
        description="Comandas abertas nos últimos 30 dias que ainda precisam ser encerradas."
      >
        <div className="space-y-5">
          {prevCmdCount > 0 ? (
            <div className="space-y-2.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-destructive">
                Comandas abertas de dias anteriores ({prevCmdCount})
              </p>
              {dashboard.alerts.previousDayOpenCommands.map((cmd) => (
                <div
                  key={cmd.commandId}
                  className="flex flex-col gap-2 rounded-[10px] border border-destructive/25 bg-destructive/5 p-3 text-xs sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-0.5">
                    <p className="font-semibold text-foreground">
                      Comanda #{cmd.commandNumber} · {cmd.customerName}
                    </p>
                    <p className="text-muted-foreground">
                      Aberta em {formatShortDatePtBr(cmd.openedDateIso)} (há{" "}
                      {cmd.daysOpen} dia{cmd.daysOpen > 1 ? "s" : ""}) ·{" "}
                      <strong className="text-foreground">
                        {formatCurrencyCentsPtBr(cmd.netTotalCents)}
                      </strong>
                    </p>
                  </div>
                  <Link
                    href={`${unitBase}/comandas/${cmd.commandId}`}
                    onClick={() => setPendingSheetOpen(false)}
                    className={buttonVariants({
                      variant: "primary",
                      size: "sm",
                    })}
                  >
                    Abrir e finalizar
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                </div>
              ))}
            </div>
          ) : null}

          {unbilledCount > 0 ? (
            <div className="space-y-2.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-warning">
                Atendimentos concluídos hoje sem comanda ({unbilledCount})
              </p>
              {dashboard.alerts.completedTodayWithoutCommand.map((a) => (
                <div
                  key={a.appointmentId}
                  className="flex flex-col gap-2 rounded-[10px] border border-warning/30 bg-warning/5 p-3 text-xs sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-0.5">
                    <p className="font-semibold text-foreground">
                      {a.startTimeLabel} · {a.customerName} — {a.serviceName}
                    </p>
                    <p className="text-muted-foreground">
                      Profissional: {a.professionalName}
                      {a.priceCents !== null
                        ? ` · ${formatCurrencyCentsPtBr(a.priceCents)}`
                        : ""}
                    </p>
                  </div>
                  <Link
                    href={`${unitBase}/agenda`}
                    onClick={() => setPendingSheetOpen(false)}
                    className={buttonVariants({
                      variant: "outline",
                      size: "sm",
                    })}
                  >
                    Abrir na agenda
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </Sheet>

      {/* COMPOSER UNIFICADO DE WHATSAPP + GOOGLE GEMINI (SEM PII) */}
      <MessageComposerSheet
        organizationSlug={organizationSlug}
        locationSlug={locationSlug}
        aiConfigured={dashboard.aiSuggestionsConfigured}
        target={composerTarget}
        onClose={() => setComposerTarget(null)}
      />
    </div>
  );
}

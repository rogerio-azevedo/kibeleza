"use client";

import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Plus,
  ReceiptText,
  Search,
  UserPlus,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import { openCommandAction } from "@/app/actions/commands";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { CommandKind } from "@/db/schema/commands";
import { cn } from "@/lib/cn";
import { formatDateTimePtBr } from "@/lib/format";
import { formatCurrencyCentsPtBr } from "@/lib/money";
import { formatMinutesToHHMM } from "@/lib/time-slots";
import {
  COMMAND_ORIGIN_LABELS,
  COMMAND_STATUS_LABELS,
  COMMAND_DISPLAY_STATUS_LABELS,
  getCommandDisplayStatus,
  type CommandDisplayStatus,
  type CommandListFilters,
  type CommandListPageDTO,
  type GroupableAppointmentDTO,
  type OwnCommandItemDTO,
} from "@/modules/commands/schemas";
import { validCommandDateRange, type CommandPeriod, type CommandPeriodMode } from "@/modules/commands/period";
import type { CustomerSummaryDTO } from "@/modules/customers/schemas";

const selectClassName =
  "flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

const filterControlClassName = "min-w-0 md:min-h-9 md:h-9 md:py-1.5";
const filterFieldClassName = "min-w-0 space-y-1";

function commandStatusVariant(
  status: CommandDisplayStatus,
): "info" | "warning" | "success" | "destructive" | "outline" {
  switch (status) {
    case "open":
      return "info";
    case "ready_for_payment":
      return "warning";
    case "closed":
      return "success";
    case "cancelled":
    case "refunded":
      return "destructive";
  }
}

function makeCommandIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `cmd-${crypto.randomUUID()}`;
  }
  return `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function CommandPeriodFields({
  period,
  currentMonth,
}: {
  period: CommandPeriod;
  currentMonth: CommandPeriod & { mode: "month" };
}) {
  const periodId = useId();
  const startId = useId();
  const endId = useId();
  const [mode, setMode] = useState<CommandPeriodMode>(period.mode);
  return (
    <>
      <Field label="Período" htmlFor={periodId} className={filterFieldClassName}>
        <select
          id={periodId}
          name="periodo"
          value={mode}
          onChange={(e) => setMode(e.target.value as CommandPeriodMode)}
          className={cn(selectClassName, filterControlClassName)}
        >
          <option value="month">Mês atual</option>
          <option value="custom">Personalizado</option>
          <option value="all">Todo o período</option>
        </select>
      </Field>
      {mode === "custom" ? (
        <>
          <Field label="Data inicial" htmlFor={startId} required className={filterFieldClassName}>
            <Input id={startId} type="date" name="inicio" defaultValue={period.from ?? currentMonth.from} required className={filterControlClassName} />
          </Field>
          <Field label="Data final" htmlFor={endId} required className={filterFieldClassName}>
            <Input id={endId} type="date" name="fim" defaultValue={period.to ?? currentMonth.to} required className={filterControlClassName} />
          </Field>
        </>
      ) : null}
    </>
  );
}

export function CommandsDirectory({
  organizationSlug,
  locationSlug,
  locationName,
  locationTimezone,
  todayIso,
  isOwnOnly,
  ownProfessionalFound,
  ownItems,
  data,
  filters,
  period,
  currentMonth,
  periodError,
  professionals,
  activeUnitProfessionals = [],
  canManageCommands,
  canManageCustomers,
}: {
  organizationSlug: string;
  locationSlug: string;
  locationName: string;
  locationTimezone: string;
  todayIso: string;
  isOwnOnly: boolean;
  ownProfessionalFound: boolean;
  ownItems: OwnCommandItemDTO[];
  data: CommandListPageDTO;
  filters: CommandListFilters;
  period: CommandPeriod;
  currentMonth: CommandPeriod & { mode: "month" };
  periodError?: string;
  professionals: CommandListPageDTO["professionalOptions"];
  activeUnitProfessionals?: Array<{
    professionalProfileId: string;
    displayName: string;
    specialty: string | null;
  }>;
  canManageCommands: boolean;
  canManageCustomers: boolean;
}) {
  const router = useRouter();
  const unitBase = `/app/o/${organizationSlug}/u/${locationSlug}`;

  const searchInputId = useId();
  const statusSelectId = useId();
  const profFilterId = useId();
  const custSearchId = useId();
  const quickNameId = useId();
  const quickPhoneId = useId();
  const cmdNotesId = useId();
  const [filterError, setFilterError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // Sheet: Nova comanda avulsa (Cliente padrão | Profissional consumo interno)
  const [openSheet, setOpenSheet] = useState(false);
  const [newCmdKind, setNewCmdKind] = useState<CommandKind>("customer");
  const [selectedConsumerProfId, setSelectedConsumerProfId] = useState("");
  const consumerProfSelectId = useId();
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerResults, setCustomerResults] = useState<CustomerSummaryDTO[]>(
    [],
  );
  const [customerSearching, setCustomerSearching] = useState(false);
  const [selectedCustomer, setSelectedCustomer] =
    useState<CustomerSummaryDTO | null>(null);
  const [groupableAppts, setGroupableAppts] = useState<
    GroupableAppointmentDTO[]
  >([]);
  const [selectedApptIds, setSelectedApptIds] = useState<string[]>([]);
  const [walkInNotes, setWalkInNotes] = useState("");
  const [quickCreateOpen, setQuickCreateOpen] = useState(false);
  const [quickName, setQuickName] = useState("");
  const [quickPhone, setQuickPhone] = useState("");
  const [quickCreating, setQuickCreating] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(
    makeCommandIdempotencyKey,
  );

  const commands = data.items;
  const { counts } = data;
  const {
    search = "",
    status: statusFilter = "all",
    commandKind: kindFilter = "customer",
    professionalProfileId: profFilter = "",
  } = filters;
  function buildUrl(next: CommandListFilters & { page?: number; pageSize?: number; periodMode?: CommandPeriodMode }) {
    const params = new URLSearchParams();
    const s = (next.search ?? search ?? "").trim();
    const st = next.status ?? statusFilter;
    const kind = next.commandKind ?? kindFilter;
    const mode = next.periodMode ?? period.mode;
    const from = next.dateFrom ?? period.from;
    const to = next.dateTo ?? period.to;
    const prof = next.professionalProfileId ?? profFilter;
    const ps = next.pageSize ?? data.pageSize;
    if (kind === "professional_consumption") params.set("tipo", "consumo");
    if (s) params.set("busca", s);
    if (st && st !== "all") params.set("situacao", st);
    if (mode === "all") params.set("periodo", "todos");
    if (mode === "custom") {
      params.set("periodo", "personalizado");
      if (from) params.set("inicio", from);
      if (to) params.set("fim", to);
    }
    if (prof) params.set("profissional", prof);
    if (ps !== 25) params.set("porPagina", String(ps));
    if ((next.page ?? 1) > 1) params.set("pagina", String(next.page));
    const qs = params.toString();
    return qs ? `${unitBase}/comandas?${qs}` : `${unitBase}/comandas`;
  }

  function handleFilterSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const mode = String(form.get("periodo") ?? "month") as CommandPeriodMode;
    const from = String(form.get("inicio") ?? "");
    const to = String(form.get("fim") ?? "");
    if (mode === "custom" && !validCommandDateRange(from, to)) {
      setFilterError("Informe um período válido, com data inicial anterior ou igual à final.");
      return;
    }
    setFilterError(null);
    router.push(buildUrl({
      search: String(form.get("busca") ?? ""),
      status: String(form.get("situacao") ?? "all") as CommandDisplayStatus | "all",
      periodMode: mode,
      dateFrom: from,
      dateTo: to,
      professionalProfileId: String(form.get("profissional") ?? ""),
      page: 1,
    }), { scroll: false });
  }

  const pageSizeOptions = [25, 50] as const;
  const rangeStart =
    data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1;
  const rangeEnd = Math.min(data.page * data.pageSize, data.total);

  function renderPaginationBar(className?: string) {
    return (
      <nav
        aria-label="Paginação e densidade da lista de comandas"
        className={cn(
          "flex flex-wrap items-center justify-between gap-3",
          className,
        )}
      >
        <p className="text-xs text-muted-foreground tabular-nums">
          Mostrando{" "}
          <strong className="font-medium text-foreground">
            {rangeStart.toLocaleString("pt-BR")}–
            {rangeEnd.toLocaleString("pt-BR")}
          </strong>{" "}
          de{" "}
          <strong className="font-medium text-foreground">
            {data.total.toLocaleString("pt-BR")}
          </strong>
          {data.totalPages > 1
            ? ` · Página ${data.page} de ${data.totalPages}`
            : ""}
        </p>

        <div className="flex flex-wrap items-center gap-3">
          <div
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
            role="group"
            aria-label="Comandas por página"
          >
            <span>Por página:</span>
            <div className="inline-flex rounded-[8px] border border-border bg-background p-0.5">
              {pageSizeOptions.map((sizeOption) => {
                const isSelected = data.pageSize === sizeOption;
                return (
                  <Link
                    key={sizeOption}
                    href={buildUrl({ pageSize: sizeOption, page: 1 })}
                    aria-current={isSelected ? "page" : undefined}
                    className={cn(
                      "inline-flex min-h-7 min-w-8 items-center justify-center rounded-[6px] px-2 text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isSelected
                        ? "bg-primary text-primary-foreground"
                        : "text-foreground hover:bg-muted",
                    )}
                  >
                    {sizeOption}
                  </Link>
                );
              })}
            </div>
          </div>

          {data.totalPages > 1 ? (
            <div className="flex items-center gap-1.5">
              {data.page > 1 ? (
                <Link
                  href={buildUrl({ page: data.page - 1 })}
                  className={cn(
                    buttonVariants({ variant: "outline", size: "sm" }),
                    "min-h-8 h-8 px-2.5",
                  )}
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Anterior
                </Link>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  className="min-h-8 h-8 px-2.5"
                  disabled
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Anterior
                </Button>
              )}

              {data.page < data.totalPages ? (
                <Link
                  href={buildUrl({ page: data.page + 1 })}
                  className={cn(
                    buttonVariants({ variant: "outline", size: "sm" }),
                    "min-h-8 h-8 px-2.5",
                  )}
                >
                  Próxima
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  className="min-h-8 h-8 px-2.5"
                  disabled
                >
                  Próxima
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              )}
            </div>
          ) : null}
        </div>
      </nav>
    );
  }

  async function searchCustomers(query: string) {
    setCustomerQuery(query);
    if (query.trim().length < 2) {
      setCustomerResults([]);
      return;
    }
    setCustomerSearching(true);
    try {
      const res = await fetch(
        `/api/organizations/${encodeURIComponent(organizationSlug)}/locations/${encodeURIComponent(locationSlug)}/customers?search=${encodeURIComponent(query.trim())}&status=active`,
        { cache: "no-store" },
      );
      if (res.ok) {
        const data = (await res.json()) as { items?: CustomerSummaryDTO[] };
        setCustomerResults(data.items ?? []);
      }
    } finally {
      setCustomerSearching(false);
    }
  }

  async function selectCustomerForCommand(customer: CustomerSummaryDTO) {
    setSelectedCustomer(customer);
    setCustomerResults([]);
    setCustomerQuery(customer.fullName);
    setGroupableAppts([]);
    setSelectedApptIds([]);
    setSheetError(null);

    const res = await fetch(
      `/api/organizations/${encodeURIComponent(organizationSlug)}/locations/${encodeURIComponent(locationSlug)}/commands?groupableCustomerId=${encodeURIComponent(customer.id)}&date=${encodeURIComponent(todayIso)}`,
      { cache: "no-store" },
    );
    if (res.ok) {
      const data = (await res.json()) as {
        appointments?: GroupableAppointmentDTO[];
      };
      setGroupableAppts(data.appointments ?? []);
    }
  }

  async function handleQuickCreateCustomer() {
    setSheetError(null);
    if (quickName.trim().length < 2 || quickPhone.trim().length < 8) {
      setSheetError("Informe nome completo e celular válidos para o cliente.");
      return;
    }
    setQuickCreating(true);
    try {
      const res = await fetch(
        `/api/organizations/${encodeURIComponent(organizationSlug)}/locations/${encodeURIComponent(locationSlug)}/customers`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            fullName: quickName.trim(),
            phone: quickPhone.trim(),
          }),
        },
      );
      const data = (await res.json()) as {
        customer?: CustomerSummaryDTO;
        error?: { message?: string };
      };
      if (!res.ok || !data.customer) {
        setSheetError(
          data.error?.message ?? "Não foi possível cadastrar o cliente agora.",
        );
        return;
      }
      setQuickCreateOpen(false);
      setQuickName("");
      setQuickPhone("");
      await selectCustomerForCommand(data.customer);
    } finally {
      setQuickCreating(false);
    }
  }

  function openNewCommandSheet() {
    setNewCmdKind("customer");
    setSelectedConsumerProfId("");
    setSelectedCustomer(null);
    setCustomerQuery("");
    setCustomerResults([]);
    setGroupableAppts([]);
    setSelectedApptIds([]);
    setWalkInNotes("");
    setQuickCreateOpen(false);
    setSheetError(null);
    setIdempotencyKey(makeCommandIdempotencyKey());
    setOpenSheet(true);
  }

  function handleCreateWalkInCommand() {
    if (newCmdKind === "customer" && !selectedCustomer) {
      setSheetError("Selecione um cliente ou faça o cadastro rápido.");
      return;
    }
    if (newCmdKind === "professional_consumption" && !selectedConsumerProfId) {
      setSheetError("Selecione um profissional ativo da unidade.");
      return;
    }
    setSheetError(null);
    startTransition(async () => {
      const res = await openCommandAction({
        organizationSlug,
        locationSlug,
        commandKind: newCmdKind,
        customerProfileId:
          newCmdKind === "customer" ? selectedCustomer!.id : null,
        consumerProfessionalProfileId:
          newCmdKind === "professional_consumption"
            ? selectedConsumerProfId
            : null,
        appointmentIds: newCmdKind === "customer" ? selectedApptIds : [],
        notes: walkInNotes.trim() || null,
        idempotencyKey,
      });
      if (!res.ok || !res.command) {
        setSheetError(res.error ?? "Não foi possível abrir a comanda.");
        return;
      }
      setOpenSheet(false);
      router.push(`${unitBase}/comandas/${res.command.id}`);
    });
  }

  if (isOwnOnly) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
            Meus atendimentos em comandas
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Visão restrita aos serviços e gorjetas vinculados ao seu perfil
            profissional em {locationName}.
          </p>
        </div>

        {!ownProfessionalFound ? (
          <EmptyState
            icon={<ReceiptText className="h-5 w-5" aria-hidden="true" />}
            title="Perfil profissional não vinculado"
            description="Sua conta ainda não está associada a um perfil profissional ativo nesta unidade."
          />
        ) : ownItems.length === 0 ? (
          <EmptyState
            icon={<ReceiptText className="h-5 w-5" aria-hidden="true" />}
            title="Nenhum item registrado ainda"
            description="Seus serviços e gorjetas lançados em comandas aparecerão aqui."
          />
        ) : (
          <Card>
            <CardContent className="divide-y divide-border p-0">
              {ownItems.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-medium text-foreground">
                      Comanda #{item.commandNumber} · {item.descriptionSnapshot}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Cliente: {item.customerName} · Qtd.: {item.quantity} ·{" "}
                      {formatDateTimePtBr(item.openedAt, locationTimezone)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {item.itemType === "service" && !item.servicePerformed ? (
                      <Badge variant="warning">Ainda não realizado</Badge>
                    ) : null}
                    <Badge variant={commandStatusVariant(item.commandStatus)}>
                      {COMMAND_STATUS_LABELS[item.commandStatus]}
                    </Badge>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 text-xl font-semibold tracking-tight text-foreground md:text-2xl">
            Comandas
          </h1>
          <nav
            className="inline-flex rounded-[10px] border border-border bg-muted/50 p-0.5 text-xs"
            aria-label="Tipo de comandas"
          >
            <Link
              href={buildUrl({ commandKind: "customer", page: 1 })}
              aria-current={
                kindFilter !== "professional_consumption" ? "page" : undefined
              }
              className={cn(
                "inline-flex min-h-8 items-center rounded-[8px] px-3 font-medium transition-colors",
                kindFilter !== "professional_consumption"
                  ? "bg-primary text-primary-foreground"
                  : "text-foreground hover:bg-muted",
              )}
            >
              Clientes
            </Link>
            <Link
              href={buildUrl({
                commandKind: "professional_consumption",
                page: 1,
              })}
              aria-current={
                kindFilter === "professional_consumption" ? "page" : undefined
              }
              className={cn(
                "inline-flex min-h-8 items-center rounded-[8px] px-3 font-medium transition-colors",
                kindFilter === "professional_consumption"
                  ? "bg-primary text-primary-foreground"
                  : "text-foreground hover:bg-muted",
              )}
            >
              Consumo profissional
            </Link>
          </nav>
        </div>
        {canManageCommands ? (
          <Button variant="primary" size="sm" className="min-h-11 shrink-0 md:min-h-9" onClick={openNewCommandSheet}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Nova comanda
          </Button>
        ) : null}
      </div>

          {/* Filtros da lista */}
          <Card>
            <CardContent className="p-2.5 md:p-3">
              <form key={JSON.stringify(filters)} onSubmit={handleFilterSubmit}>
              {periodError || filterError ? (
                <Alert variant="warning" className="mb-2">{filterError ?? periodError}</Alert>
              ) : null}
              <div className="grid grid-cols-2 items-end gap-x-2 gap-y-2 md:gap-x-3 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
                <Field label="Cliente ou nº da comanda" htmlFor={searchInputId} className={cn(filterFieldClassName, "col-span-2 lg:col-span-1")}>
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      id={searchInputId}
                      type="search"
                      autoComplete="off"
                      placeholder="Nome ou nº da comanda"
                      name="busca"
                      defaultValue={search ?? ""}
                      className={cn("pl-9", filterControlClassName)}
                    />
                  </div>
                </Field>

                <Field label="Situação" htmlFor={statusSelectId} className={filterFieldClassName}>
                  <select
                    id={statusSelectId}
                    name="situacao"
                    defaultValue={statusFilter ?? "all"}
                    onChange={(e) => e.currentTarget.form?.requestSubmit()}
                    className={cn(selectClassName, filterControlClassName)}
                  >
                    <option value="all">Todas ({counts.all.toLocaleString("pt-BR")})</option>
                    <option value="open">Abertas ({counts.open.toLocaleString("pt-BR")})</option>
                    <option value="ready_for_payment">Prontas para receber ({counts.ready_for_payment.toLocaleString("pt-BR")})</option>
                    <option value="closed">Encerradas ({counts.closed.toLocaleString("pt-BR")})</option>
                    <option value="cancelled">Canceladas ({counts.cancelled.toLocaleString("pt-BR")})</option>
                    <option value="refunded">Estornadas ({counts.refunded.toLocaleString("pt-BR")})</option>
                  </select>
                </Field>

                <CommandPeriodFields period={period} currentMonth={currentMonth} key={JSON.stringify(period)} />

                <Field label="Profissional" htmlFor={profFilterId} className={filterFieldClassName}>
                  <select
                    id={profFilterId}
                    name="profissional"
                    defaultValue={profFilter ?? ""}
                    onChange={(e) => e.currentTarget.form?.requestSubmit()}
                    className={cn(selectClassName, filterControlClassName)}
                  >
                    <option value="">Todos os profissionais</option>
                    {profFilter && !professionals.some((p) => p.professionalProfileId === profFilter) ? (
                      <option value={profFilter}>Profissional selecionado (sem itens neste período)</option>
                    ) : null}
                    {professionals.map((p) => (
                      <option
                        key={p.professionalProfileId}
                        value={p.professionalProfileId}
                      >
                        {p.displayName}
                      </option>
                    ))}
                  </select>
                </Field>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button type="submit" variant="outline" size="sm" className="min-h-11 md:min-h-9">
                    <Search className="h-3.5 w-3.5" aria-hidden="true" />
                    Buscar
                  </Button>
                  {(search || statusFilter !== "all" || period.mode !== "month" || profFilter || filterError || periodError) ? (
                    <Link
                      href={buildUrl({ search: "", status: "all", periodMode: "month", professionalProfileId: "", page: 1 })}
                      onClick={() => setFilterError(null)}
                      className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "min-h-11 px-2 md:min-h-9")}
                      scroll={false}
                      aria-label="Limpar filtros e restaurar mês atual"
                      title="Limpar filtros e restaurar mês atual"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                      Limpar
                    </Link>
                  ) : null}
                </div>
              </div>
              </form>
            </CardContent>
          </Card>

          {/* Lista */}
          {commands.length === 0 ? (
            <EmptyState
              icon={<ReceiptText className="h-5 w-5" aria-hidden="true" />}
              title="Nenhuma comanda encontrada"
              description={
                counts.all === 0 && period.mode !== "all"
                  ? "Não há comandas nesse período. Selecione outro período ou Todo o período para consultar o histórico."
                  : counts.all === 0
                    ? "Abra uma comanda diretamente por um agendamento na Agenda ou clique em Nova comanda avulsa."
                    : "Nenhuma comanda corresponde aos filtros informados."
              }
              action={
                period.mode !== "all" && counts.all === 0 ? (
                  <Link
                    href={buildUrl({ periodMode: "all", page: 1 })}
                    className={buttonVariants({ variant: "outline", size: "sm" })}
                  >
                    Ver todo o período
                  </Link>
                ) : canManageCommands ? (
                  <Button variant="primary" size="sm" onClick={openNewCommandSheet}>
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    Nova comanda avulsa
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <>
            <Card className="overflow-hidden">
              <Table aria-label="Lista de comandas" className="table-fixed md:table-auto">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="hidden px-3 md:table-cell">Comanda</TableHead>
                    <TableHead className="w-[44%] px-2 md:w-auto md:px-3">Cliente</TableHead>
                    <TableHead className="w-[31%] px-2 md:w-auto md:px-3"><span className="md:hidden">Situação</span><span className="hidden md:inline">Situação / Origem</span></TableHead>
                    <TableHead className="hidden px-3 md:table-cell">Profissionais</TableHead>
                    <TableHead className="hidden px-3 md:table-cell">Abertura</TableHead>
                    <TableHead className="hidden px-3 text-right md:table-cell">Itens</TableHead>
                    <TableHead className="w-[25%] px-2 text-right md:w-auto md:px-3"><span className="md:hidden">Total</span><span className="hidden md:inline">Total líquido</span></TableHead>
                    <TableHead className="hidden px-3 text-right md:table-cell">Ações</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {commands.map((cmd) => (
                    <TableRow key={cmd.id}>
                      <TableCell className="hidden px-3 py-1.5 whitespace-nowrap md:table-cell">
                        <span className="font-semibold tabular-nums">#{cmd.commandNumber}</span>
                        {cmd.legacyCommandCode && String(cmd.commandNumber) !== cmd.legacyCommandCode ? (
                          <p className="text-[11px] text-muted-foreground">Legado: {cmd.legacyCommandCode}</p>
                        ) : null}
                      </TableCell>
                      <TableCell className="px-2 py-1.5 md:min-w-[140px] md:max-w-[240px] md:px-3">
                        <Link href={`${unitBase}/comandas/${cmd.id}`} className="block min-h-11 font-medium hover:underline hover:text-primary md:min-h-0" aria-label={`Abrir comanda ${cmd.commandNumber} de ${cmd.customerName}`}>
                          <span className="block break-words">{cmd.customerName}</span>
                          <span className="block text-xs font-normal text-muted-foreground md:hidden">
                            #{cmd.commandNumber} · {formatDateTimePtBr(cmd.openedAt, locationTimezone)}
                          </span>
                          {cmd.legacyCommandCode && String(cmd.commandNumber) !== cmd.legacyCommandCode ? (
                            <span className="block text-[11px] text-muted-foreground md:hidden">Legado: {cmd.legacyCommandCode}</span>
                          ) : null}
                        </Link>
                        {cmd.customerPhoneDisplay ? <p className="text-xs text-muted-foreground">{cmd.customerPhoneDisplay}</p> : null}
                      </TableCell>
                      <TableCell className="px-2 py-1.5 md:px-3">
                        <div className="flex flex-wrap gap-1">
                          <Badge className="max-w-full whitespace-normal px-1.5 md:px-2.5" variant={commandStatusVariant(getCommandDisplayStatus(cmd))}>{COMMAND_DISPLAY_STATUS_LABELS[getCommandDisplayStatus(cmd)]}</Badge>
                          <Badge variant="outline">{COMMAND_ORIGIN_LABELS[cmd.originType]}</Badge>
                          {cmd.commandKind === "professional_consumption" ? (
                            <Badge variant="secondary">Consumo prof.</Badge>
                          ) : null}
                          {cmd.consumptionSettlementMode === "commission_deduction" ? (
                            <Badge variant="info">Descontado da comissão</Badge>
                          ) : null}
                          {cmd.unperformedServicesCount > 0 && cmd.status !== "cancelled" ? (
                            <Badge variant="warning" className="max-w-full whitespace-normal px-1.5 md:px-2.5">
                              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                              {cmd.unperformedServicesCount} não realizado(s)
                            </Badge>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="hidden min-w-[120px] max-w-[230px] px-3 py-1.5 text-xs text-muted-foreground md:table-cell">
                        {cmd.professionalNames.join(", ") || "—"}
                      </TableCell>
                      <TableCell className="hidden px-3 py-1.5 whitespace-nowrap text-xs text-muted-foreground md:table-cell">
                        {formatDateTimePtBr(cmd.openedAt, locationTimezone)}
                      </TableCell>
                      <TableCell className="hidden px-3 py-1.5 text-right tabular-nums md:table-cell">{cmd.activeItemsCount}</TableCell>
                      <TableCell className="px-2 py-1.5 text-right md:whitespace-nowrap md:px-3">
                        <span className="font-semibold tabular-nums">{formatCurrencyCentsPtBr(cmd.netTotalCents)}</span>
                        {cmd.totalDiscountCents > 0 ? (
                          <p className="text-[11px] text-success">Desconto: {formatCurrencyCentsPtBr(cmd.totalDiscountCents)}</p>
                        ) : null}
                      </TableCell>
                      <TableCell className="hidden w-[1%] px-3 py-1.5 text-right whitespace-nowrap md:table-cell">
                        <Link href={`${unitBase}/comandas/${cmd.id}`} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "min-h-8 h-8 px-2.5")} aria-label={`Abrir comanda ${cmd.commandNumber}`}>
                          Abrir
                          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </Link>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {renderPaginationBar("border-t border-border bg-muted/30 px-3 py-1.5")}
            </Card>
            </>
          )}

      {/* Sheet: Nova comanda avulsa (Cliente padrão | Profissional) */}
      <Sheet
        open={openSheet}
        onOpenChange={setOpenSheet}
        size="md"
        title="Nova comanda"
        description="Escolha Cliente (padrão) ou Profissional para consumo interno da equipe, sem duplicar cadastro."
      >
        <div className="space-y-4">
          {sheetError ? <Alert variant="destructive">{sheetError}</Alert> : null}

          <div
            className="grid grid-cols-2 rounded-[10px] border border-border bg-muted/50 p-1 text-xs font-medium"
            role="radiogroup"
            aria-label="Titular da comanda"
          >
            <button
              type="button"
              role="radio"
              aria-checked={newCmdKind === "customer"}
              onClick={() => {
                setNewCmdKind("customer");
                setSelectedConsumerProfId("");
                setSheetError(null);
              }}
              className={cn(
                "min-h-9 rounded-[8px] px-3 transition-colors cursor-pointer",
                newCmdKind === "customer"
                  ? "bg-primary text-primary-foreground"
                  : "text-foreground hover:bg-muted",
              )}
            >
              Cliente
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={newCmdKind === "professional_consumption"}
              onClick={() => {
                setNewCmdKind("professional_consumption");
                setSelectedCustomer(null);
                setCustomerQuery("");
                setCustomerResults([]);
                setGroupableAppts([]);
                setSelectedApptIds([]);
                setQuickCreateOpen(false);
                setSheetError(null);
              }}
              className={cn(
                "min-h-9 rounded-[8px] px-3 transition-colors cursor-pointer",
                newCmdKind === "professional_consumption"
                  ? "bg-primary text-primary-foreground"
                  : "text-foreground hover:bg-muted",
              )}
            >
              Profissional
            </button>
          </div>

          {newCmdKind === "professional_consumption" ? (
            <div className="space-y-2">
              <Field
                label="Profissional consumidor (ativo nesta unidade)"
                htmlFor={consumerProfSelectId}
                required
                hint="Separado do faturamento de clientes e sem duplicar ficha. O executor do serviço deverá ser outro profissional."
              >
                <select
                  id={consumerProfSelectId}
                  value={selectedConsumerProfId}
                  onChange={(e) => {
                    setSelectedConsumerProfId(e.target.value);
                    setSheetError(null);
                  }}
                  className={selectClassName}
                >
                  <option value="">Selecione o profissional...</option>
                  {activeUnitProfessionals.map((p) => (
                    <option
                      key={p.professionalProfileId}
                      value={p.professionalProfileId}
                    >
                      {p.displayName}
                      {p.specialty ? ` · ${p.specialty}` : ""}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          ) : (
          <div className="space-y-2">
            <Field label="Cliente" htmlFor={custSearchId} required>
              <Input
                id={custSearchId}
                type="search"
                autoComplete="off"
                placeholder="Digite nome ou telefone do cliente..."
                value={customerQuery}
                onChange={(e) => {
                  setSelectedCustomer(null);
                  setGroupableAppts([]);
                  setSelectedApptIds([]);
                  void searchCustomers(e.target.value);
                }}
              />
            </Field>

            {customerSearching ? (
              <p className="text-xs text-muted-foreground">Buscando clientes...</p>
            ) : null}

            {customerResults.length > 0 && !selectedCustomer ? (
              <ul className="max-h-48 overflow-y-auto rounded-[10px] border border-border bg-card divide-y divide-border">
                {customerResults.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => void selectCustomerForCommand(c)}
                      className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-sm hover:bg-muted cursor-pointer"
                    >
                      <span className="font-medium text-foreground truncate">
                        {c.fullName}
                      </span>
                      <span className="text-xs text-muted-foreground shrink-0">
                        {c.phoneDisplay}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}

            {selectedCustomer ? (
              <div className="flex items-center justify-between gap-2 rounded-[10px] border border-success-border bg-success-surface px-3 py-2 text-xs">
                <div>
                  <p className="font-semibold text-foreground">
                    {selectedCustomer.fullName}
                  </p>
                  <p className="text-muted-foreground">
                    {selectedCustomer.phoneDisplay}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setSelectedCustomer(null);
                    setCustomerQuery("");
                    setGroupableAppts([]);
                    setSelectedApptIds([]);
                  }}
                >
                  Trocar
                </Button>
              </div>
            ) : null}

            {canManageCustomers && !selectedCustomer ? (
              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setQuickCreateOpen((v) => !v)}
                >
                  <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  {quickCreateOpen
                    ? "Cancelar cadastro rápido"
                    : "Cadastro rápido de cliente"}
                </Button>

                {quickCreateOpen ? (
                  <div className="mt-3 space-y-3 rounded-[10px] border border-border bg-muted/40 p-3">
                    <Field label="Nome completo" htmlFor={quickNameId} required>
                      <Input
                        id={quickNameId}
                        type="text"
                        autoComplete="off"
                        value={quickName}
                        onChange={(e) => setQuickName(e.target.value)}
                      />
                    </Field>
                    <Field label="Celular" htmlFor={quickPhoneId} required>
                      <Input
                        id={quickPhoneId}
                        type="tel"
                        autoComplete="off"
                        placeholder="(65) 99000-0000"
                        value={quickPhone}
                        onChange={(e) => setQuickPhone(e.target.value)}
                      />
                    </Field>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={quickCreating}
                      onClick={() => void handleQuickCreateCustomer()}
                    >
                      {quickCreating ? "Cadastrando..." : "Salvar e selecionar"}
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
          )}

          {newCmdKind === "customer" && groupableAppts.length > 0 ? (
            <div className="space-y-2 rounded-[10px] border border-border bg-muted/40 p-3">
              <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <CalendarDays className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                Agendamentos de hoje disponíveis para agrupar
              </p>
              <p className="text-[11px] text-muted-foreground">
                Marque os atendimentos deste mesmo cliente que deseja incluir já
                na abertura da comanda.
              </p>
              <div className="space-y-1.5">
                {groupableAppts.map((appt) => {
                  const checked = selectedApptIds.includes(appt.id);
                  return (
                    <label
                      key={appt.id}
                      className="flex items-start gap-2.5 rounded-[8px] border border-border bg-card p-2.5 text-xs cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setSelectedApptIds((prev) =>
                            e.target.checked
                              ? [...prev, appt.id]
                              : prev.filter((id) => id !== appt.id),
                          );
                        }}
                        className="mt-0.5 h-4 w-4 accent-primary"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block font-semibold text-foreground">
                          {formatMinutesToHHMM(appt.startMinute)} ·{" "}
                          {appt.serviceNameSnapshot}
                        </span>
                        <span className="block text-muted-foreground">
                          {appt.professionalDisplayName} ·{" "}
                          {appt.priceCentsSnapshot !== null
                            ? formatCurrencyCentsPtBr(appt.priceCentsSnapshot)
                            : "Sob consulta"}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          ) : null}

          <Field label="Observações iniciais (opcional)" htmlFor={cmdNotesId}>
            <Input
              id={cmdNotesId}
              type="text"
              autoComplete="off"
              placeholder="Ex.: Atendimento avulso de balcão"
              value={walkInNotes}
              onChange={(e) => setWalkInNotes(e.target.value)}
            />
          </Field>

          <Button
            type="button"
            variant="primary"
            size="md"
            className="w-full"
            disabled={
              pending ||
              (newCmdKind === "customer"
                ? !selectedCustomer
                : !selectedConsumerProfId)
            }
            onClick={handleCreateWalkInCommand}
          >
            {pending
              ? "Abrindo comanda..."
              : newCmdKind === "professional_consumption"
                ? "Abrir comanda de consumo profissional"
                : "Abrir comanda"}
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </Sheet>

    </div>
  );
}

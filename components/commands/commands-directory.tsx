"use client";

import {
  AlertTriangle,
  Archive,
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Package,
  Pencil,
  Plus,
  ReceiptText,
  RotateCcw,
  Search,
  UserPlus,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import {
  createProductAction,
  openCommandAction,
  updateProductAction,
} from "@/app/actions/commands";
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
import type { CommandStatus } from "@/db/schema/commands";
import { cn } from "@/lib/cn";
import { formatDateTimePtBr } from "@/lib/format";
import { formatCurrencyCentsPtBr } from "@/lib/money";
import { formatMinutesToHHMM } from "@/lib/time-slots";
import {
  COMMAND_ORIGIN_LABELS,
  COMMAND_STATUS_LABELS,
  type CommandListFilters,
  type CommandListPageDTO,
  type GroupableAppointmentDTO,
  type OwnCommandItemDTO,
  type ProductDTO,
} from "@/modules/commands/schemas";
import { validCommandDateRange, type CommandPeriod, type CommandPeriodMode } from "@/modules/commands/period";
import type { CustomerSummaryDTO } from "@/modules/customers/schemas";

const selectClassName =
  "flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

const filterControlClassName = "min-w-0 md:min-h-9 md:h-9 md:py-1.5";
const filterFieldClassName = "min-w-0 space-y-1";

function commandStatusVariant(
  status: CommandStatus,
): "info" | "warning" | "success" | "destructive" | "outline" {
  switch (status) {
    case "open":
      return "info";
    case "ready_for_payment":
      return "warning";
    case "closed":
      return "success";
    case "cancelled":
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

function describePeriod(period: CommandPeriod) {
  if (period.mode === "all") return "Todo o histórico";
  const format = (date: string) => date.split("-").reverse().join("/");
  return `${period.mode === "month" ? "Mês atual · " : ""}${format(period.from)} a ${format(period.to)}`;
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
  products,
  professionals,
  canManageCommands,
  canManageProducts,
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
  products: ProductDTO[];
  professionals: CommandListPageDTO["professionalOptions"];
  canManageCommands: boolean;
  canManageProducts: boolean;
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
  const prodNameId = useId();
  const prodSkuId = useId();
  const prodPriceId = useId();
  const prodDescId = useId();

  const [activeTab, setActiveTab] = useState<"commands" | "products">(
    "commands",
  );
  const [filterError, setFilterError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [pending, startTransition] = useTransition();

  // Sheet: Nova comanda avulsa
  const [openSheet, setOpenSheet] = useState(false);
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

  // Sheet: Produto de venda
  const [productSheetOpen, setProductSheetOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<ProductDTO | null>(null);
  const [prodName, setProdName] = useState("");
  const [prodSku, setProdSku] = useState("");
  const [prodPrice, setProdPrice] = useState("");
  const [prodDesc, setProdDesc] = useState("");
  const [productError, setProductError] = useState<string | null>(null);

  const commands = data.items;
  const { counts } = data;
  const { search = "", status: statusFilter = "all", professionalProfileId: profFilter = "" } = filters;
  function buildUrl(next: CommandListFilters & { page?: number; pageSize?: number; periodMode?: CommandPeriodMode }) {
    const params = new URLSearchParams();
    const s = (next.search ?? search ?? "").trim();
    const st = next.status ?? statusFilter;
    const mode = next.periodMode ?? period.mode;
    const from = next.dateFrom ?? period.from;
    const to = next.dateTo ?? period.to;
    const prof = next.professionalProfileId ?? profFilter;
    const ps = next.pageSize ?? data.pageSize;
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
      status: String(form.get("situacao") ?? "all") as CommandStatus | "all",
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
    if (!selectedCustomer) {
      setSheetError("Selecione um cliente ou faça o cadastro rápido.");
      return;
    }
    setSheetError(null);
    startTransition(async () => {
      const res = await openCommandAction({
        organizationSlug,
        locationSlug,
        customerProfileId: selectedCustomer.id,
        appointmentIds: selectedApptIds,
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

  function openNewProductSheet() {
    setEditingProduct(null);
    setProdName("");
    setProdSku("");
    setProdPrice("");
    setProdDesc("");
    setProductError(null);
    setProductSheetOpen(true);
  }

  function openEditProductSheet(p: ProductDTO) {
    setEditingProduct(p);
    setProdName(p.name);
    setProdSku(p.sku ?? "");
    setProdPrice((p.priceCents / 100).toFixed(2).replace(".", ","));
    setProdDesc(p.description ?? "");
    setProductError(null);
    setProductSheetOpen(true);
  }

  function handleSaveProduct() {
    setProductError(null);
    startTransition(async () => {
      const res = editingProduct
        ? await updateProductAction({
            organizationSlug,
            locationSlug,
            productId: editingProduct.id,
            expectedVersion: editingProduct.version,
            name: prodName.trim(),
            sku: prodSku.trim() || null,
            description: prodDesc.trim() || null,
            priceCents: prodPrice.trim(),
          })
        : await createProductAction({
            organizationSlug,
            locationSlug,
            name: prodName.trim(),
            sku: prodSku.trim() || null,
            description: prodDesc.trim() || null,
            priceCents: prodPrice.trim(),
          });

      if (!res.ok) {
        setProductError(res.error ?? "Não foi possível salvar o produto.");
        return;
      }
      setProductSheetOpen(false);
      setFeedback({
        type: "success",
        message: editingProduct
          ? "Produto atualizado no catálogo de venda."
          : "Produto cadastrado para venda em comandas.",
      });
      router.refresh();
    });
  }

  function handleToggleProductStatus(p: ProductDTO) {
    setFeedback(null);
    const nextStatus = p.status === "active" ? "inactive" : "active";
    startTransition(async () => {
      const res = await updateProductAction({
        organizationSlug,
        locationSlug,
        productId: p.id,
        expectedVersion: p.version,
        name: p.name,
        sku: p.sku,
        description: p.description,
        priceCents: p.priceCents,
        status: nextStatus,
      });
      if (!res.ok) {
        setFeedback({
          type: "error",
          message: res.error ?? "Não foi possível alterar o status do produto.",
        });
        return;
      }
      setFeedback({
        type: "success",
        message:
          nextStatus === "inactive"
            ? `Produto "${p.name}" inativado (histórico em comandas preservado).`
            : `Produto "${p.name}" reativado para venda.`,
      });
      router.refresh();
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
      {/* Cabeçalho compacto, abas e ação principal na mesma linha quando houver espaço. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border pb-2">
        <h1 className="order-1 shrink-0 text-xl font-semibold tracking-tight text-foreground md:text-2xl">
          Comandas
        </h1>

        <div
          role="tablist"
          aria-label="Seções de comandas"
          className="order-3 flex w-full flex-wrap gap-1 md:order-2 md:w-auto"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "commands"}
            onClick={() => setActiveTab("commands")}
            className={cn(
              "inline-flex min-h-11 items-center gap-1.5 rounded-[8px] px-3 text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-9",
              activeTab === "commands"
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-foreground hover:bg-secondary",
            )}
          >
            <ReceiptText className="h-4 w-4" aria-hidden="true" />
            Comandas ({counts.all.toLocaleString("pt-BR")})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "products"}
            onClick={() => setActiveTab("products")}
            className={cn(
              "inline-flex min-h-11 items-center gap-1.5 rounded-[8px] px-3 text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-9",
              activeTab === "products"
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-foreground hover:bg-secondary",
            )}
          >
            <Package className="h-4 w-4" aria-hidden="true" />
            Produtos de venda ({products.length})
          </button>
        </div>

        <div className="order-2 ml-auto flex flex-wrap items-center gap-2 md:order-3">
          {canManageProducts && activeTab === "products" ? (
            <Button variant="primary" size="sm" className="min-h-11 md:min-h-9" onClick={openNewProductSheet}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Novo produto de venda
            </Button>
          ) : null}
          {canManageCommands && activeTab === "commands" ? (
            <Button variant="primary" size="sm" className="min-h-11 md:min-h-9" onClick={openNewCommandSheet}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Nova comanda avulsa
            </Button>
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

      {activeTab === "commands" ? (
        <>
          {/* Filtros e indicadores do período em uma única barra compacta. */}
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
                    <option value="all">Todas as situações</option>
                    <option value="open">Abertas</option>
                    <option value="ready_for_payment">
                      Prontas para receber
                    </option>
                    <option value="closed">Encerradas</option>
                    <option value="cancelled">Canceladas</option>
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
                <Button type="submit" variant="outline" size="sm" className="min-h-11 md:min-h-9">
                  <Search className="h-3.5 w-3.5" aria-hidden="true" />
                  Buscar
                </Button>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/70 pt-2">
                <p className="text-xs text-muted-foreground" aria-live="polite">
                  Exibindo: <strong className="font-medium text-foreground">{describePeriod(period)}</strong>
                </p>
                <dl aria-label="Resumo das comandas no período" className="flex flex-wrap items-center gap-1.5 text-xs">
                  <div className="inline-flex items-center gap-1 rounded-full border border-info-border bg-info-surface px-2 py-0.5 text-info">
                    <dt>Abertas</dt>
                    <dd className="font-semibold tabular-nums">{counts.open.toLocaleString("pt-BR")}</dd>
                  </div>
                  <div className="inline-flex items-center gap-1 rounded-full border border-warning-border bg-warning-surface px-2 py-0.5 text-warning">
                    <dt>Prontas para receber</dt>
                    <dd className="font-semibold tabular-nums">{counts.ready_for_payment.toLocaleString("pt-BR")}</dd>
                  </div>
                  <div className="inline-flex items-center gap-1 rounded-full border border-success-border bg-success-surface px-2 py-0.5 text-success">
                    <dt>Encerradas</dt>
                    <dd className="font-semibold tabular-nums">{counts.closed.toLocaleString("pt-BR")}</dd>
                  </div>
                </dl>
                {(search || statusFilter !== "all" || period.mode !== "month" || profFilter || filterError || periodError) ? (
                  <Link
                    href={buildUrl({ search: "", status: "all", periodMode: "month", professionalProfileId: "", page: 1 })}
                    onClick={() => setFilterError(null)}
                    className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "ml-auto min-h-11 md:min-h-8 px-2")}
                    scroll={false}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    Restaurar mês atual
                  </Link>
                ) : null}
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
            <Card className="hidden overflow-hidden md:block">
              <div className="border-b border-border bg-muted/30 px-3 py-1.5">
                {renderPaginationBar()}
              </div>
              <Table aria-label="Lista de comandas">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="px-3">Comanda</TableHead>
                    <TableHead className="px-3">Cliente</TableHead>
                    <TableHead className="px-3">Situação / Origem</TableHead>
                    <TableHead className="px-3">Profissionais</TableHead>
                    <TableHead className="px-3">Abertura</TableHead>
                    <TableHead className="px-3 text-right">Itens</TableHead>
                    <TableHead className="px-3 text-right">Total líquido</TableHead>
                    <TableHead className="px-3 text-right">Ações</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {commands.map((cmd) => (
                    <TableRow key={cmd.id}>
                      <TableCell className="px-3 py-1.5 whitespace-nowrap">
                        <span className="font-semibold tabular-nums">#{cmd.commandNumber}</span>
                        {cmd.legacyCommandCode && String(cmd.commandNumber) !== cmd.legacyCommandCode ? (
                          <p className="text-[11px] text-muted-foreground">Legado: {cmd.legacyCommandCode}</p>
                        ) : null}
                      </TableCell>
                      <TableCell className="px-3 py-1.5 min-w-[140px] max-w-[240px]">
                        <Link href={`${unitBase}/comandas/${cmd.id}`} className="block font-medium hover:underline hover:text-primary">
                          {cmd.customerName}
                        </Link>
                        {cmd.customerPhoneDisplay ? <p className="text-xs text-muted-foreground">{cmd.customerPhoneDisplay}</p> : null}
                      </TableCell>
                      <TableCell className="px-3 py-1.5">
                        <div className="flex flex-wrap gap-1">
                          <Badge variant={commandStatusVariant(cmd.status)}>{COMMAND_STATUS_LABELS[cmd.status]}</Badge>
                          <Badge variant="outline">{COMMAND_ORIGIN_LABELS[cmd.originType]}</Badge>
                          {cmd.unperformedServicesCount > 0 && cmd.status !== "cancelled" ? (
                            <Badge variant="warning">
                              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                              {cmd.unperformedServicesCount} não realizado(s)
                            </Badge>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="px-3 py-1.5 min-w-[120px] max-w-[230px] text-xs text-muted-foreground">
                        {cmd.professionalNames.join(", ") || "—"}
                      </TableCell>
                      <TableCell className="px-3 py-1.5 whitespace-nowrap text-xs text-muted-foreground">
                        {formatDateTimePtBr(cmd.openedAt, locationTimezone)}
                      </TableCell>
                      <TableCell className="px-3 py-1.5 text-right tabular-nums">{cmd.activeItemsCount}</TableCell>
                      <TableCell className="px-3 py-1.5 text-right whitespace-nowrap">
                        <span className="font-semibold tabular-nums">{formatCurrencyCentsPtBr(cmd.netTotalCents)}</span>
                        {cmd.totalDiscountCents > 0 ? (
                          <p className="text-[11px] text-success">Desconto: {formatCurrencyCentsPtBr(cmd.totalDiscountCents)}</p>
                        ) : null}
                      </TableCell>
                      <TableCell className="px-3 py-1.5 text-right whitespace-nowrap w-[1%]">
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
            {/* Cards empilhados no mobile, como em Clientes. */}
            <div className="space-y-2.5 md:hidden">
              {renderPaginationBar("pb-1")}
              {commands.map((cmd) => (
                <Card
                  key={cmd.id}
                  className="transition-colors hover:border-primary/45"
                >
                  <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-base font-semibold text-foreground">
                          Comanda #{cmd.commandNumber}
                        </span>
                        {cmd.legacyCommandCode && String(cmd.commandNumber) !== cmd.legacyCommandCode ? (
                          <span className="text-xs text-muted-foreground">Legado: {cmd.legacyCommandCode}</span>
                        ) : null}
                        <Badge variant={commandStatusVariant(cmd.status)}>
                          {COMMAND_STATUS_LABELS[cmd.status]}
                        </Badge>
                        <Badge variant="outline">
                          {COMMAND_ORIGIN_LABELS[cmd.originType]}
                        </Badge>
                        {cmd.unperformedServicesCount > 0 &&
                        cmd.status !== "cancelled" ? (
                          <Badge variant="warning">
                            <AlertTriangle
                              className="h-3 w-3"
                              aria-hidden="true"
                            />
                            {cmd.unperformedServicesCount} não realizado(s)
                          </Badge>
                        ) : null}
                      </div>

                      <p className="text-sm font-medium text-foreground truncate">
                        {cmd.customerName}
                        {cmd.customerPhoneDisplay ? (
                          <span className="ml-2 text-xs font-normal text-muted-foreground">
                            {cmd.customerPhoneDisplay}
                          </span>
                        ) : null}
                      </p>

                      <p className="text-xs text-muted-foreground">
                        Aberta em{" "}
                        {formatDateTimePtBr(cmd.openedAt, locationTimezone)} ·{" "}
                        {cmd.activeItemsCount} item(ns)
                        {cmd.professionalNames.length > 0
                          ? ` · ${cmd.professionalNames.join(", ")}`
                          : ""}
                      </p>
                    </div>

                    <div className="flex items-center justify-between gap-4 border-t border-border/70 pt-3 sm:border-t-0 sm:pt-0">
                      <div className="text-left sm:text-right">
                        <p className="text-xs text-muted-foreground">
                          Total líquido
                        </p>
                        <p className="text-lg font-semibold text-foreground">
                          {formatCurrencyCentsPtBr(cmd.netTotalCents)}
                        </p>
                        {cmd.totalDiscountCents > 0 ? (
                          <p className="text-[11px] text-success">
                            Desconto:{" "}
                            {formatCurrencyCentsPtBr(cmd.totalDiscountCents)}
                          </p>
                        ) : null}
                      </div>

                      <Link
                        href={`${unitBase}/comandas/${cmd.id}`}
                        className={buttonVariants({
                          variant: "outline",
                          size: "sm",
                        })}
                      >
                        Abrir
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </Link>
                    </div>
                  </CardContent>
                </Card>
              ))}
              {renderPaginationBar("pt-2")}
            </div>
            </>
          )}
        </>
      ) : (
        /* ABA PRODUTOS DE VENDA */
        <div className="space-y-4">
          <Alert variant="info" title="Produtos vendidos ao cliente (catálogo mínimo)">
            Estes itens representam produtos comercializados na recepção (ex.:
            shampoos, máscaras, óleos). Material de consumo interno do salão e
            baixa física de estoque pertencem a uma fase própria futura.
          </Alert>

          {products.length === 0 ? (
            <EmptyState
              icon={<Package className="h-5 w-5" aria-hidden="true" />}
              title="Nenhum produto de venda cadastrado"
              description="Cadastre produtos para incluí-los rapidamente nas comandas das clientes."
              action={
                canManageProducts ? (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={openNewProductSheet}
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    Cadastrar produto
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Catálogo de produtos para venda
                </CardTitle>
                <CardDescription>
                  Preços cadastrados em reais (armazenados em centavos
                  inteiros). Inativar um produto preserva comandas anteriores.
                </CardDescription>
              </CardHeader>
              <CardContent className="divide-y divide-border p-0">
                {products.map((prod) => (
                  <div
                    key={prod.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-foreground">
                          {prod.name}
                        </span>
                        {prod.sku ? (
                          <Badge variant="outline">SKU {prod.sku}</Badge>
                        ) : null}
                        {prod.status === "active" ? (
                          <Badge variant="success">
                            <CheckCircle2
                              className="h-3 w-3"
                              aria-hidden="true"
                            />
                            Ativo
                          </Badge>
                        ) : (
                          <Badge variant="outline">
                            <Archive className="h-3 w-3" aria-hidden="true" />
                            Inativo
                          </Badge>
                        )}
                      </div>
                      {prod.description ? (
                        <p className="text-xs text-muted-foreground">
                          {prod.description}
                        </p>
                      ) : null}
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-foreground mr-2">
                        {formatCurrencyCentsPtBr(prod.priceCents)}
                      </span>
                      {canManageProducts ? (
                        <>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={pending}
                            onClick={() => openEditProductSheet(prod)}
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            Editar
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={pending}
                            onClick={() => handleToggleProductStatus(prod)}
                          >
                            {prod.status === "active" ? (
                              <>
                                <Archive
                                  className="h-3.5 w-3.5"
                                  aria-hidden="true"
                                />
                                Inativar
                              </>
                            ) : (
                              <>
                                <RotateCcw
                                  className="h-3.5 w-3.5"
                                  aria-hidden="true"
                                />
                                Reativar
                              </>
                            )}
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* Sheet: Nova comanda avulsa */}
      <Sheet
        open={openSheet}
        onOpenChange={setOpenSheet}
        size="md"
        title="Nova comanda avulsa"
        description="Selecione um cliente do salão ou faça um cadastro rápido na recepção. Se houver agendamentos do dia sem comanda, você pode agrupá-los explicitamente."
      >
        <div className="space-y-4">
          {sheetError ? <Alert variant="destructive">{sheetError}</Alert> : null}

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

          {groupableAppts.length > 0 ? (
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
            disabled={pending || !selectedCustomer}
            onClick={handleCreateWalkInCommand}
          >
            {pending ? "Abrindo comanda..." : "Abrir comanda"}
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </Sheet>

      {/* Sheet: Cadastro/Edição de Produto de venda */}
      <Sheet
        open={productSheetOpen}
        onOpenChange={setProductSheetOpen}
        size="sm"
        title={editingProduct ? "Editar produto de venda" : "Novo produto de venda"}
        description="Cadastro mínimo de produto comercializado para clientes na comanda."
      >
        <div className="space-y-4">
          {productError ? (
            <Alert variant="destructive">{productError}</Alert>
          ) : null}

          <Field label="Nome do produto" htmlFor={prodNameId} required>
            <Input
              id={prodNameId}
              type="text"
              autoComplete="off"
              placeholder="Ex.: Shampoo Hidratante 300ml"
              value={prodName}
              onChange={(e) => setProdName(e.target.value)}
            />
          </Field>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="SKU (opcional)" htmlFor={prodSkuId}>
              <Input
                id={prodSkuId}
                type="text"
                autoComplete="off"
                placeholder="Ex.: PROD-001"
                value={prodSku}
                onChange={(e) => setProdSku(e.target.value)}
              />
            </Field>

            <Field label="Preço de venda (R$)" htmlFor={prodPriceId} required>
              <Input
                id={prodPriceId}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder="89,90"
                value={prodPrice}
                onChange={(e) => setProdPrice(e.target.value)}
              />
            </Field>
          </div>

          <Field label="Descrição (opcional)" htmlFor={prodDescId}>
            <Input
              id={prodDescId}
              type="text"
              autoComplete="off"
              value={prodDesc}
              onChange={(e) => setProdDesc(e.target.value)}
            />
          </Field>

          <Button
            type="button"
            variant="primary"
            size="md"
            className="w-full"
            disabled={pending}
            onClick={handleSaveProduct}
          >
            {pending ? "Salvando..." : "Salvar produto"}
          </Button>
        </div>
      </Sheet>
    </div>
  );
}

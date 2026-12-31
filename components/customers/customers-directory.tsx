"use client";

import {
  AlertTriangle,
  Archive,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ContactRound,
  Mail,
  MapPin,
  Phone,
  RotateCcw,
  Search,
  UserPlus,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useActionState,
  useId,
  useState,
  useTransition,
  type FormEvent,
} from "react";
import {
  createCustomerAction,
  setCustomerStatusAction,
  type CreateCustomerActionState,
} from "@/app/actions/customers";
import { PendingCorrectionBadge } from "@/components/people/registration-pendings-panel";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import { cn } from "@/lib/cn";
import { formatDatePtBr } from "@/lib/format";
import {
  ACQUISITION_ORIGIN_LABELS,
  type CustomerPendingFilter,
  type CustomerStatusFilter,
  type CustomerSummaryDTO,
  type ListCustomersResultDTO,
} from "@/modules/customers/schemas";
import {
  CustomerFormFields,
  EMPTY_CUSTOMER_FORM_VALUES,
  type CustomerFormValues,
} from "./customer-form-fields";

const initialCreateState: CreateCustomerActionState = { ok: false };

function CreateCustomerFormBody({
  organizationSlug,
  locationSlug,
  unitBase,
  onCreatedAnother,
  onClose,
}: {
  organizationSlug: string;
  locationSlug: string;
  unitBase: string;
  onCreatedAnother: () => void;
  onClose: () => void;
}) {
  const [values, setValues] = useState<CustomerFormValues>(
    EMPTY_CUSTOMER_FORM_VALUES,
  );
  const boundAction = createCustomerAction.bind(
    null,
    organizationSlug,
    locationSlug,
  );
  const [state, formAction, pending] = useActionState(
    boundAction,
    initialCreateState,
  );

  if (state.ok && state.createdCustomer) {
    return (
      <div className="space-y-4">
        <Alert variant="success" title="Cliente cadastrado com sucesso">
          <div className="space-y-2">
            <p>
              <strong>{state.createdCustomer.fullName}</strong> (
              {state.createdCustomer.phoneDisplay}) já está disponível em todas
              as unidades do salão.
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <Link
                href={state.createdCustomer.href}
                onNavigate={onClose}
                className={buttonVariants({ variant: "primary", size: "sm" })}
              >
                <span>Abrir ficha</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
              <Button
                variant="outline"
                size="sm"
                onClick={onCreatedAnother}
              >
                <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                Cadastrar outro
              </Button>
            </div>
          </div>
        </Alert>
      </div>
    );
  }

  return (
    <form action={formAction} className="space-y-4" noValidate>
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}

      {state.duplicateMatches && state.duplicateMatches.length > 0 ? (
        <Alert
          variant="warning"
          title="Possível cliente já cadastrado neste salão"
        >
          <div className="space-y-3">
            <p>
              Encontramos {state.duplicateMatches.length} registro(s) com dados
              parecidos. Você pode abrir a ficha existente ou confirmar um novo
              cadastro (por exemplo, familiares que compartilham o mesmo
              celular).
            </p>

            <ul className="space-y-2">
              {state.duplicateMatches.map((match) => (
                <li
                  key={match.id}
                  className="rounded-[8px] border border-warning-border bg-card p-2.5 text-foreground"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold truncate">
                        {match.fullName}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {match.phoneDisplay}
                        {match.email ? ` · ${match.email}` : ""}
                      </p>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {match.matchReasons.map((reason) => (
                          <Badge key={reason} variant="warning">
                            {reason}
                          </Badge>
                        ))}
                        {match.status === "inactive" ? (
                          <Badge variant="outline">Inativo</Badge>
                        ) : null}
                      </div>
                    </div>
                    <Link
                      href={`${unitBase}/clientes/${match.id}`}
                      onNavigate={onClose}
                      className={buttonVariants({
                        variant: "outline",
                        size: "sm",
                      })}
                    >
                      Abrir ficha
                    </Link>
                  </div>
                </li>
              ))}
            </ul>

            <Button
              type="submit"
              name="confirmDuplicate"
              value="true"
              variant="primary"
              size="md"
              className="w-full"
              disabled={pending}
            >
              {pending
                ? "Cadastrando cliente..."
                : "Confirmar e cadastrar mesmo assim"}
            </Button>
          </div>
        </Alert>
      ) : null}

      <CustomerFormFields
        values={values}
        onChange={(patch) => setValues((prev) => ({ ...prev, ...patch }))}
        disabled={pending}
        showInitialConsents
      />

      <div className="pt-1">
        <Button
          type="submit"
          variant="primary"
          size="lg"
          className="w-full"
          disabled={pending}
        >
          {pending ? "Salvando cadastro..." : "Cadastrar cliente"}
        </Button>
      </div>
    </form>
  );
}

export function CustomersDirectory({
  organizationSlug,
  organizationName,
  locationSlug,
  canManage,
  initialSearch,
  initialStatus,
  initialPendingFilter,
  data,
}: {
  organizationSlug: string;
  organizationName: string;
  locationSlug: string;
  canManage: boolean;
  initialSearch: string;
  initialStatus: CustomerStatusFilter;
  initialPendingFilter: CustomerPendingFilter;
  data: ListCustomersResultDTO;
}) {
  const router = useRouter();
  const searchId = useId();
  const unitBase = `/app/o/${organizationSlug}/u/${locationSlug}`;

  const [searchInput, setSearchInput] = useState(initialSearch);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [formSessionKey, setFormSessionKey] = useState(0);
  const [statusTarget, setStatusTarget] = useState<CustomerSummaryDTO | null>(
    null,
  );
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [isPendingStatus, startStatusTransition] = useTransition();

  function buildUrl(next: {
    search?: string;
    status?: CustomerStatusFilter;
    pendingFilter?: CustomerPendingFilter;
    page?: number;
  }) {
    const params = new URLSearchParams();
    const s = (next.search ?? initialSearch).trim();
    const st = next.status ?? initialStatus;
    const pf = next.pendingFilter ?? initialPendingFilter;
    const p = next.page ?? 1;
    if (s) params.set("busca", s);
    if (st !== "active") params.set("situacao", st);
    if (pf !== "all") params.set("pendencias", pf);
    if (p > 1) params.set("pagina", String(p));
    const qs = params.toString();
    return qs ? `${unitBase}/clientes?${qs}` : `${unitBase}/clientes`;
  }

  function handleSearchSubmit(e: FormEvent) {
    e.preventDefault();
    router.push(buildUrl({ search: searchInput, page: 1 }));
  }

  function handleClearSearch() {
    setSearchInput("");
    router.push(buildUrl({ search: "", page: 1 }));
  }

  function handleConfirmStatusToggle() {
    if (!statusTarget) return;
    const nextStatus = statusTarget.status === "active" ? "inactive" : "active";
    setFeedback(null);

    startStatusTransition(async () => {
      const result = await setCustomerStatusAction({
        organizationSlug,
        locationSlug,
        customerId: statusTarget.id,
        status: nextStatus,
        expectedVersion: statusTarget.version,
      });

      if (!result.ok) {
        setFeedback({
          type: "error",
          message:
            result.error ?? "Não foi possível alterar a situação do cliente.",
        });
      } else {
        setFeedback({
          type: "success",
          message:
            nextStatus === "inactive"
              ? `${statusTarget.fullName} foi inativado(a) com o histórico preservado.`
              : `${statusTarget.fullName} foi reativado(a) na base do salão.`,
        });
        router.refresh();
      }
      setStatusTarget(null);
    });
  }

  const statusTabs: Array<{
    value: CustomerStatusFilter;
    label: string;
    count: number;
  }> = [
    { value: "active", label: "Ativos", count: data.counts.active },
    { value: "inactive", label: "Inativos", count: data.counts.inactive },
    { value: "all", label: "Todos", count: data.counts.all },
  ];

  return (
    <div className="space-y-6">
      {/* Cabeçalho */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1 min-w-0">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
            Clientes
          </h1>
          <p className="text-sm text-muted-foreground leading-relaxed">
            Base compartilhada entre todas as unidades de{" "}
            <strong className="font-medium text-foreground">
              {organizationName}
            </strong>
            . Clientes não precisam de conta de login.
          </p>
        </div>

        {canManage ? (
          <Button
            variant="primary"
            size="md"
            className="w-full sm:w-auto"
            onClick={() => {
              setFormSessionKey((k) => k + 1);
              setSheetOpen(true);
            }}
          >
            <UserPlus className="h-4 w-4" aria-hidden="true" />
            Novo cliente
          </Button>
        ) : null}
      </div>

      {feedback ? (
        <Alert
          variant={feedback.type === "success" ? "success" : "destructive"}
        >
          {feedback.message}
        </Alert>
      ) : null}

      {/* Barra de busca e filtros de situação */}
      <Card>
        <CardContent className="p-4 space-y-3">
          <form
            onSubmit={handleSearchSubmit}
            className="flex flex-col gap-2 sm:flex-row"
            role="search"
            aria-label="Buscar clientes"
          >
            <div className="relative flex-1 min-w-0">
              <label htmlFor={searchId} className="sr-only">
                Buscar cliente por nome, celular, CPF ou e-mail
              </label>
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id={searchId}
                type="search"
                autoComplete="off"
                placeholder="Buscar por nome, celular, CPF ou e-mail..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                className="pl-10 pr-9"
              />
              {searchInput ? (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  aria-label="Limpar busca"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              ) : null}
            </div>
            <Button
              type="submit"
              variant="secondary"
              size="md"
              className="w-full sm:w-auto"
            >
              Buscar
            </Button>
          </form>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div
              className="flex flex-wrap items-center gap-1.5"
              role="navigation"
              aria-label="Filtrar por situação do cliente"
            >
              {statusTabs.map((tab) => {
                const isSelected = initialStatus === tab.value;
                return (
                  <Link
                    key={tab.value}
                    href={buildUrl({
                      status: tab.value,
                      search: initialSearch,
                      page: 1,
                    })}
                    aria-current={isSelected ? "page" : undefined}
                    className={cn(
                      "inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isSelected
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-background text-foreground hover:bg-muted",
                    )}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={cn(
                        "rounded-full px-1.5 py-0.25 text-[11px]",
                        isSelected
                          ? "bg-primary-foreground/20 text-primary-foreground"
                          : "bg-muted text-muted-foreground",
                      )}
                    >
                      {tab.count}
                    </span>
                  </Link>
                );
              })}

              <Link
                href={buildUrl({
                  pendingFilter:
                    initialPendingFilter === "pending" ? "all" : "pending",
                  search: initialSearch,
                  page: 1,
                })}
                aria-current={
                  initialPendingFilter === "pending" ? "page" : undefined
                }
                className={cn(
                  "inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  initialPendingFilter === "pending"
                    ? "border-[#9A3E00] bg-[#9A3E00] text-white"
                    : "border-[#D97724]/70 bg-[#FFF2E2] text-[#9A3E00] hover:bg-[#FFE5C6]",
                )}
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Corrigir cadastro</span>
                <span
                  className={cn(
                    "rounded-full px-1.5 py-0.25 text-[11px]",
                    initialPendingFilter === "pending"
                      ? "bg-white/20 text-white"
                      : "bg-[#D97724]/15 text-[#9A3E00]",
                  )}
                >
                  {data.counts.pendingCorrection}
                </span>
              </Link>
            </div>

            <p className="text-xs text-muted-foreground">
              {data.total === 1
                ? "1 cliente encontrado"
                : `${data.total} clientes encontrados`}
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Lista responsiva de clientes */}
      {data.items.length === 0 ? (
        <EmptyState
          icon={<ContactRound className="h-5 w-5" aria-hidden="true" />}
          title={
            initialPendingFilter === "pending"
              ? "Nenhum cliente com pendência de correção"
              : initialSearch
                ? "Nenhum cliente encontrado para essa busca"
                : initialStatus === "inactive"
                  ? "Nenhum cliente inativo"
                  : "Nenhum cliente cadastrado ainda"
          }
          description={
            initialPendingFilter === "pending"
              ? "Não há cadastros pendentes de correção nos filtros atuais."
              : initialSearch
                ? "Confira a grafia ou tente buscar pelos últimos dígitos do celular."
                : initialStatus === "inactive"
                  ? "Clientes inativados aparecem aqui com todo o histórico preservado."
                  : "Faça o primeiro cadastro rápido na recepção usando apenas nome e celular."
          }
          action={
            initialPendingFilter === "pending" ? (
              <Link
                href={buildUrl({ pendingFilter: "all", page: 1 })}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                Ver todos os clientes
              </Link>
            ) : initialSearch ? (
              <Button variant="outline" size="sm" onClick={handleClearSearch}>
                Limpar busca
              </Button>
            ) : canManage && initialStatus !== "inactive" ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setFormSessionKey((k) => k + 1);
                  setSheetOpen(true);
                }}
              >
                <UserPlus className="h-4 w-4" aria-hidden="true" />
                Cadastrar primeiro cliente
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-3">
          {data.items.map((customer) => (
            <Card key={customer.id} className="transition-colors hover:border-primary/35">
              <CardContent className="p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`${unitBase}/clientes/${customer.id}`}
                        className="text-base font-semibold text-foreground hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-xs"
                      >
                        {customer.fullName}
                      </Link>
                      {customer.hasPendingCorrection ? (
                        <PendingCorrectionBadge
                          count={customer.openPendingsCount}
                        />
                      ) : null}
                      {customer.status === "active" ? (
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
                      {customer.acquisitionOrigin ? (
                        <Badge variant="secondary">
                          {ACQUISITION_ORIGIN_LABELS[customer.acquisitionOrigin]}
                        </Badge>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span
                        className={cn(
                          "inline-flex items-center gap-1.5 font-medium",
                          customer.contactStatus === "pending_phone"
                            ? "text-[#9A3E00]"
                            : "text-foreground/90",
                        )}
                      >
                        <Phone
                          className={cn(
                            "h-3.5 w-3.5 shrink-0",
                            customer.contactStatus === "pending_phone"
                              ? "text-[#D97724]"
                              : "text-primary",
                          )}
                          aria-hidden="true"
                        />
                        {customer.phoneDisplay}
                      </span>
                      {customer.email ? (
                        <span className="inline-flex items-center gap-1.5 truncate max-w-full">
                          <Mail
                            className="h-3.5 w-3.5 shrink-0"
                            aria-hidden="true"
                          />
                          <span className="truncate">{customer.email}</span>
                        </span>
                      ) : null}
                      {customer.originLocationName ? (
                        <span className="inline-flex items-center gap-1">
                          <MapPin
                            className="h-3.5 w-3.5 shrink-0"
                            aria-hidden="true"
                          />
                          Cadastro em {customer.originLocationName}
                        </span>
                      ) : null}
                      <span>Desde {formatDatePtBr(customer.createdAt)}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Link
                      href={`${unitBase}/clientes/${customer.id}`}
                      className={buttonVariants({
                        variant: "outline",
                        size: "sm",
                      })}
                    >
                      <span>Abrir ficha</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>

                    {canManage ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setStatusTarget(customer)}
                      >
                        {customer.status === "active" ? (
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
                    ) : null}
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}

          {/* Paginação */}
          {data.totalPages > 1 ? (
            <nav
              aria-label="Paginação de clientes"
              className="flex flex-wrap items-center justify-between gap-3 pt-2"
            >
              <p className="text-xs text-muted-foreground">
                Página {data.page} de {data.totalPages}
              </p>
              <div className="flex items-center gap-2">
                {data.page > 1 ? (
                  <Link
                    href={buildUrl({ page: data.page - 1 })}
                    className={buttonVariants({
                      variant: "outline",
                      size: "sm",
                    })}
                  >
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    Anterior
                  </Link>
                ) : (
                  <Button variant="outline" size="sm" disabled>
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    Anterior
                  </Button>
                )}

                {data.page < data.totalPages ? (
                  <Link
                    href={buildUrl({ page: data.page + 1 })}
                    className={buttonVariants({
                      variant: "outline",
                      size: "sm",
                    })}
                  >
                    Próxima
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </Link>
                ) : (
                  <Button variant="outline" size="sm" disabled>
                    Próxima
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </Button>
                )}
              </div>
            </nav>
          ) : null}
        </div>
      )}

      {/* Sheet de cadastro rápido de balcão */}
      <Sheet
        open={sheetOpen}
        onOpenChange={(nextOpen) => {
          setSheetOpen(nextOpen);
          if (!nextOpen) {
            router.refresh();
          }
        }}
        side="right"
        size="md"
        title="Novo cliente"
        description="Cadastro rápido na recepção: apenas nome completo e celular são obrigatórios."
      >
        <CreateCustomerFormBody
          key={formSessionKey}
          organizationSlug={organizationSlug}
          locationSlug={locationSlug}
          unitBase={unitBase}
          onCreatedAnother={() => {
            setFormSessionKey((k) => k + 1);
            router.refresh();
          }}
          onClose={() => setSheetOpen(false)}
        />
      </Sheet>

      {/* Confirmação de inativação / reativação */}
      <ConfirmDialog
        open={statusTarget !== null}
        onOpenChange={(open) => {
          if (!open) setStatusTarget(null);
        }}
        title={
          statusTarget?.status === "active"
            ? "Inativar cadastro do cliente?"
            : "Reativar cadastro do cliente?"
        }
        description={
          statusTarget?.status === "active"
            ? `O cadastro de ${statusTarget.fullName} ficará oculto na busca padrão de ativos, mas todos os dados e o histórico de consentimentos serão preservados.`
            : `${statusTarget?.fullName ?? "Este cliente"} voltará a aparecer na lista de clientes ativos do salão.`
        }
        confirmLabel={
          statusTarget?.status === "active"
            ? "Inativar cliente"
            : "Reativar cliente"
        }
        destructive={statusTarget?.status === "active"}
        pending={isPendingStatus}
        onConfirm={handleConfirmStatusToggle}
      />
    </div>
  );
}

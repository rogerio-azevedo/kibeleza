"use client";

import {
  AlertTriangle,
  Archive,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  MapPin,
  Phone,
  RotateCcw,
  Scissors,
  Search,
  UserCheck,
  UserCog,
  UserPlus,
  UserX,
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
  createTeamMemberAction,
  setTeamMemberStatusAction,
  type CreateTeamMemberActionState,
} from "@/app/actions/team";
import { PendingCorrectionBadge } from "@/components/people/registration-pendings-panel";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import {
  PROFESSIONAL_COLOR_TOKENS,
  type ProfessionalColorToken,
} from "@/db/schema/team";
import { cn } from "@/lib/cn";
import {
  PROFESSIONAL_COLOR_LABELS,
  PROFESSIONAL_COLOR_SWATCH_CLASSES,
  type LinkablePersonDTO,
  type ListTeamResultDTO,
  type StaffLocationSummaryDTO,
  type TeamLocationFilter,
  type TeamMemberSummaryDTO,
  type TeamPendingFilter,
  type TeamRoleFilter,
  type TeamStatusFilter,
} from "@/modules/team/schemas";

const initialCreateState: CreateTeamMemberActionState = { ok: false };

const selectClassName =
  "flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function CreateTeamMemberFormBody({
  organizationSlug,
  locationSlug,
  currentLocationId,
  organizationLocations,
  linkablePersons,
  onCreatedAnother,
  onClose,
}: {
  organizationSlug: string;
  locationSlug: string;
  currentLocationId: string;
  organizationLocations: StaffLocationSummaryDTO[];
  linkablePersons: LinkablePersonDTO[];
  onCreatedAnother: () => void;
  onClose: () => void;
}) {
  const personSelectId = useId();
  const fullNameId = useId();
  const phoneId = useId();
  const emailId = useId();
  const jobTitleId = useId();
  const isProfId = useId();
  const displayNameId = useId();
  const specialtyId = useId();
  const colorId = useId();
  const acceptsBookingsId = useId();

  const [mode, setMode] = useState<"new" | "existing">("new");
  const [existingPersonId, setExistingPersonId] = useState("");
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const [selectedLocIds, setSelectedLocIds] = useState<string[]>([
    currentLocationId,
  ]);
  const [isProfessional, setIsProfessional] = useState(true);
  const [displayName, setDisplayName] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [colorToken, setColorToken] =
    useState<ProfessionalColorToken>("terracotta");
  const [acceptsBookings, setAcceptsBookings] = useState(true);

  const boundAction = createTeamMemberAction.bind(
    null,
    organizationSlug,
    locationSlug,
  );
  const [state, formAction, pending] = useActionState(
    boundAction,
    initialCreateState,
  );

  function toggleLocation(locId: string) {
    setSelectedLocIds((prev) =>
      prev.includes(locId)
        ? prev.length > 1
          ? prev.filter((id) => id !== locId)
          : prev
        : [...prev, locId],
    );
  }

  if (state.ok && state.created) {
    return (
      <Alert variant="success" title="Membro cadastrado com sucesso">
        <div className="space-y-3">
          <p>
            <strong>{state.created.fullName}</strong> foi adicionado(a) à equipe
            do salão sem criar conta de login automática.
          </p>
          <div className="flex flex-wrap gap-2">
            <Link
              href={state.created.href}
              onNavigate={onClose}
              className={buttonVariants({ variant: "primary", size: "sm" })}
            >
              <span>Abrir ficha</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
            <Button variant="outline" size="sm" onClick={onCreatedAnother}>
              <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
              Cadastrar outro
            </Button>
          </div>
        </div>
      </Alert>
    );
  }

  return (
    <form action={formAction} className="space-y-4" noValidate>
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}

      {linkablePersons.length > 0 ? (
        <div className="grid grid-cols-2 gap-2 rounded-[10px] border border-border bg-muted/50 p-1">
          <button
            type="button"
            onClick={() => {
              setMode("new");
              setExistingPersonId("");
            }}
            className={cn(
              "min-h-9 rounded-[8px] px-2.5 text-xs font-medium transition-colors cursor-pointer",
              mode === "new"
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Nova pessoa
          </button>
          <button
            type="button"
            onClick={() => setMode("existing")}
            className={cn(
              "min-h-9 rounded-[8px] px-2.5 text-xs font-medium transition-colors cursor-pointer",
              mode === "existing"
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Pessoa já cadastrada
          </button>
        </div>
      ) : null}

      {mode === "existing" ? (
        <Field
          label="Selecionar pessoa deste salão"
          htmlFor={personSelectId}
          hint="Reutiliza o cadastro existente (ex.: cliente) sem duplicar identidade."
          required
        >
          <select
            id={personSelectId}
            name="existingPersonId"
            autoComplete="off"
            value={existingPersonId}
            onChange={(e) => setExistingPersonId(e.target.value)}
            disabled={pending}
            className={selectClassName}
          >
            <option value="">Escolha uma pessoa...</option>
            {linkablePersons.map((p) => (
              <option key={p.personId} value={p.personId}>
                {p.fullName} · {p.phoneDisplay}
                {p.isCustomer ? " (Cliente)" : ""}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <div className="space-y-3.5">
          <Field label="Nome completo" htmlFor={fullNameId} required>
            <Input
              id={fullNameId}
              name="fullName"
              type="text"
              autoComplete="name"
              placeholder="Ex.: Patrícia Alves"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              disabled={pending}
              required
            />
          </Field>

          <Field label="Celular / WhatsApp" htmlFor={phoneId} required>
            <Input
              id={phoneId}
              name="phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="(65) 99999-1234"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              disabled={pending}
              required
            />
          </Field>

          <Field label="E-mail (opcional)" htmlFor={emailId}>
            <Input
              id={emailId}
              name="email"
              type="email"
              autoComplete="email"
              placeholder="profissional@salao.com.br"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={pending}
            />
          </Field>
        </div>
      )}

      <Field
        label="Função / cargo"
        htmlFor={jobTitleId}
        hint="Ex.: Cabeleireira, Manicure, Recepcionista, Gerente."
      >
        <Input
          id={jobTitleId}
          name="jobTitle"
          type="text"
          autoComplete="off"
          placeholder="Ex.: Cabeleireira"
          value={jobTitle}
          onChange={(e) => setJobTitle(e.target.value)}
          disabled={pending}
        />
      </Field>

      {/* Unidades de atuação */}
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-foreground">
          Unidades de atuação
        </legend>
        <div className="space-y-1.5">
          {organizationLocations.map((loc) => {
            const checked = selectedLocIds.includes(loc.locationId);
            return (
              <label
                key={loc.locationId}
                className="flex min-h-10 items-center gap-2.5 rounded-[10px] border border-border bg-muted/35 px-3 py-2 text-sm text-foreground cursor-pointer"
              >
                <input
                  type="checkbox"
                  name="locationIds"
                  value={loc.locationId}
                  checked={checked}
                  onChange={() => toggleLocation(loc.locationId)}
                  disabled={pending}
                  className="h-4 w-4 accent-primary"
                />
                <span>{loc.locationName}</span>
              </label>
            );
          })}
        </div>
      </fieldset>

      {/* Perfil profissional (atendimento na agenda) */}
      <div className="rounded-[10px] border border-border bg-muted/35 p-3.5 space-y-3">
        <label
          htmlFor={isProfId}
          className="flex items-start gap-2.5 cursor-pointer"
        >
          <input
            id={isProfId}
            type="checkbox"
            checked={isProfessional}
            onChange={(e) => setIsProfessional(e.target.checked)}
            disabled={pending}
            className="mt-0.5 h-4 w-4 accent-primary"
          />
          <span className="space-y-0.5">
            <span className="block text-sm font-medium text-foreground">
              Atende clientes na agenda como profissional
            </span>
            <span className="block text-xs text-muted-foreground">
              Desmarque para recepcionistas ou administrativo que não têm coluna
              na agenda. Profissionais podem atender mesmo sem conta de login.
            </span>
          </span>
        </label>
        <input
          type="hidden"
          name="isProfessional"
          value={isProfessional ? "true" : "false"}
        />

        {isProfessional ? (
          <div className="space-y-3 border-t border-border/80 pt-3">
            <Field
              label="Nome de exibição na agenda"
              htmlFor={displayNameId}
              hint="Se vazio, usa o nome completo."
            >
              <Input
                id={displayNameId}
                name="displayName"
                type="text"
                autoComplete="off"
                placeholder="Ex.: Paty Alves"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                disabled={pending}
              />
            </Field>

            <Field label="Especialidade principal" htmlFor={specialtyId}>
              <Input
                id={specialtyId}
                name="specialty"
                type="text"
                autoComplete="off"
                placeholder="Ex.: Escova, corte e coloração"
                value={specialty}
                onChange={(e) => setSpecialty(e.target.value)}
                disabled={pending}
              />
            </Field>

            <Field label="Cor de identificação na agenda" htmlFor={colorId}>
              <select
                id={colorId}
                name="colorToken"
                autoComplete="off"
                value={colorToken}
                onChange={(e) =>
                  setColorToken(e.target.value as ProfessionalColorToken)
                }
                disabled={pending}
                className={selectClassName}
              >
                {PROFESSIONAL_COLOR_TOKENS.map((token) => (
                  <option key={token} value={token}>
                    {PROFESSIONAL_COLOR_LABELS[token]}
                  </option>
                ))}
              </select>
            </Field>

            <label
              htmlFor={acceptsBookingsId}
              className="flex items-center gap-2 text-xs text-foreground cursor-pointer"
            >
              <input
                id={acceptsBookingsId}
                type="checkbox"
                checked={acceptsBookings}
                onChange={(e) => setAcceptsBookings(e.target.checked)}
                disabled={pending}
                className="h-4 w-4 accent-primary"
              />
              <span>Disponível para receber agendamentos</span>
            </label>
            <input
              type="hidden"
              name="acceptsBookings"
              value={acceptsBookings ? "true" : "false"}
            />
          </div>
        ) : null}
      </div>

      <Button
        type="submit"
        variant="primary"
        size="lg"
        className="w-full"
        disabled={pending}
      >
        {pending ? "Salvando cadastro..." : "Cadastrar na equipe"}
      </Button>
    </form>
  );
}

export function TeamDirectory({
  organizationSlug,
  organizationName,
  locationSlug,
  currentLocationId,
  currentLocationName,
  canManage,
  initialSearch,
  initialStatus,
  initialRoleFilter,
  initialLocationFilter,
  initialPendingFilter,
  data,
  linkablePersons,
}: {
  organizationSlug: string;
  organizationName: string;
  locationSlug: string;
  currentLocationId: string;
  currentLocationName: string;
  canManage: boolean;
  initialSearch: string;
  initialStatus: TeamStatusFilter;
  initialRoleFilter: TeamRoleFilter;
  initialLocationFilter: TeamLocationFilter;
  initialPendingFilter: TeamPendingFilter;
  data: ListTeamResultDTO;
  linkablePersons: LinkablePersonDTO[];
}) {
  const router = useRouter();
  const searchId = useId();
  const unitBase = `/app/o/${organizationSlug}/u/${locationSlug}`;

  const [searchInput, setSearchInput] = useState(initialSearch);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [statusTarget, setStatusTarget] =
    useState<TeamMemberSummaryDTO | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [pendingStatus, startStatusTransition] = useTransition();

  function buildUrl(next: {
    search?: string;
    status?: TeamStatusFilter;
    roleFilter?: TeamRoleFilter;
    locationFilter?: TeamLocationFilter;
    pendingFilter?: TeamPendingFilter;
    page?: number;
  }) {
    const params = new URLSearchParams();
    const s = (next.search ?? initialSearch).trim();
    const st = next.status ?? initialStatus;
    const rf = next.roleFilter ?? initialRoleFilter;
    const lf = next.locationFilter ?? initialLocationFilter;
    const pf = next.pendingFilter ?? initialPendingFilter;
    const p = next.page ?? 1;
    if (s) params.set("busca", s);
    if (st !== "active") params.set("situacao", st);
    if (rf !== "all") params.set("tipo", rf);
    if (lf !== "current") params.set("escopo", lf);
    if (pf !== "all") params.set("pendencias", pf);
    if (p > 1) params.set("pagina", String(p));
    const qs = params.toString();
    return qs ? `${unitBase}/equipe?${qs}` : `${unitBase}/equipe`;
  }

  function handleSearchSubmit(e: FormEvent) {
    e.preventDefault();
    router.push(buildUrl({ search: searchInput, page: 1 }));
  }

  function handleConfirmStatus() {
    if (!statusTarget) return;
    const nextStatus = statusTarget.status === "active" ? "inactive" : "active";
    setFeedback(null);
    startStatusTransition(async () => {
      const res = await setTeamMemberStatusAction({
        organizationSlug,
        locationSlug,
        staffId: statusTarget.id,
        status: nextStatus,
        expectedVersion: statusTarget.version,
      });
      if (!res.ok) {
        setFeedback({
          type: "error",
          message: res.error ?? "Não foi possível alterar a situação.",
        });
      } else {
        setFeedback({
          type: "success",
          message:
            nextStatus === "inactive"
              ? `${statusTarget.fullName} foi inativado(a) na equipe com histórico preservado.`
              : `${statusTarget.fullName} foi reativado(a) na equipe.`,
        });
        router.refresh();
      }
      setStatusTarget(null);
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1 min-w-0">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
            Equipe e profissionais
          </h1>
          <p className="text-sm text-muted-foreground leading-relaxed">
            Colaboradores e profissionais de{" "}
            <strong className="font-medium text-foreground">
              {organizationName}
            </strong>
            . Profissionais ativos podem atender na agenda mesmo sem conta de
            login no sistema.
          </p>
        </div>

        {canManage ? (
          <Button
            variant="primary"
            size="md"
            className="w-full sm:w-auto"
            onClick={() => {
              setFormKey((k) => k + 1);
              setSheetOpen(true);
            }}
          >
            <UserPlus className="h-4 w-4" aria-hidden="true" />
            Novo membro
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

      <Card>
        <CardContent className="p-4 space-y-3">
          <form
            onSubmit={handleSearchSubmit}
            className="flex flex-col gap-2 sm:flex-row"
            role="search"
            aria-label="Buscar equipe"
          >
            <div className="relative flex-1 min-w-0">
              <label htmlFor={searchId} className="sr-only">
                Buscar por nome, apelido, função ou celular
              </label>
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id={searchId}
                type="search"
                autoComplete="off"
                placeholder="Buscar por nome, apelido, especialidade ou celular..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                className="pl-10 pr-9"
              />
              {searchInput ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput("");
                    router.push(buildUrl({ search: "", page: 1 }));
                  }}
                  aria-label="Limpar busca"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              ) : null}
            </div>
            <Button type="submit" variant="secondary" className="w-full sm:w-auto">
              Buscar
            </Button>
          </form>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { value: "all", label: "Todos os tipos" },
                  { value: "professional", label: "Profissionais (agenda)" },
                  {
                    value: "non_professional",
                    label: "Recepção / administrativo",
                  },
                ] as const
              ).map((item) => (
                <Link
                  key={item.value}
                  href={buildUrl({ roleFilter: item.value, page: 1 })}
                  className={cn(
                    "inline-flex min-h-9 items-center rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                    initialRoleFilter === item.value
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-foreground hover:bg-muted",
                  )}
                >
                  {item.label}
                </Link>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { value: "current", label: currentLocationName },
                  { value: "all_org", label: "Todo o salão" },
                ] as const
              ).map((item) => (
                <Link
                  key={item.value}
                  href={buildUrl({ locationFilter: item.value, page: 1 })}
                  className={cn(
                    "inline-flex min-h-9 items-center rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                    initialLocationFilter === item.value
                      ? "border-accent bg-accent text-accent-foreground"
                      : "border-border bg-background text-foreground hover:bg-muted",
                  )}
                >
                  {item.label}
                </Link>
              ))}

              {(
                [
                  { value: "active", label: `Ativos (${data.counts.active})` },
                  {
                    value: "inactive",
                    label: `Inativos (${data.counts.inactive})`,
                  },
                  { value: "all", label: "Todos" },
                ] as const
              ).map((item) => (
                <Link
                  key={item.value}
                  href={buildUrl({ status: item.value, page: 1 })}
                  className={cn(
                    "inline-flex min-h-9 items-center rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                    initialStatus === item.value
                      ? "border-primary/40 bg-secondary text-secondary-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-muted",
                  )}
                >
                  {item.label}
                </Link>
              ))}

              <Link
                href={buildUrl({
                  pendingFilter:
                    initialPendingFilter === "pending" ? "all" : "pending",
                  page: 1,
                })}
                aria-current={
                  initialPendingFilter === "pending" ? "page" : undefined
                }
                className={cn(
                  "inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors",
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
          </div>
        </CardContent>
      </Card>

      {data.items.length === 0 ? (
        <EmptyState
          icon={<UserCog className="h-5 w-5" aria-hidden="true" />}
          title={
            initialPendingFilter === "pending"
              ? "Nenhum profissional com pendência de correção"
              : "Nenhum membro encontrado com os filtros atuais"
          }
          description={
            initialPendingFilter === "pending"
              ? "Não há cadastros de equipe pendentes de correção nos filtros atuais."
              : "Cadastre profissionais e equipe operacional vinculados a esta unidade — sem necessidade de criar login para quem só atende na agenda."
          }
          action={
            initialPendingFilter === "pending" ? (
              <Link
                href={buildUrl({ pendingFilter: "all", page: 1 })}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                Ver toda a equipe
              </Link>
            ) : canManage ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setFormKey((k) => k + 1);
                  setSheetOpen(true);
                }}
              >
                <UserPlus className="h-4 w-4" aria-hidden="true" />
                Cadastrar primeiro membro
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-3">
          {data.items.map((member) => {
            const profActive =
              member.professional && member.professional.status === "active";
            const swatch = member.professional
              ? PROFESSIONAL_COLOR_SWATCH_CLASSES[
                  member.professional.colorToken
                ]
              : null;

            return (
              <Card
                key={member.id}
                className="transition-colors hover:border-primary/35"
              >
                <CardContent className="p-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`${unitBase}/equipe/${member.id}`}
                          className="text-base font-semibold text-foreground hover:text-primary hover:underline"
                        >
                          {member.fullName}
                        </Link>

                        {member.hasPendingCorrection ? (
                          <PendingCorrectionBadge
                            count={member.openPendingsCount}
                          />
                        ) : null}

                        {member.status === "active" ? (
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

                        {profActive && swatch ? (
                          <span
                            className={cn(
                              "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium",
                              swatch.badge,
                            )}
                          >
                            <Scissors className="h-3 w-3" aria-hidden="true" />
                            Profissional · {member.professional!.displayName}
                          </span>
                        ) : (
                          <Badge variant="secondary">
                            Equipe (não entra na agenda)
                          </Badge>
                        )}

                        {member.hasLinkedUserAccount ? (
                          <Badge variant="info">
                            <UserCheck
                              className="h-3 w-3"
                              aria-hidden="true"
                            />
                            Com acesso ao sistema
                          </Badge>
                        ) : (
                          <Badge variant="outline">
                            <UserX className="h-3 w-3" aria-hidden="true" />
                            Sem login
                          </Badge>
                        )}

                        {member.isAlsoCustomer ? (
                          <Badge variant="outline">Também é cliente</Badge>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        <span
                          className={cn(
                            "inline-flex items-center gap-1.5 font-medium",
                            member.contactStatus === "pending_phone"
                              ? "text-[#9A3E00]"
                              : "text-foreground/90",
                          )}
                        >
                          <Phone
                            className={cn(
                              "h-3.5 w-3.5",
                              member.contactStatus === "pending_phone"
                                ? "text-[#D97724]"
                                : "text-primary",
                            )}
                            aria-hidden="true"
                          />
                          {member.phoneDisplay}
                        </span>
                        {member.jobTitle ? <span>{member.jobTitle}</span> : null}
                        {profActive && member.professional?.specialty ? (
                          <span>
                            Especialidade: {member.professional.specialty}
                          </span>
                        ) : null}
                        {member.locations.length > 0 ? (
                          <span className="inline-flex items-center gap-1">
                            <MapPin
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            {member.locations
                              .map((l) => l.locationName)
                              .join(", ")}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <Link
                        href={`${unitBase}/equipe/${member.id}`}
                        className={buttonVariants({
                          variant: "outline",
                          size: "sm",
                        })}
                      >
                        <span>Abrir ficha</span>
                        <ArrowRight
                          className="h-3.5 w-3.5"
                          aria-hidden="true"
                        />
                      </Link>
                      {canManage ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setStatusTarget(member)}
                        >
                          {member.status === "active" ? (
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
            );
          })}

          {data.totalPages > 1 ? (
            <nav
              aria-label="Paginação da equipe"
              className="flex items-center justify-between pt-2"
            >
              <p className="text-xs text-muted-foreground">
                Página {data.page} de {data.totalPages}
              </p>
              <div className="flex gap-2">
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
                ) : null}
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
                ) : null}
              </div>
            </nav>
          ) : null}
        </div>
      )}

      <Sheet
        open={sheetOpen}
        onOpenChange={(open) => {
          setSheetOpen(open);
          if (!open) router.refresh();
        }}
        side="right"
        size="md"
        title="Novo membro da equipe"
        description="Cadastre profissionais e colaboradores vinculados às unidades deste salão."
      >
        <CreateTeamMemberFormBody
          key={formKey}
          organizationSlug={organizationSlug}
          locationSlug={locationSlug}
          currentLocationId={currentLocationId}
          organizationLocations={data.organizationLocations}
          linkablePersons={linkablePersons}
          onCreatedAnother={() => {
            setFormKey((k) => k + 1);
            router.refresh();
          }}
          onClose={() => setSheetOpen(false)}
        />
      </Sheet>

      <ConfirmDialog
        open={statusTarget !== null}
        onOpenChange={(open) => {
          if (!open) setStatusTarget(null);
        }}
        title={
          statusTarget?.status === "active"
            ? "Inativar membro da equipe?"
            : "Reativar membro da equipe?"
        }
        description={
          statusTarget?.status === "active"
            ? `${statusTarget.fullName} deixará de aparecer como ativo(a) na equipe e na agenda, preservando histórico e eventual ficha de cliente.`
            : `${statusTarget?.fullName ?? "Este colaborador"} voltará a ficar ativo(a) na equipe.`
        }
        confirmLabel={
          statusTarget?.status === "active"
            ? "Inativar membro"
            : "Reativar membro"
        }
        destructive={statusTarget?.status === "active"}
        pending={pendingStatus}
        onConfirm={handleConfirmStatus}
      />
    </div>
  );
}

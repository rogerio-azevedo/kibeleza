"use client";

import {
  ArrowRight,
  Building2,
  CheckCircle2,
  Clock,
  MapPin,
  PauseCircle,
  Plus,
  Search,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useId, useMemo, useState } from "react";
import {
  provisionSalonAction,
  regenerateOwnerInviteLinkAction,
  type ProvisionSalonActionState,
} from "@/app/actions/platform";
import {
  InviteShareButtons,
  PendingInviteQuickShare,
} from "@/components/invitations/invite-share-actions";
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
import { formatDateTimePtBr } from "@/lib/format";
import type { PlatformSalonSummaryDTO } from "@/modules/platform/service";

const initialProvisionState: ProvisionSalonActionState = { ok: false };

function toSlugSuggestion(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

const orgStatusBadge: Record<
  PlatformSalonSummaryDTO["status"],
  {
    label: string;
    variant: "success" | "warning" | "destructive" | "secondary";
    Icon: typeof CheckCircle2;
  }
> = {
  active: { label: "Ativo", variant: "success", Icon: CheckCircle2 },
  suspended: { label: "Suspenso", variant: "warning", Icon: PauseCircle },
  inactive: { label: "Inativo", variant: "secondary", Icon: XCircle },
  archived: { label: "Arquivado", variant: "destructive", Icon: XCircle },
};

const inviteStatusLabel: Record<
  "pending" | "accepted" | "revoked" | "expired",
  { label: string; variant: "info" | "success" | "destructive" | "warning" }
> = {
  pending: { label: "Convite pendente", variant: "info" },
  accepted: { label: "Proprietário ativo", variant: "success" },
  revoked: { label: "Convite revogado", variant: "destructive" },
  expired: { label: "Convite expirado", variant: "warning" },
};

export function SalonsDirectory({
  salons,
}: {
  salons: PlatformSalonSummaryDTO[];
}) {
  const router = useRouter();
  const searchId = useId();
  const statusFilterId = useId();
  const orgNameId = useId();
  const orgSlugId = useId();
  const locNameId = useId();
  const locSlugId = useId();
  const tzId = useId();
  const ownerEmailId = useId();
  const expiryId = useId();

  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "suspended">("all");
  const [sheetOpen, setSheetOpen] = useState(false);

  const [orgSlugTouched, setOrgSlugTouched] = useState(false);
  const [orgSlugValue, setOrgSlugValue] = useState("");
  const [locSlugTouched, setLocSlugTouched] = useState(false);
  const [locSlugValue, setLocSlugValue] = useState("matriz");

  const [state, formAction, pending] = useActionState(
    provisionSalonAction,
    initialProvisionState,
  );

  const filteredSalons = useMemo(() => {
    const query = searchTerm.trim().toLowerCase();
    return salons.filter((salon) => {
      if (statusFilter !== "all" && salon.status !== statusFilter) {
        return false;
      }
      if (!query) return true;
      return (
        salon.name.toLowerCase().includes(query) ||
        salon.slug.toLowerCase().includes(query) ||
        salon.units.some((u) => u.name.toLowerCase().includes(query))
      );
    });
  }, [salons, searchTerm, statusFilter]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
            Salões cadastrados
          </h1>
          <p className="text-sm text-muted-foreground">
            Provisione novos salões com unidade inicial e convite exclusivo ao
            proprietário, sem acesso implícito aos dados operacionais dos
            clientes.
          </p>
        </div>

        <Button variant="primary" onClick={() => setSheetOpen(true)}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          Novo salão
        </Button>
      </div>

      <Alert variant="info" title="Governança separada e preparação para MFA">
        Este painel gerencia apenas metadados de empresas, status e convites de
        proprietário. Dados operacionais de salões exigem vínculo explícito no
        salão. Autenticação multifator (MFA) para a administração global será
        obrigatória antes da abertura comercial.
      </Alert>

      {/* Filtros e busca */}
      <Card>
        <CardContent className="pt-5 sm:pt-6">
          <div className="grid gap-3 sm:grid-cols-12">
            <div className="sm:col-span-8">
              <label
                htmlFor={searchId}
                className="mb-1.5 block text-xs font-medium text-muted-foreground"
              >
                Buscar por nome do salão, slug ou unidade
              </label>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  id={searchId}
                  type="search"
                  autoComplete="off"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Ex.: Escovato, aurora, centro..."
                  className="pl-9"
                />
              </div>
            </div>

            <div className="sm:col-span-4">
              <label
                htmlFor={statusFilterId}
                className="mb-1.5 block text-xs font-medium text-muted-foreground"
              >
                Situação da empresa
              </label>
              <select
                id={statusFilterId}
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(
                    e.target.value as "all" | "active" | "suspended",
                  )
                }
                className="flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="all">Todas ({salons.length})</option>
                <option value="active">
                  Ativas ({salons.filter((s) => s.status === "active").length})
                </option>
                <option value="suspended">
                  Suspensas (
                  {salons.filter((s) => s.status === "suspended").length})
                </option>
              </select>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Lista de salões */}
      {filteredSalons.length === 0 ? (
        <EmptyState
          icon={<Building2 className="h-5 w-5" aria-hidden="true" />}
          title={
            salons.length === 0
              ? "Nenhum salão cadastrado ainda"
              : "Nenhum salão encontrado para o filtro aplicado"
          }
          description={
            salons.length === 0
              ? "Cadastre o primeiro salão com unidade inicial e emita o convite do proprietário."
              : "Ajuste o termo de busca ou o filtro de situação para visualizar outras empresas."
          }
          action={
            salons.length === 0 ? (
              <Button variant="primary" onClick={() => setSheetOpen(true)}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                Cadastrar primeiro salão
              </Button>
            ) : (
              <Button
                variant="outline"
                onClick={() => {
                  setSearchTerm("");
                  setStatusFilter("all");
                }}
              >
                Limpar filtros
              </Button>
            )
          }
        />
      ) : (
        <div className="grid gap-4">
          {filteredSalons.map((salon) => {
            const statusInfo = orgStatusBadge[salon.status];
            const StatusIcon = statusInfo.Icon;
            const inviteInfo = salon.latestOwnerInvitation
              ? inviteStatusLabel[salon.latestOwnerInvitation.status]
              : null;

            return (
              <Card key={salon.id}>
                <CardHeader className="pb-3">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <CardTitle className="text-lg">{salon.name}</CardTitle>
                        <Badge variant={statusInfo.variant}>
                          <StatusIcon className="h-3 w-3" aria-hidden="true" />
                          {statusInfo.label}
                        </Badge>
                        {inviteInfo ? (
                          <Badge variant={inviteInfo.variant}>
                            {inviteInfo.label}
                          </Badge>
                        ) : null}
                      </div>
                      <CardDescription className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                        <span className="font-mono text-foreground/80">
                          /{salon.slug}
                        </span>
                        <span>
                          {salon.unitsCount} unidade(s) ·{" "}
                          {salon.activeOwnersCount} proprietário(s) ativo(s)
                        </span>
                        <span>
                          Criado em {formatDateTimePtBr(salon.createdAt)}
                        </span>
                      </CardDescription>
                    </div>

                    <Link
                      href={`/admin/saloes/${salon.id}`}
                      className={buttonVariants({
                        variant: "outline",
                        size: "sm",
                        className: "self-start",
                      })}
                    >
                      <span>Gerenciar salão</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  </div>
                </CardHeader>

                <CardContent className="pt-0 space-y-2.5">
                  {salon.units.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {salon.units.map((unit) => (
                        <Badge key={unit.id} variant="secondary">
                          <MapPin className="h-3 w-3" aria-hidden="true" />
                          {unit.name} ({unit.slug})
                        </Badge>
                      ))}
                    </div>
                  ) : null}

                  {salon.latestOwnerInvitation ? (
                    <div className="space-y-2.5">
                      <p className="text-xs text-muted-foreground flex flex-wrap items-center gap-1.5">
                        <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>
                          Último convite de proprietário:{" "}
                          <strong className="font-medium text-foreground">
                            {salon.latestOwnerInvitation.email}
                          </strong>{" "}
                          (validade até{" "}
                          {formatDateTimePtBr(
                            salon.latestOwnerInvitation.expiresAt,
                          )}
                          )
                        </span>
                      </p>

                      {salon.status === "active" &&
                      salon.latestOwnerInvitation.status === "pending" ? (
                        <PendingInviteQuickShare
                          organizationName={salon.name}
                          locationName={
                            salon.units.find(
                              (u) =>
                                u.id ===
                                salon.latestOwnerInvitation?.initialLocationId,
                            )?.name ?? salon.units[0]?.name
                          }
                          roleName="Proprietário"
                          cachedInvitePath={
                            state.ok && state.organizationId === salon.id
                              ? state.invitePath
                              : null
                          }
                          onGenerateLink={() =>
                            regenerateOwnerInviteLinkAction({
                              organizationId: salon.id,
                              email: salon.latestOwnerInvitation!.email,
                              initialLocationId:
                                salon.latestOwnerInvitation!.initialLocationId,
                            })
                          }
                        />
                      ) : null}
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Sheet de provisionamento de novo salão */}
      <Sheet
        open={sheetOpen}
        onOpenChange={(open) => {
          setSheetOpen(open);
          if (!open && state.ok) {
            router.refresh();
          }
        }}
        side="right"
        title="Provisionar novo salão"
        description="Cria empresa, unidade inicial e convite de uso único ao proprietário em uma única transação."
      >
        <div className="space-y-5">
          {state.error ? (
            <Alert variant="destructive" title="Não foi possível cadastrar">
              {state.error}
            </Alert>
          ) : null}

          {state.ok && state.invitePath ? (
            <Alert variant="success" title="Salão provisionado com sucesso">
              <div className="space-y-3">
                <p>
                  <strong>{state.organizationName}</strong> (unidade{" "}
                  <strong>{state.initialLocationName}</strong>) criado com
                  convite de proprietário para{" "}
                  <strong>{state.ownerEmail}</strong>.
                </p>
                <p className="text-xs text-muted-foreground">
                  Nenhum e-mail real foi enviado nesta etapa. Envie pelo
                  WhatsApp ou copie o link único abaixo — ele é exibido apenas
                  uma vez.
                </p>
                <InviteShareButtons
                  invitePath={state.invitePath}
                  organizationName={state.organizationName ?? ""}
                  locationName={state.initialLocationName}
                  roleName="Proprietário"
                />
                {state.organizationId ? (
                  <div className="pt-1">
                    <Link
                      href={`/admin/saloes/${state.organizationId}`}
                      className={buttonVariants({
                        variant: "outline",
                        size: "sm",
                      })}
                    >
                      Abrir ficha do salão
                    </Link>
                  </div>
                ) : null}
              </div>
            </Alert>
          ) : null}

          <form action={formAction} className="space-y-4" noValidate>
            <Field
              label="Nome do salão (empresa)"
              htmlFor={orgNameId}
              required
            >
              <Input
                id={orgNameId}
                name="organizationName"
                type="text"
                autoComplete="organization"
                placeholder="Ex.: Salão Brilho"
                required
                disabled={pending}
                onChange={(e) => {
                  if (!orgSlugTouched) {
                    setOrgSlugValue(toSlugSuggestion(e.target.value));
                  }
                }}
              />
            </Field>

            <Field
              label="Identificador do salão (slug)"
              htmlFor={orgSlugId}
              hint="Usado na URL do salão (letras minúsculas, números e hífen)."
              required
            >
              <Input
                id={orgSlugId}
                name="organizationSlug"
                type="text"
                autoComplete="off"
                value={orgSlugValue}
                onChange={(e) => {
                  setOrgSlugTouched(true);
                  setOrgSlugValue(e.target.value.toLowerCase());
                }}
                placeholder="salao-brilho"
                required
                disabled={pending}
              />
            </Field>

            <div className="border-t border-border pt-4 space-y-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Unidade inicial
              </p>

              <Field
                label="Nome da unidade inicial"
                htmlFor={locNameId}
                required
              >
                <Input
                  id={locNameId}
                  name="initialLocationName"
                  type="text"
                  autoComplete="off"
                  defaultValue="Matriz"
                  required
                  disabled={pending}
                  onChange={(e) => {
                    if (!locSlugTouched) {
                      setLocSlugValue(toSlugSuggestion(e.target.value));
                    }
                  }}
                />
              </Field>

              <Field
                label="Identificador da unidade (slug)"
                htmlFor={locSlugId}
                required
              >
                <Input
                  id={locSlugId}
                  name="initialLocationSlug"
                  type="text"
                  autoComplete="off"
                  value={locSlugValue}
                  onChange={(e) => {
                    setLocSlugTouched(true);
                    setLocSlugValue(e.target.value.toLowerCase());
                  }}
                  required
                  disabled={pending}
                />
              </Field>

              <Field
                label="Fuso horário da unidade"
                htmlFor={tzId}
                required
              >
                <Input
                  id={tzId}
                  name="initialLocationTimezone"
                  type="text"
                  autoComplete="off"
                  defaultValue="America/Cuiaba"
                  required
                  disabled={pending}
                />
              </Field>
            </div>

            <div className="border-t border-border pt-4 space-y-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Convite do proprietário inicial
              </p>

              <Field
                label="E-mail do proprietário"
                htmlFor={ownerEmailId}
                hint="Se já houver conta com este e-mail, o vínculo será adicionado sem duplicar login."
                required
              >
                <Input
                  id={ownerEmailId}
                  name="ownerEmail"
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  placeholder="proprietario@salao.com.br"
                  required
                  disabled={pending}
                />
              </Field>

              <Field
                label="Validade do convite (horas)"
                htmlFor={expiryId}
                hint="Entre 1 e 168 horas (padrão: 72 horas)."
                required
              >
                <Input
                  id={expiryId}
                  name="expiresInHours"
                  type="number"
                  autoComplete="off"
                  min={1}
                  max={168}
                  defaultValue={72}
                  required
                  disabled={pending}
                />
              </Field>
            </div>

            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="w-full"
              disabled={pending}
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              {pending
                ? "Provisionando salão..."
                : "Criar salão e gerar convite"}
            </Button>
          </form>
        </div>
      </Sheet>
    </div>
  );
}

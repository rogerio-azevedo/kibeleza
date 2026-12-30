import {
  Activity,
  ArrowRight,
  Building2,
  CheckCircle2,
  Clock,
  Lock,
  MapPin,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { CreateUnitSheet } from "@/components/locations/create-unit-sheet";
import { AppShell, type ShellNavItem } from "@/components/shell/app-shell";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { AppShellSkeleton } from "@/components/ui/loading-skeletons";
import { formatDateTimePtBr } from "@/lib/format";
import { getServerSession } from "@/modules/auth/session";
import { ROLE_LABELS } from "@/modules/authorization/permissions";
import { checkOrganizationAccess } from "@/modules/authorization/service";
import { listAuthorizedContextsForUser } from "@/modules/contexts/service";
import { getOrganizationOverview } from "@/modules/memberships/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Visão da organização",
};

const auditOutcomeLabels: Record<
  "succeeded" | "allowed" | "denied" | "failed",
  { label: string; variant: "success" | "info" | "destructive" | "warning" }
> = {
  succeeded: { label: "Concluído", variant: "success" },
  allowed: { label: "Permitido", variant: "info" },
  denied: { label: "Negado", variant: "destructive" },
  failed: { label: "Falha", variant: "warning" },
};

const auditActionLabels: Record<string, string> = {
  "auth.login.succeeded": "Login realizado",
  "auth.login.failed": "Tentativa de login negada",
  "auth.logout": "Saída de sessão",
  "auth.session.revoked": "Sessão revogada",
  "auth.session.rejected_inactive_account": "Sessão bloqueada por conta inativa",
  "auth.password_reset.requested": "Recuperação de senha solicitada",
  "auth.password_reset.delivery_unconfigured":
    "Recuperação solicitada sem provedor de e-mail",
  "auth.password_reset.completed": "Senha redefinida",
  "auth.password_reset.failed": "Falha na redefinição de senha",
  "bootstrap.completed": "Bootstrap inicial concluído",
  "platform.organization.provisioned": "Salão provisionado pela plataforma",
  "platform.organization.status_changed": "Situação da organização alterada",
  "platform.owner_invitation.reissued": "Convite de proprietário emitido",
  "platform.owner_invitation.revoked": "Convite de proprietário revogado",
  "location.created": "Nova unidade criada",
  "customer.created": "Cliente cadastrado",
  "customer.updated": "Cadastro de cliente atualizado",
  "customer.inactivated": "Cliente inativado",
  "customer.restored": "Cliente reativado",
  "customer.consent_recorded": "Consentimento de comunicação registrado",
  "staff.created": "Membro da equipe cadastrado",
  "staff.updated": "Cadastro da equipe atualizado",
  "staff.inactivated": "Membro da equipe inativado",
  "staff.restored": "Membro da equipe reativado",
  "professional.enabled": "Perfil profissional habilitado",
  "professional.updated": "Perfil profissional atualizado",
  "professional.inactivated": "Perfil profissional inativado",
  "professional.restored": "Perfil profissional reativado",
  "access_profile.created": "Perfil de acesso criado",
  "access_profile.updated": "Perfil de acesso atualizado",
  "access_profile.deactivated": "Perfil de acesso desativado",
  "access_profile.reactivated": "Perfil de acesso reativado",
  "access_profile.assigned": "Perfil de acesso atribuído",
  "access_profile.revoked": "Perfil de acesso revogado",
  "service_category.created": "Categoria de serviço criada",
  "service.created": "Serviço cadastrado",
  "service.updated": "Serviço atualizado",
  "service.inactivated": "Serviço inativado",
  "service.restored": "Serviço reativado",
  "professional_service.updated": "Habilitação de serviço atualizada",
  "location_hours.updated": "Horário comercial da unidade atualizado",
  "professional_schedule.updated": "Disponibilidade semanal atualizada",
  "professional_exception.created": "Exceção de agenda registrada",
  "professional_exception.deleted": "Exceção de agenda removida",
  "appointment.created": "Agendamento criado",
  "appointment.rescheduled": "Agendamento remarcado",
  "appointment.status_changed": "Status do agendamento atualizado",
  "appointment.cancelled": "Agendamento cancelado",
  "invitation.created": "Convite emitido",
  "invitation.accepted": "Convite aceito",
  "invitation.revoked": "Convite revogado",
  "invitation.rejected": "Convite rejeitado",
  "membership.revoked": "Vínculo revogado",
  "authz.denied": "Acesso negado pelo servidor",
};

const auditTargetTypeLabels: Record<string, string> = {
  organization: "organização",
  location: "unidade",
  location_by_id: "unidade",
  customer: "cliente",
  staff_member: "membro da equipe",
  professional_profile: "profissional",
  access_profile: "perfil de acesso",
  service_category: "categoria de serviço",
  service: "serviço",
  professional_service: "habilitação de serviço",
  appointment: "agendamento",
  schedule: "agenda",
  invitation: "convite",
  membership: "vínculo",
  session: "sessão",
  user_sessions: "sessões da conta",
  user: "conta",
  auth: "autenticação",
  password_reset: "redefinição de senha",
};

async function OrganizationOverviewContent({
  params,
}: {
  params: Promise<{ organizationSlug: string }>;
}) {
  const { organizationSlug } = await params;
  const actor = await getServerSession();
  if (!actor) {
    redirect(`/entrar?retorno=${encodeURIComponent(`/app/o/${organizationSlug}`)}`);
  }

  const orgScope = await checkOrganizationAccess({
    userId: actor.userId,
    organizationSlug,
    requiredPermission: "org:view",
  });

  if (!orgScope) {
    return (
      <AccessDeniedView
        title="Visão organizacional restrita"
        description="Sua conta não possui permissão de visão organizacional para esta empresa. Se você opera apenas uma unidade, acesse diretamente a unidade autorizada."
      />
    );
  }

  const [overview, contexts] = await Promise.all([
    getOrganizationOverview({ actor, organizationSlug }),
    listAuthorizedContextsForUser(actor.userId),
  ]);

  const navItems: ShellNavItem[] = [
    {
      href: `/app/o/${organizationSlug}`,
      label: "Visão da organização",
      group: "organizacao",
      icon: "building",
    },
    ...(overview.actorRoles.includes("proprietario")
      ? [
          {
            href: `/app/o/${organizationSlug}/perfis-acesso`,
            label: "Perfis de acesso",
            group: "organizacao" as const,
            icon: "profiles" as const,
          },
        ]
      : []),
    ...(contexts.locations.length + contexts.organizations.length > 1
      ? [
          {
            href: "/app/contextos",
            label: "Trocar contexto",
            group: "conta" as const,
            icon: "contexts" as const,
          },
        ]
      : []),
    {
      href: "/app/conta",
      label: "Minha conta e sessões",
      group: "conta",
      icon: "shield",
    },
  ];

  return (
    <AppShell
      user={{ name: actor.name, email: actor.email }}
      activeContext={{
        kind: "organization",
        organizationName: overview.organizationName,
        organizationSlug: overview.organizationSlug,
        roles: overview.actorRoles,
      }}
      navItems={navItems}
      availableLocations={contexts.locations}
      availableOrganizations={contexts.organizations}
    >
      <div className="space-y-6">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">
              <Building2 className="h-3 w-3" aria-hidden="true" />
              Organização
            </Badge>
            {overview.actorRoles.map((role) => (
              <Badge key={role} variant="accent">
                {ROLE_LABELS[role]}
              </Badge>
            ))}
          </div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
            {overview.organizationName}
          </h1>
          <p className="text-sm text-muted-foreground">
            Visão consolidada da organização, unidades vinculadas e trilha
            recente de auditoria de acessos.
          </p>
        </div>

        <section aria-labelledby="org-units-heading" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2
              id="org-units-heading"
              className="text-sm font-semibold uppercase tracking-wider text-muted-foreground"
            >
              Unidades cadastradas ({overview.locations.length})
            </h2>
            {overview.actorPermissions.includes("locations:manage") ? (
              <CreateUnitSheet
                organizationSlug={overview.organizationSlug}
                organizationName={overview.organizationName}
              />
            ) : null}
          </div>

          {overview.locations.length === 0 ? (
            <EmptyState
              icon={<MapPin className="h-5 w-5" aria-hidden="true" />}
              title="Nenhuma unidade cadastrada"
              description="Esta organização ainda não possui unidades registradas."
            />
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              {overview.locations.map((loc) => (
                <Card key={loc.id} className="flex flex-col justify-between">
                  <CardHeader>
                    <div className="flex items-start justify-between gap-2">
                      <CardTitle className="flex items-center gap-2 text-lg">
                        <MapPin
                          className="h-4 w-4 text-primary shrink-0"
                          aria-hidden="true"
                        />
                        <span>{loc.name}</span>
                      </CardTitle>
                      <Badge
                        variant={loc.status === "active" ? "success" : "warning"}
                      >
                        {loc.status === "active" ? "Ativa" : "Inativa"}
                      </Badge>
                    </div>
                    <CardDescription className="flex flex-wrap items-center gap-3">
                      <span className="inline-flex items-center gap-1 text-xs">
                        <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                        {loc.timezone}
                      </span>
                      <span className="text-xs">
                        {loc.activeMembersCount} vínculo(s) ativo(s)
                      </span>
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    {loc.userHasAccess && loc.status === "active" ? (
                      <Link
                        href={loc.href}
                        className={buttonVariants({
                          variant: "primary",
                          className: "w-full justify-between",
                        })}
                      >
                        <span>Entrar na unidade</span>
                        <ArrowRight className="h-4 w-4" aria-hidden="true" />
                      </Link>
                    ) : (
                      <div className="flex items-center gap-2 rounded-[10px] border border-border bg-muted/60 px-3 py-2.5 text-xs text-muted-foreground">
                        <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>
                          Sua conta não possui vínculo operacional explícito
                          nesta unidade.
                        </span>
                      </div>
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </section>

        {overview.actorPermissions.includes("audit:view") ? (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-primary" aria-hidden="true" />
                Auditoria recente de acessos
              </CardTitle>
              <CardDescription>
                Eventos registrados sem senhas, tokens ou dados sensíveis
                desnecessários.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {overview.recentAuditEvents.length === 0 ? (
                <EmptyState
                  icon={<CheckCircle2 className="h-5 w-5" aria-hidden="true" />}
                  title="Sem eventos registrados"
                  description="As ações de autenticação, convites e autorizações desta organização aparecerão aqui."
                />
              ) : (
                <div className="divide-y divide-border">
                  {overview.recentAuditEvents.map((event) => {
                    const outcomeInfo = auditOutcomeLabels[event.outcome];
                    return (
                      <div
                        key={event.id}
                        className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium text-foreground">
                              {auditActionLabels[event.action] ?? event.action}
                            </span>
                            <Badge variant={outcomeInfo.variant}>
                              {outcomeInfo.label}
                            </Badge>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            Alvo:{" "}
                            {auditTargetTypeLabels[event.targetType] ??
                              "recurso operacional"}
                          </p>
                        </div>
                        <span className="text-xs text-muted-foreground shrink-0">
                          {formatDateTimePtBr(event.createdAt)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        ) : null}
      </div>
    </AppShell>
  );
}

export default function OrganizationOverviewPage({
  params,
}: {
  params: Promise<{ organizationSlug: string }>;
}) {
  return (
    <Suspense fallback={<AppShellSkeleton />}>
      <OrganizationOverviewContent params={params} />
    </Suspense>
  );
}

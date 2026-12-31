import {
  ArrowRight,
  Building2,
  CalendarDays,
  CheckCircle2,
  Clock,
  ContactRound,
  CreditCard,
  KeyRound,
  Landmark,
  MapPin,
  Percent,
  ReceiptText,
  Scissors,
  ShieldCheck,
  UserCog,
  Users,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getServerSession } from "@/modules/auth/session";
import {
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  type PermissionCode,
} from "@/modules/authorization/permissions";
import { checkLocationAccess } from "@/modules/authorization/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Início da unidade",
};

const permissionFriendlyLabels: Record<PermissionCode, string> = {
  "org:view": "Visão geral da organização",
  "org:manage": "Administração da organização",
  "locations:view": "Visualizar unidades autorizadas",
  "locations:manage": "Administrar unidades da organização",
  "operations:view": "Acesso operacional da unidade",
  "memberships:view": "Visualizar equipe e vínculos",
  "memberships:manage": "Revogar vínculos autorizados",
  "invitations:view": "Consultar convites da unidade",
  "invitations:manage": "Emitir e revogar convites dentro da delegação",
  "audit:view": "Consultar eventos de auditoria",
  "clients:view": "Consultar base de clientes do salão",
  "clients:manage": "Cadastrar, editar e inativar clientes",
  "team:view": "Consultar equipe e profissionais",
  "team:manage": "Cadastrar, editar e vincular equipe e profissionais",
  "services:view": "Consultar serviços, preços e disponibilidade",
  "services:manage": "Gerenciar catálogo de serviços e grades de horários",
  "compensation:view": "Remuneração e comissões (restrito)",
  "schedule:view": "Consultar agenda operacional da unidade",
  "schedule:manage": "Agendar, remarcar e cancelar atendimentos",
  "schedule:view_own": "Consultar a própria agenda profissional",
  "commands:view": "Consultar comandas e histórico de atendimento",
  "commands:view_own": "Consultar apenas itens próprios em comandas",
  "commands:manage": "Abrir, editar e preparar comandas",
  "commands:discount": "Aplicar descontos e ajustes de preço autorizados",
  "commands:cancel": "Cancelar comandas abertas com motivo",
  "products:view": "Consultar catálogo de produtos e disponibilidade",
  "products:manage": "Gerenciar catálogo de produtos de revenda e consumo",
  "products:cost_view": "Visualizar custo, margem e valor de estoque",
  "inventory:view": "Consultar saldos, alertas de mínimo e movimentações",
  "inventory:manage": "Administrar entradas, transferências, devoluções físicas e inventário",
  "inventory:consume": "Registrar consumo interno de materiais em atendimentos",
  "payments:config_view": "Consultar meios de pagamento e taxas da unidade",
  "payments:config_manage": "Configurar meios, bandeiras, parcelas e taxas",
  "payments:record": "Lançar pagamentos divididos e troco na comanda",
  "payments:credit_sale": "Autorizar venda a prazo (conta a receber)",
  "payments:reverse": "Estornar lançamentos de pagamento com motivo",
  "commands:close": "Fechar comandas no caixa (checkout atômico)",
  "commands:refund": "Estornar comandas encerradas com compensação",
  "cash:operate": "Abrir/fechar turno de caixa, sangria e suprimento",
  "cash:manage": "Gerenciar turnos, conferências e divergências de caixa",
  "finance:view": "Consultar contas financeiras, a receber e a pagar",
  "finance:manage": "Gerenciar contas, despesas e liquidações manuais",
  "finance:transfer": "Registrar transferências entre contas",
  "commissions:view_own": "Consultar a própria comissão e gorjetas (se autorizado)",
  "commissions:view_all": "Consultar comissões e repasses de toda a equipe",
  "commissions:rules_manage": "Configurar regras e política de comissionamento",
  "commissions:payout_manage": "Registrar repasses e baixas manuais de comissão",
  "commissions:adjust": "Registrar ajustes compensatórios de comissão",
  "fiscal:view": "Consultar central fiscal, notas autorizadas, XML e PDF",
  "fiscal:issuers_manage": "Configurar estabelecimentos emissores e certificado digital A1",
  "fiscal:tax_config_manage": "Configurar perfis tributários de serviços e mercadorias",
  "fiscal:emit": "Solicitar emissão fiscal no fechamento de comanda",
  "fiscal:reprocess": "Consultar autoridade, corrigir pendências e reprocessar notas",
  "fiscal:cancel": "Solicitar cancelamento formal de documentos fiscais",
  "profile:view_own": "Próprio perfil operacional",
};

async function UnitHomeContent({
  params,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
}) {
  const { organizationSlug, locationSlug } = await params;
  const actor = await getServerSession();
  if (!actor) {
    redirect(
      `/entrar?retorno=${encodeURIComponent(
        `/app/o/${organizationSlug}/u/${locationSlug}`,
      )}`,
    );
  }

  const scope = await checkLocationAccess({
    userId: actor.userId,
    organizationSlug,
    locationSlug,
    requiredPermission: "operations:view",
  });

  if (!scope) {
    return <AccessDeniedView />;
  }

  const unitBase = `/app/o/${scope.organizationSlug}/u/${scope.locationSlug}`;
  const canSeeSchedule =
    scope.permissions.includes("schedule:view") ||
    scope.permissions.includes("schedule:view_own");
  const canSeeCommands =
    scope.permissions.includes("commands:view") ||
    scope.permissions.includes("commands:view_own");
  const canSeeCash =
    scope.permissions.includes("cash:operate") ||
    scope.permissions.includes("cash:manage") ||
    scope.permissions.includes("finance:view");
  const canSeePaymentConfig = scope.permissions.includes(
    "payments:config_view",
  );
  const canSeeCommissions =
    scope.permissions.includes("commissions:view_all") ||
    scope.permissions.includes("commissions:view_own");
  const canSeeCustomers = scope.permissions.includes("clients:view");
  const canSeeTeam = scope.permissions.includes("team:view");
  const canSeeServices = scope.permissions.includes("services:view");
  const canSeeAccess =
    scope.permissions.includes("memberships:view") ||
    scope.permissions.includes("invitations:view");

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">
            <Building2 className="h-3 w-3" aria-hidden="true" />
            {scope.organizationName}
          </Badge>
          <Badge variant="outline">
            <MapPin className="h-3 w-3 text-primary" aria-hidden="true" />
            {scope.locationName}
          </Badge>
          <Badge variant="outline">
            <Clock className="h-3 w-3" aria-hidden="true" />
            {scope.locationTimezone}
          </Badge>
        </div>

        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
          Olá, {actor.name}
        </h1>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Você está operando na unidade{" "}
          <strong className="font-medium text-foreground">
            {scope.locationName}
          </strong>{" "}
          de{" "}
          <strong className="font-medium text-foreground">
            {scope.organizationName}
          </strong>
          . Todos os acessos exibidos abaixo são validados no servidor para este
          contexto.
        </p>
      </div>

      {/* Destinos reais permitidos nesta fundação */}
      <section aria-labelledby="destinos-heading" className="space-y-3">
        <h2
          id="destinos-heading"
          className="text-sm font-semibold uppercase tracking-wider text-muted-foreground"
        >
          Destinos disponíveis para seu perfil
        </h2>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {canSeeSchedule ? (
            <Card className="flex flex-col justify-between">
              <CardHeader>
                <div className="mb-1 flex h-9 w-9 items-center justify-center rounded-[10px] bg-secondary text-primary">
                  <CalendarDays className="h-4 w-4" aria-hidden="true" />
                </div>
                <CardTitle className="text-base">Agenda</CardTitle>
                <CardDescription>
                  {scope.permissions.includes("schedule:view")
                    ? "Visualize horários livres, pausas, bloqueios e agende, remarque ou cancele atendimentos."
                    : "Acompanhe exclusivamente seus próprios atendimentos agendados nesta unidade."}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Link
                  href={`${unitBase}/agenda`}
                  className={buttonVariants({
                    variant: "primary",
                    size: "sm",
                    className: "w-full justify-between",
                  })}
                >
                  <span>Abrir agenda</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </CardContent>
            </Card>
          ) : null}

          {canSeeCommands ? (
            <Card className="flex flex-col justify-between">
              <CardHeader>
                <div className="mb-1 flex h-9 w-9 items-center justify-center rounded-[10px] bg-secondary text-primary">
                  <ReceiptText className="h-4 w-4" aria-hidden="true" />
                </div>
                <CardTitle className="text-base">Comandas</CardTitle>
                <CardDescription>
                  {scope.permissions.includes("commands:view")
                    ? "Abra comandas pela agenda ou avulsas, agrupe atendimentos, lance produtos, gorjetas e descontos."
                    : "Consulte exclusivamente os itens de atendimento vinculados ao seu perfil profissional."}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Link
                  href={`${unitBase}/comandas`}
                  className={buttonVariants({
                    variant: "outline",
                    size: "sm",
                    className: "w-full justify-between",
                  })}
                >
                  <span>Abrir comandas</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </CardContent>
            </Card>
          ) : null}

          {canSeeCash ? (
            <Card className="flex flex-col justify-between">
              <CardHeader>
                <div className="mb-1 flex h-9 w-9 items-center justify-center rounded-[10px] bg-secondary text-primary">
                  <Landmark className="h-4 w-4" aria-hidden="true" />
                </div>
                <CardTitle className="text-base">
                  {scope.permissions.includes("finance:view")
                    ? "Caixa e contas"
                    : "Caixa da unidade"}
                </CardTitle>
                <CardDescription>
                  {scope.permissions.includes("finance:view")
                    ? "Turnos de caixa, saldos por conta, contas a receber, contas a pagar e transferências reconciliáveis."
                    : "Abra e feche o turno do caixa físico da unidade, registre suprimentos e sangrias."}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Link
                  href={`${unitBase}/caixa`}
                  className={buttonVariants({
                    variant: "outline",
                    size: "sm",
                    className: "w-full justify-between",
                  })}
                >
                  <span>Abrir caixa</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </CardContent>
            </Card>
          ) : null}

          {canSeePaymentConfig ? (
            <Card className="flex flex-col justify-between">
              <CardHeader>
                <div className="mb-1 flex h-9 w-9 items-center justify-center rounded-[10px] bg-secondary text-primary">
                  <CreditCard className="h-4 w-4" aria-hidden="true" />
                </div>
                <CardTitle className="text-base">Meios de pagamento</CardTitle>
                <CardDescription>
                  Configure meios aceitos, bandeiras, limites de parcelas,
                  prazos de liquidação e taxas de referência.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Link
                  href={`${unitBase}/pagamentos`}
                  className={buttonVariants({
                    variant: "outline",
                    size: "sm",
                    className: "w-full justify-between",
                  })}
                >
                  <span>Configurar pagamentos</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </CardContent>
            </Card>
          ) : null}

          {canSeeCommissions ? (
            <Card className="flex flex-col justify-between">
              <CardHeader>
                <div className="mb-1 flex h-9 w-9 items-center justify-center rounded-[10px] bg-secondary text-primary">
                  <Percent className="h-4 w-4" aria-hidden="true" />
                </div>
                <CardTitle className="text-base">
                  {scope.permissions.includes("commissions:view_all")
                    ? "Comissões e repasses"
                    : "Minhas comissões"}
                </CardTitle>
                <CardDescription>
                  {scope.permissions.includes("commissions:view_all")
                    ? "Apuração por serviço realizado, política de base/reconhecimento, gorjetas separadas e baixas manuais."
                    : "Consulte exclusivamente suas comissões apuradas e gorjetas registradas nesta unidade."}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Link
                  href={`${unitBase}/comissoes`}
                  className={buttonVariants({
                    variant: "outline",
                    size: "sm",
                    className: "w-full justify-between",
                  })}
                >
                  <span>Abrir comissões</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </CardContent>
            </Card>
          ) : null}

          {canSeeCustomers ? (
            <Card className="flex flex-col justify-between">
              <CardHeader>
                <div className="mb-1 flex h-9 w-9 items-center justify-center rounded-[10px] bg-secondary text-primary">
                  <ContactRound className="h-4 w-4" aria-hidden="true" />
                </div>
                <CardTitle className="text-base">Clientes</CardTitle>
                <CardDescription>
                  Busque clientes do salão, faça cadastro rápido na recepção e
                  mantenha dados e consentimentos atualizados.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Link
                  href={`${unitBase}/clientes`}
                  className={buttonVariants({
                    variant: canSeeSchedule ? "outline" : "primary",
                    size: "sm",
                    className: "w-full justify-between",
                  })}
                >
                  <span>Abrir clientes</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </CardContent>
            </Card>
          ) : null}

          {canSeeTeam ? (
            <Card className="flex flex-col justify-between">
              <CardHeader>
                <div className="mb-1 flex h-9 w-9 items-center justify-center rounded-[10px] bg-secondary text-primary">
                  <UserCog className="h-4 w-4" aria-hidden="true" />
                </div>
                <CardTitle className="text-base">
                  Equipe e profissionais
                </CardTitle>
                <CardDescription>
                  Gerencie colaboradores, profissionais que atendem na agenda
                  (mesmo sem login) e vínculos por unidade.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Link
                  href={`${unitBase}/equipe`}
                  className={buttonVariants({
                    variant: canSeeCustomers ? "outline" : "primary",
                    size: "sm",
                    className: "w-full justify-between",
                  })}
                >
                  <span>Abrir equipe</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </CardContent>
            </Card>
          ) : null}

          {canSeeServices ? (
            <Card className="flex flex-col justify-between">
              <CardHeader>
                <div className="mb-1 flex h-9 w-9 items-center justify-center rounded-[10px] bg-secondary text-primary">
                  <Scissors className="h-4 w-4" aria-hidden="true" />
                </div>
                <CardTitle className="text-base">Serviços e horários</CardTitle>
                <CardDescription>
                  Catálogo de serviços, habilitações por profissional, horários
                  semanais, pausas e exceções da unidade.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Link
                  href={`${unitBase}/servicos`}
                  className={buttonVariants({
                    variant: "outline",
                    size: "sm",
                    className: "w-full justify-between",
                  })}
                >
                  <span>Abrir serviços e horários</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </CardContent>
            </Card>
          ) : null}

          {canSeeAccess ? (
            <Card className="flex flex-col justify-between">
              <CardHeader>
                <div className="mb-1 flex h-9 w-9 items-center justify-center rounded-[10px] bg-secondary text-primary">
                  <Users className="h-4 w-4" aria-hidden="true" />
                </div>
                <CardTitle className="text-base">Acessos e convites</CardTitle>
                <CardDescription>
                  Consulte vínculos ativos desta unidade, emita convites
                  controlados e revogue acessos quando necessário.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Link
                  href={`${unitBase}/acessos`}
                  className={buttonVariants({
                    variant: canSeeCustomers ? "outline" : "primary",
                    size: "sm",
                    className: "w-full justify-between",
                  })}
                >
                  <span>Gerenciar acessos</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </CardContent>
            </Card>
          ) : null}

          {scope.canViewOrganization ? (
            <Card className="flex flex-col justify-between">
              <CardHeader>
                <div className="mb-1 flex h-9 w-9 items-center justify-center rounded-[10px] bg-secondary text-primary">
                  <Building2 className="h-4 w-4" aria-hidden="true" />
                </div>
                <CardTitle className="text-base">Visão da organização</CardTitle>
                <CardDescription>
                  Acompanhe todas as unidades de {scope.organizationName} e a
                  trilha recente de auditoria.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Link
                  href={`/app/o/${scope.organizationSlug}`}
                  className={buttonVariants({
                    variant: "outline",
                    size: "sm",
                    className: "w-full justify-between",
                  })}
                >
                  <span>Abrir organização</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </CardContent>
            </Card>
          ) : null}

          <Card className="flex flex-col justify-between">
            <CardHeader>
              <div className="mb-1 flex h-9 w-9 items-center justify-center rounded-[10px] bg-secondary text-primary">
                <KeyRound className="h-4 w-4" aria-hidden="true" />
              </div>
              <CardTitle className="text-base">Minha conta e sessões</CardTitle>
              <CardDescription>
                Consulte seus dados de identidade e encerre sessões ativas em
                outros dispositivos.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Link
                href="/app/conta"
                className={buttonVariants({
                  variant: "outline",
                  size: "sm",
                  className: "w-full justify-between",
                })}
              >
                <span>Ver sessões</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </CardContent>
          </Card>
        </div>
      </section>

      {/* Papéis e capacidades efetivas no contexto */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
            Papéis e permissões nesta unidade
          </CardTitle>
          <CardDescription>
            Atribuições válidas exclusivamente para {scope.locationName}. A
            troca de unidade carrega um novo conjunto de autorizações no
            servidor.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            {scope.roles.map((role) => (
              <div
                key={role}
                className="rounded-[10px] border border-border bg-muted/50 p-3.5 space-y-1"
              >
                <div className="flex items-center gap-2">
                  <Badge variant="accent">{ROLE_LABELS[role]}</Badge>
                </div>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  {ROLE_DESCRIPTIONS[role]}
                </p>
              </div>
            ))}
          </div>

          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Capacidades autorizadas
            </p>
            <ul className="grid gap-2 sm:grid-cols-2">
              {scope.permissions.map((perm) => (
                <li
                  key={perm}
                  className="flex items-center gap-2 text-xs text-foreground"
                >
                  <CheckCircle2
                    className="h-3.5 w-3.5 shrink-0 text-success"
                    aria-hidden="true"
                  />
                  <span>{permissionFriendlyLabels[perm] ?? perm}</span>
                </li>
              ))}
            </ul>
          </div>
        </CardContent>
      </Card>

      <Alert variant="info" title="Operação ativa (Agenda, Comandas, Serviços, Equipe e Clientes)">
        Recepção, agendamentos e comandas de atendimento estão ativos nesta
        unidade com isolamento de dados e histórico auditado. Nenhum envio
        externo ou transação financeira externa é disparado automaticamente.
      </Alert>
    </div>
  );
}

export default function UnitHomePage({
  params,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-10 w-64" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        </div>
      }
    >
      <UnitHomeContent params={params} />
    </Suspense>
  );
}

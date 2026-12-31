import { ProfessionalShell } from "@/components/professional/professional-shell";
import { isProfessionalPortalOnly } from "@/modules/professional-portal/policy";
import { redirect } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { FiscalToastCenter } from "@/components/fiscal/fiscal-toast-center";
import { AppShell, type ShellNavItem } from "@/components/shell/app-shell";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { AppShellSkeleton } from "@/components/ui/loading-skeletons";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import { listAuthorizedContextsForUser } from "@/modules/contexts/service";

export const instant = false;

async function UnitShellGuard({
  params,
  children,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
  children: ReactNode;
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
    return (
      <AccessDeniedView
        title="Acesso negado a esta unidade"
        description="Sua conta não possui vínculo ativo ou permissão para operar a unidade solicitada. O contexto ativo foi protegido pelo servidor."
      />
    );
  }

  const contexts = await listAuthorizedContextsForUser(actor.userId);
  const unitBase = `/app/o/${scope.organizationSlug}/u/${scope.locationSlug}`;

  if (isProfessionalPortalOnly(scope)) {
    return <ProfessionalShell organizationName={scope.organizationName} locationName={scope.locationName} unitBase={unitBase} canViewCommissions={scope.permissions.includes("commissions:view_own")} multipleContexts={contexts.locations.length + contexts.organizations.length > 1}>{children}</ProfessionalShell>;
  }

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
  const canSeeProductsInventory =
    scope.permissions.includes("products:view") ||
    scope.permissions.includes("products:manage") ||
    scope.permissions.includes("inventory:view") ||
    scope.permissions.includes("inventory:manage");
  const canSeeFiscal =
    scope.permissions.includes("fiscal:view") ||
    scope.permissions.includes("fiscal:issuers_manage") ||
    scope.permissions.includes("fiscal:tax_config_manage");
  const canSeeAccessMenu =
    scope.permissions.includes("memberships:view") ||
    scope.permissions.includes("invitations:view");
  const canManageProfiles =
    scope.canViewOrganization && scope.roles.includes("proprietario");

  const navItems: ShellNavItem[] = [
    {
      href: unitBase,
      label: "Início da unidade",
      group: "operacao",
      icon: "home",
    },
    ...(canSeeSchedule
      ? [
          {
            href: `${unitBase}/agenda`,
            label: "Agenda",
            group: "operacao" as const,
            icon: "schedule" as const,
            matchPrefix: true,
          },
        ]
      : []),
    ...(canSeeCommands
      ? [
          {
            href: `${unitBase}/comandas`,
            label: "Comandas",
            group: "operacao" as const,
            icon: "commands" as const,
            matchPrefix: true,
          },
        ]
      : []),
    ...(canSeeCash
      ? [
          {
            href: `${unitBase}/caixa`,
            label: scope.permissions.includes("finance:view")
              ? "Caixa e contas"
              : "Caixa da unidade",
            group: "operacao" as const,
            icon: "cash" as const,
            matchPrefix: true,
          },
        ]
      : []),
    ...(canSeePaymentConfig
      ? [
          {
            href: `${unitBase}/pagamentos`,
            label: "Meios de pagamento",
            group: "operacao" as const,
            icon: "payments" as const,
            matchPrefix: true,
          },
        ]
      : []),
    ...(canSeeCommissions
      ? [
          {
            href: `${unitBase}/comissoes`,
            label: scope.permissions.includes("commissions:view_all")
              ? "Comissões"
              : "Minhas comissões",
            group: "operacao" as const,
            icon: "commissions" as const,
            matchPrefix: true,
          },
        ]
      : []),
    ...(canSeeCustomers
      ? [
          {
            href: `${unitBase}/clientes`,
            label: "Clientes",
            group: "operacao" as const,
            icon: "customers" as const,
            matchPrefix: true,
          },
        ]
      : []),
    ...(canSeeTeam
      ? [
          {
            href: `${unitBase}/equipe`,
            label: "Equipe",
            group: "operacao" as const,
            icon: "team" as const,
            matchPrefix: true,
          },
        ]
      : []),
    ...(canSeeServices
      ? [
          {
            href: `${unitBase}/servicos`,
            label: "Serviços e horários",
            group: "operacao" as const,
            icon: "services" as const,
            matchPrefix: true,
          },
        ]
      : []),
    ...(canSeeServices
      ? [{href:`${unitBase}/pacotes`,label:"Pacotes dos clientes",group:"operacao" as const,icon:"services" as const,matchPrefix:true}]
      : []),
    ...(canSeeProductsInventory
      ? [
          {
            href: `${unitBase}/produtos`,
            label:
              scope.permissions.includes("inventory:view") ||
              scope.permissions.includes("inventory:manage")
                ? "Produtos e estoque"
                : "Produtos",
            group: "operacao" as const,
            icon: "products" as const,
            matchPrefix: true,
          },
        ]
      : []),
    ...(canSeeFiscal
      ? [
          {
            href: `${unitBase}/fiscal`,
            label: "Central fiscal",
            group: "operacao" as const,
            icon: "fiscal" as const,
            matchPrefix: true,
          },
        ]
      : []),
    ...(canSeeAccessMenu
      ? [
          {
            href: `${unitBase}/acessos`,
            label: "Acessos e convites",
            group: "operacao" as const,
            icon: "users" as const,
          },
        ]
      : []),
    ...(scope.canViewOrganization
      ? [
          {
            href: `/app/o/${scope.organizationSlug}`,
            label: "Visão da organização",
            group: "organizacao" as const,
            icon: "building" as const,
          },
        ]
      : []),
    ...(canManageProfiles
      ? [
          {
            href: `/app/o/${scope.organizationSlug}/perfis-acesso`,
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
        kind: "location",
        organizationName: scope.organizationName,
        organizationSlug: scope.organizationSlug,
        locationName: scope.locationName,
        locationSlug: scope.locationSlug,
        roles: scope.roles,
      }}
      navItems={navItems}
      availableLocations={contexts.locations}
      availableOrganizations={contexts.organizations}
    >
      {children}
      <FiscalToastCenter
        organizationSlug={scope.organizationSlug}
        locationSlug={scope.locationSlug}
      />
    </AppShell>
  );
}

export default function UnitLayout({
  params,
  children,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
  children: ReactNode;
}) {
  return (
    <Suspense fallback={<AppShellSkeleton />}>
      <UnitShellGuard params={params}>{children}</UnitShellGuard>
    </Suspense>
  );
}

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AccessProfilesManager } from "@/components/access/access-profiles-manager";
import { AppShell, type ShellNavItem } from "@/components/shell/app-shell";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { AppShellSkeleton } from "@/components/ui/loading-skeletons";
import { listOrganizationAccessProfiles } from "@/modules/access-profiles/service";
import { getServerSession } from "@/modules/auth/session";
import { checkOrganizationAccess } from "@/modules/authorization/service";
import { listAuthorizedContextsForUser } from "@/modules/contexts/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Perfis de acesso",
};

async function AccessProfilesPageContent({
  params,
}: {
  params: Promise<{ organizationSlug: string }>;
}) {
  const { organizationSlug } = await params;
  const actor = await getServerSession();
  if (!actor) {
    redirect(
      `/entrar?retorno=${encodeURIComponent(`/app/o/${organizationSlug}/perfis-acesso`)}`,
    );
  }

  const orgScope = await checkOrganizationAccess({
    userId: actor.userId,
    organizationSlug,
    requiredPermission: "org:manage",
  });

  if (!orgScope || !orgScope.roles.includes("proprietario")) {
    return (
      <AccessDeniedView
        title="Gestão de perfis restrita ao proprietário"
        description="Apenas o proprietário deste salão pode criar, editar ou desativar perfis de acesso personalizáveis."
      />
    );
  }

  const [data, contexts] = await Promise.all([
    listOrganizationAccessProfiles({ actor, organizationSlug }),
    listAuthorizedContextsForUser(actor.userId),
  ]);

  const navItems: ShellNavItem[] = [
    {
      href: `/app/o/${organizationSlug}`,
      label: "Visão da organização",
      group: "organizacao",
      icon: "building",
    },
    {
      href: `/app/o/${organizationSlug}/perfis-acesso`,
      label: "Perfis de acesso",
      group: "organizacao",
      icon: "profiles",
    },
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
        organizationName: data.organizationName,
        organizationSlug: data.organizationSlug,
        roles: orgScope.roles,
      }}
      navItems={navItems}
      availableLocations={contexts.locations}
      availableOrganizations={contexts.organizations}
    >
      <AccessProfilesManager data={data} />
    </AppShell>
  );
}

export default function OrganizationAccessProfilesPage({
  params,
}: {
  params: Promise<{ organizationSlug: string }>;
}) {
  return (
    <Suspense fallback={<AppShellSkeleton />}>
      <AccessProfilesPageContent params={params} />
    </Suspense>
  );
}

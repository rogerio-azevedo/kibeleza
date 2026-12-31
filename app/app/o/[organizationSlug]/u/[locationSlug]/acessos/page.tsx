import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { UnitAccessManager } from "@/components/access/unit-access-manager";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { listActiveCustomProfilesForOwner } from "@/modules/access-profiles/service";
import { getServerSession } from "@/modules/auth/session";
import { getDelegableLocationRoles } from "@/modules/authorization/permissions";
import { checkLocationAccess, checkOrganizationAccess } from "@/modules/authorization/service";
import { listLocationInvitations } from "@/modules/invitations/service";
import { listProfessionalAccountOptions } from "@/modules/memberships/professional-account-link";
import { listLocationMemberships } from "@/modules/memberships/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Acessos e convites",
};

async function UnitAccessContent({
  params,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
}) {
  const { organizationSlug, locationSlug } = await params;
  const actor = await getServerSession();
  if (!actor) {
    redirect(
      `/entrar?retorno=${encodeURIComponent(
        `/app/o/${organizationSlug}/u/${locationSlug}/acessos`,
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

  const canViewMemberships = scope.permissions.includes("memberships:view");
  const canViewInvitations = scope.permissions.includes("invitations:view");

  if (!canViewMemberships && !canViewInvitations) {
    return (
      <AccessDeniedView
        title="Gestão de acessos restrita"
        description="Seu perfil nesta unidade não possui permissão para visualizar ou gerenciar vínculos e convites."
        primaryHref={`/app/o/${scope.organizationSlug}/u/${scope.locationSlug}`}
        primaryLabel="Voltar para a unidade"
      />
    );
  }

  const canManageAccessProfiles =
    scope.canViewOrganization && scope.roles.includes("proprietario");

  const ownerScope = canManageAccessProfiles && scope.permissions.includes("memberships:manage")
    ? await checkOrganizationAccess({userId: actor.userId, organizationSlug, requiredPermission: "org:manage", auditDenied: false})
    : null;
  const canLinkProfessionalAccounts = ownerScope?.roles.includes("proprietario") === true;
  const [memberships, invitations, activeCustomProfiles, professionalAccounts] = await Promise.all([
    canViewMemberships
      ? listLocationMemberships({ actor, organizationSlug, locationSlug })
      : Promise.resolve([]),
    canViewInvitations
      ? listLocationInvitations({ actor, organizationSlug, locationSlug })
      : Promise.resolve([]),
    canManageAccessProfiles
      ? listActiveCustomProfilesForOwner({
          organizationId: scope.organizationId,
        })
      : Promise.resolve([]),
    canLinkProfessionalAccounts
      ? listProfessionalAccountOptions({ actor, organizationSlug, locationSlug })
      : Promise.resolve(null),
  ]);

  const delegableRoles = getDelegableLocationRoles(
    scope.roles,
    scope.permissions,
  ).filter(role => role !== "profissional" || canLinkProfessionalAccounts);

  return (
    <UnitAccessManager
      actorUserId={actor.userId}
      organizationName={scope.organizationName}
      organizationSlug={scope.organizationSlug}
      locationSlug={scope.locationSlug}
      locationName={scope.locationName}
      locationTimezone={scope.locationTimezone}
      memberships={memberships}
      invitations={invitations}
      activeCustomProfiles={activeCustomProfiles.map((p) => ({
        id: p.id,
        name: p.name,
      }))}
      canManageAccessProfiles={canManageAccessProfiles}
      professionalAccounts={professionalAccounts}
      canManageMemberships={scope.permissions.includes("memberships:manage")}
      canManageInvitations={scope.permissions.includes("invitations:manage")}
      delegableRoles={delegableRoles}
    />
  );
}

export default function UnitAccessPage({
  params,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-9 w-56" />
          <Skeleton className="h-56 w-full" />
          <Skeleton className="h-56 w-full" />
        </div>
      }
    >
      <UnitAccessContent params={params} />
    </Suspense>
  );
}

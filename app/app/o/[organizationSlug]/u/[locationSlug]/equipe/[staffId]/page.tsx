import { ArrowLeft, UserCog } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { PersonCommercialConditionCard } from "@/components/commercial-conditions/person-commercial-condition-card";
import { ProfessionalCommissionsSection } from "@/components/commissions/professional-commissions-section";
import { getPersonCommercialCondition } from "@/modules/commercial-conditions/service";
import { TeamDetailManager } from "@/components/team/team-detail-manager";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { isDomainError } from "@/lib/errors";
import { getTodayIsoInTimeZone } from "@/lib/time-slots";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import {
  getOrganizationCommissionSettings,
  listCommissionRules,
} from "@/modules/commissions/service";
import { listLocationServicesCatalog } from "@/modules/services/service";
import type { TeamMemberDetailDTO } from "@/modules/team/schemas";
import { getTeamMemberDetail } from "@/modules/team/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Ficha da equipe",
};

async function TeamDetailContent({
  params,
}: {
  params: Promise<{
    organizationSlug: string;
    locationSlug: string;
    staffId: string;
  }>;
}) {
  const { organizationSlug, locationSlug, staffId } = await params;

  const actor = await getServerSession();
  if (!actor) {
    redirect(
      `/entrar?retorno=${encodeURIComponent(
        `/app/o/${organizationSlug}/u/${locationSlug}/equipe/${staffId}`,
      )}`,
    );
  }

  const scope = await checkLocationAccess({
    userId: actor.userId,
    organizationSlug,
    locationSlug,
    requiredPermission: "team:view",
  });

  if (!scope) {
    return (
      <AccessDeniedView
        title="Acesso negado à ficha da equipe"
        description="Seu perfil nesta unidade não possui permissão para consultar dados da equipe."
      />
    );
  }

  let member: TeamMemberDetailDTO | null = null;
  try {
    member = await getTeamMemberDetail({
      actor,
      organizationSlug,
      locationSlug,
      staffId,
    });
  } catch (error) {
    if (!isDomainError(error) || error.code !== "NOT_FOUND") {
      throw error;
    }
  }

  if (!member) {
    return (
      <div className="space-y-4">
        <Link
          href={`/app/o/${scope.organizationSlug}/u/${scope.locationSlug}/equipe`}
          className="inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Voltar para equipe
        </Link>
        <EmptyState
          icon={<UserCog className="h-5 w-5" aria-hidden="true" />}
          title="Membro da equipe não encontrado neste salão"
          description="O cadastro solicitado não existe ou pertence a outro salão."
          action={
            <Link
              href={`/app/o/${scope.organizationSlug}/u/${scope.locationSlug}/equipe`}
              className={buttonVariants({ variant: "primary", size: "sm" })}
            >
              Ver equipe
            </Link>
          }
        />
      </div>
    );
  }

  const canViewCommissions =
    Boolean(member.professional) &&
    (scope.permissions.includes("commissions:rules_manage") ||
      scope.permissions.includes("commissions:view_all"));

  const [commissionSettings, commissionRules, servicesCatalog, commercialCondition] =
    await Promise.all([
      canViewCommissions
        ? getOrganizationCommissionSettings({
            actor,
            organizationSlug,
            locationSlug,
          })
        : Promise.resolve(null),
      canViewCommissions
        ? listCommissionRules({
            actor,
            organizationSlug,
            locationSlug,
            includeInactive: true,
          })
        : Promise.resolve([]),
      canViewCommissions
        ? listLocationServicesCatalog({
            actor,
            organizationSlug,
            locationSlug,
            includeInactive: true,
          })
        : Promise.resolve(null),
      member.professional
        ? getPersonCommercialCondition({
            actor,
            organizationSlug,
            locationSlug,
            personId: member.personId,
          })
        : Promise.resolve(null),
    ]);

  return (
    <div className="space-y-6">
      <TeamDetailManager
        organizationSlug={scope.organizationSlug}
        locationSlug={scope.locationSlug}
        canManage={scope.permissions.includes("team:manage")}
        canInviteAccess={scope.permissions.includes("invitations:manage")}
        member={member}
      />
      {member.professional && commercialCondition ? (
        <PersonCommercialConditionCard
          organizationSlug={scope.organizationSlug}
          locationSlug={scope.locationSlug}
          subjectKind="professional"
          initialCondition={commercialCondition}
        />
      ) : null}
      {canViewCommissions &&
      member.professional &&
      commissionSettings &&
      servicesCatalog ? (
        <ProfessionalCommissionsSection
          organizationSlug={scope.organizationSlug}
          locationSlug={scope.locationSlug}
          locationId={scope.locationId}
          locationName={scope.locationName}
          todayIso={getTodayIsoInTimeZone(scope.locationTimezone)}
          professionalProfileId={member.professional.id}
          professionalDisplayName={member.professional.displayName}
          canManageRules={scope.permissions.includes(
            "commissions:rules_manage",
          )}
          settings={commissionSettings}
          rules={commissionRules}
          catalog={servicesCatalog}
        />
      ) : null}
    </div>
  );
}

export default function UnitTeamDetailPage({
  params,
}: {
  params: Promise<{
    organizationSlug: string;
    locationSlug: string;
    staffId: string;
  }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-44" />
          <Skeleton className="h-96 w-full" />
        </div>
      }
    >
      <TeamDetailContent params={params} />
    </Suspense>
  );
}

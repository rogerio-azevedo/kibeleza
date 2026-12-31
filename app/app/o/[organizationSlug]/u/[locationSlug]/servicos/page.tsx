import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { ServicesAndAvailabilityManager } from "@/components/services/services-and-availability-manager";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { getTodayIsoInTimeZone } from "@/lib/time-slots";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import type { ProfessionalScheduleOverviewDTO } from "@/modules/availability/schemas";
import {
  getLocationOperatingHours,
  getProfessionalScheduleOverview,
} from "@/modules/availability/service";
import {
  getOrganizationCommissionSettings,
  listCommissionRules,
} from "@/modules/commissions/service";
import { listLocationServicesCatalog } from "@/modules/services/service";
import { listEligibleProfessionalsForLocation } from "@/modules/team/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Serviços e disponibilidade",
};

async function ServicesPageContent({
  params,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
}) {
  const { organizationSlug, locationSlug } = await params;
  const actor = await getServerSession();
  if (!actor) {
    redirect(
      `/entrar?retorno=${encodeURIComponent(
        `/app/o/${organizationSlug}/u/${locationSlug}/servicos`,
      )}`,
    );
  }

  const scope = await checkLocationAccess({
    userId: actor.userId,
    organizationSlug,
    locationSlug,
    requiredPermission: "services:view",
  });

  if (!scope) {
    return (
      <AccessDeniedView
        title="Acesso negado a serviços e horários"
        description="Seu perfil nesta unidade não possui permissão para consultar o catálogo de serviços e grades de horários."
      />
    );
  }

  const canSeeCommissionsTab =
    scope.permissions.includes("commissions:rules_manage") ||
    scope.permissions.includes("commissions:view_all");

  const [catalog, professionals, operatingHours, commissionSettings, commissionRules] =
    await Promise.all([
      listLocationServicesCatalog({
        actor,
        organizationSlug,
        locationSlug,
        includeInactive: true,
      }),
      listEligibleProfessionalsForLocation({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
      }),
      getLocationOperatingHours({ actor, organizationSlug, locationSlug }),
      canSeeCommissionsTab
        ? getOrganizationCommissionSettings({
            actor,
            organizationSlug,
            locationSlug,
          })
        : Promise.resolve(null),
      canSeeCommissionsTab
        ? listCommissionRules({
            actor,
            organizationSlug,
            locationSlug,
            includeInactive: true,
          })
        : Promise.resolve([]),
    ]);

  const scheduleOverviews = await Promise.all(
    professionals.map((p) =>
      getProfessionalScheduleOverview({
        actor,
        organizationSlug,
        locationSlug,
        professionalId: p.professionalProfileId,
      }),
    ),
  );

  const initialSchedulesByProf: Record<string, ProfessionalScheduleOverviewDTO> =
    {};
  for (const ov of scheduleOverviews) {
    initialSchedulesByProf[ov.professionalProfileId] = ov;
  }

  return (
    <ServicesAndAvailabilityManager
      organizationSlug={scope.organizationSlug}
      locationSlug={scope.locationSlug}
      locationId={scope.locationId}
      locationName={scope.locationName}
      locationTimezone={scope.locationTimezone}
      todayIso={getTodayIsoInTimeZone(scope.locationTimezone)}
      canManage={scope.permissions.includes("services:manage")}
      canViewCommissions={canSeeCommissionsTab}
      canManageCommissionRules={scope.permissions.includes(
        "commissions:rules_manage",
      )}
      commissionSettings={commissionSettings}
      commissionRules={commissionRules}
      catalog={catalog}
      professionals={professionals}
      locationOperatingHours={operatingHours.intervals}
      initialSchedulesByProf={initialSchedulesByProf}
    />
  );
}

export default function UnitServicesPage({
  params,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-44 w-full" />
        </div>
      }
    >
      <ServicesPageContent params={params} />
    </Suspense>
  );
}

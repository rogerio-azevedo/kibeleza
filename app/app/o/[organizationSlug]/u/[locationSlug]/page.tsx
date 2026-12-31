import { checkLocationAccess } from "@/modules/authorization/service";
import { isProfessionalPortalOnly } from "@/modules/professional-portal/policy";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { UnitHomeDashboard } from "@/components/dashboard/unit-home-dashboard";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { isDomainError } from "@/lib/errors";
import { getServerSession } from "@/modules/auth/session";
import type { UnitHomeDashboardDTO } from "@/modules/dashboard/schemas";
import { getUnitHomeDashboard } from "@/modules/dashboard/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Painel da unidade",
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

  const scope = await checkLocationAccess({userId: actor.userId, organizationSlug, locationSlug, requiredPermission:"operations:view"});
  if (scope && isProfessionalPortalOnly(scope)) redirect(`/app/o/${scope.organizationSlug}/u/${scope.locationSlug}/agenda`);

  let dashboard: UnitHomeDashboardDTO | null = null;
  try {
    dashboard = await getUnitHomeDashboard({
      actor,
      organizationSlug,
      locationSlug,
    });
  } catch (error) {
    if (!isDomainError(error) || error.code !== "FORBIDDEN") {
      throw error;
    }
  }

  if (!dashboard) {
    return <AccessDeniedView />;
  }

  return (
    <UnitHomeDashboard
      organizationSlug={organizationSlug}
      locationSlug={locationSlug}
      actorName={actor.name}
      dashboard={dashboard}
    />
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
        <div className="space-y-6">
          <div className="space-y-2">
            <Skeleton className="h-4 w-44" />
            <Skeleton className="h-9 w-64" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
          </div>
          <div className="grid gap-6 lg:grid-cols-12">
            <Skeleton className="h-80 lg:col-span-7" />
            <Skeleton className="h-80 lg:col-span-5" />
          </div>
        </div>
      }
    >
      <UnitHomeContent params={params} />
    </Suspense>
  );
}

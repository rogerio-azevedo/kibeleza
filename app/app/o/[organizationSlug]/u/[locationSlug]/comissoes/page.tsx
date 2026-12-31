import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { CommissionsReportManager } from "@/components/commissions/commissions-report-manager";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { isDomainError } from "@/lib/errors";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import type { CommissionsReportDTO } from "@/modules/commissions/schemas";
import { getCommissionsReport } from "@/modules/commissions/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Comissões",
};

async function CommissionsPageContent({
  params,
  searchParams,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
  searchParams: Promise<{
    startDate?: string;
    endDate?: string;
    professionalProfileId?: string;
    serviceId?: string;
    status?: string;
  }>;
}) {
  const [{ organizationSlug, locationSlug }, sp] = await Promise.all([
    params,
    searchParams,
  ]);

  const actor = await getServerSession();
  if (!actor) {
    redirect(
      `/entrar?retorno=${encodeURIComponent(
        `/app/o/${organizationSlug}/u/${locationSlug}/comissoes`,
      )}`,
    );
  }

  const scope = await checkLocationAccess({
    userId: actor.userId,
    organizationSlug,
    locationSlug,
    requiredPermission: "operations:view",
  });

  if (
    !scope ||
    (!scope.permissions.includes("commissions:view_all") &&
      !scope.permissions.includes("commissions:view_own"))
  ) {
    return (
      <AccessDeniedView
        title="Acesso negado a comissões"
        description="Seu perfil nesta unidade não possui permissão para consultar comissões ou repasses. A recepção não tem acesso à remuneração da equipe."
      />
    );
  }

  let report: CommissionsReportDTO | null = null;
  try {
    report = await getCommissionsReport({
      actor,
      organizationSlug,
      locationSlug,
      startDate: sp.startDate,
      endDate: sp.endDate,
      professionalProfileId: sp.professionalProfileId,
      serviceId: sp.serviceId,
      status: sp.status,
    });
  } catch (error) {
    if (!isDomainError(error) || error.code !== "FORBIDDEN") {
      throw error;
    }
  }

  if (!report) {
    return (
      <AccessDeniedView
        title="Acesso negado a comissões"
        description="Seu perfil nesta unidade não possui permissão para consultar comissões ou repasses."
      />
    );
  }

  return (
    <CommissionsReportManager
      organizationSlug={scope.organizationSlug}
      locationSlug={scope.locationSlug}
      locationName={scope.locationName}
      locationTimezone={scope.locationTimezone}
      report={report}
    />
  );
}

export default function UnitCommissionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
  searchParams: Promise<{
    startDate?: string;
    endDate?: string;
    professionalProfileId?: string;
    serviceId?: string;
    status?: string;
  }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-10 w-64" />
          <div className="grid gap-3 sm:grid-cols-4">
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
          </div>
          <Skeleton className="h-80" />
        </div>
      }
    >
      <CommissionsPageContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

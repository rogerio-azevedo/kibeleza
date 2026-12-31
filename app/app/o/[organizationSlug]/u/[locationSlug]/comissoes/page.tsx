import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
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
    period?: string;
    startDate?: string;
    endDate?: string;
    professionalProfileId?: string;
    serviceId?: string;
    status?: string;
    entryPage?: string;
    tipPage?: string;
    pageSize?: string;
    tab?: string;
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
      period: sp.period,
      startDate: sp.startDate,
      endDate: sp.endDate,
      professionalProfileId: sp.professionalProfileId,
      serviceId: sp.serviceId,
      status: sp.status,
      entryPage: Number(sp.entryPage ?? "1"),
      tipPage: Number(sp.tipPage ?? "1"),
      pageSize: sp.pageSize === "25" ? 25 : 50,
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
    <div className="space-y-3">
      {report.canAdjust && report.mode === "all" ? (
        <div className="flex justify-end">
          <Link href={`/app/o/${organizationSlug}/u/${locationSlug}/comissoes/recalcular`} className="inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-semibold hover:bg-muted">Recalcular comissões</Link>
        </div>
      ) : null}
      <CommissionsReportManager
      key={JSON.stringify(report.filters)}
      organizationSlug={scope.organizationSlug}
      locationSlug={scope.locationSlug}
      locationName={scope.locationName}
      locationTimezone={scope.locationTimezone}
      report={report}
      initialTab={sp.tab === "entries" || sp.tab === "tips" || sp.tab === "payouts" ? sp.tab : "summary"}
      />
    </div>
  );
}

export default function UnitCommissionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
  searchParams: Promise<{
    period?: string;
    startDate?: string;
    endDate?: string;
    professionalProfileId?: string;
    serviceId?: string;
    status?: string;
    entryPage?: string;
    tipPage?: string;
    pageSize?: string;
    tab?: string;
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

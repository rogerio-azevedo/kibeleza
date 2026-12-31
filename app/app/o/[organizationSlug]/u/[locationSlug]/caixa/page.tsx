import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { CashAndAccountsManager } from "@/components/finance/cash-and-accounts-manager";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { isDomainError } from "@/lib/errors";
import { getTodayIsoInTimeZone } from "@/lib/time-slots";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import type { FinanceDashboardDTO } from "@/modules/finance/schemas";
import { getFinanceDashboard } from "@/modules/finance/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Caixa e contas",
};

async function CashPageContent({
  params,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
}) {
  const { organizationSlug, locationSlug } = await params;
  const actor = await getServerSession();
  if (!actor) {
    redirect(
      `/entrar?retorno=${encodeURIComponent(
        `/app/o/${organizationSlug}/u/${locationSlug}/caixa`,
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
    (!scope.permissions.includes("cash:operate") &&
      !scope.permissions.includes("cash:manage") &&
      !scope.permissions.includes("finance:view"))
  ) {
    return (
      <AccessDeniedView
        title="Acesso negado ao caixa e contas"
        description="Seu perfil nesta unidade não possui permissão para operar o caixa ou consultar contas financeiras."
      />
    );
  }

  let dashboard: FinanceDashboardDTO | null = null;
  try {
    dashboard = await getFinanceDashboard({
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
    return (
      <AccessDeniedView
        title="Acesso negado ao caixa e contas"
        description="Seu perfil nesta unidade não possui permissão para operar o caixa ou consultar contas financeiras."
      />
    );
  }

  return (
    <CashAndAccountsManager
      organizationSlug={scope.organizationSlug}
      locationSlug={scope.locationSlug}
      locationName={scope.locationName}
      locationTimezone={scope.locationTimezone}
      todayIso={getTodayIsoInTimeZone(scope.locationTimezone)}
      dashboard={dashboard}
    />
  );
}

export default function UnitCashPage({
  params,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-10 w-64" />
          <div className="grid gap-3 sm:grid-cols-4">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <CashPageContent params={params} />
    </Suspense>
  );
}

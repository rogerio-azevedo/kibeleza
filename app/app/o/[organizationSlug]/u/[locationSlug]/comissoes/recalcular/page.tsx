import { Suspense } from "react";
import { redirect } from "next/navigation";
import Link from "next/link";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { CommissionRecalculationManager } from "@/components/commissions/commission-recalculation-manager";
import { getTodayIsoInTimeZone, addDaysToIsoDate } from "@/lib/time-slots";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import { getCommissionsReport } from "@/modules/commissions/service";

export const instant = false;
export const metadata = { title: "Recalcular comissões" };

async function Content({ params }: { params: Promise<{ organizationSlug: string; locationSlug: string }> }) {
  const { organizationSlug, locationSlug } = await params;
  const base = `/app/o/${organizationSlug}/u/${locationSlug}/comissoes`;
  const actor = await getServerSession();
  if (!actor) redirect(`/entrar?retorno=${encodeURIComponent(base + "/recalcular")}`);
  const scope = await checkLocationAccess({ userId: actor.userId, organizationSlug, locationSlug,
    requiredPermission: "commissions:adjust" });
  if (!scope?.permissions.includes("commissions:view_all") || !scope.permissions.includes("operations:view"))
    return <AccessDeniedView title="Acesso negado" description="Seu perfil não pode recalcular comissões nesta unidade." />;
  const today = getTodayIsoInTimeZone(scope.locationTimezone);
  const report = await getCommissionsReport({ actor, organizationSlug, locationSlug, startDate: today, endDate: today });
  return <div className="space-y-4">
    <Link href={base} className="text-sm font-medium text-primary hover:underline">Voltar para Comissões</Link>
    <h1 className="text-2xl font-bold">Recalcular comissões</h1>
    <CommissionRecalculationManager organizationSlug={organizationSlug} locationSlug={locationSlug}
      startDate={addDaysToIsoDate(today, -30)} endDate={today}
      professionals={report.professionals} services={report.services} />
  </div>;
}

export default function Page({ params }: { params: Promise<{ organizationSlug: string; locationSlug: string }> }) {
  return <Suspense fallback={<Skeleton className="h-80" />}><Content params={params} /></Suspense>;
}

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { PaymentMethodsManager } from "@/components/payments/payment-methods-manager";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { getTodayIsoInTimeZone } from "@/lib/time-slots";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import { listPaymentDestinationAccounts, listPaymentMethods } from "@/modules/payments/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Meios de pagamento",
};

async function PaymentConfigContent({
  params,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
}) {
  const { organizationSlug, locationSlug } = await params;
  const actor = await getServerSession();
  if (!actor) {
    redirect(
      `/entrar?retorno=${encodeURIComponent(
        `/app/o/${organizationSlug}/u/${locationSlug}/pagamentos`,
      )}`,
    );
  }

  const scope = await checkLocationAccess({
    userId: actor.userId,
    organizationSlug,
    locationSlug,
    requiredPermission: "payments:config_view",
  });

  if (!scope) {
    return (
      <AccessDeniedView
        title="Acesso restrito à configuração de pagamentos"
        description="A configuração de meios aceitos, bandeiras, parcelamento e taxas é gerencial e não está disponível para este perfil."
      />
    );
  }

  const canManage = scope.permissions.includes("payments:config_manage");
  const [methods, destinationAccounts] = await Promise.all([
    listPaymentMethods({ actor, organizationSlug, locationSlug, includeInactive: true }),
    canManage ? listPaymentDestinationAccounts({ actor, organizationSlug, locationSlug }) : Promise.resolve([]),
  ]);

  return (
    <PaymentMethodsManager
      organizationSlug={scope.organizationSlug}
      locationSlug={scope.locationSlug}
      todayIso={getTodayIsoInTimeZone(scope.locationTimezone)}
      canManage={canManage}
      methods={methods}
      destinationAccounts={destinationAccounts}
    />
  );
}

export default function UnitPaymentConfigPage({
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
      <PaymentConfigContent params={params} />
    </Suspense>
  );
}

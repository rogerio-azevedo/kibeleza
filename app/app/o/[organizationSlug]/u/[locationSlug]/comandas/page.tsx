import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { CommandsDirectory } from "@/components/commands/commands-directory";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { getTodayIsoInTimeZone } from "@/lib/time-slots";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import {
  listLocationCommands,
  listOwnProfessionalCommandItems,
  listProducts,
} from "@/modules/commands/service";
import { listEligibleProfessionalsForLocation } from "@/modules/team/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Comandas",
};

async function CommandsPageContent({
  params,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
}) {
  const { organizationSlug, locationSlug } = await params;
  const actor = await getServerSession();
  if (!actor) {
    redirect(
      `/entrar?retorno=${encodeURIComponent(
        `/app/o/${organizationSlug}/u/${locationSlug}/comandas`,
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
    (!scope.permissions.includes("commands:view") &&
      !scope.permissions.includes("commands:view_own"))
  ) {
    return (
      <AccessDeniedView
        title="Acesso negado às comandas"
        description="Seu perfil nesta unidade não possui permissão para consultar ou operar comandas de atendimento."
      />
    );
  }

  const canViewAll = scope.permissions.includes("commands:view");
  const todayIso = getTodayIsoInTimeZone(scope.locationTimezone);

  if (!canViewAll) {
    const own = await listOwnProfessionalCommandItems({
      actor,
      organizationSlug,
      locationSlug,
    });
    return (
      <CommandsDirectory
        organizationSlug={scope.organizationSlug}
        locationSlug={scope.locationSlug}
        locationName={scope.locationName}
        locationTimezone={scope.locationTimezone}
        todayIso={todayIso}
        isOwnOnly
        ownProfessionalFound={own.ownProfessionalFound}
        ownItems={own.items}
        commands={[]}
        products={[]}
        professionals={[]}
        canManageCommands={false}
        canManageProducts={false}
        canManageCustomers={false}
      />
    );
  }

  const [commands, products, professionals] = await Promise.all([
    listLocationCommands({
      actor,
      organizationSlug,
      locationSlug,
    }),
    listProducts({
      actor,
      organizationSlug,
      locationSlug,
      includeInactive: true,
    }),
    listEligibleProfessionalsForLocation({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
    }),
  ]);

  return (
    <CommandsDirectory
      organizationSlug={scope.organizationSlug}
      locationSlug={scope.locationSlug}
      locationName={scope.locationName}
      locationTimezone={scope.locationTimezone}
      todayIso={todayIso}
      isOwnOnly={false}
      ownProfessionalFound={false}
      ownItems={[]}
      commands={commands}
      products={products}
      professionals={professionals}
      canManageCommands={scope.permissions.includes("commands:manage")}
      canManageProducts={scope.permissions.includes("products:manage")}
      canManageCustomers={scope.permissions.includes("clients:manage")}
    />
  );
}

export default function UnitCommandsPage({
  params,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-10 w-64" />
          <div className="grid gap-3 sm:grid-cols-3">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <CommandsPageContent params={params} />
    </Suspense>
  );
}

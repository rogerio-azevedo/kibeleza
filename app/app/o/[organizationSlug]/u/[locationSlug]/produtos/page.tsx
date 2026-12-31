import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { ProductsInventoryManager } from "@/components/inventory/products-inventory-manager";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import { getInventoryDashboard } from "@/modules/inventory/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Produtos e estoque",
};

async function ProductsInventoryContent({
  params,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
}) {
  const { organizationSlug, locationSlug } = await params;
  const actor = await getServerSession();
  if (!actor) {
    redirect(
      `/entrar?retorno=${encodeURIComponent(
        `/app/o/${organizationSlug}/u/${locationSlug}/produtos`,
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
    (!scope.permissions.includes("products:view") &&
      !scope.permissions.includes("products:manage") &&
      !scope.permissions.includes("inventory:view") &&
      !scope.permissions.includes("inventory:manage"))
  ) {
    return (
      <AccessDeniedView
        title="Acesso negado a produtos e estoque"
        description="Seu perfil nesta unidade não possui permissão para consultar produtos ou estoque."
      />
    );
  }

  const dashboard = await getInventoryDashboard({
    actor,
    organizationSlug,
    locationSlug,
  });

  return (
    <ProductsInventoryManager
      organizationSlug={scope.organizationSlug}
      locationSlug={scope.locationSlug}
      locationName={scope.locationName}
      locationTimezone={scope.locationTimezone}
      dashboard={dashboard}
    />
  );
}

export default function UnitProductsPage({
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
          <Skeleton className="h-80 w-full" />
        </div>
      }
    >
      <ProductsInventoryContent params={params} />
    </Suspense>
  );
}

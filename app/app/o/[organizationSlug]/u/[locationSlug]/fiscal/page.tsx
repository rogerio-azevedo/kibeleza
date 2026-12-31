import { and, asc, eq } from "drizzle-orm";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { FiscalCenterManager } from "@/components/fiscal/fiscal-center-manager";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { getDb } from "@/db";
import { products, services } from "@/db/schema";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import { listFiscalConfigForLocation } from "@/modules/fiscal/issuers-service";
import { listFiscalDocumentsForLocation } from "@/modules/fiscal/operations-service";

export const instant = false;

export const metadata: Metadata = {
  title: "Central fiscal",
};

async function FiscalCenterContent({
  params,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
}) {
  const { organizationSlug, locationSlug } = await params;
  const actor = await getServerSession();
  if (!actor) {
    redirect(
      `/entrar?retorno=${encodeURIComponent(
        `/app/o/${organizationSlug}/u/${locationSlug}/fiscal`,
      )}`,
    );
  }

  const scope = await checkLocationAccess({
    userId: actor.userId,
    organizationSlug,
    locationSlug,
    requiredPermission: "fiscal:view",
  });

  if (!scope) {
    return (
      <AccessDeniedView
        title="Acesso restrito à Central Fiscal"
        description="Seu perfil nesta unidade não possui permissão para acessar documentos fiscais, emissores ou certificados digitais."
      />
    );
  }

  const db = getDb();
  const [docsRes, configRes, servicesRows, productsRows] = await Promise.all([
    listFiscalDocumentsForLocation({
      actor,
      organizationSlug,
      locationSlug,
      limit: 120,
    }),
    listFiscalConfigForLocation({
      actor,
      organizationSlug,
      locationSlug,
    }),
    db
      .select({ id: services.id, name: services.name })
      .from(services)
      .where(
        and(
          eq(services.organizationId, scope.organizationId),
          eq(services.status, "active"),
        ),
      )
      .orderBy(asc(services.name)),
    db
      .select({ id: products.id, name: products.name, sku: products.sku })
      .from(products)
      .where(
        and(
          eq(products.organizationId, scope.organizationId),
          eq(products.status, "active"),
        ),
      )
      .orderBy(asc(products.name)),
  ]);

  return (
    <FiscalCenterManager
      organizationSlug={scope.organizationSlug}
      locationSlug={scope.locationSlug}
      locationName={scope.locationName}
      initialDocuments={docsRes.documents}
      initialHealth={docsRes.health}
      initialIssuers={configRes.issuers}
      initialServiceProfiles={configRes.serviceProfiles}
      initialProductProfiles={configRes.productProfiles}
      servicesOptions={servicesRows}
      productsOptions={productsRows}
      permissions={{
        canManageIssuers: scope.permissions.includes("fiscal:issuers_manage"),
        canManageTaxConfig: scope.permissions.includes(
          "fiscal:tax_config_manage",
        ),
        canReprocess: scope.permissions.includes("fiscal:reprocess"),
        canCancel: scope.permissions.includes("fiscal:cancel"),
      }}
    />
  );
}

export default function UnitFiscalPage({
  params,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-10 w-64" />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Skeleton className="h-20" />
            <Skeleton className="h-20" />
            <Skeleton className="h-20" />
            <Skeleton className="h-20" />
            <Skeleton className="h-20" />
          </div>
          <Skeleton className="h-80" />
        </div>
      }
    >
      <FiscalCenterContent params={params} />
    </Suspense>
  );
}

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { CustomersDirectory } from "@/components/customers/customers-directory";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import {
  CUSTOMER_PENDING_FILTERS,
  CUSTOMER_STATUS_FILTERS,
  type CustomerPendingFilter,
  type CustomerStatusFilter,
} from "@/modules/customers/schemas";
import { listCustomers } from "@/modules/customers/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Clientes",
};

function parseStatusFilter(raw: string | undefined): CustomerStatusFilter {
  if (raw && (CUSTOMER_STATUS_FILTERS as readonly string[]).includes(raw)) {
    return raw as CustomerStatusFilter;
  }
  return "active";
}

function parsePendingFilter(raw: string | undefined): CustomerPendingFilter {
  if (raw && (CUSTOMER_PENDING_FILTERS as readonly string[]).includes(raw)) {
    return raw as CustomerPendingFilter;
  }
  return "all";
}

function parsePageSize(raw: string | undefined): 25 | 50 {
  const parsed = Number(raw);
  if (parsed === 50) return 50;
  return 25;
}

async function CustomersPageContent({
  params,
  searchParams,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
  searchParams: Promise<{
    busca?: string;
    situacao?: string;
    pendencias?: string;
    pagina?: string;
    porPagina?: string;
  }>;
}) {
  const [{ organizationSlug, locationSlug }, query] = await Promise.all([
    params,
    searchParams,
  ]);

  const actor = await getServerSession();
  if (!actor) {
    redirect(
      `/entrar?retorno=${encodeURIComponent(
        `/app/o/${organizationSlug}/u/${locationSlug}/clientes`,
      )}`,
    );
  }

  const scope = await checkLocationAccess({
    userId: actor.userId,
    organizationSlug,
    locationSlug,
    requiredPermission: "clients:view",
  });

  if (!scope) {
    return (
      <AccessDeniedView
        title="Acesso negado ao cadastro de clientes"
        description="Seu perfil nesta unidade não possui permissão para consultar ou gerenciar a base de clientes do salão."
      />
    );
  }

  const search = typeof query.busca === "string" ? query.busca.trim() : "";
  const status = parseStatusFilter(query.situacao);
  const pendingFilter = parsePendingFilter(query.pendencias);
  const pageNum = Number(query.pagina ?? "1");
  const page = Number.isFinite(pageNum) && pageNum >= 1 ? Math.floor(pageNum) : 1;
  const pageSize = parsePageSize(query.porPagina);

  const data = await listCustomers({
    actor,
    organizationSlug,
    locationSlug,
    query: {
      search,
      status,
      pendingFilter,
      page,
      pageSize,
    },
  });

  return (
    <CustomersDirectory
      organizationSlug={scope.organizationSlug}
      organizationName={scope.organizationName}
      locationSlug={scope.locationSlug}
      canManage={scope.permissions.includes("clients:manage")}
      initialSearch={search}
      initialStatus={status}
      initialPendingFilter={pendingFilter}
      data={data}
    />
  );
}

export default function UnitCustomersPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
  searchParams: Promise<{
    busca?: string;
    situacao?: string;
    pendencias?: string;
    pagina?: string;
    porPagina?: string;
  }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-10 w-56" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-80 w-full" />
        </div>
      }
    >
      <CustomersPageContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

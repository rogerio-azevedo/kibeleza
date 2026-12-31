import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { TeamDirectory } from "@/components/team/team-directory";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import {
  TEAM_LOCATION_FILTERS,
  TEAM_PENDING_FILTERS,
  TEAM_ROLE_FILTERS,
  TEAM_STATUS_FILTERS,
  type TeamLocationFilter,
  type TeamPendingFilter,
  type TeamRoleFilter,
  type TeamStatusFilter,
} from "@/modules/team/schemas";
import {
  listLinkablePersonsForTeam,
  listTeamMembers,
} from "@/modules/team/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Equipe e profissionais",
};

function parseFilter<T extends string>(
  raw: string | undefined,
  allowed: readonly T[],
  fallback: T,
): T {
  if (raw && (allowed as readonly string[]).includes(raw)) {
    return raw as T;
  }
  return fallback;
}

function parsePageSize(raw: string | undefined): 25 | 50 {
  const parsed = Number(raw);
  if (parsed === 50) return 50;
  return 25;
}

async function TeamPageContent({
  params,
  searchParams,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
  searchParams: Promise<{
    busca?: string;
    situacao?: string;
    tipo?: string;
    escopo?: string;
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
        `/app/o/${organizationSlug}/u/${locationSlug}/equipe`,
      )}`,
    );
  }

  const scope = await checkLocationAccess({
    userId: actor.userId,
    organizationSlug,
    locationSlug,
    requiredPermission: "team:view",
  });

  if (!scope) {
    return (
      <AccessDeniedView
        title="Acesso negado à equipe"
        description="Seu perfil nesta unidade não possui permissão para visualizar ou gerenciar a equipe e profissionais."
      />
    );
  }

  const search = typeof query.busca === "string" ? query.busca.trim() : "";
  const status = parseFilter<TeamStatusFilter>(
    query.situacao,
    TEAM_STATUS_FILTERS,
    "active",
  );
  const roleFilter = parseFilter<TeamRoleFilter>(
    query.tipo,
    TEAM_ROLE_FILTERS,
    "all",
  );
  const locationFilter = parseFilter<TeamLocationFilter>(
    query.escopo,
    TEAM_LOCATION_FILTERS,
    "current",
  );
  const pendingFilter = parseFilter<TeamPendingFilter>(
    query.pendencias,
    TEAM_PENDING_FILTERS,
    "all",
  );
  const pageNum = Number(query.pagina ?? "1");
  const page = Number.isFinite(pageNum) && pageNum >= 1 ? Math.floor(pageNum) : 1;
  const pageSize = parsePageSize(query.porPagina);
  const canManage = scope.permissions.includes("team:manage");

  const [data, linkablePersons] = await Promise.all([
    listTeamMembers({
      actor,
      organizationSlug,
      locationSlug,
      query: {
        search,
        status,
        roleFilter,
        locationFilter,
        pendingFilter,
        page,
        pageSize,
      },
    }),
    canManage
      ? listLinkablePersonsForTeam({ actor, organizationSlug, locationSlug })
      : Promise.resolve([]),
  ]);

  return (
    <TeamDirectory
      organizationSlug={scope.organizationSlug}
      organizationName={scope.organizationName}
      locationSlug={scope.locationSlug}
      currentLocationId={scope.locationId}
      currentLocationName={scope.locationName}
      canManage={canManage}
      initialSearch={search}
      initialStatus={status}
      initialRoleFilter={roleFilter}
      initialLocationFilter={locationFilter}
      initialPendingFilter={pendingFilter}
      data={data}
      linkablePersons={linkablePersons}
    />
  );
}

export default function UnitTeamPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
  searchParams: Promise<{
    busca?: string;
    situacao?: string;
    tipo?: string;
    escopo?: string;
    pendencias?: string;
    pagina?: string;
    porPagina?: string;
  }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-80 w-full" />
        </div>
      }
    >
      <TeamPageContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

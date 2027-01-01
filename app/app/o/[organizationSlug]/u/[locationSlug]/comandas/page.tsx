import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  persons,
  professionalProfiles,
  staffLocationLinks,
  staffMembers,
} from "@/db/schema";
import { CommandsDirectory } from "@/components/commands/commands-directory";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { getTodayIsoInTimeZone } from "@/lib/time-slots";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import {
  listLocationCommandsPage,
  listOwnProfessionalCommandItems,
} from "@/modules/commands/service";
import { COMMAND_DISPLAY_STATUS_LABELS, uuidParamSchema, type CommandListFilters } from "@/modules/commands/schemas";
import { resolveCommandPeriod } from "@/modules/commands/period";
import { listEligibleProfessionalsForLocation } from "@/modules/team/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Comandas",
};

async function CommandsPageContent({
  params,
  searchParams,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ organizationSlug, locationSlug }, query] = await Promise.all([params, searchParams]);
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
  const now = new Date();
  const todayIso = getTodayIsoInTimeZone(scope.locationTimezone, now);
  const { period, currentMonth, error: periodError } = resolveCommandPeriod(query, scope.locationTimezone, now);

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
        data={{ items: [], total: 0, page: 1, pageSize: 25, totalPages: 1, counts: { all: 0, open: 0, ready_for_payment: 0, closed: 0, cancelled: 0, refunded: 0 }, professionalOptions: [] }}
        filters={{}}
        period={period}
        currentMonth={currentMonth}
        professionals={[]}
        activeUnitProfessionals={[]}
        canManageCommands={false}
        canManageCustomers={false}
      />
    );
  }

  const search = typeof query.busca === "string" ? query.busca.trim().slice(0, 200) : "";
  const status = typeof query.situacao === "string" && Object.hasOwn(COMMAND_DISPLAY_STATUS_LABELS, query.situacao)
    ? query.situacao as CommandListFilters["status"] : "all";
  const commandKind =
    query.tipo === "consumo" ? "professional_consumption" : "customer";
  const professionalProfileId = typeof query.profissional === "string" && uuidParamSchema.safeParse(query.profissional).success ? query.profissional : "";
  const filters: CommandListFilters = { search, status, commandKind, dateFrom: period.from, dateTo: period.to, professionalProfileId };
  const page = typeof query.pagina === "string" ? Number(query.pagina) : 1;
  const pageSize = query.porPagina === "50" ? 50 : 25;
  const [data, professionals, activeUnitProfessionals] = await Promise.all([
    listLocationCommandsPage({
      actor,
      organizationSlug,
      locationSlug,
      filters, page, pageSize,
    }),
    listEligibleProfessionalsForLocation({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
    }),
    getDb()
      .select({
        professionalProfileId: professionalProfiles.id,
        displayName: professionalProfiles.displayName,
        specialty: professionalProfiles.specialty,
      })
      .from(professionalProfiles)
      .innerJoin(
        staffMembers,
        and(
          eq(staffMembers.id, professionalProfiles.staffMemberId),
          eq(staffMembers.organizationId, professionalProfiles.organizationId),
          eq(staffMembers.status, "active"),
        ),
      )
      .innerJoin(
        staffLocationLinks,
        and(
          eq(staffLocationLinks.staffMemberId, staffMembers.id),
          eq(staffLocationLinks.organizationId, staffMembers.organizationId),
          eq(staffLocationLinks.locationId, scope.locationId),
          eq(staffLocationLinks.status, "active"),
        ),
      )
      .innerJoin(
        persons,
        and(
          eq(persons.id, professionalProfiles.personId),
          eq(persons.organizationId, professionalProfiles.organizationId),
          eq(persons.status, "active"),
        ),
      )
      .where(
        and(
          eq(professionalProfiles.organizationId, scope.organizationId),
          eq(professionalProfiles.status, "active"),
        ),
      )
      .orderBy(asc(professionalProfiles.displayName)),
  ]);

  // Include inactive professionals who have historical items, while keeping
  // active professionals eligible for new appointments as filter choices.
  const professionalOptions = Array.from(new Map(
    [...data.professionalOptions, ...professionals.map(({ professionalProfileId, displayName }) => ({ professionalProfileId, displayName }))]
      .map((p) => [p.professionalProfileId, p]),
  ).values()).sort((a, b) => a.displayName.localeCompare(b.displayName, "pt-BR"));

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
      data={data}
      filters={filters}
      period={period}
      currentMonth={currentMonth}
      periodError={periodError}
      professionals={professionalOptions}
      activeUnitProfessionals={activeUnitProfessionals}
      canManageCommands={scope.permissions.includes("commands:manage")}
      canManageCustomers={scope.permissions.includes("clients:manage")}
    />
  );
}

export default function UnitCommandsPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <CommandsPageContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

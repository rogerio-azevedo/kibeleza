import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AgendaBoard } from "@/components/schedule/agenda-board";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { isDomainError } from "@/lib/errors";
import { getTodayIsoInTimeZone } from "@/lib/time-slots";
import type { DayAgendaBoardDTO } from "@/modules/appointments/schemas";
import { getDayAgendaBoard } from "@/modules/appointments/service";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Agenda",
};

async function UnitAgendaContent({
  params,
  searchParams,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
  searchParams: Promise<{ data?: string }>;
}) {
  const [{ organizationSlug, locationSlug }, query] = await Promise.all([
    params,
    searchParams,
  ]);

  const actor = await getServerSession();
  if (!actor) {
    redirect(
      `/entrar?retorno=${encodeURIComponent(
        `/app/o/${organizationSlug}/u/${locationSlug}/agenda`,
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
    (!scope.permissions.includes("schedule:view") &&
      !scope.permissions.includes("schedule:view_own"))
  ) {
    return (
      <AccessDeniedView
        title="Acesso negado à agenda"
        description="Seu perfil nesta unidade não possui permissão para visualizar ou operar a agenda."
      />
    );
  }

  let board: DayAgendaBoardDTO | null = null;
  try {
    board = await getDayAgendaBoard({
      actor,
      organizationSlug,
      locationSlug,
      date: typeof query.data === "string" ? query.data : null,
    });
  } catch (error) {
    if (!isDomainError(error) || error.code !== "FORBIDDEN") {
      throw error;
    }
  }

  if (!board) {
    return (
      <AccessDeniedView
        title="Acesso negado à agenda"
        description="Seu perfil nesta unidade não possui permissão para visualizar ou operar a agenda."
      />
    );
  }

  return (
    <AgendaBoard
      organizationSlug={scope.organizationSlug}
      locationSlug={scope.locationSlug}
      todayIso={getTodayIsoInTimeZone(scope.locationTimezone)}
      board={board}
    />
  );
}

export default function UnitAgendaPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
  searchParams: Promise<{ data?: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-10 w-56" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-96 w-full" />
        </div>
      }
    >
      <UnitAgendaContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

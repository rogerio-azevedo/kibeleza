import { OwnBooking } from "@/components/professional/own-booking";
import { listOwnBookingServices } from "@/modules/professional-portal/booking-scope";
import { OwnAgenda } from "@/components/professional/own-agenda";
import { getOwnAgenda } from "@/modules/professional-portal/service";
import { createHash } from "node:crypto";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AgendaCommandModal } from "@/components/commands/agenda-command-modal";
import { CommandDetailContent } from "@/components/commands/command-detail-content";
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
  searchParams: Promise<{ data?: string; comanda?: string; adicionar?: string; agendar?: string }>;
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

  if (!scope.permissions.includes("schedule:view") && scope.permissions.includes("schedule:view_own")) {
    let agenda: Awaited<ReturnType<typeof getOwnAgenda>> | null = null;
    let bookServices: Awaited<ReturnType<typeof listOwnBookingServices>> | null = null;
    const canBook = scope.permissions.includes("schedule:book_own");
    try {
      agenda = await getOwnAgenda({actor, organizationSlug, locationSlug, date: typeof query.data === "string" ? query.data : null});
      if(agenda.professionalName && canBook && query.agendar==="1") bookServices=await listOwnBookingServices({actor,organizationSlug,locationSlug});
    } catch(error) {
      if (!isDomainError(error) || error.code !== "FORBIDDEN") throw error;
    }
    const baseHref=`/app/o/${scope.organizationSlug}/u/${scope.locationSlug}/agenda`;
    return agenda ? bookServices ? <OwnBooking organizationSlug={organizationSlug} locationSlug={locationSlug} date={agenda.dateIso} today={agenda.todayIso} baseHref={baseHref} services={bookServices}/> : <OwnAgenda agenda={agenda} baseHref={baseHref} canBook={canBook}/> : <AccessDeniedView/>;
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
    <>
    <AgendaBoard
      organizationSlug={scope.organizationSlug}
      locationSlug={scope.locationSlug}
      todayIso={getTodayIsoInTimeZone(scope.locationTimezone)}
      board={board}
      professionalFilterScope={createHash("sha256").update(JSON.stringify([
        "kibeleza-agenda-profissionais-v1", actor.userId, scope.organizationId, scope.locationId,
      ])).digest("hex")}
    />
    {typeof query.comanda === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(query.comanda) &&
      scope.permissions.includes("commands:view") ? (
      <AgendaCommandModal returnHref={`/app/o/${scope.organizationSlug}/u/${scope.locationSlug}/agenda?data=${board.dateIso}`}>
        <Suspense fallback={<Skeleton className="h-60 w-full" />}>
          <CommandDetailContent embedded initialAddMode={query.adicionar === "service" || query.adicionar === "product" ? query.adicionar : null} params={Promise.resolve({ organizationSlug, locationSlug, commandId: query.comanda })} />
        </Suspense>
      </AgendaCommandModal>
    ) : null}
    </>
  );
}

export default function UnitAgendaPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
  searchParams: Promise<{ data?: string; comanda?: string; adicionar?: string; agendar?: string }>;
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

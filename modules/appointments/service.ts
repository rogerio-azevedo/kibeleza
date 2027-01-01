import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { requireOwnBookingContext, ownBookingCustomerConditions, type BookingContext } from "@/modules/professional-portal/booking-scope";
import { resolveActiveOwnProfessional } from "@/modules/professional-portal/service";
import { inspectLegacyCutoverGroup } from "@/modules/commands/legacy-cutover";
import { listScopedPositivePackageCustomerIds } from "@/modules/package-balances/service";
import { and, asc, desc, eq, gt, inArray, isNotNull, lt, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb, type Database } from "@/db";
import {
  appointments,
  commandItems,
  commands,
  customerProfiles,
  locationOperatingHours,
  locations,
  OCCUPYING_APPOINTMENT_STATUSES,
  persons,
  professionalProfiles,
  professionalScheduleExceptions,
  professionalServices,
  serviceCategories,
  services,
  staffLocationLinks,
  staffMembers,
} from "@/db/schema";
import { formatPhoneOrPending } from "@/lib/br-format";
import { DomainError } from "@/lib/errors";
import {
  addDaysToIsoDate,
  formatMinutesToHHMM,
  getTodayIsoInTimeZone,
  getWeekdayForIsoDate,
  isRangeCoveredByIntervals,
  isValidIsoDateString,
  utcToZonedDateMinute,
  zonedDateMinuteToUtc,
  type MinuteInterval,
} from "@/lib/time-slots";
import { recordAuditEvent } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import {
  checkLocationAccess,
  requireLocationAccess,
} from "@/modules/authorization/service";
import { evaluateProfessionalDayAvailability } from "@/modules/availability/service";
import { listEligibleProfessionalsForLocation } from "@/modules/team/service";
import {
  ALLOWED_STATUS_TRANSITIONS,
  appointmentIdParamSchema,
  createAppointmentInputSchema,
  rescheduleAppointmentInputSchema,
  suggestSlotsQuerySchema,
  transitionAppointmentStatusSchema,
  type AgendaBookableServiceDTO,
  type AgendaProfessionalColumnDTO,
  type AppointmentDTO,
  type CustomerAppointmentHistoryItemDTO,
  type DayAgendaBoardDTO,
  type SuggestedSlotsDTO,
} from "./schemas";

type DbOrTx = Pick<Database, "select" | "selectDistinct" | "insert" | "update">;

function clipUtcIntervalToLocalDate(
  startsAt: Date,
  endsAt: Date,
  targetDateIso: string,
  timeZone: string,
): MinuteInterval | null {
  const dayStartUtc = zonedDateMinuteToUtc(targetDateIso, 0, timeZone);
  const dayEndUtc = zonedDateMinuteToUtc(
    addDaysToIsoDate(targetDateIso, 1),
    0,
    timeZone,
  );
  const clippedStartMs = Math.max(startsAt.getTime(), dayStartUtc.getTime());
  const clippedEndMs = Math.min(endsAt.getTime(), dayEndUtc.getTime());
  if (clippedEndMs <= clippedStartMs) return null;

  const startMinute = Math.floor(
    (clippedStartMs - dayStartUtc.getTime()) / 60000,
  );
  const endMinute = Math.ceil((clippedEndMs - dayStartUtc.getTime()) / 60000);
  if (endMinute <= startMinute) return null;
  return {
    startMinute: Math.max(0, startMinute),
    endMinute: Math.min(1440, endMinute),
  };
}

/**
 * Carrega intervalos ocupados (em minutos locais da data) para um profissional
 * considerando TODAS as unidades da organização — impedindo dupla reserva entre unidades!
 */
async function loadOccupyingBusyIntervalsForProfessionalOnDate(params: {
  db: DbOrTx;
  organizationId: string;
  professionalProfileId: string;
  dateIso: string;
  timeZone: string;
  excludeAppointmentId?: string | null;
}): Promise<MinuteInterval[]> {
  const dayStartUtc = zonedDateMinuteToUtc(params.dateIso, 0, params.timeZone);
  const dayEndUtc = zonedDateMinuteToUtc(
    addDaysToIsoDate(params.dateIso, 1),
    0,
    params.timeZone,
  );

  const conditions = [
    eq(appointments.organizationId, params.organizationId),
    eq(appointments.professionalProfileId, params.professionalProfileId),
    inArray(appointments.status, [...OCCUPYING_APPOINTMENT_STATUSES]),
    lt(appointments.startsAt, dayEndUtc),
    gt(appointments.endsAt, dayStartUtc),
  ];

  if (params.excludeAppointmentId) {
    conditions.push(ne(appointments.id, params.excludeAppointmentId));
  }

  const rows = await params.db
    .select({
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
    })
    .from(appointments)
    .where(and(...conditions));

  const intervals: MinuteInterval[] = [];
  for (const r of rows) {
    const clipped = clipUtcIntervalToLocalDate(
      r.startsAt,
      r.endsAt,
      params.dateIso,
      params.timeZone,
    );
    if (clipped) intervals.push(clipped);
  }
  return intervals;
}

/**
 * Retorna o conjunto de clientes que já tiveram atendimento válido
 * (não cancelado e não ausência) em data anterior a `beforeUtc` no salão.
 * Clientes fora desse conjunto estão em sua primeira visita (`isFirstVisit = true`).
 */
async function loadReturningCustomerIdsBeforeDate(params: {
  db: DbOrTx;
  organizationId: string;
  customerProfileIds: Array<string | null>;
  beforeUtc: Date;
}): Promise<Set<string>> {
  const uniqueIds = Array.from(
    new Set(
      params.customerProfileIds.filter((id): id is string => Boolean(id)),
    ),
  );
  if (uniqueIds.length === 0) return new Set();

  const rows = await params.db
    .selectDistinct({
      customerProfileId: appointments.customerProfileId,
    })
    .from(appointments)
    .where(
      and(
        eq(appointments.organizationId, params.organizationId),
        eq(appointments.appointmentKind, "customer"),
        isNotNull(appointments.customerProfileId),
        inArray(appointments.customerProfileId, uniqueIds),
        inArray(appointments.status, [...OCCUPYING_APPOINTMENT_STATUSES]),
        lt(appointments.startsAt, params.beforeUtc),
      ),
    );

  return new Set(
    rows
      .map((r) => r.customerProfileId)
      .filter((id): id is string => Boolean(id)),
  );
}

async function loadAppointmentDtoById(
  db: DbOrTx,
  organizationId: string,
  appointmentId: string,
  includePhone: boolean,
): Promise<AppointmentDTO | null> {
  const consumerProf = alias(professionalProfiles, "consumer_prof");
  const [row] = await db
    .select({
      id: appointments.id,
      locationId: appointments.locationId,
      locationName: locations.name,
      appointmentKind: appointments.appointmentKind,
      customerProfileId: appointments.customerProfileId,
      consumerProfessionalProfileId: appointments.consumerProfessionalProfileId,
      customerName: persons.fullName,
      customerPhoneE164: persons.phoneE164,
      consumerProfDisplayName: consumerProf.displayName,
      professionalProfileId: appointments.professionalProfileId,
      professionalDisplayName: professionalProfiles.displayName,
      professionalColorToken: professionalProfiles.colorToken,
      serviceId: appointments.serviceId,
      serviceNameSnapshot: appointments.serviceNameSnapshot,
      durationMinutesSnapshot: appointments.durationMinutesSnapshot,
      priceCentsSnapshot: appointments.priceCentsSnapshot,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      timezone: appointments.timezone,
      status: appointments.status,
      bookingSource: appointments.bookingSource,
      isSqueezeIn: appointments.isSqueezeIn,
      isLegacyImport: appointments.isLegacyImport,
      legacyAppointmentId: appointments.legacyAppointmentId,
      legacyCommandCode: appointments.legacyCommandCode,
      legacyCommandItemId: appointments.legacyCommandItemId,
      legacyPackageRef: appointments.legacyPackageRef,
      legacyExceptionFlags: appointments.legacyExceptionFlags,
      notes: appointments.notes,
      cancellationReason: appointments.cancellationReason,
      cancelledAt: appointments.cancelledAt,
      version: appointments.version,
      createdAt: appointments.createdAt,
    })
    .from(appointments)
    .innerJoin(
      locations,
      and(
        eq(locations.id, appointments.locationId),
        eq(locations.organizationId, appointments.organizationId),
      ),
    )
    .leftJoin(
      customerProfiles,
      and(
        eq(customerProfiles.id, appointments.customerProfileId),
        eq(customerProfiles.organizationId, appointments.organizationId),
      ),
    )
    .leftJoin(
      persons,
      and(
        eq(persons.id, customerProfiles.personId),
        eq(persons.organizationId, customerProfiles.organizationId),
      ),
    )
    .leftJoin(
      consumerProf,
      and(
        eq(consumerProf.id, appointments.consumerProfessionalProfileId),
        eq(consumerProf.organizationId, appointments.organizationId),
      ),
    )
    .innerJoin(
      professionalProfiles,
      and(
        eq(professionalProfiles.id, appointments.professionalProfileId),
        eq(professionalProfiles.organizationId, appointments.organizationId),
      ),
    )
    .where(
      and(
        eq(appointments.organizationId, organizationId),
        eq(appointments.id, appointmentId),
      ),
    )
    .limit(1);

  if (!row) return null;

  const localStart = utcToZonedDateMinute(row.startsAt, row.timezone);
  const localEnd = utcToZonedDateMinute(row.endsAt, row.timezone);
  const endMinute =
    localEnd.dateIso === localStart.dateIso
      ? localEnd.minuteOfDay
      : Math.min(1440, localStart.minuteOfDay + row.durationMinutesSnapshot);

  const dayStartUtc = zonedDateMinuteToUtc(localStart.dateIso, 0, row.timezone);
  const returningIds = row.customerProfileId
    ? await loadReturningCustomerIdsBeforeDate({
        db,
        organizationId,
        customerProfileIds: [row.customerProfileId],
        beforeUtc: dayStartUtc,
      })
    : new Set<string>();

  const [linkedCmd] = await db
    .select({
      id: commands.id,
      commandNumber: commands.commandNumber,
      status: commands.status,
    })
    .from(commandItems)
    .innerJoin(
      commands,
      and(
        eq(commands.id, commandItems.commandId),
        eq(commands.organizationId, commandItems.organizationId),
      ),
    )
    .where(
      and(
        eq(commandItems.organizationId, organizationId),
        eq(commandItems.appointmentId, row.id),
        eq(commandItems.appointmentLinkActive, true),
      ),
    )
    .limit(1);

  const resolvedCustomerName =
    row.appointmentKind === "professional_consumption"
      ? (row.consumerProfDisplayName ?? "Profissional")
      : (row.customerName ?? "Cliente");

  return {
    id: row.id,
    locationId: row.locationId,
    locationName: row.locationName,
    appointmentKind: row.appointmentKind,
    customerProfileId: row.customerProfileId,
    consumerProfessionalProfileId: row.consumerProfessionalProfileId,
    customerName: resolvedCustomerName,
    customerPhoneDisplay:
      row.appointmentKind === "customer" && includePhone
        ? formatPhoneOrPending(row.customerPhoneE164)
        : null,
    professionalProfileId: row.professionalProfileId,
    professionalDisplayName: row.professionalDisplayName,
    professionalColorToken: row.professionalColorToken,
    serviceId: row.serviceId,
    serviceNameSnapshot: row.serviceNameSnapshot,
    durationMinutesSnapshot: row.durationMinutesSnapshot,
    priceCentsSnapshot: row.priceCentsSnapshot,
    dateIso: localStart.dateIso,
    startMinute: localStart.minuteOfDay,
    endMinute,
    startsAtUtc: row.startsAt.toISOString(),
    endsAtUtc: row.endsAt.toISOString(),
    timezone: row.timezone,
    status: row.status,
    bookingSource: row.bookingSource,
    isSqueezeIn: row.isSqueezeIn,
    isFirstVisit: row.customerProfileId
      ? !returningIds.has(row.customerProfileId)
      : false,
    isLegacyImport: row.isLegacyImport,
    legacyAppointmentId: row.legacyAppointmentId,
    legacyCommandCode: row.legacyCommandCode,
    legacyCommandItemId: row.legacyCommandItemId,
    legacyPackageRef: row.legacyPackageRef,
    legacyExceptionFlags: row.legacyExceptionFlags ?? [],
    notes: row.notes,
    cancellationReason: row.cancellationReason,
    cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
    linkedCommand: linkedCmd ?? null,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Quadro diário da Agenda da unidade.
 * - Perfis com `schedule:view` (Proprietário, Gestor, Recepcionista) veem todos os profissionais elegíveis.
 * - Perfis apenas com `schedule:view_own` (Profissional) veem EXCLUSIVAMENTE a própria agenda vinculada.
 */
export async function getDayAgendaBoard(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  date?: string | null;
}): Promise<DayAgendaBoardDTO> {
  const scope = await checkLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "operations:view",
  });

  if (!scope) {
    throw new DomainError(
      "FORBIDDEN",
      "Você não tem permissão para acessar esta unidade.",
    );
  }

  const canViewAll = scope.permissions.includes("schedule:view");
  const canViewOwn = scope.permissions.includes("schedule:view_own");
  const canManage = scope.permissions.includes("schedule:manage");

  if (!canViewAll && !canViewOwn) {
    await recordAuditEvent({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      actorUserId: params.actor.userId,
      action: "authz.denied",
      targetType: "schedule",
      outcome: "denied",
      metadata: { reason: "missing_schedule_permission" },
    });
    throw new DomainError(
      "FORBIDDEN",
      "Seu perfil não possui permissão para visualizar a agenda desta unidade.",
    );
  }

  const dateIso =
    params.date && isValidIsoDateString(params.date.trim())
      ? params.date.trim()
      : getTodayIsoInTimeZone(scope.locationTimezone);

  const db = getDb();
  const isOwnScheduleOnly = !canViewAll && canViewOwn;

  const dayStartUtc = zonedDateMinuteToUtc(dateIso, 0, scope.locationTimezone);
  const dayEndUtc = zonedDateMinuteToUtc(
    addDaysToIsoDate(dateIso, 1),
    0,
    scope.locationTimezone,
  );

  const allEligibleProfs = await listEligibleProfessionalsForLocation({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    dbClient: db,
  });

  // Inclui também (somente leitura) profissionais ativos da unidade ainda com `acceptsBookings = false`
  // que possuam agendamentos ou bloqueios reais na data (ex.: homologação 05C da agenda de 31/12).
  // NUNCA libera novas reservas para esses profissionais.
  const eligibleIdSet = new Set(
    allEligibleProfs.map((p) => p.professionalProfileId),
  );
  const [apptProfIdsOnDay, excProfIdsOnDay] = await Promise.all([
    db
      .selectDistinct({
        professionalProfileId: appointments.professionalProfileId,
      })
      .from(appointments)
      .where(
        and(
          eq(appointments.organizationId, scope.organizationId),
          eq(appointments.locationId, scope.locationId),
          lt(appointments.startsAt, dayEndUtc),
          gt(appointments.endsAt, dayStartUtc),
        ),
      ),
    db
      .selectDistinct({
        professionalProfileId:
          professionalScheduleExceptions.professionalProfileId,
      })
      .from(professionalScheduleExceptions)
      .where(
        and(
          eq(professionalScheduleExceptions.organizationId, scope.organizationId),
          eq(professionalScheduleExceptions.locationId, scope.locationId),
          eq(professionalScheduleExceptions.exceptionDate, dateIso),
        ),
      ),
  ]);

  const extraReadOnlyProfIds = Array.from(
    new Set([
      ...apptProfIdsOnDay.map((r) => r.professionalProfileId),
      ...excProfIdsOnDay.map((r) => r.professionalProfileId),
    ]),
  ).filter((id) => !eligibleIdSet.has(id));

  const extraReadOnlyProfs =
    extraReadOnlyProfIds.length > 0
      ? await db
          .select({
            professionalProfileId: professionalProfiles.id,
            staffMemberId: staffMembers.id,
            personId: persons.id,
            userId: persons.userId,
            displayName: professionalProfiles.displayName,
            fullName: persons.fullName,
            specialty: professionalProfiles.specialty,
            colorToken: professionalProfiles.colorToken,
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
            ),
          )
          .where(
            and(
              eq(professionalProfiles.organizationId, scope.organizationId),
              eq(professionalProfiles.status, "active"),
              inArray(professionalProfiles.id, extraReadOnlyProfIds),
            ),
          )
          .orderBy(asc(professionalProfiles.displayName))
      : [];

  type BoardProfEntry = (typeof allEligibleProfs)[number] & {
    acceptsBookings: boolean;
  };

  const combinedProfs: BoardProfEntry[] = [
    ...allEligibleProfs.map((p) => ({ ...p, acceptsBookings: true })),
    ...extraReadOnlyProfs.map((p) => ({ ...p, acceptsBookings: false })),
  ].sort((a, b) => a.displayName.localeCompare(b.displayName, "pt-BR"));

  let visibleProfs = combinedProfs;
  let ownProfessionalMissing = false;

  if (isOwnScheduleOnly) {
    const own = await resolveActiveOwnProfessional({organizationId:scope.organizationId, locationId:scope.locationId,userId:params.actor.userId,db});
    visibleProfs = own ? combinedProfs.filter(p => p.professionalProfileId === own.id) : [];
    ownProfessionalMissing = visibleProfs.length === 0;
  }

  const visibleProfIds = visibleProfs.map((p) => p.professionalProfileId);
  const weekday = getWeekdayForIsoDate(dateIso);
  const consumerProf = alias(professionalProfiles, "consumer_prof");

  const [
    unitOperatingRows,
    profAvailabilities,
    appointmentRows,
    bookableServices,
    activeUnitProfessionals,
  ] = await Promise.all([
    db
      .select({
        startMinute: locationOperatingHours.startMinute,
        endMinute: locationOperatingHours.endMinute,
      })
      .from(locationOperatingHours)
      .where(
        and(
          eq(locationOperatingHours.organizationId, scope.organizationId),
          eq(locationOperatingHours.locationId, scope.locationId),
          eq(locationOperatingHours.weekday, weekday),
        ),
      ),
    Promise.all(
      visibleProfs.map((prof) =>
        evaluateProfessionalDayAvailability({
          db,
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          timeZone: scope.locationTimezone,
          professionalProfileId: prof.professionalProfileId,
          dateIso,
          includeScheduleDisplayWhenNonBookable: !prof.acceptsBookings,
        }).then((avail) => ({ prof, avail })),
      ),
    ),
      visibleProfIds.length > 0
        ? db
            .select({
              id: appointments.id,
              locationId: appointments.locationId,
              locationName: locations.name,
              appointmentKind: appointments.appointmentKind,
              customerProfileId: appointments.customerProfileId,
              consumerProfessionalProfileId:
                appointments.consumerProfessionalProfileId,
              customerName: persons.fullName,
              customerPhoneE164: persons.phoneE164,
              consumerProfDisplayName: consumerProf.displayName,
              professionalProfileId: appointments.professionalProfileId,
              professionalDisplayName: professionalProfiles.displayName,
              professionalColorToken: professionalProfiles.colorToken,
              serviceId: appointments.serviceId,
              serviceNameSnapshot: appointments.serviceNameSnapshot,
              durationMinutesSnapshot: appointments.durationMinutesSnapshot,
              priceCentsSnapshot: appointments.priceCentsSnapshot,
              startsAt: appointments.startsAt,
              endsAt: appointments.endsAt,
              timezone: appointments.timezone,
              status: appointments.status,
              bookingSource: appointments.bookingSource,
              isSqueezeIn: appointments.isSqueezeIn,
              isLegacyImport: appointments.isLegacyImport,
              legacyAppointmentId: appointments.legacyAppointmentId,
              legacyCommandCode: appointments.legacyCommandCode,
              legacyCommandItemId: appointments.legacyCommandItemId,
              legacyPackageRef: appointments.legacyPackageRef,
              legacyExceptionFlags: appointments.legacyExceptionFlags,
              notes: appointments.notes,
              cancellationReason: appointments.cancellationReason,
              cancelledAt: appointments.cancelledAt,
              version: appointments.version,
              createdAt: appointments.createdAt,
            })
            .from(appointments)
            .innerJoin(
              locations,
              and(
                eq(locations.id, appointments.locationId),
                eq(locations.organizationId, appointments.organizationId),
              ),
            )
            .leftJoin(
              customerProfiles,
              and(
                eq(customerProfiles.id, appointments.customerProfileId),
                eq(customerProfiles.organizationId, appointments.organizationId),
              ),
            )
            .leftJoin(
              persons,
              and(
                eq(persons.id, customerProfiles.personId),
                eq(persons.organizationId, customerProfiles.organizationId),
              ),
            )
            .leftJoin(
              consumerProf,
              and(
                eq(consumerProf.id, appointments.consumerProfessionalProfileId),
                eq(consumerProf.organizationId, appointments.organizationId),
              ),
            )
            .innerJoin(
              professionalProfiles,
              and(
                eq(professionalProfiles.id, appointments.professionalProfileId),
                eq(
                  professionalProfiles.organizationId,
                  appointments.organizationId,
                ),
              ),
            )
            .where(
              and(
                eq(appointments.organizationId, scope.organizationId),
                eq(appointments.locationId, scope.locationId),
                inArray(appointments.professionalProfileId, visibleProfIds),
                lt(appointments.startsAt, dayEndUtc),
                gt(appointments.endsAt, dayStartUtc),
              ),
            )
            .orderBy(asc(appointments.startsAt))
        : Promise.resolve([]),
      canManage
        ? loadBookableServicesForLocation(
            db,
            scope.organizationId,
            scope.locationId,
          )
        : Promise.resolve([]),
      canManage
        ? db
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
                eq(
                  staffMembers.organizationId,
                  professionalProfiles.organizationId,
                ),
                eq(staffMembers.status, "active"),
              ),
            )
            .innerJoin(
              staffLocationLinks,
              and(
                eq(staffLocationLinks.staffMemberId, staffMembers.id),
                eq(
                  staffLocationLinks.organizationId,
                  staffMembers.organizationId,
                ),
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
            .orderBy(asc(professionalProfiles.displayName))
        : Promise.resolve([]),
    ]);

  const includeCustomerPhone =
    scope.permissions.includes("clients:view") || canManage;
  const canViewCommands = scope.permissions.includes("commands:view");
  const canConsultPackages = canViewAll && scope.permissions.includes("clients:view");
  const canManageCommands = scope.permissions.includes("commands:manage");

  const customerProfileIdsOnDay = appointmentRows
    .map((r) => r.customerProfileId)
    .filter((id): id is string => Boolean(id));

  const [returningCustomerIds, linkedCommandRows, packageCustomerIds] = await Promise.all([
    loadReturningCustomerIdsBeforeDate({
      db,
      organizationId: scope.organizationId,
      customerProfileIds: customerProfileIdsOnDay,
      beforeUtc: dayStartUtc,
    }),
    (canViewCommands || canManage) && appointmentRows.length > 0
      ? db
          .select({
            appointmentId: commandItems.appointmentId,
            id: commands.id,
            commandNumber: commands.commandNumber,
            status: commands.status,
            financialStatus: commands.financialStatus,
            netTotalCents: commands.netTotalCents,
          })
          .from(commandItems)
          .innerJoin(
            commands,
            and(
              eq(commands.id, commandItems.commandId),
              eq(commands.organizationId, commandItems.organizationId),
            ),
          )
          .where(
            and(
              eq(commandItems.organizationId, scope.organizationId),
              eq(commandItems.appointmentLinkActive, true),
              inArray(
                commandItems.appointmentId,
                appointmentRows.map((r) => r.id),
              ),
            ),
          )
      : Promise.resolve([]),
    canConsultPackages ? listScopedPositivePackageCustomerIds({db,organizationId:scope.organizationId,locationId:scope.locationId,customerIds:customerProfileIdsOnDay}) : Promise.resolve(new Set<string>()),
  ]);

  const linkedCommandByApptId = new Map(
    linkedCommandRows
      .filter((r): r is typeof r & { appointmentId: string } =>
        Boolean(r.appointmentId),
      )
      .map((r) => [
        r.appointmentId,
        { id: r.id, commandNumber: r.commandNumber, status: r.status, financialStatus: r.financialStatus, netTotalCents: r.netTotalCents },
      ]),
  );

  const cutoverByCode = new Map<string,Awaited<ReturnType<typeof inspectLegacyCutoverGroup>>>();
  if(canViewCommands&&canManageCommands&&dateIso===getTodayIsoInTimeZone(scope.locationTimezone)){
    const codes=[...new Set(appointmentRows.filter(r=>r.isLegacyImport&&r.legacyCommandCode&&!r.legacyPackageRef).map(r=>r.legacyCommandCode!))];
    await Promise.all(codes.map(async code=>cutoverByCode.set(code,await inspectLegacyCutoverGroup(db,scope,code))));
  }

  const formattedAppointments: AppointmentDTO[] = appointmentRows.map((row) => {
    const localStart = utcToZonedDateMinute(row.startsAt, scope.locationTimezone);
    const localEnd = utcToZonedDateMinute(row.endsAt, scope.locationTimezone);
    const endMinute =
      localEnd.dateIso === localStart.dateIso
        ? localEnd.minuteOfDay
        : Math.min(1440, localStart.minuteOfDay + row.durationMinutesSnapshot);

    const cutover=row.legacyCommandCode ? cutoverByCode.get(row.legacyCommandCode) : undefined;
    const isOpenApproved = Boolean(
      canManage && canViewCommands && canManageCommands &&
      row.isLegacyImport && row.legacyCommandCode && !row.legacyPackageRef &&
      (row.status==="scheduled"||row.status==="confirmed") &&
      cutover?.eligible && cutover.sourceStatus==="open" &&
      cutover.appointmentIds.includes(row.id) && !linkedCommandByApptId.has(row.id)
    );

    return {
      id: row.id,
      locationId: row.locationId,
      locationName: row.locationName,
      appointmentKind: row.appointmentKind,
      customerProfileId: row.customerProfileId,
      consumerProfessionalProfileId: row.consumerProfessionalProfileId,
      customerName:
        row.appointmentKind === "professional_consumption"
          ? (row.consumerProfDisplayName ?? "Profissional")
          : (row.customerName ?? "Cliente"),
      customerPhoneDisplay:
        row.appointmentKind === "customer" && includeCustomerPhone
          ? formatPhoneOrPending(row.customerPhoneE164)
          : null,
      professionalProfileId: row.professionalProfileId,
      professionalDisplayName: row.professionalDisplayName,
      professionalColorToken: row.professionalColorToken,
      serviceId: row.serviceId,
      serviceNameSnapshot: row.serviceNameSnapshot,
      durationMinutesSnapshot: row.durationMinutesSnapshot,
      priceCentsSnapshot: row.priceCentsSnapshot,
      dateIso: localStart.dateIso,
      startMinute: localStart.minuteOfDay,
      endMinute,
      startsAtUtc: row.startsAt.toISOString(),
      endsAtUtc: row.endsAt.toISOString(),
      timezone: row.timezone,
      status: row.status,
      bookingSource: row.bookingSource,
      isSqueezeIn: row.isSqueezeIn,
      isFirstVisit: row.customerProfileId
        ? !returningCustomerIds.has(row.customerProfileId)
        : false,
      isLegacyImport: row.isLegacyImport,
      legacyAppointmentId: row.legacyAppointmentId,
      legacyCommandCode: row.legacyCommandCode,
      legacyCommandItemId: row.legacyCommandItemId,
      legacyPackageRef: row.legacyPackageRef,
      hasConsultivePackageBalance: row.customerProfileId
        ? packageCustomerIds.has(row.customerProfileId)
        : false,
      legacyCutoverAppointmentIds: row.legacyCommandCode && cutoverByCode.get(row.legacyCommandCode)?.eligible
        ? cutoverByCode.get(row.legacyCommandCode)?.appointmentIds : undefined,
      legacyCutoverBlockedReason: row.legacyCommandCode && cutoverByCode.get(row.legacyCommandCode)?.eligible===false
        ? (cutoverByCode.get(row.legacyCommandCode) as {reason:string}).reason : undefined,
      legacyCutoverSourceStatus: row.legacyCommandCode && cutoverByCode.get(row.legacyCommandCode)?.eligible
        ? (cutoverByCode.get(row.legacyCommandCode) as {sourceStatus:"open"|"closed"}).sourceStatus : undefined,
      legacyExceptionFlags: row.legacyExceptionFlags ?? [],
      legacyOpenRescheduleAllowed: isOpenApproved || undefined,
      rescheduleBlockedReason: canManage
        ? linkedCommandByApptId.has(row.id)
          ? "Atendimento vinculado a comanda. Revise o vínculo financeiro antes de remarcar."
          : (row.legacyCommandCode || row.legacyCommandItemId || row.legacyPackageRef) && !isOpenApproved
            ? row.legacyPackageRef
              ? "Pacote legado protegido. Solicite revisão da gestão antes de remarcar."
              : cutover?.eligible && cutover.sourceStatus==="closed"
                ? "Comanda já fechada no AppBeleza. Não é possível remarcar."
                : "Atendimento vinculado a registro comercial do AppBeleza sem origem aberta autorizada. Solicite revisão da gestão."
            : undefined
        : undefined,
      notes: row.notes,
      cancellationReason: row.cancellationReason,
      cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
      linkedCommand: canViewCommands
        ? (linkedCommandByApptId.get(row.id) ?? null)
        : null,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
    };
  });

  const columns: AgendaProfessionalColumnDTO[] = profAvailabilities.map(
    ({ prof, avail }) => ({
      professionalProfileId: prof.professionalProfileId,
      displayName: prof.displayName,
      specialty: prof.specialty,
      colorToken: prof.colorToken,
      acceptsBookings: prof.acceptsBookings,
      workingIntervals: avail.workingIntervals,
      blockedIntervals: avail.blockedIntervals,
      dayOffReason:
        avail.workingIntervals.length === 0 ? avail.unavailableReason : null,
    }),
  );

  // Calcula faixa visual da grade acompanhando o horário de funcionamento do salão (ex.: 06:00–22:00)
  let minStart = 6 * 60;
  let maxEnd = 22 * 60;
  let hasAnyInterval = false;

  for (const seg of unitOperatingRows) {
    if (!hasAnyInterval) {
      minStart = seg.startMinute;
      maxEnd = seg.endMinute;
      hasAnyInterval = true;
    } else {
      minStart = Math.min(minStart, seg.startMinute);
      maxEnd = Math.max(maxEnd, seg.endMinute);
    }
  }

  for (const col of columns) {
    for (const seg of col.workingIntervals) {
      if (!hasAnyInterval) {
        minStart = seg.startMinute;
        maxEnd = seg.endMinute;
        hasAnyInterval = true;
      } else {
        minStart = Math.min(minStart, seg.startMinute);
        maxEnd = Math.max(maxEnd, seg.endMinute);
      }
    }
    for (const blk of col.blockedIntervals) {
      if (!hasAnyInterval) {
        minStart = blk.startMinute;
        maxEnd = blk.endMinute;
        hasAnyInterval = true;
      } else {
        minStart = Math.min(minStart, blk.startMinute);
        maxEnd = Math.max(maxEnd, blk.endMinute);
      }
    }
  }
  for (const appt of formattedAppointments) {
    if (appt.status === "cancelled") continue;
    minStart = Math.min(minStart, appt.startMinute);
    maxEnd = Math.max(maxEnd, appt.endMinute);
  }

  const gridStartMinute = Math.max(0, Math.floor(minStart / 60) * 60);
  const gridEndMinute = Math.min(1440, Math.ceil(maxEnd / 60) * 60);

  return {
    dateIso,
    weekday,
    timeZone: scope.locationTimezone,
    locationId: scope.locationId,
    locationName: scope.locationName,
    gridStartMinute,
    gridEndMinute: Math.max(gridStartMinute + 60, gridEndMinute),
    canManage,
    canViewCommands,
    canConsultPackages,
    canManageCommands,
    isOwnScheduleOnly,
    ownProfessionalMissing,
    professionals: columns,
    activeUnitProfessionals,
    appointments: formattedAppointments,
    bookableServices,
  };
}

async function loadBookableServicesForLocation(
  db: DbOrTx,
  organizationId: string,
  locationId: string,
): Promise<AgendaBookableServiceDTO[]> {
  const [svcRows, linkRows] = await Promise.all([
    db
      .select({
        id: services.id,
        name: services.name,
        categoryName: serviceCategories.name,
        durationMinutes: services.durationMinutes,
        priceCents: services.priceCents,
      })
      .from(services)
      .leftJoin(
        serviceCategories,
        and(
          eq(serviceCategories.id, services.categoryId),
          eq(serviceCategories.organizationId, services.organizationId),
        ),
      )
      .where(
        and(
          eq(services.organizationId, organizationId),
          eq(services.status, "active"),
          eq(services.bookable, true),
        ),
      )
      .orderBy(asc(services.nameNormalized)),
    db
      .select({
        serviceId: professionalServices.serviceId,
        professionalProfileId: professionalProfiles.id,
        displayName: professionalProfiles.displayName,
        customDuration: professionalServices.customDurationMinutes,
        customPrice: professionalServices.customPriceCents,
      })
      .from(professionalServices)
      .innerJoin(
        professionalProfiles,
        and(
          eq(professionalProfiles.id, professionalServices.professionalProfileId),
          eq(
            professionalProfiles.organizationId,
            professionalServices.organizationId,
          ),
          eq(professionalProfiles.status, "active"),
          eq(professionalProfiles.acceptsBookings, true),
        ),
      )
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
          eq(staffLocationLinks.locationId, locationId),
          eq(staffLocationLinks.status, "active"),
        ),
      )
      .where(
        and(
          eq(professionalServices.organizationId, organizationId),
          eq(professionalServices.locationId, locationId),
          eq(professionalServices.status, "active"),
        ),
      )
      .orderBy(asc(professionalProfiles.displayName)),
  ]);

  const byService = new Map<
    string,
    Array<{
      professionalProfileId: string;
      displayName: string;
      customDuration: number | null;
      customPrice: number | null;
    }>
  >();
  for (const l of linkRows) {
    const list = byService.get(l.serviceId) ?? [];
    list.push(l);
    byService.set(l.serviceId, list);
  }

  return svcRows
    .map((svc) => ({
      id: svc.id,
      name: svc.name,
      categoryName: svc.categoryName ?? null,
      durationMinutes: svc.durationMinutes,
      priceCents: svc.priceCents,
      enabledProfessionals: (byService.get(svc.id) ?? []).map((p) => ({
        professionalProfileId: p.professionalProfileId,
        displayName: p.displayName,
        effectiveDurationMinutes: p.customDuration ?? svc.durationMinutes,
        effectivePriceCents: p.customPrice ?? svc.priceCents,
      })),
    }))
    .filter((svc) => svc.enabledProfessionals.length > 0);
}

export async function suggestAppointmentSlots(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  query: unknown;
}): Promise<SuggestedSlotsDTO> { return suggestAppointmentSlotsInternal(params); }

async function suggestAppointmentSlotsInternal(params: BookingContext & {query:unknown}, ownOnly=false): Promise<SuggestedSlotsDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: ownOnly ? "schedule:book_own" : "schedule:view",
  });

  const parsed = suggestSlotsQuerySchema.safeParse(params.query);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Parâmetros de consulta inválidos.",
    );
  }

  const db = getDb();
  const busy = await loadOccupyingBusyIntervalsForProfessionalOnDate({
    db,
    organizationId: scope.organizationId,
    professionalProfileId: parsed.data.professionalProfileId,
    dateIso: parsed.data.date,
    timeZone: scope.locationTimezone,
    excludeAppointmentId: parsed.data.excludeAppointmentId,
  });

  const avail = await evaluateProfessionalDayAvailability({
    db,
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    timeZone: scope.locationTimezone,
    professionalProfileId: parsed.data.professionalProfileId,
    dateIso: parsed.data.date,
    serviceId: parsed.data.serviceId,
    busyIntervalsLocal: busy,
    stepMinutes: 15,
  });

  return {
    dateIso: avail.dateIso,
    professionalProfileId: avail.professionalProfileId,
    serviceId: parsed.data.serviceId,
    serviceName: avail.serviceName,
    effectiveDurationMinutes: avail.effectiveDurationMinutes,
    effectivePriceCents: avail.effectivePriceCents,
    available: avail.available,
    unavailableReason: avail.unavailableReason,
    availableStartMinutes: avail.availableStartMinutes,
  };
}


export async function suggestOwnAppointmentSlots(params: BookingContext & {date:unknown;serviceId:unknown}) {
  const {scope,own}=await requireOwnBookingContext(params);
  const parsed=z.object({date:z.string().refine(isValidIsoDateString),serviceId:z.string().uuid()}).safeParse({date:params.date,serviceId:params.serviceId});
  if(!parsed.success||parsed.data.date<getTodayIsoInTimeZone(scope.locationTimezone)) throw new DomainError("VALIDATION_ERROR","Escolha uma data de hoje em diante e um serviço válido.");
  const result=await suggestAppointmentSlotsInternal({...params,query:{...parsed.data,professionalProfileId:own.id}},true);
  return {duration:result.effectiveDurationMinutes,slots:result.availableStartMinutes.filter(min=>zonedDateMinuteToUtc(parsed.data.date,min,scope.locationTimezone).getTime()>Date.now()).map(formatMinutesToHHMM),reason:result.unavailableReason};
}
/**
 * Cria um agendamento de forma atômica e segura contra concorrência.
 * - Lock pessimista `FOR UPDATE` na linha do profissional serializa reservas simultâneas
 *   (inclusive entre unidades diferentes do mesmo salão!).
 * - Valida cliente ativo, serviço ativo/habilitado, disponibilidade real e ausência de sobreposição.
 * - Salva snapshot imutável de nome/duração/preço em centavos e horários UTC.
 * - Deduplica clique repetido via `idempotencyKey`.
 */
export async function createAppointment(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ appointment: AppointmentDTO; deduplicated: boolean }> { return createAppointmentInternal(params); }

async function createAppointmentInternal(params: BookingContext & {input:unknown;ipAddress?:string|null;userAgent?:string|null}, ownOnly=false): Promise<{ appointment: AppointmentDTO; deduplicated: boolean }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: ownOnly ? "schedule:book_own" : "schedule:manage",
  });

  const parsed = createAppointmentInputSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do agendamento inválidos.",
    );
  }

  const data = parsed.data;
  const db = getDb();

  return db.transaction(async (tx) => {
    // 1) Idempotência contra clique duplo / retry
    if (!ownOnly && data.idempotencyKey) {
      const [existingByKey] = await tx
        .select({ id: appointments.id })
        .from(appointments)
        .where(
          and(
            eq(appointments.organizationId, scope.organizationId),
            eq(appointments.idempotencyKey, data.idempotencyKey),
          ),
        )
        .limit(1);

      if (existingByKey) {
        const dto = await loadAppointmentDtoById(
          tx,
          scope.organizationId,
          existingByKey.id,
          true,
        );
        if (dto) {
          return { appointment: dto, deduplicated: true };
        }
      }
    }

    // 2) Lock pessimista no profissional para serializar reservas concorrentes em todo o salão
    const [lockedProf] = await tx
      .select({ id: professionalProfiles.id })
      .from(professionalProfiles)
      .where(
        and(
          eq(professionalProfiles.organizationId, scope.organizationId),
          eq(professionalProfiles.id, data.professionalProfileId),
        ),
      )
      .for("update");

    if (!lockedProf) {
      throw new DomainError(
        "NOT_FOUND",
        "Profissional não encontrado neste salão.",
      );
    }

    if (ownOnly) {
      if (data.appointmentKind !== "customer" || !data.customerProfileId) {
        throw new DomainError(
          "FORBIDDEN",
          "Agendamentos pelo portal profissional são exclusivos para clientes.",
        );
      }
      const ownLocked=await resolveActiveOwnProfessional({organizationId:scope.organizationId,locationId:scope.locationId,userId:params.actor.userId,db:tx});
      if(ownLocked?.id!==data.professionalProfileId||data.isSqueezeIn||data.bookingSource!=="professional") throw new DomainError("FORBIDDEN","Você só pode agendar na sua própria agenda.");
      const [eligible]=await tx.select({id:customerProfiles.id}).from(customerProfiles)
        .innerJoin(persons,and(eq(persons.id,customerProfiles.personId),eq(persons.organizationId,customerProfiles.organizationId)))
        .where(and(ownBookingCustomerConditions(tx,scope.organizationId,scope.locationId),eq(customerProfiles.id,data.customerProfileId))).limit(1);
      if(!eligible) throw new DomainError("NOT_FOUND","Cliente não encontrado nesta unidade.");
      const [retry]=await tx.select({id:appointments.id,customerId:appointments.customerProfileId,serviceId:appointments.serviceId,startsAt:appointments.startsAt,professionalId:appointments.professionalProfileId,locationId:appointments.locationId,createdBy:appointments.createdByUserId}).from(appointments)
        .where(and(eq(appointments.organizationId,scope.organizationId),eq(appointments.idempotencyKey,data.idempotencyKey!))).limit(1);
      if(retry){
        if(retry.customerId!==data.customerProfileId||retry.serviceId!==data.serviceId||retry.professionalId!==data.professionalProfileId||retry.locationId!==scope.locationId||retry.createdBy!==params.actor.userId||retry.startsAt.getTime()!==zonedDateMinuteToUtc(data.date,data.startTime,scope.locationTimezone).getTime()) throw new DomainError("CONFLICT","A solicitação já foi usada. Atualize a agenda.");
        const dto=await loadAppointmentDtoById(tx,scope.organizationId,retry.id,false);
        if(!dto) throw new DomainError("CONFLICT","Agendamento já registrado. Atualize a agenda.");
        return {appointment:dto,deduplicated:true};
      }
      if(zonedDateMinuteToUtc(data.date,data.startTime,scope.locationTimezone).getTime()<=Date.now()) throw new DomainError("VALIDATION_ERROR","Escolha um horário futuro.");
    }

    // 3) Valida consumidor (cliente ativo OU profissional ativo da unidade, sem duplicar cadastro)
    if (data.appointmentKind === "customer") {
      const [validCustomer] = await tx
        .select({ id: customerProfiles.id, status: customerProfiles.status })
        .from(customerProfiles)
        .where(
          and(
            eq(customerProfiles.organizationId, scope.organizationId),
            eq(customerProfiles.id, data.customerProfileId!),
          ),
        )
        .limit(1);

      if (!validCustomer) {
        throw new DomainError(
          "NOT_FOUND",
          "Cliente não encontrado neste salão.",
        );
      }
      if (validCustomer.status !== "active") {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Este cliente está inativo. Reative a ficha antes de agendar.",
        );
      }
    } else {
      if (data.consumerProfessionalProfileId === data.professionalProfileId) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "O profissional consumidor não pode ser o mesmo profissional executor do atendimento.",
        );
      }
      const [validConsumerProf] = await tx
        .select({ id: professionalProfiles.id })
        .from(professionalProfiles)
        .innerJoin(
          staffMembers,
          and(
            eq(staffMembers.id, professionalProfiles.staffMemberId),
            eq(
              staffMembers.organizationId,
              professionalProfiles.organizationId,
            ),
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
            eq(professionalProfiles.id, data.consumerProfessionalProfileId!),
            eq(professionalProfiles.status, "active"),
          ),
        )
        .limit(1);

      if (!validConsumerProf) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "O profissional consumidor selecionado não está ativo nesta unidade.",
        );
      }
    }

    // 4) Carrega reservas ocupantes (em TODAS as unidades do salão!) e valida disponibilidade real
    const busy = await loadOccupyingBusyIntervalsForProfessionalOnDate({
      db: tx,
      organizationId: scope.organizationId,
      professionalProfileId: data.professionalProfileId,
      dateIso: data.date,
      timeZone: scope.locationTimezone,
    });

    const avail = await evaluateProfessionalDayAvailability({
      db: tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      timeZone: scope.locationTimezone,
      professionalProfileId: data.professionalProfileId,
      dateIso: data.date,
      serviceId: data.serviceId,
      busyIntervalsLocal: busy,
      stepMinutes: 15,
    });

    if (!avail.serviceName) {
      throw new DomainError(
        "VALIDATION_ERROR",
        avail.unavailableReason ??
          "Serviço ou profissional indisponível nesta unidade.",
      );
    }

    const startMinute = data.startTime;
    const endMinute = startMinute + avail.effectiveDurationMinutes;

    if (endMinute > 1440) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "O horário selecionado ultrapassa o fim do dia.",
      );
    }

    // Agendamento normal bloqueia sobreposição/pausa/expediente;
    // Encaixe explícito (isSqueezeIn = true) permite sobrepor mantendo serviço/profissional válidos e auditoria.
    const startsAtUtc = zonedDateMinuteToUtc(
      data.date,
      startMinute,
      scope.locationTimezone,
    );
    const endsAtUtc = new Date(
      startsAtUtc.getTime() + avail.effectiveDurationMinutes * 60 * 1000,
    );

    if (!data.isSqueezeIn) {
      if (
        !isRangeCoveredByIntervals(avail.freeIntervals, startMinute, endMinute)
      ) {
        const suggestions = avail.availableStartMinutes.slice(0, 8);
        throw new DomainError(
          "CONFLICT",
          suggestions.length > 0
            ? `Horário ${formatMinutesToHHMM(startMinute)} indisponível para ${avail.effectiveDurationMinutes} min (conflito de agenda, pausa ou fora do expediente). Escolha um horário livre.`
            : avail.unavailableReason ??
                `Horário ${formatMinutesToHHMM(startMinute)} indisponível nesta data.`,
          409,
          {
            suggestedStartMinutes: suggestions,
            effectiveDurationMinutes: avail.effectiveDurationMinutes,
          },
        );
      }

      // Dupla checagem direta em UTC para reservas que eventualmente cruzem fronteira
      const [utcOverlap] = await tx
        .select({ id: appointments.id })
        .from(appointments)
        .where(
          and(
            eq(appointments.organizationId, scope.organizationId),
            eq(appointments.professionalProfileId, data.professionalProfileId),
            inArray(appointments.status, [...OCCUPYING_APPOINTMENT_STATUSES]),
            lt(appointments.startsAt, endsAtUtc),
            gt(appointments.endsAt, startsAtUtc),
          ),
        )
        .limit(1);

      if (utcOverlap) {
        throw new DomainError(
          "CONFLICT",
          "Este horário acabou de ser ocupado por outro agendamento. Selecione outro horário livre.",
          409,
          {
            suggestedStartMinutes: avail.availableStartMinutes.slice(0, 8),
          },
        );
      }
    }

    // 5) Insere agendamento com snapshot imutável de serviço/duração/preço
    const [inserted] = await tx
      .insert(appointments)
      .values({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        appointmentKind: data.appointmentKind,
        customerProfileId:
          data.appointmentKind === "customer" ? data.customerProfileId : null,
        consumerProfessionalProfileId:
          data.appointmentKind === "professional_consumption"
            ? data.consumerProfessionalProfileId
            : null,
        professionalProfileId: data.professionalProfileId,
        serviceId: data.serviceId,
        startsAt: startsAtUtc,
        endsAt: endsAtUtc,
        timezone: scope.locationTimezone,
        serviceNameSnapshot: avail.serviceName,
        durationMinutesSnapshot: avail.effectiveDurationMinutes,
        priceCentsSnapshot: avail.effectivePriceCents,
        status: "scheduled",
        bookingSource: data.bookingSource,
        isSqueezeIn: data.isSqueezeIn,
        notes: data.notes,
        idempotencyKey: data.idempotencyKey,
        version: 1,
        createdByUserId: params.actor.userId,
        updatedByUserId: params.actor.userId,
      })
      .returning({ id: appointments.id });

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "appointment.created",
        targetType: "appointment",
        targetId: inserted!.id,
        outcome: "succeeded",
        metadata: {
          durationMinutes: avail.effectiveDurationMinutes,
          dateIso: data.date,
          startMinute,
          bookingSource: data.bookingSource,
          isSqueezeIn: data.isSqueezeIn,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    const dto = await loadAppointmentDtoById(
      tx,
      scope.organizationId,
      inserted!.id,
      !ownOnly,
    );
    if (!dto) {
      throw new DomainError(
        "NOT_FOUND",
        "Não foi possível carregar o agendamento recém-criado.",
      );
    }
    return { appointment: dto, deduplicated: false };
  });
}


/** Único escritor do portal; não aceita profissional, encaixe, preço ou status da entrada do navegador. */
export async function createOwnAppointment(params:BookingContext & {input:unknown;ipAddress?:string|null;userAgent?:string|null}) {
  const {scope,own}=await requireOwnBookingContext(params);
  const parsed=z.object({customerProfileId:z.string().uuid(),serviceId:z.string().uuid(),date:z.string().refine(isValidIsoDateString),startTime:z.string(),requestId:z.string().uuid()}).strict().safeParse(params.input);
  if(!parsed.success) throw new DomainError("VALIDATION_ERROR","Informe cliente, serviço, data e horário válidos.");
  const {requestId,...fields}=parsed.data;
  const key="own:"+createHash("sha256").update(JSON.stringify([params.actor.userId,scope.organizationId,scope.locationId,requestId])).digest("hex");
  const result=await createAppointmentInternal({...params,input:{...fields,professionalProfileId:own.id,bookingSource:"professional",isSqueezeIn:false,idempotencyKey:key}},true);
  return {date:result.appointment.dateIso,deduplicated:result.deduplicated};
}

/**
 * Remarcação atômica de horário/profissional e edição de observação.
 * Preserva o snapshot histórico de duração/preço/serviço e usa lock determinístico
 * sem deadlock + concorrência otimista (`expectedVersion`).
 */
export async function rescheduleAppointment(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  appointmentId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<AppointmentDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "schedule:manage",
  });

  const validId = appointmentIdParamSchema.safeParse(params.appointmentId);
  if (!validId.success) {
    throw new DomainError("NOT_FOUND", "Agendamento não encontrado.");
  }

  const parsed = rescheduleAppointmentInputSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados de remarcação inválidos.",
    );
  }

  const data = parsed.data;
  const db = getDb();

  return db.transaction(async (tx) => {
    // Mesma ordem de bloqueio da abertura de comanda de corte e importador 05B:
    // lock compartilhado do tenant antes de bloquear o agendamento.
    const [preexisting]=await tx.select({legacyCommandCode:appointments.legacyCommandCode})
      .from(appointments).where(and(eq(appointments.organizationId,scope.organizationId),
        eq(appointments.locationId,scope.locationId),eq(appointments.id,validId.data))).limit(1);
    const hasLegacyLock=Boolean(preexisting?.legacyCommandCode);
    if(hasLegacyLock)await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`migration_05b:${scope.organizationId}`}))`);
    const [existing] = await tx
      .select()
      .from(appointments)
      .where(
        and(
          eq(appointments.organizationId, scope.organizationId),
          eq(appointments.locationId, scope.locationId),
          eq(appointments.id, validId.data),
        ),
      )
      // O comando de abertura/agrupamento também bloqueia as linhas dos
      // agendamentos: não permitir vinculação comercial concorrente à remarcação.
      .for("update")
      .limit(1);

    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        "Agendamento não encontrado nesta unidade.",
      );
    }

    if (existing.status !== "scheduled" && existing.status !== "confirmed") {
      throw new DomainError(
        "CONFLICT",
        "Somente agendamentos em aberto ou confirmados podem ser remarcados.",
      );
    }
    if (
      existing.appointmentKind === "professional_consumption" &&
      existing.consumerProfessionalProfileId === data.professionalProfileId
    ) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "O profissional executor não pode ser o mesmo profissional consumidor.",
      );
    }
    let legacyOpenApproval: Extract<Awaited<ReturnType<typeof inspectLegacyCutoverGroup>>,{eligible:true}> | null=null;
    const hasLegacyRef=Boolean(existing.legacyCommandCode || existing.legacyCommandItemId || existing.legacyPackageRef);
    if(hasLegacyRef){
      // Pacote, referência incompleta ou escopo sem papel de comanda nunca entram na exceção.
      if(!existing.isLegacyImport || !existing.legacyCommandCode || !hasLegacyLock ||
        existing.legacyPackageRef || !scope.permissions.includes("commands:view") || !scope.permissions.includes("commands:manage")){
        throw new DomainError("CONFLICT","Atendimento vinculado a registro comercial do AppBeleza. Solicite revisão da gestão antes de remarcar.");
      }
      const currentDay=getTodayIsoInTimeZone(scope.locationTimezone);
      const originalDay=utcToZonedDateMinute(existing.startsAt,scope.locationTimezone).dateIso;
      if(data.date!==originalDay||originalDay!==currentDay){
        throw new DomainError("CONFLICT","Atendimento legado somente pode ser ajustado no mesmo dia autorizado da virada.");
      }
      const inspection=await inspectLegacyCutoverGroup(tx,scope,existing.legacyCommandCode);
      if(!inspection.eligible || inspection.sourceStatus!=="open" || !inspection.appointmentIds.includes(existing.id)){
        throw new DomainError("CONFLICT",inspection.eligible?"Comanda de origem não está aberta no AppBeleza; não é possível remarcar.":inspection.reason);
      }
      legacyOpenApproval=inspection;
      // Apenas deslocamento/duração/profissional. Não apagar notas de origem,
      // mudar classificação de encaixe nem criar nova referência comercial.
      if((data.notes??null)!==(existing.notes?.trim()||null) ||
        (data.isSqueezeIn!==undefined&&data.isSqueezeIn!==existing.isSqueezeIn)){
        throw new DomainError("CONFLICT","Neste atendimento legado, ajuste apenas o horário, duração ou profissional.");
      }
    }
    const [commercialLink] = await tx.select({id:commandItems.id}).from(commandItems)
      .where(and(eq(commandItems.organizationId,scope.organizationId),eq(commandItems.locationId,scope.locationId),
        eq(commandItems.appointmentId,existing.id),eq(commandItems.appointmentLinkActive,true))).limit(1);
    if (commercialLink) {
      throw new DomainError("CONFLICT","Atendimento vinculado a comanda. Revise o vínculo financeiro antes de remarcar.");
    }

    // Lock determinístico em ordem lexicográfica para impedir deadlocks
    const profIdsToLock = Array.from(
      new Set([existing.professionalProfileId, data.professionalProfileId]),
    ).sort();

    for (const profId of profIdsToLock) {
      const [locked] = await tx
        .select({ id: professionalProfiles.id })
        .from(professionalProfiles)
        .where(
          and(
            eq(professionalProfiles.organizationId, scope.organizationId),
            eq(professionalProfiles.id, profId),
          ),
        )
        .for("update");
      if (!locked) {
        throw new DomainError(
          "NOT_FOUND",
          "Profissional não encontrado neste salão.",
        );
      }
    }

    const busy = await loadOccupyingBusyIntervalsForProfessionalOnDate({
      db: tx,
      organizationId: scope.organizationId,
      professionalProfileId: data.professionalProfileId,
      dateIso: data.date,
      timeZone: scope.locationTimezone,
      excludeAppointmentId: existing.id,
    });

    const targetDurationMinutes =
      data.durationMinutes ?? existing.durationMinutesSnapshot;

    // Preserva duração histórica ou aplica nova duração quando estendido/reduzido pela recepção
    const avail = await evaluateProfessionalDayAvailability({
      db: tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      timeZone: scope.locationTimezone,
      professionalProfileId: data.professionalProfileId,
      dateIso: data.date,
      serviceId: existing.serviceId,
      explicitDurationMinutes: targetDurationMinutes,
      busyIntervalsLocal: busy,
      stepMinutes: 15,
    });

    if (!avail.serviceName) {
      throw new DomainError(
        "VALIDATION_ERROR",
        avail.unavailableReason ??
          "O profissional escolhido não está habilitado para este serviço nesta unidade.",
      );
    }

    if(legacyOpenApproval && data.professionalProfileId!==existing.professionalProfileId &&
      avail.effectivePriceCents!==existing.priceCentsSnapshot){
      throw new DomainError("CONFLICT","O preço do profissional escolhido difere do valor registrado no AppBeleza. Revise a comanda com a gestão antes de transferir.");
    }
    const startMinute = data.startTime;
    const endMinute = startMinute + targetDurationMinutes;
    const targetIsSqueezeIn = data.isSqueezeIn ?? existing.isSqueezeIn;

    if (endMinute > 1440) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "O horário selecionado ultrapassa o fim do dia.",
      );
    }

    if (
      (!targetIsSqueezeIn || legacyOpenApproval !== null) &&
      !isRangeCoveredByIntervals(avail.freeIntervals, startMinute, endMinute)
    ) {
      const suggestions = avail.availableStartMinutes.slice(0, 8);
      const isResizeOnly =
        existing.professionalProfileId === data.professionalProfileId &&
        data.durationMinutes !== undefined &&
        data.durationMinutes !== existing.durationMinutesSnapshot;
      throw new DomainError(
        "CONFLICT",
        isResizeOnly
          ? `Não foi possível estender para ${targetDurationMinutes} min (${formatMinutesToHHMM(startMinute)}–${formatMinutesToHHMM(endMinute)}): há outro atendimento, pausa ou fim do expediente nesse intervalo.`
          : `O novo horário (${formatMinutesToHHMM(startMinute)}–${formatMinutesToHHMM(endMinute)}) está indisponível. Escolha um horário livre ou marque como Encaixe.`,
        409,
        { suggestedStartMinutes: suggestions },
      );
    }

    const newStartsAtUtc = zonedDateMinuteToUtc(
      data.date,
      startMinute,
      scope.locationTimezone,
    );
    const newEndsAtUtc = new Date(
      newStartsAtUtc.getTime() + targetDurationMinutes * 60 * 1000,
    );

    const [updated] = await tx
      .update(appointments)
      .set({
        professionalProfileId: data.professionalProfileId,
        startsAt: newStartsAtUtc,
        endsAt: newEndsAtUtc,
        durationMinutesSnapshot: targetDurationMinutes,
        isSqueezeIn: targetIsSqueezeIn,
        timezone: scope.locationTimezone,
        notes: legacyOpenApproval ? existing.notes : data.notes,
        updatedByUserId: params.actor.userId,
        updatedAt: new Date(),
        version: sql`${appointments.version} + 1`,
      })
      .where(
        and(
          eq(appointments.organizationId, scope.organizationId),
          eq(appointments.locationId, scope.locationId),
          eq(appointments.id, existing.id),
          eq(appointments.version, data.expectedVersion),
        ),
      )
      .returning({ id: appointments.id, version: appointments.version });

    if (!updated) {
      throw new DomainError(
        "CONFLICT",
        "Este agendamento foi alterado por outra pessoa. Recarregue a agenda antes de remarcar.",
      );
    }

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "appointment.rescheduled",
        targetType: "appointment",
        targetId: existing.id,
        outcome: "succeeded",
        metadata: {
          newVersion: updated.version,
          dateIso: data.date,
          startMinute,
          durationMinutes: targetDurationMinutes,
          isSqueezeIn: targetIsSqueezeIn,
          changedDuration:
            targetDurationMinutes !== existing.durationMinutesSnapshot,
          changedProfessional:
            existing.professionalProfileId !== data.professionalProfileId,
          ...(legacyOpenApproval ? {legacyOpenReschedule:true,
            sourceStatus:"open",snapshotSha256:legacyOpenApproval.snapshotSha256,
            legacyAppointmentId:existing.legacyAppointmentId,legacyCommandCode:existing.legacyCommandCode,
            legacyCommandItemId:existing.legacyCommandItemId,priceCentsSnapshot:existing.priceCentsSnapshot,
            previousStartsAt:existing.startsAt.toISOString(),previousEndsAt:existing.endsAt.toISOString(),
            previousProfessionalId:existing.professionalProfileId,previousDurationMinutes:existing.durationMinutesSnapshot,
            newStartsAt:newStartsAtUtc.toISOString(),newEndsAt:newEndsAtUtc.toISOString(),
            newProfessionalId:data.professionalProfileId,
          } : {}),
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    const dto = await loadAppointmentDtoById(
      tx,
      scope.organizationId,
      existing.id,
      true,
    );
    if (!dto) {
      throw new DomainError("NOT_FOUND", "Agendamento não encontrado.");
    }
    return legacyOpenApproval ? {...dto,legacyOpenRescheduleAllowed:true,
      legacyCutoverAppointmentIds:legacyOpenApproval.appointmentIds,
      legacyCutoverSourceStatus:"open" as const} : dto;
  });
}

export async function transitionAppointmentStatus(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  appointmentId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<AppointmentDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "schedule:manage",
  });

  const validId = appointmentIdParamSchema.safeParse(params.appointmentId);
  if (!validId.success) {
    throw new DomainError("NOT_FOUND", "Agendamento não encontrado.");
  }

  const parsed = transitionAppointmentStatusSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Transição de status inválida.",
    );
  }

  const { status: nextStatus, expectedVersion, cancellationReason } =
    parsed.data;
  const db = getDb();

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(appointments)
      .where(
        and(
          eq(appointments.organizationId, scope.organizationId),
          eq(appointments.locationId, scope.locationId),
          eq(appointments.id, validId.data),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        "Agendamento não encontrado nesta unidade.",
      );
    }

    if (
      existing.status !== nextStatus &&
      !ALLOWED_STATUS_TRANSITIONS[existing.status].includes(nextStatus)
    ) {
      throw new DomainError(
        "CONFLICT",
        "Esta transição de status não é permitida para o estado atual do agendamento.",
      );
    }

    const now = new Date();
    const isCancelling = nextStatus === "cancelled";

    const [updated] = await tx
      .update(appointments)
      .set({
        status: nextStatus,
        cancellationReason: isCancelling
          ? cancellationReason
          : existing.cancellationReason,
        cancelledAt: isCancelling ? now : existing.cancelledAt,
        cancelledByUserId: isCancelling
          ? params.actor.userId
          : existing.cancelledByUserId,
        updatedByUserId: params.actor.userId,
        updatedAt: now,
        version: sql`${appointments.version} + 1`,
      })
      .where(
        and(
          eq(appointments.organizationId, scope.organizationId),
          eq(appointments.locationId, scope.locationId),
          eq(appointments.id, existing.id),
          eq(appointments.version, expectedVersion),
        ),
      )
      .returning({ id: appointments.id, version: appointments.version });

    if (!updated) {
      throw new DomainError(
        "CONFLICT",
        "Este agendamento foi atualizado por outra pessoa. Recarregue antes de alterar o status.",
      );
    }

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: isCancelling
          ? "appointment.cancelled"
          : "appointment.status_changed",
        targetType: "appointment",
        targetId: existing.id,
        outcome: "succeeded",
        metadata: {
          previousStatus: existing.status,
          newStatus: nextStatus,
          newVersion: updated.version,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    const dto = await loadAppointmentDtoById(
      tx,
      scope.organizationId,
      existing.id,
      true,
    );
    if (!dto) {
      throw new DomainError("NOT_FOUND", "Agendamento não encontrado.");
    }
    return dto;
  });
}

/**
 * Histórico real de atendimentos para a ficha do cliente (todas as unidades do mesmo salão).
 */
export async function listCustomerAppointments(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  customerProfileId: string;
}): Promise<CustomerAppointmentHistoryItemDTO[]> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "clients:view",
  });

  const validCustomerId = appointmentIdParamSchema.safeParse(
    params.customerProfileId,
  );
  if (!validCustomerId.success) return [];

  const rows = await getDb()
    .select({
      id: appointments.id,
      locationName: locations.name,
      professionalDisplayName: professionalProfiles.displayName,
      serviceNameSnapshot: appointments.serviceNameSnapshot,
      durationMinutesSnapshot: appointments.durationMinutesSnapshot,
      priceCentsSnapshot: appointments.priceCentsSnapshot,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      timezone: appointments.timezone,
      status: appointments.status,
      bookingSource: appointments.bookingSource,
      isSqueezeIn: appointments.isSqueezeIn,
      isLegacyImport: appointments.isLegacyImport,
      legacyAppointmentId: appointments.legacyAppointmentId,
      legacyCommandCode: appointments.legacyCommandCode,
      legacyCommandItemId: appointments.legacyCommandItemId,
      legacyPackageRef: appointments.legacyPackageRef,
      legacyExceptionFlags: appointments.legacyExceptionFlags,
      notes: appointments.notes,
    })
    .from(appointments)
    .innerJoin(
      locations,
      and(
        eq(locations.id, appointments.locationId),
        eq(locations.organizationId, appointments.organizationId),
      ),
    )
    .innerJoin(
      professionalProfiles,
      and(
        eq(professionalProfiles.id, appointments.professionalProfileId),
        eq(professionalProfiles.organizationId, appointments.organizationId),
      ),
    )
    .where(
      and(
        eq(appointments.organizationId, scope.organizationId),
        eq(appointments.appointmentKind, "customer"),
        eq(appointments.customerProfileId, validCustomerId.data),
      ),
    )
    .orderBy(desc(appointments.startsAt))
    .limit(30);

  return rows.map((row) => {
    const localStart = utcToZonedDateMinute(row.startsAt, row.timezone);
    const localEnd = utcToZonedDateMinute(row.endsAt, row.timezone);
    return {
      id: row.id,
      locationName: row.locationName,
      professionalDisplayName: row.professionalDisplayName,
      serviceNameSnapshot: row.serviceNameSnapshot,
      durationMinutesSnapshot: row.durationMinutesSnapshot,
      priceCentsSnapshot: row.priceCentsSnapshot,
      dateIso: localStart.dateIso,
      startMinute: localStart.minuteOfDay,
      endMinute:
        localEnd.dateIso === localStart.dateIso
          ? localEnd.minuteOfDay
          : Math.min(1440, localStart.minuteOfDay + row.durationMinutesSnapshot),
      startsAtUtc: row.startsAt.toISOString(),
      status: row.status,
      bookingSource: row.bookingSource,
      isSqueezeIn: row.isSqueezeIn,
      notes: row.notes,
    };
  });
}

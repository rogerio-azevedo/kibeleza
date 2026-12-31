import "server-only";
import { and, asc, eq, gte, isNull, lte, ne, or } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import {
  locationOperatingHours,
  locations,
  professionalProfiles,
  professionalScheduleExceptions,
  professionalServices,
  professionalWeeklySchedules,
  services,
  staffLocationLinks,
  staffMembers,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import {
  computeCandidateStartMinutes,
  formatMinutesToHHMM,
  getWeekdayForIsoDate,
  intersectIntervals,
  subtractIntervals,
  unionIntervals,
  validateNonOverlappingIntervals,
  WEEKDAY_LABELS,
  type MinuteInterval,
} from "@/lib/time-slots";
import { recordAuditEvent } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { requireLocationAccess } from "@/modules/authorization/service";
import {
  createScheduleExceptionSchema,
  previewAvailabilityQuerySchema,
  replaceLocationOperatingHoursSchema,
  replaceProfessionalWeeklyScheduleSchema,
  type DayAvailabilityResultDTO,
  type ProfessionalScheduleOverviewDTO,
  type ScheduleExceptionDTO,
  type WeekdayIntervalDTO,
} from "./schemas";

type DbOrTx = Pick<Database, "select" | "insert" | "update" | "delete">;

function groupIntervalsByWeekday(
  intervals: WeekdayIntervalDTO[],
): Map<number, MinuteInterval[]> {
  const map = new Map<number, MinuteInterval[]>();
  for (const item of intervals) {
    const list = map.get(item.weekday) ?? [];
    list.push({ startMinute: item.startMinute, endMinute: item.endMinute });
    map.set(item.weekday, list);
  }
  return map;
}

/**
 * Núcleo de cálculo de disponibilidade de um profissional em uma unidade e data.
 * Reutilizado diretamente pela prévia do Plano 03 e pela validação transacional da Agenda (03B).
 */
export async function evaluateProfessionalDayAvailability(params: {
  db?: DbOrTx;
  organizationId: string;
  locationId: string;
  timeZone: string;
  professionalProfileId: string;
  dateIso: string;
  serviceId?: string | null;
  explicitDurationMinutes?: number;
  busyIntervalsLocal?: MinuteInterval[];
  stepMinutes?: number;
  /**
   * Somente para exibição read-only no quadro diário (ex.: homologação 05C):
   * calcula `workingIntervals` e `blockedIntervals` de profissional ativo com
   * `acceptsBookings = false`, mantendo sempre `available = false` e `freeIntervals = []`.
   */
  includeScheduleDisplayWhenNonBookable?: boolean;
}): Promise<DayAvailabilityResultDTO> {
  const db = params.db ?? getDb();
  const weekday = getWeekdayForIsoDate(params.dateIso);
  const stepMinutes = params.stepMinutes ?? 15;

  const emptyResult = (
    reason: string,
    duration: number = params.explicitDurationMinutes ?? 30,
    priceCents: number | null = null,
    serviceName: string | null = null,
    locationHours: MinuteInterval[] = [],
  ): DayAvailabilityResultDTO => ({
    dateIso: params.dateIso,
    weekday,
    timeZone: params.timeZone,
    professionalProfileId: params.professionalProfileId,
    serviceId: params.serviceId ?? null,
    serviceName,
    effectiveDurationMinutes: duration,
    effectivePriceCents: priceCents,
    available: false,
    unavailableReason: reason,
    locationHours,
    workingIntervals: [],
    blockedIntervals: [],
    freeIntervals: [],
    availableStartMinutes: [],
  });

  // 1) Profissional precisa estar ativo, aceitar agendamentos e estar vinculado à unidade
  const [profRow] = await db
    .select({
      id: professionalProfiles.id,
      status: professionalProfiles.status,
      acceptsBookings: professionalProfiles.acceptsBookings,
      staffStatus: staffMembers.status,
    })
    .from(professionalProfiles)
    .innerJoin(
      staffMembers,
      and(
        eq(staffMembers.id, professionalProfiles.staffMemberId),
        eq(staffMembers.organizationId, professionalProfiles.organizationId),
      ),
    )
    .innerJoin(
      staffLocationLinks,
      and(
        eq(staffLocationLinks.staffMemberId, staffMembers.id),
        eq(staffLocationLinks.organizationId, staffMembers.organizationId),
        eq(staffLocationLinks.locationId, params.locationId),
        eq(staffLocationLinks.status, "active"),
      ),
    )
    .where(
      and(
        eq(professionalProfiles.organizationId, params.organizationId),
        eq(professionalProfiles.id, params.professionalProfileId),
      ),
    )
    .limit(1);

  const isNonBookableDisplayOnly = Boolean(
    params.includeScheduleDisplayWhenNonBookable &&
      profRow &&
      profRow.status === "active" &&
      profRow.staffStatus === "active" &&
      !profRow.acceptsBookings,
  );

  if (
    !profRow ||
    profRow.status !== "active" ||
    profRow.staffStatus !== "active" ||
    (!profRow.acceptsBookings && !isNonBookableDisplayOnly)
  ) {
    return emptyResult(
      "Profissional inativo, indisponível para agendamentos ou não vinculado a esta unidade.",
    );
  }

  // 2) Se serviço informado, valida serviço ativo + habilitação do profissional nesta unidade
  let effectiveDurationMinutes = params.explicitDurationMinutes ?? 30;
  let effectivePriceCents: number | null = null;
  let serviceName: string | null = null;

  if (params.serviceId) {
    const [svcLink] = await db
      .select({
        serviceName: services.name,
        baseDuration: services.durationMinutes,
        basePrice: services.priceCents,
        serviceStatus: services.status,
        serviceBookable: services.bookable,
        customDuration: professionalServices.customDurationMinutes,
        customPrice: professionalServices.customPriceCents,
        linkStatus: professionalServices.status,
      })
      .from(professionalServices)
      .innerJoin(
        services,
        and(
          eq(services.id, professionalServices.serviceId),
          eq(services.organizationId, professionalServices.organizationId),
        ),
      )
      .where(
        and(
          eq(professionalServices.organizationId, params.organizationId),
          eq(professionalServices.locationId, params.locationId),
          eq(
            professionalServices.professionalProfileId,
            params.professionalProfileId,
          ),
          eq(professionalServices.serviceId, params.serviceId),
        ),
      )
      .limit(1);

    if (
      !svcLink ||
      svcLink.linkStatus !== "active" ||
      svcLink.serviceStatus !== "active" ||
      !svcLink.serviceBookable
    ) {
      return emptyResult(
        "Este serviço não está ativo ou habilitado para este profissional nesta unidade.",
      );
    }

    effectiveDurationMinutes =
      params.explicitDurationMinutes ??
      svcLink.customDuration ??
      svcLink.baseDuration;
    effectivePriceCents = svcLink.customPrice ?? svcLink.basePrice;
    serviceName = svcLink.serviceName;
  }

  // 3) Carrega horário comercial da unidade, jornada semanal do profissional e exceções da data
  const [unitHourRows, weeklyRows, exceptionRows] = await Promise.all([
    db
      .select({
        startMinute: locationOperatingHours.startMinute,
        endMinute: locationOperatingHours.endMinute,
      })
      .from(locationOperatingHours)
      .where(
        and(
          eq(locationOperatingHours.organizationId, params.organizationId),
          eq(locationOperatingHours.locationId, params.locationId),
          eq(locationOperatingHours.weekday, weekday),
        ),
      )
      .orderBy(asc(locationOperatingHours.startMinute)),
    db
      .select({
        locationId: professionalWeeklySchedules.locationId,
        startMinute: professionalWeeklySchedules.startMinute,
        endMinute: professionalWeeklySchedules.endMinute,
        effectiveFrom: professionalWeeklySchedules.effectiveFrom,
        effectiveUntil: professionalWeeklySchedules.effectiveUntil,
      })
      .from(professionalWeeklySchedules)
      .where(
        and(
          eq(professionalWeeklySchedules.organizationId, params.organizationId),
          eq(
            professionalWeeklySchedules.professionalProfileId,
            params.professionalProfileId,
          ),
          eq(professionalWeeklySchedules.weekday, weekday),
          or(
            isNull(professionalWeeklySchedules.effectiveFrom),
            lte(professionalWeeklySchedules.effectiveFrom, params.dateIso),
          ),
          or(
            isNull(professionalWeeklySchedules.effectiveUntil),
            gte(professionalWeeklySchedules.effectiveUntil, params.dateIso),
          ),
        ),
      )
      .orderBy(asc(professionalWeeklySchedules.startMinute)),
    db
      .select()
      .from(professionalScheduleExceptions)
      .where(
        and(
          eq(
            professionalScheduleExceptions.organizationId,
            params.organizationId,
          ),
          eq(
            professionalScheduleExceptions.professionalProfileId,
            params.professionalProfileId,
          ),
          eq(professionalScheduleExceptions.exceptionDate, params.dateIso),
          or(
            isNull(professionalScheduleExceptions.locationId),
            eq(professionalScheduleExceptions.locationId, params.locationId),
          ),
        ),
      ),
  ]);

  const unitIntervals = unionIntervals(unitHourRows);
  const currentUnitWeekly = weeklyRows
    .filter((r) => r.locationId === params.locationId)
    .map((r) => ({ startMinute: r.startMinute, endMinute: r.endMinute }));
  const otherUnitsWeekly = weeklyRows
    .filter((r) => r.locationId !== params.locationId)
    .map((r) => ({ startMinute: r.startMinute, endMinute: r.endMinute }));

  // Folga inteira prevalece sobre recorrência e plantões
  const dayOff = exceptionRows.find((e) => e.kind === "day_off");
  if (dayOff) {
    return emptyResult(
      dayOff.reason
        ? `Profissional indisponível nesta data: ${dayOff.reason}.`
        : "Profissional com folga ou ausência registrada nesta data.",
      effectiveDurationMinutes,
      effectivePriceCents,
      serviceName,
      unitIntervals,
    );
  }

  const extensions = exceptionRows
    .filter(
      (e) =>
        e.kind === "extension" &&
        e.locationId === params.locationId &&
        e.startMinute !== null &&
        e.endMinute !== null,
    )
    .map((e) => ({ startMinute: e.startMinute!, endMinute: e.endMinute! }));

  const blocks = exceptionRows
    .filter(
      (e) => e.kind === "block" && e.startMinute !== null && e.endMinute !== null,
    )
    .map((e) => ({
      startMinute: e.startMinute!,
      endMinute: e.endMinute!,
      reason: e.reason,
    }));

  // Base semanal intersectada com horário comercial da unidade + plantões explícitos da unidade
  const scheduledInUnit = intersectIntervals(unitIntervals, currentUnitWeekly);
  const workingIntervals = unionIntervals([...scheduledInUnit, ...extensions]);

  if (workingIntervals.length === 0) {
    const reason = isNonBookableDisplayOnly
      ? "Profissional com agenda ainda inativa (somente visualização)."
      : unitIntervals.length === 0
        ? "A unidade não possui expediente configurado neste dia da semana."
        : "O profissional não possui expediente configurado nesta unidade para este dia.";
    return {
      ...emptyResult(
        reason,
        effectiveDurationMinutes,
        effectivePriceCents,
        serviceName,
        unitIntervals,
      ),
      blockedIntervals: blocks,
    };
  }

  if (isNonBookableDisplayOnly) {
    return {
      dateIso: params.dateIso,
      weekday,
      timeZone: params.timeZone,
      professionalProfileId: params.professionalProfileId,
      serviceId: params.serviceId ?? null,
      serviceName,
      effectiveDurationMinutes,
      effectivePriceCents,
      available: false,
      unavailableReason:
        "Profissional com agenda ainda inativa (somente visualização).",
      locationHours: unitIntervals,
      workingIntervals,
      blockedIntervals: blocks,
      freeIntervals: [],
      availableStartMinutes: [],
    };
  }

  const allExclusions: MinuteInterval[] = [
    ...blocks.map((b) => ({
      startMinute: b.startMinute,
      endMinute: b.endMinute,
    })),
    ...otherUnitsWeekly,
    ...(params.busyIntervalsLocal ?? []),
  ];

  const freeIntervals = subtractIntervals(workingIntervals, allExclusions);
  const availableStartMinutes = computeCandidateStartMinutes(
    freeIntervals,
    effectiveDurationMinutes,
    stepMinutes,
  );

  return {
    dateIso: params.dateIso,
    weekday,
    timeZone: params.timeZone,
    professionalProfileId: params.professionalProfileId,
    serviceId: params.serviceId ?? null,
    serviceName,
    effectiveDurationMinutes,
    effectivePriceCents,
    available: availableStartMinutes.length > 0,
    unavailableReason:
      availableStartMinutes.length > 0
        ? null
        : "Não há intervalo contínuo livre suficiente para a duração deste serviço nesta data.",
    locationHours: unitIntervals,
    workingIntervals,
    blockedIntervals: blocks,
    freeIntervals,
    availableStartMinutes,
  };
}

export async function getLocationOperatingHours(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
}): Promise<{ timeZone: string; intervals: WeekdayIntervalDTO[] }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "services:view",
  });

  const rows = await getDb()
    .select({
      weekday: locationOperatingHours.weekday,
      startMinute: locationOperatingHours.startMinute,
      endMinute: locationOperatingHours.endMinute,
    })
    .from(locationOperatingHours)
    .where(
      and(
        eq(locationOperatingHours.organizationId, scope.organizationId),
        eq(locationOperatingHours.locationId, scope.locationId),
      ),
    )
    .orderBy(
      asc(locationOperatingHours.weekday),
      asc(locationOperatingHours.startMinute),
    );

  return { timeZone: scope.locationTimezone, intervals: rows };
}

export async function replaceLocationOperatingHours(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ intervals: WeekdayIntervalDTO[] }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "services:manage",
  });

  const parsed = replaceLocationOperatingHoursSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Horários da unidade inválidos.",
    );
  }

  const byDay = groupIntervalsByWeekday(parsed.data.intervals);
  const validatedAll: WeekdayIntervalDTO[] = [];
  for (const [weekday, dayIntervals] of byDay.entries()) {
    const check = validateNonOverlappingIntervals(dayIntervals);
    if (!check.ok) {
      throw new DomainError(
        "VALIDATION_ERROR",
        `${WEEKDAY_LABELS[weekday]}: ${check.error}`,
      );
    }
    for (const seg of check.sorted) {
      validatedAll.push({
        weekday,
        startMinute: seg.startMinute,
        endMinute: seg.endMinute,
      });
    }
  }

  const db = getDb();
  return db.transaction(async (tx) => {
    await tx
      .delete(locationOperatingHours)
      .where(
        and(
          eq(locationOperatingHours.organizationId, scope.organizationId),
          eq(locationOperatingHours.locationId, scope.locationId),
        ),
      );

    if (validatedAll.length > 0) {
      await tx.insert(locationOperatingHours).values(
        validatedAll.map((item) => ({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          weekday: item.weekday,
          startMinute: item.startMinute,
          endMinute: item.endMinute,
        })),
      );
    }

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "location_hours.updated",
        targetType: "location",
        targetId: scope.locationId,
        outcome: "succeeded",
        metadata: { intervalsCount: validatedAll.length },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    return { intervals: validatedAll };
  });
}

export async function getProfessionalScheduleOverview(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  professionalId: string;
}): Promise<ProfessionalScheduleOverviewDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "services:view",
  });

  const db = getDb();
  const [prof] = await db
    .select({
      id: professionalProfiles.id,
      displayName: professionalProfiles.displayName,
    })
    .from(professionalProfiles)
    .where(
      and(
        eq(professionalProfiles.organizationId, scope.organizationId),
        eq(professionalProfiles.id, params.professionalId),
      ),
    )
    .limit(1);

  if (!prof) {
    throw new DomainError(
      "NOT_FOUND",
      "Profissional não encontrado neste salão.",
    );
  }

  const [unitHours, weekly, exceptions] = await Promise.all([
    db
      .select({
        weekday: locationOperatingHours.weekday,
        startMinute: locationOperatingHours.startMinute,
        endMinute: locationOperatingHours.endMinute,
      })
      .from(locationOperatingHours)
      .where(
        and(
          eq(locationOperatingHours.organizationId, scope.organizationId),
          eq(locationOperatingHours.locationId, scope.locationId),
        ),
      )
      .orderBy(
        asc(locationOperatingHours.weekday),
        asc(locationOperatingHours.startMinute),
      ),
    db
      .select({
        weekday: professionalWeeklySchedules.weekday,
        startMinute: professionalWeeklySchedules.startMinute,
        endMinute: professionalWeeklySchedules.endMinute,
      })
      .from(professionalWeeklySchedules)
      .where(
        and(
          eq(professionalWeeklySchedules.organizationId, scope.organizationId),
          eq(professionalWeeklySchedules.locationId, scope.locationId),
          eq(
            professionalWeeklySchedules.professionalProfileId,
            prof.id,
          ),
        ),
      )
      .orderBy(
        asc(professionalWeeklySchedules.weekday),
        asc(professionalWeeklySchedules.startMinute),
      ),
    db
      .select()
      .from(professionalScheduleExceptions)
      .where(
        and(
          eq(
            professionalScheduleExceptions.organizationId,
            scope.organizationId,
          ),
          eq(
            professionalScheduleExceptions.professionalProfileId,
            prof.id,
          ),
          or(
            isNull(professionalScheduleExceptions.locationId),
            eq(professionalScheduleExceptions.locationId, scope.locationId),
          ),
        ),
      )
      .orderBy(
        asc(professionalScheduleExceptions.exceptionDate),
        asc(professionalScheduleExceptions.startMinute),
      )
      .limit(100),
  ]);

  return {
    professionalProfileId: prof.id,
    displayName: prof.displayName,
    locationTimezone: scope.locationTimezone,
    locationOperatingHours: unitHours,
    weeklySchedule: weekly,
    exceptions: exceptions.map((e) => ({
      id: e.id,
      locationId: e.locationId,
      exceptionDate: e.exceptionDate,
      kind: e.kind,
      startMinute: e.startMinute,
      endMinute: e.endMinute,
      reason: e.reason,
    })),
  };
}

export async function replaceProfessionalWeeklySchedule(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  professionalId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ weeklySchedule: WeekdayIntervalDTO[] }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "services:manage",
  });

  const parsed = replaceProfessionalWeeklyScheduleSchema.safeParse(
    params.input,
  );
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Jornada semanal inválida.",
    );
  }

  const byDay = groupIntervalsByWeekday(parsed.data.intervals);
  const validatedAll: WeekdayIntervalDTO[] = [];
  for (const [weekday, dayIntervals] of byDay.entries()) {
    const check = validateNonOverlappingIntervals(dayIntervals);
    if (!check.ok) {
      throw new DomainError(
        "VALIDATION_ERROR",
        `${WEEKDAY_LABELS[weekday]}: ${check.error}`,
      );
    }
    for (const seg of check.sorted) {
      validatedAll.push({
        weekday,
        startMinute: seg.startMinute,
        endMinute: seg.endMinute,
      });
    }
  }

  const db = getDb();
  return db.transaction(async (tx) => {
    const [prof] = await tx
      .select({ id: professionalProfiles.id })
      .from(professionalProfiles)
      .where(
        and(
          eq(professionalProfiles.organizationId, scope.organizationId),
          eq(professionalProfiles.id, params.professionalId),
        ),
      )
      .limit(1);

    if (!prof) {
      throw new DomainError(
        "NOT_FOUND",
        "Profissional não encontrado neste salão.",
      );
    }

    // Impede dupla alocação recorrente em outra unidade no mesmo dia/horário!
    const otherUnitRows = await tx
      .select({
        weekday: professionalWeeklySchedules.weekday,
        startMinute: professionalWeeklySchedules.startMinute,
        endMinute: professionalWeeklySchedules.endMinute,
        locationName: locations.name,
      })
      .from(professionalWeeklySchedules)
      .innerJoin(
        locations,
        and(
          eq(locations.id, professionalWeeklySchedules.locationId),
          eq(
            locations.organizationId,
            professionalWeeklySchedules.organizationId,
          ),
        ),
      )
      .where(
        and(
          eq(professionalWeeklySchedules.organizationId, scope.organizationId),
          eq(professionalWeeklySchedules.professionalProfileId, prof.id),
          ne(professionalWeeklySchedules.locationId, scope.locationId),
        ),
      );

    for (const incoming of validatedAll) {
      const clash = otherUnitRows.find(
        (other) =>
          other.weekday === incoming.weekday &&
          incoming.startMinute < other.endMinute &&
          incoming.endMinute > other.startMinute,
      );
      if (clash) {
        throw new DomainError(
          "CONFLICT",
          `Conflito entre unidades em ${WEEKDAY_LABELS[incoming.weekday]}: este profissional já tem expediente em ${clash.locationName} das ${formatMinutesToHHMM(clash.startMinute)} às ${formatMinutesToHHMM(clash.endMinute)}.`,
        );
      }
    }

    await tx
      .delete(professionalWeeklySchedules)
      .where(
        and(
          eq(professionalWeeklySchedules.organizationId, scope.organizationId),
          eq(professionalWeeklySchedules.locationId, scope.locationId),
          eq(professionalWeeklySchedules.professionalProfileId, prof.id),
        ),
      );

    if (validatedAll.length > 0) {
      await tx.insert(professionalWeeklySchedules).values(
        validatedAll.map((item) => ({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          professionalProfileId: prof.id,
          weekday: item.weekday,
          startMinute: item.startMinute,
          endMinute: item.endMinute,
          effectiveFrom: parsed.data.effectiveFrom,
          effectiveUntil: parsed.data.effectiveUntil,
        })),
      );
    }

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "professional_schedule.updated",
        targetType: "professional_profile",
        targetId: prof.id,
        outcome: "succeeded",
        metadata: { intervalsCount: validatedAll.length },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    return { weeklySchedule: validatedAll };
  });
}

export async function createScheduleException(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  professionalId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<ScheduleExceptionDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "services:manage",
  });

  const parsed = createScheduleExceptionSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Exceção de agenda inválida.",
    );
  }

  const data = parsed.data;
  const db = getDb();

  return db.transaction(async (tx) => {
    const [prof] = await tx
      .select({ id: professionalProfiles.id })
      .from(professionalProfiles)
      .where(
        and(
          eq(professionalProfiles.organizationId, scope.organizationId),
          eq(professionalProfiles.id, params.professionalId),
        ),
      )
      .limit(1);

    if (!prof) {
      throw new DomainError(
        "NOT_FOUND",
        "Profissional não encontrado neste salão.",
      );
    }

    const [created] = await tx
      .insert(professionalScheduleExceptions)
      .values({
        organizationId: scope.organizationId,
        locationId: data.allLocations ? null : scope.locationId,
        professionalProfileId: prof.id,
        exceptionDate: data.exceptionDate,
        kind: data.kind,
        startMinute: data.startMinute,
        endMinute: data.endMinute,
        reason: data.reason,
        createdByUserId: params.actor.userId,
      })
      .returning();

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "professional_exception.created",
        targetType: "professional_profile",
        targetId: prof.id,
        outcome: "succeeded",
        metadata: {
          exceptionDate: created!.exceptionDate,
          kind: created!.kind,
          allLocations: created!.locationId === null,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    return {
      id: created!.id,
      locationId: created!.locationId,
      exceptionDate: created!.exceptionDate,
      kind: created!.kind,
      startMinute: created!.startMinute,
      endMinute: created!.endMinute,
      reason: created!.reason,
    };
  });
}

export async function deleteScheduleException(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  professionalId: string;
  exceptionId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ deleted: true }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "services:manage",
  });

  const db = getDb();
  return db.transaction(async (tx) => {
    const deleted = await tx
      .delete(professionalScheduleExceptions)
      .where(
        and(
          eq(
            professionalScheduleExceptions.organizationId,
            scope.organizationId,
          ),
          eq(
            professionalScheduleExceptions.professionalProfileId,
            params.professionalId,
          ),
          eq(professionalScheduleExceptions.id, params.exceptionId),
        ),
      )
      .returning({ id: professionalScheduleExceptions.id });

    if (deleted.length === 0) {
      throw new DomainError(
        "NOT_FOUND",
        "Exceção de agenda não encontrada para este profissional.",
      );
    }

    await recordAuditEvent(
      {
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "professional_exception.deleted",
        targetType: "professional_profile",
        targetId: params.professionalId,
        outcome: "succeeded",
        metadata: { exceptionId: params.exceptionId },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      tx,
    );

    return { deleted: true };
  });
}

export async function previewAvailability(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  query: unknown;
}): Promise<DayAvailabilityResultDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "services:view",
  });

  const parsed = previewAvailabilityQuerySchema.safeParse(params.query);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Parâmetros de prévia inválidos.",
    );
  }

  return evaluateProfessionalDayAvailability({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    timeZone: scope.locationTimezone,
    professionalProfileId: parsed.data.professionalId,
    dateIso: parsed.data.date,
    serviceId: parsed.data.serviceId,
    explicitDurationMinutes: parsed.data.durationMinutes,
    stepMinutes: parsed.data.stepMinutes,
  });
}

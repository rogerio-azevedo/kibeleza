import "server-only";
import { and, asc, eq, gt, lt } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb, type Database } from "@/db";
import { appointments, customerProfiles, persons, professionalProfiles, staffLocationLinks, staffMembers } from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { addDaysToIsoDate, getTodayIsoInTimeZone, isValidIsoDateString, zonedDateMinuteToUtc } from "@/lib/time-slots";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { requireLocationAccess } from "@/modules/authorization/service";

/** A conta precisa representar a mesma pessoa, um profissional ativo e seu vínculo ativo nesta unidade. */
export async function resolveActiveOwnProfessional(params: {
  organizationId: string;
  locationId: string;
  userId: string;
  db?: Pick<Database, "select">;
}) {
  const db = params.db ?? getDb();
  const [profile] = await db.select({
    id: professionalProfiles.id,
    displayName: professionalProfiles.displayName,
  }).from(professionalProfiles)
    .innerJoin(persons, and(
      eq(persons.id, professionalProfiles.personId),
      eq(persons.organizationId, professionalProfiles.organizationId),
      eq(persons.status, "active"),
      eq(persons.userId, params.userId),
    ))
    .innerJoin(staffMembers, and(
      eq(staffMembers.id, professionalProfiles.staffMemberId),
      eq(staffMembers.organizationId, professionalProfiles.organizationId),
      eq(staffMembers.personId, persons.id),
      eq(staffMembers.status, "active"),
    ))
    .innerJoin(staffLocationLinks, and(
      eq(staffLocationLinks.staffMemberId, staffMembers.id),
      eq(staffLocationLinks.organizationId, staffMembers.organizationId),
      eq(staffLocationLinks.locationId, params.locationId),
      eq(staffLocationLinks.status, "active"),
    ))
    .where(and(
      eq(professionalProfiles.organizationId, params.organizationId),
      eq(professionalProfiles.status, "active"),
    )).limit(1);
  return profile ?? null;
}

export async function getOwnAgenda(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  date?: string | null;
}) {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "operations:view",
  });
  if (!scope.permissions.includes("schedule:view_own")) {
    throw new DomainError("FORBIDDEN", "Sua conta não possui acesso à agenda própria.");
  }
  const timeZone = scope.locationTimezone;
  const todayIso = getTodayIsoInTimeZone(timeZone);
  const dateIso = params.date && isValidIsoDateString(params.date) ? params.date : todayIso;
  const own = await resolveActiveOwnProfessional({organizationId: scope.organizationId, locationId: scope.locationId, userId: params.actor.userId});
  const context = { dateIso, todayIso, organizationName: scope.organizationName, locationName: scope.locationName, professionalName: own?.displayName ?? null };
  if (!own) return { ...context, appointments: [] };
  const start = zonedDateMinuteToUtc(dateIso, 0, timeZone);
  const end = zonedDateMinuteToUtc(addDaysToIsoDate(dateIso, 1), 0, timeZone);
  const consumerProf = alias(professionalProfiles, "consumer_prof");
  const rows = await getDb().select({
    appointmentKind: appointments.appointmentKind,
    customerName: persons.fullName,
    consumerProfName: consumerProf.displayName,
    serviceName: appointments.serviceNameSnapshot,
    startsAt: appointments.startsAt,
    endsAt: appointments.endsAt,
    status: appointments.status,
  }).from(appointments)
    .leftJoin(customerProfiles, and(eq(customerProfiles.id, appointments.customerProfileId), eq(customerProfiles.organizationId, appointments.organizationId)))
    .leftJoin(persons, and(eq(persons.id, customerProfiles.personId), eq(persons.organizationId, customerProfiles.organizationId)))
    .leftJoin(consumerProf, and(eq(consumerProf.id, appointments.consumerProfessionalProfileId), eq(consumerProf.organizationId, appointments.organizationId)))
    .where(and(eq(appointments.organizationId, scope.organizationId), eq(appointments.locationId, scope.locationId),
      eq(appointments.professionalProfileId, own.id), lt(appointments.startsAt, end), gt(appointments.endsAt, start)))
    .orderBy(asc(appointments.startsAt), asc(appointments.id));
  const format = new Intl.DateTimeFormat("pt-BR", {timeZone, hour:"2-digit", minute:"2-digit", hourCycle:"h23"});
  return {...context, appointments: rows.map(row => ({
    customerName: row.appointmentKind === "professional_consumption"
      ? `${row.consumerProfName ?? "Profissional"} (Consumo interno)`
      : (row.customerName ?? "Cliente"),
    serviceName: row.serviceName, status: row.status,
    startTime: format.format(row.startsAt < start ? start : row.startsAt),
    endTime: row.endsAt >= end ? "24:00" : format.format(row.endsAt),
    upcoming: (row.status === "scheduled" || row.status === "confirmed") && row.endsAt.getTime() > Date.now(),
  }))};
}
export type OwnAgendaDTO = Awaited<ReturnType<typeof getOwnAgenda>>;

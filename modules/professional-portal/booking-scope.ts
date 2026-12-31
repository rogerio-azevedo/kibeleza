import "server-only";
import { and, asc, eq, exists, like, or, sql } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import { appointments, customerProfiles, persons, professionalProfiles, professionalServices, services } from "@/db/schema";
import { normalizeSearchText, normalizePhoneNumber } from "@/lib/br-format";
import { DomainError } from "@/lib/errors";
import { requireLocationAccess } from "@/modules/authorization/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { consumeRateLimit } from "@/modules/auth/rate-limit";
import { resolveActiveOwnProfessional } from "./service";

export type BookingContext = {actor:AuthenticatedActor;organizationSlug:string;locationSlug:string};
export async function requireOwnBookingContext(params:BookingContext) {
  const scope=await requireLocationAccess({userId:params.actor.userId,organizationSlug:params.organizationSlug,locationSlug:params.locationSlug,requiredPermission:"schedule:book_own"});
  if(!scope.permissions.includes("schedule:view_own")||!scope.permissions.includes("operations:view")) throw new DomainError("FORBIDDEN","Sua conta não pode agendar.");
  const own=await resolveActiveOwnProfessional({organizationId:scope.organizationId,locationId:scope.locationId,userId:params.actor.userId});
  if(!own) throw new DomainError("FORBIDDEN","Cadastro profissional não vinculado nesta unidade.");
  return {scope,own};
}

/** Existing clients from this unit only. Never list the entire database or expose contact details. */
export function ownBookingCustomerConditions(db:Pick<Database,"select">,organizationId:string,locationId:string) {
  return and(eq(customerProfiles.organizationId,organizationId),eq(customerProfiles.status,"active"),eq(persons.status,"active"),
    or(eq(customerProfiles.originLocationId,locationId),
      exists(db.select({id:appointments.id}).from(appointments).where(and(
        eq(appointments.organizationId,organizationId),eq(appointments.locationId,locationId),eq(appointments.customerProfileId,customerProfiles.id)
      )))));
}
export async function searchOwnBookingCustomers(params:BookingContext&{query:unknown}) {
  const {scope}=await requireOwnBookingContext(params);
  if(typeof params.query!=="string"||params.query.length>100) throw new DomainError("VALIDATION_ERROR","Informe nome ou telefone completo.");
  const q=normalizeSearchText(params.query);
  const phone=/^[+()\d .-]+$/.test(q)?normalizePhoneNumber(q):null;
  if(!phone && (q.length<4 || !/\p{L}/u.test(q))) throw new DomainError("VALIDATION_ERROR","Digite pelo menos quatro letras do nome ou telefone completo.");
  await consumeRateLimit("professional-booking-search",params.actor.userId,{windowSeconds:60,max:15});
  const db=getDb();
  return db.select({id:customerProfiles.id,name:persons.fullName}).from(customerProfiles)
    .innerJoin(persons,and(eq(persons.organizationId,customerProfiles.organizationId),eq(persons.id,customerProfiles.personId)))
    .where(and(ownBookingCustomerConditions(db,scope.organizationId,scope.locationId),phone?eq(persons.phoneE164,phone.e164):like(persons.fullNameNormalized,q.replace(/[\\%_]/g,"\\$&")+"%")))
    .orderBy(asc(persons.fullNameNormalized),asc(customerProfiles.id)).limit(8);
}
export async function listOwnBookingServices(params:BookingContext) {
  const {scope,own}=await requireOwnBookingContext(params);
  const rows=await getDb().select({id:services.id,name:services.name,duration:sql<number>`coalesce(${professionalServices.customDurationMinutes},${services.durationMinutes})`})
    .from(professionalServices).innerJoin(services,and(eq(services.organizationId,professionalServices.organizationId),eq(services.id,professionalServices.serviceId),eq(services.status,"active"),eq(services.bookable,true)))
    .innerJoin(professionalProfiles,and(eq(professionalProfiles.organizationId,professionalServices.organizationId),eq(professionalProfiles.id,professionalServices.professionalProfileId),eq(professionalProfiles.acceptsBookings,true)))
    .where(and(eq(professionalServices.organizationId,scope.organizationId),eq(professionalServices.locationId,scope.locationId),eq(professionalServices.professionalProfileId,own.id),eq(professionalServices.status,"active")))
    .orderBy(asc(services.nameNormalized));
  return rows;
}

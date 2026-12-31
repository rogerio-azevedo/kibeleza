import "server-only";
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { appointments, customerProfiles, persons, legacyPackageBalances, legacyPackageCatalog } from "@/db/schema";
import { getTodayIsoInTimeZone, utcToZonedDateMinute } from "@/lib/time-slots";
import { getPackageBalanceStatus, type AppointmentPackagePreview } from "./consultation-contract";
import { requireLocationAccess } from "@/modules/authorization/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { DomainError } from "@/lib/errors";
import { z } from "zod";

type Context={actor:AuthenticatedActor;organizationSlug:string;locationSlug:string};
// Historical opening position remains untouched. Operational movement is count only.
const contractTotal=sql<number>`coalesce((select a.total_sessions from package_paid_allocations a join package_contract_openings o on o.allocation_id=a.id and o.organization_id=a.organization_id and o.location_id=a.location_id where a.organization_id="legacy_package_balances"."organization_id" and a.location_id="legacy_package_balances"."location_id" and a.balance_id="legacy_package_balances"."id" order by a.version desc limit 1),"legacy_package_balances"."total_sessions")`.mapWith(Number);
const contractRemaining=sql<number>`coalesce((select a.total_sessions-a.historical_used_sessions from package_paid_allocations a join package_contract_openings o on o.allocation_id=a.id and o.organization_id=a.organization_id and o.location_id=a.location_id where a.organization_id="legacy_package_balances"."organization_id" and a.location_id="legacy_package_balances"."location_id" and a.balance_id="legacy_package_balances"."id" order by a.version desc limit 1),"legacy_package_balances"."remaining_sessions")`.mapWith(Number);
const operationalRemaining=sql<number>`${contractRemaining} - coalesce((select sum(case when r.event_type='redeem' then r.sessions else -r.sessions end) from package_session_ledger r where r.organization_id="legacy_package_balances"."organization_id" and r.location_id="legacy_package_balances"."location_id" and r.balance_id="legacy_package_balances"."id"),0)::int`.mapWith(Number);
const operationalUsed=sql<number>`${contractTotal}-(${operationalRemaining})`.mapWith(Number);
export async function listCustomerPackageBalances(params:Context & {customerProfileId:string}){
  const scope=await requireLocationAccess({userId:params.actor.userId,organizationSlug:params.organizationSlug,locationSlug:params.locationSlug,requiredPermission:"clients:view"});
  const id=z.uuid().safeParse(params.customerProfileId);
  if(!id.success) throw new DomainError("NOT_FOUND","Cliente não encontrado neste salão.");
  const db=getDb();
  const [customer]=await db.select({id:customerProfiles.id}).from(customerProfiles).where(and(eq(customerProfiles.organizationId,scope.organizationId),eq(customerProfiles.id,id.data)));
  if(!customer) throw new DomainError("NOT_FOUND","Cliente não encontrado neste salão.");
  return db.select({id:legacyPackageBalances.id,description:legacyPackageBalances.description,totalSessions:contractTotal,usedSessions:operationalUsed,remainingSessions:operationalRemaining,originRemainingSessions:legacyPackageBalances.remainingSessions,creditCents:legacyPackageBalances.creditCents,expiryDate:legacyPackageBalances.expiryDate,expiryStatus:legacyPackageBalances.expiryStatus}).from(legacyPackageBalances).where(and(eq(legacyPackageBalances.organizationId,scope.organizationId),eq(legacyPackageBalances.locationId,scope.locationId),eq(legacyPackageBalances.customerProfileId,customer.id))).orderBy(asc(legacyPackageBalances.description),asc(legacyPackageBalances.id));
}
export async function listLegacyPackageCatalog(params:Context){
  const scope=await requireLocationAccess({userId:params.actor.userId,organizationSlug:params.organizationSlug,locationSlug:params.locationSlug,requiredPermission:"services:view"});
  return getDb().select({id:legacyPackageCatalog.id,kind:legacyPackageCatalog.kind,description:legacyPackageCatalog.description,priceCents:legacyPackageCatalog.priceCents,totalPriceCents:legacyPackageCatalog.totalPriceCents,durationMinutes:legacyPackageCatalog.durationMinutes}).from(legacyPackageCatalog).where(and(eq(legacyPackageCatalog.organizationId,scope.organizationId),eq(legacyPackageCatalog.locationId,scope.locationId))).orderBy(asc(legacyPackageCatalog.kind),asc(legacyPackageCatalog.description));
}

/** Only a presence hint: never associates a balance with a service, appointment or checkout. */
export async function listScopedPositivePackageCustomerIds(params:{db:Pick<ReturnType<typeof getDb>,"selectDistinct">;organizationId:string;locationId:string;customerIds:string[]}) {
  const {db,organizationId,locationId,customerIds}=params;
  if (!customerIds.length) return new Set<string>();
  const rows=await db.selectDistinct({id:legacyPackageBalances.customerProfileId}).from(legacyPackageBalances).where(and(
    eq(legacyPackageBalances.organizationId, organizationId),eq(legacyPackageBalances.locationId, locationId),
    inArray(legacyPackageBalances.customerProfileId,[...new Set(customerIds)]),sql`${operationalRemaining}>0`,
  ));
  return new Set(rows.map(r=>r.id));
}

export async function getAppointmentPackagePreview(params:Context & {appointmentId:string}):Promise<AppointmentPackagePreview>{
  const scope=await requireLocationAccess({userId:params.actor.userId,organizationSlug:params.organizationSlug,locationSlug:params.locationSlug,requiredPermission:"schedule:view"});
  if (!scope.permissions.includes("clients:view") || !scope.permissions.includes("operations:view"))
    throw new DomainError("FORBIDDEN","Seu perfil não pode consultar os saldos de pacote nesta unidade.");
  const id=z.uuid().safeParse(params.appointmentId);
  if(!id.success) throw new DomainError("NOT_FOUND","Agendamento não encontrado nesta unidade.");
  const db=getDb();
  const [appt]=await db.select({
    id:appointments.id,customerId:appointments.customerProfileId,serviceName:appointments.serviceNameSnapshot,
    hasLegacyReference:appointments.legacyPackageRef,startsAt:appointments.startsAt,
  }).from(appointments).where(and(eq(appointments.organizationId,scope.organizationId),eq(appointments.locationId,scope.locationId),eq(appointments.id,id.data))).limit(1);
  if(!appt) throw new DomainError("NOT_FOUND","Agendamento não encontrado nesta unidade.");
  const today=getTodayIsoInTimeZone(scope.locationTimezone);
  const apptDate=utcToZonedDateMinute(appt.startsAt,scope.locationTimezone).dateIso;
  const consideredDate=today>apptDate?today:apptDate;
  // Snapshot consultive scoped only; do not expose imported source payload, sale/payment IDs or credits.
  const {rows,total}=await db.transaction(async tx=>{
    const where=and(eq(legacyPackageBalances.organizationId,scope.organizationId),eq(legacyPackageBalances.locationId,scope.locationId),eq(legacyPackageBalances.customerProfileId,appt.customerId));
    const [count]=await tx.select({n:sql<number>`count(*)`.mapWith(Number)}).from(legacyPackageBalances).where(where);
    const rows=await tx.select(packageBalanceColumns).from(legacyPackageBalances).where(where)
      .orderBy(desc(operationalRemaining),asc(legacyPackageBalances.description),asc(legacyPackageBalances.id)).limit(100);
    return {rows,total:count?.n??0};
  },{isolationLevel:"repeatable read",accessMode:"read only"});
  return {appointmentId:appt.id,serviceName:appt.serviceName,hasLegacyReference:Boolean(appt.hasLegacyReference),
    status:"consultation_only",consideredDate,totalBalances:total,truncated:total>rows.length,
    balances:rows.map(row=>({...row,balanceStatus:getPackageBalanceStatus(row,consideredDate)}))};
}

const packageBalanceColumns={
  id:legacyPackageBalances.id,description:legacyPackageBalances.description,
  totalSessions:contractTotal,usedSessions:operationalUsed,
  remainingSessions:operationalRemaining,originRemainingSessions:legacyPackageBalances.remainingSessions,expiryDate:legacyPackageBalances.expiryDate,expiryStatus:legacyPackageBalances.expiryStatus,
};

export async function listUnitCustomerPackageBalances(params:Context & {search?:string;remainingOnly?:boolean;page?:number}){
  const scope=await requireLocationAccess({userId:params.actor.userId,organizationSlug:params.organizationSlug,locationSlug:params.locationSlug,requiredPermission:"clients:view"});
  if(!scope.permissions.includes("services:view")||!scope.permissions.includes("operations:view"))
    throw new DomainError("FORBIDDEN","Seu perfil não pode consultar os pacotes dos clientes nesta unidade.");
  const db=getDb();
  const search=(params.search??"").trim().slice(0,100);
  const term="%"+search.replace(/[\\%_]/g,v=>"\\"+v)+"%";
  const conditions=and(eq(legacyPackageBalances.organizationId,scope.organizationId),eq(legacyPackageBalances.locationId,scope.locationId),
    params.remainingOnly!==false?sql`${operationalRemaining}>0`:undefined,
    search?or(ilike(persons.fullName,term),ilike(legacyPackageBalances.description,term)):undefined);
  const today=getTodayIsoInTimeZone(scope.locationTimezone);
  return db.transaction(async tx=>{
    const [count]=await tx.select({n:sql<number>`count(*)`.mapWith(Number)}).from(legacyPackageBalances)
      .innerJoin(customerProfiles,and(eq(customerProfiles.organizationId,legacyPackageBalances.organizationId),eq(customerProfiles.id,legacyPackageBalances.customerProfileId)))
      .innerJoin(persons,and(eq(persons.organizationId,customerProfiles.organizationId),eq(persons.id,customerProfiles.personId))).where(conditions);
    const total=count?.n??0, pageSize=50, totalPages=Math.max(1,Math.ceil(total/pageSize));
    const page=Math.min(totalPages,Math.max(1,Number.isFinite(params.page)?Math.floor(params.page!):1));
    const rows=await tx.select({...packageBalanceColumns,customerId:customerProfiles.id,customerName:persons.fullName,legacySaleId:legacyPackageBalances.legacySaleId,soldAtRaw:legacyPackageBalances.soldAtRaw})
      .from(legacyPackageBalances)
      .innerJoin(customerProfiles,and(eq(customerProfiles.organizationId,legacyPackageBalances.organizationId),eq(customerProfiles.id,legacyPackageBalances.customerProfileId)))
      .innerJoin(persons,and(eq(persons.organizationId,customerProfiles.organizationId),eq(persons.id,customerProfiles.personId))).where(conditions)
      .orderBy(asc(persons.fullName),asc(legacyPackageBalances.description),asc(legacyPackageBalances.id)).limit(pageSize).offset((page-1)*pageSize);
    return {rows:rows.map(row=>({...row,balanceStatus:getPackageBalanceStatus(row,today)})),total,page,totalPages};
  },{isolationLevel:"repeatable read",accessMode:"read only"});
}

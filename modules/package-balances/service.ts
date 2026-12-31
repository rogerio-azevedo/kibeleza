import "server-only";
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import { appointments, customerProfiles, persons, legacyPackageBalances, legacyPackageCatalog, packagePaidAllocations, packageContractOpenings, packageBalanceEligibilities, packageSessionLedger, services, commands } from "@/db/schema";
import { getTodayIsoInTimeZone, utcToZonedDateMinute } from "@/lib/time-slots";
import { getPackageBalanceStatus, type AppointmentPackagePreview } from "./consultation-contract";
import { requireLocationAccess } from "@/modules/authorization/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { assertCurrentAllocation } from "./paid-allocation";
import { normalizeSearchText } from "@/lib/br-format";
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
  if(!appt.customerId) return {appointmentId:appt.id,serviceName:appt.serviceName,hasLegacyReference:false,status:"consultation_only",consideredDate,totalBalances:0,truncated:false,balances:[]};
  const customerId=appt.customerId;
  // Snapshot consultive scoped only; do not expose imported source payload, sale/payment IDs or credits.
  const {rows,total}=await db.transaction(async tx=>{
    const where=and(eq(legacyPackageBalances.organizationId,scope.organizationId),eq(legacyPackageBalances.locationId,scope.locationId),eq(legacyPackageBalances.customerProfileId,customerId));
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

export async function listUnitCustomerPackageBalances(params:Context & {search?:string;remainingOnly?:boolean;page?:number;activeOnly?:boolean;balanceId?:string}){
  const scope=await requireLocationAccess({userId:params.actor.userId,organizationSlug:params.organizationSlug,locationSlug:params.locationSlug,requiredPermission:"clients:view"});
  if(!scope.permissions.includes("services:view")||!scope.permissions.includes("operations:view"))
    throw new DomainError("FORBIDDEN","Seu perfil não pode consultar os pacotes dos clientes nesta unidade.");
  const db=getDb();
  const search=(params.search??"").trim().slice(0,100);
  const normalized=normalizeSearchText(search);
  const nameTerm="%"+normalized.replace(/[\\%_]/g,v=>"\\"+v)+"%";
  const term="%"+search.replace(/[\\%_]/g,v=>"\\"+v)+"%";
  const today=getTodayIsoInTimeZone(scope.locationTimezone);
  const id=params.balanceId?z.uuid().safeParse(params.balanceId):null;
  if(id&&!id.success) throw new DomainError("NOT_FOUND","Venda não localizada nesta unidade.");
  const conditions=and(eq(legacyPackageBalances.organizationId,scope.organizationId),eq(legacyPackageBalances.locationId,scope.locationId),
    params.remainingOnly!==false?sql`${operationalRemaining}>0`:undefined,
    params.activeOnly?sql`not (${legacyPackageBalances.expiryStatus}='reported' and coalesce(${legacyPackageBalances.expiryDate},'') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and ${legacyPackageBalances.expiryDate}<${today})`:undefined,
    id?.success?eq(legacyPackageBalances.id,id.data):undefined,
    search?or(ilike(persons.fullNameNormalized,nameTerm),ilike(legacyPackageBalances.description,term)):undefined);
  return db.transaction(async tx=>{
    const [count]=await tx.select({n:sql<number>`count(*)`.mapWith(Number)}).from(legacyPackageBalances)
      .innerJoin(customerProfiles,and(eq(customerProfiles.organizationId,legacyPackageBalances.organizationId),eq(customerProfiles.id,legacyPackageBalances.customerProfileId)))
      .innerJoin(persons,and(eq(persons.organizationId,customerProfiles.organizationId),eq(persons.id,customerProfiles.personId))).where(conditions);
    const total=count?.n??0, pageSize=50, totalPages=Math.max(1,Math.ceil(total/pageSize));
    const page=Math.min(totalPages,Math.max(1,Number.isFinite(params.page)?Math.floor(params.page!):1));
    const rows=await tx.select({...packageBalanceColumns,customerId:customerProfiles.id,customerName:persons.fullName,legacySaleId:legacyPackageBalances.legacySaleId,soldAtRaw:legacyPackageBalances.soldAtRaw,sourceTotal:legacyPackageBalances.totalSessions,sourceUsed:legacyPackageBalances.usedSessions,sourceCredit:legacyPackageBalances.creditCents,sourcePaid:legacyPackageBalances.saleValueCents})
      .from(legacyPackageBalances)
      .innerJoin(customerProfiles,and(eq(customerProfiles.organizationId,legacyPackageBalances.organizationId),eq(customerProfiles.id,legacyPackageBalances.customerProfileId)))
      .innerJoin(persons,and(eq(persons.organizationId,customerProfiles.organizationId),eq(persons.id,customerProfiles.personId))).where(conditions)
      .orderBy(asc(persons.fullName),asc(legacyPackageBalances.description),asc(legacyPackageBalances.id)).limit(pageSize).offset((page-1)*pageSize);
    const details=await loadDailyComposition(tx,scope,rows);
    return {rows:rows.map(row=>{
      const {sourceTotal,sourceUsed,sourceCredit,sourcePaid,...visible}=row;
      void sourceTotal;void sourceUsed;void sourceCredit;void sourcePaid;
      return {...visible,balanceStatus:getPackageBalanceStatus(row,today),...details.get(row.id)};
    }),total,page,totalPages};
  },{isolationLevel:"repeatable read",accessMode:"read only"});
}

type DailyBase={id:string;totalSessions:number;usedSessions:number;remainingSessions:number;sourceTotal:number;sourceUsed:number;originRemainingSessions:number;sourceCredit:number|null;sourcePaid:number|null;expiryDate:string|null;expiryStatus:"reported"|"not_reported"|"review_required"};
type DailyScope={organizationId:string;locationId:string};
export type DailyServiceBalance={serviceId:string;name:string;kind:"paid"|"gift";contracted:number;used:number;remaining:number;approved:boolean};
type DailyComposition={lines:DailyServiceBalance[];compositionConfirmed:boolean;noExpiryConfirmed:boolean};
async function loadDailyComposition(tx:Pick<Database,"select">,scope:DailyScope,rows:DailyBase[]){
  const out=new Map<string,DailyComposition>();
  if(!rows.length)return out;
  const ids=rows.map(r=>r.id);
  const a=packagePaidAllocations,e=packageBalanceEligibilities,l=packageSessionLedger,o=packageContractOpenings;
  const [allocations,openings,eligibilities,movements]=await Promise.all([
    tx.select().from(a).where(and(eq(a.organizationId,scope.organizationId),eq(a.locationId,scope.locationId),inArray(a.balanceId,ids))).orderBy(desc(a.version)),
    tx.select().from(o).where(and(eq(o.organizationId,scope.organizationId),eq(o.locationId,scope.locationId),inArray(o.balanceId,ids))),
    tx.select({balanceId:e.balanceId,serviceId:e.serviceId,expiryPolicy:e.expiryPolicy,revokedAt:e.revokedAt}).from(e).where(and(eq(e.organizationId,scope.organizationId),eq(e.locationId,scope.locationId),inArray(e.balanceId,ids))),
    tx.select({balanceId:l.balanceId,serviceId:l.serviceId,used:sql<number>`sum(case when ${l.eventType}='redeem' then ${l.sessions} else -${l.sessions} end)::int`.mapWith(Number)}).from(l).where(and(eq(l.organizationId,scope.organizationId),eq(l.locationId,scope.locationId),inArray(l.balanceId,ids))).groupBy(l.balanceId,l.serviceId),
  ]);
  const serviceIds=[...new Set(allocations.flatMap(a=>a.lines.map(line=>line.serviceId)))];
  const names=serviceIds.length?await tx.select({id:services.id,name:services.name,status:services.status}).from(services).where(and(eq(services.organizationId,scope.organizationId),inArray(services.id,serviceIds))):[];
  for(const row of rows){
    const allocation=allocations.find(a=>a.balanceId===row.id);
    const fallback:DailyComposition={lines:[],compositionConfirmed:false,noExpiryConfirmed:false};
    if(!allocation){out.set(row.id,fallback);continue;}
    const opening=openings.find(o=>o.allocationId===allocation.id);
    try{assertCurrentAllocation({totalSessions:row.sourceTotal,usedSessions:row.sourceUsed,remainingSessions:row.originRemainingSessions,saleValueCents:row.sourcePaid,creditCents:row.sourceCredit},allocation,opening);}catch{out.set(row.id,fallback);continue;}
    const active=eligibilities.filter(e=>e.balanceId===row.id&&!e.revokedAt);
    const lines=allocation.lines.map(line=>{
      const service=names.find(s=>s.id===line.serviceId);
      const used=line.historicalUsedSessions+(movements.find(m=>m.balanceId===row.id&&m.serviceId===line.serviceId)?.used??0);
      return {serviceId:line.serviceId,name:service?.name??"Serviço indisponível",kind:line.netPaidCents===0?"gift" as const:"paid" as const,contracted:line.totalSessions,used,remaining:line.totalSessions-used,approved:service?.status==="active"&&line.commissionRateBps!==null&&active.some(e=>e.serviceId===line.serviceId)};
    });
    if(lines.some(line=>line.used<0||line.remaining<0)||lines.reduce((n,line)=>n+line.remaining,0)!==row.remainingSessions||lines.reduce((n,line)=>n+line.contracted,0)!==row.totalSessions){out.set(row.id,fallback);continue;}
    out.set(row.id,{lines,compositionConfirmed:true,noExpiryConfirmed:row.expiryStatus==="not_reported"&&row.expiryDate===null&&lines.every(line=>active.some(e=>e.serviceId===line.serviceId&&e.expiryPolicy==="explicit_no_expiry"))});
  }
  return out;
}
export async function getDailyPackageDetail(params:Context&{balanceId:string;historyPage?:number}){
  const scope=await requireLocationAccess({userId:params.actor.userId,organizationSlug:params.organizationSlug,locationSlug:params.locationSlug,requiredPermission:"clients:view"});
  if(!scope.permissions.includes("services:view")||!scope.permissions.includes("operations:view"))throw new DomainError("FORBIDDEN","Acesso negado aos pacotes.");
  const list=await listUnitCustomerPackageBalances({...params,balanceId:params.balanceId,remainingOnly:false});
  const row=list.rows[0];if(!row)throw new DomainError("NOT_FOUND","Venda não localizada nesta unidade.");
  const manager=scope.permissions.includes("services:manage")&&scope.roles.some(r=>r==="proprietario"||r==="gestor");
  const db=getDb(),l=packageSessionLedger,b=legacyPackageBalances,a=packagePaidAllocations,o=packageContractOpenings;
  return db.transaction(async tx=>{
    const where=and(eq(l.organizationId,scope.organizationId),eq(l.locationId,scope.locationId),eq(l.balanceId,row.id));
    const [count]=await tx.select({n:sql<number>`count(*)`.mapWith(Number)}).from(l).where(where);
    const pages=Math.max(1,Math.ceil((count?.n??0)/50)),page=Math.min(pages,Math.max(1,Number.isFinite(params.historyPage)?Math.floor(params.historyPage!):1));
    const history=await tx.select({id:l.id,service:services.name,event:l.eventType,sessions:l.sessions,occurredAt:l.occurredAt,commandNumber:commands.commandNumber,...(manager?{reason:l.reason}:{})}).from(l)
      .innerJoin(services,and(eq(services.organizationId,l.organizationId),eq(services.id,l.serviceId)))
      .innerJoin(commands,and(eq(commands.organizationId,l.organizationId),eq(commands.locationId,l.locationId),eq(commands.id,l.commandId)))
      .where(where).orderBy(desc(l.occurredAt),desc(l.id)).limit(50).offset((page-1)*50);
    let audit=null;
    if(manager){
      const [source]=await tx.select({total:b.totalSessions,used:b.usedSessions,remaining:b.remainingSessions,salePaid:b.saleValueCents,credit:b.creditCents}).from(b).where(and(eq(b.organizationId,scope.organizationId),eq(b.locationId,scope.locationId),eq(b.id,row.id)));
      const [allocation]=await tx.select({id:a.id,version:a.version,approvedAt:a.approvedAt,evidence:a.evidence}).from(a).where(and(eq(a.organizationId,scope.organizationId),eq(a.locationId,scope.locationId),eq(a.balanceId,row.id))).orderBy(desc(a.version)).limit(1);
      const [opening]=allocation?await tx.select({checkedDate:o.checkedDate,discrepancyReason:o.discrepancyReason}).from(o).where(and(eq(o.organizationId,scope.organizationId),eq(o.locationId,scope.locationId),eq(o.allocationId,allocation.id))):[];
      audit={source,allocation:allocation?{version:allocation.version,approvedAt:allocation.approvedAt,evidence:allocation.evidence}:null,opening:opening??null};
    }
    return {row,history,page,pages,audit,timezone:scope.locationTimezone};
  },{isolationLevel:"repeatable read",accessMode:"read only"});
}

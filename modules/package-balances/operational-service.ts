import "server-only";
import crypto from "node:crypto";
import {and,desc,eq,isNull,sql} from "drizzle-orm";
import {z} from "zod";
import {getDb,type Database} from "@/db";
import * as s from "@/db/schema";
import {DomainError} from "@/lib/errors";
import {getTodayIsoInTimeZone,utcToZonedDateMinute,isValidIsoDateString} from "@/lib/time-slots";
import {requireLocationAccess} from "@/modules/authorization/service";
import type {AuthenticatedActor} from "@/modules/auth/session";
import {approvePackageEligibilityTx,assertPackagePilot,packageRedemptionPilotEnabled,requirePackageActorTx,type PackageScope,type PackageTx} from "./redemption-core";
import {approvePackagePaidAllocationTx,assertCurrentAllocation,readContractOpening,contractOpeningPreview} from "./paid-allocation";
import {packageSaleReference,type PackageUseOption,type PackageAppointmentOperational,type PackageCommandContext,type PackageSetupInput} from "./operational-contract";
type ReadDb=Pick<Database,"select"|"execute">;
type Scope=Pick<PackageScope,"organizationId"|"locationId"> & {locationTimezone:string};
type Context={actor:AuthenticatedActor;organizationSlug:string;locationSlug:string};
function gate(ok:unknown,message:string):asserts ok{if(!ok)throw new DomainError("CONFLICT",message);}
const emptyAppointment:PackageAppointmentOperational={enabled:false,canApprove:false,canOpen:false,options:[],approvalId:null,requiredEligibilityId:null,reason:null};
export async function eligibleOptions(db:ReadDb,scope:Scope,customerId:string,serviceId?:string):Promise<PackageUseOption[]>{
  if(!packageRedemptionPilotEnabled(scope))return [];
  const rows=await db.select({e:s.packageBalanceEligibilities,b:s.legacyPackageBalances,c:s.packageServiceCompositions}).from(s.packageBalanceEligibilities)
    .innerJoin(s.legacyPackageBalances,and(eq(s.legacyPackageBalances.id,s.packageBalanceEligibilities.balanceId),eq(s.legacyPackageBalances.organizationId,s.packageBalanceEligibilities.organizationId),eq(s.legacyPackageBalances.locationId,s.packageBalanceEligibilities.locationId)))
    .innerJoin(s.packageServiceCompositions,and(eq(s.packageServiceCompositions.id,s.packageBalanceEligibilities.compositionId),eq(s.packageServiceCompositions.organizationId,s.packageBalanceEligibilities.organizationId)))
    .innerJoin(s.services,and(eq(s.services.id,s.packageBalanceEligibilities.serviceId),eq(s.services.organizationId,s.packageBalanceEligibilities.organizationId),eq(s.services.status,"active")))
    .innerJoin(s.customerProfiles,and(eq(s.customerProfiles.id,s.packageBalanceEligibilities.customerProfileId),eq(s.customerProfiles.organizationId,s.packageBalanceEligibilities.organizationId),eq(s.customerProfiles.status,"active")))
    .where(and(eq(s.packageBalanceEligibilities.organizationId,scope.organizationId),eq(s.packageBalanceEligibilities.locationId,scope.locationId),eq(s.packageBalanceEligibilities.customerProfileId,customerId),isNull(s.packageBalanceEligibilities.revokedAt),serviceId?eq(s.packageBalanceEligibilities.serviceId,serviceId):undefined));
  const today=getTodayIsoInTimeZone(scope.locationTimezone),out:PackageUseOption[]=[];
  for(const {e,b,c} of rows){
    if(!(b.expiryStatus==="not_reported"&&e.expiryPolicy==="explicit_no_expiry"&&b.expiryDate===null)&&!(b.expiryStatus==="reported"&&e.expiryPolicy==="source_reported"&&b.expiryDate&&isValidIsoDateString(b.expiryDate)&&today<=b.expiryDate))continue;
    const [a]=await db.select().from(s.packagePaidAllocations).where(and(eq(s.packagePaidAllocations.organizationId,scope.organizationId),eq(s.packagePaidAllocations.locationId,scope.locationId),eq(s.packagePaidAllocations.balanceId,b.id))).orderBy(desc(s.packagePaidAllocations.version)).limit(1);
    if(!a)continue;
    let position;try{position=assertCurrentAllocation(b,a,await readContractOpening(db,scope,a.id));}catch{continue;}
    const line=a.lines.find(l=>l.serviceId===e.serviceId);if(!line||line.commissionRateBps===null)continue;
    const [used]=await db.select({n:sql<number>`coalesce(sum(case when ${s.packageSessionLedger.eventType}='redeem' then ${s.packageSessionLedger.sessions} else -${s.packageSessionLedger.sessions} end),0)::int`}).from(s.packageSessionLedger).where(and(eq(s.packageSessionLedger.organizationId,scope.organizationId),eq(s.packageSessionLedger.locationId,scope.locationId),eq(s.packageSessionLedger.balanceId,b.id)));
    const usedSlots=await db.execute<{n:number}>(sql`select coalesce(sum(jsonb_array_length(v.ordinals)),0)::int n from package_session_value_snapshots v where v.organization_id=${scope.organizationId} and v.location_id=${scope.locationId} and v.allocation_id=${a.id} and v.service_id=${e.serviceId} and not exists(select 1 from package_session_ledger r where r.organization_id=v.organization_id and r.reversal_of_id=v.redemption_id)`);
    const availableSessions=position.remainingSessions-(used?.n??0),availableServiceSessions=line.totalSessions-line.historicalUsedSessions-(usedSlots.rows[0]?.n??0);
    if(availableSessions<c.sessionsPerRedemption||availableServiceSessions<c.sessionsPerRedemption)continue;
    out.push({eligibilityId:e.id,balanceId:b.id,description:b.description,saleReference:packageSaleReference(b),serviceId:e.serviceId,serviceUnits:c.serviceUnits,sessionsPerRedemption:c.sessionsPerRedemption,availableSessions,availableServiceSessions});
  }
  return out;
}

const approvalSchema=z.object({eligibilityId:z.uuid(),fingerprint:z.string(),dateIso:z.string()});
type Appt=typeof s.appointments.$inferSelect;
function appointmentFingerprint(a:Appt){return crypto.createHash("sha256").update(JSON.stringify([a.id,a.organizationId,a.locationId,a.customerProfileId,a.professionalProfileId,a.serviceId,a.startsAt.toISOString(),a.endsAt.toISOString(),a.legacyAppointmentId,a.legacyCommandCode,a.legacyCommandItemId,a.legacyPackageRef,a.status==="cancelled"||a.status==="no_show"])).digest("hex");}
function eligibleLegacyAppointment(a:Appt,scope:Scope,forOpening:boolean){
  return a.isLegacyImport&&a.legacyPackageRef==="pacote_legado"&&a.legacyAppointmentId&&/^\d+$/.test(a.legacyAppointmentId)&&a.legacyCommandCode===null&&a.legacyCommandItemId===null&&a.locationId===scope.locationId&&utcToZonedDateMinute(a.startsAt,scope.locationTimezone).dateIso===getTodayIsoInTimeZone(scope.locationTimezone)&&(forOpening?(a.status==="scheduled"||a.status==="confirmed"):(a.status!=="cancelled"&&a.status!=="no_show"));
}
async function historicalReference(db:ReadDb,scope:Scope,a:Appt){
  return (await db.execute<{n:number}>(sql`select (
    (select count(*) from legacy_entity_mappings where organization_id=${scope.organizationId} and source_system='appbeleza' and entity_type='command_item' and resolution_status<>'rolled_back' and (legacy_metadata->>'legacyAppointmentId'=${a.legacyAppointmentId} or legacy_metadata->>'legacyAgeCodigo'=${a.legacyAppointmentId} or legacy_metadata->>'legacyRawAgeCodigo'=${a.legacyAppointmentId}))
    +(select count(*) from legacy_staging_records where organization_id=${scope.organizationId} and entity_type='command_item' and action_taken<>'rolled_back' and (normalized_payload->>'legacyAppointmentId'=${a.legacyAppointmentId} or normalized_payload->'sourcePayload'->>'AgeCodigo'=${a.legacyAppointmentId}))
    )::int n`)).rows[0]?.n??0;
}
export async function readPackageAppointmentApproval(db:ReadDb,scope:Scope,a:Appt,forOpening=false){
  if(!packageRedemptionPilotEnabled(scope)||!eligibleLegacyAppointment(a,scope,forOpening)||await historicalReference(db,scope,a))return null;
  const [row]=await db.select().from(s.auditEvents).where(and(eq(s.auditEvents.organizationId,scope.organizationId),eq(s.auditEvents.locationId,scope.locationId),eq(s.auditEvents.targetId,a.id),eq(s.auditEvents.action,"package.appointment.approved"),eq(s.auditEvents.outcome,"succeeded"))).orderBy(desc(s.auditEvents.createdAt),desc(s.auditEvents.id)).limit(1);
  const p=approvalSchema.safeParse(row?.metadata);
  if(!row||!p.success||p.data.fingerprint!==appointmentFingerprint(a)||p.data.dateIso!==getTodayIsoInTimeZone(scope.locationTimezone)||!a.customerProfileId)return null;
  const options=await eligibleOptions(db,scope,a.customerProfileId,a.serviceId);
  const option=options.find(x=>x.eligibilityId===p.data.eligibilityId&&x.serviceUnits===1);
  if(!option)return null;
  return {id:row.id,eligibilityId:option.eligibilityId,option};
}
export async function assertPackageAppointmentOpeningTx(tx:PackageTx,scope:Scope,appointmentId:string,approvalId:string){
  const [a]=await tx.select().from(s.appointments).where(and(eq(s.appointments.organizationId,scope.organizationId),eq(s.appointments.locationId,scope.locationId),eq(s.appointments.id,appointmentId))).for("update");
  gate(a,"Agendamento não encontrado.");
  const [linked]=await tx.select({id:s.commandItems.id}).from(s.commandItems).where(and(eq(s.commandItems.organizationId,scope.organizationId),eq(s.commandItems.appointmentId,a.id))).limit(1);
  gate(!linked,"Atendimento já possui vínculo histórico ou operacional.");
  const approval=await readPackageAppointmentApproval(tx,scope,a,true);
  gate(approval&&approval.id===approvalId,"Aprovação específica do pacote/agenda ausente, alterada ou expirada.");
  return approval;
}
export async function approvePackageAppointment(params:Context&{appointmentId:string;eligibilityId:string;confirmPendingAttendance:true}){
  const scope=await requireLocationAccess({userId:params.actor.userId,organizationSlug:params.organizationSlug,locationSlug:params.locationSlug,requiredPermission:"services:manage"});
  const sc={...scope,actorUserId:params.actor.userId};assertPackagePilot(sc);
  const {appointmentId,eligibilityId}=z.object({appointmentId:z.uuid(),eligibilityId:z.uuid(),confirmPendingAttendance:z.literal(true)}).parse(params);
  return getDb().transaction(async tx=>{
    await requirePackageActorTx(tx,sc,"services:manage",true);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`migration_05b:${scope.organizationId}`}))`);
    const [a]=await tx.select().from(s.appointments).where(and(eq(s.appointments.organizationId,scope.organizationId),eq(s.appointments.locationId,scope.locationId),eq(s.appointments.id,appointmentId))).for("update");
    gate(a&&a.customerProfileId&&eligibleLegacyAppointment(a,scope,true)&&!await historicalReference(tx,scope,a),"Atendimento não é nova reserva pendente com marker genérico, sem histórico comercial.");
    const [linked]=await tx.select({id:s.commandItems.id}).from(s.commandItems).where(and(eq(s.commandItems.organizationId,scope.organizationId),eq(s.commandItems.appointmentId,a.id))).limit(1);
    gate(!linked,"Atendimento já vinculado a comanda; preservar.");
    const opts=await eligibleOptions(tx,scope,a.customerProfileId,a.serviceId);
    gate(opts.some(o=>o.eligibilityId===eligibilityId&&o.serviceUnits===1),"Venda/serviço não elegível, saldo ou alocação pendente.");
    const [event]=await tx.insert(s.auditEvents).values({organizationId:scope.organizationId,locationId:scope.locationId,actorUserId:params.actor.userId,action:"package.appointment.approved",targetType:"appointment",targetId:a.id,outcome:"succeeded",metadata:{eligibilityId,fingerprint:appointmentFingerprint(a),dateIso:getTodayIsoInTimeZone(scope.locationTimezone)}}).returning({id:s.auditEvents.id});
    return {approvalId:event!.id};
  });
}
export async function getAppointmentOperationalPackage(params:Context&{appointmentId:string}):Promise<PackageAppointmentOperational>{
  const scope=await requireLocationAccess({userId:params.actor.userId,organizationSlug:params.organizationSlug,locationSlug:params.locationSlug,requiredPermission:"schedule:view"});
  if(!packageRedemptionPilotEnabled(scope)||!scope.permissions.includes("clients:view")||!scope.permissions.includes("operations:view"))return emptyAppointment;
  const db=getDb(),[a]=await db.select().from(s.appointments).where(and(eq(s.appointments.organizationId,scope.organizationId),eq(s.appointments.locationId,scope.locationId),eq(s.appointments.id,z.uuid().parse(params.appointmentId))));
  if(!a)return emptyAppointment;
  const [linked]=await db.select({id:s.commandItems.id}).from(s.commandItems).where(and(eq(s.commandItems.organizationId,scope.organizationId),eq(s.commandItems.appointmentId,a.id))).limit(1);
  if(!a.isLegacyImport)return {...emptyAppointment,enabled:true,reason:"Agendamento novo: abra a comanda normalmente e selecione uma sessão elegível nela."};
  if(!a.customerProfileId||linked||!eligibleLegacyAppointment(a,scope,true)||await historicalReference(db,scope,a))return {...emptyAppointment,enabled:true,reason:"Referência comercial, status ou data exige conciliação; não abrir pelo fluxo de pacote."};
  const opts=await eligibleOptions(db,scope,a.customerProfileId,a.serviceId),approval=await readPackageAppointmentApproval(db,scope,a,true);
  const manager=scope.roles.some(r=>r==="proprietario"||r==="gestor")&&scope.permissions.includes("services:manage");
  return {enabled:true,canApprove:manager,canOpen:scope.permissions.includes("commands:manage")&&!!approval,options:opts.filter(o=>o.serviceUnits===1),approvalId:approval?.id??null,requiredEligibilityId:approval?.eligibilityId??null,reason:opts.length?null:"Nenhum saldo aprovado para este serviço."};
}
export async function getOperationalCommandPackages(params:Context&{commandId:string}):Promise<PackageCommandContext>{
  const scope=await requireLocationAccess({userId:params.actor.userId,organizationSlug:params.organizationSlug,locationSlug:params.locationSlug,requiredPermission:"commands:view"});
  const db=getDb(),[cmd]=await db.select().from(s.commands).where(and(eq(s.commands.organizationId,scope.organizationId),eq(s.commands.locationId,scope.locationId),eq(s.commands.id,z.uuid().parse(params.commandId))));
  gate(cmd,"Comanda não encontrada.");
  const receipts=(await db.execute<{item_id:string;redemption_id:string;sessions:number;reversed:boolean;description:string}>(sql`select r.command_item_id item_id,r.id redemption_id,r.sessions,exists(select 1 from package_session_ledger e where e.organization_id=r.organization_id and e.reversal_of_id=r.id) reversed,b.description from package_session_ledger r join legacy_package_balances b on b.organization_id=r.organization_id and b.id=r.balance_id where r.organization_id=${scope.organizationId} and r.location_id=${scope.locationId} and r.command_id=${cmd.id} and r.event_type='redeem'`)).rows.map(r=>({itemId:r.item_id,redemptionId:r.redemption_id,sessions:r.sessions,reversed:r.reversed,description:r.description}));
  const out:PackageCommandContext={enabled:packageRedemptionPilotEnabled(scope)&&scope.permissions.includes("commands:close")&&scope.permissions.includes("clients:view")&&scope.permissions.includes("operations:view"),options:{},required:{},blockedItems:[],receipts};
  if(!cmd.customerProfileId||cmd.isLegacyImport||cmd.legacyCommandCode!==null||!(cmd.status==="open"||cmd.status==="ready_for_payment"))return out;
  const opts=out.enabled?await eligibleOptions(db,scope,cmd.customerProfileId):[];
  const items=await db.select().from(s.commandItems).where(and(eq(s.commandItems.organizationId,scope.organizationId),eq(s.commandItems.commandId,cmd.id)));
  for(const i of items){
    if(i.itemType!=="service")continue;
    let choices=opts.filter(o=>o.serviceId===i.serviceId&&i.quantity%o.serviceUnits===0&&i.quantity/o.serviceUnits*o.sessionsPerRedemption<=Math.min(o.availableServiceSessions,o.availableSessions));
    if(i.appointmentId){
      const [a]=await db.select().from(s.appointments).where(and(eq(s.appointments.organizationId,scope.organizationId),eq(s.appointments.locationId,scope.locationId),eq(s.appointments.id,i.appointmentId)));
      if(a?.isLegacyImport&&!a.legacyPackageRef)choices=[];
      if(a?.legacyPackageRef){
        if(i.status!=="active"){out.blockedItems.push(i.id);continue;}
        const approval=out.enabled?await readPackageAppointmentApproval(db,scope,a):null;
        if(approval){out.required[i.id]={eligibilityId:approval.eligibilityId,marker:a.legacyPackageRef};choices=choices.filter(o=>o.eligibilityId===approval.eligibilityId);}
        else{out.blockedItems.push(i.id);choices=[];}
      }
    }
    if(i.status==="active")out.options[i.id]=choices;
  }
  return out;
}

const setupSchema=z.object({balanceId:z.uuid(),mode:z.enum(["homogeneous","explicit_multiservice"]),confirmedNetPaidCents:z.number().int().positive(),expiryPolicy:z.enum(["source_reported","explicit_no_expiry"]),evidence:z.string().trim().min(8).max(600),
    contract:z.object({checkedDate:z.string(),discrepancyReason:z.string().trim().min(8).max(600),previewDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict().optional(),
    lines:z.array(z.object({serviceId:z.uuid(),serviceUnits:z.number().int().min(1).max(100),sessionsPerRedemption:z.number().int().min(1).max(100),totalSessions:z.number().int().positive(),historicalUsedSessions:z.number().int().nonnegative(),netPaidCents:z.number().int().nonnegative(),commissionRateBps:z.number().int().min(0).max(10000).nullable()}).strict()).min(1).max(20)}).strict();
function paidInput(i:PackageSetupInput){return {balanceId:i.balanceId,mode:i.mode,confirmedNetPaidCents:i.confirmedNetPaidCents,evidence:i.evidence,lines:i.lines.map(({serviceId,totalSessions,historicalUsedSessions,netPaidCents,commissionRateBps})=>({serviceId,totalSessions,historicalUsedSessions,netPaidCents,commissionRateBps}))};}
export async function previewPackageContract(params:Context&{input:PackageSetupInput}){
  const scope=await requireLocationAccess({userId:params.actor.userId,organizationSlug:params.organizationSlug,locationSlug:params.locationSlug,requiredPermission:"services:manage"});
  const sc={...scope,actorUserId:params.actor.userId};assertPackagePilot(sc);
  const i=setupSchema.parse(params.input);
  gate(i.contract&&i.lines.every(l=>l.serviceUnits===1&&l.sessionsPerRedemption===1),"Conferência contratual exige uma sessão por serviço realizado.");
  return getDb().transaction(async tx=>{
    await requirePackageActorTx(tx,sc,"services:manage",true);
    const [b]=await tx.select().from(s.legacyPackageBalances).where(and(eq(s.legacyPackageBalances.organizationId,scope.organizationId),eq(s.legacyPackageBalances.locationId,scope.locationId),eq(s.legacyPackageBalances.id,i.balanceId)));
    gate(b,"Saldo não encontrado.");
    return contractOpeningPreview(b,paidInput(i),i.contract!);
  },{accessMode:"read only"});
}
export async function configurePackageSale(params:Context&{input:PackageSetupInput}){
  const scope=await requireLocationAccess({userId:params.actor.userId,organizationSlug:params.organizationSlug,locationSlug:params.locationSlug,requiredPermission:"services:manage"});
  const sc={...scope,actorUserId:params.actor.userId};assertPackagePilot(sc);
  const i=setupSchema.parse(params.input);
  gate(!i.contract||i.lines.every(l=>l.serviceUnits===1&&l.sessionsPerRedemption===1),"Abertura contratual exige uma sessão por serviço realizado.");
  return getDb().transaction(async tx=>{
    for(const l of i.lines)await approvePackageEligibilityTx(tx,sc,{balanceId:i.balanceId,serviceId:l.serviceId,serviceUnits:l.serviceUnits,sessionsPerRedemption:l.sessionsPerRedemption,expiryPolicy:i.expiryPolicy,compositionEvidence:i.evidence,balanceEvidence:i.evidence});
    return approvePackagePaidAllocationTx(tx,sc,paidInput(i),i.contract);
  });
}
export async function getPackageSetupData(params:Context&{balanceId:string}){
  const scope=await requireLocationAccess({userId:params.actor.userId,organizationSlug:params.organizationSlug,locationSlug:params.locationSlug,requiredPermission:"services:manage"});
  if(!packageRedemptionPilotEnabled(scope)||!scope.roles.some(r=>r==="gestor"||r==="proprietario"))return null;
  const db=getDb(),[b]=await db.select({id:s.legacyPackageBalances.id,description:s.legacyPackageBalances.description,legacySaleId:s.legacyPackageBalances.legacySaleId,soldAtRaw:s.legacyPackageBalances.soldAtRaw,totalSessions:s.legacyPackageBalances.totalSessions,usedSessions:s.legacyPackageBalances.usedSessions,remainingSessions:s.legacyPackageBalances.remainingSessions,saleValueCents:s.legacyPackageBalances.saleValueCents,creditCents:s.legacyPackageBalances.creditCents,expiryStatus:s.legacyPackageBalances.expiryStatus,expiryDate:s.legacyPackageBalances.expiryDate}).from(s.legacyPackageBalances).where(and(eq(s.legacyPackageBalances.organizationId,scope.organizationId),eq(s.legacyPackageBalances.locationId,scope.locationId),eq(s.legacyPackageBalances.id,z.uuid().parse(params.balanceId))));
  if(!b)return null;
  const services=await db.select({id:s.services.id,name:s.services.name}).from(s.services).where(and(eq(s.services.organizationId,scope.organizationId),eq(s.services.status,"active"))).orderBy(s.services.name);
  const [allocation]=await db.select().from(s.packagePaidAllocations).where(and(eq(s.packagePaidAllocations.organizationId,scope.organizationId),eq(s.packagePaidAllocations.locationId,scope.locationId),eq(s.packagePaidAllocations.balanceId,b.id))).orderBy(desc(s.packagePaidAllocations.version)).limit(1);
  const {legacySaleId,soldAtRaw,...view}=b;
  return {...view,saleReference:packageSaleReference({id:b.id,legacySaleId,soldAtRaw}),services,allocation:allocation?{version:allocation.version,mode:allocation.mode,netPaidCents:allocation.netPaidCents,lines:allocation.lines}:null};
}

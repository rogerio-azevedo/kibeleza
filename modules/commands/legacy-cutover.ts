import { and, eq, inArray, ne, or } from "drizzle-orm";
import type { Database } from "@/db";
import { appointments, commandItems, commands, legacyEntityMappings, legacyFiscalDocuments } from "@/db/schema";
import { getTodayIsoInTimeZone,utcToZonedDateMinute } from "@/lib/time-slots";
import { DomainError } from "@/lib/errors";
import { z } from "zod";

type Db=Pick<Database,"select">;
type Scope={organizationId:string;locationId:string;locationTimezone:string};
/** 31/12 is the explicitly authorized mirror-operation day; a later live
 * appointment without an old command code is ordinary operation. */
export const LEGACY_MIRROR_FISCAL_DATE = "2026-12-31";
export function isMirrorFiscalAppointment(a:{isLegacyImport:boolean|null;startsAt:Date|null;timezone:string|null}){
  return Boolean(a.isLegacyImport&&a.startsAt&&a.timezone&&utcToZonedDateMinute(a.startsAt,a.timezone).dateIso===LEGACY_MIRROR_FISCAL_DATE);
}
export const hasProtectedLegacyReference=(a:{isLegacyImport?:boolean;legacyCommandCode?:string|null;legacyCommandItemId?:string|null;legacyPackageRef?:string|null})=>Boolean(a.isLegacyImport&&(a.legacyCommandCode!=null||a.legacyCommandItemId!=null||a.legacyPackageRef!=null));

/** Only current-day official IDs, one group, no payment/history/package inference. */
const verifiedSourceApproval=z.object({
  organizationId:z.uuid(), locationId:z.uuid(), dateIso:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  snapshotSha256:z.string().regex(/^[a-f0-9]{64}$/),
  commands:z.array(z.object({code:z.string().regex(/^\d+$/),status:z.enum(["open","closed","cancelled"])})).max(1000),
});
function sourceApproval(scope:Scope,today:string,code:string){
  try{
    const parsed=verifiedSourceApproval.safeParse(JSON.parse(process.env.KB_CUTOVER_LEGACY_APPROVAL??"null"));
    if(!parsed.success)return null;
    const cfg=parsed.data;
    if(cfg.organizationId!==scope.organizationId||cfg.locationId!==scope.locationId||cfg.dateIso!==today||new Set(cfg.commands.map(x=>x.code)).size!==cfg.commands.length)return null;
    const approved=cfg.commands.find(x=>x.code===code);
    return approved?{status:approved.status,snapshotSha256:cfg.snapshotSha256}:null;
  }catch{return null;}
}
type Inspection = {eligible:false;reason:string;appointmentIds?:string[];customerId?:string;existingOperationalId?:string} | {eligible:true;appointmentIds:string[];customerId:string;items:{appointmentId:string;legacyItemId:string}[];sourceStatus:"open"|"closed";snapshotSha256:string};
export async function inspectLegacyCutoverGroup(db:Db,scope:Scope,code:string):Promise<Inspection>{
  if(!/^\d+$/.test(code))return {eligible:false as const,reason:"Código de comanda legado inválido."};
  const group=await db.select({id:appointments.id,locationId:appointments.locationId,customerId:appointments.customerProfileId,startsAt:appointments.startsAt,timezone:appointments.timezone,status:appointments.status,isLegacyImport:appointments.isLegacyImport,legacyAppointmentId:appointments.legacyAppointmentId,itemId:appointments.legacyCommandItemId,packageRef:appointments.legacyPackageRef,price:appointments.priceCentsSnapshot})
    .from(appointments).where(and(eq(appointments.organizationId,scope.organizationId),eq(appointments.legacyCommandCode,code)));
  const today=getTodayIsoInTimeZone(scope.locationTimezone);
  const source=sourceApproval(scope,today,code);
  if(!source)return {eligible:false as const,reason:"Código não autorizado no snapshot atualizado da virada. Confirme o estado de origem com a gestão."};
  if(source.status==="cancelled")return {eligible:false as const,reason:"Comanda cancelada no AppBeleza. Não registrar nova cobrança ou receita; registre o cancelamento na agenda."};
  const live=group.filter(a=>a.status!=="cancelled"&&a.status!=="no_show");
  if(live.length===0||live.length>20||group.some(a=>a.locationId!==scope.locationId||utcToZonedDateMinute(a.startsAt,scope.locationTimezone).dateIso!==today||!a.isLegacyImport)||new Set(group.map(a=>a.customerId)).size!==1)return {eligible:false as const,reason:"A referência não corresponde a um grupo único de atendimentos da unidade no dia de hoje."};
  if(group.some(a=>a.packageRef!==null))return {eligible:false as const,reason:"Pacote legado: resgate e composição ainda precisam de revisão."};
  if(live.some(a=>!a.legacyAppointmentId||!a.itemId||!/^\d+$/.test(a.itemId)||a.price===null)||new Set(live.map(a=>a.itemId)).size!==live.length)return {eligible:false as const,reason:"Faltam IDs oficiais dos itens, ou preços válidos, para conferir esta comanda."};
  const ids=live.map(a=>a.id).sort();
  const customerId=live[0]!.customerId;
  if(!customerId)return {eligible:false as const,reason:"Atendimento de consumo profissional não participa da virada legada de clientes."};
  const [existing]=await db.select({id:commands.id,locationId:commands.locationId,customerId:commands.customerProfileId,isLegacyImport:commands.isLegacyImport}).from(commands).where(and(eq(commands.organizationId,scope.organizationId),eq(commands.legacyCommandCode,code))).limit(1);
  if(existing){
    if(!existing.isLegacyImport&&existing.locationId===scope.locationId&&existing.customerId===customerId){
      const [mapping]=await db.select({metadata:legacyEntityMappings.legacyMetadata,target:legacyEntityMappings.targetEntityId}).from(legacyEntityMappings).where(and(eq(legacyEntityMappings.organizationId,scope.organizationId),eq(legacyEntityMappings.sourceSystem,"appbeleza"),eq(legacyEntityMappings.entityType,"command"),eq(legacyEntityMappings.legacyId,code),ne(legacyEntityMappings.resolutionStatus,"rolled_back")));
      if(mapping?.target===existing.id&&mapping.metadata.cutoverOperational===true){
        const linked=await db.select({id:commandItems.appointmentId}).from(commandItems).where(and(eq(commandItems.organizationId,scope.organizationId),eq(commandItems.commandId,existing.id)));
        if(ids.every(id=>linked.some(i=>i.id===id)))return {eligible:false as const,reason:"Comanda de corte já registrada.",existingOperationalId:existing.id,appointmentIds:ids,customerId};
      }
    }
    return {eligible:false as const,reason:"Já existe comanda com este código no Ki Beleza (inclusive canceladas/fechadas)."};
  }
  const sourceItemIds=group.map(a=>a.itemId).filter((v):v is string=>v!==null);
  const [mapped]=await db.select({id:legacyEntityMappings.id}).from(legacyEntityMappings).where(and(eq(legacyEntityMappings.organizationId,scope.organizationId),eq(legacyEntityMappings.sourceSystem,"appbeleza"),ne(legacyEntityMappings.resolutionStatus,"rolled_back"),or(and(eq(legacyEntityMappings.entityType,"command"),eq(legacyEntityMappings.legacyId,code)),and(eq(legacyEntityMappings.entityType,"command_item"),inArray(legacyEntityMappings.legacyId,sourceItemIds))))).limit(1);
  if(mapped)return {eligible:false as const,reason:"Existe referência histórica de comanda ou item; concilie antes de cobrar."};
  const [fiscal]=await db.select({id:legacyFiscalDocuments.id}).from(legacyFiscalDocuments).where(and(eq(legacyFiscalDocuments.organizationId,scope.organizationId),eq(legacyFiscalDocuments.legacyCommandCode,code))).limit(1);
  if(fiscal)return {eligible:false as const,reason:"Há documento fiscal histórico associado. Conciliação manual obrigatória."};
  const [linked]=await db.select({id:commandItems.id}).from(commandItems).where(and(eq(commandItems.organizationId,scope.organizationId),inArray(commandItems.appointmentId,ids))).limit(1);
  if(linked)return {eligible:false as const,reason:"Algum atendimento já esteve vinculado a uma comanda."};
  return {eligible:true as const,appointmentIds:ids,customerId,items:live.map(a=>({appointmentId:a.id,legacyItemId:a.itemId!})),sourceStatus:source.status,snapshotSha256:source.snapshotSha256};
}

export function assertExactCutoverGroup(result:Awaited<ReturnType<typeof inspectLegacyCutoverGroup>>,selected:string[],customerId:string|null){
  if(!result.appointmentIds||result.appointmentIds.length!==selected.length||!selected.every(id=>result.appointmentIds!.includes(id))||(customerId!==null&&result.customerId!==customerId))throw new DomainError("CONFLICT",result.eligible?"Selecione todos os atendimentos da mesma comanda legada.":result.reason);
  if(!result.eligible&&!result.existingOperationalId)throw new DomainError("CONFLICT",result.reason);
  return result;
}

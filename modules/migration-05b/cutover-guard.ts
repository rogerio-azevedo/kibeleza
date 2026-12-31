import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import type { Database } from "@/db";
import { appointments, commandItems, commands, legacyEntityMappings } from "@/db/schema";
import { utcToZonedDateMinute } from "@/lib/time-slots";
import { DomainError } from "@/lib/errors";
import type { Analyzed05BPlan } from "./types";

/** An operational cutover sale belongs to the new system even if it mirrors an
 * AppBeleza code. Future legacy imports must reconcile it separately, never
 * append the old payments/items/commissions or fiscal history to the new sale. */
export async function assertNoOperationalCutoverOverlap(db:Pick<Database,"select">,orgId:string,plan:Analyzed05BPlan){
  const operationalCodes=await db.select({code:commands.legacyCommandCode}).from(commands).where(and(eq(commands.organizationId,orgId),eq(commands.isLegacyImport,false),isNotNull(commands.legacyCommandCode)));
  const codes=new Set(operationalCodes.map(r=>r.code!));
  const overlappingCodes=new Set<string>();
  for(const c of plan.commands)if(codes.has(c.legacyCommandCode))overlappingCodes.add(c.legacyCommandCode);
  for(const c of [...plan.payments,...plan.commissions,...plan.fiscalDocuments])if(c.legacyCommandCode&&codes.has(c.legacyCommandCode))overlappingCodes.add(c.legacyCommandCode);
  const linkedRows=await db.select({legacyAppointmentId:appointments.legacyAppointmentId,startsAt:appointments.startsAt,timezone:appointments.timezone,customerId:appointments.customerProfileId,code:commands.legacyCommandCode}).from(commandItems)
    .innerJoin(commands,and(eq(commands.organizationId,commandItems.organizationId),eq(commands.id,commandItems.commandId)))
    .innerJoin(appointments,and(eq(appointments.organizationId,commandItems.organizationId),eq(appointments.id,commandItems.appointmentId)))
    .where(and(eq(commands.organizationId,orgId),eq(commands.isLegacyImport,false),eq(appointments.isLegacyImport,true),isNotNull(appointments.legacyAppointmentId)));
  const legacyAppointments=new Set(linkedRows.map(r=>r.legacyAppointmentId));
  const candidateItemIds=plan.commands.flatMap(c=>c.items.map(i=>i.legacyItemId));
  const mappedItems=candidateItemIds.length?await db.select({legacyId:legacyEntityMappings.legacyId,metadata:legacyEntityMappings.legacyMetadata}).from(legacyEntityMappings).where(and(eq(legacyEntityMappings.organizationId,orgId),eq(legacyEntityMappings.sourceSystem,"appbeleza"),eq(legacyEntityMappings.entityType,"command_item"),ne(legacyEntityMappings.resolutionStatus,"rolled_back"),inArray(legacyEntityMappings.legacyId,candidateItemIds))):[];
  const liveItemIds=new Set(mappedItems.filter(m=>m.metadata.cutoverOperational===true).map(m=>m.legacyId));
  for(const c of plan.commands)if(c.items.some(i=>liveItemIds.has(i.legacyItemId)||(i.legacyAppointmentId&&legacyAppointments.has(i.legacyAppointmentId))))overlappingCodes.add(c.legacyCommandCode);
  const withoutCode=linkedRows.filter(r=>r.code===null);
  if(withoutCode.length){
    const customerIds=[...new Set(withoutCode.map(r=>r.customerId).filter((id):id is string=>Boolean(id)))];
    const customerMaps=customerIds.length?await db.select({id:legacyEntityMappings.targetEntityId,legacyId:legacyEntityMappings.legacyId}).from(legacyEntityMappings).where(and(eq(legacyEntityMappings.organizationId,orgId),eq(legacyEntityMappings.sourceSystem,"appbeleza"),eq(legacyEntityMappings.entityType,"customer_profile"),ne(legacyEntityMappings.resolutionStatus,"rolled_back"),inArray(legacyEntityMappings.targetEntityId,customerIds))):[];
    for(const c of plan.commands){
      // If the legacy payload is missing item appointment IDs, there is no
      // reliable way to distinguish the same customer/day mirrored sale.
      if(c.items.length>0&&c.items.every(i=>i.legacyAppointmentId))continue;
      if(withoutCode.some(r=>{
        const localDate=utcToZonedDateMinute(r.startsAt,r.timezone).dateIso;
        const candidateDate=utcToZonedDateMinute(new Date(c.openedAtUtc),r.timezone).dateIso;
        return localDate===candidateDate&&(!c.legacyCustomerId||customerMaps.some(m=>m.id===r.customerId&&m.legacyId===c.legacyCustomerId));
      }))overlappingCodes.add(c.legacyCommandCode);
    }
  }
  if(overlappingCodes.size)throw new DomainError("CONFLICT",`Delta histórico cruza ${overlappingCodes.size} comanda(s) registrada(s) na virada operacional. Exclua e concilie estes registros separadamente; nenhuma cobrança histórica foi adicionada.`);
}

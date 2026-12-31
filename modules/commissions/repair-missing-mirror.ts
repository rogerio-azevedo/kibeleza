import "server-only";
import { createHash } from "node:crypto";
import { and, asc, eq, gte, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Database } from "@/db";
import { appointments, auditEvents, commandItems, commandPayments, commands, commissionEntries,
  commissionRules, legacyEntityMappings, organizationCommissionSettings, tipPayoutEntries } from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { utcToZonedDateMinute } from "@/lib/time-slots";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { requireLocationAccess } from "@/modules/authorization/service";
import { computeCommandCommissionPlan } from "./engine";
import { handleCommandClosedCommissionsTx } from "./lifecycle";

const fields={
  expectedLegacyCommandCode:z.string().regex(/^\d+$/),
  expectedLegacyItemCode:z.string().regex(/^\d+$/),
  expectedDate:z.iso.date(),
  expectedCents:z.number().int().positive().max(100_000_000),
};
const request=z.discriminatedUnion("operation",[
  z.object({operation:z.literal("preview"),...fields}).strict(),
  z.object({operation:z.literal("apply"),...fields,previewDigest:z.string().regex(/^[a-f0-9]{64}$/),
    confirmation:z.literal("RECUPERAR_COMISSAO"),reason:z.string().trim().min(5).max(300)}).strict(),
]);
type Input=z.infer<typeof request>;
type Tx=Parameters<Parameters<Database["transaction"]>[0]>[0];
type Scope={organizationId:string;locationId:string;locationTimezone:string};

const reject=(message:string):never=>{throw new DomainError("CONFLICT",message)};

async function inspect(tx:Tx,scope:Scope,commandId:string,input:Input,lock:boolean,actorId:string){
  const tenant=and(eq(commands.organizationId,scope.organizationId),eq(commands.locationId,scope.locationId),eq(commands.id,commandId));
  const commandQuery=tx.select().from(commands).where(tenant).limit(1);
  const [cmd]=await(lock?commandQuery.for("update"):commandQuery);
  if(!cmd) return reject("Comanda não encontrada nesta unidade.");
  if(cmd.legacyCommandCode!==input.expectedLegacyCommandCode||cmd.isLegacyImport||cmd.commandKind!=="customer"||cmd.originType!=="appointment"||
    cmd.status!=="closed"||cmd.financialStatus==="refunded"||!cmd.closedAt||!cmd.checkoutIdempotencyKey)
    return reject("Somente comanda operacional espelhada, fechada e não estornada é elegível.");
  const date=utcToZonedDateMinute(cmd.closedAt,scope.locationTimezone).dateIso;
  if(date!==input.expectedDate)return reject("Data de fechamento divergente.");

  // Um único serviço ativo e nenhuma outra apuração: evita reprocessar folha
  // anterior, taxa de outro profissional, gorjeta ou pacote.
  const itemQuery=tx.select().from(commandItems).where(and(eq(commandItems.organizationId,scope.organizationId),
    eq(commandItems.locationId,scope.locationId),eq(commandItems.commandId,commandId),eq(commandItems.status,"active"))).orderBy(asc(commandItems.id));
  const items=await(lock?itemQuery.for("update"):itemQuery);
  if(items.length!==1)return reject("A recuperação restrita exige um único item ativo.");
  const item=items[0]!;
  if(item.itemType!=="service"||item.servicePerformed||!item.serviceId||!item.professionalProfileId||!item.appointmentId||
     !item.appointmentLinkActive||item.netAmountCents<=0||item.quantity!==1)return reject("Item não corresponde a serviço ativo não realizado, com vínculo explícito.");
  const apptQuery=tx.select().from(appointments).where(and(eq(appointments.organizationId,scope.organizationId),
    eq(appointments.locationId,scope.locationId),eq(appointments.id,item.appointmentId))).limit(1);
  const [appt]=await(lock?apptQuery.for("share"):apptQuery);
  if(!appt||appt.status!=="completed"||!appt.isLegacyImport||appt.legacyPackageRef||appt.legacyCommandCode!==input.expectedLegacyCommandCode||
     appt.legacyCommandItemId!==input.expectedLegacyItemCode||appt.professionalProfileId!==item.professionalProfileId||
     appt.serviceId!==item.serviceId||appt.customerProfileId!==cmd.customerProfileId||
     utcToZonedDateMinute(appt.startsAt,scope.locationTimezone).dateIso!==date)
    return reject("Agendamento concluído, identidade do serviço ou referência histórica não comprovados.");
  const mappingRows=await tx.select().from(legacyEntityMappings).where(and(eq(legacyEntityMappings.organizationId,scope.organizationId),
    eq(legacyEntityMappings.sourceSystem,"appbeleza"),or(
      and(eq(legacyEntityMappings.entityType,"command"),eq(legacyEntityMappings.legacyId,input.expectedLegacyCommandCode)),
      and(eq(legacyEntityMappings.entityType,"command_item"),eq(legacyEntityMappings.legacyId,input.expectedLegacyItemCode))
    )));
  const cmdMap=mappingRows.find(m=>m.entityType==="command"&&m.targetEntityId===cmd.id&&m.resolutionStatus==="active");
  const itemMap=mappingRows.find(m=>m.entityType==="command_item"&&m.targetEntityId===item.id&&m.resolutionStatus==="active");
  if(mappingRows.length!==2||!cmdMap||!itemMap||cmdMap.legacyMetadata.cutoverOperational!==true||itemMap.legacyMetadata.cutoverOperational!==true||
     !cmdMap.legacyMetadata.approvedSnapshotSha256||cmdMap.legacyMetadata.approvedSnapshotSha256!==itemMap.legacyMetadata.approvedSnapshotSha256)
    return reject("Espelhamento auditável da origem não comprovado.");
  const related=await tx.select({id:commissionEntries.id}).from(commissionEntries).where(and(eq(commissionEntries.organizationId,scope.organizationId),
    eq(commissionEntries.locationId,scope.locationId),eq(commissionEntries.commandId,cmd.id))).limit(1);
  const tips=await tx.select({id:tipPayoutEntries.id}).from(tipPayoutEntries).where(and(eq(tipPayoutEntries.organizationId,scope.organizationId),
    eq(tipPayoutEntries.locationId,scope.locationId),eq(tipPayoutEntries.commandId,cmd.id))).limit(1);
  if(related.length||tips.length)return reject("Comanda já possui apuração; recuperação não reprocessa lançamentos existentes.");
  const payments=await tx.select().from(commandPayments).where(and(eq(commandPayments.organizationId,scope.organizationId),
    eq(commandPayments.locationId,scope.locationId),eq(commandPayments.commandId,cmd.id),eq(commandPayments.status,"confirmed"))).orderBy(asc(commandPayments.id));
  if(!payments.length||payments.reduce((sum,p)=>sum+p.appliedAmountCents,0)!==cmd.netTotalCents)return reject("Pagamento confirmado original não confere.");
  const settingQuery=tx.select().from(organizationCommissionSettings).where(eq(organizationCommissionSettings.organizationId,scope.organizationId)).limit(1);
  const [setting]=await(lock?settingQuery.for("share"):settingQuery);
  if(!setting||setting.recognitionPolicy!=="on_close"||setting.updatedAt>cmd.closedAt)return reject("Política de comissão no fechamento não comprovada; requer conciliação manual.");
  const ruleQuery=tx.select().from(commissionRules).where(and(eq(commissionRules.organizationId,scope.organizationId),
    or(isNull(commissionRules.locationId),eq(commissionRules.locationId,scope.locationId)),
    or(isNull(commissionRules.serviceId),eq(commissionRules.serviceId,item.serviceId)),
    or(isNull(commissionRules.professionalProfileId),eq(commissionRules.professionalProfileId,item.professionalProfileId)),
    lte(commissionRules.effectiveFrom,date),or(isNull(commissionRules.effectiveUntil),gte(commissionRules.effectiveUntil,date)))).orderBy(asc(commissionRules.id));
  const rules=await(lock?ruleQuery.for("share"):ruleQuery);
  if(rules.some(r=>r.updatedAt>cmd.closedAt!))return reject("Regra pertinente alterada após fechamento; não é permitido calcular retroativamente.");
  const planned=computeCommandCommissionPlan({
    items:[{commandItemId:item.id,itemType:"service",servicePerformed:true,serviceId:item.serviceId,
      professionalProfileId:item.professionalProfileId,descriptionSnapshot:item.descriptionSnapshot,professionalNameSnapshot:item.professionalNameSnapshot,
      quantity:item.quantity,grossAmountCents:item.grossAmountCents,discountCents:item.discountCents,netAmountCents:item.netAmountCents}],
    globalDiscountCents:cmd.globalDiscountCents,totalPaymentFeesCents:payments.reduce((sum,p)=>sum+p.feeAmountCents,0),
    locationId:scope.locationId,occurredDateIso:date,defaultCalculationBase:setting.calculationBase,recognitionPolicy:"on_close",
    settledNumerator:0,settledDenominator:cmd.netTotalCents,allReceivablesSettled:false,rules,
  }).commissions[0];
  const rule=rules.find(r=>r.id===planned?.ruleId);
  if(!planned||!rule||planned.unconfigured||planned.commissionCents!==input.expectedCents||planned.dueCents!==input.expectedCents)
    return reject("Valor ou regra original não coincide com a comissão esperada.");
  const previewDigest=createHash("sha256").update(JSON.stringify({v:1,scope,actorId,cmd:cmd.id,version:cmd.version,closedAt:cmd.closedAt,
    item:item.id,itemUpdatedAt:item.updatedAt,appt:appt.id,apptVersion:appt.version,input:{command:input.expectedLegacyCommandCode,item:input.expectedLegacyItemCode,date:input.expectedDate,cents:input.expectedCents},
    rule:rule.id,ruleVersion:rule.version,settingVersion:setting.version,payments:payments.map(p=>[p.id,p.appliedAmountCents,p.feeAmountCents]),
    planned,source:cmdMap.legacyMetadata.approvedSnapshotSha256})).digest("hex");
  return {cmd,item,date,rule,planned,previewDigest};
}

/** Explicit single-command repair, never a bulk recalculation and never a second checkout. */
export async function repairMissingMirrorCommission(params:{actor:AuthenticatedActor;organizationSlug:string;locationSlug:string;commandId:string;input:unknown}){
  const scope=await requireLocationAccess({userId:params.actor.userId,organizationSlug:params.organizationSlug,locationSlug:params.locationSlug,requiredPermission:"commissions:adjust"});
  if(!scope.permissions.includes("commissions:view_all")||!scope.permissions.includes("commands:manage"))throw new DomainError("FORBIDDEN","Recuperação exige gestão de comissões e comandas.");
  const parsed=request.safeParse(params.input),id=z.uuid().safeParse(params.commandId);
  if(!parsed.success||!id.success)throw new DomainError("VALIDATION_ERROR","Dados da recuperação inválidos.");
  const input=parsed.data,db=getDb(),ctx={organizationId:scope.organizationId,locationId:scope.locationId,locationTimezone:scope.locationTimezone};
  if(input.operation==="preview"){
    return db.transaction(async tx=>{
      const p=await inspect(tx,ctx,id.data,input,false,params.actor.userId);
      return {status:"preview" as const,previewDigest:p.previewDigest,commissionCents:p.planned.commissionCents,ruleId:p.rule.id,ruleVersion:p.rule.version,occurredDate:p.date,commandItemId:p.item.id};
    },{isolationLevel:"repeatable read",accessMode:"read only"});
  }
  try{return await db.transaction(async tx=>{
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"commission-mirror-repair:"+id.data},0))`);
    const [prior]=await tx.select({metadata:auditEvents.metadata}).from(auditEvents).where(and(eq(auditEvents.organizationId,scope.organizationId),eq(auditEvents.locationId,scope.locationId),
      eq(auditEvents.actorUserId,params.actor.userId),eq(auditEvents.action,"commission.repaired_missing_mirror"),eq(auditEvents.targetId,id.data),
      sql`${auditEvents.metadata}->>'previewDigest'=${input.previewDigest}`)).limit(1);
    if(prior){
      if(prior.metadata.expectedCents!==input.expectedCents||prior.metadata.sourceCommand!==input.expectedLegacyCommandCode||prior.metadata.sourceItem!==input.expectedLegacyItemCode||prior.metadata.occurredDate!==input.expectedDate)
        return reject("Comprovante anterior não corresponde aos dados informados.");
      return {status:"already_applied" as const,commissionCents:input.expectedCents};
    }
    const p=await inspect(tx,ctx,id.data,input,true,params.actor.userId);
    if(p.previewDigest!==input.previewDigest)return reject("Dados mudaram; gere nova prévia.");
    const updated=await tx.update(commandItems).set({servicePerformed:true,updatedByUserId:params.actor.userId,updatedAt:new Date()})
      .where(and(eq(commandItems.organizationId,scope.organizationId),eq(commandItems.locationId,scope.locationId),eq(commandItems.id,p.item.id),eq(commandItems.servicePerformed,false))).returning({id:commandItems.id});
    if(updated.length!==1)return reject("Item alterado durante recuperação.");
    // Reuse somente o hook de apuração, com data exata do fechamento verificada.
    // Não chamar checkout, pagamento, estoque, receivables ou fiscal.
    await handleCommandClosedCommissionsTx({tx,...ctx,commandId:p.cmd.id,actorUserId:params.actor.userId,closedAt:p.cmd.closedAt!,
      closedDateIso:p.date,allPaymentsImmediate:false,settledRatioNumerator:0,settledRatioDenominator:p.cmd.netTotalCents});
    const entries=await tx.select().from(commissionEntries).where(and(eq(commissionEntries.organizationId,scope.organizationId),
      eq(commissionEntries.locationId,scope.locationId),eq(commissionEntries.commandId,p.cmd.id)));
    if(entries.length!==1||entries[0]!.commandItemId!==p.item.id||entries[0]!.status!=="due"||entries[0]!.commissionCents!==input.expectedCents||
       entries[0]!.dueCents!==input.expectedCents||entries[0]!.ruleId!==p.rule.id)return reject("Apuração gerada diverge da prévia; nenhuma alteração gravada.");
    await tx.insert(auditEvents).values({organizationId:scope.organizationId,locationId:scope.locationId,actorUserId:params.actor.userId,
      action:"commission.repaired_missing_mirror",targetType:"command",targetId:p.cmd.id,outcome:"succeeded",
      metadata:{previewDigest:p.previewDigest,sourceCommand:input.expectedLegacyCommandCode,sourceItem:input.expectedLegacyItemCode,
        expectedCents:input.expectedCents,occurredDate:p.date,reason:input.reason,commandItemId:p.item.id,
        commissionEntryId:entries[0]!.id,ruleId:p.rule.id,ruleVersion:p.rule.version,beforeServicePerformed:false,afterServicePerformed:true}});
    return {status:"applied" as const,commissionCents:input.expectedCents};
  },{isolationLevel:"serializable"})}catch(error){
    const code=(error as {code?:string;cause?:{code?:string}}).cause?.code??(error as {code?:string}).code;
    if(code==="40001"||code==="40P01")return reject("Operação concorrente; confirme o estado ou gere nova prévia.");
    throw error;
  }
}

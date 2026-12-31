import "server-only";
import {and,eq,sql} from "drizzle-orm";
import {z} from "zod";
import type {Database} from "@/db";
import * as s from "@/db/schema";
import {DomainError} from "@/lib/errors";
import {isValidIsoDateString,utcToZonedDateMinute} from "@/lib/time-slots";

export type PackageTx=Parameters<Parameters<Database["transaction"]>[0]>[0];
export type PackageScope={organizationId:string;locationId:string;actorUserId:string};
const scopeSchema=z.object({organizationId:z.uuid(),locationId:z.uuid(),actorUserId:z.string().trim().min(1)});
const id=z.uuid(),reason=z.string().trim().min(8).max(600),key=z.string().trim().min(8).max(128);
const fail=(message:string):never=>{throw new DomainError("CONFLICT",message);};
function gate(value:unknown,message:string):asserts value{if(!value)fail(message);}

/** No HTTP route or checkout calls this module yet. Default is OFF; one exact scope
 * must be explicitly configured after the checkout/commission/fiscal contract is approved. */
export function packageRedemptionPilotEnabled(scope:Pick<PackageScope,"organizationId"|"locationId">){
  return process.env.KB_PACKAGE_REDEMPTION_PILOT==="on"&&process.env.KB_PACKAGE_REDEMPTION_SCOPE===`${scope.organizationId}:${scope.locationId}`;
}
export function assertPackagePilot(scope:PackageScope){scopeSchema.parse(scope);gate(packageRedemptionPilotEnabled(scope),"Piloto de resgate de pacotes desativado nesta unidade.");}
export async function requirePackageActorTx(tx:PackageTx,scope:PackageScope,permission:"services:manage"|"commands:close"|"commands:cancel"|"commands:refund",management=false){
  // Conservative first pilot: active unit membership + built-in role with the actual
  // permission. No org-only access, no superadmin shortcut, no custom-profile expansion.
  const r=await tx.execute<{timezone:string}>(sql`
    select l.timezone from organizations o
    join locations l on l.organization_id=o.id and l.id=${scope.locationId} and l.status='active'
    join memberships m on m.organization_id=o.id and m.location_id=l.id and m.scope_type='location' and m.status='active' and m.user_id=${scope.actorUserId}
    join role_assignments a on a.membership_id=m.id and a.organization_id=o.id and a.location_id=l.id and a.status='active'
    join role_permissions p on p.role_code=a.role_code and p.permission_code=${permission}
    where o.id=${scope.organizationId} and o.status='active'
      ${management?sql`and a.role_code in ('proprietario','gestor')`:sql``}
    limit 1`);
  gate(r.rows[0],"Ator sem autorização explícita nesta unidade.");
  return r.rows[0].timezone;
}
async function audit(tx:PackageTx,scope:PackageScope,action:string,targetId:string,metadata:Record<string,string|number|boolean|null>){
  await tx.insert(s.auditEvents).values({organizationId:scope.organizationId,locationId:scope.locationId,actorUserId:scope.actorUserId,action,targetType:"package_session",targetId,outcome:"succeeded",metadata});
}
export async function lockPackageBalanceTx(tx:PackageTx,scope:PackageScope,balanceId:string){
  const [b]=await tx.select().from(s.legacyPackageBalances).where(and(eq(s.legacyPackageBalances.organizationId,scope.organizationId),eq(s.legacyPackageBalances.locationId,scope.locationId),eq(s.legacyPackageBalances.id,balanceId))).for("update");
  gate(b,"Saldo de pacote não encontrado nesta unidade.");
  return b;
}
async function contractLimits(tx:PackageTx,scope:PackageScope,b:{id:string;remainingSessions:number}){
  const [row]=await tx.execute<{opening:number;lines:typeof s.packagePaidAllocations.$inferSelect["lines"]}>(sql`select a.total_sessions-a.historical_used_sessions opening,a.lines from package_paid_allocations a join package_contract_openings o on o.allocation_id=a.id and o.organization_id=a.organization_id and o.location_id=a.location_id where a.organization_id=${scope.organizationId} and a.location_id=${scope.locationId} and a.balance_id=${b.id} order by a.version desc limit 1`).then(r=>r.rows);
  return {opening:row?.opening??b.remainingSessions,lines:row?.lines};
}
async function availability(tx:PackageTx,scope:PackageScope,b:{id:string;remainingSessions:number}){
  const {opening}=await contractLimits(tx,scope,b);
  const [total]=await tx.select({used:sql<number>`coalesce(sum(case when ${s.packageSessionLedger.eventType}='redeem' then ${s.packageSessionLedger.sessions} else -${s.packageSessionLedger.sessions} end),0)::int`}).from(s.packageSessionLedger).where(and(eq(s.packageSessionLedger.organizationId,scope.organizationId),eq(s.packageSessionLedger.locationId,scope.locationId),eq(s.packageSessionLedger.balanceId,b.id)));
  const used=total?.used??0;
  gate(used>=0&&used<=opening,"Saldo de sessões inconsistente; revisão obrigatória.");
  return opening-used;
}
function expiryAllowed(b:{expiryStatus:string;expiryDate:string|null},policy:"source_reported"|"explicit_no_expiry",date:string){
  gate(b.expiryStatus!=="review_required","Validade histórica exige revisão; não consumir.");
  if(b.expiryStatus==="reported"){
    gate(policy==="source_reported"&&b.expiryDate&&isValidIsoDateString(b.expiryDate)&&date<=b.expiryDate,"Pacote expirado ou validade divergente.");
  }else{
    gate(b.expiryStatus==="not_reported"&&policy==="explicit_no_expiry"&&b.expiryDate===null,"Ausência de validade exige aprovação explícita de não expiração.");
  }
}

const eligibilityInput=z.object({balanceId:id,serviceId:id,serviceUnits:z.number().int().min(1).max(100),sessionsPerRedemption:z.number().int().min(1).max(100),expiryPolicy:z.enum(["source_reported","explicit_no_expiry"]),compositionEvidence:reason,balanceEvidence:reason});
/** Management must verify actual composition and actual sale; no auto-match by name. */
export async function approvePackageEligibilityTx(tx:PackageTx,scope:PackageScope,raw:z.infer<typeof eligibilityInput>){
  assertPackagePilot(scope);const timezone=await requirePackageActorTx(tx,scope,"services:manage",true),input=eligibilityInput.parse(raw);
  const b=await lockPackageBalanceTx(tx,scope,input.balanceId);
  expiryAllowed(b,input.expiryPolicy,utcToZonedDateMinute(new Date(),timezone).dateIso);
  const [catalog]=await tx.select().from(s.legacyPackageCatalog).where(and(eq(s.legacyPackageCatalog.organizationId,scope.organizationId),eq(s.legacyPackageCatalog.locationId,scope.locationId),eq(s.legacyPackageCatalog.id,b.catalogId))).for("update");
  gate(catalog?.kind==="package","Combo não representa saldo resgatável.");
  const [svc]=await tx.select({id:s.services.id}).from(s.services).where(and(eq(s.services.organizationId,scope.organizationId),eq(s.services.id,input.serviceId),eq(s.services.status,"active")));
  const [customer]=await tx.select({id:s.customerProfiles.id}).from(s.customerProfiles).where(and(eq(s.customerProfiles.organizationId,scope.organizationId),eq(s.customerProfiles.id,b.customerProfileId),eq(s.customerProfiles.status,"active")));
  gate(svc&&customer,"Cliente/serviço não ativos no salão.");
  let [c]=await tx.select().from(s.packageServiceCompositions).where(and(eq(s.packageServiceCompositions.organizationId,scope.organizationId),eq(s.packageServiceCompositions.locationId,scope.locationId),eq(s.packageServiceCompositions.catalogId,b.catalogId),eq(s.packageServiceCompositions.serviceId,input.serviceId)));
  if(c)gate(c.serviceUnits===input.serviceUnits&&c.sessionsPerRedemption===input.sessionsPerRedemption,"Composição histórica diferente; exige revisão, não sobrescreva.");
  else{
    [c]=await tx.insert(s.packageServiceCompositions).values({organizationId:scope.organizationId,locationId:scope.locationId,catalogId:b.catalogId,serviceId:input.serviceId,serviceUnits:input.serviceUnits,sessionsPerRedemption:input.sessionsPerRedemption,evidence:input.compositionEvidence,approvedByUserId:scope.actorUserId}).returning();
    gate(c,"Composição não gravada.");
    await audit(tx,scope,"package.composition.approved",c.id,{catalogId:b.catalogId,serviceId:input.serviceId,serviceUnits:c.serviceUnits,sessions:c.sessionsPerRedemption});
  }
  const existing=await tx.select().from(s.packageBalanceEligibilities).where(and(eq(s.packageBalanceEligibilities.organizationId,scope.organizationId),eq(s.packageBalanceEligibilities.locationId,scope.locationId),eq(s.packageBalanceEligibilities.balanceId,b.id),eq(s.packageBalanceEligibilities.serviceId,input.serviceId)));
  const active=existing.find(e=>!e.revokedAt);
  if(active){
    gate(active.compositionId===c.id&&active.expiryPolicy===input.expiryPolicy,"Elegibilidade existente divergente.");
    return active;
  }
  const [e]=await tx.insert(s.packageBalanceEligibilities).values({organizationId:scope.organizationId,locationId:scope.locationId,balanceId:b.id,catalogId:b.catalogId,customerProfileId:b.customerProfileId,compositionId:c.id,serviceId:c.serviceId,expiryPolicy:input.expiryPolicy,evidence:input.balanceEvidence,approvedByUserId:scope.actorUserId}).returning();
  gate(e,"Elegibilidade não gravada.");
  await audit(tx,scope,"package.balance.eligibility_approved",e.id,{balanceId:b.id,compositionId:c.id,expiryPolicy:e.expiryPolicy});
  return e;
}
export async function revokePackageEligibilityTx(tx:PackageTx,scope:PackageScope,eligibilityId:string,why:string){
  assertPackagePilot(scope);await requirePackageActorTx(tx,scope,"services:manage",true);id.parse(eligibilityId);const memo=reason.parse(why);
  const [prior]=await tx.select().from(s.packageBalanceEligibilities).where(and(eq(s.packageBalanceEligibilities.organizationId,scope.organizationId),eq(s.packageBalanceEligibilities.locationId,scope.locationId),eq(s.packageBalanceEligibilities.id,eligibilityId)));
  gate(prior,"Elegibilidade não encontrada.");
  await lockPackageBalanceTx(tx,scope,prior.balanceId);
  const [e]=await tx.select().from(s.packageBalanceEligibilities).where(eq(s.packageBalanceEligibilities.id,prior.id)).for("update");
  gate(e,"Elegibilidade não encontrada.");
  if(e.revokedAt)return e;
  const [revoked]=await tx.update(s.packageBalanceEligibilities).set({revokedAt:new Date(),revokedByUserId:scope.actorUserId,revocationReason:memo}).where(eq(s.packageBalanceEligibilities.id,e.id)).returning();
  gate(revoked,"Revogação não gravada.");
  await audit(tx,scope,"package.balance.eligibility_revoked",e.id,{balanceId:e.balanceId,reason:memo});
  return revoked;
}
async function lockCommandItem(tx:PackageTx,scope:PackageScope,commandId:string,itemId:string){
  const [command]=await tx.select().from(s.commands).where(and(eq(s.commands.organizationId,scope.organizationId),eq(s.commands.locationId,scope.locationId),eq(s.commands.id,commandId))).for("update");
  gate(command&&command.commandKind==="customer"&&!command.isLegacyImport&&command.legacyCommandCode===null&&command.customerProfileId,"Comanda operacional de cliente não encontrada.");
  const [item]=await tx.select().from(s.commandItems).where(and(eq(s.commandItems.organizationId,scope.organizationId),eq(s.commandItems.locationId,scope.locationId),eq(s.commandItems.commandId,commandId),eq(s.commandItems.id,itemId))).for("update");
  gate(item?.itemType==="service"&&item.serviceId,"Item de serviço desta comanda não encontrado.");
  return {command,item};
}
async function existingKey(tx:PackageTx,scope:PackageScope,k:string){
  const [prior]=await tx.select().from(s.packageSessionLedger).where(and(eq(s.packageSessionLedger.organizationId,scope.organizationId),eq(s.packageSessionLedger.idempotencyKey,k)));
  return prior;
}
async function reversalFor(tx:PackageTx,scope:PackageScope,eventId:string){
  const [r]=await tx.select().from(s.packageSessionLedger).where(and(eq(s.packageSessionLedger.organizationId,scope.organizationId),eq(s.packageSessionLedger.locationId,scope.locationId),eq(s.packageSessionLedger.reversalOfId,eventId)));
  return r;
}
const redeemInput=z.object({commandId:id,commandItemId:id,eligibilityId:id,idempotencyKey:key,reason,expectedLegacyPackageRef:z.string().max(120).nullable().optional()});
/** Future checkout-only transaction participant. Never call as an independent post-checkout action.
 * Caller must first stage covered service as zero-payable, not as generic cash credit/discount.
 * No app route invokes this yet, and this function never changes command totals or settlements. */
export async function redeemPackageSessionTx(tx:PackageTx,scope:PackageScope,raw:z.infer<typeof redeemInput>){
  assertPackagePilot(scope);const timezone=await requirePackageActorTx(tx,scope,"commands:close"),input=redeemInput.parse(raw);
  const {command,item}=await lockCommandItem(tx,scope,input.commandId,input.commandItemId);
  const [selection]=await tx.select().from(s.packageBalanceEligibilities).where(and(eq(s.packageBalanceEligibilities.organizationId,scope.organizationId),eq(s.packageBalanceEligibilities.locationId,scope.locationId),eq(s.packageBalanceEligibilities.id,input.eligibilityId)));
  gate(selection&&selection.customerProfileId===command.customerProfileId&&selection.serviceId===item.serviceId,"Seleção de pacote não corresponde ao cliente/serviço.");
  const b=await lockPackageBalanceTx(tx,scope,selection.balanceId);
  const existing=await existingKey(tx,scope,input.idempotencyKey);
  if(existing){
    gate(existing.eventType==="redeem"&&existing.locationId===scope.locationId&&existing.commandId===command.id&&existing.commandItemId===item.id&&existing.eligibilityId===selection.id&&existing.actorUserId===scope.actorUserId&&existing.reason===input.reason,"Chave de idempotência pertence a outra operação.");
    const reversed=await reversalFor(tx,scope,existing.id);
    return {status:reversed?"already_reversed" as const:"already_redeemed" as const,eventId:existing.id,sessions:existing.sessions,availableSessions:await availability(tx,scope,b)};
  }
  const [priorForItem]=await tx.select({id:s.packageSessionLedger.id}).from(s.packageSessionLedger).where(and(eq(s.packageSessionLedger.organizationId,scope.organizationId),eq(s.packageSessionLedger.commandItemId,item.id),eq(s.packageSessionLedger.eventType,"redeem")));
  gate(!priorForItem,"Item já teve resgate; não consumir novamente, mesmo após estorno.");
  const [e]=await tx.select().from(s.packageBalanceEligibilities).where(eq(s.packageBalanceEligibilities.id,selection.id)).for("update");
  gate(e&&!e.revokedAt,"Elegibilidade revogada ou inexistente.");
  const [c]=await tx.select().from(s.packageServiceCompositions).where(and(eq(s.packageServiceCompositions.id,e.compositionId),eq(s.packageServiceCompositions.organizationId,scope.organizationId),eq(s.packageServiceCompositions.locationId,scope.locationId)));
  gate(c&&c.serviceId===item.serviceId&&c.catalogId===b.catalogId&&b.customerProfileId===command.customerProfileId,"Composição ou titular não corresponde ao item.");
  const [catalog]=await tx.select({kind:s.legacyPackageCatalog.kind}).from(s.legacyPackageCatalog).where(and(eq(s.legacyPackageCatalog.organizationId,scope.organizationId),eq(s.legacyPackageCatalog.locationId,scope.locationId),eq(s.legacyPackageCatalog.id,b.catalogId)));
  const [svc]=await tx.select({id:s.services.id}).from(s.services).where(and(eq(s.services.organizationId,scope.organizationId),eq(s.services.id,c.serviceId),eq(s.services.status,"active")));
  const [customer]=await tx.select({id:s.customerProfiles.id}).from(s.customerProfiles).where(and(eq(s.customerProfiles.organizationId,scope.organizationId),eq(s.customerProfiles.id,b.customerProfileId),eq(s.customerProfiles.status,"active")));
  gate(catalog?.kind==="package"&&svc&&customer,"Pacote, cliente ou serviço não elegíveis.");
  gate((command.status==="open"||command.status==="ready_for_payment")&&command.financialStatus==="pending","Comanda finalizada ou em estado financeiro incompatível.");
  gate(item.status==="active"&&item.servicePerformed&&item.unitPriceCents===0&&item.grossAmountCents===0&&item.discountCents===0&&item.netAmountCents===0,"Item deve ser serviço realizado, explicitamente coberto, sem cobrança nem desconto genérico.");
  if(item.appointmentId){
    const [a]=await tx.select().from(s.appointments).where(and(eq(s.appointments.organizationId,scope.organizationId),eq(s.appointments.locationId,scope.locationId),eq(s.appointments.id,item.appointmentId))).for("update");
    gate(a&&a.customerProfileId===command.customerProfileId&&a.serviceId===item.serviceId&&a.status!=="cancelled"&&a.status!=="no_show"&&item.appointmentLinkActive,"Agendamento não corresponde ao item ou está cancelado.");
    // Marker "pacote_legado" is generic, not a sale. A specific marker's source
    // may be an ID of a sale, catalogue or even a name: matching strings is NOT proof.
    // Until typed, independently verified association exists, any specific marker is held.
    gate(!a.isLegacyImport||!!a.legacyPackageRef,"Agenda legada sem marcador explícito precisa de conciliação gerencial.");
    if(a.legacyPackageRef)gate(input.expectedLegacyPackageRef===a.legacyPackageRef&&a.legacyPackageRef==="pacote_legado","Referência de pacote da agenda não foi confirmada como marca genérica; concilie o ID específico.");
    else gate(!input.expectedLegacyPackageRef,"Referência de pacote não existe neste agendamento.");
  }else gate(!input.expectedLegacyPackageRef,"Referência de agenda sem agendamento.");
  expiryAllowed(b,e.expiryPolicy,utcToZonedDateMinute(new Date(),timezone).dateIso);
  gate(item.quantity%c.serviceUnits===0,"Quantidade do item não corresponde à composição de sessões.");
  const sessions=item.quantity/c.serviceUnits*c.sessionsPerRedemption,available=await availability(tx,scope,b);
  gate(sessions>0&&sessions<=available,"Saldo de sessões insuficiente.");
  const limits=await contractLimits(tx,scope,b);
  if(limits.lines){
    const line=limits.lines.find(l=>l.serviceId===c.serviceId);
    gate(line&&line.commissionRateBps!==null,"Serviço ou comissão contratual pendente.");
    const used=(await tx.execute<{n:number}>(sql`select coalesce(sum(case when event_type='redeem' then sessions else -sessions end),0)::int n from package_session_ledger where organization_id=${scope.organizationId} and location_id=${scope.locationId} and balance_id=${b.id} and service_id=${c.serviceId}`)).rows[0]?.n??0;
    gate(used>=0&&used+sessions<=line.totalSessions-line.historicalUsedSessions,"Saldo contratual deste serviço insuficiente.");
  }
  const [event]=await tx.insert(s.packageSessionLedger).values({organizationId:scope.organizationId,locationId:scope.locationId,balanceId:b.id,catalogId:b.catalogId,customerProfileId:b.customerProfileId,compositionId:c.id,eligibilityId:e.id,serviceId:c.serviceId,commandId:command.id,commandItemId:item.id,eventType:"redeem",itemQuantity:item.quantity,serviceUnitsSnapshot:c.serviceUnits,sessionsPerRedemptionSnapshot:c.sessionsPerRedemption,sessions,idempotencyKey:input.idempotencyKey,actorUserId:scope.actorUserId,reason:input.reason}).returning();
  gate(event,"Resgate não gravado.");
  await audit(tx,scope,"package.session.redeemed",event.id,{balanceId:b.id,commandId:command.id,commandItemId:item.id,serviceId:c.serviceId,sessions,legacyPackageMarker:input.expectedLegacyPackageRef??null});
  return {status:"redeemed" as const,eventId:event.id,sessions,availableSessions:available-sessions};
}
const reverseInput=z.object({redemptionId:id,idempotencyKey:key,reason});
/** Future cancellation/refund transaction participant. No financial reversal is performed here. */
export async function reversePackageSessionTx(tx:PackageTx,scope:PackageScope,raw:z.infer<typeof reverseInput>){
  assertPackagePilot(scope);const input=reverseInput.parse(raw);
  const [original]=await tx.select().from(s.packageSessionLedger).where(and(eq(s.packageSessionLedger.organizationId,scope.organizationId),eq(s.packageSessionLedger.locationId,scope.locationId),eq(s.packageSessionLedger.id,input.redemptionId),eq(s.packageSessionLedger.eventType,"redeem")));
  gate(original,"Resgate original não encontrado.");
  const {command,item}=await lockCommandItem(tx,scope,original.commandId,original.commandItemId);
  await requirePackageActorTx(tx,scope,command.status==="closed"?"commands:refund":"commands:cancel",true);
  const b=await lockPackageBalanceTx(tx,scope,original.balanceId);
  const prior=await existingKey(tx,scope,input.idempotencyKey);
  if(prior){
    gate(prior.eventType==="reverse"&&prior.reversalOfId===original.id&&prior.locationId===scope.locationId&&prior.actorUserId===scope.actorUserId&&prior.reason===input.reason,"Chave pertence a outro estorno.");
    return {status:"already_reversed" as const,eventId:prior.id,sessions:prior.sessions,availableSessions:await availability(tx,scope,b)};
  }
  gate(!await reversalFor(tx,scope,original.id),"Resgate já estornado; nenhuma nova sessão.");
  // Restoration only after explicit operational non-performance and status change.
  // For a closed command, external refund/fiscal/commission approval must happen first.
  gate(!item.servicePerformed&&((item.status==="removed"&&(command.status==="open"||command.status==="ready_for_payment"))||command.status==="cancelled"||(command.status==="closed"&&command.financialStatus==="refunded")),"Estorno exige serviço não realizado e cancelamento/remoção ou reembolso já confirmado.");
  const available=await availability(tx,scope,b);
  gate(available+original.sessions<=(await contractLimits(tx,scope,b)).opening,"Estorno excede saldo original.");
  const {id:_,occurredAt:__,actorUserId:___,idempotencyKey:____,reason:_____,eventType:______,reversalOfId:_______,...snapshot}=original;void _;void __;void ___;void ____;void _____;void ______;void _______;
  const [r]=await tx.insert(s.packageSessionLedger).values({...snapshot,eventType:"reverse",reversalOfId:original.id,idempotencyKey:input.idempotencyKey,actorUserId:scope.actorUserId,reason:input.reason}).returning();
  gate(r,"Estorno não gravado.");
  await audit(tx,scope,"package.session.reversed",r.id,{redemptionId:original.id,balanceId:b.id,commandId:command.id,commandItemId:item.id,sessions:original.sessions});
  return {status:"reversed" as const,eventId:r.id,sessions:r.sessions,availableSessions:available+r.sessions};
}

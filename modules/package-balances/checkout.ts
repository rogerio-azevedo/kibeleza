import "server-only";
import crypto from "node:crypto";
import {and,eq} from "drizzle-orm";
import {z} from "zod";
import * as s from "@/db/schema";
import {DomainError} from "@/lib/errors";
import {computeCommandTotals} from "@/lib/money";
import {assertPackagePilot,lockPackageBalanceTx,redeemPackageSessionTx,reversePackageSessionTx,requirePackageActorTx,type PackageTx,type PackageScope} from "./redemption-core";
import {readPackageAppointmentApproval} from "./operational-service";
import {recordPackageCommissionTx} from "./paid-allocation";

export const packageSelectionsSchema=z.array(z.object({commandItemId:z.uuid(),eligibilityId:z.uuid(),expectedItemQuantity:z.number().int().min(1).max(100),expectedLegacyPackageRef:z.string().max(120).nullable().optional(),reason:z.string().trim().min(8).max(240)}).strict()).max(100);
export const packageReversalsSchema=z.array(z.object({redemptionId:z.uuid(),confirmServiceNotPerformed:z.literal(true)}).strict()).max(100);
type Selection=z.infer<typeof packageSelectionsSchema>[number];
type Reversal=z.infer<typeof packageReversalsSchema>[number];
const key=(prefix:string,...v:string[])=>prefix+":"+crypto.createHash("sha256").update(v.join("\n")).digest("hex");
function gate(ok:unknown,msg:string):asserts ok{if(!ok)throw new DomainError("CONFLICT",msg);}
type Cmd=typeof s.commands.$inferSelect;

export async function packageReceiptSelectionsTx(tx:PackageTx,scope:PackageScope,commandId:string){
  return tx.select().from(s.packageSessionLedger).where(and(eq(s.packageSessionLedger.organizationId,scope.organizationId),eq(s.packageSessionLedger.locationId,scope.locationId),eq(s.packageSessionLedger.commandId,commandId),eq(s.packageSessionLedger.eventType,"redeem")));
}
export async function verifyPackageCheckoutRetryTx(tx:PackageTx,scope:PackageScope,command:Cmd,selections:Selection[],checkoutKey:string,expectedPayableCents?:number){
  const prior=await packageReceiptSelectionsTx(tx,scope,command.id);
  if(!prior.length&&!selections.length)return;
  gate(prior.length===selections.length&&expectedPayableCents===command.netTotalCents&&prior.every(r=>selections.some(x=>x.commandItemId===r.commandItemId&&x.eligibilityId===r.eligibilityId&&x.expectedItemQuantity===r.itemQuantity&&x.reason===r.reason&&r.idempotencyKey===key("pkg",checkoutKey,r.commandItemId))),"Retry diverge das sessões da comanda.");
  const values=await tx.select({redemptionId:s.packageSessionValueSnapshots.redemptionId}).from(s.packageSessionValueSnapshots).where(and(eq(s.packageSessionValueSnapshots.organizationId,scope.organizationId),eq(s.packageSessionValueSnapshots.locationId,scope.locationId),eq(s.packageSessionValueSnapshots.commandId,command.id)));
  gate(values.length===prior.length&&prior.every(r=>values.some(v=>v.redemptionId===r.id)),"Lote de resgate sem base financeira completa.");
}
/** Call only after locking command and verifying optimistic version. The
 * enclosing checkout transaction commits or rolls back every session and commission. */
export async function applyPackageCheckoutTx(tx:PackageTx,scope:PackageScope,command:Cmd,selections:Selection[],checkoutKey:string|undefined,expectedPayableCents:number|undefined,closedDateIso:string,now:Date){
  const prior=await packageReceiptSelectionsTx(tx,scope,command.id);
  gate(prior.length===0,"Comanda com resgate prévio fora do fechamento; revisão obrigatória.");
  // A legacy package marker MUST NOT ever fall through to normal paid checkout.
  // Even if the pilot was disabled after opening, block until reviewed.
  const linked=await tx.select({a:s.appointments,itemId:s.commandItems.id,itemStatus:s.commandItems.status}).from(s.commandItems).innerJoin(s.appointments,and(eq(s.appointments.organizationId,s.commandItems.organizationId),eq(s.appointments.id,s.commandItems.appointmentId))).where(and(eq(s.commandItems.organizationId,scope.organizationId),eq(s.commandItems.locationId,scope.locationId),eq(s.commandItems.commandId,command.id)));
  const [loc]=await tx.select({timezone:s.locations.timezone}).from(s.locations).where(and(eq(s.locations.organizationId,scope.organizationId),eq(s.locations.id,scope.locationId)));
  for(const {a,itemId,itemStatus} of linked){
    if(!a.legacyPackageRef)continue;
    const approval=loc&&await readPackageAppointmentApproval(tx,{...scope,locationTimezone:loc.timezone},a);
    gate(itemStatus==="active"&&approval&&selections.some(sel=>sel.commandItemId===itemId&&sel.eligibilityId===approval.eligibilityId&&sel.expectedLegacyPackageRef===a.legacyPackageRef),"Atendimento de pacote protegido: confirme a venda aprovada; não cobrar normalmente.");
  }
  if(!selections.length)return {command,coveredCount:0};
  assertPackagePilot(scope);await requirePackageActorTx(tx,scope,"commands:close");
  gate(!command.isLegacyImport&&command.legacyCommandCode===null,"Comanda histórica ou espelhada não pode consumir novamente pacote.");
  gate(checkoutKey&&expectedPayableCents!==undefined&&new Set(selections.map(x=>x.commandItemId)).size===selections.length,"Seleção explícita, total esperado e chave de fechamento obrigatórios.");
  gate(command.globalDiscountCents===0&&command.globalSurchargeCents===0,"Comanda de pacote com desconto/acréscimo global exige revisão separada.");
  const active=await tx.select().from(s.commandItems).where(and(eq(s.commandItems.organizationId,scope.organizationId),eq(s.commandItems.locationId,scope.locationId),eq(s.commandItems.commandId,command.id),eq(s.commandItems.status,"active"))).for("update");
  const selectionList=[];
  for(const sel of selections){
    const item=active.find(x=>x.id===sel.commandItemId);
    gate(item?.itemType==="service"&&item.servicePerformed&&item.quantity===sel.expectedItemQuantity&&item.discountCents===0&&item.commercialConditionMode==="none","Item selecionado não é serviço realizado, tem desconto/condição comercial especial ou foi alterado.");
    const [e]=await tx.select().from(s.packageBalanceEligibilities).where(and(eq(s.packageBalanceEligibilities.organizationId,scope.organizationId),eq(s.packageBalanceEligibilities.locationId,scope.locationId),eq(s.packageBalanceEligibilities.id,sel.eligibilityId)));
    gate(e&&e.customerProfileId===command.customerProfileId&&e.serviceId===item.serviceId&&!e.revokedAt,"Seleção não corresponde à cliente/serviço.");
    selectionList.push({sel,item,e});
  }
  // Serialize concurrent commands touching multiple balances in deterministic order.
  for(const balanceId of [...new Set(selectionList.map(x=>x.e.balanceId))].sort())await lockPackageBalanceTx(tx,scope,balanceId);
  const selectedIds=new Set(selections.map(x=>x.commandItemId));
  const totals=computeCommandTotals(active.map(i=>selectedIds.has(i.id)?{...i,unitPriceCents:0,discountCents:0}:i),0);
  gate(totals.netTotalCents===expectedPayableCents,"Total avulso diverge do confirmado.");
  gate(totals.netTotalCents>0||active.every(i=>selectedIds.has(i.id)),"Total zero só permitido quando todos os itens ativos forem cobertos por sessão.");
  for(const {sel,item} of selectionList){
    // Zero payable, not a generic 100% discount; catalog price remains as originally quoted.
    await tx.update(s.commandItems).set({unitPriceCents:0,grossAmountCents:0,discountCents:0,netAmountCents:0,discountReason:null,priceOverrideReason:"Serviço coberto por sessão de pacote pré-pago",updatedByUserId:scope.actorUserId,updatedAt:now}).where(and(eq(s.commandItems.organizationId,scope.organizationId),eq(s.commandItems.id,item.id)));
    const redemption=await redeemPackageSessionTx(tx,scope,{commandId:command.id,commandItemId:item.id,eligibilityId:sel.eligibilityId,idempotencyKey:key("pkg",checkoutKey,item.id),reason:sel.reason,expectedLegacyPackageRef:sel.expectedLegacyPackageRef});
    gate(redemption.status==="redeemed","Consumo prévio inesperado.");
    await recordPackageCommissionTx(tx,scope,redemption.eventId,closedDateIso,now);
  }
  const {discountableSubtotalCents:_,...stored}=totals;void _;
  const [updated]=await tx.update(s.commands).set({...stored,updatedAt:now}).where(and(eq(s.commands.organizationId,scope.organizationId),eq(s.commands.id,command.id))).returning();
  gate(updated,"Totais não persistidos.");
  return {command:updated,coveredCount:selections.length};
}
/** Generic financial refund MUST NOT silently restore a delivered service.
 * This first pilot accepts only a manager-confirmed full non-performance of
 * every covered item; partial or delivered package/avulso mixed refunds held. */
export async function validatePackageRefundTx(tx:PackageTx,scope:PackageScope,command:Cmd,reversals:Reversal[]){
  const prior=await packageReceiptSelectionsTx(tx,scope,command.id);
  if(!prior.length){gate(!reversals.length,"Comanda sem resgate para estornar.");return prior;}
  assertPackagePilot(scope);await requirePackageActorTx(tx,scope,"commands:refund",true);
  gate(prior.length===reversals.length&&new Set(reversals.map(x=>x.redemptionId)).size===prior.length&&prior.every(r=>reversals.some(x=>x.redemptionId===r.id&&x.confirmServiceNotPerformed)),"Estorno de pacote exige confirmar não realização de todos os serviços cobertos.");
  for(const r of prior){
    const [reversed]=await tx.select({id:s.packageSessionLedger.id}).from(s.packageSessionLedger).where(and(eq(s.packageSessionLedger.organizationId,scope.organizationId),eq(s.packageSessionLedger.reversalOfId,r.id)));
    gate(!reversed,"Sessão já estornada; revisar lote antes do estorno.");
  }
  return prior;
}
export async function reversePackageRefundTx(tx:PackageTx,scope:PackageScope,commandId:string,prior:Awaited<ReturnType<typeof validatePackageRefundTx>>,reason:string){
  if(!prior.length)return;
  for(const balanceId of [...new Set(prior.map(r=>r.balanceId))].sort())await lockPackageBalanceTx(tx,scope,balanceId);
  for(const r of prior){
    // Only after the explicitly authorized refund state was persisted in this
    // transaction. Keep preserved service/price/commission snapshots.
    await tx.update(s.commandItems).set({servicePerformed:false,updatedByUserId:scope.actorUserId,updatedAt:new Date()}).where(and(eq(s.commandItems.organizationId,scope.organizationId),eq(s.commandItems.id,r.commandItemId)));
    await reversePackageSessionTx(tx,scope,{redemptionId:r.id,idempotencyKey:key("pkg-refund",commandId,r.id),reason:"Não realização confirmada: "+reason});
  }
}

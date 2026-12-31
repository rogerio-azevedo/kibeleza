import "server-only";
import {and,desc,eq,sql} from "drizzle-orm";
import {z} from "zod";
import * as s from "@/db/schema";
import {DomainError} from "@/lib/errors";
import {calculateBpsCents} from "@/lib/money";
import {assertPackagePilot,lockPackageBalanceTx,requirePackageActorTx,type PackageScope,type PackageTx} from "./redemption-core";

function gate(ok:unknown,message:string):asserts ok{if(!ok)throw new DomainError("CONFLICT",message);}
const lineSchema=z.object({serviceId:z.uuid(),totalSessions:z.number().int().min(1).max(10000),historicalUsedSessions:z.number().int().nonnegative(),netPaidCents:z.number().int().min(1).max(2147483647),commissionRateBps:z.number().int().min(0).max(10000)}).strict();
const inputSchema=z.object({balanceId:z.uuid(),mode:z.enum(["homogeneous","explicit_multiservice"]),confirmedNetPaidCents:z.number().int().min(1).max(2147483647),evidence:z.string().trim().min(8).max(600),lines:z.array(lineSchema).min(1).max(100)}).strict();
type Line=z.infer<typeof lineSchema>;
/** First remainder slots receive one additional cent. Historical uses consume
 * the first explicitly agreed number of slots of each service. */
export function paidSlotValue(line:Line,ordinal:number){
  if(!Number.isSafeInteger(ordinal)||ordinal<1||ordinal>line.totalSessions)throw new Error("Ordinal inválido.");
  return Math.floor(line.netPaidCents/line.totalSessions)+(ordinal<=line.netPaidCents%line.totalSessions?1:0);
}
export function remainingAllocatedCents(line:Line){
  if(line.historicalUsedSessions>line.totalSessions)throw new Error("Histórico excede sessões.");
  return line.netPaidCents-line.historicalUsedSessions*Math.floor(line.netPaidCents/line.totalSessions)-Math.min(line.historicalUsedSessions,line.netPaidCents%line.totalSessions);
}
export function assertPaidAllocationReconciles(balance:{totalSessions:number;usedSessions:number;remainingSessions:number;saleValueCents:number|null;creditCents:number|null},input:z.infer<typeof inputSchema>){
  input=inputSchema.parse(input);
  const lines=input.lines;
  gate(new Set(lines.map(l=>l.serviceId)).size===lines.length&&lines.every(l=>l.historicalUsedSessions<=l.totalSessions),"Composição financeira duplicada ou histórico indefinido.");
  gate(input.mode==="homogeneous"?lines.length===1:lines.length>1,"Modelo de alocação não corresponde aos serviços.");
  gate(balance.saleValueCents!==null&&balance.creditCents!==null&&input.confirmedNetPaidCents===balance.saleValueCents,"Valor efetivamente pago não comprovado pelo saldo de origem e gestão.");
  gate(lines.reduce((n,l)=>n+l.totalSessions,0)===balance.totalSessions&&lines.reduce((n,l)=>n+l.historicalUsedSessions,0)===balance.usedSessions&&balance.totalSessions-balance.usedSessions===balance.remainingSessions,"Quantidade de sessões não concilia com a venda.");
  gate(lines.reduce((n,l)=>n+l.netPaidCents,0)===input.confirmedNetPaidCents,"Valores por serviço não conciliam com o líquido pago.");
  gate(lines.reduce((n,l)=>n+remainingAllocatedCents(l),0)===balance.creditCents,"Crédito de origem diverge do valor remanescente alocado; revisão obrigatória.");
}
/** Manager-only, versioned, immutable; no new version once any use has occurred. */
export async function approvePackagePaidAllocationTx(tx:PackageTx,scope:PackageScope,raw:z.infer<typeof inputSchema>){
  assertPackagePilot(scope);await requirePackageActorTx(tx,scope,"services:manage",true);
  const input=inputSchema.parse(raw),b=await lockPackageBalanceTx(tx,scope,input.balanceId);
  gate(b.expiryStatus!=="review_required","Validade histórica pendente.");
  assertPaidAllocationReconciles(b,input);
  const eligible=await tx.select().from(s.packageBalanceEligibilities).where(and(eq(s.packageBalanceEligibilities.organizationId,scope.organizationId),eq(s.packageBalanceEligibilities.locationId,scope.locationId),eq(s.packageBalanceEligibilities.balanceId,b.id)));
  gate(input.lines.every(l=>eligible.some(e=>e.serviceId===l.serviceId&&!e.revokedAt)),"Cada serviço exige composição e elegibilidade aprovadas.");
  const [prior]=await tx.select().from(s.packagePaidAllocations).where(and(eq(s.packagePaidAllocations.organizationId,scope.organizationId),eq(s.packagePaidAllocations.locationId,scope.locationId),eq(s.packagePaidAllocations.balanceId,b.id))).orderBy(desc(s.packagePaidAllocations.version)).limit(1);
  const lines=[...input.lines].sort((a,b)=>a.serviceId.localeCompare(b.serviceId));
  if(prior&&prior.mode===input.mode&&JSON.stringify(prior.lines.map(l=>[l.serviceId,l.totalSessions,l.historicalUsedSessions,l.netPaidCents,l.commissionRateBps]))===JSON.stringify(lines.map(l=>[l.serviceId,l.totalSessions,l.historicalUsedSessions,l.netPaidCents,l.commissionRateBps])))return prior;
  const [usage]=await tx.select({id:s.packageSessionLedger.id}).from(s.packageSessionLedger).where(and(eq(s.packageSessionLedger.organizationId,scope.organizationId),eq(s.packageSessionLedger.locationId,scope.locationId),eq(s.packageSessionLedger.balanceId,b.id))).limit(1);
  gate(!usage,"Já existe consumo; não reversionar a base financeira histórica.");
  const [a]=await tx.insert(s.packagePaidAllocations).values({organizationId:scope.organizationId,locationId:scope.locationId,balanceId:b.id,catalogId:b.catalogId,customerProfileId:b.customerProfileId,version:(prior?.version??0)+1,mode:input.mode,totalSessions:b.totalSessions,historicalUsedSessions:b.usedSessions,netPaidCents:b.saleValueCents!,remainingValueCents:b.creditCents!,lines,evidence:input.evidence,approvedByUserId:scope.actorUserId}).returning();
  gate(a,"Alocação não registrada.");
  await tx.insert(s.auditEvents).values({organizationId:scope.organizationId,locationId:scope.locationId,actorUserId:scope.actorUserId,action:"package.paid_allocation.approved",targetType:"package_paid_allocation",targetId:a.id,outcome:"succeeded",metadata:{balanceId:b.id,version:a.version,netPaidCents:a.netPaidCents}});
  return a;
}
/** Must run under the same command and balance lock as redemption. No monetary
 * movement is created. Existing slots restored by a reversal can be reused. */
export async function recordPackageCommissionTx(tx:PackageTx,scope:PackageScope,redemptionId:string,closedDateIso:string,closedAt:Date){
  assertPackagePilot(scope);await requirePackageActorTx(tx,scope,"commands:close");
  const [r]=await tx.select().from(s.packageSessionLedger).where(and(eq(s.packageSessionLedger.organizationId,scope.organizationId),eq(s.packageSessionLedger.locationId,scope.locationId),eq(s.packageSessionLedger.id,redemptionId),eq(s.packageSessionLedger.eventType,"redeem")));
  gate(r,"Resgate não localizado.");
  const b=await lockPackageBalanceTx(tx,scope,r.balanceId);
  const [a]=await tx.select().from(s.packagePaidAllocations).where(and(eq(s.packagePaidAllocations.organizationId,scope.organizationId),eq(s.packagePaidAllocations.locationId,scope.locationId),eq(s.packagePaidAllocations.balanceId,b.id))).orderBy(desc(s.packagePaidAllocations.version)).limit(1);
  gate(a,"Venda sem base líquida de comissão aprovada.");
  assertPaidAllocationReconciles(b,{balanceId:b.id,mode:a.mode,confirmedNetPaidCents:a.netPaidCents,evidence:a.evidence,lines:a.lines});
  const line=a.lines.find(l=>l.serviceId===r.serviceId);
  gate(line,"Serviço sem alocação financeira aprovada.");
  const [existing]=await tx.select().from(s.packageSessionValueSnapshots).where(and(eq(s.packageSessionValueSnapshots.organizationId,scope.organizationId),eq(s.packageSessionValueSnapshots.redemptionId,r.id)));
  if(existing)return existing;
  const orphans=await tx.execute<{count:number}>(sql`select count(*)::int count from package_session_ledger e where e.organization_id=${scope.organizationId} and e.location_id=${scope.locationId} and e.balance_id=${b.id} and e.event_type='redeem' and e.id<>${r.id} and not exists(select 1 from package_session_value_snapshots v where v.organization_id=e.organization_id and v.redemption_id=e.id)`);
  gate(!orphans.rows[0]?.count,"Saldo tem resgate histórico sem base alocada; conciliar antes de nova sessão.");
  const [reversed]=await tx.select({id:s.packageSessionLedger.id}).from(s.packageSessionLedger).where(and(eq(s.packageSessionLedger.organizationId,scope.organizationId),eq(s.packageSessionLedger.reversalOfId,r.id)));
  gate(!reversed,"Resgate estornado não gera comissão.");
  const slots=await tx.execute<{ordinals:number[]}>(sql`select v.ordinals from package_session_value_snapshots v where v.organization_id=${scope.organizationId} and v.location_id=${scope.locationId} and v.allocation_id=${a.id} and v.service_id=${r.serviceId}
    and not exists(select 1 from package_session_ledger e where e.organization_id=v.organization_id and e.location_id=v.location_id and e.reversal_of_id=v.redemption_id)`);
  const taken=new Set(slots.rows.flatMap(x=>x.ordinals));
  const ordinals:number[]=[];
  for(let i=line.historicalUsedSessions+1;i<=line.totalSessions&&ordinals.length<r.sessions;i++)if(!taken.has(i))ordinals.push(i);
  gate(ordinals.length===r.sessions,"Sessões disponíveis deste serviço insuficientes; alocação multissserviço não pode ser substituída.");
  const baseCents=ordinals.reduce((n,i)=>n+paidSlotValue(line,i),0);
  const [item]=await tx.select().from(s.commandItems).where(and(eq(s.commandItems.organizationId,scope.organizationId),eq(s.commandItems.locationId,scope.locationId),eq(s.commandItems.id,r.commandItemId)));
  const [command]=await tx.select().from(s.commands).where(and(eq(s.commands.organizationId,scope.organizationId),eq(s.commands.locationId,scope.locationId),eq(s.commands.id,r.commandId)));
  gate(item?.professionalProfileId&&item.serviceId===r.serviceId&&command&&!command.isLegacyImport&&item.netAmountCents===0,"Serviço executado e comanda não comprovados.");
  // Package commission is an explicit paid-sale policy, never the avulso
  // rate of a service or professional. The executing professional is the item owner.
  const rate=line.commissionRateBps;
  gate(Number.isInteger(rate)&&rate>=0&&rate<=10000,"Política de comissão do pacote não aprovada.");
  const commissionCents=ordinals.reduce((n,i)=>n+calculateBpsCents(paidSlotValue(line,i),rate),0);
  const [entry]=await tx.insert(s.commissionEntries).values({organizationId:scope.organizationId,locationId:scope.locationId,commandId:command.id,commandItemId:item.id,professionalProfileId:item.professionalProfileId,serviceId:r.serviceId,entryKind:"original",commandNumberSnapshot:command.commandNumber,serviceNameSnapshot:item.descriptionSnapshot,professionalNameSnapshot:item.professionalNameSnapshot??"Profissional",quantitySnapshot:item.quantity,grossServiceCents:baseCents,itemDiscountCents:0,calculationBaseCents:baseCents,calculationBasePolicy:"net_service",ruleId:null,ruleScopeSnapshot:"package_paid_session",ruleKindSnapshot:"percentage",rateBpsSnapshot:rate,fixedCentsSnapshot:null,ruleEffectiveFromSnapshot:null,ruleEffectiveUntilSnapshot:null,recognitionPolicySnapshot:"on_close",unconfigured:false,commissionCents,forecastCents:0,dueCents:commissionCents,status:"due",occurredDate:closedDateIso,closedAt,recordedByUserId:scope.actorUserId}).returning();
  gate(entry,"Comissão de sessão não gravada.");
  const [v]=await tx.insert(s.packageSessionValueSnapshots).values({organizationId:scope.organizationId,locationId:scope.locationId,balanceId:b.id,catalogId:b.catalogId,customerProfileId:b.customerProfileId,allocationId:a.id,redemptionId:r.id,commandId:r.commandId,commandItemId:r.commandItemId,serviceId:r.serviceId,commissionEntryId:entry.id,ordinals,baseCents}).returning();
  gate(v,"Base de sessão não registrada.");
  return v;
}

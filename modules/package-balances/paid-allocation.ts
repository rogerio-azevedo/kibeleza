import "server-only";
import crypto from "node:crypto";
import {and,desc,eq,sql} from "drizzle-orm";
import {z} from "zod";
import * as s from "@/db/schema";
import {DomainError} from "@/lib/errors";
import {getTodayIsoInTimeZone,isValidIsoDateString} from "@/lib/time-slots";
import {calculateBpsCents} from "@/lib/money";
import {assertPackagePilot,lockPackageBalanceTx,requirePackageActorTx,type PackageScope,type PackageTx} from "./redemption-core";

function gate(ok:unknown,message:string):asserts ok{if(!ok)throw new DomainError("CONFLICT",message);}
const lineSchema=z.object({serviceId:z.uuid(),totalSessions:z.number().int().min(1).max(10000),historicalUsedSessions:z.number().int().nonnegative(),netPaidCents:z.number().int().min(0).max(2147483647),commissionRateBps:z.number().int().min(0).max(10000).nullable()}).strict();
const inputSchema=z.object({balanceId:z.uuid(),mode:z.enum(["homogeneous","explicit_multiservice"]),confirmedNetPaidCents:z.number().int().min(1).max(2147483647),evidence:z.string().trim().min(8).max(600),lines:z.array(lineSchema).min(1).max(100)}).strict();
type Line=z.infer<typeof lineSchema>;
const contractSchema=z.object({checkedDate:z.string(),discrepancyReason:z.string().trim().min(8).max(600),previewDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
type BalancePosition={totalSessions:number;usedSessions:number;remainingSessions:number;saleValueCents:number|null;creditCents:number|null};
export function sourcePosition(b:BalancePosition):BalancePosition{return {totalSessions:b.totalSessions,usedSessions:b.usedSessions,remainingSessions:b.remainingSessions,saleValueCents:b.saleValueCents,creditCents:b.creditCents};}
export function contractOpeningPreview(b:BalancePosition,input:z.infer<typeof inputSchema>,contract:Omit<z.infer<typeof contractSchema>,"previewDigest">){
  input=inputSchema.parse(input);
  gate(isValidIsoDateString(contract.checkedDate)&&contract.discrepancyReason.trim().length>=8,"Data/evidência da conferência contratual obrigatória.");
  const lines=[...input.lines].sort((a,b)=>a.serviceId.localeCompare(b.serviceId));
  gate(lines.every(l=>l.netPaidCents>0?l.commissionRateBps===5000:l.commissionRateBps===null||l.commissionRateBps===0),"Comissão de linhas pagas confirmada em 50%; brinde exige política zero explícita ou permanece pendente.");
  const totals={totalSessions:lines.reduce((n,l)=>n+l.totalSessions,0),usedSessions:lines.reduce((n,l)=>n+l.historicalUsedSessions,0),remainingSessions:lines.reduce((n,l)=>n+l.totalSessions-l.historicalUsedSessions,0),saleValueCents:input.confirmedNetPaidCents,creditCents:lines.reduce((n,l)=>n+remainingAllocatedCents(l),0)};
  assertPaidAllocationReconciles(totals,input,true);
  const source=sourcePosition(b);
  const digest=crypto.createHash("sha256").update(JSON.stringify({source,contract:{checkedDate:contract.checkedDate,discrepancyReason:contract.discrepancyReason.trim()},input:{...input,lines}})).digest("hex");
  return {source,totals,lines,previewDigest:digest};
}
export async function readContractOpening(db:Pick<PackageTx,"select">,scope:Pick<PackageScope,"organizationId"|"locationId">,allocationId:string){
  const [opening]=await db.select().from(s.packageContractOpenings).where(and(eq(s.packageContractOpenings.organizationId,scope.organizationId),eq(s.packageContractOpenings.locationId,scope.locationId),eq(s.packageContractOpenings.allocationId,allocationId)));
  return opening;
}
export function assertCurrentAllocation(b:BalancePosition,a:typeof s.packagePaidAllocations.$inferSelect,opening?:typeof s.packageContractOpenings.$inferSelect){
  const input={balanceId:a.balanceId,mode:a.mode,confirmedNetPaidCents:a.netPaidCents,evidence:a.evidence,lines:a.lines};
  if(!opening){assertPaidAllocationReconciles(b,input);return b;}
  const preview=contractOpeningPreview(b,input,opening);
  gate(preview.previewDigest===opening.previewDigest&&JSON.stringify(sourcePosition(b))===JSON.stringify(sourcePosition(opening.sourceSnapshot))&&a.totalSessions===preview.totals.totalSessions&&a.historicalUsedSessions===preview.totals.usedSessions&&a.remainingValueCents===preview.totals.creditCents,"Abertura contratual divergiu da versão aprovada.");
  return preview.totals;
}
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
export function assertPaidAllocationReconciles(balance:{totalSessions:number;usedSessions:number;remainingSessions:number;saleValueCents:number|null;creditCents:number|null},input:z.infer<typeof inputSchema>,contract=false){
  input=inputSchema.parse(input);
  const lines=input.lines;
  gate(contract||lines.every(l=>l.netPaidCents>0&&l.commissionRateBps!==null),"Brinde ou política pendente exige abertura contratual explícita.");
  gate(new Set(lines.map(l=>l.serviceId)).size===lines.length&&lines.every(l=>l.historicalUsedSessions<=l.totalSessions),"Composição financeira duplicada ou histórico indefinido.");
  gate(input.mode==="homogeneous"?lines.length===1:lines.length>1,"Modelo de alocação não corresponde aos serviços.");
  gate(balance.saleValueCents!==null&&balance.creditCents!==null&&input.confirmedNetPaidCents===balance.saleValueCents,"Valor efetivamente pago não comprovado pelo saldo de origem e gestão.");
  gate(lines.reduce((n,l)=>n+l.totalSessions,0)===balance.totalSessions&&lines.reduce((n,l)=>n+l.historicalUsedSessions,0)===balance.usedSessions&&balance.totalSessions-balance.usedSessions===balance.remainingSessions,"Quantidade de sessões não concilia com a venda.");
  gate(lines.reduce((n,l)=>n+l.netPaidCents,0)===input.confirmedNetPaidCents,"Valores por serviço não conciliam com o líquido pago.");
  gate(lines.reduce((n,l)=>n+remainingAllocatedCents(l),0)===balance.creditCents,"Crédito de origem diverge do valor remanescente alocado; revisão obrigatória.");
}
/** Manager-only, versioned, immutable; no new version once any use has occurred. */
export async function approvePackagePaidAllocationTx(tx:PackageTx,scope:PackageScope,raw:z.infer<typeof inputSchema>,contract?:z.infer<typeof contractSchema>){
  assertPackagePilot(scope);const timezone=await requirePackageActorTx(tx,scope,"services:manage",true);
  const input=inputSchema.parse(raw),b=await lockPackageBalanceTx(tx,scope,input.balanceId);
  gate(b.expiryStatus!=="review_required","Validade histórica pendente.");
  const opening=contract?contractOpeningPreview(b,input,contractSchema.parse(contract)):null;
  if(opening){gate(contract!.checkedDate<=getTodayIsoInTimeZone(timezone)&&opening.previewDigest===contract!.previewDigest,"Prévia contratual mudou ou data de conferência é futura.");}
  else assertPaidAllocationReconciles(b,input);
  const position=opening?.totals??b;
  const eligible=await tx.select().from(s.packageBalanceEligibilities).where(and(eq(s.packageBalanceEligibilities.organizationId,scope.organizationId),eq(s.packageBalanceEligibilities.locationId,scope.locationId),eq(s.packageBalanceEligibilities.balanceId,b.id)));
  gate(input.lines.every(l=>eligible.some(e=>e.serviceId===l.serviceId&&!e.revokedAt)),"Cada serviço exige composição e elegibilidade aprovadas.");
  const [prior]=await tx.select().from(s.packagePaidAllocations).where(and(eq(s.packagePaidAllocations.organizationId,scope.organizationId),eq(s.packagePaidAllocations.locationId,scope.locationId),eq(s.packagePaidAllocations.balanceId,b.id))).orderBy(desc(s.packagePaidAllocations.version)).limit(1);
  const lines=[...input.lines].sort((a,b)=>a.serviceId.localeCompare(b.serviceId));
  const priorOpening=prior?await readContractOpening(tx,scope,prior.id):null;
  gate(!priorOpening||opening,"Venda já possui abertura contratual; não retornar à posição legada.");
  if(prior&&(!opening&&!priorOpening||opening&&priorOpening?.previewDigest===opening.previewDigest)&&prior.mode===input.mode&&JSON.stringify(prior.lines.map(l=>[l.serviceId,l.totalSessions,l.historicalUsedSessions,l.netPaidCents,l.commissionRateBps]))===JSON.stringify(lines.map(l=>[l.serviceId,l.totalSessions,l.historicalUsedSessions,l.netPaidCents,l.commissionRateBps])))return prior;
  const [usage]=await tx.select({id:s.packageSessionLedger.id}).from(s.packageSessionLedger).where(and(eq(s.packageSessionLedger.organizationId,scope.organizationId),eq(s.packageSessionLedger.locationId,scope.locationId),eq(s.packageSessionLedger.balanceId,b.id))).limit(1);
  gate(!usage,"Já existe consumo; não reversionar a base financeira histórica.");
  const [a]=await tx.insert(s.packagePaidAllocations).values({organizationId:scope.organizationId,locationId:scope.locationId,balanceId:b.id,catalogId:b.catalogId,customerProfileId:b.customerProfileId,version:(prior?.version??0)+1,mode:input.mode,totalSessions:position.totalSessions,historicalUsedSessions:position.usedSessions,netPaidCents:position.saleValueCents!,remainingValueCents:position.creditCents!,lines,evidence:input.evidence,approvedByUserId:scope.actorUserId}).returning();
  gate(a,"Alocação não registrada.");
  if(opening){
    await tx.insert(s.packageContractOpenings).values({organizationId:scope.organizationId,locationId:scope.locationId,balanceId:b.id,catalogId:b.catalogId,customerProfileId:b.customerProfileId,allocationId:a.id,checkedDate:contract!.checkedDate,sourceSnapshot:opening.source,discrepancyReason:contract!.discrepancyReason,previewDigest:opening.previewDigest,approvedByUserId:scope.actorUserId});
    await tx.insert(s.auditEvents).values({organizationId:scope.organizationId,locationId:scope.locationId,actorUserId:scope.actorUserId,action:"package.contract_opening.approved",targetType:"package_paid_allocation",targetId:a.id,outcome:"succeeded",metadata:{balanceId:b.id,version:a.version,sourceTotal:opening.source.totalSessions,sourceUsed:opening.source.usedSessions,sourceCredit:opening.source.creditCents,contractTotal:opening.totals.totalSessions,contractUsed:opening.totals.usedSessions,contractCredit:opening.totals.creditCents,previewDigest:opening.previewDigest}});
  }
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
  assertCurrentAllocation(b,a,await readContractOpening(tx,scope,a.id));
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
  gate(rate!==null&&Number.isInteger(rate)&&rate>=0&&rate<=10000,"Política de comissão do pacote não aprovada.");
  const commissionCents=ordinals.reduce((n,i)=>n+calculateBpsCents(paidSlotValue(line,i),rate),0);
  const [entry]=await tx.insert(s.commissionEntries).values({organizationId:scope.organizationId,locationId:scope.locationId,commandId:command.id,commandItemId:item.id,professionalProfileId:item.professionalProfileId,serviceId:r.serviceId,entryKind:"original",commandNumberSnapshot:command.commandNumber,serviceNameSnapshot:item.descriptionSnapshot,professionalNameSnapshot:item.professionalNameSnapshot??"Profissional",quantitySnapshot:item.quantity,grossServiceCents:baseCents,itemDiscountCents:0,calculationBaseCents:baseCents,calculationBasePolicy:"net_service",ruleId:null,ruleScopeSnapshot:"package_paid_session",ruleKindSnapshot:"percentage",rateBpsSnapshot:rate,fixedCentsSnapshot:null,ruleEffectiveFromSnapshot:null,ruleEffectiveUntilSnapshot:null,recognitionPolicySnapshot:"on_close",unconfigured:false,commissionCents,forecastCents:0,dueCents:commissionCents,status:"due",occurredDate:closedDateIso,closedAt,recordedByUserId:scope.actorUserId}).returning();
  gate(entry,"Comissão de sessão não gravada.");
  const [v]=await tx.insert(s.packageSessionValueSnapshots).values({organizationId:scope.organizationId,locationId:scope.locationId,balanceId:b.id,catalogId:b.catalogId,customerProfileId:b.customerProfileId,allocationId:a.id,redemptionId:r.id,commandId:r.commandId,commandItemId:r.commandItemId,serviceId:r.serviceId,commissionEntryId:entry.id,ordinals,baseCents}).returning();
  gate(v,"Base de sessão não registrada.");
  return v;
}

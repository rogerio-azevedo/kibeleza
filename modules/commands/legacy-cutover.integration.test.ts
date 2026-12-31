import crypto from "node:crypto";
import { and,eq,sql } from "drizzle-orm";
import { afterAll,beforeAll,describe,expect,it,vi } from "vitest";
import { closeDb,getDb } from "@/db";
import * as s from "@/db/schema";
import { resetAndMigrateTestDatabase,TEST_DATABASE_URL } from "@/tests/helpers/test-db";
import { seedSynthetic05ABaseFor05C } from "@/modules/migration-05c/synthetic-fixtures";
import { getTodayIsoInTimeZone,zonedDateMinuteToUtc } from "@/lib/time-slots";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { getMissingMirrorRepairCandidate } from "@/modules/commissions/repair-candidate";
import { requireLocationAccess } from "@/modules/authorization/service";
import { openCommand, getCommandDetail } from "./service";
import { inspectLegacyCutoverGroup } from "./legacy-cutover";
import { assertNoOperationalCutoverOverlap } from "@/modules/migration-05b/cutover-guard";
import type { Analyzed05BPlan } from "@/modules/migration-05b/types";
import { createFinancialAccount,closeCommandCheckout,openCashSession } from "@/modules/finance/service";
import { createPaymentMethod,recordCommandPayment } from "@/modules/payments/service";
import { getDayAgendaBoard } from "@/modules/appointments/service";
import { repairMissingMirrorCommission } from "@/modules/commissions/repair-missing-mirror";

describe.skipIf(!process.env.TEST_DATABASE_URL)("Comanda de virada a partir da agenda importada",()=>{
  beforeAll(()=>resetAndMigrateTestDatabase(TEST_DATABASE_URL),30000);
  afterAll(async()=>{vi.unstubAllEnvs();await closeDb();});
  it("exige confirmação e grupo explícito, evita históricos/cancelados/pacotes e duplica zero com fechamento real",async()=>{
    const db=getDb(),org="cutover-ensaio",location="matriz";
    const base=await seedSynthetic05ABaseFor05C({db,orgSlug:org,locationSlug:location});
    const timezone="America/Cuiaba",today=getTodayIsoInTimeZone(timezone),customer=base.customerIdByLegacyId.get("7001")!,prof=base.professionalIdByLegacyId.get("9001")!,service=base.serviceIdByLegacyId.get("8001")!;
    const uid=crypto.randomUUID(),email="cutover@example.test";
    await db.insert(s.user).values({id:uid,email,name:"Recepção de teste",emailVerified:true,accountStatus:"active"});
    const [mem]=await db.insert(s.memberships).values({userId:uid,organizationId:base.organizationId,locationId:base.locationId,scopeType:"location",status:"active"}).returning();
    await db.insert(s.roleAssignments).values({organizationId:base.organizationId,locationId:base.locationId,membershipId:mem!.id,roleCode:"proprietario",status:"active"});
    const actor:AuthenticatedActor={userId:uid,email,name:"Recepção de teste",accountStatus:"active",sessionId:crypto.randomUUID(),sessionExpiresAt:new Date(Date.now()+3600000)};
    const context={actor,organizationSlug:org,locationSlug:location},scope={organizationId:base.organizationId,locationId:base.locationId,locationTimezone:timezone};
    vi.stubEnv("KB_CUTOVER_LEGACY_APPROVAL",JSON.stringify({organizationId:base.organizationId,locationId:base.locationId,dateIso:today,snapshotSha256:"a".repeat(64),commands:[{code:"50001",status:"closed"},{code:"50002",status:"open"},{code:"50003",status:"open"},{code:"50004",status:"open"},{code:"50005",status:"open"},{code:"50006",status:"cancelled"},{code:"50008",status:"closed"}]}));
    const add=async(code:string,item:string,id:string,minute:number,pack:string|null=null)=>{
      const [a]=await db.insert(s.appointments).values({organizationId:base.organizationId,locationId:base.locationId,customerProfileId:customer,professionalProfileId:prof,serviceId:service,startsAt:zonedDateMinuteToUtc(today,minute,timezone),endsAt:zonedDateMinuteToUtc(today,minute+30,timezone),timezone,serviceNameSnapshot:"Serviço fictício",durationMinutesSnapshot:30,priceCentsSnapshot:1000,status:"completed",isLegacyImport:true,legacyAppointmentId:id,legacyCommandCode:code,legacyCommandItemId:item,legacyPackageRef:pack}).returning();
      return a!.id;
    };
    const a=await add("50001","51001","52001",480),b=await add("50001","51002","52002",510);
    const hist=await add("50002","51003","52003",540),pkg=await add("50003","51004","52004",570),mapped=await add("50004","51005","52005",600),fail=await add("50005","51006","52006",630);
    const cancelledSource=await add("50006","51007","52007",660),notApproved=await add("50007","51008","52008",720);
    await db.insert(s.commands).values({organizationId:base.organizationId,locationId:base.locationId,customerProfileId:customer,commandNumber:800,isLegacyImport:true,legacyCommandCode:"50002",originType:"appointment",status:"cancelled",cancelledAt:new Date(),cancellationReason:"Histórico sintético"});
    await db.update(s.appointments).set({legacyPackageRef:"pacote_sintetico"}).where(eq(s.appointments.id,pkg));
    await db.insert(s.legacyEntityMappings).values({organizationId:base.organizationId,sourceSystem:"appbeleza",entityType:"command_item",legacyId:"51005",sourceDataset:"command_items",rowFingerprint:"synthetic",resolutionStatus:"active"});
    expect((await inspectLegacyCutoverGroup(db,scope,"50001")).eligible).toBe(true);
    const board=await getDayAgendaBoard({...context,date:today});
    expect(board.appointments.find(x=>x.id===a)?.legacyCutoverAppointmentIds).toHaveLength(2);
    expect(board.appointments.find(x=>x.id===a)?.legacyCutoverSourceStatus).toBe("closed");
    expect(board.appointments.find(x=>x.id===cancelledSource)?.legacyCutoverBlockedReason).toContain("cancelada");
    async function opening(ids:string[],confirmLegacyCutover=true){return openCommand({...context,input:{appointmentIds:ids,confirmLegacyCutover,customerProfileId:customer}});}
    await expect(opening([a,b],false)).rejects.toMatchObject({code:"CONFLICT"});
    await expect(opening([a])).rejects.toMatchObject({code:"CONFLICT"});
    for(const id of [hist,pkg,mapped,cancelledSource,notApproved])await expect(opening([id])).rejects.toMatchObject({code:"CONFLICT"});
    // Induce a failure after command+mapping creation: the entire transaction must roll back.
    await db.execute(sql`create function cutover_fail() returns trigger language plpgsql as $$ begin raise exception 'synthetic failure'; end $$`);
    await db.execute(sql`create trigger cutover_fail before insert on command_items for each row execute function cutover_fail()`);
    await expect(opening([fail])).rejects.toThrow();
    await db.execute(sql`drop trigger cutover_fail on command_items`);
    await db.execute(sql`drop function cutover_fail()`);
    expect(await db.select().from(s.commands).where(eq(s.commands.legacyCommandCode,"50005"))).toHaveLength(0);
    expect(await db.select().from(s.legacyEntityMappings).where(eq(s.legacyEntityMappings.legacyId,"50005"))).toHaveLength(0);
    const [r1,r2]=await Promise.all([opening([a,b]),opening([a,b])]);
    expect([r1.deduplicated,r2.deduplicated].sort()).toEqual([false,true]);expect(r1.command.id).toBe(r2.command.id);
    const cmd=r1.command;
    expect(cmd.isLegacyImport).toBe(false);expect(cmd.legacyCommandCode).toBe("50001");expect(cmd.items).toHaveLength(2);
    const rows=await db.select().from(s.legacyEntityMappings).where(and(eq(s.legacyEntityMappings.organizationId,base.organizationId),eq(s.legacyEntityMappings.entityType,"command_item")));
    expect(rows.filter(x=>x.legacyMetadata.cutoverOperational===true)).toHaveLength(2);
    // The future historic import must stop, not append historical payments/items.
    const plan={commands:[{legacyCommandCode:"50001",items:[]}],payments:[],commissions:[],fiscalDocuments:[]} as unknown as Analyzed05BPlan;
    await expect(assertNoOperationalCutoverOverlap(db,base.organizationId,plan)).rejects.toMatchObject({code:"CONFLICT"});
    const account=await createFinancialAccount({...context,input:{name:"Conta PIX",accountType:"bank_account",openingBalanceCents:0}});
    const cash=await createFinancialAccount({...context,input:{name:"Caixa",accountType:"cash_register",isDefaultCash:true,openingBalanceCents:0}});
    expect(cash.id).toBeTruthy();
    await openCashSession({...context,input:{openingFloatCents:0}});
    const method=await createPaymentMethod({...context,input:{name:"PIX",methodType:"pix",destinationLabel:"Conta PIX"}});
    await db.update(s.paymentMethods).set({destinationAccountId:account.id}).where(eq(s.paymentMethods.id,method.id));
    // Reproduz flag antiga false apesar de atendimento concluído.
    const [autoItem]=await db.update(s.commandItems).set({servicePerformed:false}).where(and(eq(s.commandItems.commandId,cmd.id),eq(s.commandItems.appointmentId,a))).returning();
    await expect(closeCommandCheckout({...context,commandId:cmd.id,input:{expectedCommandVersion:cmd.version,checkoutIdempotencyKey:"failed-no-payment"}})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
    expect((await db.select().from(s.commandItems).where(eq(s.commandItems.id,autoItem!.id)))[0]?.servicePerformed).toBe(false);
    const pay=await recordCommandPayment({...context,commandId:cmd.id,input:{expectedCommandVersion:cmd.version,paymentMethodId:method.id,appliedAmountCents:2000}});
    // Even if fiscal emission is intentionally enabled, no document/job may be
    // enqueued by the mirror operation. Two eligible non-default issuers would
    // otherwise cause ambiguity, proving the fiscal resolver was not reached.
    for (const cnpj of ["00000000000000","00000000000001"]){
      const [issuer]=await db.insert(s.fiscalIssuers).values({organizationId:base.organizationId,cnpj,legalName:"Emissor sintético",postalCode:"00000000",street:"Rua fictícia",number:"1",neighborhood:"Bairro fictício",city:"Cuiabá",uf:"MT",ibgeMunicipalityCode:"5103403",cnae:"9602501",emissionEnabled:true,nfseEnabled:true}).returning();
      await db.insert(s.fiscalIssuerLocations).values({organizationId:base.organizationId,locationId:base.locationId,issuerId:issuer!.id});
    }
    const checkoutInput={expectedCommandVersion:pay.commandVersion,checkoutIdempotencyKey:"cutover-checkout-sintetico"};
    const closed=await closeCommandCheckout({...context,commandId:cmd.id,input:checkoutInput});
    expect(closed.command.status).toBe("closed");
    expect((await db.select().from(s.commandItems).where(eq(s.commandItems.id,autoItem!.id)))[0]?.servicePerformed).toBe(true);
    expect(await db.select().from(s.commissionEntries).where(eq(s.commissionEntries.commandId,cmd.id))).toHaveLength(2);
    expect(await db.select().from(s.auditEvents).where(and(eq(s.auditEvents.action,"command_item.auto_realized_on_checkout"),eq(s.auditEvents.targetId,autoItem!.id)))).toHaveLength(1);
    expect((await closeCommandCheckout({...context,commandId:cmd.id,input:checkoutInput})).deduplicated).toBe(true);
    expect(await db.select().from(s.commandPayments).where(eq(s.commandPayments.commandId,cmd.id))).toHaveLength(1);
    expect(await db.select().from(s.fiscalDocuments)).toHaveLength(0);
    expect(await db.select().from(s.fiscalJobs)).toHaveLength(0);
    expect((await opening([a,b])).command.id).toBe(cmd.id);
    // Teste da correção restrita de uma comanda espelhada já fechada antes
    // do patch, com regra 50% comprovadamente existente antes do fechamento.
    const [setting]=await db.insert(s.organizationCommissionSettings).values({
      organizationId:base.organizationId,calculationBase:"net_service",recognitionPolicy:"on_close"
    }).onConflictDoNothing().returning();
    const [rule]=await db.insert(s.commissionRules).values({
      organizationId:base.organizationId,scopeType:"service_default",serviceId:service,
      ruleKind:"percentage",rateBps:5000,effectiveFrom:today,status:"active",
    }).returning();
    expect(rule).toBeDefined();
    const repairAppt=await add("50008","51009","52009",680);
    const target=(await opening([repairAppt])).command;
    const [targetItem]=await db.update(s.commandItems).set({servicePerformed:false}).where(eq(s.commandItems.commandId,target.id)).returning();
    const payRepair=await recordCommandPayment({...context,commandId:target.id,input:{expectedCommandVersion:target.version,paymentMethodId:method.id,appliedAmountCents:1000}});
    await db.update(s.appointments).set({status:"no_show"}).where(eq(s.appointments.id,repairAppt));
    const repairCheckout={expectedCommandVersion:payRepair.commandVersion,checkoutIdempotencyKey:"repair-test-checkout"};
    await expect(closeCommandCheckout({...context,commandId:target.id,input:repairCheckout})).rejects.toMatchObject({code:"CONFLICT"});
    expect((await db.select().from(s.commandItems).where(eq(s.commandItems.id,targetItem!.id)))[0]?.servicePerformed).toBe(false);
    await db.update(s.appointments).set({status:"completed"}).where(eq(s.appointments.id,repairAppt));
    expect((await closeCommandCheckout({...context,commandId:target.id,input:repairCheckout})).command.status).toBe("closed");
    const generated=await db.select().from(s.commissionEntries).where(eq(s.commissionEntries.commandId,target.id));
    expect(generated).toHaveLength(1);expect(generated[0]?.commissionCents).toBe(500);
    // Apenas no banco de teste, simula o estado anterior defeituoso já fechado.
    await db.delete(s.commissionEntries).where(eq(s.commissionEntries.commandId,target.id));
    await db.update(s.commandItems).set({servicePerformed:false}).where(eq(s.commandItems.id,targetItem!.id));
    const beforePayment=await db.select().from(s.commandPayments).where(eq(s.commandPayments.commandId,target.id));
    const beforeLedger=await db.select().from(s.ledgerEntries).where(eq(s.ledgerEntries.commandId,target.id));
    const fields={expectedLegacyCommandCode:"50008",expectedLegacyItemCode:"51009",expectedDate:today,expectedCents:500};
    const run=(input:unknown)=>repairMissingMirrorCommission({...context,commandId:target.id,input});
    const ownerScope=await requireLocationAccess({userId:actor.userId,organizationSlug:org,locationSlug:location,requiredPermission:"commands:view"});
    const ownerDetail=await getCommandDetail({...context,commandId:target.id});
    expect(await getMissingMirrorRepairCandidate(ownerScope,ownerDetail)).toEqual({
      commandId:target.id,commandItemId:targetItem!.id,expectedLegacyCommandCode:"50008",expectedLegacyItemCode:"51009",expectedDate:today
    });
    expect(await getMissingMirrorRepairCandidate({...ownerScope,permissions:ownerScope.permissions.filter(p=>p!=="commissions:adjust")},ownerDetail)).toBeNull();
    expect(await getMissingMirrorRepairCandidate({...ownerScope,locationId:crypto.randomUUID()},ownerDetail)).toBeNull();

    await expect(run({operation:"preview",...fields,expectedCents:501})).rejects.toMatchObject({code:"CONFLICT"});
    const pre=await run({operation:"preview",...fields});
    expect(pre).toMatchObject({status:"preview",commissionCents:500});
    expect(await db.select().from(s.commissionEntries).where(eq(s.commissionEntries.commandId,target.id))).toHaveLength(0);
    await expect(run({operation:"apply",...fields,previewDigest:"a".repeat(64),confirmation:"RECUPERAR_COMISSAO",reason:"Confirmação sintética"})).rejects.toMatchObject({code:"CONFLICT"});
    if(pre.status!=="preview")throw Error("Expected preview");
    const repairInput={operation:"apply",...fields,previewDigest:pre.previewDigest,confirmation:"RECUPERAR_COMISSAO",reason:"Confirmação sintética"};
    const result=await run(repairInput);expect(result).toMatchObject({status:"applied",commissionCents:500});
    expect(await run(repairInput)).toMatchObject({status:"already_applied",commissionCents:500});
    expect(await getMissingMirrorRepairCandidate(ownerScope,await getCommandDetail({...context,commandId:target.id}))).toBeNull();

    const healed=await db.select().from(s.commissionEntries).where(eq(s.commissionEntries.commandId,target.id));
    expect(healed).toHaveLength(1);expect(healed[0]).toMatchObject({status:"due",commissionCents:500,dueCents:500});
    expect(await db.select().from(s.commandPayments).where(eq(s.commandPayments.commandId,target.id))).toEqual(beforePayment);
    expect(await db.select().from(s.ledgerEntries).where(eq(s.ledgerEntries.commandId,target.id))).toEqual(beforeLedger);
    expect(await db.select().from(s.fiscalDocuments)).toHaveLength(0);
    expect(await db.select().from(s.auditEvents).where(and(eq(s.auditEvents.action,"commission.repaired_missing_mirror"),eq(s.auditEvents.targetId,target.id)))).toHaveLength(1);
    expect(setting!==undefined||await db.select().from(s.organizationCommissionSettings).where(eq(s.organizationCommissionSettings.organizationId,base.organizationId))).toBeTruthy();
    const unref=await add("50009","51010","52010",740);
    await db.update(s.appointments).set({legacyCommandCode:null,legacyCommandItemId:null}).where(eq(s.appointments.id,unref));
    await opening([unref],false);
    const ambiguous={commands:[{legacyCommandCode:"60001",legacyCustomerId:"7001",openedAtUtc:zonedDateMinuteToUtc(today,690,timezone).toISOString(),items:[]}],payments:[],commissions:[],fiscalDocuments:[]} as unknown as Analyzed05BPlan;
    await expect(assertNoOperationalCutoverOverlap(db,base.organizationId,ambiguous)).rejects.toMatchObject({code:"CONFLICT"});
  },30000);
});

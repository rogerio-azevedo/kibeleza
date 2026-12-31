import {afterAll,beforeAll,describe,expect,it,vi} from "vitest";
import {eq} from "drizzle-orm";
import {getDb,closeDb} from "@/db";
import * as s from "@/db/schema";
import {seedSynthetic05ABaseFor05C} from "@/modules/migration-05c/synthetic-fixtures";
import {resetAndMigrateTestDatabase,TEST_DATABASE_URL} from "@/tests/helpers/test-db";
import {approvePackageEligibilityTx} from "./redemption-core";
import {approvePackagePaidAllocationTx,paidSlotValue,remainingAllocatedCents} from "./paid-allocation";
import {closeCommandCheckout,refundClosedCommand} from "@/modules/finance/service";
import {registerFinanceLifecycleHooks} from "@/modules/finance/hooks";
import type {AuthenticatedActor} from "@/modules/auth/session";

describe.skipIf(!process.env.TEST_DATABASE_URL)("Pacote pré-pago no checkout real (PG descartável)",()=>{
  beforeAll(()=>resetAndMigrateTestDatabase(TEST_DATABASE_URL),30000);
  afterAll(async()=>{vi.unstubAllEnvs();await closeDb();});
  it("rateia centavos sem perda e preserva histórico explícito",()=>{
    const l={serviceId:"fixture",totalSessions:3,historicalUsedSessions:1,netPaidCents:10001,commissionRateBps:5000};
    expect([1,2,3].map(i=>paidSlotValue(l,i))).toEqual([3334,3334,3333]);
    expect(remainingAllocatedCents(l)).toBe(6667);
  });
  it("zero puro, misto split, dois executores, concorrência, rollback, crédito indefinido e estorno preservando liquidada",async()=>{
    const db=getDb(),base=await seedSynthetic05ABaseFor05C({db,orgSlug:"pkg-checkout-fixture",locationSlug:"matriz"});
    const organizationId=base.organizationId,locationId=base.locationId,customer=base.customerIdByLegacyId.get("7001")!,service=base.serviceIdByLegacyId.get("8001")!,otherService=base.serviceIdByLegacyId.get("8002")!,prof1=base.professionalIdByLegacyId.get("9001")!,prof2=base.professionalIdByLegacyId.get("9002")!;
    const manager:AuthenticatedActor={userId:"pkg-gestor",sessionId:"fixture",email:"manager@checkout.test",name:"Gestor",accountStatus:"active",sessionExpiresAt:new Date(Date.now()+3600000)};
    const recep:AuthenticatedActor={...manager,userId:"pkg-recepcao",email:"recepcao@checkout.test",name:"Recepção"};
    for(const [actor,role] of [[manager,"gestor"],[recep,"recepcionista"]] as const){
      await db.insert(s.user).values({id:actor.userId,name:actor.name,email:actor.email,emailVerified:true,accountStatus:"active"});
      const [m]=await db.insert(s.memberships).values({organizationId,locationId,userId:actor.userId,scopeType:"location"}).returning();
      await db.insert(s.roleAssignments).values({organizationId,locationId,membershipId:m!.id,roleCode:role});
    }
    const scope={organizationId,locationId,actorUserId:manager.userId},context={organizationSlug:"pkg-checkout-fixture",locationSlug:"matriz",actor:recep};
    vi.stubEnv("KB_PACKAGE_REDEMPTION_PILOT","on");vi.stubEnv("KB_PACKAGE_REDEMPTION_SCOPE",`${organizationId}:${locationId}`);
    await db.insert(s.commissionRules).values([
      {organizationId,locationId,scopeType:"professional_service",professionalProfileId:prof1,serviceId:service,ruleKind:"percentage",rateBps:6000,effectiveFrom:"2026-01-01"},
      {organizationId,locationId,scopeType:"professional_service",professionalProfileId:prof2,serviceId:service,ruleKind:"percentage",rateBps:5000,effectiveFrom:"2026-01-01"},
      {organizationId,locationId,scopeType:"service_default",serviceId:otherService,ruleKind:"percentage",rateBps:4000,effectiveFrom:"2026-01-01"},
    ]);
    const [batch]=await db.insert(s.legacyMigrationBatches).values({organizationId,locationId,batchKind:"package_sales",sourceSystem:"appbeleza",mode:"apply",status:"applied",parserVersion:"synthetic",manifestChecksum:"checkout-fixture"}).returning();
    const [catalog]=await db.insert(s.legacyPackageCatalog).values({organizationId,locationId,batchId:batch!.id,kind:"package",legacyId:"1",description:"Pacote sintético",sourcePayload:{fixture:true}}).returning();
    let saleId=0;
    const balance=async(total:number,used:number,paid:number,remainingCents:number)=>(await db.insert(s.legacyPackageBalances).values({organizationId,locationId,batchId:batch!.id,catalogId:catalog!.id,customerProfileId:customer,legacySaleId:String(++saleId),description:"Venda sintética",totalSessions:total,usedSessions:used,remainingSessions:total-used,saleValueCents:paid,creditCents:remainingCents,expiryStatus:"not_reported",sourcePayload:{fixture:true}}).returning())[0]!;
    const eligibility=(b:typeof s.legacyPackageBalances.$inferSelect,svc=service)=>db.transaction(tx=>approvePackageEligibilityTx(tx,scope,{balanceId:b.id,serviceId:svc,serviceUnits:1,sessionsPerRedemption:1,expiryPolicy:"explicit_no_expiry",compositionEvidence:"Gestão confirmou composição",balanceEvidence:"Gestão revisou origem e validade"}));
    const allocate=(b:typeof s.legacyPackageBalances.$inferSelect)=>db.transaction(tx=>approvePackagePaidAllocationTx(tx,scope,{balanceId:b.id,mode:"homogeneous",confirmedNetPaidCents:b.saleValueCents!,evidence:"Pagamento pré-pago confirmado pela gestão",lines:[{serviceId:service,totalSessions:b.totalSessions,historicalUsedSessions:b.usedSessions,netPaidCents:b.saleValueCents!,commissionRateBps:5000}]}));
    const sale=await balance(10,2,69000,55200),e=await eligibility(sale);await allocate(sale);
    const malformed=await balance(10,2,69000,12345),badE=await eligibility(malformed);await expect(allocate(malformed)).rejects.toThrow("Crédito");
    const raceSale=await balance(1,0,6900,6900),raceE=await eligibility(raceSale);await allocate(raceSale);
    // Heterogeneous explicitly allocated service quantities and historic uses.
    const h=await balance(3,1,10001,6667),he=await eligibility(h);await eligibility(h,otherService);
    await expect(db.transaction(tx=>approvePackagePaidAllocationTx(tx,scope,{balanceId:h.id,mode:"explicit_multiservice",confirmedNetPaidCents:10001,evidence:"Composição revisada",lines:[{serviceId:service,totalSessions:2,historicalUsedSessions:1,netPaidCents:6667,commissionRateBps:5000},{serviceId:otherService,totalSessions:1,historicalUsedSessions:0,netPaidCents:3334,commissionRateBps:5000}]}))).resolves.toMatchObject({version:1,remainingValueCents:6667});
    let number=0;
    const make=async(profs:string[],avulso=0)=>{
      const gross=profs.length*7900+avulso;
      const [command]=await db.insert(s.commands).values({organizationId,locationId,commandNumber:++number,customerProfileId:customer,originType:"walk_in",status:"open",subtotalServicesCents:gross,grossSubtotalCents:gross,netTotalCents:gross}).returning();
      const items=await db.insert(s.commandItems).values(profs.map(p=>({organizationId,locationId,commandId:command!.id,itemType:"service" as const,originType:"manual" as const,servicePerformed:false,serviceId:service,professionalProfileId:p,descriptionSnapshot:"Escova sintética",professionalNameSnapshot:p===prof1?"Profissional A":"Profissional B",catalogUnitPriceCents:7900,unitPriceCents:7900,grossAmountCents:7900,netAmountCents:7900}))).returning();
      if(avulso)await db.insert(s.commandItems).values({organizationId,locationId,commandId:command!.id,itemType:"service",originType:"manual",servicePerformed:false,serviceId:otherService,professionalProfileId:prof1,descriptionSnapshot:"Avulso sintético",professionalNameSnapshot:"Profissional A",unitPriceCents:avulso,grossAmountCents:avulso,netAmountCents:avulso});
      return {command:command!,items};
    };
    const input=(cmd:Awaited<ReturnType<typeof make>>,eligibilityId:string,payable:number)=>({expectedCommandVersion:cmd.command.version,checkoutIdempotencyKey:"pkg-checkout-"+cmd.command.id,expectedPayableCents:payable,packageSelections:cmd.items.map(i=>({commandItemId:i.id,eligibilityId,expectedItemQuantity:1,reason:"Sessão selecionada na comanda"}))});
    const close=(cmd:Awaited<ReturnType<typeof make>>,eligibilityId:string,payable:number)=>closeCommandCheckout({...context,commandId:cmd.command.id,input:input(cmd,eligibilityId,payable)});
    // Fechar confirma a realização, mas jamais revive um agendamento cancelado/ausente.
    for(const status of ["cancelled","no_show"] as const){
      const blocked=await make([prof1]);
      const [appt]=await db.insert(s.appointments).values({organizationId,locationId,customerProfileId:customer,professionalProfileId:prof1,serviceId:service,
        startsAt:new Date("2026-12-31T15:00:00Z"),endsAt:new Date("2026-12-31T15:30:00Z"),timezone:"America/Cuiaba",serviceNameSnapshot:"Escova fixture",durationMinutesSnapshot:30,priceCentsSnapshot:7900,status,
        ...(status==="cancelled"?{cancelledAt:new Date(),cancellationReason:"Cancelamento sintético"}:{})}).returning();
      await db.update(s.commandItems).set({appointmentId:appt!.id,appointmentLinkActive:true,originType:"appointment"}).where(eq(s.commandItems.id,blocked.items[0]!.id));
      await expect(close(blocked,e.id,0)).rejects.toThrow("agendamentos cancelados ou ausentes");
      expect((await db.select().from(s.commandItems).where(eq(s.commandItems.id,blocked.items[0]!.id)))[0]).toMatchObject({servicePerformed:false,netAmountCents:7900});
      expect(await db.select().from(s.packageSessionLedger).where(eq(s.packageSessionLedger.commandId,blocked.command.id))).toHaveLength(0);
      expect(await db.select().from(s.commissionEntries).where(eq(s.commissionEntries.commandId,blocked.command.id))).toHaveLength(0);
    }
    const zero=await make([prof1]);
    vi.stubEnv("KB_PACKAGE_REDEMPTION_PILOT","off");
    await expect(close(zero,e.id,0)).rejects.toThrow("Piloto");
    expect((await db.select().from(s.commandItems).where(eq(s.commandItems.commandId,zero.command.id)))[0]?.servicePerformed).toBe(false);
    vi.stubEnv("KB_PACKAGE_REDEMPTION_PILOT","on");
    const done=await close(zero,e.id,0);expect(done.command.status).toBe("closed");
    expect((await db.select().from(s.commandItems).where(eq(s.commandItems.commandId,zero.command.id)))[0]?.servicePerformed).toBe(true);
    expect((await db.select().from(s.commands).where(eq(s.commands.id,zero.command.id)))[0]).toMatchObject({netTotalCents:0,financialStatus:"settled"});
    expect(await db.select().from(s.commandPayments).where(eq(s.commandPayments.commandId,zero.command.id))).toHaveLength(0);
    expect(await db.select().from(s.ledgerEntries).where(eq(s.ledgerEntries.commandId,zero.command.id))).toHaveLength(0);
    const [pureComm]=await db.select().from(s.commissionEntries).where(eq(s.commissionEntries.commandId,zero.command.id));expect(pureComm).toMatchObject({calculationBaseCents:6900,commissionCents:3450,professionalProfileId:prof1,status:"due",ruleScopeSnapshot:"package_paid_session",rateBpsSnapshot:5000});
    expect((await close(zero,e.id,0)).deduplicated).toBe(true);
    const hetero=await make([prof1]);await close(hetero,he.id,0);
    const [heteroSnapshot]=await db.select().from(s.packageSessionValueSnapshots).where(eq(s.packageSessionValueSnapshots.commandId,hetero.command.id));expect(heteroSnapshot).toMatchObject({baseCents:3333,ordinals:[2]});
    const wrongHetero=await make([prof1]);await expect(close(wrongHetero,he.id,0)).rejects.toThrow("deste serviço");
    const bad=await make([prof1]);await expect(close(bad,badE.id,0)).rejects.toThrow("base líquida");
    expect((await db.select().from(s.commandItems).where(eq(s.commandItems.id,bad.items[0]!.id)))[0]).toMatchObject({netAmountCents:7900,servicePerformed:false});
    const mixed=await make([prof1,prof2],9000);
    const [account]=await db.insert(s.financialAccounts).values({organizationId,locationId,name:"Banco fictício",accountType:"bank_account"}).returning();
    const [pix]=await db.insert(s.paymentMethods).values({organizationId,locationId,name:"PIX fictício",methodType:"pix",destinationLabel:"Banco fictício",destinationAccountId:account!.id}).returning();
    for(const amount of [5000,4000])await db.insert(s.commandPayments).values({organizationId,locationId,commandId:mixed.command.id,paymentMethodId:pix!.id,methodNameSnapshot:"PIX fictício",methodTypeSnapshot:"pix",destinationLabelSnapshot:"Banco fictício",appliedAmountCents:amount,tenderedAmountCents:amount,netAmountCents:amount,expectedSettlementDate:"2026-12-31"});
    await close(mixed,e.id,9000);
    expect((await db.select().from(s.commandItems).where(eq(s.commandItems.commandId,mixed.command.id))).every(i=>i.servicePerformed)).toBe(true);
    const c=await db.select().from(s.commissionEntries).where(eq(s.commissionEntries.commandId,mixed.command.id));
    expect(c.find(r=>r.commandItemId===mixed.items[0]!.id)).toMatchObject({calculationBaseCents:6900,commissionCents:3450,professionalProfileId:prof1});
    expect(c.find(r=>r.commandItemId===mixed.items[1]!.id)).toMatchObject({calculationBaseCents:6900,commissionCents:3450,professionalProfileId:prof2});
    expect(c.find(r=>r.serviceId===otherService)).toMatchObject({calculationBaseCents:9000,commissionCents:3600});
    expect((await db.select().from(s.ledgerEntries).where(eq(s.ledgerEntries.commandId,mixed.command.id))).reduce((n,x)=>n+x.amountCents,0)).toBe(9000);
    expect(await db.select().from(s.fiscalDocuments)).toHaveLength(0);
    const r1=await make([prof1]),r2=await make([prof2]);
    const concurrent=await Promise.allSettled([close(r1,raceE.id,0),close(r2,raceE.id,0)]);
    expect(concurrent.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    expect((await db.select().from(s.packageSessionLedger).where(eq(s.packageSessionLedger.balanceId,raceSale.id))).length).toBe(1);
    const aborted=await make([prof1]);
    registerFinanceLifecycleHooks({onCommandClosed:async p=>{if(p.commandId===aborted.command.id)throw new Error("synthetic checkout abort");}});
    await expect(close(aborted,e.id,0)).rejects.toThrow("synthetic checkout abort");
    expect(await db.select().from(s.packageSessionLedger).where(eq(s.packageSessionLedger.commandId,aborted.command.id))).toHaveLength(0);
    expect(await db.select().from(s.commissionEntries).where(eq(s.commissionEntries.commandId,aborted.command.id))).toHaveLength(0);
    expect((await db.select().from(s.commandItems).where(eq(s.commandItems.id,aborted.items[0]!.id)))[0]).toMatchObject({netAmountCents:7900,servicePerformed:false});
    registerFinanceLifecycleHooks({onCommandClosed:async()=>{}});
    const [pureRedemption]=await db.select().from(s.packageSessionLedger).where(eq(s.packageSessionLedger.commandId,zero.command.id));
    const [closed]=await db.select().from(s.commands).where(eq(s.commands.id,zero.command.id));
    await db.update(s.commissionEntries).set({status:"settled",dueCents:0}).where(eq(s.commissionEntries.id,pureComm!.id));
    const refund=(packageReversals:unknown[])=>refundClosedCommand({...context,actor:manager,commandId:zero.command.id,input:{expectedCommandVersion:closed!.version,reason:"Gestão confirmou serviço não realizado",packageReversals}});
    await expect(refund([])).rejects.toThrow("não realização");
    await refund([{redemptionId:pureRedemption!.id,confirmServiceNotPerformed:true}]);
    const history=await db.select().from(s.commissionEntries).where(eq(s.commissionEntries.commandId,zero.command.id));
    expect(history.find(x=>x.entryKind==="original")).toMatchObject({status:"settled",commissionCents:3450});
    expect(history.find(x=>x.entryKind==="reversal")).toMatchObject({status:"adjusted",commissionCents:-3450,dueCents:-3450});
    expect((await db.select().from(s.packageSessionLedger).where(eq(s.packageSessionLedger.commandId,zero.command.id))).map(x=>x.eventType).sort()).toEqual(["redeem","reverse"]);
    await expect(refund([{redemptionId:pureRedemption!.id,confirmServiceNotPerformed:true}])).rejects.toThrow("estornada");
    expect((await db.select().from(s.legacyPackageBalances).where(eq(s.legacyPackageBalances.id,sale.id)))[0]).toMatchObject({remainingSessions:8,creditCents:55200,saleValueCents:69000});
    // Exact cents reused after reversal; legacy credit unchanged.
    expect(await db.select().from(s.packageSessionValueSnapshots).where(eq(s.packageSessionValueSnapshots.balanceId,sale.id))).toHaveLength(3);
    expect(he).toBeDefined();
  },90000);
});

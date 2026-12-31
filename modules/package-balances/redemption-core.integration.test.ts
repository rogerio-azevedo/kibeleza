import {afterAll,beforeAll,describe,expect,it,vi} from "vitest";
import {and,eq,sql} from "drizzle-orm";
import {readFile} from "node:fs/promises";
import {getDb,closeDb} from "@/db";
import * as s from "@/db/schema";
import {seedSynthetic05ABaseFor05C} from "@/modules/migration-05c/synthetic-fixtures";
import {resetAndMigrateTestDatabase,TEST_DATABASE_URL} from "@/tests/helpers/test-db";
import {approvePackageEligibilityTx,packageRedemptionPilotEnabled,redeemPackageSessionTx,reversePackageSessionTx,revokePackageEligibilityTx} from "./redemption-core";
describe.skipIf(!process.env.TEST_DATABASE_URL)("Resgate de pacotes exclusivamente em PG descartável",()=>{
  beforeAll(()=>resetAndMigrateTestDatabase(TEST_DATABASE_URL),30000);
  afterAll(async()=>{vi.unstubAllEnvs();await closeDb();});
  it("composição explícita e venda individual, escopo/validade, saldo, competição, idempotência, estorno, rollback e zero efeito financeiro",async()=>{
    const db=getDb(),base=await seedSynthetic05ABaseFor05C({db,orgSlug:"pkg-core-fixture",locationSlug:"matriz"});
    const other=await seedSynthetic05ABaseFor05C({db,orgSlug:"pkg-other-fixture",locationSlug:"matriz"});
    const organizationId=base.organizationId,locationId=base.locationId,customer=base.customerIdByLegacyId.get("7001")!,otherCustomer=base.customerIdByLegacyId.get("7002")!,service=base.serviceIdByLegacyId.get("8001")!,otherService=base.serviceIdByLegacyId.get("8002")!,prof=base.professionalIdByLegacyId.get("9001")!;
    const scope={organizationId,locationId,actorUserId:"synthetic-manager"};
    await db.insert(s.user).values([{id:scope.actorUserId,name:"Gestor sintético",email:"gestor@pkg.test"},{id:"synthetic-reception",name:"Recepção sintética",email:"recepcao@pkg.test"}]);
    for(const [u,role] of [[scope.actorUserId,"gestor"],["synthetic-reception","recepcionista"]] as const){
      const [m]=await db.insert(s.memberships).values({organizationId,locationId,userId:u,scopeType:"location"}).returning();
      await db.insert(s.roleAssignments).values({organizationId,locationId,membershipId:m!.id,roleCode:role});
    }
    const [batch]=await db.insert(s.legacyMigrationBatches).values({organizationId,locationId,batchKind:"package_sales",sourceSystem:"appbeleza",mode:"apply",status:"applied",parserVersion:"synthetic",manifestChecksum:"synthetic-pkg-core"}).returning();
    const [catalog]=await db.insert(s.legacyPackageCatalog).values({organizationId,locationId,batchId:batch!.id,kind:"package",legacyId:"1",description:"NOME NÃO PROVA COMPOSIÇÃO",sourcePayload:{fixture:true}}).returning();
    const makeBalance=async(n:number,remainingSessions:number,extra:Partial<typeof s.legacyPackageBalances.$inferInsert>={})=>(await db.insert(s.legacyPackageBalances).values({organizationId,locationId,batchId:batch!.id,catalogId:catalog!.id,customerProfileId:customer,legacySaleId:String(n),description:"Pacote sintético",totalSessions:remainingSessions+2,usedSessions:2,remainingSessions,creditCents:12345,saleValueCents:50000,expiryStatus:"not_reported",expiryDate:null,sourcePayload:{fixture:true},...extra}).returning())[0]!;
    const one=await makeBalance(10,1),many=await makeBalance(11,4),unapproved=await makeBalance(12,2),expired=await makeBalance(13,2,{expiryStatus:"reported",expiryDate:"2000-01-01"}),review=await makeBalance(14,2,{expiryStatus:"review_required",expiryDate:"2163-10-19"});
    const foreign=await makeBalance(15,1,{customerProfileId:otherCustomer});
    let n=1;
    const makeItem=async(qty=1,extra:Partial<typeof s.commandItems.$inferInsert>={},cExtra:Partial<typeof s.commands.$inferInsert>={})=>{
      const [cmd]=await db.insert(s.commands).values({organizationId,locationId,commandNumber:n++,customerProfileId:customer,originType:"walk_in",status:"open",...cExtra}).returning();
      const [item]=await db.insert(s.commandItems).values({organizationId,locationId,commandId:cmd!.id,itemType:"service",originType:"manual",serviceId:service,professionalProfileId:prof,descriptionSnapshot:"Serviço sintético",catalogUnitPriceCents:6000,unitPriceCents:0,grossAmountCents:0,netAmountCents:0,quantity:qty,...extra}).returning();
      return {commandId:cmd!.id,commandItemId:item!.id};
    };
    const approval=(balanceId:string,extra:Partial<Parameters<typeof approvePackageEligibilityTx>[2]>={})=>({balanceId,serviceId:service,serviceUnits:1,sessionsPerRedemption:1,expiryPolicy:"explicit_no_expiry" as const,compositionEvidence:"Gestão confirmou serviço e quantidade",balanceEvidence:"Gestão conferiu venda e ausência de validade",...extra});
    const approve=(balanceId:string,extra:Partial<Parameters<typeof approvePackageEligibilityTx>[2]>={})=>db.transaction(tx=>approvePackageEligibilityTx(tx,scope,approval(balanceId,extra)));
    vi.stubEnv("KB_PACKAGE_REDEMPTION_PILOT","off");
    vi.stubEnv("KB_PACKAGE_REDEMPTION_SCOPE",`${organizationId}:${locationId}`);
    expect(packageRedemptionPilotEnabled(scope)).toBe(false);
    await expect(approve(one.id)).rejects.toThrow("Piloto");
    vi.stubEnv("KB_PACKAGE_REDEMPTION_PILOT","on");
    await expect(db.transaction(tx=>approvePackageEligibilityTx(tx,{...scope,actorUserId:"synthetic-reception"},approval(one.id)))).rejects.toThrow("autorização");
    await expect(approve(expired.id,{expiryPolicy:"source_reported"})).rejects.toThrow("expirado");
    await expect(approve(review.id)).rejects.toThrow("revisão");
    await expect(approve(one.id,{expiryPolicy:"source_reported"})).rejects.toThrow("Ausência");
    const e1=await approve(one.id),em=await approve(many.id),ef=await approve(foreign.id);
    expect((await approve(one.id)).id).toBe(e1.id);
    expect(await db.select().from(s.packageServiceCompositions)).toHaveLength(1);
    await expect(approve(unapproved.id,{sessionsPerRedemption:2})).rejects.toThrow("diferente");
    expect(await db.select().from(s.packageBalanceEligibilities).where(eq(s.packageBalanceEligibilities.balanceId,unapproved.id))).toHaveLength(0);
    const cmd1=await makeItem(),cmd2=await makeItem(),wrong=await makeItem(1,{serviceId:otherService}),paid=await makeItem(1,{unitPriceCents:100,grossAmountCents:100,netAmountCents:100});
    const use=(cmd:typeof cmd1,eligibilityId:string,k:string,actorUserId="synthetic-reception")=>db.transaction(tx=>redeemPackageSessionTx(tx,{...scope,actorUserId},{...cmd,eligibilityId,idempotencyKey:k,reason:"Consumo confirmado no checkout"}));
    await expect(use(cmd1,ef.id,"wrong-customer-01")).rejects.toThrow("cliente/serviço");
    await expect(use(wrong,e1.id,"wrong-service-01")).rejects.toThrow("cliente/serviço");
    await expect(use(paid,e1.id,"charged-line-01")).rejects.toThrow("sem cobrança");
    const race=await Promise.allSettled([use(cmd1,e1.id,"one-session-a"),use(cmd2,e1.id,"one-session-b")]);
    expect(race.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    expect(race.filter(r=>r.status==="rejected")).toHaveLength(1);
    const winner=race[0]!.status==="fulfilled"?cmd1:cmd2,winKey=race[0]!.status==="fulfilled"?"one-session-a":"one-session-b";
    const redeemed=await use(winner,e1.id,winKey);expect(redeemed).toMatchObject({status:"already_redeemed",sessions:1,availableSessions:0});
    await expect(use(winner,em.id,"duplicate-item-01")).rejects.toThrow("já teve resgate");
    await expect(use(cmd1.commandId===winner.commandId?cmd2:cmd1,em.id,winKey)).rejects.toThrow("Chave");
    // Multi-quantity item consumes exactly three and never touches money.
    const multiple=await makeItem(3),multi=await use(multiple,em.id,"three-sessions-01");expect(multi).toMatchObject({status:"redeemed",sessions:3,availableSessions:1});
    const tooMuch=await makeItem(2);await expect(use(tooMuch,em.id,"not-enough-01")).rejects.toThrow("insuficiente");
    const last=await makeItem();
    // Outer transaction rollback (future checkout failure) undoes session + audit together.
    await expect(db.transaction(async tx=>{await redeemPackageSessionTx(tx,scope,{...last,eligibilityId:em.id,idempotencyKey:"rolled-back-01",reason:"Simulação checkout abortado"});throw new Error("checkout abortado");})).rejects.toThrow("checkout abortado");
    expect(await db.select().from(s.packageSessionLedger).where(eq(s.packageSessionLedger.idempotencyKey,"rolled-back-01"))).toHaveLength(0);
    expect((await use(last,em.id,"after-rollback-01")).availableSessions).toBe(0);
    const reverse=(k:string)=>db.transaction(tx=>reversePackageSessionTx(tx,scope,{redemptionId:redeemed.eventId,idempotencyKey:k,reason:"Atendimento cancelado sem realização"}));
    await expect(reverse("reverse-winner-01")).rejects.toThrow("não realizado");
    await db.update(s.commandItems).set({status:"removed",servicePerformed:false,removalReason:"Atendimento cancelado",removedAt:new Date()}).where(eq(s.commandItems.id,winner.commandItemId));
    expect(await reverse("reverse-winner-01")).toMatchObject({status:"reversed",sessions:1,availableSessions:1});
    expect(await reverse("reverse-winner-01")).toMatchObject({status:"already_reversed",availableSessions:1});
    await expect(reverse("reverse-winner-02")).rejects.toThrow("já estornado");
    expect(await use(winner,e1.id,winKey)).toMatchObject({status:"already_reversed",availableSessions:1});
    await db.transaction(tx=>revokePackageEligibilityTx(tx,scope,e1.id,"Gestão revogou elegibilidade"));
    await expect(use(await makeItem(),e1.id,"revoked-eligibility")).rejects.toThrow("revogada");
    // An explicit generic legacy marker + selected, approved sale can cover a
    // service line while a separate avulso line keeps its actual payable total.
    const mixedBalance=await makeBalance(16,2),mixedEligibility=await approve(mixedBalance.id);
    const [appt]=await db.insert(s.appointments).values({organizationId,locationId,customerProfileId:customer,professionalProfileId:prof,serviceId:service,startsAt:new Date("2027-01-04T12:00:00Z"),endsAt:new Date("2027-01-04T12:30:00Z"),timezone:"America/Cuiaba",serviceNameSnapshot:"Sintético",durationMinutesSnapshot:30,status:"completed",isLegacyImport:true,legacyAppointmentId:"900001",legacyPackageRef:"pacote_legado"}).returning();
    const mixed=await makeItem(1,{appointmentId:appt!.id,appointmentLinkActive:true,originType:"appointment"},{originType:"appointment",subtotalServicesCents:7000,grossSubtotalCents:7000,netTotalCents:7000});
    const [avulso]=await db.insert(s.commandItems).values({organizationId,locationId,commandId:mixed.commandId,itemType:"service",originType:"manual",serviceId:otherService,professionalProfileId:prof,descriptionSnapshot:"Avulso sintético",quantity:1,unitPriceCents:7000,grossAmountCents:7000,netAmountCents:7000}).returning();
    const beforeMixed=(await db.select().from(s.commands).where(eq(s.commands.id,mixed.commandId)))[0];
    await expect(use(mixed,mixedEligibility.id,"marker-unconfirmed")).rejects.toThrow("Referência");
    await db.update(s.appointments).set({legacyPackageRef:mixedBalance.legacySaleId}).where(eq(s.appointments.id,appt!.id));
    await expect(db.transaction(tx=>redeemPackageSessionTx(tx,scope,{...mixed,eligibilityId:mixedEligibility.id,idempotencyKey:"specific-marker",reason:"Gestão conferiu pacote marcado",expectedLegacyPackageRef:mixedBalance.legacySaleId}))).rejects.toThrow("ID específico");
    await db.update(s.appointments).set({legacyPackageRef:"pacote_legado"}).where(eq(s.appointments.id,appt!.id));
    const confirmed=await db.transaction(tx=>redeemPackageSessionTx(tx,scope,{...mixed,eligibilityId:mixedEligibility.id,idempotencyKey:"marker-confirmed",reason:"Gestão conferiu pacote marcado",expectedLegacyPackageRef:"pacote_legado"}));
    expect(confirmed).toMatchObject({status:"redeemed",sessions:1,availableSessions:1});
    expect((await db.select().from(s.commands).where(eq(s.commands.id,mixed.commandId)))[0]).toEqual(beforeMixed);
    expect((await db.select().from(s.commandItems).where(eq(s.commandItems.id,avulso!.id)))[0]).toEqual(avulso);
    // Future system still needs checkout integration; no payment was created by ledger.
    vi.stubEnv("KB_PACKAGE_REDEMPTION_SCOPE",`${other.organizationId}:${other.locationId}`);
    await expect(use(await makeItem(),em.id,"wrong-tenant-pilot")).rejects.toThrow("Piloto");
    // Opening quantities and monetary values remain immutable; only session ledger records.
    const opening=await db.select().from(s.legacyPackageBalances).where(eq(s.legacyPackageBalances.id,many.id));expect(opening[0]).toMatchObject({remainingSessions:4,usedSessions:2,creditCents:12345,saleValueCents:50000});
    const ledger=await db.select().from(s.packageSessionLedger);expect(ledger).toHaveLength(5);
    expect(ledger.filter(l=>l.eventType==="redeem").reduce((a,l)=>a+l.sessions,0)).toBe(6);
    expect(await db.select().from(s.commandPayments)).toHaveLength(0);expect(await db.select().from(s.ledgerEntries)).toHaveLength(0);
    expect(await db.select().from(s.commissionEntries)).toHaveLength(0);expect(await db.select().from(s.fiscalDocuments)).toHaveLength(0);expect(await db.select().from(s.stockMovements)).toHaveLength(0);
    await expect(db.update(s.packageSessionLedger).set({reason:"Alteração indevida"}).where(eq(s.packageSessionLedger.id,redeemed.eventId))).rejects.toThrow();
    await expect(db.delete(s.packageSessionLedger).where(eq(s.packageSessionLedger.id,redeemed.eventId))).rejects.toThrow();
    await expect(db.execute(sql.raw(await readFile("drizzle/rollback/0021_package_session_redemption_down.sql","utf8")))).rejects.toThrow();
    expect((await db.select().from(s.auditEvents).where(and(eq(s.auditEvents.organizationId,organizationId),eq(s.auditEvents.action,"package.session.redeemed"))))).toHaveLength(4);
  },60000);
});

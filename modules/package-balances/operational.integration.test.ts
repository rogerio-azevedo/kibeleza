import {afterAll,beforeAll,describe,expect,it,vi} from "vitest";
import {eq} from "drizzle-orm";
import {getDb,closeDb} from "@/db";
import * as s from "@/db/schema";
import {seedSynthetic05ABaseFor05C} from "@/modules/migration-05c/synthetic-fixtures";
import {resetAndMigrateTestDatabase,TEST_DATABASE_URL} from "@/tests/helpers/test-db";
import {configurePackageSale,previewPackageContract,approvePackageAppointment,getAppointmentOperationalPackage,getOperationalCommandPackages} from "./operational-service";
import {openCommand,updateCommandItem,addCommandItem} from "@/modules/commands/service";
import {closeCommandCheckout,refundClosedCommand} from "@/modules/finance/service";
import {listCustomerPackageBalances,listUnitCustomerPackageBalances,getDailyPackageDetail} from "./service";
import {recordCommandPayment} from "@/modules/payments/service";
import type {AuthenticatedActor} from "@/modules/auth/session";
import {getTodayIsoInTimeZone,zonedDateMinuteToUtc} from "@/lib/time-slots";

describe.skipIf(!process.env.TEST_DATABASE_URL)("Gestão e agenda pacote até checkout (PG isolado)",()=>{
  beforeAll(()=>resetAndMigrateTestDatabase(TEST_DATABASE_URL),30000);
  afterAll(async()=>{vi.unstubAllEnvs();await closeDb();});
  it("aprovação de composição, autorização de reserva legada sem comanda, consumo puro, adicional avulso e estorno",async()=>{
    const db=getDb(),b=await seedSynthetic05ABaseFor05C({db,orgSlug:"operacao-pkg-fixture",locationSlug:"matriz"});
    const organizationId=b.organizationId,locationId=b.locationId,customer=b.customerIdByLegacyId.get("7001")!,service=b.serviceIdByLegacyId.get("8001")!,extra=b.serviceIdByLegacyId.get("8002")!,prof=b.professionalIdByLegacyId.get("9001")!;
    const manager:AuthenticatedActor={userId:"pkg-owner",sessionId:"fixture",email:"owner@fixture.test",name:"Gestor",accountStatus:"active",sessionExpiresAt:new Date(Date.now()+3600000)};
    const recep:AuthenticatedActor={...manager,userId:"pkg-recep",email:"recep@fixture.test",name:"Recepção"};
    for(const [a,role] of [[manager,"proprietario"],[recep,"recepcionista"]] as const){
      await db.insert(s.user).values({id:a.userId,name:a.name,email:a.email,emailVerified:true,accountStatus:"active"});
      const [m]=await db.insert(s.memberships).values({organizationId,locationId,userId:a.userId,scopeType:"location"}).returning();
      await db.insert(s.roleAssignments).values({organizationId,locationId,membershipId:m!.id,roleCode:role});
    }
    const mg={actor:manager,organizationSlug:"operacao-pkg-fixture",locationSlug:"matriz"},rx={...mg,actor:recep};
    const [batch]=await db.insert(s.legacyMigrationBatches).values({organizationId,locationId,batchKind:"package_sales",sourceSystem:"appbeleza",mode:"apply",status:"applied",parserVersion:"synthetic",manifestChecksum:"pkg-operational-fixture"}).returning();
    const [catalog]=await db.insert(s.legacyPackageCatalog).values({organizationId,locationId,batchId:batch!.id,kind:"package",legacyId:"10",description:"Pacote sintético",sourcePayload:{fixture:true}}).returning();
    const [bal]=await db.insert(s.legacyPackageBalances).values({organizationId,locationId,batchId:batch!.id,catalogId:catalog!.id,customerProfileId:customer,legacySaleId:"50",description:"Pacote sintético",totalSessions:10,usedSessions:7,remainingSessions:3,saleValueCents:69000,creditCents:20700,expiryStatus:"not_reported",sourcePayload:{fixture:true}}).returning();
    await db.update(s.services).set({bookable:true,priceCents:9000}).where(eq(s.services.id,extra));
    await db.insert(s.professionalServices).values({organizationId,locationId,professionalProfileId:prof,serviceId:extra});
    const setup={balanceId:bal!.id,mode:"homogeneous" as const,confirmedNetPaidCents:69000,expiryPolicy:"explicit_no_expiry" as const,evidence:"Gestão comprovou composição, validade, pagamento e taxa",lines:[{serviceId:service,serviceUnits:1,sessionsPerRedemption:1,totalSessions:10,historicalUsedSessions:7,netPaidCents:69000,commissionRateBps:5000}]};
    vi.stubEnv("KB_PACKAGE_REDEMPTION_SCOPE",`${organizationId}:${locationId}`);vi.stubEnv("KB_PACKAGE_REDEMPTION_PILOT","off");
    await expect(configurePackageSale({...mg,input:setup})).rejects.toThrow("Piloto");
    vi.stubEnv("KB_PACKAGE_REDEMPTION_PILOT","on");
    await expect(configurePackageSale({...rx,input:setup})).rejects.toThrow();
    expect(await configurePackageSale({...mg,input:setup})).toMatchObject({version:1,netPaidCents:69000});
    const dateIso=getTodayIsoInTimeZone("America/Cuiaba");
    let counter=0;
    const make=async(extra:Partial<typeof s.appointments.$inferInsert>={})=>{
      const start=480+counter*45;
      return (await db.insert(s.appointments).values({organizationId,locationId,customerProfileId:customer,professionalProfileId:prof,serviceId:service,startsAt:zonedDateMinuteToUtc(dateIso,start,"America/Cuiaba"),endsAt:zonedDateMinuteToUtc(dateIso,start+30,"America/Cuiaba"),timezone:"America/Cuiaba",serviceNameSnapshot:"Escova fixture",durationMinutesSnapshot:30,priceCentsSnapshot:7900,status:"scheduled",isLegacyImport:true,legacyAppointmentId:String(1000+counter++),legacyPackageRef:"pacote_legado",...extra}).returning())[0]!;
    };
    const appt=await make(),specific=await make({legacyPackageRef:"50"}),coded=await make({legacyCommandCode:"90001"}),completed=await make({status:"completed"});
    const op=await getAppointmentOperationalPackage({...mg,appointmentId:appt.id});expect(op).toMatchObject({enabled:true,canApprove:true,canOpen:false});
    expect(op.options).toHaveLength(1);
    const eligibilityId=op.options[0]!.eligibilityId;
    for(const a of [specific,coded,completed])await expect(approvePackageAppointment({...mg,appointmentId:a.id,eligibilityId,confirmPendingAttendance:true})).rejects.toThrow();
    await expect(openCommand({...rx,input:{appointmentIds:[appt.id]}})).rejects.toThrow("protegido");
    await expect(approvePackageAppointment({...rx,appointmentId:appt.id,eligibilityId,confirmPendingAttendance:true})).rejects.toThrow();
    const approved=await approvePackageAppointment({...mg,appointmentId:appt.id,eligibilityId,confirmPendingAttendance:true});
    const approvedOp=await getAppointmentOperationalPackage({...rx,appointmentId:appt.id});expect(approvedOp).toMatchObject({approvalId:approved.approvalId,canApprove:false,canOpen:true});
    const opened=await openCommand({...rx,input:{appointmentIds:[appt.id],packageAppointmentApprovalId:approved.approvalId,idempotencyKey:"pkg-test-"+appt.id}});
    const id=opened.command.id,item=opened.command.items[0]!;
    await expect(openCommand({...rx,input:{appointmentIds:[appt.id],packageAppointmentApprovalId:approved.approvalId}})).rejects.toThrow();
    let done=await updateCommandItem({...rx,commandId:id,itemId:item.id,input:{expectedVersion:opened.command.version,servicePerformed:true}});
    const packageContext=await getOperationalCommandPackages({...rx,commandId:id});expect(packageContext.required[item.id]).toMatchObject({eligibilityId,marker:"pacote_legado"});
    await expect(closeCommandCheckout({...rx,commandId:id,input:{expectedCommandVersion:done.version}})).rejects.toThrow("não cobrar");
    // Add paid service with real service action, stage PIX, then close only the avulso amount.
    done=await addCommandItem({...rx,commandId:id,input:{expectedVersion:done.version,itemType:"service",serviceId:extra,professionalProfileId:prof}});
    const [acct]=await db.insert(s.financialAccounts).values({organizationId,locationId,name:"Banco fixture",accountType:"bank_account"}).returning();
    const [pix]=await db.insert(s.paymentMethods).values({organizationId,locationId,name:"PIX fixture",methodType:"pix",destinationLabel:"Banco fixture",destinationAccountId:acct!.id,effectiveFrom:"2026-01-01"}).returning();
    const pay=await recordCommandPayment({...rx,commandId:id,input:{expectedCommandVersion:done.version,paymentMethodId:pix!.id,appliedAmountCents:9000}});
    const out=await closeCommandCheckout({...rx,commandId:id,input:{expectedCommandVersion:pay.commandVersion,checkoutIdempotencyKey:"pkg-checkout-operational",expectedPayableCents:9000,packageSelections:[{commandItemId:item.id,eligibilityId,expectedItemQuantity:1,expectedLegacyPackageRef:"pacote_legado",reason:"Sessão conferida na recepção"}]}});
    expect(out.command).toMatchObject({status:"closed",netTotalCents:9000});
    expect((await db.select().from(s.ledgerEntries).where(eq(s.ledgerEntries.commandId,id))).reduce((n,v)=>n+v.amountCents,0)).toBe(9000);
    const receipt=await getOperationalCommandPackages({...rx,commandId:id});expect(receipt.receipts).toHaveLength(1);
    const [comp]=await db.select().from(s.packageSessionValueSnapshots).where(eq(s.packageSessionValueSnapshots.commandId,id));expect(comp).toMatchObject({baseCents:6900});
    const [com]=await db.select().from(s.commissionEntries).where(eq(s.commissionEntries.id,comp!.commissionEntryId));expect(com).toMatchObject({commissionCents:3450,rateBpsSnapshot:5000});
    await expect(refundClosedCommand({...mg,commandId:id,input:{expectedCommandVersion:out.command.version,reason:"Teste estorno sem confirmação"}})).rejects.toThrow("não realização");
    await refundClosedCommand({...mg,commandId:id,input:{expectedCommandVersion:out.command.version,reason:"Gestão confirmou sessão não realizada",packageReversals:[{redemptionId:receipt.receipts[0]!.redemptionId,confirmServiceNotPerformed:true}]}});
    expect((await getOperationalCommandPackages({...rx,commandId:id})).receipts[0]).toMatchObject({reversed:true});
    expect(await db.select().from(s.fiscalDocuments)).toHaveLength(0);
    // Another reservation authorized, then entirely covered: no payment fake.
    const pure=await make(),pa=await approvePackageAppointment({...mg,appointmentId:pure.id,eligibilityId,confirmPendingAttendance:true});
    const po=await openCommand({...rx,input:{appointmentIds:[pure.id],packageAppointmentApprovalId:pa.approvalId}});
    const pd=await updateCommandItem({...rx,commandId:po.command.id,itemId:po.command.items[0]!.id,input:{expectedVersion:po.command.version,servicePerformed:true}});
    const closed=await closeCommandCheckout({...rx,commandId:pd.id,input:{expectedCommandVersion:pd.version,checkoutIdempotencyKey:"pkg-checkout-pure",expectedPayableCents:0,packageSelections:[{commandItemId:pd.items[0]!.id,eligibilityId,expectedItemQuantity:1,expectedLegacyPackageRef:"pacote_legado",reason:"Sessão conferida na recepção"}]}});
    expect(closed.command).toMatchObject({netTotalCents:0,status:"closed"});
    expect(await db.select().from(s.commandPayments).where(eq(s.commandPayments.commandId,pd.id))).toHaveLength(0);
  },90000);
  it("abertura: 10 sessões pagas + 1 brinde, 5 usadas versus 4 da origem; bloqueio independente, prévia e reversão",async()=>{
    const db=getDb(),b=await seedSynthetic05ABaseFor05C({db,orgSlug:"contract-pkg-fixture",locationSlug:"matriz"});
    const organizationId=b.organizationId,locationId=b.locationId,customer=b.customerIdByLegacyId.get("7001")!,service=b.serviceIdByLegacyId.get("8001")!,gift=b.serviceIdByLegacyId.get("8002")!,prof=b.professionalIdByLegacyId.get("9001")!;
    const manager:AuthenticatedActor={userId:"contract-owner",sessionId:"fixture",email:"contract-owner@fixture.test",name:"Gestor",accountStatus:"active",sessionExpiresAt:new Date(Date.now()+3600000)};
    await db.insert(s.user).values({id:manager.userId,name:manager.name,email:manager.email,emailVerified:true,accountStatus:"active"});
    const [m]=await db.insert(s.memberships).values({organizationId,locationId,userId:manager.userId,scopeType:"location"}).returning();
    await db.insert(s.roleAssignments).values({organizationId,locationId,membershipId:m!.id,roleCode:"proprietario"});
    const mg={actor:manager,organizationSlug:"contract-pkg-fixture",locationSlug:"matriz"};
    const [batch]=await db.insert(s.legacyMigrationBatches).values({organizationId,locationId,batchKind:"package_sales",sourceSystem:"appbeleza",mode:"apply",status:"applied",parserVersion:"synthetic",manifestChecksum:"contract-pkg-fixture"}).returning();
    const [catalog]=await db.insert(s.legacyPackageCatalog).values({organizationId,locationId,batchId:batch!.id,kind:"package",legacyId:"20",description:"Pacote sintético",sourcePayload:{fixture:true}}).returning();
    const [bal]=await db.insert(s.legacyPackageBalances).values({organizationId,locationId,batchId:batch!.id,catalogId:catalog!.id,customerProfileId:customer,legacySaleId:"60",description:"Pacote sintético",totalSessions:10,usedSessions:4,remainingSessions:6,saleValueCents:69000,creditCents:41400,expiryStatus:"not_reported",sourcePayload:{fixture:true}}).returning();
    await db.update(s.services).set({bookable:true,priceCents:9000}).where(eq(s.services.id,gift));
    await db.insert(s.professionalServices).values({organizationId,locationId,professionalProfileId:prof,serviceId:gift});
    const dateIso=getTodayIsoInTimeZone("America/Cuiaba");
    const setup:import("./operational-contract").PackageSetupInput={balanceId:bal!.id,mode:"explicit_multiservice",confirmedNetPaidCents:69000,expiryPolicy:"explicit_no_expiry",evidence:"Contrato e atendimentos reais conferidos pela gestão",contract:{checkedDate:dateIso,discrepancyReason:"Brinde adicional e divergência de uma sessão utilizada na origem",previewDigest:"0".repeat(64)},lines:[{serviceId:service,serviceUnits:1,sessionsPerRedemption:1,totalSessions:10,historicalUsedSessions:5,netPaidCents:69000,commissionRateBps:5000},{serviceId:gift,serviceUnits:1,sessionsPerRedemption:1,totalSessions:1,historicalUsedSessions:0,netPaidCents:0,commissionRateBps:null}]};
    vi.stubEnv("KB_PACKAGE_REDEMPTION_SCOPE",`${organizationId}:${locationId}`);vi.stubEnv("KB_PACKAGE_REDEMPTION_PILOT","on");
    const preview=await previewPackageContract({...mg,input:setup});
    expect(preview).toMatchObject({source:{totalSessions:10,usedSessions:4,remainingSessions:6,creditCents:41400},totals:{totalSessions:11,usedSessions:5,remainingSessions:6,creditCents:34500}});
    await expect(configurePackageSale({...mg,input:setup})).rejects.toThrow("Prévia");
    setup.contract!.previewDigest=preview.previewDigest;
    expect(await configurePackageSale({...mg,input:setup})).toMatchObject({version:1,totalSessions:11,historicalUsedSessions:5,remainingValueCents:34500});
    expect(await configurePackageSale({...mg,input:setup})).toMatchObject({version:1});
    expect((await db.select().from(s.legacyPackageBalances).where(eq(s.legacyPackageBalances.id,bal!.id)))[0]).toMatchObject({totalSessions:10,usedSessions:4,creditCents:41400});
    expect(await db.select().from(s.packageContractOpenings).where(eq(s.packageContractOpenings.balanceId,bal!.id))).toHaveLength(1);
    const daily=await listUnitCustomerPackageBalances({...mg,activeOnly:true});
    expect(daily.rows.find(row=>row.id===bal!.id)).toMatchObject({compositionConfirmed:true,noExpiryConfirmed:true,lines:expect.arrayContaining([
      expect.objectContaining({serviceId:service,kind:"paid",contracted:10,used:5,remaining:5,approved:true}),
      expect.objectContaining({serviceId:gift,kind:"gift",contracted:1,used:0,remaining:1,approved:false})
    ])});
    vi.stubEnv("KB_PACKAGE_REDEMPTION_PILOT","off");
    expect((await listUnitCustomerPackageBalances({...mg,activeOnly:true})).rows).toEqual(daily.rows);
    vi.stubEnv("KB_PACKAGE_REDEMPTION_PILOT","on");
    let counter=0;
    const make=async(svc:string)=> (await db.insert(s.appointments).values({organizationId,locationId,customerProfileId:customer,professionalProfileId:prof,serviceId:svc,startsAt:zonedDateMinuteToUtc(dateIso,480+counter*45,"America/Cuiaba"),endsAt:zonedDateMinuteToUtc(dateIso,510+counter*45,"America/Cuiaba"),timezone:"America/Cuiaba",serviceNameSnapshot:"Serviço fixture",durationMinutesSnapshot:30,priceCentsSnapshot:7900,status:"scheduled",isLegacyImport:true,legacyAppointmentId:String(2000+counter++),legacyPackageRef:"pacote_legado"}).returning())[0]!;
    const paid=await make(service),free=await make(gift);
    expect((await getAppointmentOperationalPackage({...mg,appointmentId:paid.id})).options[0]).toMatchObject({availableSessions:6,availableServiceSessions:5});
    expect((await getAppointmentOperationalPackage({...mg,appointmentId:free.id})).options).toHaveLength(0);
    // Explicitly approved zero commission for this synthetic gift, never inferred.
    setup.lines[1]!.commissionRateBps=0;
    setup.contract!.previewDigest=(await previewPackageContract({...mg,input:setup})).previewDigest;
    expect(await configurePackageSale({...mg,input:setup})).toMatchObject({version:2});
    const eligible=(await getAppointmentOperationalPackage({...mg,appointmentId:free.id})).options[0]!;
    expect(eligible).toMatchObject({availableServiceSessions:1});
    const approved=await approvePackageAppointment({...mg,appointmentId:free.id,eligibilityId:eligible.eligibilityId,confirmPendingAttendance:true});
    const opened=await openCommand({...mg,input:{appointmentIds:[free.id],packageAppointmentApprovalId:approved.approvalId}}),item=opened.command.items[0]!;
    const performed=await updateCommandItem({...mg,commandId:opened.command.id,itemId:item.id,input:{expectedVersion:opened.command.version,servicePerformed:true}});
    const closed=await closeCommandCheckout({...mg,commandId:performed.id,input:{expectedCommandVersion:performed.version,checkoutIdempotencyKey:"contract-gift-checkout",expectedPayableCents:0,packageSelections:[{commandItemId:item.id,eligibilityId:eligible.eligibilityId,expectedItemQuantity:1,expectedLegacyPackageRef:"pacote_legado",reason:"Brinde contratual conferido e realizado"}]}});
    expect(closed.command.netTotalCents).toBe(0);
    expect(await db.select().from(s.commandPayments).where(eq(s.commandPayments.commandId,performed.id))).toHaveLength(0);
    const [value]=await db.select().from(s.packageSessionValueSnapshots).where(eq(s.packageSessionValueSnapshots.commandId,performed.id));expect(value!.baseCents).toBe(0);
    const [commission]=await db.select().from(s.commissionEntries).where(eq(s.commissionEntries.id,value!.commissionEntryId));expect(commission!.commissionCents).toBe(0);
    expect((await getAppointmentOperationalPackage({...mg,appointmentId:await make(gift).then(r=>r.id)})).options).toHaveLength(0);
    const detail=await getDailyPackageDetail({...mg,balanceId:bal!.id});
    expect(detail.row.lines).toEqual(expect.arrayContaining([expect.objectContaining({serviceId:gift,kind:"gift",contracted:1,used:1,remaining:0})]));
    expect(detail.history).toMatchObject([{event:"redeem",sessions:1}]);
    expect(detail.audit?.source).toMatchObject({total:10,used:4,remaining:6});
    const recep={...manager,userId:"contract-recep",email:"contract-recep@fixture.test"};
    await db.insert(s.user).values({id:recep.userId,name:recep.name,email:recep.email,emailVerified:true,accountStatus:"active"});
    const [rm]=await db.insert(s.memberships).values({organizationId,locationId,userId:recep.userId,scopeType:"location"}).returning();
    await db.insert(s.roleAssignments).values({organizationId,locationId,membershipId:rm!.id,roleCode:"recepcionista"});
    const receptionDetail=await getDailyPackageDetail({...mg,actor:recep,balanceId:bal!.id});
    expect(receptionDetail.audit).toBeNull();
    expect(JSON.stringify(receptionDetail.history)).not.toContain("reason");
    await expect(getDailyPackageDetail({...mg,balanceId:"00000000-0000-4000-8000-000000000004"})).rejects.toMatchObject({code:"NOT_FOUND"});

    await refundClosedCommand({...mg,commandId:performed.id,input:{expectedCommandVersion:closed.command.version,reason:"Gestão confirma que brinde não foi realizado",packageReversals:[{redemptionId:value!.redemptionId,confirmServiceNotPerformed:true}]}});
    expect((await getAppointmentOperationalPackage({...mg,appointmentId:await make(gift).then(r=>r.id)})).options[0]).toMatchObject({availableServiceSessions:1});
    const reversed=await getDailyPackageDetail({...mg,balanceId:bal!.id});
    expect(reversed.row.lines).toEqual(expect.arrayContaining([expect.objectContaining({serviceId:gift,used:0,remaining:1})]));
    expect(reversed.history.map(x=>x.event).sort()).toEqual(["redeem","reverse"]);

    expect(await db.select().from(s.fiscalDocuments).where(eq(s.fiscalDocuments.commandId,performed.id))).toHaveLength(0);
    setup.contract!.discrepancyReason="Tentativa de rever posição após consumo auditado";
    setup.contract!.previewDigest=(await previewPackageContract({...mg,input:setup})).previewDigest;
    await expect(configurePackageSale({...mg,input:setup})).rejects.toThrow("Já existe consumo");
    // Distinct sales sharing a catalogue and customer: exhausted legacy sale A
    // still has exactly one documented gift; sale B has 2 paid sessions + gift.
    const [saleA,saleB]=await db.insert(s.legacyPackageBalances).values([10,8].map((used,index)=>({organizationId,locationId,batchId:batch!.id,catalogId:catalog!.id,customerProfileId:customer,legacySaleId:String(61+index),description:"Venda sintética distinta",totalSessions:10,usedSessions:used,remainingSessions:10-used,saleValueCents:69000,creditCents:(10-used)*6900,expiryStatus:"not_reported" as const,sourcePayload:{fixture:true}}))).returning();
    for(const sale of [saleA!,saleB!]){
      const input:import("./operational-contract").PackageSetupInput={...setup,balanceId:sale.id,contract:{checkedDate:dateIso,discrepancyReason:"Contrato comprovou brinde adicional não utilizado",previewDigest:"0".repeat(64)},lines:[{...setup.lines[0]!,historicalUsedSessions:sale.usedSessions},{...setup.lines[1]!,historicalUsedSessions:0}]};
      input.contract!.previewDigest=(await previewPackageContract({...mg,input})).previewDigest;
      await configurePackageSale({...mg,input});
    }
    const bySale=async()=>await listCustomerPackageBalances({...mg,customerProfileId:customer});
    expect((await bySale()).find(v=>v.id===saleA!.id)).toMatchObject({totalSessions:11,usedSessions:10,remainingSessions:1,originRemainingSessions:0,creditCents:0});
    expect((await bySale()).find(v=>v.id===saleB!.id)).toMatchObject({totalSessions:11,usedSessions:8,remainingSessions:3,originRemainingSessions:2});
    expect((await listUnitCustomerPackageBalances({...mg,remainingOnly:true})).rows.some(v=>v.id===saleA!.id)).toBe(true);
    const nextPaid=await make(service),nextGift=await make(gift);
    const paidOptions=(await getAppointmentOperationalPackage({...mg,appointmentId:nextPaid.id})).options;
    expect(paidOptions.some(v=>v.balanceId===saleA!.id)).toBe(false);
    expect(paidOptions.find(v=>v.balanceId===saleB!.id)).toMatchObject({availableServiceSessions:2});
    const giftOptions=(await getAppointmentOperationalPackage({...mg,appointmentId:nextGift.id})).options;
    const optionA=giftOptions.find(v=>v.balanceId===saleA!.id)!;
    expect(optionA).toMatchObject({availableServiceSessions:1,saleReference:"Venda #61"});
    expect(giftOptions.find(v=>v.balanceId===saleB!.id)).toMatchObject({availableServiceSessions:1,saleReference:"Venda #62"});
    const okA=await approvePackageAppointment({...mg,appointmentId:nextGift.id,eligibilityId:optionA.eligibilityId,confirmPendingAttendance:true});
    const openA=await openCommand({...mg,input:{appointmentIds:[nextGift.id],packageAppointmentApprovalId:okA.approvalId}});
    const itemA=openA.command.items[0]!;
    const doneA=await updateCommandItem({...mg,commandId:openA.command.id,itemId:itemA.id,input:{expectedVersion:openA.command.version,servicePerformed:true}});
    const closedA=await closeCommandCheckout({...mg,commandId:doneA.id,input:{expectedCommandVersion:doneA.version,checkoutIdempotencyKey:"contract-exhausted-gift-checkout",expectedPayableCents:0,packageSelections:[{commandItemId:itemA.id,eligibilityId:optionA.eligibilityId,expectedItemQuantity:1,expectedLegacyPackageRef:"pacote_legado",reason:"Brinde da venda esgotada conferido e realizado"}]}});
    expect(closedA.command.netTotalCents).toBe(0);
    expect(await db.select().from(s.commandPayments).where(eq(s.commandPayments.commandId,doneA.id))).toHaveLength(0);
    const [vA]=await db.select().from(s.packageSessionValueSnapshots).where(eq(s.packageSessionValueSnapshots.commandId,doneA.id));expect(vA).toMatchObject({balanceId:saleA!.id,baseCents:0});
    const [cA]=await db.select().from(s.commissionEntries).where(eq(s.commissionEntries.id,vA!.commissionEntryId));expect(cA!.commissionCents).toBe(0);
    expect((await bySale()).find(v=>v.id===saleA!.id)).toMatchObject({remainingSessions:0,originRemainingSessions:0,creditCents:0});
    expect((await bySale()).find(v=>v.id===saleB!.id)).toMatchObject({remainingSessions:3});
    expect((await listUnitCustomerPackageBalances({...mg,remainingOnly:true})).rows.some(v=>v.id===saleA!.id)).toBe(false);
    expect((await db.select().from(s.legacyPackageBalances).where(eq(s.legacyPackageBalances.id,saleA!.id)))[0]).toMatchObject({totalSessions:10,usedSessions:10,remainingSessions:0,creditCents:0});

  },90000);
});

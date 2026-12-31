import {afterAll,beforeAll,describe,expect,it,vi} from "vitest";
import {eq} from "drizzle-orm";
import {getDb,closeDb} from "@/db";
import * as s from "@/db/schema";
import {seedSynthetic05ABaseFor05C} from "@/modules/migration-05c/synthetic-fixtures";
import {resetAndMigrateTestDatabase,TEST_DATABASE_URL} from "@/tests/helpers/test-db";
import {configurePackageSale,approvePackageAppointment,getAppointmentOperationalPackage,getOperationalCommandPackages} from "./operational-service";
import {openCommand,updateCommandItem,addCommandItem} from "@/modules/commands/service";
import {closeCommandCheckout,refundClosedCommand} from "@/modules/finance/service";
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
});

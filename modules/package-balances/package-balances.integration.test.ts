import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { closeDb,getDb } from "@/db";
import * as s from "@/db/schema";
import { resetAndMigrateTestDatabase, TEST_DATABASE_URL } from "@/tests/helpers/test-db";
import { seedSynthetic05ABaseFor05C } from "@/modules/migration-05c/synthetic-fixtures";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { parsePackageSources } from "./parser";
import { importPackageBalances, rollbackPackageBalances } from "./importer";
import { listCustomerPackageBalances,listLegacyPackageCatalog,listUnitCustomerPackageBalances,getAppointmentPackagePreview,getDailyPackageDetail } from "./service";
import { getTodayIsoInTimeZone, zonedDateMinuteToUtc } from "@/lib/time-slots";
import { GET as previewRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/appointments/[appointmentId]/package-preview/route";
import { GET as agendaRoute } from "@/app/api/organizations/[organizationSlug]/locations/[locationSlug]/appointments/route";
import { hashPassword } from "better-auth/crypto";
import { signInWithEmailPassword } from "@/modules/auth/service";
import { extractCookieHeaderFromSetCookie } from "@/tests/helpers/test-db";

const enabled=!!process.env.TEST_DATABASE_URL;
const org="pacotes-ensaio", location="matriz";
async function actorFor(organizationId:string,locationId:string,roleCode:"proprietario"|"profissional"="proprietario"):Promise<AuthenticatedActor>{
  const db=getDb(),userId=crypto.randomUUID(),email=`${userId}@example.invalid`;
  await db.insert(s.user).values({id:userId,email,name:"Gestor fictício",emailVerified:true,accountStatus:"active"});
  const [m]=await db.insert(s.memberships).values({userId,organizationId,locationId,scopeType:"location",status:"active"}).returning();
  await db.insert(s.roleAssignments).values({organizationId,locationId,membershipId:m!.id,roleCode,status:"active"});
  return {userId,email,name:"Gestor fictício",accountStatus:"active",sessionId:crypto.randomUUID(),sessionExpiresAt:new Date(Date.now()+3600000)};
}
const input=()=>parsePackageSources(
  {records:Array.from({length:8},(_,i)=>({legacyPackageId:String(100+i),description:`Pacote fictício ${i}`,salePriceRaw:"900.00",totalPriceRaw:"900.00",registeredAt:"01/01/2026"}))},
  {records:Array.from({length:4},(_,i)=>({legacyComboId:String(200+i),description:`Combo fictício ${i}`,priceRaw:"79,00",durationRaw:"45 Minutos"}))},
  {records:Array.from({length:11},(_,i)=>{
    const total=i===10?9:10,remaining=i<6?2:i<11?1:0;
    const credit=i===10?56:120;
    return {legacySaleId:String(300+i),legacyClientId:String(7001+i%3),legacyPackageId:String(100+i%8),packageDescription:`Pacote fictício ${i%8}`,totalSessions:total,usedSessions:total-remaining,remainingSessions:remaining,creditRaw:String(credit),saleValueRaw:"900.00",expiryRaw:i===1?"19/10/2163":"",soldAt:"01/12/2026 12:00",clientFound:true,catalogFound:true};
  })}
);
describe.skipIf(!enabled)("saldos legados no PostgreSQL descartável",()=>{
  beforeAll(async()=>resetAndMigrateTestDatabase(TEST_DATABASE_URL),30000);
  afterAll(async()=>closeDb());
  it("consulta contextual, concorrência e idempotência, restaura origem staged no rollback sem efeitos em vendas/financeiro",async()=>{
    const db=getDb(),base=await seedSynthetic05ABaseFor05C({db,orgSlug:org,locationSlug:location});
    const other=await seedSynthetic05ABaseFor05C({db,orgSlug:"outro-salao",locationSlug:location});
    const actor=await actorFor(base.organizationId,base.locationId),otherActor=await actorFor(other.organizationId,other.locationId);
    const sources=input();
    expect(sources.summary).toMatchObject({packages:8,combos:4,sales:11,totalSessions:109,usedSessions:92,remainingSessions:17,creditCents:125600,expiryReview:1});
    const [staged]=await db.insert(s.legacyEntityMappings).values({organizationId:base.organizationId,sourceSystem:"appbeleza",entityType:"package_definition",legacyId:"100",sourceDataset:"packages_catalog",rowFingerprint:"old-hash",resolutionStatus:"active",legacyMetadata:{previewOnly:true}}).returning();
    const p={org,location,sources};
    const preview=await importPackageBalances(db,{...p,apply:false});
    expect(preview.status).toBe("previewed");
    expect(await db.select().from(s.legacyPackageBalances)).toHaveLength(0);
    const applied=await Promise.all([importPackageBalances(db,{...p,apply:true}),importPackageBalances(db,{...p,apply:true})]);
    expect(applied.map(x=>x.status).sort()).toEqual(["already_applied","applied"]);
    expect(applied[0]?.batchId).toEqual(applied[1]?.batchId);
    const batchId=applied[0]!.batchId!;
    expect(await db.select().from(s.legacyPackageBalances)).toHaveLength(11);
    expect(await listLegacyPackageCatalog({actor,organizationSlug:org,locationSlug:location})).toHaveLength(12);
    const cid=base.customerIdByLegacyId.get("7001")!;
    const params={actor,organizationSlug:org,locationSlug:location,customerProfileId:cid};
    expect(await listCustomerPackageBalances(params)).toHaveLength(4);
    await expect(listCustomerPackageBalances({...params,actor:otherActor})).rejects.toMatchObject({code:"FORBIDDEN"});
    await expect(listCustomerPackageBalances({...params,actor:otherActor,organizationSlug:"outro-salao"})).rejects.toMatchObject({code:"NOT_FOUND"});
    expect(await listLegacyPackageCatalog({actor:otherActor,organizationSlug:"outro-salao",locationSlug:location})).toHaveLength(0);
    const changed={...sources,manifestChecksum:"different"};
    await expect(importPackageBalances(db,{...p,sources:changed,apply:true})).rejects.toThrow();
    await expect(db.update(s.legacyPackageBalances).set({remainingSessions:-1})).rejects.toThrow();
    for(const rows of [await db.select().from(s.commands),await db.select().from(s.ledgerEntries),await db.select().from(s.commandPayments),await db.select().from(s.receivables),await db.select().from(s.commissionEntries),await db.select().from(s.stockMovements),await db.select().from(s.fiscalDocuments)]) expect(rows).toHaveLength(0);
    await expect(rollbackPackageBalances(db,{org:"outro-salao",location,batchId,reason:"Ensaio"})).rejects.toThrow();
    expect(await rollbackPackageBalances(db,{org,location,batchId,reason:"Ensaio"})).toMatchObject({status:"rolled_back",catalog:12,balances:11});
    expect(await listCustomerPackageBalances(params)).toHaveLength(0);
    const [restored]=await db.select().from(s.legacyEntityMappings).where(and(eq(s.legacyEntityMappings.organizationId,base.organizationId),eq(s.legacyEntityMappings.id,staged!.id)));
    expect(restored).toEqual(staged);
    expect(await rollbackPackageBalances(db,{org,location,batchId,reason:"Ensaio"})).toMatchObject({status:"already_rolled_back"});
    expect((await importPackageBalances(db,{...p,apply:true})).status).toBe("applied");
  },30000);
  it("consulta pacotes vendidos e prévia na agenda, sem vincular, consumir ou vazar saldo de outro contexto",async()=>{
    const db=getDb();
    const orgSlug="pacotes-consulta-ensaio",otherSlug="pacotes-externo-ensaio";
    const base=await seedSynthetic05ABaseFor05C({db,orgSlug,locationSlug:location});
    const other=await seedSynthetic05ABaseFor05C({db,orgSlug:otherSlug,locationSlug:location});
    const actor=await actorFor(base.organizationId,base.locationId);
    const otherActor=await actorFor(other.organizationId,other.locationId);
    const [filial]=await db.insert(s.locations).values({organizationId:base.organizationId,slug:"filial",name:"Filial fictícia",timezone:"America/Cuiaba"}).returning();
    const filialActor=await actorFor(base.organizationId,filial!.id);
    const ownActor=await actorFor(base.organizationId,base.locationId,"profissional");
    const sources=parsePackageSources(
      {records:[{legacyPackageId:"100",description:"Pacote fictício",salePriceRaw:"100.00",totalPriceRaw:"100.00",registeredAt:"01/01/2026"}]},
      {records:[]},
      {records:[["901","7001",2,"31/12/2030"],["902","7001",1,"01/01/2025"],["903","7001",0,"31/12/2030"],["904","7002",2,"19/10/2163"]].map(([sale,client,remaining,expiry])=>({
        legacySaleId:String(sale),legacyClientId:String(client),legacyPackageId:"100",packageDescription:"Pacote fictício",
        totalSessions:3,usedSessions:3-Number(remaining),remainingSessions:Number(remaining),creditRaw:"0.0",saleValueRaw:"100.00",expiryRaw:String(expiry),
        soldAt:"01/12/2026 12:00",clientFound:true,catalogFound:true,
      }))});
    expect((await importPackageBalances(db,{org:orgSlug,location,sources,apply:true})).status).toBe("applied");
    const p={actor,organizationSlug:orgSlug,locationSlug:location};
    const sold=await listUnitCustomerPackageBalances(p);
    expect(sold.total).toBe(3);
    const daily=await listUnitCustomerPackageBalances({...p,activeOnly:true});
    expect(daily.total).toBe(2);
    expect(daily.rows.every(r=>r.compositionConfirmed===false&&r.lines?.length===0)).toBe(true);
    await expect(getDailyPackageDetail({...p,actor:ownActor,balanceId:daily.rows[0]!.id})).rejects.toMatchObject({code:"FORBIDDEN"});
    await expect(getDailyPackageDetail({...p,actor:otherActor,balanceId:daily.rows[0]!.id})).rejects.toMatchObject({code:"FORBIDDEN"});

    expect(sold.rows.map(r=>r.balanceStatus).sort()).toEqual(["balance_recorded","expired","expiry_unconfirmed"]);
    const all=await listUnitCustomerPackageBalances({...p,remainingOnly:false});
    expect(all.total).toBe(4);
    expect(all.rows.some(r=>r.balanceStatus==="exhausted")).toBe(true);
    expect((await listUnitCustomerPackageBalances({...p,search:"fictício"})).total).toBe(3);
    expect((await listUnitCustomerPackageBalances({...p,search:"%"})).total).toBe(0);
    expect((await listUnitCustomerPackageBalances({...p,search:all.rows[0]!.customerName})).total).toBeGreaterThan(0);
    await expect(listUnitCustomerPackageBalances({...p,actor:otherActor})).rejects.toMatchObject({code:"FORBIDDEN"});
    expect((await listUnitCustomerPackageBalances({actor:otherActor,organizationSlug:otherSlug,locationSlug:location})).total).toBe(0);
    expect((await listUnitCustomerPackageBalances({actor:filialActor,organizationSlug:orgSlug,locationSlug:"filial"})).total).toBe(0);
    await expect(listUnitCustomerPackageBalances({...p,actor:ownActor})).rejects.toMatchObject({code:"FORBIDDEN"});
    const date=getTodayIsoInTimeZone("America/Cuiaba");
    const prof=base.professionalIdByLegacyId.get("9001")!,svc=base.serviceIdByLegacyId.get("8001")!,cust=base.customerIdByLegacyId.get("7001")!;
    const ids=await db.insert(s.appointments).values([
      {organizationId:base.organizationId,locationId:base.locationId,customerProfileId:cust,professionalProfileId:prof,serviceId:svc,
        startsAt:zonedDateMinuteToUtc(date,480,"America/Cuiaba"),endsAt:zonedDateMinuteToUtc(date,510,"America/Cuiaba"),timezone:"America/Cuiaba",
        serviceNameSnapshot:"Serviço fictício",durationMinutesSnapshot:30,priceCentsSnapshot:3000,isLegacyImport:true,legacyAppointmentId:"ref-901",legacyPackageRef:"pacote_legado"},
      {organizationId:base.organizationId,locationId:base.locationId,customerProfileId:cust,professionalProfileId:prof,serviceId:svc,
        startsAt:zonedDateMinuteToUtc(date,520,"America/Cuiaba"),endsAt:zonedDateMinuteToUtc(date,550,"America/Cuiaba"),timezone:"America/Cuiaba",
        serviceNameSnapshot:"Outro serviço fictício",durationMinutesSnapshot:30,priceCentsSnapshot:3000},
      {organizationId:base.organizationId,locationId:base.locationId,customerProfileId:base.customerIdByLegacyId.get("7003")!,professionalProfileId:prof,serviceId:svc,
        startsAt:zonedDateMinuteToUtc(date,560,"America/Cuiaba"),endsAt:zonedDateMinuteToUtc(date,590,"America/Cuiaba"),timezone:"America/Cuiaba",
        serviceNameSnapshot:"Sem pacote",durationMinutesSnapshot:30,priceCentsSnapshot:3000},
    ]).returning({id:s.appointments.id});
    const password="SyntheticTest#123";
    await db.insert(s.account).values({id:crypto.randomUUID(),accountId:actor.userId,providerId:"credential",userId:actor.userId,password:await hashPassword(password)});
    const signed=await signInWithEmailPassword({email:actor.email,password},new Headers({"x-forwarded-for":"127.0.0.1"}));
    const cookie=extractCookieHeaderFromSetCookie(signed.responseHeaders);
    const scope={organizationSlug:orgSlug,locationSlug:location};
    const board=await agendaRoute(new Request(`http://localhost:3000/api/organizations/${orgSlug}/locations/${location}/appointments?date=${date}`,{headers:{cookie}}),{params:Promise.resolve(scope)});
    expect(board.status).toBe(200);
    const agenda=await board.json();
    expect(agenda.canConsultPackages).toBe(true);
    expect(agenda.appointments.find((a:{id:string})=>a.id===ids[0]!.id)).toMatchObject({legacyPackageRef:"pacote_legado",hasConsultivePackageBalance:true});
    expect(agenda.appointments.find((a:{id:string})=>a.id===ids[1]!.id)).toMatchObject({legacyPackageRef:null,hasConsultivePackageBalance:true});
    expect(agenda.appointments.find((a:{id:string})=>a.id===ids[2]!.id)).toMatchObject({legacyPackageRef:null,hasConsultivePackageBalance:false});
    const before=await db.select().from(s.legacyPackageBalances).where(eq(s.legacyPackageBalances.organizationId,base.organizationId)).orderBy(s.legacyPackageBalances.id);
    const response=await previewRoute(new Request(`http://localhost:3000/api/organizations/${orgSlug}/locations/${location}/appointments/${ids[0]!.id}/package-preview`,{headers:{cookie}}),{params:Promise.resolve({...scope,appointmentId:ids[0]!.id})});
    expect(response.status).toBe(200);
    const preview=await response.json();
    expect(preview).toMatchObject({status:"consultation_only",hasLegacyReference:true,totalBalances:3});
    expect(preview.balances.map((b:{balanceStatus:string})=>b.balanceStatus).sort()).toEqual(["balance_recorded","exhausted","expired"]);
    expect(JSON.stringify(preview)).not.toMatch(/sourcePayload|creditCents|legacySaleId|customerProfileId/);
    const possible=await getAppointmentPackagePreview({...p,appointmentId:ids[1]!.id});
    expect(possible.hasLegacyReference).toBe(false);
    expect(possible.balances).toHaveLength(3);
    expect((await getAppointmentPackagePreview({...p,appointmentId:ids[2]!.id})).balances).toHaveLength(0);
    await expect(getAppointmentPackagePreview({...p,actor:otherActor,appointmentId:ids[0]!.id})).rejects.toMatchObject({code:"FORBIDDEN"});
    await expect(getAppointmentPackagePreview({actor:otherActor,organizationSlug:otherSlug,locationSlug:location,appointmentId:ids[0]!.id})).rejects.toMatchObject({code:"NOT_FOUND"});
    await expect(getAppointmentPackagePreview({actor:filialActor,organizationSlug:orgSlug,locationSlug:"filial",appointmentId:ids[0]!.id})).rejects.toMatchObject({code:"NOT_FOUND"});
    await expect(getAppointmentPackagePreview({...p,actor:ownActor,appointmentId:ids[0]!.id})).rejects.toMatchObject({code:"FORBIDDEN"});
    expect(await db.select().from(s.legacyPackageBalances).where(eq(s.legacyPackageBalances.organizationId,base.organizationId)).orderBy(s.legacyPackageBalances.id)).toEqual(before);
    for(const rows of [await db.select().from(s.commands),await db.select().from(s.ledgerEntries),await db.select().from(s.commandPayments),await db.select().from(s.receivables),await db.select().from(s.commissionEntries),await db.select().from(s.stockMovements),await db.select().from(s.fiscalDocuments)]) expect(rows).toHaveLength(0);
  },30000);

});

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
import { listCustomerPackageBalances,listLegacyPackageCatalog } from "./service";

const enabled=!!process.env.TEST_DATABASE_URL;
const org="pacotes-ensaio", location="matriz";
async function actorFor(organizationId:string,locationId:string):Promise<AuthenticatedActor>{
  const db=getDb(),userId=crypto.randomUUID(),email=`${userId}@example.invalid`;
  await db.insert(s.user).values({id:userId,email,name:"Gestor fictício",emailVerified:true,accountStatus:"active"});
  const [m]=await db.insert(s.memberships).values({userId,organizationId,locationId,scopeType:"location",status:"active"}).returning();
  await db.insert(s.roleAssignments).values({organizationId,locationId,membershipId:m!.id,roleCode:"proprietario",status:"active"});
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
});

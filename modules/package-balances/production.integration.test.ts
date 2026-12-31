import { createHash } from "node:crypto";
import { readFile,writeFile,mkdtemp,rm,chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { eq,sql } from "drizzle-orm";
import { afterAll,beforeAll,describe,expect,it } from "vitest";
import * as s from "@/db/schema";
import { closeDb } from "@/db";
import { resetAndMigrateTestDatabase, TEST_DATABASE_URL } from "@/tests/helpers/test-db";
import { seedSynthetic05ABaseFor05C } from "@/modules/migration-05c/synthetic-fixtures";
import { parsePackageSources } from "./parser";
import { applyProductionPackages,prepareProductionPackages,type ApplyConfirmation, type ProductionApproval } from "./production";
import { verifyPackageBackup } from "./backup";

const enabled=!!process.env.TEST_DATABASE_URL;
const org="pacote-prod-ensaio",location="matriz";
const sources=parsePackageSources({records:[{legacyPackageId:"101",description:"Pacote ficticio",salePriceRaw:"900"}]},{records:[{legacyComboId:"201",description:"Combo ficticio",priceRaw:"100",durationRaw:"45 Minutos"}]},{records:[{legacySaleId:"301",legacyClientId:"7001",legacyPackageId:"101",packageDescription:"Pacote ficticio",totalSessions:10,usedSessions:8,remainingSessions:2,creditRaw:"125.00",saleValueRaw:"900.00",expiryRaw:"19/10/2163"}]});
function confirmation(a:ProductionApproval):ApplyConfirmation{
  return {approval:a,targetFingerprint:a.targetFingerprint,manifestChecksum:a.manifestChecksum,previewChecksum:a.previewChecksum,backup:{ref:"backup-ensaio-sintetico",sha256:"a".repeat(64),verifiedAt:new Date().toISOString(),targetFingerprint:a.targetFingerprint},confirmWrite:true};
}
describe.skipIf(!enabled)("executor de produção em banco local descartável (gates de alvo sintéticos)",()=>{
  beforeAll(async()=>resetAndMigrateTestDatabase(TEST_DATABASE_URL),30000);
  afterAll(async()=>closeDb());
  it("prévia read-only; rejeita divergência de projeto/tenant/manifesto/backup e deriva; reverte efeitos colaterais e confirma idempotência",async()=>{
    const pool=new Pool({connectionString:TEST_DATABASE_URL,ssl:false,max:2,options:"-c neon.project_id=synthetic-project -c neon.branch_id=synthetic-branch"});
    const db=drizzle(pool,{schema:s});
    try{
      const seeded=await seedSynthetic05ABaseFor05C({db,orgSlug:org,locationSlug:location});
      const expected={org,location,organizationId:seeded.organizationId,locationId:seeded.locationId,host:"127.0.0.1",database:new URL(TEST_DATABASE_URL).pathname.slice(1),projectId:"synthetic-project",migrationHash:createHash("sha256").update(await readFile("drizzle/0020_saldos_pacotes_legado.sql")).digest("hex")};
      await expect(prepareProductionPackages(db,expected,sources)).rejects.toThrow("TLS");
      await expect(prepareProductionPackages(db,{...expected,projectId:"wrong"},sources,true)).rejects.toThrow("projeto");
      await expect(prepareProductionPackages(db,{...expected,locationId:seeded.organizationId},sources,true)).rejects.toThrow("Unidade");
      await expect(prepareProductionPackages(db,{...expected,migrationHash:"a".repeat(64)},sources,true)).rejects.toThrow("Migration");
      const approval=await prepareProductionPackages(db,expected,sources,true);
      expect(approval.status).toBe("previewed");
      expect(await db.select().from(s.legacyPackageBalances)).toHaveLength(0);
      const c=confirmation(approval);
      await expect(applyProductionPackages(db,expected,sources,{...c,confirmWrite:false},true)).rejects.toThrow("Confirmação");
      await expect(applyProductionPackages(db,expected,sources,{...c,manifestChecksum:"b".repeat(64)},true)).rejects.toThrow("Hashes");
      await expect(applyProductionPackages(db,expected,sources,{...c,backup:{...c.backup,verifiedAt:"2000-01-01T00:00:00Z"}},true)).rejects.toThrow("Backup");
      const svc=seeded.serviceIdByLegacyId.get("8001")!;
      await db.update(s.services).set({name:"Alteração concorrente sintética"}).where(eq(s.services.id,svc));
      await expect(applyProductionPackages(db,expected,sources,c,true)).rejects.toThrow("Estado do banco");
      const fresh=await prepareProductionPackages(db,expected,sources,true);
      // Deliberately inject a side effect into the synthetic database. The executor
      // must detect a same-transaction update without a count change and roll back.
      await db.execute(sql`create or replace function test_pkg_side_effect() returns trigger language plpgsql as $$ begin update services set name='Alteração inaceitável' where organization_id=new.organization_id; return new; end; $$`);
      await db.execute(sql`create trigger test_pkg_side_effect after insert on legacy_package_balances for each row execute function test_pkg_side_effect()`);
      await expect(applyProductionPackages(db,expected,sources,confirmation(fresh),true)).rejects.toThrow("Efeito colateral");
      expect(await db.select().from(s.legacyPackageBalances)).toHaveLength(0);
      const afterFail=await prepareProductionPackages(db,expected,sources,true);
      expect(afterFail.previewChecksum).toBe(fresh.previewChecksum);
      await db.execute(sql`drop trigger test_pkg_side_effect on legacy_package_balances`);
      await db.execute(sql`drop function test_pkg_side_effect()`);
      const result=await applyProductionPackages(db,expected,sources,confirmation(fresh),true);
      expect(result).toMatchObject({status:"applied",zeroOperationalChanges:true,totals:{catalog:2,balances:1,remainingSessions:2,creditCents:12500}});
      const retry=await applyProductionPackages(db,expected,sources,confirmation(fresh),true);
      expect(retry).toMatchObject({status:"already_applied",batchId:result.batchId});
      expect(await db.select().from(s.legacyPackageBalances)).toHaveLength(1);
      await db.update(s.legacyPackageBalances).set({creditCents:12000});
      await expect(applyProductionPackages(db,expected,sources,confirmation(fresh),true)).rejects.toThrow("Saldo histórico");
    }finally{await pool.end();}
  },30000);
  it("valida archive pg_dump custom, hash, permissão e data sem extrair dados",async()=>{
    const run=promisify(execFile);
    const dir=await mkdtemp(path.join(tmpdir(),"kibeleza-packages-backup-test-"));
    try{
      const file=path.join(dir,"synthetic.dump");
      await run("pg_dump",["--format=custom","--file",file,TEST_DATABASE_URL],{timeout:60000});
      await chmod(file,0o600);
      const receipt={file,sha256:createHash("sha256").update(await readFile(file)).digest("hex"),ref:"backup-sintetico-01",verifiedAt:new Date().toISOString(),targetFingerprint:"b".repeat(64),database:new URL(TEST_DATABASE_URL).pathname.slice(1)};
      expect(await verifyPackageBackup(receipt)).toMatchObject({sha256:receipt.sha256,targetFingerprint:receipt.targetFingerprint});
      await expect(verifyPackageBackup({...receipt,sha256:"a".repeat(64)})).rejects.toThrow("Hash");
      await chmod(file,0o644);
      await expect(verifyPackageBackup(receipt)).rejects.toThrow("permissões");
      const fake=path.join(dir,"fake.dump");await writeFile(fake,"fake",{mode:0o600});
      await expect(verifyPackageBackup({...receipt,file:fake,sha256:createHash("sha256").update("fake").digest("hex")})).rejects.toBeDefined();
    }finally{await rm(dir,{recursive:true,force:true});}
  },60000);
});

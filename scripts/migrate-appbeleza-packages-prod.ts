import { parseArgs } from "node:util";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { z } from "zod";
import * as schema from "@/db/schema";
import { parsePackageSources } from "@/modules/package-balances/parser";
import { applyProductionPackages, prepareProductionPackages, productionApprovalSchema, safeGateMessage, verifiedNeonPoolConfig, verifiedNeonSocket } from "@/modules/package-balances/production";
import { verifyPackageBackup } from "@/modules/package-balances/backup";

async function main(){
  const {values:v}=parseArgs({options:{
    org:{type:"string"},location:{type:"string"},"expected-org-id":{type:"string"},"expected-location-id":{type:"string"},"expected-db-host":{type:"string"},"expected-db-name":{type:"string"},"expected-neon-project-id":{type:"string"},
    packages:{type:"string"},combos:{type:"string"},sales:{type:"string"},"output-approval":{type:"string"},
    "execute-production-apply":{type:"boolean"},"confirm-production-write":{type:"boolean"},"approval-file":{type:"string"},"expected-target-fingerprint":{type:"string"},"expected-manifest-checksum":{type:"string"},"expected-preview-checksum":{type:"string"},
    "backup-ref":{type:"string"},"backup-verified-at":{type:"string"},"backup-file":{type:"string"},"backup-sha256":{type:"string"},
  }});
  const arg=z.string().trim().min(1);
  const digest=z.string().regex(/^[a-f0-9]{64}$/);
  const expected={org:arg.parse(v.org),location:arg.parse(v.location),organizationId:z.uuid().parse(v["expected-org-id"]),locationId:z.uuid().parse(v["expected-location-id"]),host:arg.parse(v["expected-db-host"]),database:arg.parse(v["expected-db-name"]),projectId:arg.parse(v["expected-neon-project-id"]),migrationHash:createHash("sha256").update(await readFile("drizzle/0020_saldos_pacotes_legado.sql")).digest("hex")};
  const sources=parsePackageSources(...await Promise.all([v.packages,v.combos,v.sales].map(async path=>JSON.parse(await readFile(arg.parse(path),"utf8"))) as [Promise<unknown>,Promise<unknown>,Promise<unknown>]));
  const config=verifiedNeonPoolConfig(process.env.PACKAGE_IMPORT_PRODUCTION_DATABASE_URL??"",expected);
  const applying=v["execute-production-apply"]===true;
  if(!applying&&v["confirm-production-write"])throw new Error("Confirmação de escrita sem modo apply.");
  let confirmation;
  if(applying){
    if(!v["confirm-production-write"])throw new Error("Confirmação explícita obrigatória.");
    const approval=productionApprovalSchema.parse(JSON.parse(await readFile(arg.parse(v["approval-file"]),"utf8")));
    const targetFingerprint=digest.parse(v["expected-target-fingerprint"]),manifestChecksum=digest.parse(v["expected-manifest-checksum"]),previewChecksum=digest.parse(v["expected-preview-checksum"]);
    const backup=await verifyPackageBackup({file:arg.parse(v["backup-file"]),sha256:digest.parse(v["backup-sha256"]),ref:arg.parse(v["backup-ref"]),verifiedAt:z.iso.datetime().parse(v["backup-verified-at"]),targetFingerprint,database:expected.database});
    confirmation={approval,targetFingerprint,manifestChecksum,previewChecksum,backup,confirmWrite:true};
  }
  const pool=new Pool(config);
  const client=await pool.connect();
  try{
    const socket=verifiedNeonSocket(client,expected.host);
    const db=drizzle(client,{schema});
    if(confirmation){
      const result=await applyProductionPackages(db,expected,sources,confirmation,false,socket);
      console.log(JSON.stringify(result,null,2));
    }else{
      const output=arg.parse(v["output-approval"]);
      const approval=await prepareProductionPackages(db,expected,sources,false,socket);
      await writeFile(output,JSON.stringify(approval,null,2)+"\n",{mode:0o600,flag:"wx"});
      console.log(JSON.stringify(approval,null,2));
    }
  }finally{client.release();await pool.end();}
}
main().catch((error:unknown)=>{console.error(safeGateMessage(error));process.exitCode=1;});

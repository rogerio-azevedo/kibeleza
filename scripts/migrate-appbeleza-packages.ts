import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "@/db/schema";
import { assertIsolatedLocalDatabase } from "@/lib/db-url";
import { parsePackageSources } from "@/modules/package-balances/parser";
import { importPackageBalances, rollbackPackageBalances } from "@/modules/package-balances/importer";
import { z } from "zod";

async function main(){
  const {values:v}=parseArgs({options:{
    org:{type:"string"},location:{type:"string"},packages:{type:"string"},combos:{type:"string"},sales:{type:"string"},
    offline:{type:"boolean"},apply:{type:"boolean"},confirm:{type:"string"},rollback:{type:"string"},reason:{type:"string"},
  }});
  const scope=z.object({org:z.string().min(1),location:z.string().min(1)}).parse({org:v.org,location:v.location});
  if(v.rollback && (v.apply||v.offline)) throw new Error("Modos de operação mutuamente exclusivos.");
  if(v.apply && v.offline) throw new Error("Aplicação não pode ser offline.");
  const sources=v.rollback?null:parsePackageSources(...await Promise.all(
    [v.packages,v.combos,v.sales].map(async file=>JSON.parse(await readFile(z.string().min(1).parse(file),"utf8"))) as [Promise<unknown>,Promise<unknown>,Promise<unknown>]
  ));
  if(v.offline){console.log(JSON.stringify({status:"offline",...sources!.summary,manifestChecksum:sources!.manifestChecksum},null,2));return;}
  if(v.apply && v.confirm!==sources!.manifestChecksum) throw new Error("Confirme o checksum exato do preflight antes de aplicar.");
  if(v.rollback && v.confirm!==v.rollback) throw new Error("Confirme o ID exato do lote para rollback.");
  // Deliberately separate from DATABASE_URL to avoid accidental remote writes from project environments.
  const databaseUrl=process.env.PACKAGE_IMPORT_DATABASE_URL??"";
  assertIsolatedLocalDatabase(databaseUrl,"Pacotes legado");
  const pool=new Pool({connectionString:databaseUrl,ssl:false,max:2});
  try{
    const db=drizzle(pool,{schema});
    const result=v.rollback
      ?await rollbackPackageBalances(db,{...scope,batchId:z.uuid().parse(v.rollback),reason:z.string().trim().min(1).max(200).parse(v.reason)})
      :await importPackageBalances(db,{...scope,sources:sources!,apply:v.apply===true});
    console.log(JSON.stringify(result,null,2));
  }finally{await pool.end();}
}
main().catch((error:unknown)=>{
  // Drizzle/PG and Zod errors may embed parameters/original values. Do not print those.
  const safe=error instanceof Error && error.constructor===Error && !error.message.startsWith("Failed query:") && !("code" in error) ?error.message:"Falha de validação ou banco. Confira o contrato e o ambiente isolado.";
  console.error(safe);process.exitCode=1;
});

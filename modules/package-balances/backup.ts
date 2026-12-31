import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { BackupReceipt } from "./production";

const run=promisify(execFile);
export async function verifyPackageBackup(params:{file:string;sha256:string;ref:string;verifiedAt:string;targetFingerprint:string;database:string}):Promise<BackupReceipt>{
  const age=Date.now()-Date.parse(params.verifiedAt);
  if(!Number.isFinite(age)||age< -300000||age>86400000||params.ref.trim().length<8||!(/^[a-f0-9]{64}$/).test(params.sha256))throw new Error("Backup verificado nas últimas 24h obrigatório.");
  const st=await lstat(params.file);
  if(!st.isFile()||st.size===0||(st.mode&0o077)!==0||Date.now()-st.mtimeMs>86400000||st.mtimeMs-Date.now()>300000)throw new Error("Backup inválido, antigo ou com permissões públicas.");
  const sha=createHash("sha256");
  for await(const chunk of createReadStream(params.file))sha.update(chunk);
  if(sha.digest("hex")!==params.sha256)throw new Error("Hash do arquivo de backup não confere.");
  // Verify a readable archive and database name, never log its contents.
  const {stdout}=await run("pg_restore",["--list","--",params.file],{timeout:60000,maxBuffer:8*1024*1024});
  const dbname=/^;\s*dbname:\s*(.+)$/im.exec(stdout)?.[1]?.trim();
  if(dbname!==params.database||!stdout.includes("TABLE DATA public legacy_package_catalog")||!stdout.includes("TABLE DATA public legacy_package_balances")||!stdout.includes("TABLE DATA public customer_profiles")||!stdout.includes("TABLE DATA public legacy_entity_mappings"))throw new Error("Arquivo não comprova backup do schema de pacotes e cadastro do banco aprovado.");
  return {ref:params.ref,sha256:params.sha256,verifiedAt:new Date(params.verifiedAt).toISOString(),targetFingerprint:params.targetFingerprint};
}

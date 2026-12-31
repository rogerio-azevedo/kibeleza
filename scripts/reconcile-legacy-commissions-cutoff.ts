import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { parseArgs } from "node:util";
import { Client } from "pg";
import { z } from "zod";
import { applyLegacyCutoff, previewLegacyCutoff } from "../modules/commissions/legacy-cutoff";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const fields = z.object({
  mode:z.enum(["preview","apply"]),
  "organization-id":z.uuid(),"location-id":z.uuid(),
  "db-host":z.string().regex(/^[a-z0-9.-]+\.neon\.tech$/),
  "db-name":z.string().min(1),
  digest:hash.optional(),
  "declaration-ref":z.string().min(5).max(300).optional(),
  confirmation:z.literal("CLASSIFICAR_COMISSOES_LEGADAS").optional(),
  "backup-file":z.string().min(1).optional(),
  "backup-sha256":hash.optional(),
  "backup-ref":z.string().min(8).max(300).optional(),
  "backup-verified-at":z.iso.datetime().optional(),
}).strict();
const keys=["mode","organization-id","location-id","db-host","db-name","digest","declaration-ref","confirmation","backup-file","backup-sha256","backup-ref","backup-verified-at"] as const;
async function main(){
  const parsed=parseArgs({options:Object.fromEntries(keys.map(k=>[k,{type:"string" as const}])),strict:true});
  const arg=fields.parse(parsed.values);
  const url=new URL(process.env.DATABASE_URL??"");
  const canonical=url.hostname.replace("-pooler.",".");
  if(canonical!==arg["db-host"]||decodeURIComponent(url.pathname.slice(1))!==arg["db-name"]||url.protocol!=="postgresql:")
    throw Error("Destino Neon direto divergente.");
  url.hostname=canonical;url.searchParams.set("sslmode","verify-full");
  const target={organizationId:arg["organization-id"],locationId:arg["location-id"],organizationSlug:"salao-escovato",locationSlug:"matriz",dueFrom:"2026-12-16",dueThrough:"2026-12-31",
    targetFingerprint:createHash("sha256").update(JSON.stringify({host:canonical,db:arg["db-name"],organizationId:arg["organization-id"],locationId:arg["location-id"]})).digest("hex")};
  let approval:Parameters<typeof applyLegacyCutoff>[2]|undefined;
  if(arg.mode==="apply"){
    if(!arg.digest||!arg["declaration-ref"]||!arg.confirmation||!arg["backup-file"]||!arg["backup-sha256"]||!arg["backup-ref"]||!arg["backup-verified-at"])
      throw Error("Apply exige digest, declaração, confirmação exata e backup verificável.");
    const age=Date.now()-Date.parse(arg["backup-verified-at"]);
    if(age< -300000||age>86400000)throw Error("Backup fora da janela de 24h.");
    const file=await stat(arg["backup-file"]);if(!file.isFile()||file.size===0)throw Error("Backup inexistente/vazio.");
    const sha=createHash("sha256");for await(const chunk of createReadStream(arg["backup-file"]))sha.update(chunk);
    if(sha.digest("hex")!==arg["backup-sha256"])throw Error("Checksum do backup divergente.");
    approval={digest:arg.digest,declarationRef:arg["declaration-ref"],confirmation:arg.confirmation,backupRef:arg["backup-ref"],backupSha256:arg["backup-sha256"],backupVerifiedAt:arg["backup-verified-at"]};
  }
  const client=new Client({connectionString:url.toString(),ssl:{rejectUnauthorized:true},connectionTimeoutMillis:10000});
  try{
    await client.connect();
    await client.query("SET statement_timeout='60s'");
    const result=approval?await applyLegacyCutoff(client,target,approval):await previewLegacyCutoff(client,target);
    console.log(JSON.stringify({mode:arg.mode,targetFingerprint:target.targetFingerprint,result},null,2));
  }finally{await client.end();}
}
void main().catch(error=>{console.error("Classificação não concluída:",error instanceof z.ZodError?"argumentos inválidos":error instanceof Error && !("code" in error)?error.message:"falha de banco/arquivo");process.exitCode=1;});

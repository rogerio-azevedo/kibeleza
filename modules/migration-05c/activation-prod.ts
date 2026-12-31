import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { isValidIsoDateString } from "@/lib/time-slots";
import { buildCatalog, normalizeSelection, planActivation } from "./activation-local";
import { resolveTenantScopeFor05C, type Migration05CDb } from "./engine-db";
import { verify05CProdUrl } from "./prod-runner";

const VERSION = "05c-activation-prod-v1";
const DAY = 24 * 60 * 60 * 1000;
const fail = (msg: string): never => { throw new DomainError("CONFLICT", msg); };
const digest = (data: unknown) => crypto.createHash("sha256").update(JSON.stringify(data)).digest("hex");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hex = /^[0-9a-f]{64}$/i;
const string = {type:"string" as const};
const boolean = {type:"boolean" as const};

export function parseActivationProdArgs(argv: readonly string[]) {
  const {values:v} = parseArgs({args:[...argv],strict:true,allowPositionals:false,options:{
    mode:string,org:string,location:string,"org-id":string,"location-id":string,
    "activation-date":string,"expected-db-host":string,"expected-db-name":string,"neon-project-id":string,
    "output-file":string,selection:string,"approval-file":string,"approve-checksum":string,
    "backup-file":string,"backup-sha256":string,"backup-ref":string,"backup-verified-at":string,
    "confirm-prod-write":boolean,help:boolean,
  }});
  if(v.help)return null;
  const required=(key:keyof typeof v):string=>{
    const val=v[key];
    if(typeof val!=="string"||!val.trim())return fail(`Informe --${key}.`);
    return val;
  };
  const mode=required("mode");
  if(mode!=="catalog"&&mode!=="preflight"&&mode!=="apply")return fail("Modo inválido.");
  const organizationId=required("org-id").toLowerCase(),locationId=required("location-id").toLowerCase();
  const date=required("activation-date");
  if(!uuid.test(organizationId)||!uuid.test(locationId)||!isValidIsoDateString(date))return fail("UUIDs ou data inválidos.");
  if(mode==="apply"&&(!v["confirm-prod-write"]||!hex.test(required("approve-checksum"))))return fail("Apply exige aprovação explícita de produção e checksum.");
  if(mode!=="apply"&&(v["confirm-prod-write"]||v["approve-checksum"]))return fail("Modo somente leitura não aceita confirmação de escrita.");
  if(mode==="catalog"&&(v.selection||v["approval-file"]||v["backup-file"]||v["backup-sha256"]||v["backup-ref"]||v["backup-verified-at"]))return fail("Catálogo somente leitura não usa seleção, aprovação ou backup.");
  if(mode!=="catalog"&&v["output-file"])return fail("Use --approval-file para preflight/apply.");
  const backup=mode==="catalog"?null:{
    path:required("backup-file"),sha256:required("backup-sha256").toLowerCase(),ref:required("backup-ref"),verifiedAt:required("backup-verified-at"),
  };
  if(backup&&!hex.test(backup.sha256))return fail("SHA-256 de backup inválido.");
  return {
    mode,date,org:required("org"),location:required("location"),organizationId,locationId,
    host:required("expected-db-host").toLowerCase(),database:required("expected-db-name"),project:required("neon-project-id"),
    selectionPath:mode==="catalog"?null:required("selection"),approvalPath:mode==="catalog"?null:required("approval-file"),
    outputFile:mode==="catalog"?required("output-file"):null,approveChecksum:v["approve-checksum"]?.toLowerCase(),backup,
  };
}
type Args=NonNullable<ReturnType<typeof parseActivationProdArgs>>;

async function hashFile(path:string) {
  const info=await stat(path);
  if(!info.isFile()||!info.size)return fail("Arquivo obrigatório ausente/vazio.");
  const hash=crypto.createHash("sha256");
  for await(const chunk of createReadStream(path))hash.update(chunk);
  return hash.digest("hex");
}

async function verifyBackup(args:Args,now:Date) {
  if(!args.backup)return fail("Backup verificado obrigatório.");
  const age=now.getTime()-new Date(args.backup.verifiedAt).getTime();
  if(!Number.isFinite(age)||age>DAY||age< -300000)return fail("Backup precisa ter verificação recente (24h).");
  if(await hashFile(args.backup.path)!==args.backup.sha256)return fail("Checksum do backup diverge.");
  return {sha256:args.backup.sha256,ref:args.backup.ref,verifiedAt:new Date(args.backup.verifiedAt).toISOString()};
}

async function assertIdentity(db:Migration05CDb,args:Args) {
  const scope=await resolveTenantScopeFor05C({db,orgSlug:args.org,locationSlug:args.location});
  if(scope.organizationId!==args.organizationId||scope.locationId!==args.locationId)return fail("UUID de organização/unidade diverge.");
  const conn=(await db.execute<{name:string;project:string|null}>(sql`SELECT current_database() AS name, nullif(current_setting('neon.project_id',true),'') AS project`)).rows[0]!;
  if(conn.name!==args.database||(conn.project&&conn.project!==args.project))return fail("Identidade do banco/projeto diverge.");
  const migrationHash=await hashFile("drizzle/0019_virada_operacional_05c.sql");
  const migrations=await db.execute<{hash:string}>(sql`SELECT hash FROM drizzle.__drizzle_migrations`);
  if(!migrations.rows.some(row=>row.hash===migrationHash))return fail("Migração 0019 exata não aplicada.");
  const units=await db.select({id:schema.locations.id,status:schema.locations.status}).from(schema.locations).where(eq(schema.locations.organizationId,args.organizationId));
  // As flags hoje são de organização, não de unidade. Nem unidade inativa pode
  // ser afetada silenciosamente numa futura reativação.
  if(units.length!==1||units[0]?.id!==args.locationId||units[0]?.status!=="active")return fail("Ativação exige organização com uma única unidade ativa e nenhuma outra unidade cadastrada.");
  const batches=await db.execute<{kind:string;count:number}>(sql`
    SELECT batch_kind AS kind,count(*)::int AS count FROM legacy_migration_batches
    WHERE organization_id=${args.organizationId}::uuid AND location_id=${args.locationId}::uuid
      AND batch_kind IN ('history_05b','operational_05c') AND status='applied' GROUP BY batch_kind
  `);
  if(!["history_05b","operational_05c"].every(kind=>batches.rows.some(row=>row.kind===kind&&row.count>0)))return fail("Histórico 05B e lote operacional 05C aplicados precisam estar comprovados.");
  return {...scope,host:args.host,database:args.database,project:args.project,projectVerifiedByServer:Boolean(conn.project),migration0019Sha256:migrationHash};
}

// Só contagens/hash calculados no PostgreSQL: não retornamos conteúdo comercial.
const protectedTables=["appointments","command_items","commands","command_payments","command_payment_installments","ledger_entries","financial_settlements","receivables","payables","cash_sessions","commission_entries","commission_rules","commission_payouts","tip_payout_entries","stock_movements","product_location_stocks","fiscal_documents","fiscal_jobs","legacy_migration_batches","legacy_entity_mappings","professional_services","professional_weekly_schedules","location_operating_hours","professional_schedule_exceptions","customer_profiles","persons"] as const;
const lockTables=["organizations","locations","professional_profiles","services","service_categories","staff_members","staff_location_links","professional_services","professional_weekly_schedules","location_operating_hours","professional_schedule_exceptions"].sort();

async function protectedSnapshot(db:Migration05CDb,organizationId:string) {
  const state:Record<string,{count:number;hash:string}>={};
  for(const table of protectedTables){
    const rows=await db.execute<{count:number;hash:string}>(sql`
      SELECT count(*)::int AS count,encode(sha256(convert_to(coalesce(string_agg(h,'' ORDER BY h),''),'UTF8')),'hex') AS hash
      FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS h
        FROM ${sql.identifier(table)} t WHERE organization_id=${organizationId}::uuid) s
    `);
    state[table]=rows.rows[0]!;
  }
  for(const [table,flag] of [["professional_profiles","accepts_bookings"],["services","bookable"]] as const) {
    // Nenhuma coluna além da flag, versão e updated_at pode mudar.
    const rows=await db.execute<{count:number;hash:string}>(sql`
      SELECT count(*)::int AS count,encode(sha256(convert_to(coalesce(string_agg(h,'' ORDER BY h),''),'UTF8')),'hex') AS hash
      FROM (SELECT encode(sha256(convert_to((to_jsonb(t)-${flag}::text-'version'::text-'updated_at'::text)::text,'UTF8')),'hex') AS h
        FROM ${sql.identifier(table)} t WHERE organization_id=${organizationId}::uuid) s
    `);
    state[table]=rows.rows[0]!;
  }
  return state;
}

export async function runActivationProdCli(argv:readonly string[],env:Record<string,string|undefined>=process.env, test?:{local:true;now:Date}) {
  const args=parseActivationProdArgs(argv);
  if(!args)return {exitCode:0,output:{help:"Consulte docs/habilitacao-operacional-05c-prod.md."}};
  const conn=verify05CProdUrl(env.DATABASE_URL??"",args.host,args.database,test?.local===true);
  if(test&&(!/(?:test|ensaio|disposable)/i.test(args.database)||args.host!=="127.0.0.1"))return fail("Teste local exige banco descartável em 127.0.0.1.");
  const now=test?.now??new Date();
  const backup=args.mode==="catalog"?null:await verifyBackup(args,now);
  const selection=args.selectionPath?normalizeSelection(JSON.parse(await readFile(args.selectionPath,"utf8"))):null;
  const pool=new Pool({...conn,max:1,connectionTimeoutMillis:5000});
  const db=drizzle(pool,{schema});
  try{
    if(args.mode==="catalog"){
      const result=await db.transaction(async tx=>{
        const db=tx as unknown as Migration05CDb;
        const target=await assertIdentity(db,args);
        const c=await buildCatalog(db,args);
        const report={
          version:VERSION,target,activationDate:args.date,stateHash:c.stateHash,
          professionals:c.profs.map(p=>({...p,eligible:c.profEligible(p),eligibleServiceIds:c.feasiblePairs.filter(l=>l.professionalId===p.id).map(l=>l.serviceId),selected:false})),
          services:c.services.map(s=>({...s,eligiblePendingHumanClassification:c.serviceEligible(s),explicitlyInternal:c.explicitlyInternal(s),eligibleProfessionalIds:c.feasiblePairs.filter(l=>l.serviceId===s.id).map(l=>l.professionalId),classification:"hold"})),
        };
        const counts={wroteToDatabase:false,professionals:c.profs.length,activeProfessionals:c.profs.filter(p=>p.status==="active").length,eligibleProfessionals:c.profs.filter(c.profEligible).length,professionalsAlreadyOn:c.profs.filter(p=>p.acceptsBookings).length,
          services:c.services.length,activeServices:c.services.filter(s=>s.status==="active").length,eligiblePendingClassification:c.services.filter(c.serviceEligible).length,explicitlyInternal:c.services.filter(c.explicitlyInternal).length,servicesAlreadyOn:c.services.filter(s=>s.bookable).length,feasiblePairs:c.feasiblePairs.length};
        return {report,counts};
      },{isolationLevel:"repeatable read",accessMode:"read only"});
      await writeFile(args.outputFile!,JSON.stringify(result.report,null,2),{mode:0o600,flag:"wx"});
      return {exitCode:0,output:result.counts};
    }
    if(args.mode==="preflight"){
      const result=await db.transaction(async tx=>{
        const db=tx as unknown as Migration05CDb;
        const target=await assertIdentity(db,args);
        const c=await buildCatalog(db,args);
        const plan=planActivation(c,selection!);
        const binding={version:VERSION,target,backup,activationDate:args.date,stateHash:c.stateHash,selection,planChecksum:plan.checksum,summary:plan.summary,generatedAt:now.toISOString()};
        const approvalChecksum=digest(binding);
        return {binding,approvalChecksum,blocked:plan.blockers.length>0};
      },{isolationLevel:"repeatable read",accessMode:"read only"});
      await writeFile(args.approvalPath!,JSON.stringify({...result.binding,approvalChecksum:result.approvalChecksum},null,2),{mode:0o600,flag:"wx"});
      return {exitCode:result.blocked?2:0,output:{wroteToDatabase:false,approvalChecksum:result.approvalChecksum,...result.binding.summary}};
    }

    const {approvalChecksum,...approval}=JSON.parse(await readFile(args.approvalPath!,"utf8")) as Record<string,unknown>;
    const age=now.getTime()-new Date(String(approval.generatedAt)).getTime();
    if(approval.version!==VERSION||approvalChecksum!==args.approveChecksum||digest(approval)!==args.approveChecksum||
      !Number.isFinite(age)||age>DAY||age< -300000)return fail("Artefato/checksum de aprovação inválido ou expirado.");
    return await db.transaction(async tx=>{
      await tx.execute(sql`SET LOCAL lock_timeout='5s'`);
      await tx.execute(sql`SET LOCAL statement_timeout='120s'`);
      await tx.execute(sql`LOCK TABLE ${sql.join(lockTables.map(t=>sql.identifier(t)),sql`, `)} IN SHARE ROW EXCLUSIVE MODE`);
      const db=tx as unknown as Migration05CDb;
      const target=await assertIdentity(db,args);
      const c=await buildCatalog(db,args);
      const plan=planActivation(c,selection!);
      const binding={version:VERSION,target,backup,activationDate:args.date,stateHash:c.stateHash,selection,planChecksum:plan.checksum,summary:plan.summary,generatedAt:approval.generatedAt};
      if(plan.blockers.length||digest(binding)!==args.approveChecksum)return fail("Drift ou bloqueios; refaça preflight e obtenha nova aprovação.");
      const before=await protectedSnapshot(db,args.organizationId);
      for(const p of plan.professionalUpdates){
        const rows=await tx.update(schema.professionalProfiles).set({acceptsBookings:true,version:sql`${schema.professionalProfiles.version}+1`,updatedAt:now})
          .where(and(eq(schema.professionalProfiles.organizationId,args.organizationId),eq(schema.professionalProfiles.id,p.id),eq(schema.professionalProfiles.version,p.version),eq(schema.professionalProfiles.status,"active"),eq(schema.professionalProfiles.acceptsBookings,false))).returning({id:schema.professionalProfiles.id});
        if(rows.length!==1)return fail("Profissional mudou durante execução.");
        await tx.insert(schema.auditEvents).values({organizationId:args.organizationId,locationId:args.locationId,action:"professional.updated",targetType:"professional_profile",targetId:p.id,outcome:"succeeded",metadata:{acceptsBookings:true,source:VERSION,approvalChecksum:args.approveChecksum}});
      }
      for(const s of plan.serviceUpdates){
        const rows=await tx.update(schema.services).set({bookable:true,version:sql`${schema.services.version}+1`,updatedAt:now})
          .where(and(eq(schema.services.organizationId,args.organizationId),eq(schema.services.id,s.id),eq(schema.services.version,s.version),eq(schema.services.status,"active"),eq(schema.services.bookable,false))).returning({id:schema.services.id});
        if(rows.length!==1)return fail("Serviço mudou durante execução.");
        await tx.insert(schema.auditEvents).values({organizationId:args.organizationId,locationId:args.locationId,action:"service.updated",targetType:"service",targetId:s.id,outcome:"succeeded",metadata:{bookable:true,source:VERSION,approvalChecksum:args.approveChecksum}});
      }
      const after=await protectedSnapshot(db,args.organizationId);
      if(digest(before)!==digest(after))return fail("Alteração de dados protegidos detectada; transação revertida.");
      const profFlags=await tx.select({id:schema.professionalProfiles.id,flag:schema.professionalProfiles.acceptsBookings,version:schema.professionalProfiles.version}).from(schema.professionalProfiles).where(eq(schema.professionalProfiles.organizationId,args.organizationId));
      const svcFlags=await tx.select({id:schema.services.id,flag:schema.services.bookable,version:schema.services.version}).from(schema.services).where(eq(schema.services.organizationId,args.organizationId));
      const profIds=new Set(plan.professionalUpdates.map(p=>p.id)),svcIds=new Set(plan.serviceUpdates.map(s=>s.id));
      if(c.profs.some(p=>!profFlags.some(row=>row.id===p.id&&row.flag===(p.acceptsBookings||profIds.has(p.id))&&row.version===p.version+(profIds.has(p.id)?1:0)))||
        c.services.some(s=>!svcFlags.some(row=>row.id===s.id&&row.flag===(s.bookable||svcIds.has(s.id))&&row.version===s.version+(svcIds.has(s.id)?1:0))))return fail("Reconciliação de flags divergente; transação revertida.");
      return {exitCode:0,output:{wroteToDatabase:!!(profIds.size||svcIds.size),approvalChecksum:args.approveChecksum,zeroProtectedSideEffects:true,...plan.summary}};
    },{isolationLevel:"serializable",accessMode:"read write"});
  }finally{await pool.end();}
}

import { createHash } from "node:crypto";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { PoolClient, PoolConfig } from "pg";
import { checkServerIdentity, TLSSocket } from "node:tls";
import * as s from "@/db/schema";
import { importPackageBalancesTx, type PackageDb, type PackageTx } from "./importer";
import type { PackageSources } from "./parser";

const digest=z.string().regex(/^[a-f0-9]{64}$/);
const targetSchema=z.object({host:z.string(),database:z.string(),projectId:z.string(),branchId:z.string().nullable(),org:z.string(),location:z.string(),organizationId:z.uuid(),locationId:z.uuid(),migrationHash:digest});
type Target=z.infer<typeof targetSchema>;
export type ExpectedTarget=Omit<Target,"branchId">;
const summarySchema=z.object({packages:z.number().int().nonnegative(),combos:z.number().int().nonnegative(),sales:z.number().int().nonnegative(),totalSessions:z.number().int().nonnegative(),usedSessions:z.number().int().nonnegative(),remainingSessions:z.number().int().nonnegative(),creditCents:z.number().int().nonnegative(),creditMissing:z.number().int().nonnegative(),expiryReview:z.number().int().nonnegative()});
const stateSchema=z.record(z.string(),z.object({count:z.number().int().nonnegative(),fingerprint:digest}));
export const productionApprovalSchema=z.object({version:z.literal("packages-prod-v1"),generatedAt:z.iso.datetime(),target:targetSchema,targetFingerprint:digest,manifestChecksum:digest,summary:summarySchema,protectedState:stateSchema,mappingFingerprint:digest,status:z.enum(["previewed","already_applied"]),batchId:z.uuid().nullable(),previewChecksum:digest});
export type ProductionApproval=z.infer<typeof productionApprovalSchema>;

class GateError extends Error {}
function gate(condition:unknown,message:string):asserts condition{if(!condition)throw new GateError(message);}
export function safeGateMessage(error:unknown){return error instanceof GateError?error.message:"Falha de operação/validação de banco. Nenhum detalhe sensível foi exibido; confira os arquivos e o ambiente.";}
function canonical(value:unknown):unknown{
  if(Array.isArray(value))return value.map(canonical);
  if(value!==null && typeof value==="object")return Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)]));
  return value;
}
function hash(value:unknown){return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");}
function same(a:unknown,b:unknown){return hash(a)===hash(b);}

/** Explicit Pool fields, not a potentially overriding URL connectionString. */
export function verifiedNeonPoolConfig(raw:string,expected:{host:string;database:string}):PoolConfig{
  let url:URL;
  try{url=new URL(raw);}catch{throw new GateError("Conexão de produção inválida.");}
  gate(url.protocol==="postgresql:"||url.protocol==="postgres:","Protocolo PostgreSQL obrigatório.");
  const host=url.hostname;
  gate(host===expected.host.toLowerCase()&&/^ep-[a-z0-9.-]+\.neon\.tech$/.test(host)&&!host.includes("-pooler"),"Host diverge ou não é endpoint direto Neon.");
  gate(!url.port||url.port==="5432","Porta de produção não autorizada.");
  gate(url.pathname===`/${expected.database}`&&url.username&&url.password&&!url.hash,"Banco ou credenciais de conexão não correspondem ao destino.");
  const mode=url.searchParams.getAll("sslmode");
  gate(mode.length===1&&mode[0]==="verify-full","TLS sslmode=verify-full obrigatório.");
  const channel=url.searchParams.getAll("channel_binding");
  gate(channel.length<=1&&(channel.length===0||channel[0]==="require"),"Configuração de channel binding não autorizada.");
  for(const k of url.searchParams.keys())gate(k==="sslmode"||k==="channel_binding","Parâmetro de conexão não autorizado.");
  return {host,port:5432,database:expected.database,user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),ssl:{rejectUnauthorized:true,servername:host},enableChannelBinding:channel[0]==="require",max:1,connectionTimeoutMillis:10000,application_name:"kibeleza-package-import"};
}

/** Neon may terminate TLS at the proxy, so its compute-side pg_stat_ssl is
 * not necessarily a reflection of the client-facing connection. Verify the
 * actual pinned client's socket and peer hostname instead. */
export function verifiedNeonSocket(client:PoolClient,host:string):TLSSocket{
  const socket=(client as unknown as {connection?:{stream?:unknown}}).connection?.stream;
  gate(socket instanceof TLSSocket && socket.encrypted && socket.authorized && !checkServerIdentity(host,socket.getPeerCertificate()),"Socket TLS direto não comprova certificado/hostname autorizado.");
  return socket;
}
function socketProvesHost(socket:TLSSocket|undefined,host:string):boolean{
  return socket instanceof TLSSocket && socket.encrypted && socket.authorized && !checkServerIdentity(host,socket.getPeerCertificate());
}

/** All protected tables are selected through known constant identifiers, never command arguments.
 * Aggregate counts + row digests detect even updates that don't alter row counts. */
const protectedTables=[
  "appointments","cash_sessions","command_history_events","command_items","command_payment_installments","command_payments","commands",
  "commission_entries","commission_payouts","commission_rules","customer_profiles","expense_categories","financial_accounts","financial_settlements",
  "fiscal_artifacts","fiscal_attempts","fiscal_certificates","fiscal_document_items","fiscal_documents","fiscal_events","fiscal_issuer_locations","fiscal_issuers","fiscal_jobs","fiscal_notifications","fiscal_product_profiles","fiscal_sequences","fiscal_service_profiles",
  "inventory_counts","invitations","ledger_entries","legacy_fiscal_documents","location_command_counters","organization_commission_settings","payables","payment_method_rules","payment_methods","persons",
  "product_location_stocks","products","professional_profiles","receivables","service_material_templates","services","stock_movements","tip_payout_entries",
] as const;
async function protectedState(tx:PackageTx,orgId:string){
  const result:Record<string,{count:number;fingerprint:string}>={};
  for(const table of protectedTables){
    const q=await tx.execute<{count:number;fingerprint:string}>(sql`select count(*)::int as count, encode(sha256(convert_to(coalesce(string_agg(row_hash, '' order by row_hash), ''), 'UTF8')), 'hex') as fingerprint from (select encode(sha256(convert_to(row_to_json(t)::text, 'UTF8')), 'hex') as row_hash from ${sql.identifier(table)} t where organization_id=${orgId}) a`);
    result[table]=q.rows[0]!;
  }
  return result;
}

async function target(tx:PackageTx,expected:ExpectedTarget,testOnlyLocal=false,socket?:TLSSocket):Promise<Target>{
  const r=await tx.execute<{db:string;project_id:string|null;branch_id:string|null}>(sql`select current_database() as db, current_setting('neon.project_id',true) as project_id, current_setting('neon.branch_id',true) as branch_id`);
  const meta=r.rows[0];
  const localTest=testOnlyLocal && process.env.NODE_ENV==="test" && expected.host==="127.0.0.1";
  gate(socketProvesHost(socket,expected.host)||localTest,"Conexão não comprova TLS ativo e hostname certificado.");
  gate(meta?.db===expected.database && meta.project_id===expected.projectId,"Banco/projeto Neon divergente do alvo aprovado.");
  const [org]=await tx.select({id:s.organizations.id}).from(s.organizations).where(and(eq(s.organizations.slug,expected.org),eq(s.organizations.status,"active")));
  gate(org?.id===expected.organizationId,"Organização não corresponde ao UUID aprovado.");
  const [loc]=await tx.select({id:s.locations.id}).from(s.locations).where(and(eq(s.locations.organizationId,expected.organizationId),eq(s.locations.slug,expected.location),eq(s.locations.status,"active")));
  gate(loc?.id===expected.locationId,"Unidade não corresponde ao UUID aprovado.");
  const migrations=await tx.execute<{hash:string}>(sql`select hash from drizzle.__drizzle_migrations where hash=${expected.migrationHash}`);
  gate(migrations.rows.length===1,"Migration aditiva de pacotes não verificada no banco alvo.");
  return {...expected,branchId:meta.branch_id??null};
}
function relevantIds(sources:PackageSources){
  return {
    clientIds:[...new Set(sources.balances.map(x=>x.legacyClientId))],
    packageIds:sources.catalog.filter(x=>x.kind==="package").map(x=>x.legacyId),
    comboIds:sources.catalog.filter(x=>x.kind==="combo").map(x=>x.legacyId),
    saleIds:sources.balances.map(x=>x.legacySaleId),
  };
}
async function readMappings(tx:PackageTx,orgId:string,sources:PackageSources){
  const ids=relevantIds(sources);
  const all=await tx.select({entityType:s.legacyEntityMappings.entityType,legacyId:s.legacyEntityMappings.legacyId,idKind:s.legacyEntityMappings.idKind,status:s.legacyEntityMappings.resolutionStatus,targetId:s.legacyEntityMappings.targetEntityId,targetTable:s.legacyEntityMappings.targetTable,rowFingerprint:s.legacyEntityMappings.rowFingerprint,createdByBatchId:s.legacyEntityMappings.createdByBatchId,legacyMetadata:s.legacyEntityMappings.legacyMetadata}).from(s.legacyEntityMappings)
    .where(and(eq(s.legacyEntityMappings.organizationId,orgId),eq(s.legacyEntityMappings.sourceSystem,"appbeleza"),ne(s.legacyEntityMappings.resolutionStatus,"rolled_back"),inArray(s.legacyEntityMappings.entityType,["customer_profile","package_definition","combo_definition","package_sale"]),inArray(s.legacyEntityMappings.legacyId,[...ids.clientIds,...ids.packageIds,...ids.comboIds,...ids.saleIds])));
  return all.filter(m=>({customer_profile:ids.clientIds,package_definition:ids.packageIds,combo_definition:ids.comboIds,package_sale:ids.saleIds} as Record<string,string[]>)[m.entityType]?.includes(m.legacyId)).sort((a,b)=>`${a.entityType}:${a.legacyId}`.localeCompare(`${b.entityType}:${b.legacyId}`));
}
async function reconcile(tx:PackageTx,t:Target,sources:PackageSources,batchId:string){
  const [batch]=await tx.select().from(s.legacyMigrationBatches).where(and(eq(s.legacyMigrationBatches.organizationId,t.organizationId),eq(s.legacyMigrationBatches.locationId,t.locationId),eq(s.legacyMigrationBatches.id,batchId)));
  gate(batch?.status==="applied"&&batch.batchKind==="package_sales"&&batch.parserVersion==="package-balances-1"&&batch.manifestChecksum===sources.manifestChecksum&&same(batch.summary,sources.summary),"Lote aplicado não corresponde ao manifesto aprovado.");
  const catalog=await tx.select().from(s.legacyPackageCatalog).where(eq(s.legacyPackageCatalog.organizationId,t.organizationId));
  const balances=await tx.select().from(s.legacyPackageBalances).where(eq(s.legacyPackageBalances.organizationId,t.organizationId));
  gate(catalog.length===sources.catalog.length&&balances.length===sources.balances.length,"Conciliação do total de registros falhou.");
  const mappings=await readMappings(tx,t.organizationId,sources);
  const findMap=(type:string,id:string)=>mappings.find(m=>m.entityType===type&&m.legacyId===id);
  const pkgIds=new Map<string,string>();
  for(const expected of sources.catalog){
    const row=catalog.find(r=>r.kind===expected.kind&&r.legacyId===expected.legacyId);
    gate(row&&row.locationId===t.locationId&&row.batchId===batchId&&same({kind:row.kind,legacyId:row.legacyId,description:row.description,priceCents:row.priceCents,totalPriceCents:row.totalPriceCents,durationMinutes:row.durationMinutes,sourcePayload:row.sourcePayload},expected),"Catálogo importado diverge da origem.");
    const m=findMap(expected.kind==="package"?"package_definition":"combo_definition",expected.legacyId);
    gate(m?.targetId===row.id&&m.targetTable==="legacy_package_catalog"&&m.idKind==="official_id","Mapeamento de catálogo inválido.");
    if(expected.kind==="package")pkgIds.set(row.legacyId,row.id);
  }
  for(const expected of sources.balances){
    const row=balances.find(r=>r.legacySaleId===expected.legacySaleId);
    const {legacyClientId,legacyPackageId,...payload}=expected;
    const customer=findMap("customer_profile",legacyClientId);
    gate(row&&customer?.targetId&&customer.targetTable==="customer_profiles"&&customer.idKind==="official_id"&&row.customerProfileId===customer.targetId&&row.catalogId===pkgIds.get(legacyPackageId)&&row.locationId===t.locationId&&row.batchId===batchId,"Cliente/pacote/lote da venda diverge do mapeamento oficial.");
    gate(same({legacySaleId:row.legacySaleId,description:row.description,totalSessions:row.totalSessions,usedSessions:row.usedSessions,remainingSessions:row.remainingSessions,creditCents:row.creditCents,saleValueCents:row.saleValueCents,soldAtRaw:row.soldAtRaw,expiryDate:row.expiryDate,expiryStatus:row.expiryStatus,sourcePayload:row.sourcePayload},payload),"Saldo histórico difere da fonte.");
    const m=findMap("package_sale",row.legacySaleId);
    gate(m?.targetId===row.id&&m.targetTable==="legacy_package_balances"&&m.idKind==="official_id","Mapeamento de venda inválido.");
  }
  return {catalog:catalog.length,balances:balances.length,...sources.summary};
}
function previewChecksum(a:Omit<ProductionApproval,"previewChecksum"|"generatedAt"|"version">){
  return hash(a);
}
async function preflightTx(tx:PackageTx,expected:ExpectedTarget,sources:PackageSources,testOnlyLocal=false,socket?:TLSSocket):Promise<ProductionApproval>{
  gate(sources.balances.length>0&&sources.catalog.length>0,"Manifesto vazio não pode ser aprovado.");
  gate(sources.summary.creditMissing===0,"Existe crédito não informado; revisar a origem antes de importar.");
  const t=await target(tx,expected,testOnlyLocal,socket);
  const business=await protectedState(tx,t.organizationId);
  const result=await importPackageBalancesTx(tx,{org:t.org,location:t.location,sources,apply:false});
  gate(result.status!=="applied","Preflight jamais permite escrita.");
  if(result.status==="already_applied")await reconcile(tx,t,sources,result.batchId!);
  const values={target:t,targetFingerprint:hash(t),manifestChecksum:sources.manifestChecksum,summary:sources.summary,protectedState:business,mappingFingerprint:hash(await readMappings(tx,t.organizationId,sources)),status:result.status,batchId:result.batchId};
  return {...values,version:"packages-prod-v1",generatedAt:new Date().toISOString(),previewChecksum:previewChecksum(values)};
}
export async function prepareProductionPackages(db:PackageDb,expected:ExpectedTarget,sources:PackageSources,testOnlyLocal=false,socket?:TLSSocket){
  return db.transaction(async tx=>preflightTx(tx,expected,sources,testOnlyLocal,socket),{accessMode:"read only",isolationLevel:"repeatable read"});
}
export type BackupReceipt={ref:string;sha256:string;verifiedAt:string;targetFingerprint:string};
export type ApplyConfirmation={approval:ProductionApproval;manifestChecksum:string;targetFingerprint:string;previewChecksum:string;backup:BackupReceipt;confirmWrite:boolean};
function validateApproval(c:ApplyConfirmation,sources:PackageSources){
  gate(c.confirmWrite,"Confirmação explícita de escrita ausente.");
  const approval=productionApprovalSchema.parse(c.approval);
  const age=Date.now()-Date.parse(approval.generatedAt);
  gate(age>=-300000&&age<=86400000,"Aprovação expirada ou data futura inválida.");
  const backupAge=Date.now()-Date.parse(c.backup.verifiedAt);
  gate(Number.isFinite(backupAge)&&backupAge>=-300000&&backupAge<=86400000&&c.backup.ref.length>=8&&digest.safeParse(c.backup.sha256).success&&c.backup.targetFingerprint===c.targetFingerprint,"Backup recente/verificado e vinculado ao alvo é obrigatório.");
  const {previewChecksum:approved,generatedAt:_,version:__,...rest}=approval;
  void _;void __;
  gate(approved===previewChecksum(rest)&&c.previewChecksum===approved&&c.targetFingerprint===approval.targetFingerprint&&c.manifestChecksum===approval.manifestChecksum&&sources.manifestChecksum===approval.manifestChecksum&&same(sources.summary,approval.summary),"Hashes ou manifesto não correspondem à aprovação.");
  return approval;
}
export async function applyProductionPackages(db:PackageDb,expected:ExpectedTarget,sources:PackageSources,c:ApplyConfirmation,testOnlyLocal=false,socket?:TLSSocket){
  const approval=validateApproval(c,sources);
  return db.transaction(async tx=>{
    await tx.execute(sql`set local lock_timeout='5s'`);
    await tx.execute(sql`set local statement_timeout='90s'`);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${expected.organizationId}, 0))`);
    // Short, explicit maintenance window: protect existing operational rows and mappings
    // from concurrent app writes through the baseline/commit window.
    await tx.execute(sql`lock table ${sql.join(protectedTables.map(t=>sql.identifier(t)), sql`, `)} in share mode`);
    await tx.execute(sql`lock table legacy_entity_mappings, legacy_migration_batches, legacy_package_catalog, legacy_package_balances in share row exclusive mode`);
    const live=await preflightTx(tx,expected,sources,testOnlyLocal,socket);
    gate(live.targetFingerprint===approval.targetFingerprint&&live.targetFingerprint===c.targetFingerprint,"Alvo mudou desde o preflight.");
    if(live.status==="already_applied"){
      // Retry after successful commit: return only after exact reconciliation, no second write.
      const totals=await reconcile(tx,live.target,sources,live.batchId!);
      return {status:"already_applied" as const,batchId:live.batchId,totals,zeroOperationalChanges:true};
    }
    gate(approval.status==="previewed"&&live.previewChecksum===approval.previewChecksum,"Estado do banco ou mapeamentos mudou após aprovação. Novo preflight obrigatório.");
    const applied=await importPackageBalancesTx(tx,{org:expected.org,location:expected.location,sources,apply:true});
    gate(applied.status==="applied"&&applied.batchId,"Aplicação não criou o lote esperado.");
    const totals=await reconcile(tx,live.target,sources,applied.batchId);
    const post=await protectedState(tx,expected.organizationId);
    gate(same(post,live.protectedState),"Efeito colateral operacional detectado. Transação integralmente revertida.");
    // Persist approval/link to the verified backup without exposing paths or raw data.
    await tx.update(s.legacyMigrationBatches).set({optionsSnapshot:{openingBalanceOnly:true,checkoutEnabled:false,productionApproval:{manifestChecksum:approval.manifestChecksum,targetFingerprint:approval.targetFingerprint,previewChecksum:approval.previewChecksum,backupSha256:c.backup.sha256,backupRefHash:hash(c.backup.ref),backupVerifiedAt:c.backup.verifiedAt}}}).where(and(eq(s.legacyMigrationBatches.organizationId,expected.organizationId),eq(s.legacyMigrationBatches.id,applied.batchId)));
    return {status:"applied" as const,batchId:applied.batchId,totals,zeroOperationalChanges:true};
  },{accessMode:"read write",isolationLevel:"serializable"});
}

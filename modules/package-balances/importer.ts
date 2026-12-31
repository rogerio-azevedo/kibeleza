import { and, eq, ne, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "@/db/schema";
import { checksum, type PackageSources } from "./parser";

export type PackageDb = NodePgDatabase<typeof schema>;
type Db = PackageDb;
const {organizations,locations,customerProfiles,legacyMigrationBatches,legacyEntityMappings,legacyPackageCatalog,legacyPackageBalances}=schema;
export type PackageTx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Tx = PackageTx;
type Scope={organizationId:string;locationId:string};
type Mapping=typeof legacyEntityMappings.$inferSelect;
const entityInfo={
  package:{type:"package_definition",dataset:"packages_catalog",field:"Pac_Codigo",table:"legacy_package_catalog"},
  combo:{type:"combo_definition",dataset:"combos_catalog",field:"CBo_Codigo",table:"legacy_package_catalog"},
  sale:{type:"package_sale",dataset:"package_sales",field:"PPa_Codigo",table:"legacy_package_balances"},
} as const;
type Kind=keyof typeof entityInfo;
async function scopeFor(tx: Tx, org:string, loc:string,lock=true):Promise<Scope>{
  const query=tx.select({id:organizations.id}).from(organizations).where(and(eq(organizations.slug,org),eq(organizations.status,"active")));
  const [o]=await (lock?query.for("update"):query);
  if(!o) throw new Error("Organização não encontrada.");
  const [l]=await tx.select({id:locations.id}).from(locations).where(and(eq(locations.organizationId,o.id),eq(locations.slug,loc),eq(locations.status,"active")));
  if(!l) throw new Error("Unidade não encontrada.");
  return {organizationId:o.id,locationId:l.id};
}
async function mapping(tx:Tx, scope:Scope, type:schema.LegacyEntityType, id:string,lock=true):Promise<Mapping|undefined>{
  const q=tx.select().from(legacyEntityMappings).where(and(eq(legacyEntityMappings.organizationId,scope.organizationId),eq(legacyEntityMappings.sourceSystem,"appbeleza"),eq(legacyEntityMappings.entityType,type),eq(legacyEntityMappings.legacyId,id),ne(legacyEntityMappings.resolutionStatus,"rolled_back")));
  const [m]=await (lock?q.for("update"):q);
  return m;
}
async function mapCustomer(tx:Tx,scope:Scope,id:string,lock=true){
  const m=await mapping(tx,scope,"customer_profile",id,lock);
  if(!m?.targetEntityId || m.targetTable!=="customer_profiles" || m.idKind!=="official_id" || m.resolutionStatus==="provisional") throw new Error("Venda sem mapeamento oficial de cliente na organização.");
  const [c]=await tx.select({id:customerProfiles.id}).from(customerProfiles).where(and(eq(customerProfiles.organizationId,scope.organizationId),eq(customerProfiles.id,m.targetEntityId)));
  if(!c) throw new Error("Mapeamento de cliente inválido na organização.");
  return c.id;
}
async function prepareMapping(tx:Tx,scope:Scope,kind:Kind,id:string,lock=true) {
  const m=await mapping(tx,scope,entityInfo[kind].type,id,lock);
  if(m && (m.targetEntityId || m.targetTable || m.idKind!=="official_id" || m.legacyMetadata.previewOnly!==true)) throw new Error("ID de origem já vinculado ou pendente de revisão; nenhum saldo alterado.");
  return m;
}
async function connectMapping(tx:Tx,scope:Scope,kind:Kind,id:string,targetId:string,batchId:string,source:unknown,existing?:Mapping){
  const info=entityInfo[kind];
  if(existing){
    // Preserve every prior staging datum, including previous batch, fingerprint and metadata.
    await tx.update(legacyEntityMappings).set({targetEntityId:targetId,targetTable:info.table}).where(eq(legacyEntityMappings.id,existing.id));
  }else{
    await tx.insert(legacyEntityMappings).values({organizationId:scope.organizationId,sourceSystem:"appbeleza",entityType:info.type,legacyId:id,idKind:"official_id",sourceDataset:info.dataset,sourceIdField:info.field,targetEntityId:targetId,targetTable:info.table,createdByBatchId:batchId,lastSeenBatchId:batchId,createdTargetInBatch:true,rowFingerprint:checksum(source),resolutionStatus:"active",legacyMetadata:{openingBalanceOnly:true}});
  }
}
export type PackageImportParams={org:string;location:string;sources:PackageSources;apply:boolean};

export async function importPackageBalances(db:Db, params:PackageImportParams){
  return db.transaction(tx=>importPackageBalancesTx(tx,params), params.apply ? undefined : {accessMode:"read only",isolationLevel:"repeatable read"});
}

/** Production wrapper must hold its target/approval lock and verify before COMMIT. */
export async function importPackageBalancesTx(tx:Tx, params:PackageImportParams){
    const {sources}=params;
    const scope=await scopeFor(tx,params.org,params.location,params.apply);
    const [prior]=await tx.select().from(legacyMigrationBatches).where(and(eq(legacyMigrationBatches.organizationId,scope.organizationId),eq(legacyMigrationBatches.batchKind,"package_sales"),eq(legacyMigrationBatches.manifestChecksum,sources.manifestChecksum),eq(legacyMigrationBatches.status,"applied")));
    if(prior){
      if(prior.locationId!==scope.locationId) throw new Error("Manifesto já aplicado em outra unidade desta organização.");
      return {status:"already_applied" as const,batchId:prior.id,...sources.summary,manifestChecksum:sources.manifestChecksum};
    }
    const mappings=new Map<string,Mapping|undefined>();
    const customers=new Map<string,string>();
    for(const row of sources.catalog) mappings.set(`${row.kind}:${row.legacyId}`,await prepareMapping(tx,scope,row.kind,row.legacyId,params.apply));
    for(const row of sources.balances){
      mappings.set(`sale:${row.legacySaleId}`,await prepareMapping(tx,scope,"sale",row.legacySaleId,params.apply));
      customers.set(row.legacyClientId,await mapCustomer(tx,scope,row.legacyClientId,params.apply));
    }
    // Refuse to overwrite any opening position, even if its origin mapping was removed externally.
    const [c]=await tx.select({count:sql<number>`count(*)::int`}).from(legacyPackageCatalog).where(eq(legacyPackageCatalog.organizationId,scope.organizationId));
    if(c && c.count>0) throw new Error("Catálogo legado existente: nova carga não pode substituir saldos. Reconciliar antes de importar.");
    if(!params.apply) return {status:"previewed" as const,batchId:null,...sources.summary,manifestChecksum:sources.manifestChecksum};
    const [batch]=await tx.insert(legacyMigrationBatches).values({...scope,sourceSystem:"appbeleza",batchKind:"package_sales",mode:"apply",status:"applied",parserVersion:"package-balances-1",manifestChecksum:sources.manifestChecksum,summary:sources.summary,appliedAt:new Date(),optionsSnapshot:{openingBalanceOnly:true,checkoutEnabled:false}}).returning({id:legacyMigrationBatches.id});
    const batchId=batch!.id;
    const packageIds=new Map<string,string>();
    for(const row of sources.catalog){
      const [target]=await tx.insert(legacyPackageCatalog).values({...row,...scope,batchId}).returning({id:legacyPackageCatalog.id});
      if(row.kind==="package") packageIds.set(row.legacyId,target!.id);
      await connectMapping(tx,scope,row.kind,row.legacyId,target!.id,batchId,row.sourcePayload,mappings.get(`${row.kind}:${row.legacyId}`));
    }
    for(const row of sources.balances){
      const {legacyClientId,legacyPackageId,...insert}=row;
      const [target]=await tx.insert(legacyPackageBalances).values({...insert,...scope,batchId,catalogId:packageIds.get(legacyPackageId)!,customerProfileId:customers.get(legacyClientId)!}).returning({id:legacyPackageBalances.id});
      await connectMapping(tx,scope,"sale",row.legacySaleId,target!.id,batchId,row.sourcePayload,mappings.get(`sale:${row.legacySaleId}`));
    }
    return {status:"applied" as const,batchId,...sources.summary,manifestChecksum:sources.manifestChecksum};
}
export async function rollbackPackageBalances(db:Db,params:{org:string;location:string;batchId:string;reason:string}){
  if(!params.reason.trim()) throw new Error("Motivo de rollback obrigatório.");
  return db.transaction(async tx=>{
    const scope=await scopeFor(tx,params.org,params.location);
    const [batch]=await tx.select().from(legacyMigrationBatches).where(and(eq(legacyMigrationBatches.organizationId,scope.organizationId),eq(legacyMigrationBatches.locationId,scope.locationId),eq(legacyMigrationBatches.id,params.batchId),eq(legacyMigrationBatches.batchKind,"package_sales"),eq(legacyMigrationBatches.parserVersion,"package-balances-1"))).for("update");
    if(!batch) throw new Error("Lote de pacotes não encontrado neste contexto.");
    if(batch.status==="rolled_back") return {status:"already_rolled_back" as const};
    if(batch.status!=="applied") throw new Error("Lote não aplicado.");
    const catalog=await tx.select().from(legacyPackageCatalog).where(and(eq(legacyPackageCatalog.organizationId,scope.organizationId),eq(legacyPackageCatalog.locationId,scope.locationId),eq(legacyPackageCatalog.batchId,batch.id)));
    const balances=await tx.select().from(legacyPackageBalances).where(and(eq(legacyPackageBalances.organizationId,scope.organizationId),eq(legacyPackageBalances.locationId,scope.locationId),eq(legacyPackageBalances.batchId,batch.id)));
    for(const row of [...catalog.map(x=>({kind:x.kind,id:x.legacyId,target:x.id})),...balances.map(x=>({kind:"sale" as const,id:x.legacySaleId,target:x.id}))]){
      const m=await mapping(tx,scope,entityInfo[row.kind].type,row.id);
      if(!m || m.targetEntityId!==row.target || m.targetTable!==entityInfo[row.kind].table) throw new Error("Mapeamento mudou após importação. Rollback bloqueado.");
      if(m.createdByBatchId===batch.id){
        await tx.update(legacyEntityMappings).set({resolutionStatus:"rolled_back",targetEntityId:null,targetTable:null}).where(eq(legacyEntityMappings.id,m.id));
      }else{
        await tx.update(legacyEntityMappings).set({targetEntityId:null,targetTable:null}).where(eq(legacyEntityMappings.id,m.id));
      }
    }
    await tx.delete(legacyPackageBalances).where(and(eq(legacyPackageBalances.organizationId,scope.organizationId),eq(legacyPackageBalances.locationId,scope.locationId),eq(legacyPackageBalances.batchId,batch.id)));
    await tx.delete(legacyPackageCatalog).where(and(eq(legacyPackageCatalog.organizationId,scope.organizationId),eq(legacyPackageCatalog.locationId,scope.locationId),eq(legacyPackageCatalog.batchId,batch.id)));
    await tx.update(legacyMigrationBatches).set({status:"rolled_back",rollbackReason:params.reason,rolledBackAt:new Date()}).where(eq(legacyMigrationBatches.id,batch.id));
    return {status:"rolled_back" as const,catalog:catalog.length,balances:balances.length};
  });
}

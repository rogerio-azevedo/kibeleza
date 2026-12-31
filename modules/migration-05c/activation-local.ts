import crypto from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "@/db/schema";
import { assertIsolatedLocalDatabase } from "@/lib/db-url";
import { DomainError } from "@/lib/errors";
import { normalizeSearchText } from "@/lib/br-format";
import { addDaysToIsoDate, computeCandidateStartMinutes, getWeekdayForIsoDate, intersectIntervals, isValidIsoDateString, subtractIntervals, type MinuteInterval } from "@/lib/time-slots";
import { resolveTenantScopeFor05C, type Migration05CDb } from "./engine-db";

const fail = (message: string): never => { throw new DomainError("CONFLICT", message); };
const digest = (data: unknown) => crypto.createHash("sha256").update(JSON.stringify(data)).digest("hex");
const uuid = z.string().uuid();
const selectionSchema = z.object({
  professionalIds: z.array(uuid).min(1).max(500),
  reviewedServices: z.array(z.object({
    id: uuid, classification: z.enum(["customer_service", "internal", "hold"]),
  }).strict()).min(1).max(1000),
}).strict();
export type ActivationSelection = z.infer<typeof selectionSchema>;

export function normalizeSelection(input: unknown): ActivationSelection {
  const parsed = selectionSchema.safeParse(input);
  if (!parsed.success) return fail("Seleção inválida: informar UUIDs e classificação explícita de cada serviço revisado.");
  const professionalIds = parsed.data.professionalIds.map(id => id.toLowerCase()).sort();
  const reviewedServices = parsed.data.reviewedServices.map(s => ({ ...s, id: s.id.toLowerCase() })).sort((a,b) => a.id.localeCompare(b.id));
  if (new Set(professionalIds).size !== professionalIds.length || new Set(reviewedServices.map(s=>s.id)).size !== reviewedServices.length) return fail("IDs duplicados na seleção.");
  if (!reviewedServices.some(s=>s.classification === "customer_service")) return fail("Selecione explicitamente serviços de atendimento.");
  return { professionalIds, reviewedServices };
}

function parseActivationArgs(argv: readonly string[]) {
  const string = {type: "string" as const};
  const { values:v } = parseArgs({args:[...argv],strict:true,allowPositionals:false, options:{
    mode:string, org:string, location:string, "org-id":string, "location-id":string,
    "activation-date":string, selection:string, "output-file":string, "approve-checksum":string,
    "confirm-local-write":{type:"boolean"}, help:{type:"boolean"},
  }});
  if(v.help) return null;
  const required = (key:keyof typeof v):string => {
    const val = v[key];
    if (typeof val !== "string" || !val.trim()) return fail(`Informe --${key}.`);
    return val;
  };
  const mode = required("mode");
  if (!["catalog","preview","apply"].includes(mode)) return fail("Modo inválido.");
  if (mode === "apply" && (!v["confirm-local-write"] || !/^[a-f0-9]{64}$/.test(required("approve-checksum")))) return fail("Apply exige confirmação e checksum.");
  if (mode !== "apply" && (v["confirm-local-write"] || v["approve-checksum"])) return fail("Modo de leitura não aceita confirmação de escrita.");
  const organizationId = required("org-id").toLowerCase(), locationId = required("location-id").toLowerCase();
  if(!uuid.safeParse(organizationId).success || !uuid.safeParse(locationId).success) return fail("UUID do destino inválido.");
  const date = required("activation-date");
  if(!isValidIsoDateString(date)) return fail("Data de virada inválida.");
  return {mode, org:required("org"), location:required("location"), organizationId, locationId, date,
    selection: mode === "catalog" ? null : required("selection"),
    outputFile: mode === "apply" ? null : required("output-file"), checksum:v["approve-checksum"] };
}
type Args = NonNullable<ReturnType<typeof parseActivationArgs>>;

export async function buildCatalog(db: Migration05CDb, args: Pick<Args,"org"|"location"|"organizationId"|"locationId"|"date">) {
  const target = await resolveTenantScopeFor05C({db, orgSlug:args.org, locationSlug:args.location});
  if(target.organizationId!==args.organizationId || target.locationId!==args.locationId) return fail("UUID do tenant/unidade divergente.");
  // Ambas flags são globais da organização. Não permitir efeito cruzado de unidades.
  const org = await db.select({status:schema.organizations.status}).from(schema.organizations).where(eq(schema.organizations.id,args.organizationId));
  const loc = await db.select({id:schema.locations.id,status:schema.locations.status}).from(schema.locations).where(eq(schema.locations.organizationId,args.organizationId));
  const active = loc.filter(l=>l.status==="active");
  if(org[0]?.status!=="active" || active.length!==1 || active[0]!.id!==args.locationId) return fail("Ativação local exige organização ativa de uma única unidade ativa.");
  const profs = await db.select({
    id:schema.professionalProfiles.id,name:schema.professionalProfiles.displayName,
    status:schema.professionalProfiles.status, acceptsBookings:schema.professionalProfiles.acceptsBookings,
    version:schema.professionalProfiles.version, jobTitle:schema.staffMembers.jobTitle,
    staffStatus:schema.staffMembers.status, linkStatus:schema.staffLocationLinks.status,
  }).from(schema.professionalProfiles)
    .innerJoin(schema.staffMembers,and(eq(schema.staffMembers.id,schema.professionalProfiles.staffMemberId),eq(schema.staffMembers.organizationId,args.organizationId)))
    .leftJoin(schema.staffLocationLinks,and(eq(schema.staffLocationLinks.staffMemberId,schema.staffMembers.id),eq(schema.staffLocationLinks.organizationId,args.organizationId),eq(schema.staffLocationLinks.locationId,args.locationId)))
    .where(eq(schema.professionalProfiles.organizationId,args.organizationId));
  const services = await db.select({
    id:schema.services.id,name:schema.services.name,status:schema.services.status,bookable:schema.services.bookable,
    duration:schema.services.durationMinutes,priceCents:schema.services.priceCents,version:schema.services.version,
    category:schema.serviceCategories.name,categoryStatus:schema.serviceCategories.status,
  }).from(schema.services).leftJoin(schema.serviceCategories,and(eq(schema.serviceCategories.id,schema.services.categoryId),eq(schema.serviceCategories.organizationId,args.organizationId)))
    .where(eq(schema.services.organizationId,args.organizationId));
  const hours = await db.select({weekday:schema.locationOperatingHours.weekday,startMinute:schema.locationOperatingHours.startMinute,endMinute:schema.locationOperatingHours.endMinute})
    .from(schema.locationOperatingHours).where(and(eq(schema.locationOperatingHours.organizationId,args.organizationId),eq(schema.locationOperatingHours.locationId,args.locationId)));
  const weekly = await db.select({professionalId:schema.professionalWeeklySchedules.professionalProfileId,weekday:schema.professionalWeeklySchedules.weekday,
    startMinute:schema.professionalWeeklySchedules.startMinute,endMinute:schema.professionalWeeklySchedules.endMinute,
    effectiveFrom:schema.professionalWeeklySchedules.effectiveFrom,effectiveUntil:schema.professionalWeeklySchedules.effectiveUntil})
    .from(schema.professionalWeeklySchedules).where(and(eq(schema.professionalWeeklySchedules.organizationId,args.organizationId),eq(schema.professionalWeeklySchedules.locationId,args.locationId)));
  const exceptions = await db.select({professionalId:schema.professionalScheduleExceptions.professionalProfileId,locationId:schema.professionalScheduleExceptions.locationId,
    date:schema.professionalScheduleExceptions.exceptionDate,kind:schema.professionalScheduleExceptions.kind,
    startMinute:schema.professionalScheduleExceptions.startMinute,endMinute:schema.professionalScheduleExceptions.endMinute})
    .from(schema.professionalScheduleExceptions).where(eq(schema.professionalScheduleExceptions.organizationId,args.organizationId));
  const links = await db.select({professionalId:schema.professionalServices.professionalProfileId,serviceId:schema.professionalServices.serviceId,
    status:schema.professionalServices.status,duration:schema.professionalServices.customDurationMinutes,priceCents:schema.professionalServices.customPriceCents})
    .from(schema.professionalServices).where(and(eq(schema.professionalServices.organizationId,args.organizationId),eq(schema.professionalServices.locationId,args.locationId)));
  const sortRows = <T>(rows:T[]) => rows.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  sortRows(loc);sortRows(profs);sortRows(services);sortRows(hours);sortRows(weekly);sortRows(exceptions);sortRows(links);
  // Janela de homologação: sete dias da virada, respeita vigência, expediente
  // da unidade e bloqueios. Não promete vaga livre (reservas concorrentes são
  // verificadas exclusivamente pelo motor normal de agendamento).
  const intervalsForProf = new Map<string,MinuteInterval[][]>();
  for(const p of profs){
    const week = Array.from({length:7},(_,i)=>{
      const date=addDaysToIsoDate(args.date,i), weekday=getWeekdayForIsoDate(date);
      const intervals=intersectIntervals(hours.filter(h=>h.weekday===weekday),
        weekly.filter(w=>w.professionalId===p.id && w.weekday===weekday &&
          (!w.effectiveFrom||w.effectiveFrom<=date)&&(!w.effectiveUntil||w.effectiveUntil>=date)));
      const blocks=exceptions.filter(e=>e.professionalId===p.id && e.date===date && (!e.locationId||e.locationId===args.locationId));
      if(blocks.some(b=>b.kind==="day_off")) return [];
      return subtractIntervals(intervals,blocks.filter(b=>b.kind==="block" && b.startMinute!==null && b.endMinute!==null)
        .map(b=>({startMinute:b.startMinute!,endMinute:b.endMinute!})));
    });
    intervalsForProf.set(p.id,week);
  }
  const profEligible=(p:typeof profs[number])=>p.status==="active" && p.staffStatus==="active" && p.linkStatus==="active" &&
    (intervalsForProf.get(p.id)??[]).some(d=>d.length>0);
  // Segurança negativa apenas: rótulos explicitamente internos nunca liberados.
  // A ausência desses rótulos NÃO classifica um serviço como atendimento.
  const explicitlyInternal=(s:typeof services[number])=>/\b(uso interno|consumo interno|servico interno|servicos internos)\b/.test(normalizeSearchText(`${s.name} ${s.category??""}`));
  const serviceEligible=(s:typeof services[number])=>s.status==="active" && s.categoryStatus!=="inactive" && !explicitlyInternal(s);
  const feasiblePairs=links.filter(link=>{
    const p=profs.find(p=>p.id===link.professionalId), s=services.find(s=>s.id===link.serviceId);
    return !!p && !!s && profEligible(p) && serviceEligible(s) && link.status==="active" &&
      (intervalsForProf.get(p.id)??[]).some(d=>computeCandidateStartMinutes(d,link.duration??s.duration).length>0);
  });
  return {target,profs,services,hours,weekly,exceptions,links,feasiblePairs,profEligible,serviceEligible,explicitlyInternal,
    stateHash:digest({target,loc,profs,services,hours,weekly,exceptions,links,date:args.date})};
}
type Catalog=Awaited<ReturnType<typeof buildCatalog>>;

export function planActivation(c:Catalog,s:ActivationSelection){
  const requestedProfs=new Set(s.professionalIds);
  const requestedServices=new Set(s.reviewedServices.filter(s=>s.classification==="customer_service").map(s=>s.id));
  const excludedIds=s.reviewedServices.filter(s=>s.classification==="internal"||s.classification==="hold").map(s=>s.id);
  const blockers:string[]=[];
  const profs=c.profs.filter(p=>requestedProfs.has(p.id));
  const services=c.services.filter(s=>requestedServices.has(s.id));
  if(profs.length!==requestedProfs.size || services.length!==requestedServices.size || excludedIds.some(id=>!c.services.some(s=>s.id===id))) blockers.push("ID(s) sem correspondência no tenant.");
  const badProfs=profs.filter(p=>!c.profEligible(p)).length;
  const badServices=services.filter(s=>!c.serviceEligible(s)).length;
  if(badProfs) blockers.push(`${badProfs} profissional(is) sem situação/vínculo/jornada válidos.`);
  if(badServices) blockers.push(`${badServices} serviço(s) inativo(s), interno(s) ou com categoria inativa.`);
  const pairs=c.feasiblePairs.filter(p=>requestedProfs.has(p.professionalId)&&requestedServices.has(p.serviceId));
  const noValidProf=profs.filter(p=>!pairs.some(link=>link.professionalId===p.id)).length;
  const noValidSvc=services.filter(s=>!pairs.some(link=>link.serviceId===s.id)).length;
  if(noValidProf||noValidSvc) blockers.push(`Sem par habilitado com intervalo suficiente: profissionais=${noValidProf}, serviços=${noValidSvc}.`);
  // Já ativados fora da seleção não são alterados; tornam o go-live ambíguo.
  if(c.profs.some(p=>p.acceptsBookings&&!requestedProfs.has(p.id)) || c.services.some(s=>s.bookable&&!requestedServices.has(s.id))) blockers.push("Existem flags ativas fora da seleção; revise manualmente antes de prosseguir (nenhuma desativação automática).");
  const professionalUpdates=profs.filter(p=>!p.acceptsBookings);
  const serviceUpdates=services.filter(s=>!s.bookable);
  const checksum=digest({version:"05c-activate-local-v1",stateHash:c.stateHash,selection:s});
  return {checksum,blockers,professionalUpdates,serviceUpdates,summary:{
    selectedProfessionals:requestedProfs.size, selectedServices:requestedServices.size, excludedOrHeldServices:excludedIds.length,
    feasiblePairs:pairs.length,professionalUpdates:professionalUpdates.length,serviceUpdates:serviceUpdates.length,blockers,
  }};
}

export async function runActivationLocalCli(argv:readonly string[],env:Record<string,string|undefined>=process.env){
  const args=parseActivationArgs(argv);
  if(!args)return {exitCode:0,output:{help:"Consulte docs/habilitacao-operacional-05c-local.md."}};
  const database=env.DATABASE_URL??"";
  assertIsolatedLocalDatabase(database,"habilitacao-05c-local");
  const url=new URL(database);
  if(url.hostname!=="127.0.0.1"||!/(?:test|ensaio|disposable)/i.test(url.pathname.slice(1))) return fail("Exige PostgreSQL descartável 127.0.0.1 e nome de banco de teste/ensaio.");
  const selection=args.selection?normalizeSelection(JSON.parse(await readFile(args.selection,"utf8"))):null;
  const pool=new Pool({connectionString:database,max:1,ssl:false,connectionTimeoutMillis:5000});
  const db=drizzle(pool,{schema});
  try{
    if(args.mode!=="apply"){
      const result=await db.transaction(async tx=>{
        const catalog=await buildCatalog(tx as unknown as Migration05CDb,args);
        if(args.mode==="catalog"){
          // Documento privado, nunca stdout: nomes necessários à revisão humana.
          const report={target:catalog.target,activationDate:args.date,
            professionals:catalog.profs.map(p=>({...p,eligible:catalog.profEligible(p),eligibleLinks:catalog.feasiblePairs.filter(l=>l.professionalId===p.id).map(l=>l.serviceId)})),
            services:catalog.services.map(s=>({...s,eligiblePendingHumanClassification:catalog.serviceEligible(s),explicitlyInternal:catalog.explicitlyInternal(s),classification:"hold"}))};
          return {report,code:0,output:{wroteToDatabase:false,professionals:catalog.profs.length,services:catalog.services.length,eligibleProfessionals:catalog.profs.filter(catalog.profEligible).length,feasiblePairs:catalog.feasiblePairs.length}};
        }
        const plan=planActivation(catalog,selection!);
        return {report:{checksum:plan.checksum,summary:plan.summary},code:plan.blockers.length?2:0,output:{wroteToDatabase:false,checksum:plan.checksum,...plan.summary}};
      },{isolationLevel:"repeatable read",accessMode:"read only"});
      await writeFile(args.outputFile!,JSON.stringify(result.report,null,2),{mode:0o600,flag:"wx"});
      return {exitCode:result.code,output:result.output};
    }
    return await db.transaction(async tx=>{
      await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
      await tx.execute(sql`LOCK TABLE organizations, locations, professional_profiles, services, service_categories, staff_members, staff_location_links, professional_services, professional_weekly_schedules, location_operating_hours, professional_schedule_exceptions IN SHARE ROW EXCLUSIVE MODE`);
      const catalog=await buildCatalog(tx as unknown as Migration05CDb,args);
      const plan=planActivation(catalog,selection!);
      if(plan.blockers.length||plan.checksum!==args.checksum)return fail("Prévia divergente ou bloqueada; nenhuma flag alterada.");
      const now=new Date();
      for(const p of plan.professionalUpdates){
        const updated=await tx.update(schema.professionalProfiles).set({acceptsBookings:true,version:sql`${schema.professionalProfiles.version}+1`,updatedAt:now})
          .where(and(eq(schema.professionalProfiles.organizationId,args.organizationId),eq(schema.professionalProfiles.id,p.id),eq(schema.professionalProfiles.version,p.version),eq(schema.professionalProfiles.status,"active"),eq(schema.professionalProfiles.acceptsBookings,false))).returning({id:schema.professionalProfiles.id});
        if(updated.length!==1)return fail("Profissional mudou durante execução.");
        await tx.insert(schema.auditEvents).values({organizationId:args.organizationId,locationId:args.locationId,action:"professional.updated",targetType:"professional_profile",targetId:p.id,outcome:"succeeded",metadata:{acceptsBookings:true,source:"05c_activation_local",approvalChecksum:plan.checksum}});
      }
      for(const s of plan.serviceUpdates){
        const updated=await tx.update(schema.services).set({bookable:true,version:sql`${schema.services.version}+1`,updatedAt:now})
          .where(and(eq(schema.services.organizationId,args.organizationId),eq(schema.services.id,s.id),eq(schema.services.version,s.version),eq(schema.services.status,"active"),eq(schema.services.bookable,false))).returning({id:schema.services.id});
        if(updated.length!==1)return fail("Serviço mudou durante execução.");
        await tx.insert(schema.auditEvents).values({organizationId:args.organizationId,locationId:args.locationId,action:"service.updated",targetType:"service",targetId:s.id,outcome:"succeeded",metadata:{bookable:true,source:"05c_activation_local",approvalChecksum:plan.checksum}});
      }
      return {exitCode:0,output:{wroteToDatabase:Boolean(plan.professionalUpdates.length||plan.serviceUpdates.length),checksum:plan.checksum,...plan.summary}};
    },{isolationLevel:"serializable",accessMode:"read write"});
  }finally{await pool.end();}
}

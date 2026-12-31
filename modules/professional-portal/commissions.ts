import "server-only";
import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { commissionEntries, tipPayoutEntries } from "@/db/schema";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { requireLocationAccess } from "@/modules/authorization/service";
import { resolveCommissionReportPeriod } from "@/modules/commissions/period";
import { resolveActiveOwnProfessional } from "./service";

export async function getOwnCommissions(params: { actor:AuthenticatedActor; organizationSlug:string; locationSlug:string; period?:string; page?:number; now?:Date }) {
  const scope = await requireLocationAccess({userId:params.actor.userId, organizationSlug:params.organizationSlug, locationSlug:params.locationSlug, requiredPermission:"commissions:view_own"});
  const own = await resolveActiveOwnProfessional({organizationId:scope.organizationId, locationId:scope.locationId, userId:params.actor.userId});
  const period = resolveCommissionReportPeriod({period:params.period==="previous"?"previous":"current",timeZone:scope.locationTimezone,now:params.now});
  const context = {period:period.period, ...period.range, professionalName: own?.displayName ?? null };
  const empty = {due:0,settled:0,legacy:0,tipsDue:0,tipsSettled:0,items:[],total:0,page:1,pages:1};
  if (!own) return {...context,...empty};
  const e = commissionEntries;
  const t = tipPayoutEntries;
  return getDb().transaction(async tx => {
    const eligible = and(eq(e.organizationId,scope.organizationId),eq(e.locationId,scope.locationId),eq(e.professionalProfileId,own.id),
      gte(e.occurredDate,period.range.startDate),lte(e.occurredDate,period.range.endDate),
      or(inArray(e.status,["settled","legacy_pending_reconciliation"]),
        and(inArray(e.status,["due","adjusted","forecast"]),isNull(e.payoutId),sql`${e.dueCents} <> 0`)));
    // Forecast may contain a partially recognized due component; never include the forecast amount itself.
    const [sum] = await tx.select({
      due: sql<number>`coalesce(sum(${e.dueCents}) filter(where ${e.status} in ('due','adjusted','forecast') and ${e.payoutId} is null),0)`.mapWith(Number),
      settled: sql<number>`coalesce(sum(${e.commissionCents}) filter(where ${e.status}='settled'),0)`.mapWith(Number),
      legacy: sql<number>`coalesce(sum(${e.commissionCents}) filter(where ${e.status}='legacy_pending_reconciliation'),0)`.mapWith(Number),
      count:sql<number>`count(*)`.mapWith(Number)
    }).from(e).where(eligible);
    const [tips] = await tx.select({
      due:sql<number>`coalesce(sum(${t.amountCents}) filter(where ${t.entryKind}='original' and ${t.status}='due' and ${t.payoutId} is null),0)`.mapWith(Number),
      settled:sql<number>`coalesce(sum(${t.amountCents}) filter(where ${t.entryKind}='original' and ${t.status}='settled'),0)`.mapWith(Number),
    }).from(t).where(and(eq(t.organizationId,scope.organizationId),eq(t.locationId,scope.locationId),eq(t.professionalProfileId,own.id),gte(t.occurredDate,period.range.startDate),lte(t.occurredDate,period.range.endDate)));
    const total=sum?.count ?? 0;
    const pages=Math.max(1,Math.ceil(total/25));
    const page=Math.max(1,Math.min(pages,Number.isFinite(params.page)?Math.floor(params.page!):1));
    const rows=await tx.select({service:e.serviceNameSnapshot,date:e.occurredDate,status:e.status,commission:e.commissionCents,due:e.dueCents})
      .from(e).where(eligible).orderBy(desc(e.occurredDate),desc(e.closedAt),desc(e.id)).limit(25).offset((page-1)*25);
    return {...context,due:sum?.due??0,settled:sum?.settled??0,legacy:sum?.legacy??0,
      tipsDue:tips?.due??0,tipsSettled:tips?.settled??0,total,page,pages,
      items:rows.map(row=>({service:row.service,date:row.date,category:row.status==="settled"?"settled" as const:row.status==="legacy_pending_reconciliation"?"legacy" as const:"due" as const,
        amount:row.status==="settled"||row.status==="legacy_pending_reconciliation"?row.commission:row.due}))};
  },{isolationLevel:"repeatable read",accessMode:"read only"});
}
export type OwnCommissionsDTO = Awaited<ReturnType<typeof getOwnCommissions>>;

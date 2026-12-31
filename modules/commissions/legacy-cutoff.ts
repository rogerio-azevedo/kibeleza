import { createHash } from "node:crypto";
import type { Client } from "pg";

import { DECLARED_SETTLED_REASON, DECLARED_DUE_REASON } from "./legacy-cutoff-labels";
const ACTION = "commission.legacy_cutoff_classified";
const BATCH_ACTION = "commission.legacy_cutoff_batch";

type Scope = { organizationId: string; locationId: string; organizationSlug: string; locationSlug: string };
export type LegacyCutoff = Scope & { dueFrom: string; dueThrough: string; targetFingerprint: string };
type Row = {
  id: string; command_id: string; command_item_id: string; occurred_date: string;
  commission_cents: number; due_cents: number; forecast_cents: number; entry_kind: string;
  legacy_paid_flag: boolean | null; is_legacy_import: boolean; status: string;
  payout_id: string | null; reference_entry_id: string | null; reason: string | null;
  updated_at: Date; command_status: string; financial_status: string; legacy_command: boolean;
  mapping_count: number; fingerprint: string | null; legacy_id: string | null;
};
type Amounts = { count: number; cents: number };
const amounts = (rows: Row[]): Amounts => ({ count: rows.length, cents: rows.reduce((a,r)=>a+r.commission_cents,0) });
const digest = (data:unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

export type CutoffPreview = {
  digest: string; historical: Amounts; current: Amounts; futureHeld: Amounts;
  blocked: Amounts; sourcePaidConflict: Amounts;
  unchanged: { count: number; cents: number; dueCents: number };
};
type Inspected = { preview: CutoffPreview; historical: Row[]; current: Row[] };

async function assertScope(client: Client, scope: Scope) {
  const {rowCount} = await client.query(
    "select 1 from organizations o join locations l on l.organization_id=o.id where o.id=$1 and l.id=$2 and o.slug=$3 and l.slug=$4",
    [scope.organizationId,scope.locationId,scope.organizationSlug,scope.locationSlug],
  );
  if(rowCount!==1) throw Error("Organização/unidade divergentes.");
}
async function inspect(client: Client, scope: LegacyCutoff, lock: boolean): Promise<Inspected> {
  if(!/^\d{4}-\d\d-\d\d$/.test(scope.dueFrom)||!/^\d{4}-\d\d-\d\d$/.test(scope.dueThrough)||scope.dueFrom>scope.dueThrough)
    throw Error("Recorte inválido.");
  await assertScope(client,scope);
  const {rows} = await client.query<Row>(`
    select e.id,e.command_id,e.command_item_id,e.occurred_date::text,e.commission_cents,e.due_cents,e.forecast_cents,
      e.entry_kind,e.legacy_paid_flag,e.is_legacy_import,e.status,e.payout_id,e.reference_entry_id,e.reason,e.updated_at,
      c.status command_status,c.financial_status,c.is_legacy_import legacy_command,
      m.mapping_count,m.fingerprint,m.legacy_id
    from commission_entries e
    join commands c on c.organization_id=e.organization_id and c.location_id=e.location_id and c.id=e.command_id
    left join lateral (
      select count(*)::int mapping_count,min(row_fingerprint) fingerprint,min(legacy_id) legacy_id
      from legacy_entity_mappings m where m.organization_id=e.organization_id and m.target_entity_id=e.id
        and m.source_system='appbeleza' and m.entity_type='commission_entry' and m.resolution_status='active'
    ) m on true
    where e.organization_id=$1 and e.location_id=$2 and e.status='legacy_pending_reconciliation'
    order by e.id ${lock ? "for update of e" : ""}
  `,[scope.organizationId,scope.locationId]);
  const futureHeld=rows.filter(r=>r.occurred_date>scope.dueThrough);
  const inScope=rows.filter(r=>r.occurred_date<=scope.dueThrough);
  const blocked=inScope.filter(r=>r.entry_kind!=="original" || !r.is_legacy_import || r.legacy_paid_flag!==false ||
    r.payout_id!==null || r.reference_entry_id!==null || r.due_cents!==0 || r.forecast_cents!==0 ||
    r.commission_cents<0 || r.command_status!=="closed" || r.financial_status==="refunded" || !r.legacy_command ||
    r.mapping_count!==1 || !r.fingerprint || !r.legacy_id);
  const blockedIds=new Set(blocked.map(r=>r.id));
  const historical=inScope.filter(r=>r.occurred_date<scope.dueFrom&&!blockedIds.has(r.id));
  const current=inScope.filter(r=>r.occurred_date>=scope.dueFrom&&!blockedIds.has(r.id));
  const conflict=await client.query<{count:number;cents:string}>(`
    select count(*)::int count,coalesce(sum(commission_cents),0)::text cents from commission_entries
    where organization_id=$1 and location_id=$2 and occurred_date between $3 and $4 and
      is_legacy_import and entry_kind='original' and (legacy_paid_flag=true or status='settled')
    `,[scope.organizationId,scope.locationId,scope.dueFrom,scope.dueThrough]);
  const unchanged=await client.query<{count:number;cents:string;due:string}>(`
    select count(*)::int count,coalesce(sum(commission_cents),0)::text cents,coalesce(sum(due_cents),0)::text due
    from commission_entries where organization_id=$1 and location_id=$2 and status<>'legacy_pending_reconciliation'
    `,[scope.organizationId,scope.locationId]);
  const conflicts={count:conflict.rows[0]!.count,cents:Number(conflict.rows[0]!.cents)};
  const preserved={count:unchanged.rows[0]!.count,cents:Number(unchanged.rows[0]!.cents),dueCents:Number(unchanged.rows[0]!.due)};
  return {historical,current,preview:{
    digest:digest({v:1,scope,rows,conflicts,preserved}),
    historical:amounts(historical),current:amounts(current),futureHeld:amounts(futureHeld),
    blocked:amounts(blocked),sourcePaidConflict:conflicts,unchanged:preserved,
  }};
}

export async function previewLegacyCutoff(client: Client, scope: LegacyCutoff): Promise<CutoffPreview> {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try { return (await inspect(client,scope,false)).preview; }
  finally { await client.query("ROLLBACK"); }
}

type Approved = {
  digest: string; declarationRef: string; backupSha256: string; backupRef: string;
  backupVerifiedAt: string; confirmation: "CLASSIFICAR_COMISSOES_LEGADAS";
};
export async function applyLegacyCutoff(client: Client, scope: LegacyCutoff, approved: Approved) {
  if(approved.confirmation!=="CLASSIFICAR_COMISSOES_LEGADAS"||!approved.declarationRef.trim()||
      !/^[a-f0-9]{64}$/.test(approved.digest)||!/^[a-f0-9]{64}$/.test(approved.backupSha256)||!approved.backupRef.trim())
    throw Error("Aprovação/backup/digest inválidos.");
  await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
  try {
    await assertScope(client,scope);
    await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))",["legacy-commission-cutoff:"+scope.organizationId+":"+scope.locationId]);
    const prior=await client.query("select 1 from audit_events where organization_id=$1 and location_id=$2 and action=$3 and target_id=$4 and outcome='succeeded'",[scope.organizationId,scope.locationId,BATCH_ACTION,approved.digest]);
    if(prior.rowCount===1){await client.query("COMMIT");return {status:"already_applied" as const,digest:approved.digest};}
    if(prior.rowCount!==0)throw Error("Mais de um comprovante do lote.");
    const p=await inspect(client,scope,true);
    if(p.preview.digest!==approved.digest)throw Error("Dados divergiram da prévia; nova revisão necessária.");
    if(p.preview.blocked.count||p.preview.sourcePaidConflict.count||(!p.preview.historical.count&&!p.preview.current.count))
      throw Error("Pendências/conflitos ou lote vazio; nenhuma alteração aplicada.");
    const now=new Date();
    for(const [rows,status,marker] of [[p.historical,"settled",DECLARED_SETTLED_REASON],[p.current,"due",DECLARED_DUE_REASON]] as const){
      if(!rows.length)continue;
      const ids=rows.map(r=>r.id);
      const update=await client.query(`
        update commission_entries set status=$4,due_cents=case when $4='due' then commission_cents else 0 end,
          forecast_cents=0, reason=case when reason is null or reason='' then $5 else $5||' Motivo original: '||reason end,updated_at=$6
        where organization_id=$1 and location_id=$2 and id=any($3::uuid[]) and status='legacy_pending_reconciliation'
          and is_legacy_import and entry_kind='original' and payout_id is null and legacy_paid_flag=false
        `,[scope.organizationId,scope.locationId,ids,status,marker,now]);
      if(update.rowCount!==rows.length)throw Error("Quantidade atualizada divergente.");
      const metadata=rows.map(r=>({
        id:r.id,meta:{batchDigest:approved.digest,declarationRef:approved.declarationRef,beforeStatus:r.status,
          afterStatus:status,beforeDueCents:r.due_cents,afterDueCents:status==="due"?r.commission_cents:0,
          originalCommissionCents:r.commission_cents,legacyPaidFlag:r.legacy_paid_flag,
          sourceFingerprint:r.fingerprint,sourceLegacyId:r.legacy_id,occurredDate:r.occurred_date,
          beforeReason:r.reason,beforeUpdatedAt:r.updated_at.toISOString(),noBankReconciliation:true,operator:"authorized_migration_cli"}
      }));
      const recorded=await client.query(`
        insert into audit_events(organization_id,location_id,action,target_type,target_id,outcome,metadata)
        select $1,$2,$3,'commission_entry',r.id,'succeeded',r.meta
        from jsonb_to_recordset($4::jsonb) as r(id text,meta jsonb)
        `,[scope.organizationId,scope.locationId,ACTION,JSON.stringify(metadata)]);
      if(recorded.rowCount!==rows.length)throw Error("Quantidade auditada divergente.");
      const reconciliation=await client.query<{count:number;cents:string;due:string;payouts:number}>(`
        select count(*)::int count,coalesce(sum(commission_cents),0)::text cents,
          coalesce(sum(due_cents),0)::text due,count(payout_id)::int payouts from commission_entries
        where organization_id=$1 and location_id=$2 and id=any($3::uuid[]) and status=$4 and legacy_paid_flag=false
        `,[scope.organizationId,scope.locationId,ids,status]);
      const check=reconciliation.rows[0]!;const expected=amounts(rows);
      if(check.count!==expected.count||Number(check.cents)!==expected.cents||Number(check.due)!==(status==="due"?expected.cents:0)||check.payouts!==0)
        throw Error("Reconciliação de valores/estado divergente.");
    }
    await client.query(`
      insert into audit_events(organization_id,location_id,action,target_type,target_id,outcome,metadata)
      values($1,$2,$3,'legacy_commission_cutoff',$4,'succeeded',$5::jsonb)
      `,[scope.organizationId,scope.locationId,BATCH_ACTION,approved.digest,JSON.stringify({
        declarationRef:approved.declarationRef,dueFrom:scope.dueFrom,dueThrough:scope.dueThrough,
        historicalCount:p.preview.historical.count,historicalCents:p.preview.historical.cents,
        currentCount:p.preview.current.count,currentCents:p.preview.current.cents,
        backupRef:approved.backupRef,backupSha256:approved.backupSha256,backupVerifiedAt:approved.backupVerifiedAt,
        targetFingerprint:scope.targetFingerprint,noBankReconciliation:true,operator:"authorized_migration_cli"
      })]);
    await client.query("COMMIT");
    return {status:"applied" as const,preview:p.preview};
  } catch(error) { await client.query("ROLLBACK"); throw error; }
}

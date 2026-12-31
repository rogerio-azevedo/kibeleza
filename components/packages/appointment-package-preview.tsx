"use client";

import {useRouter} from "next/navigation";
import {getAppointmentOperationalPackageAction,approvePackageAppointmentAction} from "@/app/actions/packages";
import {openCommandAction} from "@/app/actions/commands";
import type {PackageAppointmentOperational} from "@/modules/package-balances/operational-contract";
import { useState } from "react";
import { Package } from "lucide-react";
import type { AppointmentDTO } from "@/modules/appointments/schemas";
import {
  type AppointmentPackagePreview, formatPackageExpiry, PACKAGE_BALANCE_STATUS_LABELS,
} from "@/modules/package-balances/consultation-contract";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

export function appointmentPackageLabel(appt: Pick<AppointmentDTO, "legacyPackageRef"|"hasConsultivePackageBalance">) {
  return appt.legacyPackageRef ? "Pacote" : appt.hasConsultivePackageBalance ? "Saldo pacote" : null;
}

export function AppointmentPackageBadge({appt,compact=false}:{
  appt:Pick<AppointmentDTO,"id"|"legacyPackageRef"|"hasConsultivePackageBalance">;
  compact?:boolean;
}) {
  const label=appointmentPackageLabel(appt);
  if(!label)return null;
  const described=appt.legacyPackageRef?"Pacote referenciado no AppBeleza; resgate pendente de validação":"Saldo histórico de pacote do cliente; serviço e validade a conferir";
  return <span data-package-badge={appt.id} data-package-kind={appt.legacyPackageRef?"explicit-reference":"consultive-balance"}
    title={described} aria-label={described}
    className={cn("inline-flex shrink-0 items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold leading-none",
      appt.legacyPackageRef?"border-info-border bg-info-surface text-info":"border-warning-border bg-warning-surface text-warning")}>
    <Package className="h-2.5 w-2.5 shrink-0" aria-hidden="true"/>
    {compact?<span className="sr-only">{label}</span>:label}
  </span>;
}

export function AppointmentPackageConsultation({organizationSlug,locationSlug,appointmentId}:{
  organizationSlug:string;locationSlug:string;appointmentId:string;
}) {
  const router=useRouter();
  const [op,setOp]=useState<PackageAppointmentOperational|null>(null),[chosen,setChosen]=useState(""),[confirmed,setConfirmed]=useState(false);
  const [preview,setPreview]=useState<AppointmentPackagePreview|null>(null);
  const [selected,setSelected]=useState("");
  const [pending,setPending]=useState(false);
  const [error,setError]=useState("");
  async function consult(){
    setPending(true);setError("");setPreview(null);setSelected("");
    try{
      const res=await fetch(`/api/organizations/${encodeURIComponent(organizationSlug)}/locations/${encodeURIComponent(locationSlug)}/appointments/${encodeURIComponent(appointmentId)}/package-preview`,{cache:"no-store"});
      const data=await res.json();
      if(!res.ok)throw new Error(data.error?.message??"Não foi possível consultar os pacotes.");
      setPreview(data);
      const r=await getAppointmentOperationalPackageAction({organizationSlug,locationSlug,appointmentId});if(r.ok)setOp(r.data);
    }catch(error){setError(error instanceof Error?error.message:"Não foi possível consultar os pacotes.")}
    finally{setPending(false)}
  }
  const candidate=preview?.balances.find(b=>b.id===selected);
  async function approve(){
    if(!chosen||!confirmed)return;setPending(true);setError("");
    try{const r=await approvePackageAppointmentAction({organizationSlug,locationSlug,appointmentId,eligibilityId:chosen,confirmPendingAttendance:true});if(!r.ok){setError(r.error);return;}const next=await getAppointmentOperationalPackageAction({organizationSlug,locationSlug,appointmentId});if(next.ok)setOp(next.data);router.refresh();}finally{setPending(false);}
  }
  async function open(){
    if(!op?.approvalId)return;setPending(true);setError("");
    try{const r=await openCommandAction({organizationSlug,locationSlug,appointmentIds:[appointmentId],packageAppointmentApprovalId:op.approvalId,idempotencyKey:"pkg-appt:"+appointmentId});if(!r.ok||!r.command){setError(r.error??"Comanda não abriu.");return;}router.push(`/app/o/${organizationSlug}/u/${locationSlug}/comandas/${r.command.id}`);}finally{setPending(false);}
  }
  return <section className="space-y-2 border-t border-border/70 pt-2.5" aria-label="Pacote do atendimento">
    <Button type="button" variant="outline" size="sm" className="w-full" disabled={pending} onClick={()=>void consult()}>
      {pending?"Consultando…":"Consultar saldo de pacote"}
    </Button>
    {error?<Alert variant="destructive">{error}</Alert>:null}
    {preview?<div className="space-y-2">
      <p className="text-xs font-semibold">Serviço: {preview.serviceName}</p>
      {preview.hasLegacyReference?<p className="text-xs text-muted-foreground">Há referência de pacote na agenda anterior, mas ela não identifica com segurança uma venda ou serviço resgatável.</p>:<p className="text-xs text-muted-foreground">Os saldos abaixo pertencem ao cliente. Nenhum está vinculado a este atendimento.</p>}
      {preview.balances.length===0?<p className="text-sm">Nenhum saldo importado nesta unidade.</p>:
        <fieldset className="space-y-1">
          <legend className="text-xs font-medium">Selecione uma referência para conferir</legend>
          {preview.balances.map(b=><label key={b.id} className="flex items-start gap-2 rounded-md border p-2 text-xs">
            <input type="radio" name="package-candidate" checked={selected===b.id} onChange={()=>setSelected(b.id)} className="mt-1" />
            <div className="min-w-0 flex-1">
              <p className="font-medium break-words">{b.description}</p>
              <p>{b.remainingSessions} restantes · {b.usedSessions}/{b.totalSessions} utilizadas</p>
              <p>Validade: {formatPackageExpiry(b)}</p>
              <Badge variant={b.balanceStatus==="balance_recorded"?"secondary":"warning"}>{PACKAGE_BALANCE_STATUS_LABELS[b.balanceStatus]}</Badge>
            </div>
          </label>)}
        </fieldset>}
      {preview.truncated?<p className="text-xs text-muted-foreground">Até 100 de {preview.totalBalances} referências; confira o restante na ficha.</p>:null}
      {candidate?<Alert variant="info">
        {candidate.balanceStatus==="balance_recorded"?
          <>Simulação de 1 sessão, somente se a composição e o uso forem validados: {candidate.remainingSessions} → {candidate.remainingSessions-1} restantes.</>:
          <>Não é possível simular débito com o status &quot;{PACKAGE_BALANCE_STATUS_LABELS[candidate.balanceStatus]}&quot;.</>}
      </Alert>:null}
      {op?.enabled?<div className="space-y-2 border-t pt-2">
        {op.reason?<Alert variant="info">{op.reason}</Alert>:null}
        {op.canApprove&&op.options.length>0&&!op.approvalId?<><label className="block text-xs">Venda elegível<select className="min-h-10 w-full rounded-md border bg-card p-2 text-sm" aria-label="Venda elegível" value={chosen} onChange={e=>setChosen(e.target.value)}><option value="">Escolher saldo aprovado</option>{op.options.map(o=><option key={o.eligibilityId} value={o.eligibilityId}>{o.description} · {o.saleReference} · {Math.min(o.availableSessions,o.availableServiceSessions)} sessões</option>)}</select></label><label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} /> Confirmo que este atendimento ainda não foi realizado nem faturado na origem.</label><Button size="sm" disabled={pending||!chosen||!confirmed} onClick={()=>void approve()}>Autorizar atendimento</Button></>:null}
        {op.canOpen?<Button size="sm" className="w-full" disabled={pending} onClick={()=>void open()}>Abrir comanda com sessão aprovada</Button>:null}
      </div>:<p className="text-xs font-medium text-warning">Consulta somente. Composição e resgate não homologados; nenhum saldo, cobrança ou comissão foi alterado.</p>}
    </div>:null}
  </section>;
}

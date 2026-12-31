"use client";
import {useState,useTransition} from "react";
import {useRouter} from "next/navigation";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Alert} from "@/components/ui/alert";
import {Badge} from "@/components/ui/badge";
import {Card,CardContent,CardHeader,CardTitle} from "@/components/ui/card";
import {formatCurrencyCentsPtBr,parseMoneyReaisToCents} from "@/lib/money";
import {configurePackageSaleAction,previewPackageContractAction} from "@/app/actions/packages";
import type {PackageSetupInput} from "@/modules/package-balances/operational-contract";

type SetupData={id:string;description:string;saleReference:string;totalSessions:number;usedSessions:number;remainingSessions:number;saleValueCents:number|null;creditCents:number|null;expiryStatus:string;expiryDate:string|null;services:{id:string;name:string}[];allocation:{version:number;mode:string;netPaidCents:number;lines:Array<{serviceId:string;totalSessions:number;historicalUsedSessions:number;netPaidCents:number;commissionRateBps:number|null}>}|null};
type Line={serviceId:string;serviceUnits:string;sessionsPerRedemption:string;totalSessions:string;historicalUsedSessions:string;netPaid:string;rate:string};
const blank=():Line=>({serviceId:"",serviceUnits:"",sessionsPerRedemption:"",totalSessions:"",historicalUsedSessions:"",netPaid:"",rate:""});
const selectClass="min-h-10 w-full rounded-md border border-input bg-card px-2 text-sm";
function money(v:number|null){return v===null?"Não informado":formatCurrencyCentsPtBr(v);}
export function PackageSetupManager({organizationSlug,locationSlug,data}:{organizationSlug:string;locationSlug:string;data:SetupData}){
  const router=useRouter();
  const [lines,setLines]=useState<Line[]>([blank()]),[paid,setPaid]=useState(""),[expiry,setExpiry]=useState(""),[evidence,setEvidence]=useState(""),[feedback,setFeedback]=useState(""),[pending,startTransition]=useTransition();
  const [contract,setContract]=useState(false),[checkedDate,setCheckedDate]=useState(""),[why,setWhy]=useState(""),[digest,setDigest]=useState(""),[preview,setPreview]=useState("");
  const update=(idx:number,p:Partial<Line>)=>setLines(prev=>prev.map((l,i)=>i===idx?{...l,...p}:l));
  function submit(){
    setFeedback("");
    const int=(v:string)=>/^\d+$/.test(v)?Number(v):NaN;
    const parsed:PackageSetupInput["lines"]=lines.map(l=>({serviceId:l.serviceId,serviceUnits:int(l.serviceUnits),sessionsPerRedemption:int(l.sessionsPerRedemption),totalSessions:int(l.totalSessions),historicalUsedSessions:int(l.historicalUsedSessions),netPaidCents:parseMoneyReaisToCents(l.netPaid)??NaN,commissionRateBps:l.rate.trim()?Math.round(Number(l.rate.replace(",","."))*100):(contract?null:NaN)}));
    const cents=parseMoneyReaisToCents(paid);
    if(!cents||!expiry||evidence.trim().length<8||parsed.some(l=>!l.serviceId||Object.values(l).some(v=>typeof v==="number"&&!Number.isFinite(v)))){setFeedback("Preencha valores, quantidades, comissão, validade e evidência. Não presuma os dados.");return;}
    if(contract&&(!checkedDate||why.trim().length<8)){setFeedback("Informe data e motivo da conferência contratual.");return;}
    const input:PackageSetupInput={balanceId:data.id,mode:parsed.length===1?"homogeneous":"explicit_multiservice",confirmedNetPaidCents:cents,expiryPolicy:expiry as PackageSetupInput["expiryPolicy"],evidence,lines:parsed, ...(contract?{contract:{checkedDate,discrepancyReason:why,previewDigest:digest||"0".repeat(64)}}:{})};
    startTransition(async()=>{
      if(contract&&!digest){const p=await previewPackageContractAction({organizationSlug,locationSlug,input});if(!p.ok){setFeedback(p.error);return;}setDigest(p.data.previewDigest);setPreview(`Origem: ${p.data.source.totalSessions} contratadas, ${p.data.source.usedSessions} usadas, ${money(p.data.source.creditCents)} de crédito. Contrato: ${p.data.totals.totalSessions} contratadas, ${p.data.totals.usedSessions} usadas, ${p.data.totals.remainingSessions} restantes, ${money(p.data.totals.creditCents)} em valor alocado. Brindes sem política aprovada permanecem bloqueados. Sem nova cobrança.`);return;}
      const r=await configurePackageSaleAction({organizationSlug,locationSlug,input});
      if(!r.ok){setFeedback(r.error);setDigest("");setPreview("");return;}setDigest("");setPreview("");setFeedback(`Aprovação v${r.version} registrada, sem consumo ou receita.`);router.refresh();
    });
  }
  return <Card className="max-w-5xl">
    <CardHeader className="p-3"><CardTitle className="text-sm">Aprovar composição e valor pago · {data.description} · {data.saleReference}</CardTitle></CardHeader>
    <CardContent className="space-y-3 p-3 pt-0">
      <div className="flex flex-wrap gap-2 text-xs"><Badge>Contratadas {data.totalSessions}</Badge><Badge>Usadas {data.usedSessions}</Badge><Badge>Restantes {data.remainingSessions}</Badge><Badge variant="secondary">Venda: {money(data.saleValueCents)}</Badge><Badge variant="secondary">Crédito fonte: {money(data.creditCents)}</Badge></div>
      {data.allocation?<Alert variant="info">Versão {data.allocation.version} aprovada. {data.allocation.lines.map(l=>`${data.services.find(s=>s.id===l.serviceId)?.name??"Serviço"}: ${l.totalSessions} sessões · ${money(l.netPaidCents)} · ${l.commissionRateBps===null?"Comissão pendente":l.commissionRateBps/100+"%"}`).join("; ")}. Nova versão exige revisão e ausência de consumo.</Alert>:null}
      <label className="flex gap-2 items-center text-sm"><input type="checkbox" checked={contract} onChange={e=>{setContract(e.target.checked);setDigest("");setPreview("");}}/> Conferir posição real pelo contrato (inclui brindes)</label>
      {contract?<div className="space-y-2"><Alert variant="info">Informe quantidades realmente contratadas/usadas por serviço. Linha paga nesta política: 50%. Para o brinde de hidratação do pacote de escovas confirmado pela gestão, informe líquido R$ 0 e 0% de comissão. Outros brindes: comissão pendente até confirmação. A origem nunca será alterada.</Alert><label className="block text-xs font-medium">Data da conferência<Input type="date" value={checkedDate} onChange={e=>setCheckedDate(e.target.value)}/></label><label className="block text-xs font-medium">Motivo da diferença / conferência<Input value={why} onChange={e=>setWhy(e.target.value)} /></label></div>:null}
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-xs font-medium">Líquido efetivamente pago (R$)<Input aria-label="Líquido efetivamente pago" value={paid} onChange={e=>setPaid(e.target.value)} inputMode="decimal" placeholder="Confirme na origem"/></label>
        <label className="text-xs font-medium">Validade da venda<select aria-label="Validade da venda" className={selectClass} value={expiry} onChange={e=>setExpiry(e.target.value)}><option value="">Selecione...</option>{data.expiryStatus==="reported"?<option value="source_reported">Confirmar data {data.expiryDate}</option>:null}{data.expiryStatus==="not_reported"?<option value="explicit_no_expiry">Confirmar explicitamente sem validade</option>:null}</select></label>
      </div>
      {lines.map((l,i)=><div key={i} className="rounded-md border p-2 space-y-2"><div className="flex justify-between gap-2"><label className="text-xs font-medium flex-1">Serviço {i+1}<select aria-label={`Serviço ${i+1}`} className={selectClass} value={l.serviceId} onChange={e=>update(i,{serviceId:e.target.value})}><option value="">Selecione serviço</option>{data.services.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>{lines.length>1?<Button size="sm" variant="outline" onClick={()=>setLines(prev=>prev.filter((_,idx)=>idx!==i))}>Remover</Button>:null}</div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">{([
          ["serviceUnits","Unidades por uso"],["sessionsPerRedemption","Sessões por uso"],["totalSessions","Sessões vendidas"],["historicalUsedSessions","Sessões usadas"],["netPaid","Líquido alocado (R$)"],["rate","Comissão (%)"],
        ] as const).map(([k,label])=><label key={k} className="text-xs font-medium">{label}<Input aria-label={`${label} ${i+1}`} inputMode={k==="netPaid"||k==="rate"?"decimal":"numeric"} value={l[k]} onChange={e=>update(i,{[k]:e.target.value})}/></label>)}</div>
      </div>)}
      <Button variant="outline" size="sm" disabled={lines.length>=20} onClick={()=>setLines(p=>[...p,blank()])}>+ Serviço na composição</Button>
      <label className="block text-xs font-medium">Evidência da conferência de composição, pagamento, validade e comissão<Input aria-label="Evidência da aprovação" value={evidence} onChange={e=>setEvidence(e.target.value)} placeholder="Referência da conferência realizada pela gestão"/></label>
      {preview?<Alert variant="info">{preview} <Button variant="outline" size="sm" onClick={()=>{setDigest("");setPreview("");}}>Refazer prévia</Button></Alert>:null}
      {feedback?<Alert variant="info">{feedback}</Alert>:null}
      <Button disabled={pending||data.expiryStatus==="review_required"} onClick={submit}>{pending?"Validando...":contract&&!digest?"Conferir prévia":"Aprovar versão"}</Button>
      {data.expiryStatus==="review_required"?<p className="text-xs text-warning">Validade inconsistente. Resolva a origem antes de aprovar.</p>:null}
    </CardContent>
  </Card>;
}

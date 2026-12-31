"use client";
import {useState,useTransition} from "react";
import {useRouter} from "next/navigation";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Alert} from "@/components/ui/alert";
import {Badge} from "@/components/ui/badge";
import {Card,CardContent,CardHeader,CardTitle} from "@/components/ui/card";
import {formatCurrencyCentsPtBr,parseMoneyReaisToCents} from "@/lib/money";
import {configurePackageSaleAction} from "@/app/actions/packages";
import type {PackageSetupInput} from "@/modules/package-balances/operational-contract";

type SetupData={id:string;description:string;totalSessions:number;usedSessions:number;remainingSessions:number;saleValueCents:number|null;creditCents:number|null;expiryStatus:string;expiryDate:string|null;services:{id:string;name:string}[];allocation:{version:number;mode:string;netPaidCents:number;lines:Array<{serviceId:string;totalSessions:number;historicalUsedSessions:number;netPaidCents:number;commissionRateBps:number}>}|null};
type Line={serviceId:string;serviceUnits:string;sessionsPerRedemption:string;totalSessions:string;historicalUsedSessions:string;netPaid:string;rate:string};
const blank=():Line=>({serviceId:"",serviceUnits:"",sessionsPerRedemption:"",totalSessions:"",historicalUsedSessions:"",netPaid:"",rate:""});
const selectClass="min-h-10 w-full rounded-md border border-input bg-card px-2 text-sm";
function money(v:number|null){return v===null?"Não informado":formatCurrencyCentsPtBr(v);}
export function PackageSetupManager({organizationSlug,locationSlug,data}:{organizationSlug:string;locationSlug:string;data:SetupData}){
  const router=useRouter();
  const [lines,setLines]=useState<Line[]>([blank()]),[paid,setPaid]=useState(""),[expiry,setExpiry]=useState(""),[evidence,setEvidence]=useState(""),[feedback,setFeedback]=useState(""),[pending,startTransition]=useTransition();
  const update=(idx:number,p:Partial<Line>)=>setLines(prev=>prev.map((l,i)=>i===idx?{...l,...p}:l));
  function submit(){
    setFeedback("");
    const int=(v:string)=>/^\d+$/.test(v)?Number(v):NaN;
    const parsed:PackageSetupInput["lines"]=lines.map(l=>({serviceId:l.serviceId,serviceUnits:int(l.serviceUnits),sessionsPerRedemption:int(l.sessionsPerRedemption),totalSessions:int(l.totalSessions),historicalUsedSessions:int(l.historicalUsedSessions),netPaidCents:parseMoneyReaisToCents(l.netPaid)??NaN,commissionRateBps:l.rate.trim()?Math.round(Number(l.rate.replace(",","."))*100):NaN}));
    const cents=parseMoneyReaisToCents(paid);
    if(!cents||!expiry||evidence.trim().length<8||parsed.some(l=>!l.serviceId||Object.values(l).some(v=>typeof v==="number"&&!Number.isFinite(v)))){setFeedback("Preencha valores, quantidades, comissão, validade e evidência. Não presuma os dados.");return;}
    startTransition(async()=>{const r=await configurePackageSaleAction({organizationSlug,locationSlug,input:{balanceId:data.id,mode:parsed.length===1?"homogeneous":"explicit_multiservice",confirmedNetPaidCents:cents,expiryPolicy:expiry as PackageSetupInput["expiryPolicy"],evidence,lines:parsed}});
      if(!r.ok){setFeedback(r.error);return;}setFeedback(`Aprovação v${r.version} registrada, sem consumo ou receita.`);router.refresh();
    });
  }
  return <Card className="max-w-5xl">
    <CardHeader className="p-3"><CardTitle className="text-sm">Aprovar composição e valor pago · {data.description}</CardTitle></CardHeader>
    <CardContent className="space-y-3 p-3 pt-0">
      <div className="flex flex-wrap gap-2 text-xs"><Badge>Contratadas {data.totalSessions}</Badge><Badge>Usadas {data.usedSessions}</Badge><Badge>Restantes {data.remainingSessions}</Badge><Badge variant="secondary">Venda: {money(data.saleValueCents)}</Badge><Badge variant="secondary">Crédito fonte: {money(data.creditCents)}</Badge></div>
      {data.allocation?<Alert variant="info">Versão {data.allocation.version} aprovada. {data.allocation.lines.map(l=>`${data.services.find(s=>s.id===l.serviceId)?.name??"Serviço"}: ${l.totalSessions} sessões · ${money(l.netPaidCents)} · ${l.commissionRateBps/100}%`).join("; ")}. Nova versão exige revisão e ausência de consumo.</Alert>:null}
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
      {feedback?<Alert variant="info">{feedback}</Alert>:null}
      <Button disabled={pending||data.expiryStatus==="review_required"} onClick={submit}>{pending?"Validando...":"Aprovar versão"}</Button>
      {data.expiryStatus==="review_required"?<p className="text-xs text-warning">Validade inconsistente. Resolva a origem antes de aprovar.</p>:null}
    </CardContent>
  </Card>;
}

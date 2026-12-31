import Link from "next/link";
import { CalendarDays, ChevronDown } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatPriceCentsPtBr } from "@/lib/time-slots";
import type { OwnCommissionsDTO } from "@/modules/professional-portal/commissions";

const dateLabel=(date:string)=>date.split("-").reverse().join("/");
export function OwnCommissions({report,baseHref}:{report:OwnCommissionsDTO;baseHref:string}) {
  const period=report.period;
  const periodLabel=period==="current"?"Quinzena atual":period==="previous"?"Quinzena anterior":period==="day"?"Dia específico":"Intervalo personalizado";
  const windowQuery=new URLSearchParams({period});
  if(period==="day") windowQuery.set("date",report.startDate);
  if(period==="custom") {
    windowQuery.set("startDate",report.startDate);
    windowQuery.set("endDate",report.endDate);
  }
  function pageHref(page:number) {
    const query=new URLSearchParams(windowQuery);
    query.set("entryPage",String(page));
    return baseHref+"?"+query.toString();
  }
  return <section className="mx-auto max-w-3xl space-y-4">
    <h1 className="text-2xl font-semibold tracking-tight">Minhas comissões</h1>
    {!report.professionalName?<Card className="p-5"><p className="font-semibold">Cadastro profissional não vinculado</p><p className="text-sm text-muted-foreground mt-1">Solicite à gestão o vínculo ativo à unidade.</p></Card>:<>
    <Card className="p-2 space-y-2">
      <details className="group" open={report.warning!==null}>
        <summary className="list-none [&::-webkit-details-marker]:hidden cursor-pointer rounded-md border border-primary/50 bg-primary/5 p-3 flex items-center gap-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
          <CalendarDays aria-hidden="true" className="size-5 shrink-0 text-primary"/>
          <span className="flex-1 min-w-0">
            <span className="block text-xs font-medium text-muted-foreground">Filtro por competência dos atendimentos</span>
            <span className="block text-sm font-semibold text-foreground">{periodLabel} · {report.startDate===report.endDate?dateLabel(report.startDate):dateLabel(report.startDate)+" a "+dateLabel(report.endDate)}</span>
            <span className="block text-xs font-medium text-primary print:hidden">Toque para alterar o período</span>
          </span>
          <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-primary group-open:rotate-180 print:hidden"/>
        </summary>
        <div className="space-y-3 p-2 pt-3 print:hidden">
          <div className="flex gap-2">
            <Link prefetch={false} href={baseHref+"?period=current"} aria-current={period==="current"?"page":undefined} className={buttonVariants({variant:period==="current"?"primary":"outline",className:"flex-1"})}>Quinzena atual</Link>
            <Link prefetch={false} href={baseHref+"?period=previous"} aria-current={period==="previous"?"page":undefined} className={buttonVariants({variant:period==="previous"?"primary":"outline",className:"flex-1"})}>Anterior</Link>
          </div>
          <form action={baseHref} method="get" className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="period" value="day"/>
            <label className="flex-1 min-w-0 space-y-1" htmlFor="own-commission-day">
              <span className="block text-xs font-medium">Dia específico</span>
              <Input id="own-commission-day" type="date" name="date" required defaultValue={period==="day"?report.startDate:report.today} className="w-full min-w-0"/>
            </label>
            <Button type="submit" variant={period==="day"?"primary":"outline"}>Filtrar dia</Button>
          </form>
          <details open={period==="custom"} className="border-t pt-2">
            <summary className="cursor-pointer text-sm font-medium">Escolher intervalo</summary>
            <form action={baseHref} method="get" className="mt-3 space-y-2">
              <input type="hidden" name="period" value="custom"/>
              <div className="grid grid-cols-1 min-[420px]:grid-cols-2 gap-2">
                <label className="min-w-0 space-y-1" htmlFor="own-commission-start">
                  <span className="block text-xs font-medium">Data inicial</span>
                  <Input id="own-commission-start" type="date" name="startDate" required defaultValue={report.startDate} className="w-full min-w-0"/>
                </label>
                <label className="min-w-0 space-y-1" htmlFor="own-commission-end">
                  <span className="block text-xs font-medium">Data final</span>
                  <Input id="own-commission-end" type="date" name="endDate" required defaultValue={report.endDate} className="w-full min-w-0"/>
                </label>
              </div>
              <Button type="submit" className="w-full" variant={period==="custom"?"primary":"outline"}>Filtrar intervalo</Button>
            </form>
          </details>
        </div>
      </details>
      {period!=="current"?<Link prefetch={false} href={baseHref+"?period=current"} className={buttonVariants({variant:"outline",size:"sm",className:"w-full print:hidden"})}>Voltar à quinzena atual</Link>:null}
      {report.warning?<p role="alert" className="text-sm text-warning p-2">{report.warning}</p>:null}
    </Card>
    <div className="grid grid-cols-2 gap-2">
      <Card className="p-3"><p className="text-xs text-muted-foreground">{report.heldDue!==0?"A receber (bruto)":"A receber"}</p><p className="text-lg font-semibold tabular-nums break-words">{formatPriceCentsPtBr(report.due)}</p>{report.heldDue!==0?<p className="text-xs text-warning mt-1">Aguarda conferência dos abatimentos</p>:null}</Card>
      <Card className="p-3"><p className="text-xs text-muted-foreground">Já liquidado</p><p className="text-lg font-semibold tabular-nums break-words">{formatPriceCentsPtBr(report.settled)}</p>{report.declaredPaid!==0?<p className="text-xs text-muted-foreground mt-1">{formatPriceCentsPtBr(report.declaredPaid)} por declaração, sem conciliação bancária</p>:null}</Card>
      {report.legacy!==0?<Card className="p-3 col-span-2"><p className="text-xs text-muted-foreground">Histórico a conciliar · não é valor a pagar</p><p className="text-lg font-semibold tabular-nums">{formatPriceCentsPtBr(report.legacy)}</p></Card>:null}
      {(report.tipsDue!==0||report.tipsSettled!==0)&&<Card className="p-3 col-span-2"><p className="text-xs text-muted-foreground">Gorjetas a receber / liquidadas</p><p className="font-semibold">{formatPriceCentsPtBr(report.tipsDue)} / {formatPriceCentsPtBr(report.tipsSettled)}</p></Card>}
    </div>
    <div className="flex justify-between gap-2 items-center"><h2 className="font-semibold">Apurações reconhecidas</h2><p className="text-xs text-muted-foreground">{report.total}</p></div>
    {report.items.length===0?<Card className="p-5 text-sm text-muted-foreground text-center">Nenhuma comissão reconhecida neste período.</Card>:
      <ol className="space-y-2">{report.items.map((row,i)=><li key={i}><Card className="p-3 flex justify-between items-start gap-3">
        <div className="min-w-0"><p className="font-medium break-words">{row.service}</p><p className="text-xs text-muted-foreground">{dateLabel(row.date)}</p><Badge variant={row.category==="settled"||row.category==="declared_paid"?"success":row.category==="legacy"||row.category==="due_held"?"warning":"info"}>{row.category==="declared_paid"?"Quitado por declaração":row.category==="settled"?"Liquidado":row.category==="legacy"?"A conciliar":row.category==="due_held"?"Devida · abatimentos pendentes":"A receber"}</Badge></div>
        <p className="font-semibold shrink-0 tabular-nums">{formatPriceCentsPtBr(row.amount)}</p>
      </Card></li>)}</ol>}
    {report.pages>1&&<nav aria-label="Paginação das comissões" className="flex justify-between items-center gap-2">
      {report.page>1?<Link className={buttonVariants({variant:"outline"})} prefetch={false} href={pageHref(report.page-1)}>Anterior</Link>:<span/>}
      <span className="text-xs">{report.page} / {report.pages}</span>
      {report.page<report.pages?<Link className={buttonVariants({variant:"outline"})} prefetch={false} href={pageHref(report.page+1)}>Próxima</Link>:<span/>}
    </nav>}
    </>}
  </section>;
}

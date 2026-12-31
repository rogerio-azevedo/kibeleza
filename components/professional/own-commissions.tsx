import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { buttonVariants } from "@/components/ui/button";
import { formatPriceCentsPtBr } from "@/lib/time-slots";
import type { OwnCommissionsDTO } from "@/modules/professional-portal/commissions";

const dateLabel=(date:string)=>date.split("-").reverse().join("/");
export function OwnCommissions({report,baseHref}:{report:OwnCommissionsDTO;baseHref:string}) {
  const period=report.period==="previous"?"previous":"current";
  return <section className="mx-auto max-w-3xl space-y-4">
    <h1 className="text-2xl font-semibold tracking-tight">Minhas comissões</h1>
    {!report.professionalName?<Card className="p-5"><p className="font-semibold">Cadastro profissional não vinculado</p><p className="text-sm text-muted-foreground mt-1">Solicite à gestão o vínculo ativo à unidade.</p></Card>:<>
    <div className="flex gap-2">
      <Link prefetch={false} href={baseHref+"?period=current"} aria-current={period==="current"?"page":undefined} className={buttonVariants({variant:period==="current"?"primary":"outline",className:"flex-1"})}>Quinzena atual</Link>
      <Link prefetch={false} href={baseHref+"?period=previous"} aria-current={period==="previous"?"page":undefined} className={buttonVariants({variant:period==="previous"?"primary":"outline",className:"flex-1"})}>Anterior</Link>
    </div>
    <p className="text-sm text-muted-foreground">{dateLabel(report.startDate)} a {dateLabel(report.endDate)} · competência dos atendimentos</p>
    <div className="grid grid-cols-2 gap-2">
      <Card className="p-3"><p className="text-xs text-muted-foreground">{report.heldDue!==0?"A receber (bruto)":"A receber"}</p><p className="text-lg font-semibold tabular-nums break-words">{formatPriceCentsPtBr(report.due)}</p>{report.heldDue!==0?<p className="text-xs text-warning mt-1">Aguarda conferência dos abatimentos</p>:null}</Card>
      <Card className="p-3"><p className="text-xs text-muted-foreground">Já liquidado</p><p className="text-lg font-semibold tabular-nums break-words">{formatPriceCentsPtBr(report.settled)}</p>{report.declaredPaid!==0?<p className="text-xs text-muted-foreground mt-1">{formatPriceCentsPtBr(report.declaredPaid)} por declaração, sem conciliação bancária</p>:null}</Card>
      {report.legacy!==0?<Card className="p-3 col-span-2"><p className="text-xs text-muted-foreground">Histórico a conciliar · não é valor a pagar</p><p className="text-lg font-semibold tabular-nums">{formatPriceCentsPtBr(report.legacy)}</p></Card>:null}
      {(report.tipsDue!==0||report.tipsSettled!==0)&&<Card className="p-3 col-span-2"><p className="text-xs text-muted-foreground">Gorjetas a receber / liquidadas</p><p className="font-semibold">{formatPriceCentsPtBr(report.tipsDue)} / {formatPriceCentsPtBr(report.tipsSettled)}</p></Card>}
    </div>
    <div className="flex justify-between gap-2 items-center"><h2 className="font-semibold">Apurações reconhecidas</h2><p className="text-xs text-muted-foreground">{report.total}</p></div>
    {report.items.length===0?<Card className="p-5 text-sm text-muted-foreground text-center">Nenhuma comissão reconhecida nesta quinzena.</Card>:
      <ol className="space-y-2">{report.items.map((row,i)=><li key={i}><Card className="p-3 flex justify-between items-start gap-3">
        <div className="min-w-0"><p className="font-medium break-words">{row.service}</p><p className="text-xs text-muted-foreground">{dateLabel(row.date)}</p><Badge variant={row.category==="settled"||row.category==="declared_paid"?"success":row.category==="legacy"||row.category==="due_held"?"warning":"info"}>{row.category==="declared_paid"?"Quitado por declaração":row.category==="settled"?"Liquidado":row.category==="legacy"?"A conciliar":row.category==="due_held"?"Devida · abatimentos pendentes":"A receber"}</Badge></div>
        <p className="font-semibold shrink-0 tabular-nums">{formatPriceCentsPtBr(row.amount)}</p>
      </Card></li>)}</ol>}
    {report.pages>1&&<nav aria-label="Paginação das comissões" className="flex justify-between items-center gap-2">
      {report.page>1?<Link className={buttonVariants({variant:"outline"})} prefetch={false} href={baseHref+`?period=${period}&entryPage=${report.page-1}`}>Anterior</Link>:<span/>}
      <span className="text-xs">{report.page} / {report.pages}</span>
      {report.page<report.pages?<Link className={buttonVariants({variant:"outline"})} prefetch={false} href={baseHref+`?period=${period}&entryPage=${report.page+1}`}>Próxima</Link>:<span/>}
    </nav>}
    </>}
  </section>;
}

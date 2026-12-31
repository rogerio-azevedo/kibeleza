import { redirect } from "next/navigation";
import Link from "next/link";
import { Fragment, Suspense } from "react";
import { ArrowLeft, Search } from "lucide-react";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import { getDailyPackageDetail,listLegacyPackageCatalog,listUnitCustomerPackageBalances } from "@/modules/package-balances/service";
import { formatPackageExpiry, PACKAGE_BALANCE_STATUS_LABELS } from "@/modules/package-balances/consultation-contract";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableHeader, TableRow, TableHead, TableBody, TableCell } from "@/components/ui/table";
import {packageSaleReference} from "@/modules/package-balances/operational-contract";
import {PackageSetupManager} from "@/components/packages/package-setup-manager";
import {getPackageSetupData} from "@/modules/package-balances/operational-service";
import {packageRedemptionPilotEnabled} from "@/modules/package-balances/redemption-core";
import { formatCurrencyCentsPtBr } from "@/lib/money";
import { isDomainError } from "@/lib/errors";

export const instant=false;
export const metadata={title:"Pacotes dos clientes"};
type Props={
  params:Promise<{organizationSlug:string;locationSlug:string}>;
  searchParams:Promise<{tab?:string;q?:string;all?:string;page?:string;config?:string;detail?:string;historyPage?:string}>;
};
type Balance=Awaited<ReturnType<typeof listUnitCustomerPackageBalances>>["rows"][number];
const dateLabel=(raw:string|null)=>raw?.match(/^\d{2}\/\d{2}\/\d{4}/)?.[0]??"Data não informada";
function formatExpiry(row:Balance){return row.noExpiryConfirmed?"Sem vencimento confirmado":formatPackageExpiry(row);}
function BalanceStatus({row}:{row:Balance}){
  const status=row.balanceStatus;
  const label=row.remainingSessions<=0?"Sem sessões":row.noExpiryConfirmed?"Saldo registrado":PACKAGE_BALANCE_STATUS_LABELS[status];
  return <Badge variant={status==="expired"||(!row.noExpiryConfirmed&&status==="expiry_unconfirmed")?"warning":"secondary"} className="whitespace-normal">{label}</Badge>;
}
function SaleTable({rows,detailHref,canViewCustomer,base}:{rows:Balance[];detailHref:(id:string)=>string;canViewCustomer:boolean;base:string}){
  return <div className="rounded-lg border bg-card"><Table aria-label="Pacotes dos clientes" className="table-fixed lg:table-auto">
    <TableHeader><TableRow><TableHead className="w-[48%] lg:w-auto">Cliente / compra</TableHead><TableHead>Serviço</TableHead><TableHead className="lg:hidden">Sessões</TableHead><TableHead className="hidden lg:table-cell text-right">Contratadas</TableHead><TableHead className="hidden lg:table-cell text-right">Usadas</TableHead><TableHead className="hidden lg:table-cell text-right">Restantes</TableHead><TableHead className="hidden lg:table-cell">Validade / situação</TableHead></TableRow></TableHeader>
    <TableBody>{rows.map(row=>{
      const lines=row.lines?.length?row.lines:[{serviceId:"total",name:"Composição a conferir",kind:null,contracted:row.totalSessions,used:row.usedSessions,remaining:row.remainingSessions,approved:false}];
      return <Fragment key={row.id}>{lines.map((line,index)=><TableRow key={row.id+":"+line.serviceId} className={index===0?"border-t":""}>
        {index===0?<TableCell rowSpan={lines.length} className="align-top border-b break-words px-2 lg:px-3.5">
          {canViewCustomer?<Link className="font-semibold text-primary hover:underline" href={base+"/clientes/"+row.customerId}>{row.customerName}</Link>:<p className="font-semibold">{row.customerName}</p>}
          <p className="text-xs font-medium mt-1">{row.description}</p>
          <p className="text-xs text-muted-foreground">{dateLabel(row.soldAtRaw)} · #{row.id.slice(0,8)}</p>
          <div className="lg:hidden text-xs my-1"><p>{formatExpiry(row)}</p><BalanceStatus row={row}/></div>
          <Link className={buttonVariants({variant:"outline",size:"sm",className:"mt-1"})} href={detailHref(row.id)}>Detalhes</Link>
        </TableCell>:null}
        <TableCell className="break-words px-2 lg:px-3.5 text-xs sm:text-sm"><p className="font-medium">{line.name}</p>{line.kind?<span className="text-xs text-muted-foreground">{line.kind==="gift"?"Brinde":"Pago"}</span>:<span className="text-xs text-warning">Saldo da compra</span>}{line.kind&&!line.approved?<p className="text-xs text-warning">Uso a conferir</p>:null}</TableCell>
        <TableCell className="lg:hidden px-2 text-xs tabular-nums"><p className="font-semibold text-sm">{line.remaining} rest.</p><p className="text-muted-foreground">{line.used}/{line.contracted} usadas</p></TableCell>
        <TableCell className="hidden lg:table-cell text-right tabular-nums">{line.contracted}</TableCell><TableCell className="hidden lg:table-cell text-right tabular-nums">{line.used}</TableCell><TableCell className="hidden lg:table-cell text-right font-semibold tabular-nums">{line.remaining}</TableCell>
        {index===0?<TableCell rowSpan={lines.length} className="hidden lg:table-cell align-top border-b"><p className="text-xs mb-1">{formatExpiry(row)}</p><BalanceStatus row={row}/></TableCell>:null}
      </TableRow>)}</Fragment>;
    })}</TableBody></Table></div>;
}
async function Catalog({params,searchParams}:Props){
  const [{organizationSlug,locationSlug},sp]=await Promise.all([params,searchParams]);
  const base=`/app/o/${organizationSlug}/u/${locationSlug}`,href=base+"/pacotes";
  const actor=await getServerSession();
  if(!actor)redirect(`/entrar?retorno=${encodeURIComponent(href)}`);
  const scope=await checkLocationAccess({userId:actor.userId,organizationSlug,locationSlug,requiredPermission:"services:view"});
  if(!scope)return <AccessDeniedView title="Acesso negado aos pacotes"/>;
  const customerAccess=scope.permissions.includes("clients:view")&&scope.permissions.includes("operations:view");
  const sold=sp.tab==="vendidos"||(!sp.tab&&customerAccess);
  const canConfigure=packageRedemptionPilotEnabled(scope)&&scope.permissions.includes("services:manage")&&scope.roles.some(r=>r==="proprietario"||r==="gestor");
  const search=typeof sp.q==="string"?sp.q.trim().slice(0,100):"",remainingOnly=sp.all!=="1";
  function link(extra:Record<string,string>={}){
    const query=new URLSearchParams({tab:"vendidos",...(search?{q:search}:{}),...(!remainingOnly?{all:"1"}:{}),...(sp.page?{page:sp.page}:{}),...extra});
    return href+"?"+query.toString();
  }
  if(sold&&!customerAccess)return <AccessDeniedView title="Acesso negado" description="Seu perfil não pode consultar pacotes dos clientes nesta unidade."/>;
  const detailId=sold&&(sp.detail||sp.config);
  if(detailId){
    let detail:Awaited<ReturnType<typeof getDailyPackageDetail>>|null=null;
    try{detail=await getDailyPackageDetail({actor,organizationSlug,locationSlug,balanceId:detailId,historyPage:Number(sp.historyPage??"1")});}
    catch(error){if(!isDomainError(error)||error.code!=="NOT_FOUND")throw error;}
    if(!detail)return <div className="space-y-3"><Link href={link()} className={buttonVariants({variant:"outline",size:"sm"})}>Voltar</Link><p>Compra não localizada nesta unidade.</p></div>;
    const {row,history,audit}=detail;
    const config=sp.config&&canConfigure?await getPackageSetupData({actor,organizationSlug,locationSlug,balanceId:row.id}):null;
    const fmt=(d:Date)=>new Intl.DateTimeFormat("pt-BR",{timeZone:detail.timezone,dateStyle:"short",timeStyle:"short"}).format(d);
    return <div className="space-y-3">
      <Link href={link()} className={buttonVariants({variant:"outline",size:"sm"})}><ArrowLeft className="size-4"/> Pacotes dos clientes</Link>
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h1 className="text-xl font-semibold">{row.customerName}</h1><p className="text-sm text-muted-foreground">{row.description} · {dateLabel(row.soldAtRaw)}</p></div>{canConfigure&&!config?<Link className={buttonVariants({variant:"outline",size:"sm"})} href={link({config:row.id})}>Configurar compra</Link>:null}</div>
      <SaleTable rows={[row]} detailHref={()=>link({detail:row.id})} base={base} canViewCustomer={false}/>
      {config?<PackageSetupManager key={config.id} organizationSlug={organizationSlug} locationSlug={locationSlug} data={config}/>:null}
      <section className="space-y-2"><h2 className="font-semibold text-sm">Histórico de consumo</h2>
        <p className="text-xs text-muted-foreground">Os usos anteriores à migração integram o saldo inicial; os movimentos abaixo foram registrados no Ki Beleza.</p>
        {!history.length?<p className="text-sm text-muted-foreground">Nenhum movimento operacional nesta compra.</p>:<div className="rounded-lg border bg-card"><Table><TableHeader><TableRow><TableHead>Data / serviço</TableHead><TableHead>Movimento</TableHead><TableHead className="text-right">Sessões</TableHead></TableRow></TableHeader><TableBody>{history.map(event=><TableRow key={event.id}><TableCell><p className="font-medium break-words">{event.service}</p><p className="text-xs text-muted-foreground">{fmt(event.occurredAt)} · Comanda #{event.commandNumber}</p>{audit&&"reason" in event?<p className="text-xs">{event.reason}</p>:null}</TableCell><TableCell><Badge variant="secondary">{event.event==="redeem"?"Consumo":"Estorno"}</Badge></TableCell><TableCell className="text-right tabular-nums">{event.sessions}</TableCell></TableRow>)}</TableBody></Table></div>}
        {detail.pages>1?<nav className="flex justify-end gap-2 items-center text-xs">{detail.page>1?<Link href={link({detail:row.id,historyPage:String(detail.page-1)})}>Anterior</Link>:null}Página {detail.page} / {detail.pages}{detail.page<detail.pages?<Link href={link({detail:row.id,historyPage:String(detail.page+1)})}>Próxima</Link>:null}</nav>:null}
      </section>
      {audit?<details className="border rounded-lg p-3 bg-card"><summary className="cursor-pointer text-sm font-semibold">Origem e conferência da compra</summary><div className="text-xs space-y-2 mt-2"><p>{packageSaleReference(row)}</p>{audit.source?<p>Origem: {audit.source.total} contratadas, {audit.source.used} usadas, {audit.source.remaining} restantes · valor da venda {audit.source.salePaid===null?"não informado":formatCurrencyCentsPtBr(audit.source.salePaid)} · crédito {audit.source.credit===null?"não informado":formatCurrencyCentsPtBr(audit.source.credit)}</p>:null}{audit.allocation?<p>Versão {audit.allocation.version} · {fmt(audit.allocation.approvedAt)} · {audit.allocation.evidence}</p>:<p>Sem composição aprovada.</p>}{audit.opening?<p>Conferência {audit.opening.checkedDate} · {audit.opening.discrepancyReason}</p>:null}</div></details>:null}
    </div>;
  }
  const catalog=!sold?await listLegacyPackageCatalog({actor,organizationSlug,locationSlug}):[];
  const balances=sold?await listUnitCustomerPackageBalances({actor,organizationSlug,locationSlug,search,remainingOnly,activeOnly:remainingOnly,page:Number(sp.page??"1")}):null;
  return <div className="space-y-3">
    <h1 className="text-2xl font-semibold">{sold?"Pacotes dos clientes":"Catálogo de pacotes e combos"}</h1>
    <nav className="flex flex-wrap gap-2 border-b pb-2" aria-label="Pacotes">
      {customerAccess?<Link className={buttonVariants({variant:sold?"primary":"outline",size:"sm"})} href={href+"?tab=vendidos"} aria-current={sold?"page":undefined}>Pacotes dos clientes</Link>:null}
      <Link className={buttonVariants({variant:sold?"outline":"primary",size:"sm"})} href={href+"?tab=catalogo"} aria-current={!sold?"page":undefined}>Catálogo e combos</Link>
    </nav>
    {!sold?<section className="space-y-2"><p className="text-xs text-muted-foreground">Catálogo importado · novas vendas não disponíveis neste módulo.</p>
      <div className="rounded-lg border bg-card"><Table aria-label="Catálogo de pacotes e combos"><TableHeader><TableRow><TableHead>Descrição</TableHead><TableHead>Tipo</TableHead><TableHead className="text-right">Preço informado</TableHead><TableHead>Duração</TableHead></TableRow></TableHeader><TableBody>{catalog.map(row=><TableRow key={row.id}><TableCell className="font-medium">{row.description}</TableCell><TableCell>{row.kind==="package"?"Pacote":"Combo"}</TableCell><TableCell className="text-right whitespace-nowrap">{row.priceCents===null?"—":formatCurrencyCentsPtBr(row.priceCents)}</TableCell><TableCell>{row.durationMinutes===null?"—":row.durationMinutes+" min"}</TableCell></TableRow>)}</TableBody></Table>{!catalog.length?<p className="p-3 text-sm text-muted-foreground">Nenhum pacote ou combo encontrado.</p>:null}</div>
    </section>:balances?<section className="space-y-2" aria-label="Pacotes dos clientes">
      <form className="flex flex-wrap items-center gap-2" action={href} method="get">
        <input type="hidden" name="tab" value="vendidos" />
        <Input name="q" aria-label="Buscar cliente ou pacote" placeholder="Buscar cliente ou pacote" defaultValue={search} className="min-w-0 flex-1 sm:max-w-80" maxLength={100}/>
        <Button type="submit" size="sm"><Search className="size-4"/> Buscar</Button>
        <label className="inline-flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" name="all" value="1" defaultChecked={!remainingOnly}/> Incluir vencidos e sem saldo</label>
        {(search||!remainingOnly)?<Link className={buttonVariants({variant:"outline",size:"sm"})} href={href+"?tab=vendidos"}>Limpar</Link>:null}
      </form>
      <p className="text-xs text-muted-foreground">{balances.total} compra(s) · {remainingOnly?"Com saldo e não vencidas":"Todas, incluindo histórico"}</p>
      {balances.rows.length?<SaleTable rows={balances.rows} detailHref={id=>link({detail:id})} base={base} canViewCustomer={true}/>:<p className="text-sm text-muted-foreground p-4 border rounded-lg">Nenhum pacote encontrado.</p>}
      {balances.totalPages>1?<nav className="flex items-center justify-end gap-2 text-xs" aria-label="Paginação dos pacotes">{balances.page>1?<Link className={buttonVariants({variant:"outline",size:"sm"})} href={link({page:String(balances.page-1)})}>Anterior</Link>:null}Página {balances.page} de {balances.totalPages}{balances.page<balances.totalPages?<Link className={buttonVariants({variant:"outline",size:"sm"})} href={link({page:String(balances.page+1)})}>Próxima</Link>:null}</nav>:null}
    </section>:null}
  </div>;
}
export default function Page(props:Props){return <Suspense fallback={<Skeleton className="h-48 w-full"/>}><Catalog {...props}/></Suspense>}

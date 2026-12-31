import { redirect } from "next/navigation";
import Link from "next/link";
import { Suspense } from "react";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import { listLegacyPackageCatalog, listUnitCustomerPackageBalances } from "@/modules/package-balances/service";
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
export const instant=false;
export const metadata={title:"Pacotes e combos"};
type Props={
  params:Promise<{organizationSlug:string;locationSlug:string}>;
  searchParams:Promise<{tab?:string;q?:string;all?:string;page?:string;config?:string}>;
};
async function Catalog({params,searchParams}:Props){
  const [{organizationSlug,locationSlug},sp]=await Promise.all([params,searchParams]);
  const base=`/app/o/${organizationSlug}/u/${locationSlug}`;
  const actor=await getServerSession();
  if(!actor) redirect(`/entrar?retorno=${encodeURIComponent(base+"/pacotes")}`);
  const scope=await checkLocationAccess({userId:actor.userId,organizationSlug,locationSlug,requiredPermission:"services:view"});
  if(!scope) return <AccessDeniedView title="Acesso negado ao catálogo" description="Seu perfil não pode consultar os serviços desta unidade."/>;
  const customerAccess=scope.permissions.includes("clients:view")&&scope.permissions.includes("operations:view");
  const sold=sp.tab==="vendidos";
  const canConfigure=packageRedemptionPilotEnabled(scope)&&scope.permissions.includes("services:manage")&&scope.roles.some(r=>r==="proprietario"||r==="gestor");
  const config=sold&&canConfigure&&sp.config?await getPackageSetupData({actor,organizationSlug,locationSlug,balanceId:sp.config}):null;
  if(sold&&!customerAccess)return <AccessDeniedView title="Acesso negado" description="Seu perfil não pode consultar pacotes dos clientes nesta unidade."/>;
  const catalog=!sold?await listLegacyPackageCatalog({actor,organizationSlug,locationSlug}):[];
  const search=(sp.q??"").trim().slice(0,100),remainingOnly=sp.all!=="1";
  const balances=sold?await listUnitCustomerPackageBalances({actor,organizationSlug,locationSlug,search,remainingOnly,page:Number(sp.page??"1")}):null;
  function pageLink(page:number){
    const query=new URLSearchParams({tab:"vendidos",page:String(page)});
    if(search)query.set("q",search);
    if(!remainingOnly)query.set("all","1");
    return base+"/pacotes?"+query.toString();
  }
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><h1 className="text-2xl font-semibold">Pacotes e combos</h1><Badge variant="secondary">{canConfigure?"Piloto de gestão":"Consulta histórica"}</Badge></div>
    <nav className="flex flex-wrap gap-2 border-b pb-2" aria-label="Pacotes e combos">
      <Link className={buttonVariants({variant:sold?"outline":"primary",size:"sm"})} href={base+"/pacotes"} aria-current={!sold?"page":undefined}>Catálogo</Link>
      {customerAccess?<Link className={buttonVariants({variant:sold?"primary":"outline",size:"sm"})} href={base+"/pacotes?tab=vendidos"} aria-current={sold?"page":undefined}>Pacotes dos clientes</Link>:null}
    </nav>
    {!sold?<section aria-label="Catálogo legado" className="space-y-2">
      <p className="text-xs text-muted-foreground">Venda e resgate ainda indisponíveis.</p>
      {catalog.length===0?<p className="text-sm text-muted-foreground">Nenhum pacote ou combo legado importado nesta unidade.</p>:
        <div className="rounded-lg border bg-card">
          <Table aria-label="Catálogo de pacotes e combos"><TableHeader><TableRow><TableHead>Descrição</TableHead><TableHead>Tipo</TableHead><TableHead className="text-right">Preço informado</TableHead><TableHead>Duração</TableHead></TableRow></TableHeader>
            <TableBody>{catalog.map(row=><TableRow key={row.id}><TableCell className="font-medium">{row.description}</TableCell><TableCell>{row.kind==="package"?"Pacote":"Combo"}</TableCell><TableCell className="text-right whitespace-nowrap">{row.priceCents===null?"—":formatCurrencyCentsPtBr(row.priceCents)}{row.totalPriceCents!==null&&row.totalPriceCents!==row.priceCents?<span className="block text-xs text-muted-foreground">Total: {formatCurrencyCentsPtBr(row.totalPriceCents)}</span>:null}</TableCell><TableCell>{row.durationMinutes===null?"—":`${row.durationMinutes} min`}</TableCell></TableRow>)}</TableBody>
          </Table>
        </div>}
    </section>:balances?<section aria-label="Pacotes dos clientes" className="space-y-2">
      <form className="flex flex-wrap items-center gap-2" action={base+"/pacotes"} method="get">
        <input type="hidden" name="tab" value="vendidos" />
        <Input name="q" aria-label="Buscar cliente ou pacote" placeholder="Buscar cliente ou pacote" defaultValue={search} className="w-full sm:max-w-64" maxLength={100}/>
        <label className="inline-flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" name="all" value="1" defaultChecked={!remainingOnly}/> Incluir sem saldo</label>
        <Button type="submit" size="sm">Buscar</Button>
        {(search||!remainingOnly)?<Link className={buttonVariants({variant:"outline",size:"sm"})} href={base+"/pacotes?tab=vendidos"}>Limpar</Link>:null}
      </form>
      <p className="text-xs text-muted-foreground">{balances.total} venda(s) registrada(s) · {remainingOnly?"Somente com sessão restante":"Todas"} · saldo disponível de sessões.</p>
      {config?<PackageSetupManager key={config.id} organizationSlug={organizationSlug} locationSlug={locationSlug} data={config}/>:null}
      {balances.rows.length===0?<p className="text-sm text-muted-foreground">Nenhum pacote encontrado.</p>:
        <div className="rounded-lg border bg-card"><Table aria-label="Pacotes vendidos" className="table-fixed md:table-auto"><TableHeader><TableRow>
          <TableHead className="w-[49%] md:w-auto">Cliente / pacote</TableHead>
          <TableHead className="md:hidden">Sessões / validade</TableHead>
          <TableHead className="hidden md:table-cell text-right">Contratadas</TableHead>
          <TableHead className="hidden md:table-cell text-right">Usadas</TableHead>
          <TableHead className="hidden md:table-cell text-right">Disponíveis</TableHead>
          <TableHead className="hidden md:table-cell">Validade / status</TableHead>
        </TableRow></TableHeader>
          <TableBody>{balances.rows.map(row=><TableRow key={row.id}>
            <TableCell className="align-top break-words"><Link className="inline-block min-h-8 font-medium text-primary hover:underline" href={`${base}/clientes/${row.customerId}`}>{row.customerName}</Link><p className="text-xs text-muted-foreground break-words">{row.description}</p>{canConfigure?<p className="text-xs text-muted-foreground">{packageSaleReference(row)}</p>:null}{canConfigure?<Link className={buttonVariants({variant:"outline",size:"sm",className:"mt-1"})} href={base+`/pacotes?tab=vendidos&config=${row.id}`}>Configurar</Link>:null}</TableCell>
            <TableCell className="md:hidden align-top text-xs">
              <p className="font-semibold tabular-nums">{row.remainingSessions} disponíveis</p>
              <p className="tabular-nums text-muted-foreground">{row.usedSessions}/{row.totalSessions} usadas</p>
              <p className="mt-1">{formatPackageExpiry(row)}</p>
              <Badge className="whitespace-normal" variant={row.balanceStatus==="balance_recorded"?"secondary":"warning"}>{PACKAGE_BALANCE_STATUS_LABELS[row.balanceStatus]}</Badge>
            </TableCell>
            <TableCell className="hidden md:table-cell text-right tabular-nums">{row.totalSessions}</TableCell>
            <TableCell className="hidden md:table-cell text-right tabular-nums">{row.usedSessions}</TableCell>
            <TableCell className="hidden md:table-cell text-right font-semibold tabular-nums">{row.remainingSessions}</TableCell>
            <TableCell className="hidden md:table-cell"><p className="whitespace-nowrap">{formatPackageExpiry(row)}</p><Badge variant={row.balanceStatus==="balance_recorded"?"secondary":"warning"}>{PACKAGE_BALANCE_STATUS_LABELS[row.balanceStatus]}</Badge></TableCell>
          </TableRow>)}</TableBody>
        </Table></div>}
      {balances.totalPages>1?<nav className="flex items-center justify-end gap-2 text-xs" aria-label="Paginação dos pacotes">
        {balances.page>1?<Link className={buttonVariants({variant:"outline",size:"sm"})} href={pageLink(balances.page-1)}>Anterior</Link>:null}
        Página {balances.page} de {balances.totalPages}
        {balances.page<balances.totalPages?<Link className={buttonVariants({variant:"outline",size:"sm"})} href={pageLink(balances.page+1)}>Próxima</Link>:null}
      </nav>:null}
    </section>:null}
  </div>;
}
export default function Page(props:Props){return <Suspense fallback={<Skeleton className="h-48 w-full"/>}><Catalog {...props}/></Suspense>}

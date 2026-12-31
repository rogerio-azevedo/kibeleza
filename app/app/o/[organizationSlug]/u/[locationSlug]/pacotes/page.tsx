import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import { listLegacyPackageCatalog } from "@/modules/package-balances/service";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { formatCurrencyCentsPtBr } from "@/lib/money";
export const instant=false;
export const metadata={title:"Pacotes e combos legados"};
type Props={params:Promise<{organizationSlug:string;locationSlug:string}>};
async function Catalog({params}:Props){
  const {organizationSlug,locationSlug}=await params;
  const actor=await getServerSession();
  if(!actor) redirect(`/entrar?retorno=${encodeURIComponent(`/app/o/${organizationSlug}/u/${locationSlug}/pacotes`)}`);
  const scope=await checkLocationAccess({userId:actor.userId,organizationSlug,locationSlug,requiredPermission:"services:view"});
  if(!scope) return <AccessDeniedView title="Acesso negado ao catálogo" description="Seu perfil não pode consultar os serviços desta unidade."/>;
  const catalog=await listLegacyPackageCatalog({actor,organizationSlug,locationSlug});
  return <div className="space-y-4">
    <h1 className="text-2xl font-semibold">Pacotes e combos</h1>
    <p className="text-sm text-muted-foreground">Catálogo de referência do sistema anterior. Venda e resgate bloqueados até a gestão confirmar serviços, regras e valores aplicáveis. Consulte o saldo individual na ficha do cliente.</p>
    {catalog.length===0?<p className="text-sm text-muted-foreground">Nenhum pacote ou combo legado importado nesta unidade.</p>:<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{catalog.map(row=><article key={row.id} className="space-y-2 rounded-xl border bg-card p-4">
      <p className="text-xs font-medium text-muted-foreground">{row.kind==="package"?"Pacote":"Combo"} • Referência histórica</p>
      <h2 className="font-semibold">{row.description}</h2>
      <p className="text-sm">Preço informado: {row.priceCents===null?"Não informado":formatCurrencyCentsPtBr(row.priceCents)}</p>
      {row.totalPriceCents!==null&&<p className="text-sm">Valor total informado: {formatCurrencyCentsPtBr(row.totalPriceCents)}</p>}
      {row.durationMinutes!==null&&<p className="text-sm">Duração: {row.durationMinutes} min</p>}
    </article>)}</div>}
  </div>;
}
export default function Page(props:Props){return <Suspense fallback={<Skeleton className="h-48 w-full"/>}><Catalog {...props}/></Suspense>}

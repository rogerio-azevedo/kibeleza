import { formatCurrencyCentsPtBr } from "@/lib/money";
import type { listCustomerPackageBalances } from "@/modules/package-balances/service";

export function CustomerPackageBalances({balances}:{balances:Awaited<ReturnType<typeof listCustomerPackageBalances>>}){
  return <section className="space-y-3 rounded-xl border bg-card p-4" aria-label="Pacotes legados">
    <h2 className="text-lg font-semibold">Pacotes e sessões</h2>
    <p className="text-sm text-muted-foreground">Saldos trazidos do sistema anterior nesta unidade. Não são novas vendas nem créditos de pagamento. Resgate indisponível até validar a composição e as regras dos pacotes.</p>
    {balances.length===0?<p className="text-sm text-muted-foreground">Nenhum pacote legado nesta unidade.</p>:
      <div className="grid gap-3 sm:grid-cols-2">{balances.map(b=><article className="space-y-2 rounded-lg border p-3" key={b.id}>
        <h3 className="font-medium">{b.description}</h3>
        <p className="text-lg font-semibold">{b.remainingSessions} {b.remainingSessions===1?"sessão restante":"sessões restantes"}</p>
        <p className="text-sm text-muted-foreground">{b.usedSessions} utilizadas de {b.totalSessions} contratadas</p>
        <p className="text-sm">Crédito informado na origem: {b.creditCents===null?"Não informado":formatCurrencyCentsPtBr(b.creditCents)}</p>
        <p className="text-sm">Validade: {b.expiryDate?b.expiryDate.split("-").reverse().join("/"):"Não informada"}{b.expiryStatus==="review_required"?" — conferir com a gestão":""}</p>
        {b.expiryStatus==="not_reported"&&<p className="text-xs text-muted-foreground">Não significa validade ilimitada.</p>}
      </article>)}</div>
    }
  </section>;
}

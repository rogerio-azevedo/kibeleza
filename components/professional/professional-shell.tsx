import Link from "next/link";
import type { ReactNode } from "react";
import { CalendarDays, UserRound, Percent } from "lucide-react";
import { BrandMark } from "@/components/ui/brand-mark";
import { LogoutButton } from "@/components/shell/logout-button";
import { buttonVariants } from "@/components/ui/button";

export function ProfessionalShell({organizationName, locationName, unitBase, multipleContexts, canViewCommissions, children}: {
  organizationName:string; locationName:string; unitBase:string; multipleContexts:boolean; canViewCommissions:boolean; children:ReactNode;
}) {
  return <div className="min-h-dvh bg-background">
    <header className="border-b border-border bg-card">
      <div className="mx-auto max-w-3xl px-4 sm:px-6 py-3 flex items-center justify-between gap-2">
        <BrandMark subtitle="Área profissional"/>
        <LogoutButton/>
      </div>
      <div className="mx-auto max-w-3xl px-4 sm:px-6 pb-3 flex items-center justify-between gap-2">
        <div className="min-w-0"><p className="font-semibold text-sm break-words">{organizationName}</p><p className="text-xs text-muted-foreground break-words">{locationName}</p></div>
        {multipleContexts && <Link prefetch={false} href="/app/contextos" className={buttonVariants({variant:"outline",size:"sm"})}>Trocar unidade</Link>}
      </div>
    </header>
    <nav aria-label="Área profissional" className="border-b border-border bg-card">
      <div className="mx-auto max-w-3xl px-4 sm:px-6 flex flex-wrap gap-1 py-1">
        <Link prefetch={false} href={unitBase+"/agenda"} className={buttonVariants({variant:"ghost",size:"md"})}><CalendarDays className="size-4" aria-hidden="true"/> Minha agenda</Link>
        {canViewCommissions && <Link prefetch={false} href={unitBase+"/comissoes"} className={buttonVariants({variant:"ghost",size:"md"})}><Percent className="size-4" aria-hidden="true"/> Comissões</Link>}
        <Link prefetch={false} href="/app/conta" className={buttonVariants({variant:"ghost",size:"md"})}><UserRound className="size-4" aria-hidden="true"/> Minha conta</Link>
      </div>
    </nav>
    <main className="mx-auto max-w-3xl p-4 sm:p-6">{children}</main>
  </div>;
}

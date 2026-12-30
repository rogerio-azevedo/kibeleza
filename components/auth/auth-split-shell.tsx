import { Building2, KeyRound, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { BrandMark } from "@/components/ui/brand-mark";
import { BRAND } from "@/lib/brand";

export function AuthSplitShell({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <div className="min-h-screen bg-background grid lg:grid-cols-12">
      <aside className="hidden lg:flex lg:col-span-5 xl:col-span-5 flex-col justify-between bg-primary text-primary-foreground p-10 xl:p-12">
        <div className="space-y-8">
          <div className="inline-flex items-center gap-3">
            <span
              aria-hidden="true"
              className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-primary-foreground/12 border border-primary-foreground/20"
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
              >
                <path
                  d="M12 3.5C7.30558 3.5 3.5 7.30558 3.5 12C3.5 16.6944 7.30558 20.5 12 20.5C14.35 20.5 16.47 19.55 18.01 18.01"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
                <path
                  d="M15.2 15.2L20.2 20.2"
                  stroke="#D9B69A"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                />
                <circle cx="12" cy="12" r="3" fill="#D9B69A" />
              </svg>
            </span>
            <div>
              <p className="text-lg font-semibold tracking-tight">{BRAND.name}</p>
              <p className="text-xs text-primary-foreground/75">
                Operação diária de salão
              </p>
            </div>
          </div>

          <div className="space-y-3 pt-4">
            <h1 className="text-3xl font-semibold tracking-tight leading-tight">
              Rotina organizada com acesso sob medida para cada unidade.
            </h1>
            <p className="text-sm text-primary-foreground/85 leading-relaxed max-w-md">
              Uma única conta segura para operar seu salão e alternar entre
              unidades autorizadas com clareza e rastreabilidade.
            </p>
          </div>

          <ul className="space-y-4 pt-2 text-sm">
            <li className="flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-accent text-accent-foreground">
                <Building2 className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <p className="font-medium">Contexto por organização e unidade</p>
                <p className="text-xs text-primary-foreground/80 leading-relaxed">
                  Visualize sempre em qual unidade está atuando antes de fazer
                  qualquer operação.
                </p>
              </div>
            </li>
            <li className="flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-accent text-accent-foreground">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <p className="font-medium">Permissões verificadas no servidor</p>
                <p className="text-xs text-primary-foreground/80 leading-relaxed">
                  Cada função enxerga e executa apenas o que foi concedido para
                  sua unidade.
                </p>
              </div>
            </li>
            <li className="flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-accent text-accent-foreground">
                <KeyRound className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <p className="font-medium">Acesso controlado por convite</p>
                <p className="text-xs text-primary-foreground/80 leading-relaxed">
                  Sem cadastro público irrestrito; sessões persistidas podem ser
                  revogadas a qualquer momento.
                </p>
              </div>
            </li>
          </ul>
        </div>

        <p className="text-xs text-primary-foreground/70">
          {BRAND.name} · Ambiente operacional em português (pt-BR)
        </p>
      </aside>

      <main className="lg:col-span-7 xl:col-span-7 flex flex-col justify-center px-4 py-8 sm:px-8 lg:px-12">
        <div className="mx-auto w-full max-w-md space-y-6">
          <div className="lg:hidden">
            <BrandMark />
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}

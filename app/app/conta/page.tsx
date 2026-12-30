import { ArrowLeft, Mail, ShieldCheck, User } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { SessionsManager } from "@/components/access/sessions-manager";
import { LogoutButton } from "@/components/shell/logout-button";
import { Badge } from "@/components/ui/badge";
import { BrandMark } from "@/components/ui/brand-mark";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { PageShellSkeleton } from "@/components/ui/loading-skeletons";
import {
  getServerSession,
  listActiveUserSessions,
} from "@/modules/auth/session";
import { listAuthorizedContextsForUser } from "@/modules/contexts/service";

export const metadata: Metadata = {
  title: "Minha conta e sessões",
};

async function AccountContent() {
  const actor = await getServerSession();
  if (!actor) {
    redirect("/entrar?retorno=/app/conta");
  }

  const [sessions, contexts] = await Promise.all([
    listActiveUserSessions(actor),
    listAuthorizedContextsForUser(actor.userId),
  ]);

  const backHref =
    contexts.resolution.kind === "none" ? "/app" : contexts.resolution.href;

  return (
    <div className="min-h-screen bg-background px-4 py-8 sm:px-6">
      <div className="mx-auto w-full max-w-4xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
          <BrandMark />
          <div className="flex items-center gap-2">
            <Link
              href={backHref}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Voltar ao trabalho
            </Link>
            <LogoutButton variant="outline" size="sm" label="Sair" />
          </div>
        </header>

        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Minha conta e sessões
          </h1>
          <p className="text-sm text-muted-foreground">
            Identidade única de login separada dos vínculos operacionais por
            unidade.
          </p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Dados da identidade</CardTitle>
            <CardDescription>
              Esta conta dá acesso apenas aos contextos expressamente concedidos
              para o seu e-mail.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-3">
            <div className="rounded-[10px] border border-border bg-muted/50 p-3.5 space-y-1">
              <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                <User className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                Nome
              </p>
              <p className="text-sm font-semibold text-foreground">
                {actor.name}
              </p>
            </div>
            <div className="rounded-[10px] border border-border bg-muted/50 p-3.5 space-y-1">
              <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                <Mail className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                E-mail canônico
              </p>
              <p className="text-sm font-semibold text-foreground break-all">
                {actor.email}
              </p>
            </div>
            <div className="rounded-[10px] border border-border bg-muted/50 p-3.5 space-y-1">
              <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                <ShieldCheck
                  className="h-3.5 w-3.5 text-primary"
                  aria-hidden="true"
                />
                Situação da conta
              </p>
              <div>
                <Badge variant="success">Ativa</Badge>
              </div>
            </div>
          </CardContent>
        </Card>

        <SessionsManager sessions={sessions} />
      </div>
    </div>
  );
}

export default function AccountPage() {
  return (
    <Suspense fallback={<PageShellSkeleton />}>
      <AccountContent />
    </Suspense>
  );
}

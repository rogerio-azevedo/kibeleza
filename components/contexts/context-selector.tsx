import {
  ArrowRight,
  Building2,
  Clock,
  KeyRound,
  MapPin,
  Shield,
} from "lucide-react";
import Link from "next/link";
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
import { ROLE_LABELS } from "@/modules/authorization/permissions";
import type { AuthorizedContextsDTO } from "@/modules/contexts/service";

export function ContextSelectorView({
  user,
  contexts,
}: {
  user: { name: string; email: string };
  contexts: AuthorizedContextsDTO;
}) {
  return (
    <div className="min-h-screen bg-background px-4 py-8 sm:px-6">
      <div className="mx-auto w-full max-w-4xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
          <BrandMark />
          <div className="flex items-center gap-2">
            <Link
              href="/app/conta"
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <KeyRound className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Minha conta</span>
            </Link>
            <LogoutButton variant="outline" size="sm" label="Sair" />
          </div>
        </header>

        <div className="space-y-1.5">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
            Escolha o contexto de trabalho
          </h1>
          <p className="text-sm text-muted-foreground">
            Conectado como{" "}
            <strong className="font-medium text-foreground">{user.name}</strong>{" "}
            ({user.email}). Selecione a unidade ou organização em que deseja
            atuar agora.
          </p>
        </div>

        {contexts.isPlatformSuperadmin && contexts.platformAdminHref ? (
          <section aria-labelledby="plataforma-heading" className="space-y-3">
            <h2
              id="plataforma-heading"
              className="text-sm font-semibold uppercase tracking-wider text-muted-foreground"
            >
              Administração global da plataforma
            </h2>
            <Card className="border-primary/35">
              <CardHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="default">Superadmin global</Badge>
                </div>
                <CardTitle className="flex items-center gap-2 text-lg pt-1">
                  <Shield
                    className="h-4 w-4 shrink-0 text-primary"
                    aria-hidden="true"
                  />
                  <span>Administração da plataforma</span>
                </CardTitle>
                <CardDescription>
                  Escopo separado dos salões: cadastro de empresas, unidade
                  inicial, suspensão/reativação e convites de proprietário.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Link
                  href={contexts.platformAdminHref}
                  className={buttonVariants({
                    variant: "primary",
                    className: "w-full sm:w-auto justify-between",
                  })}
                >
                  <span>Abrir painel da plataforma</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </CardContent>
            </Card>
          </section>
        ) : null}

        {contexts.locations.length > 0 ? (
          <section aria-labelledby="unidades-heading" className="space-y-3">
            <h2
              id="unidades-heading"
              className="text-sm font-semibold uppercase tracking-wider text-muted-foreground"
            >
              Unidades autorizadas ({contexts.locations.length})
            </h2>
            <div className="grid gap-4 sm:grid-cols-2">
              {contexts.locations.map((ctx) => (
                <Card
                  key={ctx.membershipId}
                  className="flex flex-col justify-between transition-colors hover:border-primary/50"
                >
                  <CardHeader>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <p className="text-xs font-medium text-muted-foreground truncate">
                          {ctx.organizationName}
                        </p>
                        <CardTitle className="flex items-center gap-2 text-lg">
                          <MapPin
                            className="h-4 w-4 shrink-0 text-primary"
                            aria-hidden="true"
                          />
                          <span className="truncate">{ctx.locationName}</span>
                        </CardTitle>
                      </div>
                    </div>
                    <CardDescription className="flex flex-wrap items-center gap-2 pt-1">
                      <span className="inline-flex items-center gap-1 text-xs">
                        <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                        {ctx.locationTimezone}
                      </span>
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="flex flex-wrap gap-1.5">
                      {ctx.roles.map((role) => (
                        <Badge key={role} variant="accent">
                          {ROLE_LABELS[role]}
                        </Badge>
                      ))}
                    </div>
                    <Link
                      href={ctx.href}
                      className={buttonVariants({
                        variant: "primary",
                        className: "w-full justify-between",
                      })}
                    >
                      <span>Abrir unidade</span>
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </Link>
                  </CardContent>
                </Card>
              ))}
            </div>
          </section>
        ) : null}

        {contexts.organizations.length > 0 ? (
          <section aria-labelledby="organizacoes-heading" className="space-y-3">
            <h2
              id="organizacoes-heading"
              className="text-sm font-semibold uppercase tracking-wider text-muted-foreground"
            >
              Visão organizacional ({contexts.organizations.length})
            </h2>
            <div className="grid gap-4 sm:grid-cols-2">
              {contexts.organizations.map((org) => (
                <Card
                  key={org.membershipId}
                  className="flex flex-col justify-between"
                >
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-lg">
                      <Building2
                        className="h-4 w-4 shrink-0 text-primary"
                        aria-hidden="true"
                      />
                      <span className="truncate">{org.organizationName}</span>
                    </CardTitle>
                    <CardDescription>
                      Administração da organização, visão das unidades e trilha
                      de auditoria.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="flex flex-wrap gap-1.5">
                      {org.roles.map((role) => (
                        <Badge key={role} variant="secondary">
                          {ROLE_LABELS[role]}
                        </Badge>
                      ))}
                    </div>
                    <Link
                      href={org.href}
                      className={buttonVariants({
                        variant: "outline",
                        className: "w-full justify-between",
                      })}
                    >
                      <span>Abrir visão da organização</span>
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </Link>
                  </CardContent>
                </Card>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}

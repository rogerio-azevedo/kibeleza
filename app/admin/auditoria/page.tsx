import { Activity, CheckCircle2 } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTimePtBr } from "@/lib/format";
import { getServerSession } from "@/modules/auth/session";
import { checkPlatformSuperadmin } from "@/modules/platform/authz";
import { listPlatformAuditEvents } from "@/modules/platform/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Auditoria global",
};

const platformAuditActionLabels: Record<string, string> = {
  "platform.superadmin.bootstrapped": "Bootstrap de superadmin executado",
  "platform.superadmin.revoked": "Acesso de superadmin revogado",
  "platform.organization.provisioned": "Salão provisionado pela plataforma",
  "platform.organization.status_changed": "Situação de salão alterada",
  "platform.owner_invitation.reissued": "Convite de proprietário emitido/reenviado",
  "platform.owner_invitation.revoked": "Convite de proprietário revogado",
  "platform.authz.denied": "Tentativa não autorizada no painel global",
  "invitation.accepted": "Convite aceito",
  "bootstrap.completed": "Bootstrap inicial de empresa concluído",
};

const platformTargetLabels: Record<string, string> = {
  platform_admin: "administração global",
  organization: "salão",
  invitation: "convite",
};

const outcomeBadge: Record<
  "succeeded" | "allowed" | "denied" | "failed",
  { label: string; variant: "success" | "info" | "destructive" | "warning" }
> = {
  succeeded: { label: "Concluído", variant: "success" },
  allowed: { label: "Permitido", variant: "info" },
  denied: { label: "Negado", variant: "destructive" },
  failed: { label: "Falha", variant: "warning" },
};

async function PlatformAuditContent() {
  const actor = await getServerSession();
  if (!actor) {
    redirect("/entrar?retorno=/admin/auditoria");
  }

  const adminScope = await checkPlatformSuperadmin({
    userId: actor.userId,
    auditDenied: true,
    targetPath: "/admin/auditoria",
  });

  if (!adminScope) {
    return <AccessDeniedView title="Acesso restrito à plataforma" />;
  }

  const events = await listPlatformAuditEvents(actor, 50);

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
          Auditoria global da plataforma
        </h1>
        <p className="text-sm text-muted-foreground">
          Registros de governança (concessões, revogações, cadastro/suspensão de
          salões e tentativas bloqueadas) sem senhas, tokens ou PII excessiva.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-primary" aria-hidden="true" />
            Eventos registrados ({events.length})
          </CardTitle>
          <CardDescription>
            Exibe os últimos 50 eventos de governança da plataforma.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {events.length === 0 ? (
            <EmptyState
              icon={<CheckCircle2 className="h-5 w-5" aria-hidden="true" />}
              title="Sem eventos registrados"
              description="Eventos de governança da plataforma aparecerão aqui."
            />
          ) : (
            <div className="divide-y divide-border">
              {events.map((event) => {
                const outcome = outcomeBadge[event.outcome];
                return (
                  <div
                    key={event.id}
                    className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-foreground">
                          {platformAuditActionLabels[event.action] ??
                            event.action}
                        </span>
                        <Badge variant={outcome.variant}>
                          {outcome.label}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Alvo:{" "}
                        {platformTargetLabels[event.targetType] ?? "plataforma"}
                      </p>
                    </div>
                    <span className="text-xs text-muted-foreground shrink-0">
                      {formatDateTimePtBr(event.createdAt)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function PlatformAuditPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-9 w-64" />
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <PlatformAuditContent />
    </Suspense>
  );
}

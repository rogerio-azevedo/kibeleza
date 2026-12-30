"use client";

import { CheckCircle2, Laptop, ShieldOff } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  revokeOtherSessionsAction,
  revokeSessionAction,
} from "@/app/actions/auth";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import { formatDateTimePtBr } from "@/lib/format";
import type { UserSessionDTO } from "@/modules/auth/session";

export function SessionsManager({
  sessions,
}: {
  sessions: UserSessionDTO[];
}) {
  const router = useRouter();
  const [feedback, setFeedback] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);
  const [sessionToRevoke, setSessionToRevoke] = useState<UserSessionDTO | null>(
    null,
  );
  const [confirmOthersOpen, setConfirmOthersOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  const otherSessionsCount = sessions.filter((s) => !s.isCurrent).length;

  function handleConfirmRevokeOne() {
    if (!sessionToRevoke) return;
    startTransition(async () => {
      const result = await revokeSessionAction(sessionToRevoke.id);
      setSessionToRevoke(null);
      if (result.ok) {
        if (result.revokedCurrent) {
          // Recarga completa após revogar a sessão atual para limpar estado em memória de Activity.
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.href = "/entrar";
          return;
        }
        setFeedback({
          kind: "success",
          text: "Sessão encerrada com sucesso.",
        });
        router.refresh();
      } else {
        setFeedback({ kind: "error", text: result.error });
      }
    });
  }

  function handleConfirmRevokeOthers() {
    startTransition(async () => {
      const result = await revokeOtherSessionsAction();
      setConfirmOthersOpen(false);
      if (result.ok) {
        setFeedback({
          kind: "success",
          text:
            result.revokedCount > 0
              ? `${result.revokedCount} outra(s) sessão(ões) encerrada(s).`
              : "Nenhuma outra sessão ativa para encerrar.",
        });
        router.refresh();
      } else {
        setFeedback({ kind: "error", text: result.error });
      }
    });
  }

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <CardTitle>Sessões ativas ({sessions.length})</CardTitle>
          <CardDescription>
            Todas as sessões ficam persistidas no banco de dados e podem ser
            revogadas individualmente a qualquer momento.
          </CardDescription>
        </div>
        {otherSessionsCount > 0 ? (
          <Button
            variant="outline"
            size="sm"
            className="text-destructive border-destructive-border hover:bg-destructive-surface"
            onClick={() => setConfirmOthersOpen(true)}
          >
            <ShieldOff className="h-3.5 w-3.5" aria-hidden="true" />
            Encerrar outras sessões ({otherSessionsCount})
          </Button>
        ) : null}
      </CardHeader>

      <CardContent className="space-y-4">
        {feedback ? (
          <Alert
            variant={feedback.kind === "success" ? "success" : "destructive"}
          >
            {feedback.text}
          </Alert>
        ) : null}

        <div className="divide-y divide-border">
          {sessions.map((item) => (
            <div
              key={item.id}
              className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Laptop
                    className="h-4 w-4 text-primary shrink-0"
                    aria-hidden="true"
                  />
                  <span className="text-sm font-medium text-foreground">
                    {item.isCurrent ? "Sessão atual" : "Outro dispositivo"}
                  </span>
                  {item.isCurrent ? (
                    <Badge variant="success">
                      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                      Ativa agora
                    </Badge>
                  ) : null}
                </div>
                <p className="text-xs text-muted-foreground">
                  Iniciada em {formatDateTimePtBr(item.createdAt)} · Expira em{" "}
                  {formatDateTimePtBr(item.expiresAt)}
                </p>
                {item.userAgent ? (
                  <p className="text-xs text-muted-foreground truncate max-w-xl">
                    {item.userAgent}
                  </p>
                ) : null}
              </div>

              <Button
                variant="outline"
                size="sm"
                className="text-destructive border-destructive-border hover:bg-destructive-surface self-start sm:self-center"
                onClick={() => setSessionToRevoke(item)}
              >
                {item.isCurrent ? "Encerrar esta sessão" : "Revogar sessão"}
              </Button>
            </div>
          ))}
        </div>
      </CardContent>

      <ConfirmDialog
        open={sessionToRevoke !== null}
        onOpenChange={(open) => {
          if (!open) setSessionToRevoke(null);
        }}
        title={
          sessionToRevoke?.isCurrent
            ? "Encerrar sessão atual"
            : "Revogar sessão ativa"
        }
        description={
          sessionToRevoke?.isCurrent
            ? "Você será desconectado deste navegador e precisará entrar novamente."
            : "A sessão selecionada será invalidada imediatamente na próxima requisição."
        }
        confirmLabel="Confirmar revogação"
        destructive
        pending={pending}
        onConfirm={handleConfirmRevokeOne}
      />

      <ConfirmDialog
        open={confirmOthersOpen}
        onOpenChange={setConfirmOthersOpen}
        title="Encerrar todas as outras sessões"
        description="Apenas a sessão atual permanecerá conectada. Todas as demais sessões serão revogadas imediatamente."
        confirmLabel="Encerrar outras sessões"
        destructive
        pending={pending}
        onConfirm={handleConfirmRevokeOthers}
      />
    </Card>
  );
}

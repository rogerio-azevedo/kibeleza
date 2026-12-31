"use client";

import { AlertTriangle, CheckCircle2, Lock } from "lucide-react";
import { useState, useTransition } from "react";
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
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { formatDateTimePtBr } from "@/lib/format";
import type { PersonRegistrationPendingDTO } from "@/modules/people/pendings-schemas";

/**
 * Etiqueta laranja acessível (contraste > 6:1) exibida em listagens e fichas
 * para cadastros com pendência explícita de correção, sem alterar o nome real.
 */
export function PendingCorrectionBadge({
  count = 1,
  className,
}: {
  count?: number;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border border-[#D97724] bg-[#FFF2E2] px-2.5 py-0.5 text-xs font-semibold leading-5 text-[#9A3E00] whitespace-nowrap",
        className,
      )}
    >
      <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>
        {count > 1 ? `Corrigir cadastro (${count})` : "Corrigir cadastro"}
      </span>
    </span>
  );
}

export function RegistrationPendingsPanel({
  openPendings,
  resolvedPendings,
  canManage,
  onResolvePending,
}: {
  openPendings: PersonRegistrationPendingDTO[];
  resolvedPendings: PersonRegistrationPendingDTO[];
  canManage: boolean;
  onResolvePending: (params: {
    pendingId: string;
    resolutionNotes: string;
  }) => Promise<{ ok: boolean; error?: string }>;
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [notesById, setNotesById] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  if (openPendings.length === 0 && resolvedPendings.length === 0) {
    return null;
  }

  function handleSubmitResolution(pendingId: string) {
    const notes = (notesById[pendingId] ?? "").trim();
    if (notes.length < 5) {
      setFeedback({
        type: "error",
        message:
          "Informe uma justificativa de pelo menos 5 caracteres para confirmar a revisão.",
      });
      return;
    }

    setFeedback(null);
    setResolvingId(pendingId);
    startTransition(async () => {
      const result = await onResolvePending({
        pendingId,
        resolutionNotes: notes,
      });
      setResolvingId(null);
      if (!result.ok) {
        setFeedback({
          type: "error",
          message:
            result.error ?? "Não foi possível registrar a resolução agora.",
        });
        return;
      }
      setExpandedId(null);
      setNotesById((prev) => ({ ...prev, [pendingId]: "" }));
      setFeedback({
        type: "success",
        message: "Pendência cadastral marcada como resolvida com auditoria.",
      });
    });
  }

  return (
    <Card
      className={cn(
        openPendings.length > 0
          ? "border-[#D97724]/70 bg-[#FFF8F0]"
          : "border-border bg-card",
      )}
    >
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2 text-base text-foreground">
              {openPendings.length > 0 ? (
                <>
                  <AlertTriangle
                    className="h-4 w-4 text-[#B44B00] shrink-0"
                    aria-hidden="true"
                  />
                  <span>Pendências para corrigir neste cadastro</span>
                </>
              ) : (
                <>
                  <CheckCircle2
                    className="h-4 w-4 text-success shrink-0"
                    aria-hidden="true"
                  />
                  <span>Histórico de pendências cadastrais resolvidas</span>
                </>
              )}
            </CardTitle>
            <CardDescription>
              {openPendings.length > 0
                ? "Os motivos abaixo foram sinalizados na migração. Ao corrigir e salvar os dados no formulário, as pendências de campo são concluídas automaticamente."
                : "Todas as pendências sinalizadas anteriormente para este cadastro já foram revisadas e resolvidas."}
            </CardDescription>
          </div>
          {openPendings.length > 0 ? (
            <PendingCorrectionBadge count={openPendings.length} />
          ) : (
            <Badge variant="success">Cadastro conferido</Badge>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        {feedback ? (
          <Alert
            variant={feedback.type === "success" ? "success" : "destructive"}
          >
            {feedback.message}
          </Alert>
        ) : null}

        {openPendings.length > 0 ? (
          <ul className="space-y-2.5">
            {openPendings.map((item) => {
              const isExpanded = expandedId === item.id;
              const isResolving = resolvingId === item.id;
              return (
                <li
                  key={item.id}
                  className="rounded-[10px] border border-[#E6B27B] bg-card p-3.5 space-y-2"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-semibold text-foreground">
                          {item.reasonLabel}
                        </p>
                        {item.legacyId ? (
                          <Badge variant="outline">
                            ID legado {item.legacyId}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="text-xs text-foreground/90 leading-relaxed">
                        {item.description}
                      </p>
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        {item.guidance}
                      </p>
                    </div>

                    {item.requiresPhoneFixBeforeResolve ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[#D97724]/60 bg-[#FFF2E2] px-2.5 py-1 text-[11px] font-medium text-[#9A3E00]">
                        <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                        Exige salvar celular válido
                      </span>
                    ) : canManage ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isResolving}
                        onClick={() =>
                          setExpandedId(isExpanded ? null : item.id)
                        }
                      >
                        {isExpanded ? "Cancelar" : "Confirmar revisão"}
                      </Button>
                    ) : null}
                  </div>

                  {isExpanded && !item.requiresPhoneFixBeforeResolve ? (
                    <div className="flex flex-col gap-2 border-t border-border pt-2.5 sm:flex-row sm:items-center">
                      <Input
                        id={`pending-resolution-notes-${item.id}`}
                        name={`resolutionNotes_${item.id}`}
                        type="text"
                        placeholder="Justificativa da conferência (ex.: CPF conferido com a cliente na recepção)..."
                        value={notesById[item.id] ?? ""}
                        onChange={(e) =>
                          setNotesById((prev) => ({
                            ...prev,
                            [item.id]: e.target.value,
                          }))
                        }
                        disabled={isResolving}
                        className="flex-1"
                        aria-label={`Justificativa para resolver ${item.reasonLabel}`}
                      />
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={isResolving}
                        onClick={() => handleSubmitResolution(item.id)}
                      >
                        {isResolving ? "Registrando..." : "Marcar resolvida"}
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}

        {resolvedPendings.length > 0 ? (
          <details className="rounded-[10px] border border-border bg-card px-3.5 py-2.5">
            <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
              Ver pendências resolvidas ({resolvedPendings.length})
            </summary>
            <ul className="mt-2.5 space-y-2 border-t border-border pt-2.5">
              {resolvedPendings.map((item) => (
                <li key={item.id} className="text-xs space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">
                      {item.reasonLabel}
                    </span>
                    <Badge variant="success">Resolvida</Badge>
                    {item.resolvedAt ? (
                      <span className="text-muted-foreground">
                        em {formatDateTimePtBr(item.resolvedAt)}
                        {item.resolvedByName
                          ? ` por ${item.resolvedByName}`
                          : ""}
                      </span>
                    ) : null}
                  </div>
                  {item.resolutionNotes ? (
                    <p className="text-muted-foreground">
                      {item.resolutionNotes}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </CardContent>
    </Card>
  );
}

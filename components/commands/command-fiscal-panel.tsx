"use client";

import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  RefreshCw,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import {
  regenerateFiscalPdfAction,
  reprocessFiscalDocumentAction,
} from "@/app/actions/fiscal";
import { triggerFiscalNotificationsPoll } from "@/components/fiscal/fiscal-toast-center";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { CommandFinancialStatus, CommandStatus } from "@/db/schema/commands";
import type { FiscalArtifactKind, FiscalOfficialStatus } from "@/db/schema/fiscal";
import { formatCurrencyCentsPtBr } from "@/lib/money";
import type { CommandFiscalStatusDTO } from "@/modules/fiscal/operations-service";
import {
  FISCAL_DOCUMENT_TYPE_LABELS,
  FISCAL_OFFICIAL_STATUS_LABELS,
  FISCAL_PROCESSING_STATUS_LABELS,
  type FiscalDocumentSummaryDTO,
} from "@/modules/fiscal/schemas";

function officialBadgeVariant(
  status: FiscalOfficialStatus,
): "success" | "destructive" | "warning" | "info" | "outline" {
  switch (status) {
    case "authorized":
      return "success";
    case "rejected_fixable":
    case "rejected_final":
      return "destructive";
    case "cancellation_requested":
    case "cancelled":
      return "warning";
    case "pending":
      return "info";
    default:
      return "outline";
  }
}

function pdfArtifactKindForDoc(doc: FiscalDocumentSummaryDTO): FiscalArtifactKind {
  if (doc.documentType === "nfse") return "danfse_pdf";
  if (doc.documentType === "nfce_65") return "danfe_nfce_65_pdf";
  return "danfe_55_pdf";
}

/**
 * Painel fiscal embutido na tela da Comanda (04G.5):
 * - Mostra um chip/cartão separado por documento (NFS-e, NFC-e 65, NF-e 55).
 * - Atualiza automaticamente via polling curto com backoff enquanto houver pendência,
 *   sobrevivendo a reload e sem travar a recepção.
 */
export function CommandFiscalPanel({
  organizationSlug,
  locationSlug,
  commandId,
  commandStatus,
  financialStatus,
  initialFiscalStatus,
}: {
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  commandStatus: CommandStatus;
  financialStatus: CommandFinancialStatus;
  initialFiscalStatus: CommandFiscalStatusDTO;
}) {
  const [polledState, setPolledState] = useState<{
    baseProp: CommandFiscalStatusDTO;
    documents: FiscalDocumentSummaryDTO[];
    hasPending: boolean;
  } | null>(null);

  const documents =
    polledState && polledState.baseProp === initialFiscalStatus
      ? polledState.documents
      : initialFiscalStatus.documents;
  const hasPending =
    polledState && polledState.baseProp === initialFiscalStatus
      ? polledState.hasPending
      : initialFiscalStatus.hasPending;

  const [actionMessage, setActionMessage] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [pending, startTransition] = useTransition();
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stepRef = useRef(0);

  const unitBase = `/app/o/${organizationSlug}/u/${locationSlug}`;
  const apiBase = `/api/organizations/${organizationSlug}/locations/${locationSlug}/fiscal`;

  useEffect(() => {
    let cancelled = false;

    async function fetchCommandDocs() {
      if (cancelled) return;
      if (
        typeof document !== "undefined" &&
        document.visibilityState !== "visible"
      ) {
        return;
      }
      try {
        const res = await fetch(
          `${apiBase}/notifications?commandId=${encodeURIComponent(commandId)}`,
          { cache: "no-store" },
        );
        if (!res.ok || cancelled) return;
        const payload = (await res.json()) as {
          commandDocuments?: FiscalDocumentSummaryDTO[] | null;
        };
        if (Array.isArray(payload.commandDocuments) && !cancelled) {
          const stillPending = payload.commandDocuments.some(
            (d) =>
              [
                "queued",
                "processing",
                "awaiting_authority",
                "retry_scheduled",
                "reconciliation_required",
              ].includes(d.processingStatus) ||
              (d.officialStatus === "authorized" && d.pdfStatus === "pending"),
          );
          setPolledState({
            baseProp: initialFiscalStatus,
            documents: payload.commandDocuments,
            hasPending: stillPending,
          });
          if (stillPending) {
            const delays = [1600, 2400, 3500, 5000];
            const delay =
              delays[Math.min(stepRef.current, delays.length - 1)] ?? 5000;
            stepRef.current += 1;
            pollTimerRef.current = setTimeout(() => {
              void fetchCommandDocs();
            }, delay);
          } else {
            stepRef.current = 0;
          }
        }
      } catch {
        // Rede temporariamente indisponível
      }
    }

    if (hasPending) {
      stepRef.current = 0;
      pollTimerRef.current = setTimeout(() => {
        void fetchCommandDocs();
      }, 1400);
    }

    const onPoll = () => {
      stepRef.current = 0;
      void fetchCommandDocs();
    };
    window.addEventListener("kibeleza:fiscal-poll", onPoll);
    return () => {
      cancelled = true;
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
      window.removeEventListener("kibeleza:fiscal-poll", onPoll);
    };
  }, [apiBase, commandId, hasPending, initialFiscalStatus]);

  if (commandStatus !== "closed" && documents.length === 0) {
    return null;
  }

  const authorizedCount = documents.filter(
    (d) => d.officialStatus === "authorized",
  ).length;
  const rejectedCount = documents.filter(
    (d) =>
      d.officialStatus === "rejected_fixable" ||
      d.officialStatus === "rejected_final",
  ).length;
  const isPartial =
    documents.length >= 2 && authorizedCount > 0 && rejectedCount > 0;

  function handleReprocess(docId: string) {
    setActionMessage(null);
    startTransition(async () => {
      const res = await reprocessFiscalDocumentAction({
        organizationSlug,
        locationSlug,
        documentId: docId,
      });
      if (!res.ok) {
        setActionMessage({ type: "error", text: res.error });
        return;
      }
      setActionMessage({
        type: "success",
        text: "Reprocessamento fiscal enfileirado sem alterar caixa, estoque ou comissões.",
      });
      setPolledState({
        baseProp: initialFiscalStatus,
        documents,
        hasPending: true,
      });
      triggerFiscalNotificationsPoll();
    });
  }

  function handleRegeneratePdf(docId: string) {
    setActionMessage(null);
    startTransition(async () => {
      const res = await regenerateFiscalPdfAction({
        organizationSlug,
        locationSlug,
        documentId: docId,
      });
      if (!res.ok) {
        setActionMessage({ type: "error", text: res.error });
        return;
      }
      setActionMessage({
        type: "success",
        text: "PDF auxiliar regenerado sem reenviar o documento à autoridade fiscal.",
      });
      triggerFiscalNotificationsPoll();
    });
  }

  return (
    <Card>
      <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <FileText className="h-4 w-4 text-primary" aria-hidden="true" />
            Documentos fiscais da comanda
          </CardTitle>
          <CardDescription>
            {documents.length === 0
              ? "Nenhum documento fiscal enfileirado para esta comanda (emissão fiscal desativada ou sem itens faturáveis)."
              : `${documents.length} documento(s) vinculado(s) · ${authorizedCount} autorizado(s)${rejectedCount > 0 ? ` · ${rejectedCount} com pendência` : ""}`}
          </CardDescription>
        </div>
        {initialFiscalStatus.canViewFiscalCenter ? (
          <Link
            href={`${unitBase}/fiscal`}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Central fiscal
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        ) : null}
      </CardHeader>

      <CardContent className="space-y-3">
        {actionMessage ? (
          <Alert
            variant={actionMessage.type === "error" ? "destructive" : "success"}
          >
            {actionMessage.text}
          </Alert>
        ) : null}

        {isPartial ? (
          <Alert variant="warning">
            Resultado fiscal parcial ({authorizedCount}/{documents.length}):{" "}
            {authorizedCount} documento(s) autorizado(s) e {rejectedCount} com
            pendência. Corrija e reprocesse somente o documento pendente sem
            duplicar a venda.
          </Alert>
        ) : null}

        {financialStatus === "refunded" && authorizedCount > 0 ? (
          <Alert variant="warning">
            Comanda estornada financeiramente: os documentos fiscais autorizados
            permanecem válidos e consultáveis no histórico. O cancelamento fiscal
            nunca é automático e deve ser solicitado formalmente na Central
            Fiscal, conforme prazo legal.
          </Alert>
        ) : null}

        {documents.length > 0 ? (
          <div className="grid gap-3 md:grid-cols-2">
            {documents.map((doc) => {
              const pdfKind = pdfArtifactKindForDoc(doc);
              const hasPdf = doc.artifacts.some(
                (a) => a.artifactKind === pdfKind,
              );
              const hasXml = doc.artifacts.some(
                (a) => a.artifactKind === "authorized_xml",
              );

              return (
                <div
                  key={doc.id}
                  className="rounded-[12px] border border-border bg-muted/25 p-3.5 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold text-foreground">
                        {FISCAL_DOCUMENT_TYPE_LABELS[doc.documentType]}
                      </span>
                      {doc.documentNumber ? (
                        <Badge variant="outline">
                          nº {doc.documentNumber} · Série {doc.series ?? "1"}
                        </Badge>
                      ) : null}
                      {doc.isSimulation || doc.environment !== "producao" ? (
                        <Badge variant="warning">Homologação / Simulação</Badge>
                      ) : null}
                    </div>
                    <Badge variant={officialBadgeVariant(doc.officialStatus)}>
                      {doc.officialStatus === "authorized" ? (
                        <CheckCircle2 className="mr-1 h-3 w-3" aria-hidden="true" />
                      ) : doc.officialStatus === "rejected_fixable" ||
                        doc.officialStatus === "rejected_final" ? (
                        <XCircle className="mr-1 h-3 w-3" aria-hidden="true" />
                      ) : (
                        <Clock className="mr-1 h-3 w-3" aria-hidden="true" />
                      )}
                      {FISCAL_OFFICIAL_STATUS_LABELS[doc.officialStatus]}
                    </Badge>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>
                      Fila: {FISCAL_PROCESSING_STATUS_LABELS[doc.processingStatus]}
                    </span>
                    <span className="font-semibold text-foreground">
                      {formatCurrencyCentsPtBr(doc.netCents)}
                    </span>
                  </div>

                  {doc.protocolNumber ? (
                    <p className="text-xs text-muted-foreground break-all">
                      Protocolo: <span className="font-mono">{doc.protocolNumber}</span>
                    </p>
                  ) : null}

                  {doc.rejectionMessage &&
                  doc.officialStatus !== "authorized" ? (
                    <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50/70 p-2.5 text-xs text-red-900">
                      <AlertTriangle
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-700"
                        aria-hidden="true"
                      />
                      <span>{doc.rejectionMessage}</span>
                    </div>
                  ) : null}

                  {doc.officialStatus === "authorized" &&
                  doc.pdfStatus === "failed" ? (
                    <p className="text-xs text-amber-800">
                      Nota autorizada; PDF auxiliar em processamento.
                    </p>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {hasPdf ? (
                      <a
                        href={`${apiBase}/documents/${doc.id}/artifacts/${pdfKind}`}
                        className={buttonVariants({
                          variant: "secondary",
                          size: "sm",
                        })}
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        Baixar PDF
                      </a>
                    ) : null}
                    {hasXml ? (
                      <a
                        href={`${apiBase}/documents/${doc.id}/artifacts/authorized_xml`}
                        className={buttonVariants({
                          variant: "outline",
                          size: "sm",
                        })}
                      >
                        <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Baixar XML
                      </a>
                    ) : null}
                    {doc.officialStatus === "authorized" &&
                    doc.pdfStatus === "failed" &&
                    initialFiscalStatus.canViewFiscalCenter ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={pending}
                        onClick={() => handleRegeneratePdf(doc.id)}
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        Gerar PDF novamente
                      </Button>
                    ) : null}
                    {initialFiscalStatus.canReprocess &&
                    (doc.officialStatus === "rejected_fixable" ||
                      doc.processingStatus === "manual_review") ? (
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={pending}
                        onClick={() => handleReprocess(doc.id)}
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        Reprocessar nota
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

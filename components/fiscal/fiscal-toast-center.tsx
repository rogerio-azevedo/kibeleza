"use client";

import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  FileText,
  X,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { cn } from "@/lib/cn";
import { formatDateTimePtBr } from "@/lib/format";
import type { FiscalNotificationDTO } from "@/modules/fiscal/schemas";

const BROADCAST_CHANNEL_NAME = "kibeleza-fiscal-toasts-v1";
const POLL_EVENT_NAME = "kibeleza:fiscal-poll";

export function triggerFiscalNotificationsPoll(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(POLL_EVENT_NAME));
  }
}

function severityStyles(severity: FiscalNotificationDTO["severity"]) {
  switch (severity) {
    case "success":
      return {
        container: "border-emerald-300 bg-emerald-50/95 text-emerald-950",
        icon: <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />,
      };
    case "destructive":
      return {
        container: "border-red-300 bg-red-50/95 text-red-950",
        icon: <XCircle className="h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />,
      };
    case "warning":
      return {
        container: "border-amber-300 bg-amber-50/95 text-amber-950",
        icon: <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />,
      };
    default:
      return {
        container: "border-border bg-card/95 text-foreground",
        icon: <FileText className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />,
      };
  }
}

/**
 * Central global de notificações fiscais persistentes + toast da unidade ativa.
 *
 * Regras de eficiência e UX (04G.5):
 * - Não mantém conexão SSE permanente; faz polling autenticado curto com backoff
 *   APENAS enquanto houver jobs fiscais em andamento e a aba estiver visível.
 * - Deduplica entre múltiplas abas do mesmo usuário via `BroadcastChannel` + `toastDisplayedAt` no servidor.
 * - Ao fechar a aba e retornar, preserva notificações não lidas na gaveta persistente.
 */
export function FiscalToastCenter({
  organizationSlug,
  locationSlug,
}: {
  organizationSlug: string;
  locationSlug: string;
}) {
  const [notifications, setNotifications] = useState<FiscalNotificationDTO[]>([]);
  const [activeToasts, setActiveToasts] = useState<FiscalNotificationDTO[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const displayedIdsRef = useRef<Set<string>>(new Set());
  const sessionExpiredRef = useRef(false);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollStepRef = useRef(0);
  const channelRef = useRef<BroadcastChannel | null>(null);

  const endpoint = `/api/organizations/${organizationSlug}/locations/${locationSlug}/fiscal/notifications`;

  const ackOnServer = useCallback(
    async (
      ids: string[],
      opts: { markToastDisplayed?: boolean; markRead?: boolean },
    ) => {
      if (ids.length === 0 || sessionExpiredRef.current) return;
      try {
        await fetch(endpoint, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            notificationIds: ids,
            markToastDisplayed: opts.markToastDisplayed ?? true,
            markRead: opts.markRead ?? false,
          }),
        });
      } catch {
        // Offline/rede indisponível: tentativa seguinte sincroniza.
      }
    },
    [endpoint],
  );

  const dismissToast = useCallback((id: string) => {
    setActiveToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  useEffect(() => {
    let cancelled = false;
    sessionExpiredRef.current = false;

    async function pollOnce(forceResetBackoff = false) {
      if (cancelled || sessionExpiredRef.current) return;
      if (typeof navigator !== "undefined" && !navigator.onLine) return;
      if (
        typeof document !== "undefined" &&
        document.visibilityState !== "visible"
      ) {
        return;
      }

      if (forceResetBackoff) {
        pollStepRef.current = 0;
      }

      try {
        const res = await fetch(endpoint, {
          method: "GET",
          cache: "no-store",
        });

        if (res.status === 401 || res.status === 403) {
          sessionExpiredRef.current = true;
          return;
        }
        if (!res.ok || cancelled) return;

        const data = (await res.json()) as {
          notifications: FiscalNotificationDTO[];
          hasPendingJobs: boolean;
        };

        if (cancelled) return;
        setNotifications(data.notifications);

        // Exibe toast somente para notificações ainda não exibidas no servidor nem em outra aba
        const freshForToast = data.notifications.filter(
          (n) =>
            n.toastDisplayedAt === null &&
            !displayedIdsRef.current.has(n.id),
        );

        if (freshForToast.length > 0) {
          const freshIds = freshForToast.map((n) => n.id);
          for (const id of freshIds) {
            displayedIdsRef.current.add(id);
          }

          try {
            channelRef.current?.postMessage({
              type: "displayed",
              ids: freshIds,
            });
          } catch {
            // BroadcastChannel opcional
          }

          setActiveToasts((prev) => {
            const existingIds = new Set(prev.map((p) => p.id));
            return [
              ...freshForToast.filter((n) => !existingIds.has(n.id)),
              ...prev,
            ].slice(0, 4);
          });

          void ackOnServer(freshIds, {
            markToastDisplayed: true,
            markRead: false,
          });
        }

        // Agenda próximo poll com backoff APENAS enquanto houver jobs em andamento
        if (pollTimerRef.current) {
          clearTimeout(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        if (data.hasPendingJobs && !cancelled) {
          const delays = [1800, 2500, 3500, 5000, 8000];
          const delay =
            delays[Math.min(pollStepRef.current, delays.length - 1)] ?? 5000;
          pollStepRef.current += 1;
          pollTimerRef.current = setTimeout(() => {
            void pollOnce(false);
          }, delay);
        } else {
          pollStepRef.current = 0;
        }
      } catch {
        // Silencioso em queda de conexão; evento `online` retoma.
      }
    }

    if (typeof BroadcastChannel !== "undefined") {
      const ch = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      ch.onmessage = (
        event: MessageEvent<{ type?: string; ids?: string[] }>,
      ) => {
        if (event.data?.type === "displayed" && Array.isArray(event.data.ids)) {
          for (const id of event.data.ids) {
            displayedIdsRef.current.add(id);
          }
        }
      };
      channelRef.current = ch;
    }

    const initialTimer = setTimeout(() => {
      void pollOnce(true);
    }, 150);

    const onFocusOrVisible = () => {
      if (document.visibilityState === "visible") {
        void pollOnce(true);
      }
    };
    const onCustomPoll = () => {
      void pollOnce(true);
    };

    window.addEventListener("focus", onFocusOrVisible);
    window.addEventListener("online", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    window.addEventListener(POLL_EVENT_NAME, onCustomPoll);

    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
      window.removeEventListener("focus", onFocusOrVisible);
      window.removeEventListener("online", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
      window.removeEventListener(POLL_EVENT_NAME, onCustomPoll);
      channelRef.current?.close();
      channelRef.current = null;
    };
  }, [ackOnServer, endpoint]);

  const unreadCount = notifications.filter((n) => n.readAt === null).length;

  async function handleMarkAllRead() {
    const unreadIds = notifications
      .filter((n) => n.readAt === null)
      .map((n) => n.id);
    if (unreadIds.length === 0) return;
    const nowIso = new Date().toISOString();
    setNotifications((prev) =>
      prev.map((n) => (n.readAt === null ? { ...n, readAt: nowIso } : n)),
    );
    await ackOnServer(unreadIds, { markToastDisplayed: true, markRead: true });
  }

  return (
    <>
      {/* Pilha de toasts fiscais persistentes */}
      <div
        role="region"
        aria-live="polite"
        aria-label="Avisos de emissão fiscal"
        className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2.5"
      >
        {activeToasts.map((toast) => {
          const style = severityStyles(toast.severity);
          return (
            <div
              key={toast.id}
              className={cn(
                "pointer-events-auto rounded-xl border p-3.5 shadow-lg backdrop-blur-sm transition-all",
                style.container,
              )}
            >
              <div className="flex items-start gap-2.5">
                <div className="mt-0.5">{style.icon}</div>
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-sm font-semibold leading-snug">
                    {toast.title}
                  </p>
                  <p className="text-xs leading-relaxed opacity-90">
                    {toast.message}
                  </p>
                  <div className="flex items-center gap-3 pt-1">
                    <Link
                      href={toast.actionHref}
                      onClick={() => {
                        dismissToast(toast.id);
                        void ackOnServer([toast.id], {
                          markToastDisplayed: true,
                          markRead: true,
                        });
                      }}
                      className="text-xs font-semibold underline underline-offset-2 hover:opacity-80"
                    >
                      {toast.actionLabel}
                    </Link>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => dismissToast(toast.id)}
                  aria-label="Fechar aviso"
                  className="rounded-md p-1 opacity-70 hover:opacity-100"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          );
        })}

        {/* Botão discreto de avisos fiscais não lidos (sobrevive a fechamento/reabertura de aba) */}
        {unreadCount > 0 ? (
          <div className="pointer-events-auto flex justify-end">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setDrawerOpen(true)}
              className="shadow-md"
            >
              <Bell className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Avisos fiscais</span>
              <Badge variant="warning" className="ml-1">
                {unreadCount}
              </Badge>
            </Button>
          </div>
        ) : null}
      </div>

      <Sheet
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        size="md"
        title="Atualizações fiscais da unidade"
        description="Histórico persistente de emissões, rejeições e resultados parciais vinculados à sua conta nesta unidade."
      >
        <div className="space-y-3">
          {unreadCount > 0 ? (
            <div className="flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleMarkAllRead}
              >
                Marcar todas como lidas
              </Button>
            </div>
          ) : null}

          {notifications.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nenhuma atualização fiscal recente nesta unidade.
            </p>
          ) : (
            <div className="space-y-2.5">
              {notifications.map((n) => {
                const style = severityStyles(n.severity);
                return (
                  <div
                    key={n.id}
                    className={cn(
                      "rounded-[12px] border p-3 text-xs",
                      style.container,
                      n.readAt ? "opacity-75" : "",
                    )}
                  >
                    <div className="flex items-start gap-2">
                      {style.icon}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">{n.title}</span>
                          {!n.readAt ? <Badge variant="info">Nova</Badge> : null}
                        </div>
                        <p className="leading-relaxed opacity-90">{n.message}</p>
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <span className="text-[11px] opacity-75">
                            {formatDateTimePtBr(n.createdAt)}
                          </span>
                          <Link
                            href={n.actionHref}
                            onClick={() => {
                              setDrawerOpen(false);
                              void ackOnServer([n.id], {
                                markToastDisplayed: true,
                                markRead: true,
                              });
                            }}
                            className="font-semibold underline underline-offset-2"
                          >
                            {n.actionLabel}
                          </Link>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Sheet>
    </>
  );
}

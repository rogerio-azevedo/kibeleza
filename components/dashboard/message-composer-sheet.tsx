"use client";

import {
  Check,
  Copy,
  MessageCircle,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useEffect, useId, useState, useTransition } from "react";
import { generateCustomerMessageAction } from "@/app/actions/dashboard";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { cn } from "@/lib/cn";
import type {
  MessageOccasion,
  MessageTone,
} from "@/modules/dashboard/schemas";

export type MessageComposerTarget = {
  customerProfileId: string;
  customerName: string;
  phoneDisplay: string;
  phoneE164: string;
  occasion: MessageOccasion;
  defaultTone: MessageTone;
  serviceName?: string | null;
  daysSinceLastVisit?: number | null;
  daysOverdue?: number | null;
  suggestedReturnDays?: number | null;
  totalVisits?: number;
  contextBadges: string[];
};

const TONE_OPTIONS: Array<{ value: MessageTone; label: string }> = [
  { value: "warm", label: "Carinhosa" },
  { value: "miss_you", label: "Saudade / Resgate" },
  { value: "special_invite", label: "Convite especial" },
  { value: "direct", label: "Objetiva" },
];

const OCCASION_TITLES: Record<MessageOccasion, string> = {
  birthday: "Mensagem de aniversário",
  overdue_return: "Lembrete de retorno / manutenção",
  reactivation: "Mensagem de reativação",
  welcome: "Mensagem de boas-vindas",
};

function buildWhatsAppUrlClient(phoneE164: string, text: string): string {
  const digits = phoneE164.replace(/\D/g, "");
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

export function MessageComposerSheet({
  organizationSlug,
  locationSlug,
  aiConfigured,
  target,
  onClose,
}: {
  organizationSlug: string;
  locationSlug: string;
  aiConfigured: boolean;
  target: MessageComposerTarget | null;
  onClose: () => void;
}) {
  return (
    <Sheet
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="md"
      title={target ? OCCASION_TITLES[target.occasion] : "Mensagem WhatsApp"}
      description={
        target ? `${target.customerName} · ${target.phoneDisplay}` : undefined
      }
    >
      {target ? (
        <MessageComposerForm
          key={`${target.customerProfileId}:${target.occasion}:${target.serviceName ?? ""}`}
          organizationSlug={organizationSlug}
          locationSlug={locationSlug}
          aiConfigured={aiConfigured}
          target={target}
        />
      ) : null}
    </Sheet>
  );
}

function MessageComposerForm({
  organizationSlug,
  locationSlug,
  aiConfigured,
  target,
}: {
  organizationSlug: string;
  locationSlug: string;
  aiConfigured: boolean;
  target: MessageComposerTarget;
}) {
  const textareaId = useId();
  const [tone, setTone] = useState<MessageTone>(target.defaultTone);
  const [variation, setVariation] = useState(0);
  const [messageText, setMessageText] = useState("");
  const [source, setSource] = useState<"gemini" | "contextual_fallback" | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, startTransition] = useTransition();

  function runGeneration(nextTone: MessageTone, nextVariation: number) {
    setError(null);
    startTransition(async () => {
      const res = await generateCustomerMessageAction({
        organizationSlug,
        locationSlug,
        customerProfileId: target.customerProfileId,
        occasion: target.occasion,
        tone: nextTone,
        serviceName: target.serviceName ?? null,
        daysSinceLastVisit: target.daysSinceLastVisit ?? null,
        daysOverdue: target.daysOverdue ?? null,
        suggestedReturnDays: target.suggestedReturnDays ?? null,
        variation: nextVariation,
      });

      if (!res.ok || !res.data) {
        setError(res.error ?? "Não foi possível gerar a sugestão agora.");
        return;
      }
      setMessageText(res.data.message);
      setSource(res.data.source);
    });
  }

  useEffect(() => {
    let cancelled = false;
    void generateCustomerMessageAction({
      organizationSlug,
      locationSlug,
      customerProfileId: target.customerProfileId,
      occasion: target.occasion,
      tone: target.defaultTone,
      serviceName: target.serviceName ?? null,
      daysSinceLastVisit: target.daysSinceLastVisit ?? null,
      daysOverdue: target.daysOverdue ?? null,
      suggestedReturnDays: target.suggestedReturnDays ?? null,
      variation: 0,
    }).then((res) => {
      if (cancelled) return;
      if (!res.ok || !res.data) {
        setError(res.error ?? "Não foi possível gerar a sugestão agora.");
        return;
      }
      setMessageText(res.data.message);
      setSource(res.data.source);
    });
    return () => {
      cancelled = true;
    };
  }, [organizationSlug, locationSlug, target]);

  async function handleCopy() {
    if (!messageText.trim()) return;
    try {
      await navigator.clipboard.writeText(messageText.trim());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  }

  const waUrl = messageText.trim()
    ? buildWhatsAppUrlClient(target.phoneE164, messageText.trim())
    : "#";

  const isLoadingInitial = !messageText && !error;

  return (
    <div className="space-y-4">
      {/* Contexto real da cliente no salão */}
      {target.contextBadges.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {target.contextBadges.map((b) => (
            <Badge key={b} variant="secondary">
              {b}
            </Badge>
          ))}
        </div>
      ) : null}

      {/* Seletor de tom */}
      <div className="space-y-1.5">
        <p className="text-xs font-semibold text-foreground">
          Escolha o tom da mensagem
        </p>
        <div className="flex flex-wrap gap-1.5">
          {TONE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              disabled={pending || isLoadingInitial}
              onClick={() => {
                setTone(opt.value);
                setVariation(0);
                runGeneration(opt.value, 0);
              }}
              className={cn(
                "min-h-9 cursor-pointer whitespace-nowrap rounded-[8px] px-3 text-xs font-semibold transition-colors",
                tone === opt.value
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-foreground hover:bg-secondary",
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {error ? <Alert variant="destructive">{error}</Alert> : null}

      {/* Caixa editável da mensagem */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label
            htmlFor={textareaId}
            className="text-xs font-semibold text-foreground"
          >
            Texto pronto (você pode ajustar antes de enviar)
          </label>
          <div className="flex items-center gap-1.5">
            {source === "gemini" ? (
              <Badge variant="info">
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                Gerada com Gemini
              </Badge>
            ) : source === "contextual_fallback" ? (
              <Badge variant="outline">
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                Sugestão inteligente
              </Badge>
            ) : null}
          </div>
        </div>

        <textarea
          id={textareaId}
          rows={5}
          value={messageText}
          onChange={(e) => setMessageText(e.target.value)}
          placeholder={
            pending || isLoadingInitial
              ? "Gerando sugestão personalizada..."
              : "Escreva sua mensagem..."
          }
          className="w-full rounded-[10px] border border-input bg-card p-3 text-sm leading-relaxed text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={pending || isLoadingInitial}
            onClick={() => {
              const nextVar = variation + 1;
              setVariation(nextVar);
              runGeneration(tone, nextVar);
            }}
          >
            <RefreshCw
              className={cn(
                "h-3.5 w-3.5",
                (pending || isLoadingInitial) && "animate-spin",
              )}
              aria-hidden="true"
            />
            {pending || isLoadingInitial
              ? "Gerando..."
              : aiConfigured
                ? "Gerar outra variação com IA"
                : "Gerar outra variação"}
          </Button>
          <span className="text-[11px] text-muted-foreground">
            {messageText.length} caracteres
          </span>
        </div>
      </div>

      {/* Ações finais: Abrir no WhatsApp (wa.me) + Copiar */}
      <div className="flex flex-col gap-2 pt-1 sm:flex-row">
        <a
          href={waUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-disabled={!messageText.trim()}
          className={cn(
            "inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-[10px] bg-success px-4 py-2 text-sm font-semibold text-white transition-opacity hover:opacity-90",
            !messageText.trim() && "pointer-events-none opacity-50",
          )}
        >
          <MessageCircle className="h-4 w-4" aria-hidden="true" />
          Abrir no WhatsApp
        </a>
        <Button
          variant="outline"
          size="md"
          disabled={!messageText.trim()}
          onClick={handleCopy}
        >
          {copied ? (
            <>
              <Check className="h-4 w-4 text-success" aria-hidden="true" />
              Copiado!
            </>
          ) : (
            <>
              <Copy className="h-4 w-4" aria-hidden="true" />
              Copiar
            </>
          )}
        </Button>
      </div>

      {/* Nota discreta de privacidade LGPD */}
      <p className="flex items-start gap-1.5 rounded-[8px] border border-border bg-muted/35 px-3 py-2 text-[11px] text-muted-foreground">
        <ShieldCheck
          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary"
          aria-hidden="true"
        />
        <span>
          Nenhum envio é disparado automaticamente — você sempre revisa e
          confirma no WhatsApp.{" "}
          {aiConfigured
            ? "A IA recebe apenas contexto anônimo (sem nome, telefone ou CPF)."
            : "Adicione GEMINI_API_KEY nas variáveis de ambiente para ativar variações ilimitadas com Google Gemini (sem enviar dados pessoais)."}
        </span>
      </p>
    </div>
  );
}

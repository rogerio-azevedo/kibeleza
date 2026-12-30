"use client";

import { Check, Copy, Link2, MessageCircle, RefreshCw } from "lucide-react";
import { useState, useTransition } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import {
  buildInviteShareMessage,
  buildInviteUrl,
  buildWhatsAppShareUrl,
} from "@/lib/invite-share";

function getClientOrigin(): string {
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin;
  }
  return "";
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback abaixo
  }

  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function InviteShareButtons({
  invitePath,
  organizationName,
  locationName,
  roleName,
  showUrlPreview = true,
  compact = false,
  className,
}: {
  invitePath: string;
  organizationName: string;
  locationName?: string | null;
  roleName: string;
  showUrlPreview?: boolean;
  compact?: boolean;
  className?: string;
}) {
  const [copiedKind, setCopiedKind] = useState<"link" | "message" | null>(null);

  const origin = getClientOrigin();
  const fullUrl = origin ? buildInviteUrl(invitePath, origin) : invitePath;
  const shareMessage = buildInviteShareMessage({
    organizationName,
    locationName,
    roleName,
    inviteUrl: fullUrl,
  });
  const whatsAppHref = buildWhatsAppShareUrl(shareMessage);

  async function handleCopyLink() {
    const ok = await copyTextToClipboard(fullUrl);
    if (ok) {
      setCopiedKind("link");
      setTimeout(() => setCopiedKind(null), 2500);
    }
  }

  async function handleCopyMessage() {
    const ok = await copyTextToClipboard(shareMessage);
    if (ok) {
      setCopiedKind("message");
      setTimeout(() => setCopiedKind(null), 2500);
    }
  }

  return (
    <div className={cn("space-y-2.5", className)}>
      {showUrlPreview ? (
        <div className="rounded-md border border-border bg-card px-2.5 py-2 text-xs font-mono break-all text-foreground">
          {fullUrl}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <a
          href={whatsAppHref}
          target="_blank"
          rel="noopener noreferrer"
          className={cn(
            buttonVariants({
              variant: "primary",
              size: compact ? "sm" : "sm",
            }),
            "bg-success text-primary-foreground hover:bg-success/90",
          )}
        >
          <MessageCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Enviar no WhatsApp</span>
        </a>

        <Button
          variant="secondary"
          size="sm"
          onClick={handleCopyLink}
        >
          {copiedKind === "link" ? (
            <>
              <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Link copiado</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Copiar link</span>
            </>
          )}
        </Button>

        {!compact ? (
          <Button
            variant="outline"
            size="sm"
            onClick={handleCopyMessage}
          >
            {copiedKind === "message" ? (
              <>
                <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Mensagem copiada</span>
              </>
            ) : (
              <>
                <Link2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Copiar mensagem</span>
              </>
            )}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Ação rápida inline para convites pendentes cujo link único não está em memória
 * (pois apenas o hash do token é persistido no banco por segurança).
 * Um clique gera novo link de uso único (substituindo o anterior) e libera
 * imediatamente os botões "Enviar no WhatsApp" e "Copiar link".
 */
export function PendingInviteQuickShare({
  organizationName,
  locationName,
  roleName,
  cachedInvitePath,
  onGenerateLink,
  className,
}: {
  organizationName: string;
  locationName?: string | null;
  roleName: string;
  cachedInvitePath?: string | null;
  onGenerateLink: () => Promise<
    { ok: true; invitePath: string } | { ok: false; error: string }
  >;
  className?: string;
}) {
  const [generatedPath, setGeneratedPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [autoCopied, setAutoCopied] = useState(false);
  const [pending, startTransition] = useTransition();

  const activeInvitePath = generatedPath ?? cachedInvitePath ?? null;

  function handleGenerate() {
    setError(null);
    setAutoCopied(false);
    startTransition(async () => {
      const result = await onGenerateLink();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setGeneratedPath(result.invitePath);
      const origin = getClientOrigin();
      const fullUrl = origin
        ? buildInviteUrl(result.invitePath, origin)
        : result.invitePath;
      const copied = await copyTextToClipboard(fullUrl);
      if (copied) {
        setAutoCopied(true);
      }
    });
  }

  if (activeInvitePath) {
    return (
      <div
        className={cn(
          "rounded-[10px] border border-success-border bg-success-surface/60 p-3 space-y-2",
          className,
        )}
      >
        <p className="text-xs text-foreground">
          {autoCopied
            ? "Novo link gerado e copiado (substituiu o link anterior)."
            : "Link pronto para envio (uso único; o link anterior foi substituído)."}
        </p>
        <InviteShareButtons
          invitePath={activeInvitePath}
          organizationName={organizationName}
          locationName={locationName}
          roleName={roleName}
          showUrlPreview
          compact
        />
      </div>
    );
  }

  return (
    <div className={cn("space-y-2", className)}>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={handleGenerate}
        >
          {pending ? (
            <>
              <RefreshCw
                className="h-3.5 w-3.5 animate-spin shrink-0"
                aria-hidden="true"
              />
              <span>Gerando link...</span>
            </>
          ) : (
            <>
              <MessageCircle
                className="h-3.5 w-3.5 text-success shrink-0"
                aria-hidden="true"
              />
              <span>Compartilhar no WhatsApp / Copiar link</span>
            </>
          )}
        </Button>
        <span className="text-[11px] text-muted-foreground">
          Gera um novo link único e substitui o anterior (links não ficam salvos em texto aberto).
        </span>
      </div>
      {error ? (
        <p role="alert" className="text-xs font-medium text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

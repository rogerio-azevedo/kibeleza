"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import { formatCurrencyCentsPtBr } from "@/lib/money";
import type { MirrorRepairCandidate } from "@/modules/commissions/repair-candidate";

type Preview = { status: "preview"; previewDigest: string; commissionCents: number; commandItemId: string };

export function parseRepairCommissionCents(value: string): number | null {
  const match = value.trim().match(/^(\d{1,6})(?:[,.](\d{1,2}))?$/);
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return cents > 0 ? cents : null;
}

export function RepairMissingCommissionButton({ organizationSlug, locationSlug, candidate }: {
  organizationSlug: string;
  locationSlug: string;
  candidate: MirrorRepairCandidate;
}) {
  const router = useRouter();
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [applied, setApplied] = useState(false);
  const cents = parseRepairCommissionCents(amount);
  const endpoint = `/api/organizations/${encodeURIComponent(organizationSlug)}/locations/${encodeURIComponent(locationSlug)}/commands/${encodeURIComponent(candidate.commandId)}/repair-missing-commission`;
  async function run(operation: "preview" | "apply") {
    if (pending || cents === null) return;
    if (operation === "apply" && (!preview || preview.commissionCents !== cents || reason.trim().length < 5)) return;
    setPending(true);
    setError("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation,
          expectedLegacyCommandCode: candidate.expectedLegacyCommandCode,
          expectedLegacyItemCode: candidate.expectedLegacyItemCode,
          expectedDate: candidate.expectedDate,
          expectedCents: cents,
          ...(operation === "apply" ? { previewDigest: preview!.previewDigest, confirmation: "RECUPERAR_COMISSAO", reason: reason.trim() } : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setPreview(null);
        setError(data?.error?.message ?? "Não foi possível verificar a recuperação.");
        return;
      }
      if (operation === "preview" && data.status === "preview" && data.commissionCents === cents &&
          data.commandItemId === candidate.commandItemId && /^[a-f0-9]{64}$/.test(data.previewDigest)) {
        setPreview(data as Preview);
      } else if (operation === "apply" && (data.status === "applied" || data.status === "already_applied") &&
          data.commissionCents === cents) {
        setApplied(true);
        setOpen(false);
        router.refresh();
      } else {
        setPreview(null);
        setError("Resposta inesperada. Confira a comanda antes de repetir.");
      }
    } catch {
      setPreview(null);
      setError("Não foi possível confirmar a operação. Atualize e confira antes de repetir.");
    } finally {
      setPending(false);
    }
  }
  if (applied) return <Alert variant="success">Comissão recuperada: {formatCurrencyCentsPtBr(cents ?? 0)}.</Alert>;
  return <>
    <Button variant="outline" size="sm" onClick={() => setOpen(true)}>Recuperar comissão</Button>
    <Sheet open={open} onOpenChange={next => { if (!pending) setOpen(next); }} title="Recuperar comissão"
      description="Apenas esta comanda espelhada. Não movimenta pagamento, caixa, estoque ou emissão fiscal.">
      <div className="space-y-4">
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <dt className="text-muted-foreground">Comanda AppBeleza</dt><dd>{candidate.expectedLegacyCommandCode}</dd>
          <dt className="text-muted-foreground">Item AppBeleza</dt><dd>{candidate.expectedLegacyItemCode}</dd>
          <dt className="text-muted-foreground">Fechamento</dt><dd>{candidate.expectedDate.split("-").reverse().join("/")}</dd>
        </dl>
        <Field label="Comissão esperada (R$)" htmlFor={uid + "-amount"} hint="Informe o valor conferido no relatório original." required>
          <Input id={uid + "-amount"} inputMode="decimal" value={amount} placeholder="0,00" disabled={pending}
            onChange={event => { setAmount(event.target.value); setPreview(null); setError(""); }} />
        </Field>
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        {preview ? <>
          <Alert variant="info">Prévia aprovada: {formatCurrencyCentsPtBr(preview.commissionCents)} de comissão devida. Nenhum valor foi gravado ainda.</Alert>
          <Field label="Motivo da recuperação" htmlFor={uid + "-reason"} required>
            <Input id={uid + "-reason"} value={reason} maxLength={300} disabled={pending} onChange={e => setReason(e.target.value)} />
          </Field>
          <Button className="w-full" disabled={pending || reason.trim().length < 5}
            onClick={() => void run("apply")}>{pending ? "Processando..." : "Confirmar recuperação"}</Button>
        </> : <Button className="w-full" disabled={pending || cents === null} onClick={() => void run("preview")}>
          {pending ? "Verificando..." : "Conferir prévia"}
        </Button>}
      </div>
    </Sheet>
  </>;
}

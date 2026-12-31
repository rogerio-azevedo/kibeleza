"use client";

import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { formatCurrencyCentsPtBr } from "@/lib/money";
import type { RecalculationFilters, RecalculationPreview, RecalculationReceipt } from "@/modules/commissions/recalculation-contract";

const selectClass = "min-h-11 w-full rounded-[10px] border border-input bg-card px-3 py-2 text-base md:text-sm";
const currency = (cents: number | null) => cents === null ? "—" : formatCurrencyCentsPtBr(cents);

export function CommissionRecalculationManager(props: {
  organizationSlug: string; locationSlug: string; startDate: string; endDate: string;
  professionals: Array<{ id: string; displayName: string }>;
  services: Array<{ id: string; name: string }>;
}) {
  const [filters, setFilters] = useState<RecalculationFilters>({
    startDate: props.startDate, endDate: props.endDate, ruleDate: "",
    professionalProfileId: null, serviceId: null,
  });
  const [preview, setPreview] = useState<RecalculationPreview | null>(null);
  const [receipt, setReceipt] = useState<RecalculationReceipt | null>(null);
  const [reason, setReason] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  function update<K extends keyof RecalculationFilters>(key: K, value: RecalculationFilters[K]) {
    setFilters(prev => ({ ...prev, [key]: value }));
    setPreview(null); setReceipt(null); setConfirmation(""); setError("");
  }
  async function run(apply: boolean) {
    setPending(true); setError("");
    if (!apply) { setPreview(null); setReceipt(null); setConfirmation(""); }
    try {
      const response = await fetch(`/api/organizations/${encodeURIComponent(props.organizationSlug)}/locations/${encodeURIComponent(props.locationSlug)}/commissions/recalculation`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(apply ? { operation: "apply", filters, previewToken: preview?.previewToken,
          confirmation, reason } : { operation: "preview", filters }),
      });
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error?.message ?? result.message ?? "Não foi possível recalcular. Tente novamente.");
      }
      if (apply) { setReceipt(result as RecalculationReceipt); setPreview(null); setConfirmation(""); }
      else setPreview(result as RecalculationPreview);
    } catch (err) { setError(err instanceof Error ? err.message : "Falha ao consultar comissões."); }
    finally { setPending(false); }
  }
  return <div className="space-y-4">
    <Alert variant="info">Escolha o período das comissões e a data das regras que deseja aplicar. A prévia não altera nada. Lançamentos liquidados, legados, estornados, ajustados ou dependentes de recebimento ficam protegidos. Não há repasse, pagamento ou movimento de caixa.</Alert>
    <form className="space-y-3" onSubmit={e => { e.preventDefault(); void run(false); }}>
      <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Início do período" htmlFor="recalc-start" required>
          <Input id="recalc-start" type="date" value={filters.startDate} max={props.endDate} onChange={e => update("startDate", e.target.value)} required />
        </Field>
        <Field label="Fim do período" htmlFor="recalc-end" required>
          <Input id="recalc-end" type="date" value={filters.endDate} max={props.endDate} onChange={e => update("endDate", e.target.value)} required />
        </Field>
        <Field label="Data de vigência da regra" htmlFor="recalc-rule-date" required>
          <Input id="recalc-rule-date" type="date" value={filters.ruleDate} max={props.endDate} onChange={e => update("ruleDate", e.target.value)} required />
        </Field>
        <Field label="Profissional" htmlFor="recalc-professional">
          <select id="recalc-professional" className={selectClass} value={filters.professionalProfileId ?? ""} onChange={e => update("professionalProfileId", e.target.value || null)}>
            <option value="">Todos da unidade</option>
            {props.professionals.map(p => <option key={p.id} value={p.id}>{p.displayName}</option>)}
          </select>
        </Field>
        <Field label="Serviço" htmlFor="recalc-service">
          <select id="recalc-service" className={selectClass} value={filters.serviceId ?? ""} onChange={e => update("serviceId", e.target.value || null)}>
            <option value="">Todos os serviços</option>
            {props.services.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
      </fieldset>
      <Button type="submit" disabled={pending}>{pending ? "Aguarde…" : "Gerar prévia"}</Button>
    </form>
    {error && <Alert variant="destructive"><span role="alert">{error}</span></Alert>}
    {receipt && <Alert variant="success"><span role="status">{receipt.alreadyApplied ? "Este recálculo já foi aplicado." : "Recálculo aplicado."} {receipt.appliedCount} lançamentos; diferença de {currency(receipt.differenceCents)}.</span></Alert>}
    {preview && <section className="space-y-3" aria-label="Prévia do recálculo">
      <div className="rounded-lg border p-3 text-sm">
        <p><strong>{preview.changedCount}</strong> alterações · {preview.unchangedCount} sem alteração · {preview.heldCount} protegidos</p>
        <p>Somente alterações: {currency(preview.currentCents)} → {currency(preview.proposedCents)} (diferença {currency(preview.differenceCents)})</p>
      </div>
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-muted text-left"><tr>{["Comanda / data", "Profissional / serviço", "Atual", "Novo", "Diferença", "Resultado"].map(h => <th scope="col" key={h} className="p-2">{h}</th>)}</tr></thead>
          <tbody>{preview.rows.map(r => <tr className="border-t align-top" key={r.entryId}>
            <td className="p-2">#{r.commandNumber}<div className="text-muted-foreground">{r.date.split("-").reverse().join("/")}</div></td>
            <td className="p-2">{r.professionalName}<div className="text-muted-foreground">{r.serviceName}</div></td>
            <td className="p-2 whitespace-nowrap">{currency(r.currentCents)}<div className="text-xs text-muted-foreground">{r.currentRule}</div></td>
            <td className="p-2 whitespace-nowrap">{currency(r.proposedCents)}<div className="text-xs text-muted-foreground">{r.proposedRule}</div></td>
            <td className="p-2 whitespace-nowrap">{currency(r.differenceCents)}</td>
            <td className="p-2">{r.explanation}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {preview.rows.length === 0 && <p>Nenhum lançamento no período.</p>}
      {preview.changedCount > 0 && <form className="space-y-3 rounded-lg border p-3" onSubmit={e => { e.preventDefault(); void run(true); }}>
        <p className="font-semibold">Confirmar exatamente os {preview.changedCount} lançamentos acima</p>
        <p className="text-sm text-muted-foreground">Finalize ou feche a operação de repasses em outras telas antes de confirmar.</p>
        <fieldset disabled={pending} className="space-y-3">
          <Field label="Motivo" htmlFor="recalc-reason" required>
            <Input id="recalc-reason" value={reason} onChange={e => setReason(e.target.value)} minLength={3} maxLength={300} required />
          </Field>
          <Field label="Digite RECALCULAR para confirmar" htmlFor="recalc-confirm" required>
            <Input id="recalc-confirm" value={confirmation} onChange={e => setConfirmation(e.target.value)} required autoComplete="off" />
          </Field>
          <Button type="submit" disabled={pending || reason.trim().length < 3 || confirmation !== "RECALCULAR"}>Aplicar recálculo</Button>
        </fieldset>
      </form>}
    </section>}
  </div>;
}

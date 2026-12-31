"use client";

import { History, Percent, ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useMemo, useState, useTransition } from "react";
import { upsertPersonCommercialConditionAction } from "@/app/actions/commercial-conditions";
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
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { formatDateTimePtBr } from "@/lib/format";
import {
  calculateBpsCents,
  formatBpsPercentPtBr,
  formatCurrencyCentsPtBr,
  parsePercentToBps,
} from "@/lib/money";
import { formatCommercialConditionBadge } from "@/modules/commercial-conditions/engine";
import type { PersonCommercialConditionDTO } from "@/modules/commercial-conditions/schemas";

function bpsToPercentInput(bps: number): string {
  if (!bps) return "0";
  const value = bps / 100;
  return Number.isInteger(value)
    ? String(value)
    : value.toFixed(2).replace(".", ",");
}

export function PersonCommercialConditionCard({
  organizationSlug,
  locationSlug,
  subjectKind,
  initialCondition,
}: {
  organizationSlug: string;
  locationSlug: string;
  subjectKind: "customer" | "professional";
  initialCondition: PersonCommercialConditionDTO;
}) {
  const router = useRouter();
  const discountId = useId();
  const commissionOnlyId = useId();
  const reasonId = useId();
  const notesId = useId();

  const [condition, setCondition] =
    useState<PersonCommercialConditionDTO>(initialCondition);
  const [discountInput, setDiscountInput] = useState(() =>
    bpsToPercentInput(initialCondition.permanentDiscountBps),
  );
  const [commissionOnly, setCommissionOnly] = useState(
    initialCondition.commissionOnly,
  );
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState(initialCondition.notes ?? "");
  const [showHistory, setShowHistory] = useState(false);
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const parsedBps = useMemo(() => {
    const parsed = parsePercentToBps(discountInput);
    if (parsed === null || Number.isNaN(parsed)) return 0;
    return Math.min(9999, Math.max(0, parsed));
  }, [discountInput]);

  // Simulação ilustrativa sintética: R$ 100,00 com comissão original 50%
  const simulation = useMemo(() => {
    const catalog = 10000;
    const origComm = 5000;
    if (commissionOnly && parsedBps > 0) {
      const charge = origComm - calculateBpsCents(origComm, parsedBps);
      return { charge, executor: charge, salon: 0, effectivePct: "100%" };
    }
    if (commissionOnly) {
      return { charge: origComm, executor: origComm, salon: 0, effectivePct: "100%" };
    }
    if (parsedBps > 0) {
      const charge = catalog - calculateBpsCents(catalog, parsedBps);
      const executor = calculateBpsCents(charge, 5000);
      return {
        charge,
        executor,
        salon: charge - executor,
        effectivePct: "50%",
      };
    }
    return { charge: catalog, executor: origComm, salon: 5000, effectivePct: "50%" };
  }, [commissionOnly, parsedBps]);

  function handleSave() {
    if (pending) return;
    setFeedback(null);
    if (reason.trim().length < 3) {
      setFeedback({
        type: "error",
        message: "Informe o motivo da alteração comercial (mínimo 3 caracteres).",
      });
      return;
    }

    startTransition(async () => {
      const res = await upsertPersonCommercialConditionAction({
        organizationSlug,
        locationSlug,
        personId: condition.personId,
        expectedVersion: condition.version,
        permanentDiscountBps: discountInput.trim() || "0",
        commissionOnly: subjectKind === "professional" ? false : commissionOnly,
        reason: reason.trim(),
        notes: notes.trim() || null,
      });
      if (!res.ok || !res.data) {
        setFeedback({
          type: "error",
          message: res.error ?? "Não foi possível atualizar a condição comercial.",
        });
        return;
      }
      setCondition(res.data);
      setDiscountInput(bpsToPercentInput(res.data.permanentDiscountBps));
      setCommissionOnly(res.data.commissionOnly);
      setNotes(res.data.notes ?? "");
      setReason("");
      setFeedback({
        type: "success",
        message:
          "Condição comercial atualizada com histórico versionado e auditoria.",
      });
      router.refresh();
    });
  }

  const activeBadgeLabel = formatCommercialConditionBadge({
    permanentDiscountBps: condition.permanentDiscountBps,
    commissionOnly: condition.commissionOnly,
  });

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2 text-base">
              <Percent className="h-4 w-4 text-primary" aria-hidden="true" />
              Condições comerciais especiais
            </CardTitle>
            <CardDescription>
              {subjectKind === "professional"
                ? "Aplicadas automaticamente quando este profissional consome serviços internos na unidade (Somente comissão permanece desligado no consumo profissional)."
                : "Aplicadas automaticamente em cada serviço da comanda no contexto deste salão. Desligadas por padrão."}
            </CardDescription>
          </div>
          <Badge variant={condition.isActive ? "accent" : "outline"}>
            {activeBadgeLabel}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {!condition.canManage ? (
          <p className="text-sm text-muted-foreground">
            Somente a gestão pode configurar ou alterar condições comerciais
            especiais.{" "}
            {condition.isActive
              ? "Os cálculos são aplicados automaticamente pelo sistema na comanda."
              : "Nenhuma condição especial ativa para esta pessoa."}
          </p>
        ) : (
          <>
            {feedback ? (
              <Alert
                variant={feedback.type === "error" ? "destructive" : "success"}
              >
                {feedback.message}
              </Alert>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                label="Desconto permanente (%)"
                htmlFor={discountId}
                hint="0% desliga. Ex.: 20 para 20%, 50 para 50%."
              >
                <Input
                  id={discountId}
                  inputMode="decimal"
                  value={discountInput}
                  onChange={(e) => setDiscountInput(e.target.value)}
                  placeholder="0"
                />
              </Field>

              <div className="flex flex-col justify-center rounded-[10px] border border-border bg-muted/40 p-3">
                <label
                  htmlFor={commissionOnlyId}
                  className="flex cursor-pointer items-start gap-2.5 text-sm font-medium text-foreground"
                >
                  <input
                    id={commissionOnlyId}
                    type="checkbox"
                    checked={subjectKind === "professional" ? false : commissionOnly}
                    disabled={subjectKind === "professional"}
                    onChange={(e) => setCommissionOnly(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
                  />
                  <span>
                    Somente comissão
                    <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                      {subjectKind === "professional"
                        ? "Desligado no consumo profissional (usa apenas desconto permanente)."
                        : "Cobra apenas a comissão original (executor recebe 100% do cobrado)."}
                    </span>
                  </span>
                </label>
              </div>
            </div>

            <div className="rounded-[10px] border border-border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
              <p className="font-medium text-foreground">
                Simulação ilustrativa (serviço R$ 100,00 · comissão original 50%)
              </p>
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
                <span>
                  Cobrança:{" "}
                  <strong className="text-foreground">
                    {formatCurrencyCentsPtBr(simulation.charge)}
                  </strong>
                </span>
                <span>
                  Executor:{" "}
                  <strong className="text-foreground">
                    {formatCurrencyCentsPtBr(simulation.executor)}
                  </strong>{" "}
                  ({simulation.effectivePct} do cobrado)
                </span>
                <span>
                  Salão (antes taxas/tributos):{" "}
                  <strong className="text-foreground">
                    {formatCurrencyCentsPtBr(simulation.salon)}
                  </strong>
                </span>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                label="Motivo da alteração"
                htmlFor={reasonId}
                required
                hint="Registrado na auditoria e no histórico versionado."
              >
                <Input
                  id={reasonId}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Ex.: Política comercial aprovada pela gestão"
                />
              </Field>

              <Field label="Observações internas (opcional)" htmlFor={notesId}>
                <Input
                  id={notesId}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Detalhes adicionais da condição"
                />
              </Field>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {condition.version > 0
                    ? `Versão ${condition.version}${condition.updatedByName ? ` · por ${condition.updatedByName}` : ""}`
                    : "Ainda não configurada (padrão OFF)"}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {condition.revisions.length > 0 ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setShowHistory((v) => !v)}
                  >
                    <History className="h-3.5 w-3.5" aria-hidden="true" />
                    Histórico ({condition.revisions.length})
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  onClick={handleSave}
                  disabled={pending}
                >
                  {pending ? "Salvando..." : "Salvar condição"}
                </Button>
              </div>
            </div>

            {showHistory && condition.revisions.length > 0 ? (
              <div className="space-y-1.5 rounded-[10px] border border-border bg-card p-3">
                <p className="text-xs font-medium text-foreground">
                  Revisões registradas (histórico imutável)
                </p>
                <ul className="space-y-1.5 text-xs">
                  {condition.revisions.map((rev) => (
                    <li
                      key={rev.id}
                      className="flex flex-wrap items-baseline justify-between gap-2 border-t border-border/60 pt-1.5 first:border-t-0 first:pt-0"
                    >
                      <div>
                        <span className="font-medium text-foreground">
                          v{rev.version} ·{" "}
                          {formatBpsPercentPtBr(rev.permanentDiscountBps)} ·{" "}
                          {rev.commissionOnly
                            ? "Somente comissão ON"
                            : "Somente comissão OFF"}
                        </span>
                        <span className="ml-2 text-muted-foreground">
                          {rev.reason}
                        </span>
                      </div>
                      <span className="text-muted-foreground tabular-nums">
                        {rev.changedByName ? `${rev.changedByName} · ` : ""}
                        {formatDateTimePtBr(rev.createdAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}

"use client";

import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  CreditCard,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useMemo, useRef, useState, useTransition } from "react";
import {
  cancelOrReverseCommandPaymentAction,
  recordCommandPaymentAction,
} from "@/app/actions/payments";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type {
  CommandKind,
  CommandStatus,
  ConsumptionSettlementMode,
} from "@/db/schema/commands";
import {
  calculateBpsCents,
  formatBpsPercentPtBr,
  formatCurrencyCentsPtBr,
  parseMoneyReaisToCents,
  splitInstallmentsLastAbsorbs,
} from "@/lib/money";
import {
  COMMAND_PAYMENT_STATUS_LABELS,
  type CommandPaymentDTO,
  type CommandPaymentsSummaryDTO,
  type PaymentMethodDTO,
} from "@/modules/payments/schemas";

const selectClassName =
  "flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}

function makePaymentIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `pay-${crypto.randomUUID()}`;
  }
  return `pay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function CommandPaymentsPanel({
  organizationSlug,
  locationSlug,
  commandId,
  commandKind = "customer",
  consumptionSettlementMode,
  commandStatus,
  commandVersion,
  canClose,
  parentPending,
  packageCoveredAmount=0,
  checkoutBlocked=false,
  isLegacyCutover,
  unperformedCount,
  onCheckout,
  onCloseCommissionDeduction,
  summary,
  methods,
  onPaymentsUpdated,
}: {
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  commandKind?: CommandKind;
  consumptionSettlementMode?: ConsumptionSettlementMode;
  commandStatus: CommandStatus;
  commandVersion: number;
  canClose: boolean;
  parentPending: boolean;
  packageCoveredAmount?:number;
  checkoutBlocked?:boolean;
  isLegacyCutover: boolean;
  unperformedCount: number;
  onCheckout: (nextSummary: CommandPaymentsSummaryDTO, nextVersion: number) => Promise<string | null>;
  onCloseCommissionDeduction?: (nextVersion: number) => Promise<string | null>;
  summary: CommandPaymentsSummaryDTO;
  methods: PaymentMethodDTO[];
  onPaymentsUpdated: (
    nextSummary: CommandPaymentsSummaryDTO,
    nextVersion: number,
  ) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [consumptionModeChoice, setConsumptionModeChoice] = useState<
    "standard_payment" | "commission_deduction"
  >("standard_payment");
  const isProfConsumption = commandKind === "professional_consumption";
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Formulário de recebimento direto: nenhuma modalidade é presumida.
  const submitting = useRef(false);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [selectedMethodId, setSelectedMethodId] = useState("");
  const [amountOverride, setAmountInput] = useState<string | null>(null);
  const amountInput = amountOverride ?? centsToInput(summary.remainingCents);
  const [tenderedOverride, setTenderedInput] = useState<string | null>(null);
  const tenderedInput = tenderedOverride ?? amountInput;
  const [cardBrand, setCardBrand] = useState("");
  const [installmentsCount, setInstallmentsCount] = useState("1");
  const [dueDate, setDueDate] = useState("");
  const [extRef, setExtRef] = useState("");
  const [payNotes, setPayNotes] = useState("");
  const [idemKey, setIdemKey] = useState(makePaymentIdempotencyKey);

  // Dialog remover / estornar lançamento
  const [removingPayment, setRemovingPayment] =
    useState<CommandPaymentDTO | null>(null);
  const [removeMode, setRemoveMode] = useState<"void" | "reverse">("void");
  const [removeReason, setRemoveReason] = useState("");
  const [removeError, setRemoveError] = useState<string | null>(null);

  const methodIdField = useId();
  const amountIdField = useId();
  const tenderedIdField = useId();
  const brandIdField = useId();
  const instIdField = useId();
  const dueDateIdField = useId();
  const extRefIdField = useId();
  const notesIdField = useId();
  const removeReasonId = useId();

  const isMutable =
    commandStatus === "open" || commandStatus === "ready_for_payment";

  const availableMethods = useMemo(
    () =>
      methods.filter(
        (m) =>
          m.status === "active" &&
          (m.methodType !== "credit_receivable" ||
            (!isProfConsumption && summary.permissions.canCreditSale)),
      ),
    [methods, isProfConsumption, summary.permissions.canCreditSale],
  );

  const selectedMethod = useMemo(
    () => availableMethods.find((m) => m.id === selectedMethodId) ?? null,
    [availableMethods, selectedMethodId],
  );

  const parsedAppliedCents = useMemo(() => {
    const val = parseMoneyReaisToCents(amountInput);
    return val !== null && !Number.isNaN(val) && val > 0 ? val : 0;
  }, [amountInput]);

  const parsedTenderedCents = useMemo(() => {
    if (!selectedMethod || selectedMethod.methodType !== "cash") {
      return parsedAppliedCents;
    }
    const val = parseMoneyReaisToCents(tenderedInput);
    if (val === null || Number.isNaN(val)) return parsedAppliedCents;
    return val;
  }, [selectedMethod, tenderedInput, parsedAppliedCents]);

  const previewChangeCents =
    selectedMethod?.methodType === "cash" &&
    parsedTenderedCents > parsedAppliedCents
      ? parsedTenderedCents - parsedAppliedCents
      : 0;

  // Prévia de taxa e parcelas determinísticas
  const previewSchedule = useMemo(() => {
    if (!selectedMethod || parsedAppliedCents <= 0) return null;
    const count = Math.max(
      1,
      Math.min(selectedMethod.maxInstallments, Number(installmentsCount) || 1),
    );
    const matchingRules = selectedMethod.rules.filter(
      (r) =>
        r.status === "active" &&
        count >= r.minInstallments &&
        count <= r.maxInstallments &&
        (r.cardBrand === null ||
          (cardBrand &&
            r.cardBrand.toLowerCase() === cardBrand.toLowerCase())),
    );
    matchingRules.sort((a, b) => {
      const aExact = a.cardBrand ? 1 : 0;
      const bExact = b.cardBrand ? 1 : 0;
      return bExact - aExact;
    });
    const feeBps = matchingRules[0]?.feeBps ?? selectedMethod.defaultFeeBps;
    const settleDays =
      matchingRules[0]?.settlementDays ?? selectedMethod.defaultSettlementDays;
    const feeCents = calculateBpsCents(parsedAppliedCents, feeBps);
    const parts = splitInstallmentsLastAbsorbs(parsedAppliedCents, count);
    return {
      feeBps,
      settleDays,
      feeCents,
      netCents: parsedAppliedCents - feeCents,
      parts,
    };
  }, [selectedMethod, parsedAppliedCents, installmentsCount, cardBrand]);

  function resetPaymentDraft() {
    setSelectedMethodId("");
    setAmountInput(null);
    setTenderedInput(null);
    setCardBrand("");
    setInstallmentsCount("1");
    setDueDate("");
    setExtRef("");
    setPayNotes("");
    setIdemKey(makePaymentIdempotencyKey());
  }

  function handleChangeMethod(nextId: string) {
    setSelectedMethodId(nextId);
    setCardBrand("");
    setInstallmentsCount("1");
    setTenderedInput(null);
    setDueDate("");
  }

  const paymentDraftValid =
    !!selectedMethod &&
    parsedAppliedCents > 0 &&
    parsedAppliedCents <= summary.remainingCents &&
    (!selectedMethod.acceptsCardBrand || selectedMethod.allowedBrands.length === 0 || !!cardBrand) &&
    (selectedMethod.methodType !== "cash" ||
      (Number.isFinite(parseMoneyReaisToCents(tenderedInput)) && parsedTenderedCents >= parsedAppliedCents)) &&
    (selectedMethod.methodType !== "credit_receivable" || !!dueDate);

  function handleSubmitPayment(closeAfter: boolean) {
    if (submitting.current || pending || parentPending || checkoutBlocked) return;
    setSheetError(null);
    setFeedback(null);
    if (closeAfter && !canClose) return;

    // Saldo integral já destinado: finaliza os lançamentos existentes, sem novo pagamento.
    if (closeAfter && summary.isFullyAllocated) {
      submitting.current = true;
      startTransition(async () => {
        try {
          const failure = await onCheckout(summary, commandVersion);
          if (failure) setFeedback({ type: "error", message: failure });
        } catch {
          setFeedback({ type: "error", message: "Não foi possível confirmar o fechamento. Confira a comanda atualizada antes de tentar novamente." });
          router.refresh();
        } finally {
          submitting.current = false;
        }
      });
      return;
    }
    if (!summary.permissions.canRecord || !selectedMethod || !paymentDraftValid) {
      setSheetError("Confira o meio de pagamento, valor e campos obrigatórios.");
      return;
    }
    if (closeAfter && parsedAppliedCents !== summary.remainingCents) {
      setSheetError("Destine todo o saldo antes do fechamento.");
      return;
    }
    const payload: Record<string, unknown> = {
      expectedCommandVersion: commandVersion,
      paymentMethodId: selectedMethod.id,
      appliedAmountCents: amountInput.trim(),
      ...(selectedMethod.methodType === "cash" && tenderedInput.trim()
        ? { tenderedAmountCents: tenderedInput.trim() }
        : {}),
      ...(selectedMethod.acceptsCardBrand ? { cardBrand: cardBrand || null } : {}),
      installmentsCount:
        selectedMethod.methodType === "credit_card" ||
        selectedMethod.methodType === "credit_receivable"
          ? Number(installmentsCount) || 1
          : 1,
      ...(selectedMethod.methodType === "credit_receivable"
        ? { dueDate }
        : {}),
      externalReference: extRef.trim() || null,
      notes: payNotes.trim() || null,
      idempotencyKey: idemKey,
    };

    submitting.current = true;
    startTransition(async () => {
      try {
        const res = await recordCommandPaymentAction({
          organizationSlug,
          locationSlug,
          commandId,
          input: payload,
        });
        if (!res.ok || !res.summary || !res.commandVersion) {
          setSheetError(res.error ?? "Não foi possível registrar o pagamento.");
          return;
        }
        onPaymentsUpdated(res.summary, res.commandVersion);
        resetPaymentDraft();
        // O lançamento ainda não é baixa de caixa. Se fechamento falhar,
        // permanece registrado para o usuário corrigir e finalizar, sem relançar.
        if (closeAfter) {
          if (
            res.commandVersion !== commandVersion + 1 ||
            res.summary.commandNetTotalCents - packageCoveredAmount !== summary.commandNetTotalCents ||
            res.summary.totalAppliedCents !== summary.commandNetTotalCents
          ) {
            setFeedback({
              type: "error",
              message: "Pagamento registrado, mas a comanda mudou. Confira os lançamentos antes de finalizar.",
            });
          } else {
            const failure = await onCheckout(res.summary, res.commandVersion);
            if (failure) setFeedback({
              type: "error",
              message: `${failure} Pagamento lançado, ainda não quitado. Corrija a pendência e finalize sem relançar.`,
            });
          }
        } else {
          setFeedback({
            type: "success",
            message: "Forma de pagamento registrada. Escolha como receber o saldo restante.",
          });
        }
      } catch {
        setFeedback({ type: "error", message: "Não foi possível confirmar o resultado. Confira a comanda atualizada antes de tentar novamente." });
      } finally {
        submitting.current = false;
        router.refresh();
      }
    });
  }

  function handleConfirmRemovePayment() {
    if (!removingPayment) return;
    setRemoveError(null);
    if (removeReason.trim().length < 3) {
      setRemoveError("Informe o motivo (mínimo 3 caracteres).");
      return;
    }

    startTransition(async () => {
      const res = await cancelOrReverseCommandPaymentAction({
        organizationSlug,
        locationSlug,
        commandId,
        paymentId: removingPayment.id,
        expectedCommandVersion: commandVersion,
        mode: removeMode,
        reason: removeReason.trim(),
      });
      if (!res.ok || !res.summary || !res.commandVersion) {
        setRemoveError(res.error ?? "Não foi possível alterar o lançamento.");
        return;
      }
      onPaymentsUpdated(res.summary, res.commandVersion);
      setRemovingPayment(null);
      setRemoveReason("");
      setFeedback({
        type: "success",
        message:
          removeMode === "reverse"
            ? "Pagamento estornado preservando o registro histórico."
            : "Lançamento removido antes do fechamento.",
      });
      router.refresh();
    });
  }

  const activePayments = summary.payments.filter(
    (p) => p.status === "staged" || p.status === "confirmed",
  );
  const reversedOrVoided = summary.payments.filter(
    (p) => p.status === "reversed" || p.status === "voided",
  );

  function handleSubmitCommissionDeduction() {
    if (
      submitting.current ||
      pending ||
      parentPending ||
      checkoutBlocked ||
      !onCloseCommissionDeduction
    ) {
      return;
    }
    setFeedback(null);
    submitting.current = true;
    startTransition(async () => {
      try {
        const failure = await onCloseCommissionDeduction(commandVersion);
        if (failure) setFeedback({ type: "error", message: failure });
      } catch {
        setFeedback({
          type: "error",
          message:
            "Não foi possível encerrar descontando da comissão. Atualize a comanda antes de tentar novamente.",
        });
        router.refresh();
      } finally {
        submitting.current = false;
      }
    });
  }

  return (
    <Card>
      <CardHeader className="px-3 py-3 sm:px-4">
        <CardTitle className="flex items-center gap-2 text-base">
          <CreditCard className="h-4 w-4 text-primary" aria-hidden="true" />
          {isProfConsumption ? "Quitação de consumo profissional" : "Pagamento"}{" "}
          {activePayments.length > 0 ? `(${activePayments.length} registrado(s))` : ""}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 px-3 pb-3 sm:px-4 sm:pb-4">
        {feedback ? (
          <Alert
            variant={feedback.type === "success" ? "success" : "destructive"}
          >
            {feedback.message}
          </Alert>
        ) : null}

        {isProfConsumption &&
        commandStatus === "closed" &&
        consumptionSettlementMode === "commission_deduction" ? (
          <Alert variant="info" title="Descontar da comissão">
            Quitada por abatimento único de{" "}
            <strong>{formatCurrencyCentsPtBr(summary.commandNetTotalCents)}</strong>{" "}
            no acerto quinzenal do profissional consumidor. Sem entrada no caixa
            e sem emissão fiscal.
          </Alert>
        ) : null}

        {isProfConsumption && isMutable && canClose ? (
          <div
            className="grid grid-cols-2 rounded-[10px] border border-border bg-muted/50 p-1 text-xs font-medium"
            role="radiogroup"
            aria-label="Modalidade de quitação do consumo profissional"
          >
            <button
              type="button"
              role="radio"
              aria-checked={consumptionModeChoice === "standard_payment"}
              onClick={() => setConsumptionModeChoice("standard_payment")}
              className={`min-h-9 rounded-[8px] px-2.5 transition-colors cursor-pointer ${
                consumptionModeChoice === "standard_payment"
                  ? "bg-primary text-primary-foreground"
                  : "text-foreground hover:bg-muted"
              }`}
            >
              Pagamento normal
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={consumptionModeChoice === "commission_deduction"}
              onClick={() => setConsumptionModeChoice("commission_deduction")}
              className={`min-h-9 rounded-[8px] px-2.5 transition-colors cursor-pointer ${
                consumptionModeChoice === "commission_deduction"
                  ? "bg-primary text-primary-foreground"
                  : "text-foreground hover:bg-muted"
              }`}
            >
              Descontar da comissão
            </button>
          </div>
        ) : null}

        {isProfConsumption &&
        isMutable &&
        canClose &&
        consumptionModeChoice === "commission_deduction" ? (
          <div className="space-y-3 rounded-[10px] border border-info-border bg-info-surface/60 p-3 text-xs">
            <p className="font-semibold text-foreground">
              Abatimento direto no acerto quinzenal
            </p>
            <p className="text-muted-foreground">
              Cria um débito único de{" "}
              <strong className="text-foreground">
                {formatCurrencyCentsPtBr(summary.commandNetTotalCents)}
              </strong>{" "}
              para o profissional consumidor, sem entrada fictícia no caixa e
              sem emissão fiscal. O profissional executor mantém sua comissão
              normalmente.
            </p>
            {activePayments.length > 0 ? (
              <Alert variant="warning">
                Remova os pagamentos já lançados abaixo antes de encerrar como
                &ldquo;Descontar da comissão&rdquo;.
              </Alert>
            ) : null}
            <Button
              type="button"
              variant="primary"
              size="md"
              className="w-full"
              disabled={
                pending ||
                parentPending ||
                checkoutBlocked ||
                activePayments.length > 0 ||
                summary.commandNetTotalCents <= 0
              }
              onClick={handleSubmitCommissionDeduction}
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              {pending
                ? "Encerrando..."
                : `Encerrar descontando ${formatCurrencyCentsPtBr(summary.commandNetTotalCents)} da comissão`}
            </Button>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span>Já destinado: <strong>{formatCurrencyCentsPtBr(summary.totalAppliedCents)}</strong></span>
          <span>Saldo a receber: <strong className={summary.remainingCents > 0 ? "text-warning" : "text-success"}>{formatCurrencyCentsPtBr(summary.remainingCents)}</strong></span>
        </div>

        {summary.totalChangeCents > 0 ? (
          <div className="flex items-center gap-2 rounded-[8px] border border-info-border bg-info-surface px-3 py-2 text-xs text-info">
            <Banknote className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Troco em dinheiro calculado:{" "}
              <strong>{formatCurrencyCentsPtBr(summary.totalChangeCents)}</strong>{" "}
              (recebido em espécie:{" "}
              {formatCurrencyCentsPtBr(summary.totalTenderedCents)}).
            </span>
          </div>
        ) : null}

        {activePayments.length === 0 ? (
          availableMethods.length === 0 ? <p className="text-xs text-muted-foreground">Nenhum meio de pagamento ativo configurado nesta unidade.</p> : null
        ) : (
          <div className="divide-y divide-border rounded-[10px] border border-border">
            {activePayments.map((pay) => (
              <div key={pay.id} className="p-3.5 space-y-2 text-xs">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold text-foreground">
                        {pay.methodNameSnapshot}
                      </span>
                      {pay.cardBrand ? (
                        <Badge variant="accent">{pay.cardBrand}</Badge>
                      ) : null}
                      {pay.installmentsCount > 1 ? (
                        <Badge variant="secondary">
                          {pay.installmentsCount}x
                        </Badge>
                      ) : null}
                      {pay.isCreditReceivable ? (
                        <Badge variant="warning">
                          <AlertTriangle
                            className="h-3 w-3"
                            aria-hidden="true"
                          />
                          A prazo (conta a receber)
                        </Badge>
                      ) : null}
                      <Badge
                        variant={
                          pay.status === "confirmed" ? "success" : "info"
                        }
                      >
                        {COMMAND_PAYMENT_STATUS_LABELS[pay.status]}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground">
                      Destino: {pay.destinationLabelSnapshot} · Liquidação
                      prevista: {pay.expectedSettlementDate.split("-").reverse().join("/")}
                      {pay.feeBpsSnapshot > 0
                        ? ` · Taxa ${formatBpsPercentPtBr(pay.feeBpsSnapshot)} (${formatCurrencyCentsPtBr(pay.feeAmountCents)}) · Líquido ${formatCurrencyCentsPtBr(pay.netAmountCents)}`
                        : " · Sem taxa"}
                    </p>
                    {pay.changeCents > 0 ? (
                      <p className="text-info">
                        Recebido em dinheiro:{" "}
                        {formatCurrencyCentsPtBr(pay.tenderedAmountCents)} ·
                        Troco: {formatCurrencyCentsPtBr(pay.changeCents)}
                      </p>
                    ) : null}
                    {pay.dueDate ? (
                      <p className="text-warning">
                        Vencimento a prazo:{" "}
                        {pay.dueDate.split("-").reverse().join("/")}
                      </p>
                    ) : null}
                    {pay.externalReference ? (
                      <p className="text-muted-foreground">
                        Ref. conciliação: {pay.externalReference}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    <span className="text-base font-semibold text-foreground">
                      {formatCurrencyCentsPtBr(pay.appliedAmountCents)}
                    </span>
                    {isMutable && pay.status === "staged" ? (
                      <div className="flex flex-wrap gap-1">
                        {summary.permissions.canRecord ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-xs text-destructive"
                            disabled={pending}
                            onClick={() => {
                              setRemovingPayment(pay);
                              setRemoveMode("void");
                              setRemoveReason("");
                              setRemoveError(null);
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            Remover
                          </Button>
                        ) : null}
                        {summary.permissions.canReverse ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 px-2 text-xs"
                            disabled={pending}
                            onClick={() => {
                              setRemovingPayment(pay);
                              setRemoveMode("reverse");
                              setRemoveReason("");
                              setRemoveError(null);
                            }}
                          >
                            <RotateCcw
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            Estornar
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>

                {pay.installments.length > 1 ? (
                  <div className="rounded-[8px] border border-border/70 bg-muted/35 p-2 space-y-1">
                    <p className="text-[11px] font-semibold text-muted-foreground">
                      Parcelas previstas (última parcela absorve centavos)
                    </p>
                    <div className="grid gap-1 sm:grid-cols-2">
                      {pay.installments.map((inst) => (
                        <div
                          key={inst.id}
                          className="flex items-center justify-between gap-2 text-[11px]"
                        >
                          <span>
                            {inst.installmentNumber}/{inst.totalInstallments} ·{" "}
                            {inst.expectedSettlementDate
                              .split("-")
                              .reverse()
                              .join("/")}
                          </span>
                          <span className="font-medium text-foreground">
                            {formatCurrencyCentsPtBr(inst.grossCents)}
                            {inst.feeCents > 0
                              ? ` (líq. ${formatCurrencyCentsPtBr(inst.netCents)})`
                              : ""}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}

        {isMutable &&
        !(
          isProfConsumption && consumptionModeChoice === "commission_deduction"
        ) &&
        summary.permissions.canRecord &&
        summary.remainingCents > 0 &&
        availableMethods.length > 0 ? (
        <div className="space-y-3 rounded-[10px] border border-border p-3">
          {sheetError ? <Alert variant="destructive">{sheetError}</Alert> : null}

          <fieldset className="space-y-1">
            <legend className="text-sm font-medium">Forma de pagamento <span className="text-destructive">*</span></legend>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Forma de pagamento">
              {availableMethods.map(m => (
                <label key={m.id} className={`relative inline-flex cursor-pointer items-center justify-center rounded-md border px-2.5 py-2 text-xs font-medium min-h-10 focus-within:ring-2 focus-within:ring-ring ${selectedMethodId === m.id ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card hover:bg-muted"}`}>
                  <input type="radio" name={methodIdField} value={m.id} checked={selectedMethodId === m.id}
                    onChange={() => handleChangeMethod(m.id)} className="sr-only" />
                  {m.name}
                </label>
              ))}
            </div>
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Valor aplicado na comanda (R$)" htmlFor={amountIdField} required>
              <Input
                id={amountIdField}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={amountInput}
                onChange={(e) => {
                  setAmountInput(e.target.value);
                  if (selectedMethod?.methodType === "cash") {
                    setTenderedInput(null);
                  }
                }}
              />
            </Field>

            {selectedMethod?.methodType === "cash" ? (
              <Field
                label="Valor recebido em espécie (R$)"
                htmlFor={tenderedIdField}
              >
                <Input
                  id={tenderedIdField}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={tenderedInput}
                  onChange={(e) => setTenderedInput(e.target.value)}
                />
              </Field>
            ) : null}
          </div>

          {selectedMethod?.methodType === "cash" && previewChangeCents > 0 ? (
            <Alert variant="info">
              Troco a devolver em dinheiro:{" "}
              <strong>{formatCurrencyCentsPtBr(previewChangeCents)}</strong>.
            </Alert>
          ) : null}

          {selectedMethod?.acceptsCardBrand && selectedMethod.allowedBrands.length > 0 ? (
            <Field label="Bandeira do cartão" htmlFor={brandIdField} required>
              <select
                id={brandIdField}
                value={cardBrand}
                onChange={(e) => setCardBrand(e.target.value)}
                className={selectClassName}
              >
                <option value="">Selecione a bandeira</option>
                {selectedMethod.allowedBrands.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}

          {selectedMethod &&
          (selectedMethod.methodType === "credit_card" ||
            selectedMethod.methodType === "credit_receivable") &&
          selectedMethod.maxInstallments > 1 ? (
            <Field label="Parcelas" htmlFor={instIdField}>
              <select
                id={instIdField}
                value={installmentsCount}
                onChange={(e) => setInstallmentsCount(e.target.value)}
                className={selectClassName}
              >
                {Array.from(
                  { length: selectedMethod.maxInstallments },
                  (_, idx) => idx + 1,
                ).map((n) => (
                  <option key={n} value={String(n)}>
                    {n}x
                  </option>
                ))}
              </select>
            </Field>
          ) : null}

          {selectedMethod?.methodType === "credit_receivable" ? (
            <Field
              label="Vencimento (conta a receber)"
              htmlFor={dueDateIdField}
              required
            >
              <Input
                id={dueDateIdField}
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
            </Field>
          ) : null}

          <details className="rounded-md border border-border p-2 text-xs">
            <summary className="cursor-pointer font-medium">Detalhes opcionais e previsão de taxa</summary>
            <div className="mt-2 space-y-2">
          {previewSchedule ? (
            <div className="rounded-[10px] border border-border bg-muted/40 p-3 text-xs space-y-1">
              <p className="font-semibold text-foreground">
                Prévia de taxa e liquidação (snapshot no lançamento)
              </p>
              <p className="text-muted-foreground">
                Taxa prevista: <strong>{formatBpsPercentPtBr(previewSchedule.feeBps)}</strong> (
                {formatCurrencyCentsPtBr(previewSchedule.feeCents)}) · Valor
                líquido previsto:{" "}
                <strong>{formatCurrencyCentsPtBr(previewSchedule.netCents)}</strong> ·
                Prazo: D+{previewSchedule.settleDays}
              </p>
              {previewSchedule.parts.length > 1 ? (
                <p className="text-muted-foreground">
                  Parcelas:{" "}
                  {previewSchedule.parts
                    .map(
                      (cents, idx) =>
                        `${idx + 1}ª ${formatCurrencyCentsPtBr(cents)}`,
                    )
                    .join(" · ")}
                </p>
              ) : null}
            </div>
          ) : null}

          <Field
            label="Referência externa opcional (NSU / comprovante)"
            htmlFor={extRefIdField}
            hint="Apenas referência não sensível para conciliação. Nunca digite número de cartão ou CVV."
          >
            <Input
              id={extRefIdField}
              type="text"
              autoComplete="off"
              placeholder="Ex.: NSU-12345 ou PIX-E2E-001"
              value={extRef}
              onChange={(e) => setExtRef(e.target.value)}
            />
          </Field>

          <Field label="Observações (opcional)" htmlFor={notesIdField}>
            <Input
              id={notesIdField}
              type="text"
              autoComplete="off"
              value={payNotes}
              onChange={(e) => setPayNotes(e.target.value)}
            />
          </Field>

            </div>
          </details>
          <div className="flex flex-wrap gap-2 items-center">
            <Button type="button" variant="outline" size="sm"
              disabled={pending || parentPending || checkoutBlocked || !paymentDraftValid || (canClose && parsedAppliedCents >= summary.remainingCents)}
              onClick={() => handleSubmitPayment(false)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {canClose ? "Adicionar forma de pagamento" : "Registrar pagamento"}
            </Button>
            {canClose && parsedAppliedCents < summary.remainingCents && selectedMethod ? (
              <span className="text-xs text-muted-foreground">Restante após este lançamento: {formatCurrencyCentsPtBr(summary.remainingCents - parsedAppliedCents)}</span>
            ) : null}
          </div>
        </div>
        ) : null}

        {isMutable &&
        canClose &&
        !(
          isProfConsumption && consumptionModeChoice === "commission_deduction"
        ) ? (
          <div className="space-y-2 border-t border-border pt-3">
            {unperformedCount > 0 ? <Alert variant="warning">Há {unperformedCount} serviço(s) pendente(s). Confira os itens antes do recebimento.</Alert> : null}
            {isLegacyCutover ? <p className="text-xs text-info">Espelhamento AppBeleza: registre somente valores efetivamente recebidos, sem cobrar novamente. Emissão fiscal suspensa.</p> : null}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs text-muted-foreground">{packageCoveredAmount>0?"Valor avulso a receber":"Total da comanda"}</p>
                <p className="text-xl font-bold">{formatCurrencyCentsPtBr(summary.commandNetTotalCents)}</p>
              </div>
              <Button type="button" variant="primary" size="md"
                className="bg-success text-white hover:bg-success/90 max-sm:w-full"
                disabled={pending || parentPending || checkoutBlocked || !(summary.isFullyAllocated || (summary.permissions.canRecord && paymentDraftValid && parsedAppliedCents === summary.remainingCents))}
                onClick={() => handleSubmitPayment(true)}>
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                {pending ? "Finalizando..." : "Finalizar comanda"}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">Confirme que o recebimento ocorreu (ou crédito a prazo autorizado). Não há cobrança automática.</p>
          </div>
        ) : null}

        {reversedOrVoided.length > 0 ? (
          <div className="space-y-1.5 border-t border-border/70 pt-3">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Lançamentos removidos / estornados ({reversedOrVoided.length})
            </p>
            {reversedOrVoided.map((pay) => (
              <div
                key={pay.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-border/70 bg-muted/25 px-3 py-2 text-xs text-muted-foreground"
              >
                <div>
                  <span className="line-through font-medium">
                    {pay.methodNameSnapshot} ·{" "}
                    {formatCurrencyCentsPtBr(pay.appliedAmountCents)}
                  </span>
                  {pay.reversalReason ? (
                    <span className="block text-[11px]">
                      Motivo: {pay.reversalReason}
                    </span>
                  ) : null}
                </div>
                <Badge variant="outline">
                  {COMMAND_PAYMENT_STATUS_LABELS[pay.status]}
                </Badge>
              </div>
            ))}
          </div>
        ) : null}
      </CardContent>

      {/* Dialog: Remover ou Estornar pagamento */}
      <ConfirmDialog
        open={removingPayment !== null}
        onOpenChange={(open) => {
          if (!open) setRemovingPayment(null);
        }}
        title={
          removeMode === "reverse"
            ? "Estornar pagamento lançado?"
            : "Remover lançamento pendente?"
        }
        description={
          removingPayment
            ? `O lançamento de ${formatCurrencyCentsPtBr(removingPayment.appliedAmountCents)} via ${removingPayment.methodNameSnapshot} será marcado como ${removeMode === "reverse" ? "estornado" : "removido"}, preservando o registro histórico.`
            : ""
        }
        confirmLabel={
          removeMode === "reverse" ? "Confirmar estorno" : "Remover lançamento"
        }
        destructive
        pending={pending}
        onConfirm={handleConfirmRemovePayment}
      >
        <div className="space-y-3">
          {removeError ? <Alert variant="destructive">{removeError}</Alert> : null}
          <Field label="Motivo obrigatório" htmlFor={removeReasonId} required>
            <Input
              id={removeReasonId}
              type="text"
              autoComplete="off"
              placeholder="Ex.: Cliente optou por alterar a forma de pagamento"
              value={removeReason}
              onChange={(e) => setRemoveReason(e.target.value)}
            />
          </Field>
        </div>
      </ConfirmDialog>
    </Card>
  );
}

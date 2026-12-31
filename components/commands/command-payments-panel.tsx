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
import { useId, useMemo, useState, useTransition } from "react";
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
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import type { CommandStatus } from "@/db/schema/commands";
import {
  calculateBpsCents,
  formatBpsPercentPtBr,
  formatCurrencyCentsPtBr,
  parseMoneyReaisToCents,
  splitInstallmentsLastAbsorbs,
} from "@/lib/money";
import { addDaysToIsoDate } from "@/lib/time-slots";
import {
  COMMAND_PAYMENT_STATUS_LABELS,
  PAYMENT_METHOD_TYPE_LABELS,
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
  commandStatus,
  commandVersion,
  todayIso,
  summary,
  methods,
  onPaymentsUpdated,
}: {
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  commandStatus: CommandStatus;
  commandVersion: number;
  todayIso: string;
  summary: CommandPaymentsSummaryDTO;
  methods: PaymentMethodDTO[];
  onPaymentsUpdated: (
    nextSummary: CommandPaymentsSummaryDTO,
    nextVersion: number,
  ) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Sheet novo lançamento
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [selectedMethodId, setSelectedMethodId] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [tenderedInput, setTenderedInput] = useState("");
  const [cardBrand, setCardBrand] = useState("");
  const [installmentsCount, setInstallmentsCount] = useState("1");
  const [dueDate, setDueDate] = useState(addDaysToIsoDate(todayIso, 30));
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
            summary.permissions.canCreditSale),
      ),
    [methods, summary.permissions.canCreditSale],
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

  function openAddPaymentSheet() {
    const first = availableMethods[0] ?? null;
    setSelectedMethodId(first?.id ?? "");
    const remStr = centsToInput(summary.remainingCents);
    setAmountInput(remStr);
    setTenderedInput(remStr);
    setCardBrand(first?.allowedBrands[0] ?? "");
    setInstallmentsCount("1");
    setDueDate(addDaysToIsoDate(todayIso, 30));
    setExtRef("");
    setPayNotes("");
    setSheetError(null);
    setIdemKey(makePaymentIdempotencyKey());
    setSheetOpen(true);
  }

  function handleChangeMethod(nextId: string) {
    setSelectedMethodId(nextId);
    const m = availableMethods.find((x) => x.id === nextId) ?? null;
    setCardBrand(m?.allowedBrands[0] ?? "");
    setInstallmentsCount("1");
    if (m?.methodType === "cash") {
      setTenderedInput(amountInput);
    }
  }

  function handleSubmitPayment() {
    if (!selectedMethod) {
      setSheetError("Selecione um meio de pagamento ativo.");
      return;
    }
    setSheetError(null);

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

    startTransition(async () => {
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
      setSheetOpen(false);
      setFeedback({
        type: "success",
        message: "Pagamento lançado na comanda com previsão de taxa e liquidação.",
      });
      router.refresh();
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

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <CreditCard className="h-4 w-4 text-primary" aria-hidden="true" />
              Pagamentos da comanda ({activePayments.length})
            </CardTitle>
            <CardDescription>
              Aceita pagamento dividido em múltiplos meios, troco exclusivo em
              dinheiro e parcelas determinísticas. Registro operacional sem
              integração automática com maquininha ou banco.
            </CardDescription>
          </div>

          {isMutable &&
          summary.permissions.canRecord &&
          summary.remainingCents > 0 &&
          availableMethods.length > 0 ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={pending}
              onClick={openAddPaymentSheet}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Lançar pagamento
            </Button>
          ) : null}
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {feedback ? (
          <Alert
            variant={feedback.type === "success" ? "success" : "destructive"}
          >
            {feedback.message}
          </Alert>
        ) : null}

        {/* Barra de conciliação do saldo da comanda */}
        <div className="grid gap-2.5 sm:grid-cols-4 rounded-[10px] border border-border bg-muted/40 p-3 text-xs">
          <div>
            <p className="text-muted-foreground">Total líquido</p>
            <p className="text-sm font-semibold text-foreground">
              {formatCurrencyCentsPtBr(summary.commandNetTotalCents)}
            </p>
          </div>
          <div>
            <p className="text-muted-foreground">Total lançado</p>
            <p className="text-sm font-semibold text-foreground">
              {formatCurrencyCentsPtBr(summary.totalAppliedCents)}
            </p>
          </div>
          <div>
            <p className="text-muted-foreground">Taxa / Líquido prev.</p>
            <p className="text-sm font-semibold text-foreground">
              {formatCurrencyCentsPtBr(summary.totalFeeCents)} /{" "}
              {formatCurrencyCentsPtBr(summary.totalNetExpectedCents)}
            </p>
          </div>
          <div>
            <p className="text-muted-foreground">Restante a destinar</p>
            <p
              className={
                summary.remainingCents > 0
                  ? "text-sm font-bold text-warning"
                  : "text-sm font-bold text-success"
              }
            >
              {formatCurrencyCentsPtBr(summary.remainingCents)}
            </p>
          </div>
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

        {isMutable && summary.remainingCents > 0 ? (
          <Alert variant="warning">
            Saldo restante de{" "}
            <strong>{formatCurrencyCentsPtBr(summary.remainingCents)}</strong>{" "}
            sem destinação. O fechamento da comanda fica indisponível até que
            100% do saldo esteja destinado.
          </Alert>
        ) : null}

        {isMutable && summary.isFullyAllocated ? (
          <Alert variant="success">
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              Valor integralmente destinado nos meios abaixo
              {summary.hasCreditReceivable
                ? " (inclui parcela a prazo identificada como conta a receber — não confundir com quitação à vista)."
                : ". Os lançamentos aguardam o fechamento atômico do caixa."}
            </span>
          </Alert>
        ) : null}

        {activePayments.length === 0 ? (
          <p className="text-xs text-muted-foreground py-2">
            {availableMethods.length === 0
              ? "Nenhum meio de pagamento ativo configurado nesta unidade."
              : "Nenhum pagamento lançado nesta comanda ainda."}
          </p>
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

      {/* Sheet: Lançar pagamento */}
      <Sheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        size="md"
        title="Lançar pagamento na comanda"
        description={`Saldo restante atual: ${formatCurrencyCentsPtBr(summary.remainingCents)}. Você pode dividir em vários meios de pagamento.`}
      >
        <div className="space-y-4">
          {sheetError ? <Alert variant="destructive">{sheetError}</Alert> : null}

          <Field label="Meio de pagamento" htmlFor={methodIdField} required>
            <select
              id={methodIdField}
              value={selectedMethodId}
              onChange={(e) => handleChangeMethod(e.target.value)}
              className={selectClassName}
            >
              {availableMethods.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({PAYMENT_METHOD_TYPE_LABELS[m.methodType]})
                </option>
              ))}
            </select>
          </Field>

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
                    setTenderedInput(e.target.value);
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

          {selectedMethod?.acceptsCardBrand ? (
            <Field label="Bandeira do cartão" htmlFor={brandIdField} required>
              <select
                id={brandIdField}
                value={cardBrand}
                onChange={(e) => setCardBrand(e.target.value)}
                className={selectClassName}
              >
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

          <Button
            type="button"
            variant="primary"
            size="md"
            className="w-full"
            disabled={pending || !selectedMethod}
            onClick={handleSubmitPayment}
          >
            {pending ? "Registrando..." : "Confirmar lançamento na comanda"}
          </Button>
        </div>
      </Sheet>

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

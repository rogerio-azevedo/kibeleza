"use client";

import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  CreditCard,
  Plus,
  RotateCcw,
  Wallet,
  XCircle,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useMemo, useState, useTransition } from "react";
import {
  cancelProfessionalAdvanceAction,
  confirmFortnightlySettlementAction,
  createProfessionalAdvanceAction,
  previewFortnightlySettlementAction,
  reverseFortnightlySettlementAction,
} from "@/app/actions/professional-settlement";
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
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTimePtBr } from "@/lib/format";
import {
  formatCurrencyCentsPtBr,
  parseMoneyReaisToCents,
  splitInstallmentsLastAbsorbs,
} from "@/lib/money";
import {
  ADVANCE_INSTALLMENT_STATUS_LABELS,
  CONSUMPTION_DEBIT_STATUS_LABELS,
  PROFESSIONAL_ADVANCE_STATUS_LABELS,
  SETTLEMENT_ADJUSTMENT_KIND_LABELS,
  type FortnightlySettlementPreviewDTO,
  type ProfessionalSettlementWorkspaceDTO,
} from "@/modules/professional-settlement/schemas";

const selectClassName =
  "flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function makeIdempotencyKey(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function formatIsoDateBr(iso: string): string {
  const [y, m, d] = iso.split("-");
  return y && m && d ? `${d}/${m}/${y}` : iso;
}

export function FortnightlySettlementPanel({
  organizationSlug,
  locationSlug,
  locationTimezone,
  todayIso,
  workspace,
  mode,
  canManagePayouts,
  canAdjust,
  initialProfessionalId,
  initialFortnightKey,
}: {
  organizationSlug: string;
  locationSlug: string;
  locationTimezone: string;
  todayIso: string;
  workspace: ProfessionalSettlementWorkspaceDTO;
  mode: "settlement" | "advances";
  canManagePayouts: boolean;
  canAdjust: boolean;
  initialProfessionalId?: string;
  initialFortnightKey?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Estado da prévia de acerto quinzenal
  const [selectedProfId, setSelectedProfId] = useState(
    workspace.professionals.some(p => p.id === initialProfessionalId) ? initialProfessionalId! : workspace.professionals[0]?.id ?? "",
  );
  const [selectedFortnightKey, setSelectedFortnightKey] = useState(
    workspace.fortnightOptions.some(fn => fn.fortnightKey === initialFortnightKey) ? initialFortnightKey! : workspace.defaultFortnightKey,
  );
  const [preview, setPreview] = useState<FortnightlySettlementPreviewDTO | null>(
    null,
  );
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [paymentReference, setPaymentReference] = useState("");
  const [settlementNotes, setSettlementNotes] = useState("");
  const [settlementIdemKey, setSettlementIdemKey] = useState(() =>
    makeIdempotencyKey("settle"),
  );

  // Dialog estornar acerto
  const [reversingPayoutId, setReversingPayoutId] = useState<string | null>(
    null,
  );
  const [reverseReason, setReverseReason] = useState("");
  const [reverseError, setReverseError] = useState<string | null>(null);

  // Sheet novo adiantamento
  const [advanceSheetOpen, setAdvanceSheetOpen] = useState(false);
  const [advProfId, setAdvProfId] = useState(
    workspace.professionals[0]?.id ?? "",
  );
  const [advAmountInput, setAdvAmountInput] = useState("");
  const [advInstallments, setAdvInstallments] = useState("1");
  const [advFirstFortnight, setAdvFirstFortnight] = useState(
    workspace.defaultFortnightKey,
  );
  const [advDisbursementDate, setAdvDisbursementDate] = useState(todayIso);
  const [advAccountId, setAdvAccountId] = useState("");
  const [advRef, setAdvRef] = useState("");
  const [advReason, setAdvReason] = useState("");
  const [advError, setAdvError] = useState<string | null>(null);
  const [advIdemKey, setAdvIdemKey] = useState(() =>
    makeIdempotencyKey("adv"),
  );

  // Dialog cancelar adiantamento
  const [cancellingAdvanceId, setCancellingAdvanceId] = useState<string | null>(
    null,
  );
  const [cancelAdvReason, setCancelAdvReason] = useState("");
  const [cancelAdvError, setCancelAdvError] = useState<string | null>(null);

  const profSelectId = useId();
  const fnSelectId = useId();
  const payRefId = useId();
  const payNotesId = useId();
  const revReasonId = useId();
  const advProfFieldId = useId();
  const advAmountFieldId = useId();
  const advInstFieldId = useId();
  const advFnFieldId = useId();
  const advDateFieldId = useId();
  const advAccFieldId = useId();
  const advRefFieldId = useId();
  const advReasonFieldId = useId();
  const cancelAdvReasonId = useId();

  const advanceInstallmentPreview = useMemo(() => {
    const cents = parseMoneyReaisToCents(advAmountInput);
    const count = Number(advInstallments) || 1;
    if (cents === null || Number.isNaN(cents) || cents <= 0 || count < 1 || count > 24 || cents < count) {
      return null;
    }
    return splitInstallmentsLastAbsorbs(cents, count);
  }, [advAmountInput, advInstallments]);

  function handleLoadPreview() {
    if (!selectedProfId || !selectedFortnightKey) {
      setPreviewError("Selecione um profissional e uma quinzena.");
      return;
    }
    setPreviewError(null);
    setFeedback(null);
    startTransition(async () => {
      const res = await previewFortnightlySettlementAction({
        organizationSlug,
        locationSlug,
        professionalProfileId: selectedProfId,
        fortnightKey: selectedFortnightKey,
      });
      if (!res.ok || !res.data) {
        setPreview(null);
        setPreviewError(
          res.error ?? "Não foi possível carregar a prévia do acerto.",
        );
        return;
      }
      setPreview(res.data);
      setSettlementIdemKey(makeIdempotencyKey("settle"));
    });
  }

  function handleConfirmSettlement() {
    if (!preview || !preview.canConfirm) return;
    setPreviewError(null);
    setFeedback(null);
    startTransition(async () => {
      const res = await confirmFortnightlySettlementAction({
        organizationSlug,
        locationSlug,
        professionalProfileId: preview.professionalProfileId,
        fortnightKey: preview.fortnightKey,
        previewDigest: preview.previewDigest,
        paymentReference: paymentReference.trim() || null,
        notes: settlementNotes.trim() || null,
        idempotencyKey: settlementIdemKey,
      });
      if (!res.ok || !res.data) {
        setPreviewError(
          res.error ?? "Não foi possível confirmar o acerto quinzenal.",
        );
        return;
      }
      setPreview(null);
      setPaymentReference("");
      setSettlementNotes("");
      setFeedback({
        type: "success",
        message: `Acerto quinzenal confirmado para ${res.data.professionalName} (${res.data.fortnightKey ?? ""}) · Líquido ${formatCurrencyCentsPtBr(res.data.totalPayoutCents)}. Nenhuma transferência bancária externa foi executada.`,
      });
      router.refresh();
    });
  }

  function handleConfirmReverseSettlement() {
    if (!reversingPayoutId) return;
    setReverseError(null);
    if (reverseReason.trim().length < 3) {
      setReverseError("Informe o motivo do estorno (mínimo 3 caracteres).");
      return;
    }
    startTransition(async () => {
      const res = await reverseFortnightlySettlementAction({
        organizationSlug,
        locationSlug,
        payoutId: reversingPayoutId,
        reason: reverseReason.trim(),
      });
      if (!res.ok) {
        setReverseError(res.error ?? "Não foi possível estornar o acerto.");
        return;
      }
      setReversingPayoutId(null);
      setReverseReason("");
      setFeedback({
        type: "success",
        message:
          "Acerto estornado de forma compensatória. Comissões, gorjetas, consumos e parcelas foram reabertos.",
      });
      router.refresh();
    });
  }

  function handleOpenAdvanceSheet() {
    setAdvProfId(workspace.professionals[0]?.id ?? "");
    setAdvAmountInput("");
    setAdvInstallments("1");
    setAdvFirstFortnight(workspace.defaultFortnightKey);
    setAdvDisbursementDate(todayIso);
    setAdvAccountId("");
    setAdvRef("");
    setAdvReason("");
    setAdvError(null);
    setAdvIdemKey(makeIdempotencyKey("adv"));
    setAdvanceSheetOpen(true);
  }

  function handleCreateAdvance() {
    setAdvError(null);
    const amountCents = parseMoneyReaisToCents(advAmountInput);
    const count = Number(advInstallments) || 1;
    if (!advProfId) {
      setAdvError("Selecione o profissional.");
      return;
    }
    if (amountCents === null || Number.isNaN(amountCents) || amountCents <= 0) {
      setAdvError("Informe um valor válido em reais (ex.: 300,00).");
      return;
    }
    if (advReason.trim().length < 3) {
      setAdvError("Informe o motivo do adiantamento (mínimo 3 caracteres).");
      return;
    }

    startTransition(async () => {
      const res = await createProfessionalAdvanceAction({
        organizationSlug,
        locationSlug,
        professionalProfileId: advProfId,
        totalAmountCents: amountCents,
        installmentsCount: count,
        firstFortnightKey: advFirstFortnight,
        disbursementDate: advDisbursementDate,
        financialAccountId: advAccountId || null,
        paymentReference: advRef.trim() || null,
        reason: advReason.trim(),
        idempotencyKey: advIdemKey,
      });
      if (!res.ok || !res.data) {
        setAdvError(res.error ?? "Não foi possível registrar o adiantamento.");
        return;
      }
      setAdvanceSheetOpen(false);
      setFeedback({
        type: "success",
        message: `Adiantamento de ${formatCurrencyCentsPtBr(res.data.totalAmountCents)} registrado para ${res.data.professionalName} em ${res.data.installmentsCount}x.`,
      });
      router.refresh();
    });
  }

  function handleConfirmCancelAdvance() {
    if (!cancellingAdvanceId) return;
    setCancelAdvError(null);
    if (cancelAdvReason.trim().length < 3) {
      setCancelAdvError("Informe o motivo do cancelamento (mínimo 3 caracteres).");
      return;
    }
    startTransition(async () => {
      const res = await cancelProfessionalAdvanceAction({
        organizationSlug,
        locationSlug,
        advanceId: cancellingAdvanceId,
        reason: cancelAdvReason.trim(),
      });
      if (!res.ok) {
        setCancelAdvError(
          res.error ?? "Não foi possível cancelar o adiantamento.",
        );
        return;
      }
      setCancellingAdvanceId(null);
      setCancelAdvReason("");
      setFeedback({
        type: "success",
        message:
          "Adiantamento cancelado com preservação de auditoria e compensação financeira quando aplicável.",
      });
      router.refresh();
    });
  }

  if (mode === "advances") {
    return (
      <div className="space-y-4">
        {feedback ? (
          <Alert
            variant={feedback.type === "success" ? "success" : "destructive"}
          >
            {feedback.message}
          </Alert>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-foreground">
              Adiantamentos parcelados por quinzena
            </h2>
            <p className="text-xs text-muted-foreground">
              Saída financeira efetiva única (opcional no caixa/banco, sem
              afetar receita) com imputação automática nas quinzenas futuras.
            </p>
          </div>
          {canManagePayouts ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              className="min-h-10"
              onClick={handleOpenAdvanceSheet}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Novo adiantamento
            </Button>
          ) : null}
        </div>

        {workspace.advances.length === 0 ? (
          <EmptyState
            icon={<Wallet className="h-5 w-5" aria-hidden="true" />}
            title="Nenhum adiantamento registrado"
            description="Registre adiantamentos para abater automaticamente nas próximas quinzenas do acerto profissional."
          />
        ) : (
          <div className="space-y-3">
            {workspace.advances.map((adv) => (
              <Card key={adv.id}>
                <CardContent className="p-4 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-foreground">
                          {adv.professionalName}
                        </span>
                        <Badge
                          variant={
                            adv.status === "settled"
                              ? "success"
                              : adv.status === "cancelled"
                                ? "destructive"
                                : "info"
                          }
                        >
                          {PROFESSIONAL_ADVANCE_STATUS_LABELS[adv.status]}
                        </Badge>
                        <Badge variant="outline">
                          {adv.installmentsCount}x a partir de{" "}
                          {adv.firstFortnightKey}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Desembolso em {formatIsoDateBr(adv.disbursementDate)}
                        {adv.financialAccountName
                          ? ` · Conta: ${adv.financialAccountName}`
                          : " · Controle interno (sem lançamento em conta)"}
                        {adv.paymentReference
                          ? ` · Ref.: ${adv.paymentReference}`
                          : ""}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Motivo: {adv.reason}
                      </p>
                      {adv.cancellationReason ? (
                        <p className="text-xs text-destructive">
                          Cancelado: {adv.cancellationReason}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex flex-col items-end gap-1.5">
                      <div className="text-right">
                        <p className="text-base font-bold tabular-nums text-foreground">
                          {formatCurrencyCentsPtBr(adv.totalAmountCents)}
                        </p>
                        <p className="text-[11px] text-muted-foreground tabular-nums">
                          Abatido: {formatCurrencyCentsPtBr(adv.deductedTotalCents)} · Saldo:{" "}
                          <strong>
                            {formatCurrencyCentsPtBr(adv.remainingTotalCents)}
                          </strong>
                        </p>
                      </div>
                      {canManagePayouts && adv.canCancel ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-8 px-2 text-xs text-destructive"
                          disabled={pending}
                          onClick={() => {
                            setCancellingAdvanceId(adv.id);
                            setCancelAdvReason("");
                            setCancelAdvError(null);
                          }}
                        >
                          <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          Cancelar
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5 border-t border-border/70 pt-2">
                    {adv.installments.map((inst) => (
                      <div
                        key={inst.id}
                        className="rounded-[8px] border border-border bg-muted/40 px-2.5 py-1 text-[11px] tabular-nums"
                      >
                        <span className="font-semibold">
                          {inst.installmentNumber}/{inst.totalInstallments}
                        </span>{" "}
                        · {inst.targetFortnightKey} ·{" "}
                        <strong>{formatCurrencyCentsPtBr(inst.amountCents)}</strong>{" "}
                        ({ADVANCE_INSTALLMENT_STATUS_LABELS[inst.status]}
                        {inst.status === "partially_deducted"
                          ? `, resta ${formatCurrencyCentsPtBr(inst.remainingCents)}`
                          : ""}
                        )
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        {/* Sheet: Novo adiantamento */}
        <Sheet
          open={advanceSheetOpen}
          onOpenChange={setAdvanceSheetOpen}
          size="md"
          title="Registrar adiantamento profissional"
          description="Cria uma única saída financeira (se conta selecionada) e distribui o abatimento nas quinzenas futuras."
        >
          <div className="space-y-4">
            {advError ? <Alert variant="destructive">{advError}</Alert> : null}
            <Field label="Profissional" htmlFor={advProfFieldId} required>
              <select
                id={advProfFieldId}
                className={selectClassName}
                value={advProfId}
                onChange={(e) => setAdvProfId(e.target.value)}
              >
                <option value="">Selecione...</option>
                {workspace.professionals.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Valor total (R$)" htmlFor={advAmountFieldId} required>
                <Input
                  id={advAmountFieldId}
                  type="text"
                  inputMode="decimal"
                  placeholder="300,00"
                  value={advAmountInput}
                  onChange={(e) => setAdvAmountInput(e.target.value)}
                />
              </Field>
              <Field label="Parcelas (quinzenas)" htmlFor={advInstFieldId} required>
                <select
                  id={advInstFieldId}
                  className={selectClassName}
                  value={advInstallments}
                  onChange={(e) => setAdvInstallments(e.target.value)}
                >
                  {Array.from({ length: 12 }, (_, idx) => idx + 1).map((n) => (
                    <option key={n} value={String(n)}>
                      {n}x
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Primeira quinzena de desconto" htmlFor={advFnFieldId} required>
                <select
                  id={advFnFieldId}
                  className={selectClassName}
                  value={advFirstFortnight}
                  onChange={(e) => setAdvFirstFortnight(e.target.value)}
                >
                  {workspace.fortnightOptions.map((fn) => (
                    <option key={fn.fortnightKey} value={fn.fortnightKey}>
                      {fn.fortnightKey} · {fn.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Data do desembolso" htmlFor={advDateFieldId} required>
                <Input
                  id={advDateFieldId}
                  type="date"
                  value={advDisbursementDate}
                  onChange={(e) => setAdvDisbursementDate(e.target.value)}
                />
              </Field>
            </div>

            {advanceInstallmentPreview ? (
              <div className="rounded-[10px] border border-border bg-muted/40 p-3 text-xs space-y-1">
                <p className="font-semibold text-foreground">
                  Prévia das parcelas (última absorve centavos)
                </p>
                <p className="text-muted-foreground tabular-nums">
                  {advanceInstallmentPreview
                    .map(
                      (cents, idx) =>
                        `${idx + 1}ª ${formatCurrencyCentsPtBr(cents)}`,
                    )
                    .join(" · ")}
                </p>
              </div>
            ) : null}

            <Field
              label="Conta financeira de saída (opcional)"
              htmlFor={advAccFieldId}
              hint="Se selecionada, lança uma única saída no razão financeiro (sem afetar receita). Para caixa físico, exige turno aberto."
            >
              <select
                id={advAccFieldId}
                className={selectClassName}
                value={advAccountId}
                onChange={(e) => setAdvAccountId(e.target.value)}
              >
                <option value="">Somente controle interno (sem lançamento em conta)</option>
                {workspace.financialAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Referência (opcional)" htmlFor={advRefFieldId}>
              <Input
                id={advRefFieldId}
                type="text"
                placeholder="Ex.: PIX-001 ou Recibo #12"
                value={advRef}
                onChange={(e) => setAdvRef(e.target.value)}
              />
            </Field>

            <Field label="Motivo obrigatório" htmlFor={advReasonFieldId} required>
              <Input
                id={advReasonFieldId}
                type="text"
                placeholder="Ex.: Adiantamento quinzenal solicitado"
                value={advReason}
                onChange={(e) => setAdvReason(e.target.value)}
              />
            </Field>

            <Button
              type="button"
              variant="primary"
              size="md"
              className="w-full"
              disabled={pending}
              onClick={handleCreateAdvance}
            >
              {pending ? "Registrando..." : "Salvar adiantamento"}
            </Button>
          </div>
        </Sheet>

        {/* Dialog: Cancelar adiantamento */}
        <ConfirmDialog
          open={cancellingAdvanceId !== null}
          onOpenChange={(o) => {
            if (!o) setCancellingAdvanceId(null);
          }}
          title="Cancelar adiantamento"
          description="Somente adiantamentos sem parcelas abatidas podem ser cancelados. Se houve saída financeira, será gerado um estorno compensatório."
          confirmLabel={pending ? "Cancelando..." : "Confirmar cancelamento"}
          destructive
          pending={pending}
          onConfirm={handleConfirmCancelAdvance}
        >
          <div className="space-y-2">
            {cancelAdvError ? (
              <Alert variant="destructive">{cancelAdvError}</Alert>
            ) : null}
            <Field label="Motivo obrigatório" htmlFor={cancelAdvReasonId} required>
              <Input
                id={cancelAdvReasonId}
                type="text"
                value={cancelAdvReason}
                onChange={(e) => setCancelAdvReason(e.target.value)}
                placeholder="Ex.: Lançado para quinzena incorreta"
              />
            </Field>
          </div>
        </ConfirmDialog>
      </div>
    );
  }

  // Modo: Acerto quinzenal
  return (
    <div className="space-y-4">
      {feedback ? (
        <Alert
          variant={feedback.type === "success" ? "success" : "destructive"}
        >
          {feedback.message}
        </Alert>
      ) : null}

      {/* Prévia e confirmação de acerto quinzenal */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Calculator className="h-4 w-4 text-primary" aria-hidden="true" />
            Prévia de acerto quinzenal
          </CardTitle>
          <CardDescription>
            Fórmula: comissões apuradas + gorjetas + ajustes compensatórios −
            consumos profissionais − parcelas vencidas de adiantamentos =
            líquido (nunca negativo; saldo excedente carrega automaticamente).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
            <Field label="Profissional" htmlFor={profSelectId}>
              <select
                id={profSelectId}
                className={selectClassName}
                value={selectedProfId}
                onChange={(e) => {
                  setSelectedProfId(e.target.value);
                  setPreview(null);
                  setPreviewError(null);
                }}
              >
                <option value="">Selecione...</option>
                {workspace.professionals.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Quinzena" htmlFor={fnSelectId}>
              <select
                id={fnSelectId}
                className={selectClassName}
                value={selectedFortnightKey}
                onChange={(e) => {
                  setSelectedFortnightKey(e.target.value);
                  setPreview(null);
                  setPreviewError(null);
                }}
              >
                {workspace.fortnightOptions.map((fn) => (
                  <option key={fn.fortnightKey} value={fn.fortnightKey}>
                    {fn.fortnightKey} · {fn.label}
                  </option>
                ))}
              </select>
            </Field>

            <Button
              type="button"
              variant="primary"
              className="min-h-11"
              disabled={pending || !selectedProfId}
              onClick={handleLoadPreview}
            >
              <Calculator className="h-4 w-4" aria-hidden="true" />
              {pending ? "Calculando..." : "Calcular prévia"}
            </Button>
          </div>

          {previewError ? (
            <Alert variant="destructive">{previewError}</Alert>
          ) : null}

          {preview ? (
            <div className="space-y-4 rounded-[12px] border border-border bg-muted/25 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-foreground">
                    {preview.professionalName} · {preview.fortnightKey}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {preview.fortnightLabel}
                  </p>
                </div>
                <Badge variant={preview.canConfirm ? "success" : "warning"}>
                  {preview.canConfirm
                    ? "Pronto para confirmar"
                    : "Bloqueado / sem elegíveis"}
                </Badge>
              </div>

              {preview.legacyDueHeldCount > 0 ? (
                <Alert variant="warning" title="Proteção de corte legado ativa">
                  Há {preview.legacyDueHeldCount} lançamento(s) legado(s) retido(s)
                  somando {formatCurrencyCentsPtBr(preview.legacyDueHeldCents)}{" "}
                  nesta quinzena. O acerto automático permanece bloqueado até
                  conciliação autorizada.
                </Alert>
              ) : preview.blockReason ? (
                <Alert variant="info">{preview.blockReason}</Alert>
              ) : null}

              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4 text-xs">
                <div className="rounded-[10px] border border-border bg-card p-3">
                  <p className="text-muted-foreground">Comissões + Gorjetas</p>
                  <p className="mt-1 text-base font-semibold tabular-nums text-foreground">
                    {formatCurrencyCentsPtBr(
                      preview.totalCommissionCents + preview.totalTipsCents,
                    )}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    Comissão {formatCurrencyCentsPtBr(preview.totalCommissionCents)} · Gorjeta{" "}
                    {formatCurrencyCentsPtBr(preview.totalTipsCents)}
                  </p>
                </div>
                <div className="rounded-[10px] border border-border bg-card p-3">
                  <p className="text-muted-foreground">Ajustes compensatórios</p>
                  <p className="mt-1 text-base font-semibold tabular-nums text-foreground">
                    {preview.totalAdjustmentsCents >= 0 ? "+" : "−"}{" "}
                    {formatCurrencyCentsPtBr(
                      Math.abs(preview.totalAdjustmentsCents),
                    )}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {preview.adjustments.filter((a) => a.applied).length} ajuste(s) aplicado(s)
                  </p>
                </div>
                <div className="rounded-[10px] border border-border bg-card p-3">
                  <p className="text-muted-foreground">Abatimentos aplicados</p>
                  <p className="mt-1 text-base font-semibold tabular-nums text-destructive">
                    − {formatCurrencyCentsPtBr(preview.totalDeductionsCents)}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    Consumo {formatCurrencyCentsPtBr(preview.totalConsumptionDeductionsCents)} · Adiant.{" "}
                    {formatCurrencyCentsPtBr(preview.totalAdvanceDeductionsCents)}
                  </p>
                </div>
                <div className="rounded-[10px] border border-success-border bg-success-surface p-3">
                  <p className="font-medium text-foreground">Líquido a repassar</p>
                  <p className="mt-1 text-lg font-bold tabular-nums text-success">
                    {formatCurrencyCentsPtBr(preview.totalPayoutCents)}
                  </p>
                  {preview.carryForwardDebtCents > 0 ? (
                    <p className="text-[11px] text-warning font-medium">
                      Saldo carregado: {formatCurrencyCentsPtBr(preview.carryForwardDebtCents)}
                    </p>
                  ) : (
                    <p className="text-[11px] text-muted-foreground">
                      Sem saldo devedor carregado
                    </p>
                  )}
                </div>
              </div>

              {preview.futureAdvanceInstallmentsCents > 0 ? (
                <p className="text-xs text-muted-foreground">
                  Parcelas futuras de adiantamentos (quinzenas posteriores, não
                  abatidas agora):{" "}
                  <strong className="tabular-nums">
                    {formatCurrencyCentsPtBr(preview.futureAdvanceInstallmentsCents)}
                  </strong>
                </p>
              ) : null}

              {/* Detalhamento de abatimentos */}
              {preview.consumptionDeductions.length > 0 ||
              preview.advanceDeductions.length > 0 ||
              preview.adjustments.length > 0 ? (
                <div className="space-y-2 border-t border-border/70 pt-3 text-xs">
                  {preview.consumptionDeductions.length > 0 ? (
                    <div>
                      <p className="font-semibold text-foreground mb-1">
                        Consumos profissionais a abater ({preview.consumptionDeductions.length})
                      </p>
                      <div className="space-y-1">
                        {preview.consumptionDeductions.map((d) => (
                          <div
                            key={d.consumptionDebitId}
                            className="flex flex-wrap justify-between gap-2 rounded-[8px] border border-border bg-card px-2.5 py-1.5"
                          >
                            <span>
                              Comanda #{d.commandNumber} ({formatIsoDateBr(d.occurredDate)})
                            </span>
                            <span className="tabular-nums">
                              − {formatCurrencyCentsPtBr(d.appliedCents)}
                              {d.balanceAfterCents > 0
                                ? ` (carrega ${formatCurrencyCentsPtBr(d.balanceAfterCents)})`
                                : " (quitado)"}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {preview.advanceDeductions.length > 0 ? (
                    <div>
                      <p className="font-semibold text-foreground mb-1">
                        Parcelas de adiantamentos vencidas ({preview.advanceDeductions.length})
                      </p>
                      <div className="space-y-1">
                        {preview.advanceDeductions.map((d) => (
                          <div
                            key={d.advanceInstallmentId}
                            className="flex flex-wrap justify-between gap-2 rounded-[8px] border border-border bg-card px-2.5 py-1.5"
                          >
                            <span>
                              Parcela {d.installmentNumber}/{d.totalInstallments} ·{" "}
                              {d.targetFortnightKey}
                            </span>
                            <span className="tabular-nums">
                              − {formatCurrencyCentsPtBr(d.appliedCents)}
                              {d.balanceAfterCents > 0
                                ? ` (carrega ${formatCurrencyCentsPtBr(d.balanceAfterCents)})`
                                : " (quitada)"}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {preview.adjustments.length > 0 ? (
                    <div>
                      <p className="font-semibold text-foreground mb-1">
                        Ajustes compensatórios ({preview.adjustments.length})
                      </p>
                      <div className="space-y-1">
                        {preview.adjustments.map((a) => (
                          <div
                            key={a.id}
                            className="flex flex-wrap justify-between gap-2 rounded-[8px] border border-border bg-card px-2.5 py-1.5"
                          >
                            <span>
                              {SETTLEMENT_ADJUSTMENT_KIND_LABELS[a.adjustmentKind]} ·{" "}
                              {a.reason}
                            </span>
                            <span className="tabular-nums font-medium">
                              {a.signedAmountCents > 0 ? "+" : "−"}{" "}
                              {formatCurrencyCentsPtBr(Math.abs(a.signedAmountCents))}
                              {!a.applied ? " (adiado)" : ""}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {canManagePayouts && preview.canConfirm ? (
                <div className="space-y-3 border-t border-border pt-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field
                      label="Referência do pagamento (opcional)"
                      htmlFor={payRefId}
                    >
                      <Input
                        id={payRefId}
                        type="text"
                        placeholder="Ex.: PIX-Q1-2027 ou Comprovante #04"
                        value={paymentReference}
                        onChange={(e) => setPaymentReference(e.target.value)}
                      />
                    </Field>
                    <Field label="Observações (opcional)" htmlFor={payNotesId}>
                      <Input
                        id={payNotesId}
                        type="text"
                        placeholder="Ex.: Conferido com o profissional"
                        value={settlementNotes}
                        onChange={(e) => setSettlementNotes(e.target.value)}
                      />
                    </Field>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">
                      Baixa interna auditável. Não executa transferência bancária
                      automática.
                    </p>
                    <Button
                      type="button"
                      variant="primary"
                      className="bg-success text-white hover:bg-success/90 min-h-11"
                      disabled={pending}
                      onClick={handleConfirmSettlement}
                    >
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      {pending
                        ? "Confirmando..."
                        : `Confirmar acerto (${formatCurrencyCentsPtBr(preview.totalPayoutCents)})`}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Consumos profissionais em aberto */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <CreditCard className="h-4 w-4 text-primary" aria-hidden="true" />
            Consumos profissionais pendentes de abatimento (
            {workspace.openConsumptionDebits.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {workspace.openConsumptionDebits.length === 0 ? (
            <p className="px-4 py-5 text-xs text-muted-foreground">
              Nenhum consumo profissional pendente de abatimento nesta unidade.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Profissional</TableHead>
                    <TableHead>Comanda</TableHead>
                    <TableHead>Data</TableHead>
                    <TableHead className="text-right">Original</TableHead>
                    <TableHead className="text-right">Saldo a abater</TableHead>
                    <TableHead>Situação</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {workspace.openConsumptionDebits.map((debit) => (
                    <TableRow key={debit.id}>
                      <TableCell className="font-medium">
                        {debit.professionalName}
                      </TableCell>
                      <TableCell className="tabular-nums">
                        #{debit.commandNumber}
                      </TableCell>
                      <TableCell className="tabular-nums text-xs">
                        {formatIsoDateBr(debit.occurredDate)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatCurrencyCentsPtBr(debit.originalAmountCents)}
                      </TableCell>
                      <TableCell className="text-right font-semibold tabular-nums text-destructive">
                        {formatCurrencyCentsPtBr(debit.remainingAmountCents)}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            debit.status === "partially_deducted"
                              ? "warning"
                              : "secondary"
                          }
                        >
                          {CONSUMPTION_DEBIT_STATUS_LABELS[debit.status]}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Histórico de acertos quinzenais */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">
            Histórico de acertos quinzenais ({workspace.settlementHistory.filter((s) => s.fortnightKey !== null).length})
          </CardTitle>
        </CardHeader>
        <CardContent className="divide-y divide-border p-0">
          {workspace.settlementHistory.filter((s) => s.fortnightKey !== null)
            .length === 0 ? (
            <p className="px-4 py-5 text-xs text-muted-foreground">
              Nenhum acerto quinzenal confirmado nesta unidade ainda.
            </p>
          ) : (
            workspace.settlementHistory
              .filter((s) => s.fortnightKey !== null)
              .map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-foreground">
                        {item.professionalName}
                      </span>
                      <Badge variant="outline">{item.fortnightKey}</Badge>
                      <Badge
                        variant={
                          item.status === "reversed" ? "destructive" : "success"
                        }
                      >
                        {item.status === "reversed"
                          ? "Estornado"
                          : "Confirmado"}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground tabular-nums">
                      Comissão {formatCurrencyCentsPtBr(item.totalCommissionCents)} + Gorjetas{" "}
                      {formatCurrencyCentsPtBr(item.totalTipsCents)}
                      {item.totalAdjustmentsCents !== 0
                        ? ` ${item.totalAdjustmentsCents > 0 ? "+" : "−"} Ajustes ${formatCurrencyCentsPtBr(Math.abs(item.totalAdjustmentsCents))}`
                        : ""}
                      {" − "}Consumos{" "}
                      {formatCurrencyCentsPtBr(item.totalConsumptionDeductionsCents)}
                      {" − "}Adiantamentos{" "}
                      {formatCurrencyCentsPtBr(item.totalAdvanceDeductionsCents)}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Registrado em {formatDateTimePtBr(item.paidAt, locationTimezone)}
                      {item.paymentReference ? ` · Ref.: ${item.paymentReference}` : ""}
                      {item.carryForwardDebtCents > 0
                        ? ` · Carregou saldo ${formatCurrencyCentsPtBr(item.carryForwardDebtCents)}`
                        : ""}
                    </p>
                    {item.reversalReason ? (
                      <p className="text-[11px] text-destructive flex items-center gap-1">
                        <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                        Estorno: {item.reversalReason}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-col items-end gap-1.5">
                    <span className="text-base font-bold tabular-nums text-success">
                      {formatCurrencyCentsPtBr(item.totalPayoutCents)}
                    </span>
                    {canManagePayouts && canAdjust && item.status === "confirmed" ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 px-2.5 text-xs"
                        disabled={pending}
                        onClick={() => {
                          setReversingPayoutId(item.id);
                          setReverseReason("");
                          setReverseError(null);
                        }}
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        Estornar
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))
          )}
        </CardContent>
      </Card>

      {/* Dialog: Estornar acerto quinzenal */}
      <ConfirmDialog
        open={reversingPayoutId !== null}
        onOpenChange={(o) => {
          if (!o) setReversingPayoutId(null);
        }}
        title="Estornar acerto quinzenal"
        description="O registro histórico será mantido como Estornado e todas as comissões, gorjetas, débitos de consumo e parcelas de adiantamentos voltarão a ficar abertas."
        confirmLabel={pending ? "Estornando..." : "Confirmar estorno"}
        destructive
        pending={pending}
        onConfirm={handleConfirmReverseSettlement}
      >
        <div className="space-y-2">
          {reverseError ? (
            <Alert variant="destructive">{reverseError}</Alert>
          ) : null}
          <Field label="Motivo obrigatório" htmlFor={revReasonId} required>
            <Input
              id={revReasonId}
              type="text"
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="Ex.: Correção de abatimento antes do pagamento"
            />
          </Field>
        </div>
      </ConfirmDialog>
    </div>
  );
}

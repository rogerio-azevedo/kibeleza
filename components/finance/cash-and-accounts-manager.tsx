"use client";

import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Banknote,
  CheckCircle2,
  Landmark,
  Lock,
  Plus,
  ReceiptText,
  Unlock,
  Wallet,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import {
  closeCashSessionAction,
  createFinancialAccountAction,
  createPayableAction,
  openCashSessionAction,
  recordAccountTransferAction,
  recordCashSessionMovementAction,
  settlePayableAction,
  settleReceivableAction,
} from "@/app/actions/finance";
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
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import {
  FINANCIAL_ACCOUNT_TYPES,
  type FinancialAccountType,
} from "@/db/schema/finance";
import { cn } from "@/lib/cn";
import { formatDateTimePtBr } from "@/lib/format";
import {
  formatCurrencyCentsPtBr,
  parseMoneyReaisToCents,
} from "@/lib/money";
import {
  FINANCIAL_ACCOUNT_TYPE_LABELS,
  LEDGER_ENTRY_TYPE_LABELS,
  PAYABLE_STATUS_LABELS,
  RECEIVABLE_SOURCE_LABELS,
  RECEIVABLE_STATUS_LABELS,
  type FinanceDashboardDTO,
  type PayableDTO,
  type ReceivableDTO,
} from "@/modules/finance/schemas";

const selectClassName =
  "flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}

export function CashAndAccountsManager({
  organizationSlug,
  locationSlug,
  locationName,
  locationTimezone,
  todayIso,
  dashboard,
}: {
  organizationSlug: string;
  locationSlug: string;
  locationName: string;
  locationTimezone: string;
  todayIso: string;
  dashboard: FinanceDashboardDTO;
}) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<
    "cash" | "accounts" | "receivables" | "payables" | "ledger"
  >("cash");
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [pending, startTransition] = useTransition();

  // Sheet: Abrir caixa
  const [openCashSheet, setOpenCashSheet] = useState(false);
  const [openingFloatInput, setOpeningFloatInput] = useState("200,00");
  const [openCashError, setOpenCashError] = useState<string | null>(null);

  // Sheet: Suprimento / Sangria
  const [movementSheet, setMovementSheet] = useState<
    "cash_supply" | "cash_withdrawal" | null
  >(null);
  const [moveAmount, setMoveAmount] = useState("");
  const [moveReason, setMoveReason] = useState("");
  const [moveError, setMoveError] = useState<string | null>(null);

  // Sheet: Fechar caixa
  const [closeCashSheet, setCloseCashSheet] = useState(false);
  const [countedCashInput, setCountedCashInput] = useState("");
  const [discrepancyReason, setDiscrepancyReason] = useState("");
  const [closeCashError, setCloseCashError] = useState<string | null>(null);

  // Sheet: Nova conta financeira
  const [accountSheetOpen, setAccountSheetOpen] = useState(false);
  const [accName, setAccName] = useState("");
  const [accType, setAccType] = useState<FinancialAccountType>("bank_account");
  const [accOpening, setAccOpening] = useState("0,00");
  const [accDesc, setAccDesc] = useState("");
  const [accError, setAccError] = useState<string | null>(null);

  // Sheet: Transferência entre contas
  const [transferSheetOpen, setTransferSheetOpen] = useState(false);
  const [fromAccId, setFromAccId] = useState(dashboard.accounts[0]?.id ?? "");
  const [toAccId, setToAccId] = useState(dashboard.accounts[1]?.id ?? "");
  const [transferAmount, setTransferAmount] = useState("");
  const [transferReason, setTransferReason] = useState("");
  const [transferError, setTransferError] = useState<string | null>(null);

  // Sheet: Liquidar recebível
  const [settlingRec, setSettlingRec] = useState<ReceivableDTO | null>(null);
  const [recAccId, setRecAccId] = useState("");
  const [recAmount, setRecAmount] = useState("");
  const [recDate, setRecDate] = useState(todayIso);
  const [recNotes, setRecNotes] = useState("");
  const [recError, setRecError] = useState<string | null>(null);

  // Sheet: Nova conta a pagar
  const [payableSheetOpen, setPayableSheetOpen] = useState(false);
  const [payPayee, setPayPayee] = useState("");
  const [payDesc, setPayDesc] = useState("");
  const [payCatId, setPayCatId] = useState("");
  const [payDueDate, setPayDueDate] = useState(todayIso);
  const [payAmount, setPayAmount] = useState("");
  const [payError, setPayError] = useState<string | null>(null);

  // Sheet: Baixar conta a pagar
  const [settlingPay, setSettlingPay] = useState<PayableDTO | null>(null);
  const [paySettleAccId, setPaySettleAccId] = useState("");
  const [paySettleAmount, setPaySettleAmount] = useState("");
  const [paySettleDate, setPaySettleDate] = useState(todayIso);
  const [paySettleNotes, setPaySettleNotes] = useState("");
  const [paySettleError, setPaySettleError] = useState<string | null>(null);

  const floatId = useId();
  const moveAmtId = useId();
  const moveReasonId = useId();
  const countedId = useId();
  const discReasonId = useId();
  const accNameId = useId();
  const accTypeId = useId();
  const accOpenId = useId();
  const accDescId = useId();
  const trFromId = useId();
  const trToId = useId();
  const trAmtId = useId();
  const trReasonId = useId();
  const recAccFieldId = useId();
  const recAmtFieldId = useId();
  const recDateFieldId = useId();
  const recNotesFieldId = useId();
  const payPayeeId = useId();
  const payDescId = useId();
  const payCatFieldId = useId();
  const payDueId = useId();
  const payAmtId = useId();
  const paySetAccId = useId();
  const paySetAmtId = useId();
  const paySetDateId = useId();
  const paySetNotesId = useId();

  const activeSession = dashboard.activeCashSession;
  const activeAccounts = dashboard.accounts.filter((a) => a.status === "active");

  const parsedCounted = parseMoneyReaisToCents(countedCashInput);
  const previewDiscrepancy =
    activeSession && parsedCounted !== null && !Number.isNaN(parsedCounted)
      ? parsedCounted - activeSession.expectedCashCents
      : 0;

  function handleOpenCashSession() {
    setOpenCashError(null);
    startTransition(async () => {
      const res = await openCashSessionAction({
        organizationSlug,
        locationSlug,
        input: { openingFloatCents: openingFloatInput.trim() || "0" },
      });
      if (!res.ok) {
        setOpenCashError(res.error ?? "Não foi possível abrir o caixa.");
        return;
      }
      setOpenCashSheet(false);
      setFeedback({
        type: "success",
        message: "Turno de caixa aberto com fundo inicial registrado.",
      });
      router.refresh();
    });
  }

  function handleRecordCashMovement() {
    if (!activeSession || !movementSheet) return;
    setMoveError(null);
    startTransition(async () => {
      const res = await recordCashSessionMovementAction({
        organizationSlug,
        locationSlug,
        sessionId: activeSession.id,
        input: {
          expectedSessionVersion: activeSession.version,
          movementType: movementSheet,
          amountCents: moveAmount.trim(),
          reason: moveReason.trim(),
        },
      });
      if (!res.ok) {
        setMoveError(res.error ?? "Não foi possível registrar a movimentação.");
        return;
      }
      setMovementSheet(null);
      setMoveAmount("");
      setMoveReason("");
      setFeedback({
        type: "success",
        message:
          movementSheet === "cash_supply"
            ? "Suprimento registrado no caixa físico."
            : "Sangria registrada no caixa físico.",
      });
      router.refresh();
    });
  }

  function handleCloseCashSession() {
    if (!activeSession) return;
    setCloseCashError(null);
    startTransition(async () => {
      const res = await closeCashSessionAction({
        organizationSlug,
        locationSlug,
        sessionId: activeSession.id,
        input: {
          expectedSessionVersion: activeSession.version,
          countedCashCents: countedCashInput.trim() || "0",
          discrepancyReason: discrepancyReason.trim() || null,
        },
      });
      if (!res.ok) {
        setCloseCashError(res.error ?? "Não foi possível fechar o turno.");
        return;
      }
      setCloseCashSheet(false);
      setFeedback({
        type: "success",
        message: "Turno de caixa encerrado com conferência preservada no histórico.",
      });
      router.refresh();
    });
  }

  function handleCreateAccount() {
    setAccError(null);
    startTransition(async () => {
      const res = await createFinancialAccountAction({
        organizationSlug,
        locationSlug,
        input: {
          name: accName.trim(),
          accountType: accType,
          openingBalanceCents: accOpening.trim() || "0",
          description: accDesc.trim() || null,
        },
      });
      if (!res.ok) {
        setAccError(res.error ?? "Não foi possível criar a conta.");
        return;
      }
      setAccountSheetOpen(false);
      setAccName("");
      setAccOpening("0,00");
      setAccDesc("");
      setFeedback({
        type: "success",
        message: "Conta financeira criada na unidade.",
      });
      router.refresh();
    });
  }

  function handleRecordTransfer() {
    setTransferError(null);
    startTransition(async () => {
      const res = await recordAccountTransferAction({
        organizationSlug,
        locationSlug,
        input: {
          fromAccountId: fromAccId,
          toAccountId: toAccId,
          amountCents: transferAmount.trim(),
          reason: transferReason.trim(),
        },
      });
      if (!res.ok) {
        setTransferError(res.error ?? "Não foi possível transferir.");
        return;
      }
      setTransferSheetOpen(false);
      setTransferAmount("");
      setTransferReason("");
      setFeedback({
        type: "success",
        message:
          "Transferência espelhada registrada entre as contas (sem duplicar receita).",
      });
      router.refresh();
    });
  }

  function handleSettleReceivable() {
    if (!settlingRec) return;
    setRecError(null);
    startTransition(async () => {
      const res = await settleReceivableAction({
        organizationSlug,
        locationSlug,
        receivableId: settlingRec.id,
        input: {
          expectedVersion: settlingRec.version,
          financialAccountId: recAccId,
          settledAmountCents: recAmount.trim(),
          settlementDate: recDate,
          notes: recNotes.trim() || null,
        },
      });
      if (!res.ok) {
        setRecError(res.error ?? "Não foi possível baixar o recebível.");
        return;
      }
      setSettlingRec(null);
      setFeedback({
        type: "success",
        message:
          "Liquidação manual registrada na conta financeira (sem duplicar receita de venda).",
      });
      router.refresh();
    });
  }

  function handleCreatePayable() {
    setPayError(null);
    startTransition(async () => {
      const res = await createPayableAction({
        organizationSlug,
        locationSlug,
        input: {
          payeeName: payPayee.trim(),
          description: payDesc.trim(),
          expenseCategoryId: payCatId || null,
          dueDate: payDueDate,
          amountCents: payAmount.trim(),
        },
      });
      if (!res.ok) {
        setPayError(res.error ?? "Não foi possível lançar a despesa.");
        return;
      }
      setPayableSheetOpen(false);
      setPayPayee("");
      setPayDesc("");
      setPayAmount("");
      setFeedback({
        type: "success",
        message: "Título a pagar cadastrado.",
      });
      router.refresh();
    });
  }

  function handleSettlePayable() {
    if (!settlingPay) return;
    setPaySettleError(null);
    startTransition(async () => {
      const res = await settlePayableAction({
        organizationSlug,
        locationSlug,
        payableId: settlingPay.id,
        input: {
          expectedVersion: settlingPay.version,
          financialAccountId: paySettleAccId,
          settledAmountCents: paySettleAmount.trim(),
          settlementDate: paySettleDate,
          notes: paySettleNotes.trim() || null,
        },
      });
      if (!res.ok) {
        setPaySettleError(res.error ?? "Não foi possível baixar a despesa.");
        return;
      }
      setSettlingPay(null);
      setFeedback({
        type: "success",
        message: "Baixa de conta a pagar registrada no razão financeiro.",
      });
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
            {dashboard.canViewFinance ? "Caixa e contas financeiras" : "Caixa da unidade"}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {dashboard.canViewFinance
              ? `Controle diário de turnos, contas financeiras, contas a receber, contas a pagar e movimentações imutáveis em ${locationName}.`
              : `Operação do turno de caixa físico em ${locationName}. Saldos bancários gerais permanecem restritos à gestão.`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {dashboard.canOperateCash && !activeSession ? (
            <Button
              variant="primary"
              size="md"
              onClick={() => {
                setOpeningFloatInput("200,00");
                setOpenCashError(null);
                setOpenCashSheet(true);
              }}
            >
              <Unlock className="h-4 w-4" aria-hidden="true" />
              Abrir turno de caixa
            </Button>
          ) : null}

          {dashboard.canOperateCash && activeSession ? (
            <>
              <Button
                variant="outline"
                size="md"
                onClick={() => {
                  setMovementSheet("cash_supply");
                  setMoveAmount("");
                  setMoveReason("");
                  setMoveError(null);
                }}
              >
                <ArrowDownLeft className="h-4 w-4 text-success" aria-hidden="true" />
                Suprimento
              </Button>
              <Button
                variant="outline"
                size="md"
                onClick={() => {
                  setMovementSheet("cash_withdrawal");
                  setMoveAmount("");
                  setMoveReason("");
                  setMoveError(null);
                }}
              >
                <ArrowUpRight className="h-4 w-4 text-destructive" aria-hidden="true" />
                Sangria
              </Button>
              <Button
                variant="primary"
                size="md"
                onClick={() => {
                  setCountedCashInput(
                    centsToInput(activeSession.expectedCashCents),
                  );
                  setDiscrepancyReason("");
                  setCloseCashError(null);
                  setCloseCashSheet(true);
                }}
              >
                <Lock className="h-4 w-4" aria-hidden="true" />
                Fechar caixa
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {feedback ? (
        <Alert
          variant={feedback.type === "success" ? "success" : "destructive"}
        >
          {feedback.message}
        </Alert>
      ) : null}

      {/* Indicadores consolidados (somente perfis com finance:view) */}
      {dashboard.canViewFinance && dashboard.metrics ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">
                Receita líquida de vendas
              </p>
              <p className="mt-1 text-xl font-bold text-foreground">
                {formatCurrencyCentsPtBr(dashboard.metrics.netSalesRevenueCents)}
              </p>
              <p className="text-[11px] text-muted-foreground">
                Gorjetas separadas:{" "}
                {formatCurrencyCentsPtBr(dashboard.metrics.tipsTotalCents)}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">
                Saldo disponível (contas)
              </p>
              <p className="mt-1 text-xl font-bold text-success">
                {formatCurrencyCentsPtBr(
                  dashboard.metrics.availableCashAndBankCents,
                )}
              </p>
              <p className="text-[11px] text-muted-foreground">
                Reconciliado pelo razão imutável
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">
                A receber (líquido aberto)
              </p>
              <p className="mt-1 text-xl font-bold text-info">
                {formatCurrencyCentsPtBr(
                  dashboard.metrics.openReceivablesNetCents,
                )}
              </p>
              <p className="text-[11px] text-muted-foreground">
                Cartões e vendas a prazo
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">
                A pagar (em aberto)
              </p>
              <p className="mt-1 text-xl font-bold text-warning">
                {formatCurrencyCentsPtBr(dashboard.metrics.openPayablesCents)}
              </p>
              <p className="text-[11px] text-muted-foreground">
                Despesas e títulos manuais
              </p>
            </CardContent>
          </Card>
        </div>
      ) : null}

      {/* Abas */}
      <div
        role="tablist"
        aria-label="Seções financeiras"
        className="flex flex-wrap gap-2 border-b border-border pb-2"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "cash"}
          onClick={() => setActiveTab("cash")}
          className={cn(
            "inline-flex min-h-10 items-center gap-2 rounded-[10px] px-3.5 py-2 text-sm font-medium cursor-pointer",
            activeTab === "cash"
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-foreground hover:bg-secondary",
          )}
        >
          <Banknote className="h-4 w-4" aria-hidden="true" />
          Caixa diário
        </button>

        {dashboard.canViewFinance ? (
          <>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "accounts"}
              onClick={() => setActiveTab("accounts")}
              className={cn(
                "inline-flex min-h-10 items-center gap-2 rounded-[10px] px-3.5 py-2 text-sm font-medium cursor-pointer",
                activeTab === "accounts"
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-foreground hover:bg-secondary",
              )}
            >
              <Landmark className="h-4 w-4" aria-hidden="true" />
              Contas ({dashboard.accounts.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "receivables"}
              onClick={() => setActiveTab("receivables")}
              className={cn(
                "inline-flex min-h-10 items-center gap-2 rounded-[10px] px-3.5 py-2 text-sm font-medium cursor-pointer",
                activeTab === "receivables"
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-foreground hover:bg-secondary",
              )}
            >
              <Wallet className="h-4 w-4" aria-hidden="true" />
              A receber ({dashboard.receivables.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "payables"}
              onClick={() => setActiveTab("payables")}
              className={cn(
                "inline-flex min-h-10 items-center gap-2 rounded-[10px] px-3.5 py-2 text-sm font-medium cursor-pointer",
                activeTab === "payables"
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-foreground hover:bg-secondary",
              )}
            >
              <ReceiptText className="h-4 w-4" aria-hidden="true" />
              A pagar ({dashboard.payables.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "ledger"}
              onClick={() => setActiveTab("ledger")}
              className={cn(
                "inline-flex min-h-10 items-center gap-2 rounded-[10px] px-3.5 py-2 text-sm font-medium cursor-pointer",
                activeTab === "ledger"
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-foreground hover:bg-secondary",
              )}
            >
              <ArrowLeftRight className="h-4 w-4" aria-hidden="true" />
              Movimentações ({dashboard.recentLedgerEntries.length})
            </button>
          </>
        ) : null}
      </div>

      {/* ABA 1: CAIXA DIÁRIO */}
      {activeTab === "cash" ? (
        <div className="space-y-6">
          {!activeSession ? (
            <EmptyState
              icon={<Lock className="h-5 w-5" aria-hidden="true" />}
              title="Nenhum turno de caixa aberto agora"
              description="Abra o turno com o fundo inicial de troco para receber pagamentos em dinheiro, registrar sangrias/suprimentos e conferir o fechamento do dia."
              action={
                dashboard.canOperateCash ? (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      setOpeningFloatInput("200,00");
                      setOpenCashError(null);
                      setOpenCashSheet(true);
                    }}
                  >
                    <Unlock className="h-4 w-4" aria-hidden="true" />
                    Abrir turno de caixa
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle className="text-base">
                        Turno aberto · {activeSession.financialAccountName}
                      </CardTitle>
                      <Badge variant="success">
                        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                        Aberto
                      </Badge>
                      <Badge variant="outline">{activeSession.terminalCode}</Badge>
                    </div>
                    <CardDescription>
                      Aberto em{" "}
                      {formatDateTimePtBr(
                        activeSession.openedAt,
                        locationTimezone,
                      )}
                      {activeSession.openedByName
                        ? ` por ${activeSession.openedByName}`
                        : ""}
                    </CardDescription>
                  </div>
                  <div className="text-left sm:text-right">
                    <p className="text-xs text-muted-foreground">
                      Esperado em dinheiro na gaveta
                    </p>
                    <p className="text-2xl font-bold text-foreground">
                      {formatCurrencyCentsPtBr(activeSession.expectedCashCents)}
                    </p>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 text-xs">
                  <div className="rounded-[8px] border border-border bg-muted/35 p-3">
                    <p className="text-muted-foreground">Fundo inicial</p>
                    <p className="mt-0.5 text-sm font-semibold">
                      {formatCurrencyCentsPtBr(activeSession.openingFloatCents)}
                    </p>
                  </div>
                  <div className="rounded-[8px] border border-border bg-muted/35 p-3">
                    <p className="text-muted-foreground">Entradas dinheiro</p>
                    <p className="mt-0.5 text-sm font-semibold text-success">
                      + {formatCurrencyCentsPtBr(activeSession.cashReceiptsCents)}
                    </p>
                  </div>
                  <div className="rounded-[8px] border border-border bg-muted/35 p-3">
                    <p className="text-muted-foreground">Suprimentos</p>
                    <p className="mt-0.5 text-sm font-semibold text-success">
                      + {formatCurrencyCentsPtBr(activeSession.cashSuppliesCents)}
                    </p>
                  </div>
                  <div className="rounded-[8px] border border-border bg-muted/35 p-3">
                    <p className="text-muted-foreground">Sangrias / Saídas</p>
                    <p className="mt-0.5 text-sm font-semibold text-destructive">
                      −{" "}
                      {formatCurrencyCentsPtBr(activeSession.cashWithdrawalsCents)}
                    </p>
                  </div>
                  <div className="rounded-[8px] border border-border bg-muted/35 p-3">
                    <p className="text-muted-foreground">Estornos dinheiro</p>
                    <p className="mt-0.5 text-sm font-semibold text-destructive">
                      − {formatCurrencyCentsPtBr(activeSession.cashRefundsCents)}
                    </p>
                  </div>
                </div>

                {activeSession.byMethod.length > 0 ? (
                  <div className="space-y-2 border-t border-border pt-3">
                    <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Comandas encerradas neste turno por meio de pagamento
                    </p>
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      {activeSession.byMethod.map((bm) => (
                        <div
                          key={`${bm.methodType}:${bm.methodName}`}
                          className="rounded-[8px] border border-border bg-card p-3 text-xs space-y-0.5"
                        >
                          <p className="font-semibold text-foreground">
                            {bm.methodName} ({bm.count})
                          </p>
                          <p className="text-sm font-bold text-foreground">
                            {formatCurrencyCentsPtBr(bm.totalAppliedCents)}
                          </p>
                          {bm.totalFeeCents > 0 ? (
                            <p className="text-[11px] text-muted-foreground">
                              Taxa prev.: {formatCurrencyCentsPtBr(bm.totalFeeCents)} ·
                              Líquido: {formatCurrencyCentsPtBr(bm.totalNetCents)}
                            </p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      PIX, débito, crédito e a prazo são destinados às respectivas contas/recebíveis e não somam ao dinheiro físico da gaveta.
                    </p>
                  </div>
                ) : null}

                {dashboard.cashSessionEntries.length > 0 ? (
                  <div className="space-y-2 border-t border-border pt-3">
                    <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Movimentos em dinheiro deste turno (
                      {dashboard.cashSessionEntries.length})
                    </p>
                    <div className="divide-y divide-border rounded-[8px] border border-border">
                      {dashboard.cashSessionEntries.map((entry) => (
                        <div
                          key={entry.id}
                          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                        >
                          <div>
                            <p className="font-medium text-foreground">
                              {entry.description}
                            </p>
                            <p className="text-[11px] text-muted-foreground">
                              {LEDGER_ENTRY_TYPE_LABELS[entry.entryType]} ·{" "}
                              {formatDateTimePtBr(
                                entry.occurredAt,
                                locationTimezone,
                              )}
                              {entry.recordedByName
                                ? ` · ${entry.recordedByName}`
                                : ""}
                            </p>
                          </div>
                          <span
                            className={cn(
                              "font-semibold",
                              entry.direction === "in"
                                ? "text-success"
                                : "text-destructive",
                            )}
                          >
                            {entry.direction === "in" ? "+" : "−"}{" "}
                            {formatCurrencyCentsPtBr(entry.amountCents)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </CardContent>
            </Card>
          )}

          {/* Histórico de turnos encerrados */}
          {dashboard.recentCashSessions.filter((s) => s.status === "closed")
            .length > 0 ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Turnos encerrados recentes
                </CardTitle>
                <CardDescription>
                  Totais congelados no encerramento; estornos posteriores
                  ocorrem em turno atual com referência.
                </CardDescription>
              </CardHeader>
              <CardContent className="divide-y divide-border p-0">
                {dashboard.recentCashSessions
                  .filter((s) => s.status === "closed")
                  .map((s) => (
                    <div
                      key={s.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-xs"
                    >
                      <div className="space-y-0.5">
                        <p className="font-semibold text-foreground">
                          {s.financialAccountName} ({s.terminalCode})
                        </p>
                        <p className="text-muted-foreground">
                          {formatDateTimePtBr(s.openedAt, locationTimezone)} →{" "}
                          {s.closedAt
                            ? formatDateTimePtBr(s.closedAt, locationTimezone)
                            : "—"}
                        </p>
                        {s.discrepancyReason ? (
                          <p className="text-warning">
                            Justificativa divergência: {s.discrepancyReason}
                          </p>
                        ) : null}
                      </div>
                      <div className="text-right space-y-0.5">
                        <p>
                          Esperado:{" "}
                          <strong>
                            {formatCurrencyCentsPtBr(s.expectedCashCents)}
                          </strong>{" "}
                          · Contado:{" "}
                          <strong>
                            {formatCurrencyCentsPtBr(s.countedCashCents ?? 0)}
                          </strong>
                        </p>
                        <Badge
                          variant={
                            (s.discrepancyCents ?? 0) === 0
                              ? "success"
                              : "warning"
                          }
                        >
                          {(s.discrepancyCents ?? 0) === 0
                            ? "Sem divergência"
                            : `Divergência: ${formatCurrencyCentsPtBr(s.discrepancyCents ?? 0)}`}
                        </Badge>
                      </div>
                    </div>
                  ))}
              </CardContent>
            </Card>
          ) : null}
        </div>
      ) : null}

      {/* ABA 2: CONTAS E TRANSFERÊNCIAS (somente finance:view) */}
      {activeTab === "accounts" && dashboard.canViewFinance ? (
        <div className="space-y-4">
          <div className="flex flex-wrap justify-end gap-2">
            {dashboard.canTransfer && activeAccounts.length >= 2 ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setFromAccId(activeAccounts[0]?.id ?? "");
                  setToAccId(activeAccounts[1]?.id ?? "");
                  setTransferAmount("");
                  setTransferReason("");
                  setTransferError(null);
                  setTransferSheetOpen(true);
                }}
              >
                <ArrowLeftRight className="h-4 w-4" aria-hidden="true" />
                Transferir entre contas
              </Button>
            ) : null}
            {dashboard.canManageFinance ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setAccError(null);
                  setAccountSheetOpen(true);
                }}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Nova conta financeira
              </Button>
            ) : null}
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {dashboard.accounts.map((acc) => (
              <Card key={acc.id}>
                <CardHeader className="pb-2">
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="text-base">{acc.name}</CardTitle>
                    <Badge variant="outline">
                      {FINANCIAL_ACCOUNT_TYPE_LABELS[acc.accountType]}
                    </Badge>
                  </div>
                  {acc.description ? (
                    <CardDescription>{acc.description}</CardDescription>
                  ) : null}
                </CardHeader>
                <CardContent>
                  <p className="text-xs text-muted-foreground">
                    Saldo reconciliado
                  </p>
                  <p className="text-2xl font-bold text-foreground">
                    {formatCurrencyCentsPtBr(acc.balanceCents)}
                  </p>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      ) : null}

      {/* ABA 3: CONTAS A RECEBER */}
      {activeTab === "receivables" && dashboard.canViewFinance ? (
        <div className="space-y-4">
          {dashboard.receivables.length === 0 ? (
            <EmptyState
              icon={<Wallet className="h-5 w-5" aria-hidden="true" />}
              title="Nenhuma conta a receber registrada"
              description="Parcelas de cartão e vendas a prazo aparecem aqui automaticamente após o fechamento da comanda."
            />
          ) : (
            <Card>
              <CardContent className="divide-y divide-border p-0">
                {dashboard.receivables.map((rec) => (
                  <div
                    key={rec.id}
                    className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between text-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold text-foreground">
                          {rec.description}
                        </span>
                        <Badge variant="outline">
                          {RECEIVABLE_SOURCE_LABELS[rec.sourceType]}
                        </Badge>
                        <Badge
                          variant={
                            rec.status === "settled"
                              ? "success"
                              : rec.status === "reversed"
                                ? "destructive"
                                : "warning"
                          }
                        >
                          {RECEIVABLE_STATUS_LABELS[rec.status]}
                        </Badge>
                      </div>
                      <p className="text-muted-foreground">
                        Vencimento:{" "}
                        <strong>
                          {rec.dueDate.split("-").reverse().join("/")}
                        </strong>
                        {rec.customerName ? ` · Cliente: ${rec.customerName}` : ""}
                        {rec.destinationAccountName
                          ? ` · Destino: ${rec.destinationAccountName}`
                          : ""}
                      </p>
                      <p className="text-muted-foreground">
                        Bruto: {formatCurrencyCentsPtBr(rec.grossCents)} · Taxa:{" "}
                        {formatCurrencyCentsPtBr(rec.feeCents)} · Líquido:{" "}
                        <strong>{formatCurrencyCentsPtBr(rec.netCents)}</strong> ·
                        Liquidado: {formatCurrencyCentsPtBr(rec.settledCents)}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-3">
                      <div className="text-right">
                        <p className="text-muted-foreground">Em aberto</p>
                        <p className="text-base font-bold text-foreground">
                          {formatCurrencyCentsPtBr(rec.openCents)}
                        </p>
                      </div>
                      {dashboard.canManageFinance &&
                      (rec.status === "open" ||
                        rec.status === "partially_settled") ? (
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={pending}
                          onClick={() => {
                            setSettlingRec(rec);
                            setRecAccId(
                              rec.destinationAccountId ??
                                activeAccounts.find(
                                  (a) => a.accountType === "bank_account",
                                )?.id ??
                                activeAccounts[0]?.id ??
                                "",
                            );
                            setRecAmount(centsToInput(rec.openCents));
                            setRecDate(todayIso);
                            setRecNotes("");
                            setRecError(null);
                          }}
                        >
                          Liquidar
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      ) : null}

      {/* ABA 4: CONTAS A PAGAR */}
      {activeTab === "payables" && dashboard.canViewFinance ? (
        <div className="space-y-4">
          {dashboard.canManageFinance ? (
            <div className="flex justify-end">
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setPayError(null);
                  setPayDueDate(todayIso);
                  setPayableSheetOpen(true);
                }}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Nova conta a pagar
              </Button>
            </div>
          ) : null}

          {dashboard.payables.length === 0 ? (
            <EmptyState
              icon={<ReceiptText className="h-5 w-5" aria-hidden="true" />}
              title="Nenhuma conta a pagar cadastrada"
              description="Cadastre manualmente despesas e títulos com favorecido, categoria e vencimento."
            />
          ) : (
            <Card>
              <CardContent className="divide-y divide-border p-0">
                {dashboard.payables.map((p) => (
                  <div
                    key={p.id}
                    className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between text-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold text-foreground">
                          {p.payeeName}
                        </span>
                        {p.categoryName ? (
                          <Badge variant="outline">{p.categoryName}</Badge>
                        ) : null}
                        <Badge
                          variant={
                            p.status === "settled"
                              ? "success"
                              : p.status === "cancelled"
                                ? "destructive"
                                : "warning"
                          }
                        >
                          {PAYABLE_STATUS_LABELS[p.status]}
                        </Badge>
                      </div>
                      <p className="text-foreground/90">{p.description}</p>
                      <p className="text-muted-foreground">
                        Vencimento:{" "}
                        <strong>{p.dueDate.split("-").reverse().join("/")}</strong> ·
                        Total: {formatCurrencyCentsPtBr(p.amountCents)} · Pago:{" "}
                        {formatCurrencyCentsPtBr(p.settledCents)}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-3">
                      <div className="text-right">
                        <p className="text-muted-foreground">Saldo</p>
                        <p className="text-base font-bold text-foreground">
                          {formatCurrencyCentsPtBr(p.openCents)}
                        </p>
                      </div>
                      {dashboard.canManageFinance &&
                      (p.status === "open" ||
                        p.status === "partially_settled") ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={pending}
                          onClick={() => {
                            setSettlingPay(p);
                            setPaySettleAccId(
                              activeAccounts.find(
                                (a) => a.accountType === "bank_account",
                              )?.id ??
                                activeAccounts[0]?.id ??
                                "",
                            );
                            setPaySettleAmount(centsToInput(p.openCents));
                            setPaySettleDate(todayIso);
                            setPaySettleNotes("");
                            setPaySettleError(null);
                          }}
                        >
                          Dar baixa
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      ) : null}

      {/* ABA 5: RAZÃO FINANCEIRO IMUTÁVEL */}
      {activeTab === "ledger" && dashboard.canViewFinance ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Movimentações recentes (razão imutável)
            </CardTitle>
            <CardDescription>
              Lançamentos imutáveis (somente acréscimo). Transferências e baixas
              de contas a receber não duplicam receita.
            </CardDescription>
          </CardHeader>
          <CardContent className="divide-y divide-border p-0">
            {dashboard.recentLedgerEntries.length === 0 ? (
              <p className="px-5 py-6 text-xs text-muted-foreground">
                Nenhuma movimentação registrada ainda.
              </p>
            ) : (
              dashboard.recentLedgerEntries.map((entry) => (
                <div
                  key={entry.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-xs"
                >
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-foreground">
                        {entry.description}
                      </span>
                      <Badge variant="outline">
                        {LEDGER_ENTRY_TYPE_LABELS[entry.entryType]}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground">
                      Conta: {entry.financialAccountName} ·{" "}
                      {formatDateTimePtBr(entry.occurredAt, locationTimezone)}
                      {entry.reason ? ` · Motivo: ${entry.reason}` : ""}
                    </p>
                  </div>
                  <span
                    className={cn(
                      "text-sm font-bold",
                      entry.direction === "in"
                        ? "text-success"
                        : "text-destructive",
                    )}
                  >
                    {entry.direction === "in" ? "+" : "−"}{" "}
                    {formatCurrencyCentsPtBr(entry.amountCents)}
                  </span>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      ) : null}

      {/* Sheet: Abrir turno de caixa */}
      <Sheet
        open={openCashSheet}
        onOpenChange={setOpenCashSheet}
        size="sm"
        title="Abrir turno de caixa"
        description="Informe o fundo inicial em espécie na gaveta da recepção."
      >
        <div className="space-y-4">
          {openCashError ? <Alert variant="destructive">{openCashError}</Alert> : null}
          <Field label="Fundo inicial de troco (R$)" htmlFor={floatId} required>
            <Input
              id={floatId}
              type="text"
              inputMode="decimal"
              value={openingFloatInput}
              onChange={(e) => setOpeningFloatInput(e.target.value)}
            />
          </Field>
          <Button
            variant="primary"
            size="md"
            className="w-full"
            disabled={pending}
            onClick={handleOpenCashSession}
          >
            {pending ? "Abrindo..." : "Confirmar abertura do caixa"}
          </Button>
        </div>
      </Sheet>

      {/* Sheet: Suprimento / Sangria */}
      <Sheet
        open={movementSheet !== null}
        onOpenChange={(o) => {
          if (!o) setMovementSheet(null);
        }}
        size="sm"
        title={
          movementSheet === "cash_supply"
            ? "Registrar suprimento de caixa"
            : "Registrar sangria de caixa"
        }
        description="Lançamento imutável no turno aberto com motivo obrigatório."
      >
        <div className="space-y-4">
          {moveError ? <Alert variant="destructive">{moveError}</Alert> : null}
          <Field label="Valor (R$)" htmlFor={moveAmtId} required>
            <Input
              id={moveAmtId}
              type="text"
              inputMode="decimal"
              placeholder="50,00"
              value={moveAmount}
              onChange={(e) => setMoveAmount(e.target.value)}
            />
          </Field>
          <Field label="Motivo obrigatório" htmlFor={moveReasonId} required>
            <Input
              id={moveReasonId}
              type="text"
              placeholder={
                movementSheet === "cash_supply"
                  ? "Ex.: Reforço de cédulas para troco"
                  : "Ex.: Retirada para depósito/cofre"
              }
              value={moveReason}
              onChange={(e) => setMoveReason(e.target.value)}
            />
          </Field>
          <Button
            variant={movementSheet === "cash_withdrawal" ? "destructive" : "primary"}
            size="md"
            className="w-full"
            disabled={pending}
            onClick={handleRecordCashMovement}
          >
            {pending ? "Registrando..." : "Confirmar lançamento"}
          </Button>
        </div>
      </Sheet>

      {/* Sheet: Fechar turno de caixa */}
      <Sheet
        open={closeCashSheet}
        onOpenChange={setCloseCashSheet}
        size="sm"
        title="Fechar turno de caixa"
        description={
          activeSession
            ? `Esperado em dinheiro: ${formatCurrencyCentsPtBr(activeSession.expectedCashCents)}.`
            : ""
        }
      >
        <div className="space-y-4">
          {closeCashError ? <Alert variant="destructive">{closeCashError}</Alert> : null}
          <Field label="Valor contado na gaveta (R$)" htmlFor={countedId} required>
            <Input
              id={countedId}
              type="text"
              inputMode="decimal"
              value={countedCashInput}
              onChange={(e) => setCountedCashInput(e.target.value)}
            />
          </Field>
          {previewDiscrepancy !== 0 ? (
            <Alert variant="warning">
              Divergência detectada:{" "}
              <strong>{formatCurrencyCentsPtBr(previewDiscrepancy)}</strong>. A
              justificativa abaixo é obrigatória.
            </Alert>
          ) : null}
          <Field
            label="Justificativa de divergência (obrigatória se houver diferença)"
            htmlFor={discReasonId}
          >
            <Input
              id={discReasonId}
              type="text"
              value={discrepancyReason}
              onChange={(e) => setDiscrepancyReason(e.target.value)}
            />
          </Field>
          <Button
            variant="primary"
            size="md"
            className="w-full"
            disabled={pending}
            onClick={handleCloseCashSession}
          >
            {pending ? "Encerrando turno..." : "Confirmar fechamento do turno"}
          </Button>
        </div>
      </Sheet>

      {/* Sheet: Nova conta financeira */}
      <Sheet
        open={accountSheetOpen}
        onOpenChange={setAccountSheetOpen}
        size="sm"
        title="Nova conta financeira"
        description="Nunca informe senhas ou credenciais bancárias."
      >
        <div className="space-y-4">
          {accError ? <Alert variant="destructive">{accError}</Alert> : null}
          <Field label="Nome da conta" htmlFor={accNameId} required>
            <Input
              id={accNameId}
              value={accName}
              onChange={(e) => setAccName(e.target.value)}
            />
          </Field>
          <Field label="Tipo" htmlFor={accTypeId}>
            <select
              id={accTypeId}
              value={accType}
              onChange={(e) => setAccType(e.target.value as FinancialAccountType)}
              className={selectClassName}
            >
              {FINANCIAL_ACCOUNT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {FINANCIAL_ACCOUNT_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Saldo inicial (R$)" htmlFor={accOpenId}>
            <Input
              id={accOpenId}
              type="text"
              inputMode="decimal"
              value={accOpening}
              onChange={(e) => setAccOpening(e.target.value)}
            />
          </Field>
          <Field label="Descrição (opcional)" htmlFor={accDescId}>
            <Input
              id={accDescId}
              value={accDesc}
              onChange={(e) => setAccDesc(e.target.value)}
            />
          </Field>
          <Button
            variant="primary"
            size="md"
            className="w-full"
            disabled={pending}
            onClick={handleCreateAccount}
          >
            {pending ? "Criando..." : "Criar conta"}
          </Button>
        </div>
      </Sheet>

      {/* Sheet: Transferência entre contas */}
      <Sheet
        open={transferSheetOpen}
        onOpenChange={setTransferSheetOpen}
        size="sm"
        title="Transferência entre contas"
        description="Gera lançamentos espelhados (saída na origem, entrada no destino) sem duplicar receita."
      >
        <div className="space-y-4">
          {transferError ? <Alert variant="destructive">{transferError}</Alert> : null}
          <Field label="Conta de origem" htmlFor={trFromId}>
            <select
              id={trFromId}
              value={fromAccId}
              onChange={(e) => setFromAccId(e.target.value)}
              className={selectClassName}
            >
              {activeAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({formatCurrencyCentsPtBr(a.balanceCents)})
                </option>
              ))}
            </select>
          </Field>
          <Field label="Conta de destino" htmlFor={trToId}>
            <select
              id={trToId}
              value={toAccId}
              onChange={(e) => setToAccId(e.target.value)}
              className={selectClassName}
            >
              {activeAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({formatCurrencyCentsPtBr(a.balanceCents)})
                </option>
              ))}
            </select>
          </Field>
          <Field label="Valor (R$)" htmlFor={trAmtId} required>
            <Input
              id={trAmtId}
              type="text"
              inputMode="decimal"
              value={transferAmount}
              onChange={(e) => setTransferAmount(e.target.value)}
            />
          </Field>
          <Field label="Motivo" htmlFor={trReasonId} required>
            <Input
              id={trReasonId}
              placeholder="Ex.: Depósito do caixa físico no banco"
              value={transferReason}
              onChange={(e) => setTransferReason(e.target.value)}
            />
          </Field>
          <Button
            variant="primary"
            size="md"
            className="w-full"
            disabled={pending}
            onClick={handleRecordTransfer}
          >
            {pending ? "Transferindo..." : "Confirmar transferência"}
          </Button>
        </div>
      </Sheet>

      {/* Sheet: Liquidar conta a receber */}
      <Sheet
        open={settlingRec !== null}
        onOpenChange={(o) => {
          if (!o) setSettlingRec(null);
        }}
        size="sm"
        title="Liquidar conta a receber"
        description={
          settlingRec
            ? `${settlingRec.description} · Em aberto: ${formatCurrencyCentsPtBr(settlingRec.openCents)}`
            : ""
        }
      >
        <div className="space-y-4">
          {recError ? <Alert variant="destructive">{recError}</Alert> : null}
          <Field label="Conta de entrada" htmlFor={recAccFieldId}>
            <select
              id={recAccFieldId}
              value={recAccId}
              onChange={(e) => setRecAccId(e.target.value)}
              className={selectClassName}
            >
              {activeAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Valor liquidado (R$)" htmlFor={recAmtFieldId} required>
            <Input
              id={recAmtFieldId}
              type="text"
              inputMode="decimal"
              value={recAmount}
              onChange={(e) => setRecAmount(e.target.value)}
            />
          </Field>
          <Field label="Data da liquidação" htmlFor={recDateFieldId} required>
            <Input
              id={recDateFieldId}
              type="date"
              value={recDate}
              onChange={(e) => setRecDate(e.target.value)}
            />
          </Field>
          <Field label="Observações (opcional)" htmlFor={recNotesFieldId}>
            <Input
              id={recNotesFieldId}
              value={recNotes}
              onChange={(e) => setRecNotes(e.target.value)}
            />
          </Field>
          <Button
            variant="primary"
            size="md"
            className="w-full"
            disabled={pending}
            onClick={handleSettleReceivable}
          >
            {pending ? "Registrando baixa..." : "Confirmar liquidação"}
          </Button>
        </div>
      </Sheet>

      {/* Sheet: Nova conta a pagar */}
      <Sheet
        open={payableSheetOpen}
        onOpenChange={setPayableSheetOpen}
        size="sm"
        title="Nova conta a pagar"
        description="Registro manual de despesa ou título da unidade."
      >
        <div className="space-y-4">
          {payError ? <Alert variant="destructive">{payError}</Alert> : null}
          <Field label="Favorecido / Fornecedor" htmlFor={payPayeeId} required>
            <Input
              id={payPayeeId}
              value={payPayee}
              onChange={(e) => setPayPayee(e.target.value)}
            />
          </Field>
          <Field label="Descrição" htmlFor={payDescId} required>
            <Input
              id={payDescId}
              value={payDesc}
              onChange={(e) => setPayDesc(e.target.value)}
            />
          </Field>
          <Field label="Categoria" htmlFor={payCatFieldId}>
            <select
              id={payCatFieldId}
              value={payCatId}
              onChange={(e) => setPayCatId(e.target.value)}
              className={selectClassName}
            >
              <option value="">Sem categoria</option>
              {dashboard.expenseCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Vencimento" htmlFor={payDueId} required>
              <Input
                id={payDueId}
                type="date"
                value={payDueDate}
                onChange={(e) => setPayDueDate(e.target.value)}
              />
            </Field>
            <Field label="Valor (R$)" htmlFor={payAmtId} required>
              <Input
                id={payAmtId}
                type="text"
                inputMode="decimal"
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
              />
            </Field>
          </div>
          <Button
            variant="primary"
            size="md"
            className="w-full"
            disabled={pending}
            onClick={handleCreatePayable}
          >
            {pending ? "Salvando..." : "Salvar título a pagar"}
          </Button>
        </div>
      </Sheet>

      {/* Sheet: Baixar conta a pagar */}
      <Sheet
        open={settlingPay !== null}
        onOpenChange={(o) => {
          if (!o) setSettlingPay(null);
        }}
        size="sm"
        title="Registrar pagamento de despesa"
        description={
          settlingPay
            ? `${settlingPay.payeeName} · Saldo: ${formatCurrencyCentsPtBr(settlingPay.openCents)}`
            : ""
        }
      >
        <div className="space-y-4">
          {paySettleError ? <Alert variant="destructive">{paySettleError}</Alert> : null}
          <Field label="Conta de saída" htmlFor={paySetAccId}>
            <select
              id={paySetAccId}
              value={paySettleAccId}
              onChange={(e) => setPaySettleAccId(e.target.value)}
              className={selectClassName}
            >
              {activeAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({formatCurrencyCentsPtBr(a.balanceCents)})
                </option>
              ))}
            </select>
          </Field>
          <Field label="Valor pago (R$)" htmlFor={paySetAmtId} required>
            <Input
              id={paySetAmtId}
              type="text"
              inputMode="decimal"
              value={paySettleAmount}
              onChange={(e) => setPaySettleAmount(e.target.value)}
            />
          </Field>
          <Field label="Data do pagamento" htmlFor={paySetDateId} required>
            <Input
              id={paySetDateId}
              type="date"
              value={paySettleDate}
              onChange={(e) => setPaySettleDate(e.target.value)}
            />
          </Field>
          <Field label="Observações (opcional)" htmlFor={paySetNotesId}>
            <Input
              id={paySetNotesId}
              value={paySettleNotes}
              onChange={(e) => setPaySettleNotes(e.target.value)}
            />
          </Field>
          <Button
            variant="primary"
            size="md"
            className="w-full"
            disabled={pending}
            onClick={handleSettlePayable}
          >
            {pending ? "Registrando..." : "Confirmar pagamento"}
          </Button>
        </div>
      </Sheet>
    </div>
  );
}

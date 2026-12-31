"use client";

import {
  Archive,
  CheckCircle2,
  CreditCard,
  Pencil,
  Plus,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import {
  createPaymentMethodAction,
  createPaymentMethodRuleAction,
  updatePaymentMethodAction,
  updatePaymentMethodRuleAction,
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
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import {
  PAYMENT_METHOD_TYPES,
  type PaymentMethodType,
} from "@/db/schema/payments";
import { formatBpsPercentPtBr } from "@/lib/money";
import {
  DEFAULT_CARD_BRANDS,
  PAYMENT_METHOD_TYPE_LABELS,
  type PaymentMethodDTO,
  type PaymentMethodRuleDTO,
} from "@/modules/payments/schemas";

const selectClassName =
  "flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function bpsToInput(bps: number): string {
  return (bps / 100).toFixed(2).replace(".", ",");
}

export function PaymentMethodsManager({
  organizationSlug,
  locationSlug,
  locationName,
  todayIso,
  canManage,
  methods,
}: {
  organizationSlug: string;
  locationSlug: string;
  locationName: string;
  todayIso: string;
  canManage: boolean;
  methods: PaymentMethodDTO[];
}) {
  const router = useRouter();
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [pending, startTransition] = useTransition();

  // Method sheet state
  const [methodSheetOpen, setMethodSheetOpen] = useState(false);
  const [editingMethod, setEditingMethod] = useState<PaymentMethodDTO | null>(
    null,
  );
  const [methodError, setMethodError] = useState<string | null>(null);
  const [mName, setMName] = useState("");
  const [mType, setMType] = useState<PaymentMethodType>("pix");
  const [mDest, setMDest] = useState("");
  const [mBrands, setMBrands] = useState<string[]>([...DEFAULT_CARD_BRANDS]);
  const [mMaxInst, setMMaxInst] = useState("1");
  const [mSettleDays, setMSettleDays] = useState("0");
  const [mFee, setMFee] = useState("0,00");
  const [mEffFrom, setMEffFrom] = useState(todayIso);
  const [mEffUntil, setMEffUntil] = useState("");

  // Rule sheet state
  const [ruleMethod, setRuleMethod] = useState<PaymentMethodDTO | null>(null);
  const [editingRule, setEditingRule] = useState<PaymentMethodRuleDTO | null>(
    null,
  );
  const [ruleError, setRuleError] = useState<string | null>(null);
  const [rBrand, setRBrand] = useState("");
  const [rMinInst, setRMinInst] = useState("1");
  const [rMaxInst, setRMaxInst] = useState("1");
  const [rFee, setRFee] = useState("0,00");
  const [rSettleDays, setRSettleDays] = useState("30");
  const [rEffFrom, setREffFrom] = useState(todayIso);
  const [rEffUntil, setREffUntil] = useState("");

  const mNameId = useId();
  const mTypeId = useId();
  const mDestId = useId();
  const mMaxInstId = useId();
  const mSettleId = useId();
  const mFeeId = useId();
  const mEffFromId = useId();
  const mEffUntilId = useId();
  const rBrandId = useId();
  const rMinId = useId();
  const rMaxId = useId();
  const rFeeId = useId();
  const rSettleId = useId();
  const rEffFromId = useId();
  const rEffUntilId = useId();

  const isCardType = mType === "debit_card" || mType === "credit_card";
  const allowsInstallments =
    mType === "credit_card" || mType === "credit_receivable";

  function openNewMethod() {
    setEditingMethod(null);
    setMethodError(null);
    setMName("");
    setMType("pix");
    setMDest("Conta bancária da unidade");
    setMBrands(["Visa", "Mastercard", "Elo"]);
    setMMaxInst("1");
    setMSettleDays("0");
    setMFee("0,00");
    setMEffFrom(todayIso);
    setMEffUntil("");
    setMethodSheetOpen(true);
  }

  function openEditMethod(m: PaymentMethodDTO) {
    setEditingMethod(m);
    setMethodError(null);
    setMName(m.name);
    setMType(m.methodType);
    setMDest(m.destinationLabel);
    setMBrands(m.allowedBrands);
    setMMaxInst(String(m.maxInstallments));
    setMSettleDays(String(m.defaultSettlementDays));
    setMFee(bpsToInput(m.defaultFeeBps));
    setMEffFrom(m.effectiveFrom);
    setMEffUntil(m.effectiveUntil ?? "");
    setMethodSheetOpen(true);
  }

  function handleSaveMethod() {
    setMethodError(null);
    const payload = {
      ...(editingMethod ? { expectedVersion: editingMethod.version } : {}),
      name: mName.trim(),
      methodType: mType,
      destinationLabel: mDest.trim(),
      requiresOpenCashSession: mType === "cash",
      allowedBrands: isCardType ? mBrands : [],
      maxInstallments: allowsInstallments ? Number(mMaxInst) || 1 : 1,
      defaultSettlementDays: Number(mSettleDays) || 0,
      defaultFeeBps: mFee.trim() || "0",
      effectiveFrom: mEffFrom || todayIso,
      effectiveUntil: mEffUntil.trim() || null,
    };

    startTransition(async () => {
      const res = editingMethod
        ? await updatePaymentMethodAction({
            organizationSlug,
            locationSlug,
            paymentMethodId: editingMethod.id,
            input: payload,
          })
        : await createPaymentMethodAction({
            organizationSlug,
            locationSlug,
            input: payload,
          });
      if (!res.ok) {
        setMethodError(res.error ?? "Não foi possível salvar o meio.");
        return;
      }
      setMethodSheetOpen(false);
      setFeedback({
        type: "success",
        message: editingMethod
          ? "Configuração do meio atualizada (pagamentos históricos preservam o snapshot original)."
          : "Novo meio de pagamento cadastrado na unidade.",
      });
      router.refresh();
    });
  }

  function handleToggleMethodStatus(m: PaymentMethodDTO) {
    setFeedback(null);
    const nextStatus = m.status === "active" ? "inactive" : "active";
    startTransition(async () => {
      const res = await updatePaymentMethodAction({
        organizationSlug,
        locationSlug,
        paymentMethodId: m.id,
        input: {
          expectedVersion: m.version,
          name: m.name,
          methodType: m.methodType,
          destinationLabel: m.destinationLabel,
          requiresOpenCashSession: m.requiresOpenCashSession,
          allowedBrands: m.allowedBrands,
          maxInstallments: m.maxInstallments,
          defaultSettlementDays: m.defaultSettlementDays,
          defaultFeeBps: m.defaultFeeBps,
          effectiveFrom: m.effectiveFrom,
          effectiveUntil: m.effectiveUntil,
          status: nextStatus,
        },
      });
      if (!res.ok) {
        setFeedback({
          type: "error",
          message: res.error ?? "Não foi possível alterar o status.",
        });
        return;
      }
      setFeedback({
        type: "success",
        message:
          nextStatus === "inactive"
            ? `Meio "${m.name}" inativado (histórico de recebimentos preservado).`
            : `Meio "${m.name}" reativado.`,
      });
      router.refresh();
    });
  }

  function openNewRule(m: PaymentMethodDTO) {
    setRuleMethod(m);
    setEditingRule(null);
    setRuleError(null);
    setRBrand("");
    setRMinInst("1");
    setRMaxInst(String(Math.min(m.maxInstallments, 2)));
    setRFee(bpsToInput(m.defaultFeeBps));
    setRSettleDays(String(m.defaultSettlementDays));
    setREffFrom(todayIso);
    setREffUntil("");
  }

  function openEditRule(m: PaymentMethodDTO, rule: PaymentMethodRuleDTO) {
    setRuleMethod(m);
    setEditingRule(rule);
    setRuleError(null);
    setRBrand(rule.cardBrand ?? "");
    setRMinInst(String(rule.minInstallments));
    setRMaxInst(String(rule.maxInstallments));
    setRFee(bpsToInput(rule.feeBps));
    setRSettleDays(String(rule.settlementDays));
    setREffFrom(rule.effectiveFrom);
    setREffUntil(rule.effectiveUntil ?? "");
  }

  function handleSaveRule() {
    if (!ruleMethod) return;
    setRuleError(null);
    const payload = {
      ...(editingRule ? { expectedVersion: editingRule.version } : {}),
      cardBrand: ruleMethod.acceptsCardBrand ? rBrand.trim() || null : null,
      minInstallments: Number(rMinInst) || 1,
      maxInstallments: Number(rMaxInst) || 1,
      feeBps: rFee.trim(),
      settlementDays: Number(rSettleDays) || 0,
      effectiveFrom: rEffFrom || todayIso,
      effectiveUntil: rEffUntil.trim() || null,
    };

    startTransition(async () => {
      const res = editingRule
        ? await updatePaymentMethodRuleAction({
            organizationSlug,
            locationSlug,
            paymentMethodId: ruleMethod.id,
            ruleId: editingRule.id,
            input: payload,
          })
        : await createPaymentMethodRuleAction({
            organizationSlug,
            locationSlug,
            paymentMethodId: ruleMethod.id,
            input: payload,
          });
      if (!res.ok) {
        setRuleError(res.error ?? "Não foi possível salvar a regra.");
        return;
      }
      setRuleMethod(null);
      setEditingRule(null);
      setFeedback({
        type: "success",
        message: "Regra de taxa e liquidação salva (aplica-se apenas a novos lançamentos).",
      });
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
            Meios de pagamento e taxas
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Configure os meios aceitos em {locationName}, bandeiras, limites de
            parcelamento, prazos de liquidação e regras de taxa.
          </p>
        </div>
        {canManage ? (
          <Button variant="primary" size="md" onClick={openNewMethod}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Novo meio de pagamento
          </Button>
        ) : null}
      </div>

      <Alert variant="info" title="Configuração gerencial com snapshots históricos">
        Alterações de taxas, prazos ou inativação nunca recalculam comandas e
        pagamentos anteriores. O sistema registra lançamentos operacionais sem
        processar maquininhas, PIX ou cobranças externas automaticamente.
      </Alert>

      {feedback ? (
        <Alert
          variant={feedback.type === "success" ? "success" : "destructive"}
        >
          {feedback.message}
        </Alert>
      ) : null}

      {methods.length === 0 ? (
        <EmptyState
          icon={<CreditCard className="h-5 w-5" aria-hidden="true" />}
          title="Nenhum meio de pagamento configurado"
          description="Cadastre os meios aceitos (Dinheiro, PIX, Débito, Crédito, A prazo) para habilitar o lançamento na comanda."
          action={
            canManage ? (
              <Button variant="primary" size="sm" onClick={openNewMethod}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                Cadastrar primeiro meio
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-4">
          {methods.map((method) => (
            <Card key={method.id}>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle className="text-base">{method.name}</CardTitle>
                      <Badge variant="outline">
                        {PAYMENT_METHOD_TYPE_LABELS[method.methodType]}
                      </Badge>
                      {method.status === "active" ? (
                        <Badge variant="success">
                          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                          Ativo
                        </Badge>
                      ) : (
                        <Badge variant="outline">
                          <Archive className="h-3 w-3" aria-hidden="true" />
                          Inativo
                        </Badge>
                      )}
                      {method.requiresOpenCashSession ? (
                        <Badge variant="secondary">Exige caixa aberto</Badge>
                      ) : null}
                    </div>
                    <CardDescription>
                      Destino: <strong>{method.destinationLabel}</strong> · Taxa
                      padrão: <strong>{formatBpsPercentPtBr(method.defaultFeeBps)}</strong> ·
                      Liquidação padrão: <strong>D+{method.defaultSettlementDays}</strong> ·
                      Até <strong>{method.maxInstallments}x</strong>
                    </CardDescription>
                    {method.acceptsCardBrand && method.allowedBrands.length > 0 ? (
                      <p className="text-xs text-muted-foreground">
                        Bandeiras aceitas: {method.allowedBrands.join(", ")}
                      </p>
                    ) : null}
                  </div>

                  {canManage ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={pending}
                        onClick={() => openNewRule(method)}
                      >
                        <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                        Nova regra
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={pending}
                        onClick={() => openEditMethod(method)}
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        Editar
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={pending}
                        onClick={() => handleToggleMethodStatus(method)}
                      >
                        {method.status === "active" ? (
                          <>
                            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                            Inativar
                          </>
                        ) : (
                          <>
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            Reativar
                          </>
                        )}
                      </Button>
                    </div>
                  ) : null}
                </div>
              </CardHeader>

              {method.rules.length > 0 ? (
                <CardContent className="border-t border-border/70 pt-3 space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Regras específicas por faixa / bandeira ({method.rules.length})
                  </p>
                  <div className="divide-y divide-border/70 rounded-[8px] border border-border bg-muted/30">
                    {method.rules.map((rule) => (
                      <div
                        key={rule.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                      >
                        <div className="space-y-0.5">
                          <span className="font-medium text-foreground">
                            {rule.minInstallments === rule.maxInstallments
                              ? `${rule.minInstallments}x`
                              : `${rule.minInstallments}x a ${rule.maxInstallments}x`}
                            {rule.cardBrand ? ` · ${rule.cardBrand}` : " · Todas as bandeiras"}
                          </span>
                          <p className="text-muted-foreground">
                            Taxa: <strong>{formatBpsPercentPtBr(rule.feeBps)}</strong> ·
                            Prazo: <strong>D+{rule.settlementDays}</strong> ·
                            Vigência: {rule.effectiveFrom}
                            {rule.effectiveUntil ? ` até ${rule.effectiveUntil}` : " em diante"}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge
                            variant={rule.status === "active" ? "success" : "outline"}
                          >
                            {rule.status === "active" ? "Vigente" : "Inativa"}
                          </Badge>
                          {canManage ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-xs"
                              onClick={() => openEditRule(method, rule)}
                            >
                              Editar
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              ) : null}
            </Card>
          ))}
        </div>
      )}

      {/* Sheet: Meio de pagamento */}
      <Sheet
        open={methodSheetOpen}
        onOpenChange={setMethodSheetOpen}
        size="md"
        title={
          editingMethod ? "Editar meio de pagamento" : "Novo meio de pagamento"
        }
        description="Defina o tipo estrutural, conta/destino, bandeiras (cartões), parcelamento e taxas de referência."
      >
        <div className="space-y-4">
          {methodError ? <Alert variant="destructive">{methodError}</Alert> : null}

          <Field label="Nome de exibição" htmlFor={mNameId} required>
            <Input
              id={mNameId}
              type="text"
              autoComplete="off"
              placeholder="Ex.: Cartão de Crédito"
              value={mName}
              onChange={(e) => setMName(e.target.value)}
            />
          </Field>

          <Field label="Tipo estrutural" htmlFor={mTypeId} required>
            <select
              id={mTypeId}
              value={mType}
              onChange={(e) => {
                const next = e.target.value as PaymentMethodType;
                setMType(next);
                if (next !== "credit_card" && next !== "credit_receivable") {
                  setMMaxInst("1");
                }
              }}
              className={selectClassName}
            >
              {PAYMENT_METHOD_TYPES.map((t) => (
                <option key={t} value={t}>
                  {PAYMENT_METHOD_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Conta de destino / caixa" htmlFor={mDestId} required>
            <Input
              id={mDestId}
              type="text"
              autoComplete="off"
              placeholder="Ex.: Caixa físico, Conta PIX, Carteira adquirente"
              value={mDest}
              onChange={(e) => setMDest(e.target.value)}
            />
          </Field>

          {isCardType ? (
            <div className="space-y-2">
              <p className="text-xs font-medium text-foreground">
                Bandeiras aceitas (somente cartões)
              </p>
              <div className="flex flex-wrap gap-2">
                {DEFAULT_CARD_BRANDS.map((brand) => {
                  const active = mBrands.includes(brand);
                  return (
                    <label
                      key={brand}
                      className="inline-flex items-center gap-1.5 rounded-[8px] border border-border bg-muted/40 px-2.5 py-1.5 text-xs cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={active}
                        onChange={(e) =>
                          setMBrands((prev) =>
                            e.target.checked
                              ? [...prev, brand]
                              : prev.filter((b) => b !== brand),
                          )
                        }
                        className="h-4 w-4 accent-primary"
                      />
                      <span>{brand}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Máx. parcelas" htmlFor={mMaxInstId}>
              <Input
                id={mMaxInstId}
                type="number"
                min={1}
                max={24}
                disabled={!allowsInstallments}
                value={allowsInstallments ? mMaxInst : "1"}
                onChange={(e) => setMMaxInst(e.target.value)}
              />
            </Field>
            <Field label="Taxa padrão (%)" htmlFor={mFeeId}>
              <Input
                id={mFeeId}
                type="text"
                inputMode="decimal"
                placeholder="0,00"
                value={mFee}
                onChange={(e) => setMFee(e.target.value)}
              />
            </Field>
            <Field label="Prazo (D+dias)" htmlFor={mSettleId}>
              <Input
                id={mSettleId}
                type="number"
                min={0}
                max={365}
                value={mSettleDays}
                onChange={(e) => setMSettleDays(e.target.value)}
              />
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Vigência a partir de" htmlFor={mEffFromId}>
              <Input
                id={mEffFromId}
                type="date"
                value={mEffFrom}
                onChange={(e) => setMEffFrom(e.target.value)}
              />
            </Field>
            <Field label="Vigência até (opcional)" htmlFor={mEffUntilId}>
              <Input
                id={mEffUntilId}
                type="date"
                value={mEffUntil}
                onChange={(e) => setMEffUntil(e.target.value)}
              />
            </Field>
          </div>

          <Button
            type="button"
            variant="primary"
            size="md"
            className="w-full"
            disabled={pending}
            onClick={handleSaveMethod}
          >
            {pending ? "Salvando..." : "Salvar meio de pagamento"}
          </Button>
        </div>
      </Sheet>

      {/* Sheet: Regra de taxa / faixa de parcelas */}
      <Sheet
        open={ruleMethod !== null}
        onOpenChange={(open) => {
          if (!open) {
            setRuleMethod(null);
            setEditingRule(null);
          }
        }}
        size="sm"
        title={
          editingRule
            ? `Editar regra · ${ruleMethod?.name ?? ""}`
            : `Nova regra de taxa · ${ruleMethod?.name ?? ""}`
        }
        description="Sobrescreve taxa e prazo padrão para a faixa de parcelas e bandeira informadas."
      >
        {ruleMethod ? (
          <div className="space-y-4">
            {ruleError ? <Alert variant="destructive">{ruleError}</Alert> : null}

            {ruleMethod.acceptsCardBrand ? (
              <Field label="Bandeira (opcional)" htmlFor={rBrandId}>
                <select
                  id={rBrandId}
                  value={rBrand}
                  onChange={(e) => setRBrand(e.target.value)}
                  className={selectClassName}
                >
                  <option value="">Todas as bandeiras</option>
                  {ruleMethod.allowedBrands.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="De (parcelas)" htmlFor={rMinId}>
                <Input
                  id={rMinId}
                  type="number"
                  min={1}
                  max={ruleMethod.maxInstallments}
                  value={rMinInst}
                  onChange={(e) => setRMinInst(e.target.value)}
                />
              </Field>
              <Field label="Até (parcelas)" htmlFor={rMaxId}>
                <Input
                  id={rMaxId}
                  type="number"
                  min={1}
                  max={ruleMethod.maxInstallments}
                  value={rMaxInst}
                  onChange={(e) => setRMaxInst(e.target.value)}
                />
              </Field>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Taxa (%)" htmlFor={rFeeId} required>
                <Input
                  id={rFeeId}
                  type="text"
                  inputMode="decimal"
                  placeholder="2,99"
                  value={rFee}
                  onChange={(e) => setRFee(e.target.value)}
                />
              </Field>
              <Field label="Liquidação (D+dias)" htmlFor={rSettleId} required>
                <Input
                  id={rSettleId}
                  type="number"
                  min={0}
                  max={365}
                  value={rSettleDays}
                  onChange={(e) => setRSettleDays(e.target.value)}
                />
              </Field>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Vigência inicial" htmlFor={rEffFromId}>
                <Input
                  id={rEffFromId}
                  type="date"
                  value={rEffFrom}
                  onChange={(e) => setREffFrom(e.target.value)}
                />
              </Field>
              <Field label="Vigência final" htmlFor={rEffUntilId}>
                <Input
                  id={rEffUntilId}
                  type="date"
                  value={rEffUntil}
                  onChange={(e) => setREffUntil(e.target.value)}
                />
              </Field>
            </div>

            <Button
              type="button"
              variant="primary"
              size="md"
              className="w-full"
              disabled={pending}
              onClick={handleSaveRule}
            >
              {pending ? "Salvando..." : "Salvar regra"}
            </Button>
          </div>
        ) : null}
      </Sheet>
    </div>
  );
}

"use client";

import {
  CheckCircle2,
  FlaskConical,
  PackageCheck,
  Plus,
  Undo2,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import {
  recordInternalConsumptionAction,
  recordPhysicalReturnAction,
} from "@/app/actions/inventory";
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
import { Sheet } from "@/components/ui/sheet";
import type { CommandStatus } from "@/db/schema/commands";
import { formatDateTimePtBr } from "@/lib/format";
import { formatCurrencyCentsPtBr } from "@/lib/money";
import type { CommandItemDTO } from "@/modules/commands/schemas";
import type {
  CommandInventoryContextDTO,
  CommandProductReconciliationItemDTO,
} from "@/modules/inventory/schemas";
import {
  UNIT_META,
  formatQuantityMilliPtBr,
} from "@/modules/inventory/units";
import type { EligibleProfessionalDTO } from "@/modules/team/schemas";

const selectClassName =
  "flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function makeKey(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function CommandInventoryPanel({
  organizationSlug,
  locationSlug,
  locationTimezone,
  commandId,
  commandStatus,
  commandItems,
  professionals,
  inventoryContext,
}: {
  organizationSlug: string;
  locationSlug: string;
  locationTimezone: string;
  commandId: string;
  commandStatus: CommandStatus;
  commandItems: CommandItemDTO[];
  professionals: EligibleProfessionalDTO[];
  inventoryContext: CommandInventoryContextDTO;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Sheet: Consumo interno vinculado à comanda
  const [consumeOpen, setConsumeOpen] = useState(false);
  const [consProdId, setConsProdId] = useState("");
  const [consQty, setConsQty] = useState("1");
  const [consServiceId, setConsServiceId] = useState("");
  const [consProfId, setConsProfId] = useState("");
  const [consReason, setConsReason] = useState("");
  const [consError, setConsError] = useState<string | null>(null);

  // Sheet: Devolução física conferida (separada do estorno financeiro)
  const [returningItem, setReturningItem] =
    useState<CommandProductReconciliationItemDTO | null>(null);
  const [retQty, setRetQty] = useState("1");
  const [retCondition, setRetCondition] = useState<"resale_ready" | "damaged">(
    "resale_ready",
  );
  const [retReason, setRetReason] = useState("");
  const [retError, setRetError] = useState<string | null>(null);

  const consProdFieldId = useId();
  const consQtyFieldId = useId();
  const consSvcFieldId = useId();
  const consProfFieldId = useId();
  const consReasonFieldId = useId();
  const retQtyFieldId = useId();
  const retCondFieldId = useId();
  const retReasonFieldId = useId();

  const serviceItems = commandItems.filter(
    (i) => i.itemType === "service" && i.serviceId,
  );
  const selectedConsProd = inventoryContext.consumableProducts.find(
    (p) => p.id === consProdId,
  );

  function openConsumeSheet(prefill?: {
    productId: string;
    qtyMilli: number;
    serviceId: string;
    serviceName: string;
  }) {
    const firstProd = prefill
      ? inventoryContext.consumableProducts.find(
          (p) => p.id === prefill.productId,
        )
      : inventoryContext.consumableProducts[0];
    setConsProdId(firstProd?.id ?? "");
    setConsQty(
      prefill ? formatQuantityMilliPtBr(prefill.qtyMilli) : "1",
    );
    const defaultSvcItem = prefill
      ? serviceItems.find((s) => s.serviceId === prefill.serviceId)
      : serviceItems[0];
    setConsServiceId(defaultSvcItem?.serviceId ?? "");
    setConsProfId(
      defaultSvcItem?.professionalProfileId ??
        professionals[0]?.professionalProfileId ??
        "",
    );
    setConsReason(
      prefill
        ? `Consumo no serviço ${prefill.serviceName}`
        : defaultSvcItem
          ? `Material usado em ${defaultSvcItem.descriptionSnapshot}`
          : "Consumo interno no atendimento",
    );
    setConsError(null);
    setConsumeOpen(true);
  }

  function handleSubmitConsumption() {
    setConsError(null);
    startTransition(async () => {
      const res = await recordInternalConsumptionAction({
        organizationSlug,
        locationSlug,
        input: {
          productId: consProdId,
          quantity: consQty.trim(),
          commandId,
          serviceId: consServiceId || null,
          professionalProfileId: consProfId || null,
          reason: consReason.trim(),
          idempotencyKey: makeKey("cmd-cons"),
        },
      });
      if (!res.ok) {
        setConsError(res.error ?? "Não foi possível registrar o material.");
        return;
      }
      setConsumeOpen(false);
      setFeedback({
        type: "success",
        message:
          "Consumo interno registrado com baixa imediata no estoque (não cobrado do cliente e sem comissão).",
      });
      router.refresh();
    });
  }

  function handleSubmitPhysicalReturn() {
    if (!returningItem) return;
    setRetError(null);
    startTransition(async () => {
      const res = await recordPhysicalReturnAction({
        organizationSlug,
        locationSlug,
        input: {
          commandId,
          commandItemId: returningItem.commandItemId,
          quantity: Number(retQty) || 1,
          condition: retCondition,
          reason: retReason.trim(),
          idempotencyKey: makeKey("phys-ret"),
        },
      });
      if (!res.ok) {
        setRetError(res.error ?? "Não foi possível registrar a devolução.");
        return;
      }
      setReturningItem(null);
      setRetReason("");
      setFeedback({
        type: "success",
        message:
          retCondition === "resale_ready"
            ? "Devolução física conferida registrada: item reintegrado ao saldo disponível."
            : "Devolução física avariada registrada com descarte auditado (saldo vendável preservado).",
      });
      router.refresh();
    });
  }

  const showReconciliation =
    commandStatus === "closed" &&
    inventoryContext.reconciliationItems.length > 0;

  return (
    <div className="space-y-6">
      {feedback ? (
        <Alert
          variant={feedback.type === "success" ? "success" : "destructive"}
        >
          {feedback.message}
        </Alert>
      ) : null}

      {/* Card 1: Consumo interno de material (não faturável) */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <FlaskConical
                  className="h-4 w-4 text-primary"
                  aria-hidden="true"
                />
                Material interno usado no atendimento (
                {inventoryContext.internalConsumptions.length})
              </CardTitle>
              <CardDescription>
                Uso interno não cobrado do cliente (sem alterar receita,
                desconto ou comissão). A baixa é imediata na confirmação e não
                retorna ao cancelar a comanda.
              </CardDescription>
            </div>

            {inventoryContext.permissions.canConsume &&
            commandStatus !== "cancelled" &&
            inventoryContext.consumableProducts.length > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={() => openConsumeSheet()}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Lançar material usado
              </Button>
            ) : null}
          </div>
        </CardHeader>

        <CardContent className="space-y-3">
          {/* Sugestões opcionais de ficha técnica */}
          {inventoryContext.permissions.canConsume &&
          commandStatus !== "cancelled" &&
          inventoryContext.suggestedMaterials.length > 0 ? (
            <div className="rounded-[10px] border border-border bg-muted/40 p-3 space-y-2 text-xs">
              <p className="font-semibold text-foreground">
                Sugestões da ficha técnica (não baixadas automaticamente)
              </p>
              <div className="flex flex-wrap gap-2">
                {inventoryContext.suggestedMaterials.map((sug) => (
                  <Button
                    key={sug.id}
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="h-8 text-xs"
                    disabled={pending}
                    onClick={() =>
                      openConsumeSheet({
                        productId: sug.productId,
                        qtyMilli: sug.suggestedQtyMilli,
                        serviceId: sug.serviceId,
                        serviceName: sug.serviceName,
                      })
                    }
                  >
                    + {sug.productName} (
                    {formatQuantityMilliPtBr(sug.suggestedQtyMilli)}{" "}
                    {UNIT_META[sug.consumptionUnit].shortLabel})
                  </Button>
                ))}
              </div>
            </div>
          ) : null}

          {inventoryContext.internalConsumptions.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              Nenhum consumo interno vinculado a esta comanda ainda.
            </p>
          ) : (
            <div className="divide-y divide-border rounded-[10px] border border-border">
              {inventoryContext.internalConsumptions.map((mov) => (
                <div
                  key={mov.id}
                  className="p-3 flex flex-wrap items-start justify-between gap-2 text-xs"
                >
                  <div className="space-y-0.5">
                    <p className="font-semibold text-foreground">
                      {mov.productName}
                    </p>
                    <p className="text-muted-foreground">
                      {mov.reason}
                      {mov.serviceName ? ` · Serviço: ${mov.serviceName}` : ""}
                      {mov.professionalName
                        ? ` · Prof.: ${mov.professionalName}`
                        : ""}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {formatDateTimePtBr(mov.occurredAt, locationTimezone)}
                      {mov.recordedByName ? ` · Por ${mov.recordedByName}` : ""}
                      {inventoryContext.permissions.canViewCost &&
                      mov.totalCostCents !== null
                        ? ` · Custo est.: ${formatCurrencyCentsPtBr(mov.totalCostCents)}`
                        : ""}
                    </p>
                  </div>
                  <div className="text-right">
                    <Badge variant="info">
                      {formatQuantityMilliPtBr(mov.enteredQtyMilli)}{" "}
                      {mov.enteredUnit}
                    </Badge>
                    {mov.enteredUnit !== mov.stockUnit ? (
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        (−{formatQuantityMilliPtBr(mov.quantityMilli)}{" "}
                        {UNIT_META[mov.stockUnit].shortLabel} estoque)
                      </p>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Card 2: Conferência de estoque e devolução física (comanda encerrada) */}
      {showReconciliation ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <PackageCheck
                className="h-4 w-4 text-primary"
                aria-hidden="true"
              />
              Reconciliação de estoque e devolução física
            </CardTitle>
            <CardDescription>
              Estorno financeiro não reintegra estoque automaticamente. Só
              registre devolução física após conferência do produto devolvido.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="divide-y divide-border rounded-[10px] border border-border">
              {inventoryContext.reconciliationItems.map((rec) => {
                const unitShort = UNIT_META[rec.stockUnit].shortLabel;
                return (
                  <div
                    key={rec.commandItemId}
                    className="p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-foreground">
                        {rec.productName}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="secondary">
                          Vendido: {rec.soldQuantity} {unitShort}
                        </Badge>
                        <Badge variant="success">
                          <CheckCircle2
                            className="h-3 w-3"
                            aria-hidden="true"
                          />
                          Baixado:{" "}
                          {formatQuantityMilliPtBr(rec.deductedSaleQtyMilli)}{" "}
                          {unitShort}
                        </Badge>
                        {rec.returnedResaleQtyMilli > 0 ? (
                          <Badge variant="info">
                            Devolvido revenda:{" "}
                            {formatQuantityMilliPtBr(
                              rec.returnedResaleQtyMilli,
                            )}{" "}
                            {unitShort}
                          </Badge>
                        ) : null}
                        {rec.returnedDamagedQtyMilli > 0 ? (
                          <Badge variant="warning">
                            Devolvido avariado:{" "}
                            {formatQuantityMilliPtBr(
                              rec.returnedDamagedQtyMilli,
                            )}{" "}
                            {unitShort}
                          </Badge>
                        ) : null}
                      </div>
                    </div>

                    {inventoryContext.permissions.canManageInventory &&
                    rec.returnableQuantity > 0 ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={pending}
                        onClick={() => {
                          setReturningItem(rec);
                          setRetQty("1");
                          setRetCondition("resale_ready");
                          setRetReason("");
                          setRetError(null);
                        }}
                      >
                        <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Registrar devolução física
                      </Button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* Sheet: Lançar consumo interno */}
      <Sheet
        open={consumeOpen}
        onOpenChange={setConsumeOpen}
        size="md"
        title="Registrar consumo interno no atendimento"
        description="Material usado no serviço (fracionado). Não é cobrado na comanda e não gera comissão."
      >
        <div className="space-y-4">
          {consError ? <Alert variant="destructive">{consError}</Alert> : null}

          <Field label="Material" htmlFor={consProdFieldId} required>
            <select
              id={consProdFieldId}
              value={consProdId}
              onChange={(e) => setConsProdId(e.target.value)}
              className={selectClassName}
            >
              {inventoryContext.consumableProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} (disp.: {formatQuantityMilliPtBr(p.availableQtyMilli)}{" "}
                  {UNIT_META[p.stockUnit].shortLabel})
                </option>
              ))}
            </select>
          </Field>

          <Field
            label={`Quantidade consumida (${selectedConsProd ? UNIT_META[selectedConsProd.consumptionUnit].label : "un"})`}
            htmlFor={consQtyFieldId}
            required
            hint="Aceita quantidade fracionada com até 3 casas decimais (ex.: 30 ou 25,5)."
          >
            <Input
              id={consQtyFieldId}
              inputMode="decimal"
              value={consQty}
              onChange={(e) => setConsQty(e.target.value)}
            />
          </Field>

          {serviceItems.length > 0 ? (
            <Field label="Serviço associado (opcional)" htmlFor={consSvcFieldId}>
              <select
                id={consSvcFieldId}
                value={consServiceId}
                onChange={(e) => setConsServiceId(e.target.value)}
                className={selectClassName}
              >
                <option value="">Sem vínculo específico</option>
                {serviceItems.map((s) => (
                  <option key={s.id} value={s.serviceId ?? ""}>
                    {s.descriptionSnapshot}
                    {s.professionalNameSnapshot
                      ? ` (${s.professionalNameSnapshot})`
                      : ""}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}

          <Field label="Profissional (opcional)" htmlFor={consProfFieldId}>
            <select
              id={consProfFieldId}
              value={consProfId}
              onChange={(e) => setConsProfId(e.target.value)}
              className={selectClassName}
            >
              <option value="">Sem profissional vinculado</option>
              {professionals.map((p) => (
                <option
                  key={p.professionalProfileId}
                  value={p.professionalProfileId}
                >
                  {p.displayName}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Motivo / observação" htmlFor={consReasonFieldId} required>
            <Input
              id={consReasonFieldId}
              value={consReason}
              onChange={(e) => setConsReason(e.target.value)}
            />
          </Field>

          <Button
            type="button"
            variant="primary"
            className="w-full"
            disabled={pending || !consProdId}
            onClick={handleSubmitConsumption}
          >
            {pending ? "Registrando..." : "Confirmar consumo interno"}
          </Button>
        </div>
      </Sheet>

      {/* Sheet: Devolução física conferida */}
      <Sheet
        open={returningItem !== null}
        onOpenChange={(open) => {
          if (!open) setReturningItem(null);
        }}
        size="md"
        title="Registrar devolução física conferida"
        description={
          returningItem
            ? `${returningItem.productName} · Máximo devolvível: ${returningItem.returnableQuantity} ${UNIT_META[returningItem.stockUnit].shortLabel}`
            : ""
        }
      >
        <div className="space-y-4">
          {retError ? <Alert variant="destructive">{retError}</Alert> : null}

          <Alert variant="info">
            Operação exclusivamente física de estoque: não movimenta caixa,
            recebíveis nem comissões.
          </Alert>

          <Field label="Quantidade devolvida" htmlFor={retQtyFieldId} required>
            <Input
              id={retQtyFieldId}
              type="number"
              min={1}
              max={returningItem?.returnableQuantity ?? 1}
              value={retQty}
              onChange={(e) => setRetQty(e.target.value)}
            />
          </Field>

          <Field
            label="Condição conferida do produto"
            htmlFor={retCondFieldId}
            required
          >
            <select
              id={retCondFieldId}
              value={retCondition}
              onChange={(e) =>
                setRetCondition(e.target.value as "resale_ready" | "damaged")
              }
              className={selectClassName}
            >
              <option value="resale_ready">
                Lacrados / próprio para revenda (reintegra saldo disponível)
              </option>
              <option value="damaged">
                Aberto / avariado (registra descarte sem reintegrar saldo
                vendável)
              </option>
            </select>
          </Field>

          <Field
            label="Motivo e conferência física"
            htmlFor={retReasonFieldId}
            required
          >
            <Input
              id={retReasonFieldId}
              value={retReason}
              onChange={(e) => setRetReason(e.target.value)}
              placeholder="Ex.: Cliente devolveu frasco lacrado em perfeito estado"
            />
          </Field>

          <Button
            type="button"
            variant="primary"
            className="w-full"
            disabled={pending}
            onClick={handleSubmitPhysicalReturn}
          >
            {pending ? "Registrando..." : "Confirmar devolução física"}
          </Button>
        </div>
      </Sheet>
    </div>
  );
}

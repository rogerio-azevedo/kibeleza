"use client";

import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Pencil,
  Percent,
  Plus,
  RotateCcw,
  Settings2,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import {
  createCommissionRuleAction,
  updateCommissionRuleAction,
  updateCommissionSettingsAction,
} from "@/app/actions/commissions";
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
import {
  COMMISSION_CALCULATION_BASES,
  COMMISSION_RECOGNITION_POLICIES,
  type CommissionCalculationBase,
  type CommissionRecognitionPolicy,
  type CommissionRuleKind,
} from "@/db/schema/commissions";
import {
  calculateBpsCents,
  formatBpsPercentPtBr,
  formatCurrencyCentsPtBr,
  parseMoneyReaisToCents,
  parsePercentToBps,
} from "@/lib/money";
import {
  COMMISSION_CALCULATION_BASE_LABELS,
  COMMISSION_RECOGNITION_POLICY_LABELS,
  COMMISSION_RULE_KIND_LABELS,
  type CommissionRuleDTO,
  type CommissionSettingsDTO,
} from "@/modules/commissions/schemas";
import type { ServiceCatalogItemDTO } from "@/modules/services/schemas";

const selectClassName =
  "flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function formatRuleSummary(rule: CommissionRuleDTO): string {
  if (rule.ruleKind === "none") return "Sem comissão (0% explícito)";
  if (rule.ruleKind === "percentage") {
    return `${formatBpsPercentPtBr(rule.rateBps ?? 0)} do serviço`;
  }
  return `${formatCurrencyCentsPtBr(rule.fixedCents ?? 0)} fixo/un.`;
}

function previewCommissionCents(
  priceCents: number | null,
  rule: CommissionRuleDTO | null,
): number | null {
  if (priceCents === null || !rule) return null;
  if (rule.ruleKind === "none") return 0;
  if (rule.ruleKind === "percentage") {
    return calculateBpsCents(priceCents, rule.rateBps ?? 0);
  }
  return rule.fixedCents ?? 0;
}

export function ServiceDefaultCommissionsTab({
  organizationSlug,
  locationSlug,
  locationName,
  todayIso,
  canManageRules,
  settings,
  rules,
  services,
}: {
  organizationSlug: string;
  locationSlug: string;
  locationName: string;
  todayIso: string;
  canManageRules: boolean;
  settings: CommissionSettingsDTO;
  rules: CommissionRuleDTO[];
  services: ServiceCatalogItemDTO[];
}) {
  const router = useRouter();
  const baseId = useId();
  const recogId = useId();
  const ruleKindId = useId();
  const rateId = useId();
  const fixedId = useId();
  const baseOverrideId = useId();
  const locScopeId = useId();
  const effFromId = useId();
  const effUntilId = useId();
  const notesId = useId();

  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Política do salão
  const [calcBase, setCalcBase] = useState<CommissionCalculationBase>(
    settings.calculationBase,
  );
  const [recogPolicy, setRecogPolicy] = useState<CommissionRecognitionPolicy>(
    settings.recognitionPolicy,
  );

  // Sheet de criação/edição de regra padrão do serviço
  const [sheetOpen, setSheetOpen] = useState(false);
  const [targetService, setTargetService] =
    useState<ServiceCatalogItemDTO | null>(null);
  const [editingRule, setEditingRule] = useState<CommissionRuleDTO | null>(null);
  const [ruleKind, setRuleKind] = useState<CommissionRuleKind>("percentage");
  const [rateInput, setRateInput] = useState("40");
  const [fixedInput, setFixedInput] = useState("25,00");
  const [baseOverride, setBaseOverride] = useState<string>("");
  const [locationScope, setLocationScope] = useState<
    "all_locations" | "current_location"
  >("all_locations");
  const [effectiveFrom, setEffectiveFrom] = useState(todayIso);
  const [effectiveUntil, setEffectiveUntil] = useState("");
  const [ruleNotes, setRuleNotes] = useState("");
  const [sheetError, setSheetError] = useState<string | null>(null);

  const serviceDefaultRules = rules.filter(
    (r) => r.scopeType === "service_default",
  );

  function openNewRuleForService(svc: ServiceCatalogItemDTO) {
    setTargetService(svc);
    setEditingRule(null);
    setRuleKind("percentage");
    setRateInput("40");
    setFixedInput("25,00");
    setBaseOverride("");
    setLocationScope("all_locations");
    setEffectiveFrom(todayIso);
    setEffectiveUntil("");
    setRuleNotes("");
    setSheetError(null);
    setSheetOpen(true);
  }

  function openEditRule(svc: ServiceCatalogItemDTO, rule: CommissionRuleDTO) {
    setTargetService(svc);
    setEditingRule(rule);
    setRuleKind(rule.ruleKind);
    setRateInput(
      rule.rateBps !== null
        ? (rule.rateBps / 100).toString().replace(".", ",")
        : "0",
    );
    setFixedInput(
      rule.fixedCents !== null
        ? (rule.fixedCents / 100).toFixed(2).replace(".", ",")
        : "0,00",
    );
    setBaseOverride(rule.calculationBaseOverride ?? "");
    setLocationScope(rule.locationId ? "current_location" : "all_locations");
    setEffectiveFrom(rule.effectiveFrom);
    setEffectiveUntil(rule.effectiveUntil ?? "");
    setRuleNotes(rule.notes ?? "");
    setSheetError(null);
    setSheetOpen(true);
  }

  function handleSaveSettings() {
    setFeedback(null);
    startTransition(async () => {
      const res = await updateCommissionSettingsAction({
        organizationSlug,
        locationSlug,
        calculationBase: calcBase,
        recognitionPolicy: recogPolicy,
        expectedVersion: settings.id ? settings.version : undefined,
      });
      if (!res.ok) {
        setFeedback({
          type: "error",
          message: res.error ?? "Não foi possível salvar a política.",
        });
        return;
      }
      setFeedback({
        type: "success",
        message:
          "Política de comissionamento atualizada. Comandas já encerradas preservam o snapshot histórico.",
      });
      router.refresh();
    });
  }

  function handleSaveRule() {
    if (!targetService) return;
    setSheetError(null);

    let parsedBps: number | null = null;
    let parsedFixed: number | null = null;

    if (ruleKind === "percentage") {
      const bps = parsePercentToBps(rateInput);
      if (bps === null || Number.isNaN(bps)) {
        setSheetError("Informe um percentual válido entre 0% e 100%.");
        return;
      }
      parsedBps = bps;
    } else if (ruleKind === "fixed") {
      const cents = parseMoneyReaisToCents(fixedInput);
      if (cents === null || Number.isNaN(cents)) {
        setSheetError("Informe um valor fixo válido em reais (ex.: 25,00).");
        return;
      }
      parsedFixed = cents;
    }

    const overrideVal =
      baseOverride === "net_service" ||
      baseOverride === "gross_service" ||
      baseOverride === "net_after_fees"
        ? baseOverride
        : null;

    startTransition(async () => {
      const res = editingRule
        ? await updateCommissionRuleAction({
            organizationSlug,
            locationSlug,
            ruleId: editingRule.id,
            expectedVersion: editingRule.version,
            ruleKind,
            rateBps: parsedBps,
            fixedCents: parsedFixed,
            calculationBaseOverride: overrideVal,
            effectiveFrom,
            effectiveUntil: effectiveUntil.trim() || null,
            notes: ruleNotes.trim() || null,
          })
        : await createCommissionRuleAction({
            organizationSlug,
            locationSlug,
            scopeType: "service_default",
            locationScope,
            serviceId: targetService.id,
            ruleKind,
            rateBps: parsedBps,
            fixedCents: parsedFixed,
            calculationBaseOverride: overrideVal,
            effectiveFrom,
            effectiveUntil: effectiveUntil.trim() || null,
            notes: ruleNotes.trim() || null,
          });

      if (!res.ok) {
        setSheetError(res.error ?? "Não foi possível salvar a regra.");
        return;
      }

      setSheetOpen(false);
      setFeedback({
        type: "success",
        message: editingRule
          ? `Regra padrão de "${targetService.name}" atualizada (novos fechamentos passam a usá-la).`
          : `Regra padrão de "${targetService.name}" cadastrada com sucesso.`,
      });
      router.refresh();
    });
  }

  function handleToggleRuleStatus(rule: CommissionRuleDTO) {
    setFeedback(null);
    const nextStatus = rule.status === "active" ? "inactive" : "active";
    startTransition(async () => {
      const res = await updateCommissionRuleAction({
        organizationSlug,
        locationSlug,
        ruleId: rule.id,
        expectedVersion: rule.version,
        status: nextStatus,
      });
      if (!res.ok) {
        setFeedback({
          type: "error",
          message: res.error ?? "Não foi possível alterar o estado da regra.",
        });
        return;
      }
      setFeedback({
        type: "success",
        message:
          nextStatus === "inactive"
            ? "Regra inativada. Snapshots históricos permanecem inalterados."
            : "Regra reativada com validação de vigência.",
      });
      router.refresh();
    });
  }

  return (
    <div className="space-y-5">
      {feedback ? (
        <Alert
          variant={feedback.type === "success" ? "success" : "destructive"}
        >
          {feedback.message}
        </Alert>
      ) : null}

      <Alert variant="info">
        <strong>Acesso restrito à gestão:</strong> a recepção não visualiza
        regras nem valores de comissão. Alterações de regra valem apenas para
        fechamentos futuros e nunca modificam snapshots já encerrados.
      </Alert>

      {/* Política global de base e reconhecimento do salão */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Settings2 className="h-4 w-4 text-primary" aria-hidden="true" />
                Política de cálculo e reconhecimento do salão
              </CardTitle>
              <CardDescription>
                Proposta configurável para o salão — ajuste livremente antes de
                operar com dados reais. Gorjetas são sempre separadas e não
                entram na base de comissão.
              </CardDescription>
            </div>
            {settings.isDefaultProposal ? (
              <Badge variant="warning">Proposta inicial padrão</Badge>
            ) : (
              <Badge variant="success">
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                Política configurada (v{settings.version})
              </Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Base de cálculo padrão" htmlFor={baseId}>
              <select
                id={baseId}
                className={selectClassName}
                value={calcBase}
                disabled={!canManageRules || pending}
                onChange={(e) =>
                  setCalcBase(e.target.value as CommissionCalculationBase)
                }
              >
                {COMMISSION_CALCULATION_BASES.map((b) => (
                  <option key={b} value={b}>
                    {COMMISSION_CALCULATION_BASE_LABELS[b]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Política de reconhecimento" htmlFor={recogId}>
              <select
                id={recogId}
                className={selectClassName}
                value={recogPolicy}
                disabled={!canManageRules || pending}
                onChange={(e) =>
                  setRecogPolicy(e.target.value as CommissionRecognitionPolicy)
                }
              >
                {COMMISSION_RECOGNITION_POLICIES.map((p) => (
                  <option key={p} value={p}>
                    {COMMISSION_RECOGNITION_POLICY_LABELS[p]}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {canManageRules ? (
            <div className="flex justify-end">
              <Button
                variant="primary"
                size="md"
                disabled={pending}
                onClick={handleSaveSettings}
              >
                {pending ? "Salvando..." : "Salvar política do salão"}
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Regras padrão por serviço */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Percent className="h-4 w-4 text-primary" aria-hidden="true" />
            Comissão padrão por serviço ({services.length})
          </CardTitle>
          <CardDescription>
            Zero explícito (&ldquo;Sem comissão&rdquo;) é diferente de &ldquo;Não
            configurada&rdquo;. Serviços sem regra são sinalizados claramente na
            apuração.
          </CardDescription>
        </CardHeader>
        <CardContent className="divide-y divide-border p-0">
          {services.map((svc) => {
            const svcRules = serviceDefaultRules.filter(
              (r) => r.serviceId === svc.id,
            );
            const activeUnitRule = svcRules.find(
              (r) => r.status === "active" && r.locationId !== null,
            );
            const activeOrgRule = svcRules.find(
              (r) => r.status === "active" && r.locationId === null,
            );
            const effectiveRule = activeUnitRule ?? activeOrgRule ?? null;
            const previewCents = previewCommissionCents(
              svc.priceCents,
              effectiveRule,
            );

            return (
              <div key={svc.id} className="space-y-3 px-5 py-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-foreground">
                        {svc.name}
                      </span>
                      {svc.categoryName ? (
                        <Badge variant="outline">{svc.categoryName}</Badge>
                      ) : null}
                      {svc.priceCents !== null ? (
                        <Badge variant="secondary">
                          Preço: {formatCurrencyCentsPtBr(svc.priceCents)}
                        </Badge>
                      ) : null}
                      {effectiveRule ? (
                        <Badge
                          variant={
                            effectiveRule.ruleKind === "none"
                              ? "secondary"
                              : "success"
                          }
                        >
                          {formatRuleSummary(effectiveRule)}
                        </Badge>
                      ) : (
                        <Badge variant="warning">
                          <AlertTriangle
                            className="h-3 w-3"
                            aria-hidden="true"
                          />
                          Não configurada
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {effectiveRule ? (
                        <>
                          Vigência: {effectiveRule.effectiveFrom}
                          {effectiveRule.effectiveUntil
                            ? ` até ${effectiveRule.effectiveUntil}`
                            : " (em aberto)"}
                          {" · "}
                          {effectiveRule.locationName
                            ? `Exclusiva: ${effectiveRule.locationName}`
                            : "Todas as unidades"}
                          {effectiveRule.calculationBaseOverride
                            ? ` · Base: ${COMMISSION_CALCULATION_BASE_LABELS[effectiveRule.calculationBaseOverride]}`
                            : " · Base padrão do salão"}
                          {previewCents !== null
                            ? ` · Prévia sobre preço cheio: ${formatCurrencyCentsPtBr(previewCents)}`
                            : ""}
                        </>
                      ) : (
                        "Nenhuma regra padrão ativa para este serviço."
                      )}
                    </p>
                  </div>

                  {canManageRules ? (
                    <div className="flex shrink-0 flex-wrap gap-2">
                      <Button
                        variant="outline"
                        size="md"
                        onClick={() => openNewRuleForService(svc)}
                      >
                        <Plus className="h-4 w-4" aria-hidden="true" />
                        Nova regra
                      </Button>
                    </div>
                  ) : null}
                </div>

                {svcRules.length > 0 ? (
                  <div className="space-y-2 rounded-[8px] border border-border bg-muted/25 p-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Regras registradas ({svcRules.length})
                    </p>
                    {svcRules.map((rule) => (
                      <div
                        key={rule.id}
                        className="flex flex-col gap-2 rounded-[6px] border border-border bg-card px-3 py-2 text-xs sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-foreground">
                              {formatRuleSummary(rule)}
                            </span>
                            <Badge
                              variant={
                                rule.status === "active"
                                  ? "success"
                                  : "secondary"
                              }
                            >
                              {rule.status === "active" ? "Ativa" : "Inativa"}
                            </Badge>
                            <Badge variant="outline">
                              {rule.locationName
                                ? `Unidade: ${rule.locationName}`
                                : "Todas unidades"}
                            </Badge>
                            <span className="text-[11px] text-muted-foreground">
                              v{rule.version}
                            </span>
                          </div>
                          <p className="text-[11px] text-muted-foreground">
                            Vigência: {rule.effectiveFrom}
                            {rule.effectiveUntil
                              ? ` → ${rule.effectiveUntil}`
                              : " → em aberto"}
                            {rule.notes ? ` · ${rule.notes}` : ""}
                          </p>
                        </div>

                        {canManageRules ? (
                          <div className="flex shrink-0 flex-wrap gap-1.5">
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={pending}
                              onClick={() => openEditRule(svc, rule)}
                            >
                              <Pencil
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              Editar
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={pending}
                              onClick={() => handleToggleRuleStatus(rule)}
                            >
                              {rule.status === "active" ? (
                                <>
                                  <Archive
                                    className="h-3.5 w-3.5"
                                    aria-hidden="true"
                                  />
                                  Inativar
                                </>
                              ) : (
                                <>
                                  <RotateCcw
                                    className="h-3.5 w-3.5"
                                    aria-hidden="true"
                                  />
                                  Reativar
                                </>
                              )}
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </CardContent>
      </Card>

      {/* Sheet criar/editar regra padrão de serviço */}
      <Sheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        size="md"
        title={
          editingRule
            ? `Editar comissão padrão · ${targetService?.name ?? ""}`
            : `Nova comissão padrão · ${targetService?.name ?? ""}`
        }
        description="Regras ativas não podem ter vigência sobreposta no mesmo escopo. Snapshots antigos não são alterados."
      >
        <div className="space-y-4">
          {sheetError ? <Alert variant="destructive">{sheetError}</Alert> : null}

          <Field label="Tipo de remuneração" htmlFor={ruleKindId} required>
            <select
              id={ruleKindId}
              className={selectClassName}
              value={ruleKind}
              onChange={(e) =>
                setRuleKind(e.target.value as CommissionRuleKind)
              }
            >
              <option value="percentage">
                {COMMISSION_RULE_KIND_LABELS.percentage}
              </option>
              <option value="fixed">{COMMISSION_RULE_KIND_LABELS.fixed}</option>
              <option value="none">{COMMISSION_RULE_KIND_LABELS.none}</option>
            </select>
          </Field>

          {ruleKind === "percentage" ? (
            <Field label="Percentual (%)" htmlFor={rateId} required>
              <Input
                id={rateId}
                type="text"
                inputMode="decimal"
                placeholder="40"
                value={rateInput}
                onChange={(e) => setRateInput(e.target.value)}
              />
            </Field>
          ) : null}

          {ruleKind === "fixed" ? (
            <Field
              label="Valor fixo por unidade realizada (R$)"
              htmlFor={fixedId}
              required
            >
              <Input
                id={fixedId}
                type="text"
                inputMode="decimal"
                placeholder="25,00"
                value={fixedInput}
                onChange={(e) => setFixedInput(e.target.value)}
              />
            </Field>
          ) : null}

          {!editingRule ? (
            <Field label="Abrangência de unidade" htmlFor={locScopeId}>
              <select
                id={locScopeId}
                className={selectClassName}
                value={locationScope}
                onChange={(e) =>
                  setLocationScope(
                    e.target.value as "all_locations" | "current_location",
                  )
                }
              >
                <option value="all_locations">
                  Todas as unidades da organização
                </option>
                <option value="current_location">
                  Exclusiva de {locationName}
                </option>
              </select>
            </Field>
          ) : null}

          <Field
            label="Base de cálculo (opcional)"
            htmlFor={baseOverrideId}
            hint="Deixe em branco para seguir a política global do salão."
          >
            <select
              id={baseOverrideId}
              className={selectClassName}
              value={baseOverride}
              onChange={(e) => setBaseOverride(e.target.value)}
            >
              <option value="">Seguir política global do salão</option>
              {COMMISSION_CALCULATION_BASES.map((b) => (
                <option key={b} value={b}>
                  {COMMISSION_CALCULATION_BASE_LABELS[b]}
                </option>
              ))}
            </select>
          </Field>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Vigência inicial" htmlFor={effFromId} required>
              <Input
                id={effFromId}
                type="date"
                value={effectiveFrom}
                onChange={(e) => setEffectiveFrom(e.target.value)}
              />
            </Field>
            <Field
              label="Vigência final (opcional)"
              htmlFor={effUntilId}
              hint="Vazio = em aberto"
            >
              <Input
                id={effUntilId}
                type="date"
                value={effectiveUntil}
                onChange={(e) => setEffectiveUntil(e.target.value)}
              />
            </Field>
          </div>

          <Field label="Observações internas (opcional)" htmlFor={notesId}>
            <Input
              id={notesId}
              type="text"
              placeholder="Ex.: Regra acordada para tabela 2026"
              value={ruleNotes}
              onChange={(e) => setRuleNotes(e.target.value)}
            />
          </Field>

          <Button
            variant="primary"
            size="md"
            className="w-full"
            disabled={pending}
            onClick={handleSaveRule}
          >
            {pending ? "Salvando..." : "Salvar regra de comissão"}
          </Button>
        </div>
      </Sheet>
    </div>
  );
}

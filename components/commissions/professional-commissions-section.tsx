"use client";

import {
  AlertTriangle,
  Archive,
  Layers,
  Pencil,
  Percent,
  Plus,
  RotateCcw,
  Search,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useMemo, useState, useTransition } from "react";
import {
  createCommissionRuleAction,
  updateCommissionRuleAction,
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
  type CommissionRuleKind,
  type CommissionRuleScope,
} from "@/db/schema/commissions";
import {
  calculateBpsCents,
  formatBpsPercentPtBr,
  formatCurrencyCentsPtBr,
  parseMoneyReaisToCents,
  parsePercentToBps,
} from "@/lib/money";
import {
  resolveEffectiveCommissionRule,
  type CandidateCommissionRule,
} from "@/modules/commissions/engine";
import {
  COMMISSION_CALCULATION_BASE_LABELS,
  COMMISSION_RULE_KIND_LABELS,
  COMMISSION_RULE_SCOPE_LABELS,
  type CommissionRuleDTO,
  type CommissionSettingsDTO,
} from "@/modules/commissions/schemas";
import type {
  LocationServicesCatalogDTO,
  ServiceCatalogItemDTO,
} from "@/modules/services/schemas";

const selectClassName =
  "flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function toCandidateRules(
  rules: readonly CommissionRuleDTO[],
): CandidateCommissionRule[] {
  return rules.map((r) => ({
    id: r.id,
    scopeType: r.scopeType,
    locationId: r.locationId,
    serviceId: r.serviceId,
    professionalProfileId: r.professionalProfileId,
    ruleKind: r.ruleKind,
    rateBps: r.rateBps,
    fixedCents: r.fixedCents,
    calculationBaseOverride: r.calculationBaseOverride,
    effectiveFrom: r.effectiveFrom,
    effectiveUntil: r.effectiveUntil,
    status: r.status,
  }));
}

function formatRuleValue(
  rule: Pick<CommissionRuleDTO, "ruleKind" | "rateBps" | "fixedCents"> | null,
): string {
  if (!rule) return "Não configurada";
  if (rule.ruleKind === "none") return "Sem comissão (0% explícito)";
  if (rule.ruleKind === "percentage") {
    return `${formatBpsPercentPtBr(rule.rateBps ?? 0)}`;
  }
  return `${formatCurrencyCentsPtBr(rule.fixedCents ?? 0)} fixo/un.`;
}

function previewCents(
  priceCents: number | null,
  rule: Pick<CandidateCommissionRule, "ruleKind" | "rateBps" | "fixedCents"> | null,
): number | null {
  if (priceCents === null || !rule) return null;
  if (rule.ruleKind === "none") return 0;
  if (rule.ruleKind === "percentage") {
    return calculateBpsCents(priceCents, rule.rateBps ?? 0);
  }
  return rule.fixedCents ?? 0;
}

function formatComparison(
  effective: CandidateCommissionRule | null,
  serviceDefault: CandidateCommissionRule | null,
): string | null {
  if (!effective) return null;
  if (effective.scopeType === "service_default") {
    return "Herda padrão do serviço";
  }
  if (effective.scopeType === "professional_default") {
    return "Via padrão geral do profissional (serviço sem regra)";
  }
  if (effective.scopeType === "organization_default") {
    return "Via padrão geral do salão";
  }
  // Exceção profissional + serviço
  if (!serviceDefault) return "Exceção ativa (serviço sem padrão)";
  if (
    effective.ruleKind === "percentage" &&
    serviceDefault.ruleKind === "percentage"
  ) {
    const diffBps = (effective.rateBps ?? 0) - (serviceDefault.rateBps ?? 0);
    if (diffBps === 0) return "Mesmo percentual do padrão do serviço";
    const sign = diffBps > 0 ? "+" : "−";
    return `${sign}${formatBpsPercentPtBr(Math.abs(diffBps))} vs padrão (${formatBpsPercentPtBr(serviceDefault.rateBps ?? 0)})`;
  }
  if (effective.ruleKind === "none") {
    return `Zero explícito (interrompe padrão ${formatRuleValue(serviceDefault)})`;
  }
  return `Substitui padrão (${formatRuleValue(serviceDefault)})`;
}

export function ProfessionalCommissionsSection({
  organizationSlug,
  locationSlug,
  locationId,
  locationName,
  todayIso,
  professionalProfileId,
  professionalDisplayName,
  canManageRules,
  settings,
  rules,
  catalog,
}: {
  organizationSlug: string;
  locationSlug: string;
  locationId: string;
  locationName: string;
  todayIso: string;
  professionalProfileId: string;
  professionalDisplayName: string;
  canManageRules: boolean;
  settings: CommissionSettingsDTO;
  rules: CommissionRuleDTO[];
  catalog: LocationServicesCatalogDTO;
}) {
  const router = useRouter();
  const searchId = useId();
  const catFilterId = useId();
  const kindId = useId();
  const rateId = useId();
  const fixedId = useId();
  const locScopeId = useId();
  const baseOverrideId = useId();
  const effFromId = useId();
  const effUntilId = useId();
  const notesId = useId();

  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [onlyEnabled, setOnlyEnabled] = useState(true);

  // Sheet unificado para editar tanto `professional_default` quanto `professional_service`
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetScope, setSheetScope] = useState<CommissionRuleScope>(
    "professional_service",
  );
  const [targetService, setTargetService] =
    useState<ServiceCatalogItemDTO | null>(null);
  const [editingRule, setEditingRule] = useState<CommissionRuleDTO | null>(
    null,
  );
  const [ruleKind, setRuleKind] = useState<CommissionRuleKind>("percentage");
  const [rateInput, setRateInput] = useState("50");
  const [fixedInput, setFixedInput] = useState("25,00");
  const [locationScope, setLocationScope] = useState<
    "all_locations" | "current_location"
  >("all_locations");
  const [baseOverride, setBaseOverride] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState(todayIso);
  const [effectiveUntil, setEffectiveUntil] = useState("");
  const [notes, setNotes] = useState("");
  const [sheetError, setSheetError] = useState<string | null>(null);

  const candidateRules = useMemo(() => toCandidateRules(rules), [rules]);

  const profDefaultRules = useMemo(
    () =>
      rules.filter(
        (r) =>
          r.scopeType === "professional_default" &&
          r.professionalProfileId === professionalProfileId,
      ),
    [rules, professionalProfileId],
  );

  const activeProfDefault = useMemo(() => {
    const unit = profDefaultRules.find(
      (r) => r.status === "active" && r.locationId === locationId,
    );
    const org = profDefaultRules.find(
      (r) => r.status === "active" && r.locationId === null,
    );
    return unit ?? org ?? null;
  }, [profDefaultRules, locationId]);

  const enabledLinksByService = useMemo(() => {
    const map = new Map<
      string,
      { effectivePriceCents: number | null; status: string }
    >();
    for (const l of catalog.professionalLinks) {
      if (l.professionalProfileId === professionalProfileId && l.status === "active") {
        map.set(l.serviceId, {
          effectivePriceCents: l.effectivePriceCents,
          status: l.status,
        });
      }
    }
    return map;
  }, [catalog.professionalLinks, professionalProfileId]);

  const filteredServices = useMemo(() => {
    const q = search.trim().toLowerCase();
    return catalog.services.filter((s) => {
      if (onlyEnabled && !enabledLinksByService.has(s.id)) return false;
      if (categoryFilter && s.categoryId !== categoryFilter) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        (s.categoryName?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [catalog.services, onlyEnabled, enabledLinksByService, categoryFilter, search]);

  function openNewProfDefault() {
    setSheetScope("professional_default");
    setTargetService(null);
    setEditingRule(null);
    setRuleKind("percentage");
    setRateInput("35");
    setFixedInput("20,00");
    setLocationScope("all_locations");
    setBaseOverride("");
    setEffectiveFrom(todayIso);
    setEffectiveUntil("");
    setNotes("");
    setSheetError(null);
    setSheetOpen(true);
  }

  function openNewOverride(svc: ServiceCatalogItemDTO) {
    setSheetScope("professional_service");
    setTargetService(svc);
    setEditingRule(null);
    setRuleKind("percentage");
    setRateInput("50");
    setFixedInput("25,00");
    setLocationScope("all_locations");
    setBaseOverride("");
    setEffectiveFrom(todayIso);
    setEffectiveUntil("");
    setNotes("");
    setSheetError(null);
    setSheetOpen(true);
  }

  function openEditRule(
    rule: CommissionRuleDTO,
    svc: ServiceCatalogItemDTO | null,
  ) {
    setSheetScope(rule.scopeType);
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
    setLocationScope(rule.locationId ? "current_location" : "all_locations");
    setBaseOverride(rule.calculationBaseOverride ?? "");
    setEffectiveFrom(rule.effectiveFrom);
    setEffectiveUntil(rule.effectiveUntil ?? "");
    setNotes(rule.notes ?? "");
    setSheetError(null);
    setSheetOpen(true);
  }

  function handleSaveRule() {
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
        setSheetError("Informe um valor fixo válido em reais.");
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
            notes: notes.trim() || null,
          })
        : await createCommissionRuleAction({
            organizationSlug,
            locationSlug,
            scopeType: sheetScope,
            locationScope,
            serviceId:
              sheetScope === "professional_service"
                ? (targetService?.id ?? null)
                : null,
            professionalProfileId,
            ruleKind,
            rateBps: parsedBps,
            fixedCents: parsedFixed,
            calculationBaseOverride: overrideVal,
            effectiveFrom,
            effectiveUntil: effectiveUntil.trim() || null,
            notes: notes.trim() || null,
          });

      if (!res.ok) {
        setSheetError(res.error ?? "Não foi possível salvar a regra.");
        return;
      }

      setSheetOpen(false);
      setFeedback({
        type: "success",
        message:
          sheetScope === "professional_default"
            ? `Padrão geral de ${professionalDisplayName} salvo (sincronizado com Serviços).`
            : `Exceção de ${professionalDisplayName} em "${targetService?.name ?? ""}" salva (mesmo registro versionado exibido em Serviços).`,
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
          message: res.error ?? "Não foi possível atualizar a regra.",
        });
        return;
      }
      setFeedback({
        type: "success",
        message:
          nextStatus === "inactive"
            ? "Regra inativada. O profissional passa a seguir a precedência padrão nos novos atendimentos."
            : "Regra reativada com sucesso.",
      });
      router.refresh();
    });
  }

  return (
    <Card className="border-primary/25">
      <CardHeader>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Percent className="h-4 w-4 text-primary" aria-hidden="true" />
              Comissões e exceções de {professionalDisplayName} (restrito)
            </CardTitle>
            <CardDescription>
              Edita os mesmos registros versionados exibidos em{" "}
              <strong>Serviços → Comissão</strong>. Precedência sem soma:
              Profissional + Serviço → Padrão do Serviço → Padrão do
              Profissional → Padrão do Salão. Comissão nunca altera o preço
              cobrado à cliente.
            </CardDescription>
          </div>
          <Badge
            variant="outline"
            className="whitespace-normal text-left leading-snug"
          >
            Base: {COMMISSION_CALCULATION_BASE_LABELS[settings.calculationBase]}
          </Badge>
        </div>
      </CardHeader>

      <CardContent className="space-y-5">
        {feedback ? (
          <Alert
            variant={feedback.type === "success" ? "success" : "destructive"}
          >
            {feedback.message}
          </Alert>
        ) : null}

        {/* Padrão geral do profissional (fallback quando serviço não possui regra) */}
        <div className="rounded-[10px] border border-border bg-muted/25 p-4 space-y-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                  <Layers className="h-4 w-4 text-primary" aria-hidden="true" />
                  Padrão geral de {professionalDisplayName}
                </span>
                {activeProfDefault ? (
                  <Badge variant="success">
                    {formatRuleValue(activeProfDefault)}
                  </Badge>
                ) : (
                  <Badge variant="secondary">Não definido</Badge>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Usado somente quando um serviço não tem exceção específica nem
                regra padrão própria — nunca acumula nem soma com o percentual
                do serviço.
              </p>
            </div>
            {canManageRules ? (
              <div className="flex shrink-0 flex-wrap gap-2">
                {activeProfDefault ? (
                  <>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      onClick={() => openEditRule(activeProfDefault, null)}
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      Editar
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      onClick={() => handleToggleRuleStatus(activeProfDefault)}
                    >
                      <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                      Inativar
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    onClick={openNewProfDefault}
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Definir padrão do profissional
                  </Button>
                )}
              </div>
            ) : null}
          </div>
        </div>

        {/* Filtros de serviços */}
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="relative">
            <label htmlFor={searchId} className="sr-only">
              Buscar serviço
            </label>
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              id={searchId}
              type="search"
              placeholder="Buscar serviço..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>
          <div>
            <label htmlFor={catFilterId} className="sr-only">
              Categoria
            </label>
            <select
              id={catFilterId}
              className={selectClassName}
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
            >
              <option value="">Todas as categorias</option>
              {catalog.categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-[10px] border border-border bg-card px-3 text-xs font-medium text-foreground">
            <input
              type="checkbox"
              checked={onlyEnabled}
              onChange={(e) => setOnlyEnabled(e.target.checked)}
            />
            Apenas serviços habilitados ({enabledLinksByService.size})
          </label>
        </div>

        {/* Lista de serviços e exceções sincronizadas */}
        <div className="divide-y divide-border rounded-[10px] border border-border">
          {filteredServices.length === 0 ? (
            <p className="px-4 py-6 text-xs text-muted-foreground">
              Nenhum serviço corresponde aos filtros selecionados.
            </p>
          ) : (
            filteredServices.map((svc) => {
              const link = enabledLinksByService.get(svc.id);
              const effectivePrice =
                link?.effectivePriceCents ?? svc.priceCents;

              const effectiveRule = resolveEffectiveCommissionRule({
                rules: candidateRules,
                locationId,
                serviceId: svc.id,
                professionalProfileId,
                targetDateIso: todayIso,
              });

              const serviceDefaultRule = resolveEffectiveCommissionRule({
                rules: candidateRules.filter(
                  (r) => r.scopeType === "service_default",
                ),
                locationId,
                serviceId: svc.id,
                professionalProfileId: null,
                targetDateIso: todayIso,
              });

              const specificOverrides = rules.filter(
                (r) =>
                  r.scopeType === "professional_service" &&
                  r.serviceId === svc.id &&
                  r.professionalProfileId === professionalProfileId,
              );
              const activeOverride =
                specificOverrides.find(
                  (r) => r.status === "active" && r.locationId === locationId,
                ) ??
                specificOverrides.find(
                  (r) => r.status === "active" && r.locationId === null,
                ) ??
                null;

              const prevCents = previewCents(effectivePrice, effectiveRule);
              const comparison = formatComparison(
                effectiveRule,
                serviceDefaultRule,
              );

              return (
                <div
                  key={svc.id}
                  className="flex flex-col gap-3 px-4 py-3.5 text-xs sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-foreground">
                        {svc.name}
                      </span>
                      {effectivePrice !== null ? (
                        <Badge variant="outline">
                          Preço cliente:{" "}
                          {formatCurrencyCentsPtBr(effectivePrice)}
                        </Badge>
                      ) : null}
                      {effectiveRule ? (
                        <Badge
                          variant={
                            effectiveRule.scopeType === "professional_service"
                              ? "info"
                              : effectiveRule.ruleKind === "none"
                                ? "secondary"
                                : "success"
                          }
                        >
                          Efetivo: {formatRuleValue(effectiveRule)}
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
                      {effectiveRule ? (
                        <Badge variant="outline">
                          {
                            COMMISSION_RULE_SCOPE_LABELS[
                              effectiveRule.scopeType
                            ]
                          }
                        </Badge>
                      ) : null}
                    </div>

                    <p className="text-muted-foreground">
                      {comparison ?? "Sem regra configurada para este serviço."}
                      {prevCents !== null
                        ? ` · Prévia: ${formatCurrencyCentsPtBr(prevCents)}`
                        : ""}
                    </p>
                    {activeOverride ? (
                      <p className="text-[11px] text-muted-foreground">
                        Exceção v{activeOverride.version} · Vigência:{" "}
                        {activeOverride.effectiveFrom}
                        {activeOverride.effectiveUntil
                          ? ` → ${activeOverride.effectiveUntil}`
                          : " → em aberto"}
                        {activeOverride.locationName
                          ? ` · Exclusiva: ${activeOverride.locationName}`
                          : " · Todas unidades"}
                      </p>
                    ) : null}
                  </div>

                  {canManageRules ? (
                    <div className="flex shrink-0 flex-wrap gap-1.5">
                      {activeOverride ? (
                        <>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={pending}
                            onClick={() => openEditRule(activeOverride, svc)}
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            Editar exceção
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={pending}
                            onClick={() =>
                              handleToggleRuleStatus(activeOverride)
                            }
                          >
                            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                            Remover exceção
                          </Button>
                        </>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={pending}
                          onClick={() => openNewOverride(svc)}
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          Definir exceção
                        </Button>
                      )}
                      {specificOverrides
                        .filter((r) => r.status === "inactive")
                        .slice(0, 1)
                        .map((inact) => (
                          <Button
                            key={inact.id}
                            variant="ghost"
                            size="sm"
                            disabled={pending}
                            onClick={() => handleToggleRuleStatus(inact)}
                          >
                            <RotateCcw
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            Reativar ({formatRuleValue(inact)})
                          </Button>
                        ))}
                    </div>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
      </CardContent>

      {/* Sheet unificado de exceção / padrão do profissional */}
      <Sheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        size="md"
        title={
          sheetScope === "professional_default"
            ? `Padrão geral · ${professionalDisplayName}`
            : `Exceção ${professionalDisplayName} · ${targetService?.name ?? ""}`
        }
        description="Salva apenas esta regra versionada sem sobrescrever outras regras. Zero explícito interrompe o fallback."
      >
        <div className="space-y-4">
          {sheetError ? <Alert variant="destructive">{sheetError}</Alert> : null}

          <Field label="Tipo de remuneração" htmlFor={kindId} required>
            <select
              id={kindId}
              className={selectClassName}
              value={ruleKind}
              onChange={(e) => setRuleKind(e.target.value as CommissionRuleKind)}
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
                placeholder="50"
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

          <Field label="Base de cálculo (opcional)" htmlFor={baseOverrideId}>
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
            <Field label="Vigência final (opcional)" htmlFor={effUntilId}>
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
              placeholder="Ex.: Acordo específico para este serviço"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </Field>

          <Button
            variant="primary"
            size="md"
            className="w-full"
            disabled={pending}
            onClick={handleSaveRule}
          >
            {pending ? "Salvando..." : "Salvar regra"}
          </Button>
        </div>
      </Sheet>
    </Card>
  );
}

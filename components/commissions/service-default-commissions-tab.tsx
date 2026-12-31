"use client";

import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Layers,
  Pencil,
  Percent,
  Plus,
  RotateCcw,
  Search,
  Settings2,
  Users,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useMemo, useState, useTransition } from "react";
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
  COMMISSION_RECOGNITION_POLICY_LABELS,
  COMMISSION_RULE_KIND_LABELS,
  COMMISSION_RULE_SCOPE_LABELS,
  type CommissionRuleDTO,
  type CommissionSettingsDTO,
} from "@/modules/commissions/schemas";
import type {
  ProfessionalServiceLinkDTO,
  ServiceCatalogItemDTO,
  ServiceCategoryDTO,
} from "@/modules/services/schemas";
import type { EligibleProfessionalDTO } from "@/modules/team/schemas";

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

function formatRuleSummary(
  rule: Pick<CommissionRuleDTO, "ruleKind" | "rateBps" | "fixedCents">,
): string {
  if (rule.ruleKind === "none") return "Sem comissão (0% explícito)";
  if (rule.ruleKind === "percentage") {
    return `${formatBpsPercentPtBr(rule.rateBps ?? 0)} do serviço`;
  }
  return `${formatCurrencyCentsPtBr(rule.fixedCents ?? 0)} fixo/un.`;
}

function previewCommissionCents(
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

function formatDeltaVsDefault(
  effective: CandidateCommissionRule | null,
  svcDefault: CandidateCommissionRule | null,
): string | null {
  if (!effective) return null;
  if (effective.scopeType === "service_default") return "Herda padrão do serviço";
  if (effective.scopeType === "professional_default") {
    return "Via padrão do profissional";
  }
  if (effective.scopeType === "organization_default") {
    return "Via padrão do salão";
  }
  if (!svcDefault) return "Exceção ativa (serviço sem padrão)";
  if (
    effective.ruleKind === "percentage" &&
    svcDefault.ruleKind === "percentage"
  ) {
    const diff = (effective.rateBps ?? 0) - (svcDefault.rateBps ?? 0);
    if (diff === 0) return "Igual ao padrão";
    return `${diff > 0 ? "+" : "−"}${formatBpsPercentPtBr(Math.abs(diff))} vs padrão`;
  }
  if (effective.ruleKind === "none") return "Zero explícito (sem fallback)";
  return "Exceção específica ativa";
}

export function ServiceDefaultCommissionsTab({
  organizationSlug,
  locationSlug,
  locationId,
  locationName,
  todayIso,
  canManageRules,
  settings,
  rules,
  services,
  categories,
  professionalLinks,
  professionals,
}: {
  organizationSlug: string;
  locationSlug: string;
  locationId: string;
  locationName: string;
  todayIso: string;
  canManageRules: boolean;
  settings: CommissionSettingsDTO;
  rules: CommissionRuleDTO[];
  services: ServiceCatalogItemDTO[];
  categories: ServiceCategoryDTO[];
  professionalLinks: ProfessionalServiceLinkDTO[];
  professionals: EligibleProfessionalDTO[];
}) {
  const router = useRouter();
  const baseId = useId();
  const recogId = useId();
  const searchId = useId();
  const catFilterId = useId();
  const profFilterId = useId();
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

  // Filtros (04E)
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [professionalFilter, setProfessionalFilter] = useState("");

  // Política do salão
  const [calcBase, setCalcBase] = useState<CommissionCalculationBase>(
    settings.calculationBase,
  );
  const [recogPolicy, setRecogPolicy] = useState<CommissionRecognitionPolicy>(
    settings.recognitionPolicy,
  );

  // Sheet unificado para `organization_default`, `service_default` e `professional_service`
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetScope, setSheetScope] =
    useState<CommissionRuleScope>("service_default");
  const [targetService, setTargetService] =
    useState<ServiceCatalogItemDTO | null>(null);
  const [targetProf, setTargetProf] = useState<{
    id: string;
    name: string;
  } | null>(null);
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

  const candidateRules = useMemo(() => toCandidateRules(rules), [rules]);

  const serviceDefaultRules = useMemo(
    () => rules.filter((r) => r.scopeType === "service_default"),
    [rules],
  );
  const orgDefaultRules = useMemo(
    () => rules.filter((r) => r.scopeType === "organization_default"),
    [rules],
  );
  const activeOrgDefault = useMemo(() => {
    const unit = orgDefaultRules.find(
      (r) => r.status === "active" && r.locationId === locationId,
    );
    const org = orgDefaultRules.find(
      (r) => r.status === "active" && r.locationId === null,
    );
    return unit ?? org ?? null;
  }, [orgDefaultRules, locationId]);

  const filteredServices = useMemo(() => {
    const q = search.trim().toLowerCase();
    return services.filter((svc) => {
      if (categoryFilter && svc.categoryId !== categoryFilter) return false;
      if (professionalFilter) {
        const hasLink = professionalLinks.some(
          (l) =>
            l.serviceId === svc.id &&
            l.professionalProfileId === professionalFilter &&
            l.status === "active",
        );
        if (!hasLink) return false;
      }
      if (!q) return true;
      return (
        svc.name.toLowerCase().includes(q) ||
        (svc.categoryName?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [services, categoryFilter, professionalFilter, professionalLinks, search]);

  function openNewOrgDefault() {
    setSheetScope("organization_default");
    setTargetService(null);
    setTargetProf(null);
    setEditingRule(null);
    setRuleKind("percentage");
    setRateInput("30");
    setFixedInput("20,00");
    setBaseOverride("");
    setLocationScope("all_locations");
    setEffectiveFrom(todayIso);
    setEffectiveUntil("");
    setRuleNotes("");
    setSheetError(null);
    setSheetOpen(true);
  }

  function openNewRuleForService(svc: ServiceCatalogItemDTO) {
    setSheetScope("service_default");
    setTargetService(svc);
    setTargetProf(null);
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

  function openNewExceptionForProf(
    svc: ServiceCatalogItemDTO,
    prof: { id: string; name: string },
  ) {
    setSheetScope("professional_service");
    setTargetService(svc);
    setTargetProf(prof);
    setEditingRule(null);
    setRuleKind("percentage");
    setRateInput("50");
    setFixedInput("25,00");
    setBaseOverride("");
    setLocationScope("all_locations");
    setEffectiveFrom(todayIso);
    setEffectiveUntil("");
    setRuleNotes("");
    setSheetError(null);
    setSheetOpen(true);
  }

  function openEditRule(
    rule: CommissionRuleDTO,
    svc: ServiceCatalogItemDTO | null,
    prof: { id: string; name: string } | null,
  ) {
    setSheetScope(rule.scopeType);
    setTargetService(svc);
    setTargetProf(prof);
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
            scopeType: sheetScope,
            locationScope,
            serviceId:
              sheetScope === "service_default" ||
              sheetScope === "professional_service"
                ? (targetService?.id ?? null)
                : null,
            professionalProfileId:
              sheetScope === "professional_service"
                ? (targetProf?.id ?? null)
                : null,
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
        message:
          sheetScope === "professional_service"
            ? `Exceção de ${targetProf?.name ?? ""} em "${targetService?.name ?? ""}" salva sem sobrescrever outras regras.`
            : sheetScope === "organization_default"
              ? "Padrão geral do salão salvo."
              : editingRule
                ? `Regra padrão de "${targetService?.name ?? ""}" atualizada.`
                : `Regra padrão de "${targetService?.name ?? ""}" cadastrada.`,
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
        <div className="space-y-1 text-xs">
          <p>
            <strong>Precedência única (sem somar nem acumular):</strong>{" "}
            1) Exceção Profissional + Serviço → 2) Padrão do Serviço → 3) Padrão
            do Profissional → 4) Padrão do Salão → Não configurada.
          </p>
          <p className="text-muted-foreground">
            Em cada nível, regras exclusivas de <strong>{locationName}</strong>{" "}
            têm prioridade sobre regras de todas as unidades. Zero explícito
            interrompe o fallback. Exceções também podem ser editadas na ficha
            do profissional (mesmo registro versionado).
          </p>
        </div>
      </Alert>

      {/* Política global + Padrão opcional do salão */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Settings2
                    className="h-4 w-4 text-primary"
                    aria-hidden="true"
                  />
                  Política de cálculo e reconhecimento do salão
                </CardTitle>
                <CardDescription>
                  Proposta configurável — gorjetas são sempre separadas e não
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
                    setRecogPolicy(
                      e.target.value as CommissionRecognitionPolicy,
                    )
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

        {/* Padrão geral opcional da organização (nível 4 de fallback) */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Layers className="h-4 w-4 text-primary" aria-hidden="true" />
              Padrão geral do salão (opcional)
            </CardTitle>
            <CardDescription>
              Último nível de fallback quando nem serviço nem profissional
              possuem regra.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {activeOrgDefault ? (
              <div className="space-y-2 rounded-[8px] border border-border bg-muted/30 p-3 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="success">
                    {formatRuleSummary(activeOrgDefault)}
                  </Badge>
                  <Badge variant="outline">
                    {activeOrgDefault.locationName ?? "Todas unidades"}
                  </Badge>
                </div>
                <p className="text-muted-foreground">
                  Vigência: {activeOrgDefault.effectiveFrom}
                  {activeOrgDefault.effectiveUntil
                    ? ` → ${activeOrgDefault.effectiveUntil}`
                    : " → em aberto"}
                </p>
                {canManageRules ? (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      onClick={() => openEditRule(activeOrgDefault, null, null)}
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      Editar
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      onClick={() => handleToggleRuleStatus(activeOrgDefault)}
                    >
                      <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                      Inativar
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="space-y-3 text-xs">
                <p className="text-muted-foreground">
                  Sem padrão geral definido — serviços e profissionais sem regra
                  aparecem como &ldquo;Não configurada&rdquo;.
                </p>
                {canManageRules ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    onClick={openNewOrgDefault}
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Definir padrão do salão
                  </Button>
                ) : null}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Filtros de busca (04E) */}
      <Card>
        <CardContent className="grid gap-3 p-4 sm:grid-cols-3">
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
              placeholder="Buscar serviço ou categoria..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>
          <div>
            <label htmlFor={catFilterId} className="sr-only">
              Filtrar categoria
            </label>
            <select
              id={catFilterId}
              className={selectClassName}
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
            >
              <option value="">Todas as categorias</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={profFilterId} className="sr-only">
              Filtrar profissional
            </label>
            <select
              id={profFilterId}
              className={selectClassName}
              value={professionalFilter}
              onChange={(e) => setProfessionalFilter(e.target.value)}
            >
              <option value="">Todos os profissionais</option>
              {professionals.map((p) => (
                <option
                  key={p.professionalProfileId}
                  value={p.professionalProfileId}
                >
                  {p.displayName}
                </option>
              ))}
            </select>
          </div>
        </CardContent>
      </Card>

      {/* Regras padrão por serviço + Tabela de exceções por profissional habilitado */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Percent className="h-4 w-4 text-primary" aria-hidden="true" />
            Comissão padrão e exceções por serviço ({filteredServices.length})
          </CardTitle>
          <CardDescription>
            Zero explícito (&ldquo;Sem comissão&rdquo;) é diferente de &ldquo;Não
            configurada&rdquo; e interrompe o fallback.
          </CardDescription>
        </CardHeader>
        <CardContent className="divide-y divide-border p-0">
          {filteredServices.map((svc) => {
            const svcRules = serviceDefaultRules.filter(
              (r) => r.serviceId === svc.id,
            );
            const effectiveDefault = resolveEffectiveCommissionRule({
              rules: candidateRules.filter(
                (r) => r.scopeType === "service_default",
              ),
              locationId,
              serviceId: svc.id,
              professionalProfileId: null,
              targetDateIso: todayIso,
            });
            const effectiveDefaultDto = effectiveDefault
              ? (svcRules.find((r) => r.id === effectiveDefault.id) ?? null)
              : null;
            const previewCents = previewCommissionCents(
              svc.priceCents,
              effectiveDefault,
            );

            const enabledProfs = professionalLinks.filter(
              (l) =>
                l.serviceId === svc.id &&
                l.status === "active" &&
                (!professionalFilter ||
                  l.professionalProfileId === professionalFilter),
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
                      {effectiveDefaultDto ? (
                        <Badge
                          variant={
                            effectiveDefaultDto.ruleKind === "none"
                              ? "secondary"
                              : "success"
                          }
                        >
                          Padrão: {formatRuleSummary(effectiveDefaultDto)}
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
                      {effectiveDefaultDto ? (
                        <>
                          Vigência: {effectiveDefaultDto.effectiveFrom}
                          {effectiveDefaultDto.effectiveUntil
                            ? ` até ${effectiveDefaultDto.effectiveUntil}`
                            : " (em aberto)"}
                          {" · "}
                          {effectiveDefaultDto.locationName
                            ? `Exclusiva: ${effectiveDefaultDto.locationName}`
                            : "Todas as unidades"}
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
                        size="sm"
                        onClick={() => openNewRuleForService(svc)}
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        Nova regra padrão
                      </Button>
                    </div>
                  ) : null}
                </div>

                {/* Regras padrão registradas deste serviço */}
                {svcRules.length > 0 ? (
                  <div className="space-y-1.5 rounded-[8px] border border-border bg-muted/20 p-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Regras padrão do serviço ({svcRules.length})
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
                              onClick={() => openEditRule(rule, svc, null)}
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

                {/* Tabela de exceções por profissional habilitado (04E) */}
                {enabledProfs.length > 0 ? (
                  <div className="space-y-1.5 rounded-[8px] border border-border bg-muted/15 p-3">
                    <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      <Users className="h-3.5 w-3.5" aria-hidden="true" />
                      Profissionais habilitados e exceções ({enabledProfs.length})
                    </p>
                    <div className="divide-y divide-border rounded-[6px] border border-border bg-card">
                      {enabledProfs.map((link) => {
                        const effPrice =
                          link.effectivePriceCents ?? svc.priceCents;
                        const resolved = resolveEffectiveCommissionRule({
                          rules: candidateRules,
                          locationId,
                          serviceId: svc.id,
                          professionalProfileId: link.professionalProfileId,
                          targetDateIso: todayIso,
                        });
                        const profPreview = previewCommissionCents(
                          effPrice,
                          resolved,
                        );
                        const deltaText = formatDeltaVsDefault(
                          resolved,
                          effectiveDefault,
                        );
                        const activeOverride =
                          rules.find(
                            (r) =>
                              r.scopeType === "professional_service" &&
                              r.serviceId === svc.id &&
                              r.professionalProfileId ===
                                link.professionalProfileId &&
                              r.status === "active" &&
                              r.locationId === locationId,
                          ) ??
                          rules.find(
                            (r) =>
                              r.scopeType === "professional_service" &&
                              r.serviceId === svc.id &&
                              r.professionalProfileId ===
                                link.professionalProfileId &&
                              r.status === "active" &&
                              r.locationId === null,
                          ) ??
                          null;

                        return (
                          <div
                            key={link.id}
                            className="flex flex-col gap-2 px-3 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
                          >
                            <div className="space-y-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-semibold text-foreground">
                                  {link.professionalDisplayName}
                                </span>
                                {resolved ? (
                                  <Badge
                                    variant={
                                      resolved.scopeType ===
                                      "professional_service"
                                        ? "info"
                                        : "success"
                                    }
                                  >
                                    {formatRuleSummary(resolved)}
                                  </Badge>
                                ) : (
                                  <Badge variant="warning">
                                    Não configurada
                                  </Badge>
                                )}
                                {resolved ? (
                                  <Badge variant="outline">
                                    {
                                      COMMISSION_RULE_SCOPE_LABELS[
                                        resolved.scopeType
                                      ]
                                    }
                                  </Badge>
                                ) : null}
                              </div>
                              <p className="text-[11px] text-muted-foreground">
                                {deltaText ?? "Sem regra configurada"}
                                {profPreview !== null
                                  ? ` · Prévia: ${formatCurrencyCentsPtBr(profPreview)}`
                                  : ""}
                                {activeOverride
                                  ? ` · Exceção v${activeOverride.version} (${activeOverride.effectiveFrom})`
                                  : ""}
                              </p>
                            </div>

                            {canManageRules ? (
                              <div className="flex shrink-0 flex-wrap gap-1.5">
                                {activeOverride ? (
                                  <>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      disabled={pending}
                                      onClick={() =>
                                        openEditRule(activeOverride, svc, {
                                          id: link.professionalProfileId,
                                          name: link.professionalDisplayName,
                                        })
                                      }
                                    >
                                      <Pencil
                                        className="h-3.5 w-3.5"
                                        aria-hidden="true"
                                      />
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
                                      <Archive
                                        className="h-3.5 w-3.5"
                                        aria-hidden="true"
                                      />
                                      Inativar
                                    </Button>
                                  </>
                                ) : (
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    disabled={pending}
                                    onClick={() =>
                                      openNewExceptionForProf(svc, {
                                        id: link.professionalProfileId,
                                        name: link.professionalDisplayName,
                                      })
                                    }
                                  >
                                    <Plus
                                      className="h-3.5 w-3.5"
                                      aria-hidden="true"
                                    />
                                    Definir exceção
                                  </Button>
                                )}
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </CardContent>
      </Card>

      {/* Sheet unificado criar/editar regra */}
      <Sheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        size="md"
        title={
          sheetScope === "organization_default"
            ? editingRule
              ? "Editar padrão geral do salão"
              : "Definir padrão geral do salão"
            : sheetScope === "professional_service"
              ? `${editingRule ? "Editar" : "Nova"} exceção · ${targetProf?.name ?? ""} em ${targetService?.name ?? ""}`
              : `${editingRule ? "Editar" : "Nova"} comissão padrão · ${targetService?.name ?? ""}`
        }
        description="Regras ativas não podem ter vigência sobreposta no mesmo escopo. Salva apenas este registro sem sobrescrever outras regras."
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

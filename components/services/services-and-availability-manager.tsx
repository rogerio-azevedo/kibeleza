"use client";

import {
  Archive,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Pencil,
  Plus,
  RotateCcw,
  Scissors,
  Search,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { Fragment, useId, useState, useTransition } from "react";
import {
  createScheduleExceptionAction,
  createServiceCategoryAction,
  deleteScheduleExceptionAction,
  saveLocationOperatingHoursAction,
  saveProfessionalWeeklyScheduleAction,
  saveServiceAction,
  setServiceStatusAction,
  upsertProfessionalServiceAction,
} from "@/app/actions/services";
import { ServiceDefaultCommissionsTab } from "@/components/commissions/service-default-commissions-tab";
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  SCHEDULE_EXCEPTION_KINDS,
  type ScheduleExceptionKind,
} from "@/db/schema/services";
import { cn } from "@/lib/cn";
import {
  formatMinutesToHHMM,
  formatPriceCentsPtBr,
  WEEKDAY_LABELS,
} from "@/lib/time-slots";
import {
  SCHEDULE_EXCEPTION_KIND_LABELS,
  type DayAvailabilityResultDTO,
  type ProfessionalScheduleOverviewDTO,
  type WeekdayIntervalDTO,
} from "@/modules/availability/schemas";
import type {
  CommissionRuleDTO,
  CommissionSettingsDTO,
} from "@/modules/commissions/schemas";
import type {
  LocationServicesCatalogDTO,
  ServiceCatalogItemDTO,
} from "@/modules/services/schemas";
import type { EligibleProfessionalDTO } from "@/modules/team/schemas";

type TimeRow = { start: string; end: string };
type WeeklyGridState = Record<number, TimeRow[]>;

function toWeeklyGrid(intervals: WeekdayIntervalDTO[]): WeeklyGridState {
  const grid: WeeklyGridState = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
  for (const item of intervals) {
    grid[item.weekday] = [
      ...(grid[item.weekday] ?? []),
      {
        start: formatMinutesToHHMM(item.startMinute),
        end: formatMinutesToHHMM(item.endMinute),
      },
    ];
  }
  return grid;
}

function flattenWeeklyGrid(
  grid: WeeklyGridState,
): Array<{ weekday: number; startMinute: string; endMinute: string }> {
  const out: Array<{ weekday: number; startMinute: string; endMinute: string }> =
    [];
  for (let d = 0; d <= 6; d++) {
    for (const row of grid[d] ?? []) {
      if (row.start && row.end) {
        out.push({ weekday: d, startMinute: row.start, endMinute: row.end });
      }
    }
  }
  return out;
}

const selectClassName =
  "flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function ServicesAndAvailabilityManager({
  organizationSlug,
  locationSlug,
  locationId,
  locationName,
  locationTimezone,
  todayIso,
  canManage,
  canViewCommissions = false,
  canManageCommissionRules = false,
  commissionSettings = null,
  commissionRules = [],
  catalog,
  professionals,
  locationOperatingHours,
  initialSchedulesByProf,
}: {
  organizationSlug: string;
  locationSlug: string;
  locationId: string;
  locationName: string;
  locationTimezone: string;
  todayIso: string;
  canManage: boolean;
  canViewCommissions?: boolean;
  canManageCommissionRules?: boolean;
  commissionSettings?: CommissionSettingsDTO | null;
  commissionRules?: CommissionRuleDTO[];
  catalog: LocationServicesCatalogDTO;
  professionals: EligibleProfessionalDTO[];
  locationOperatingHours: WeekdayIntervalDTO[];
  initialSchedulesByProf: Record<string, ProfessionalScheduleOverviewDTO>;
}) {
  const router = useRouter();
  const svcSearchId = useId();
  const svcNameId = useId();
  const svcCatId = useId();
  const svcDurId = useId();
  const svcPriceId = useId();
  const svcReturnDaysId = useId();
  const svcDescId = useId();
  const newCatId = useId();
  const previewProfId = useId();
  const previewSvcId = useId();
  const previewDateId = useId();
  const excDateId = useId();
  const excKindId = useId();
  const excStartId = useId();
  const excEndId = useId();
  const excReasonId = useId();

  const [activeTab, setActiveTab] = useState<
    "catalog" | "schedules" | "preview" | "commissions"
  >("catalog");
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [pending, startTransition] = useTransition();

  // Catálogo
  const [serviceSearch, setServiceSearch] = useState("");
  const [serviceStatusFilter, setServiceStatusFilter] = useState<
    "all" | "active" | "inactive"
  >("all");
  const [newCategoryName, setNewCategoryName] = useState("");
  const [serviceSheetOpen, setServiceSheetOpen] = useState(false);
  const [editingService, setEditingService] =
    useState<ServiceCatalogItemDTO | null>(null);
  const [svcName, setSvcName] = useState("");
  const [svcCategoryId, setSvcCategoryId] = useState("");
  const [svcDuration, setSvcDuration] = useState("45");
  const [svcPrice, setSvcPrice] = useState("");
  const [svcReturnDays, setSvcReturnDays] = useState("");
  const [svcDescription, setSvcDescription] = useState("");
  const [svcBookable, setSvcBookable] = useState(true);
  const [expandedServiceId, setExpandedServiceId] = useState<string | null>(
    null,
  );
  const [customDurDraft, setCustomDurDraft] = useState<Record<string, string>>(
    {},
  );
  const [customPriceDraft, setCustomPriceDraft] = useState<
    Record<string, string>
  >({});

  // Horários (unidade ou profissional)
  const [scheduleTarget, setScheduleTarget] = useState<string>("__location__");
  const [unitGrid, setUnitGrid] = useState<WeeklyGridState>(() =>
    toWeeklyGrid(locationOperatingHours),
  );
  const [profGrids, setProfGrids] = useState<Record<string, WeeklyGridState>>(
    () => {
      const map: Record<string, WeeklyGridState> = {};
      for (const [profId, ov] of Object.entries(initialSchedulesByProf)) {
        map[profId] = toWeeklyGrid(ov.weeklySchedule);
      }
      return map;
    },
  );

  // Exceção de agenda
  const [excDate, setExcDate] = useState(todayIso);
  const [excKind, setExcKind] = useState<ScheduleExceptionKind>("block");
  const [excStart, setExcStart] = useState("12:00");
  const [excEnd, setExcEnd] = useState("13:00");
  const [excReason, setExcReason] = useState("");
  const [excAllLocations, setExcAllLocations] = useState(false);

  // Prévia de disponibilidade
  const [previewProf, setPreviewProf] = useState(
    professionals[0]?.professionalProfileId ?? "",
  );
  const [previewSvc, setPreviewSvc] = useState(
    catalog.services.find((s) => s.status === "active")?.id ?? "",
  );
  const [previewDate, setPreviewDate] = useState(todayIso);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewResult, setPreviewResult] =
    useState<DayAvailabilityResultDTO | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const activeServicesCount = catalog.services.filter(
    (s) => s.status === "active",
  ).length;
  const inactiveServicesCount = catalog.services.length - activeServicesCount;

  const filteredServices = catalog.services.filter((s) => {
    if (serviceStatusFilter !== "all" && s.status !== serviceStatusFilter) {
      return false;
    }
    const q = serviceSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      s.name.toLowerCase().includes(q) ||
      (s.categoryName?.toLowerCase().includes(q) ?? false)
    );
  });

  function renderServiceProfessionalsPanel(svc: ServiceCatalogItemDTO) {
    return (
      <div className="space-y-2.5">
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Profissionais habilitados em {locationName}
        </p>
        {professionals.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Nenhum profissional ativo vinculado a esta unidade. Cadastre em
            Equipe primeiro.
          </p>
        ) : (
          <div className="space-y-2">
            {professionals.map((prof) => {
              const link = catalog.professionalLinks.find(
                (l) =>
                  l.serviceId === svc.id &&
                  l.professionalProfileId === prof.professionalProfileId,
              );
              const enabled = Boolean(link);
              const key = `${prof.professionalProfileId}:${svc.id}`;
              const durVal =
                customDurDraft[key] ??
                (link?.customDurationMinutes
                  ? String(link.customDurationMinutes)
                  : "");
              const priceVal =
                customPriceDraft[key] ??
                (link?.customPriceCents !== null &&
                link?.customPriceCents !== undefined
                  ? (link.customPriceCents / 100).toFixed(2).replace(".", ",")
                  : "");

              return (
                <div
                  key={prof.professionalProfileId}
                  className="flex flex-col gap-2 rounded-[10px] border border-border bg-card p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground">
                      {prof.displayName}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {enabled
                        ? `Habilitado · ${link!.effectiveDurationMinutes} min · ${formatPriceCentsPtBr(link!.effectivePriceCents)}`
                        : "Não habilitado para este serviço"}
                    </p>
                  </div>

                  {canManage ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        type="number"
                        min={5}
                        max={600}
                        autoComplete="off"
                        placeholder={`${svc.durationMinutes} min`}
                        aria-label={`Duração personalizada para ${prof.displayName}`}
                        value={durVal}
                        onChange={(e) =>
                          setCustomDurDraft((prev) => ({
                            ...prev,
                            [key]: e.target.value,
                          }))
                        }
                        className="w-24 min-h-9 text-xs"
                      />
                      <Input
                        type="text"
                        autoComplete="off"
                        placeholder="R$ padrão"
                        aria-label={`Preço personalizado para ${prof.displayName}`}
                        value={priceVal}
                        onChange={(e) =>
                          setCustomPriceDraft((prev) => ({
                            ...prev,
                            [key]: e.target.value,
                          }))
                        }
                        className="w-28 min-h-9 text-xs"
                      />
                      <Button
                        variant={enabled ? "primary" : "outline"}
                        size="sm"
                        disabled={pending}
                        onClick={() =>
                          handleToggleProfService(
                            svc.id,
                            prof.professionalProfileId,
                            true,
                          )
                        }
                      >
                        {enabled ? "Salvar" : "Habilitar"}
                      </Button>
                      {enabled ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={pending}
                          onClick={() =>
                            handleToggleProfService(
                              svc.id,
                              prof.professionalProfileId,
                              false,
                            )
                          }
                        >
                          Remover
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  function openNewService() {
    setEditingService(null);
    setSvcName("");
    setSvcCategoryId(catalog.categories[0]?.id ?? "");
    setSvcDuration("45");
    setSvcPrice("");
    setSvcReturnDays("");
    setSvcDescription("");
    setSvcBookable(true);
    setServiceSheetOpen(true);
  }

  function openEditService(svc: ServiceCatalogItemDTO) {
    setEditingService(svc);
    setSvcName(svc.name);
    setSvcCategoryId(svc.categoryId ?? "");
    setSvcDuration(String(svc.durationMinutes));
    setSvcPrice(
      svc.priceCents !== null
        ? (svc.priceCents / 100).toFixed(2).replace(".", ",")
        : "",
    );
    setSvcReturnDays(
      svc.suggestedReturnDays !== null ? String(svc.suggestedReturnDays) : "",
    );
    setSvcDescription(svc.description ?? "");
    setSvcBookable(svc.bookable);
    setServiceSheetOpen(true);
  }

  function handleSaveCategory() {
    if (!newCategoryName.trim()) return;
    setFeedback(null);
    startTransition(async () => {
      const res = await createServiceCategoryAction({
        organizationSlug,
        locationSlug,
        name: newCategoryName.trim(),
      });
      if (!res.ok) {
        setFeedback({ type: "error", message: res.error ?? "Erro." });
      } else {
        setNewCategoryName("");
        setFeedback({
          type: "success",
          message: "Categoria adicionada ao catálogo.",
        });
        router.refresh();
      }
    });
  }

  function handleSaveService() {
    setFeedback(null);
    startTransition(async () => {
      const res = await saveServiceAction({
        organizationSlug,
        locationSlug,
        serviceId: editingService?.id,
        expectedVersion: editingService?.version,
        name: svcName,
        categoryId: svcCategoryId || null,
        description: svcDescription || null,
        durationMinutes: Number(svcDuration),
        priceCents: svcPrice.trim() ? svcPrice.trim() : null,
        suggestedReturnDays: svcReturnDays.trim() ? svcReturnDays.trim() : null,
        bookable: svcBookable,
      });
      if (!res.ok) {
        setFeedback({ type: "error", message: res.error ?? "Erro." });
      } else {
        setServiceSheetOpen(false);
        setFeedback({
          type: "success",
          message: editingService
            ? "Serviço atualizado com sucesso."
            : "Serviço cadastrado no catálogo.",
        });
        router.refresh();
      }
    });
  }

  function handleToggleServiceStatus(svc: ServiceCatalogItemDTO) {
    setFeedback(null);
    startTransition(async () => {
      const res = await setServiceStatusAction({
        organizationSlug,
        locationSlug,
        serviceId: svc.id,
        status: svc.status === "active" ? "inactive" : "active",
        expectedVersion: svc.version,
      });
      if (!res.ok) {
        setFeedback({ type: "error", message: res.error ?? "Erro." });
      } else {
        setFeedback({
          type: "success",
          message:
            svc.status === "active"
              ? `Serviço "${svc.name}" inativado (histórico preservado).`
              : `Serviço "${svc.name}" reativado.`,
        });
        router.refresh();
      }
    });
  }

  function handleToggleProfService(
    serviceId: string,
    profId: string,
    enabled: boolean,
  ) {
    const key = `${profId}:${serviceId}`;
    setFeedback(null);
    startTransition(async () => {
      const res = await upsertProfessionalServiceAction({
        organizationSlug,
        locationSlug,
        professionalProfileId: profId,
        serviceId,
        enabled,
        customDurationMinutes: customDurDraft[key]?.trim() || null,
        customPriceCents: customPriceDraft[key]?.trim() || null,
      });
      if (!res.ok) {
        setFeedback({ type: "error", message: res.error ?? "Erro." });
      } else {
        setFeedback({
          type: "success",
          message: "Habilitação do profissional atualizada nesta unidade.",
        });
        router.refresh();
      }
    });
  }

  const currentGrid: WeeklyGridState =
    scheduleTarget === "__location__"
      ? unitGrid
      : (profGrids[scheduleTarget] ?? toWeeklyGrid([]));

  function setCurrentGrid(updater: (prev: WeeklyGridState) => WeeklyGridState) {
    if (scheduleTarget === "__location__") {
      setUnitGrid(updater);
    } else {
      setProfGrids((prev) => ({
        ...prev,
        [scheduleTarget]: updater(prev[scheduleTarget] ?? toWeeklyGrid([])),
      }));
    }
  }

  function addIntervalToDay(weekday: number) {
    setCurrentGrid((prev) => {
      const list = prev[weekday] ?? [];
      const nextRow: TimeRow =
        scheduleTarget === "__location__"
          ? { start: "06:00", end: "22:00" }
          : list.length === 0
            ? { start: "08:00", end: "12:00" }
            : { start: "13:00", end: "19:00" };
      return { ...prev, [weekday]: [...list, nextRow] };
    });
  }

  function updateDayInterval(
    weekday: number,
    index: number,
    field: "start" | "end",
    value: string,
  ) {
    setCurrentGrid((prev) => {
      const list = [...(prev[weekday] ?? [])];
      list[index] = { ...list[index]!, [field]: value };
      return { ...prev, [weekday]: list };
    });
  }

  function removeDayInterval(weekday: number, index: number) {
    setCurrentGrid((prev) => ({
      ...prev,
      [weekday]: (prev[weekday] ?? []).filter((_, i) => i !== index),
    }));
  }

  function copyWeekdayToWeekdays(sourceWeekday: number) {
    setCurrentGrid((prev) => {
      const source = (prev[sourceWeekday] ?? []).map((r) => ({ ...r }));
      const next = { ...prev };
      for (const targetDay of [1, 2, 3, 4, 5, 6]) {
        next[targetDay] = source.map((r) => ({ ...r }));
      }
      return next;
    });
  }

  function handleSaveCurrentWeeklySchedule() {
    setFeedback(null);
    const intervals = flattenWeeklyGrid(currentGrid);
    startTransition(async () => {
      const res =
        scheduleTarget === "__location__"
          ? await saveLocationOperatingHoursAction({
              organizationSlug,
              locationSlug,
              intervals,
            })
          : await saveProfessionalWeeklyScheduleAction({
              organizationSlug,
              locationSlug,
              professionalId: scheduleTarget,
              intervals,
            });

      if (!res.ok) {
        setFeedback({ type: "error", message: res.error ?? "Erro ao salvar." });
      } else {
        setFeedback({
          type: "success",
          message:
            scheduleTarget === "__location__"
              ? "Horário comercial da unidade atualizado."
              : "Disponibilidade semanal do profissional atualizada.",
        });
        router.refresh();
      }
    });
  }

  function handleAddException() {
    if (scheduleTarget === "__location__") return;
    setFeedback(null);
    startTransition(async () => {
      const res = await createScheduleExceptionAction({
        organizationSlug,
        locationSlug,
        professionalId: scheduleTarget,
        exceptionDate: excDate,
        kind: excKind,
        allLocations: excAllLocations,
        startTime: excKind === "day_off" ? null : excStart,
        endTime: excKind === "day_off" ? null : excEnd,
        reason: excReason.trim() || null,
      });
      if (!res.ok) {
        setFeedback({ type: "error", message: res.error ?? "Erro." });
      } else {
        setExcReason("");
        setFeedback({
          type: "success",
          message: "Exceção de agenda registrada.",
        });
        router.refresh();
      }
    });
  }

  function handleDeleteException(exceptionId: string) {
    if (scheduleTarget === "__location__") return;
    setFeedback(null);
    startTransition(async () => {
      const res = await deleteScheduleExceptionAction({
        organizationSlug,
        locationSlug,
        professionalId: scheduleTarget,
        exceptionId,
      });
      if (!res.ok) {
        setFeedback({ type: "error", message: res.error ?? "Erro." });
      } else {
        setFeedback({ type: "success", message: "Exceção removida." });
        router.refresh();
      }
    });
  }

  async function handleRunPreview() {
    if (!previewProf || !previewDate) return;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const qs = new URLSearchParams({
        professionalId: previewProf,
        date: previewDate,
        ...(previewSvc ? { serviceId: previewSvc } : {}),
      });
      const res = await fetch(
        `/api/organizations/${encodeURIComponent(organizationSlug)}/locations/${encodeURIComponent(locationSlug)}/availability/preview?${qs.toString()}`,
        { cache: "no-store" },
      );
      const data = await res.json();
      if (!res.ok) {
        setPreviewError(
          data?.error?.message ?? "Não foi possível calcular a prévia.",
        );
        setPreviewResult(null);
      } else {
        setPreviewResult(data as DayAvailabilityResultDTO);
      }
    } catch {
      setPreviewError("Erro de comunicação ao consultar horários.");
    } finally {
      setPreviewLoading(false);
    }
  }

  const activeProfOverview =
    scheduleTarget !== "__location__"
      ? initialSchedulesByProf[scheduleTarget]
      : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
            Serviços e disponibilidade
          </h1>
          <p className="text-sm text-muted-foreground leading-relaxed">
            Catálogo de serviços, habilitações e horários de atendimento em{" "}
            <strong className="font-medium text-foreground">
              {locationName}
            </strong>{" "}
            ({locationTimezone}).
          </p>
        </div>

        {canManage && activeTab === "catalog" ? (
          <Button variant="primary" onClick={openNewService}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Novo serviço
          </Button>
        ) : null}
      </div>

      {/* Abas */}
      <div className="flex flex-wrap gap-2 border-b border-border pb-3">
        {(
          [
            { id: "catalog" as const, label: `Catálogo (${catalog.services.length})` },
            { id: "schedules" as const, label: "Horários e exceções" },
            { id: "preview" as const, label: "Prévia de disponibilidade" },
            ...(canViewCommissions && commissionSettings
              ? [{ id: "commissions" as const, label: "Comissão (restrito)" }]
              : []),
          ]
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={cn(
              "min-h-10 rounded-[10px] border px-3.5 py-1.5 text-sm font-medium transition-colors cursor-pointer",
              activeTab === tab.id
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-card text-foreground hover:bg-muted",
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {feedback ? (
        <Alert
          variant={feedback.type === "success" ? "success" : "destructive"}
        >
          {feedback.message}
        </Alert>
      ) : null}

      {/* ABA 1: CATÁLOGO DE SERVIÇOS + HABILITAÇÃO POR PROFISSIONAL */}
      {activeTab === "catalog" ? (
        <div className="space-y-4">
          <Card>
            <CardContent className="p-4 space-y-3">
              <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
                <div className="relative flex-1 min-w-0">
                  <label htmlFor={svcSearchId} className="sr-only">
                    Buscar serviço
                  </label>
                  <Search
                    className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Input
                    id={svcSearchId}
                    type="search"
                    autoComplete="off"
                    placeholder="Buscar serviço ou categoria..."
                    value={serviceSearch}
                    onChange={(e) => setServiceSearch(e.target.value)}
                    className="pl-10 pr-9"
                  />
                  {serviceSearch ? (
                    <button
                      type="button"
                      onClick={() => setServiceSearch("")}
                      aria-label="Limpar busca de serviços"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>

                {canManage ? (
                  <div className="flex gap-2">
                    <label htmlFor={newCatId} className="sr-only">
                      Nova categoria
                    </label>
                    <Input
                      id={newCatId}
                      type="text"
                      autoComplete="off"
                      placeholder="Nova categoria (ex.: Cabelo)"
                      value={newCategoryName}
                      onChange={(e) => setNewCategoryName(e.target.value)}
                      disabled={pending}
                      className="w-48 sm:w-56"
                    />
                    <Button
                      variant="secondary"
                      disabled={pending || !newCategoryName.trim()}
                      onClick={handleSaveCategory}
                    >
                      Adicionar
                    </Button>
                  </div>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div
                  className="flex flex-wrap items-center gap-1.5"
                  role="group"
                  aria-label="Filtrar serviços por situação"
                >
                  {(
                    [
                      {
                        value: "all",
                        label: "Todos",
                        count: catalog.services.length,
                      },
                      {
                        value: "active",
                        label: "Ativos",
                        count: activeServicesCount,
                      },
                      {
                        value: "inactive",
                        label: "Inativos",
                        count: inactiveServicesCount,
                      },
                    ] as const
                  ).map((tab) => {
                    const isSelected = serviceStatusFilter === tab.value;
                    return (
                      <button
                        key={tab.value}
                        type="button"
                        onClick={() => setServiceStatusFilter(tab.value)}
                        aria-pressed={isSelected}
                        className={cn(
                          "inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          isSelected
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-background text-foreground hover:bg-muted",
                        )}
                      >
                        <span>{tab.label}</span>
                        <span
                          className={cn(
                            "rounded-full px-1.5 py-0.25 text-[11px] tabular-nums",
                            isSelected
                              ? "bg-primary-foreground/20 text-primary-foreground"
                              : "bg-muted text-muted-foreground",
                          )}
                        >
                          {tab.count.toLocaleString("pt-BR")}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <p className="text-xs text-muted-foreground tabular-nums">
                  {filteredServices.length === 1
                    ? "1 serviço encontrado"
                    : `${filteredServices.length.toLocaleString("pt-BR")} serviços encontrados`}
                </p>
              </div>
            </CardContent>
          </Card>

          {filteredServices.length === 0 ? (
            <EmptyState
              icon={<Scissors className="h-5 w-5" aria-hidden="true" />}
              title={
                serviceSearch || serviceStatusFilter !== "all"
                  ? "Nenhum serviço encontrado com os filtros atuais"
                  : "Nenhum serviço cadastrado"
              }
              description={
                serviceSearch || serviceStatusFilter !== "all"
                  ? "Ajuste a busca ou altere o filtro de situação para visualizar outros serviços do catálogo."
                  : "Cadastre serviços com duração real em minutos e habilite quais profissionais os executam nesta unidade."
              }
              action={
                serviceSearch || serviceStatusFilter !== "all" ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setServiceSearch("");
                      setServiceStatusFilter("all");
                    }}
                  >
                    Limpar filtros
                  </Button>
                ) : canManage ? (
                  <Button variant="primary" size="sm" onClick={openNewService}>
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    Cadastrar primeiro serviço
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <>
              {/* Tabela densa no desktop/tablet */}
              <Card className="hidden md:block overflow-hidden">
                <Table aria-label="Catálogo de serviços">
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="px-2.5">Serviço</TableHead>
                      <TableHead className="hidden lg:table-cell px-2.5">
                        Categoria
                      </TableHead>
                      <TableHead className="px-2.5">Duração</TableHead>
                      <TableHead className="px-2.5 text-right">Preço</TableHead>
                      <TableHead className="hidden 2xl:table-cell px-2.5">
                        Profissionais
                      </TableHead>
                      <TableHead className="px-2.5">Situação</TableHead>
                      <TableHead className="px-2.5 text-right">Ações</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredServices.map((svc) => {
                      const isExpanded = expandedServiceId === svc.id;
                      return (
                        <Fragment key={svc.id}>
                          <TableRow
                            data-state={isExpanded ? "selected" : undefined}
                          >
                            <TableCell className="px-2.5 py-1.5 max-w-[360px]">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                  <span
                                    title={svc.name}
                                    className="truncate font-medium text-foreground"
                                  >
                                    {svc.name}
                                  </span>
                                  {svc.suggestedReturnDays !== null ? (
                                    <Badge
                                      variant="info"
                                      className="shrink-0 py-0 px-2 text-[11px] leading-5"
                                    >
                                      Retorno: {svc.suggestedReturnDays}d
                                    </Badge>
                                  ) : null}
                                  {!svc.bookable ? (
                                    <Badge
                                      variant="warning"
                                      className="shrink-0 py-0 px-2 text-[11px] leading-5"
                                    >
                                      Não agendável
                                    </Badge>
                                  ) : null}
                                </div>
                                {svc.description ? (
                                  <p
                                    className="truncate text-xs text-muted-foreground"
                                    title={svc.description}
                                  >
                                    {svc.description}
                                  </p>
                                ) : null}
                                {svc.categoryName ? (
                                  <p className="lg:hidden truncate text-xs text-muted-foreground">
                                    {svc.categoryName}
                                  </p>
                                ) : null}
                              </div>
                            </TableCell>

                            <TableCell className="hidden lg:table-cell px-2.5 py-1.5 whitespace-nowrap">
                              {svc.categoryName ? (
                                <Badge
                                  variant="secondary"
                                  className="py-0 px-2 text-[11px] leading-5"
                                >
                                  {svc.categoryName}
                                </Badge>
                              ) : (
                                <span
                                  className="text-xs text-muted-foreground/55"
                                  aria-label="Sem categoria"
                                >
                                  —
                                </span>
                              )}
                            </TableCell>

                            <TableCell className="px-2.5 py-1.5 whitespace-nowrap">
                              <span className="inline-flex items-center gap-1 text-sm tabular-nums text-foreground/90">
                                <Clock
                                  className="h-3.5 w-3.5 shrink-0 text-primary/80"
                                  aria-hidden="true"
                                />
                                {svc.durationMinutes} min
                              </span>
                            </TableCell>

                            <TableCell className="px-2.5 py-1.5 whitespace-nowrap text-right font-medium tabular-nums">
                              {formatPriceCentsPtBr(svc.priceCents)}
                            </TableCell>

                            <TableCell className="hidden 2xl:table-cell px-2.5 py-1.5 whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                              {svc.enabledProfessionalsCount === 1
                                ? "1 habilitado"
                                : `${svc.enabledProfessionalsCount} habilitados`}
                            </TableCell>

                            <TableCell className="px-2.5 py-1.5 whitespace-nowrap">
                              {svc.status === "active" ? (
                                <Badge
                                  variant="success"
                                  className="py-0 px-2 text-[11px] leading-5"
                                >
                                  <CheckCircle2
                                    className="h-3 w-3"
                                    aria-hidden="true"
                                  />
                                  Ativo
                                </Badge>
                              ) : (
                                <Badge
                                  variant="outline"
                                  className="py-0 px-2 text-[11px] leading-5"
                                >
                                  <Archive
                                    className="h-3 w-3"
                                    aria-hidden="true"
                                  />
                                  Inativo
                                </Badge>
                              )}
                            </TableCell>

                            <TableCell className="px-2.5 py-1.5 text-right whitespace-nowrap w-[1%]">
                              <div className="inline-flex items-center justify-end gap-1">
                                <Button
                                  variant={isExpanded ? "secondary" : "outline"}
                                  size="sm"
                                  aria-expanded={isExpanded}
                                  className="min-h-8 h-8 px-2"
                                  onClick={() =>
                                    setExpandedServiceId(
                                      isExpanded ? null : svc.id,
                                    )
                                  }
                                >
                                  <Users
                                    className="h-3.5 w-3.5"
                                    aria-hidden="true"
                                  />
                                  <span>
                                    Profissionais
                                    <span className="2xl:hidden">
                                      {" "}
                                      ({svc.enabledProfessionalsCount})
                                    </span>
                                  </span>
                                  {isExpanded ? (
                                    <ChevronUp
                                      className="h-3.5 w-3.5"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <ChevronDown
                                      className="h-3.5 w-3.5"
                                      aria-hidden="true"
                                    />
                                  )}
                                </Button>

                                {canManage ? (
                                  <>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      className="min-h-8 h-8 px-2 text-muted-foreground hover:text-foreground"
                                      aria-label={`Editar ${svc.name}`}
                                      onClick={() => openEditService(svc)}
                                    >
                                      <Pencil
                                        className="h-3.5 w-3.5"
                                        aria-hidden="true"
                                      />
                                      Editar
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      className="min-h-8 h-8 px-2 text-muted-foreground hover:text-foreground"
                                      aria-label={
                                        svc.status === "active"
                                          ? `Inativar ${svc.name}`
                                          : `Reativar ${svc.name}`
                                      }
                                      disabled={pending}
                                      onClick={() =>
                                        handleToggleServiceStatus(svc)
                                      }
                                    >
                                      {svc.status === "active" ? (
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
                                  </>
                                ) : null}
                              </div>
                            </TableCell>
                          </TableRow>

                          {isExpanded ? (
                            <TableRow className="bg-muted/30 hover:bg-muted/30">
                              <TableCell colSpan={7} className="p-4">
                                {renderServiceProfessionalsPanel(svc)}
                              </TableCell>
                            </TableRow>
                          ) : null}
                        </Fragment>
                      );
                    })}
                  </TableBody>
                </Table>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/30 px-4 py-2.5 text-xs text-muted-foreground tabular-nums">
                  <span>
                    Mostrando{" "}
                    <strong className="font-medium text-foreground">
                      {filteredServices.length.toLocaleString("pt-BR")}
                    </strong>{" "}
                    de{" "}
                    <strong className="font-medium text-foreground">
                      {catalog.services.length.toLocaleString("pt-BR")}
                    </strong>{" "}
                    serviços cadastrados
                  </span>
                  <span>Unidade: {locationName}</span>
                </div>
              </Card>

              {/* Cards empilhados no mobile (< md) */}
              <div className="space-y-2.5 md:hidden">
                {filteredServices.map((svc) => {
                  const isExpanded = expandedServiceId === svc.id;
                  return (
                    <Card key={svc.id}>
                      <CardContent className="p-3.5 space-y-3">
                        <div className="flex flex-col gap-3">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-base font-semibold text-foreground">
                                {svc.name}
                              </span>
                              {svc.status === "active" ? (
                                <Badge variant="success">
                                  <CheckCircle2
                                    className="h-3 w-3"
                                    aria-hidden="true"
                                  />
                                  Ativo
                                </Badge>
                              ) : (
                                <Badge variant="outline">
                                  <Archive
                                    className="h-3 w-3"
                                    aria-hidden="true"
                                  />
                                  Inativo
                                </Badge>
                              )}
                              {svc.categoryName ? (
                                <Badge variant="secondary">
                                  {svc.categoryName}
                                </Badge>
                              ) : null}
                              {svc.suggestedReturnDays !== null ? (
                                <Badge variant="info">
                                  Retorno: {svc.suggestedReturnDays}d
                                </Badge>
                              ) : null}
                              {!svc.bookable ? (
                                <Badge variant="warning">Não agendável</Badge>
                              ) : null}
                            </div>

                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                              <span className="inline-flex items-center gap-1 font-medium text-foreground tabular-nums">
                                <Clock
                                  className="h-3.5 w-3.5 text-primary"
                                  aria-hidden="true"
                                />
                                {svc.durationMinutes} min
                              </span>
                              <span className="font-medium text-foreground tabular-nums">
                                {formatPriceCentsPtBr(svc.priceCents)}
                              </span>
                              <span>
                                {svc.enabledProfessionalsCount} profissional(is)
                                habilitado(s) em {locationName}
                              </span>
                            </div>
                            {svc.description ? (
                              <p className="text-xs text-muted-foreground">
                                {svc.description}
                              </p>
                            ) : null}
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <Button
                              variant="outline"
                              size="sm"
                              aria-expanded={isExpanded}
                              onClick={() =>
                                setExpandedServiceId(isExpanded ? null : svc.id)
                              }
                            >
                              {isExpanded
                                ? "Ocultar profissionais"
                                : "Profissionais"}
                            </Button>
                            {canManage ? (
                              <>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => openEditService(svc)}
                                >
                                  <Pencil
                                    className="h-3.5 w-3.5"
                                    aria-hidden="true"
                                  />
                                  Editar
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={pending}
                                  onClick={() => handleToggleServiceStatus(svc)}
                                >
                                  {svc.status === "active" ? (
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
                              </>
                            ) : null}
                          </div>
                        </div>

                        {isExpanded ? (
                          <div className="border-t border-border pt-3">
                            {renderServiceProfessionalsPanel(svc)}
                          </div>
                        ) : null}
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            </>
          )}
        </div>
      ) : null}

      {/* ABA 2: EDITOR SEMANAL DE HORÁRIOS E EXCEÇÕES */}
      {activeTab === "schedules" ? (
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                Selecionar grade semanal ({locationTimezone})
              </CardTitle>
              <CardDescription>
                Configure o expediente comercial da unidade e os turnos de cada
                profissional (com pausas de almoço e múltiplos intervalos).
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setScheduleTarget("__location__")}
                  className={cn(
                    "min-h-10 rounded-full border px-3.5 text-xs font-medium cursor-pointer",
                    scheduleTarget === "__location__"
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-foreground hover:bg-muted",
                  )}
                >
                  Horário da unidade ({locationName})
                </button>
                {professionals.map((p) => (
                  <button
                    key={p.professionalProfileId}
                    type="button"
                    onClick={() => setScheduleTarget(p.professionalProfileId)}
                    className={cn(
                      "min-h-10 rounded-full border px-3.5 text-xs font-medium cursor-pointer",
                      scheduleTarget === p.professionalProfileId
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-background text-foreground hover:bg-muted",
                    )}
                  >
                    {p.displayName}
                  </button>
                ))}
              </div>

              <div className="divide-y divide-border rounded-[10px] border border-border bg-card">
                {[1, 2, 3, 4, 5, 6, 0].map((weekday) => {
                  const rows = currentGrid[weekday] ?? [];
                  return (
                    <div
                      key={weekday}
                      className="flex flex-col gap-3 p-3.5 md:flex-row md:items-start md:justify-between"
                    >
                      <div className="w-40 shrink-0">
                        <p className="text-sm font-semibold text-foreground">
                          {WEEKDAY_LABELS[weekday]}
                        </p>
                        {rows.length === 0 ? (
                          <p className="text-xs text-muted-foreground">
                            Fechado / folga
                          </p>
                        ) : null}
                      </div>

                      <div className="flex-1 space-y-2">
                        {rows.map((row, idx) => (
                          <div
                            key={`${weekday}-${idx}`}
                            className="flex flex-wrap items-center gap-2"
                          >
                            <Input
                              type="time"
                              autoComplete="off"
                              aria-label={`Início ${WEEKDAY_LABELS[weekday]} turno ${idx + 1}`}
                              value={row.start}
                              disabled={!canManage}
                              onChange={(e) =>
                                updateDayInterval(
                                  weekday,
                                  idx,
                                  "start",
                                  e.target.value,
                                )
                              }
                              className="w-32 min-h-9 text-sm"
                            />
                            <span className="text-xs text-muted-foreground">
                              até
                            </span>
                            <Input
                              type="time"
                              autoComplete="off"
                              aria-label={`Fim ${WEEKDAY_LABELS[weekday]} turno ${idx + 1}`}
                              value={row.end}
                              disabled={!canManage}
                              onChange={(e) =>
                                updateDayInterval(
                                  weekday,
                                  idx,
                                  "end",
                                  e.target.value,
                                )
                              }
                              className="w-32 min-h-9 text-sm"
                            />
                            {canManage ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                aria-label="Remover intervalo"
                                onClick={() => removeDayInterval(weekday, idx)}
                              >
                                <Trash2
                                  className="h-3.5 w-3.5 text-destructive"
                                  aria-hidden="true"
                                />
                              </Button>
                            ) : null}
                          </div>
                        ))}
                      </div>

                      {canManage ? (
                        <div className="flex flex-wrap gap-1.5 shrink-0">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => addIntervalToDay(weekday)}
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            Intervalo
                          </Button>
                          {rows.length > 0 ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => copyWeekdayToWeekdays(weekday)}
                            >
                              <Copy
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              Copiar Seg–Sáb
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              {canManage ? (
                <div className="flex justify-end">
                  <Button
                    variant="primary"
                    disabled={pending}
                    onClick={handleSaveCurrentWeeklySchedule}
                  >
                    {pending ? "Salvando grade..." : "Salvar grade semanal"}
                  </Button>
                </div>
              ) : null}
            </CardContent>
          </Card>

          {/* Exceções pontuais do profissional selecionado */}
          {scheduleTarget !== "__location__" && activeProfOverview ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Exceções pontuais de {activeProfOverview.displayName}
                </CardTitle>
                <CardDescription>
                  Registre bloqueios parciais (almoço diferente, reunião),
                  folgas/férias ou plantões autorizados sem alterar a grade
                  semanal.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {canManage ? (
                  <div className="grid gap-3 rounded-[10px] border border-border bg-muted/35 p-3.5 sm:grid-cols-2 lg:grid-cols-4 items-end">
                    <Field label="Data" htmlFor={excDateId}>
                      <Input
                        id={excDateId}
                        type="date"
                        autoComplete="off"
                        value={excDate}
                        onChange={(e) => setExcDate(e.target.value)}
                      />
                    </Field>
                    <Field label="Tipo de exceção" htmlFor={excKindId}>
                      <select
                        id={excKindId}
                        value={excKind}
                        onChange={(e) =>
                          setExcKind(e.target.value as ScheduleExceptionKind)
                        }
                        className={selectClassName}
                      >
                        {SCHEDULE_EXCEPTION_KINDS.map((k) => (
                          <option key={k} value={k}>
                            {SCHEDULE_EXCEPTION_KIND_LABELS[k]}
                          </option>
                        ))}
                      </select>
                    </Field>
                    {excKind !== "day_off" ? (
                      <>
                        <Field label="Início" htmlFor={excStartId}>
                          <Input
                            id={excStartId}
                            type="time"
                            autoComplete="off"
                            value={excStart}
                            onChange={(e) => setExcStart(e.target.value)}
                          />
                        </Field>
                        <Field label="Fim" htmlFor={excEndId}>
                          <Input
                            id={excEndId}
                            type="time"
                            autoComplete="off"
                            value={excEnd}
                            onChange={(e) => setExcEnd(e.target.value)}
                          />
                        </Field>
                      </>
                    ) : null}
                    <Field
                      label="Motivo (opcional)"
                      htmlFor={excReasonId}
                      className="sm:col-span-2"
                    >
                      <Input
                        id={excReasonId}
                        type="text"
                        autoComplete="off"
                        placeholder="Ex.: Almoço estendido, consulta médica, plantão..."
                        value={excReason}
                        onChange={(e) => setExcReason(e.target.value)}
                      />
                    </Field>
                    {excKind !== "extension" ? (
                      <label className="flex min-h-11 items-center gap-2 text-xs text-foreground cursor-pointer">
                        <input
                          type="checkbox"
                          checked={excAllLocations}
                          onChange={(e) => setExcAllLocations(e.target.checked)}
                          className="h-4 w-4 accent-primary"
                        />
                        <span>Aplicar em todas as unidades</span>
                      </label>
                    ) : null}
                    <Button
                      variant="primary"
                      disabled={pending}
                      onClick={handleAddException}
                    >
                      Adicionar exceção
                    </Button>
                  </div>
                ) : null}

                {activeProfOverview.exceptions.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Nenhuma exceção pontual cadastrada para este profissional.
                  </p>
                ) : (
                  <div className="divide-y divide-border rounded-[10px] border border-border">
                    {activeProfOverview.exceptions.map((ex) => (
                      <div
                        key={ex.id}
                        className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"
                      >
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-foreground">
                              {ex.exceptionDate.split("-").reverse().join("/")}
                            </span>
                            <Badge
                              variant={
                                ex.kind === "extension"
                                  ? "success"
                                  : ex.kind === "day_off"
                                    ? "destructive"
                                    : "warning"
                              }
                            >
                              {SCHEDULE_EXCEPTION_KIND_LABELS[ex.kind]}
                            </Badge>
                            {ex.startMinute !== null &&
                            ex.endMinute !== null ? (
                              <span className="text-xs text-muted-foreground">
                                {formatMinutesToHHMM(ex.startMinute)}–
                                {formatMinutesToHHMM(ex.endMinute)}
                              </span>
                            ) : null}
                          </div>
                          {ex.reason ? (
                            <p className="text-xs text-muted-foreground">
                              {ex.reason}
                            </p>
                          ) : null}
                        </div>
                        {canManage ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={pending}
                            onClick={() => handleDeleteException(ex.id)}
                          >
                            <Trash2
                              className="h-3.5 w-3.5 text-destructive"
                              aria-hidden="true"
                            />
                            Remover
                          </Button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          ) : null}
        </div>
      ) : null}

      {/* ABA 3: PRÉVIA DE DISPONIBILIDADE POR DIA */}
      {activeTab === "preview" ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <CalendarClock
                className="h-4 w-4 text-primary"
                aria-hidden="true"
              />
              Simular horários disponíveis por dia
            </CardTitle>
            <CardDescription>
              Verifica no servidor a interseção entre horário da unidade,
              expediente do profissional, pausas, exceções e duração real do
              serviço (sem criar agendamento).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-4 items-end">
              <Field label="Profissional" htmlFor={previewProfId}>
                <select
                  id={previewProfId}
                  value={previewProf}
                  onChange={(e) => setPreviewProf(e.target.value)}
                  className={selectClassName}
                >
                  <option value="">Selecione...</option>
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
              <Field label="Serviço" htmlFor={previewSvcId}>
                <select
                  id={previewSvcId}
                  value={previewSvc}
                  onChange={(e) => setPreviewSvc(e.target.value)}
                  className={selectClassName}
                >
                  <option value="">Duração padrão (30 min)</option>
                  {catalog.services
                    .filter((s) => s.status === "active")
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.durationMinutes} min)
                      </option>
                    ))}
                </select>
              </Field>
              <Field label="Data" htmlFor={previewDateId}>
                <Input
                  id={previewDateId}
                  type="date"
                  autoComplete="off"
                  value={previewDate}
                  onChange={(e) => setPreviewDate(e.target.value)}
                />
              </Field>
              <Button
                variant="primary"
                disabled={previewLoading || !previewProf}
                onClick={handleRunPreview}
              >
                {previewLoading ? "Calculando..." : "Consultar horários"}
              </Button>
            </div>

            {previewError ? (
              <Alert variant="destructive">{previewError}</Alert>
            ) : null}

            {previewResult ? (
              <div className="rounded-[10px] border border-border bg-muted/35 p-4 space-y-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <Badge variant={previewResult.available ? "success" : "warning"}>
                    {previewResult.available
                      ? `${previewResult.availableStartMinutes.length} horário(s) disponível(is)`
                      : "Indisponível"}
                  </Badge>
                  <span>
                    Duração efetiva:{" "}
                    <strong>{previewResult.effectiveDurationMinutes} min</strong>
                  </span>
                  {previewResult.serviceName ? (
                    <span>
                      Preço:{" "}
                      <strong>
                        {formatPriceCentsPtBr(previewResult.effectivePriceCents)}
                      </strong>
                    </span>
                  ) : null}
                </div>

                {previewResult.unavailableReason ? (
                  <p className="text-sm text-muted-foreground">
                    {previewResult.unavailableReason}
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {previewResult.availableStartMinutes.map((min) => (
                      <span
                        key={min}
                        className="inline-flex min-h-9 items-center rounded-[8px] border border-border bg-card px-3 text-xs font-medium text-foreground"
                      >
                        {formatMinutesToHHMM(min)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {/* ABA 4 (RESTRITA): COMISSÃO PADRÃO E EXCEÇÕES POR SERVIÇO */}
      {activeTab === "commissions" &&
      canViewCommissions &&
      commissionSettings ? (
        <ServiceDefaultCommissionsTab
          organizationSlug={organizationSlug}
          locationSlug={locationSlug}
          locationId={locationId}
          locationName={locationName}
          todayIso={todayIso}
          canManageRules={canManageCommissionRules}
          settings={commissionSettings}
          rules={commissionRules}
          services={catalog.services}
          categories={catalog.categories}
          professionalLinks={catalog.professionalLinks}
          professionals={professionals}
        />
      ) : null}

      {/* Sheet Criar / Editar Serviço */}
      <Sheet
        open={serviceSheetOpen}
        onOpenChange={setServiceSheetOpen}
        side="right"
        size="md"
        title={editingService ? "Editar serviço" : "Novo serviço"}
        description="Edições de preço ou duração valem para novos agendamentos; agendamentos já realizados preservam o snapshot histórico."
      >
        <div className="space-y-4">
          <Field label="Nome do serviço" htmlFor={svcNameId} required>
            <Input
              id={svcNameId}
              type="text"
              autoComplete="off"
              placeholder="Ex.: Escova lisa"
              value={svcName}
              onChange={(e) => setSvcName(e.target.value)}
            />
          </Field>

          <Field label="Categoria" htmlFor={svcCatId}>
            <select
              id={svcCatId}
              value={svcCategoryId}
              onChange={(e) => setSvcCategoryId(e.target.value)}
              className={selectClassName}
            >
              <option value="">Sem categoria</option>
              {catalog.categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>
          </Field>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label="Duração base (min)"
              htmlFor={svcDurId}
              hint="Entre 5 e 600 minutos."
              required
            >
              <Input
                id={svcDurId}
                type="number"
                min={5}
                max={600}
                autoComplete="off"
                value={svcDuration}
                onChange={(e) => setSvcDuration(e.target.value)}
              />
            </Field>
            <Field
              label="Preço base (R$, opcional)"
              htmlFor={svcPriceId}
              hint="Ex.: 95,00"
            >
              <Input
                id={svcPriceId}
                type="text"
                autoComplete="off"
                placeholder="95,00"
                value={svcPrice}
                onChange={(e) => setSvcPrice(e.target.value)}
              />
            </Field>
          </div>

          <Field
            label="Sugestão de retorno / manutenção (dias — opcional)"
            htmlFor={svcReturnDaysId}
            hint="Ex.: 15 para manutenção de unhas, 25 para depilação, 30 para retoque de raiz. Alimenta os alertas de retorno no painel."
          >
            <Input
              id={svcReturnDaysId}
              type="number"
              min={1}
              max={365}
              inputMode="numeric"
              placeholder="Ex.: 15"
              value={svcReturnDays}
              onChange={(e) => setSvcReturnDays(e.target.value)}
            />
          </Field>

          <Field label="Descrição (opcional)" htmlFor={svcDescId}>
            <textarea
              id={svcDescId}
              rows={3}
              autoComplete="off"
              value={svcDescription}
              onChange={(e) => setSvcDescription(e.target.value)}
              className="flex min-h-20 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground"
            />
          </Field>

          <label className="flex items-center gap-2 text-sm text-foreground cursor-pointer">
            <input
              type="checkbox"
              checked={svcBookable}
              onChange={(e) => setSvcBookable(e.target.checked)}
              className="h-4 w-4 accent-primary"
            />
            <span>Disponível para agendamento na recepção</span>
          </label>

          <Button
            variant="primary"
            size="lg"
            className="w-full"
            disabled={pending}
            onClick={handleSaveService}
          >
            {pending
              ? "Salvando..."
              : editingService
                ? "Salvar alterações"
                : "Cadastrar serviço"}
          </Button>
        </div>
      </Sheet>
    </div>
  );
}

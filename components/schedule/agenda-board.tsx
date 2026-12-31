"use client";

import {
  AlertTriangle,
  ArrowRight,
  Ban,
  CalendarClock,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  GripVertical,
  LockKeyhole,
  Monitor,
  Plus,
  ReceiptText,
  Search,
  SlidersHorizontal,
  Smartphone,
  Star,
  UserPlus,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import {
  createAppointmentAction,
  rescheduleAppointmentAction,
  transitionAppointmentStatusAction,
} from "@/app/actions/appointments";
import { openCommandAction } from "@/app/actions/commands";
import { AppointmentPackageBadge, AppointmentPackageConsultation, appointmentPackageLabel } from "@/components/packages/appointment-package-preview";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useProfessionalFilter } from "./use-professional-filter";
import { Table, TableHeader, TableRow, TableHead, TableBody, TableCell } from "@/components/ui/table";
import type {
  AppointmentKind,
  AppointmentStatus,
  BookingSource,
} from "@/db/schema/appointments";
import { cn } from "@/lib/cn";
import {
  addDaysToIsoDate,
  computeCandidateStartMinutes,
  formatMinutesToHHMM,
  formatPriceCentsPtBr,
  isRangeCoveredByIntervals,
  layoutOverlappingIntervals,
  subtractIntervals,
  WEEKDAY_LABELS,
  WEEKDAY_SHORT_LABELS,
} from "@/lib/time-slots";
import {
  ALLOWED_STATUS_TRANSITIONS,
  APPOINTMENT_STATUS_LABELS,
  BOOKING_SOURCE_LABELS,
  LEGACY_EXCEPTION_FLAG_LABELS,
  type AgendaProfessionalColumnDTO,
  type AppointmentDTO,
  type DayAgendaBoardDTO,
  type SuggestedSlotsDTO,
} from "@/modules/appointments/schemas";
import {
  COMMAND_STATUS_LABELS,
} from "@/modules/commands/schemas";
import type {
  CustomerSummaryDTO,
  DuplicateCustomerMatchDTO,
} from "@/modules/customers/schemas";
import { PROFESSIONAL_COLOR_SWATCH_CLASSES } from "@/modules/team/schemas";

const SLOT_STEP = 15;
const SLOT_HEIGHT_PX = 26;
const PX_PER_MINUTE = SLOT_HEIGHT_PX / SLOT_STEP;

const selectClassName =
  "flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

type AppointmentCardVisual = {
  cardClass: string;
  pillClass: string;
  timeClass: string;
  textClass: string;
  subTextClass: string;
  handleClass: string;
  isProfessionalHighlight: boolean;
};

/**
 * Esquema de cores semântico por status e origem do agendamento:
 * - Em aberto (Recepção): Verde claro operacional
 * - Confirmado (Recepção): Verde intenso
 * - Veio do Profissional (em aberto/confirmado): Azul de atenção para a recepção
 * - Concluído / Fechado: Marrom espresso
 * - Ausência (Não compareceu): Vermelho alerta
 * - Cancelado: Cinza tracejado riscado
 */
function getAppointmentCardVisual(
  status: AppointmentStatus,
  bookingSource: BookingSource,
): AppointmentCardVisual {
  const isOpen = status === "scheduled" || status === "confirmed";

  if (isOpen && bookingSource === "professional") {
    return {
      cardClass:
        "bg-[#E3F0FC] hover:bg-[#D5E8FA] border-[#93C0EE] border-l-[#1D63B8]",
      pillClass: "bg-[#1D63B8] text-white",
      timeClass: "text-[#143D73]",
      textClass: "text-[#0F2F5A]",
      subTextClass: "text-[#27548A]",
      handleClass: "bg-[#1D63B8]/55 group-hover/resize:bg-[#1D63B8]",
      isProfessionalHighlight: true,
    };
  }

  switch (status) {
    case "scheduled":
      return {
        cardClass:
          "bg-[#E5F4EC] hover:bg-[#D8EFE3] border-[#9ED2B7] border-l-[#2E7D5B]",
        pillClass: "bg-[#2E7D5B] text-white",
        timeClass: "text-[#174632]",
        textClass: "text-[#123828]",
        subTextClass: "text-[#285E46]",
        handleClass: "bg-[#2E7D5B]/55 group-hover/resize:bg-[#2E7D5B]",
        isProfessionalHighlight: false,
      };
    case "confirmed":
      return {
        cardClass:
          "bg-[#C8E9D7] hover:bg-[#B8E1CB] border-[#66B68C] border-l-[#145339]",
        pillClass: "bg-[#145339] text-white",
        timeClass: "text-[#0D3826]",
        textClass: "text-[#09291C]",
        subTextClass: "text-[#194D37]",
        handleClass: "bg-[#145339]/55 group-hover/resize:bg-[#145339]",
        isProfessionalHighlight: false,
      };
    case "completed":
      return {
        cardClass:
          "bg-[#ECE4DD] hover:bg-[#E3D7CD] border-[#C7B6A8] border-l-[#594136]",
        pillClass: "bg-[#594136] text-white",
        timeClass: "text-[#3B2A22]",
        textClass: "text-[#2A1D17]",
        subTextClass: "text-[#5D473C]",
        handleClass: "bg-[#594136]/50",
        isProfessionalHighlight: false,
      };
    case "no_show":
      return {
        cardClass:
          "bg-[#FDECEC] hover:bg-[#FADADA] border-[#E7A6AA] border-l-[#A62D32]",
        pillClass: "bg-[#A62D32] text-white",
        timeClass: "text-[#7A1E22]",
        textClass: "text-[#63171A]",
        subTextClass: "text-[#8C2B30]",
        handleClass: "bg-[#A62D32]/50",
        isProfessionalHighlight: false,
      };
    case "cancelled":
      return {
        cardClass:
          "bg-[#F1EEEA] border-dashed border-[#BCB3AA] border-l-[#8B8178] opacity-75",
        pillClass: "bg-[#7D736B] text-white",
        timeClass: "text-[#615850] line-through",
        textClass: "text-[#5A514A] line-through",
        subTextClass: "text-[#736961]",
        handleClass: "bg-[#7D736B]/40",
        isProfessionalHighlight: false,
      };
  }
}

function statusBadgeVariant(
  status: AppointmentStatus,
): "info" | "success" | "destructive" | "warning" | "outline" {
  switch (status) {
    case "scheduled":
      return "info";
    case "confirmed":
    case "completed":
      return "success";
    case "cancelled":
    case "no_show":
      return "destructive";
  }
}

function formatIsoDateBr(dateIso: string): string {
  const [y, m, d] = dateIso.split("-");
  return `${d}/${m}/${y}`;
}

function makeIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `appt-${crypto.randomUUID()}`;
  }
  return `appt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

type DragInteraction = {
  mode: "move" | "resize";
  appointment: AppointmentDTO;
  originClientX: number;
  originClientY: number;
  grabOffsetY: number;
  pointerClientX: number;
  pointerClientY: number;
  hasMoved: boolean;
  previewProfId: string;
  previewStartMinute: number;
  previewDuration: number;
};

type OptimisticMove = {
  appointmentId: string;
  baseVersion: number;
  professionalProfileId: string;
  startMinute: number;
  durationMinutesSnapshot: number;
};

type HoveredCardTooltip = {
  appointment: AppointmentDTO;
  rect: {
    left: number;
    right: number;
    top: number;
    bottom: number;
    viewportWidth: number;
    viewportHeight: number;
  };
};

function rescheduleBlockReason(board:DayAgendaBoardDTO, appt:AppointmentDTO): string | null {
  if (!board.canManage || (appt.status !== "scheduled" && appt.status !== "confirmed")) return "Somente agendamentos em aberto ou confirmados podem ser remarcados.";
  if (appt.rescheduleBlockedReason) return appt.rescheduleBlockedReason;
  if ((appt.legacyCommandCode || appt.legacyCommandItemId || appt.legacyPackageRef) && !appt.legacyOpenRescheduleAllowed) return "Atendimento vinculado a registro comercial do AppBeleza. Solicite revisão da gestão antes de remarcar.";
  if (appt.legacyPackageRef) return "Pacote legado protegido.";
  if (appt.linkedCommand) return "Atendimento vinculado a comanda. Revise o vínculo financeiro antes de remarcar.";
  const col = board.professionals.find(p=>p.professionalProfileId===appt.professionalProfileId);
  if (!col || col.acceptsBookings === false) return "Profissional ainda não habilitado para agendamentos. Consulte Serviços e horários.";
  const svc = board.bookableServices.find(s=>s.id===appt.serviceId);
  if (!svc || !svc.enabledProfessionals.some(p=>p.professionalProfileId===appt.professionalProfileId)) return "Serviço ainda não habilitado para este profissional na agenda.";
  return null;
}

function validateDragDestination(board:DayAgendaBoardDTO, drag:DragInteraction) {
  const appt=drag.appointment;
  const blocked=rescheduleBlockReason(board,appt);
  if(blocked)return {valid:false,reason:blocked};
  const col=board.professionals.find(p=>p.professionalProfileId===drag.previewProfId);
  if(!col || col.acceptsBookings===false)return {valid:false,reason:"Profissional não habilitado para agendamentos"};
  const svc=board.bookableServices.find(s=>s.id===appt.serviceId);
  const target=svc?.enabledProfessionals.find(p=>p.professionalProfileId===drag.previewProfId);
  if(!target)return {valid:false,reason:`${col.displayName} não está habilitado(a) para ${appt.serviceNameSnapshot}`};
  if(appt.legacyOpenRescheduleAllowed&&drag.previewProfId!==appt.professionalProfileId&&target.effectivePriceCents!==appt.priceCentsSnapshot)return {valid:false,reason:"Preço difere do registrado no AppBeleza"};
  const start=drag.previewStartMinute,end=start+drag.previewDuration;
  if(end>1440)return {valid:false,reason:"Ultrapassa o fim do dia"};
  // Encaixe preserva regra já existente; elegibilidade nunca é dispensada.
  if(appt.isSqueezeIn&&!appt.legacyOpenRescheduleAllowed)return {valid:true,reason:null};
  if(!isRangeCoveredByIntervals(col.workingIntervals,start,end))return {valid:false,reason:"Fora do expediente / pausa"};
  if(col.blockedIntervals.some(b=>start<b.endMinute&&end>b.startMinute))return {valid:false,reason:"Horário bloqueado"};
  if(board.appointments.some(other=>other.id!==appt.id&&other.professionalProfileId===drag.previewProfId&&other.status!=="cancelled"&&other.status!=="no_show"&&start<other.endMinute&&end>other.startMinute))return {valid:false,reason:"Horário já ocupado"};
  return {valid:true,reason:null};
}

export function AgendaBoard({
  organizationSlug,
  locationSlug,
  todayIso,
  board,
  professionalFilterScope,
}: {
  organizationSlug: string;
  locationSlug: string;
  todayIso: string;
  board: DayAgendaBoardDTO;
  professionalFilterScope: string;
}) {
  const router = useRouter();
  const unitBase = `/app/o/${organizationSlug}/u/${locationSlug}`;
  const datePickerId = useId();
  const custSearchId = useId();
  const quickNameId = useId();
  const quickPhoneId = useId();
  const svcFilterId = useId();
  const svcSelectId = useId();
  const profSelectId = useId();
  const bookDateId = useId();
  const bookTimeId = useId();
  const bookSourceId = useId();
  const bookNotesId = useId();
  const reschedProfId = useId();
  const reschedDateId = useId();
  const reschedTimeId = useId();
  const reschedDurId = useId();
  const reschedNotesId = useId();
  const cancelReasonId = useId();

  const columnRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const filtersPopoverRef = useRef<HTMLDivElement | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const suppressNextClickRef = useRef(false);

  // A preferência de visibilidade continua entre datas, rotas e reload,
  // separada por usuário/salão/unidade. Novos IDs entram visíveis.
  const {excludedProfIds,setExcludedProfIds,isFilterReady}=useProfessionalFilter(professionalFilterScope);
  const [showCancelled, setShowCancelled] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [mobileProfId, setMobileProfId] = useState<string>(
    board.professionals[0]?.professionalProfileId ?? "",
  );
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [toastPaused, setToastPaused] = useState(false);
  const [hoveredCard, setHoveredCard] = useState<HoveredCardTooltip | null>(
    null,
  );
  const [pending, startTransition] = useTransition();

  // Interação de Drag & Drop (mover) e Resize pela borda inferior
  const [dragState, setDragState] = useState<DragInteraction | null>(null);
  const dragStateRef = useRef<DragInteraction | null>(null);
  const [optimisticMove, setOptimisticMove] = useState<OptimisticMove | null>(
    null,
  );

  // Sheet de novo agendamento
  const [bookingOpen, setBookingOpen] = useState(false);
  const [bookingIdempotencyKey, setBookingIdempotencyKey] = useState<string>(
    () => makeIdempotencyKey(),
  );
  const [bookingError, setBookingError] = useState<string | null>(null);
  const [bookingIsConflict, setBookingIsConflict] = useState(false);
  const [conflictSuggestions, setConflictSuggestions] = useState<number[]>([]);

  // Seleção/cadastro rápido de cliente ou profissional consumidor dentro do agendamento
  const [bookingKind, setBookingKind] = useState<AppointmentKind>("customer");
  const [selectedConsumerProfId, setSelectedConsumerProfId] = useState("");
  const consumerProfBookingId = useId();
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerResults, setCustomerResults] = useState<CustomerSummaryDTO[]>(
    [],
  );
  const [searchingCustomers, setSearchingCustomers] = useState(false);
  const [selectedCustomer, setSelectedCustomer] = useState<{
    id: string;
    fullName: string;
    phoneDisplay: string;
  } | null>(null);
  const [quickCreateOpen, setQuickCreateOpen] = useState(false);
  const [quickName, setQuickName] = useState("");
  const [quickPhone, setQuickPhone] = useState("");
  const [quickCreateLoading, setQuickCreateLoading] = useState(false);
  const [quickCreateError, setQuickCreateError] = useState<string | null>(null);
  const [quickDupMatches, setQuickDupMatches] = useState<
    DuplicateCustomerMatchDTO[]
  >([]);

  // Serviço, profissional, data, horário e origem do novo agendamento
  const [serviceQuery, setServiceQuery] = useState("");
  const [selectedServiceId, setSelectedServiceId] = useState(
    board.bookableServices[0]?.id ?? "",
  );
  const [selectedBookingProfId, setSelectedBookingProfId] = useState(
    board.bookableServices[0]?.enabledProfessionals[0]?.professionalProfileId ??
      board.professionals[0]?.professionalProfileId ??
      "",
  );
  const [bookingDate, setBookingDate] = useState(board.dateIso);
  const [bookingTime, setBookingTime] = useState("09:00");
  const [bookingSource, setBookingSource] =
    useState<BookingSource>("reception");
  const [bookingIsSqueezeIn, setBookingIsSqueezeIn] = useState(false);
  const [bookingNotes, setBookingNotes] = useState("");
  const [slotsResultState, setSlotsResultState] = useState<{
    key: string;
    data: SuggestedSlotsDTO | null;
  }>({ key: "", data: null });

  // Sheet de detalhe / remarcação / cancelamento
  const [activeAppointment, setActiveAppointment] =
    useState<AppointmentDTO | null>(null);
  const [rescheduleMode, setRescheduleMode] = useState(false);
  const [reschedProfIdVal, setReschedProfIdVal] = useState("");
  const [reschedDateVal, setReschedDateVal] = useState(board.dateIso);
  const [reschedTimeVal, setReschedTimeVal] = useState("09:00");
  const [reschedDurVal, setReschedDurVal] = useState("60");
  const [reschedIsSqueezeIn, setReschedIsSqueezeIn] = useState(false);
  const [reschedNotesVal, setReschedNotesVal] = useState("");
  const [reschedSlots, setReschedSlots] = useState<SuggestedSlotsDTO | null>(
    null,
  );
  const [cancelMode, setCancelMode] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailConflictSuggestions, setDetailConflictSuggestions] = useState<
    number[]
  >([]);

  const visibleProfessionals = useMemo(
    () => board.professionals.filter(p => !excludedProfIds.includes(p.professionalProfileId)),
    [board.professionals, excludedProfIds],
  );
  const allProfessionalsSelected = visibleProfessionals.length === board.professionals.length;
  const toggleProfessionalFilter = (id:string) => setExcludedProfIds(prev =>
    prev.includes(id) ? prev.filter(x=>x!==id) : [...prev,id]
  );

  const effectiveAppointments = useMemo(() => {
    if (!optimisticMove) return board.appointments;
    return board.appointments.map((a) => {
      if (
        a.id === optimisticMove.appointmentId &&
        a.version === optimisticMove.baseVersion
      ) {
        return {
          ...a,
          professionalProfileId: optimisticMove.professionalProfileId,
          startMinute: optimisticMove.startMinute,
          endMinute:
            optimisticMove.startMinute + optimisticMove.durationMinutesSnapshot,
          durationMinutesSnapshot: optimisticMove.durationMinutesSnapshot,
        };
      }
      return a;
    });
  }, [board.appointments, optimisticMove]);

  const visibleAppointments = useMemo(() => {
    return effectiveAppointments.filter((a) => {
      if (!showCancelled && a.status === "cancelled") return false;
      if (excludedProfIds.includes(a.professionalProfileId)) return false;
      return true;
    });
  }, [effectiveAppointments, excludedProfIds, showCancelled]);

  const timeTicks = useMemo(() => {
    const ticks: number[] = [];
    for (
      let m = board.gridStartMinute;
      m < board.gridEndMinute;
      m += SLOT_STEP
    ) {
      ticks.push(m);
    }
    return ticks;
  }, [board.gridStartMinute, board.gridEndMinute]);

  const filteredServices = useMemo(() => {
    const q = serviceQuery.trim().toLowerCase();
    if (!q) return board.bookableServices;
    return board.bookableServices.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.categoryName?.toLowerCase().includes(q) ?? false),
    );
  }, [board.bookableServices, serviceQuery]);

  const currentService = useMemo(
    () => board.bookableServices.find((s) => s.id === selectedServiceId) ?? null,
    [board.bookableServices, selectedServiceId],
  );

  const selectedServiceProfMeta = useMemo(() => {
    if (!currentService) return null;
    return (
      currentService.enabledProfessionals.find(
        (p) => p.professionalProfileId === selectedBookingProfId,
      ) ?? null
    );
  }, [currentService, selectedBookingProfId]);

  const activeFiltersCount =
    (!allProfessionalsSelected ? 1 : 0) + (showCancelled ? 1 : 0);

  const clearHoverTooltip = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoveredCard(null);
  }, []);

  const scheduleHoverTooltip = useCallback(
    (appt: AppointmentDTO, targetEl: HTMLElement) => {
      if (dragStateRef.current) return;
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
      hoverTimerRef.current = window.setTimeout(() => {
        if (dragStateRef.current) return;
        const rect = targetEl.getBoundingClientRect();
        setHoveredCard({
          appointment: appt,
          rect: {
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
            viewportWidth: window.innerWidth,
            viewportHeight: window.innerHeight,
          },
        });
      }, 140);
    },
    [],
  );

  // Limpa timer de hover ao desmontar
  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
    };
  }, []);

  // Auto-fecha toast flutuante (pausado quando o mouse está em cima)
  useEffect(() => {
    if (!feedback || toastPaused) return;
    const ms = feedback.type === "error" ? 7500 : 5000;
    const id = window.setTimeout(() => {
      setFeedback(null);
    }, ms);
    return () => window.clearTimeout(id);
  }, [feedback, toastPaused]);

  // Fecha popover de Filtros ao clicar fora ou pressionar Escape
  useEffect(() => {
    if (!filtersOpen) return;
    function onPointerDown(e: MouseEvent) {
      if (
        filtersPopoverRef.current &&
        !filtersPopoverRef.current.contains(e.target as Node)
      ) {
        setFiltersOpen(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setFiltersOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [filtersOpen]);

  function navigateToDate(nextDateIso: string) {
    router.push(`${unitBase}/agenda?data=${encodeURIComponent(nextDateIso)}`);
  }

  const commitDragInteraction = useCallback(
    (finalInteraction: DragInteraction) => {
      const appt = finalInteraction.appointment;
      const changedProf =
        finalInteraction.previewProfId !== appt.professionalProfileId;
      const changedTime =
        finalInteraction.previewStartMinute !== appt.startMinute;
      const changedDur =
        finalInteraction.previewDuration !== appt.durationMinutesSnapshot;

      if (!changedProf && !changedTime && !changedDur) {
        return;
      }

      const destination=validateDragDestination(board,finalInteraction);
      if(!destination.valid){
        setFeedback({type:"error",message:destination.reason??"Horário indisponível."});
        return;
      }
      const targetProfName =
        board.professionals.find(
          (p) => p.professionalProfileId === finalInteraction.previewProfId,
        )?.displayName ?? appt.professionalDisplayName;

      // Posicionamento otimista imediato para evitar "piscar" de volta enquanto o servidor confirma
      setOptimisticMove({
        appointmentId: appt.id,
        baseVersion: appt.version,
        professionalProfileId: finalInteraction.previewProfId,
        startMinute: finalInteraction.previewStartMinute,
        durationMinutesSnapshot: finalInteraction.previewDuration,
      });

      setFeedback(null);
      startTransition(async () => {
        const res = await rescheduleAppointmentAction({
          organizationSlug,
          locationSlug,
          appointmentId: appt.id,
          expectedVersion: appt.version,
          professionalProfileId: finalInteraction.previewProfId,
          date: appt.dateIso,
          startTime: formatMinutesToHHMM(finalInteraction.previewStartMinute),
          durationMinutes: finalInteraction.previewDuration,
          notes: appt.notes,
        });

        if (!res.ok) {
          setOptimisticMove(null);
          setFeedback({
            type: "error",
            message:
              res.error ??
              "Não foi possível mover ou redimensionar este agendamento.",
          });
          return;
        }

        const endLabel = formatMinutesToHHMM(
          finalInteraction.previewStartMinute +
            finalInteraction.previewDuration,
        );
        const startLabel = formatMinutesToHHMM(
          finalInteraction.previewStartMinute,
        );

        setFeedback({
          type: "success",
          message:
            finalInteraction.mode === "resize"
              ? `Duração de ${appt.customerName} ajustada para ${finalInteraction.previewDuration} min (${startLabel}–${endLabel}).`
              : `Agendamento de ${appt.customerName} movido para ${targetProfName} (${startLabel}–${endLabel}).`,
        });
        router.refresh();
      });
    },
    [board, locationSlug, organizationSlug, router],
  );

  // Prévia e commit usam a mesma elegibilidade; ainda validada no servidor.
  const dragPreviewStatus=useMemo(()=>dragState?.hasMoved ? validateDragDestination(board,dragState) : {valid:true,reason:null},[board,dragState]);

  // Listeners globais de pointer + auto-scroll suave nas bordas para arrastar de manhã até a tarde
  const isInteracting = dragState !== null;
  useEffect(() => {
    if (!isInteracting) return;

    let rafId: number | null = null;
    const previousUserSelect = document.body.style.userSelect;
    const previousCursor = document.body.style.cursor;

    function computeNextFromCoords(
      current: DragInteraction,
      clientX: number,
      clientY: number,
    ): DragInteraction {
      const dx = clientX - current.originClientX;
      const dy = clientY - current.originClientY;
      const movedEnough = current.hasMoved || Math.hypot(dx, dy) >= 5;

      if (!movedEnough) {
        return {
          ...current,
          pointerClientX: clientX,
          pointerClientY: clientY,
        };
      }

      let targetProfId =
        current.mode === "move"
          ? current.previewProfId
          : current.appointment.professionalProfileId;

      if (current.mode === "move") {
        for (const [profId, el] of columnRefs.current.entries()) {
          const rect = el.getBoundingClientRect();
          if (clientX >= rect.left && clientX <= rect.right) {
            targetProfId = profId;
            break;
          }
        }
      }

      const colEl =
        columnRefs.current.get(targetProfId) ??
        columnRefs.current.get(current.appointment.professionalProfileId);

      if (!colEl) {
        return {
          ...current,
          hasMoved: true,
          pointerClientX: clientX,
          pointerClientY: clientY,
          previewProfId: targetProfId,
        };
      }

      const colRect = colEl.getBoundingClientRect();

      if (current.mode === "resize") {
        const pointerMinute =
          board.gridStartMinute + (clientY - colRect.top) / PX_PER_MINUTE;
        const rawDuration = pointerMinute - current.appointment.startMinute;
        const snappedDur = Math.round(rawDuration / SLOT_STEP) * SLOT_STEP;
        const maxDuration = Math.min(
          600,
          board.gridEndMinute - current.appointment.startMinute,
        );
        const nextDur = Math.max(SLOT_STEP, Math.min(maxDuration, snappedDur));

        return {
          ...current,
          hasMoved: true,
          pointerClientX: clientX,
          pointerClientY: clientY,
          previewDuration: nextDur,
        };
      }

      // Modo "move": calcula o horário diretamente pela posição real na coluna (imune à rolagem!)
      const cardTopInColPx = clientY - current.grabOffsetY - colRect.top;
      const rawStartMinute =
        board.gridStartMinute + cardTopInColPx / PX_PER_MINUTE;
      const snappedStart = Math.round(rawStartMinute / SLOT_STEP) * SLOT_STEP;
      const maxStart =
        board.gridEndMinute - current.appointment.durationMinutesSnapshot;
      const nextStart = Math.max(
        board.gridStartMinute,
        Math.min(maxStart, snappedStart),
      );

      return {
        ...current,
        hasMoved: true,
        pointerClientX: clientX,
        pointerClientY: clientY,
        previewProfId: targetProfId,
        previewStartMinute: nextStart,
      };
    }

    function applyUpdate(clientX: number, clientY: number) {
      const current = dragStateRef.current;
      if (!current) return;
      const nextState = computeNextFromCoords(current, clientX, clientY);
      if (nextState.hasMoved && !current.hasMoved) {
        document.body.style.userSelect = "none";
        document.body.style.cursor =
          nextState.mode === "resize" ? "ns-resize" : "grabbing";
      }
      dragStateRef.current = nextState;
      setDragState(nextState);
    }

    function handlePointerMove(e: PointerEvent) {
      applyUpdate(e.clientX, e.clientY);
    }

    function handleScroll() {
      const current = dragStateRef.current;
      if (!current || !current.hasMoved) return;
      applyUpdate(current.pointerClientX, current.pointerClientY);
    }

    function runAutoScrollLoop() {
      const current = dragStateRef.current;
      if (!current) return;

      if (current.hasMoved) {
        const edgeZone = 115;
        const vh = window.innerHeight;
        let scrollDelta = 0;

        if (current.pointerClientY > vh - edgeZone) {
          const intensity = Math.min(
            1,
            (current.pointerClientY - (vh - edgeZone)) / edgeZone,
          );
          scrollDelta = Math.round(6 + intensity * 18);
        } else if (current.pointerClientY < edgeZone) {
          const intensity = Math.min(
            1,
            (edgeZone - current.pointerClientY) / edgeZone,
          );
          scrollDelta = -Math.round(6 + intensity * 18);
        }

        if (scrollDelta !== 0) {
          const beforeY = window.scrollY;
          window.scrollBy(0, scrollDelta);
          if (window.scrollY !== beforeY) {
            applyUpdate(current.pointerClientX, current.pointerClientY);
          }
        }
      }

      rafId = window.requestAnimationFrame(runAutoScrollLoop);
    }

    rafId = window.requestAnimationFrame(runAutoScrollLoop);

    function finishInteraction(commit: boolean) {
      const current = dragStateRef.current;
      dragStateRef.current = null;
      setDragState(null);
      document.body.style.userSelect = previousUserSelect;
      document.body.style.cursor = previousCursor;

      if (!current) return;
      if (current.hasMoved) {
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 140);
        if (commit) {
          commitDragInteraction(current);
        }
      }
    }

    function handlePointerUp() {
      finishInteraction(true);
    }

    function handlePointerCancel() {
      finishInteraction(false);
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        finishInteraction(false);
      }
    }

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("scroll", handleScroll, { passive: true });
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      document.body.style.userSelect = previousUserSelect;
      document.body.style.cursor = previousCursor;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("scroll", handleScroll);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    isInteracting,
    board.gridStartMinute,
    board.gridEndMinute,
    commitDragInteraction,
  ]);

  function startCardInteraction(
    e: React.PointerEvent,
    appt: AppointmentDTO,
    mode: "move" | "resize",
  ) {
    if (rescheduleBlockReason(board,appt)) return;
    if (e.button !== 0) return;

    if (mode === "resize") {
      e.stopPropagation();
    }
    e.preventDefault();
    clearHoverTooltip();

    const cardEl = (e.currentTarget as HTMLElement).closest(
      "[data-appointment-card]",
    );
    const cardRect = cardEl?.getBoundingClientRect();
    const grabOffsetY =
      mode === "move" && cardRect
        ? Math.max(0, Math.min(cardRect.height, e.clientY - cardRect.top))
        : 0;

    const initial: DragInteraction = {
      mode,
      appointment: appt,
      originClientX: e.clientX,
      originClientY: e.clientY,
      grabOffsetY,
      pointerClientX: e.clientX,
      pointerClientY: e.clientY,
      hasMoved: false,
      previewProfId: appt.professionalProfileId,
      previewStartMinute: appt.startMinute,
      previewDuration: appt.durationMinutesSnapshot,
    };
    dragStateRef.current = initial;
    setDragState(initial);
  }

  const fetchSlots = useCallback(
    async (params: {
      date: string;
      professionalProfileId: string;
      serviceId: string;
      excludeAppointmentId?: string;
    }): Promise<SuggestedSlotsDTO | null> => {
      if (!params.date || !params.professionalProfileId || !params.serviceId) {
        return null;
      }
      const qs = new URLSearchParams({
        date: params.date,
        professionalProfileId: params.professionalProfileId,
        serviceId: params.serviceId,
        ...(params.excludeAppointmentId
          ? { excludeAppointmentId: params.excludeAppointmentId }
          : {}),
      });
      const res = await fetch(
        `/api/organizations/${encodeURIComponent(organizationSlug)}/locations/${encodeURIComponent(locationSlug)}/appointments/slots?${qs.toString()}`,
        { cache: "no-store" },
      );
      if (!res.ok) return null;
      return (await res.json()) as SuggestedSlotsDTO;
    },
    [organizationSlug, locationSlug],
  );

  const loadCustomers = useCallback(
    async (searchTerm: string) => {
      setSearchingCustomers(true);
      try {
        const qs = new URLSearchParams({
          search: searchTerm.trim(),
          status: "active",
          pageSize: "10",
        });
        const res = await fetch(
          `/api/organizations/${encodeURIComponent(organizationSlug)}/locations/${encodeURIComponent(locationSlug)}/customers?${qs.toString()}`,
          { cache: "no-store" },
        );
        if (res.ok) {
          const data = (await res.json()) as { items: CustomerSummaryDTO[] };
          setCustomerResults(data.items);
        }
      } finally {
        setSearchingCustomers(false);
      }
    },
    [organizationSlug, locationSlug],
  );

  const currentSlotsKey = `${bookingDate}:${selectedBookingProfId}:${selectedServiceId}`;
  const suggestedSlots =
    slotsResultState.key === currentSlotsKey ? slotsResultState.data : null;
  const loadingSlots =
    bookingOpen &&
    Boolean(bookingDate && selectedBookingProfId && selectedServiceId) &&
    slotsResultState.key !== currentSlotsKey;

  useEffect(() => {
    if (!bookingOpen || !board.canManage) return;
    const reqKey = `${bookingDate}:${selectedBookingProfId}:${selectedServiceId}`;
    let cancelled = false;
    fetchSlots({
      date: bookingDate,
      professionalProfileId: selectedBookingProfId,
      serviceId: selectedServiceId,
    }).then((res) => {
      if (!cancelled) {
        setSlotsResultState({ key: reqKey, data: res });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    bookingOpen,
    board.canManage,
    bookingDate,
    selectedBookingProfId,
    selectedServiceId,
    fetchSlots,
  ]);

  useEffect(() => {
    if (!rescheduleMode || !activeAppointment) return;
    let cancelled = false;
    fetchSlots({
      date: reschedDateVal,
      professionalProfileId: reschedProfIdVal,
      serviceId: activeAppointment.serviceId,
      excludeAppointmentId: activeAppointment.id,
    }).then((res) => {
      if (!cancelled) setReschedSlots(res);
    });
    return () => {
      cancelled = true;
    };
  }, [
    rescheduleMode,
    activeAppointment,
    reschedDateVal,
    reschedProfIdVal,
    fetchSlots,
  ]);

  function openBookingSheet(prefill?: {
    professionalProfileId?: string;
    startMinute?: number;
    isSqueezeIn?: boolean;
  }) {
    setBookingError(null);
    setBookingIsConflict(false);
    setConflictSuggestions([]);
    setBookingKind("customer");
    setSelectedConsumerProfId("");
    setQuickCreateError(null);
    setQuickDupMatches([]);
    setQuickCreateOpen(false);
    setBookingSource("reception");
    setBookingIsSqueezeIn(prefill?.isSqueezeIn ?? false);
    setBookingIdempotencyKey(makeIdempotencyKey());
    setBookingDate(board.dateIso);

    if (prefill?.startMinute !== undefined) {
      setBookingTime(formatMinutesToHHMM(prefill.startMinute));
    }

    if (prefill?.professionalProfileId) {
      setSelectedBookingProfId(prefill.professionalProfileId);
      const matchingSvc = board.bookableServices.find((s) =>
        s.enabledProfessionals.some(
          (p) => p.professionalProfileId === prefill.professionalProfileId,
        ),
      );
      if (matchingSvc) {
        setSelectedServiceId(matchingSvc.id);
      }
    }

    setBookingOpen(true);
    void loadCustomers(customerQuery);
  }

  function handleServiceChange(nextServiceId: string) {
    setSelectedServiceId(nextServiceId);
    setBookingError(null);
    setConflictSuggestions([]);
    const svc = board.bookableServices.find((s) => s.id === nextServiceId);
    if (
      svc &&
      !svc.enabledProfessionals.some(
        (p) => p.professionalProfileId === selectedBookingProfId,
      )
    ) {
      setSelectedBookingProfId(
        svc.enabledProfessionals[0]?.professionalProfileId ?? "",
      );
    }
  }

  async function handleQuickCreateCustomer(confirmDuplicate: boolean) {
    setQuickCreateLoading(true);
    setQuickCreateError(null);
    try {
      const res = await fetch(
        `/api/organizations/${encodeURIComponent(organizationSlug)}/locations/${encodeURIComponent(locationSlug)}/customers`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            fullName: quickName,
            phone: quickPhone,
            confirmDuplicate,
          }),
        },
      );
      const data = await res.json();
      if (res.status === 409 && data?.duplicateMatches) {
        setQuickDupMatches(data.duplicateMatches as DuplicateCustomerMatchDTO[]);
        return;
      }
      if (!res.ok) {
        setQuickCreateError(
          data?.error?.message ?? "Não foi possível cadastrar o cliente.",
        );
        return;
      }
      const created = data.customer as {
        id: string;
        fullName: string;
        phoneDisplay: string;
      };
      setSelectedCustomer({
        id: created.id,
        fullName: created.fullName,
        phoneDisplay: created.phoneDisplay,
      });
      setQuickCreateOpen(false);
      setQuickName("");
      setQuickPhone("");
      setQuickDupMatches([]);
      setCustomerQuery("");
    } catch {
      setQuickCreateError("Erro de comunicação ao cadastrar o cliente.");
    } finally {
      setQuickCreateLoading(false);
    }
  }

  function handleSubmitBooking(forceSqueezeIn?: boolean) {
    if (bookingKind === "customer" && !selectedCustomer) {
      setBookingError("Selecione um cliente ou cadastre rapidamente acima.");
      return;
    }
    if (bookingKind === "professional_consumption" && !selectedConsumerProfId) {
      setBookingError("Selecione o profissional consumidor da unidade.");
      return;
    }
    if (!selectedServiceId || !selectedBookingProfId) {
      setBookingError("Selecione um serviço e um profissional habilitado.");
      return;
    }
    if (
      bookingKind === "professional_consumption" &&
      selectedConsumerProfId === selectedBookingProfId
    ) {
      setBookingError(
        "O profissional consumidor não pode ser o mesmo profissional executor do atendimento.",
      );
      return;
    }

    const useSqueezeIn = forceSqueezeIn ?? bookingIsSqueezeIn;
    setBookingError(null);
    setBookingIsConflict(false);
    setConflictSuggestions([]);

    startTransition(async () => {
      const res = await createAppointmentAction({
        organizationSlug,
        locationSlug,
        appointmentKind: bookingKind,
        customerProfileId:
          bookingKind === "customer" ? selectedCustomer!.id : null,
        consumerProfessionalProfileId:
          bookingKind === "professional_consumption"
            ? selectedConsumerProfId
            : null,
        professionalProfileId: selectedBookingProfId,
        serviceId: selectedServiceId,
        date: bookingDate,
        startTime: bookingTime,
        bookingSource,
        isSqueezeIn: useSqueezeIn,
        notes: bookingNotes.trim() || null,
        idempotencyKey: bookingIdempotencyKey,
      });

      if (!res.ok) {
        setBookingError(res.error ?? "Não foi possível agendar.");
        setBookingIsConflict(Boolean(res.conflict));
        setConflictSuggestions(res.suggestedStartMinutes ?? []);
        setBookingIdempotencyKey(makeIdempotencyKey());
        return;
      }

      setBookingOpen(false);
      setBookingNotes("");
      setBookingIsSqueezeIn(false);
      setBookingKind("customer");
      setSelectedConsumerProfId("");
      setSelectedCustomer(null);
      setFeedback({
        type: "success",
        message: `${useSqueezeIn ? "Encaixe registrado" : "Agendamento confirmado"} na agenda para ${res.appointment?.customerName} (${formatMinutesToHHMM(res.appointment?.startMinute ?? 0)}–${formatMinutesToHHMM(res.appointment?.endMinute ?? 0)}).`,
      });
      if (bookingDate !== board.dateIso) {
        navigateToDate(bookingDate);
      } else {
        router.refresh();
      }
    });
  }

  function openAppointmentDetail(appt: AppointmentDTO) {
    if (suppressNextClickRef.current) return;
    clearHoverTooltip();
    setActiveAppointment(appt);
    setRescheduleMode(false);
    setCancelMode(false);
    setCancelReason("");
    setDetailError(null);
    setDetailConflictSuggestions([]);
    setReschedProfIdVal(appt.professionalProfileId);
    setReschedDateVal(appt.dateIso);
    setReschedTimeVal(formatMinutesToHHMM(appt.startMinute));
    setReschedDurVal(String(appt.durationMinutesSnapshot));
    setReschedIsSqueezeIn(appt.isSqueezeIn);
    setReschedNotesVal(appt.notes ?? "");
    const siblingUnlinked = board.appointments
      .filter(
        (other) =>
          other.appointmentKind === appt.appointmentKind &&
          (appt.appointmentKind === "customer"
            ? other.customerProfileId === appt.customerProfileId
            : other.consumerProfessionalProfileId ===
              appt.consumerProfessionalProfileId) &&
          other.dateIso === appt.dateIso &&
          other.status !== "cancelled" &&
          other.status !== "no_show" &&
          !other.linkedCommand &&
          !(
            other.isLegacyImport &&
            (other.legacyCommandCode || other.legacyCommandItemId || other.legacyPackageRef)
          ),
      )
      .map((other) => other.id);
    setGroupCommandApptIds(
      siblingUnlinked.includes(appt.id) ? siblingUnlinked : [appt.id],
    );
  }

  const [groupCommandApptIds, setGroupCommandApptIds] = useState<string[]>([]);

  function handleOpenCommandFromAppointment(apptIds: string[],confirmLegacyCutover=false,addMode?: "service"|"product") {
    if (!activeAppointment || apptIds.length === 0) return;
    setDetailError(null);
    startTransition(async () => {
      const res = await openCommandAction({
        organizationSlug,
        locationSlug,
        commandKind: activeAppointment.appointmentKind,
        customerProfileId: activeAppointment.customerProfileId,
        consumerProfessionalProfileId:
          activeAppointment.consumerProfessionalProfileId,
        appointmentIds: apptIds,
        confirmLegacyCutover,
      });
      if (!res.ok || !res.command) {
        setDetailError(res.error ?? "Não foi possível abrir a comanda.");
        return;
      }
      setActiveAppointment(null);
      router.push(`${unitBase}/agenda?data=${board.dateIso}&comanda=${res.command.id}${addMode ? `&adicionar=${addMode}` : ""}`, { scroll: false });
    });
  }

  function handleTransitionStatus(nextStatus: AppointmentStatus) {
    if (!activeAppointment) return;
    setDetailError(null);
    startTransition(async () => {
      const res = await transitionAppointmentStatusAction({
        organizationSlug,
        locationSlug,
        appointmentId: activeAppointment.id,
        expectedVersion: activeAppointment.version,
        status: nextStatus,
        cancellationReason:
          nextStatus === "cancelled" ? cancelReason.trim() || null : null,
      });
      if (!res.ok) {
        setDetailError(res.error ?? "Não foi possível atualizar o status.");
        return;
      }
      setActiveAppointment(res.appointment ?? null);
      setCancelMode(false);
      setFeedback({
        type: "success",
        message:
          nextStatus === "cancelled"
            ? "Agendamento cancelado. O horário foi liberado e o histórico preservado."
            : `Status atualizado para ${APPOINTMENT_STATUS_LABELS[nextStatus]}.`,
      });
      router.refresh();
    });
  }

  function handleSubmitReschedule() {
    if (!activeAppointment) return;
    const blocked=rescheduleBlockReason(board,activeAppointment);
    if(blocked){setDetailError(blocked);return;}
    setDetailError(null);
    setDetailConflictSuggestions([]);
    const parsedDur = Number(reschedDurVal);
    startTransition(async () => {
      const res = await rescheduleAppointmentAction({
        organizationSlug,
        locationSlug,
        appointmentId: activeAppointment.id,
        expectedVersion: activeAppointment.version,
        professionalProfileId: reschedProfIdVal,
        date: reschedDateVal,
        startTime: reschedTimeVal,
        durationMinutes:
          Number.isInteger(parsedDur) && parsedDur >= 15
            ? parsedDur
            : activeAppointment.durationMinutesSnapshot,
        isSqueezeIn: reschedIsSqueezeIn,
        notes: reschedNotesVal.trim() || null,
      });
      if (!res.ok) {
        setDetailError(res.error ?? "Não foi possível remarcar.");
        setDetailConflictSuggestions(res.suggestedStartMinutes ?? []);
        return;
      }
      setActiveAppointment(res.appointment ?? null);
      setRescheduleMode(false);
      setFeedback({
        type: "success",
        message: `Agendamento atualizado para ${formatIsoDateBr(reschedDateVal)} às ${reschedTimeVal}.`,
      });
      if (reschedDateVal !== board.dateIso) {
        navigateToDate(reschedDateVal);
      } else {
        router.refresh();
      }
    });
  }

  const rescheduleEligibleProfs = useMemo(() => {
    if (!activeAppointment) return [];
    const svc = board.bookableServices.find(
      (s) => s.id === activeAppointment.serviceId,
    );
    if (svc && svc.enabledProfessionals.length > 0) {
      return svc.enabledProfessionals.filter(p=>!activeAppointment.legacyOpenRescheduleAllowed ||
        p.professionalProfileId===activeAppointment.professionalProfileId ||
        p.effectivePriceCents===activeAppointment.priceCentsSnapshot).map((p) => ({
        id: p.professionalProfileId,
        name: p.displayName,
      }));
    }
    return [];
  }, [activeAppointment, board.bookableServices]);

  const activeMobileProf: AgendaProfessionalColumnDTO | null =
    visibleProfessionals.find((p) => p.professionalProfileId === mobileProfId) ??
    visibleProfessionals[0] ??
    null;

  const activeMobileFreeStarts = useMemo(() => {
    if (!activeMobileProf) return [];
    const profAppts = board.appointments.filter(
      (a) =>
        a.professionalProfileId === activeMobileProf.professionalProfileId &&
        a.status !== "cancelled" &&
        a.status !== "no_show",
    );
    const exclusions = [
      ...activeMobileProf.blockedIntervals.map((b) => ({
        startMinute: b.startMinute,
        endMinute: b.endMinute,
      })),
      ...profAppts.map((a) => ({
        startMinute: a.startMinute,
        endMinute: a.endMinute,
      })),
    ];
    const free = subtractIntervals(
      activeMobileProf.workingIntervals,
      exclusions,
    );
    return computeCandidateStartMinutes(free, 30, 30);
  }, [activeMobileProf, board.appointments]);

  return (
    <div className="space-y-3">
      {/* Barra superior compacta: Título + data rápida à esquerda · 3 botões (Filtros, + Encaixe, + Agendamento) à direita */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground">
            {board.isOwnScheduleOnly ? "Minha agenda" : "Agenda"}
          </h1>

          <div className="inline-flex items-center rounded-[10px] border border-border bg-card shadow-2xs">
            <button
              type="button"
              aria-label="Dia anterior"
              title="Dia anterior"
              onClick={() =>
                navigateToDate(addDaysToIsoDate(board.dateIso, -1))
              }
              className="inline-flex h-9 w-8 items-center justify-center rounded-l-[9px] text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setFiltersOpen((v) => !v)}
              title="Abrir filtros, calendário e legenda"
              className="inline-flex h-9 items-center gap-1.5 border-x border-border/70 px-2.5 text-xs font-medium text-foreground hover:bg-muted cursor-pointer"
            >
              <CalendarDays
                className="h-3.5 w-3.5 text-primary"
                aria-hidden="true"
              />
              <span className="whitespace-nowrap">
                {WEEKDAY_SHORT_LABELS[board.weekday]},{" "}
                {formatIsoDateBr(board.dateIso)}
              </span>
            </button>
            <button
              type="button"
              aria-label="Próximo dia"
              title="Próximo dia"
              onClick={() => navigateToDate(addDaysToIsoDate(board.dateIso, 1))}
              className="inline-flex h-9 w-8 items-center justify-center rounded-r-[9px] text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          {board.dateIso !== todayIso ? (
            <Button
              variant="outline"
              size="sm"
              className="min-h-9"
              onClick={() => navigateToDate(todayIso)}
            >
              Hoje
            </Button>
          ) : null}

          {isFilterReady && !allProfessionalsSelected ? (
            <button type="button" onClick={()=>setExcludedProfIds([])}
              title="Mostrar todos os profissionais"
              className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary px-2.5 py-1 text-xs font-medium text-secondary-foreground hover:bg-secondary-hover cursor-pointer">
              <span>{visibleProfessionals.length}/{board.professionals.length} profissionais</span>
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          ) : null}

          {showCancelled ? (
            <button
              type="button"
              onClick={() => setShowCancelled(false)}
              title="Ocultar cancelados"
              className="inline-flex items-center gap-1 rounded-full border border-dashed border-border bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <span>Cancelados visíveis</span>
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        {/* Os 3 botões principais: Filtros · + Encaixe · + Agendamento */}
        <div className="flex flex-wrap sm:flex-nowrap shrink-0 items-center gap-2 w-full sm:w-auto">
          <div className="relative" ref={filtersPopoverRef}>
            <Button
              variant={
                filtersOpen || activeFiltersCount > 0 ? "secondary" : "outline"
              }
              size="sm"
              className="min-h-10 whitespace-nowrap"
              aria-expanded={filtersOpen}
              aria-haspopup="dialog"
              onClick={() => setFiltersOpen((v) => !v)}
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
              Filtros
              {activeFiltersCount > 0 ? (
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                  {activeFiltersCount}
                </span>
              ) : null}
            </Button>

            {/* Popover flutuante de Filtros, Data e Legenda (sem ocupar altura da grade!) */}
            {filtersOpen ? (
              <div
                role="dialog"
                aria-label="Filtros e legenda da agenda"
                data-filters-popover="true"
                className="absolute left-0 sm:left-auto sm:right-0 top-[calc(100%+8px)] z-40 w-[min(92vw,390px)] rounded-[12px] border border-border bg-card p-4 shadow-xl space-y-4"
              >
                <div className="flex items-center justify-between gap-2 border-b border-border/70 pb-2.5">
                  <div>
                    <p className="text-sm font-semibold text-foreground">
                      Filtros da agenda
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {WEEKDAY_LABELS[board.weekday]},{" "}
                      {formatIsoDateBr(board.dateIso)} · {board.timeZone}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="Fechar filtros"
                    onClick={() => setFiltersOpen(false)}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>

                {/* Data */}
                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Data
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        navigateToDate(addDaysToIsoDate(board.dateIso, -1));
                        setFiltersOpen(false);
                      }}
                    >
                      <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      Anterior
                    </Button>
                    <Button
                      variant={
                        board.dateIso === todayIso ? "secondary" : "outline"
                      }
                      size="sm"
                      onClick={() => {
                        navigateToDate(todayIso);
                        setFiltersOpen(false);
                      }}
                    >
                      Hoje
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        navigateToDate(addDaysToIsoDate(board.dateIso, 1));
                        setFiltersOpen(false);
                      }}
                    >
                      Próximo
                      <ChevronRight
                        className="h-3.5 w-3.5"
                        aria-hidden="true"
                      />
                    </Button>
                  </div>
                  <label htmlFor={datePickerId} className="sr-only">
                    Escolher data
                  </label>
                  <Input
                    id={datePickerId}
                    type="date"
                    autoComplete="off"
                    value={board.dateIso}
                    onChange={(e) => {
                      if (e.target.value) {
                        navigateToDate(e.target.value);
                        setFiltersOpen(false);
                      }
                    }}
                    className="w-full min-h-9 text-sm"
                  />
                </div>

                {/* Profissionais */}
                {isFilterReady && !board.isOwnScheduleOnly && board.professionals.length > 1 ? (
                  <div className="space-y-2 border-t border-border/70 pt-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Profissionais · {visibleProfessionals.length}/{board.professionals.length} selecionados
                    </p>
                    <div role="group" aria-label="Selecionar profissionais visíveis" className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        aria-pressed={allProfessionalsSelected}
                        onClick={() => setExcludedProfIds([])}
                        className={cn(
                          "min-h-8 rounded-full border px-3 text-xs font-medium cursor-pointer",
                          allProfessionalsSelected
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-background text-foreground hover:bg-muted",
                        )}
                      >
                        Todos ({board.professionals.length})
                      </button>
                      {board.professionals.map((p) => {
                        const swatch =
                          PROFESSIONAL_COLOR_SWATCH_CLASSES[p.colorToken];
                        return (
                          <button
                            key={p.professionalProfileId}
                            type="button"
                            aria-pressed={!excludedProfIds.includes(p.professionalProfileId)}
                            onClick={() => toggleProfessionalFilter(p.professionalProfileId)}
                            className={cn(
                              "inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium cursor-pointer",
                              !excludedProfIds.includes(p.professionalProfileId)
                                ? "border-primary bg-primary text-primary-foreground"
                                : "border-border bg-background text-foreground hover:bg-muted",
                            )}
                          >
                            <span
                              className={cn("h-2 w-2 rounded-full", swatch.dot)}
                              aria-hidden="true"
                            />
                            <span>{p.displayName}</span>
                            {!excludedProfIds.includes(p.professionalProfileId) ? <Check className="h-3 w-3" aria-hidden="true" /> : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {/* Exibição */}
                <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-3">
                  <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showCancelled}
                      onChange={(e) => setShowCancelled(e.target.checked)}
                      className="h-4 w-4 accent-primary"
                    />
                    <span>Mostrar cancelados</span>
                  </label>
                  {activeFiltersCount > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setExcludedProfIds([]);
                        setShowCancelled(false);
                      }}
                      className="text-xs font-medium text-primary hover:underline cursor-pointer"
                    >
                      Limpar filtros
                    </button>
                  ) : null}
                </div>

                {/* Legenda de cores e selos */}
                <div
                  aria-label="Legenda de cores da agenda"
                  className="space-y-2 border-t border-border/70 pt-3 text-[11px] text-muted-foreground"
                >
                  <p className="font-semibold uppercase tracking-wider text-foreground/80">
                    Legenda de cores e selos
                  </p>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-3 w-3 shrink-0 rounded-xs border border-[#9ED2B7] bg-[#E5F4EC] border-l-2 border-l-[#2E7D5B]" />
                      Em aberto
                    </span>
                    <span className="inline-flex items-center gap-1.5 font-medium text-[#0D3826]">
                      <span className="h-3 w-3 shrink-0 rounded-xs border border-[#66B68C] bg-[#C8E9D7] border-l-2 border-l-[#145339]" />
                      <Check className="h-3 w-3 text-[#145339]" aria-hidden="true" />
                      Confirmado
                    </span>
                    <span className="inline-flex items-center gap-1.5 font-medium text-[#143D73]">
                      <span className="h-3 w-3 shrink-0 rounded-xs border border-[#93C0EE] bg-[#E3F0FC] border-l-2 border-l-[#1D63B8]" />
                      <Smartphone className="h-3 w-3" aria-hidden="true" />
                      Via Profissional
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-3 w-3 shrink-0 rounded-xs border border-[#C7B6A8] bg-[#ECE4DD] border-l-2 border-l-[#594136]" />
                      Concluído
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-3 w-3 shrink-0 rounded-xs border border-[#E7A6AA] bg-[#FDECEC] border-l-2 border-l-[#A62D32]" />
                      Ausência
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-3 w-3 shrink-0 rounded-xs border border-dashed border-[#BCB3AA] bg-[#F1EEEA]" />
                      Cancelado
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-3 w-3 shrink-0 rounded-xs border border-[#A7B5C4] bg-[#E6EBF0]" />
                      Bloqueio
                    </span>
                    <span className="inline-flex items-center gap-1 text-[#6B21A8] font-semibold">
                      <span className="inline-flex items-center gap-0.5 rounded-full border border-[#C084FC] bg-[#F3E8FF] px-1.5 py-0.25 text-[10px] leading-tight">
                        <Zap className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                        Encaixe
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1 text-[#92400E] font-semibold col-span-2">
                      <span className="inline-flex items-center gap-0.5 rounded-full border border-[#F59E0B] bg-[#FEF3C7] px-1.5 py-0.25 text-[10px] leading-tight">
                        <Star className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                        1ª vez
                      </span>
                      Primeira visita no salão
                    </span>
                  </div>
                  <p className="text-[10.5px] text-muted-foreground/90 pt-1">
                    Passe o mouse sobre qualquer cartão na agenda para ver todos
                    os detalhes e selos completos.
                  </p>
                </div>
              </div>
            ) : null}
          </div>

          {board.canManage ? (
            <>
              <Button
                variant="outline"
                size="sm"
                className="flex-1 sm:flex-none min-h-10 whitespace-nowrap border-[#C084FC] bg-[#F3E8FF]/70 text-[#6B21A8] hover:bg-[#F3E8FF]"
                onClick={() => {
                  setFiltersOpen(false);
                  openBookingSheet({ isSqueezeIn: true });
                }}
                disabled={board.bookableServices.length === 0}
              >
                <Zap className="h-4 w-4" aria-hidden="true" />
                + Encaixe
              </Button>
              <Button
                variant="primary"
                size="sm"
                className="flex-1 sm:flex-none min-h-10 whitespace-nowrap"
                onClick={() => {
                  setFiltersOpen(false);
                  openBookingSheet({ isSqueezeIn: false });
                }}
                disabled={board.bookableServices.length === 0}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Agendamento
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {/* Estados vazios */}
      {!isFilterReady ? (
        <section aria-busy="true" aria-label="Carregando preferências da agenda" className="space-y-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-[min(65vh,32rem)] w-full" />
        </section>
      ) : board.ownProfessionalMissing ? (
        <EmptyState
          icon={<CalendarDays className="h-5 w-5" aria-hidden="true" />}
          title="Nenhum perfil profissional vinculado à sua conta"
          description="Sua conta possui acesso para ver apenas a própria agenda, mas ainda não está vinculada a um perfil de profissional ativo nesta unidade."
        />
      ) : board.professionals.length === 0 ? (
        <EmptyState
          icon={<CalendarDays className="h-5 w-5" aria-hidden="true" />}
          title="Nenhum profissional elegível nesta unidade"
          description="Cadastre profissionais ativos em Equipe e configure seus horários e serviços para iniciar os agendamentos."
        />
      ) : visibleProfessionals.length === 0 ? (
        <EmptyState icon={<CalendarDays className="h-5 w-5" aria-hidden="true" />}
          title="Nenhum profissional selecionado" description="Selecione quem deseja visualizar nos filtros da agenda."
          action={<Button variant="primary" size="sm" onClick={()=>setExcludedProfIds([])}>Mostrar todos</Button>} />
      ) : (
        <>
          {/* VISUALIZAÇÃO DESKTOP: GRADE POR PROFISSIONAL COM DRAG & DROP + RESIZE */}
          <div
            className={cn(
              "hidden lg:block rounded-[10px] border border-border bg-card overflow-x-auto",
              dragState?.hasMoved &&
                (dragState.mode === "resize"
                  ? "select-none cursor-ns-resize"
                  : "select-none cursor-grabbing"),
            )}
          >
            <div
              className="min-w-[640px]"
              style={{
                display: "grid",
                gridTemplateColumns: `4rem repeat(${visibleProfessionals.length}, minmax(11rem, 1fr))`,
              }}
            >
              {/* Cabeçalho das colunas */}
              <div className="sticky top-0 z-10 border-b border-r border-border bg-muted/60 px-2 py-3 text-center text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Hora
              </div>
              {visibleProfessionals.map((col) => {
                const swatch =
                  PROFESSIONAL_COLOR_SWATCH_CLASSES[col.colorToken];
                const activeCount = visibleAppointments.filter(
                  (a) =>
                    a.professionalProfileId === col.professionalProfileId &&
                    a.status !== "cancelled",
                ).length;
                const isDropTarget =
                  dragState?.hasMoved &&
                  dragState.mode === "move" &&
                  dragState.previewProfId === col.professionalProfileId;

                return (
                  <div
                    key={col.professionalProfileId}
                    className={cn(
                      "sticky top-0 z-10 border-b border-r last:border-r-0 border-border px-3 py-2.5 transition-colors",
                      isDropTarget ? "bg-accent/55" : "bg-card",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={cn(
                            "h-2.5 w-2.5 shrink-0 rounded-full",
                            swatch.dot,
                          )}
                          aria-hidden="true"
                        />
                        <span className="truncate text-sm font-semibold text-foreground">
                          {col.displayName}
                        </span>
                      </div>
                      <Badge variant="outline" className="shrink-0">
                        {activeCount}
                      </Badge>
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 min-w-0">
                      {col.acceptsBookings === false ? (
                        <Badge variant="outline" className="shrink-0 text-[10px]">
                          Agenda inativa
                        </Badge>
                      ) : null}
                      <p className="truncate text-[11px] text-muted-foreground">
                        {col.dayOffReason
                          ? col.dayOffReason
                          : col.specialty ?? "Profissional"}
                      </p>
                    </div>
                  </div>
                );
              })}

              {/* Coluna de horários */}
              <div className="relative border-r border-border bg-muted/25">
                {timeTicks.map((minute) => {
                  const isHour = minute % 60 === 0;
                  return (
                    <div
                      key={minute}
                      style={{ height: `${SLOT_HEIGHT_PX}px` }}
                      className={cn(
                        "flex items-start justify-end pr-2 text-[11px] select-none",
                        isHour
                          ? "border-t border-border font-medium text-foreground"
                          : "border-t border-border/35 text-muted-foreground/60",
                      )}
                    >
                      {isHour ? (
                        <span
                          className={cn(
                            "bg-card/80 px-1 rounded-xs",
                            minute === board.gridStartMinute
                              ? "mt-0.5"
                              : "-mt-2",
                          )}
                        >
                          {formatMinutesToHHMM(minute)}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              {/* Colunas de cada profissional */}
              {visibleProfessionals.map((col) => {
                const colAppts = visibleAppointments.filter(
                  (a) => a.professionalProfileId === col.professionalProfileId,
                );
                const colOverlapLayout = layoutOverlappingIntervals(
                  colAppts.map((a) => {
                    const isResizing =
                      dragState?.hasMoved &&
                      dragState.mode === "resize" &&
                      dragState.appointment.id === a.id;
                    const effDur = isResizing
                      ? dragState.previewDuration
                      : a.durationMinutesSnapshot;
                    return {
                      id: a.id,
                      startMinute: a.startMinute,
                      endMinute: a.startMinute + effDur,
                    };
                  }),
                );
                const totalHeightPx = timeTicks.length * SLOT_HEIGHT_PX;
                const moveGhostHere =
                  dragState?.hasMoved &&
                  dragState.mode === "move" &&
                  dragState.previewProfId === col.professionalProfileId
                    ? dragState
                    : null;

                return (
                  <div
                    key={col.professionalProfileId}
                    ref={(el) => {
                      if (el) {
                        columnRefs.current.set(col.professionalProfileId, el);
                      } else {
                        columnRefs.current.delete(col.professionalProfileId);
                      }
                    }}
                    data-professional-column={col.professionalProfileId}
                    style={{ height: `${totalHeightPx}px` }}
                    className="relative border-r last:border-r-0 border-border bg-background/50"
                  >
                    {/* Fundo dos slots de 15 min */}
                    {timeTicks.map((minute) => {
                      const isHour = minute % 60 === 0;
                      const inWork = isRangeCoveredByIntervals(
                        col.workingIntervals,
                        minute,
                        minute + SLOT_STEP,
                      );
                      const inBlock = col.blockedIntervals.some(
                        (b) =>
                          minute < b.endMinute &&
                          minute + SLOT_STEP > b.startMinute,
                      );
                      const isClickable =
                        board.canManage &&
                        col.acceptsBookings !== false &&
                        inWork &&
                        !inBlock;

                      return (
                        <div
                          key={minute}
                          style={{ height: `${SLOT_HEIGHT_PX}px` }}
                          className={cn(
                            "relative transition-colors",
                            isHour
                              ? "border-t border-border"
                              : "border-t border-border/35",
                            !inWork && "bg-[#EFEBE6]",
                            inWork && !inBlock && "bg-card",
                            isClickable &&
                              !dragState?.hasMoved &&
                              "hover:bg-accent/35 cursor-pointer group",
                          )}
                          onClick={
                            isClickable
                              ? () => {
                                  if (suppressNextClickRef.current) return;
                                  openBookingSheet({
                                    professionalProfileId:
                                      col.professionalProfileId,
                                    startMinute: minute,
                                  });
                                }
                              : undefined
                          }
                          role={isClickable ? "button" : undefined}
                          tabIndex={isClickable ? 0 : undefined}
                          aria-label={
                            isClickable
                              ? `Agendar com ${col.displayName} às ${formatMinutesToHHMM(minute)}`
                              : undefined
                          }
                          onKeyDown={
                            isClickable
                              ? (e) => {
                                  if (e.key === "Enter" || e.key === " ") {
                                    e.preventDefault();
                                    openBookingSheet({
                                      professionalProfileId:
                                        col.professionalProfileId,
                                      startMinute: minute,
                                    });
                                  }
                                }
                              : undefined
                          }
                        >
                          {isClickable && !dragState?.hasMoved ? (
                            <span className="pointer-events-none hidden group-hover:inline-flex absolute right-1.5 top-0.5 text-[10px] font-medium text-primary">
                              + {formatMinutesToHHMM(minute)}
                            </span>
                          ) : null}
                        </div>
                      );
                    })}

                    {/* Camada de bloqueios pontuais */}
                    {col.blockedIntervals.map((blk, i) => {
                      const top =
                        (Math.max(blk.startMinute, board.gridStartMinute) -
                          board.gridStartMinute) *
                        PX_PER_MINUTE;
                      const height = Math.max(
                        22,
                        (Math.min(blk.endMinute, board.gridEndMinute) -
                          Math.max(blk.startMinute, board.gridStartMinute)) *
                          PX_PER_MINUTE,
                      );
                      return (
                        <div
                          key={`blk-${i}`}
                          style={{ top: `${top}px`, height: `${height}px` }}
                          className="pointer-events-none absolute inset-x-1 z-10 overflow-hidden rounded-[8px] border border-[#A7B5C4] bg-[#E6EBF0]/95 px-2 py-1 text-[11px] text-[#2F4154]"
                        >
                          <p className="font-semibold truncate">
                            Bloqueio · {formatMinutesToHHMM(blk.startMinute)}–
                            {formatMinutesToHHMM(blk.endMinute)}
                          </p>
                          {blk.reason ? (
                            <p className="truncate text-[10px]">{blk.reason}</p>
                          ) : null}
                        </div>
                      );
                    })}

                    {/* Ghost de destino durante Drag & Drop (mover) */}
                    {moveGhostHere ? (
                      <div
                        data-drop-ghost="true"
                        style={{
                          top: `${(moveGhostHere.previewStartMinute - board.gridStartMinute) * PX_PER_MINUTE}px`,
                          height: `${Math.max(38, moveGhostHere.previewDuration * PX_PER_MINUTE - 2)}px`,
                        }}
                        className={cn(
                          "pointer-events-none absolute inset-x-1 z-30 flex flex-col justify-between rounded-[8px] border-2 border-dashed px-2 py-1 text-left shadow-md",
                          dragPreviewStatus.valid
                            ? moveGhostHere.appointment.isSqueezeIn
                              ? "border-[#6B21A8] bg-[#F3E8FF]/95 text-[#581C87]"
                              : "border-[#185A3F] bg-[#D2EDDF]/90 text-[#0F3928]"
                            : "border-[#A62D32] bg-[#FDECEC]/95 text-[#7A1E22]",
                        )}
                      >
                        <div className="space-y-0.5">
                          <span
                            className={cn(
                              "inline-block rounded-xs px-1.5 py-0.25 text-[10px] font-semibold text-white",
                              dragPreviewStatus.valid
                                ? moveGhostHere.appointment.isSqueezeIn
                                  ? "bg-[#6B21A8]"
                                  : "bg-[#185A3F]"
                                : "bg-[#A62D32]",
                            )}
                          >
                            {dragPreviewStatus.valid
                              ? `${moveGhostHere.appointment.isSqueezeIn ? "Soltar Encaixe" : "Soltar em"} ${formatMinutesToHHMM(moveGhostHere.previewStartMinute)}–${formatMinutesToHHMM(moveGhostHere.previewStartMinute + moveGhostHere.previewDuration)}`
                              : `${dragPreviewStatus.reason ?? "Indisponível"} · ${formatMinutesToHHMM(moveGhostHere.previewStartMinute)}`}
                          </span>
                          <p className="truncate text-xs font-semibold">
                            {moveGhostHere.appointment.customerName}
                          </p>
                        </div>
                      </div>
                    ) : null}

                    {/* Camada de agendamentos com layout lado a lado (encaixes), Drag & Drop + Resize (=) */}
                    {colAppts.map((appt) => {
                      const isBeingMoved =
                        dragState?.hasMoved &&
                        dragState.mode === "move" &&
                        dragState.appointment.id === appt.id;
                      const isBeingResized =
                        dragState?.hasMoved &&
                        dragState.mode === "resize" &&
                        dragState.appointment.id === appt.id;

                      const effectiveDuration = isBeingResized
                        ? dragState.previewDuration
                        : appt.durationMinutesSnapshot;
                      const effectiveEndMinute =
                        appt.startMinute + effectiveDuration;

                      const clampedStart = Math.max(
                        appt.startMinute,
                        board.gridStartMinute,
                      );
                      const clampedEnd = Math.min(
                        effectiveEndMinute,
                        board.gridEndMinute,
                      );
                      const top =
                        (clampedStart - board.gridStartMinute) * PX_PER_MINUTE;
                      const height = Math.max(
                        40,
                        (clampedEnd - clampedStart) * PX_PER_MINUTE - 2,
                      );

                      const placement = colOverlapLayout.get(appt.id) ?? {
                        laneIndex: 0,
                        laneCount: 1,
                      };
                      const isSideBySide = placement.laneCount > 1;
                      const leftStyle = isSideBySide
                        ? `calc(${(placement.laneIndex / placement.laneCount) * 100}% + ${placement.laneIndex === 0 ? 3 : 1}px)`
                        : "4px";
                      const widthStyle = isSideBySide
                        ? `calc(${100 / placement.laneCount}% - ${placement.laneIndex === 0 || placement.laneIndex === placement.laneCount - 1 ? 4 : 2}px)`
                        : "calc(100% - 8px)";

                      const visual = getAppointmentCardVisual(
                        appt.status,
                        appt.bookingSource,
                      );
                      const dragBlockReason = rescheduleBlockReason(board,appt);
                      const canDragOrResize = !dragBlockReason;
                      const showLocked = !!dragBlockReason && board.canManage &&
                        (appt.status==="scheduled"||appt.status==="confirmed");
                      const isConfirmedOnBlue =
                        visual.isProfessionalHighlight &&
                        appt.status === "confirmed";
                      const badgeCount =
                        (visual.isProfessionalHighlight ? 1 : 0) +
                        (isConfirmedOnBlue ? 1 : 0) +
                        (appt.isSqueezeIn ? 1 : 0) +
                        (appt.isFirstVisit ? 1 : 0) + (appointmentPackageLabel(appt) ? 1 : 0);
                      const compactIconsOnly =
                        isSideBySide || badgeCount >= 3;
                      const hasCornerTags =
                        appt.isSqueezeIn || appt.isFirstVisit;
                      const showThirdLine = isSideBySide
                        ? hasCornerTags
                          ? height >= 94
                          : height >= 70
                        : canDragOrResize
                          ? height >= 70
                          : height >= 56;
                      const showBottomCornerTags =
                        hasCornerTags && height >= 70;
                      const showInlineTags =
                        hasCornerTags && !showBottomCornerTags;

                      return (
                        <div
                          key={appt.id}
                          data-appointment-card={appt.id}
                          data-lane-count={placement.laneCount}
                          data-lane-index={placement.laneIndex}
                          draggable={false}
                          onDragStart={(e) => e.preventDefault()}
                          onMouseEnter={(e) =>
                            scheduleHoverTooltip(appt, e.currentTarget)
                          }
                          onMouseLeave={clearHoverTooltip}
                          onFocus={(e) =>
                            scheduleHoverTooltip(appt, e.currentTarget)
                          }
                          onBlur={clearHoverTooltip}
                          aria-label={`${appt.customerName}${appt.isFirstVisit ? ", primeira vez no salão" : ""}${appt.isSqueezeIn ? ", encaixe" : ""}${appointmentPackageLabel(appt) ? ", " + appointmentPackageLabel(appt) : ""}, ${appt.serviceNameSnapshot}, ${formatMinutesToHHMM(appt.startMinute)} às ${formatMinutesToHHMM(effectiveEndMinute)}`}
                          role="button"
                          title={showLocked ? dragBlockReason ?? undefined : undefined}
                          tabIndex={0}
                          onPointerDown={
                            canDragOrResize
                              ? (e) => startCardInteraction(e, appt, "move")
                              : undefined
                          }
                          onClick={() => openAppointmentDetail(appt)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              openAppointmentDetail(appt);
                            }
                          }}
                          style={{
                            top: `${top}px`,
                            height: `${height}px`,
                            left: leftStyle,
                            width: widthStyle,
                          }}
                          className={cn(
                            "absolute z-20 flex flex-col justify-between overflow-hidden rounded-[8px] border border-l-4 pt-1 text-left shadow-xs transition-shadow hover:z-25 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring select-none",
                            isSideBySide ? "px-1.5" : "px-2",
                            canDragOrResize
                              ? "pb-3 touch-none cursor-grab active:cursor-grabbing"
                              : "pb-1 cursor-pointer",
                            visual.cardClass,
                            isBeingMoved && "opacity-35",
                            isBeingResized &&
                              (dragPreviewStatus.valid
                                ? "z-30 ring-2 ring-[#185A3F] shadow-md"
                                : "z-30 ring-2 ring-[#A62D32] shadow-md"),
                          )}
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center justify-between gap-1">
                              <span
                                className={cn(
                                  "inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap tabular-nums font-semibold leading-tight",
                                  isSideBySide ? "text-[10px]" : "text-[11px]",
                                  visual.timeClass,
                                )}
                              >
                                {canDragOrResize && !isSideBySide ? (
                                  <GripVertical
                                    className="h-3 w-3 shrink-0 opacity-55"
                                    aria-hidden="true"
                                  />
                                ) : null}
                                {isSideBySide
                                  ? formatMinutesToHHMM(appt.startMinute)
                                  : `${formatMinutesToHHMM(appt.startMinute)}–${formatMinutesToHHMM(effectiveEndMinute)}`}
                              </span>

                              <div className="flex min-w-0 items-center gap-0.5">
                                {isConfirmedOnBlue ? (
                                  <span
                                    data-confirmed-badge={appt.id}
                                    className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#145339] text-white"
                                  >
                                    <Check
                                      className="h-2.5 w-2.5"
                                      aria-hidden="true"
                                    />
                                    <span className="sr-only">Confirmado</span>
                                  </span>
                                ) : null}

                                <span
                                  className={cn(
                                    "inline-flex min-w-0 items-center gap-0.5 truncate rounded-full text-[10px] font-semibold leading-tight",
                                    compactIconsOnly &&
                                      (visual.isProfessionalHighlight ||
                                        appt.status === "confirmed" ||
                                        appt.status === "no_show")
                                      ? "h-4 w-4 justify-center px-0"
                                      : "px-1.5 py-0.25",
                                    visual.pillClass,
                                  )}
                                >
                                  {visual.isProfessionalHighlight ? (
                                    <Smartphone
                                      className="h-2.5 w-2.5 shrink-0"
                                      aria-hidden="true"
                                    />
                                  ) : appt.status === "confirmed" ? (
                                    <Check
                                      className="h-2.5 w-2.5 shrink-0"
                                      aria-hidden="true"
                                    />
                                  ) : appt.status === "no_show" ? (
                                    <AlertTriangle
                                      className="h-2.5 w-2.5 shrink-0"
                                      aria-hidden="true"
                                    />
                                  ) : null}
                                  {!compactIconsOnly ? (
                                    <span className="truncate">
                                      {visual.isProfessionalHighlight
                                        ? "Prof."
                                        : appt.status === "confirmed"
                                          ? "Conf."
                                          : APPOINTMENT_STATUS_LABELS[
                                              appt.status
                                            ]}
                                    </span>
                                  ) : !visual.isProfessionalHighlight &&
                                    appt.status !== "confirmed" &&
                                    appt.status !== "no_show" ? (
                                    <span className="truncate text-[9px]">
                                      {appt.status === "scheduled"
                                        ? "Aberto"
                                        : APPOINTMENT_STATUS_LABELS[
                                            appt.status
                                          ]}
                                    </span>
                                  ) : null}
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center justify-between gap-1 min-w-0">
                              <p
                                className={cn(
                                  "truncate font-semibold leading-tight",
                                  isSideBySide ? "text-[11px]" : "text-xs",
                                  visual.textClass,
                                )}
                              >
                                {appt.customerName}
                              </p>
                              {showLocked ? <span title={dragBlockReason ?? undefined} aria-label={dragBlockReason ?? "Remarcação bloqueada"} className="shrink-0"><LockKeyhole className="h-3.5 w-3.5" aria-hidden="true" /></span> : null}
                              <AppointmentPackageBadge appt={appt} compact={isSideBySide} />
                              {showInlineTags ? (
                                <div className="flex shrink-0 items-center gap-0.5">
                                  {appt.isSqueezeIn ? (
                                    <span
                                      data-squeeze-badge={appt.id}
                                      className="pointer-events-none inline-flex items-center gap-0.5 rounded-full border border-[#C084FC] bg-[#F3E8FF] px-1 py-0.25 text-[9.5px] font-bold leading-tight text-[#6B21A8]"
                                    >
                                      <Zap
                                        className="h-2.5 w-2.5 shrink-0 fill-current"
                                        aria-hidden="true"
                                      />
                                      {!compactIconsOnly ? "Enc." : null}
                                    </span>
                                  ) : null}
                                  {appt.isFirstVisit ? (
                                    <span
                                      data-first-visit-badge={appt.id}
                                      className="pointer-events-none inline-flex items-center gap-0.5 rounded-full border border-[#F59E0B] bg-[#FEF3C7] px-1 py-0.25 text-[9.5px] font-bold leading-tight text-[#92400E]"
                                    >
                                      <Star
                                        className="h-2.5 w-2.5 shrink-0 fill-current"
                                        aria-hidden="true"
                                      />
                                      {!compactIconsOnly ? "1ª vez" : null}
                                    </span>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>

                            {showThirdLine ? (
                              <p
                                className={cn(
                                  "truncate leading-tight",
                                  isSideBySide ? "text-[10px]" : "text-[11px]",
                                  visual.subTextClass,
                                  showBottomCornerTags &&
                                    !isSideBySide &&
                                    (appt.isSqueezeIn && appt.isFirstVisit
                                      ? compactIconsOnly
                                        ? "pr-11"
                                        : "pr-28"
                                      : "pr-16"),
                                )}
                              >
                                {appt.serviceNameSnapshot}
                                {!isSideBySide
                                  ? ` · ${effectiveDuration} min`
                                  : ""}
                              </p>
                            ) : null}
                          </div>

                          {/* Selos acumuláveis (Encaixe / 1ª vez) no canto inferior direito do cartão */}
                          {showBottomCornerTags ? (
                            <div
                              className={cn(
                                "pointer-events-none absolute right-1.5 flex items-center gap-1",
                                canDragOrResize ? "bottom-3.5" : "bottom-1.5",
                              )}
                            >
                              {appt.isSqueezeIn ? (
                                <span
                                  data-squeeze-badge={appt.id}
                                  className="inline-flex items-center gap-0.5 rounded-full border border-[#C084FC] bg-[#F3E8FF] px-1.5 py-0.5 text-[9.5px] font-bold leading-none text-[#6B21A8] shadow-2xs"
                                >
                                  <Zap
                                    className="h-2.5 w-2.5 shrink-0 fill-current"
                                    aria-hidden="true"
                                  />
                                  {compactIconsOnly ? null : "Encaixe"}
                                </span>
                              ) : null}
                              {appt.isFirstVisit ? (
                                <span
                                  data-first-visit-badge={appt.id}
                                  className="inline-flex items-center gap-0.5 rounded-full border border-[#F59E0B] bg-[#FEF3C7] px-1.5 py-0.5 text-[9.5px] font-bold leading-none text-[#92400E] shadow-2xs"
                                >
                                  <Star
                                    className="h-2.5 w-2.5 shrink-0 fill-current"
                                    aria-hidden="true"
                                  />
                                  {compactIconsOnly ? null : "1ª vez"}
                                </span>
                              ) : null}
                            </div>
                          ) : null}

                          {/* Alça inferior (=) para estender/reduzir duração arrastando */}
                          {canDragOrResize ? (
                            <div
                              data-resize-handle={appt.id}
                              role="separator"
                              aria-orientation="horizontal"
                              aria-label={`Arrastar borda inferior para ajustar duração de ${appt.customerName}`}
                              title="Arraste para aumentar ou diminuir a duração"
                              onPointerDown={(e) =>
                                startCardInteraction(e, appt, "resize")
                              }
                              onClick={(e) => e.stopPropagation()}
                              className="group/resize absolute inset-x-0 bottom-0 flex h-3.5 items-center justify-center cursor-ns-resize hover:bg-foreground/10"
                            >
                              <div className="flex flex-col gap-[2px]">
                                <span
                                  className={cn(
                                    "block h-[1.5px] w-5 rounded-full transition-colors",
                                    visual.handleClass,
                                  )}
                                />
                                <span
                                  className={cn(
                                    "block h-[1.5px] w-5 rounded-full transition-colors",
                                    visual.handleClass,
                                  )}
                                />
                              </div>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>

          {/* VISUALIZAÇÃO MOBILE (< lg): ABAS POR PROFISSIONAL + LISTA LIMPA */}
          <div className="lg:hidden space-y-4">
            {visibleProfessionals.length > 1 ? (
              <div className="flex flex-wrap gap-1.5">
                {visibleProfessionals.map((p) => {
                  const swatch = PROFESSIONAL_COLOR_SWATCH_CLASSES[p.colorToken];
                  const selected =
                    activeMobileProf?.professionalProfileId ===
                    p.professionalProfileId;
                  return (
                    <button
                      key={p.professionalProfileId}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setMobileProfId(p.professionalProfileId)}
                      className={cn(
                        "inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-medium cursor-pointer",
                        selected
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-card text-foreground",
                      )}
                    >
                      <span
                        className={cn("h-2 w-2 rounded-full", swatch.dot)}
                        aria-hidden="true"
                      />
                      <span>{p.displayName}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            {activeMobileProf ? (
              <Card>
                <CardContent className="p-4 space-y-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-semibold text-foreground">
                        {activeMobileProf.displayName}
                      </h2>
                      {activeMobileProf.acceptsBookings === false ? (
                        <Badge variant="outline">Agenda inativa</Badge>
                      ) : null}
                    </div>
                    {activeMobileProf.dayOffReason ? (
                      <Badge variant="warning">
                        {activeMobileProf.dayOffReason}
                      </Badge>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        Expediente:{" "}
                        {activeMobileProf.workingIntervals
                          .map(
                            (w) =>
                              `${formatMinutesToHHMM(w.startMinute)}–${formatMinutesToHHMM(w.endMinute)}`,
                          )
                          .join(" e ")}
                      </p>
                    )}
                  </div>

                  {activeMobileProf.blockedIntervals.length > 0 ? (
                    <div className="space-y-1.5">
                      {activeMobileProf.blockedIntervals.map((b, idx) => (
                        <div
                          key={idx}
                          className="rounded-[8px] border border-[#A7B5C4] bg-[#E6EBF0] px-3 py-2 text-xs text-[#2F4154]"
                        >
                          Bloqueio: {formatMinutesToHHMM(b.startMinute)}–
                          {formatMinutesToHHMM(b.endMinute)}
                          {b.reason ? ` · ${b.reason}` : ""}
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {/* Agendamentos do dia para este profissional */}
                  <div className="space-y-2">
                    <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Atendimentos do dia
                    </p>
                    {visibleAppointments.filter(
                      (a) =>
                        a.professionalProfileId ===
                        activeMobileProf.professionalProfileId,
                    ).length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        Nenhum atendimento marcado para este profissional nesta
                        data.
                      </p>
                    ) : (
                      visibleAppointments
                        .filter(
                          (a) =>
                            a.professionalProfileId ===
                            activeMobileProf.professionalProfileId,
                        )
                        .map((appt) => {
                          const visual = getAppointmentCardVisual(
                            appt.status,
                            appt.bookingSource,
                          );
                          return (
                            <button
                              key={appt.id}
                              type="button"
                              onClick={() => openAppointmentDetail(appt)}
                              className={cn(
                                "w-full rounded-[10px] border border-l-4 p-3 text-left space-y-1 cursor-pointer",
                                visual.cardClass,
                              )}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span
                                  className={cn(
                                    "text-sm font-semibold",
                                    visual.timeClass,
                                  )}
                                >
                                  {formatMinutesToHHMM(appt.startMinute)}–
                                  {formatMinutesToHHMM(appt.endMinute)}
                                </span>
                                <div className="flex flex-wrap items-center gap-1">
                                  {board.canManage && (appt.status==="scheduled"||appt.status==="confirmed") && rescheduleBlockReason(board,appt) ?
                                    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground" title={rescheduleBlockReason(board,appt)??undefined}><LockKeyhole className="h-3.5 w-3.5" aria-hidden="true"/> Protegido</span> : null}
                                  <AppointmentPackageBadge appt={appt}/>
                                  {appt.isSqueezeIn ? (
                                    <span
                                      data-squeeze-badge={appt.id}
                                      className="inline-flex items-center gap-0.5 rounded-full border border-[#C084FC] bg-[#F3E8FF] px-2 py-0.5 text-[11px] font-bold text-[#6B21A8]"
                                    >
                                      <Zap
                                        className="h-3 w-3 fill-current"
                                        aria-hidden="true"
                                      />
                                      Encaixe
                                    </span>
                                  ) : null}
                                  {appt.isFirstVisit ? (
                                    <span
                                      data-first-visit-badge={appt.id}
                                      className="inline-flex items-center gap-0.5 rounded-full border border-[#F59E0B] bg-[#FEF3C7] px-2 py-0.5 text-[11px] font-bold text-[#92400E]"
                                    >
                                      <Star
                                        className="h-3 w-3 fill-current"
                                        aria-hidden="true"
                                      />
                                      1ª vez
                                    </span>
                                  ) : null}
                                  {visual.isProfessionalHighlight &&
                                  appt.status === "confirmed" ? (
                                    <span
                                      data-confirmed-badge={appt.id}
                                      className="inline-flex items-center gap-0.5 rounded-full bg-[#145339] px-2 py-0.5 text-[11px] font-semibold text-white"
                                    >
                                      <Check
                                        className="h-3 w-3"
                                        aria-hidden="true"
                                      />
                                      Confirmado
                                    </span>
                                  ) : null}
                                  <span
                                    className={cn(
                                      "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold",
                                      visual.pillClass,
                                    )}
                                  >
                                    {visual.isProfessionalHighlight ? (
                                      <Smartphone
                                        className="h-3 w-3"
                                        aria-hidden="true"
                                      />
                                    ) : appt.status === "confirmed" ? (
                                      <Check
                                        className="h-3 w-3"
                                        aria-hidden="true"
                                      />
                                    ) : null}
                                    {visual.isProfessionalHighlight
                                      ? "Via Profissional"
                                      : APPOINTMENT_STATUS_LABELS[appt.status]}
                                  </span>
                                </div>
                              </div>
                              <p
                                className={cn(
                                  "text-sm font-medium",
                                  visual.textClass,
                                )}
                              >
                                {appt.customerName}
                              </p>
                              <p
                                className={cn("text-xs", visual.subTextClass)}
                              >
                                {appt.serviceNameSnapshot} ·{" "}
                                {appt.durationMinutesSnapshot} min ·{" "}
                                {formatPriceCentsPtBr(appt.priceCentsSnapshot)}
                              </p>
                            </button>
                          );
                        })
                    )}
                  </div>

                  {/* Atalhos de horários livres no mobile */}
                  {board.canManage &&
                  activeMobileProf.acceptsBookings !== false &&
                  activeMobileFreeStarts.length > 0 ? (
                    <div className="space-y-2 border-t border-border pt-3">
                      <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Horários livres para agendar
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {activeMobileFreeStarts.slice(0, 12).map((min) => (
                          <Button
                            key={min}
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              openBookingSheet({
                                professionalProfileId:
                                  activeMobileProf.professionalProfileId,
                                startMinute: min,
                              })
                            }
                          >
                            + {formatMinutesToHHMM(min)}
                          </Button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            ) : null}
          </div>
        </>
      )}

      {/* SHEET: NOVO AGENDAMENTO / ENCAIXE */}
      <Sheet
        open={bookingOpen}
        onOpenChange={setBookingOpen}
        side="right"
        size="md"
        title={bookingIsSqueezeIn ? "Novo encaixe" : "Novo agendamento"}
        description={
          bookingIsSqueezeIn
            ? "Modo Encaixe ativo: permite agendar mesmo sobrepondo outro atendimento ou pausa na coluna da profissional."
            : "Selecione cliente, serviço, profissional habilitado e um horário livre. Nenhum envio externo de mensagem ocorre nesta etapa."
        }
      >
        <div className="space-y-4">
          {bookingIsSqueezeIn ? (
            <div className="flex items-start gap-2 rounded-[10px] border border-[#C084FC] bg-[#F3E8FF] px-3 py-2.5 text-xs text-[#581C87]">
              <Zap
                className="mt-0.5 h-4 w-4 shrink-0 fill-current text-[#6B21A8]"
                aria-hidden="true"
              />
              <p>
                <strong>Encaixe ativado:</strong> este atendimento exibirá o
                selo <strong>Encaixe</strong> e ficará lado a lado na coluna se
                houver sobreposição.
              </p>
            </div>
          ) : null}

          {bookingError ? (
            <Alert variant="warning" title="Horário ou dados inválidos">
              <div className="space-y-2">
                <p>{bookingError}</p>
                {conflictSuggestions.length > 0 ? (
                  <div className="space-y-1">
                    <p className="text-xs font-semibold">
                      Horários livres sugeridos nesta data:
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {conflictSuggestions.map((min) => (
                        <Button
                          key={min}
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setBookingTime(formatMinutesToHHMM(min));
                            setBookingError(null);
                            setBookingIsConflict(false);
                            setConflictSuggestions([]);
                          }}
                        >
                          Usar {formatMinutesToHHMM(min)}
                        </Button>
                      ))}
                    </div>
                  </div>
                ) : null}
                {bookingIsConflict && !bookingIsSqueezeIn ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    className="border-[#C084FC] bg-[#F3E8FF] text-[#6B21A8] hover:bg-[#E9D5FF]"
                    onClick={() => {
                      setBookingIsSqueezeIn(true);
                      handleSubmitBooking(true);
                    }}
                  >
                    <Zap
                      className="h-3.5 w-3.5 fill-current"
                      aria-hidden="true"
                    />
                    Agendar mesmo assim como Encaixe
                  </Button>
                ) : null}
              </div>
            </Alert>
          ) : null}

          {/* Passo 1: Cliente (padrão) ou Profissional (consumo interno) */}
          <div className="rounded-[10px] border border-border bg-muted/35 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-foreground">
                1. {bookingKind === "customer" ? "Cliente" : "Profissional consumidor"}
              </span>
              <div
                className="inline-flex rounded-[8px] border border-border bg-card p-0.5 text-xs font-medium"
                role="radiogroup"
                aria-label="Tipo de consumidor do agendamento"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={bookingKind === "customer"}
                  onClick={() => {
                    setBookingKind("customer");
                    setSelectedConsumerProfId("");
                    setBookingError(null);
                  }}
                  className={cn(
                    "min-h-8 rounded-[6px] px-2.5 transition-colors cursor-pointer",
                    bookingKind === "customer"
                      ? "bg-primary text-primary-foreground"
                      : "text-foreground hover:bg-muted",
                  )}
                >
                  Cliente
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={bookingKind === "professional_consumption"}
                  onClick={() => {
                    setBookingKind("professional_consumption");
                    setSelectedCustomer(null);
                    setQuickCreateOpen(false);
                    setBookingError(null);
                  }}
                  className={cn(
                    "min-h-8 rounded-[6px] px-2.5 transition-colors cursor-pointer",
                    bookingKind === "professional_consumption"
                      ? "bg-primary text-primary-foreground"
                      : "text-foreground hover:bg-muted",
                  )}
                >
                  Profissional
                </button>
              </div>
              {bookingKind === "customer" ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setQuickCreateOpen((v) => !v);
                    setQuickCreateError(null);
                    setQuickDupMatches([]);
                  }}
                >
                  <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  {quickCreateOpen ? "Voltar para busca" : "Cadastro rápido"}
                </Button>
              ) : null}
            </div>

            {bookingKind === "professional_consumption" ? (
              <Field
                label="Profissional ativo da unidade"
                htmlFor={consumerProfBookingId}
                required
                hint="Consumo interno sem duplicar pessoa/cliente. O executor deve ser outro profissional."
              >
                <select
                  id={consumerProfBookingId}
                  value={selectedConsumerProfId}
                  onChange={(e) => {
                    setSelectedConsumerProfId(e.target.value);
                    setBookingError(null);
                  }}
                  className={selectClassName}
                >
                  <option value="">Selecione o profissional consumidor...</option>
                  {board.activeUnitProfessionals.map((p) => (
                    <option
                      key={p.professionalProfileId}
                      value={p.professionalProfileId}
                      disabled={
                        p.professionalProfileId === selectedBookingProfId
                      }
                    >
                      {p.displayName}
                      {p.professionalProfileId === selectedBookingProfId
                        ? " (executor selecionado)"
                        : p.specialty
                          ? ` · ${p.specialty}`
                          : ""}
                    </option>
                  ))}
                </select>
              </Field>
            ) : selectedCustomer && !quickCreateOpen ? (
              <div className="flex items-center justify-between gap-2 rounded-[8px] border border-success-border bg-success-surface px-3 py-2 text-xs">
                <div className="min-w-0">
                  <p className="font-semibold text-foreground truncate">
                    {selectedCustomer.fullName}
                  </p>
                  <p className="text-muted-foreground">
                    {selectedCustomer.phoneDisplay}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setSelectedCustomer(null);
                    void loadCustomers("");
                  }}
                >
                  Trocar
                </Button>
              </div>
            ) : quickCreateOpen ? (
              <div className="space-y-3">
                {quickCreateError ? (
                  <Alert variant="destructive">{quickCreateError}</Alert>
                ) : null}

                {quickDupMatches.length > 0 ? (
                  <Alert
                    variant="warning"
                    title="Possível cliente já cadastrado"
                  >
                    <div className="space-y-2">
                      {quickDupMatches.map((m) => (
                        <div
                          key={m.id}
                          className="flex items-center justify-between gap-2 rounded-[6px] bg-card p-2 text-xs"
                        >
                          <span className="truncate font-medium text-foreground">
                            {m.fullName} ({m.phoneDisplay})
                          </span>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setSelectedCustomer({
                                id: m.id,
                                fullName: m.fullName,
                                phoneDisplay: m.phoneDisplay,
                              });
                              setQuickCreateOpen(false);
                              setQuickDupMatches([]);
                            }}
                          >
                            Usar este
                          </Button>
                        </div>
                      ))}
                      <Button
                        variant="primary"
                        size="sm"
                        className="w-full"
                        disabled={quickCreateLoading}
                        onClick={() => void handleQuickCreateCustomer(true)}
                      >
                        Cadastrar mesmo assim
                      </Button>
                    </div>
                  </Alert>
                ) : null}

                <Field label="Nome completo" htmlFor={quickNameId} required>
                  <Input
                    id={quickNameId}
                    type="text"
                    autoComplete="name"
                    placeholder="Ex.: Juliana Peixoto"
                    value={quickName}
                    onChange={(e) => setQuickName(e.target.value)}
                    disabled={quickCreateLoading}
                  />
                </Field>
                <Field
                  label="Celular / WhatsApp"
                  htmlFor={quickPhoneId}
                  required
                >
                  <Input
                    id={quickPhoneId}
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    placeholder="(65) 99900-1234"
                    value={quickPhone}
                    onChange={(e) => setQuickPhone(e.target.value)}
                    disabled={quickCreateLoading}
                  />
                </Field>
                <Button
                  variant="secondary"
                  size="sm"
                  className="w-full"
                  disabled={
                    quickCreateLoading ||
                    !quickName.trim() ||
                    !quickPhone.trim()
                  }
                  onClick={() => void handleQuickCreateCustomer(false)}
                >
                  {quickCreateLoading
                    ? "Cadastrando..."
                    : "Salvar cliente e continuar agendamento"}
                </Button>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="relative">
                  <label htmlFor={custSearchId} className="sr-only">
                    Buscar cliente
                  </label>
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Input
                    id={custSearchId}
                    type="search"
                    autoComplete="off"
                    placeholder="Buscar por nome ou celular..."
                    value={customerQuery}
                    onChange={(e) => {
                      setCustomerQuery(e.target.value);
                      void loadCustomers(e.target.value);
                    }}
                    className="pl-9 min-h-10"
                  />
                </div>

                {searchingCustomers ? (
                  <p className="text-xs text-muted-foreground">Buscando...</p>
                ) : customerResults.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Nenhum cliente encontrado. Use &ldquo;Cadastro rápido&rdquo;
                    acima.
                  </p>
                ) : (
                  <ul className="max-h-36 overflow-y-auto divide-y divide-border rounded-[8px] border border-border bg-card">
                    {customerResults.map((c) => (
                      <li key={c.id}>
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedCustomer({
                              id: c.id,
                              fullName: c.fullName,
                              phoneDisplay: c.phoneDisplay,
                            })
                          }
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-muted cursor-pointer"
                        >
                          <span className="font-medium text-foreground truncate">
                            {c.fullName}
                          </span>
                          <span className="shrink-0 text-muted-foreground">
                            {c.phoneDisplay}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>

          {/* Passo 2 e 3: Serviço e Profissional */}
          <div className="space-y-3">
            <Field label="Pesquisar serviço" htmlFor={svcFilterId}>
              <Input
                id={svcFilterId}
                type="search"
                autoComplete="off"
                placeholder="Filtrar serviços (ex.: escova, corte, manicure)..."
                value={serviceQuery}
                onChange={(e) => setServiceQuery(e.target.value)}
              />
            </Field>

            <Field label="2. Serviço" htmlFor={svcSelectId} required>
              <select
                id={svcSelectId}
                value={selectedServiceId}
                onChange={(e) => handleServiceChange(e.target.value)}
                className={selectClassName}
              >
                {filteredServices.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} · {s.durationMinutes} min ·{" "}
                    {formatPriceCentsPtBr(s.priceCents)}
                  </option>
                ))}
              </select>
            </Field>

            <Field
              label="3. Profissional habilitado"
              htmlFor={profSelectId}
              required
            >
              <select
                id={profSelectId}
                value={selectedBookingProfId}
                onChange={(e) => {
                  setSelectedBookingProfId(e.target.value);
                  setBookingError(null);
                  setConflictSuggestions([]);
                }}
                className={selectClassName}
              >
                {(currentService?.enabledProfessionals ?? []).map((p) => (
                  <option
                    key={p.professionalProfileId}
                    value={p.professionalProfileId}
                    disabled={
                      bookingKind === "professional_consumption" &&
                      p.professionalProfileId === selectedConsumerProfId
                    }
                  >
                    {p.displayName} ({p.effectiveDurationMinutes} min ·{" "}
                    {formatPriceCentsPtBr(p.effectivePriceCents)})
                    {bookingKind === "professional_consumption" &&
                    p.professionalProfileId === selectedConsumerProfId
                      ? " · consumidor selecionado"
                      : ""}
                  </option>
                ))}
              </select>
            </Field>

            {selectedServiceProfMeta ? (
              <div className="flex flex-wrap items-center gap-2 rounded-[8px] border border-border bg-muted/40 px-3 py-2 text-xs">
                <span>
                  Duração válida:{" "}
                  <strong>
                    {selectedServiceProfMeta.effectiveDurationMinutes} min
                  </strong>
                </span>
                <span>·</span>
                <span>
                  Preço de referência:{" "}
                  <strong>
                    {formatPriceCentsPtBr(
                      selectedServiceProfMeta.effectivePriceCents,
                    )}
                  </strong>
                </span>
              </div>
            ) : null}
          </div>

          {/* Passo 4: Data, horário e origem */}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="4. Data" htmlFor={bookDateId} required>
              <Input
                id={bookDateId}
                type="date"
                autoComplete="off"
                value={bookingDate}
                onChange={(e) => {
                  setBookingDate(e.target.value);
                  setBookingError(null);
                  setConflictSuggestions([]);
                }}
              />
            </Field>
            <Field label="Horário de início" htmlFor={bookTimeId} required>
              <Input
                id={bookTimeId}
                type="time"
                autoComplete="off"
                value={bookingTime}
                onChange={(e) => setBookingTime(e.target.value)}
              />
            </Field>
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">
              Horários livres sugeridos para este serviço:
            </p>
            {loadingSlots ? (
              <p className="text-xs text-muted-foreground">
                Calculando disponibilidade...
              </p>
            ) : suggestedSlots?.availableStartMinutes.length ? (
              <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                {suggestedSlots.availableStartMinutes.map((min) => {
                  const hhmm = formatMinutesToHHMM(min);
                  const active = bookingTime === hhmm;
                  return (
                    <button
                      key={min}
                      type="button"
                      onClick={() => setBookingTime(hhmm)}
                      className={cn(
                        "min-h-8 rounded-[8px] border px-2.5 text-xs font-medium cursor-pointer",
                        active
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-card text-foreground hover:bg-muted",
                      )}
                    >
                      {hhmm}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-warning">
                {suggestedSlots?.unavailableReason ??
                  "Sem horários livres nesta data para o serviço/profissional selecionados."}
              </p>
            )}
          </div>

          <Field
            label="Origem do agendamento"
            htmlFor={bookSourceId}
            hint="Agendamentos vindos do profissional aparecem em azul na agenda para atenção da recepção."
          >
            <select
              id={bookSourceId}
              value={bookingSource}
              onChange={(e) =>
                setBookingSource(e.target.value as BookingSource)
              }
              className={selectClassName}
            >
              <option value="reception">Recepção</option>
              <option value="professional">
                Profissional (App / solicitação)
              </option>
              <option value="online">Agendamento online</option>
            </select>
          </Field>

          <label className="flex items-start gap-2.5 rounded-[10px] border border-border bg-muted/35 p-3 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={bookingIsSqueezeIn}
              onChange={(e) => setBookingIsSqueezeIn(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[#6B21A8]"
            />
            <span className="space-y-0.5">
              <span className="flex items-center gap-1 font-semibold text-foreground">
                <Zap
                  className="h-3.5 w-3.5 text-[#6B21A8] fill-current"
                  aria-hidden="true"
                />
                Marcar como Encaixe
              </span>
              <span className="block text-muted-foreground">
                Permite encaixar neste horário mesmo havendo outro cliente ou
                pausa (exibição lado a lado na coluna).
              </span>
            </span>
          </label>

          <Field
            label="Observações do atendimento (opcional)"
            htmlFor={bookNotesId}
          >
            <textarea
              id={bookNotesId}
              rows={2}
              autoComplete="off"
              placeholder="Ex.: Cliente pediu escova modelada nas pontas."
              value={bookingNotes}
              onChange={(e) => setBookingNotes(e.target.value)}
              className="flex min-h-16 w-full rounded-[10px] border border-input bg-card px-3 py-2 text-base md:text-sm text-foreground"
            />
          </Field>

          <Button
            variant="primary"
            size="lg"
            className="w-full"
            disabled={pending}
            onClick={() => handleSubmitBooking()}
          >
            {pending
              ? "Salvando..."
              : bookingIsSqueezeIn
                ? "Confirmar encaixe"
                : "Confirmar agendamento"}
          </Button>
        </div>
      </Sheet>

      {/* SHEET: DETALHES, STATUS, REMARCAÇÃO / DURAÇÃO E CANCELAMENTO */}
      <Sheet
        open={activeAppointment !== null}
        onOpenChange={(open) => {
          if (!open) setActiveAppointment(null);
        }}
        side="center"
        size="lg"
        title="Atendimento"
        description={
          activeAppointment
            ? `${formatIsoDateBr(activeAppointment.dateIso)} · ${formatMinutesToHHMM(activeAppointment.startMinute)}–${formatMinutesToHHMM(activeAppointment.endMinute)}`
            : undefined
        }
      >
        {activeAppointment ? (
          <div className="space-y-4">
            {detailError ? (
              <Alert variant="warning">
                <div className="space-y-2">
                  <p>{detailError}</p>
                  {detailConflictSuggestions.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {detailConflictSuggestions.map((min) => (
                        <Button
                          key={min}
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setReschedTimeVal(formatMinutesToHHMM(min));
                            setDetailError(null);
                            setDetailConflictSuggestions([]);
                          }}
                        >
                          Usar {formatMinutesToHHMM(min)}
                        </Button>
                      ))}
                    </div>
                  ) : null}
                </div>
              </Alert>
            ) : null}

            <div className="rounded-[10px] border border-border bg-muted/35 p-3.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {activeAppointment.status === "confirmed" ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#145339] px-2.5 py-0.5 text-xs font-semibold text-white">
                      <Check className="h-3 w-3" aria-hidden="true" />
                      Confirmado pela recepção
                    </span>
                  ) : (
                    <Badge
                      variant={statusBadgeVariant(activeAppointment.status)}
                    >
                      {APPOINTMENT_STATUS_LABELS[activeAppointment.status]}
                    </Badge>
                  )}
                  {activeAppointment.isSqueezeIn ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-[#C084FC] bg-[#F3E8FF] px-2.5 py-0.5 text-xs font-semibold text-[#6B21A8]">
                      <Zap
                        className="h-3 w-3 fill-current"
                        aria-hidden="true"
                      />
                      Encaixe
                    </span>
                  ) : null}
                  {activeAppointment.isFirstVisit ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-[#F59E0B] bg-[#FEF3C7] px-2.5 py-0.5 text-xs font-semibold text-[#92400E]">
                      <Star
                        className="h-3 w-3 fill-current"
                        aria-hidden="true"
                      />
                      1ª vez no salão
                    </span>
                  ) : null}
                  <AppointmentPackageBadge appt={activeAppointment}/>
                  {activeAppointment.bookingSource === "professional" ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#1D63B8] px-2.5 py-0.5 text-xs font-medium text-white">
                      <Smartphone className="h-3 w-3" aria-hidden="true" />
                      {BOOKING_SOURCE_LABELS.professional}
                    </span>
                  ) : (
                    <Badge variant="outline">
                      <Monitor className="h-3 w-3" aria-hidden="true" />
                      {BOOKING_SOURCE_LABELS[activeAppointment.bookingSource]}
                    </Badge>
                  )}
                </div>
                <span className="text-[11px] text-muted-foreground">
                  Versão {activeAppointment.version}
                </span>
              </div>

              <div>
                <p className="text-base font-semibold text-foreground">
                  {activeAppointment.customerName}
                </p>
                {activeAppointment.customerPhoneDisplay ? (
                  <p className="text-xs text-muted-foreground">
                    {activeAppointment.customerPhoneDisplay}
                  </p>
                ) : null}
              </div>

              <div className="border-t border-border/70 pt-2 text-xs space-y-1">
                <p className="font-medium text-foreground">
                  {activeAppointment.serviceNameSnapshot}
                </p>
                <p className="text-muted-foreground">
                  Profissional: {activeAppointment.professionalDisplayName}
                </p>
                <p className="text-muted-foreground">
                  Duração:{" "}
                  <strong>
                    {activeAppointment.durationMinutesSnapshot} min
                  </strong>{" "}
                  · Preço registrado:{" "}
                  <strong>
                    {formatPriceCentsPtBr(activeAppointment.priceCentsSnapshot)}
                  </strong>
                </p>
                {activeAppointment.notes ? (
                  <p className="text-foreground/90 pt-1">
                    Obs.: {activeAppointment.notes}
                  </p>
                ) : null}
                {activeAppointment.isLegacyImport &&
                ((activeAppointment.legacyExceptionFlags?.length ?? 0) > 0 ||
                  activeAppointment.legacyCommandCode ||
                  activeAppointment.legacyPackageRef) ? (
                  <details data-legacy-audit-panel="true" className="mt-1 text-[11px] text-muted-foreground">
                    <summary className="cursor-pointer">Referência AppBeleza {activeAppointment.legacyCommandCode ? `#${activeAppointment.legacyCommandCode}` : ""}</summary>
                    {activeAppointment.legacyCommandCode ? (
                      <p className="text-[11px] text-muted-foreground">
                        Comanda associada no legado:{" "}
                        <strong>#{activeAppointment.legacyCommandCode}</strong>
                        {activeAppointment.legacyCommandItemId
                          ? ` (item ${activeAppointment.legacyCommandItemId})`
                          : ""}
                      </p>
                    ) : null}
                    {activeAppointment.legacyPackageRef ? (
                      <p className="text-[11px] text-muted-foreground">
                        Referência de pacote:{" "}
                        <strong>{activeAppointment.legacyPackageRef}</strong>
                      </p>
                    ) : null}
                    {(activeAppointment.legacyExceptionFlags?.length ?? 0) >
                    0 ? (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {activeAppointment.legacyExceptionFlags!.map((flag) => (
                          <Badge key={flag} variant="outline">
                            {LEGACY_EXCEPTION_FLAG_LABELS[flag] ?? flag}
                          </Badge>
                        ))}
                      </div>
                    ) : null}
                  </details>
                ) : null}
                {activeAppointment.cancellationReason ? (
                  <p className="text-destructive pt-1">
                    Motivo do cancelamento:{" "}
                    {activeAppointment.cancellationReason}
                  </p>
                ) : null}
              </div>

              {board.canConsultPackages && appointmentPackageLabel(activeAppointment) ? (
                <AppointmentPackageConsultation key={activeAppointment.id} organizationSlug={organizationSlug} locationSlug={locationSlug} appointmentId={activeAppointment.id}/>
              ) : null}
              {/* Ação contextual de Comanda (04A) */}
              {board.canViewCommands ? (
                <div className="space-y-2 border-t border-border/70 pt-2.5">
                  {activeAppointment.linkedCommand ? (
                    <div className="space-y-2">
                      {activeAppointment.linkedCommand.netTotalCents !== undefined ? <div className="flex justify-between text-sm"><span>Total da comanda</span><strong>{formatPriceCentsPtBr(activeAppointment.linkedCommand.netTotalCents)}</strong></div> : null}
                    <Link
                      href={`${unitBase}/agenda?data=${board.dateIso}&comanda=${activeAppointment.linkedCommand.id}`}
                      scroll={false}
                      onClick={() => setActiveAppointment(null)}
                      className={buttonVariants({
                        variant: "primary",
                        size: "sm",
                        className: "w-full justify-between",
                      })}
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <ReceiptText className="h-3.5 w-3.5" aria-hidden="true" />
                        Ver / fechar comanda #{activeAppointment.linkedCommand.commandNumber} (
                        {COMMAND_STATUS_LABELS[activeAppointment.linkedCommand.status]})
                      </span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                    {board.canManageCommands && (activeAppointment.linkedCommand.status === "open" || activeAppointment.linkedCommand.status === "ready_for_payment") ? <div className="flex gap-2">
                      <Link href={`${unitBase}/agenda?data=${board.dateIso}&comanda=${activeAppointment.linkedCommand.id}&adicionar=service`} scroll={false} onClick={()=>setActiveAppointment(null)} className={buttonVariants({variant:"outline",size:"sm"})}>+ Serviço</Link>
                      <Link href={`${unitBase}/agenda?data=${board.dateIso}&comanda=${activeAppointment.linkedCommand.id}&adicionar=product`} scroll={false} onClick={()=>setActiveAppointment(null)} className={buttonVariants({variant:"outline",size:"sm"})}>+ Produto</Link>
                    </div> : null}
                    </div>
                  ) : activeAppointment.isLegacyImport &&
                    (activeAppointment.legacyCommandCode || activeAppointment.legacyCommandItemId ||
                      activeAppointment.legacyPackageRef) ? (
                    <div className="space-y-2">
                      {board.canManageCommands && activeAppointment.legacyCutoverAppointmentIds?.length &&
                      !activeAppointment.legacyPackageRef &&
                      activeAppointment.status!=="cancelled" && activeAppointment.status!=="no_show" ? (
                        <>
                          <p className="rounded-md bg-info-surface text-info px-3 py-2 text-xs font-medium">{activeAppointment.legacyCutoverSourceStatus==="closed"?"Já recebido no AppBeleza · apenas espelhar, sem cobrar novamente · sem emissão fiscal":"Aberta no AppBeleza · confirme o recebimento real · sem emissão fiscal"}</p>
                          <Table aria-label="Itens da comanda legada">
                            <TableHeader><TableRow><TableHead>Horário</TableHead><TableHead>Serviço · profissional</TableHead><TableHead className="text-right">Valor</TableHead></TableRow></TableHeader>
                            <TableBody>{board.appointments.filter(a=>activeAppointment.legacyCutoverAppointmentIds!.includes(a.id)).map(a=><TableRow key={a.id}><TableCell>{formatMinutesToHHMM(a.startMinute)}</TableCell><TableCell>{a.serviceNameSnapshot}<span className="block text-xs text-muted-foreground">{a.professionalDisplayName}</span></TableCell><TableCell className="text-right whitespace-nowrap">{formatPriceCentsPtBr(a.priceCentsSnapshot)}</TableCell></TableRow>)}</TableBody>
                          </Table>
                          <p className="text-right text-sm font-semibold">Total: {formatPriceCentsPtBr(board.appointments.filter(a=>activeAppointment.legacyCutoverAppointmentIds!.includes(a.id)).reduce((sum,a)=>sum+(a.priceCentsSnapshot??0),0))}</p>
                          <Button type="button" variant="primary" size="sm" className="w-full" disabled={pending}
                            onClick={()=>handleOpenCommandFromAppointment(activeAppointment.legacyCutoverAppointmentIds!,true)}>
                            Confirmar e ver / fechar comanda
                          </Button>
                        </>
                      ) : <Alert variant="info">{activeAppointment.legacyPackageRef?"Pacote legado: resgate requer revisão da gestão.":activeAppointment.legacyCutoverBlockedReason??"Referência de comanda do AppBeleza preservada sem duplicar faturamento."}</Alert>}
                    </div>
                  ) : board.canManageCommands &&
                    activeAppointment.status !== "cancelled" &&
                    activeAppointment.status !== "no_show" ? (
                    (() => {
                      const sameDaySameCustomer = board.appointments.filter(
                        (other) =>
                          other.customerProfileId ===
                            activeAppointment.customerProfileId &&
                          other.dateIso === activeAppointment.dateIso &&
                          other.status !== "cancelled" &&
                          other.status !== "no_show" &&
                          !other.linkedCommand &&
                          !(
                            other.isLegacyImport &&
                            (other.legacyCommandCode || other.legacyCommandItemId || other.legacyPackageRef)
                          ),
                      );
                      if (sameDaySameCustomer.length > 1) {
                        return (
                          <div className="space-y-2">
                            <div className="rounded-md border border-border bg-card p-2 space-y-2">
                              <p className="font-semibold text-xs">Atendimentos do cliente neste dia</p>
                              <Table aria-label="Atendimentos a incluir na comanda">
                                <TableHeader><TableRow><TableHead>Incluir / horário</TableHead><TableHead>Serviço · profissional</TableHead><TableHead className="text-right">Valor</TableHead></TableRow></TableHeader>
                                <TableBody>
                                  {sameDaySameCustomer.map(item => (
                                    <TableRow key={item.id}>
                                      <TableCell>
                                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                          <input type="checkbox" checked={groupCommandApptIds.includes(item.id)}
                                            aria-label={`Incluir ${item.serviceNameSnapshot} às ${formatMinutesToHHMM(item.startMinute)}`}
                                            onChange={e => setGroupCommandApptIds(prev => e.target.checked ? [...prev,item.id] : prev.filter(id => id !== item.id))} className="h-4 w-4 accent-primary" />
                                          {formatMinutesToHHMM(item.startMinute)}
                                        </label>
                                      </TableCell>
                                      <TableCell><span className="font-medium">{item.serviceNameSnapshot}</span><span className="block text-xs text-muted-foreground">{item.professionalDisplayName}</span></TableCell>
                                      <TableCell className="text-right whitespace-nowrap">{formatPriceCentsPtBr(item.priceCentsSnapshot)}</TableCell>
                                    </TableRow>
                                  ))}
                                </TableBody>
                              </Table>
                              <div className="flex items-center justify-between text-sm gap-2">
                                <span>Total selecionado</span>
                                <strong>{sameDaySameCustomer.filter(a=>groupCommandApptIds.includes(a.id)).some(a=>a.priceCentsSnapshot === null) ? "A conferir" : formatPriceCentsPtBr(sameDaySameCustomer.filter(a=>groupCommandApptIds.includes(a.id)).reduce((sum,a)=>sum+(a.priceCentsSnapshot??0),0))}</strong>
                              </div>
                              <Button type="button" variant="primary" size="sm" className="w-full"
                                disabled={pending || !groupCommandApptIds.length}
                                onClick={()=>handleOpenCommandFromAppointment(groupCommandApptIds)}>
                                {pending ? "Abrindo..." : `Ver / fechar comanda (${groupCommandApptIds.length} itens)`}
                              </Button>
                            </div>
                          </div>
                        );
                      }

                      return (
                        <div className="space-y-2">
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          className="w-full justify-between"
                          disabled={pending}
                          onClick={() =>
                            handleOpenCommandFromAppointment([
                              activeAppointment.id,
                            ])
                          }
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <ReceiptText
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            {pending ? "Abrindo comanda..." : "Ver / fechar comanda"}
                          </span>
                          <ArrowRight
                            className="h-3.5 w-3.5"
                            aria-hidden="true"
                          />
                        </Button>
                        <div className="flex gap-2">
                          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={()=>handleOpenCommandFromAppointment([activeAppointment.id],false,"service")}>+ Serviço</Button>
                          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={()=>handleOpenCommandFromAppointment([activeAppointment.id],false,"product")}>+ Produto</Button>
                        </div>
                        </div>
                      );
                    })()
                  ) : null}
                </div>
              ) : null}

              {!board.isOwnScheduleOnly ? (
                <Link
                  href={`${unitBase}/clientes/${activeAppointment.customerProfileId}`}
                  className={buttonVariants({
                    variant: "outline",
                    size: "sm",
                    className: "w-full justify-between",
                  })}
                >
                  <span>Abrir ficha e histórico do cliente</span>
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              ) : null}
            </div>

            {/* Ações de operação (recepção/gestão) */}
            {board.canManage &&
            ALLOWED_STATUS_TRANSITIONS[activeAppointment.status].length > 0 ? (
              <div className="space-y-3">
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Atualizar status operacional
                </p>
                <div className="flex flex-wrap gap-2">
                  {activeAppointment.status === "scheduled" ? (
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={pending}
                      onClick={() => handleTransitionStatus("confirmed")}
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      Confirmar presença
                    </Button>
                  ) : null}
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={pending}
                    onClick={() => handleTransitionStatus("completed")}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Concluir
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    onClick={() => handleTransitionStatus("no_show")}
                  >
                    <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                    Registrar ausência
                  </Button>
                </div>

                <div className="flex flex-wrap gap-2 border-t border-border pt-3">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!!rescheduleBlockReason(board,activeAppointment)}
                    onClick={() => {
                      setRescheduleMode((v) => !v);
                      setCancelMode(false);
                    }}
                  >
                    <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                    {rescheduleMode
                      ? "Fechar remarcação"
                      : "Remarcar / ajustar duração"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive"
                    onClick={() => {
                      setCancelMode((v) => !v);
                      setRescheduleMode(false);
                    }}
                  >
                    <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                    Cancelar agendamento
                  </Button>
                </div>

                {rescheduleBlockReason(board,activeAppointment) ? <p className="text-xs text-muted-foreground">{rescheduleBlockReason(board,activeAppointment)}</p> : null}
                {/* Formulário de remarcação e ajuste de duração */}
                {rescheduleMode && !rescheduleBlockReason(board,activeAppointment) ? (
                  <div className="rounded-[10px] border border-border bg-muted/35 p-3.5 space-y-3">
                    {activeAppointment.legacyOpenRescheduleAllowed ? <p className="text-xs text-info">Comanda ainda aberta no AppBeleza. Ajuste somente neste dia; referências e valor original preservados.</p> : null}
                    <Field label="Profissional" htmlFor={reschedProfId}>
                      <select
                        id={reschedProfId}
                        value={reschedProfIdVal}
                        onChange={(e) => setReschedProfIdVal(e.target.value)}
                        className={selectClassName}
                      >
                        {rescheduleEligibleProfs.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </Field>

                    <div className="grid gap-3 sm:grid-cols-3">
                      <Field label="Data" htmlFor={reschedDateId}>
                        <Input
                          id={reschedDateId}
                          disabled={!!activeAppointment.legacyOpenRescheduleAllowed}
                          type="date"
                          autoComplete="off"
                          value={reschedDateVal}
                          onChange={(e) => setReschedDateVal(e.target.value)}
                        />
                      </Field>
                      <Field label="Início" htmlFor={reschedTimeId}>
                        <Input
                          id={reschedTimeId}
                          type="time"
                          autoComplete="off"
                          value={reschedTimeVal}
                          onChange={(e) => setReschedTimeVal(e.target.value)}
                        />
                      </Field>
                      <Field label="Duração (min)" htmlFor={reschedDurId}>
                        <Input
                          id={reschedDurId}
                          type="number"
                          min={15}
                          max={600}
                          step={15}
                          autoComplete="off"
                          value={reschedDurVal}
                          onChange={(e) => setReschedDurVal(e.target.value)}
                        />
                      </Field>
                    </div>

                    {reschedSlots?.availableStartMinutes.length ? (
                      <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                        {reschedSlots.availableStartMinutes.map((min) => {
                          const hhmm = formatMinutesToHHMM(min);
                          return (
                            <button
                              key={min}
                              type="button"
                              onClick={() => setReschedTimeVal(hhmm)}
                              className={cn(
                                "min-h-8 rounded-[8px] border px-2 text-xs cursor-pointer",
                                reschedTimeVal === hhmm
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-border bg-card text-foreground",
                              )}
                            >
                              {hhmm}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}

                    <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        checked={reschedIsSqueezeIn}
                        disabled={!!activeAppointment.legacyOpenRescheduleAllowed}
                        onChange={(e) =>
                          setReschedIsSqueezeIn(e.target.checked)
                        }
                        className="h-4 w-4 accent-[#6B21A8]"
                      />
                      <span className="inline-flex items-center gap-1 font-medium">
                        <Zap
                          className="h-3.5 w-3.5 text-[#6B21A8] fill-current"
                          aria-hidden="true"
                        />
                        Tratar como Encaixe (permite sobrepor horário/pausa)
                      </span>
                    </label>

                    <Field label="Observações" htmlFor={reschedNotesId}>
                      <Input
                        id={reschedNotesId}
                        disabled={!!activeAppointment.legacyOpenRescheduleAllowed}
                        type="text"
                        autoComplete="off"
                        value={reschedNotesVal}
                        onChange={(e) => setReschedNotesVal(e.target.value)}
                      />
                    </Field>

                    <Button
                      variant="primary"
                      size="md"
                      className="w-full"
                      disabled={pending}
                      onClick={handleSubmitReschedule}
                    >
                      {pending ? "Salvando..." : "Salvar remarcação"}
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </div>
                ) : null}

                {/* Confirmação de cancelamento preservando histórico */}
                {cancelMode ? (
                  <div className="rounded-[10px] border border-destructive-border bg-destructive-surface p-3.5 space-y-3">
                    <Field
                      label="Motivo do cancelamento (opcional)"
                      htmlFor={cancelReasonId}
                    >
                      <Input
                        id={cancelReasonId}
                        type="text"
                        autoComplete="off"
                        placeholder="Ex.: Cliente solicitou reagendamento."
                        value={cancelReason}
                        onChange={(e) => setCancelReason(e.target.value)}
                      />
                    </Field>
                    <Button
                      variant="destructive"
                      size="md"
                      className="w-full"
                      disabled={pending}
                      onClick={() => handleTransitionStatus("cancelled")}
                    >
                      <XCircle className="h-4 w-4" aria-hidden="true" />
                      {pending
                        ? "Cancelando..."
                        : "Confirmar cancelamento e liberar horário"}
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </Sheet>

      {/* Tooltip rico no hover detalhando todos os selos e dados do atendimento */}
      {hoveredCard && !dragState?.hasMoved && !activeAppointment ? (() => {
        const appt = hoveredCard.appointment;
        const tooltipWidth = 288;
        const openLeft =
          hoveredCard.rect.right + 10 + tooltipWidth >
          hoveredCard.rect.viewportWidth - 12;
        const left = openLeft
          ? Math.max(12, hoveredCard.rect.left - tooltipWidth - 10)
          : hoveredCard.rect.right + 10;
        const top = Math.max(
          12,
          Math.min(
            hoveredCard.rect.top,
            hoveredCard.rect.viewportHeight - 260,
          ),
        );
        const visual = getAppointmentCardVisual(appt.status, appt.bookingSource);

        return (
          <div
            role="tooltip"
            data-appointment-tooltip="true"
            style={{ left: `${left}px`, top: `${top}px`, width: `${tooltipWidth}px` }}
            className="pointer-events-none fixed z-50 rounded-[12px] border border-border bg-card p-3 shadow-xl space-y-2.5"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground leading-snug truncate">
                  {appt.customerName}
                </p>
                {appt.customerPhoneDisplay ? (
                  <p className="text-xs text-muted-foreground">
                    {appt.customerPhoneDisplay}
                  </p>
                ) : null}
              </div>
              <span
                className={cn(
                  "shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold",
                  visual.pillClass,
                )}
              >
                {APPOINTMENT_STATUS_LABELS[appt.status]}
              </span>
            </div>

            <div className="space-y-1 border-y border-border/70 py-2 text-xs">
              <p className="font-medium text-foreground">
                {appt.serviceNameSnapshot}
              </p>
              <p className="inline-flex items-center gap-1 text-muted-foreground">
                <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {formatMinutesToHHMM(appt.startMinute)}–
                {formatMinutesToHHMM(appt.endMinute)} (
                {appt.durationMinutesSnapshot} min) ·{" "}
                {appt.professionalDisplayName}
              </p>
              <p className="text-muted-foreground">
                Valor de referência:{" "}
                <strong className="text-foreground">
                  {formatPriceCentsPtBr(appt.priceCentsSnapshot)}
                </strong>
              </p>
            </div>

            {/* Todos os selos escritos por extenso (sem encavalar!) */}
            <div className="flex flex-wrap gap-1.5">
              <AppointmentPackageBadge appt={appt}/>
              {appt.status === "confirmed" ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#145339] px-2 py-0.5 text-[11px] font-semibold text-white">
                  <Check className="h-3 w-3" aria-hidden="true" />
                  Confirmado pela recepção
                </span>
              ) : null}
              {appt.bookingSource === "professional" ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#1D63B8] px-2 py-0.5 text-[11px] font-semibold text-white">
                  <Smartphone className="h-3 w-3" aria-hidden="true" />
                  Via Profissional (App)
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-foreground">
                  <Monitor className="h-3 w-3" aria-hidden="true" />
                  {BOOKING_SOURCE_LABELS[appt.bookingSource]}
                </span>
              )}
              {appt.isSqueezeIn ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#C084FC] bg-[#F3E8FF] px-2 py-0.5 text-[11px] font-semibold text-[#6B21A8]">
                  <Zap className="h-3 w-3 fill-current" aria-hidden="true" />
                  Encaixe
                </span>
              ) : null}
              {appt.isFirstVisit ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#F59E0B] bg-[#FEF3C7] px-2 py-0.5 text-[11px] font-semibold text-[#92400E]">
                  <Star className="h-3 w-3 fill-current" aria-hidden="true" />
                  1ª vez no salão
                </span>
              ) : null}
              {appt.linkedCommand ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary px-2 py-0.5 text-[11px] font-semibold text-foreground">
                  <ReceiptText className="h-3 w-3" aria-hidden="true" />
                  Comanda #{appt.linkedCommand.commandNumber} (
                  {COMMAND_STATUS_LABELS[appt.linkedCommand.status]})
                </span>
              ) : null}
            </div>

            {appt.notes ? (
              <p className="text-[11px] text-foreground/85 bg-muted/45 rounded-[8px] px-2 py-1.5 leading-snug">
                {appt.notes}
              </p>
            ) : null}

            {appt.cancellationReason ? (
              <p className="text-[11px] text-destructive">
                Motivo: {appt.cancellationReason}
              </p>
            ) : null}

            <p className="text-[10.5px] text-muted-foreground">
              Clique para detalhes · Arraste para mover · Borda = duração
            </p>
          </div>
        );
      })() : null}

      {/* Toast flutuante (não rouba espaço vertical do calendário!) */}
      {feedback ? (
        <div
          role={feedback.type === "error" ? "alert" : "status"}
          aria-live={feedback.type === "error" ? "assertive" : "polite"}
          data-agenda-toast="true"
          onMouseEnter={() => setToastPaused(true)}
          onMouseLeave={() => setToastPaused(false)}
          className={cn(
            "fixed bottom-5 right-5 z-50 flex max-w-md items-start gap-2.5 rounded-[12px] border border-l-4 px-3.5 py-3 text-sm shadow-xl",
            feedback.type === "success"
              ? "border-[#B8DCCB] border-l-[#145339] bg-card text-foreground"
              : "border-[#EABFC2] border-l-[#A62D32] bg-card text-foreground",
          )}
        >
          {feedback.type === "success" ? (
            <CheckCircle2
              className="mt-0.5 h-4 w-4 shrink-0 text-[#145339]"
              aria-hidden="true"
            />
          ) : (
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-[#A62D32]"
              aria-hidden="true"
            />
          )}
          <p className="flex-1 text-xs sm:text-sm leading-snug">
            {feedback.message}
          </p>
          <button
            type="button"
            aria-label="Fechar aviso"
            onClick={() => setFeedback(null)}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {/* Indicador flutuante junto ao cursor durante Drag & Drop */}
      {dragState?.hasMoved && dragState.mode === "move" ? (
        <div
          aria-hidden="true"
          style={{
            left: `${dragState.pointerClientX + 14}px`,
            top: `${Math.max(12, dragState.pointerClientY - 22)}px`,
          }}
          className={cn(
            "pointer-events-none fixed z-50 max-w-[240px] rounded-[8px] border px-2.5 py-1.5 text-xs shadow-lg",
            dragPreviewStatus.valid
              ? "border-[#185A3F] bg-[#0F3928] text-white"
              : "border-[#A62D32] bg-[#7A1E22] text-white",
          )}
        >
          <p className="truncate font-semibold">
            {dragState.appointment.customerName}
          </p>
          <p className="truncate text-[11px] opacity-90">
            {dragPreviewStatus.valid
              ? `${board.professionals.find((p) => p.professionalProfileId === dragState.previewProfId)?.displayName ?? ""} · ${formatMinutesToHHMM(dragState.previewStartMinute)}–${formatMinutesToHHMM(dragState.previewStartMinute + dragState.previewDuration)}`
              : `${dragPreviewStatus.reason ?? "Horário indisponível"} (${formatMinutesToHHMM(dragState.previewStartMinute)})`}
          </p>
        </div>
      ) : null}
    </div>
  );
}

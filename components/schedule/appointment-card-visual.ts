import type { AppointmentStatus, BookingSource } from "@/db/schema/appointments";
import type { CommandFinancialStatus, CommandStatus } from "@/db/schema/commands";

export const CONFIRMATION_PILL_CLASS = "bg-primary text-primary-foreground";

type VisualKind =
  | "scheduled" | "confirmed" | "professional"
  | "completed_closed" | "completed_unverified" | "no_show" | "cancelled";

type AppointmentCardVisual = {
  kind: VisualKind;
  cardClass: string;
  pillClass: string;
  timeClass: string;
  textClass: string;
  subTextClass: string;
  handleClass: string;
  isProfessionalHighlight: boolean;
};

const visuals: Record<VisualKind, AppointmentCardVisual> = {
  professional: {
    kind: "professional",
    cardClass: "bg-[#E3F0FC] hover:bg-[#D5E8FA] border-[#93C0EE] border-l-[#1D63B8]",
    pillClass: "bg-[#1D63B8] text-white",
    timeClass: "text-[#143D73]",
    textClass: "text-[#0F2F5A]",
    subTextClass: "text-[#27548A]",
    handleClass: "bg-[#1D63B8]/55 group-hover/resize:bg-[#1D63B8]",
    isProfessionalHighlight: true,
  },
  scheduled: {
    kind: "scheduled",
    cardClass: "bg-muted hover:bg-secondary border-border border-l-[#A28D7C]",
    pillClass: "bg-[#746153] text-white",
    timeClass: "text-muted-foreground",
    textClass: "text-foreground",
    subTextClass: "text-muted-foreground",
    handleClass: "bg-[#8B7566]/55 group-hover/resize:bg-[#8B7566]",
    isProfessionalHighlight: false,
  },
  confirmed: {
    kind: "confirmed",
    cardClass: "bg-secondary hover:bg-secondary-hover border-[#C7B6A8] border-l-primary",
    pillClass: CONFIRMATION_PILL_CLASS,
    timeClass: "text-primary",
    textClass: "text-foreground",
    subTextClass: "text-muted-foreground",
    handleClass: "bg-primary/55 group-hover/resize:bg-primary",
    isProfessionalHighlight: false,
  },
  completed_closed: {
    kind: "completed_closed",
    cardClass: "bg-success-surface hover:bg-[#D9ECE1] border-success-border border-l-success",
    pillClass: "bg-success text-white",
    timeClass: "text-success",
    textClass: "text-[#123828]",
    subTextClass: "text-[#285E46]",
    handleClass: "bg-success/50",
    isProfessionalHighlight: false,
  },
  completed_unverified: {
    kind: "completed_unverified",
    cardClass: "bg-warning-surface hover:bg-[#F9ECD5] border-warning-border border-l-warning",
    pillClass: "bg-warning text-white",
    timeClass: "text-warning",
    textClass: "text-[#5A3D14]",
    subTextClass: "text-warning",
    handleClass: "bg-warning/50",
    isProfessionalHighlight: false,
  },
  no_show: {
    kind: "no_show",
    cardClass: "bg-[#FDECEC] hover:bg-[#FADADA] border-[#E7A6AA] border-l-destructive",
    pillClass: "bg-destructive text-destructive-foreground",
    timeClass: "text-[#7A1E22]",
    textClass: "text-[#63171A]",
    subTextClass: "text-[#8C2B30]",
    handleClass: "bg-destructive/50",
    isProfessionalHighlight: false,
  },
  cancelled: {
    kind: "cancelled",
    cardClass: "bg-destructive-surface/70 border-dashed border-destructive-border border-l-destructive",
    pillClass: "bg-destructive text-destructive-foreground",
    timeClass: "text-[#7A1E22] line-through",
    textClass: "text-[#63171A] line-through",
    subTextClass: "text-[#8C2B30]",
    handleClass: "bg-destructive/40",
    isProfessionalHighlight: false,
  },
};

/**
 * Verde comunica atendimento realizado com comanda encerrada e quitada
 * no sistema, visível ao perfil autorizado. Falta de vínculo ou de estado
 * financeiro, quitação parcial ou estorno não autorizam inferir sucesso.
 * A quitação da comanda não afirma conciliação bancária.
 * Marcadores de origem e todos os estados persistidos permanecem intactos.
 */
export function getAppointmentCardVisual(
  status: AppointmentStatus,
  bookingSource: BookingSource,
  linkedCommand?: { status: CommandStatus; financialStatus?: CommandFinancialStatus } | null,
): AppointmentCardVisual {
  if ((status === "scheduled" || status === "confirmed") && bookingSource === "professional") {
    return visuals.professional;
  }
  if (status === "completed") {
    return visuals[linkedCommand?.status === "closed" && linkedCommand.financialStatus === "settled" ? "completed_closed" : "completed_unverified"];
  }
  return visuals[status];
}

// Reuse the same card classes in the legend so the swatches never disagree.
export const AGENDA_STATUS_LEGEND = [
  { kind: "scheduled", label: "Em aberto" },
  { kind: "confirmed", label: "Confirmado" },
  { kind: "professional", label: "Via Profissional" },
  { kind: "completed_closed", label: "Concluído · comanda quitada" },
  { kind: "completed_unverified", label: "Realizado · quitação não confirmada" },
  { kind: "no_show", label: "Ausência" },
  { kind: "cancelled", label: "Cancelado" },
] as const;

/** Compact cards may abbreviate, but accessible labels and detail explain why amber. */
export function appointmentVisualLabel(visual: AppointmentCardVisual, statusLabel: string, compact = false) {
  if (visual.kind === "completed_unverified") {
    return compact ? "Realizado" : "Realizado · quitação não confirmada";
  }
  return statusLabel;
}

export function agendaLegendSwatch(kind: VisualKind) {
  return visuals[kind].cardClass;
}

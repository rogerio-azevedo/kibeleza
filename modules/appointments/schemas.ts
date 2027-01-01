import { z } from "zod";
import {
  APPOINTMENT_KINDS,
  APPOINTMENT_STATUSES,
  BOOKING_SOURCES,
  type AppointmentKind,
  type AppointmentStatus,
  type BookingSource,
  type LegacyAppointmentExceptionFlag,
} from "@/db/schema/appointments";
import type { CommandFinancialStatus, CommandStatus } from "@/db/schema/commands";
import type { ProfessionalColorToken } from "@/db/schema/team";
import {
  isValidIsoDateString,
  parseTimeHHMMToMinutes,
  type MinuteInterval,
} from "@/lib/time-slots";

export const APPOINTMENT_STATUS_LABELS: Record<AppointmentStatus, string> = {
  scheduled: "Em aberto",
  confirmed: "Confirmado",
  completed: "Concluído",
  cancelled: "Cancelado",
  no_show: "Ausência",
};

export const BOOKING_SOURCE_LABELS: Record<BookingSource, string> = {
  reception: "Recepção",
  professional: "Profissional (App)",
  online: "Agendamento online",
};

export const LEGACY_EXCEPTION_FLAG_LABELS: Record<
  LegacyAppointmentExceptionFlag,
  string
> = {
  outside_weekly_schedule: "Fora da jornada semanal",
  overlapping_appointment: "Sobreposição na agenda legada",
  overlaps_block: "Sobrepõe bloqueio",
  professional_without_schedule: "Profissional sem jornada semanal",
  wall_clock_offset_adjusted: "Hora de parede preservada (Cuiabá)",
  duration_clamped: "Duração ajustada ao limite",
  legacy_command_referenced: "Comanda legada referenciada",
  legacy_package_referenced: "Pacote legado referenciado",
};

export const ALLOWED_STATUS_TRANSITIONS: Record<
  AppointmentStatus,
  readonly AppointmentStatus[]
> = {
  scheduled: ["confirmed", "completed", "cancelled", "no_show"],
  confirmed: ["scheduled", "completed", "cancelled", "no_show"],
  completed: [],
  cancelled: [],
  no_show: [],
};

const startTimeSchema = z
  .string()
  .trim()
  .transform((val, ctx) => {
    const mins = parseTimeHHMMToMinutes(val);
    if (mins === null || mins >= 1440) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Informe um horário de início válido (HH:MM).",
      });
      return z.NEVER;
    }
    return mins;
  });

const optionalNotesSchema = z
  .string()
  .optional()
  .nullable()
  .transform((v) => {
    if (!v) return null;
    const t = v.trim();
    return t.length > 0 ? t.slice(0, 500) : null;
  });

const optionalUuidSchema = z
  .string()
  .optional()
  .nullable()
  .transform((v) => (v && v.trim() ? v.trim() : null))
  .refine(
    (v) => v === null || z.string().uuid().safeParse(v).success,
    "Identificador inválido.",
  );

export const createAppointmentInputSchema = z
  .object({
    appointmentKind: z.enum(APPOINTMENT_KINDS).optional().default("customer"),
    customerProfileId: optionalUuidSchema,
    consumerProfessionalProfileId: optionalUuidSchema,
    professionalProfileId: z
      .string()
      .uuid("Selecione um profissional executor válido."),
    serviceId: z.string().uuid("Selecione um serviço válido."),
    date: z
      .string()
      .trim()
      .refine(isValidIsoDateString, "Informe uma data válida (AAAA-MM-DD)."),
    startTime: startTimeSchema,
    bookingSource: z.enum(BOOKING_SOURCES).optional().default("reception"),
    isSqueezeIn: z.boolean().optional().default(false),
    notes: optionalNotesSchema,
    idempotencyKey: z
      .string()
      .optional()
      .nullable()
      .transform((v) => (v && v.trim() ? v.trim().slice(0, 120) : null)),
  })
  .superRefine((val, ctx) => {
    if (val.appointmentKind === "customer") {
      if (!val.customerProfileId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["customerProfileId"],
          message: "Selecione um cliente válido.",
        });
      }
      if (val.consumerProfessionalProfileId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["consumerProfessionalProfileId"],
          message:
            "Agendamento de cliente não pode informar profissional consumidor.",
        });
      }
    } else {
      if (!val.consumerProfessionalProfileId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["consumerProfessionalProfileId"],
          message: "Selecione o profissional consumidor da unidade.",
        });
      }
      if (val.customerProfileId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["customerProfileId"],
          message:
            "Agendamento de consumo profissional não deve informar cliente.",
        });
      }
      if (
        val.consumerProfessionalProfileId &&
        val.consumerProfessionalProfileId === val.professionalProfileId
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["professionalProfileId"],
          message:
            "O profissional consumidor não pode ser o mesmo profissional executor do atendimento.",
        });
      }
    }
  });

export const rescheduleAppointmentInputSchema = z.object({
  expectedVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão do agendamento inválida."),
  professionalProfileId: z.string().uuid("Selecione um profissional válido."),
  date: z
    .string()
    .trim()
    .refine(isValidIsoDateString, "Informe uma data válida (AAAA-MM-DD)."),
  startTime: startTimeSchema,
  durationMinutes: z.coerce
    .number()
    .int("Informe a duração em minutos inteiros.")
    .min(15, "A duração mínima na agenda é de 15 minutos.")
    .max(600, "A duração máxima é de 600 minutos.")
    .optional(),
  isSqueezeIn: z.boolean().optional(),
  notes: optionalNotesSchema,
});

export const transitionAppointmentStatusSchema = z.object({
  expectedVersion: z.coerce
    .number()
    .int()
    .min(1, "Versão do agendamento inválida."),
  status: z.enum(APPOINTMENT_STATUSES),
  cancellationReason: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v && v.trim() ? v.trim().slice(0, 240) : null)),
});

export const suggestSlotsQuerySchema = z.object({
  date: z
    .string()
    .trim()
    .refine(isValidIsoDateString, "Data inválida (AAAA-MM-DD)."),
  professionalProfileId: z.string().uuid("Profissional inválido."),
  serviceId: z.string().uuid("Serviço inválido."),
  excludeAppointmentId: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v && v.trim() ? v.trim() : null))
    .refine(
      (v) => v === null || z.string().uuid().safeParse(v).success,
      "Agendamento inválido.",
    ),
});

export const appointmentIdParamSchema = z.string().uuid();

export type AppointmentDTO = {
  id: string;
  locationId: string;
  locationName: string;
  appointmentKind: AppointmentKind;
  customerProfileId: string | null;
  consumerProfessionalProfileId: string | null;
  customerName: string;
  customerPhoneDisplay: string | null;
  professionalProfileId: string;
  professionalDisplayName: string;
  professionalColorToken: ProfessionalColorToken;
  serviceId: string;
  serviceNameSnapshot: string;
  durationMinutesSnapshot: number;
  priceCentsSnapshot: number | null;
  dateIso: string;
  startMinute: number;
  endMinute: number;
  startsAtUtc: string;
  endsAtUtc: string;
  timezone: string;
  status: AppointmentStatus;
  bookingSource: BookingSource;
  isSqueezeIn: boolean;
  isFirstVisit: boolean;
  isLegacyImport?: boolean;
  legacyAppointmentId?: string | null;
  legacyCommandCode?: string | null;
  legacyCommandItemId?: string | null;
  legacyPackageRef?: string | null;
  /** Consultive only: customer has a positive legacy balance in this unit, no service link. */
  hasConsultivePackageBalance?: boolean;
  legacyCutoverAppointmentIds?: string[];
  legacyCutoverBlockedReason?: string;
  legacyCutoverSourceStatus?: "open"|"closed";
  legacyExceptionFlags?: LegacyAppointmentExceptionFlag[];
  /** Motivo operacional, sem expor dados de comandas a perfis sem permissão. */
  rescheduleBlockedReason?: string;
  /** Virada: origem ABERTA aprovada, sem vínculo comercial no Ki Beleza. */
  legacyOpenRescheduleAllowed?: boolean;
  notes: string | null;
  cancellationReason: string | null;
  cancelledAt: string | null;
  linkedCommand: {
    id: string;
    commandNumber: number;
    status: CommandStatus;
    /** Estado financeiro somente para quem pode visualizar comandas. */
    financialStatus?: CommandFinancialStatus;
    /** Disponível somente no quadro da unidade para quem visualiza comandas. */
    netTotalCents?: number;
  } | null;
  version: number;
  createdAt: string;
};

export type AgendaProfessionalColumnDTO = {
  professionalProfileId: string;
  displayName: string;
  specialty: string | null;
  colorToken: ProfessionalColorToken;
  acceptsBookings?: boolean;
  workingIntervals: MinuteInterval[];
  blockedIntervals: Array<MinuteInterval & { reason: string | null }>;
  dayOffReason: string | null;
};

export type AgendaBookableServiceDTO = {
  id: string;
  name: string;
  categoryName: string | null;
  durationMinutes: number;
  priceCents: number | null;
  enabledProfessionals: Array<{
    professionalProfileId: string;
    displayName: string;
    effectiveDurationMinutes: number;
    effectivePriceCents: number | null;
  }>;
};

export type DayAgendaBoardDTO = {
  dateIso: string;
  weekday: number;
  timeZone: string;
  locationId: string;
  locationName: string;
  gridStartMinute: number;
  gridEndMinute: number;
  canManage: boolean;
  canViewCommands: boolean;
  canConsultPackages?: boolean;
  canManageCommands: boolean;
  isOwnScheduleOnly: boolean;
  ownProfessionalMissing: boolean;
  professionals: AgendaProfessionalColumnDTO[];
  activeUnitProfessionals: Array<{
    professionalProfileId: string;
    displayName: string;
    specialty: string | null;
  }>;
  appointments: AppointmentDTO[];
  bookableServices: AgendaBookableServiceDTO[];
};

export type SuggestedSlotsDTO = {
  dateIso: string;
  professionalProfileId: string;
  serviceId: string;
  serviceName: string | null;
  effectiveDurationMinutes: number;
  effectivePriceCents: number | null;
  available: boolean;
  unavailableReason: string | null;
  availableStartMinutes: number[];
};

export type CustomerAppointmentHistoryItemDTO = {
  id: string;
  locationName: string;
  professionalDisplayName: string;
  serviceNameSnapshot: string;
  durationMinutesSnapshot: number;
  priceCentsSnapshot: number | null;
  dateIso: string;
  startMinute: number;
  endMinute: number;
  startsAtUtc: string;
  status: AppointmentStatus;
  bookingSource: BookingSource;
  isSqueezeIn: boolean;
  notes: string | null;
};

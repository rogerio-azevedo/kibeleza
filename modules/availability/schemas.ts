import { z } from "zod";
import {
  SCHEDULE_EXCEPTION_KINDS,
  type ScheduleExceptionKind,
} from "@/db/schema/services";
import {
  isValidIsoDateString,
  parseTimeHHMMToMinutes,
  type MinuteInterval,
} from "@/lib/time-slots";

export const SCHEDULE_EXCEPTION_KIND_LABELS: Record<
  ScheduleExceptionKind,
  string
> = {
  block: "Bloqueio / pausa pontual",
  day_off: "Folga / férias / dia inteiro indisponível",
  extension: "Plantão / horário estendido autorizado",
};

const timeToMinuteSchema = z
  .union([z.number().int(), z.string()])
  .transform((val, ctx) => {
    if (typeof val === "number") {
      if (!Number.isInteger(val) || val < 0 || val > 1440) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Horário fora do intervalo permitido (00:00 a 24:00).",
        });
        return z.NEVER;
      }
      return val;
    }
    const parsed = parseTimeHHMMToMinutes(val);
    if (parsed === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Informe o horário no formato HH:MM (ex.: 08:30).",
      });
      return z.NEVER;
    }
    return parsed;
  });

export const weekdayIntervalSchema = z
  .object({
    weekday: z.coerce.number().int().min(0).max(6),
    startMinute: timeToMinuteSchema,
    endMinute: timeToMinuteSchema,
  })
  .refine((d) => d.endMinute > d.startMinute, {
    message: "O horário final deve ser posterior ao horário inicial.",
  });

export const replaceLocationOperatingHoursSchema = z.object({
  intervals: z.array(weekdayIntervalSchema).max(42),
});

export const replaceProfessionalWeeklyScheduleSchema = z
  .object({
    intervals: z.array(weekdayIntervalSchema).max(42),
    effectiveFrom: z
      .string()
      .optional()
      .nullable()
      .transform((v) => (v && v.trim() ? v.trim() : null))
      .refine(
        (v) => v === null || isValidIsoDateString(v),
        "Data inicial de vigência inválida.",
      ),
    effectiveUntil: z
      .string()
      .optional()
      .nullable()
      .transform((v) => (v && v.trim() ? v.trim() : null))
      .refine(
        (v) => v === null || isValidIsoDateString(v),
        "Data final de vigência inválida.",
      ),
  })
  .refine(
    (d) =>
      !d.effectiveFrom ||
      !d.effectiveUntil ||
      d.effectiveUntil >= d.effectiveFrom,
    {
      message: "A data final de vigência deve ser igual ou posterior à inicial.",
    },
  );

export const createScheduleExceptionSchema = z
  .object({
    exceptionDate: z
      .string()
      .trim()
      .refine(isValidIsoDateString, "Informe uma data válida (AAAA-MM-DD)."),
    kind: z.enum(SCHEDULE_EXCEPTION_KINDS),
    allLocations: z.boolean().optional().default(false),
    startTime: z.string().optional().nullable(),
    endTime: z.string().optional().nullable(),
    reason: z
      .string()
      .optional()
      .nullable()
      .transform((v) => (v && v.trim() ? v.trim().slice(0, 160) : null)),
  })
  .superRefine((data, ctx) => {
    if (data.kind === "day_off") return;
    const s = data.startTime ? parseTimeHHMMToMinutes(data.startTime) : null;
    const e = data.endTime ? parseTimeHHMMToMinutes(data.endTime) : null;
    if (s === null || e === null || e <= s) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Informe horário inicial e final válidos (final posterior ao inicial).",
      });
    }
  })
  .transform((data) => {
    if (data.kind === "day_off") {
      return {
        exceptionDate: data.exceptionDate,
        kind: data.kind,
        allLocations: data.allLocations,
        startMinute: null,
        endMinute: null,
        reason: data.reason,
      };
    }
    return {
      exceptionDate: data.exceptionDate,
      kind: data.kind,
      allLocations: data.kind === "extension" ? false : data.allLocations,
      startMinute: parseTimeHHMMToMinutes(data.startTime ?? "")!,
      endMinute: parseTimeHHMMToMinutes(data.endTime ?? "")!,
      reason: data.reason,
    };
  });

export const previewAvailabilityQuerySchema = z.object({
  professionalId: z.string().uuid("Profissional inválido."),
  date: z
    .string()
    .trim()
    .refine(isValidIsoDateString, "Data inválida (use AAAA-MM-DD)."),
  serviceId: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v && v.trim() ? v.trim() : null))
    .refine(
      (v) => v === null || z.string().uuid().safeParse(v).success,
      "Serviço inválido.",
    ),
  durationMinutes: z.coerce.number().int().min(5).max(600).optional(),
  stepMinutes: z.coerce.number().int().min(5).max(60).optional().default(15),
});

export type WeekdayIntervalDTO = {
  weekday: number;
  startMinute: number;
  endMinute: number;
};

export type ScheduleExceptionDTO = {
  id: string;
  locationId: string | null;
  exceptionDate: string;
  kind: ScheduleExceptionKind;
  startMinute: number | null;
  endMinute: number | null;
  reason: string | null;
};

export type ProfessionalScheduleOverviewDTO = {
  professionalProfileId: string;
  displayName: string;
  locationTimezone: string;
  locationOperatingHours: WeekdayIntervalDTO[];
  weeklySchedule: WeekdayIntervalDTO[];
  exceptions: ScheduleExceptionDTO[];
};

export type DayAvailabilityResultDTO = {
  dateIso: string;
  weekday: number;
  timeZone: string;
  professionalProfileId: string;
  serviceId: string | null;
  serviceName: string | null;
  effectiveDurationMinutes: number;
  effectivePriceCents: number | null;
  available: boolean;
  unavailableReason: string | null;
  locationHours: MinuteInterval[];
  workingIntervals: MinuteInterval[];
  blockedIntervals: Array<MinuteInterval & { reason: string | null }>;
  freeIntervals: MinuteInterval[];
  availableStartMinutes: number[];
};

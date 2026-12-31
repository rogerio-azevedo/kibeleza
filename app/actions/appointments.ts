"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type {
  AppointmentKind,
  AppointmentStatus,
  BookingSource,
} from "@/db/schema/appointments";
import { isDomainError } from "@/lib/errors";
import type { AppointmentDTO } from "@/modules/appointments/schemas";
import {
  createAppointment,
  rescheduleAppointment,
  transitionAppointmentStatus,
} from "@/modules/appointments/service";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";

export type AppointmentMutationResult = {
  ok: boolean;
  error?: string;
  conflict?: boolean;
  suggestedStartMinutes?: number[];
  appointment?: AppointmentDTO;
};

export async function createAppointmentAction(params: {
  organizationSlug: string;
  locationSlug: string;
  appointmentKind?: AppointmentKind;
  customerProfileId?: string | null;
  consumerProfessionalProfileId?: string | null;
  professionalProfileId: string;
  serviceId: string;
  date: string;
  startTime: string;
  bookingSource?: BookingSource;
  isSqueezeIn?: boolean;
  notes?: string | null;
  idempotencyKey?: string | null;
}): Promise<AppointmentMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const result = await createAppointment({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: {
        appointmentKind: params.appointmentKind ?? "customer",
        customerProfileId: params.customerProfileId ?? null,
        consumerProfessionalProfileId:
          params.consumerProfessionalProfileId ?? null,
        professionalProfileId: params.professionalProfileId,
        serviceId: params.serviceId,
        date: params.date,
        startTime: params.startTime,
        bookingSource: params.bookingSource ?? "reception",
        isSqueezeIn: params.isSqueezeIn ?? false,
        notes: params.notes ?? null,
        idempotencyKey: params.idempotencyKey ?? null,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, appointment: result.appointment };
  } catch (error) {
    if (isDomainError(error)) {
      const suggested = Array.isArray(error.details?.suggestedStartMinutes)
        ? (error.details.suggestedStartMinutes as number[])
        : undefined;
      return {
        ok: false,
        error: error.message,
        conflict: error.code === "CONFLICT",
        suggestedStartMinutes: suggested,
      };
    }
    return { ok: false, error: "Não foi possível salvar o agendamento agora." };
  }
}

export async function rescheduleAppointmentAction(params: {
  organizationSlug: string;
  locationSlug: string;
  appointmentId: string;
  expectedVersion: number;
  professionalProfileId: string;
  date: string;
  startTime: string;
  durationMinutes?: number;
  isSqueezeIn?: boolean;
  notes?: string | null;
}): Promise<AppointmentMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const updated = await rescheduleAppointment({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      appointmentId: params.appointmentId,
      input: {
        expectedVersion: params.expectedVersion,
        professionalProfileId: params.professionalProfileId,
        date: params.date,
        startTime: params.startTime,
        durationMinutes: params.durationMinutes,
        isSqueezeIn: params.isSqueezeIn,
        notes: params.notes ?? null,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, appointment: updated };
  } catch (error) {
    if (isDomainError(error)) {
      const suggested = Array.isArray(error.details?.suggestedStartMinutes)
        ? (error.details.suggestedStartMinutes as number[])
        : undefined;
      return {
        ok: false,
        error: error.message,
        conflict: error.code === "CONFLICT",
        suggestedStartMinutes: suggested,
      };
    }
    return { ok: false, error: "Não foi possível remarcar o agendamento." };
  }
}

export async function transitionAppointmentStatusAction(params: {
  organizationSlug: string;
  locationSlug: string;
  appointmentId: string;
  expectedVersion: number;
  status: AppointmentStatus;
  cancellationReason?: string | null;
}): Promise<AppointmentMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const updated = await transitionAppointmentStatus({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      appointmentId: params.appointmentId,
      input: {
        expectedVersion: params.expectedVersion,
        status: params.status,
        cancellationReason: params.cancellationReason ?? null,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, appointment: updated };
  } catch (error) {
    if (isDomainError(error)) {
      return {
        ok: false,
        error: error.message,
        conflict: error.code === "CONFLICT",
      };
    }
    return {
      ok: false,
      error: "Não foi possível atualizar o status do agendamento.",
    };
  }
}

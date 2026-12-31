"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { PersonStatus } from "@/db/schema/people";
import type { ScheduleExceptionKind } from "@/db/schema/services";
import { isDomainError } from "@/lib/errors";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import {
  createScheduleException,
  deleteScheduleException,
  replaceLocationOperatingHours,
  replaceProfessionalWeeklySchedule,
} from "@/modules/availability/service";
import {
  createService,
  createServiceCategory,
  setServiceStatus,
  updateService,
  upsertProfessionalServiceLink,
} from "@/modules/services/service";

export async function createServiceCategoryAction(params: {
  organizationSlug: string;
  locationSlug: string;
  name: string;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    await createServiceCategory({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: { name: params.name },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: isDomainError(error)
        ? error.message
        : "Não foi possível criar a categoria.",
    };
  }
}

export async function saveServiceAction(params: {
  organizationSlug: string;
  locationSlug: string;
  serviceId?: string;
  expectedVersion?: number;
  name: string;
  categoryId: string | null;
  description: string | null;
  durationMinutes: number;
  priceCents: string | number | null;
  suggestedReturnDays?: string | number | null;
  bookable: boolean;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);

    if (params.serviceId) {
      await updateService({
        actor,
        organizationSlug: params.organizationSlug,
        locationSlug: params.locationSlug,
        serviceId: params.serviceId,
        input: {
          expectedVersion: params.expectedVersion ?? 1,
          name: params.name,
          categoryId: params.categoryId,
          description: params.description,
          durationMinutes: params.durationMinutes,
          priceCents: params.priceCents,
          suggestedReturnDays: params.suggestedReturnDays ?? null,
          bookable: params.bookable,
        },
        ipAddress: extractClientIp(hdrs),
        userAgent: hdrs.get("user-agent"),
      });
    } else {
      await createService({
        actor,
        organizationSlug: params.organizationSlug,
        locationSlug: params.locationSlug,
        input: {
          name: params.name,
          categoryId: params.categoryId,
          description: params.description,
          durationMinutes: params.durationMinutes,
          priceCents: params.priceCents,
          suggestedReturnDays: params.suggestedReturnDays ?? null,
          bookable: params.bookable,
        },
        ipAddress: extractClientIp(hdrs),
        userAgent: hdrs.get("user-agent"),
      });
    }

    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: isDomainError(error)
        ? error.message
        : "Não foi possível salvar o serviço.",
    };
  }
}

export async function setServiceStatusAction(params: {
  organizationSlug: string;
  locationSlug: string;
  serviceId: string;
  status: PersonStatus;
  expectedVersion: number;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    await setServiceStatus({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      serviceId: params.serviceId,
      input: {
        status: params.status,
        expectedVersion: params.expectedVersion,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: isDomainError(error)
        ? error.message
        : "Não foi possível alterar a situação do serviço.",
    };
  }
}

export async function upsertProfessionalServiceAction(params: {
  organizationSlug: string;
  locationSlug: string;
  professionalProfileId: string;
  serviceId: string;
  enabled: boolean;
  customDurationMinutes: string | number | null;
  customPriceCents: string | number | null;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    await upsertProfessionalServiceLink({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: {
        professionalProfileId: params.professionalProfileId,
        serviceId: params.serviceId,
        enabled: params.enabled,
        customDurationMinutes: params.customDurationMinutes,
        customPriceCents: params.customPriceCents,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: isDomainError(error)
        ? error.message
        : "Não foi possível atualizar a habilitação do serviço.",
    };
  }
}

export async function saveLocationOperatingHoursAction(params: {
  organizationSlug: string;
  locationSlug: string;
  intervals: Array<{ weekday: number; startMinute: string; endMinute: string }>;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    await replaceLocationOperatingHours({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: { intervals: params.intervals },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: isDomainError(error)
        ? error.message
        : "Não foi possível salvar os horários da unidade.",
    };
  }
}

export async function saveProfessionalWeeklyScheduleAction(params: {
  organizationSlug: string;
  locationSlug: string;
  professionalId: string;
  intervals: Array<{ weekday: number; startMinute: string; endMinute: string }>;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    await replaceProfessionalWeeklySchedule({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      professionalId: params.professionalId,
      input: { intervals: params.intervals },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: isDomainError(error)
        ? error.message
        : "Não foi possível salvar a disponibilidade semanal.",
    };
  }
}

export async function createScheduleExceptionAction(params: {
  organizationSlug: string;
  locationSlug: string;
  professionalId: string;
  exceptionDate: string;
  kind: ScheduleExceptionKind;
  allLocations: boolean;
  startTime: string | null;
  endTime: string | null;
  reason: string | null;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    await createScheduleException({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      professionalId: params.professionalId,
      input: {
        exceptionDate: params.exceptionDate,
        kind: params.kind,
        allLocations: params.allLocations,
        startTime: params.startTime,
        endTime: params.endTime,
        reason: params.reason,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: isDomainError(error)
        ? error.message
        : "Não foi possível registrar a exceção.",
    };
  }
}

export async function deleteScheduleExceptionAction(params: {
  organizationSlug: string;
  locationSlug: string;
  professionalId: string;
  exceptionId: string;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    await deleteScheduleException({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      professionalId: params.professionalId,
      exceptionId: params.exceptionId,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: isDomainError(error)
        ? error.message
        : "Não foi possível remover a exceção.",
    };
  }
}

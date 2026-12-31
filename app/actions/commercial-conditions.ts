"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { isDomainError } from "@/lib/errors";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import type { CommandDetailDTO } from "@/modules/commands/schemas";
import { revalidateCommandCommercialConditions } from "@/modules/commands/service";
import type {
  CommercialItemPreviewDTO,
  PersonCommercialConditionDTO,
} from "@/modules/commercial-conditions/schemas";
import {
  previewCommandCommercialItem,
  upsertPersonCommercialCondition,
} from "@/modules/commercial-conditions/service";

export type CommercialConditionActionResult<T = unknown> = {
  ok: boolean;
  error?: string;
  conflict?: boolean;
  data?: T;
};

function mapError(error: unknown, fallback: string): CommercialConditionActionResult<never> {
  if (isDomainError(error)) {
    return {
      ok: false,
      error: error.message,
      conflict: error.code === "CONFLICT",
    };
  }
  return { ok: false, error: fallback };
}

export async function upsertPersonCommercialConditionAction(params: {
  organizationSlug: string;
  locationSlug: string;
  personId: string;
  expectedVersion?: number;
  permanentDiscountBps: number | string;
  commissionOnly: boolean;
  reason: string;
  notes?: string | null;
}): Promise<CommercialConditionActionResult<PersonCommercialConditionDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await upsertPersonCommercialCondition({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: {
        personId: params.personId,
        expectedVersion: params.expectedVersion,
        permanentDiscountBps: params.permanentDiscountBps,
        commissionOnly: params.commissionOnly,
        reason: params.reason,
        notes: params.notes ?? null,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data };
  } catch (error) {
    return mapError(error, "Não foi possível salvar a condição comercial.");
  }
}

export async function previewCommandCommercialItemAction(params: {
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  serviceId: string;
  professionalProfileId: string;
  quantity?: number;
}): Promise<CommercialConditionActionResult<CommercialItemPreviewDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await previewCommandCommercialItem({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: {
        commandId: params.commandId,
        serviceId: params.serviceId,
        professionalProfileId: params.professionalProfileId,
        quantity: params.quantity ?? 1,
      },
    });
    return { ok: true, data };
  } catch (error) {
    return mapError(error, "Não foi possível calcular a prévia comercial.");
  }
}

export async function revalidateCommandCommercialConditionsAction(params: {
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  expectedVersion: number;
}): Promise<CommercialConditionActionResult<CommandDetailDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await revalidateCommandCommercialConditions({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      commandId: params.commandId,
      expectedVersion: params.expectedVersion,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data };
  } catch (error) {
    return mapError(error, "Não foi possível revalidar as condições comerciais da comanda.");
  }
}

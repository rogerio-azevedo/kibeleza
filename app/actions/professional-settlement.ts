"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { isDomainError } from "@/lib/errors";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import type {
  FortnightlySettlementHistoryItemDTO,
  FortnightlySettlementPreviewDTO,
  ProfessionalAdvanceItemDTO,
} from "@/modules/professional-settlement/schemas";
import {
  cancelProfessionalAdvance,
  confirmFortnightlySettlement,
  createProfessionalAdvance,
  createProfessionalSettlementAdjustment,
  previewFortnightlySettlement,
  reverseFortnightlySettlement,
} from "@/modules/professional-settlement/service";

export type SettlementActionResult<T = unknown> = {
  ok: boolean;
  error?: string;
  conflict?: boolean;
  data?: T;
};

function handleError(
  error: unknown,
  fallback: string,
): SettlementActionResult<never> {
  if (isDomainError(error)) {
    return {
      ok: false,
      error: error.message,
      conflict: error.code === "CONFLICT",
    };
  }
  return { ok: false, error: fallback };
}

export async function previewFortnightlySettlementAction(params: {
  organizationSlug: string;
  locationSlug: string;
  professionalProfileId: string;
  fortnightKey: string;
}): Promise<SettlementActionResult<FortnightlySettlementPreviewDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await previewFortnightlySettlement({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: {
        professionalProfileId: params.professionalProfileId,
        fortnightKey: params.fortnightKey,
      },
    });
    return { ok: true, data };
  } catch (error) {
    return handleError(
      error,
      "Não foi possível calcular a prévia do acerto quinzenal.",
    );
  }
}

export async function confirmFortnightlySettlementAction(params: {
  organizationSlug: string;
  locationSlug: string;
  professionalProfileId: string;
  fortnightKey: string;
  previewDigest: string;
  paymentReference?: string | null;
  notes?: string | null;
  idempotencyKey?: string | null;
}): Promise<SettlementActionResult<FortnightlySettlementHistoryItemDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const result = await confirmFortnightlySettlement({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: {
        professionalProfileId: params.professionalProfileId,
        fortnightKey: params.fortnightKey,
        previewDigest: params.previewDigest,
        paymentReference: params.paymentReference ?? null,
        notes: params.notes ?? null,
        idempotencyKey: params.idempotencyKey ?? null,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data: result.settlement };
  } catch (error) {
    return handleError(
      error,
      "Não foi possível confirmar o acerto quinzenal.",
    );
  }
}

export async function reverseFortnightlySettlementAction(params: {
  organizationSlug: string;
  locationSlug: string;
  payoutId: string;
  reason: string;
}): Promise<SettlementActionResult<{ reversed: true }>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await reverseFortnightlySettlement({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: {
        payoutId: params.payoutId,
        reason: params.reason,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data };
  } catch (error) {
    return handleError(error, "Não foi possível estornar o acerto.");
  }
}

export async function createProfessionalAdvanceAction(params: {
  organizationSlug: string;
  locationSlug: string;
  professionalProfileId: string;
  totalAmountCents: number;
  installmentsCount: number;
  firstFortnightKey: string;
  disbursementDate: string;
  financialAccountId?: string | null;
  paymentReference?: string | null;
  reason: string;
  idempotencyKey?: string | null;
}): Promise<SettlementActionResult<ProfessionalAdvanceItemDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const result = await createProfessionalAdvance({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: {
        professionalProfileId: params.professionalProfileId,
        totalAmountCents: params.totalAmountCents,
        installmentsCount: params.installmentsCount,
        firstFortnightKey: params.firstFortnightKey,
        disbursementDate: params.disbursementDate,
        financialAccountId: params.financialAccountId ?? null,
        paymentReference: params.paymentReference ?? null,
        reason: params.reason,
        idempotencyKey: params.idempotencyKey ?? null,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data: result.advance };
  } catch (error) {
    return handleError(
      error,
      "Não foi possível registrar o adiantamento.",
    );
  }
}

export async function cancelProfessionalAdvanceAction(params: {
  organizationSlug: string;
  locationSlug: string;
  advanceId: string;
  reason: string;
}): Promise<SettlementActionResult<{ cancelled: true }>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await cancelProfessionalAdvance({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: {
        advanceId: params.advanceId,
        reason: params.reason,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data };
  } catch (error) {
    return handleError(error, "Não foi possível cancelar o adiantamento.");
  }
}

export async function createProfessionalSettlementAdjustmentAction(params: {
  organizationSlug: string;
  locationSlug: string;
  professionalProfileId: string;
  adjustmentKind: "manual_credit" | "manual_debit";
  amountCents: number;
  occurredDate: string;
  reason: string;
}): Promise<SettlementActionResult<{ id: string }>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await createProfessionalSettlementAdjustment({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: {
        professionalProfileId: params.professionalProfileId,
        adjustmentKind: params.adjustmentKind,
        amountCents: params.amountCents,
        occurredDate: params.occurredDate,
        reason: params.reason,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data };
  } catch (error) {
    return handleError(
      error,
      "Não foi possível registrar o ajuste compensatório.",
    );
  }
}

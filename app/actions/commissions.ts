"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { isDomainError } from "@/lib/errors";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { getServerSession } from "@/modules/auth/session";
import type {
  CommissionEntryDTO,
  CommissionPayoutDTO,
  PayoutExpectation,
  CommissionRuleDTO,
  CommissionSettingsDTO,
} from "@/modules/commissions/schemas";
import {
  adjustCommissionEntry,
  createCommissionPayout,
  createCommissionRule,
  updateCommissionRule,
  updateOrganizationCommissionSettings,
} from "@/modules/commissions/service";

export type CommissionActionResult<T = undefined> = {
  ok: boolean;
  error?: string;
  data?: T;
};

async function requireActorAndMeta() {
  const actor = await getServerSession();
  if (!actor) return null;
  const h = await headers();
  return {
    actor,
    meta: {
      ipAddress: extractClientIp(h),
      userAgent: h.get("user-agent"),
    },
  };
}

function handleError<T>(error: unknown): CommissionActionResult<T> {
  if (isDomainError(error)) {
    return { ok: false, error: error.message };
  }
  return {
    ok: false,
    error: "Não foi possível concluir a operação de comissões. Tente novamente.",
  };
}

function revalidateCommissionPaths(orgSlug: string, locSlug: string) {
  revalidatePath(`/app/o/${orgSlug}/u/${locSlug}/comissoes`);
  revalidatePath(`/app/o/${orgSlug}/u/${locSlug}/servicos`);
  revalidatePath(`/app/o/${orgSlug}/u/${locSlug}/equipe`);
}

export async function updateCommissionSettingsAction(params: {
  organizationSlug: string;
  locationSlug: string;
  calculationBase: "net_service" | "gross_service" | "net_after_fees";
  recognitionPolicy: "on_close" | "on_settlement";
  expectedVersion?: number;
}): Promise<CommissionActionResult<CommissionSettingsDTO>> {
  const ctx = await requireActorAndMeta();
  if (!ctx) return { ok: false, error: "Sessão expirada. Faça login novamente." };

  try {
    const data = await updateOrganizationCommissionSettings({
      actor: ctx.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: {
        calculationBase: params.calculationBase,
        recognitionPolicy: params.recognitionPolicy,
        expectedVersion: params.expectedVersion,
      },
      ipAddress: ctx.meta.ipAddress,
      userAgent: ctx.meta.userAgent,
    });
    revalidateCommissionPaths(params.organizationSlug, params.locationSlug);
    return { ok: true, data };
  } catch (error) {
    return handleError(error);
  }
}

export async function createCommissionRuleAction(params: {
  organizationSlug: string;
  locationSlug: string;
  scopeType:
    | "organization_default"
    | "professional_default"
    | "service_default"
    | "professional_service";
  locationScope?: "all_locations" | "current_location";
  serviceId?: string | null;
  professionalProfileId?: string | null;
  ruleKind: "none" | "percentage" | "fixed";
  rateBps?: number | null;
  fixedCents?: number | null;
  calculationBaseOverride?:
    | "net_service"
    | "gross_service"
    | "net_after_fees"
    | null;
  effectiveFrom: string;
  effectiveUntil?: string | null;
  notes?: string | null;
}): Promise<CommissionActionResult<CommissionRuleDTO>> {
  const ctx = await requireActorAndMeta();
  if (!ctx) return { ok: false, error: "Sessão expirada. Faça login novamente." };

  try {
    const data = await createCommissionRule({
      actor: ctx.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: {
        scopeType: params.scopeType,
        locationScope: params.locationScope ?? "all_locations",
        serviceId: params.serviceId ?? null,
        professionalProfileId: params.professionalProfileId ?? null,
        ruleKind: params.ruleKind,
        rateBps: params.rateBps ?? null,
        fixedCents: params.fixedCents ?? null,
        calculationBaseOverride: params.calculationBaseOverride ?? null,
        effectiveFrom: params.effectiveFrom,
        effectiveUntil: params.effectiveUntil ?? null,
        notes: params.notes ?? null,
      },
      ipAddress: ctx.meta.ipAddress,
      userAgent: ctx.meta.userAgent,
    });
    revalidateCommissionPaths(params.organizationSlug, params.locationSlug);
    return { ok: true, data };
  } catch (error) {
    return handleError(error);
  }
}

export async function updateCommissionRuleAction(params: {
  organizationSlug: string;
  locationSlug: string;
  ruleId: string;
  expectedVersion: number;
  ruleKind?: "none" | "percentage" | "fixed";
  rateBps?: number | null;
  fixedCents?: number | null;
  calculationBaseOverride?:
    | "net_service"
    | "gross_service"
    | "net_after_fees"
    | null;
  effectiveFrom?: string;
  effectiveUntil?: string | null;
  status?: "active" | "inactive";
  notes?: string | null;
}): Promise<CommissionActionResult<CommissionRuleDTO>> {
  const ctx = await requireActorAndMeta();
  if (!ctx) return { ok: false, error: "Sessão expirada. Faça login novamente." };

  try {
    const data = await updateCommissionRule({
      actor: ctx.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      ruleId: params.ruleId,
      input: {
        expectedVersion: params.expectedVersion,
        ruleKind: params.ruleKind,
        rateBps: params.rateBps,
        fixedCents: params.fixedCents,
        calculationBaseOverride: params.calculationBaseOverride,
        effectiveFrom: params.effectiveFrom,
        effectiveUntil: params.effectiveUntil,
        status: params.status,
        notes: params.notes,
      },
      ipAddress: ctx.meta.ipAddress,
      userAgent: ctx.meta.userAgent,
    });
    revalidateCommissionPaths(params.organizationSlug, params.locationSlug);
    return { ok: true, data };
  } catch (error) {
    return handleError(error);
  }
}

export async function adjustCommissionEntryAction(params: {
  organizationSlug: string;
  locationSlug: string;
  entryId: string;
  deltaCents: number;
  reason: string;
}): Promise<CommissionActionResult<CommissionEntryDTO>> {
  const ctx = await requireActorAndMeta();
  if (!ctx) return { ok: false, error: "Sessão expirada. Faça login novamente." };

  try {
    const data = await adjustCommissionEntry({
      actor: ctx.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      entryId: params.entryId,
      input: {
        deltaCents: params.deltaCents,
        reason: params.reason,
      },
      ipAddress: ctx.meta.ipAddress,
      userAgent: ctx.meta.userAgent,
    });
    revalidateCommissionPaths(params.organizationSlug, params.locationSlug);
    return { ok: true, data };
  } catch (error) {
    return handleError(error);
  }
}

export async function createCommissionPayoutAction(params: {
  organizationSlug: string;
  locationSlug: string;
  professionalProfileId: string;
  entryIds: string[];
  tipIds: string[];
  expectedEntries: PayoutExpectation[];
  expectedTips: PayoutExpectation[];
  paymentReference?: string | null;
  notes?: string | null;
}): Promise<CommissionActionResult<CommissionPayoutDTO>> {
  const ctx = await requireActorAndMeta();
  if (!ctx) return { ok: false, error: "Sessão expirada. Faça login novamente." };

  try {
    const data = await createCommissionPayout({
      actor: ctx.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: {
        professionalProfileId: params.professionalProfileId,
        entryIds: params.entryIds,
        tipIds: params.tipIds,
        expectedEntries: params.expectedEntries,
        expectedTips: params.expectedTips,
        paymentReference: params.paymentReference ?? null,
        notes: params.notes ?? null,
      },
      ipAddress: ctx.meta.ipAddress,
      userAgent: ctx.meta.userAgent,
    });
    revalidateCommissionPaths(params.organizationSlug, params.locationSlug);
    return { ok: true, data };
  } catch (error) {
    return handleError(error);
  }
}

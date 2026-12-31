"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { isDomainError } from "@/lib/errors";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import type {
  CommandPaymentsSummaryDTO,
  PaymentMethodDTO,
  PaymentMethodRuleDTO,
} from "@/modules/payments/schemas";
import {
  cancelOrReverseCommandPayment,
  createPaymentMethod,
  createPaymentMethodRule,
  recordCommandPayment,
  updatePaymentMethod,
  updatePaymentMethodRule,
} from "@/modules/payments/service";

export type PaymentMethodMutationResult = {
  ok: boolean;
  error?: string;
  conflict?: boolean;
  method?: PaymentMethodDTO;
};

export type PaymentRuleMutationResult = {
  ok: boolean;
  error?: string;
  conflict?: boolean;
  rule?: PaymentMethodRuleDTO;
};

export type CommandPaymentMutationResult = {
  ok: boolean;
  error?: string;
  conflict?: boolean;
  summary?: CommandPaymentsSummaryDTO;
  commandVersion?: number;
};

export async function createPaymentMethodAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: Record<string, unknown>;
}): Promise<PaymentMethodMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const method = await createPaymentMethod({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: params.input,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, method };
  } catch (error) {
    if (isDomainError(error)) {
      return {
        ok: false,
        error: error.message,
        conflict: error.code === "CONFLICT",
      };
    }
    return { ok: false, error: "Não foi possível salvar o meio de pagamento." };
  }
}

export async function updatePaymentMethodAction(params: {
  organizationSlug: string;
  locationSlug: string;
  paymentMethodId: string;
  input: Record<string, unknown>;
}): Promise<PaymentMethodMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const method = await updatePaymentMethod({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      paymentMethodId: params.paymentMethodId,
      input: params.input,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, method };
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
      error: "Não foi possível atualizar o meio de pagamento.",
    };
  }
}

export async function createPaymentMethodRuleAction(params: {
  organizationSlug: string;
  locationSlug: string;
  paymentMethodId: string;
  input: Record<string, unknown>;
}): Promise<PaymentRuleMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const rule = await createPaymentMethodRule({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      paymentMethodId: params.paymentMethodId,
      input: params.input,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, rule };
  } catch (error) {
    if (isDomainError(error)) {
      return {
        ok: false,
        error: error.message,
        conflict: error.code === "CONFLICT",
      };
    }
    return { ok: false, error: "Não foi possível salvar a regra de taxa." };
  }
}

export async function updatePaymentMethodRuleAction(params: {
  organizationSlug: string;
  locationSlug: string;
  paymentMethodId: string;
  ruleId: string;
  input: Record<string, unknown>;
}): Promise<PaymentRuleMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const rule = await updatePaymentMethodRule({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      paymentMethodId: params.paymentMethodId,
      ruleId: params.ruleId,
      input: params.input,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, rule };
  } catch (error) {
    if (isDomainError(error)) {
      return {
        ok: false,
        error: error.message,
        conflict: error.code === "CONFLICT",
      };
    }
    return { ok: false, error: "Não foi possível atualizar a regra de taxa." };
  }
}

export async function recordCommandPaymentAction(params: {
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  input: Record<string, unknown>;
}): Promise<CommandPaymentMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const result = await recordCommandPayment({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      commandId: params.commandId,
      input: params.input,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return {
      ok: true,
      summary: result.summary,
      commandVersion: result.commandVersion,
    };
  } catch (error) {
    if (isDomainError(error)) {
      return {
        ok: false,
        error: error.message,
        conflict: error.code === "CONFLICT",
      };
    }
    return { ok: false, error: "Não foi possível registrar o pagamento." };
  }
}

export async function cancelOrReverseCommandPaymentAction(params: {
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  paymentId: string;
  expectedCommandVersion: number;
  mode: "void" | "reverse";
  reason: string;
}): Promise<CommandPaymentMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const result = await cancelOrReverseCommandPayment({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      commandId: params.commandId,
      paymentId: params.paymentId,
      input: {
        expectedCommandVersion: params.expectedCommandVersion,
        mode: params.mode,
        reason: params.reason,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return {
      ok: true,
      summary: result.summary,
      commandVersion: result.commandVersion,
    };
  } catch (error) {
    if (isDomainError(error)) {
      return {
        ok: false,
        error: error.message,
        conflict: error.code === "CONFLICT",
      };
    }
    return { ok: false, error: "Não foi possível estornar o pagamento." };
  }
}

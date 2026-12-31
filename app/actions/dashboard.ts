"use server";

import "server-only";
import { headers } from "next/headers";
import { isDomainError } from "@/lib/errors";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { generatePersonalizedCustomerMessage } from "@/modules/dashboard/message-ai";
import type {
  GeneratedCustomerMessageDTO,
  MessageOccasion,
  MessageTone,
} from "@/modules/dashboard/schemas";

export async function generateCustomerMessageAction(params: {
  organizationSlug: string;
  locationSlug: string;
  customerProfileId: string;
  occasion: MessageOccasion;
  tone: MessageTone;
  serviceName?: string | null;
  daysSinceLastVisit?: number | null;
  daysOverdue?: number | null;
  suggestedReturnDays?: number | null;
  variation?: number;
}): Promise<{
  ok: boolean;
  error?: string;
  data?: GeneratedCustomerMessageDTO;
}> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await generatePersonalizedCustomerMessage({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: {
        customerProfileId: params.customerProfileId,
        occasion: params.occasion,
        tone: params.tone,
        serviceName: params.serviceName ?? null,
        daysSinceLastVisit: params.daysSinceLastVisit ?? null,
        daysOverdue: params.daysOverdue ?? null,
        suggestedReturnDays: params.suggestedReturnDays ?? null,
        variation: params.variation ?? 0,
      },
    });
    return { ok: true, data };
  } catch (error) {
    return {
      ok: false,
      error: isDomainError(error)
        ? error.message
        : "Não foi possível gerar a sugestão de mensagem.",
    };
  }
}

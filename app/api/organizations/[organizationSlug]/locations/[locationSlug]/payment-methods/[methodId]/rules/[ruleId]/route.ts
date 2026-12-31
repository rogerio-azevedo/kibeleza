import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { updatePaymentMethodRule } from "@/modules/payments/service";

export async function PATCH(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      methodId: string;
      ruleId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, methodId, ruleId } =
      await context.params;
    const body = await request.json().catch(() => null);
    const rule = await updatePaymentMethodRule({
      actor,
      organizationSlug,
      locationSlug,
      paymentMethodId: methodId,
      ruleId,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json({ rule }, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

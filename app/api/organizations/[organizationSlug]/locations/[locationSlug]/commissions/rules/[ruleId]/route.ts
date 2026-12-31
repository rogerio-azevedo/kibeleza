import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { updateCommissionRule } from "@/modules/commissions/service";

export async function PATCH(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      ruleId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, ruleId } = await context.params;
    const body = await request.json().catch(() => null);
    const rule = await updateCommissionRule({
      actor,
      organizationSlug,
      locationSlug,
      ruleId,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });

    return NextResponse.json({ rule });
  } catch (error) {
    return toErrorResponse(error);
  }
}

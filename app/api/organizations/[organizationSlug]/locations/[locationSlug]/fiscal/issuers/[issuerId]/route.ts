import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { updateFiscalIssuer } from "@/modules/fiscal/issuers-service";

export async function PATCH(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      issuerId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, issuerId } = await context.params;
    const body = await request.json().catch(() => null);
    const issuer = await updateFiscalIssuer({
      actor,
      organizationSlug,
      locationSlug,
      issuerId,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json({ issuer }, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

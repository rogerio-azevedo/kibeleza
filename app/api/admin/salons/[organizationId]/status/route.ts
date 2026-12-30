import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { updateOrganizationStatus } from "@/modules/platform/service";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ organizationId: string }> },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationId } = await context.params;
    const body = await request.json().catch(() => null);
    const result = await updateOrganizationStatus(actor, organizationId, body, {
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json(result);
  } catch (error) {
    return toErrorResponse(error);
  }
}

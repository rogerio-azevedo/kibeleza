import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { getPlatformSalonDetail } from "@/modules/platform/service";

export async function GET(
  request: Request,
  context: { params: Promise<{ organizationId: string }> },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationId } = await context.params;
    const salon = await getPlatformSalonDetail(actor, organizationId, {
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json(salon);
  } catch (error) {
    return toErrorResponse(error);
  }
}

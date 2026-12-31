import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { recordCashSessionMovement } from "@/modules/finance/service";

export async function POST(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      sessionId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, sessionId } = await context.params;
    const body = await request.json().catch(() => null);
    const session = await recordCashSessionMovement({
      actor,
      organizationSlug,
      locationSlug,
      sessionId,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json({ session }, { status: 201 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

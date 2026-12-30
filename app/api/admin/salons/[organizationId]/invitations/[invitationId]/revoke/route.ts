import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { revokeOwnerInvitation } from "@/modules/platform/service";

export async function POST(
  request: Request,
  context: {
    params: Promise<{ organizationId: string; invitationId: string }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationId, invitationId } = await context.params;
    const result = await revokeOwnerInvitation(
      actor,
      organizationId,
      invitationId,
      {
        ipAddress: extractClientIp(request.headers),
        userAgent: request.headers.get("user-agent"),
      },
    );
    return NextResponse.json(result);
  } catch (error) {
    return toErrorResponse(error);
  }
}

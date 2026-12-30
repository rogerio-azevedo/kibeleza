import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { getServerSession } from "@/modules/auth/session";
import { acceptInvitationByToken } from "@/modules/invitations/service";

export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  try {
    const { token } = await context.params;
    const sessionActor = await getServerSession(request.headers);
    const body = await request.json().catch(() => null);
    const result = await acceptInvitationByToken({
      rawToken: token,
      body,
      sessionActor,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json(result);
  } catch (error) {
    return toErrorResponse(error);
  }
}

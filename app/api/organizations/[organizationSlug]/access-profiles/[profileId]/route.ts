import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { updateAccessProfile } from "@/modules/access-profiles/service";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";

export async function PATCH(
  request: Request,
  context: {
    params: Promise<{ organizationSlug: string; profileId: string }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, profileId } = await context.params;
    const body = await request.json().catch(() => null);
    const updated = await updateAccessProfile({
      actor,
      organizationSlug,
      profileId,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json(updated, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

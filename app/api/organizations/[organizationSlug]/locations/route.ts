import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { createOrganizationLocation } from "@/modules/locations/service";

export async function POST(
  request: Request,
  context: { params: Promise<{ organizationSlug: string }> },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug } = await context.params;
    const body = await request.json().catch(() => null);
    const created = await createOrganizationLocation({
      actor,
      organizationSlug,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

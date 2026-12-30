import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { listLocationMemberships } from "@/modules/memberships/service";

export async function GET(
  request: Request,
  context: {
    params: Promise<{ organizationSlug: string; locationSlug: string }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug } = await context.params;
    const items = await listLocationMemberships({
      actor,
      organizationSlug,
      locationSlug,
    });
    return NextResponse.json({ memberships: items });
  } catch (error) {
    return toErrorResponse(error);
  }
}

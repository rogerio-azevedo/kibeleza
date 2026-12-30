import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { getOrganizationOverview } from "@/modules/memberships/service";

export async function GET(
  request: Request,
  context: { params: Promise<{ organizationSlug: string }> },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug } = await context.params;
    const overview = await getOrganizationOverview({
      actor,
      organizationSlug,
    });
    return NextResponse.json(overview);
  } catch (error) {
    return toErrorResponse(error);
  }
}

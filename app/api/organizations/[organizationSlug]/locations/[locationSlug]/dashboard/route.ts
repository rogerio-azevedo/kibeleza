import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { getUnitHomeDashboard } from "@/modules/dashboard/service";

export async function GET(
  request: Request,
  context: {
    params: Promise<{ organizationSlug: string; locationSlug: string }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug } = await context.params;
    const dashboard = await getUnitHomeDashboard({
      actor,
      organizationSlug,
      locationSlug,
    });
    return NextResponse.json({ dashboard });
  } catch (error) {
    return toErrorResponse(error);
  }
}

import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { getCommissionsReport } from "@/modules/commissions/service";

export async function GET(
  request: Request,
  context: {
    params: Promise<{ organizationSlug: string; locationSlug: string }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug } = await context.params;
    const url = new URL(request.url);
    const report = await getCommissionsReport({
      actor,
      organizationSlug,
      locationSlug,
      startDate: url.searchParams.get("startDate") ?? undefined,
      endDate: url.searchParams.get("endDate") ?? undefined,
      professionalProfileId:
        url.searchParams.get("professionalProfileId") ?? undefined,
      serviceId: url.searchParams.get("serviceId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
    });

    return NextResponse.json({ report });
  } catch (error) {
    return toErrorResponse(error);
  }
}

import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { previewAvailability } from "@/modules/availability/service";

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
    const data = await previewAvailability({
      actor,
      organizationSlug,
      locationSlug,
      query: {
        professionalId: url.searchParams.get("professionalId") ?? "",
        date: url.searchParams.get("date") ?? "",
        serviceId: url.searchParams.get("serviceId"),
        durationMinutes: url.searchParams.get("durationMinutes") ?? undefined,
        stepMinutes: url.searchParams.get("stepMinutes") ?? "15",
      },
    });
    return NextResponse.json(data, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

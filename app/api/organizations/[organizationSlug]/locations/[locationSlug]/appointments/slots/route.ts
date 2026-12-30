import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { suggestAppointmentSlots } from "@/modules/appointments/service";
import { requireAuthenticatedActor } from "@/modules/auth/session";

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
    const data = await suggestAppointmentSlots({
      actor,
      organizationSlug,
      locationSlug,
      query: {
        date: url.searchParams.get("date") ?? "",
        professionalProfileId:
          url.searchParams.get("professionalProfileId") ?? "",
        serviceId: url.searchParams.get("serviceId") ?? "",
        excludeAppointmentId: url.searchParams.get("excludeAppointmentId"),
      },
    });
    return NextResponse.json(data, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

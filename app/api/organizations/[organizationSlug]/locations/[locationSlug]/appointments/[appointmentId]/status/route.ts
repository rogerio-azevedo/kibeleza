import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { transitionAppointmentStatus } from "@/modules/appointments/service";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";

export async function POST(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      appointmentId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, appointmentId } =
      await context.params;
    const body = await request.json().catch(() => null);
    const updated = await transitionAppointmentStatus({
      actor,
      organizationSlug,
      locationSlug,
      appointmentId,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json(updated, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

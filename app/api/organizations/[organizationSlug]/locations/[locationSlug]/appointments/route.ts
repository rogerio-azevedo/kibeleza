import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import {
  createAppointment,
  getDayAgendaBoard,
} from "@/modules/appointments/service";
import { extractClientIp } from "@/modules/auth/rate-limit";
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
    const board = await getDayAgendaBoard({
      actor,
      organizationSlug,
      locationSlug,
      date: url.searchParams.get("date"),
    });
    return NextResponse.json(board, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(
  request: Request,
  context: {
    params: Promise<{ organizationSlug: string; locationSlug: string }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug } = await context.params;
    const body = await request.json().catch(() => null);
    const result = await createAppointment({
      actor,
      organizationSlug,
      locationSlug,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json(result, {
      status: result.deduplicated ? 200 : 201,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import {
  getTeamMemberDetail,
  updateTeamMember,
} from "@/modules/team/service";

export async function GET(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      staffId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, staffId } = await context.params;
    const detail = await getTeamMemberDetail({
      actor,
      organizationSlug,
      locationSlug,
      staffId,
    });
    return NextResponse.json(detail, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function PATCH(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      staffId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, staffId } = await context.params;
    const body = await request.json().catch(() => null);
    const updated = await updateTeamMember({
      actor,
      organizationSlug,
      locationSlug,
      staffId,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json(updated, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

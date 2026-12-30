import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import {
  assignAccessProfileToMembership,
  revokeAccessProfileFromMembership,
} from "@/modules/access-profiles/service";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";

export async function POST(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      membershipId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, membershipId } =
      await context.params;
    const body = await request.json().catch(() => null);
    const result = await assignAccessProfileToMembership({
      actor,
      organizationSlug,
      locationSlug,
      membershipId,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function DELETE(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      membershipId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, membershipId } =
      await context.params;
    const body = await request.json().catch(() => null);
    const result = await revokeAccessProfileFromMembership({
      actor,
      organizationSlug,
      locationSlug,
      membershipId,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

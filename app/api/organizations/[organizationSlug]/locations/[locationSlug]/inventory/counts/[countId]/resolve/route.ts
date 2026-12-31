import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { resolveInventoryCount } from "@/modules/inventory/service";

export async function POST(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      countId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, countId } = await context.params;
    const body = await request.json().catch(() => null);
    const result = await resolveInventoryCount({
      actor,
      organizationSlug,
      locationSlug,
      countId,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

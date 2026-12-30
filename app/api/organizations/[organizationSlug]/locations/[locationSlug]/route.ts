import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { requireLocationAccess } from "@/modules/authorization/service";

export async function GET(
  request: Request,
  context: {
    params: Promise<{ organizationSlug: string; locationSlug: string }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug } = await context.params;
    const scope = await requireLocationAccess({
      userId: actor.userId,
      organizationSlug,
      locationSlug,
      requiredPermission: "operations:view",
    });
    return NextResponse.json(scope);
  } catch (error) {
    return toErrorResponse(error);
  }
}

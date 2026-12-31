import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { updateProduct04F } from "@/modules/inventory/service";

export async function PATCH(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      productId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, productId } = await context.params;
    const body = await request.json().catch(() => null);
    const product = await updateProduct04F({
      actor,
      organizationSlug,
      locationSlug,
      productId,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json({ product }, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

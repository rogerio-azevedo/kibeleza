import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { recordCustomerConsent } from "@/modules/customers/service";

export async function POST(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      customerId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, customerId } = await context.params;
    const body = await request.json().catch(() => null);
    const updated = await recordCustomerConsent({
      actor,
      organizationSlug,
      locationSlug,
      customerId,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json(updated, { status: 201 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

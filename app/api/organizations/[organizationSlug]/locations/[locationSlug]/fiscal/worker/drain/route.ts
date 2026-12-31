import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { drainFiscalQueueForUnit } from "@/modules/fiscal/operations-service";

export async function POST(
  request: Request,
  context: {
    params: Promise<{ organizationSlug: string; locationSlug: string }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug } = await context.params;
    const result = await drainFiscalQueueForUnit({
      actor,
      organizationSlug,
      locationSlug,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

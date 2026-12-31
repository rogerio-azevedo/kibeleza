import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { recalculateCommissions } from "@/modules/commissions/recalculation";

export async function POST(request: Request, context: {
  params: Promise<{ organizationSlug: string; locationSlug: string }>;
}) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug } = await context.params;
    const result = await recalculateCommissions({ actor, organizationSlug, locationSlug,
      input: await request.json().catch(() => null), ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent") });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return toErrorResponse(error); }
}

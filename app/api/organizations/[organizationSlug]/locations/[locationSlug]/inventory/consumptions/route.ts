import { metric } from "@vercel/functions";
import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { recordInternalConsumption } from "@/modules/inventory/service";

export async function POST(
  request: Request,
  context: {
    params: Promise<{ organizationSlug: string; locationSlug: string }>;
  },
) {
  const startedAt = performance.now();
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug } = await context.params;
    const body = await request.json().catch(() => null);
    const result = await recordInternalConsumption({
      actor,
      organizationSlug,
      locationSlug,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    metric("inventory.consumption_recorded", 1, { outcome: "success" });
    return NextResponse.json(result, {
      status: result.deduplicated ? 200 : 201,
    });
  } catch (error) {
    metric("inventory.consumption_recorded", 1, { outcome: "error" });
    return toErrorResponse(error);
  } finally {
    metric("inventory.consumption_duration_ms", performance.now() - startedAt);
  }
}

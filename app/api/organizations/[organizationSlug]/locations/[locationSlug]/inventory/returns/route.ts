import { metric } from "@vercel/functions";
import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { recordPhysicalReturn } from "@/modules/inventory/service";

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
    const result = await recordPhysicalReturn({
      actor,
      organizationSlug,
      locationSlug,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    metric("inventory.physical_return_recorded", 1, { outcome: "success" });
    return NextResponse.json(result, {
      status: result.deduplicated ? 200 : 201,
    });
  } catch (error) {
    metric("inventory.physical_return_recorded", 1, { outcome: "error" });
    return toErrorResponse(error);
  } finally {
    metric("inventory.physical_return_duration_ms", performance.now() - startedAt);
  }
}

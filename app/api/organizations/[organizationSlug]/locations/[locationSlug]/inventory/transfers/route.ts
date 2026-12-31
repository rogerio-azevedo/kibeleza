import { metric } from "@vercel/functions";
import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { transferStockBetweenLocations } from "@/modules/inventory/service";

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
    const result = await transferStockBetweenLocations({
      actor,
      organizationSlug,
      locationSlug,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    metric("inventory.transfer_recorded", 1, { outcome: "success" });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    metric("inventory.transfer_recorded", 1, { outcome: "error" });
    return toErrorResponse(error);
  } finally {
    metric("inventory.transfer_duration_ms", performance.now() - startedAt);
  }
}

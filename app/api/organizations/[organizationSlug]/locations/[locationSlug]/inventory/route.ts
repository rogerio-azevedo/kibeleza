import { metric } from "@vercel/functions";
import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { getInventoryDashboard } from "@/modules/inventory/service";

export async function GET(
  request: Request,
  context: {
    params: Promise<{ organizationSlug: string; locationSlug: string }>;
  },
) {
  const startedAt = performance.now();
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug } = await context.params;
    const dashboard = await getInventoryDashboard({
      actor,
      organizationSlug,
      locationSlug,
    });
    metric("inventory.dashboard_read", 1, { outcome: "success" });
    return NextResponse.json({ dashboard }, { status: 200 });
  } catch (error) {
    metric("inventory.dashboard_read", 1, { outcome: "error" });
    return toErrorResponse(error);
  } finally {
    metric("inventory.dashboard_duration_ms", performance.now() - startedAt);
  }
}

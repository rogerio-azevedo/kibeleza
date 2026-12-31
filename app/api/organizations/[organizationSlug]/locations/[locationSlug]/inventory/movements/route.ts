import { metric } from "@vercel/functions";
import { NextResponse } from "next/server";
import type { StockMovementType } from "@/db/schema/inventory";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import {
  listStockMovements,
  recordManualStockMovement,
} from "@/modules/inventory/service";

export async function GET(
  request: Request,
  context: {
    params: Promise<{ organizationSlug: string; locationSlug: string }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug } = await context.params;
    const url = new URL(request.url);
    const productId = url.searchParams.get("productId") ?? undefined;
    const movementType = (url.searchParams.get("movementType") ?? undefined) as
      | StockMovementType
      | undefined;
    const commandId = url.searchParams.get("commandId") ?? undefined;
    const movements = await listStockMovements({
      actor,
      organizationSlug,
      locationSlug,
      productId,
      movementType,
      commandId,
    });
    return NextResponse.json({ movements }, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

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
    const result = await recordManualStockMovement({
      actor,
      organizationSlug,
      locationSlug,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    metric("inventory.movement_recorded", 1, { outcome: "success" });
    return NextResponse.json(result, {
      status: result.deduplicated ? 200 : 201,
    });
  } catch (error) {
    metric("inventory.movement_recorded", 1, { outcome: "error" });
    return toErrorResponse(error);
  } finally {
    metric("inventory.movement_duration_ms", performance.now() - startedAt);
  }
}

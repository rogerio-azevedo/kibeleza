import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { createProduct, listProducts } from "@/modules/commands/service";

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
    const includeInactive = url.searchParams.get("includeInactive") === "true";
    const items = await listProducts({
      actor,
      organizationSlug,
      locationSlug,
      includeInactive,
    });
    return NextResponse.json({ products: items }, { status: 200 });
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
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug } = await context.params;
    const body = await request.json().catch(() => null);
    const product = await createProduct({
      actor,
      organizationSlug,
      locationSlug,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json({ product }, { status: 201 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

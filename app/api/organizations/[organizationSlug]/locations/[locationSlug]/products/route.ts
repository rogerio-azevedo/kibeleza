import { NextResponse } from "next/server";
import type { ProductPurpose } from "@/db/schema/inventory";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import {
  createProduct04F,
  listProductCatalog,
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
    const includeInactive = url.searchParams.get("includeInactive") === "true";
    const purpose = (url.searchParams.get("purpose") ?? undefined) as
      | ProductPurpose
      | "all"
      | undefined;
    const search = url.searchParams.get("search") ?? undefined;
    const lowStockOnly = url.searchParams.get("lowStockOnly") === "true";
    const items = await listProductCatalog({
      actor,
      organizationSlug,
      locationSlug,
      includeInactive,
      purpose,
      search,
      lowStockOnly,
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
    const product = await createProduct04F({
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

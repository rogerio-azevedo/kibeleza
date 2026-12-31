import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import {
  createCommissionRule,
  listCommissionRules,
} from "@/modules/commissions/service";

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
    const rules = await listCommissionRules({
      actor,
      organizationSlug,
      locationSlug,
      serviceId: url.searchParams.get("serviceId") ?? undefined,
      professionalProfileId:
        url.searchParams.get("professionalProfileId") ?? undefined,
      includeInactive: url.searchParams.get("includeInactive") === "true",
    });

    return NextResponse.json({ rules });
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
    const rule = await createCommissionRule({
      actor,
      organizationSlug,
      locationSlug,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });

    return NextResponse.json({ rule }, { status: 201 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

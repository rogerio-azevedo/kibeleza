import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { settleReceivable } from "@/modules/finance/service";

export async function POST(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      receivableId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, receivableId } =
      await context.params;
    const body = await request.json().catch(() => null);
    const receivable = await settleReceivable({
      actor,
      organizationSlug,
      locationSlug,
      receivableId,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json({ receivable }, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

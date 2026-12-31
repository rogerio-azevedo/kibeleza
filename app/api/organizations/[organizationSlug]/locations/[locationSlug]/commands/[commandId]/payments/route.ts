import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import {
  getCommandPaymentsSummary,
  recordCommandPayment,
} from "@/modules/payments/service";

export async function GET(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      commandId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, commandId } = await context.params;
    const summary = await getCommandPaymentsSummary({
      actor,
      organizationSlug,
      locationSlug,
      commandId,
    });
    return NextResponse.json({ summary }, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      commandId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, commandId } = await context.params;
    const body = await request.json().catch(() => null);
    const result = await recordCommandPayment({
      actor,
      organizationSlug,
      locationSlug,
      commandId,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json(result, {
      status: result.deduplicated ? 200 : 201,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

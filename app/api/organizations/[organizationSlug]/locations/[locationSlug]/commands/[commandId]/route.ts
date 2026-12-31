import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import {
  getCommandDetail,
  updateCommandGlobalDiscount,
  updateCommandNotes,
} from "@/modules/commands/service";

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
    const command = await getCommandDetail({
      actor,
      organizationSlug,
      locationSlug,
      commandId,
    });
    return NextResponse.json({ command }, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function PATCH(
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
    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    if (body && "globalDiscountCents" in body) {
      const command = await updateCommandGlobalDiscount({
        actor,
        organizationSlug,
        locationSlug,
        commandId,
        input: body,
        ipAddress: extractClientIp(request.headers),
        userAgent: request.headers.get("user-agent"),
      });
      return NextResponse.json({ command }, { status: 200 });
    }

    const command = await updateCommandNotes({
      actor,
      organizationSlug,
      locationSlug,
      commandId,
      input: body,
    });
    return NextResponse.json({ command }, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

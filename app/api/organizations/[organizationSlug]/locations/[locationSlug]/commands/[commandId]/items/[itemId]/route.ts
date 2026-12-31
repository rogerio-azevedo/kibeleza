import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import {
  removeCommandItem,
  updateCommandItem,
} from "@/modules/commands/service";

export async function PATCH(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      commandId: string;
      itemId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, commandId, itemId } =
      await context.params;
    const body = await request.json().catch(() => null);
    const command = await updateCommandItem({
      actor,
      organizationSlug,
      locationSlug,
      commandId,
      itemId,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json({ command }, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function DELETE(
  request: Request,
  context: {
    params: Promise<{
      organizationSlug: string;
      locationSlug: string;
      commandId: string;
      itemId: string;
    }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug, commandId, itemId } =
      await context.params;
    const body = await request.json().catch(() => null);
    const command = await removeCommandItem({
      actor,
      organizationSlug,
      locationSlug,
      commandId,
      itemId,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json({ command }, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

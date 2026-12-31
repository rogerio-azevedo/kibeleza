import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import {
  acknowledgeFiscalNotificationsForUser,
  pollFiscalNotificationsForUser,
} from "@/modules/fiscal/operations-service";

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
    const commandId = url.searchParams.get("commandId");
    const result = await pollFiscalNotificationsForUser({
      actor,
      organizationSlug,
      locationSlug,
      commandId,
    });
    return NextResponse.json(result, {
      status: 200,
      headers: { "cache-control": "private, no-store" },
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function PATCH(
  request: Request,
  context: {
    params: Promise<{ organizationSlug: string; locationSlug: string }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug } = await context.params;
    const body = await request.json().catch(() => null);
    const result = await acknowledgeFiscalNotificationsForUser({
      actor,
      organizationSlug,
      locationSlug,
      input: body,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

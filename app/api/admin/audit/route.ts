import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { listPlatformAuditEvents } from "@/modules/platform/service";

export async function GET(request: Request) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const events = await listPlatformAuditEvents(actor, 40, {
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json({ events });
  } catch (error) {
    return toErrorResponse(error);
  }
}

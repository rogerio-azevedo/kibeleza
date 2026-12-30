import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { listPlatformSalons, provisionSalon } from "@/modules/platform/service";

export async function GET(request: Request) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const url = new URL(request.url);
    const salons = await listPlatformSalons(
      actor,
      {
        search: url.searchParams.get("search") ?? undefined,
        status: url.searchParams.get("status") ?? undefined,
      },
      {
        ipAddress: extractClientIp(request.headers),
        userAgent: request.headers.get("user-agent"),
      },
    );
    return NextResponse.json({ salons });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const body = await request.json().catch(() => null);
    const result = await provisionSalon(actor, body, {
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

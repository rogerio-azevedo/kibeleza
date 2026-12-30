import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import { listAuthorizedContextsForUser } from "@/modules/contexts/service";

export async function GET(request: Request) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const contexts = await listAuthorizedContextsForUser(actor.userId);
    return NextResponse.json({
      user: {
        id: actor.userId,
        name: actor.name,
        email: actor.email,
      },
      ...contexts,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

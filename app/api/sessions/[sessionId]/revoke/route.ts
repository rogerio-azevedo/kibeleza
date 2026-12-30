import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import {
  requireAuthenticatedActor,
  revokeOwnSessionById,
} from "@/modules/auth/session";

export async function POST(
  request: Request,
  context: { params: Promise<{ sessionId: string }> },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { sessionId } = await context.params;
    const result = await revokeOwnSessionById(actor, sessionId);
    return NextResponse.json(result);
  } catch (error) {
    return toErrorResponse(error);
  }
}

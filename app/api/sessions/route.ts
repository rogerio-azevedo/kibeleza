import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import {
  listActiveUserSessions,
  requireAuthenticatedActor,
  revokeAllOtherOwnSessions,
} from "@/modules/auth/session";

export async function GET(request: Request) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const sessions = await listActiveUserSessions(actor);
    return NextResponse.json({ sessions });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const result = await revokeAllOtherOwnSessions(actor);
    return NextResponse.json(result);
  } catch (error) {
    return toErrorResponse(error);
  }
}

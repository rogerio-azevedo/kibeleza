import "server-only";
import { NextResponse } from "next/server";
import { isDomainError } from "./errors";

export function toErrorResponse(error: unknown): NextResponse {
  if (isDomainError(error)) {
    return NextResponse.json(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      },
      { status: error.status },
    );
  }

  return NextResponse.json(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "Não foi possível concluir a operação. Tente novamente.",
      },
    },
    { status: 500 },
  );
}

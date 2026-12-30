export type DomainErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "VALIDATION_ERROR"
  | "RATE_LIMITED"
  | "INVITATION_INVALID"
  | "ACCOUNT_INACTIVE"
  | "FEATURE_DISABLED";

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: DomainErrorCode,
    message: string,
    status?: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.status = status ?? defaultStatusForCode(code);
    this.details = details;
  }
}

function defaultStatusForCode(code: DomainErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "FORBIDDEN":
    case "ACCOUNT_INACTIVE":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "CONFLICT":
      return 409;
    case "RATE_LIMITED":
      return 429;
    case "VALIDATION_ERROR":
    case "INVITATION_INVALID":
      return 400;
    case "FEATURE_DISABLED":
      return 503;
  }
}

export function isDomainError(error: unknown): error is DomainError {
  return error instanceof DomainError;
}

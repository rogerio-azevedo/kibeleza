import "server-only";
import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { getDb } from "@/db";
import { user as userTable } from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAuditEvent } from "@/modules/audit/service";
import { getAuth } from "./auth";
import { consumeRateLimit, extractClientIp } from "./rate-limit";
import {
  confirmPasswordResetInputSchema,
  loginInputSchema,
  requestPasswordResetInputSchema,
} from "./schemas";
import { getServerSession } from "./session";

const GENERIC_LOGIN_ERROR = "E-mail ou senha inválidos.";
const GENERIC_RESET_REQUEST_MESSAGE =
  "Se o e-mail informado estiver cadastrado, enviaremos as instruções para redefinição de senha.";

export type AuthOperationResult =
  | { ok: true; message?: string }
  | { ok: false; error: string; fieldErrors?: Record<string, string> };

/**
 * Autenticação por e-mail/senha via Better Auth (server-only).
 * Normaliza e-mail (trim/lowercase), valida status da conta, aplica rate limit
 * e retorna sempre erro genérico sem revelar existência da conta.
 */
export async function signInWithEmailPassword(
  rawInput: unknown,
  requestHeaders?: Headers,
): Promise<{
  ok: true;
  userId: string;
  responseHeaders?: Headers;
}> {
  const parsed = loginInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados de acesso inválidos.",
    );
  }

  const hdrs = requestHeaders ?? (await headers());
  const ipAddress = extractClientIp(hdrs);
  const userAgent = hdrs.get("user-agent") ?? null;
  const { email, password } = parsed.data;

  await consumeRateLimit("login:ip", ipAddress, {
    windowSeconds: 60,
    max: 15,
  });
  await consumeRateLimit("login:email", email, {
    windowSeconds: 60,
    max: 6,
  });

  const db = getDb();
  const [existingUser] = await db
    .select({
      id: userTable.id,
      accountStatus: userTable.accountStatus,
    })
    .from(userTable)
    .where(eq(userTable.email, email))
    .limit(1);

  if (existingUser && existingUser.accountStatus !== "active") {
    await recordAuditEvent({
      actorUserId: existingUser.id,
      action: "auth.login.failed",
      targetType: "user",
      targetId: existingUser.id,
      outcome: "denied",
      metadata: { reason: "account_inactive" },
      ipAddress,
      userAgent,
    });
    throw new DomainError("UNAUTHENTICATED", GENERIC_LOGIN_ERROR);
  }

  const auth = getAuth();

  try {
    const response = await auth.api.signInEmail({
      body: {
        email,
        password,
      },
      headers: hdrs,
      returnHeaders: true,
    });

    const userId = response.response?.user?.id;
    if (!userId) {
      throw new DomainError("UNAUTHENTICATED", GENERIC_LOGIN_ERROR);
    }

    await recordAuditEvent({
      actorUserId: userId,
      action: "auth.login.succeeded",
      targetType: "user",
      targetId: userId,
      outcome: "succeeded",
      metadata: {},
      ipAddress,
      userAgent,
    });

    return {
      ok: true,
      userId,
      responseHeaders: response.headers,
    };
  } catch (error) {
    if (error instanceof DomainError) {
      throw error;
    }

    const status =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof (error as { statusCode?: unknown }).statusCode === "number"
        ? (error as { statusCode: number }).statusCode
        : null;

    if (status === 429) {
      throw new DomainError(
        "RATE_LIMITED",
        "Muitas tentativas de acesso. Aguarde alguns instantes e tente novamente.",
      );
    }

    await recordAuditEvent({
      actorUserId: existingUser?.id ?? null,
      action: "auth.login.failed",
      targetType: "auth",
      targetId: existingUser?.id ?? null,
      outcome: "failed",
      metadata: { reason: "invalid_credentials" },
      ipAddress,
      userAgent,
    });

    throw new DomainError("UNAUTHENTICATED", GENERIC_LOGIN_ERROR);
  }
}

export async function signOutCurrentSession(
  requestHeaders?: Headers,
): Promise<{ responseHeaders?: Headers }> {
  const hdrs = requestHeaders ?? (await headers());
  const ipAddress = extractClientIp(hdrs);
  const userAgent = hdrs.get("user-agent") ?? null;
  const actor = await getServerSession(hdrs);

  const auth = getAuth();
  const result = await auth.api.signOut({
    headers: hdrs,
    returnHeaders: true,
  });

  if (actor) {
    await recordAuditEvent({
      actorUserId: actor.userId,
      action: "auth.logout",
      targetType: "session",
      targetId: actor.sessionId,
      outcome: "succeeded",
      metadata: {},
      ipAddress,
      userAgent,
    });
  }

  return { responseHeaders: result.headers };
}

/**
 * Solicita redefinição de senha sem vazar se o e-mail existe no sistema.
 */
export async function requestPasswordResetByEmail(
  rawInput: unknown,
  requestHeaders?: Headers,
  redirectTo: string = "/redefinir-senha",
): Promise<{ ok: true; message: string }> {
  const parsed = requestPasswordResetInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Informe um e-mail válido.",
    );
  }

  const hdrs = requestHeaders ?? (await headers());
  const ipAddress = extractClientIp(hdrs);

  await consumeRateLimit("password-reset-request:ip", ipAddress, {
    windowSeconds: 60,
    max: 5,
  });
  await consumeRateLimit("password-reset-request:email", parsed.data.email, {
    windowSeconds: 300,
    max: 3,
  });

  const auth = getAuth();
  try {
    await auth.api.requestPasswordReset({
      body: {
        email: parsed.data.email,
        redirectTo,
      },
      headers: hdrs,
    });
  } catch (error) {
    const status =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof (error as { statusCode?: unknown }).statusCode === "number"
        ? (error as { statusCode: number }).statusCode
        : null;
    if (status === 429) {
      throw new DomainError(
        "RATE_LIMITED",
        "Muitas solicitações em sequência. Aguarde antes de tentar novamente.",
      );
    }
    // Não vazar detalhes internos nem existência de conta
  }

  return {
    ok: true,
    message: GENERIC_RESET_REQUEST_MESSAGE,
  };
}

/**
 * Conclui a redefinição de senha usando o token de uso único emitido pelo Better Auth.
 * Revoga sessões existentes (configurado via revokeSessionsOnPasswordReset: true).
 */
export async function confirmPasswordReset(
  rawInput: unknown,
  requestHeaders?: Headers,
): Promise<{ ok: true }> {
  const parsed = confirmPasswordResetInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados de redefinição inválidos.",
    );
  }

  const hdrs = requestHeaders ?? (await headers());
  const ipAddress = extractClientIp(hdrs);
  const userAgent = hdrs.get("user-agent") ?? null;

  await consumeRateLimit("password-reset-confirm:ip", ipAddress, {
    windowSeconds: 60,
    max: 8,
  });

  const auth = getAuth();
  try {
    await auth.api.resetPassword({
      body: {
        token: parsed.data.token,
        newPassword: parsed.data.newPassword,
      },
      headers: hdrs,
    });

    await recordAuditEvent({
      action: "auth.password_reset.completed",
      targetType: "password_reset",
      outcome: "succeeded",
      metadata: {},
      ipAddress,
      userAgent,
    });

    return { ok: true };
  } catch {
    await recordAuditEvent({
      action: "auth.password_reset.failed",
      targetType: "password_reset",
      outcome: "failed",
      metadata: { reason: "invalid_or_expired_token" },
      ipAddress,
      userAgent,
    });

    throw new DomainError(
      "VALIDATION_ERROR",
      "O link de redefinição é inválido ou expirou. Solicite uma nova recuperação.",
    );
  }
}

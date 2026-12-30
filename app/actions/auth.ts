"use server";

import "server-only";
import { headers } from "next/headers";
import { isDomainError } from "@/lib/errors";
import {
  confirmPasswordReset,
  requestPasswordResetByEmail,
  signInWithEmailPassword,
  signOutCurrentSession,
} from "@/modules/auth/service";
import {
  requireAuthenticatedActor,
  revokeAllOtherOwnSessions,
  revokeOwnSessionById,
} from "@/modules/auth/session";
import { listAuthorizedContextsForUser } from "@/modules/contexts/service";

export type LoginActionState = {
  ok: boolean;
  error?: string;
  redirectTo?: string;
};

export type PasswordResetRequestState = {
  ok: boolean;
  message?: string;
  error?: string;
};

export type PasswordResetConfirmState = {
  ok: boolean;
  message?: string;
  error?: string;
};

function sanitizeReturnPath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return null;
  }
  if (
    trimmed.startsWith("/app") ||
    trimmed.startsWith("/admin") ||
    trimmed.startsWith("/convite/")
  ) {
    return trimmed;
  }
  return null;
}

export async function loginAction(
  _prevState: LoginActionState,
  formData: FormData,
): Promise<LoginActionState> {
  const email = String(formData.get("email") ?? "");
  const password = String(formData.get("password") ?? "");
  const returnPath = sanitizeReturnPath(formData.get("retorno"));

  try {
    const hdrs = await headers();
    const result = await signInWithEmailPassword({ email, password }, hdrs);

    if (returnPath) {
      return { ok: true, redirectTo: returnPath };
    }

    const contexts = await listAuthorizedContextsForUser(result.userId);
    const destination =
      contexts.resolution.kind === "none" ? "/app" : contexts.resolution.href;

    return { ok: true, redirectTo: destination };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: "Não foi possível entrar agora. Tente novamente em instantes.",
    };
  }
}

export async function logoutAction(): Promise<{ ok: true }> {
  const hdrs = await headers();
  await signOutCurrentSession(hdrs);
  return { ok: true };
}

export async function requestPasswordResetAction(
  _prevState: PasswordResetRequestState,
  formData: FormData,
): Promise<PasswordResetRequestState> {
  const email = String(formData.get("email") ?? "");

  try {
    const hdrs = await headers();
    const result = await requestPasswordResetByEmail(
      { email },
      hdrs,
      "/redefinir-senha",
    );
    return { ok: true, message: result.message };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: "Não foi possível processar a solicitação agora.",
    };
  }
}

export async function confirmPasswordResetAction(
  _prevState: PasswordResetConfirmState,
  formData: FormData,
): Promise<PasswordResetConfirmState> {
  const token = String(formData.get("token") ?? "");
  const newPassword = String(formData.get("newPassword") ?? "");
  const confirmPassword = String(formData.get("confirmPassword") ?? "");

  if (newPassword !== confirmPassword) {
    return { ok: false, error: "A confirmação de senha não confere." };
  }

  try {
    const hdrs = await headers();
    await confirmPasswordReset({ token, newPassword }, hdrs);
    return {
      ok: true,
      message:
        "Senha redefinida com sucesso. Todas as sessões anteriores foram encerradas.",
    };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: "Não foi possível redefinir a senha. Solicite um novo link.",
    };
  }
}

export async function revokeSessionAction(
  sessionId: string,
): Promise<
  | { ok: true; revokedCurrent: boolean }
  | { ok: false; error: string }
> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const result = await revokeOwnSessionById(actor, sessionId);
    return { ok: true, revokedCurrent: result.revokedCurrent };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return { ok: false, error: "Não foi possível revogar a sessão." };
  }
}

export async function revokeOtherSessionsAction(): Promise<
  { ok: true; revokedCount: number } | { ok: false; error: string }
> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const result = await revokeAllOtherOwnSessions(actor);
    return { ok: true, revokedCount: result.revokedCount };
  } catch (error) {
    if (isDomainError(error)) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: "Não foi possível encerrar as demais sessões.",
    };
  }
}

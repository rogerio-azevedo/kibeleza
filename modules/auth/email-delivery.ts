import "server-only";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { getServerEnv } from "@/lib/env";
import { normalizeEmail } from "@/lib/format";
import { recordAuditEvent } from "@/modules/audit/service";

export type SyntheticPasswordResetMessage = {
  kind: "password_reset";
  toEmail: string;
  userName: string;
  resetUrl: string;
  token: string;
  createdAt: string;
};

const globalForOutbox = globalThis as typeof globalThis & {
  __kibelezaSyntheticOutbox?: SyntheticPasswordResetMessage[];
};

function getOutboxStore(): SyntheticPasswordResetMessage[] {
  if (!globalForOutbox.__kibelezaSyntheticOutbox) {
    globalForOutbox.__kibelezaSyntheticOutbox = [];
  }
  return globalForOutbox.__kibelezaSyntheticOutbox;
}

export function getSyntheticOutbox(): readonly SyntheticPasswordResetMessage[] {
  return [...getOutboxStore()];
}

export function clearSyntheticOutbox(): void {
  getOutboxStore().length = 0;
}

export function getEmailDeliveryMode(): "disabled" | "synthetic" {
  return getServerEnv().AUTH_EMAIL_DELIVERY;
}

/**
 * Adaptador configurável de entrega para recuperação de senha.
 * - `disabled`: padrão seguro enquanto nenhum provedor real de e-mail estiver contratado/configurado.
 * - `synthetic`: captura exclusivamente em homologação sintética/testes (nunca permitido em produção).
 * Nunca expõe tokens em respostas HTTP nem grava senhas/tokens em audit_events ou logs padrão.
 */
export async function deliverPasswordResetEmail(input: {
  userId: string;
  toEmail: string;
  userName: string;
  resetUrl: string;
  token: string;
}): Promise<{ delivered: boolean; mode: "disabled" | "synthetic" }> {
  const env = getServerEnv();
  const mode = env.AUTH_EMAIL_DELIVERY;

  if (mode === "disabled") {
    await recordAuditEvent({
      actorUserId: input.userId,
      action: "auth.password_reset.delivery_unconfigured",
      targetType: "user",
      targetId: input.userId,
      outcome: "failed",
      metadata: {
        deliveryMode: "disabled",
      },
    });
    return { delivered: false, mode: "disabled" };
  }

  const message: SyntheticPasswordResetMessage = {
    kind: "password_reset",
    toEmail: normalizeEmail(input.toEmail),
    userName: input.userName,
    resetUrl: input.resetUrl,
    token: input.token,
    createdAt: new Date().toISOString(),
  };

  getOutboxStore().push(message);

  if (env.AUTH_SYNTHETIC_OUTBOX_FILE) {
    const filePath = path.resolve(env.AUTH_SYNTHETIC_OUTBOX_FILE);
    await mkdir(path.dirname(filePath), { recursive: true });
    await appendFile(filePath, `${JSON.stringify(message)}\n`, "utf8");
  }

  await recordAuditEvent({
    actorUserId: input.userId,
    action: "auth.password_reset.requested",
    targetType: "user",
    targetId: input.userId,
    outcome: "succeeded",
    metadata: {
      deliveryMode: "synthetic",
    },
  });

  return { delivered: true, mode: "synthetic" };
}

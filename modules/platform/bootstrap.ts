import "server-only";
import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  account as accountTable,
  platformAdmins,
  user as userTable,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAuditEvent } from "@/modules/audit/service";
import {
  bootstrapSuperadminInputSchema,
  type BootstrapSuperadminInput,
} from "./schemas";

export type BootstrapSuperadminResult = {
  status:
    | "created_and_granted"
    | "already_bootstrapped"
    | "promoted_existing_account";
  userId: string;
  changed: boolean;
};

/**
 * Bootstrap explícito, transacional, idempotente e auditado do superadmin da plataforma.
 * - Usa exclusivamente o algoritmo de hash de senha do Better Auth (scrypt).
 * - Nunca persiste senha fora do hash nem exibe valores sensíveis.
 * - Idempotência estrita:
 *   * Se a conta já é superadmin ativa, não altera senha, nome nem papéis.
 *   * Se o acesso de superadmin foi revogado, recusa reativação silenciosa.
 *   * Se a conta já existe sem papel global, recusa alteração silenciosa salvo opt-in explícito
 *     (`allowPromoteExistingAccount: true`), e mesmo assim nunca altera a senha existente.
 */
export async function bootstrapPlatformSuperadmin(
  rawInput: Partial<BootstrapSuperadminInput>,
): Promise<BootstrapSuperadminResult> {
  const parsed = bootstrapSuperadminInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ??
        "Parâmetros de bootstrap do superadmin inválidos.",
    );
  }

  const data = parsed.data;
  const db = getDb();

  // Verifica antes se o usuário já existe para evitar gastar CPU com hash se não for criar conta.
  const [preExisting] = await db
    .select({ id: userTable.id })
    .from(userTable)
    .where(eq(userTable.email, data.email))
    .limit(1);

  const prehashedPassword = preExisting
    ? null
    : await hashPassword(data.password);

  return db.transaction(async (tx) => {
    const [existingUser] = await tx
      .select({
        id: userTable.id,
        accountStatus: userTable.accountStatus,
      })
      .from(userTable)
      .where(eq(userTable.email, data.email))
      .for("update");

    if (existingUser) {
      if (existingUser.accountStatus !== "active") {
        throw new DomainError(
          "CONFLICT",
          "A conta informada não está ativa e não pode receber bootstrap automático de superadmin.",
        );
      }

      const [existingAdmin] = await tx
        .select()
        .from(platformAdmins)
        .where(eq(platformAdmins.userId, existingUser.id))
        .for("update");

      if (existingAdmin) {
        if (existingAdmin.status === "active") {
          // Idempotente: não altera senha nem papéis silenciosamente.
          return {
            status: "already_bootstrapped",
            userId: existingUser.id,
            changed: false,
          };
        }

        throw new DomainError(
          "CONFLICT",
          "Esta conta possui registro de superadmin revogado; reativação silenciosa via bootstrap é bloqueada.",
        );
      }

      if (!data.allowPromoteExistingAccount) {
        throw new DomainError(
          "CONFLICT",
          "Já existe uma conta com este e-mail sem papel de superadmin. Para conceder acesso global sem alterar a senha existente, confirme explicitamente a promoção.",
        );
      }

      await tx.insert(platformAdmins).values({
        userId: existingUser.id,
        role: "superadmin",
        status: "active",
        grantedBy: "bootstrap_cli",
      });

      await recordAuditEvent(
        {
          actorUserId: existingUser.id,
          action: "platform.superadmin.bootstrapped",
          targetType: "platform_admin",
          targetId: existingUser.id,
          outcome: "succeeded",
          metadata: {
            mode: "promoted_existing_account",
            passwordModified: false,
          },
        },
        tx,
      );

      return {
        status: "promoted_existing_account",
        userId: existingUser.id,
        changed: true,
      };
    }

    const passwordHash = prehashedPassword ?? (await hashPassword(data.password));
    const userId = crypto.randomUUID();
    const now = new Date();

    await tx.insert(userTable).values({
      id: userId,
      name: data.name,
      email: data.email,
      emailVerified: true,
      accountStatus: "active",
      createdAt: now,
      updatedAt: now,
    });

    await tx.insert(accountTable).values({
      id: crypto.randomUUID(),
      accountId: userId,
      providerId: "credential",
      userId,
      password: passwordHash,
      createdAt: now,
      updatedAt: now,
    });

    await tx.insert(platformAdmins).values({
      userId,
      role: "superadmin",
      status: "active",
      grantedBy: "bootstrap_cli",
    });

    await recordAuditEvent(
      {
        actorUserId: userId,
        action: "platform.superadmin.bootstrapped",
        targetType: "platform_admin",
        targetId: userId,
        outcome: "succeeded",
        metadata: {
          mode: "created_and_granted",
        },
      },
      tx,
    );

    return {
      status: "created_and_granted",
      userId,
      changed: true,
    };
  });
}

import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../db/schema";
import { isLocalDatabaseUrl } from "../lib/db-url";
import { bootstrapSuperadminInputSchema } from "../modules/platform/schemas";

/**
 * Comando controlado e idempotente para bootstrap do superadmin global da plataforma.
 * Lê exclusivamente das variáveis de ambiente:
 *   - DATABASE_URL
 *   - SUPERADMIN_NAME
 *   - SUPERADMIN_EMAIL
 *   - SUPERADMIN_PASSWORD
 *
 * Proteções:
 * - Bloqueia banco remoto por padrão; exige ALLOW_REMOTE_BOOTSTRAP=true para execução autorizada.
 * - NUNCA exibe senhas, hashes, e-mails ou DATABASE_URL no terminal.
 * - Idempotente: conta existente já superadmin não tem senha nem papel alterados silenciosamente.
 * - Não altera senha de conta pré-existente; promoção exige flag --grant-existing.
 */
async function main() {
  const databaseUrl = process.env.DATABASE_URL?.trim() ?? "";
  if (!databaseUrl) {
    throw new Error("DATABASE_URL é obrigatória.");
  }

  const allowRemote = process.env.ALLOW_REMOTE_BOOTSTRAP === "true";
  const isLocal = isLocalDatabaseUrl(databaseUrl);
  if (!isLocal && !allowRemote) {
    throw new Error(
      "Bootstrap bloqueado por segurança: DATABASE_URL não é local. Execute com ALLOW_REMOTE_BOOTSTRAP=true somente após revisão e autorização explícita.",
    );
  }

  const allowPromoteExistingAccount = process.argv.includes("--grant-existing");

  const parsed = bootstrapSuperadminInputSchema.safeParse({
    name: process.env.SUPERADMIN_NAME ?? "",
    email: process.env.SUPERADMIN_EMAIL ?? "",
    password: process.env.SUPERADMIN_PASSWORD ?? "",
    allowPromoteExistingAccount,
  });

  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
      .join("; ");
    throw new Error(`Variáveis de bootstrap inválidas: ${issues}`);
  }

  const data = parsed.data;
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 1,
    ssl: isLocal ? false : { rejectUnauthorized: true },
  });
  const db = drizzle(pool, { schema });

  try {
    const [preExisting] = await db
      .select({ id: schema.user.id })
      .from(schema.user)
      .where(eq(schema.user.email, data.email))
      .limit(1);

    const passwordHash = preExisting
      ? null
      : await hashPassword(data.password);

    const outcome = await db.transaction(async (tx) => {
      const [existingUser] = await tx
        .select({
          id: schema.user.id,
          accountStatus: schema.user.accountStatus,
        })
        .from(schema.user)
        .where(eq(schema.user.email, data.email))
        .for("update");

      if (existingUser) {
        if (existingUser.accountStatus !== "active") {
          throw new Error(
            "A conta informada não está ativa; bootstrap recusado.",
          );
        }

        const [existingAdmin] = await tx
          .select()
          .from(schema.platformAdmins)
          .where(eq(schema.platformAdmins.userId, existingUser.id))
          .for("update");

        if (existingAdmin) {
          if (existingAdmin.status === "active") {
            return { status: "already_bootstrapped" as const };
          }
          throw new Error(
            "Registro de superadmin revogado para esta conta; reativação silenciosa bloqueada.",
          );
        }

        if (!data.allowPromoteExistingAccount) {
          throw new Error(
            "Já existe conta para este e-mail sem papel de superadmin. Use --grant-existing se desejar conceder o papel global sem alterar a senha existente.",
          );
        }

        await tx.insert(schema.platformAdmins).values({
          userId: existingUser.id,
          role: "superadmin",
          status: "active",
          grantedBy: "bootstrap_cli",
        });

        await tx.insert(schema.auditEvents).values({
          actorUserId: existingUser.id,
          action: "platform.superadmin.bootstrapped",
          targetType: "platform_admin",
          targetId: existingUser.id,
          outcome: "succeeded",
          metadata: {
            mode: "promoted_existing_account",
            passwordModified: false,
          },
        });

        return { status: "promoted_existing_account" as const };
      }

      const finalHash = passwordHash ?? (await hashPassword(data.password));
      const userId = crypto.randomUUID();
      const now = new Date();

      await tx.insert(schema.user).values({
        id: userId,
        name: data.name,
        email: data.email,
        emailVerified: true,
        accountStatus: "active",
        createdAt: now,
        updatedAt: now,
      });

      await tx.insert(schema.account).values({
        id: crypto.randomUUID(),
        accountId: userId,
        providerId: "credential",
        userId,
        password: finalHash,
        createdAt: now,
        updatedAt: now,
      });

      await tx.insert(schema.platformAdmins).values({
        userId,
        role: "superadmin",
        status: "active",
        grantedBy: "bootstrap_cli",
      });

      await tx.insert(schema.auditEvents).values({
        actorUserId: userId,
        action: "platform.superadmin.bootstrapped",
        targetType: "platform_admin",
        targetId: userId,
        outcome: "succeeded",
        metadata: { mode: "created_and_granted" },
      });

      return { status: "created_and_granted" as const };
    });

    if (outcome.status === "already_bootstrapped") {
      console.log(
        "Bootstrap de superadmin idempotente: conta já possui acesso global ativo (nenhuma alteração aplicada).",
      );
    } else if (outcome.status === "promoted_existing_account") {
      console.log(
        "Bootstrap de superadmin concluído: papel global concedido à conta existente sem alterar a senha.",
      );
    } else {
      console.log(
        "Bootstrap de superadmin concluído: conta criada via Better Auth (hash seguro) com acesso global ativo.",
      );
    }
    console.log(
      "Lembrete de segurança: remova SUPERADMIN_PASSWORD do ambiente após confirmar o primeiro acesso e nunca a mantenha no runtime da Vercel.",
    );
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(
    "Falha no bootstrap do superadmin:",
    err instanceof Error ? err.message : "Erro inesperado",
  );
  process.exitCode = 1;
});

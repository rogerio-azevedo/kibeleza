import "server-only";
import { z } from "zod";

const emailDeliveryModeSchema = z.enum(["disabled", "synthetic"]);

const serverEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL é obrigatória."),
  BETTER_AUTH_SECRET: z
    .string()
    .min(32, "BETTER_AUTH_SECRET deve ter pelo menos 32 caracteres."),
  BETTER_AUTH_URL: z.string().url().optional(),
  AUTH_EMAIL_DELIVERY: emailDeliveryModeSchema.default("disabled"),
  AUTH_SYNTHETIC_OUTBOX_FILE: z.string().min(1).optional(),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(30).default(5),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export function getDatabaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error("DATABASE_URL não configurada no ambiente do servidor.");
  }
  return url;
}

export function getServerEnv(): ServerEnv {
  const parsed = serverEnvSchema.safeParse({
    NODE_ENV: process.env.NODE_ENV,
    DATABASE_URL: process.env.DATABASE_URL,
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
    BETTER_AUTH_URL: process.env.BETTER_AUTH_URL || undefined,
    AUTH_EMAIL_DELIVERY: process.env.AUTH_EMAIL_DELIVERY || "disabled",
    AUTH_SYNTHETIC_OUTBOX_FILE: process.env.AUTH_SYNTHETIC_OUTBOX_FILE || undefined,
    DB_POOL_MAX: process.env.DB_POOL_MAX || 5,
  });

  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Configuração de ambiente inválida: ${issues}`);
  }

  if (
    parsed.data.NODE_ENV === "production" &&
    parsed.data.AUTH_EMAIL_DELIVERY === "synthetic"
  ) {
    throw new Error(
      "AUTH_EMAIL_DELIVERY=synthetic não é permitido em produção.",
    );
  }

  return parsed.data;
}

export {
  assertIsolatedLocalDatabase,
  isLocalDatabaseUrl,
} from "./db-url";

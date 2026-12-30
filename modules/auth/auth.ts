import "server-only";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { getDb } from "@/db";
import * as schema from "@/db/schema";
import { BRAND } from "@/lib/brand";
import { getServerEnv } from "@/lib/env";
import { normalizeEmail } from "@/lib/format";
import { deliverPasswordResetEmail } from "./email-delivery";

export const AUTH_COOKIE_PREFIX = "kibeleza";

function buildAuthInstance() {
  const env = getServerEnv();
  const isProduction = env.NODE_ENV === "production";

  return betterAuth({
    appName: BRAND.name,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    database: drizzleAdapter(getDb(), {
      provider: "pg",
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
        rateLimit: schema.rateLimit,
      },
    }),
    user: {
      additionalFields: {
        accountStatus: {
          type: "string",
          required: true,
          defaultValue: "active",
          input: false,
        },
      },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      autoSignIn: false,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      async sendResetPassword({ user, url, token }) {
        await deliverPasswordResetEmail({
          userId: user.id,
          toEmail: user.email,
          userName: user.name,
          resetUrl: url,
          token,
        });
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      storeSessionInDatabase: true,
      cookieCache: {
        enabled: false,
      },
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 60,
      customRules: {
        "/sign-in/email": {
          window: 60,
          max: 5,
        },
        "/request-password-reset": {
          window: 60,
          max: 3,
        },
        "/reset-password": {
          window: 60,
          max: 5,
        },
      },
    },
    advanced: {
      cookiePrefix: AUTH_COOKIE_PREFIX,
      useSecureCookies: isProduction,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: isProduction,
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (userInput) => ({
            data: {
              ...userInput,
              email: normalizeEmail(userInput.email),
            },
          }),
        },
        update: {
          before: async (userInput) => ({
            data: {
              ...userInput,
              ...(typeof userInput.email === "string"
                ? { email: normalizeEmail(userInput.email) }
                : {}),
            },
          }),
        },
      },
    },
    plugins: [nextCookies()],
  });
}

export type AuthInstance = ReturnType<typeof buildAuthInstance>;

const globalForAuth = globalThis as typeof globalThis & {
  __kibelezaAuth?: {
    instance: AuthInstance;
    cacheKey: string;
  };
};

/**
 * Inicialização preguiçosa da instância do Better Auth (build-safe).
 * Se DATABASE_URL/BETTER_AUTH_SECRET/BETTER_AUTH_URL mudarem em testes, recria a instância.
 */
export function getAuth(): AuthInstance {
  const cacheKey = [
    process.env.DATABASE_URL ?? "",
    process.env.BETTER_AUTH_SECRET ?? "",
    process.env.BETTER_AUTH_URL ?? "",
    process.env.AUTH_EMAIL_DELIVERY ?? "",
    process.env.NODE_ENV ?? "",
  ].join("|");

  if (globalForAuth.__kibelezaAuth?.cacheKey === cacheKey) {
    return globalForAuth.__kibelezaAuth.instance;
  }

  const instance = buildAuthInstance();
  globalForAuth.__kibelezaAuth = { instance, cacheKey };
  return instance;
}

export function resetAuthInstanceForTests(): void {
  globalForAuth.__kibelezaAuth = undefined;
}

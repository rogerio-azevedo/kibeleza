import "server-only";
import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { rateLimit } from "@/db/schema";
import { DomainError } from "@/lib/errors";

export type RateLimitConfig = {
  windowSeconds: number;
  max: number;
};

export function extractClientIp(requestHeaders?: Headers | null): string {
  if (!requestHeaders) return "unknown";
  const forwarded = requestHeaders.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 80);
  }
  const realIp = requestHeaders.get("x-real-ip")?.trim();
  if (realIp) return realIp.slice(0, 80);
  return "local";
}

function hashRateLimitKey(rawKey: string): string {
  return `app:${crypto.createHash("sha256").update(rawKey).digest("hex").slice(0, 48)}`;
}

/**
 * Rate limit persistido no PostgreSQL (compatível com Fluid Compute/serverless).
 * Lança DomainError("RATE_LIMITED") quando o limite na janela é excedido.
 */
export async function consumeRateLimit(
  namespace: string,
  identifier: string,
  config: RateLimitConfig,
): Promise<{ remaining: number }> {
  const db = getDb();
  const key = hashRateLimitKey(`${namespace}:${identifier}`);
  const now = Date.now();
  const windowMs = config.windowSeconds * 1000;

  const result = await db.transaction(async (tx) => {
    const existingRows = await tx
      .select()
      .from(rateLimit)
      .where(eq(rateLimit.key, key))
      .for("update");

    const existing = existingRows[0];

    if (!existing) {
      await tx.insert(rateLimit).values({
        id: crypto.randomUUID(),
        key,
        count: 1,
        lastRequest: now,
      });
      return { allowed: true, remaining: Math.max(0, config.max - 1) };
    }

    if (now - existing.lastRequest >= windowMs) {
      await tx
        .update(rateLimit)
        .set({ count: 1, lastRequest: now })
        .where(eq(rateLimit.id, existing.id));
      return { allowed: true, remaining: Math.max(0, config.max - 1) };
    }

    if (existing.count >= config.max) {
      return { allowed: false, remaining: 0 };
    }

    const nextCount = existing.count + 1;
    await tx
      .update(rateLimit)
      .set({ count: nextCount, lastRequest: now })
      .where(eq(rateLimit.id, existing.id));

    return { allowed: true, remaining: Math.max(0, config.max - nextCount) };
  });

  if (!result.allowed) {
    throw new DomainError(
      "RATE_LIMITED",
      "Muitas tentativas em sequência. Aguarde alguns instantes e tente novamente.",
    );
  }

  return { remaining: result.remaining };
}

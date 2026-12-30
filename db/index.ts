import "server-only";
import { attachDatabasePool } from "@vercel/functions";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { getDatabaseUrl, isLocalDatabaseUrl } from "@/lib/env";
import * as schema from "./schema";

export type Database = NodePgDatabase<typeof schema>;

type GlobalDbCache = {
  pool: Pool | null;
  db: Database | null;
  connectionString: string | null;
};

const globalForDb = globalThis as typeof globalThis & {
  __kibelezaDbCache?: GlobalDbCache;
};

function getCache(): GlobalDbCache {
  if (!globalForDb.__kibelezaDbCache) {
    globalForDb.__kibelezaDbCache = {
      pool: null,
      db: null,
      connectionString: null,
    };
  }
  return globalForDb.__kibelezaDbCache;
}

function createPool(connectionString: string): Pool {
  const poolMaxRaw = Number(process.env.DB_POOL_MAX ?? 5);
  const max =
    Number.isFinite(poolMaxRaw) && poolMaxRaw >= 1 && poolMaxRaw <= 30
      ? Math.floor(poolMaxRaw)
      : 5;

  const isLocal = isLocalDatabaseUrl(connectionString);
  const pool = new Pool({
    connectionString,
    max,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
    ssl: isLocal ? false : { rejectUnauthorized: true },
  });

  if (process.env.VERCEL === "1") {
    attachDatabasePool(pool);
  }

  return pool;
}

/**
 * Inicialização preguiçosa (build-safe): não abre conexão durante `next build`.
 * Compatível com PostgreSQL local descartável (testes/dev) e Neon/Fluid Compute na Vercel,
 * preservando transações interativas (`db.transaction`).
 */
export function getPool(): Pool {
  const connectionString = getDatabaseUrl();
  const cache = getCache();

  if (cache.pool && cache.connectionString === connectionString) {
    return cache.pool;
  }

  if (cache.pool) {
    void cache.pool.end().catch(() => {});
  }

  cache.pool = createPool(connectionString);
  cache.db = drizzle(cache.pool, { schema });
  cache.connectionString = connectionString;
  return cache.pool;
}

export function getDb(): Database {
  const connectionString = getDatabaseUrl();
  const cache = getCache();

  if (cache.db && cache.connectionString === connectionString) {
    return cache.db;
  }

  getPool();
  return cache.db!;
}

export async function closeDb(): Promise<void> {
  const cache = getCache();
  if (cache.pool) {
    const pool = cache.pool;
    cache.pool = null;
    cache.db = null;
    cache.connectionString = null;
    await pool.end();
  }
}

export { schema };

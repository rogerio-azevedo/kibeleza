import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { isLocalDatabaseUrl } from "../lib/db-url";

export async function runMigrations(
  databaseUrl: string,
  options?: { allowRemote?: boolean },
): Promise<void> {
  if (!databaseUrl) {
    throw new Error("DATABASE_URL é obrigatória para executar migrações.");
  }

  if (!isLocalDatabaseUrl(databaseUrl) && !options?.allowRemote) {
    throw new Error(
      "Migração bloqueada por segurança: DATABASE_URL não é local. Use ALLOW_REMOTE_MIGRATION=true somente após revisão e autorização explícita.",
    );
  }

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 1,
    ssl: isLocalDatabaseUrl(databaseUrl) ? false : { rejectUnauthorized: true },
  });

  try {
    const db = drizzle(pool);
    const migrationsFolder = path.resolve(process.cwd(), "drizzle");
    await migrate(db, { migrationsFolder });
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  const databaseUrl = process.env.DATABASE_URL ?? "";
  const allowRemote = process.env.ALLOW_REMOTE_MIGRATION === "true";

  runMigrations(databaseUrl, { allowRemote })
    .then(() => {
      console.log("Migrações aplicadas com sucesso.");
    })
    .catch((err) => {
      console.error("Falha ao aplicar migrações:", err instanceof Error ? err.message : err);
      process.exitCode = 1;
    });
}

export function isLocalDatabaseUrl(databaseUrl: string): boolean {
  try {
    const parsed = new URL(databaseUrl);
    return (
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "::1"
    );
  } catch {
    return false;
  }
}

export function assertIsolatedLocalDatabase(
  databaseUrl: string,
  contextLabel: string,
): void {
  if (!isLocalDatabaseUrl(databaseUrl)) {
    throw new Error(
      `[${contextLabel}] Operação bloqueada: DATABASE_URL não aponta para um PostgreSQL local isolado (localhost/127.0.0.1).`,
    );
  }
}

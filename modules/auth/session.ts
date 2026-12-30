import "server-only";
import { and, desc, eq, gt, ne } from "drizzle-orm";
import { headers } from "next/headers";
import { getDb } from "@/db";
import { session as sessionTable, user as userTable } from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAuditEvent } from "@/modules/audit/service";
import { getAuth } from "./auth";

export type AuthenticatedActor = {
  userId: string;
  sessionId: string;
  email: string;
  name: string;
  accountStatus: "active";
  sessionExpiresAt: Date;
};

export type UserSessionDTO = {
  id: string;
  isCurrent: boolean;
  createdAt: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
};

/**
 * Valida a sessão diretamente no PostgreSQL via Better Auth e confirma
 * que a conta permanece ativa (revogação imediata na próxima requisição).
 */
export async function getServerSession(
  requestHeaders?: Headers,
): Promise<AuthenticatedActor | null> {
  const hdrs = requestHeaders ?? (await headers());
  const auth = getAuth();

  const result = await auth.api.getSession({
    headers: hdrs,
  });

  if (!result?.session || !result?.user) {
    return null;
  }

  const db = getDb();
  const [accountRow] = await db
    .select({
      id: userTable.id,
      email: userTable.email,
      name: userTable.name,
      accountStatus: userTable.accountStatus,
    })
    .from(userTable)
    .where(eq(userTable.id, result.user.id))
    .limit(1);

  if (!accountRow || accountRow.accountStatus !== "active") {
    await db
      .delete(sessionTable)
      .where(eq(sessionTable.id, result.session.id));

    await recordAuditEvent({
      actorUserId: result.user.id,
      action: "auth.session.rejected_inactive_account",
      targetType: "session",
      targetId: result.session.id,
      outcome: "denied",
      metadata: {
        accountStatus: accountRow?.accountStatus ?? "missing",
      },
    });
    return null;
  }

  const expiresAt = new Date(result.session.expiresAt);
  if (expiresAt.getTime() <= Date.now()) {
    return null;
  }

  return {
    userId: accountRow.id,
    sessionId: result.session.id,
    email: accountRow.email,
    name: accountRow.name,
    accountStatus: "active",
    sessionExpiresAt: expiresAt,
  };
}

export async function requireAuthenticatedActor(
  requestHeaders?: Headers,
): Promise<AuthenticatedActor> {
  const actor = await getServerSession(requestHeaders);
  if (!actor) {
    throw new DomainError(
      "UNAUTHENTICATED",
      "Sessão inválida ou expirada. Faça login novamente.",
    );
  }
  return actor;
}

export async function listActiveUserSessions(
  actor: AuthenticatedActor,
): Promise<UserSessionDTO[]> {
  const db = getDb();
  const rows = await db
    .select({
      id: sessionTable.id,
      createdAt: sessionTable.createdAt,
      expiresAt: sessionTable.expiresAt,
      ipAddress: sessionTable.ipAddress,
      userAgent: sessionTable.userAgent,
    })
    .from(sessionTable)
    .where(
      and(
        eq(sessionTable.userId, actor.userId),
        gt(sessionTable.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(sessionTable.createdAt));

  return rows.map((row) => ({
    id: row.id,
    isCurrent: row.id === actor.sessionId,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    ipAddress: row.ipAddress,
    userAgent: row.userAgent,
  }));
}

export async function revokeOwnSessionById(
  actor: AuthenticatedActor,
  targetSessionId: string,
): Promise<{ revoked: boolean; revokedCurrent: boolean }> {
  const db = getDb();

  const deleted = await db
    .delete(sessionTable)
    .where(
      and(
        eq(sessionTable.id, targetSessionId),
        eq(sessionTable.userId, actor.userId),
      ),
    )
    .returning({ id: sessionTable.id });

  if (deleted.length === 0) {
    throw new DomainError("NOT_FOUND", "Sessão não encontrada.");
  }

  await recordAuditEvent({
    actorUserId: actor.userId,
    action: "auth.session.revoked",
    targetType: "session",
    targetId: targetSessionId,
    outcome: "succeeded",
    metadata: {
      revokedCurrent: targetSessionId === actor.sessionId,
    },
  });

  return {
    revoked: true,
    revokedCurrent: targetSessionId === actor.sessionId,
  };
}

export async function revokeAllOtherOwnSessions(
  actor: AuthenticatedActor,
): Promise<{ revokedCount: number }> {
  const db = getDb();

  const deleted = await db
    .delete(sessionTable)
    .where(
      and(
        eq(sessionTable.userId, actor.userId),
        ne(sessionTable.id, actor.sessionId),
      ),
    )
    .returning({ id: sessionTable.id });

  await recordAuditEvent({
    actorUserId: actor.userId,
    action: "auth.session.revoked",
    targetType: "user_sessions",
    targetId: actor.userId,
    outcome: "succeeded",
    metadata: {
      scope: "other_sessions",
      revokedCount: deleted.length,
    },
  });

  return { revokedCount: deleted.length };
}

export async function revokeAllSessionsForUser(userId: string): Promise<number> {
  const db = getDb();
  const deleted = await db
    .delete(sessionTable)
    .where(eq(sessionTable.userId, userId))
    .returning({ id: sessionTable.id });
  return deleted.length;
}

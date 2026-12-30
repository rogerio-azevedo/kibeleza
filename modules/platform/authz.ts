import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { platformAdmins, user as userTable } from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { recordAuditEvent } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";

export type PlatformAdminScope = {
  platformAdminId: string;
  userId: string;
  role: "superadmin";
};

/**
 * Verifica autoridade administrativa global diretamente no servidor.
 * Nunca confia em cookies de contexto, parâmetros de rota ou atributos do cliente.
 */
export async function checkPlatformSuperadmin(params: {
  userId: string;
  auditDenied?: boolean;
  targetPath?: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<PlatformAdminScope | null> {
  const db = getDb();

  const [row] = await db
    .select({
      platformAdminId: platformAdmins.id,
      userId: platformAdmins.userId,
      role: platformAdmins.role,
    })
    .from(platformAdmins)
    .innerJoin(
      userTable,
      and(
        eq(userTable.id, platformAdmins.userId),
        eq(userTable.accountStatus, "active"),
      ),
    )
    .where(
      and(
        eq(platformAdmins.userId, params.userId),
        eq(platformAdmins.role, "superadmin"),
        eq(platformAdmins.status, "active"),
      ),
    )
    .limit(1);

  if (!row) {
    if (params.auditDenied !== false) {
      await recordAuditEvent({
        actorUserId: params.userId,
        action: "platform.authz.denied",
        targetType: "platform_admin",
        targetId: params.targetPath ?? "/admin",
        outcome: "denied",
        metadata: {
          reason: "not_active_platform_superadmin",
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      });
    }
    return null;
  }

  return row;
}

export async function requirePlatformSuperadmin(
  actor: AuthenticatedActor,
  meta?: {
    targetPath?: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  },
): Promise<PlatformAdminScope> {
  const scope = await checkPlatformSuperadmin({
    userId: actor.userId,
    auditDenied: true,
    targetPath: meta?.targetPath,
    ipAddress: meta?.ipAddress,
    userAgent: meta?.userAgent,
  });

  if (!scope) {
    throw new DomainError(
      "FORBIDDEN",
      "Acesso restrito à administração global da plataforma.",
    );
  }

  return scope;
}

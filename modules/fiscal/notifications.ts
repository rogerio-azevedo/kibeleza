import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import {
  fiscalNotifications,
  locations,
  memberships,
  organizations,
  roleAssignments,
} from "@/db/schema";
import type { FiscalNotificationSeverity } from "@/db/schema/fiscal";

type DbOrTx = Pick<Database, "select" | "insert">;

/**
 * Resolve os usuários autorizados da unidade que devem receber notificações fiscais persistentes:
 * - O usuário que fechou a comanda / solicitou a ação (ex.: recepcionista);
 * - Gestores e proprietários ativos vinculados à unidade (ou proprietários organizacionais).
 * Nunca inclui usuários de outras unidades ou de outro tenant!
 */
export async function resolveFiscalNotificationRecipientUserIdsTx(params: {
  tx: DbOrTx;
  organizationId: string;
  locationId: string;
  actorUserId?: string | null;
}): Promise<string[]> {
  const rows = await params.tx
    .select({
      userId: memberships.userId,
      roleCode: roleAssignments.roleCode,
      scopeType: memberships.scopeType,
      locationId: memberships.locationId,
    })
    .from(memberships)
    .innerJoin(
      roleAssignments,
      and(
        eq(roleAssignments.membershipId, memberships.id),
        eq(roleAssignments.organizationId, memberships.organizationId),
        eq(roleAssignments.status, "active"),
      ),
    )
    .where(
      and(
        eq(memberships.organizationId, params.organizationId),
        eq(memberships.status, "active"),
        inArray(roleAssignments.roleCode, ["proprietario", "gestor"]),
      ),
    );

  const userIds = new Set<string>();
  if (params.actorUserId) {
    userIds.add(params.actorUserId);
  }
  for (const r of rows) {
    if (r.locationId === params.locationId) {
      userIds.add(r.userId);
    } else if (r.scopeType === "organization" && r.roleCode === "proprietario") {
      userIds.add(r.userId);
    }
  }
  return Array.from(userIds);
}

/**
 * Insere notificações fiscais persistentes deduplicadas por `(organizationId, userId, dedupeKey)`.
 * Mensagens nunca contêm PII, senhas, segredos ou stack traces internos.
 */
export async function emitFiscalNotificationsTx(params: {
  tx: DbOrTx;
  organizationId: string;
  locationId: string;
  commandId: string;
  fiscalDocumentId: string | null;
  dedupeKey: string;
  severity: FiscalNotificationSeverity;
  title: string;
  message: string;
  actionHref: string;
  actionLabel: string;
  actorUserId?: string | null;
}): Promise<void> {
  const recipientIds = await resolveFiscalNotificationRecipientUserIdsTx({
    tx: params.tx,
    organizationId: params.organizationId,
    locationId: params.locationId,
    actorUserId: params.actorUserId,
  });
  if (recipientIds.length === 0) return;

  await params.tx
    .insert(fiscalNotifications)
    .values(
      recipientIds.map((userId) => ({
        organizationId: params.organizationId,
        locationId: params.locationId,
        userId,
        commandId: params.commandId,
        fiscalDocumentId: params.fiscalDocumentId,
        dedupeKey: params.dedupeKey,
        severity: params.severity,
        title: params.title.slice(0, 140),
        message: params.message.slice(0, 280),
        actionHref: params.actionHref,
        actionLabel: params.actionLabel,
      })),
    )
    .onConflictDoNothing();
}

export async function resolveUnitBasePath(params: {
  tx?: DbOrTx;
  organizationId: string;
  locationId: string;
}): Promise<string> {
  const db = params.tx ?? getDb();
  const [row] = await db
    .select({
      orgSlug: organizations.slug,
      locSlug: locations.slug,
    })
    .from(locations)
    .innerJoin(organizations, eq(organizations.id, locations.organizationId))
    .where(
      and(
        eq(locations.organizationId, params.organizationId),
        eq(locations.id, params.locationId),
      ),
    )
    .limit(1);

  if (!row) return "/app";
  return `/app/o/${row.orgSlug}/u/${row.locSlug}`;
}

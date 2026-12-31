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
export async function resolveFiscalNotificationRecipientsTx(params: {
  tx: DbOrTx;
  organizationId: string;
  locationId: string;
  actorUserId?: string | null;
}): Promise<Array<{ userId: string; canAccessFiscalCenter: boolean }>> {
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

  const fiscalManagers = new Set<string>();
  for (const r of rows) {
    if (r.locationId === params.locationId) {
      fiscalManagers.add(r.userId);
    } else if (
      r.scopeType === "organization" &&
      r.roleCode === "proprietario"
    ) {
      fiscalManagers.add(r.userId);
    }
  }

  const recipients = new Map<string, boolean>();
  for (const uid of fiscalManagers) {
    recipients.set(uid, true);
  }
  if (params.actorUserId && !recipients.has(params.actorUserId)) {
    recipients.set(params.actorUserId, false);
  }

  return Array.from(recipients.entries()).map(
    ([userId, canAccessFiscalCenter]) => ({
      userId,
      canAccessFiscalCenter,
    }),
  );
}

/**
 * Insere notificações fiscais persistentes deduplicadas por `(organizationId, userId, dedupeKey)`.
 * Mensagens nunca contêm PII, senhas, segredos ou stack traces internos.
 * Direciona usuários sem acesso à Central Fiscal (ex.: recepção) diretamente para a comanda.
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
  const recipients = await resolveFiscalNotificationRecipientsTx({
    tx: params.tx,
    organizationId: params.organizationId,
    locationId: params.locationId,
    actorUserId: params.actorUserId,
  });
  if (recipients.length === 0) return;

  const isFiscalCenterTarget = params.actionHref.endsWith("/fiscal");
  const commandHref = isFiscalCenterTarget
    ? `${params.actionHref.slice(0, -"/fiscal".length)}/comandas/${params.commandId}`
    : params.actionHref;

  await params.tx
    .insert(fiscalNotifications)
    .values(
      recipients.map((rec) => ({
        organizationId: params.organizationId,
        locationId: params.locationId,
        userId: rec.userId,
        commandId: params.commandId,
        fiscalDocumentId: params.fiscalDocumentId,
        dedupeKey: params.dedupeKey,
        severity: params.severity,
        title: params.title.slice(0, 140),
        message: params.message.slice(0, 280),
        actionHref:
          isFiscalCenterTarget && !rec.canAccessFiscalCenter
            ? commandHref
            : params.actionHref,
        actionLabel:
          isFiscalCenterTarget && !rec.canAccessFiscalCenter
            ? "Ver na comanda"
            : params.actionLabel,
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

import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import { auditEvents } from "@/db/schema";
import {
  recordAuditEventInputSchema,
  sanitizeAuditMetadata,
  type RecordAuditEventInput,
} from "./schemas";

type DbOrTx = Pick<Database, "insert" | "select">;

export async function recordAuditEvent(
  input: RecordAuditEventInput,
  dbClient?: DbOrTx,
): Promise<void> {
  const parsed = recordAuditEventInputSchema.parse(input);
  const db = dbClient ?? getDb();

  await db.insert(auditEvents).values({
    organizationId: parsed.organizationId ?? null,
    locationId: parsed.locationId ?? null,
    actorUserId: parsed.actorUserId ?? null,
    action: parsed.action,
    targetType: parsed.targetType,
    targetId: parsed.targetId ?? null,
    outcome: parsed.outcome,
    metadata: sanitizeAuditMetadata(parsed.metadata),
    ipAddress: parsed.ipAddress?.slice(0, 120) ?? null,
    userAgent: parsed.userAgent?.slice(0, 240) ?? null,
  });
}

export type AuditEventDTO = {
  id: string;
  action: string;
  targetType: string;
  targetId: string | null;
  outcome: "succeeded" | "allowed" | "denied" | "failed";
  actorUserId: string | null;
  locationId: string | null;
  metadata: Record<string, string | number | boolean | null>;
  createdAt: string;
};

export async function queryRecentAuditEvents(params: {
  organizationId: string;
  locationId?: string | null;
  limit?: number;
}): Promise<AuditEventDTO[]> {
  const db = getDb();
  const limit = Math.min(Math.max(params.limit ?? 20, 1), 100);

  const condition = params.locationId
    ? and(
        eq(auditEvents.organizationId, params.organizationId),
        eq(auditEvents.locationId, params.locationId),
      )
    : eq(auditEvents.organizationId, params.organizationId);

  const rows = await db
    .select({
      id: auditEvents.id,
      action: auditEvents.action,
      targetType: auditEvents.targetType,
      targetId: auditEvents.targetId,
      outcome: auditEvents.outcome,
      actorUserId: auditEvents.actorUserId,
      locationId: auditEvents.locationId,
      metadata: auditEvents.metadata,
      createdAt: auditEvents.createdAt,
    })
    .from(auditEvents)
    .where(condition)
    .orderBy(desc(auditEvents.createdAt))
    .limit(limit);

  return rows.map((row) => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
  }));
}

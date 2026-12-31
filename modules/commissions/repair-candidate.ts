import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { appointments, commissionEntries, commandItems, legacyEntityMappings } from "@/db/schema";
import { utcToZonedDateMinute } from "@/lib/time-slots";
import type { AuthorizedLocationScope } from "@/modules/authorization/service";
import type { CommandDetailDTO } from "@/modules/commands/schemas";

export type MirrorRepairCandidate = {
  commandId: string;
  commandItemId: string;
  expectedLegacyCommandCode: string;
  expectedLegacyItemCode: string;
  expectedDate: string;
};

/** Internal diagnostic only; no UI or HTTP exposure. The administrative repair service revalidates everything. */
export async function getMissingMirrorRepairCandidate(
  scope: AuthorizedLocationScope,
  command: CommandDetailDTO,
): Promise<MirrorRepairCandidate | null> {
  if (!scope.permissions.includes("commissions:adjust") ||
      !scope.permissions.includes("commissions:view_all") ||
      !scope.permissions.includes("commands:manage") ||
      scope.locationId !== command.locationId ||
      command.status !== "closed" || command.financialStatus === "refunded" ||
      command.isLegacyImport || command.commandKind !== "customer" ||
      command.originType !== "appointment" || !command.closedAt ||
      !command.legacyCommandCode || command.items.length !== 1) return null;
  const item = command.items[0]!;
  if (item.itemType !== "service" || item.servicePerformed || item.status !== "active" ||
      item.appointmentStatus !== "completed" || !item.appointmentId ||
      !item.serviceId || !item.professionalProfileId || item.quantity !== 1 || item.netAmountCents <= 0) return null;
  const db = getDb();
  const [linked] = await db.select({
    appointmentLegacyItemCode: appointments.legacyCommandItemId,
  }).from(commandItems)
    .innerJoin(appointments, and(eq(appointments.id, commandItems.appointmentId),
      eq(appointments.organizationId, scope.organizationId), eq(appointments.locationId, scope.locationId)))
    .where(and(eq(commandItems.id, item.id), eq(commandItems.commandId, command.id),
      eq(commandItems.organizationId, scope.organizationId), eq(commandItems.locationId, scope.locationId),
      eq(commandItems.servicePerformed, false), eq(commandItems.status, "active"),
      eq(commandItems.appointmentLinkActive, true), eq(appointments.isLegacyImport, true),
      eq(appointments.status, "completed"), isNull(appointments.legacyPackageRef), eq(appointments.legacyCommandCode, command.legacyCommandCode)))
    .limit(1);
  if (!linked?.appointmentLegacyItemCode) return null;
  const [mapping] = await db.select({
    metadata: legacyEntityMappings.legacyMetadata,
  }).from(legacyEntityMappings).where(and(
    eq(legacyEntityMappings.organizationId, scope.organizationId),
    eq(legacyEntityMappings.sourceSystem, "appbeleza"),
    eq(legacyEntityMappings.entityType, "command_item"),
    eq(legacyEntityMappings.legacyId, linked.appointmentLegacyItemCode),
    eq(legacyEntityMappings.targetEntityId, item.id),
    eq(legacyEntityMappings.resolutionStatus, "active"),
  )).limit(1);
  if (mapping?.metadata.cutoverOperational !== true) return null;
  const [existing] = await db.select({ id: commissionEntries.id }).from(commissionEntries).where(and(
    eq(commissionEntries.organizationId, scope.organizationId), eq(commissionEntries.locationId, scope.locationId),
    eq(commissionEntries.commandId, command.id),
  )).limit(1);
  if (existing) return null;
  return {
    commandId: command.id,
    commandItemId: item.id,
    expectedLegacyCommandCode: command.legacyCommandCode,
    expectedLegacyItemCode: linked.appointmentLegacyItemCode,
    expectedDate: utcToZonedDateMinute(new Date(command.closedAt), scope.locationTimezone).dateIso,
  };
}

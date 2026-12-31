import { z } from "zod";
import type { AuditMetadata, AuditOutcome } from "@/db/schema";

export const AUDIT_ACTIONS = [
  "auth.login.succeeded",
  "auth.login.failed",
  "auth.logout",
  "auth.session.revoked",
  "auth.session.rejected_inactive_account",
  "auth.password_reset.requested",
  "auth.password_reset.delivery_unconfigured",
  "auth.password_reset.completed",
  "auth.password_reset.failed",
  "auth.signup.blocked",
  "bootstrap.completed",
  "platform.superadmin.bootstrapped",
  "platform.superadmin.revoked",
  "platform.organization.provisioned",
  "platform.organization.status_changed",
  "platform.owner_invitation.reissued",
  "platform.owner_invitation.revoked",
  "platform.authz.denied",
  "location.created",
  "customer.created",
  "customer.updated",
  "customer.inactivated",
  "customer.restored",
  "customer.consent_recorded",
  "person.pending_resolved",
  "staff.created",
  "staff.updated",
  "staff.inactivated",
  "staff.restored",
  "professional.enabled",
  "professional.account_linked",
  "professional.account_unlinked",
  "professional.updated",
  "professional.inactivated",
  "professional.restored",
  "access_profile.created",
  "access_profile.updated",
  "access_profile.deactivated",
  "access_profile.reactivated",
  "access_profile.assigned",
  "access_profile.revoked",
  "service_category.created",
  "service.created",
  "service.updated",
  "service.inactivated",
  "service.restored",
  "professional_service.updated",
  "location_hours.updated",
  "professional_schedule.updated",
  "professional_exception.created",
  "professional_exception.deleted",
  "appointment.created",
  "appointment.rescheduled",
  "appointment.status_changed",
  "appointment.cancelled",
  "product.created",
  "product.updated",
  "product.inactivated",
  "product.restored",
  "product_category.created",
  "inventory.movement_recorded",
  "inventory.transfer_recorded",
  "inventory.physical_return_recorded",
  "inventory.internal_consumption_recorded",
  "inventory.count_created",
  "inventory.count_resolved",
  "inventory.minimum_updated",
  "inventory.service_material_updated",
  "fiscal.issuer_created",
  "fiscal.issuer_updated",
  "fiscal.issuer_location_bound",
  "fiscal.certificate_uploaded",
  "fiscal.certificate_tested",
  "fiscal.service_profile_saved",
  "fiscal.product_profile_saved",
  "fiscal.document_enqueued",
  "fiscal.document_authorized",
  "fiscal.document_rejected",
  "fiscal.document_reconciled",
  "fiscal.document_reprocessed",
  "fiscal.document_cancelled",
  "fiscal.artifact_downloaded",
  "command.opened",
  "command.appointment_linked",
  "command.item_added",
  "command.item_updated",
  "command.item_removed",
  "command.global_discount_updated",
  "command.commercial_conditions_revalidated",
  "commercial_condition.updated",
  "command.status_changed",
  "command.cancelled",
  "payment_method.created",
  "payment_method.updated",
  "payment_method.inactivated",
  "payment_method.restored",
  "payment_method_rule.created",
  "payment_method_rule.updated",
  "command_payment.recorded",
  "command_payment.voided",
  "command_payment.reversed",
  "financial_account.created",
  "financial_account.updated",
  "expense_category.created",
  "cash_session.opened",
  "cash_session.movement",
  "cash_session.closed",
  "command.closed",
  "command_item.auto_realized_on_checkout",
  "commission.repaired_missing_mirror",
  "command.refunded",
  "receivable.settled",
  "payable.created",
  "payable.settled",
  "payable.cancelled",
  "financial_transfer.recorded",
  "commission_settings.updated",
  "commission_rule.created",
  "commission_rule.updated",
  "commission_rule.inactivated",
  "commission_entry.adjusted",
  "commission_payout.recorded",
  "migration.batch_previewed",
  "migration.batch_staged",
  "migration.batch_applied",
  "migration.batch_failed",
  "migration.batch_rolled_back",
  "migration.conflict_resolved",
  "migration.provisional_promoted",
  "invitation.created",
  "invitation.accepted",
  "invitation.revoked",
  "invitation.rejected",
  "membership.revoked",
  "authz.denied",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

const FORBIDDEN_METADATA_KEY_PATTERN =
  /(password|senha|passphrase|secret|segredo|token|cookie|authorization|cpf|rg|phone|telefone|celular|email|pfx|privatekey|keypem|csc|ciphertext)/i;

export function sanitizeAuditMetadata(
  raw?: Record<string, unknown>,
): AuditMetadata {
  if (!raw) return {};

  const sanitized: AuditMetadata = {};
  for (const [key, value] of Object.entries(raw)) {
    if (FORBIDDEN_METADATA_KEY_PATTERN.test(key)) {
      continue;
    }
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      sanitized[key] =
        typeof value === "string" ? value.slice(0, 200) : value;
    }
  }
  return sanitized;
}

export const recordAuditEventInputSchema = z.object({
  organizationId: z.string().uuid().nullable().optional(),
  locationId: z.string().uuid().nullable().optional(),
  actorUserId: z.string().min(1).nullable().optional(),
  action: z.enum(AUDIT_ACTIONS),
  targetType: z.string().min(1).max(80),
  targetId: z.string().max(120).nullable().optional(),
  outcome: z.enum(["succeeded", "allowed", "denied", "failed"] as const satisfies readonly AuditOutcome[]),
  metadata: z.record(z.string(), z.unknown()).optional(),
  ipAddress: z.string().max(120).nullable().optional(),
  userAgent: z.string().max(240).nullable().optional(),
});

export type RecordAuditEventInput = z.infer<typeof recordAuditEventInputSchema>;

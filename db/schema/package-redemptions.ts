import {sql} from "drizzle-orm";
import {check,foreignKey,index,integer,jsonb,pgTable,text,timestamp,unique,uniqueIndex,uuid} from "drizzle-orm/pg-core";
import {legacyPackageBalances,legacyPackageCatalog} from "./packages";
import {services} from "./services";
import {commands,commandItems} from "./commands";
import {commissionEntries} from "./commissions";

/** Explicitly reviewed single-service composition. No inference from legacy description/value. */
export const packageServiceCompositions=pgTable("package_service_compositions",{
  id:uuid("id").defaultRandom().primaryKey(),
  organizationId:uuid("organization_id").notNull(),
  locationId:uuid("location_id").notNull(),
  catalogId:uuid("catalog_id").notNull(),
  serviceId:uuid("service_id").notNull(),
  unit:text("unit").$type<"service">().notNull().default("service"),
  serviceUnits:integer("service_units").notNull(),
  sessionsPerRedemption:integer("sessions_per_redemption").notNull(),
  evidence:text("evidence").notNull(),
  approvedByUserId:text("approved_by_user_id").notNull(),
  approvedAt:timestamp("approved_at",{withTimezone:true}).defaultNow().notNull(),
},t=>[
  unique("pkg_comp_scope_service_uq").on(t.organizationId,t.locationId,t.catalogId,t.serviceId),
  unique("pkg_comp_full_scope_uq").on(t.organizationId,t.locationId,t.id,t.catalogId,t.serviceId),
  foreignKey({name:"pkg_comp_catalog_fk",columns:[t.organizationId,t.locationId,t.catalogId],foreignColumns:[legacyPackageCatalog.organizationId,legacyPackageCatalog.locationId,legacyPackageCatalog.id]}).onDelete("restrict"),
  foreignKey({name:"pkg_comp_service_fk",columns:[t.organizationId,t.serviceId],foreignColumns:[services.organizationId,services.id]}).onDelete("restrict"),
  check("pkg_comp_units_chk",sql`${t.unit}='service' and ${t.serviceUnits} between 1 and 100 and ${t.sessionsPerRedemption} between 1 and 100`),
  check("pkg_comp_evidence_chk",sql`length(btrim(${t.evidence}))>=8 and length(btrim(${t.approvedByUserId}))>0`),
]);

/** Each imported sale requires explicit approval for each eligible composition. */
export const packageBalanceEligibilities=pgTable("package_balance_eligibilities",{
  id:uuid("id").defaultRandom().primaryKey(),
  organizationId:uuid("organization_id").notNull(),
  locationId:uuid("location_id").notNull(),
  balanceId:uuid("balance_id").notNull(),
  catalogId:uuid("catalog_id").notNull(),
  customerProfileId:uuid("customer_profile_id").notNull(),
  compositionId:uuid("composition_id").notNull(),
  serviceId:uuid("service_id").notNull(),
  expiryPolicy:text("expiry_policy").$type<"source_reported"|"explicit_no_expiry">().notNull(),
  evidence:text("evidence").notNull(),
  approvedByUserId:text("approved_by_user_id").notNull(),
  approvedAt:timestamp("approved_at",{withTimezone:true}).defaultNow().notNull(),
  revokedAt:timestamp("revoked_at",{withTimezone:true}),
  revokedByUserId:text("revoked_by_user_id"),
  revocationReason:text("revocation_reason"),
},t=>[
  unique("pkg_elig_full_scope_uq").on(t.organizationId,t.locationId,t.id,t.balanceId,t.catalogId,t.customerProfileId,t.compositionId,t.serviceId),
  uniqueIndex("pkg_elig_active_service_uidx").on(t.organizationId,t.locationId,t.balanceId,t.serviceId).where(sql`${t.revokedAt} is null`),
  foreignKey({name:"pkg_elig_balance_fk",columns:[t.organizationId,t.locationId,t.balanceId,t.catalogId,t.customerProfileId],foreignColumns:[legacyPackageBalances.organizationId,legacyPackageBalances.locationId,legacyPackageBalances.id,legacyPackageBalances.catalogId,legacyPackageBalances.customerProfileId]}).onDelete("restrict"),
  foreignKey({name:"pkg_elig_comp_fk",columns:[t.organizationId,t.locationId,t.compositionId,t.catalogId,t.serviceId],foreignColumns:[packageServiceCompositions.organizationId,packageServiceCompositions.locationId,packageServiceCompositions.id,packageServiceCompositions.catalogId,packageServiceCompositions.serviceId]}).onDelete("restrict"),
  check("pkg_elig_expiry_chk",sql`${t.expiryPolicy} in ('source_reported','explicit_no_expiry')`),
  check("pkg_elig_evidence_chk",sql`length(btrim(${t.evidence}))>=8 and length(btrim(${t.approvedByUserId}))>0`),
  check("pkg_elig_revoke_chk",sql`(${t.revokedAt} is null and ${t.revokedByUserId} is null and ${t.revocationReason} is null) or (${t.revokedAt} is not null and ${t.revokedByUserId} is not null and ${t.revocationReason} is not null and length(btrim(${t.revokedByUserId}))>0 and length(btrim(${t.revocationReason}))>=8)`),
]);

/** Session units only, never money/receivables/commission/fiscal. One consumption per item; reversal appends another row. */
export const packageSessionLedger=pgTable("package_session_ledger",{
  id:uuid("id").defaultRandom().primaryKey(),
  organizationId:uuid("organization_id").notNull(),
  locationId:uuid("location_id").notNull(),
  balanceId:uuid("balance_id").notNull(),
  catalogId:uuid("catalog_id").notNull(),
  customerProfileId:uuid("customer_profile_id").notNull(),
  compositionId:uuid("composition_id").notNull(),
  eligibilityId:uuid("eligibility_id").notNull(),
  serviceId:uuid("service_id").notNull(),
  commandId:uuid("command_id").notNull(),
  commandItemId:uuid("command_item_id").notNull(),
  eventType:text("event_type").$type<"redeem"|"reverse">().notNull(),
  reversalOfId:uuid("reversal_of_id"),
  itemQuantity:integer("item_quantity").notNull(),
  serviceUnitsSnapshot:integer("service_units_snapshot").notNull(),
  sessionsPerRedemptionSnapshot:integer("sessions_per_redemption_snapshot").notNull(),
  sessions:integer("sessions").notNull(),
  idempotencyKey:text("idempotency_key").notNull(),
  actorUserId:text("actor_user_id").notNull(),
  reason:text("reason").notNull(),
  occurredAt:timestamp("occurred_at",{withTimezone:true}).defaultNow().notNull(),
},t=>[
  unique("pkg_ledger_scope_id_uq").on(t.organizationId,t.locationId,t.id),
  unique("pkg_ledger_org_key_uq").on(t.organizationId,t.idempotencyKey),
  uniqueIndex("pkg_ledger_redeem_item_uidx").on(t.organizationId,t.commandItemId).where(sql`${t.eventType}='redeem'`),
  uniqueIndex("pkg_ledger_reverse_once_uidx").on(t.organizationId,t.reversalOfId).where(sql`${t.eventType}='reverse'`),
  index("pkg_ledger_balance_idx").on(t.organizationId,t.locationId,t.balanceId),
  foreignKey({name:"pkg_ledger_elig_fk",columns:[t.organizationId,t.locationId,t.eligibilityId,t.balanceId,t.catalogId,t.customerProfileId,t.compositionId,t.serviceId],foreignColumns:[packageBalanceEligibilities.organizationId,packageBalanceEligibilities.locationId,packageBalanceEligibilities.id,packageBalanceEligibilities.balanceId,packageBalanceEligibilities.catalogId,packageBalanceEligibilities.customerProfileId,packageBalanceEligibilities.compositionId,packageBalanceEligibilities.serviceId]}).onDelete("restrict"),
  foreignKey({name:"pkg_ledger_cmd_fk",columns:[t.organizationId,t.locationId,t.commandId,t.customerProfileId],foreignColumns:[commands.organizationId,commands.locationId,commands.id,commands.customerProfileId]}).onDelete("restrict"),
  foreignKey({name:"pkg_ledger_item_fk",columns:[t.organizationId,t.locationId,t.commandId,t.commandItemId,t.serviceId],foreignColumns:[commandItems.organizationId,commandItems.locationId,commandItems.commandId,commandItems.id,commandItems.serviceId]}).onDelete("restrict"),
  foreignKey({name:"pkg_ledger_reverse_fk",columns:[t.organizationId,t.locationId,t.reversalOfId],foreignColumns:[t.organizationId,t.locationId,t.id]}).onDelete("restrict"),
  check("pkg_ledger_event_chk",sql`(${t.eventType}='redeem' and ${t.reversalOfId} is null) or (${t.eventType}='reverse' and ${t.reversalOfId} is not null and ${t.reversalOfId}<>${t.id})`),
  check("pkg_ledger_qty_chk",sql`${t.itemQuantity} between 1 and 100 and ${t.serviceUnitsSnapshot} between 1 and 100 and ${t.sessionsPerRedemptionSnapshot} between 1 and 100 and ${t.sessions}>0 and ${t.itemQuantity} % ${t.serviceUnitsSnapshot}=0 and ${t.sessions}=${t.itemQuantity}/${t.serviceUnitsSnapshot}*${t.sessionsPerRedemptionSnapshot}`),
  check("pkg_ledger_audit_chk",sql`length(btrim(${t.idempotencyKey})) between 8 and 128 and length(btrim(${t.actorUserId}))>0 and length(btrim(${t.reason}))>=8`),
]);

/** Reviewed financial allocation of a prepaid LEGACY sale. Not a revenue/receivable. */
export type PackagePaidAllocationLine={serviceId:string;totalSessions:number;historicalUsedSessions:number;netPaidCents:number;commissionRateBps:number|null};
export const packagePaidAllocations=pgTable("package_paid_allocations",{
  id:uuid("id").defaultRandom().primaryKey(),organizationId:uuid("organization_id").notNull(),locationId:uuid("location_id").notNull(),
  balanceId:uuid("balance_id").notNull(),catalogId:uuid("catalog_id").notNull(),customerProfileId:uuid("customer_profile_id").notNull(),
  version:integer("version").notNull(),mode:text("mode").$type<"homogeneous"|"explicit_multiservice">().notNull(),
  totalSessions:integer("total_sessions").notNull(),historicalUsedSessions:integer("historical_used_sessions").notNull(),
  netPaidCents:integer("net_paid_cents").notNull(),remainingValueCents:integer("remaining_value_cents").notNull(),
  lines:jsonb("lines").$type<PackagePaidAllocationLine[]>().notNull(),
  evidence:text("evidence").notNull(),approvedByUserId:text("approved_by_user_id").notNull(),
  approvedAt:timestamp("approved_at",{withTimezone:true}).defaultNow().notNull(),
},t=>[
  unique("pkg_paid_version_uq").on(t.organizationId,t.locationId,t.balanceId,t.version),
  unique("pkg_paid_scope_id_uq").on(t.organizationId,t.locationId,t.id,t.balanceId,t.catalogId,t.customerProfileId),
  foreignKey({name:"pkg_paid_balance_fk",columns:[t.organizationId,t.locationId,t.balanceId,t.catalogId,t.customerProfileId],foreignColumns:[legacyPackageBalances.organizationId,legacyPackageBalances.locationId,legacyPackageBalances.id,legacyPackageBalances.catalogId,legacyPackageBalances.customerProfileId]}).onDelete("restrict"),
  check("pkg_paid_amount_chk",sql`${t.version}>0 and ${t.totalSessions}>0 and ${t.historicalUsedSessions} between 0 and ${t.totalSessions} and ${t.netPaidCents}>0 and ${t.remainingValueCents} between 0 and ${t.netPaidCents}`),
  check("pkg_paid_mode_chk",sql`${t.mode} in ('homogeneous','explicit_multiservice') and jsonb_typeof(${t.lines})='array' and jsonb_array_length(${t.lines})>0`),
  check("pkg_paid_evidence_chk",sql`length(btrim(${t.evidence}))>=8 and length(btrim(${t.approvedByUserId}))>0`),
]);

/** Actual paid-cent allocation on one redemption, linked to original commission; immutable. */
export const packageSessionValueSnapshots=pgTable("package_session_value_snapshots",{
  id:uuid("id").defaultRandom().primaryKey(),organizationId:uuid("organization_id").notNull(),locationId:uuid("location_id").notNull(),
  balanceId:uuid("balance_id").notNull(),catalogId:uuid("catalog_id").notNull(),customerProfileId:uuid("customer_profile_id").notNull(),
  allocationId:uuid("allocation_id").notNull(),redemptionId:uuid("redemption_id").notNull(),
  commandId:uuid("command_id").notNull(),commandItemId:uuid("command_item_id").notNull(),serviceId:uuid("service_id").notNull(),
  commissionEntryId:uuid("commission_entry_id").notNull(),ordinals:jsonb("ordinals").$type<number[]>().notNull(),
  baseCents:integer("base_cents").notNull(),createdAt:timestamp("created_at",{withTimezone:true}).defaultNow().notNull(),
},t=>[
  unique("pkg_value_redeem_uq").on(t.organizationId,t.redemptionId),
  unique("pkg_value_item_uq").on(t.organizationId,t.commandItemId),
  unique("pkg_value_commission_uq").on(t.organizationId,t.commissionEntryId),
  foreignKey({name:"pkg_value_alloc_fk",columns:[t.organizationId,t.locationId,t.allocationId,t.balanceId,t.catalogId,t.customerProfileId],foreignColumns:[packagePaidAllocations.organizationId,packagePaidAllocations.locationId,packagePaidAllocations.id,packagePaidAllocations.balanceId,packagePaidAllocations.catalogId,packagePaidAllocations.customerProfileId]}).onDelete("restrict"),
  foreignKey({name:"pkg_value_redemption_fk",columns:[t.organizationId,t.locationId,t.redemptionId],foreignColumns:[packageSessionLedger.organizationId,packageSessionLedger.locationId,packageSessionLedger.id]}).onDelete("restrict"),
  foreignKey({name:"pkg_value_item_fk",columns:[t.organizationId,t.locationId,t.commandId,t.commandItemId,t.serviceId],foreignColumns:[commandItems.organizationId,commandItems.locationId,commandItems.commandId,commandItems.id,commandItems.serviceId]}).onDelete("restrict"),
  foreignKey({name:"pkg_value_commission_fk",columns:[t.organizationId,t.commissionEntryId],foreignColumns:[commissionEntries.organizationId,commissionEntries.id]}).onDelete("restrict"),
  index("pkg_value_alloc_idx").on(t.organizationId,t.locationId,t.allocationId),
  check("pkg_value_amount_chk",sql`${t.baseCents}>=0 and jsonb_typeof(${t.ordinals})='array' and jsonb_array_length(${t.ordinals})>0`),
]);

/** Contract reconciliation is append-only and linked to the exact paid allocation.
 * The imported source is immutable; its counts/amounts remain available for audit. */
export const packageContractOpenings=pgTable("package_contract_openings",{
  id:uuid("id").defaultRandom().primaryKey(),organizationId:uuid("organization_id").notNull(),locationId:uuid("location_id").notNull(),
  balanceId:uuid("balance_id").notNull(),catalogId:uuid("catalog_id").notNull(),customerProfileId:uuid("customer_profile_id").notNull(),allocationId:uuid("allocation_id").notNull(),
  checkedDate:text("checked_date").notNull(),sourceSnapshot:jsonb("source_snapshot").$type<{totalSessions:number;usedSessions:number;remainingSessions:number;saleValueCents:number|null;creditCents:number|null}>().notNull(),
  discrepancyReason:text("discrepancy_reason").notNull(),previewDigest:text("preview_digest").notNull(),approvedByUserId:text("approved_by_user_id").notNull(),
  approvedAt:timestamp("approved_at",{withTimezone:true}).defaultNow().notNull(),
},t=>[
  unique("pkg_open_alloc_uq").on(t.organizationId,t.locationId,t.allocationId),
  index("pkg_open_balance_idx").on(t.organizationId,t.locationId,t.balanceId),
  foreignKey({name:"pkg_open_alloc_fk",columns:[t.organizationId,t.locationId,t.allocationId,t.balanceId,t.catalogId,t.customerProfileId],foreignColumns:[packagePaidAllocations.organizationId,packagePaidAllocations.locationId,packagePaidAllocations.id,packagePaidAllocations.balanceId,packagePaidAllocations.catalogId,packagePaidAllocations.customerProfileId]}).onDelete("restrict"),
  check("pkg_open_evidence_chk",sql`length(btrim(${t.discrepancyReason}))>=8 and length(btrim(${t.approvedByUserId}))>0 and ${t.previewDigest} ~ '^[a-f0-9]{64}$' and jsonb_typeof(${t.sourceSnapshot})='object'`),
]);

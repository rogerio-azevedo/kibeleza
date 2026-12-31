import "server-only";
import { createHash } from "node:crypto";
import type { commissionEntries, tipPayoutEntries } from "@/db/schema";

type Entry = typeof commissionEntries.$inferSelect;
type Tip = typeof tipPayoutEntries.$inferSelect;

function hash(parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Fingerprint of the exact version displayed on a payout sheet; no schema migration required. */
export function commissionPayoutVersion(e: Entry): string {
  return hash([
    "commission-payout-v1", e.id, e.organizationId, e.locationId, e.professionalProfileId,
    e.updatedAt.toISOString(), e.entryKind, e.status, e.payoutId,
    e.dueCents, e.commissionCents, e.forecastCents, e.ruleId, e.ruleScopeSnapshot,
    e.ruleKindSnapshot, e.rateBpsSnapshot, e.fixedCentsSnapshot, e.calculationBasePolicy,
    e.calculationBaseCents, e.ruleEffectiveFromSnapshot, e.ruleEffectiveUntilSnapshot,
    e.recognitionPolicySnapshot, e.unconfigured,
  ]);
}

export function tipPayoutVersion(t: Tip): string {
  return hash([
    "tip-payout-v1", t.id, t.organizationId, t.locationId, t.professionalProfileId,
    t.updatedAt.toISOString(), t.entryKind, t.status, t.payoutId, t.amountCents,
  ]);
}

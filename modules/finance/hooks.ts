import "server-only";
import type { Database } from "@/db";

export type FinanceTx = Pick<
  Database,
  "select" | "selectDistinct" | "insert" | "update"
>;

export type CommandClosedHookPayload = {
  tx: FinanceTx;
  organizationId: string;
  locationId: string;
  locationTimezone: string;
  commandId: string;
  actorUserId: string;
  closedAt: Date;
  closedDateIso: string;
  allPaymentsImmediate: boolean;
  settledRatioNumerator: number;
  settledRatioDenominator: number;
};

export type CommandRefundedHookPayload = {
  tx: FinanceTx;
  organizationId: string;
  locationId: string;
  commandId: string;
  actorUserId: string;
  reason: string;
};

export type ReceivableSettledHookPayload = {
  tx: FinanceTx;
  organizationId: string;
  locationId: string;
  commandId: string;
  actorUserId: string;
  allCommandReceivablesSettled: boolean;
};

export type FinanceLifecycleHooks = {
  onCommandClosed?: (payload: CommandClosedHookPayload) => Promise<void>;
  onCommandRefunded?: (payload: CommandRefundedHookPayload) => Promise<void>;
  onReceivableSettled?: (payload: ReceivableSettledHookPayload) => Promise<void>;
};

const hooks: FinanceLifecycleHooks = {};

/**
 * Permite que o módulo de comissões (04D/04E) execute cálculo e estorno
 * dentro da MESMA transação atômica do fechamento e liquidação da 04C,
 * mantendo acoplamento unidirecional e zero mutação parcial.
 */
export function registerFinanceLifecycleHooks(next: FinanceLifecycleHooks) {
  if (next.onCommandClosed) hooks.onCommandClosed = next.onCommandClosed;
  if (next.onCommandRefunded) hooks.onCommandRefunded = next.onCommandRefunded;
  if (next.onReceivableSettled)
    hooks.onReceivableSettled = next.onReceivableSettled;
}

export function getFinanceLifecycleHooks(): FinanceLifecycleHooks {
  return hooks;
}

"use server";
import type {PackageSelection} from "@/modules/package-balances/operational-contract";

import "server-only";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { isDomainError } from "@/lib/errors";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import type { CommandDetailDTO } from "@/modules/commands/schemas";
import type {
  CashSessionDTO,
  FinancialAccountDTO,
  PayableDTO,
  ReceivableDTO,
} from "@/modules/finance/schemas";
import {
  closeCashSession,
  closeCommandCheckout,
  createExpenseCategory,
  createFinancialAccount,
  createPayable,
  openCashSession,
  recordAccountTransfer,
  recordCashSessionMovement,
  refundClosedCommand,
  settlePayable,
  settleReceivable,
} from "@/modules/finance/service";

export type FinanceMutationResult<T = unknown> = {
  ok: boolean;
  error?: string;
  conflict?: boolean;
  data?: T;
};

function mapError(error: unknown, fallback: string): FinanceMutationResult<never> {
  if (isDomainError(error)) {
    return {
      ok: false,
      error: error.message,
      conflict: error.code === "CONFLICT",
    };
  }
  return { ok: false, error: fallback };
}

export async function createFinancialAccountAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: Record<string, unknown>;
}): Promise<FinanceMutationResult<FinancialAccountDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await createFinancialAccount({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: params.input,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data };
  } catch (error) {
    return mapError(error, "Não foi possível criar a conta financeira.");
  }
}

export async function createExpenseCategoryAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: Record<string, unknown>;
}): Promise<FinanceMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await createExpenseCategory({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: params.input,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data };
  } catch (error) {
    return mapError(error, "Não foi possível criar a categoria.");
  }
}

export async function openCashSessionAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: Record<string, unknown>;
}): Promise<FinanceMutationResult<CashSessionDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await openCashSession({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: params.input,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data };
  } catch (error) {
    return mapError(error, "Não foi possível abrir o turno de caixa.");
  }
}

export async function recordCashSessionMovementAction(params: {
  organizationSlug: string;
  locationSlug: string;
  sessionId: string;
  input: Record<string, unknown>;
}): Promise<FinanceMutationResult<CashSessionDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await recordCashSessionMovement({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      sessionId: params.sessionId,
      input: params.input,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data };
  } catch (error) {
    return mapError(error, "Não foi possível registrar a movimentação de caixa.");
  }
}

export async function closeCashSessionAction(params: {
  organizationSlug: string;
  locationSlug: string;
  sessionId: string;
  input: Record<string, unknown>;
}): Promise<FinanceMutationResult<CashSessionDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await closeCashSession({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      sessionId: params.sessionId,
      input: params.input,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data };
  } catch (error) {
    return mapError(error, "Não foi possível fechar o turno de caixa.");
  }
}

export async function closeCommandCheckoutAction(params: {
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  expectedCommandVersion: number;
  checkoutIdempotencyKey?: string | null;
  packageSelections?:PackageSelection[];
  expectedPayableCents?:number;
  settlementMode?: "standard_payment" | "commission_deduction";
}): Promise<FinanceMutationResult<CommandDetailDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const result = await closeCommandCheckout({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      commandId: params.commandId,
      input: {
        expectedCommandVersion: params.expectedCommandVersion,
        checkoutIdempotencyKey: params.checkoutIdempotencyKey ?? null,
        packageSelections:params.packageSelections??[],
        expectedPayableCents:params.expectedPayableCents,
        settlementMode: params.settlementMode ?? "standard_payment",
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data: result.command };
  } catch (error) {
    return mapError(error, "Não foi possível concluir o fechamento da comanda.");
  }
}

export async function refundClosedCommandAction(params: {
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  expectedCommandVersion: number;
  reason: string;
  packageReversals?:Array<{redemptionId:string;confirmServiceNotPerformed:true}>;
}): Promise<FinanceMutationResult<CommandDetailDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await refundClosedCommand({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      commandId: params.commandId,
      input: {
        expectedCommandVersion: params.expectedCommandVersion,
        reason: params.reason,
        packageReversals:params.packageReversals??[],
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data };
  } catch (error) {
    return mapError(error, "Não foi possível registrar o estorno da comanda.");
  }
}

export async function recordAccountTransferAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: Record<string, unknown>;
}): Promise<FinanceMutationResult<{ transferGroupId: string }>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await recordAccountTransfer({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: params.input,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data };
  } catch (error) {
    return mapError(error, "Não foi possível registrar a transferência.");
  }
}

export async function settleReceivableAction(params: {
  organizationSlug: string;
  locationSlug: string;
  receivableId: string;
  input: Record<string, unknown>;
}): Promise<FinanceMutationResult<ReceivableDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await settleReceivable({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      receivableId: params.receivableId,
      input: params.input,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data };
  } catch (error) {
    return mapError(error, "Não foi possível liquidar a conta a receber.");
  }
}

export async function createPayableAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: Record<string, unknown>;
}): Promise<FinanceMutationResult<PayableDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await createPayable({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: params.input,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data };
  } catch (error) {
    return mapError(error, "Não foi possível lançar a conta a pagar.");
  }
}

export async function settlePayableAction(params: {
  organizationSlug: string;
  locationSlug: string;
  payableId: string;
  input: Record<string, unknown>;
}): Promise<FinanceMutationResult<PayableDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await settlePayable({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      payableId: params.payableId,
      input: params.input,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data };
  } catch (error) {
    return mapError(error, "Não foi possível baixar a conta a pagar.");
  }
}

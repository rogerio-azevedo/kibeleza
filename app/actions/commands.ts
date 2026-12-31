"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { CommandKind } from "@/db/schema/commands";
import type { PersonStatus } from "@/db/schema/people";
import { isDomainError } from "@/lib/errors";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import type {
  CommandDetailDTO,
  ProductDTO,
} from "@/modules/commands/schemas";
import {
  addCommandItem,
  createProduct,
  linkAppointmentsToCommand,
  openCommand,
  removeCommandItem,
  transitionCommandStatus,
  updateCommandGlobalDiscount,
  updateCommandItem,
  updateCommandNotes,
  updateProduct,
} from "@/modules/commands/service";

export type CommandMutationResult = {
  ok: boolean;
  error?: string;
  conflict?: boolean;
  command?: CommandDetailDTO;
};

export type ProductMutationResult = {
  ok: boolean;
  error?: string;
  conflict?: boolean;
  product?: ProductDTO;
};

function handleCommandError(error: unknown, fallback: string): CommandMutationResult {
  if (isDomainError(error)) {
    return {
      ok: false,
      error: error.message,
      conflict: error.code === "CONFLICT",
    };
  }
  return { ok: false, error: fallback };
}

export async function createProductAction(params: {
  organizationSlug: string;
  locationSlug: string;
  name: string;
  sku?: string | null;
  description?: string | null;
  priceCents: string | number;
}): Promise<ProductMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const product = await createProduct({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: {
        name: params.name,
        sku: params.sku ?? null,
        description: params.description ?? null,
        priceCents: params.priceCents,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, product };
  } catch (error) {
    if (isDomainError(error)) {
      return {
        ok: false,
        error: error.message,
        conflict: error.code === "CONFLICT",
      };
    }
    return { ok: false, error: "Não foi possível salvar o produto agora." };
  }
}

export async function updateProductAction(params: {
  organizationSlug: string;
  locationSlug: string;
  productId: string;
  expectedVersion: number;
  name: string;
  sku?: string | null;
  description?: string | null;
  priceCents: string | number;
  status?: PersonStatus;
}): Promise<ProductMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const product = await updateProduct({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      productId: params.productId,
      input: {
        expectedVersion: params.expectedVersion,
        name: params.name,
        sku: params.sku ?? null,
        description: params.description ?? null,
        priceCents: params.priceCents,
        status: params.status,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, product };
  } catch (error) {
    if (isDomainError(error)) {
      return {
        ok: false,
        error: error.message,
        conflict: error.code === "CONFLICT",
      };
    }
    return { ok: false, error: "Não foi possível atualizar o produto." };
  }
}

export async function openCommandAction(params: {
  organizationSlug: string;
  locationSlug: string;
  commandKind?: CommandKind;
  customerProfileId?: string | null;
  consumerProfessionalProfileId?: string | null;
  appointmentIds?: string[];
  notes?: string | null;
  idempotencyKey?: string | null;
  confirmLegacyCutover?: boolean;
  packageAppointmentApprovalId?:string|null;
}): Promise<CommandMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const result = await openCommand({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      input: {
        commandKind: params.commandKind,
        customerProfileId: params.customerProfileId ?? null,
        consumerProfessionalProfileId:
          params.consumerProfessionalProfileId ?? null,
        appointmentIds: params.appointmentIds ?? [],
        notes: params.notes ?? null,
        idempotencyKey: params.idempotencyKey ?? null,
        confirmLegacyCutover: params.confirmLegacyCutover ?? false,
        packageAppointmentApprovalId:params.packageAppointmentApprovalId??null,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, command: result.command };
  } catch (error) {
    return handleCommandError(error, "Não foi possível abrir a comanda.");
  }
}

export async function linkAppointmentsToCommandAction(params: {
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  expectedVersion: number;
  appointmentIds: string[];
}): Promise<CommandMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const command = await linkAppointmentsToCommand({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      commandId: params.commandId,
      input: {
        expectedVersion: params.expectedVersion,
        appointmentIds: params.appointmentIds,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, command };
  } catch (error) {
    return handleCommandError(error, "Não foi possível agrupar os agendamentos.");
  }
}

export async function addCommandItemAction(params: {
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  input: Record<string, unknown>;
}): Promise<CommandMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const command = await addCommandItem({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      commandId: params.commandId,
      input: params.input,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, command };
  } catch (error) {
    return handleCommandError(error, "Não foi possível incluir o item na comanda.");
  }
}

export async function updateCommandItemAction(params: {
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  itemId: string;
  input: Record<string, unknown>;
}): Promise<CommandMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const command = await updateCommandItem({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      commandId: params.commandId,
      itemId: params.itemId,
      input: params.input,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, command };
  } catch (error) {
    return handleCommandError(error, "Não foi possível atualizar o item da comanda.");
  }
}

export async function removeCommandItemAction(params: {
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  itemId: string;
  expectedVersion: number;
  reason: string;
}): Promise<CommandMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const command = await removeCommandItem({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      commandId: params.commandId,
      itemId: params.itemId,
      input: {
        expectedVersion: params.expectedVersion,
        reason: params.reason,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, command };
  } catch (error) {
    return handleCommandError(error, "Não foi possível remover o item da comanda.");
  }
}

export async function updateCommandGlobalDiscountAction(params: {
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  expectedVersion: number;
  globalDiscountCents: string | number;
  reason?: string | null;
}): Promise<CommandMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const command = await updateCommandGlobalDiscount({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      commandId: params.commandId,
      input: {
        expectedVersion: params.expectedVersion,
        globalDiscountCents: params.globalDiscountCents,
        reason: params.reason ?? null,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, command };
  } catch (error) {
    return handleCommandError(error, "Não foi possível atualizar o desconto global.");
  }
}

export async function updateCommandNotesAction(params: {
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  expectedVersion: number;
  notes?: string | null;
}): Promise<CommandMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const command = await updateCommandNotes({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      commandId: params.commandId,
      input: {
        expectedVersion: params.expectedVersion,
        notes: params.notes ?? null,
      },
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, command };
  } catch (error) {
    return handleCommandError(error, "Não foi possível atualizar as observações.");
  }
}

export async function transitionCommandStatusAction(params: {
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  expectedVersion: number;
  status: "open" | "ready_for_payment" | "cancelled";
  reason?: string | null;
}): Promise<CommandMutationResult> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const command = await transitionCommandStatus({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      commandId: params.commandId,
      input: {
        expectedVersion: params.expectedVersion,
        status: params.status,
        reason: params.reason ?? null,
      },
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, command };
  } catch (error) {
    return handleCommandError(error, "Não foi possível atualizar a situação da comanda.");
  }
}

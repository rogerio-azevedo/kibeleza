"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { isDomainError } from "@/lib/errors";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import type {
  InventoryCountDTO,
  ProductCatalogItemDTO,
  ProductCategoryDTO,
} from "@/modules/inventory/schemas";
import {
  createInventoryCount,
  createProduct04F,
  createProductCategory,
  recordInternalConsumption,
  recordManualStockMovement,
  recordPhysicalReturn,
  resolveInventoryCount,
  transferStockBetweenLocations,
  updateProduct04F,
  updateProductMinimumStock,
  upsertServiceMaterialTemplate,
} from "@/modules/inventory/service";

export type InventoryMutationResult<T = unknown> = {
  ok: boolean;
  error?: string;
  conflict?: boolean;
  data?: T;
};

function mapError(
  error: unknown,
  fallback: string,
): InventoryMutationResult<never> {
  if (isDomainError(error)) {
    return {
      ok: false,
      error: error.message,
      conflict: error.code === "CONFLICT",
    };
  }
  return { ok: false, error: fallback };
}

export async function createProductCategoryAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: Record<string, unknown>;
}): Promise<InventoryMutationResult<ProductCategoryDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await createProductCategory({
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
    return mapError(error, "Não foi possível criar a categoria de produto.");
  }
}

export async function createProduct04FAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: Record<string, unknown>;
}): Promise<InventoryMutationResult<ProductCatalogItemDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await createProduct04F({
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
    return mapError(error, "Não foi possível cadastrar o produto.");
  }
}

export async function updateProduct04FAction(params: {
  organizationSlug: string;
  locationSlug: string;
  productId: string;
  input: Record<string, unknown>;
}): Promise<InventoryMutationResult<ProductCatalogItemDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await updateProduct04F({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      productId: params.productId,
      input: params.input,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data };
  } catch (error) {
    return mapError(error, "Não foi possível atualizar o produto.");
  }
}

export async function updateProductMinimumStockAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: Record<string, unknown>;
}): Promise<InventoryMutationResult<{ productId: string; minimumQtyMilli: number }>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await updateProductMinimumStock({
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
    return mapError(error, "Não foi possível atualizar o estoque mínimo.");
  }
}

export async function recordManualStockMovementAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: Record<string, unknown>;
}): Promise<
  InventoryMutationResult<{
    movementId: string;
    balanceAfterMilli: number;
    deduplicated: boolean;
  }>
> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await recordManualStockMovement({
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
    return mapError(error, "Não foi possível registrar a movimentação de estoque.");
  }
}

export async function transferStockAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: Record<string, unknown>;
}): Promise<
  InventoryMutationResult<{
    transferGroupId: string;
    sourceBalanceAfterMilli: number;
    destinationBalanceAfterMilli: number;
  }>
> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await transferStockBetweenLocations({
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

export async function recordInternalConsumptionAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: Record<string, unknown>;
}): Promise<
  InventoryMutationResult<{
    movementId: string;
    deductedStockQtyMilli: number;
    balanceAfterMilli: number;
    deduplicated: boolean;
  }>
> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await recordInternalConsumption({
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
    return mapError(error, "Não foi possível registrar o consumo interno.");
  }
}

export async function recordPhysicalReturnAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: Record<string, unknown>;
}): Promise<
  InventoryMutationResult<{
    movementId: string;
    discardMovementId: string | null;
    balanceAfterMilli: number;
    deduplicated: boolean;
  }>
> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await recordPhysicalReturn({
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
    return mapError(error, "Não foi possível registrar a devolução física.");
  }
}

export async function createInventoryCountAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: Record<string, unknown>;
}): Promise<InventoryMutationResult<InventoryCountDTO>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await createInventoryCount({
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
    return mapError(error, "Não foi possível registrar a recontagem.");
  }
}

export async function resolveInventoryCountAction(params: {
  organizationSlug: string;
  locationSlug: string;
  countId: string;
  input: Record<string, unknown>;
}): Promise<
  InventoryMutationResult<{
    status: "approved" | "rejected";
    adjustmentMovementId: string | null;
  }>
> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await resolveInventoryCount({
      actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      countId: params.countId,
      input: params.input,
      ipAddress: extractClientIp(hdrs),
      userAgent: hdrs.get("user-agent"),
    });
    revalidatePath(`/app/o/${params.organizationSlug}`, "layout");
    return { ok: true, data };
  } catch (error) {
    return mapError(error, "Não foi possível resolver a recontagem.");
  }
}

export async function upsertServiceMaterialTemplateAction(params: {
  organizationSlug: string;
  locationSlug: string;
  input: Record<string, unknown>;
}): Promise<InventoryMutationResult<{ id: string }>> {
  try {
    const hdrs = await headers();
    const actor = await requireAuthenticatedActor(hdrs);
    const data = await upsertServiceMaterialTemplate({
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
    return mapError(error, "Não foi possível salvar a sugestão de material.");
  }
}

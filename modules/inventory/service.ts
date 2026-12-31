import "server-only";
import crypto from "node:crypto";
import { and, asc, desc, eq, gte, inArray, or, sql } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import {
  commandItems,
  commands,
  inventoryCounts,
  locations,
  payables,
  productCategories,
  productLocationStocks,
  products,
  professionalProfiles,
  serviceMaterialTemplates,
  services,
  stockMovements,
  user,
} from "@/db/schema";
import type { ProductPurpose, StockMovementType } from "@/db/schema/inventory";
import { normalizeSearchText } from "@/lib/br-format";
import { DomainError } from "@/lib/errors";
import { getTodayIsoInTimeZone, zonedDateMinuteToUtc } from "@/lib/time-slots";
import { recordAuditEvent } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import {
  checkLocationAccess,
  requireLocationAccess,
} from "@/modules/authorization/service";
import { uuidParamSchema } from "@/modules/commands/schemas";
import { listAuthorizedContextsForUser } from "@/modules/contexts/service";
import {
  createInventoryCountSchema,
  createProduct04FSchema,
  createProductCategorySchema,
  recordInternalConsumptionSchema,
  recordPhysicalReturnSchema,
  recordStockMovementSchema,
  resolveInventoryCountSchema,
  transferStockSchema,
  updateMinimumStockSchema,
  updateProduct04FSchema,
  upsertServiceMaterialTemplateSchema,
  type CommandInventoryContextDTO,
  type CommandProductReconciliationItemDTO,
  type InventoryCountDTO,
  type InventoryDashboardDTO,
  type ProductCatalogItemDTO,
  type ProductCategoryDTO,
  type ServiceMaterialSuggestionDTO,
  type StockMovementDTO,
} from "./schemas";
import {
  QUANTITY_SCALE,
  UNIT_META,
  computeGrossMarginBps,
  computeMovementTotalCostCents,
  computeWeightedAverageCostCents,
  convertConsumptionMilliToStockMilli,
  formatQuantityMilliPtBr,
  validateAndResolveUnitConversion,
} from "./units";

type DbOrTx = Pick<Database, "select" | "insert" | "update" | "delete">;

function getPgErrorCode(error: unknown): { code?: string; constraint?: string } {
  if (!error || typeof error !== "object") return {};
  const err = error as {
    code?: string;
    constraint?: string;
    cause?: { code?: string; constraint?: string };
  };
  return {
    code: err.code ?? err.cause?.code,
    constraint: err.constraint ?? err.cause?.constraint,
  };
}

async function ensureAndLockLocationStockTx(params: {
  tx: DbOrTx;
  organizationId: string;
  locationId: string;
  productId: string;
  initialMinimumQtyMilli?: number;
}): Promise<typeof productLocationStocks.$inferSelect> {
  await params.tx
    .insert(productLocationStocks)
    .values({
      organizationId: params.organizationId,
      locationId: params.locationId,
      productId: params.productId,
      availableQtyMilli: 0,
      minimumQtyMilli: params.initialMinimumQtyMilli ?? 0,
      weightedAvgCostCents: 0,
      version: 1,
    })
    .onConflictDoNothing();

  const [locked] = await params.tx
    .select()
    .from(productLocationStocks)
    .where(
      and(
        eq(productLocationStocks.organizationId, params.organizationId),
        eq(productLocationStocks.locationId, params.locationId),
        eq(productLocationStocks.productId, params.productId),
      ),
    )
    .for("update")
    .limit(1);

  return locked!;
}

// ============================================================================
// CATEGORIAS DE PRODUTO
// ============================================================================

export async function createProductCategory(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<ProductCategoryDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "products:manage",
  });

  const parsed = createProductCategorySchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Categoria de produto inválida.",
    );
  }

  const db = getDb();
  try {
    const [inserted] = await db
      .insert(productCategories)
      .values({
        organizationId: scope.organizationId,
        name: parsed.data.name,
        nameNormalized: normalizeSearchText(parsed.data.name),
        sortOrder: parsed.data.sortOrder,
        status: "active",
      })
      .returning();

    await recordAuditEvent({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      actorUserId: params.actor.userId,
      action: "product_category.created",
      targetType: "product_category",
      targetId: inserted!.id,
      outcome: "succeeded",
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    return {
      id: inserted!.id,
      name: inserted!.name,
      sortOrder: inserted!.sortOrder,
      status: inserted!.status,
    };
  } catch (error) {
    const pgErr = getPgErrorCode(error);
    if (pgErr.code === "23505") {
      throw new DomainError(
        "CONFLICT",
        "Já existe uma categoria de produtos com este nome neste salão.",
      );
    }
    throw error;
  }
}

// ============================================================================
// CATÁLOGO UNIFICADO DE PRODUTOS (04A + 04F)
// ============================================================================

export async function listProductCatalog(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  includeInactive?: boolean;
  purpose?: ProductPurpose | "all";
  search?: string;
  lowStockOnly?: boolean;
}): Promise<ProductCatalogItemDTO[]> {
  const scope = await checkLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "operations:view",
  });

  if (
    !scope ||
    (!scope.permissions.includes("products:view") &&
      !scope.permissions.includes("products:manage") &&
      !scope.permissions.includes("inventory:view") &&
      !scope.permissions.includes("inventory:manage") &&
      !scope.permissions.includes("inventory:consume") &&
      !scope.permissions.includes("commands:view"))
  ) {
    throw new DomainError(
      "FORBIDDEN",
      "Você não tem permissão para consultar produtos nesta unidade.",
    );
  }

  const canViewCost = scope.permissions.includes("products:cost_view");
  const db = getDb();

  const conditions = [eq(products.organizationId, scope.organizationId)];
  if (!params.includeInactive) {
    conditions.push(eq(products.status, "active"));
  }
  if (params.purpose && params.purpose !== "all") {
    conditions.push(eq(products.purpose, params.purpose));
  }

  const rows = await db
    .select({
      product: products,
      categoryName: productCategories.name,
      stock: productLocationStocks,
    })
    .from(products)
    .leftJoin(
      productCategories,
      and(
        eq(productCategories.id, products.categoryId),
        eq(productCategories.organizationId, products.organizationId),
      ),
    )
    .leftJoin(
      productLocationStocks,
      and(
        eq(productLocationStocks.productId, products.id),
        eq(productLocationStocks.organizationId, products.organizationId),
        eq(productLocationStocks.locationId, scope.locationId),
      ),
    )
    .where(and(...conditions))
    .orderBy(asc(products.name));

  const queryNorm = params.search ? normalizeSearchText(params.search) : "";
  const queryRaw = params.search ? params.search.trim().toLowerCase() : "";

  const mapped: ProductCatalogItemDTO[] = [];
  for (const row of rows) {
    const p = row.product;
    if (queryNorm) {
      const hitName = p.nameNormalized.includes(queryNorm);
      const hitSku = p.sku ? p.sku.toLowerCase().includes(queryRaw) : false;
      const hitBarcode = p.barcode
        ? p.barcode.toLowerCase().includes(queryRaw)
        : false;
      const hitBrand = p.brand
        ? normalizeSearchText(p.brand).includes(queryNorm)
        : false;
      if (!hitName && !hitSku && !hitBarcode && !hitBrand) continue;
    }

    const availableQtyMilli = row.stock?.availableQtyMilli ?? 0;
    const minimumQtyMilli = row.stock?.minimumQtyMilli ?? 0;
    const belowMinimum =
      p.status === "active" &&
      minimumQtyMilli > 0 &&
      availableQtyMilli <= minimumQtyMilli;

    if (params.lowStockOnly && !belowMinimum) continue;

    const avgCost = row.stock?.weightedAvgCostCents ?? 0;
    const effectiveCost = avgCost > 0 ? avgCost : p.referenceCostCents;
    const stockValueCents = computeMovementTotalCostCents(
      availableQtyMilli,
      effectiveCost,
    );
    const marginBps =
      p.purpose !== "internal_consumption"
        ? computeGrossMarginBps(p.priceCents, effectiveCost)
        : null;

    mapped.push({
      id: p.id,
      categoryId: p.categoryId,
      categoryName: row.categoryName ?? null,
      sku: p.sku,
      barcode: p.barcode,
      brand: p.brand,
      name: p.name,
      description: p.description,
      purpose: p.purpose,
      stockUnit: p.stockUnit,
      consumptionUnit: p.consumptionUnit,
      conversionFactorMilli: p.conversionFactorMilli,
      priceCents: p.priceCents,
      tracksExpiration: p.tracksExpiration,
      expirationNotes: p.expirationNotes,
      status: p.status,
      version: p.version,
      availableQtyMilli,
      minimumQtyMilli,
      belowMinimum,
      lastMovementAt: row.stock?.lastMovementAt?.toISOString() ?? null,
      referenceCostCents: canViewCost ? p.referenceCostCents : null,
      weightedAvgCostCents: canViewCost ? avgCost : null,
      stockValueCents: canViewCost ? stockValueCents : null,
      grossMarginBps: canViewCost ? marginBps : null,
    });
  }

  return mapped;
}

export async function createProduct04F(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<ProductCatalogItemDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "products:manage",
  });

  const parsed = createProduct04FSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do produto inválidos.",
    );
  }

  const data = parsed.data;
  const providedFactor =
    data.conversionFactorMilli ?? data.conversionFactor ?? undefined;
  const convCheck = validateAndResolveUnitConversion({
    stockUnit: data.stockUnit,
    consumptionUnit: data.consumptionUnit,
    conversionFactorMilli: providedFactor,
  });
  if (!convCheck.ok) {
    throw new DomainError("VALIDATION_ERROR", convCheck.error);
  }

  if (
    data.initialStockQty > 0 &&
    !scope.permissions.includes("inventory:manage")
  ) {
    throw new DomainError(
      "FORBIDDEN",
      "Apenas perfis com permissão de estoque (inventory:manage) podem definir saldo inicial na criação.",
    );
  }

  const db = getDb();
  try {
    const createdId = await db.transaction(async (tx) => {
      if (data.categoryId) {
        const [cat] = await tx
          .select({ id: productCategories.id })
          .from(productCategories)
          .where(
            and(
              eq(productCategories.organizationId, scope.organizationId),
              eq(productCategories.id, data.categoryId),
            ),
          )
          .limit(1);
        if (!cat) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Categoria de produto não encontrada neste salão.",
          );
        }
      }

      const [inserted] = await tx
        .insert(products)
        .values({
          organizationId: scope.organizationId,
          categoryId: data.categoryId,
          sku: data.sku,
          barcode: data.barcode,
          brand: data.brand,
          name: data.name,
          nameNormalized: normalizeSearchText(data.name),
          description: data.description,
          purpose: data.purpose,
          stockUnit: data.stockUnit,
          consumptionUnit: data.consumptionUnit,
          conversionFactorMilli: convCheck.conversionFactorMilli,
          referenceCostCents: data.referenceCostCents,
          priceCents: data.priceCents,
          tracksExpiration: data.tracksExpiration,
          expirationNotes: data.tracksExpiration ? data.expirationNotes : null,
          status: "active",
          version: 1,
          createdByUserId: params.actor.userId,
          updatedByUserId: params.actor.userId,
        })
        .returning();

      const productId = inserted!.id;
      const now = new Date();
      const unitCost =
        data.initialUnitCostCents > 0
          ? data.initialUnitCostCents
          : data.referenceCostCents;

      await tx.insert(productLocationStocks).values({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        productId,
        availableQtyMilli: data.initialStockQty,
        minimumQtyMilli: data.minimumQty,
        weightedAvgCostCents: data.initialStockQty > 0 ? unitCost : 0,
        lastMovementAt: data.initialStockQty > 0 ? now : null,
        version: 1,
      });

      if (data.initialStockQty > 0) {
        const totalCostCents = computeMovementTotalCostCents(
          data.initialStockQty,
          unitCost,
        );
        await tx.insert(stockMovements).values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          productId,
          movementType: "opening_balance",
          direction: "in",
          quantityMilli: data.initialStockQty,
          signedQuantityMilli: data.initialStockQty,
          balanceAfterMilli: data.initialStockQty,
          enteredUnit: data.stockUnit,
          enteredQtyMilli: data.initialStockQty,
          unitCostCents: unitCost,
          totalCostCents,
          weightedAvgCostAfterCents: unitCost,
          sourceType: "manual",
          reason:
            data.initialStockReason ??
            `Saldo inicial autorizado no cadastro do produto ${data.name}`,
          occurredAt: now,
          recordedByUserId: params.actor.userId,
        });
      }

      return productId;
    });

    await recordAuditEvent({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      actorUserId: params.actor.userId,
      action: "product.created",
      targetType: "product",
      targetId: createdId,
      outcome: "succeeded",
      metadata: {
        purpose: data.purpose,
        stockUnit: data.stockUnit,
        consumptionUnit: data.consumptionUnit,
        priceCents: data.priceCents,
        initialStockQty: data.initialStockQty,
      },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    const items = await listProductCatalog({
      actor: params.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      includeInactive: true,
    });
    return items.find((i) => i.id === createdId)!;
  } catch (error) {
    const pgErr = getPgErrorCode(error);
    if (pgErr.code === "23505" && pgErr.constraint === "products_org_sku_uidx") {
      throw new DomainError(
        "CONFLICT",
        "Já existe um produto cadastrado com este SKU neste salão.",
      );
    }
    if (
      pgErr.code === "23505" &&
      pgErr.constraint === "products_org_barcode_uidx"
    ) {
      throw new DomainError(
        "CONFLICT",
        "Já existe um produto cadastrado com este código de barras neste salão.",
      );
    }
    throw error;
  }
}

export async function updateProduct04F(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  productId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<ProductCatalogItemDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "products:manage",
  });

  if (!uuidParamSchema.safeParse(params.productId).success) {
    throw new DomainError("NOT_FOUND", "Produto não encontrado.");
  }

  const parsed = updateProduct04FSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do produto inválidos.",
    );
  }
  const data = parsed.data;
  const db = getDb();

  try {
    const result = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(products)
        .where(
          and(
            eq(products.organizationId, scope.organizationId),
            eq(products.id, params.productId),
          ),
        )
        .for("update")
        .limit(1);

      if (!existing) {
        throw new DomainError("NOT_FOUND", "Produto não encontrado neste salão.");
      }

      if (existing.version !== data.expectedVersion) {
        throw new DomainError(
          "CONFLICT",
          "Este produto foi alterado por outra pessoa. Recarregue antes de salvar.",
        );
      }

      const nextStockUnit = data.stockUnit ?? existing.stockUnit;
      const nextConsumptionUnit =
        data.consumptionUnit ?? existing.consumptionUnit;

      if (nextStockUnit !== existing.stockUnit) {
        const [anyMov] = await tx
          .select({ id: stockMovements.id })
          .from(stockMovements)
          .where(
            and(
              eq(stockMovements.organizationId, scope.organizationId),
              eq(stockMovements.productId, existing.id),
            ),
          )
          .limit(1);
        if (anyMov) {
          throw new DomainError(
            "CONFLICT",
            "Não é permitido alterar a unidade base de estoque de um produto que já possui movimentações registradas.",
          );
        }
      }

      const providedFactor =
        data.conversionFactorMilli ??
        data.conversionFactor ??
        (nextStockUnit === existing.stockUnit &&
        nextConsumptionUnit === existing.consumptionUnit
          ? existing.conversionFactorMilli
          : undefined);

      const convCheck = validateAndResolveUnitConversion({
        stockUnit: nextStockUnit,
        consumptionUnit: nextConsumptionUnit,
        conversionFactorMilli: providedFactor,
      });
      if (!convCheck.ok) {
        throw new DomainError("VALIDATION_ERROR", convCheck.error);
      }

      if (data.categoryId) {
        const [cat] = await tx
          .select({ id: productCategories.id })
          .from(productCategories)
          .where(
            and(
              eq(productCategories.organizationId, scope.organizationId),
              eq(productCategories.id, data.categoryId),
            ),
          )
          .limit(1);
        if (!cat) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Categoria de produto não encontrada neste salão.",
          );
        }
      }

      const nextStatus = data.status ?? existing.status;
      const nextTracksExpiration =
        data.tracksExpiration ?? existing.tracksExpiration;
      const now = new Date();

      await tx
        .update(products)
        .set({
          categoryId:
            data.categoryId !== undefined ? data.categoryId : existing.categoryId,
          name: data.name,
          nameNormalized: normalizeSearchText(data.name),
          sku: data.sku,
          barcode:
            data.barcode !== undefined ? data.barcode : existing.barcode,
          brand: data.brand !== undefined ? data.brand : existing.brand,
          description: data.description,
          purpose: data.purpose ?? existing.purpose,
          stockUnit: nextStockUnit,
          consumptionUnit: nextConsumptionUnit,
          conversionFactorMilli: convCheck.conversionFactorMilli,
          referenceCostCents:
            data.referenceCostCents !== undefined
              ? data.referenceCostCents
              : existing.referenceCostCents,
          priceCents: data.priceCents,
          tracksExpiration: nextTracksExpiration,
          expirationNotes: nextTracksExpiration
            ? data.expirationNotes !== undefined
              ? data.expirationNotes
              : existing.expirationNotes
            : null,
          status: nextStatus,
          inactivatedAt:
            nextStatus === "inactive"
              ? existing.inactivatedAt ?? now
              : null,
          version: existing.version + 1,
          updatedByUserId: params.actor.userId,
          updatedAt: now,
        })
        .where(
          and(
            eq(products.organizationId, scope.organizationId),
            eq(products.id, existing.id),
          ),
        );

      if (data.minimumQty !== undefined) {
        const stock = await ensureAndLockLocationStockTx({
          tx,
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          productId: existing.id,
          initialMinimumQtyMilli: data.minimumQty,
        });
        if (stock.minimumQtyMilli !== data.minimumQty) {
          await tx
            .update(productLocationStocks)
            .set({
              minimumQtyMilli: data.minimumQty,
              version: stock.version + 1,
              updatedAt: now,
            })
            .where(
              and(
                eq(productLocationStocks.organizationId, scope.organizationId),
                eq(productLocationStocks.id, stock.id),
              ),
            );
        }
      }

      return { previousStatus: existing.status, nextStatus };
    });

    await recordAuditEvent({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      actorUserId: params.actor.userId,
      action:
        result.nextStatus !== result.previousStatus
          ? result.nextStatus === "inactive"
            ? "product.inactivated"
            : "product.restored"
          : "product.updated",
      targetType: "product",
      targetId: params.productId,
      outcome: "succeeded",
      metadata: { status: result.nextStatus, priceCents: data.priceCents },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    const items = await listProductCatalog({
      actor: params.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      includeInactive: true,
    });
    return items.find((i) => i.id === params.productId)!;
  } catch (error) {
    const pgErr = getPgErrorCode(error);
    if (pgErr.code === "23505" && pgErr.constraint === "products_org_sku_uidx") {
      throw new DomainError(
        "CONFLICT",
        "Já existe outro produto cadastrado com este SKU neste salão.",
      );
    }
    if (
      pgErr.code === "23505" &&
      pgErr.constraint === "products_org_barcode_uidx"
    ) {
      throw new DomainError(
        "CONFLICT",
        "Já existe outro produto cadastrado com este código de barras neste salão.",
      );
    }
    throw error;
  }
}

export async function updateProductMinimumStock(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ productId: string; minimumQtyMilli: number }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "inventory:manage",
  });

  const parsed = updateMinimumStockSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Estoque mínimo inválido.",
    );
  }

  const db = getDb();
  await db.transaction(async (tx) => {
    const [prod] = await tx
      .select({ id: products.id })
      .from(products)
      .where(
        and(
          eq(products.organizationId, scope.organizationId),
          eq(products.id, parsed.data.productId),
        ),
      )
      .limit(1);
    if (!prod) {
      throw new DomainError("NOT_FOUND", "Produto não encontrado neste salão.");
    }

    const stock = await ensureAndLockLocationStockTx({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      productId: prod.id,
      initialMinimumQtyMilli: parsed.data.minimumQty,
    });
    await tx
      .update(productLocationStocks)
      .set({
        minimumQtyMilli: parsed.data.minimumQty,
        version: stock.version + 1,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(productLocationStocks.organizationId, scope.organizationId),
          eq(productLocationStocks.id, stock.id),
        ),
      );
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "inventory.minimum_updated",
    targetType: "product",
    targetId: parsed.data.productId,
    outcome: "succeeded",
    metadata: { minimumQtyMilli: parsed.data.minimumQty },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    productId: parsed.data.productId,
    minimumQtyMilli: parsed.data.minimumQty,
  };
}

// ============================================================================
// MOVIMENTAÇÕES DE ESTOQUE (APPEND-ONLY, IMUTÁVEIS E AUDITADAS)
// ============================================================================

export async function recordManualStockMovement(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ movementId: string; balanceAfterMilli: number; deduplicated: boolean }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "inventory:manage",
  });

  const parsed = recordStockMovementSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados da movimentação inválidos.",
    );
  }
  const data = parsed.data;
  const db = getDb();

  if (data.idempotencyKey) {
    const [existing] = await db
      .select({
        id: stockMovements.id,
        balanceAfterMilli: stockMovements.balanceAfterMilli,
      })
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.organizationId, scope.organizationId),
          eq(stockMovements.idempotencyKey, data.idempotencyKey),
        ),
      )
      .limit(1);
    if (existing) {
      return {
        movementId: existing.id,
        balanceAfterMilli: existing.balanceAfterMilli,
        deduplicated: true,
      };
    }
  }

  try {
    const result = await db.transaction(async (tx) => {
      if (data.idempotencyKey) {
        const [existingInTx] = await tx
          .select({
            id: stockMovements.id,
            balanceAfterMilli: stockMovements.balanceAfterMilli,
          })
          .from(stockMovements)
          .where(
            and(
              eq(stockMovements.organizationId, scope.organizationId),
              eq(stockMovements.idempotencyKey, data.idempotencyKey),
            ),
          )
          .limit(1);
        if (existingInTx) {
          return {
            movementId: existingInTx.id,
            balanceAfterMilli: existingInTx.balanceAfterMilli,
            deduplicated: true,
          };
        }
      }

      const [prod] = await tx
        .select()
        .from(products)
        .where(
          and(
            eq(products.organizationId, scope.organizationId),
            eq(products.id, data.productId),
          ),
        )
        .limit(1);

      if (!prod) {
        throw new DomainError("NOT_FOUND", "Produto não encontrado neste salão.");
      }
      if (prod.status !== "active" && data.movementType !== "reversal_compensation") {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Reative o produto antes de registrar novas entradas ou saídas de estoque.",
        );
      }

      // Valida conta a pagar opcional (apenas vínculo documental, NUNCA cria/duplica despesa financeira!)
      if (data.payableId) {
        if (data.movementType !== "purchase_entry") {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Vínculo com conta a pagar é permitido apenas em entradas por compra.",
          );
        }
        const [payRow] = await tx
          .select({ id: payables.id })
          .from(payables)
          .where(
            and(
              eq(payables.organizationId, scope.organizationId),
              eq(payables.locationId, scope.locationId),
              eq(payables.id, data.payableId),
            ),
          )
          .limit(1);
        if (!payRow) {
          throw new DomainError(
            "NOT_FOUND",
            "Conta a pagar informada não encontrada nesta unidade.",
          );
        }
      }

      let direction: "in" | "out";
      let unitCostCents = data.unitCostCents;
      let refMovementId: string | null = null;
      let sourceType: "manual" | "compensation" = "manual";

      if (data.movementType === "reversal_compensation") {
        if (!data.referenceMovementId) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Lançamento compensatório exige selecionar o movimento original de referência.",
          );
        }
        const [orig] = await tx
          .select()
          .from(stockMovements)
          .where(
            and(
              eq(stockMovements.organizationId, scope.organizationId),
              eq(stockMovements.locationId, scope.locationId),
              eq(stockMovements.id, data.referenceMovementId),
              eq(stockMovements.productId, prod.id),
            ),
          )
          .limit(1);
        if (!orig) {
          throw new DomainError(
            "NOT_FOUND",
            "Movimento original não encontrado para este produto nesta unidade.",
          );
        }
        // Compensação inverte a direção do lançamento original sem jamais editar ou apagar o histórico
        direction = orig.direction === "in" ? "out" : "in";
        unitCostCents = orig.unitCostCents;
        refMovementId = orig.id;
        sourceType = "compensation";
      } else if (
        data.movementType === "opening_balance" ||
        data.movementType === "purchase_entry"
      ) {
        direction = "in";
        if (unitCostCents === 0) {
          unitCostCents = prod.referenceCostCents;
        }
      } else {
        direction = "out";
      }

      const stock = await ensureAndLockLocationStockTx({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        productId: prod.id,
      });

      const qtyMilli = data.quantity;
      if (direction === "out" && stock.availableQtyMilli < qtyMilli) {
        const unitLabel = UNIT_META[prod.stockUnit].shortLabel;
        throw new DomainError(
          "CONFLICT",
          `Saldo insuficiente para "${prod.name}": disponível ${formatQuantityMilliPtBr(stock.availableQtyMilli)} ${unitLabel}, solicitado ${formatQuantityMilliPtBr(qtyMilli)} ${unitLabel}. Saldo negativo não é permitido.`,
        );
      }

      const nextBalance =
        direction === "in"
          ? stock.availableQtyMilli + qtyMilli
          : stock.availableQtyMilli - qtyMilli;

      let effectiveUnitCost = unitCostCents;
      let nextWeightedAvgCost = stock.weightedAvgCostCents;

      if (direction === "in") {
        nextWeightedAvgCost = computeWeightedAverageCostCents({
          currentQtyMilli: stock.availableQtyMilli,
          currentAvgCostCents: stock.weightedAvgCostCents,
          incomingQtyMilli: qtyMilli,
          incomingUnitCostCents: effectiveUnitCost,
        });
      } else {
        effectiveUnitCost =
          stock.weightedAvgCostCents > 0
            ? stock.weightedAvgCostCents
            : prod.referenceCostCents;
      }

      const totalCostCents = computeMovementTotalCostCents(
        qtyMilli,
        effectiveUnitCost,
      );
      const now = new Date();

      const [mov] = await tx
        .insert(stockMovements)
        .values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          productId: prod.id,
          movementType: data.movementType,
          direction,
          quantityMilli: qtyMilli,
          signedQuantityMilli: direction === "in" ? qtyMilli : -qtyMilli,
          balanceAfterMilli: nextBalance,
          enteredUnit: prod.stockUnit,
          enteredQtyMilli: qtyMilli,
          unitCostCents: effectiveUnitCost,
          totalCostCents,
          weightedAvgCostAfterCents: nextWeightedAvgCost,
          sourceType,
          sourceId: refMovementId,
          referenceMovementId: refMovementId,
          payableId: data.payableId,
          documentReference: data.documentReference,
          reason: data.reason,
          idempotencyKey: data.idempotencyKey,
          occurredAt: now,
          recordedByUserId: params.actor.userId,
        })
        .returning({ id: stockMovements.id });

      await tx
        .update(productLocationStocks)
        .set({
          availableQtyMilli: nextBalance,
          weightedAvgCostCents: nextWeightedAvgCost,
          lastMovementAt: now,
          version: stock.version + 1,
          updatedAt: now,
        })
        .where(
          and(
            eq(productLocationStocks.organizationId, scope.organizationId),
            eq(productLocationStocks.id, stock.id),
          ),
        );

      return {
        movementId: mov!.id,
        balanceAfterMilli: nextBalance,
        deduplicated: false,
      };
    });

    if (!result.deduplicated) {
      await recordAuditEvent({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "inventory.movement_recorded",
        targetType: "stock_movement",
        targetId: result.movementId,
        outcome: "succeeded",
        metadata: {
          movementType: data.movementType,
          productId: data.productId,
          quantityMilli: data.quantity,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      });
    }

    return result;
  } catch (error) {
    const pgErr = getPgErrorCode(error);
    if (
      pgErr.code === "23505" &&
      pgErr.constraint === "stock_movements_org_idem_uidx" &&
      data.idempotencyKey
    ) {
      const [existing] = await db
        .select({
          id: stockMovements.id,
          balanceAfterMilli: stockMovements.balanceAfterMilli,
        })
        .from(stockMovements)
        .where(
          and(
            eq(stockMovements.organizationId, scope.organizationId),
            eq(stockMovements.idempotencyKey, data.idempotencyKey),
          ),
        )
        .limit(1);
      if (existing) {
        return {
          movementId: existing.id,
          balanceAfterMilli: existing.balanceAfterMilli,
          deduplicated: true,
        };
      }
    }
    throw error;
  }
}

// ============================================================================
// TRANSFERÊNCIA ENTRE UNIDADES AUTORIZADAS
// ============================================================================

export async function transferStockBetweenLocations(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{
  transferGroupId: string;
  sourceBalanceAfterMilli: number;
  destinationBalanceAfterMilli: number;
}> {
  const sourceScope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "inventory:manage",
  });

  const parsed = transferStockSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados da transferência inválidos.",
    );
  }
  const data = parsed.data;

  if (data.destinationLocationId === sourceScope.locationId) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "A unidade de destino deve ser diferente da unidade de origem.",
    );
  }

  const db = getDb();
  const [destLocation] = await db
    .select({
      id: locations.id,
      slug: locations.slug,
      name: locations.name,
      status: locations.status,
    })
    .from(locations)
    .where(
      and(
        eq(locations.organizationId, sourceScope.organizationId),
        eq(locations.id, data.destinationLocationId),
      ),
    )
    .limit(1);

  if (!destLocation || destLocation.status !== "active") {
    throw new DomainError(
      "NOT_FOUND",
      "Unidade de destino não encontrada ou inativa neste salão.",
    );
  }

  // Exige permissão `inventory:manage` TAMBÉM na unidade de destino!
  const destScope = await checkLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: destLocation.slug,
    requiredPermission: "inventory:manage",
  });

  if (!destScope) {
    throw new DomainError(
      "FORBIDDEN",
      `Você não tem permissão de administração de estoque na unidade de destino "${destLocation.name}".`,
    );
  }

  const transferGroupId = crypto.randomUUID();
  const res = await db.transaction(async (tx) => {
    const [prod] = await tx
      .select()
      .from(products)
      .where(
        and(
          eq(products.organizationId, sourceScope.organizationId),
          eq(products.id, data.productId),
        ),
      )
      .limit(1);

    if (!prod) {
      throw new DomainError("NOT_FOUND", "Produto não encontrado neste salão.");
    }

    // Lock em ordem determinística por locationId (evita deadlocks em transferências cruzadas)
    const orderedLocIds = [sourceScope.locationId, destLocation.id].sort();
    const stockByLoc = new Map<
      string,
      typeof productLocationStocks.$inferSelect
    >();
    for (const locId of orderedLocIds) {
      const locked = await ensureAndLockLocationStockTx({
        tx,
        organizationId: sourceScope.organizationId,
        locationId: locId,
        productId: prod.id,
      });
      stockByLoc.set(locId, locked);
    }

    const srcStock = stockByLoc.get(sourceScope.locationId)!;
    const dstStock = stockByLoc.get(destLocation.id)!;

    if (srcStock.availableQtyMilli < data.quantity) {
      const unitLabel = UNIT_META[prod.stockUnit].shortLabel;
      throw new DomainError(
        "CONFLICT",
        `Saldo insuficiente na unidade "${sourceScope.locationName}" para transferir "${prod.name}": disponível ${formatQuantityMilliPtBr(srcStock.availableQtyMilli)} ${unitLabel}.`,
      );
    }

    const unitCostCents =
      srcStock.weightedAvgCostCents > 0
        ? srcStock.weightedAvgCostCents
        : prod.referenceCostCents;
    const totalCostCents = computeMovementTotalCostCents(
      data.quantity,
      unitCostCents,
    );

    const nextSrcBalance = srcStock.availableQtyMilli - data.quantity;
    const nextDstBalance = dstStock.availableQtyMilli + data.quantity;
    const nextDstAvgCost = computeWeightedAverageCostCents({
      currentQtyMilli: dstStock.availableQtyMilli,
      currentAvgCostCents: dstStock.weightedAvgCostCents,
      incomingQtyMilli: data.quantity,
      incomingUnitCostCents: unitCostCents,
    });
    const now = new Date();

    await tx.insert(stockMovements).values([
      {
        organizationId: sourceScope.organizationId,
        locationId: sourceScope.locationId,
        productId: prod.id,
        movementType: "transfer_out",
        direction: "out",
        quantityMilli: data.quantity,
        signedQuantityMilli: -data.quantity,
        balanceAfterMilli: nextSrcBalance,
        enteredUnit: prod.stockUnit,
        enteredQtyMilli: data.quantity,
        unitCostCents,
        totalCostCents,
        weightedAvgCostAfterCents: srcStock.weightedAvgCostCents,
        sourceType: "transfer",
        sourceId: transferGroupId,
        counterpartLocationId: destLocation.id,
        transferGroupId,
        documentReference: data.documentReference,
        reason: `Transferência para ${destLocation.name}: ${data.reason}`,
        idempotencyKey: data.idempotencyKey
          ? `${data.idempotencyKey}:out`
          : null,
        occurredAt: now,
        recordedByUserId: params.actor.userId,
      },
      {
        organizationId: sourceScope.organizationId,
        locationId: destLocation.id,
        productId: prod.id,
        movementType: "transfer_in",
        direction: "in",
        quantityMilli: data.quantity,
        signedQuantityMilli: data.quantity,
        balanceAfterMilli: nextDstBalance,
        enteredUnit: prod.stockUnit,
        enteredQtyMilli: data.quantity,
        unitCostCents,
        totalCostCents,
        weightedAvgCostAfterCents: nextDstAvgCost,
        sourceType: "transfer",
        sourceId: transferGroupId,
        counterpartLocationId: sourceScope.locationId,
        transferGroupId,
        documentReference: data.documentReference,
        reason: `Transferência recebida de ${sourceScope.locationName}: ${data.reason}`,
        idempotencyKey: data.idempotencyKey
          ? `${data.idempotencyKey}:in`
          : null,
        occurredAt: now,
        recordedByUserId: params.actor.userId,
      },
    ]);

    await tx
      .update(productLocationStocks)
      .set({
        availableQtyMilli: nextSrcBalance,
        lastMovementAt: now,
        version: srcStock.version + 1,
        updatedAt: now,
      })
      .where(
        and(
          eq(productLocationStocks.organizationId, sourceScope.organizationId),
          eq(productLocationStocks.id, srcStock.id),
        ),
      );

    await tx
      .update(productLocationStocks)
      .set({
        availableQtyMilli: nextDstBalance,
        weightedAvgCostCents: nextDstAvgCost,
        lastMovementAt: now,
        version: dstStock.version + 1,
        updatedAt: now,
      })
      .where(
        and(
          eq(productLocationStocks.organizationId, sourceScope.organizationId),
          eq(productLocationStocks.id, dstStock.id),
        ),
      );

    return {
      transferGroupId,
      sourceBalanceAfterMilli: nextSrcBalance,
      destinationBalanceAfterMilli: nextDstBalance,
    };
  });

  await recordAuditEvent({
    organizationId: sourceScope.organizationId,
    locationId: sourceScope.locationId,
    actorUserId: params.actor.userId,
    action: "inventory.transfer_recorded",
    targetType: "transfer_group",
    targetId: transferGroupId,
    outcome: "succeeded",
    metadata: {
      productId: data.productId,
      destinationLocationId: destLocation.id,
      quantityMilli: data.quantity,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return res;
}

// ============================================================================
// CONSUMO INTERNO DE MATERIAL (NÃO FATURÁVEL, FRACIONADO, SEM COMISSÃO/RECEITA)
// ============================================================================

export async function recordInternalConsumption(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{
  movementId: string;
  deductedStockQtyMilli: number;
  balanceAfterMilli: number;
  deduplicated: boolean;
}> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "inventory:consume",
  });

  const parsed = recordInternalConsumptionSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do consumo interno inválidos.",
    );
  }
  const data = parsed.data;
  const db = getDb();

  if (data.idempotencyKey) {
    const [existing] = await db
      .select({
        id: stockMovements.id,
        quantityMilli: stockMovements.quantityMilli,
        balanceAfterMilli: stockMovements.balanceAfterMilli,
      })
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.organizationId, scope.organizationId),
          eq(stockMovements.idempotencyKey, data.idempotencyKey),
        ),
      )
      .limit(1);
    if (existing) {
      return {
        movementId: existing.id,
        deductedStockQtyMilli: existing.quantityMilli,
        balanceAfterMilli: existing.balanceAfterMilli,
        deduplicated: true,
      };
    }
  }

  const result = await db.transaction(async (tx) => {
    const [prod] = await tx
      .select()
      .from(products)
      .where(
        and(
          eq(products.organizationId, scope.organizationId),
          eq(products.id, data.productId),
        ),
      )
      .limit(1);

    if (!prod) {
      throw new DomainError("NOT_FOUND", "Material não encontrado neste salão.");
    }
    if (prod.status !== "active") {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Este produto está inativo e não pode ser lançado como consumo interno.",
      );
    }
    if (prod.purpose === "resale") {
      throw new DomainError(
        "VALIDATION_ERROR",
        `O produto "${prod.name}" está configurado apenas para revenda. Altere a finalidade para "Consumo interno" ou "Revenda e consumo interno" antes de registrar consumo.`,
      );
    }

    if (data.commandId) {
      const [cmd] = await tx
        .select({ id: commands.id })
        .from(commands)
        .where(
          and(
            eq(commands.organizationId, scope.organizationId),
            eq(commands.locationId, scope.locationId),
            eq(commands.id, data.commandId),
          ),
        )
        .limit(1);
      if (!cmd) {
        throw new DomainError(
          "NOT_FOUND",
          "Comanda informada não encontrada nesta unidade.",
        );
      }
    }

    if (data.serviceId) {
      const [svc] = await tx
        .select({ id: services.id })
        .from(services)
        .where(
          and(
            eq(services.organizationId, scope.organizationId),
            eq(services.id, data.serviceId),
          ),
        )
        .limit(1);
      if (!svc) {
        throw new DomainError("NOT_FOUND", "Serviço informado não encontrado.");
      }
    }

    if (data.professionalProfileId) {
      const [prof] = await tx
        .select({ id: professionalProfiles.id })
        .from(professionalProfiles)
        .where(
          and(
            eq(professionalProfiles.organizationId, scope.organizationId),
            eq(professionalProfiles.id, data.professionalProfileId),
          ),
        )
        .limit(1);
      if (!prof) {
        throw new DomainError(
          "NOT_FOUND",
          "Profissional informado não encontrado neste salão.",
        );
      }
    }

    // Converte quantidade informada na unidade de consumo para a unidade de estoque em precisão fixa
    const stockQtyMilli = convertConsumptionMilliToStockMilli({
      consumptionQtyMilli: data.quantity,
      conversionFactorMilli: prod.conversionFactorMilli,
    });

    const stock = await ensureAndLockLocationStockTx({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      productId: prod.id,
    });

    if (stock.availableQtyMilli < stockQtyMilli) {
      const unitLabel = UNIT_META[prod.stockUnit].shortLabel;
      throw new DomainError(
        "CONFLICT",
        `Saldo insuficiente para consumo interno de "${prod.name}": disponível ${formatQuantityMilliPtBr(stock.availableQtyMilli)} ${unitLabel}, necessário ${formatQuantityMilliPtBr(stockQtyMilli)} ${unitLabel}.`,
      );
    }

    const nextBalance = stock.availableQtyMilli - stockQtyMilli;
    const unitCostCents =
      stock.weightedAvgCostCents > 0
        ? stock.weightedAvgCostCents
        : prod.referenceCostCents;
    const totalCostCents = computeMovementTotalCostCents(
      stockQtyMilli,
      unitCostCents,
    );
    const now = new Date();

    const [mov] = await tx
      .insert(stockMovements)
      .values({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        productId: prod.id,
        movementType: "internal_consumption",
        direction: "out",
        quantityMilli: stockQtyMilli,
        signedQuantityMilli: -stockQtyMilli,
        balanceAfterMilli: nextBalance,
        enteredUnit: prod.consumptionUnit,
        enteredQtyMilli: data.quantity,
        unitCostCents,
        totalCostCents,
        weightedAvgCostAfterCents: stock.weightedAvgCostCents,
        sourceType: data.commandId ? "command_consumption" : "manual",
        sourceId: data.commandId ?? null,
        commandId: data.commandId,
        serviceId: data.serviceId,
        professionalProfileId: data.professionalProfileId,
        reason: data.reason,
        idempotencyKey: data.idempotencyKey,
        occurredAt: now,
        recordedByUserId: params.actor.userId,
      })
      .returning({ id: stockMovements.id });

    await tx
      .update(productLocationStocks)
      .set({
        availableQtyMilli: nextBalance,
        lastMovementAt: now,
        version: stock.version + 1,
        updatedAt: now,
      })
      .where(
        and(
          eq(productLocationStocks.organizationId, scope.organizationId),
          eq(productLocationStocks.id, stock.id),
        ),
      );

    return {
      movementId: mov!.id,
      deductedStockQtyMilli: stockQtyMilli,
      balanceAfterMilli: nextBalance,
      deduplicated: false,
    };
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "inventory.internal_consumption_recorded",
    targetType: "stock_movement",
    targetId: result.movementId,
    outcome: "succeeded",
    metadata: {
      productId: data.productId,
      commandId: data.commandId,
      enteredQtyMilli: data.quantity,
      deductedStockQtyMilli: result.deductedStockQtyMilli,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return result;
}

// ============================================================================
// DEVOLUÇÃO FÍSICA CONFERIDA (SEPARADA DO ESTORNO FINANCEIRO!)
// ============================================================================

export async function recordPhysicalReturn(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{
  movementId: string;
  discardMovementId: string | null;
  balanceAfterMilli: number;
  deduplicated: boolean;
}> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "inventory:manage",
  });

  const parsed = recordPhysicalReturnSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados da devolução física inválidos.",
    );
  }
  const data = parsed.data;
  const db = getDb();

  if (data.idempotencyKey) {
    const [existing] = await db
      .select({
        id: stockMovements.id,
        balanceAfterMilli: stockMovements.balanceAfterMilli,
      })
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.organizationId, scope.organizationId),
          eq(stockMovements.idempotencyKey, data.idempotencyKey),
        ),
      )
      .limit(1);
    if (existing) {
      return {
        movementId: existing.id,
        discardMovementId: null,
        balanceAfterMilli: existing.balanceAfterMilli,
        deduplicated: true,
      };
    }
  }

  const result = await db.transaction(async (tx) => {
    const [cmd] = await tx
      .select({
        id: commands.id,
        commandNumber: commands.commandNumber,
        status: commands.status,
      })
      .from(commands)
      .where(
        and(
          eq(commands.organizationId, scope.organizationId),
          eq(commands.locationId, scope.locationId),
          eq(commands.id, data.commandId),
        ),
      )
      .for("update")
      .limit(1);

    if (!cmd) {
      throw new DomainError(
        "NOT_FOUND",
        "Comanda não encontrada nesta unidade.",
      );
    }
    if (cmd.status !== "closed") {
      throw new DomainError(
        "CONFLICT",
        "Devolução física de mercadoria se aplica apenas a comandas já encerradas.",
      );
    }

    const [item] = await tx
      .select()
      .from(commandItems)
      .where(
        and(
          eq(commandItems.organizationId, scope.organizationId),
          eq(commandItems.locationId, scope.locationId),
          eq(commandItems.commandId, cmd.id),
          eq(commandItems.id, data.commandItemId),
          eq(commandItems.itemType, "product"),
          eq(commandItems.status, "active"),
        ),
      )
      .limit(1);

    if (!item || !item.productId) {
      throw new DomainError(
        "NOT_FOUND",
        "Item de produto vendido não encontrado nesta comanda.",
      );
    }

    const [origSale] = await tx
      .select()
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.organizationId, scope.organizationId),
          eq(stockMovements.locationId, scope.locationId),
          eq(stockMovements.commandItemId, item.id),
          eq(stockMovements.movementType, "sale_out"),
        ),
      )
      .limit(1);

    if (!origSale) {
      throw new DomainError(
        "CONFLICT",
        "Não existe baixa de venda vinculada a este item da comanda para devolver.",
      );
    }

    const priorReturns = await tx
      .select({ quantityMilli: stockMovements.quantityMilli })
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.organizationId, scope.organizationId),
          eq(stockMovements.locationId, scope.locationId),
          eq(stockMovements.commandItemId, item.id),
          eq(stockMovements.movementType, "physical_return"),
        ),
      );
    const alreadyReturnedMilli = priorReturns.reduce(
      (acc, r) => acc + r.quantityMilli,
      0,
    );
    const returnQtyMilli = data.quantity * QUANTITY_SCALE;
    const maxReturnableMilli = origSale.quantityMilli - alreadyReturnedMilli;

    if (returnQtyMilli > maxReturnableMilli) {
      throw new DomainError(
        "VALIDATION_ERROR",
        `Quantidade devolvida (${data.quantity}) supera o saldo devolvível deste item (${Math.trunc(maxReturnableMilli / QUANTITY_SCALE)}).`,
      );
    }

    const [prod] = await tx
      .select()
      .from(products)
      .where(
        and(
          eq(products.organizationId, scope.organizationId),
          eq(products.id, item.productId),
        ),
      )
      .limit(1);

    const stock = await ensureAndLockLocationStockTx({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      productId: item.productId,
    });

    const unitCostCents = origSale.unitCostCents;
    const totalCostCents = computeMovementTotalCostCents(
      returnQtyMilli,
      unitCostCents,
    );
    const now = new Date();

    if (data.condition === "resale_ready") {
      const nextBalance = stock.availableQtyMilli + returnQtyMilli;
      const nextAvgCost = computeWeightedAverageCostCents({
        currentQtyMilli: stock.availableQtyMilli,
        currentAvgCostCents: stock.weightedAvgCostCents,
        incomingQtyMilli: returnQtyMilli,
        incomingUnitCostCents: unitCostCents,
      });

      const [retMov] = await tx
        .insert(stockMovements)
        .values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          productId: item.productId,
          movementType: "physical_return",
          direction: "in",
          quantityMilli: returnQtyMilli,
          signedQuantityMilli: returnQtyMilli,
          balanceAfterMilli: nextBalance,
          enteredUnit: prod!.stockUnit,
          enteredQtyMilli: returnQtyMilli,
          unitCostCents,
          totalCostCents,
          weightedAvgCostAfterCents: nextAvgCost,
          sourceType: "command_return",
          sourceId: item.id,
          commandId: cmd.id,
          commandItemId: item.id,
          referenceMovementId: origSale.id,
          reason: `Devolução física conferida (próprio para revenda) — Comanda #${cmd.commandNumber}: ${data.reason}`,
          idempotencyKey: data.idempotencyKey,
          occurredAt: now,
          recordedByUserId: params.actor.userId,
        })
        .returning({ id: stockMovements.id });

      await tx
        .update(productLocationStocks)
        .set({
          availableQtyMilli: nextBalance,
          weightedAvgCostCents: nextAvgCost,
          lastMovementAt: now,
          version: stock.version + 1,
          updatedAt: now,
        })
        .where(
          and(
            eq(productLocationStocks.organizationId, scope.organizationId),
            eq(productLocationStocks.id, stock.id),
          ),
        );

      return {
        movementId: retMov!.id,
        discardMovementId: null,
        balanceAfterMilli: nextBalance,
        deduplicated: false,
      };
    } else {
      // Produto devolvido avariado/aberto: registra recebimento físico + descarte imediato
      // mantendo saldo disponível vendável inalterado e trilha auditável completa
      const midBalance = stock.availableQtyMilli + returnQtyMilli;
      const finalBalance = stock.availableQtyMilli;

      const [retMov] = await tx
        .insert(stockMovements)
        .values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          productId: item.productId,
          movementType: "physical_return",
          direction: "in",
          quantityMilli: returnQtyMilli,
          signedQuantityMilli: returnQtyMilli,
          balanceAfterMilli: midBalance,
          enteredUnit: prod!.stockUnit,
          enteredQtyMilli: returnQtyMilli,
          unitCostCents,
          totalCostCents,
          weightedAvgCostAfterCents: stock.weightedAvgCostCents,
          sourceType: "command_return",
          sourceId: item.id,
          commandId: cmd.id,
          commandItemId: item.id,
          referenceMovementId: origSale.id,
          reason: `Devolução física recebida AVARIADA — Comanda #${cmd.commandNumber}: ${data.reason}`,
          idempotencyKey: data.idempotencyKey,
          occurredAt: now,
          recordedByUserId: params.actor.userId,
        })
        .returning({ id: stockMovements.id });

      const [discMov] = await tx
        .insert(stockMovements)
        .values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          productId: item.productId,
          movementType: "loss_discard",
          direction: "out",
          quantityMilli: returnQtyMilli,
          signedQuantityMilli: -returnQtyMilli,
          balanceAfterMilli: finalBalance,
          enteredUnit: prod!.stockUnit,
          enteredQtyMilli: returnQtyMilli,
          unitCostCents,
          totalCostCents,
          weightedAvgCostAfterCents: stock.weightedAvgCostCents,
          sourceType: "command_return",
          sourceId: item.id,
          commandId: cmd.id,
          commandItemId: item.id,
          referenceMovementId: retMov!.id,
          reason: `Descarte por condição imprópria na devolução física — Comanda #${cmd.commandNumber}: ${data.reason}`,
          idempotencyKey: data.idempotencyKey
            ? `${data.idempotencyKey}:discard`
            : null,
          occurredAt: now,
          recordedByUserId: params.actor.userId,
        })
        .returning({ id: stockMovements.id });

      await tx
        .update(productLocationStocks)
        .set({
          lastMovementAt: now,
          version: stock.version + 1,
          updatedAt: now,
        })
        .where(
          and(
            eq(productLocationStocks.organizationId, scope.organizationId),
            eq(productLocationStocks.id, stock.id),
          ),
        );

      return {
        movementId: retMov!.id,
        discardMovementId: discMov!.id,
        balanceAfterMilli: finalBalance,
        deduplicated: false,
      };
    }
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "inventory.physical_return_recorded",
    targetType: "stock_movement",
    targetId: result.movementId,
    outcome: "succeeded",
    metadata: {
      commandId: data.commandId,
      commandItemId: data.commandItemId,
      quantity: data.quantity,
      condition: data.condition,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return result;
}

// ============================================================================
// INVENTÁRIO: RECONTAGEM E APROVAÇÃO AUDITADA (SEM SOBRESCREVER CONTAGEM)
// ============================================================================

export async function createInventoryCount(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<InventoryCountDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "inventory:manage",
  });

  const parsed = createInventoryCountSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados da recontagem inválidos.",
    );
  }
  const data = parsed.data;
  const db = getDb();

  const created = await db.transaction(async (tx) => {
    const [prod] = await tx
      .select({
        id: products.id,
        name: products.name,
        stockUnit: products.stockUnit,
      })
      .from(products)
      .where(
        and(
          eq(products.organizationId, scope.organizationId),
          eq(products.id, data.productId),
        ),
      )
      .limit(1);

    if (!prod) {
      throw new DomainError("NOT_FOUND", "Produto não encontrado neste salão.");
    }

    const stock = await ensureAndLockLocationStockTx({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      productId: prod.id,
    });

    const systemQtyMilli = stock.availableQtyMilli;
    const differenceQtyMilli = data.countedQty - systemQtyMilli;

    const [inserted] = await tx
      .insert(inventoryCounts)
      .values({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        productId: prod.id,
        systemQtyMilli,
        countedQtyMilli: data.countedQty,
        differenceQtyMilli,
        status: "pending_approval",
        reason: data.reason,
        countedByUserId: params.actor.userId,
      })
      .returning();

    return { row: inserted!, prod };
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "inventory.count_created",
    targetType: "inventory_count",
    targetId: created.row.id,
    outcome: "succeeded",
    metadata: {
      productId: data.productId,
      systemQtyMilli: created.row.systemQtyMilli,
      countedQtyMilli: created.row.countedQtyMilli,
      differenceQtyMilli: created.row.differenceQtyMilli,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    id: created.row.id,
    productId: created.prod.id,
    productName: created.prod.name,
    stockUnit: created.prod.stockUnit,
    systemQtyMilli: created.row.systemQtyMilli,
    countedQtyMilli: created.row.countedQtyMilli,
    differenceQtyMilli: created.row.differenceQtyMilli,
    status: created.row.status,
    reason: created.row.reason,
    approvalNotes: created.row.approvalNotes,
    adjustmentMovementId: created.row.adjustmentMovementId,
    countedByName: params.actor.name,
    approvedByName: null,
    countedAt: created.row.countedAt.toISOString(),
    resolvedAt: null,
  };
}

export async function resolveInventoryCount(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  countId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ status: "approved" | "rejected"; adjustmentMovementId: string | null }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "inventory:manage",
  });

  if (!uuidParamSchema.safeParse(params.countId).success) {
    throw new DomainError("NOT_FOUND", "Recontagem não encontrada.");
  }

  const parsed = resolveInventoryCountSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Decisão de aprovação inválida.",
    );
  }
  const data = parsed.data;
  const db = getDb();

  const resolved = await db.transaction(async (tx) => {
    const [count] = await tx
      .select()
      .from(inventoryCounts)
      .where(
        and(
          eq(inventoryCounts.organizationId, scope.organizationId),
          eq(inventoryCounts.locationId, scope.locationId),
          eq(inventoryCounts.id, params.countId),
        ),
      )
      .for("update")
      .limit(1);

    if (!count) {
      throw new DomainError(
        "NOT_FOUND",
        "Recontagem de inventário não encontrada nesta unidade.",
      );
    }
    if (count.status !== "pending_approval") {
      throw new DomainError(
        "CONFLICT",
        "Esta recontagem já foi decidida anteriormente.",
      );
    }

    const now = new Date();
    if (data.decision === "reject") {
      await tx
        .update(inventoryCounts)
        .set({
          status: "rejected",
          approvalNotes: data.approvalNotes,
          approvedByUserId: params.actor.userId,
          resolvedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(inventoryCounts.organizationId, scope.organizationId),
            eq(inventoryCounts.id, count.id),
          ),
        );
      return { status: "rejected" as const, adjustmentMovementId: null };
    }

    const [prod] = await tx
      .select()
      .from(products)
      .where(
        and(
          eq(products.organizationId, scope.organizationId),
          eq(products.id, count.productId),
        ),
      )
      .limit(1);

    const stock = await ensureAndLockLocationStockTx({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      productId: count.productId,
    });

    // Proteção contra sobrescrita silenciosa: se o saldo mudou após a contagem, exige nova recontagem!
    if (stock.availableQtyMilli !== count.systemQtyMilli) {
      throw new DomainError(
        "CONFLICT",
        "O saldo deste produto foi movimentado após a recontagem. Rejeite esta contagem e registre uma nova para evitar sobrescrever movimentações recentes.",
      );
    }

    let adjustmentMovementId: string | null = null;
    if (count.differenceQtyMilli !== 0) {
      const direction: "in" | "out" =
        count.differenceQtyMilli > 0 ? "in" : "out";
      const qtyMilli = Math.abs(count.differenceQtyMilli);
      const unitCostCents =
        stock.weightedAvgCostCents > 0
          ? stock.weightedAvgCostCents
          : prod!.referenceCostCents;
      const totalCostCents = computeMovementTotalCostCents(
        qtyMilli,
        unitCostCents,
      );
      const nextAvgCost =
        direction === "in"
          ? computeWeightedAverageCostCents({
              currentQtyMilli: stock.availableQtyMilli,
              currentAvgCostCents: stock.weightedAvgCostCents,
              incomingQtyMilli: qtyMilli,
              incomingUnitCostCents: unitCostCents,
            })
          : stock.weightedAvgCostCents;

      const [mov] = await tx
        .insert(stockMovements)
        .values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          productId: count.productId,
          movementType: "inventory_adjustment",
          direction,
          quantityMilli: qtyMilli,
          signedQuantityMilli: count.differenceQtyMilli,
          balanceAfterMilli: count.countedQtyMilli,
          enteredUnit: prod!.stockUnit,
          enteredQtyMilli: qtyMilli,
          unitCostCents,
          totalCostCents,
          weightedAvgCostAfterCents: nextAvgCost,
          sourceType: "inventory_count",
          sourceId: count.id,
          reason: `Ajuste aprovado por inventário: ${count.reason}${data.approvalNotes ? ` (${data.approvalNotes})` : ""}`,
          idempotencyKey: `inv_count:${count.id}`,
          occurredAt: now,
          recordedByUserId: params.actor.userId,
        })
        .returning({ id: stockMovements.id });

      adjustmentMovementId = mov!.id;

      await tx
        .update(productLocationStocks)
        .set({
          availableQtyMilli: count.countedQtyMilli,
          weightedAvgCostCents: nextAvgCost,
          lastMovementAt: now,
          version: stock.version + 1,
          updatedAt: now,
        })
        .where(
          and(
            eq(productLocationStocks.organizationId, scope.organizationId),
            eq(productLocationStocks.id, stock.id),
          ),
        );
    }

    await tx
      .update(inventoryCounts)
      .set({
        status: "approved",
        approvalNotes: data.approvalNotes,
        adjustmentMovementId,
        approvedByUserId: params.actor.userId,
        resolvedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(inventoryCounts.organizationId, scope.organizationId),
          eq(inventoryCounts.id, count.id),
        ),
      );

    return { status: "approved" as const, adjustmentMovementId };
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "inventory.count_resolved",
    targetType: "inventory_count",
    targetId: params.countId,
    outcome: "succeeded",
    metadata: {
      decision: data.decision,
      adjustmentMovementId: resolved.adjustmentMovementId,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return resolved;
}

// ============================================================================
// FICHA TÉCNICA SUGESTIVA POR SERVIÇO (NÃO ASSUME CONSUMO REAL)
// ============================================================================

export async function upsertServiceMaterialTemplate(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ id: string }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "inventory:manage",
  });

  const parsed = upsertServiceMaterialTemplateSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados da ficha técnica inválidos.",
    );
  }
  const data = parsed.data;
  const db = getDb();

  const [svc] = await db
    .select({ id: services.id })
    .from(services)
    .where(
      and(
        eq(services.organizationId, scope.organizationId),
        eq(services.id, data.serviceId),
      ),
    )
    .limit(1);
  if (!svc) {
    throw new DomainError("NOT_FOUND", "Serviço não encontrado neste salão.");
  }

  const [prod] = await db
    .select({ id: products.id, purpose: products.purpose })
    .from(products)
    .where(
      and(
        eq(products.organizationId, scope.organizationId),
        eq(products.id, data.productId),
      ),
    )
    .limit(1);
  if (!prod) {
    throw new DomainError("NOT_FOUND", "Produto não encontrado neste salão.");
  }
  if (prod.purpose === "resale") {
    throw new DomainError(
      "VALIDATION_ERROR",
      "A ficha técnica de serviço aceita apenas materiais de consumo interno ou finalidade mista.",
    );
  }

  const [saved] = await db
    .insert(serviceMaterialTemplates)
    .values({
      organizationId: scope.organizationId,
      serviceId: svc.id,
      productId: prod.id,
      suggestedQtyMilli: data.suggestedQty,
      notes: data.notes,
    })
    .onConflictDoUpdate({
      target: [
        serviceMaterialTemplates.organizationId,
        serviceMaterialTemplates.serviceId,
        serviceMaterialTemplates.productId,
      ],
      set: {
        suggestedQtyMilli: data.suggestedQty,
        notes: data.notes,
        updatedAt: new Date(),
      },
    })
    .returning({ id: serviceMaterialTemplates.id });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "inventory.service_material_updated",
    targetType: "service_material_template",
    targetId: saved!.id,
    outcome: "succeeded",
    metadata: {
      serviceId: svc.id,
      productId: prod.id,
      suggestedQtyMilli: data.suggestedQty,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return { id: saved!.id };
}

// ============================================================================
// LEITURA: DASHBOARD DE PRODUTOS E ESTOQUE + RECONCILIAÇÃO POR COMANDA
// ============================================================================

async function loadMovementsInternal(params: {
  organizationId: string;
  locationId: string;
  canViewCost: boolean;
  productId?: string;
  movementType?: StockMovementType;
  commandId?: string;
  limit?: number;
}): Promise<StockMovementDTO[]> {
  const db = getDb();
  const conditions = [
    eq(stockMovements.organizationId, params.organizationId),
    eq(stockMovements.locationId, params.locationId),
  ];
  if (params.productId) {
    conditions.push(eq(stockMovements.productId, params.productId));
  }
  if (params.movementType) {
    conditions.push(eq(stockMovements.movementType, params.movementType));
  }
  if (params.commandId) {
    conditions.push(eq(stockMovements.commandId, params.commandId));
  }

  const rows = await db
    .select({
      mov: stockMovements,
      productName: products.name,
      productSku: products.sku,
      stockUnit: products.stockUnit,
      commandNumber: commands.commandNumber,
      serviceName: services.name,
      professionalName: professionalProfiles.displayName,
      counterpartLocationName: locations.name,
      recordedByName: user.name,
    })
    .from(stockMovements)
    .innerJoin(
      products,
      and(
        eq(products.id, stockMovements.productId),
        eq(products.organizationId, stockMovements.organizationId),
      ),
    )
    .leftJoin(
      commands,
      and(
        eq(commands.id, stockMovements.commandId),
        eq(commands.organizationId, stockMovements.organizationId),
      ),
    )
    .leftJoin(
      services,
      and(
        eq(services.id, stockMovements.serviceId),
        eq(services.organizationId, stockMovements.organizationId),
      ),
    )
    .leftJoin(
      professionalProfiles,
      and(
        eq(professionalProfiles.id, stockMovements.professionalProfileId),
        eq(professionalProfiles.organizationId, stockMovements.organizationId),
      ),
    )
    .leftJoin(
      locations,
      and(
        eq(locations.id, stockMovements.counterpartLocationId),
        eq(locations.organizationId, stockMovements.organizationId),
      ),
    )
    .leftJoin(user, eq(user.id, stockMovements.recordedByUserId))
    .where(and(...conditions))
    .orderBy(desc(stockMovements.occurredAt), desc(stockMovements.createdAt))
    .limit(params.limit ?? 120);

  return rows.map((r) => ({
    id: r.mov.id,
    productId: r.mov.productId,
    productName: r.productName,
    productSku: r.productSku,
    stockUnit: r.stockUnit,
    movementType: r.mov.movementType,
    direction: r.mov.direction,
    quantityMilli: r.mov.quantityMilli,
    signedQuantityMilli: r.mov.signedQuantityMilli,
    balanceAfterMilli: r.mov.balanceAfterMilli,
    enteredUnit: r.mov.enteredUnit,
    enteredQtyMilli: r.mov.enteredQtyMilli,
    unitCostCents: params.canViewCost ? r.mov.unitCostCents : null,
    totalCostCents: params.canViewCost ? r.mov.totalCostCents : null,
    weightedAvgCostAfterCents: params.canViewCost
      ? r.mov.weightedAvgCostAfterCents
      : null,
    sourceType: r.mov.sourceType,
    sourceId: r.mov.sourceId,
    commandId: r.mov.commandId,
    commandNumber: r.commandNumber ?? null,
    commandItemId: r.mov.commandItemId,
    serviceId: r.mov.serviceId,
    serviceName: r.serviceName ?? null,
    professionalProfileId: r.mov.professionalProfileId,
    professionalName: r.professionalName ?? null,
    counterpartLocationId: r.mov.counterpartLocationId,
    counterpartLocationName: r.counterpartLocationName ?? null,
    transferGroupId: r.mov.transferGroupId,
    referenceMovementId: r.mov.referenceMovementId,
    payableId: r.mov.payableId,
    documentReference: r.mov.documentReference,
    reason: r.mov.reason,
    occurredAt: r.mov.occurredAt.toISOString(),
    recordedByName: r.recordedByName ?? null,
  }));
}

export async function listStockMovements(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  productId?: string;
  movementType?: StockMovementType;
  commandId?: string;
  limit?: number;
}): Promise<StockMovementDTO[]> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "inventory:view",
  });

  return loadMovementsInternal({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    canViewCost: scope.permissions.includes("products:cost_view"),
    productId: params.productId,
    movementType: params.movementType,
    commandId: params.commandId,
    limit: params.limit,
  });
}

export async function getInventoryDashboard(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
}): Promise<InventoryDashboardDTO> {
  const scope = await checkLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "operations:view",
  });

  if (
    !scope ||
    (!scope.permissions.includes("products:view") &&
      !scope.permissions.includes("products:manage") &&
      !scope.permissions.includes("inventory:view") &&
      !scope.permissions.includes("inventory:manage"))
  ) {
    throw new DomainError(
      "FORBIDDEN",
      "Você não tem permissão para acessar produtos e estoque nesta unidade.",
    );
  }

  const canManageProducts = scope.permissions.includes("products:manage");
  const canViewCost = scope.permissions.includes("products:cost_view");
  const canViewInventory =
    scope.permissions.includes("inventory:view") ||
    scope.permissions.includes("inventory:manage");
  const canManageInventory = scope.permissions.includes("inventory:manage");
  const canConsume = scope.permissions.includes("inventory:consume");

  const db = getDb();

  const [categoryRows, catalogProducts, movements, countRows, contexts, openPayables] =
    await Promise.all([
      db
        .select()
        .from(productCategories)
        .where(eq(productCategories.organizationId, scope.organizationId))
        .orderBy(asc(productCategories.sortOrder), asc(productCategories.name)),
      listProductCatalog({
        actor: params.actor,
        organizationSlug: params.organizationSlug,
        locationSlug: params.locationSlug,
        includeInactive: true,
      }),
      canViewInventory
        ? loadMovementsInternal({
            organizationId: scope.organizationId,
            locationId: scope.locationId,
            canViewCost,
            limit: 120,
          })
        : Promise.resolve([]),
      canViewInventory
        ? db
            .select({
              count: inventoryCounts,
              productName: products.name,
              stockUnit: products.stockUnit,
            })
            .from(inventoryCounts)
            .innerJoin(
              products,
              and(
                eq(products.id, inventoryCounts.productId),
                eq(products.organizationId, inventoryCounts.organizationId),
              ),
            )
            .where(
              and(
                eq(inventoryCounts.organizationId, scope.organizationId),
                eq(inventoryCounts.locationId, scope.locationId),
              ),
            )
            .orderBy(desc(inventoryCounts.countedAt))
            .limit(80)
        : Promise.resolve([]),
      canManageInventory
        ? listAuthorizedContextsForUser(params.actor.userId)
        : Promise.resolve({ locations: [], organizations: [] }),
      canManageInventory && scope.permissions.includes("finance:view")
        ? db
            .select({
              id: payables.id,
              payeeName: payables.payeeName,
              description: payables.description,
              amountCents: payables.amountCents,
              dueDate: payables.dueDate,
            })
            .from(payables)
            .where(
              and(
                eq(payables.organizationId, scope.organizationId),
                eq(payables.locationId, scope.locationId),
                inArray(payables.status, ["open", "partially_settled"]),
              ),
            )
            .orderBy(asc(payables.dueDate))
            .limit(40)
        : Promise.resolve([]),
    ]);

  // Resolve nomes de usuários para contagens
  const userIds = Array.from(
    new Set(
      countRows
        .flatMap((r) => [r.count.countedByUserId, r.count.approvedByUserId])
        .filter((id): id is string => Boolean(id)),
    ),
  );
  const userMap = new Map<string, string>();
  if (userIds.length > 0) {
    const uRows = await db
      .select({ id: user.id, name: user.name })
      .from(user)
      .where(inArray(user.id, userIds));
    for (const u of uRows) userMap.set(u.id, u.name);
  }

  const counts: InventoryCountDTO[] = countRows.map((r) => ({
    id: r.count.id,
    productId: r.count.productId,
    productName: r.productName,
    stockUnit: r.stockUnit,
    systemQtyMilli: r.count.systemQtyMilli,
    countedQtyMilli: r.count.countedQtyMilli,
    differenceQtyMilli: r.count.differenceQtyMilli,
    status: r.count.status,
    reason: r.count.reason,
    approvalNotes: r.count.approvalNotes,
    adjustmentMovementId: r.count.adjustmentMovementId,
    countedByName: r.count.countedByUserId
      ? (userMap.get(r.count.countedByUserId) ?? null)
      : null,
    approvedByName: r.count.approvedByUserId
      ? (userMap.get(r.count.approvedByUserId) ?? null)
      : null,
    countedAt: r.count.countedAt.toISOString(),
    resolvedAt: r.count.resolvedAt?.toISOString() ?? null,
  }));

  // Unidades da mesma organização onde o ator também possui `inventory:manage`
  const authorizedTransferLocations: Array<{
    id: string;
    slug: string;
    name: string;
  }> = [];
  if (canManageInventory) {
    for (const loc of contexts.locations) {
      if (
        loc.organizationSlug === scope.organizationSlug &&
        loc.locationId !== scope.locationId
      ) {
        const destCheck = await checkLocationAccess({
          userId: params.actor.userId,
          organizationSlug: loc.organizationSlug,
          locationSlug: loc.locationSlug,
          requiredPermission: "inventory:manage",
        });
        if (destCheck) {
          authorizedTransferLocations.push({
            id: loc.locationId,
            slug: loc.locationSlug,
            name: loc.locationName,
          });
        }
      }
    }
  }

  // Custo estimado de consumo interno no mês corrente (somente se canViewCost)
  let monthlyConsumptionCostCents: number | null = null;
  if (canViewCost && canViewInventory) {
    const todayIso = getTodayIsoInTimeZone(scope.locationTimezone);
    const monthStartIso = `${todayIso.slice(0, 7)}-01`;
    const monthStartUtc = zonedDateMinuteToUtc(
      monthStartIso,
      0,
      scope.locationTimezone,
    );
    const [sumRow] = await db
      .select({
        total: sql<string>`COALESCE(SUM(${stockMovements.totalCostCents}), 0)::text`,
      })
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.organizationId, scope.organizationId),
          eq(stockMovements.locationId, scope.locationId),
          eq(stockMovements.movementType, "internal_consumption"),
          gte(stockMovements.occurredAt, monthStartUtc),
        ),
      );
    monthlyConsumptionCostCents = Number(sumRow?.total ?? 0);
  }

  const activeProducts = catalogProducts.filter((p) => p.status === "active");
  const totalStockValueCents = canViewCost
    ? activeProducts.reduce((acc, p) => acc + (p.stockValueCents ?? 0), 0)
    : null;

  return {
    categories: categoryRows.map((c) => ({
      id: c.id,
      name: c.name,
      sortOrder: c.sortOrder,
      status: c.status,
    })),
    products: catalogProducts,
    movements,
    counts,
    authorizedTransferLocations,
    openPayablesForLinking: openPayables,
    kpis: {
      activeProductsCount: activeProducts.length,
      resaleProductsCount: activeProducts.filter(
        (p) => p.purpose === "resale" || p.purpose === "both",
      ).length,
      consumableProductsCount: activeProducts.filter(
        (p) => p.purpose === "internal_consumption" || p.purpose === "both",
      ).length,
      lowStockCount: activeProducts.filter((p) => p.belowMinimum).length,
      pendingCountsCount: counts.filter((c) => c.status === "pending_approval")
        .length,
      totalStockValueCents,
      monthlyConsumptionCostCents,
    },
    permissions: {
      canManageProducts,
      canViewCost,
      canViewInventory,
      canManageInventory,
      canConsume,
    },
  };
}

export async function getCommandInventoryContext(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
}): Promise<CommandInventoryContextDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:view",
  });

  const canConsume = scope.permissions.includes("inventory:consume");
  const canManageInventory = scope.permissions.includes("inventory:manage");
  const canViewCost = scope.permissions.includes("products:cost_view");

  const db = getDb();
  const cmdItems = await db
    .select({
      id: commandItems.id,
      itemType: commandItems.itemType,
      productId: commandItems.productId,
      serviceId: commandItems.serviceId,
      descriptionSnapshot: commandItems.descriptionSnapshot,
      quantity: commandItems.quantity,
    })
    .from(commandItems)
    .where(
      and(
        eq(commandItems.organizationId, scope.organizationId),
        eq(commandItems.locationId, scope.locationId),
        eq(commandItems.commandId, params.commandId),
        eq(commandItems.status, "active"),
      ),
    );

  const productItems = cmdItems.filter(
    (i) => i.itemType === "product" && i.productId,
  );
  const serviceIds = Array.from(
    new Set(
      cmdItems
        .filter((i) => i.itemType === "service" && i.serviceId)
        .map((i) => i.serviceId!),
    ),
  );

  const cmdMovements = await loadMovementsInternal({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    canViewCost,
    commandId: params.commandId,
    limit: 100,
  });

  const internalConsumptions = cmdMovements.filter(
    (m) => m.movementType === "internal_consumption",
  );

  const productIds = productItems.map((i) => i.productId!);
  const prodRows =
    productIds.length > 0
      ? await db
          .select({ id: products.id, stockUnit: products.stockUnit })
          .from(products)
          .where(
            and(
              eq(products.organizationId, scope.organizationId),
              inArray(products.id, productIds),
            ),
          )
      : [];
  const prodUnitById = new Map(prodRows.map((p) => [p.id, p.stockUnit]));

  const reconciliationItems: CommandProductReconciliationItemDTO[] =
    productItems.map((item) => {
      const saleMov = cmdMovements.find(
        (m) => m.commandItemId === item.id && m.movementType === "sale_out",
      );
      const returnMovs = cmdMovements.filter(
        (m) =>
          m.commandItemId === item.id && m.movementType === "physical_return",
      );
      const discardReturnMovs = cmdMovements.filter(
        (m) =>
          m.commandItemId === item.id &&
          m.movementType === "loss_discard" &&
          m.sourceType === "command_return",
      );

      const totalReturnedAll = returnMovs.reduce(
        (acc, m) => acc + m.quantityMilli,
        0,
      );
      const returnedDamagedQtyMilli = discardReturnMovs.reduce(
        (acc, m) => acc + m.quantityMilli,
        0,
      );
      const returnedResaleQtyMilli = Math.max(
        0,
        totalReturnedAll - returnedDamagedQtyMilli,
      );
      const deductedSaleQtyMilli = saleMov?.quantityMilli ?? 0;
      const returnableMilli = Math.max(
        0,
        deductedSaleQtyMilli - totalReturnedAll,
      );

      return {
        commandItemId: item.id,
        productId: item.productId!,
        productName: item.descriptionSnapshot,
        stockUnit: prodUnitById.get(item.productId!) ?? "un",
        soldQuantity: item.quantity,
        deductedSaleQtyMilli,
        returnedResaleQtyMilli,
        returnedDamagedQtyMilli,
        returnableQuantity: Math.trunc(returnableMilli / QUANTITY_SCALE),
        saleMovementId: saleMov?.id ?? null,
      };
    });

  const allActiveProducts = canConsume
    ? await listProductCatalog({
        actor: params.actor,
        organizationSlug: params.organizationSlug,
        locationSlug: params.locationSlug,
        includeInactive: false,
      })
    : [];

  const consumableProducts = allActiveProducts.filter(
    (p) => p.purpose === "internal_consumption" || p.purpose === "both",
  );

  // Sugestões opcionais de ficha técnica para os serviços desta comanda
  const suggestedMaterials: ServiceMaterialSuggestionDTO[] = [];
  if (canConsume && serviceIds.length > 0) {
    const tplRows = await db
      .select({
        tpl: serviceMaterialTemplates,
        serviceName: services.name,
        productName: products.name,
        consumptionUnit: products.consumptionUnit,
        stockUnit: products.stockUnit,
        conversionFactorMilli: products.conversionFactorMilli,
        availableQtyMilli: productLocationStocks.availableQtyMilli,
      })
      .from(serviceMaterialTemplates)
      .innerJoin(
        services,
        and(
          eq(services.id, serviceMaterialTemplates.serviceId),
          eq(services.organizationId, serviceMaterialTemplates.organizationId),
        ),
      )
      .innerJoin(
        products,
        and(
          eq(products.id, serviceMaterialTemplates.productId),
          eq(products.organizationId, serviceMaterialTemplates.organizationId),
          eq(products.status, "active"),
          or(
            eq(products.purpose, "internal_consumption"),
            eq(products.purpose, "both"),
          ),
        ),
      )
      .leftJoin(
        productLocationStocks,
        and(
          eq(productLocationStocks.productId, products.id),
          eq(productLocationStocks.organizationId, products.organizationId),
          eq(productLocationStocks.locationId, scope.locationId),
        ),
      )
      .where(
        and(
          eq(serviceMaterialTemplates.organizationId, scope.organizationId),
          inArray(serviceMaterialTemplates.serviceId, serviceIds),
        ),
      );

    for (const r of tplRows) {
      suggestedMaterials.push({
        id: r.tpl.id,
        serviceId: r.tpl.serviceId,
        serviceName: r.serviceName,
        productId: r.tpl.productId,
        productName: r.productName,
        consumptionUnit: r.consumptionUnit,
        stockUnit: r.stockUnit,
        conversionFactorMilli: r.conversionFactorMilli,
        suggestedQtyMilli: r.tpl.suggestedQtyMilli,
        availableStockQtyMilli: r.availableQtyMilli ?? 0,
        notes: r.tpl.notes,
      });
    }
  }

  return {
    reconciliationItems,
    internalConsumptions,
    consumableProducts,
    suggestedMaterials,
    permissions: {
      canConsume,
      canManageInventory,
      canViewCost,
    },
  };
}

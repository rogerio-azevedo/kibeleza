import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  commandItems,
  commands,
  productLocationStocks,
  products,
  stockMovements,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import type { CommandClosedHookPayload } from "@/modules/finance/hooks";
import {
  QUANTITY_SCALE,
  UNIT_META,
  computeMovementTotalCostCents,
  formatQuantityMilliPtBr,
} from "./units";

/**
 * Executado DENTRO da MESMA transação atômica do fechamento da comanda (`closeCommandCheckout` - 04C).
 *
 * Garantias:
 * - Baixa definitiva de produtos de revenda ocorre somente no fechamento da comanda.
 * - Adquire lock pessimista `FOR UPDATE` em `product_location_stocks` em ordem determinística
 *   de `productId` (previne deadlocks entre checkouts simultâneos).
 * - Se faltar saldo para qualquer produto da comanda, lança DomainError("CONFLICT"), revertendo
 *   ATOMICAMENTE o fechamento, caixa, ledger, recebíveis e comissões.
 * - Idempotente por `command_item_id` (índice único parcial `stock_movements_sale_command_item_uidx`):
 *   uma venda de 2 unidades gera exatamente 1 movimento `sale_out` de 2 unidades, mesmo com retry.
 * - Captura snapshot de custo médio ponderado no momento da baixa.
 */
export async function handleCommandClosedInventoryTx(
  payload: CommandClosedHookPayload,
): Promise<void> {
  const { tx, organizationId, locationId, commandId, actorUserId, closedAt } =
    payload;

  const activeProductItems = await tx
    .select({
      id: commandItems.id,
      productId: commandItems.productId,
      descriptionSnapshot: commandItems.descriptionSnapshot,
      quantity: commandItems.quantity,
      professionalProfileId: commandItems.professionalProfileId,
    })
    .from(commandItems)
    .where(
      and(
        eq(commandItems.organizationId, organizationId),
        eq(commandItems.locationId, locationId),
        eq(commandItems.commandId, commandId),
        eq(commandItems.itemType, "product"),
        eq(commandItems.status, "active"),
      ),
    )
    .orderBy(asc(commandItems.productId), asc(commandItems.createdAt));

  if (activeProductItems.length === 0) {
    return;
  }

  const [cmd] = await tx
    .select({ commandNumber: commands.commandNumber })
    .from(commands)
    .where(
      and(
        eq(commands.organizationId, organizationId),
        eq(commands.locationId, locationId),
        eq(commands.id, commandId),
      ),
    )
    .limit(1);

  // Verifica se algum item já possui baixa `sale_out` (defesa adicional de idempotência)
  const itemIds = activeProductItems.map((i) => i.id);
  const existingSales = await tx
    .select({ commandItemId: stockMovements.commandItemId })
    .from(stockMovements)
    .where(
      and(
        eq(stockMovements.organizationId, organizationId),
        eq(stockMovements.movementType, "sale_out"),
        inArray(stockMovements.commandItemId, itemIds),
      ),
    );
  const alreadyDeductedSet = new Set(
    existingSales.map((r) => r.commandItemId).filter(Boolean),
  );

  const pendingItems = activeProductItems.filter(
    (item) => !alreadyDeductedSet.has(item.id),
  );
  if (pendingItems.length === 0) {
    return;
  }

  const uniqueProductIds = Array.from(
    new Set(
      pendingItems
        .map((i) => i.productId)
        .filter((id): id is string => Boolean(id)),
    ),
  ).sort();

  const productRows = await tx
    .select({
      id: products.id,
      name: products.name,
      purpose: products.purpose,
      stockUnit: products.stockUnit,
      referenceCostCents: products.referenceCostCents,
    })
    .from(products)
    .where(
      and(
        eq(products.organizationId, organizationId),
        inArray(products.id, uniqueProductIds),
      ),
    );
  const productById = new Map(productRows.map((p) => [p.id, p]));

  // Lock pessimista em ordem determinística de productId para eliminar deadlocks
  const stockRows = await tx
    .select()
    .from(productLocationStocks)
    .where(
      and(
        eq(productLocationStocks.organizationId, organizationId),
        eq(productLocationStocks.locationId, locationId),
        inArray(productLocationStocks.productId, uniqueProductIds),
      ),
    )
    .orderBy(asc(productLocationStocks.productId))
    .for("update");

  const stockByProductId = new Map(stockRows.map((s) => [s.productId, s]));

  // Soma necessária por produto (caso o mesmo produto apareça em 2 linhas da comanda)
  const totalNeededByProductId = new Map<string, number>();
  for (const item of pendingItems) {
    if (!item.productId) continue;
    const prod = productById.get(item.productId);
    if (!prod) {
      throw new DomainError(
        "NOT_FOUND",
        `Produto "${item.descriptionSnapshot}" não encontrado no catálogo deste salão.`,
      );
    }
    if (prod.purpose === "internal_consumption") {
      throw new DomainError(
        "VALIDATION_ERROR",
        `O produto "${prod.name}" é de uso exclusivo para consumo interno e não pode ser faturado como revenda.`,
      );
    }
    const itemQtyMilli = item.quantity * QUANTITY_SCALE;
    totalNeededByProductId.set(
      item.productId,
      (totalNeededByProductId.get(item.productId) ?? 0) + itemQtyMilli,
    );
  }

  // Valida saldo suficiente para TODOS os produtos antes de gravar qualquer movimento
  for (const productId of uniqueProductIds) {
    const prod = productById.get(productId)!;
    const neededMilli = totalNeededByProductId.get(productId) ?? 0;
    const stock = stockByProductId.get(productId);
    const availableMilli = stock?.availableQtyMilli ?? 0;

    if (!stock || availableMilli < neededMilli) {
      const unitLabel = UNIT_META[prod.stockUnit].shortLabel;
      throw new DomainError(
        "CONFLICT",
        `Estoque insuficiente para "${prod.name}" nesta unidade: disponível ${formatQuantityMilliPtBr(availableMilli)} ${unitLabel}, necessário ${formatQuantityMilliPtBr(neededMilli)} ${unitLabel}. Registre a entrada ou ajuste a comanda antes de fechar.`,
      );
    }
  }

  // Efetua a baixa atômica e gera exatamente 1 movimento imutável `sale_out` por item vendido
  const runningBalance = new Map<string, number>();
  for (const productId of uniqueProductIds) {
    runningBalance.set(
      productId,
      stockByProductId.get(productId)!.availableQtyMilli,
    );
  }

  for (const item of pendingItems) {
    const productId = item.productId!;
    const prod = productById.get(productId)!;
    const stock = stockByProductId.get(productId)!;
    const qtyMilli = item.quantity * QUANTITY_SCALE;
    const nextBalance = runningBalance.get(productId)! - qtyMilli;
    runningBalance.set(productId, nextBalance);

    const unitCostCents =
      stock.weightedAvgCostCents > 0
        ? stock.weightedAvgCostCents
        : prod.referenceCostCents;
    const totalCostCents = computeMovementTotalCostCents(
      qtyMilli,
      unitCostCents,
    );

    await tx.insert(stockMovements).values({
      organizationId,
      locationId,
      productId,
      movementType: "sale_out",
      direction: "out",
      quantityMilli: qtyMilli,
      signedQuantityMilli: -qtyMilli,
      balanceAfterMilli: nextBalance,
      enteredUnit: prod.stockUnit,
      enteredQtyMilli: qtyMilli,
      unitCostCents,
      totalCostCents,
      weightedAvgCostAfterCents: stock.weightedAvgCostCents,
      sourceType: "command_checkout",
      sourceId: item.id,
      commandId,
      commandItemId: item.id,
      professionalProfileId: item.professionalProfileId,
      reason: `Venda na Comanda #${cmd?.commandNumber ?? "?"} (${item.quantity}x ${item.descriptionSnapshot})`,
      idempotencyKey: `sale_out:${item.id}`,
      occurredAt: closedAt,
      recordedByUserId: actorUserId,
    });
  }

  // Persiste saldo final atualizado para cada produto baixado
  for (const productId of uniqueProductIds) {
    const stock = stockByProductId.get(productId)!;
    const finalBalance = runningBalance.get(productId)!;
    await tx
      .update(productLocationStocks)
      .set({
        availableQtyMilli: finalBalance,
        lastMovementAt: closedAt,
        version: stock.version + 1,
        updatedAt: closedAt,
      })
      .where(
        and(
          eq(productLocationStocks.organizationId, organizationId),
          eq(productLocationStocks.id, stock.id),
        ),
      );
  }
}

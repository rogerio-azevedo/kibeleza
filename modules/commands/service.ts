import "server-only";
import { createHash } from "node:crypto";
import {assertPackageAppointmentOpeningTx} from "@/modules/package-balances/operational-service";
import { hasProtectedLegacyReference, inspectLegacyCutoverGroup, assertExactCutoverGroup, isMirrorFiscalAppointment } from "./legacy-cutover";
import { and, asc, count, desc, eq, exists, gte, inArray, lt, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb, type Database } from "@/db";
import {
  appointments,
  commandHistoryEvents,
  commandItems,
  commandPaymentInstallments,
  commandPayments,
  commands,
  customerProfiles,
  locationCommandCounters,
  locations,
  legacyEntityMappings,
  organizations,
  persons,
  products,
  professionalProfiles,
  professionalServices,
  services,
  staffLocationLinks,
  staffMembers,
  user,
} from "@/db/schema";
import type { CommandHistoryEventType, CommandStatus } from "@/db/schema/commands";
import { formatPhoneOrPending, normalizeSearchText } from "@/lib/br-format";
import { DomainError } from "@/lib/errors";
import { computeCommandTotals, formatCurrencyCentsPtBr } from "@/lib/money";
import {
  addDaysToIsoDate,
  getTodayIsoInTimeZone,
  isValidIsoDateString,
  utcToZonedDateMinute,
  zonedDateMinuteToUtc,
} from "@/lib/time-slots";
import {
  evaluateCommercialConditionForServiceItem,
  formatCommercialConditionBadge,
  resolveCommercialConditionMode,
} from "@/modules/commercial-conditions/engine";
import {
  buildCommandItemCommercialColumns,
  inspectCommandCommercialConditionsTx,
  loadActivePersonCommercialConditionTx,
  loadCommissionContextForCommercialTx,
  loadServiceCatalogPriceTx,
  resolveCommandConsumerPersonIdTx,
} from "@/modules/commercial-conditions/service";
import { recordAuditEvent } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import {
  checkLocationAccess,
  requireLocationAccess,
} from "@/modules/authorization/service";
import {
  addCommandItemSchema,
  COMMAND_STATUS_LABELS,
  getCommandDisplayStatus,
  linkAppointmentsSchema,
  openCommandSchema,
  removeCommandItemSchema,
  transitionCommandStatusSchema,
  updateCommandItemSchema,
  updateCommandNotesSchema,
  updateGlobalDiscountSchema,
  uuidParamSchema,
  type CommandDetailDTO,
  type CommandHistoryEventDTO,
  type CommandItemDTO,
  type CommandSummaryDTO,
  type CommandListFilters,
  type CommandListPageDTO,
  type GroupableAppointmentDTO,
  type OwnCommandItemDTO,
  type ProductDTO,
} from "./schemas";
import { validCommandDateRange } from "./period";
import {
  createProduct04F,
  listProductCatalog,
  updateProduct04F,
} from "@/modules/inventory/service";

type DbOrTx = Pick<
  Database,
  "select" | "selectDistinct" | "insert" | "update" | "execute"
>;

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

function assertMutableCommand(status: CommandStatus) {
  if (status === "closed") {
    throw new DomainError(
      "CONFLICT",
      "Esta comanda já foi encerrada e não pode mais ser alterada.",
    );
  }
  if (status === "cancelled") {
    throw new DomainError(
      "CONFLICT",
      "Esta comanda foi cancelada e não pode mais ser alterada.",
    );
  }
}

async function lockCommandRow(params: {
  tx: DbOrTx;
  organizationId: string;
  locationId: string;
  commandId: string;
  expectedVersion: number;
}) {
  const [row] = await params.tx
    .select()
    .from(commands)
    .where(
      and(
        eq(commands.organizationId, params.organizationId),
        eq(commands.locationId, params.locationId),
        eq(commands.id, params.commandId),
      ),
    )
    .for("update")
    .limit(1);

  if (!row) {
    throw new DomainError(
      "NOT_FOUND",
      "Comanda não encontrada nesta unidade.",
    );
  }

  if (row.version !== params.expectedVersion) {
    throw new DomainError(
      "CONFLICT",
      "Esta comanda foi atualizada por outra pessoa. Recarregue os dados antes de salvar novamente.",
    );
  }

  return row;
}

async function recomputeAndPersistCommandTotals(params: {
  tx: DbOrTx;
  commandId: string;
  organizationId: string;
  locationId: string;
  globalDiscountCents: number;
  globalDiscountReason: string | null;
  bumpVersion: boolean;
  extraUpdates?: Partial<typeof commands.$inferInsert>;
}) {
  const activeRows = await params.tx
    .select({
      itemType: commandItems.itemType,
      unitPriceCents: commandItems.unitPriceCents,
      quantity: commandItems.quantity,
      discountCents: commandItems.discountCents,
    })
    .from(commandItems)
    .where(
      and(
        eq(commandItems.organizationId, params.organizationId),
        eq(commandItems.locationId, params.locationId),
        eq(commandItems.commandId, params.commandId),
        eq(commandItems.status, "active"),
      ),
    );

  let totals;
  try {
    totals = computeCommandTotals(activeRows, params.globalDiscountCents);
  } catch (err) {
    throw new DomainError(
      "VALIDATION_ERROR",
      err instanceof Error
        ? err.message
        : "Não foi possível recalcular os totais da comanda.",
    );
  }

  // Garante que a comanda nunca fique com total líquido inferior aos pagamentos ativos já lançados (04B)
  const existingPayRows = await params.tx
    .select({
      total: sql<string>`COALESCE(SUM(${commandPayments.appliedAmountCents}), 0)::text`,
    })
    .from(commandPayments)
    .where(
      and(
        eq(commandPayments.organizationId, params.organizationId),
        eq(commandPayments.commandId, params.commandId),
        inArray(commandPayments.status, ["staged", "confirmed"]),
      ),
    );
  const existingPaymentsTotal = Number(existingPayRows[0]?.total ?? 0);
  if (totals.netTotalCents < existingPaymentsTotal) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `Os pagamentos já lançados (${formatCurrencyCentsPtBr(existingPaymentsTotal)}) superam o novo total líquido (${formatCurrencyCentsPtBr(totals.netTotalCents)}). Remova ou ajuste os pagamentos antes de reduzir o valor da comanda.`,
    );
  }

  const now = new Date();
  await params.tx
    .update(commands)
    .set({
      globalDiscountCents: totals.globalDiscountCents,
      globalDiscountReason:
        totals.globalDiscountCents > 0 ? params.globalDiscountReason : null,
      subtotalServicesCents: totals.subtotalServicesCents,
      subtotalProductsCents: totals.subtotalProductsCents,
      subtotalTipsCents: totals.subtotalTipsCents,
      itemDiscountsCents: totals.itemDiscountsCents,
      grossSubtotalCents: totals.grossSubtotalCents,
      totalDiscountCents: totals.totalDiscountCents,
      netTotalCents: totals.netTotalCents,
      ...(params.bumpVersion ? { version: sql`${commands.version} + 1` } : {}),
      updatedAt: now,
      ...(params.extraUpdates ?? {}),
    })
    .where(
      and(
        eq(commands.organizationId, params.organizationId),
        eq(commands.locationId, params.locationId),
        eq(commands.id, params.commandId),
      ),
    );

  return totals;
}

async function appendCommandHistory(params: {
  tx: DbOrTx;
  organizationId: string;
  locationId: string;
  commandId: string;
  eventType: CommandHistoryEventType;
  actorUserId: string | null;
  reason?: string | null;
  summary: string;
  beforeSnapshot?: Record<string, unknown> | null;
  afterSnapshot?: Record<string, unknown> | null;
}) {
  await params.tx.insert(commandHistoryEvents).values({
    organizationId: params.organizationId,
    locationId: params.locationId,
    commandId: params.commandId,
    eventType: params.eventType,
    actorUserId: params.actorUserId,
    reason: params.reason ?? null,
    summary: params.summary,
    beforeSnapshot: params.beforeSnapshot ?? null,
    afterSnapshot: params.afterSnapshot ?? null,
  });
}

async function allocateNextCommandNumber(params: {
  tx: DbOrTx;
  organizationId: string;
  locationId: string;
}): Promise<number> {
  const [counter] = await params.tx
    .insert(locationCommandCounters)
    .values({
      organizationId: params.organizationId,
      locationId: params.locationId,
      lastNumber: 1,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [
        locationCommandCounters.organizationId,
        locationCommandCounters.locationId,
      ],
      set: {
        lastNumber: sql`${locationCommandCounters.lastNumber} + 1`,
        updatedAt: new Date(),
      },
    })
    .returning({ lastNumber: locationCommandCounters.lastNumber });

  return counter!.lastNumber;
}

async function verifyProfessionalInLocation(params: {
  tx: DbOrTx;
  organizationId: string;
  locationId: string;
  professionalProfileId: string;
}): Promise<{ id: string; displayName: string }> {
  const [row] = await params.tx
    .select({
      id: professionalProfiles.id,
      displayName: professionalProfiles.displayName,
    })
    .from(professionalProfiles)
    .innerJoin(
      staffMembers,
      and(
        eq(staffMembers.id, professionalProfiles.staffMemberId),
        eq(staffMembers.organizationId, professionalProfiles.organizationId),
        eq(staffMembers.status, "active"),
      ),
    )
    .innerJoin(
      staffLocationLinks,
      and(
        eq(staffLocationLinks.staffMemberId, staffMembers.id),
        eq(staffLocationLinks.organizationId, staffMembers.organizationId),
        eq(staffLocationLinks.locationId, params.locationId),
        eq(staffLocationLinks.status, "active"),
      ),
    )
    .where(
      and(
        eq(professionalProfiles.organizationId, params.organizationId),
        eq(professionalProfiles.id, params.professionalProfileId),
        eq(professionalProfiles.status, "active"),
      ),
    )
    .limit(1);

  if (!row) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "O profissional selecionado não está ativo ou não está vinculado a esta unidade.",
    );
  }

  return row;
}

async function resolveActiveServiceAndEnabledProfessional(params: {
  tx: DbOrTx;
  organizationId: string;
  locationId: string;
  serviceId: string;
  professionalProfileId: string;
}): Promise<{
  serviceName: string;
  effectiveCatalogPriceCents: number | null;
  professionalDisplayName: string;
}> {
  const [svc] = await params.tx
    .select({
      id: services.id,
      name: services.name,
      priceCents: services.priceCents,
      status: services.status,
    })
    .from(services)
    .where(
      and(
        eq(services.organizationId, params.organizationId),
        eq(services.id, params.serviceId),
      ),
    )
    .limit(1);

  if (!svc) {
    throw new DomainError("NOT_FOUND", "Serviço não encontrado neste salão.");
  }
  if (svc.status !== "active") {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Este serviço está inativo e não pode ser incluído em uma comanda.",
    );
  }

  const prof = await verifyProfessionalInLocation({
    tx: params.tx,
    organizationId: params.organizationId,
    locationId: params.locationId,
    professionalProfileId: params.professionalProfileId,
  });

  const [link] = await params.tx
    .select({
      customPriceCents: professionalServices.customPriceCents,
      status: professionalServices.status,
    })
    .from(professionalServices)
    .where(
      and(
        eq(professionalServices.organizationId, params.organizationId),
        eq(professionalServices.locationId, params.locationId),
        eq(professionalServices.professionalProfileId, prof.id),
        eq(professionalServices.serviceId, svc.id),
        eq(professionalServices.status, "active"),
      ),
    )
    .limit(1);

  if (!link) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `${prof.displayName} não está habilitado(a) para executar o serviço "${svc.name}" nesta unidade.`,
    );
  }

  return {
    serviceName: svc.name,
    effectiveCatalogPriceCents: link.customPriceCents ?? svc.priceCents,
    professionalDisplayName: prof.displayName,
  };
}

// ============================================================================
// PRODUTOS (CATÁLOGO UNIFICADO 04A + 04F — DELEGA PARA MÓDULO DE INVENTÁRIO)
// ============================================================================

export async function listProducts(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  includeInactive?: boolean;
}): Promise<ProductDTO[]> {
  const catalog = await listProductCatalog({
    actor: params.actor,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    includeInactive: params.includeInactive,
  });

  return catalog.map((p) => ({
    id: p.id,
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
    availableQtyMilli: p.availableQtyMilli,
    minimumQtyMilli: p.minimumQtyMilli,
    belowMinimum: p.belowMinimum,
    status: p.status,
    version: p.version,
  }));
}

export async function createProduct(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<ProductDTO> {
  const created = await createProduct04F(params);
  return {
    id: created.id,
    sku: created.sku,
    barcode: created.barcode,
    brand: created.brand,
    name: created.name,
    description: created.description,
    purpose: created.purpose,
    stockUnit: created.stockUnit,
    consumptionUnit: created.consumptionUnit,
    conversionFactorMilli: created.conversionFactorMilli,
    priceCents: created.priceCents,
    availableQtyMilli: created.availableQtyMilli,
    minimumQtyMilli: created.minimumQtyMilli,
    belowMinimum: created.belowMinimum,
    status: created.status,
    version: created.version,
  };
}

export async function updateProduct(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  productId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<ProductDTO> {
  const updated = await updateProduct04F(params);
  return {
    id: updated.id,
    sku: updated.sku,
    barcode: updated.barcode,
    brand: updated.brand,
    name: updated.name,
    description: updated.description,
    purpose: updated.purpose,
    stockUnit: updated.stockUnit,
    consumptionUnit: updated.consumptionUnit,
    conversionFactorMilli: updated.conversionFactorMilli,
    priceCents: updated.priceCents,
    availableQtyMilli: updated.availableQtyMilli,
    minimumQtyMilli: updated.minimumQtyMilli,
    belowMinimum: updated.belowMinimum,
    status: updated.status,
    version: updated.version,
  };
}

// ============================================================================
// LEITURA DE COMANDAS E HISTÓRICO
// ============================================================================

async function loadGroupableAppointmentsInternal(params: {
  db: DbOrTx;
  organizationId: string;
  locationId: string;
  locationTimezone: string;
  customerProfileId?: string | null;
  consumerProfessionalProfileId?: string | null;
  dateIso: string;
}): Promise<GroupableAppointmentDTO[]> {
  if (!params.customerProfileId && !params.consumerProfessionalProfileId) {
    return [];
  }
  const dayStartUtc = zonedDateMinuteToUtc(
    params.dateIso,
    0,
    params.locationTimezone,
  );
  const dayEndUtc = zonedDateMinuteToUtc(
    addDaysToIsoDate(params.dateIso, 1),
    0,
    params.locationTimezone,
  );

  const ownerCondition = params.consumerProfessionalProfileId
    ? and(
        eq(appointments.appointmentKind, "professional_consumption"),
        eq(
          appointments.consumerProfessionalProfileId,
          params.consumerProfessionalProfileId,
        ),
      )
    : and(
        eq(appointments.appointmentKind, "customer"),
        eq(appointments.customerProfileId, params.customerProfileId!),
      );

  const dayAppts = await params.db
    .select({
      id: appointments.id,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      timezone: appointments.timezone,
      serviceId: appointments.serviceId,
      serviceNameSnapshot: appointments.serviceNameSnapshot,
      professionalProfileId: appointments.professionalProfileId,
      professionalDisplayName: professionalProfiles.displayName,
      priceCentsSnapshot: appointments.priceCentsSnapshot,
      status: appointments.status,
      isLegacyImport: appointments.isLegacyImport,
      legacyCommandCode: appointments.legacyCommandCode,
      legacyCommandItemId: appointments.legacyCommandItemId,
      legacyPackageRef: appointments.legacyPackageRef,
    })
    .from(appointments)
    .innerJoin(
      professionalProfiles,
      and(
        eq(professionalProfiles.id, appointments.professionalProfileId),
        eq(professionalProfiles.organizationId, appointments.organizationId),
      ),
    )
    .where(
      and(
        eq(appointments.organizationId, params.organizationId),
        eq(appointments.locationId, params.locationId),
        ownerCondition,
        inArray(appointments.status, ["scheduled", "confirmed", "completed"]),
        gte(appointments.startsAt, dayStartUtc),
        lt(appointments.startsAt, dayEndUtc),
      ),
    )
    .orderBy(asc(appointments.startsAt));

  if (dayAppts.length === 0) return [];

  const linkedRows = await params.db
    .select({ appointmentId: commandItems.appointmentId })
    .from(commandItems)
    .where(
      and(
        eq(commandItems.organizationId, params.organizationId),
        eq(commandItems.appointmentLinkActive, true),
        inArray(
          commandItems.appointmentId,
          dayAppts.map((a) => a.id),
        ),
      ),
    );

  const linkedSet = new Set(
    linkedRows.map((r) => r.appointmentId).filter(Boolean),
  );

  return dayAppts
    .filter(
      (a) =>
        !linkedSet.has(a.id) &&
        !hasProtectedLegacyReference(a),
    )
    .map((a) => {
      const start = utcToZonedDateMinute(a.startsAt, a.timezone);
      const end = utcToZonedDateMinute(a.endsAt, a.timezone);
      return {
        id: a.id,
        dateIso: start.dateIso,
        startMinute: start.minuteOfDay,
        endMinute: end.minuteOfDay,
        serviceId: a.serviceId,
        serviceNameSnapshot: a.serviceNameSnapshot,
        professionalProfileId: a.professionalProfileId,
        professionalDisplayName: a.professionalDisplayName,
        priceCentsSnapshot: a.priceCentsSnapshot,
        status: a.status,
      };
    });
}

export async function listGroupableAppointmentsForCustomer(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  customerProfileId: string;
  dateIso: string;
}): Promise<GroupableAppointmentDTO[]> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:view",
  });

  if (
    !uuidParamSchema.safeParse(params.customerProfileId).success ||
    !isValidIsoDateString(params.dateIso)
  ) {
    return [];
  }

  return loadGroupableAppointmentsInternal({
    db: getDb(),
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    locationTimezone: scope.locationTimezone,
    customerProfileId: params.customerProfileId,
    dateIso: params.dateIso,
  });
}

async function loadCommandDetailInternal(params: {
  db: DbOrTx;
  organizationId: string;
  locationId: string;
  commandId: string;
  permissions: {
    canManage: boolean;
    canDiscount: boolean;
    canCancel: boolean;
    canClose: boolean;
    canRefund: boolean;
  };
  canViewCommercialCommissionSplit?: boolean;
}): Promise<CommandDetailDTO | null> {
  const [row] = await params.db
    .select({
      id: commands.id,
      commandNumber: commands.commandNumber,
      commandKind: commands.commandKind,
      isLegacyImport: commands.isLegacyImport,
      legacyCommandCode: commands.legacyCommandCode,
      organizationId: commands.organizationId,
      organizationName: organizations.name,
      locationId: commands.locationId,
      locationName: locations.name,
      locationTimezone: locations.timezone,
      customerProfileId: commands.customerProfileId,
      consumerProfessionalProfileId: commands.consumerProfessionalProfileId,
      consumptionSettlementMode: commands.consumptionSettlementMode,
      customerName: persons.fullName,
      customerPhoneE164: persons.phoneE164,
      consumerProfName: professionalProfiles.displayName,
      originType: commands.originType,
      status: commands.status,
      financialStatus: commands.financialStatus,
      openedAt: commands.openedAt,
      readyAt: commands.readyAt,
      closedAt: commands.closedAt,
      cancelledAt: commands.cancelledAt,
      refundedAt: commands.refundedAt,
      attendantName: user.name,
      globalDiscountCents: commands.globalDiscountCents,
      globalDiscountReason: commands.globalDiscountReason,
      globalSurchargeCents: commands.globalSurchargeCents,
      subtotalServicesCents: commands.subtotalServicesCents,
      subtotalProductsCents: commands.subtotalProductsCents,
      subtotalTipsCents: commands.subtotalTipsCents,
      itemDiscountsCents: commands.itemDiscountsCents,
      grossSubtotalCents: commands.grossSubtotalCents,
      totalDiscountCents: commands.totalDiscountCents,
      netTotalCents: commands.netTotalCents,
      notes: commands.notes,
      cancellationReason: commands.cancellationReason,
      refundReason: commands.refundReason,
      version: commands.version,
    })
    .from(commands)
    .innerJoin(organizations, eq(organizations.id, commands.organizationId))
    .innerJoin(
      locations,
      and(
        eq(locations.id, commands.locationId),
        eq(locations.organizationId, commands.organizationId),
      ),
    )
    .leftJoin(
      customerProfiles,
      and(
        eq(customerProfiles.id, commands.customerProfileId),
        eq(customerProfiles.organizationId, commands.organizationId),
      ),
    )
    .leftJoin(
      persons,
      and(
        eq(persons.id, customerProfiles.personId),
        eq(persons.organizationId, customerProfiles.organizationId),
      ),
    )
    .leftJoin(
      professionalProfiles,
      and(
        eq(professionalProfiles.id, commands.consumerProfessionalProfileId),
        eq(professionalProfiles.organizationId, commands.organizationId),
      ),
    )
    .leftJoin(user, eq(user.id, commands.attendantUserId))
    .where(
      and(
        eq(commands.organizationId, params.organizationId),
        eq(commands.locationId, params.locationId),
        eq(commands.id, params.commandId),
      ),
    )
    .limit(1);

  if (!row) return null;

  const [itemRows, historyRows] = await Promise.all([
    params.db
      .select({
        id: commandItems.id,
        itemType: commandItems.itemType,
        originType: commandItems.originType,
        status: commandItems.status,
        appointmentId: commandItems.appointmentId,
        appointmentStartsAt: appointments.startsAt,
        appointmentTimezone: appointments.timezone,
        appointmentStatus: appointments.status,
        appointmentIsLegacyImport: appointments.isLegacyImport,
        serviceId: commandItems.serviceId,
        productId: commandItems.productId,
        professionalProfileId: commandItems.professionalProfileId,
        descriptionSnapshot: commandItems.descriptionSnapshot,
        professionalNameSnapshot: commandItems.professionalNameSnapshot,
        quantity: commandItems.quantity,
        catalogUnitPriceCents: commandItems.catalogUnitPriceCents,
        unitPriceCents: commandItems.unitPriceCents,
        priceOverrideReason: commandItems.priceOverrideReason,
        grossAmountCents: commandItems.grossAmountCents,
        discountCents: commandItems.discountCents,
        discountReason: commandItems.discountReason,
        netAmountCents: commandItems.netAmountCents,
        commercialConditionMode: commandItems.commercialConditionMode,
        commercialDiscountBpsSnapshot:
          commandItems.commercialDiscountBpsSnapshot,
        commercialCommissionOnlySnapshot:
          commandItems.commercialCommissionOnlySnapshot,
        commercialOriginalCommissionCents:
          commandItems.commercialOriginalCommissionCents,
        commercialExecutorCommissionCents:
          commandItems.commercialExecutorCommissionCents,
        commercialEffectiveCommissionBps:
          commandItems.commercialEffectiveCommissionBps,
        commercialSalonShareCents: commandItems.commercialSalonShareCents,
        commercialPricingSnapshot: commandItems.commercialPricingSnapshot,
        servicePerformed: commandItems.servicePerformed,
        notes: commandItems.notes,
        removalReason: commandItems.removalReason,
        createdAt: commandItems.createdAt,
        updatedAt: commandItems.updatedAt,
      })
      .from(commandItems)
      .leftJoin(
        appointments,
        and(
          eq(appointments.id, commandItems.appointmentId),
          eq(appointments.organizationId, commandItems.organizationId),
        ),
      )
      .where(
        and(
          eq(commandItems.organizationId, params.organizationId),
          eq(commandItems.locationId, params.locationId),
          eq(commandItems.commandId, row.id),
        ),
      )
      .orderBy(asc(commandItems.createdAt)),
    params.db
      .select({
        id: commandHistoryEvents.id,
        eventType: commandHistoryEvents.eventType,
        actorName: user.name,
        reason: commandHistoryEvents.reason,
        summary: commandHistoryEvents.summary,
        beforeSnapshot: commandHistoryEvents.beforeSnapshot,
        afterSnapshot: commandHistoryEvents.afterSnapshot,
        createdAt: commandHistoryEvents.createdAt,
      })
      .from(commandHistoryEvents)
      .leftJoin(user, eq(user.id, commandHistoryEvents.actorUserId))
      .where(
        and(
          eq(commandHistoryEvents.organizationId, params.organizationId),
          eq(commandHistoryEvents.locationId, params.locationId),
          eq(commandHistoryEvents.commandId, row.id),
        ),
      )
      .orderBy(desc(commandHistoryEvents.createdAt)),
  ]);

  const mapItem = (item: (typeof itemRows)[number]): CommandItemDTO => {
    const apptZoned =
      item.appointmentStartsAt && item.appointmentTimezone
        ? utcToZonedDateMinute(
            item.appointmentStartsAt,
            item.appointmentTimezone,
          )
        : null;
    return {
      id: item.id,
      itemType: item.itemType,
      originType: item.originType,
      status: item.status,
      appointmentId: item.appointmentId,
      appointmentDateIso: apptZoned?.dateIso ?? null,
      appointmentStartMinute: apptZoned?.minuteOfDay ?? null,
      appointmentStatus: item.appointmentStatus ?? null,
      serviceId: item.serviceId,
      productId: item.productId,
      professionalProfileId: item.professionalProfileId,
      descriptionSnapshot: item.descriptionSnapshot,
      professionalNameSnapshot: item.professionalNameSnapshot,
      quantity: item.quantity,
      catalogUnitPriceCents: item.catalogUnitPriceCents,
      unitPriceCents: item.unitPriceCents,
      priceOverrideReason: item.priceOverrideReason,
      grossAmountCents: item.grossAmountCents,
      discountCents: item.discountCents,
      discountReason: item.discountReason,
      netAmountCents: item.netAmountCents,
      ...(item.commercialConditionMode !== "none"
        ? {
            specialPricingApplied: true,
            specialPricingLabel: formatCommercialConditionBadge({
              permanentDiscountBps: item.commercialDiscountBpsSnapshot,
              commissionOnly: item.commercialCommissionOnlySnapshot,
            }),
            ...(params.canViewCommercialCommissionSplit
              ? {
                  commercialSplit: {
                    mode: item.commercialConditionMode,
                    permanentDiscountBps: item.commercialDiscountBpsSnapshot,
                    originalCents: item.commercialOriginalCommissionCents,
                    executorCents: item.commercialExecutorCommissionCents,
                    effectiveBps: item.commercialEffectiveCommissionBps,
                    salonShareCents: item.commercialSalonShareCents,
                    pricingSnapshot: item.commercialPricingSnapshot,
                  },
                }
              : {}),
          }
        : {}),
      servicePerformed: item.servicePerformed,
      notes: item.notes,
      removalReason: item.removalReason,
      createdAt: item.createdAt.toISOString(),
      updatedAt: item.updatedAt.toISOString(),
    };
  };

  const activeItems = itemRows
    .filter((i) => i.status === "active")
    .map(mapItem);
  const removedItems = itemRows
    .filter((i) => i.status === "removed")
    .map(mapItem);

  const openedLocal = utcToZonedDateMinute(row.openedAt, row.locationTimezone);
  const referenceDateIso =
    activeItems.find((i) => i.appointmentDateIso)?.appointmentDateIso ??
    openedLocal.dateIso;

  const groupableAppointments =
    (row.status === "open" || row.status === "ready_for_payment") &&
    (row.customerProfileId || row.consumerProfessionalProfileId)
      ? await loadGroupableAppointmentsInternal({
          db: params.db,
          organizationId: params.organizationId,
          locationId: params.locationId,
          locationTimezone: row.locationTimezone,
          customerProfileId: row.customerProfileId,
          consumerProfessionalProfileId: row.consumerProfessionalProfileId,
          dateIso: referenceDateIso,
        })
      : [];

  const professionalNames = Array.from(
    new Set(
      activeItems
        .map((i) => i.professionalNameSnapshot)
        .filter((n): n is string => Boolean(n)),
    ),
  );

  const unperformedServicesCount = activeItems.filter(
    (i) => i.itemType === "service" && !i.servicePerformed,
  ).length;

  const discountableSubtotalCents =
    row.subtotalServicesCents +
    row.subtotalProductsCents -
    row.itemDiscountsCents;

  const history: CommandHistoryEventDTO[] = historyRows.map((h) => ({
    id: h.id,
    eventType: h.eventType,
    actorName: h.actorName ?? null,
    reason: h.reason,
    summary: h.summary,
    beforeSnapshot: h.beforeSnapshot,
    afterSnapshot: h.afterSnapshot,
    createdAt: h.createdAt.toISOString(),
  }));

  const resolvedCustomerName =
    row.commandKind === "professional_consumption"
      ? `${row.consumerProfName ?? "Profissional"} (consumo interno)`
      : (row.customerName ?? "Cliente avulso (legado)");

  let consumerCommercialCondition: CommandDetailDTO["consumerCommercialCondition"] =
    undefined;
  let commercialRevalidationRequired = false;
  let commercialRevalidationMessage: string | undefined = undefined;

  if (row.status === "open" || row.status === "ready_for_payment") {
    const todayIso = getTodayIsoInTimeZone(row.locationTimezone);
    const inspection = await inspectCommandCommercialConditionsTx({
      tx: params.db,
      organizationId: params.organizationId,
      locationId: params.locationId,
      command: {
        id: row.id,
        commandKind: row.commandKind,
        customerProfileId: row.customerProfileId,
        consumerProfessionalProfileId: row.consumerProfessionalProfileId,
        globalDiscountCents: row.globalDiscountCents,
        isLegacyImport: row.isLegacyImport,
      },
      evaluatedDateIso: todayIso,
    });
    if (inspection.consumerCondition) {
      const mode = resolveCommercialConditionMode(
        inspection.consumerCondition.permanentDiscountBps,
        inspection.consumerCondition.commissionOnly,
      );
      if (mode !== "none") {
        consumerCommercialCondition = {
          active: true,
          permanentDiscountBps:
            inspection.consumerCondition.permanentDiscountBps,
          version: inspection.consumerCondition.version,
          label: formatCommercialConditionBadge({
            permanentDiscountBps:
              inspection.consumerCondition.permanentDiscountBps,
            commissionOnly: inspection.consumerCondition.commissionOnly,
          }),
        };
      }
    }
    commercialRevalidationRequired = inspection.requiresRevalidation;
    commercialRevalidationMessage =
      inspection.blockedReason ??
      (inspection.driftedItems.length > 0
        ? "As condições comerciais ou regras de comissão mudaram desde o lançamento dos itens. Revalide a comanda antes do fechamento."
        : undefined);
  }

  return {
    id: row.id,
    commandNumber: row.commandNumber,
    commandKind: row.commandKind,
    isLegacyImport: row.isLegacyImport,
    legacyCommandCode: row.legacyCommandCode,
    fiscalCutoverHold: !row.isLegacyImport && (row.legacyCommandCode !== null || itemRows.some(i=>isMirrorFiscalAppointment({isLegacyImport:i.appointmentIsLegacyImport,startsAt:i.appointmentStartsAt,timezone:i.appointmentTimezone}))),
    organizationName: row.organizationName,
    locationId: row.locationId,
    locationName: row.locationName,
    locationTimezone: row.locationTimezone,
    customerProfileId: row.customerProfileId,
    consumerProfessionalProfileId: row.consumerProfessionalProfileId,
    ...(row.consumptionSettlementMode !== "none"
      ? { consumptionSettlementMode: row.consumptionSettlementMode }
      : {}),
    customerName: resolvedCustomerName,
    customerPhoneDisplay: row.customerProfileId
      ? formatPhoneOrPending(row.customerPhoneE164)
      : null,
    originType: row.originType,
    status: row.status,
    financialStatus: row.financialStatus,
    openedAt: row.openedAt.toISOString(),
    readyAt: row.readyAt ? row.readyAt.toISOString() : null,
    closedAt: row.closedAt ? row.closedAt.toISOString() : null,
    cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
    refundedAt: row.refundedAt ? row.refundedAt.toISOString() : null,
    attendantName: row.attendantName ?? null,
    activeItemsCount: activeItems.length,
    unperformedServicesCount,
    professionalNames,
    subtotalServicesCents: row.subtotalServicesCents,
    subtotalProductsCents: row.subtotalProductsCents,
    subtotalTipsCents: row.subtotalTipsCents,
    itemDiscountsCents: row.itemDiscountsCents,
    globalDiscountCents: row.globalDiscountCents,
    globalSurchargeCents: row.globalSurchargeCents,
    grossSubtotalCents: row.grossSubtotalCents,
    totalDiscountCents: row.totalDiscountCents,
    netTotalCents: row.netTotalCents,
    discountableSubtotalCents,
    version: row.version,
    notes: row.notes,
    globalDiscountReason: row.globalDiscountReason,
    cancellationReason: row.cancellationReason,
    refundReason: row.refundReason,
    items: activeItems,
    removedItems,
    history,
    groupableAppointments,
    ...(consumerCommercialCondition ? { consumerCommercialCondition } : {}),
    ...(commercialRevalidationRequired
      ? {
          commercialRevalidationRequired: true,
          commercialRevalidationMessage,
        }
      : {}),
    ...(params.canViewCommercialCommissionSplit
      ? { canViewCommercialSplit: true }
      : {}),
    permissions: params.permissions,
  };
}

export async function getCommandDetail(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
}): Promise<CommandDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:view",
  });

  if (!uuidParamSchema.safeParse(params.commandId).success) {
    throw new DomainError("NOT_FOUND", "Comanda não encontrada.");
  }

  const detail = await loadCommandDetailInternal({
    db: getDb(),
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    commandId: params.commandId,
    permissions: {
      canManage: scope.permissions.includes("commands:manage"),
      canDiscount: scope.permissions.includes("commands:discount"),
      canCancel: scope.permissions.includes("commands:cancel"),
      canClose: scope.permissions.includes("commands:close"),
      canRefund: scope.permissions.includes("commands:refund"),
    },
    canViewCommercialCommissionSplit:
      scope.permissions.includes("commissions:view_all") ||
      scope.permissions.includes("commissions:rules_manage") ||
      scope.permissions.includes("commercial_conditions:manage"),
  });

  if (!detail) {
    throw new DomainError(
      "NOT_FOUND",
      "Comanda não encontrada nesta unidade.",
    );
  }

  return detail;
}

export async function listLocationCommands(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  filters?: CommandListFilters;
}): Promise<CommandSummaryDTO[]> {
  return (await listLocationCommandsPage({ ...params, pageSize: 120 })).items;
}

export async function listLocationCommandsPage(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  filters?: CommandListFilters;
  page?: number;
  pageSize?: 25 | 50 | 120;
}): Promise<CommandListPageDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:view",
  });

  const db = getDb();
  const baseConditions = [
    eq(commands.organizationId, scope.organizationId),
    eq(commands.locationId, scope.locationId),
  ];
  const requestedKind = params.filters?.commandKind;
  if (requestedKind === "professional_consumption") {
    baseConditions.push(eq(commands.commandKind, "professional_consumption"));
  } else if (requestedKind !== "all") {
    baseConditions.push(eq(commands.commandKind, "customer"));
  }

  // Contadores e opções históricas obedecem ao mesmo período da lista. Limites
  // de calendário inclusivos em Cuiabá (ou fuso da unidade), comparados em UTC
  // sem aplicar funções à coluna aberta_em (predicado indexável).
  const rangeFrom = params.filters?.dateFrom;
  const rangeTo = params.filters?.dateTo;
  if (rangeFrom != null || rangeTo != null) {
    if (!rangeFrom || !rangeTo || !validCommandDateRange(rangeFrom, rangeTo)) {
      throw new DomainError("VALIDATION_ERROR", "Informe um período de abertura válido.");
    }
    baseConditions.push(gte(commands.openedAt, zonedDateMinuteToUtc(rangeFrom, 0, scope.locationTimezone)));
    baseConditions.push(lt(commands.openedAt, zonedDateMinuteToUtc(rangeTo, 1440, scope.locationTimezone)));
  }

  const conditions = [...baseConditions];
  if (params.filters?.status === "refunded") {
    conditions.push(eq(commands.status, "closed"), eq(commands.financialStatus, "refunded"));
  } else if (params.filters?.status && params.filters.status !== "all") {
    conditions.push(eq(commands.status, params.filters.status));
    if (params.filters.status === "closed") conditions.push(ne(commands.financialStatus, "refunded"));
  }

  if (
    rangeFrom == null && rangeTo == null &&
    params.filters?.dateIso &&
    isValidIsoDateString(params.filters.dateIso.trim())
  ) {
    const dateIso = params.filters.dateIso.trim();
    const startUtc = zonedDateMinuteToUtc(dateIso, 0, scope.locationTimezone);
    const endUtc = zonedDateMinuteToUtc(
      addDaysToIsoDate(dateIso, 1),
      0,
      scope.locationTimezone,
    );
    conditions.push(gte(commands.openedAt, startUtc));
    conditions.push(lt(commands.openedAt, endUtc));
  }

  const consumerProf = alias(professionalProfiles, "cmd_consumer_prof");

  // Importe o histórico completo para a busca, sem limitar os candidatos antes
  // de filtrar. Use identidade profissional (não nome/snapshot mutável).
  const normalizedSearch = normalizeSearchText(params.filters?.search ?? "");
  const numericSearch = params.filters?.search?.replace(/\D+/g, "") ?? "";
  if (normalizedSearch) {
    const matchesName = sql`strpos(coalesce(${persons.fullNameNormalized}, lower(coalesce(${consumerProf.displayName}, '')), 'cliente avulso (legado)'), ${normalizedSearch}) > 0`;
    const matchesNumber = numericSearch
      ? sql`(strpos(${commands.commandNumber}::text, ${numericSearch}) > 0 or strpos(coalesce(${commands.legacyCommandCode}, ''), ${numericSearch}) > 0)`
      : undefined;
    conditions.push(or(matchesName, matchesNumber)!);
  }

  const profFilter = params.filters?.professionalProfileId;
  if (profFilter && uuidParamSchema.safeParse(profFilter).success) {
    conditions.push(exists(db.select({ id: commandItems.id })
      .from(commandItems)
      .where(and(
        eq(commandItems.commandId, commands.id),
        eq(commandItems.organizationId, commands.organizationId),
        eq(commandItems.locationId, commands.locationId),
        eq(commandItems.status, "active"),
        eq(commandItems.professionalProfileId, profFilter),
      ))));
  }

  const customerJoin = and(
    eq(customerProfiles.id, commands.customerProfileId),
    eq(customerProfiles.organizationId, commands.organizationId),
  );
  const personJoin = and(
    eq(persons.id, customerProfiles.personId),
    eq(persons.organizationId, customerProfiles.organizationId),
  );

  const consumerProfJoin = and(
    eq(consumerProf.id, commands.consumerProfessionalProfileId),
    eq(consumerProf.organizationId, commands.organizationId),
  );

  const [statusCounts, [totalRow], historicalProfessionals] = await Promise.all([
    db.select({ status: commands.status, financialStatus: commands.financialStatus, count: count() })
      .from(commands).where(and(...baseConditions)).groupBy(commands.status, commands.financialStatus),
    db.select({ total: count() })
      .from(commands).leftJoin(customerProfiles, customerJoin)
      .leftJoin(persons, personJoin).leftJoin(consumerProf, consumerProfJoin).where(and(...conditions)),
    db.selectDistinct({
      professionalProfileId: professionalProfiles.id,
      displayName: professionalProfiles.displayName,
    }).from(commandItems)
      .innerJoin(commands, and(
        eq(commands.id, commandItems.commandId),
        eq(commands.organizationId, commandItems.organizationId),
        eq(commands.locationId, commandItems.locationId),
      ))
      .innerJoin(professionalProfiles, and(
        eq(professionalProfiles.id, commandItems.professionalProfileId),
        eq(professionalProfiles.organizationId, commandItems.organizationId),
      ))
      .where(and(...baseConditions, eq(commandItems.status, "active")))
      .orderBy(asc(professionalProfiles.displayName), asc(professionalProfiles.id)),
  ]);
  const counts = { all: 0, open: 0, ready_for_payment: 0, closed: 0, cancelled: 0, refunded: 0 };
  for (const row of statusCounts) {
    counts[getCommandDisplayStatus(row)] += row.count;
    counts.all += row.count;
  }
  const pageSize = params.pageSize ?? 25;
  const total = totalRow?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const requestedPage = Number.isFinite(params.page) ? Math.floor(params.page!) : 1;
  const page = Math.min(totalPages, Math.max(1, requestedPage));
  const pagination = { total, page, pageSize, totalPages, counts, professionalOptions: historicalProfessionals };

  const rows = await db
    .select({
      id: commands.id,
      commandNumber: commands.commandNumber,
      commandKind: commands.commandKind,
      isLegacyImport: commands.isLegacyImport,
      legacyCommandCode: commands.legacyCommandCode,
      locationId: commands.locationId,
      locationName: locations.name,
      customerProfileId: commands.customerProfileId,
      consumerProfessionalProfileId: commands.consumerProfessionalProfileId,
      consumptionSettlementMode: commands.consumptionSettlementMode,
      customerName: persons.fullName,
      customerNameNormalized: persons.fullNameNormalized,
      customerPhoneE164: persons.phoneE164,
      consumerProfName: consumerProf.displayName,
      originType: commands.originType,
      status: commands.status,
      financialStatus: commands.financialStatus,
      openedAt: commands.openedAt,
      readyAt: commands.readyAt,
      closedAt: commands.closedAt,
      cancelledAt: commands.cancelledAt,
      attendantName: user.name,
      subtotalServicesCents: commands.subtotalServicesCents,
      subtotalProductsCents: commands.subtotalProductsCents,
      subtotalTipsCents: commands.subtotalTipsCents,
      itemDiscountsCents: commands.itemDiscountsCents,
      globalDiscountCents: commands.globalDiscountCents,
      globalSurchargeCents: commands.globalSurchargeCents,
      grossSubtotalCents: commands.grossSubtotalCents,
      totalDiscountCents: commands.totalDiscountCents,
      netTotalCents: commands.netTotalCents,
      version: commands.version,
    })
    .from(commands)
    .innerJoin(
      locations,
      and(
        eq(locations.id, commands.locationId),
        eq(locations.organizationId, commands.organizationId),
      ),
    )
    .leftJoin(
      customerProfiles,
      and(
        eq(customerProfiles.id, commands.customerProfileId),
        eq(customerProfiles.organizationId, commands.organizationId),
      ),
    )
    .leftJoin(
      persons,
      and(
        eq(persons.id, customerProfiles.personId),
        eq(persons.organizationId, customerProfiles.organizationId),
      ),
    )
    .leftJoin(consumerProf, consumerProfJoin)
    .leftJoin(user, eq(user.id, commands.attendantUserId))
    .where(and(...conditions))
    .orderBy(desc(commands.openedAt), desc(commands.commandNumber))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  if (rows.length === 0) return { ...pagination, items: [] };

  const itemStats = await db
    .select({
      commandId: commandItems.commandId,
      itemType: commandItems.itemType,
      servicePerformed: commandItems.servicePerformed,
      professionalProfileId: commandItems.professionalProfileId,
      professionalNameSnapshot: commandItems.professionalNameSnapshot,
    })
    .from(commandItems)
    .where(
      and(
        eq(commandItems.organizationId, scope.organizationId),
        eq(commandItems.locationId, scope.locationId),
        eq(commandItems.status, "active"),
        inArray(
          commandItems.commandId,
          rows.map((r) => r.id),
        ),
      ),
    );

  const itemsByCommand = new Map<
    string,
    Array<(typeof itemStats)[number]>
  >();
  for (const it of itemStats) {
    const list = itemsByCommand.get(it.commandId) ?? [];
    list.push(it);
    itemsByCommand.set(it.commandId, list);
  }

  const items: CommandSummaryDTO[] = rows.map((row) => {
      const cmdItems = itemsByCommand.get(row.id) ?? [];
      return {
        id: row.id,
        commandNumber: row.commandNumber,
        commandKind: row.commandKind,
        isLegacyImport: row.isLegacyImport,
        legacyCommandCode: row.legacyCommandCode,
        locationId: row.locationId,
        locationName: row.locationName,
        customerProfileId: row.customerProfileId,
        consumerProfessionalProfileId: row.consumerProfessionalProfileId,
        ...(row.consumptionSettlementMode !== "none"
          ? { consumptionSettlementMode: row.consumptionSettlementMode }
          : {}),
        customerName:
          row.commandKind === "professional_consumption"
            ? `${row.consumerProfName ?? "Profissional"} (consumo interno)`
            : (row.customerName ?? "Cliente avulso (legado)"),
        customerPhoneDisplay: row.customerProfileId
          ? formatPhoneOrPending(row.customerPhoneE164)
          : null,
        originType: row.originType,
        status: row.status,
        financialStatus: row.financialStatus,
        openedAt: row.openedAt.toISOString(),
        readyAt: row.readyAt ? row.readyAt.toISOString() : null,
        closedAt: row.closedAt ? row.closedAt.toISOString() : null,
        cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
        attendantName: row.attendantName ?? null,
        activeItemsCount: cmdItems.length,
        unperformedServicesCount: cmdItems.filter(
          (i) => i.itemType === "service" && !i.servicePerformed,
        ).length,
        professionalNames: Array.from(
          new Set(
            cmdItems
              .map((i) => i.professionalNameSnapshot)
              .filter((n): n is string => Boolean(n)),
          ),
        ),
        subtotalServicesCents: row.subtotalServicesCents,
        subtotalProductsCents: row.subtotalProductsCents,
        subtotalTipsCents: row.subtotalTipsCents,
        itemDiscountsCents: row.itemDiscountsCents,
        globalDiscountCents: row.globalDiscountCents,
        globalSurchargeCents: row.globalSurchargeCents,
        grossSubtotalCents: row.grossSubtotalCents,
        totalDiscountCents: row.totalDiscountCents,
        netTotalCents: row.netTotalCents,
        version: row.version,
      };
    });
  return { ...pagination, items };
}

export async function listCustomerCommands(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  customerProfileId: string;
}): Promise<CommandSummaryDTO[]> {
  const scope = await checkLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:view",
  });

  if (!scope || !uuidParamSchema.safeParse(params.customerProfileId).success) {
    return [];
  }

  const db = getDb();
  const rows = await db
    .select({
      id: commands.id,
      commandNumber: commands.commandNumber,
      commandKind: commands.commandKind,
      isLegacyImport: commands.isLegacyImport,
      legacyCommandCode: commands.legacyCommandCode,
      locationId: commands.locationId,
      locationName: locations.name,
      customerProfileId: commands.customerProfileId,
      customerName: persons.fullName,
      customerPhoneE164: persons.phoneE164,
      originType: commands.originType,
      status: commands.status,
      financialStatus: commands.financialStatus,
      openedAt: commands.openedAt,
      readyAt: commands.readyAt,
      closedAt: commands.closedAt,
      cancelledAt: commands.cancelledAt,
      attendantName: user.name,
      subtotalServicesCents: commands.subtotalServicesCents,
      subtotalProductsCents: commands.subtotalProductsCents,
      subtotalTipsCents: commands.subtotalTipsCents,
      itemDiscountsCents: commands.itemDiscountsCents,
      globalDiscountCents: commands.globalDiscountCents,
      globalSurchargeCents: commands.globalSurchargeCents,
      grossSubtotalCents: commands.grossSubtotalCents,
      totalDiscountCents: commands.totalDiscountCents,
      netTotalCents: commands.netTotalCents,
      version: commands.version,
    })
    .from(commands)
    .innerJoin(
      locations,
      and(
        eq(locations.id, commands.locationId),
        eq(locations.organizationId, commands.organizationId),
      ),
    )
    .innerJoin(
      customerProfiles,
      and(
        eq(customerProfiles.id, commands.customerProfileId),
        eq(customerProfiles.organizationId, commands.organizationId),
      ),
    )
    .innerJoin(
      persons,
      and(
        eq(persons.id, customerProfiles.personId),
        eq(persons.organizationId, customerProfiles.organizationId),
      ),
    )
    .leftJoin(user, eq(user.id, commands.attendantUserId))
    .where(
      and(
        eq(commands.organizationId, scope.organizationId),
        eq(commands.commandKind, "customer"),
        eq(commands.customerProfileId, params.customerProfileId),
      ),
    )
    .orderBy(desc(commands.openedAt))
    .limit(50);

  if (rows.length === 0) return [];

  const itemStats = await db
    .select({
      commandId: commandItems.commandId,
      itemType: commandItems.itemType,
      servicePerformed: commandItems.servicePerformed,
      professionalNameSnapshot: commandItems.professionalNameSnapshot,
    })
    .from(commandItems)
    .where(
      and(
        eq(commandItems.organizationId, scope.organizationId),
        eq(commandItems.status, "active"),
        inArray(
          commandItems.commandId,
          rows.map((r) => r.id),
        ),
      ),
    );

  const itemsByCommand = new Map<string, Array<(typeof itemStats)[number]>>();
  for (const it of itemStats) {
    const arr = itemsByCommand.get(it.commandId) ?? [];
    arr.push(it);
    itemsByCommand.set(it.commandId, arr);
  }

  return rows.map((row) => {
    const cmdItems = itemsByCommand.get(row.id) ?? [];
    return {
      id: row.id,
      commandNumber: row.commandNumber,
      commandKind: row.commandKind,
      isLegacyImport: row.isLegacyImport,
      legacyCommandCode: row.legacyCommandCode,
      locationId: row.locationId,
      locationName: row.locationName,
      customerProfileId: row.customerProfileId,
      customerName: row.customerName,
      customerPhoneDisplay: formatPhoneOrPending(row.customerPhoneE164),
      originType: row.originType,
      status: row.status,
      financialStatus: row.financialStatus,
      openedAt: row.openedAt.toISOString(),
      readyAt: row.readyAt ? row.readyAt.toISOString() : null,
      closedAt: row.closedAt ? row.closedAt.toISOString() : null,
      cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
      attendantName: row.attendantName ?? null,
      activeItemsCount: cmdItems.length,
      unperformedServicesCount: cmdItems.filter(
        (i) => i.itemType === "service" && !i.servicePerformed,
      ).length,
      professionalNames: Array.from(
        new Set(
          cmdItems
            .map((i) => i.professionalNameSnapshot)
            .filter((n): n is string => Boolean(n)),
        ),
      ),
      subtotalServicesCents: row.subtotalServicesCents,
      subtotalProductsCents: row.subtotalProductsCents,
      subtotalTipsCents: row.subtotalTipsCents,
      itemDiscountsCents: row.itemDiscountsCents,
      globalDiscountCents: row.globalDiscountCents,
      globalSurchargeCents: row.globalSurchargeCents,
      grossSubtotalCents: row.grossSubtotalCents,
      totalDiscountCents: row.totalDiscountCents,
      netTotalCents: row.netTotalCents,
      version: row.version,
    };
  });
}

/**
 * Visão estritamente limitada para profissional autorizado com `commands:view_own`.
 */
export async function listOwnProfessionalCommandItems(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
}): Promise<{ ownProfessionalFound: boolean; items: OwnCommandItemDTO[] }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:view_own",
  });

  const db = getDb();
  const [ownProf] = await db
    .select({ id: professionalProfiles.id })
    .from(professionalProfiles)
    .innerJoin(
      persons,
      and(
        eq(persons.id, professionalProfiles.personId),
        eq(persons.organizationId, professionalProfiles.organizationId),
      ),
    )
    .where(
      and(
        eq(professionalProfiles.organizationId, scope.organizationId),
        eq(persons.userId, params.actor.userId),
        eq(professionalProfiles.status, "active"),
      ),
    )
    .limit(1);

  if (!ownProf) {
    return { ownProfessionalFound: false, items: [] };
  }

  const rows = await db
    .select({
      id: commandItems.id,
      commandId: commands.id,
      commandNumber: commands.commandNumber,
      commandStatus: commands.status,
      openedAt: commands.openedAt,
      customerName: persons.fullName,
      itemType: commandItems.itemType,
      descriptionSnapshot: commandItems.descriptionSnapshot,
      quantity: commandItems.quantity,
      servicePerformed: commandItems.servicePerformed,
    })
    .from(commandItems)
    .innerJoin(
      commands,
      and(
        eq(commands.id, commandItems.commandId),
        eq(commands.organizationId, commandItems.organizationId),
        eq(commands.locationId, commandItems.locationId),
      ),
    )
    .leftJoin(
      customerProfiles,
      and(
        eq(customerProfiles.id, commands.customerProfileId),
        eq(customerProfiles.organizationId, commands.organizationId),
      ),
    )
    .leftJoin(
      persons,
      and(
        eq(persons.id, customerProfiles.personId),
        eq(persons.organizationId, customerProfiles.organizationId),
      ),
    )
    .where(
      and(
        eq(commandItems.organizationId, scope.organizationId),
        eq(commandItems.locationId, scope.locationId),
        eq(commandItems.professionalProfileId, ownProf.id),
        eq(commandItems.status, "active"),
        ne(commands.status, "cancelled"),
      ),
    )
    .orderBy(desc(commands.openedAt))
    .limit(80);

  return {
    ownProfessionalFound: true,
    items: rows.map((r) => ({
      id: r.id,
      commandId: r.commandId,
      commandNumber: r.commandNumber,
      commandStatus: r.commandStatus,
      openedAt: r.openedAt.toISOString(),
      customerName: r.customerName ?? "Atendimento legado / interno",
      itemType: r.itemType,
      descriptionSnapshot: r.descriptionSnapshot,
      quantity: r.quantity,
      servicePerformed: r.servicePerformed,
    })),
  };
}

// ============================================================================
// ABERTURA, AGRUPAMENTO E MUTAÇÕES DE COMANDAS
// ============================================================================

export async function openCommand(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ command: CommandDetailDTO; deduplicated: boolean }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:manage",
  });

  const parsed = openCommandSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados para abrir comanda inválidos.",
    );
  }

  const uniqueApptIds = Array.from(new Set(parsed.data.appointmentIds));
  const permissions = {
    canManage: scope.permissions.includes("commands:manage"),
    canDiscount: scope.permissions.includes("commands:discount"),
    canCancel: scope.permissions.includes("commands:cancel"),
    canClose: scope.permissions.includes("commands:close"),
    canRefund: scope.permissions.includes("commands:refund"),
  };

  const db = getDb();

  // Deduplicação rápida por idempotencyKey antes da transação
  if (parsed.data.idempotencyKey && !parsed.data.confirmLegacyCutover && !parsed.data.packageAppointmentApprovalId) {
    const [existing] = await db
      .select({ id: commands.id })
      .from(commands)
      .where(
        and(
          eq(commands.organizationId, scope.organizationId),
          eq(commands.locationId, scope.locationId),
          eq(commands.idempotencyKey, parsed.data.idempotencyKey),
        ),
      )
      .limit(1);
    if (existing) {
      const detail = await loadCommandDetailInternal({
        db,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        commandId: existing.id,
        permissions,
      });
      if (detail) return { command: detail, deduplicated: true };
    }
  }

  try {
    const result = await db.transaction(async (tx) => {
      if (parsed.data.idempotencyKey && !parsed.data.confirmLegacyCutover && !parsed.data.packageAppointmentApprovalId) {
        const [existingInTx] = await tx
          .select({ id: commands.id })
          .from(commands)
          .where(
            and(
              eq(commands.organizationId, scope.organizationId),
              eq(commands.locationId, scope.locationId),
              eq(commands.idempotencyKey, parsed.data.idempotencyKey),
            ),
          )
          .limit(1);
        if (existingInTx) {
          return { commandId: existingInTx.id, deduplicated: true };
        }
      }

      let resolvedKind: "customer" | "professional_consumption" =
        parsed.data.commandKind ??
        (parsed.data.consumerProfessionalProfileId
          ? "professional_consumption"
          : "customer");
      let resolvedCustomerId = parsed.data.customerProfileId;
      let resolvedConsumerProfId = parsed.data.consumerProfessionalProfileId;
      let adoptedCode: string | null = null;
      let adoptedSourceStatus: "open"|"closed"|null = null;
      let adoptedSnapshot: string | null = null;
      const adoptedItems = new Map<string,string>();
      if(parsed.data.packageAppointmentApprovalId){
        if(parsed.data.confirmLegacyCutover||uniqueApptIds.length!==1)throw new DomainError("CONFLICT","Aprovação de pacote exige um único atendimento, sem comanda histórica.");
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`migration_05b:${scope.organizationId}`}))`);
      }
      if(parsed.data.confirmLegacyCutover){
        if(uniqueApptIds.length===0)throw new DomainError("VALIDATION_ERROR","Selecione a comanda legada na agenda.");
        // Same tenant lock as 05B importer: no history import may race an adoption.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`migration_05b:${scope.organizationId}`}))`);
      }

      type LoadedAppt = {
        id: string;
        locationId: string;
        appointmentKind: "customer" | "professional_consumption";
        customerProfileId: string | null;
        consumerProfessionalProfileId: string | null;
        professionalProfileId: string;
        professionalDisplayName: string;
        serviceId: string;
        serviceNameSnapshot: string;
        priceCentsSnapshot: number | null;
        status: string;
        startsAt: Date;
        timezone: string;
      };

      const loadedAppointments: LoadedAppt[] = [];

      if (uniqueApptIds.length > 0) {
        // Lock pessimista nos agendamentos selecionados para evitar corrida de vínculo duplo
        const lockedRows = await tx
          .select({
            id: appointments.id,
            locationId: appointments.locationId,
            appointmentKind: appointments.appointmentKind,
            customerProfileId: appointments.customerProfileId,
            consumerProfessionalProfileId:
              appointments.consumerProfessionalProfileId,
            professionalProfileId: appointments.professionalProfileId,
            serviceId: appointments.serviceId,
            serviceNameSnapshot: appointments.serviceNameSnapshot,
            priceCentsSnapshot: appointments.priceCentsSnapshot,
            status: appointments.status,
            startsAt: appointments.startsAt,
            timezone: appointments.timezone,
            isLegacyImport: appointments.isLegacyImport,
            legacyCommandCode: appointments.legacyCommandCode,
      legacyCommandItemId: appointments.legacyCommandItemId,
            legacyPackageRef: appointments.legacyPackageRef,
          })
          .from(appointments)
          .where(
            and(
              eq(appointments.organizationId, scope.organizationId),
              inArray(appointments.id, uniqueApptIds),
            ),
          )
          .for("update");

        if (lockedRows.length !== uniqueApptIds.length) {
          throw new DomainError(
            "NOT_FOUND",
            "Um ou mais agendamentos informados não pertencem a este salão.",
          );
        }

        const firstKind = lockedRows[0]!.appointmentKind;
        if (lockedRows.some((r) => r.appointmentKind !== firstKind)) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Não é permitido misturar agendamentos de cliente e de consumo profissional na mesma comanda.",
          );
        }
        if (parsed.data.commandKind && parsed.data.commandKind !== firstKind) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "O tipo da comanda informado não corresponde ao tipo do agendamento selecionado.",
          );
        }
        resolvedKind = firstKind;

        if (
          resolvedKind === "professional_consumption" &&
          (parsed.data.confirmLegacyCutover ||
            parsed.data.packageAppointmentApprovalId)
        ) {
          throw new DomainError(
            "CONFLICT",
            "Comandas de consumo profissional não participam de virada legada nem resgate de pacote.",
          );
        }

        if(parsed.data.packageAppointmentApprovalId){
          await assertPackageAppointmentOpeningTx(tx,scope,lockedRows[0]!.id,parsed.data.packageAppointmentApprovalId);
        }
        if(parsed.data.confirmLegacyCutover){
          const code=lockedRows[0]?.legacyCommandCode;
          if(!code||lockedRows.some(a=>!a.isLegacyImport||a.legacyCommandCode!==code||a.locationId!==scope.locationId))throw new DomainError("CONFLICT","A confirmação de corte exige um único código oficial na unidade.");
          const group=assertExactCutoverGroup(await inspectLegacyCutoverGroup(tx,scope,code),uniqueApptIds,resolvedCustomerId);
          if(!group.eligible){
            if(group.existingOperationalId)return {commandId:group.existingOperationalId,deduplicated:true};
            throw new DomainError("CONFLICT",group.reason);
          }
          adoptedCode=code;
          adoptedSourceStatus=group.sourceStatus;
          adoptedSnapshot=group.snapshotSha256;
          for(const item of group.items)adoptedItems.set(item.appointmentId,item.legacyItemId);
        }
        const profIds = Array.from(
          new Set(lockedRows.map((r) => r.professionalProfileId)),
        );
        const profRows = await tx
          .select({
            id: professionalProfiles.id,
            displayName: professionalProfiles.displayName,
          })
          .from(professionalProfiles)
          .where(
            and(
              eq(professionalProfiles.organizationId, scope.organizationId),
              inArray(professionalProfiles.id, profIds),
            ),
          );
        const profNameMap = new Map(profRows.map((p) => [p.id, p.displayName]));

        const dayIsoSet = new Set<string>();
        for (const a of lockedRows) {
          if (a.locationId !== scope.locationId) {
            throw new DomainError(
              "VALIDATION_ERROR",
              "Todos os agendamentos agrupados precisam pertencer à unidade ativa.",
            );
          }
          if (a.status === "cancelled" || a.status === "no_show") {
            throw new DomainError(
              "VALIDATION_ERROR",
              "Agendamentos cancelados ou com ausência não podem ser vinculados a uma comanda.",
            );
          }
          if (hasProtectedLegacyReference(a) && !adoptedItems.has(a.id) && !parsed.data.packageAppointmentApprovalId) {
            throw new DomainError(
              "CONFLICT",
              "Este agendamento importado do legado já possui referência de comanda/pacote no AppBeleza e está protegido contra duplicação de faturamento.",
            );
          }
          if (a.priceCentsSnapshot === null) {
            throw new DomainError(
              "VALIDATION_ERROR",
              `O serviço "${a.serviceNameSnapshot}" está sem preço definido ("Sob consulta"). Atualize o catálogo antes de abrir a comanda.`,
            );
          }

          if (resolvedKind === "customer") {
            if (!resolvedCustomerId) {
              resolvedCustomerId = a.customerProfileId;
            } else if (resolvedCustomerId !== a.customerProfileId) {
              throw new DomainError(
                "VALIDATION_ERROR",
                "Não é permitido agrupar agendamentos de clientes diferentes na mesma comanda.",
              );
            }
          } else {
            if (!resolvedConsumerProfId) {
              resolvedConsumerProfId = a.consumerProfessionalProfileId;
            } else if (
              resolvedConsumerProfId !== a.consumerProfessionalProfileId
            ) {
              throw new DomainError(
                "VALIDATION_ERROR",
                "Não é permitido agrupar agendamentos de profissionais consumidores diferentes na mesma comanda.",
              );
            }
            if (a.professionalProfileId === resolvedConsumerProfId) {
              throw new DomainError(
                "VALIDATION_ERROR",
                "O profissional consumidor não pode ser o mesmo profissional executor do serviço.",
              );
            }
          }

          dayIsoSet.add(utcToZonedDateMinute(a.startsAt, a.timezone).dateIso);

          loadedAppointments.push({
            ...a,
            professionalDisplayName:
              profNameMap.get(a.professionalProfileId) ?? "Profissional",
          });
        }

        if (dayIsoSet.size > 1) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Agrupe apenas agendamentos realizados no mesmo dia na mesma comanda.",
          );
        }

        // Verifica se algum agendamento já tem item ativo vinculado
        const existingLinks = await tx
          .select({ appointmentId: commandItems.appointmentId })
          .from(commandItems)
          .where(
            and(
              eq(commandItems.organizationId, scope.organizationId),
              eq(commandItems.appointmentLinkActive, true),
              inArray(commandItems.appointmentId, uniqueApptIds),
            ),
          );

        if (existingLinks.length > 0) {
          throw new DomainError(
            "CONFLICT",
            "Um ou mais agendamentos selecionados já estão vinculados a outra comanda ativa.",
          );
        }
      }

      let consumerPersonId: string;
      let insertCustomerProfileId: string | null = null;
      let insertConsumerProfessionalProfileId: string | null = null;

      if (resolvedKind === "customer") {
        if (!resolvedCustomerId) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Selecione um cliente válido para abrir a comanda.",
          );
        }

        // Valida que o cliente pertence à organização e está ativo
        const [customer] = await tx
          .select({
            id: customerProfiles.id,
            personId: customerProfiles.personId,
            status: customerProfiles.status,
            fullName: persons.fullName,
          })
          .from(customerProfiles)
          .innerJoin(
            persons,
            and(
              eq(persons.id, customerProfiles.personId),
              eq(persons.organizationId, customerProfiles.organizationId),
            ),
          )
          .where(
            and(
              eq(customerProfiles.organizationId, scope.organizationId),
              eq(customerProfiles.id, resolvedCustomerId),
            ),
          )
          .limit(1);

        if (!customer) {
          throw new DomainError(
            "NOT_FOUND",
            "Cliente não encontrado neste salão.",
          );
        }
        if (customer.status !== "active") {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Não é possível abrir nova comanda para um cliente inativo.",
          );
        }
        consumerPersonId = customer.personId;
        insertCustomerProfileId = customer.id;
      } else {
        if (!resolvedConsumerProfId) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Selecione um profissional ativo da unidade para abrir a comanda de consumo profissional.",
          );
        }
        const [consumerProfRow] = await tx
          .select({
            id: professionalProfiles.id,
            personId: professionalProfiles.personId,
            displayName: professionalProfiles.displayName,
          })
          .from(professionalProfiles)
          .innerJoin(
            staffMembers,
            and(
              eq(staffMembers.id, professionalProfiles.staffMemberId),
              eq(
                staffMembers.organizationId,
                professionalProfiles.organizationId,
              ),
              eq(staffMembers.status, "active"),
            ),
          )
          .innerJoin(
            staffLocationLinks,
            and(
              eq(staffLocationLinks.staffMemberId, staffMembers.id),
              eq(
                staffLocationLinks.organizationId,
                staffMembers.organizationId,
              ),
              eq(staffLocationLinks.locationId, scope.locationId),
              eq(staffLocationLinks.status, "active"),
            ),
          )
          .innerJoin(
            persons,
            and(
              eq(persons.id, professionalProfiles.personId),
              eq(persons.organizationId, professionalProfiles.organizationId),
              eq(persons.status, "active"),
            ),
          )
          .where(
            and(
              eq(professionalProfiles.organizationId, scope.organizationId),
              eq(professionalProfiles.id, resolvedConsumerProfId),
              eq(professionalProfiles.status, "active"),
            ),
          )
          .limit(1);

        if (!consumerProfRow) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Profissional consumidor não encontrado ou inativo nesta unidade.",
          );
        }
        consumerPersonId = consumerProfRow.personId;
        insertConsumerProfessionalProfileId = consumerProfRow.id;
      }

      const consumerCondition = await loadActivePersonCommercialConditionTx({
        tx,
        organizationId: scope.organizationId,
        personId: consumerPersonId,
      });
      const commCtx =
        consumerCondition && loadedAppointments.length > 0
          ? await loadCommissionContextForCommercialTx({
              tx,
              organizationId: scope.organizationId,
            })
          : null;
      const todayIso = getTodayIsoInTimeZone(scope.locationTimezone);

      const commandNumber = await allocateNextCommandNumber({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
      });

      const originType =
        loadedAppointments.length > 0 ? "appointment" : "walk_in";

      const [created] = await tx
        .insert(commands)
        .values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          commandNumber,
          commandKind: resolvedKind,
          customerProfileId: insertCustomerProfileId,
          consumerProfessionalProfileId: insertConsumerProfessionalProfileId,
          consumptionSettlementMode: "none",
          originType,
          status: "open",
          openedByUserId: params.actor.userId,
          attendantUserId: params.actor.userId,
          notes: parsed.data.notes,
          idempotencyKey: adoptedCode ? `cutover:legacy:${adoptedCode}` : parsed.data.idempotencyKey,
          legacyCommandCode: adoptedCode,
          version: 1,
        })
        .returning();

      if(adoptedCode){
        await tx.insert(legacyEntityMappings).values({organizationId:scope.organizationId,sourceSystem:"appbeleza",entityType:"command",legacyId:adoptedCode,idKind:"official_id",sourceDataset:"commands_customers",sourceIdField:"Com_Codigo",targetEntityId:created!.id,targetTable:"commands",createdTargetInBatch:false,rowFingerprint:createHash("sha256").update(adoptedCode).digest("hex"),resolutionStatus:"active",legacyMetadata:{cutoverOperational:true,sourceStatus:adoptedSourceStatus,approvedSnapshotSha256:adoptedSnapshot}});
      }
      for (const appt of loadedAppointments) {
        const unitPrice = appt.priceCentsSnapshot!;
        let itemUnitPrice = unitPrice;
        let itemGross = unitPrice;
        let itemDiscount = 0;
        let itemDiscountReason: string | null = null;
        let itemNet = unitPrice;
        let commercialCols: Record<string, unknown> = {};

        if (consumerCondition && commCtx && !adoptedCode && !parsed.data.packageAppointmentApprovalId) {
          const evaluated = evaluateCommercialConditionForServiceItem({
            commandKind: resolvedKind,
            condition: consumerCondition,
            catalogUnitPriceCents: unitPrice,
            quantity: 1,
            locationId: scope.locationId,
            serviceId: appt.serviceId,
            professionalProfileId: appt.professionalProfileId,
            evaluatedDateIso: todayIso,
            defaultCalculationBase: commCtx.defaultCalculationBase,
            rules: commCtx.rules,
          });
          if (!evaluated.ok) {
            throw new DomainError("VALIDATION_ERROR", evaluated.message);
          }
          itemUnitPrice = evaluated.catalogUnitPriceCents;
          itemGross = evaluated.catalogGrossCents;
          itemDiscount = evaluated.commercialDiscountCents;
          itemDiscountReason = evaluated.discountReason;
          itemNet = evaluated.finalChargeCents;
          commercialCols = buildCommandItemCommercialColumns(evaluated);
        }

        const [createdItem]=await tx.insert(commandItems).values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          commandId: created!.id,
          itemType: "service",
          originType: "appointment",
          status: "active",
          appointmentId: appt.id,
          appointmentLinkActive: true,
          serviceId: appt.serviceId,
          professionalProfileId: appt.professionalProfileId,
          descriptionSnapshot: appt.serviceNameSnapshot,
          professionalNameSnapshot: appt.professionalDisplayName,
          quantity: 1,
          catalogUnitPriceCents: itemUnitPrice,
          unitPriceCents: itemUnitPrice,
          grossAmountCents: itemGross,
          discountCents: itemDiscount,
          discountReason: itemDiscountReason,
          netAmountCents: itemNet,
          ...commercialCols,
          servicePerformed: appt.status === "completed",
          createdByUserId: params.actor.userId,
          updatedByUserId: params.actor.userId,
        }).returning({id:commandItems.id});
        const legacyItemId=adoptedItems.get(appt.id);
        if(legacyItemId)await tx.insert(legacyEntityMappings).values({organizationId:scope.organizationId,sourceSystem:"appbeleza",entityType:"command_item",legacyId:legacyItemId,idKind:"official_id",sourceDataset:"command_items",sourceIdField:"CIt_Codigo",targetEntityId:createdItem!.id,targetTable:"command_items",createdTargetInBatch:false,rowFingerprint:createHash("sha256").update(legacyItemId).digest("hex"),resolutionStatus:"active",legacyMetadata:{cutoverOperational:true,legacyCommandCode:adoptedCode,sourceStatus:adoptedSourceStatus,approvedSnapshotSha256:adoptedSnapshot}});
      }

      const totals = await recomputeAndPersistCommandTotals({
        tx,
        commandId: created!.id,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        globalDiscountCents: 0,
        globalDiscountReason: null,
        bumpVersion: false,
      });

      await appendCommandHistory({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        commandId: created!.id,
        eventType: "opened",
        actorUserId: params.actor.userId,
        summary:
          originType === "appointment"
            ? `Comanda #${commandNumber} aberta a partir da agenda (${loadedAppointments.length} agendamento(s)).`
            : `Comanda avulsa #${commandNumber} aberta na recepção.`,
        afterSnapshot: {
          commandNumber,
          originType,
          linkedAppointmentsCount: loadedAppointments.length,
          netTotalCents: totals.netTotalCents,
          legacyCutoverConfirmed: Boolean(adoptedCode),
          legacyCommandCode: adoptedCode,
          fiscalSuppressedForCutover: Boolean(adoptedCode),
          legacyCutoverSourceStatus: adoptedSourceStatus,
          legacyCutoverSnapshotSha256: adoptedSnapshot,
          packageAppointmentApprovalId:parsed.data.packageAppointmentApprovalId??null,
        },
      });

      return { commandId: created!.id, deduplicated: false };
    });

    const detail = await loadCommandDetailInternal({
      db,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      commandId: result.commandId,
      permissions,
    });

    if (!detail) {
      throw new DomainError("NOT_FOUND", "Falha ao carregar a comanda criada.");
    }

    if (!result.deduplicated) {
      await recordAuditEvent({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        actorUserId: params.actor.userId,
        action: "command.opened",
        targetType: "command",
        targetId: detail.id,
        outcome: "succeeded",
        metadata: {
          commandNumber: detail.commandNumber,
          originType: detail.originType,
          linkedAppointmentsCount: uniqueApptIds.length,
          netTotalCents: detail.netTotalCents,
          legacyCutoverConfirmed: parsed.data.confirmLegacyCutover,
        },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      });
    }

    return { command: detail, deduplicated: result.deduplicated };
  } catch (error) {
    const pgErr = getPgErrorCode(error);
    if (
      pgErr.code === "23505" &&
      pgErr.constraint === "commands_org_loc_idempotency_uidx" &&
      parsed.data.idempotencyKey && !parsed.data.packageAppointmentApprovalId
    ) {
      const [existing] = await db
        .select({ id: commands.id })
        .from(commands)
        .where(
          and(
            eq(commands.organizationId, scope.organizationId),
            eq(commands.locationId, scope.locationId),
            eq(commands.idempotencyKey, parsed.data.idempotencyKey),
          ),
        )
        .limit(1);
      if (existing) {
        const detail = await loadCommandDetailInternal({
          db,
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          commandId: existing.id,
          permissions,
        });
        if (detail) return { command: detail, deduplicated: true };
      }
    }

    if (
      pgErr.code === "23505" &&
      ["command_items_active_appointment_uidx","commands_org_legacy_code_uidx","legacy_mappings_org_src_entity_legacy_uidx"].includes(pgErr.constraint??"")
    ) {
      throw new DomainError(
        "CONFLICT",
        "Um ou mais agendamentos selecionados já estão vinculados a outra comanda ativa.",
      );
    }

    throw error;
  }
}

export async function linkAppointmentsToCommand(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<CommandDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:manage",
  });

  if (!uuidParamSchema.safeParse(params.commandId).success) {
    throw new DomainError("NOT_FOUND", "Comanda não encontrada.");
  }

  const parsed = linkAppointmentsSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Agendamentos inválidos.",
    );
  }

  const uniqueApptIds = Array.from(new Set(parsed.data.appointmentIds));
  const db = getDb();

  try {
    await db.transaction(async (tx) => {
      const cmd = await lockCommandRow({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        commandId: params.commandId,
        expectedVersion: parsed.data.expectedVersion,
      });
      assertMutableCommand(cmd.status);

      const lockedAppts = await tx
        .select({
          id: appointments.id,
          locationId: appointments.locationId,
          appointmentKind: appointments.appointmentKind,
          customerProfileId: appointments.customerProfileId,
          consumerProfessionalProfileId:
            appointments.consumerProfessionalProfileId,
          professionalProfileId: appointments.professionalProfileId,
          serviceId: appointments.serviceId,
          serviceNameSnapshot: appointments.serviceNameSnapshot,
          priceCentsSnapshot: appointments.priceCentsSnapshot,
          status: appointments.status,
          startsAt: appointments.startsAt,
          timezone: appointments.timezone,
          isLegacyImport: appointments.isLegacyImport,
          legacyCommandCode: appointments.legacyCommandCode,
      legacyCommandItemId: appointments.legacyCommandItemId,
          legacyPackageRef: appointments.legacyPackageRef,
        })
        .from(appointments)
        .where(
          and(
            eq(appointments.organizationId, scope.organizationId),
            inArray(appointments.id, uniqueApptIds),
          ),
        )
        .for("update");

      if (lockedAppts.length !== uniqueApptIds.length) {
        throw new DomainError(
          "NOT_FOUND",
          "Um ou mais agendamentos não foram encontrados neste salão.",
        );
      }

      const profRows = await tx
        .select({
          id: professionalProfiles.id,
          displayName: professionalProfiles.displayName,
        })
        .from(professionalProfiles)
        .where(
          and(
            eq(professionalProfiles.organizationId, scope.organizationId),
            inArray(
              professionalProfiles.id,
              lockedAppts.map((a) => a.professionalProfileId),
            ),
          ),
        );
      const profMap = new Map(profRows.map((p) => [p.id, p.displayName]));

      const existingLinks = await tx
        .select({ appointmentId: commandItems.appointmentId })
        .from(commandItems)
        .where(
          and(
            eq(commandItems.organizationId, scope.organizationId),
            eq(commandItems.appointmentLinkActive, true),
            inArray(commandItems.appointmentId, uniqueApptIds),
          ),
        );
      if (existingLinks.length > 0) {
        throw new DomainError(
          "CONFLICT",
          "Um ou mais agendamentos já estão vinculados a uma comanda ativa.",
        );
      }

      const linkPersonId = await resolveCommandConsumerPersonIdTx({
        tx,
        organizationId: scope.organizationId,
        commandKind: cmd.commandKind,
        customerProfileId: cmd.customerProfileId,
        consumerProfessionalProfileId: cmd.consumerProfessionalProfileId,
      });
      const linkCondition = linkPersonId
        ? await loadActivePersonCommercialConditionTx({
            tx,
            organizationId: scope.organizationId,
            personId: linkPersonId,
          })
        : null;
      const linkCommCtx = linkCondition
        ? await loadCommissionContextForCommercialTx({
            tx,
            organizationId: scope.organizationId,
          })
        : null;
      const linkTodayIso = getTodayIsoInTimeZone(scope.locationTimezone);

      for (const appt of lockedAppts) {
        if (appt.locationId !== scope.locationId) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Não é permitido agrupar agendamentos de outra unidade.",
          );
        }
        if (cmd.commandKind === "professional_consumption") {
          if (
            appt.appointmentKind !== "professional_consumption" ||
            appt.consumerProfessionalProfileId !==
              cmd.consumerProfessionalProfileId
          ) {
            throw new DomainError(
              "VALIDATION_ERROR",
              "Somente agendamentos de consumo do mesmo profissional podem ser agrupados nesta comanda.",
            );
          }
          if (appt.professionalProfileId === cmd.consumerProfessionalProfileId) {
            throw new DomainError(
              "VALIDATION_ERROR",
              "O profissional consumidor não pode ser o mesmo profissional executor do serviço.",
            );
          }
        } else if (
          appt.appointmentKind !== "customer" ||
          appt.customerProfileId !== cmd.customerProfileId
        ) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Somente agendamentos do mesmo cliente podem ser agrupados nesta comanda.",
          );
        }
        if (appt.status === "cancelled" || appt.status === "no_show") {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Agendamentos cancelados ou com ausência não podem ser agrupados.",
          );
        }
        if (hasProtectedLegacyReference(appt)) {
          throw new DomainError(
            "CONFLICT",
            "Este agendamento importado do legado já possui referência de comanda/pacote no AppBeleza e está protegido contra duplicação de faturamento.",
          );
        }
        if (appt.priceCentsSnapshot === null) {
          throw new DomainError(
            "VALIDATION_ERROR",
            `O serviço "${appt.serviceNameSnapshot}" está sem preço definido ("Sob consulta").`,
          );
        }

        let itemUnitPrice = appt.priceCentsSnapshot;
        let itemGross = appt.priceCentsSnapshot;
        let itemDiscount = 0;
        let itemDiscountReason: string | null = null;
        let itemNet = appt.priceCentsSnapshot;
        let commercialCols: Record<string, unknown> = {};

        if (linkCondition && linkCommCtx) {
          const evaluated = evaluateCommercialConditionForServiceItem({
            commandKind: cmd.commandKind,
            condition: linkCondition,
            catalogUnitPriceCents: appt.priceCentsSnapshot,
            quantity: 1,
            locationId: scope.locationId,
            serviceId: appt.serviceId,
            professionalProfileId: appt.professionalProfileId,
            evaluatedDateIso: linkTodayIso,
            defaultCalculationBase: linkCommCtx.defaultCalculationBase,
            rules: linkCommCtx.rules,
          });
          if (!evaluated.ok) {
            throw new DomainError("VALIDATION_ERROR", evaluated.message);
          }
          itemUnitPrice = evaluated.catalogUnitPriceCents;
          itemGross = evaluated.catalogGrossCents;
          itemDiscount = evaluated.commercialDiscountCents;
          itemDiscountReason = evaluated.discountReason;
          itemNet = evaluated.finalChargeCents;
          commercialCols = buildCommandItemCommercialColumns(evaluated);
        }

        await tx.insert(commandItems).values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          commandId: cmd.id,
          itemType: "service",
          originType: "appointment",
          status: "active",
          appointmentId: appt.id,
          appointmentLinkActive: true,
          serviceId: appt.serviceId,
          professionalProfileId: appt.professionalProfileId,
          descriptionSnapshot: appt.serviceNameSnapshot,
          professionalNameSnapshot:
            profMap.get(appt.professionalProfileId) ?? "Profissional",
          quantity: 1,
          catalogUnitPriceCents: itemUnitPrice,
          unitPriceCents: itemUnitPrice,
          grossAmountCents: itemGross,
          discountCents: itemDiscount,
          discountReason: itemDiscountReason,
          netAmountCents: itemNet,
          ...commercialCols,
          servicePerformed: appt.status === "completed",
          createdByUserId: params.actor.userId,
          updatedByUserId: params.actor.userId,
        });
      }

      const totals = await recomputeAndPersistCommandTotals({
        tx,
        commandId: cmd.id,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        globalDiscountCents: cmd.globalDiscountCents,
        globalDiscountReason: cmd.globalDiscountReason,
        bumpVersion: true,
      });

      await appendCommandHistory({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        commandId: cmd.id,
        eventType: "appointment_linked",
        actorUserId: params.actor.userId,
        summary: `${lockedAppts.length} agendamento(s) agrupado(s) à comanda.`,
        beforeSnapshot: { netTotalCents: cmd.netTotalCents },
        afterSnapshot: {
          linkedAppointmentsCount: lockedAppts.length,
          netTotalCents: totals.netTotalCents,
        },
      });
    });
  } catch (error) {
    const pgErr = getPgErrorCode(error);
    if (
      pgErr.code === "23505" &&
      pgErr.constraint === "command_items_active_appointment_uidx"
    ) {
      throw new DomainError(
        "CONFLICT",
        "Um ou mais agendamentos já estão vinculados a outra comanda ativa.",
      );
    }
    throw error;
  }

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "command.appointment_linked",
    targetType: "command",
    targetId: params.commandId,
    outcome: "succeeded",
    metadata: { linkedCount: uniqueApptIds.length },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return getCommandDetail({
    actor: params.actor,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    commandId: params.commandId,
  });
}

export async function addCommandItem(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<CommandDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:manage",
  });

  if (!uuidParamSchema.safeParse(params.commandId).success) {
    throw new DomainError("NOT_FOUND", "Comanda não encontrada.");
  }

  const parsed = addCommandItemSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados do item inválidos.",
    );
  }

  const data = parsed.data;
  const canDiscount = scope.permissions.includes("commands:discount");
  const db = getDb();

  let addedItemId = "";

  await db.transaction(async (tx) => {
    const cmd = await lockCommandRow({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      commandId: params.commandId,
      expectedVersion: data.expectedVersion,
    });
    assertMutableCommand(cmd.status);

    const consumerPersonId = await resolveCommandConsumerPersonIdTx({
      tx,
      organizationId: scope.organizationId,
      commandKind: cmd.commandKind,
      customerProfileId: cmd.customerProfileId,
      consumerProfessionalProfileId: cmd.consumerProfessionalProfileId,
    });
    const consumerCondition = consumerPersonId
      ? await loadActivePersonCommercialConditionTx({
          tx,
          organizationId: scope.organizationId,
          personId: consumerPersonId,
        })
      : null;

    if (data.itemType === "service") {
      if (
        cmd.commandKind === "professional_consumption" &&
        data.professionalProfileId === cmd.consumerProfessionalProfileId
      ) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "O profissional consumidor não pode ser o mesmo profissional executor do serviço.",
        );
      }
      const resolved = await resolveActiveServiceAndEnabledProfessional({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        serviceId: data.serviceId,
        professionalProfileId: data.professionalProfileId,
      });

      let unitPrice: number;
      let isPriceOverridden = false;
      let gross: number;
      let discountCents = data.discountCents;
      let discountReason: string | null =
        data.discountCents > 0 ? data.discountReason : null;
      let commercialCols: Record<string, unknown> = {};

      if (consumerCondition) {
        if (
          data.unitPriceCents !== undefined &&
          resolved.effectiveCatalogPriceCents !== null &&
          data.unitPriceCents !== resolved.effectiveCatalogPriceCents
        ) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Esta comanda possui condição comercial automática; ajustes manuais de preço são bloqueados para evitar duplicação.",
          );
        }
        if (data.discountCents > 0) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Esta comanda possui condição comercial automática; descontos manuais adicionais são bloqueados.",
          );
        }
        const commCtx = await loadCommissionContextForCommercialTx({
          tx,
          organizationId: scope.organizationId,
        });
        const evaluated = evaluateCommercialConditionForServiceItem({
          commandKind: cmd.commandKind,
          condition: consumerCondition,
          catalogUnitPriceCents: resolved.effectiveCatalogPriceCents,
          quantity: data.quantity,
          locationId: scope.locationId,
          serviceId: data.serviceId,
          professionalProfileId: data.professionalProfileId,
          evaluatedDateIso: getTodayIsoInTimeZone(scope.locationTimezone),
          defaultCalculationBase: commCtx.defaultCalculationBase,
          rules: commCtx.rules,
        });
        if (!evaluated.ok) {
          throw new DomainError("VALIDATION_ERROR", evaluated.message);
        }
        unitPrice = evaluated.catalogUnitPriceCents;
        gross = evaluated.catalogGrossCents;
        discountCents = evaluated.commercialDiscountCents;
        discountReason = evaluated.discountReason;
        commercialCols = buildCommandItemCommercialColumns(evaluated);
      } else {
        if (
          resolved.effectiveCatalogPriceCents === null &&
          data.unitPriceCents === undefined
        ) {
          throw new DomainError(
            "VALIDATION_ERROR",
            `O serviço "${resolved.serviceName}" está sem preço definido ("Sob consulta"). Cadastre um preço antes de incluir na comanda.`,
          );
        }

        unitPrice =
          data.unitPriceCents !== undefined
            ? data.unitPriceCents
            : resolved.effectiveCatalogPriceCents!;

        isPriceOverridden =
          resolved.effectiveCatalogPriceCents !== null &&
          unitPrice !== resolved.effectiveCatalogPriceCents;

        if (isPriceOverridden) {
          if (!canDiscount) {
            throw new DomainError(
              "FORBIDDEN",
              "Seu perfil não possui permissão para ajustar o preço padrão do serviço.",
            );
          }
          if (!data.priceOverrideReason || data.priceOverrideReason.length < 3) {
            throw new DomainError(
              "VALIDATION_ERROR",
              "Informe o motivo do ajuste de preço (mínimo 3 caracteres).",
            );
          }
        } else if (resolved.effectiveCatalogPriceCents === null && !canDiscount) {
          throw new DomainError(
            "FORBIDDEN",
            "Seu perfil não possui permissão para definir preço manual em serviço sob consulta.",
          );
        }

        gross = unitPrice * data.quantity;
        if (data.discountCents > 0) {
          if (!canDiscount) {
            throw new DomainError(
              "FORBIDDEN",
              "Seu perfil não possui permissão para aplicar descontos em comandas.",
            );
          }
          if (!data.discountReason || data.discountReason.length < 3) {
            throw new DomainError(
              "VALIDATION_ERROR",
              "Informe o motivo do desconto no item (mínimo 3 caracteres).",
            );
          }
          if (data.discountCents > gross) {
            throw new DomainError(
              "VALIDATION_ERROR",
              "O desconto do item não pode superar o valor bruto do item.",
            );
          }
        }
      }

      const [inserted] = await tx
        .insert(commandItems)
        .values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          commandId: cmd.id,
          itemType: "service",
          originType: "manual",
          status: "active",
          appointmentId: null,
          appointmentLinkActive: false,
          serviceId: data.serviceId,
          productId: null,
          professionalProfileId: data.professionalProfileId,
          descriptionSnapshot: resolved.serviceName,
          professionalNameSnapshot: resolved.professionalDisplayName,
          quantity: data.quantity,
          catalogUnitPriceCents: resolved.effectiveCatalogPriceCents,
          unitPriceCents: unitPrice,
          priceOverrideReason: isPriceOverridden
            ? data.priceOverrideReason
            : null,
          grossAmountCents: gross,
          discountCents,
          discountReason,
          netAmountCents: gross - discountCents,
          ...commercialCols,
          servicePerformed: data.servicePerformed,
          notes: data.notes,
          createdByUserId: params.actor.userId,
          updatedByUserId: params.actor.userId,
        })
        .returning({ id: commandItems.id });

      addedItemId = inserted!.id;

      const totals = await recomputeAndPersistCommandTotals({
        tx,
        commandId: cmd.id,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        globalDiscountCents: cmd.globalDiscountCents,
        globalDiscountReason: cmd.globalDiscountReason,
        bumpVersion: true,
      });

      await appendCommandHistory({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        commandId: cmd.id,
        eventType: "item_added",
        actorUserId: params.actor.userId,
        reason: discountReason ?? data.priceOverrideReason ?? null,
        summary: `Serviço "${resolved.serviceName}" (${data.quantity}x ${formatCurrencyCentsPtBr(unitPrice)}) incluído com ${resolved.professionalDisplayName}.`,
        beforeSnapshot: { netTotalCents: cmd.netTotalCents },
        afterSnapshot: {
          itemId: addedItemId,
          itemType: "service",
          netAmountCents: gross - discountCents,
          netTotalCents: totals.netTotalCents,
        },
      });
    } else if (data.itemType === "product") {
      if (cmd.commandKind === "professional_consumption") {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Produtos de revenda em consumo profissional exigem regra específica definida pela gestão. Registre a venda de produto separadamente.",
        );
      }
      if (consumerCondition) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Produtos de revenda não possuem regra definida para condição comercial especial. Lance o produto em comanda separada ou defina política com a gestão.",
        );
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
        throw new DomainError(
          "NOT_FOUND",
          "Produto não encontrado neste salão.",
        );
      }
      if (prod.status !== "active") {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Este produto está inativo e não pode ser vendido na comanda.",
        );
      }
      if (prod.purpose === "internal_consumption") {
        throw new DomainError(
          "VALIDATION_ERROR",
          `O produto "${prod.name}" é de uso exclusivo para consumo interno e não pode ser vendido na comanda.`,
        );
      }

      let profName: string | null = null;
      if (data.professionalProfileId) {
        const prof = await verifyProfessionalInLocation({
          tx,
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          professionalProfileId: data.professionalProfileId,
        });
        profName = prof.displayName;
      }

      const unitPrice =
        data.unitPriceCents !== undefined
          ? data.unitPriceCents
          : prod.priceCents;
      const isPriceOverridden = unitPrice !== prod.priceCents;

      if (isPriceOverridden) {
        if (!canDiscount) {
          throw new DomainError(
            "FORBIDDEN",
            "Seu perfil não possui permissão para alterar o preço de tabela do produto.",
          );
        }
        if (!data.priceOverrideReason || data.priceOverrideReason.length < 3) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Informe o motivo do ajuste de preço (mínimo 3 caracteres).",
          );
        }
      }

      const gross = unitPrice * data.quantity;
      if (data.discountCents > 0) {
        if (!canDiscount) {
          throw new DomainError(
            "FORBIDDEN",
            "Seu perfil não possui permissão para aplicar descontos em comandas.",
          );
        }
        if (!data.discountReason || data.discountReason.length < 3) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Informe o motivo do desconto no produto (mínimo 3 caracteres).",
          );
        }
        if (data.discountCents > gross) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "O desconto do item não pode superar o valor bruto do produto.",
          );
        }
      }

      const [inserted] = await tx
        .insert(commandItems)
        .values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          commandId: cmd.id,
          itemType: "product",
          originType: "manual",
          status: "active",
          appointmentId: null,
          appointmentLinkActive: false,
          serviceId: null,
          productId: prod.id,
          professionalProfileId: data.professionalProfileId,
          descriptionSnapshot: prod.name,
          professionalNameSnapshot: profName,
          quantity: data.quantity,
          catalogUnitPriceCents: prod.priceCents,
          unitPriceCents: unitPrice,
          priceOverrideReason: isPriceOverridden
            ? data.priceOverrideReason
            : null,
          grossAmountCents: gross,
          discountCents: data.discountCents,
          discountReason: data.discountCents > 0 ? data.discountReason : null,
          netAmountCents: gross - data.discountCents,
          servicePerformed: true,
          notes: data.notes,
          createdByUserId: params.actor.userId,
          updatedByUserId: params.actor.userId,
        })
        .returning({ id: commandItems.id });

      addedItemId = inserted!.id;

      const totals = await recomputeAndPersistCommandTotals({
        tx,
        commandId: cmd.id,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        globalDiscountCents: cmd.globalDiscountCents,
        globalDiscountReason: cmd.globalDiscountReason,
        bumpVersion: true,
      });

      await appendCommandHistory({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        commandId: cmd.id,
        eventType: "item_added",
        actorUserId: params.actor.userId,
        reason: data.discountReason ?? data.priceOverrideReason ?? null,
        summary: `Produto "${prod.name}" (${data.quantity}x ${formatCurrencyCentsPtBr(unitPrice)}) incluído na comanda.`,
        beforeSnapshot: { netTotalCents: cmd.netTotalCents },
        afterSnapshot: {
          itemId: addedItemId,
          itemType: "product",
          netAmountCents: gross - data.discountCents,
          netTotalCents: totals.netTotalCents,
        },
      });
    } else {
      // Gorjeta
      if (cmd.commandKind === "professional_consumption") {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Gorjetas não são permitidas em comandas de consumo profissional.",
        );
      }
      const prof = await verifyProfessionalInLocation({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        professionalProfileId: data.professionalProfileId,
      });

      const descLabel = data.description ?? `Gorjeta · ${prof.displayName}`;

      const [inserted] = await tx
        .insert(commandItems)
        .values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          commandId: cmd.id,
          itemType: "tip",
          originType: "manual",
          status: "active",
          appointmentId: null,
          appointmentLinkActive: false,
          serviceId: null,
          productId: null,
          professionalProfileId: prof.id,
          descriptionSnapshot: descLabel,
          professionalNameSnapshot: prof.displayName,
          quantity: 1,
          catalogUnitPriceCents: data.unitPriceCents,
          unitPriceCents: data.unitPriceCents,
          grossAmountCents: data.unitPriceCents,
          discountCents: 0,
          netAmountCents: data.unitPriceCents,
          servicePerformed: true,
          notes: data.notes,
          createdByUserId: params.actor.userId,
          updatedByUserId: params.actor.userId,
        })
        .returning({ id: commandItems.id });

      addedItemId = inserted!.id;

      const totals = await recomputeAndPersistCommandTotals({
        tx,
        commandId: cmd.id,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        globalDiscountCents: cmd.globalDiscountCents,
        globalDiscountReason: cmd.globalDiscountReason,
        bumpVersion: true,
      });

      await appendCommandHistory({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        commandId: cmd.id,
        eventType: "item_added",
        actorUserId: params.actor.userId,
        summary: `Gorjeta de ${formatCurrencyCentsPtBr(data.unitPriceCents)} registrada para ${prof.displayName}.`,
        beforeSnapshot: { netTotalCents: cmd.netTotalCents },
        afterSnapshot: {
          itemId: addedItemId,
          itemType: "tip",
          netAmountCents: data.unitPriceCents,
          netTotalCents: totals.netTotalCents,
        },
      });
    }
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "command.item_added",
    targetType: "command_item",
    targetId: addedItemId,
    outcome: "succeeded",
    metadata: {
      commandId: params.commandId,
      itemType: data.itemType,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return getCommandDetail({
    actor: params.actor,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    commandId: params.commandId,
  });
}

export async function updateCommandItem(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  itemId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<CommandDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:manage",
  });

  if (
    !uuidParamSchema.safeParse(params.commandId).success ||
    !uuidParamSchema.safeParse(params.itemId).success
  ) {
    throw new DomainError("NOT_FOUND", "Item da comanda não encontrado.");
  }

  const parsed = updateCommandItemSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Dados de atualização do item inválidos.",
    );
  }

  const data = parsed.data;
  const canDiscount = scope.permissions.includes("commands:discount");
  const db = getDb();

  await db.transaction(async (tx) => {
    const cmd = await lockCommandRow({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      commandId: params.commandId,
      expectedVersion: data.expectedVersion,
    });
    assertMutableCommand(cmd.status);

    const [item] = await tx
      .select()
      .from(commandItems)
      .where(
        and(
          eq(commandItems.organizationId, scope.organizationId),
          eq(commandItems.locationId, scope.locationId),
          eq(commandItems.commandId, cmd.id),
          eq(commandItems.id, params.itemId),
          eq(commandItems.status, "active"),
        ),
      )
      .limit(1);

    if (!item) {
      throw new DomainError(
        "NOT_FOUND",
        "Item ativo não encontrado nesta comanda.",
      );
    }

    const nextQuantity =
      item.itemType === "tip" ? 1 : (data.quantity ?? item.quantity);
    const nextUnitPrice = data.unitPriceCents ?? item.unitPriceCents;
    if (item.itemType === "tip" && nextUnitPrice <= 0) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "O valor da gorjeta deve ser maior que zero.",
      );
    }

    let nextProfId = item.professionalProfileId;
    let nextProfName = item.professionalNameSnapshot;

    if (
      data.professionalProfileId !== undefined &&
      data.professionalProfileId !== item.professionalProfileId
    ) {
      if (item.itemType === "service") {
        if (!data.professionalProfileId) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Todo serviço precisa de um profissional habilitado atribuído.",
          );
        }
        if (
          !data.professionalChangeReason ||
          data.professionalChangeReason.length < 3
        ) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Informe o motivo da troca de profissional (mínimo 3 caracteres).",
          );
        }
        if (
          cmd.commandKind === "professional_consumption" &&
          data.professionalProfileId === cmd.consumerProfessionalProfileId
        ) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "O profissional consumidor não pode ser o mesmo profissional executor do serviço.",
          );
        }
        const resolved = await resolveActiveServiceAndEnabledProfessional({
          tx,
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          serviceId: item.serviceId!,
          professionalProfileId: data.professionalProfileId,
        });
        nextProfId = data.professionalProfileId;
        nextProfName = resolved.professionalDisplayName;
      } else if (item.itemType === "tip") {
        if (!data.professionalProfileId) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "A gorjeta exige um profissional beneficiário.",
          );
        }
        const prof = await verifyProfessionalInLocation({
          tx,
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          professionalProfileId: data.professionalProfileId,
        });
        nextProfId = prof.id;
        nextProfName = prof.displayName;
      } else {
        if (data.professionalProfileId) {
          const prof = await verifyProfessionalInLocation({
            tx,
            organizationId: scope.organizationId,
            locationId: scope.locationId,
            professionalProfileId: data.professionalProfileId,
          });
          nextProfId = prof.id;
          nextProfName = prof.displayName;
        } else {
          nextProfId = null;
          nextProfName = null;
        }
      }
    }

    const updConsumerPersonId = await resolveCommandConsumerPersonIdTx({
      tx,
      organizationId: scope.organizationId,
      commandKind: cmd.commandKind,
      customerProfileId: cmd.customerProfileId,
      consumerProfessionalProfileId: cmd.consumerProfessionalProfileId,
    });
    const updConsumerCondition = updConsumerPersonId
      ? await loadActivePersonCommercialConditionTx({
          tx,
          organizationId: scope.organizationId,
          personId: updConsumerPersonId,
        })
      : null;

    let finalUnitPrice = nextUnitPrice;
    let finalCatalogUnitPrice = item.catalogUnitPriceCents;
    let finalPriceOverrideReason = item.priceOverrideReason;
    let finalGross = nextUnitPrice * nextQuantity;
    let finalDiscount =
      data.discountCents !== undefined
        ? data.discountCents
        : item.discountCents;
    let finalDiscountReason = item.discountReason;
    let commercialUpdates: Record<string, unknown> = {};

    if (
      item.itemType === "service" &&
      (updConsumerCondition !== null ||
        item.commercialConditionMode !== "none")
    ) {
      const freshCatalogPrice =
        (await loadServiceCatalogPriceTx({
          tx,
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          serviceId: item.serviceId!,
          professionalProfileId: nextProfId!,
        })) ??
        item.catalogUnitPriceCents ??
        item.unitPriceCents;

      if (updConsumerCondition !== null) {
        if (
          data.unitPriceCents !== undefined &&
          data.unitPriceCents !== item.unitPriceCents &&
          data.unitPriceCents !== freshCatalogPrice
        ) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Esta comanda possui condição comercial automática; ajustes manuais de preço são bloqueados.",
          );
        }
        if (
          data.discountCents !== undefined &&
          data.discountCents !== item.discountCents
        ) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Esta comanda possui condição comercial automática; descontos manuais adicionais são bloqueados.",
          );
        }
        const commCtx = await loadCommissionContextForCommercialTx({
          tx,
          organizationId: scope.organizationId,
        });
        const evaluated = evaluateCommercialConditionForServiceItem({
          commandKind: cmd.commandKind,
          condition: updConsumerCondition,
          catalogUnitPriceCents: freshCatalogPrice,
          quantity: nextQuantity,
          locationId: scope.locationId,
          serviceId: item.serviceId!,
          professionalProfileId: nextProfId!,
          evaluatedDateIso: getTodayIsoInTimeZone(scope.locationTimezone),
          defaultCalculationBase: commCtx.defaultCalculationBase,
          rules: commCtx.rules,
        });
        if (!evaluated.ok) {
          throw new DomainError("VALIDATION_ERROR", evaluated.message);
        }
        finalCatalogUnitPrice = evaluated.catalogUnitPriceCents;
        finalUnitPrice = evaluated.catalogUnitPriceCents;
        finalPriceOverrideReason = null;
        finalGross = evaluated.catalogGrossCents;
        finalDiscount = evaluated.commercialDiscountCents;
        finalDiscountReason = evaluated.discountReason;
        commercialUpdates = buildCommandItemCommercialColumns(evaluated);
      } else {
        // Condição comercial foi desligada na ficha da pessoa: restaura tabela padrão
        finalCatalogUnitPrice = freshCatalogPrice;
        finalUnitPrice = freshCatalogPrice;
        finalPriceOverrideReason = null;
        finalGross = freshCatalogPrice * nextQuantity;
        finalDiscount = 0;
        finalDiscountReason = null;
        commercialUpdates = {
          commercialConditionMode: "none",
          commercialConditionId: null,
          commercialConditionRevisionId: null,
          commercialConditionVersion: null,
          commercialDiscountBpsSnapshot: 0,
          commercialCommissionOnlySnapshot: false,
          commercialRuleIdSnapshot: null,
          commercialRuleVersionSnapshot: null,
          commercialOriginalCommissionCents: null,
          commercialExecutorCommissionCents: null,
          commercialEffectiveCommissionBps: null,
          commercialSalonShareCents: null,
          commercialPricingSnapshot: null,
        };
      }
    } else {
      const priceChanged = nextUnitPrice !== item.unitPriceCents;
      if (priceChanged && item.itemType !== "tip") {
        if (!canDiscount) {
          throw new DomainError(
            "FORBIDDEN",
            "Seu perfil não possui permissão para ajustar o preço deste item.",
          );
        }
        if (
          item.catalogUnitPriceCents !== null &&
          nextUnitPrice !== item.catalogUnitPriceCents
        ) {
          const reason = data.priceOverrideReason ?? item.priceOverrideReason;
          if (!reason || reason.length < 3) {
            throw new DomainError(
              "VALIDATION_ERROR",
              "Informe o motivo do ajuste de preço (mínimo 3 caracteres).",
            );
          }
          finalPriceOverrideReason = reason;
        } else {
          finalPriceOverrideReason = null;
        }
      }

      if (item.itemType === "tip" && finalDiscount > 0) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Gorjetas não podem receber desconto.",
        );
      }

      if (finalDiscount > finalGross) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "O desconto do item não pode superar o valor bruto do item.",
        );
      }

      if (finalDiscount !== item.discountCents) {
        if (!canDiscount) {
          throw new DomainError(
            "FORBIDDEN",
            "Seu perfil não possui permissão para alterar descontos em comandas.",
          );
        }
        if (finalDiscount > 0) {
          const reason = data.discountReason ?? item.discountReason;
          if (!reason || reason.length < 3) {
            throw new DomainError(
              "VALIDATION_ERROR",
              "Informe o motivo do desconto no item (mínimo 3 caracteres).",
            );
          }
          finalDiscountReason = reason;
        } else {
          finalDiscountReason = null;
        }
      }
    }

    const nextPerformed =
      item.itemType === "service" && data.servicePerformed !== undefined
        ? data.servicePerformed
        : item.servicePerformed;
    const nextNotes = data.notes !== undefined ? data.notes : item.notes;

    await tx
      .update(commandItems)
      .set({
        quantity: nextQuantity,
        catalogUnitPriceCents: finalCatalogUnitPrice,
        unitPriceCents: finalUnitPrice,
        priceOverrideReason: finalPriceOverrideReason,
        professionalProfileId: nextProfId,
        professionalNameSnapshot: nextProfName,
        grossAmountCents: finalGross,
        discountCents: finalDiscount,
        discountReason: finalDiscountReason,
        netAmountCents: finalGross - finalDiscount,
        ...commercialUpdates,
        servicePerformed: nextPerformed,
        notes: nextNotes,
        updatedByUserId: params.actor.userId,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(commandItems.organizationId, scope.organizationId),
          eq(commandItems.id, item.id),
        ),
      );

    const totals = await recomputeAndPersistCommandTotals({
      tx,
      commandId: cmd.id,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      globalDiscountCents: cmd.globalDiscountCents,
      globalDiscountReason: cmd.globalDiscountReason,
      bumpVersion: true,
    });

    const reasonForLog =
      data.professionalChangeReason ??
      data.priceOverrideReason ??
      data.discountReason ??
      null;

    await appendCommandHistory({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      commandId: cmd.id,
      eventType: "item_updated",
      actorUserId: params.actor.userId,
      reason: reasonForLog,
      summary: `Item "${item.descriptionSnapshot}" atualizado (${nextQuantity}x ${formatCurrencyCentsPtBr(finalUnitPrice)}, desconto ${formatCurrencyCentsPtBr(finalDiscount)}).`,
      beforeSnapshot: {
        itemId: item.id,
        quantity: item.quantity,
        unitPriceCents: item.unitPriceCents,
        discountCents: item.discountCents,
        professionalProfileId: item.professionalProfileId,
        servicePerformed: item.servicePerformed,
      },
      afterSnapshot: {
        itemId: item.id,
        quantity: nextQuantity,
        unitPriceCents: finalUnitPrice,
        discountCents: finalDiscount,
        professionalProfileId: nextProfId,
        servicePerformed: nextPerformed,
        netTotalCents: totals.netTotalCents,
      },
    });
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "command.item_updated",
    targetType: "command_item",
    targetId: params.itemId,
    outcome: "succeeded",
    metadata: { commandId: params.commandId },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return getCommandDetail({
    actor: params.actor,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    commandId: params.commandId,
  });
}

export async function removeCommandItem(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  itemId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<CommandDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:manage",
  });

  if (
    !uuidParamSchema.safeParse(params.commandId).success ||
    !uuidParamSchema.safeParse(params.itemId).success
  ) {
    throw new DomainError("NOT_FOUND", "Item da comanda não encontrado.");
  }

  const parsed = removeCommandItemSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Informe o motivo da remoção.",
    );
  }

  const db = getDb();

  await db.transaction(async (tx) => {
    const cmd = await lockCommandRow({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      commandId: params.commandId,
      expectedVersion: parsed.data.expectedVersion,
    });
    assertMutableCommand(cmd.status);

    const [item] = await tx
      .select()
      .from(commandItems)
      .where(
        and(
          eq(commandItems.organizationId, scope.organizationId),
          eq(commandItems.locationId, scope.locationId),
          eq(commandItems.commandId, cmd.id),
          eq(commandItems.id, params.itemId),
          eq(commandItems.status, "active"),
        ),
      )
      .limit(1);

    if (!item) {
      throw new DomainError("NOT_FOUND", "Item ativo não encontrado na comanda.");
    }

    await tx
      .update(commandItems)
      .set({
        status: "removed",
        appointmentLinkActive: false,
        removedByUserId: params.actor.userId,
        removalReason: parsed.data.reason,
        removedAt: new Date(),
        updatedByUserId: params.actor.userId,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(commandItems.organizationId, scope.organizationId),
          eq(commandItems.id, item.id),
        ),
      );

    const totals = await recomputeAndPersistCommandTotals({
      tx,
      commandId: cmd.id,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      globalDiscountCents: cmd.globalDiscountCents,
      globalDiscountReason: cmd.globalDiscountReason,
      bumpVersion: true,
    });

    await appendCommandHistory({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      commandId: cmd.id,
      eventType: "item_removed",
      actorUserId: params.actor.userId,
      reason: parsed.data.reason,
      summary: `Item "${item.descriptionSnapshot}" removido da comanda.`,
      beforeSnapshot: {
        itemId: item.id,
        netAmountCents: item.netAmountCents,
        netTotalCents: cmd.netTotalCents,
      },
      afterSnapshot: {
        itemId: item.id,
        netTotalCents: totals.netTotalCents,
      },
    });
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "command.item_removed",
    targetType: "command_item",
    targetId: params.itemId,
    outcome: "succeeded",
    metadata: { commandId: params.commandId },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return getCommandDetail({
    actor: params.actor,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    commandId: params.commandId,
  });
}

export async function updateCommandGlobalDiscount(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<CommandDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:discount",
  });

  if (!uuidParamSchema.safeParse(params.commandId).success) {
    throw new DomainError("NOT_FOUND", "Comanda não encontrada.");
  }

  const parsed = updateGlobalDiscountSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Desconto global inválido.",
    );
  }

  if (
    parsed.data.globalDiscountCents > 0 &&
    (!parsed.data.reason || parsed.data.reason.length < 3)
  ) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Informe o motivo do desconto global (mínimo 3 caracteres).",
    );
  }

  const db = getDb();

  await db.transaction(async (tx) => {
    const cmd = await lockCommandRow({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      commandId: params.commandId,
      expectedVersion: parsed.data.expectedVersion,
    });
    assertMutableCommand(cmd.status);

    if (parsed.data.globalDiscountCents > 0) {
      const personId = await resolveCommandConsumerPersonIdTx({
        tx,
        organizationId: scope.organizationId,
        commandKind: cmd.commandKind,
        customerProfileId: cmd.customerProfileId,
        consumerProfessionalProfileId: cmd.consumerProfessionalProfileId,
      });
      const cond = personId
        ? await loadActivePersonCommercialConditionTx({
            tx,
            organizationId: scope.organizationId,
            personId,
          })
        : null;
      const [specialItem] = await tx
        .select({ id: commandItems.id })
        .from(commandItems)
        .where(
          and(
            eq(commandItems.organizationId, scope.organizationId),
            eq(commandItems.locationId, scope.locationId),
            eq(commandItems.commandId, cmd.id),
            eq(commandItems.status, "active"),
            ne(commandItems.commercialConditionMode, "none"),
          ),
        )
        .limit(1);
      if (cond || specialItem) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "Desconto global não pode ser acumulado sobre condição comercial especial automática.",
        );
      }
    }

    const totals = await recomputeAndPersistCommandTotals({
      tx,
      commandId: cmd.id,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      globalDiscountCents: parsed.data.globalDiscountCents,
      globalDiscountReason:
        parsed.data.globalDiscountCents > 0 ? parsed.data.reason : null,
      bumpVersion: true,
    });

    await appendCommandHistory({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      commandId: cmd.id,
      eventType: "global_discount_updated",
      actorUserId: params.actor.userId,
      reason: parsed.data.reason,
      summary:
        parsed.data.globalDiscountCents > 0
          ? `Desconto global definido em ${formatCurrencyCentsPtBr(parsed.data.globalDiscountCents)}.`
          : "Desconto global removido.",
      beforeSnapshot: {
        globalDiscountCents: cmd.globalDiscountCents,
        netTotalCents: cmd.netTotalCents,
      },
      afterSnapshot: {
        globalDiscountCents: totals.globalDiscountCents,
        netTotalCents: totals.netTotalCents,
      },
    });
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "command.global_discount_updated",
    targetType: "command",
    targetId: params.commandId,
    outcome: "succeeded",
    metadata: { globalDiscountCents: parsed.data.globalDiscountCents },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return getCommandDetail({
    actor: params.actor,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    commandId: params.commandId,
  });
}

export async function updateCommandNotes(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  input: unknown;
}): Promise<CommandDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:manage",
  });

  if (!uuidParamSchema.safeParse(params.commandId).success) {
    throw new DomainError("NOT_FOUND", "Comanda não encontrada.");
  }

  const parsed = updateCommandNotesSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Observações inválidas.",
    );
  }

  const db = getDb();
  await db.transaction(async (tx) => {
    const cmd = await lockCommandRow({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      commandId: params.commandId,
      expectedVersion: parsed.data.expectedVersion,
    });
    assertMutableCommand(cmd.status);

    await tx
      .update(commands)
      .set({
        notes: parsed.data.notes,
        version: cmd.version + 1,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(commands.organizationId, scope.organizationId),
          eq(commands.id, cmd.id),
        ),
      );
  });

  return getCommandDetail({
    actor: params.actor,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    commandId: params.commandId,
  });
}

export async function transitionCommandStatus(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<CommandDetailDTO> {
  if (!uuidParamSchema.safeParse(params.commandId).success) {
    throw new DomainError("NOT_FOUND", "Comanda não encontrada.");
  }

  const parsed = transitionCommandStatusSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Situação solicitada inválida.",
    );
  }

  const requiredPerm =
    parsed.data.status === "cancelled" ? "commands:cancel" : "commands:manage";

  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: requiredPerm,
  });

  if (
    parsed.data.status === "cancelled" &&
    (!parsed.data.reason || parsed.data.reason.length < 3)
  ) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Informe o motivo do cancelamento da comanda (mínimo 3 caracteres).",
    );
  }

  const db = getDb();

  await db.transaction(async (tx) => {
    const cmd = await lockCommandRow({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      commandId: params.commandId,
      expectedVersion: parsed.data.expectedVersion,
    });
    assertMutableCommand(cmd.status);

    if (cmd.status === parsed.data.status) {
      throw new DomainError(
        "VALIDATION_ERROR",
        `A comanda já está na situação "${COMMAND_STATUS_LABELS[cmd.status]}".`,
      );
    }

    const activeCountRows = await tx
      .select({ id: commandItems.id })
      .from(commandItems)
      .where(
        and(
          eq(commandItems.organizationId, scope.organizationId),
          eq(commandItems.locationId, scope.locationId),
          eq(commandItems.commandId, cmd.id),
          eq(commandItems.status, "active"),
        ),
      );

    if (
      parsed.data.status === "ready_for_payment" &&
      activeCountRows.length === 0
    ) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Inclua ao menos um serviço, produto ou gorjeta antes de marcar a comanda como pronta para receber.",
      );
    }

    const now = new Date();
    if (parsed.data.status === "cancelled") {
      // Preserva todos os itens para auditoria e libera o vínculo ativo do agendamento
      // SEM apagar nem cancelar agendamentos já realizados!
      await tx
        .update(commandItems)
        .set({
          appointmentLinkActive: false,
          updatedByUserId: params.actor.userId,
          updatedAt: now,
        })
        .where(
          and(
            eq(commandItems.organizationId, scope.organizationId),
            eq(commandItems.locationId, scope.locationId),
            eq(commandItems.commandId, cmd.id),
            eq(commandItems.appointmentLinkActive, true),
          ),
        );

      // Invalida lançamentos de pagamento pendentes (`staged`) desta comanda cancelada
      const stagedPays = await tx
        .update(commandPayments)
        .set({
          status: "voided",
          reversalReason: `Comanda cancelada: ${parsed.data.reason}`,
          reversedAt: now,
          reversedByUserId: params.actor.userId,
          updatedAt: now,
        })
        .where(
          and(
            eq(commandPayments.organizationId, scope.organizationId),
            eq(commandPayments.locationId, scope.locationId),
            eq(commandPayments.commandId, cmd.id),
            eq(commandPayments.status, "staged"),
          ),
        )
        .returning({ id: commandPayments.id });

      if (stagedPays.length > 0) {
        await tx
          .update(commandPaymentInstallments)
          .set({ status: "reversed", updatedAt: now })
          .where(
            and(
              eq(commandPaymentInstallments.organizationId, scope.organizationId),
              inArray(
                commandPaymentInstallments.commandPaymentId,
                stagedPays.map((p) => p.id),
              ),
            ),
          );
      }

      await tx
        .update(commands)
        .set({
          status: "cancelled",
          cancelledAt: now,
          cancelledByUserId: params.actor.userId,
          cancellationReason: parsed.data.reason,
          version: cmd.version + 1,
          updatedAt: now,
        })
        .where(
          and(
            eq(commands.organizationId, scope.organizationId),
            eq(commands.id, cmd.id),
          ),
        );

      await appendCommandHistory({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        commandId: cmd.id,
        eventType: "cancelled",
        actorUserId: params.actor.userId,
        reason: parsed.data.reason,
        summary: `Comanda #${cmd.commandNumber} cancelada. Agendamentos vinculados permanecem preservados na agenda.`,
        beforeSnapshot: { status: cmd.status },
        afterSnapshot: { status: "cancelled" },
      });
    } else if (parsed.data.status === "ready_for_payment") {
      await tx
        .update(commands)
        .set({
          status: "ready_for_payment",
          readyAt: now,
          version: cmd.version + 1,
          updatedAt: now,
        })
        .where(
          and(
            eq(commands.organizationId, scope.organizationId),
            eq(commands.id, cmd.id),
          ),
        );

      await appendCommandHistory({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        commandId: cmd.id,
        eventType: "marked_ready",
        actorUserId: params.actor.userId,
        summary: `Comanda #${cmd.commandNumber} marcada como pronta para receber (pagamento ainda pendente).`,
        beforeSnapshot: { status: cmd.status },
        afterSnapshot: {
          status: "ready_for_payment",
          netTotalCents: cmd.netTotalCents,
        },
      });
    } else {
      await tx
        .update(commands)
        .set({
          status: "open",
          readyAt: null,
          version: cmd.version + 1,
          updatedAt: now,
        })
        .where(
          and(
            eq(commands.organizationId, scope.organizationId),
            eq(commands.id, cmd.id),
          ),
        );

      await appendCommandHistory({
        tx,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        commandId: cmd.id,
        eventType: "reopened",
        actorUserId: params.actor.userId,
        reason: parsed.data.reason,
        summary: `Comanda #${cmd.commandNumber} reaberta para ajustes.`,
        beforeSnapshot: { status: cmd.status },
        afterSnapshot: { status: "open" },
      });
    }
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action:
      parsed.data.status === "cancelled"
        ? "command.cancelled"
        : "command.status_changed",
    targetType: "command",
    targetId: params.commandId,
    outcome: "succeeded",
    metadata: { status: parsed.data.status },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return getCommandDetail({
    actor: params.actor,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    commandId: params.commandId,
  });
}

export async function revalidateCommandCommercialConditions(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
  expectedVersion: number;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<CommandDetailDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:manage",
  });

  if (!uuidParamSchema.safeParse(params.commandId).success) {
    throw new DomainError("NOT_FOUND", "Comanda não encontrada.");
  }

  const db = getDb();
  const todayIso = getTodayIsoInTimeZone(scope.locationTimezone);
  let updatedCount = 0;

  await db.transaction(async (tx) => {
    const cmd = await lockCommandRow({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      commandId: params.commandId,
      expectedVersion: params.expectedVersion,
    });
    assertMutableCommand(cmd.status);

    const inspection = await inspectCommandCommercialConditionsTx({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      command: {
        id: cmd.id,
        commandKind: cmd.commandKind,
        customerProfileId: cmd.customerProfileId,
        consumerProfessionalProfileId: cmd.consumerProfessionalProfileId,
        globalDiscountCents: cmd.globalDiscountCents,
        isLegacyImport: cmd.isLegacyImport,
      },
      evaluatedDateIso: todayIso,
    });

    if (inspection.blockedReason) {
      throw new DomainError("VALIDATION_ERROR", inspection.blockedReason);
    }

    if (inspection.driftedItems.length === 0) {
      return;
    }

    const now = new Date();
    for (const drift of inspection.driftedItems) {
      const ev = drift.evaluated;
      await tx
        .update(commandItems)
        .set({
          catalogUnitPriceCents: ev.catalogUnitPriceCents,
          unitPriceCents: ev.catalogUnitPriceCents,
          priceOverrideReason: null,
          grossAmountCents: ev.catalogGrossCents,
          discountCents: ev.commercialDiscountCents,
          discountReason: ev.discountReason,
          netAmountCents: ev.finalChargeCents,
          ...buildCommandItemCommercialColumns(ev),
          updatedByUserId: params.actor.userId,
          updatedAt: now,
        })
        .where(
          and(
            eq(commandItems.organizationId, scope.organizationId),
            eq(commandItems.id, drift.itemId),
          ),
        );
      updatedCount += 1;
    }

    const totals = await recomputeAndPersistCommandTotals({
      tx,
      commandId: cmd.id,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      globalDiscountCents: cmd.globalDiscountCents,
      globalDiscountReason: cmd.globalDiscountReason,
      bumpVersion: true,
    });

    await appendCommandHistory({
      tx,
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      commandId: cmd.id,
      eventType: "item_updated",
      actorUserId: params.actor.userId,
      summary: `Condições comerciais revalidadas em ${updatedCount} serviço(s). Novo total líquido: ${formatCurrencyCentsPtBr(totals.netTotalCents)}.`,
      beforeSnapshot: { netTotalCents: cmd.netTotalCents },
      afterSnapshot: {
        revalidatedItemsCount: updatedCount,
        netTotalCents: totals.netTotalCents,
      },
    });
  });

  if (updatedCount > 0) {
    await recordAuditEvent({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      actorUserId: params.actor.userId,
      action: "command.commercial_conditions_revalidated",
      targetType: "command",
      targetId: params.commandId,
      outcome: "succeeded",
      metadata: { updatedItemsCount: updatedCount },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });
  }

  return getCommandDetail({
    actor: params.actor,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    commandId: params.commandId,
  });
}

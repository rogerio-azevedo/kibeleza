import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import {
  appointments,
  commandItems,
  commandPayments,
  commands,
  customerProfiles,
  fiscalDocumentItems,
  fiscalDocuments,
  fiscalEvents,
  fiscalJobs,
  fiscalProductProfiles,
  fiscalServiceProfiles,
  persons,
  products,
  packageSessionValueSnapshots,
} from "@/db/schema";
import { isMirrorFiscalAppointment } from "@/modules/commands/legacy-cutover";
import type { CommandClosedHookPayload } from "@/modules/finance/hooks";
import { resolveUnambiguousIssuerForLocationTx } from "./issuers-service";
import {
  emitFiscalNotificationsTx,
  resolveUnitBasePath,
} from "./notifications";
import {
  planFiscalDocumentsForCommand,
  type SnapshotProductProfileInput,
} from "./snapshot-planner";

/**
 * Executado DENTRO da transação atômica de `closeCommandCheckout` (04C).
 *
 * Regras absolutas:
 * - NUNCA faz chamada HTTP/SOAP/rede externa dentro da transação.
 * - Se a unidade não tiver emissor ativo habilitado (OFF por padrão), retorna sem erro e sem efeito.
 * - Persiste snapshots imutáveis (`fiscal_documents` + `fiscal_document_items`) e jobs de outbox
 *   (`fiscal_jobs`) atomicamente com o fechamento comercial.
 * - Idempotente via chaves únicas determinísticas (`onConflictDoNothing`), garantindo que retry
 *   de checkout nunca crie segundo documento ou job nem duplique efeitos financeiros/estoque.
 */
export async function enqueueFiscalDocumentsOnCommandCloseTx(
  payload: CommandClosedHookPayload,
): Promise<{ enqueuedDocumentIds: string[] }> {
  const { tx, organizationId, locationId, commandId, actorUserId, closedAt } =
    payload;

  const [cmd] = await tx
    .select()
    .from(commands)
    .where(
      and(
        eq(commands.organizationId, organizationId),
        eq(commands.locationId, locationId),
        eq(commands.id, commandId),
      ),
    )
    .limit(1);

  if (
    !cmd ||
    cmd.isLegacyImport ||
    cmd.legacyCommandCode !== null ||
    cmd.commandKind !== "customer" ||
    !cmd.customerProfileId
  ) {
    return { enqueuedDocumentIds: [] };
  }

  const linked = await tx.select({isLegacyImport:appointments.isLegacyImport,startsAt:appointments.startsAt,timezone:appointments.timezone})
    .from(commandItems).innerJoin(appointments,and(eq(appointments.organizationId,commandItems.organizationId),eq(appointments.id,commandItems.appointmentId)))
    .where(and(eq(commandItems.organizationId,organizationId),eq(commandItems.commandId,commandId)));
  if(linked.some(isMirrorFiscalAppointment))return {enqueuedDocumentIds:[]};

  const [serviceIssuer, merchandiseIssuer] = await Promise.all([
    resolveUnambiguousIssuerForLocationTx({
      tx,
      organizationId,
      locationId,
      operationKind: "services",
    }),
    resolveUnambiguousIssuerForLocationTx({
      tx,
      organizationId,
      locationId,
      operationKind: "merchandise",
    }),
  ]);

  if (!serviceIssuer && !merchandiseIssuer) {
    return { enqueuedDocumentIds: [] };
  }

  const allActiveItems = await tx
    .select()
    .from(commandItems)
    .where(
      and(
        eq(commandItems.organizationId, organizationId),
        eq(commandItems.locationId, locationId),
        eq(commandItems.commandId, commandId),
        eq(commandItems.status, "active"),
      ),
    );

  const covered=await tx.select({id:packageSessionValueSnapshots.commandItemId}).from(packageSessionValueSnapshots).where(and(eq(packageSessionValueSnapshots.organizationId,organizationId),eq(packageSessionValueSnapshots.locationId,locationId),eq(packageSessionValueSnapshots.commandId,commandId)));
  const coveredSet=new Set(covered.map(x=>x.id));
  const activeItems=allActiveItems.filter(i=>!coveredSet.has(i.id));
  if (activeItems.length === 0) return { enqueuedDocumentIds: [] };
  // Plano 04K: itens com "Somente comissão" (parcela do salão = 0) exigem homologação fiscal específica antes de emissão automática.
  if (activeItems.some((i) => i.commercialCommissionOnlySnapshot)) {
    return { enqueuedDocumentIds: [] };
  }

  const confirmedPayments = await tx
    .select()
    .from(commandPayments)
    .where(
      and(
        eq(commandPayments.organizationId, organizationId),
        eq(commandPayments.commandId, commandId),
        eq(commandPayments.status, "confirmed"),
      ),
    );

  const [customerRow] = await tx
    .select({
      customerProfileId: customerProfiles.id,
      fullName: persons.fullName,
      cpf: persons.cpf,
      email: persons.email,
      phoneE164: persons.phoneE164,
      address: persons.address,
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
        eq(customerProfiles.organizationId, organizationId),
        eq(customerProfiles.id, cmd.customerProfileId),
      ),
    )
    .limit(1);

  if (!customerRow) return { enqueuedDocumentIds: [] };

  // Carrega perfis fiscais de serviço do emissor de serviços
  const serviceProfiles = serviceIssuer
    ? await tx
        .select()
        .from(fiscalServiceProfiles)
        .where(
          and(
            eq(fiscalServiceProfiles.organizationId, organizationId),
            eq(fiscalServiceProfiles.issuerId, serviceIssuer.id),
            eq(fiscalServiceProfiles.status, "active"),
          ),
        )
    : [];

  // Carrega perfis fiscais dos produtos vendidos na comanda
  const soldProductIds = Array.from(
    new Set(
      activeItems
        .filter((i) => i.itemType === "product" && i.productId)
        .map((i) => i.productId!),
    ),
  );
  const productProfilesMap = new Map<string, SnapshotProductProfileInput>();
  if (soldProductIds.length > 0) {
    const prodProfileRows = await tx
      .select({
        profile: fiscalProductProfiles,
        sku: products.sku,
      })
      .from(fiscalProductProfiles)
      .innerJoin(
        products,
        and(
          eq(products.id, fiscalProductProfiles.productId),
          eq(products.organizationId, fiscalProductProfiles.organizationId),
        ),
      )
      .where(
        and(
          eq(fiscalProductProfiles.organizationId, organizationId),
          inArray(fiscalProductProfiles.productId, soldProductIds),
          eq(fiscalProductProfiles.status, "active"),
        ),
      );
    for (const r of prodProfileRows) {
      productProfilesMap.set(r.profile.productId, {
        productId: r.profile.productId,
        sku: r.sku,
        ncm: r.profile.ncm,
        cest: r.profile.cest,
        gtin: r.profile.gtin,
        origin: r.profile.origin,
        commercialUnit: r.profile.commercialUnit,
        cfopInternal: r.profile.cfopInternal,
        cfopInterstate: r.profile.cfopInterstate,
        csosn: r.profile.csosn,
        icmsCst: r.profile.icmsCst,
        pisCst: r.profile.pisCst,
        cofinsCst: r.profile.cofinsCst,
        catalogVersion: r.profile.catalogVersion,
      });
    }
  }

  const plans = planFiscalDocumentsForCommand({
    commandId: cmd.id,
    commandNumber: cmd.commandNumber,
    locationId,
    closedAtIso: closedAt.toISOString(),
    globalDiscountCents: cmd.globalDiscountCents,
    items: activeItems.map((it) => ({
      commandItemId: it.id,
      itemType: it.itemType,
      serviceId: it.serviceId,
      productId: it.productId,
      description: it.descriptionSnapshot,
      quantity: it.quantity,
      unitPriceCents: it.unitPriceCents,
      grossAmountCents: it.grossAmountCents,
      discountCents: it.discountCents,
      netAmountCents: it.netAmountCents,
      servicePerformed: it.servicePerformed,
    })),
    payments: confirmedPayments.map((p) => ({
      methodType: p.methodTypeSnapshot,
      methodName: p.methodNameSnapshot,
      appliedAmountCents: p.appliedAmountCents,
      tenderedAmountCents: p.tenderedAmountCents,
      changeCents: p.changeCents,
      installmentsCount: p.installmentsCount,
      cardBrand: p.cardBrand,
    })),
    customer: customerRow,
    serviceIssuer,
    merchandiseIssuer,
    serviceProfiles,
    productProfiles: productProfilesMap,
  });

  if (plans.length === 0) return { enqueuedDocumentIds: [] };

  const enqueuedDocumentIds: string[] = [];
  const unitBase = await resolveUnitBasePath({ tx, organizationId, locationId });

  for (const plan of plans) {
    const hasPreError = plan.preValidationError !== null;

    const [insertedDoc] = await tx
      .insert(fiscalDocuments)
      .values({
        organizationId,
        locationId,
        commandId: cmd.id,
        issuerId: plan.issuerId,
        documentType: plan.documentType,
        environment: plan.environment,
        providerMode: plan.providerMode,
        layoutVersion: plan.layoutVersion,
        fiscalGroupKey: plan.fiscalGroupKey,
        idempotencyKey: plan.idempotencyKey,
        processingStatus: hasPreError ? "completed" : "queued",
        officialStatus: hasPreError ? "rejected_fixable" : "pending",
        series: plan.series,
        rejectionCode: plan.preValidationError?.code ?? null,
        rejectionMessage: plan.preValidationError?.message ?? null,
        pdfStatus: "pending",
        grossCents: plan.grossCents,
        discountCents: plan.discountCents,
        netCents: plan.netCents,
        taxTotalCents: plan.taxTotalCents,
        issuerSnapshot: plan.issuerSnapshot,
        recipientSnapshot: plan.recipientSnapshot,
        paymentsSnapshot: plan.paymentsSnapshot,
        taxSummarySnapshot: plan.taxSummarySnapshot,
        commandSnapshot: plan.commandSnapshot,
        isSimulation: plan.isSimulation,
        version: 1,
        createdByUserId: actorUserId,
      })
      .onConflictDoNothing()
      .returning({ id: fiscalDocuments.id });

    // Se já existia pela idempotencyKey (retry do checkout), não duplica itens nem job!
    if (!insertedDoc) continue;

    await tx.insert(fiscalDocumentItems).values(
      plan.items.map((item) => ({
        organizationId,
        fiscalDocumentId: insertedDoc.id,
        commandItemId: item.commandItemId,
        lineNumber: item.lineNumber,
        itemKind: item.itemKind,
        description: item.description,
        quantityMilli: item.quantityMilli,
        unit: item.unit,
        unitPriceCents: item.unitPriceCents,
        grossCents: item.grossCents,
        itemDiscountCents: item.itemDiscountCents,
        globalDiscountShareCents: item.globalDiscountShareCents,
        netCents: item.netCents,
        fiscalClassificationSnapshot: item.fiscalClassificationSnapshot,
      })),
    );

    if (hasPreError) {
      await tx.insert(fiscalEvents).values({
        organizationId,
        locationId,
        fiscalDocumentId: insertedDoc.id,
        eventType: "pre_validation_rejected",
        actorUserId,
        summary: `Pendência cadastral antes do envio (${plan.preValidationError!.code}): ${plan.preValidationError!.message}`,
        metadata: { code: plan.preValidationError!.code },
      });

      await emitFiscalNotificationsTx({
        tx,
        organizationId,
        locationId,
        commandId: cmd.id,
        fiscalDocumentId: insertedDoc.id,
        dedupeKey: `${insertedDoc.id}:pre_rejected`,
        severity: "destructive",
        title: `Emissão pendente na Comanda #${cmd.commandNumber}`,
        message: plan.preValidationError!.message,
        actionHref: `${unitBase}/fiscal`,
        actionLabel: "Ver pendências",
        actorUserId,
      });
    } else {
      await tx.insert(fiscalEvents).values({
        organizationId,
        locationId,
        fiscalDocumentId: insertedDoc.id,
        eventType: "enqueued_from_checkout",
        actorUserId,
        summary: `Documento ${plan.documentType.toUpperCase()} enfileirado atomicamente no fechamento da Comanda #${cmd.commandNumber}.`,
        metadata: {
          documentType: plan.documentType,
          environment: plan.environment,
          isSimulation: plan.isSimulation,
        },
      });

      await tx
        .insert(fiscalJobs)
        .values({
          organizationId,
          locationId,
          fiscalDocumentId: insertedDoc.id,
          commandId: cmd.id,
          jobType: "emit",
          status: "queued",
          idempotencyKey: `job:${insertedDoc.id}:emit:v1`,
          attempts: 0,
          maxAttempts: 5,
          availableAt: closedAt,
        })
        .onConflictDoNothing();

      enqueuedDocumentIds.push(insertedDoc.id);
    }
  }

  if (enqueuedDocumentIds.length > 0) {
    await emitFiscalNotificationsTx({
      tx,
      organizationId,
      locationId,
      commandId: cmd.id,
      fiscalDocumentId: null,
      dedupeKey: `cmd:${cmd.id}:enqueued`,
      severity: "info",
      title: `Comanda #${cmd.commandNumber} fechada`,
      message: `Emissão de ${plans.length} documento(s) fiscal(is) solicitada na fila durável. Acompanhe o retorno em tempo real.`,
      actionHref: `${unitBase}/comandas/${cmd.id}`,
      actionLabel: "Acompanhar comanda",
      actorUserId,
    });
  }

  return { enqueuedDocumentIds };
}

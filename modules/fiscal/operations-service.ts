import "server-only";
import { metric } from "@vercel/functions";
import { and, desc, eq, gte, inArray, lte } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import {
  commands,
  customerProfiles,
  fiscalArtifacts,
  fiscalDocumentItems,
  fiscalDocuments,
  fiscalEvents,
  fiscalIssuers,
  fiscalJobs,
  fiscalNotifications,
  fiscalProductProfiles,
  fiscalServiceProfiles,
  locations,
  persons,
  products,
} from "@/db/schema";
import type {
  FiscalArtifactKind,
  FiscalDocumentType,
  FiscalOfficialStatus,
  FiscalProcessingStatus,
} from "@/db/schema/fiscal";
import { DomainError } from "@/lib/errors";
import { recordAuditEvent } from "@/modules/audit/service";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { requireLocationAccess } from "@/modules/authorization/service";
import { maskCnpj } from "./certificate-parser";
import type {
  FiscalArtifactSummaryDTO,
  FiscalDocumentSummaryDTO,
  FiscalNotificationDTO,
} from "./schemas";
import {
  dispatchFiscalJobsBestEffort,
  processPendingFiscalJobsBatch,
} from "./worker";

const uuidSchema = z.string().uuid();

export const cancelFiscalDocumentSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(
      15,
      "Informe uma justificativa formal com pelo menos 15 caracteres (exigência SEFAZ / NFS-e).",
    )
    .max(255, "Justificativa deve ter no máximo 255 caracteres."),
});

export const ackNotificationsSchema = z.object({
  notificationIds: z.array(z.string().uuid()).min(1).max(100),
  markToastDisplayed: z.boolean().optional().default(true),
  markRead: z.boolean().optional().default(false),
});

export type FiscalWorkerHealthDTO = {
  queuedCount: number;
  processingCount: number;
  reconciliationCount: number;
  manualReviewCount: number;
  deadLetterCount: number;
  authorizedCount: number;
  rejectedCount: number;
  avgLatencyMs: number | null;
};

export type CommandFiscalStatusDTO = {
  documents: FiscalDocumentSummaryDTO[];
  hasPending: boolean;
  canViewFiscalCenter: boolean;
  canReprocess: boolean;
  canCancel: boolean;
};

async function hydrateDocumentSummaries(params: {
  organizationId: string;
  docRows: Array<{
    doc: typeof fiscalDocuments.$inferSelect;
    commandNumber: number;
    locationName: string;
    issuerLegalName: string;
    issuerCnpj: string;
  }>;
}): Promise<FiscalDocumentSummaryDTO[]> {
  if (params.docRows.length === 0) return [];
  const db = getDb();
  const docIds = params.docRows.map((r) => r.doc.id);

  const artRows = await db
    .select({
      id: fiscalArtifacts.id,
      fiscalDocumentId: fiscalArtifacts.fiscalDocumentId,
      artifactKind: fiscalArtifacts.artifactKind,
      contentType: fiscalArtifacts.contentType,
      filename: fiscalArtifacts.filename,
      sha256Hash: fiscalArtifacts.sha256Hash,
      byteSize: fiscalArtifacts.byteSize,
      isSimulation: fiscalArtifacts.isSimulation,
      createdAt: fiscalArtifacts.createdAt,
    })
    .from(fiscalArtifacts)
    .where(
      and(
        eq(fiscalArtifacts.organizationId, params.organizationId),
        inArray(fiscalArtifacts.fiscalDocumentId, docIds),
      ),
    );

  const artsByDoc = new Map<string, FiscalArtifactSummaryDTO[]>();
  for (const a of artRows) {
    const arr = artsByDoc.get(a.fiscalDocumentId) ?? [];
    arr.push({
      id: a.id,
      artifactKind: a.artifactKind,
      contentType: a.contentType,
      filename: a.filename,
      sha256Hash: a.sha256Hash,
      byteSize: a.byteSize,
      isSimulation: a.isSimulation,
      createdAt: a.createdAt.toISOString(),
    });
    artsByDoc.set(a.fiscalDocumentId, arr);
  }

  return params.docRows.map(({ doc, commandNumber, locationName, issuerLegalName, issuerCnpj }) => ({
    id: doc.id,
    commandId: doc.commandId,
    commandNumber,
    locationId: doc.locationId,
    locationName,
    issuerId: doc.issuerId,
    issuerLegalName,
    issuerCnpjMasked: maskCnpj(issuerCnpj),
    documentType: doc.documentType,
    environment: doc.environment,
    providerMode: doc.providerMode,
    layoutVersion: doc.layoutVersion,
    processingStatus: doc.processingStatus,
    officialStatus: doc.officialStatus,
    series: doc.series,
    documentNumber: doc.documentNumber,
    dpsNumber: doc.dpsNumber,
    accessKey: doc.accessKey,
    protocolNumber: doc.protocolNumber,
    verificationCode: doc.verificationCode,
    rejectionCode: doc.rejectionCode,
    rejectionMessage: doc.rejectionMessage,
    cancellationReason: doc.cancellationReason,
    cancellationProtocol: doc.cancellationProtocol,
    pdfStatus: doc.pdfStatus,
    grossCents: doc.grossCents,
    discountCents: doc.discountCents,
    netCents: doc.netCents,
    taxTotalCents: doc.taxTotalCents,
    qrCodeUrl: doc.qrCodeUrl,
    isSimulation: doc.isSimulation,
    authorizedAt: doc.authorizedAt ? doc.authorizedAt.toISOString() : null,
    cancelledAt: doc.cancelledAt ? doc.cancelledAt.toISOString() : null,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
    artifacts: artsByDoc.get(doc.id) ?? [],
  }));
}

export async function listFiscalDocumentsForLocation(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  documentType?: FiscalDocumentType | "all";
  officialStatus?: FiscalOfficialStatus | "all";
  processingStatus?: FiscalProcessingStatus | "all";
  issuerId?: string;
  commandNumber?: number;
  dateFrom?: string;
  dateTo?: string;
  pendingOnly?: boolean;
  search?: string;
  limit?: number;
}): Promise<{
  documents: FiscalDocumentSummaryDTO[];
  health: FiscalWorkerHealthDTO;
}> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "fiscal:view",
  });

  const db = getDb();
  const conditions = [
    eq(fiscalDocuments.organizationId, scope.organizationId),
    eq(fiscalDocuments.locationId, scope.locationId),
  ];

  if (params.documentType && params.documentType !== "all") {
    conditions.push(eq(fiscalDocuments.documentType, params.documentType));
  }
  if (params.officialStatus && params.officialStatus !== "all") {
    conditions.push(eq(fiscalDocuments.officialStatus, params.officialStatus));
  }
  if (params.processingStatus && params.processingStatus !== "all") {
    conditions.push(
      eq(fiscalDocuments.processingStatus, params.processingStatus),
    );
  }
  if (params.issuerId && uuidSchema.safeParse(params.issuerId).success) {
    conditions.push(eq(fiscalDocuments.issuerId, params.issuerId));
  }
  if (params.dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(params.dateFrom)) {
    conditions.push(
      gte(fiscalDocuments.createdAt, new Date(`${params.dateFrom}T00:00:00.000Z`)),
    );
  }
  if (params.dateTo && /^\d{4}-\d{2}-\d{2}$/.test(params.dateTo)) {
    conditions.push(
      lte(fiscalDocuments.createdAt, new Date(`${params.dateTo}T23:59:59.999Z`)),
    );
  }

  const rows = await db
    .select({
      doc: fiscalDocuments,
      commandNumber: commands.commandNumber,
      locationName: locations.name,
      issuerLegalName: fiscalIssuers.legalName,
      issuerCnpj: fiscalIssuers.cnpj,
    })
    .from(fiscalDocuments)
    .innerJoin(
      commands,
      and(
        eq(commands.id, fiscalDocuments.commandId),
        eq(commands.organizationId, fiscalDocuments.organizationId),
      ),
    )
    .innerJoin(
      locations,
      and(
        eq(locations.id, fiscalDocuments.locationId),
        eq(locations.organizationId, fiscalDocuments.organizationId),
      ),
    )
    .innerJoin(
      fiscalIssuers,
      and(
        eq(fiscalIssuers.id, fiscalDocuments.issuerId),
        eq(fiscalIssuers.organizationId, fiscalDocuments.organizationId),
      ),
    )
    .where(and(...conditions))
    .orderBy(desc(fiscalDocuments.createdAt))
    .limit(Math.min(200, Math.max(10, params.limit ?? 100)));

  let filtered = rows;
  if (params.commandNumber && Number.isInteger(params.commandNumber)) {
    filtered = filtered.filter((r) => r.commandNumber === params.commandNumber);
  }
  if (params.pendingOnly) {
    filtered = filtered.filter(
      (r) =>
        r.doc.officialStatus === "rejected_fixable" ||
        r.doc.officialStatus === "pending" ||
        r.doc.processingStatus === "reconciliation_required" ||
        r.doc.processingStatus === "manual_review" ||
        r.doc.processingStatus === "retry_scheduled" ||
        r.doc.pdfStatus === "failed",
    );
  }
  if (params.search && params.search.trim().length > 0) {
    const q = params.search.trim().toLowerCase();
    filtered = filtered.filter(
      (r) =>
        String(r.commandNumber).includes(q) ||
        String(r.doc.documentNumber ?? "").includes(q) ||
        (r.doc.accessKey ?? "").toLowerCase().includes(q) ||
        (r.doc.rejectionMessage ?? "").toLowerCase().includes(q) ||
        (r.doc.rejectionCode ?? "").toLowerCase().includes(q) ||
        r.issuerLegalName.toLowerCase().includes(q),
    );
  }

  const [documents, jobRows, allUnitDocs] = await Promise.all([
    hydrateDocumentSummaries({
      organizationId: scope.organizationId,
      docRows: filtered,
    }),
    db
      .select({
        status: fiscalJobs.status,
        latencyMs: fiscalJobs.latencyMs,
      })
      .from(fiscalJobs)
      .where(
        and(
          eq(fiscalJobs.organizationId, scope.organizationId),
          eq(fiscalJobs.locationId, scope.locationId),
        ),
      ),
    db
      .select({
        officialStatus: fiscalDocuments.officialStatus,
        processingStatus: fiscalDocuments.processingStatus,
      })
      .from(fiscalDocuments)
      .where(
        and(
          eq(fiscalDocuments.organizationId, scope.organizationId),
          eq(fiscalDocuments.locationId, scope.locationId),
        ),
      ),
  ]);

  const latencies = jobRows
    .map((j) => j.latencyMs)
    .filter((v): v is number => typeof v === "number" && v >= 0);
  const avgLatencyMs =
    latencies.length > 0
      ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
      : null;

  const health: FiscalWorkerHealthDTO = {
    queuedCount: jobRows.filter(
      (j) => j.status === "queued" || j.status === "retry_scheduled",
    ).length,
    processingCount: jobRows.filter((j) => j.status === "claimed").length,
    reconciliationCount: allUnitDocs.filter(
      (d) => d.processingStatus === "reconciliation_required",
    ).length,
    manualReviewCount: allUnitDocs.filter(
      (d) => d.processingStatus === "manual_review",
    ).length,
    deadLetterCount: jobRows.filter((j) => j.status === "dead_letter").length,
    authorizedCount: allUnitDocs.filter((d) => d.officialStatus === "authorized")
      .length,
    rejectedCount: allUnitDocs.filter(
      (d) =>
        d.officialStatus === "rejected_fixable" ||
        d.officialStatus === "rejected_final",
    ).length,
    avgLatencyMs,
  };

  return { documents, health };
}

/**
 * Status fiscal de uma comanda específica — visível tanto para quem tem `commands:view`
 * (ex.: recepção acompanhando sua comanda) quanto para quem tem `fiscal:view`,
 * sem jamais expor segredos ou documentos de outras unidades.
 */
export async function getCommandFiscalStatus(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  commandId: string;
}): Promise<CommandFiscalStatusDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "commands:view",
  });

  if (!uuidSchema.safeParse(params.commandId).success) {
    return {
      documents: [],
      hasPending: false,
      canViewFiscalCenter: scope.permissions.includes("fiscal:view"),
      canReprocess: scope.permissions.includes("fiscal:reprocess"),
      canCancel: scope.permissions.includes("fiscal:cancel"),
    };
  }

  const db = getDb();
  const rows = await db
    .select({
      doc: fiscalDocuments,
      commandNumber: commands.commandNumber,
      locationName: locations.name,
      issuerLegalName: fiscalIssuers.legalName,
      issuerCnpj: fiscalIssuers.cnpj,
    })
    .from(fiscalDocuments)
    .innerJoin(
      commands,
      and(
        eq(commands.id, fiscalDocuments.commandId),
        eq(commands.organizationId, fiscalDocuments.organizationId),
      ),
    )
    .innerJoin(
      locations,
      and(
        eq(locations.id, fiscalDocuments.locationId),
        eq(locations.organizationId, fiscalDocuments.organizationId),
      ),
    )
    .innerJoin(
      fiscalIssuers,
      and(
        eq(fiscalIssuers.id, fiscalDocuments.issuerId),
        eq(fiscalIssuers.organizationId, fiscalDocuments.organizationId),
      ),
    )
    .where(
      and(
        eq(fiscalDocuments.organizationId, scope.organizationId),
        eq(fiscalDocuments.locationId, scope.locationId),
        eq(fiscalDocuments.commandId, params.commandId),
      ),
    )
    .orderBy(desc(fiscalDocuments.createdAt));

  const documents = await hydrateDocumentSummaries({
    organizationId: scope.organizationId,
    docRows: rows,
  });

  // Se o perfil NÃO tem `fiscal:view`, omite código técnico interno de rejeição mas preserva mensagem tratável
  const canViewFiscal = scope.permissions.includes("fiscal:view");
  const sanitizedDocs = canViewFiscal
    ? documents
    : documents.map((d) => ({
        ...d,
        rejectionCode: d.rejectionCode ? "PENDENCIA" : null,
      }));

  const hasPending = sanitizedDocs.some(
    (d) =>
      ["queued", "processing", "awaiting_authority", "retry_scheduled", "reconciliation_required"].includes(
        d.processingStatus,
      ) ||
      (d.officialStatus === "authorized" && d.pdfStatus === "pending"),
  );

  return {
    documents: sanitizedDocs,
    hasPending,
    canViewFiscalCenter: canViewFiscal,
    canReprocess: scope.permissions.includes("fiscal:reprocess"),
    canCancel: scope.permissions.includes("fiscal:cancel"),
  };
}

/**
 * Reprocessa SOMENTE um documento fiscal elegível (`rejected_fixable` ou `manual_review`),
 * atualizando snapshots cadastrais corrigidos (perfis fiscais, cliente, emissor) e enfileirando
 * um novo job idempotente — JAMAIS duplica venda, estoque, caixa ou comissões!
 */
export async function reprocessFiscalDocument(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  documentId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ documentId: string; jobId: string }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "fiscal:reprocess",
  });

  if (!uuidSchema.safeParse(params.documentId).success) {
    throw new DomainError("NOT_FOUND", "Documento fiscal não encontrado.");
  }

  const db = getDb();
  const result = await db.transaction(async (tx) => {
    const [doc] = await tx
      .select()
      .from(fiscalDocuments)
      .where(
        and(
          eq(fiscalDocuments.organizationId, scope.organizationId),
          eq(fiscalDocuments.locationId, scope.locationId),
          eq(fiscalDocuments.id, params.documentId),
        ),
      )
      .limit(1);

    if (!doc) {
      throw new DomainError(
        "NOT_FOUND",
        "Documento fiscal não encontrado nesta unidade.",
      );
    }

    if (
      doc.officialStatus === "authorized" ||
      doc.officialStatus === "cancelled" ||
      doc.officialStatus === "cancellation_requested"
    ) {
      throw new DomainError(
        "CONFLICT",
        "Documentos autorizados ou cancelados não podem ser reprocessados.",
      );
    }

    if (
      doc.officialStatus !== "rejected_fixable" &&
      doc.processingStatus !== "manual_review" &&
      doc.processingStatus !== "failed"
    ) {
      throw new DomainError(
        "CONFLICT",
        "Este documento não está em estado elegível para reprocessamento manual.",
      );
    }

    // Se já houve envio com chave reservada e status de conciliação/revisão, concilia primeiro!
    if (
      doc.accessKey &&
      doc.processingStatus === "manual_review" &&
      doc.officialStatus === "pending"
    ) {
      const nextVersion = doc.version + 1;
      await tx
        .update(fiscalDocuments)
        .set({
          processingStatus: "reconciliation_required",
          version: nextVersion,
          updatedAt: new Date(),
        })
        .where(eq(fiscalDocuments.id, doc.id));

      const [reconcileJob] = await tx
        .insert(fiscalJobs)
        .values({
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          fiscalDocumentId: doc.id,
          commandId: doc.commandId,
          jobType: "reconcile",
          status: "queued",
          idempotencyKey: `job:${doc.id}:reconcile:manual:v${nextVersion}`,
          attempts: 0,
          maxAttempts: 5,
          availableAt: new Date(),
        })
        .returning({ id: fiscalJobs.id });

      await tx.insert(fiscalEvents).values({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        fiscalDocumentId: doc.id,
        eventType: "manual_reconcile_requested",
        actorUserId: params.actor.userId,
        summary:
          "Conciliação priorizada antes de reenvio porque já existe chave/DPS reservada.",
      });

      return { documentId: doc.id, commandId: doc.commandId, jobId: reconcileJob!.id };
    }

    // Atualiza snapshot do emissor, destinatário e classificações fiscais dos itens a partir dos cadastros corrigidos
    const [issuer] = await tx
      .select()
      .from(fiscalIssuers)
      .where(
        and(
          eq(fiscalIssuers.organizationId, scope.organizationId),
          eq(fiscalIssuers.id, doc.issuerId),
        ),
      )
      .limit(1);

    const [cmd] = await tx
      .select({ customerProfileId: commands.customerProfileId })
      .from(commands)
      .where(
        and(
          eq(commands.organizationId, scope.organizationId),
          eq(commands.id, doc.commandId),
        ),
      )
      .limit(1);

    let updatedRecipientSnapshot = doc.recipientSnapshot;
    if (cmd && cmd.customerProfileId) {
      const [cust] = await tx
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
            eq(customerProfiles.organizationId, scope.organizationId),
            eq(customerProfiles.id, cmd.customerProfileId),
          ),
        )
        .limit(1);
      if (cust) {
        updatedRecipientSnapshot = {
          customerProfileId: cust.customerProfileId,
          name: cust.fullName,
          cpf: cust.cpf,
          email: cust.email,
          phone: cust.phoneE164,
          address: cust.address ?? null,
        };
      }
    }

    const updatedIssuerSnapshot = issuer
      ? {
          id: issuer.id,
          cnpj: issuer.cnpj,
          legalName: issuer.legalName,
          tradeName: issuer.tradeName,
          email: issuer.email,
          phone: issuer.phone,
          postalCode: issuer.postalCode,
          street: issuer.street,
          number: issuer.number,
          complement: issuer.complement,
          neighborhood: issuer.neighborhood,
          city: issuer.city,
          uf: issuer.uf,
          ibgeMunicipalityCode: issuer.ibgeMunicipalityCode,
          municipalRegistration: issuer.municipalRegistration,
          stateRegistration: issuer.stateRegistration,
          cnae: issuer.cnae,
          taxRegime: issuer.taxRegime,
          crt: issuer.crt,
        }
      : doc.issuerSnapshot;

    // Atualiza classificações fiscais dos itens se faltavam anteriormente
    const docItems = await tx
      .select()
      .from(fiscalDocumentItems)
      .where(
        and(
          eq(fiscalDocumentItems.organizationId, scope.organizationId),
          eq(fiscalDocumentItems.fiscalDocumentId, doc.id),
        ),
      );

    if (doc.documentType === "nfse") {
      const svcProfiles = await tx
        .select()
        .from(fiscalServiceProfiles)
        .where(
          and(
            eq(fiscalServiceProfiles.organizationId, scope.organizationId),
            eq(fiscalServiceProfiles.issuerId, doc.issuerId),
            eq(fiscalServiceProfiles.status, "active"),
          ),
        );
      const defaultProf = svcProfiles.find((p) => p.serviceId === null) ?? svcProfiles[0];
      if (defaultProf) {
        for (const item of docItems) {
          if (item.fiscalClassificationSnapshot.missingProfile) {
            await tx
              .update(fiscalDocumentItems)
              .set({
                fiscalClassificationSnapshot: {
                  profileId: defaultProf.id,
                  profileName: defaultProf.name,
                  catalogVersion: defaultProf.catalogVersion,
                  cnae: defaultProf.cnae,
                  cTribNac: defaultProf.cTribNac,
                  cTribMun: defaultProf.cTribMun,
                  nbsCode: defaultProf.nbsCode,
                  issRateBps: defaultProf.issRateBps,
                  issRetained: defaultProf.issRetained,
                  issExigibility: defaultProf.issExigibility,
                  ibsCbsCst: defaultProf.ibsCbsCst,
                  ibsCbsClassTrib: defaultProf.ibsCbsClassTrib,
                  cIndOp: defaultProf.cIndOp,
                  finNfse: defaultProf.finNfse,
                  indFinal: defaultProf.indFinal,
                  indDest: defaultProf.indDest,
                },
              })
              .where(eq(fiscalDocumentItems.id, item.id));
          }
        }
      }
    } else {
      for (const item of docItems) {
        const pid =
          typeof item.fiscalClassificationSnapshot.productId === "string"
            ? item.fiscalClassificationSnapshot.productId
            : null;
        if (pid) {
          const [pRow] = await tx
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
                eq(fiscalProductProfiles.organizationId, scope.organizationId),
                eq(fiscalProductProfiles.productId, pid),
                eq(fiscalProductProfiles.status, "active"),
              ),
            )
            .limit(1);
          if (pRow) {
            await tx
              .update(fiscalDocumentItems)
              .set({
                unit: pRow.profile.commercialUnit,
                fiscalClassificationSnapshot: {
                  productId: pRow.profile.productId,
                  sku: pRow.sku ?? pid.slice(0, 8),
                  ncm: pRow.profile.ncm,
                  cest: pRow.profile.cest,
                  gtin: pRow.profile.gtin,
                  origin: pRow.profile.origin,
                  commercialUnit: pRow.profile.commercialUnit,
                  cfopInternal: pRow.profile.cfopInternal,
                  cfopInterstate: pRow.profile.cfopInterstate,
                  csosn: pRow.profile.csosn,
                  icmsCst: pRow.profile.icmsCst,
                  pisCst: pRow.profile.pisCst,
                  cofinsCst: pRow.profile.cofinsCst,
                  catalogVersion: pRow.profile.catalogVersion,
                },
              })
              .where(eq(fiscalDocumentItems.id, item.id));
          }
        }
      }
    }

    const nextVersion = doc.version + 1;
    await tx
      .update(fiscalDocuments)
      .set({
        officialStatus: "pending",
        processingStatus: "queued",
        rejectionCode: null,
        rejectionMessage: null,
        issuerSnapshot: updatedIssuerSnapshot,
        recipientSnapshot: updatedRecipientSnapshot,
        version: nextVersion,
        updatedAt: new Date(),
      })
      .where(eq(fiscalDocuments.id, doc.id));

    const [job] = await tx
      .insert(fiscalJobs)
      .values({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        fiscalDocumentId: doc.id,
        commandId: doc.commandId,
        jobType: "emit",
        status: "queued",
        idempotencyKey: `job:${doc.id}:emit:reprocess:v${nextVersion}`,
        attempts: 0,
        maxAttempts: 5,
        availableAt: new Date(),
      })
      .returning({ id: fiscalJobs.id });

    await tx.insert(fiscalEvents).values({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      fiscalDocumentId: doc.id,
      eventType: "reprocess_enqueued",
      actorUserId: params.actor.userId,
      summary: `Reprocessamento fiscal autorizado (v${nextVersion}) com snapshots atualizados, sem repetir efeitos financeiros ou de estoque.`,
    });

    return { documentId: doc.id, commandId: doc.commandId, jobId: job!.id };
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "fiscal.document_reprocessed",
    targetType: "fiscal_document",
    targetId: result.documentId,
    outcome: "succeeded",
    metadata: { jobId: result.jobId },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  metric("fiscal.reprocess_requested", 1);
  dispatchFiscalJobsBestEffort({
    organizationId: scope.organizationId,
    commandId: result.commandId,
  });

  return { documentId: result.documentId, jobId: result.jobId };
}

export async function reconcileFiscalDocumentNow(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  documentId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ documentId: string; processed: number; outcomes: string[] }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "fiscal:reprocess",
  });

  if (!uuidSchema.safeParse(params.documentId).success) {
    throw new DomainError("NOT_FOUND", "Documento fiscal não encontrado.");
  }

  const db = getDb();
  const [doc] = await db
    .select()
    .from(fiscalDocuments)
    .where(
      and(
        eq(fiscalDocuments.organizationId, scope.organizationId),
        eq(fiscalDocuments.locationId, scope.locationId),
        eq(fiscalDocuments.id, params.documentId),
      ),
    )
    .limit(1);

  if (!doc) {
    throw new DomainError(
      "NOT_FOUND",
      "Documento fiscal não encontrado nesta unidade.",
    );
  }
  if (!doc.accessKey) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Este documento ainda não possui chave de acesso/DPS reservada para conciliação.",
    );
  }

  await db.insert(fiscalJobs).values({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    fiscalDocumentId: doc.id,
    commandId: doc.commandId,
    jobType: "reconcile",
    status: "queued",
    idempotencyKey: `job:${doc.id}:reconcile:now:${Date.now()}`,
    attempts: 0,
    maxAttempts: 3,
    availableAt: new Date(),
  });

  const batch = await processPendingFiscalJobsBatch({
    workerId: `manual-reconcile-${params.actor.userId.slice(0, 8)}`,
    maxJobs: 4,
    organizationId: scope.organizationId,
    fiscalDocumentId: doc.id,
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "fiscal.document_reconciled",
    targetType: "fiscal_document",
    targetId: doc.id,
    outcome: "succeeded",
    metadata: { outcomes: batch.outcomes },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return { documentId: doc.id, ...batch };
}

export async function requestFiscalDocumentCancellation(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  documentId: string;
  input: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{ documentId: string; jobId: string }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "fiscal:cancel",
  });

  if (!uuidSchema.safeParse(params.documentId).success) {
    throw new DomainError("NOT_FOUND", "Documento fiscal não encontrado.");
  }

  const parsed = cancelFiscalDocumentSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Motivo de cancelamento inválido.",
    );
  }

  const db = getDb();
  const res = await db.transaction(async (tx) => {
    const [doc] = await tx
      .select()
      .from(fiscalDocuments)
      .where(
        and(
          eq(fiscalDocuments.organizationId, scope.organizationId),
          eq(fiscalDocuments.locationId, scope.locationId),
          eq(fiscalDocuments.id, params.documentId),
        ),
      )
      .limit(1);

    if (!doc) {
      throw new DomainError(
        "NOT_FOUND",
        "Documento fiscal não encontrado nesta unidade.",
      );
    }
    if (doc.officialStatus !== "authorized") {
      throw new DomainError(
        "CONFLICT",
        "Somente documentos fiscais autorizados podem receber pedido formal de cancelamento.",
      );
    }

    const nextVersion = doc.version + 1;
    await tx
      .update(fiscalDocuments)
      .set({
        officialStatus: "cancellation_requested",
        processingStatus: "queued",
        cancellationReason: parsed.data.reason,
        version: nextVersion,
        updatedAt: new Date(),
      })
      .where(eq(fiscalDocuments.id, doc.id));

    const [job] = await tx
      .insert(fiscalJobs)
      .values({
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        fiscalDocumentId: doc.id,
        commandId: doc.commandId,
        jobType: "cancel",
        status: "queued",
        idempotencyKey: `job:${doc.id}:cancel:v${nextVersion}`,
        attempts: 0,
        maxAttempts: 3,
        availableAt: new Date(),
      })
      .returning({ id: fiscalJobs.id });

    await tx.insert(fiscalEvents).values({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
      fiscalDocumentId: doc.id,
      eventType: "cancellation_requested",
      actorUserId: params.actor.userId,
      summary: `Pedido de cancelamento enfileirado: ${parsed.data.reason}`,
    });

    return { documentId: doc.id, commandId: doc.commandId, jobId: job!.id };
  });

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "fiscal.document_cancelled",
    targetType: "fiscal_document",
    targetId: res.documentId,
    outcome: "succeeded",
    metadata: { jobId: res.jobId },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  metric("fiscal.cancel_requested", 1);
  dispatchFiscalJobsBestEffort({
    organizationId: scope.organizationId,
    commandId: res.commandId,
  });

  return { documentId: res.documentId, jobId: res.jobId };
}

export async function regenerateFiscalDocumentPdf(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  documentId: string;
}): Promise<{ documentId: string; processed: number }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "fiscal:view",
  });

  if (!uuidSchema.safeParse(params.documentId).success) {
    throw new DomainError("NOT_FOUND", "Documento fiscal não encontrado.");
  }

  const db = getDb();
  const [doc] = await db
    .select()
    .from(fiscalDocuments)
    .where(
      and(
        eq(fiscalDocuments.organizationId, scope.organizationId),
        eq(fiscalDocuments.locationId, scope.locationId),
        eq(fiscalDocuments.id, params.documentId),
      ),
    )
    .limit(1);

  if (!doc) {
    throw new DomainError("NOT_FOUND", "Documento fiscal não encontrado.");
  }
  if (doc.officialStatus !== "authorized") {
    throw new DomainError(
      "CONFLICT",
      "A regeneração de PDF só é permitida para documentos já autorizados.",
    );
  }

  await db.insert(fiscalJobs).values({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    fiscalDocumentId: doc.id,
    commandId: doc.commandId,
    jobType: "regenerate_pdf",
    status: "queued",
    idempotencyKey: `job:${doc.id}:pdf:manual:${Date.now()}`,
    attempts: 0,
    maxAttempts: 3,
    availableAt: new Date(),
  });

  const batch = await processPendingFiscalJobsBatch({
    workerId: `manual-pdf-${params.actor.userId.slice(0, 8)}`,
    maxJobs: 2,
    organizationId: scope.organizationId,
    fiscalDocumentId: doc.id,
  });

  return { documentId: doc.id, processed: batch.processed };
}

const PUBLIC_COMMAND_ARTIFACT_KINDS = new Set<FiscalArtifactKind>([
  "authorized_xml",
  "danfse_pdf",
  "danfe_55_pdf",
  "danfe_nfce_65_pdf",
]);

/**
 * Download privado, autenticado e auditado de artefato fiscal (XML/PDF).
 * Nunca expõe URL pública nem permite travessia entre tenants ou unidades.
 */
export async function downloadFiscalArtifactForUser(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  documentId: string;
  artifactKind: FiscalArtifactKind;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<{
  filename: string;
  contentType: string;
  content: Buffer;
  sha256Hash: string;
}> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "operations:view",
  });

  const hasFiscalView = scope.permissions.includes("fiscal:view");
  const hasCommandsView = scope.permissions.includes("commands:view");

  if (!hasFiscalView) {
    if (!hasCommandsView || !PUBLIC_COMMAND_ARTIFACT_KINDS.has(params.artifactKind)) {
      throw new DomainError(
        "FORBIDDEN",
        "Seu perfil não possui permissão para baixar este artefato fiscal técnico.",
      );
    }
  }

  if (!uuidSchema.safeParse(params.documentId).success) {
    throw new DomainError("NOT_FOUND", "Artefato fiscal não encontrado.");
  }

  const db = getDb();
  const [row] = await db
    .select({
      artifact: fiscalArtifacts,
      docStatus: fiscalDocuments.officialStatus,
    })
    .from(fiscalArtifacts)
    .innerJoin(
      fiscalDocuments,
      and(
        eq(fiscalDocuments.id, fiscalArtifacts.fiscalDocumentId),
        eq(fiscalDocuments.organizationId, fiscalArtifacts.organizationId),
      ),
    )
    .where(
      and(
        eq(fiscalArtifacts.organizationId, scope.organizationId),
        eq(fiscalArtifacts.locationId, scope.locationId),
        eq(fiscalArtifacts.fiscalDocumentId, params.documentId),
        eq(fiscalArtifacts.artifactKind, params.artifactKind),
      ),
    )
    .limit(1);

  if (!row) {
    throw new DomainError(
      "NOT_FOUND",
      "Arquivo fiscal não encontrado nesta unidade.",
    );
  }

  await recordAuditEvent({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    actorUserId: params.actor.userId,
    action: "fiscal.artifact_downloaded",
    targetType: "fiscal_artifact",
    targetId: row.artifact.id,
    outcome: "succeeded",
    metadata: {
      fiscalDocumentId: params.documentId,
      artifactKind: params.artifactKind,
      sha256Hash: row.artifact.sha256Hash,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  metric("fiscal.artifact_downloaded", 1, { artifactKind: params.artifactKind });

  return {
    filename: row.artifact.filename,
    contentType: row.artifact.contentType,
    content: Buffer.from(row.artifact.contentBase64, "base64"),
    sha256Hash: row.artifact.sha256Hash,
  };
}

/**
 * Busca notificações fiscais persistentes do usuário autenticado na unidade ativa,
 * indicando se ainda há jobs em andamento para controlar polling curto com backoff.
 */
export async function pollFiscalNotificationsForUser(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  commandId?: string | null;
}): Promise<{
  notifications: FiscalNotificationDTO[];
  unreadCount: number;
  hasPendingJobs: boolean;
  commandDocuments: FiscalDocumentSummaryDTO[] | null;
}> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "operations:view",
  });

  const db = getDb();

  const [notifRows, pendingJobs] = await Promise.all([
    db
      .select()
      .from(fiscalNotifications)
      .where(
        and(
          eq(fiscalNotifications.organizationId, scope.organizationId),
          eq(fiscalNotifications.locationId, scope.locationId),
          eq(fiscalNotifications.userId, params.actor.userId),
        ),
      )
      .orderBy(desc(fiscalNotifications.createdAt))
      .limit(30),
    db
      .select({ id: fiscalJobs.id })
      .from(fiscalJobs)
      .where(
        and(
          eq(fiscalJobs.organizationId, scope.organizationId),
          eq(fiscalJobs.locationId, scope.locationId),
          inArray(fiscalJobs.status, ["queued", "claimed", "retry_scheduled"]),
        ),
      )
      .limit(1),
  ]);

  let commandDocuments: FiscalDocumentSummaryDTO[] | null = null;
  if (
    params.commandId &&
    uuidSchema.safeParse(params.commandId).success &&
    (scope.permissions.includes("commands:view") ||
      scope.permissions.includes("fiscal:view"))
  ) {
    const cmdStatus = await getCommandFiscalStatus({
      actor: params.actor,
      organizationSlug: params.organizationSlug,
      locationSlug: params.locationSlug,
      commandId: params.commandId,
    });
    commandDocuments = cmdStatus.documents;
  }

  const notifications: FiscalNotificationDTO[] = notifRows.map((n) => ({
    id: n.id,
    commandId: n.commandId,
    fiscalDocumentId: n.fiscalDocumentId,
    dedupeKey: n.dedupeKey,
    severity: n.severity,
    title: n.title,
    message: n.message,
    actionHref: n.actionHref,
    actionLabel: n.actionLabel,
    readAt: n.readAt ? n.readAt.toISOString() : null,
    toastDisplayedAt: n.toastDisplayedAt
      ? n.toastDisplayedAt.toISOString()
      : null,
    createdAt: n.createdAt.toISOString(),
  }));

  return {
    notifications,
    unreadCount: notifications.filter((n) => n.readAt === null).length,
    hasPendingJobs: pendingJobs.length > 0,
    commandDocuments,
  };
}

export async function acknowledgeFiscalNotificationsForUser(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
}): Promise<{ updatedCount: number }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "operations:view",
  });

  const parsed = ackNotificationsSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Lista de notificações inválida para confirmação.",
    );
  }

  const db = getDb();
  const now = new Date();
  const updateSet: { toastDisplayedAt?: Date; readAt?: Date } = {};
  if (parsed.data.markToastDisplayed) updateSet.toastDisplayedAt = now;
  if (parsed.data.markRead) updateSet.readAt = now;

  if (Object.keys(updateSet).length === 0) {
    return { updatedCount: 0 };
  }

  const updated = await db
    .update(fiscalNotifications)
    .set(updateSet)
    .where(
      and(
        eq(fiscalNotifications.organizationId, scope.organizationId),
        eq(fiscalNotifications.locationId, scope.locationId),
        eq(fiscalNotifications.userId, params.actor.userId),
        inArray(fiscalNotifications.id, parsed.data.notificationIds),
      ),
    )
    .returning({ id: fiscalNotifications.id });

  return { updatedCount: updated.length };
}

export async function drainFiscalQueueForUnit(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
}): Promise<{ processed: number; outcomes: string[] }> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "fiscal:reprocess",
  });

  return processPendingFiscalJobsBatch({
    workerId: `unit-drain-${params.actor.userId.slice(0, 8)}`,
    maxJobs: 20,
    organizationId: scope.organizationId,
  });
}

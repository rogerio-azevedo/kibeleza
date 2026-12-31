import "server-only";
import { metric } from "@vercel/functions";
import { and, asc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  fiscalArtifacts,
  fiscalAttempts,
  fiscalDocumentItems,
  fiscalDocuments,
  fiscalEvents,
  fiscalIssuers,
  fiscalJobs,
} from "@/db/schema";
import type {
  FiscalArtifactKind,
  FiscalDocumentType,
  FiscalJobType,
} from "@/db/schema/fiscal";
import { DomainError } from "@/lib/errors";
import {
  getRegisteredFiscalAdapter,
  type FiscalDocumentAdapter,
  type FiscalDocumentRecordForAdapter,
  type FiscalGeneratedArtifact,
} from "./adapter-contract";
import { ensureFiscalAdaptersRegistered } from "./adapters/register-all";
import { decryptFiscalSecret, sha256Hex } from "./crypto";
import { resolveActiveCertificateForSigningServerOnly } from "./issuers-service";
import {
  emitFiscalNotificationsTx,
  resolveUnitBasePath,
} from "./notifications";
import { FISCAL_DOCUMENT_TYPE_LABELS } from "./schemas";
import { allocateNextFiscalNumberTx } from "./sequences";
import { fiscalSimulator } from "./simulator";
import { signFiscalXml } from "./xml-signer";

const DEFAULT_LEASE_SECONDS = 45;

/**
 * Adaptador genérico de fallback usado exclusivamente na etapa 04G.2 antes dos adaptadores
 * especialistas de NFS-e (04G.3) e NF-e 55 / NFC-e 65 (04G.4) serem registrados.
 */
function buildFallbackSimulatorAdapter(
  documentType: FiscalDocumentType,
): FiscalDocumentAdapter {
  return {
    documentType,
    async prepareAndSign({ doc, cert }) {
      const tag = documentType === "nfse" ? "infDPS" : "infNFe";
      const key =
        doc.accessKey ??
        `${doc.environment === "producao" ? "1" : "2"}${String(doc.documentNumber).padStart(9, "0")}${doc.id.replace(/-/g, "").slice(0, 34)}`.slice(
          0,
          44,
        );
      const rawXml =
        tag === "infDPS"
          ? `<DPS versao="1.00"><infDPS Id="DPS${key}"><nDPS>${doc.dpsNumber ?? doc.documentNumber}</nDPS><vServ>${(doc.netCents / 100).toFixed(2)}</vServ></infDPS></DPS>`
          : `<NFe xmlns="http://www.portalfiscal.inf.br/nfe"><infNFe Id="NFe${key}" versao="4.00"><ide><mod>${documentType === "nfce_65" ? "65" : "55"}</mod><nNF>${doc.documentNumber}</nNF></ide><total><ICMSTot><vNF>${(doc.netCents / 100).toFixed(2)}</vNF></ICMSTot></total></infNFe></NFe>`;

      const signedXml = signFiscalXml({
        xml: rawXml,
        referenceTag: tag,
        certPem: cert.certPem,
        keyPem: cert.keyPem,
      });
      return {
        accessKey: key,
        dpsNumber: documentType === "nfse" ? (doc.dpsNumber ?? doc.documentNumber) : null,
        documentNumber: doc.documentNumber,
        series: doc.series,
        signedXml,
        dpsXml: documentType === "nfse" ? rawXml : undefined,
        qrCodeUrl: null,
        requestHash: sha256Hex(signedXml),
      };
    },
    async transmit({ doc, prepared }) {
      return fiscalSimulator.simulateTransmit({
        documentId: doc.id,
        commandId: doc.commandId,
        documentType: doc.documentType,
        accessKey: prepared.accessKey,
        signedXml: prepared.signedXml,
        qrCodeUrl: prepared.qrCodeUrl,
        wrapAuthorizedXml: ({ protocolNumber, verificationCode, authorizedAt }) =>
          `<?xml version="1.0" encoding="UTF-8"?><SimulacaoAutorizada tipo="${doc.documentType}" protocolo="${protocolNumber}" codigo="${verificationCode}" data="${authorizedAt.toISOString()}">${prepared.signedXml}</SimulacaoAutorizada>`,
      });
    },
    async queryByKey({ accessKey }) {
      return fiscalSimulator.simulateQuery(accessKey);
    },
    async cancel({ doc, reason }) {
      return fiscalSimulator.simulateCancel({
        documentId: doc.id,
        accessKey: doc.accessKey ?? doc.id,
        reason,
        wrapCancelXml: ({ cancellationProtocol, cancelledAt }) =>
          `<?xml version="1.0" encoding="UTF-8"?><SimulacaoCancelamento protocolo="${cancellationProtocol}" data="${cancelledAt.toISOString()}" chave="${doc.accessKey ?? ""}" motivo="${reason.replace(/"/g, "'")}" />`,
      });
    },
    async generatePdf({ doc, protocolNumber, accessKey }) {
      const kind: FiscalArtifactKind =
        doc.documentType === "nfse"
          ? "danfse_pdf"
          : doc.documentType === "nfce_65"
            ? "danfe_nfce_65_pdf"
            : "danfe_55_pdf";
      const stubContent = Buffer.from(
        `%PDF-1.4\n% SIMULACAO KIBELEZA ${doc.documentType} ${accessKey} PROT ${protocolNumber}\n%%EOF\n`,
        "utf8",
      );
      return {
        artifactKind: kind,
        contentType: "application/pdf",
        filename: `${kind}-${doc.documentNumber}.pdf`,
        content: stubContent,
      };
    },
  };
}

function resolveAdapter(documentType: FiscalDocumentType): FiscalDocumentAdapter {
  ensureFiscalAdaptersRegistered();
  return (
    getRegisteredFiscalAdapter(documentType) ??
    buildFallbackSimulatorAdapter(documentType)
  );
}

export type ClaimedFiscalJob = {
  id: string;
  organizationId: string;
  locationId: string;
  fiscalDocumentId: string;
  commandId: string;
  jobType: FiscalJobType;
  attempts: number;
  maxAttempts: number;
};

/**
 * Claim transacional na fila durável usando `FOR UPDATE SKIP LOCKED`.
 * - Recupera automaticamente jobs com `status = 'claimed'` cuja lease expirou (crash/restart de worker).
 * - Garante que 2 workers simultâneos nunca executem o mesmo job ao mesmo tempo.
 */
export async function claimNextFiscalJob(params: {
  workerId: string;
  leaseSeconds?: number;
  organizationId?: string;
  fiscalDocumentId?: string;
}): Promise<ClaimedFiscalJob | null> {
  const db = getDb();
  const leaseSeconds = params.leaseSeconds ?? DEFAULT_LEASE_SECONDS;
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + leaseSeconds * 1000);

  return db.transaction(async (tx) => {
    const orgFilter = params.organizationId
      ? sql`AND organization_id = ${params.organizationId}`
      : sql``;
    const docFilter = params.fiscalDocumentId
      ? sql`AND fiscal_document_id = ${params.fiscalDocumentId}`
      : sql``;

    const raw = await tx.execute(sql`
      SELECT id, organization_id, location_id, fiscal_document_id, command_id, job_type, attempts, max_attempts
      FROM fiscal_jobs
      WHERE (
        (status IN ('queued', 'retry_scheduled') AND available_at <= ${now})
        OR (status = 'claimed' AND lease_expires_at < ${now})
      )
      ${orgFilter}
      ${docFilter}
      ORDER BY available_at ASC, created_at ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    `);

    const row = raw.rows[0] as
      | {
          id: string;
          organization_id: string;
          location_id: string;
          fiscal_document_id: string;
          command_id: string;
          job_type: FiscalJobType;
          attempts: number;
          max_attempts: number;
        }
      | undefined;

    if (!row) return null;

    const nextAttempts = Number(row.attempts) + 1;
    await tx
      .update(fiscalJobs)
      .set({
        status: "claimed",
        attempts: nextAttempts,
        claimedBy: params.workerId,
        claimedAt: now,
        leaseExpiresAt: leaseUntil,
        startedAt: now,
        updatedAt: now,
      })
      .where(eq(fiscalJobs.id, row.id));

    return {
      id: row.id,
      organizationId: row.organization_id,
      locationId: row.location_id,
      fiscalDocumentId: row.fiscal_document_id,
      commandId: row.command_id,
      jobType: row.job_type,
      attempts: nextAttempts,
      maxAttempts: Number(row.max_attempts),
    };
  });
}

async function persistArtifactTx(params: {
  tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
  organizationId: string;
  locationId: string;
  fiscalDocumentId: string;
  artifact: FiscalGeneratedArtifact;
  isSimulation: boolean;
}) {
  const hash = sha256Hex(params.artifact.content);
  const storageKey = `kibeleza-private/fiscal-artifacts/${params.organizationId}/${params.fiscalDocumentId}/${params.artifact.artifactKind}-${hash.slice(0, 12)}`;
  await params.tx
    .insert(fiscalArtifacts)
    .values({
      organizationId: params.organizationId,
      locationId: params.locationId,
      fiscalDocumentId: params.fiscalDocumentId,
      artifactKind: params.artifact.artifactKind,
      contentType: params.artifact.contentType,
      filename: params.artifact.filename,
      sha256Hash: hash,
      byteSize: params.artifact.content.length,
      storageKey,
      contentBase64: params.artifact.content.toString("base64"),
      isSimulation: params.isSimulation,
    })
    .onConflictDoUpdate({
      target: [
        fiscalArtifacts.organizationId,
        fiscalArtifacts.fiscalDocumentId,
        fiscalArtifacts.artifactKind,
      ],
      set: {
        filename: params.artifact.filename,
        sha256Hash: hash,
        byteSize: params.artifact.content.length,
        storageKey,
        contentBase64: params.artifact.content.toString("base64"),
      },
    });
}

async function loadDocumentForAdapter(params: {
  organizationId: string;
  fiscalDocumentId: string;
}): Promise<{
  docRow: typeof fiscalDocuments.$inferSelect;
  issuerRow: typeof fiscalIssuers.$inferSelect;
  adapterDoc: FiscalDocumentRecordForAdapter;
}> {
  const db = getDb();
  const [docRow] = await db
    .select()
    .from(fiscalDocuments)
    .where(
      and(
        eq(fiscalDocuments.organizationId, params.organizationId),
        eq(fiscalDocuments.id, params.fiscalDocumentId),
      ),
    )
    .limit(1);
  if (!docRow) {
    throw new DomainError("NOT_FOUND", "Documento fiscal não encontrado.");
  }

  const [issuerRow] = await db
    .select()
    .from(fiscalIssuers)
    .where(
      and(
        eq(fiscalIssuers.organizationId, params.organizationId),
        eq(fiscalIssuers.id, docRow.issuerId),
      ),
    )
    .limit(1);
  if (!issuerRow) {
    throw new DomainError("NOT_FOUND", "Emissor fiscal não encontrado.");
  }

  const items = await db
    .select()
    .from(fiscalDocumentItems)
    .where(
      and(
        eq(fiscalDocumentItems.organizationId, params.organizationId),
        eq(fiscalDocumentItems.fiscalDocumentId, docRow.id),
      ),
    )
    .orderBy(asc(fiscalDocumentItems.lineNumber));

  let nfceCscToken: string | null = null;
  if (issuerRow.nfceCscTokenEncrypted) {
    try {
      nfceCscToken = decryptFiscalSecret(issuerRow.nfceCscTokenEncrypted);
    } catch {
      nfceCscToken = null;
    }
  }

  const adapterDoc: FiscalDocumentRecordForAdapter = {
    id: docRow.id,
    organizationId: docRow.organizationId,
    locationId: docRow.locationId,
    commandId: docRow.commandId,
    documentType: docRow.documentType,
    environment: docRow.environment,
    layoutVersion: docRow.layoutVersion,
    series: docRow.series ?? "1",
    documentNumber: docRow.documentNumber ?? 0,
    dpsNumber: docRow.dpsNumber,
    accessKey: docRow.accessKey,
    protocolNumber: docRow.protocolNumber,
    verificationCode: docRow.verificationCode,
    grossCents: docRow.grossCents,
    discountCents: docRow.discountCents,
    netCents: docRow.netCents,
    taxTotalCents: docRow.taxTotalCents,
    issuerSnapshot: docRow.issuerSnapshot,
    recipientSnapshot: docRow.recipientSnapshot,
    paymentsSnapshot: docRow.paymentsSnapshot,
    taxSummarySnapshot: docRow.taxSummarySnapshot,
    commandSnapshot: docRow.commandSnapshot,
    qrCodeUrl: docRow.qrCodeUrl,
    isSimulation: docRow.isSimulation,
    nfceCscId: issuerRow.nfceCscId,
    nfceCscToken,
    items: items.map((it) => ({
      lineNumber: it.lineNumber,
      itemKind: it.itemKind,
      description: it.description,
      quantityMilli: it.quantityMilli,
      unit: it.unit,
      unitPriceCents: it.unitPriceCents,
      grossCents: it.grossCents,
      itemDiscountCents: it.itemDiscountCents,
      globalDiscountShareCents: it.globalDiscountShareCents,
      netCents: it.netCents,
      fiscalClassificationSnapshot: it.fiscalClassificationSnapshot,
    })),
  };

  return { docRow, issuerRow, adapterDoc };
}

async function emitCommandPartialOrCompleteSummaryTx(params: {
  tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
  organizationId: string;
  locationId: string;
  commandId: string;
  commandNumber: number;
  unitBase: string;
  actorUserId: string | null;
}) {
  const siblings = await params.tx
    .select({
      id: fiscalDocuments.id,
      officialStatus: fiscalDocuments.officialStatus,
      processingStatus: fiscalDocuments.processingStatus,
    })
    .from(fiscalDocuments)
    .where(
      and(
        eq(fiscalDocuments.organizationId, params.organizationId),
        eq(fiscalDocuments.commandId, params.commandId),
      ),
    );

  if (siblings.length < 2) return;

  const stillInFlight = siblings.some((s) =>
    ["queued", "processing", "awaiting_authority", "retry_scheduled"].includes(
      s.processingStatus,
    ),
  );
  if (stillInFlight) return;

  const authorizedCount = siblings.filter(
    (s) => s.officialStatus === "authorized",
  ).length;
  const rejectedCount = siblings.filter(
    (s) =>
      s.officialStatus === "rejected_fixable" ||
      s.officialStatus === "rejected_final",
  ).length;

  // Resultado parcial explícito (ex.: 1/2 autorizada, 1 rejeitada)
  if (authorizedCount > 0 && rejectedCount > 0) {
    await emitFiscalNotificationsTx({
      tx: params.tx,
      organizationId: params.organizationId,
      locationId: params.locationId,
      commandId: params.commandId,
      fiscalDocumentId: null,
      dedupeKey: `cmd:${params.commandId}:partial:${authorizedCount}/${siblings.length}:${rejectedCount}`,
      severity: "warning",
      title: `Resultado fiscal parcial — Comanda #${params.commandNumber} (${authorizedCount}/${siblings.length})`,
      message: `${authorizedCount} nota(s) autorizada(s) e ${rejectedCount} com pendência/rejeição. Corrija e reprocesse somente a nota pendente.`,
      actionHref: `${params.unitBase}/fiscal`,
      actionLabel: "Ver pendências",
      actorUserId: params.actorUserId,
    });
  }
}

/**
 * Executa um job já reivindicado (`claimed`) da fila fiscal durável.
 */
export async function executeClaimedFiscalJob(
  job: ClaimedFiscalJob,
  workerId: string,
): Promise<{ outcome: string; latencyMs: number }> {
  const startedMs = performance.now();
  const db = getDb();

  try {
    const { docRow, issuerRow, adapterDoc } = await loadDocumentForAdapter({
      organizationId: job.organizationId,
      fiscalDocumentId: job.fiscalDocumentId,
    });

    const adapter = resolveAdapter(docRow.documentType);
    const unitBase = await resolveUnitBasePath({
      organizationId: job.organizationId,
      locationId: job.locationId,
    });
    const cmdNumber = Number(docRow.commandSnapshot.commandNumber ?? 0);
    const docLabel = FISCAL_DOCUMENT_TYPE_LABELS[docRow.documentType];

    // =======================================================================
    // JOB TYPE: REGENERATE_PDF (nota já autorizada, nunca reenvia ao fisco!)
    // =======================================================================
    if (job.jobType === "regenerate_pdf") {
      if (docRow.officialStatus !== "authorized" || !docRow.accessKey || !docRow.protocolNumber) {
        await db
          .update(fiscalJobs)
          .set({
            status: "completed",
            finishedAt: new Date(),
            latencyMs: Math.round(performance.now() - startedMs),
            updatedAt: new Date(),
          })
          .where(eq(fiscalJobs.id, job.id));
        return { outcome: "skipped_not_authorized", latencyMs: Math.round(performance.now() - startedMs) };
      }

      if (fiscalSimulator.consumePdfFailure(docRow.id)) {
        const latencyMs = Math.round(performance.now() - startedMs);
        await db.transaction(async (tx) => {
          await tx.insert(fiscalAttempts).values({
            organizationId: job.organizationId,
            fiscalDocumentId: docRow.id,
            fiscalJobId: job.id,
            attemptNumber: job.attempts,
            operation: "pdf",
            providerMode: docRow.providerMode,
            outcome: "pdf_failed",
            authorityMessage: "Falha simulada na renderização do PDF.",
            latencyMs,
          });
          const backoffMs = Math.min(30_000, 1000 * 2 ** job.attempts);
          await tx
            .update(fiscalJobs)
            .set({
              status:
                job.attempts >= job.maxAttempts
                  ? "dead_letter"
                  : "retry_scheduled",
              availableAt: new Date(Date.now() + backoffMs),
              claimedBy: null,
              leaseExpiresAt: null,
              lastErrorCode: "PDF_RENDER_FAILED",
              lastErrorMessage: "PDF temporariamente indisponível.",
              updatedAt: new Date(),
            })
            .where(eq(fiscalJobs.id, job.id));
        });
        return { outcome: "pdf_retry_scheduled", latencyMs };
      }

      const pdfArt = await adapter.generatePdf({
        doc: adapterDoc,
        protocolNumber: docRow.protocolNumber,
        verificationCode: docRow.verificationCode,
        authorizedAt: docRow.authorizedAt ?? new Date(),
        accessKey: docRow.accessKey,
        qrCodeUrl: docRow.qrCodeUrl,
      });

      const latencyMs = Math.round(performance.now() - startedMs);
      await db.transaction(async (tx) => {
        await persistArtifactTx({
          tx,
          organizationId: job.organizationId,
          locationId: job.locationId,
          fiscalDocumentId: docRow.id,
          artifact: pdfArt,
          isSimulation: docRow.isSimulation,
        });
        await tx
          .update(fiscalDocuments)
          .set({ pdfStatus: "ready", updatedAt: new Date() })
          .where(eq(fiscalDocuments.id, docRow.id));
        await tx.insert(fiscalAttempts).values({
          organizationId: job.organizationId,
          fiscalDocumentId: docRow.id,
          fiscalJobId: job.id,
          attemptNumber: job.attempts,
          operation: "pdf",
          providerMode: docRow.providerMode,
          outcome: "pdf_ready",
          latencyMs,
        });
        await tx.insert(fiscalEvents).values({
          organizationId: job.organizationId,
          locationId: job.locationId,
          fiscalDocumentId: docRow.id,
          eventType: "pdf_generated",
          summary: "PDF auxiliar (DANFSe/DANFE) gerado sem reenviar documento ao fisco.",
        });
        await tx
          .update(fiscalJobs)
          .set({
            status: "completed",
            finishedAt: new Date(),
            latencyMs,
            claimedBy: null,
            leaseExpiresAt: null,
            updatedAt: new Date(),
          })
          .where(eq(fiscalJobs.id, job.id));
      });
      return { outcome: "pdf_ready", latencyMs };
    }

    // =======================================================================
    // JOB TYPE: CANCEL (cancelamento formal com motivo obrigatório)
    // =======================================================================
    if (job.jobType === "cancel") {
      if (docRow.officialStatus === "cancelled") {
        await db
          .update(fiscalJobs)
          .set({ status: "completed", finishedAt: new Date(), updatedAt: new Date() })
          .where(eq(fiscalJobs.id, job.id));
        return { outcome: "already_cancelled", latencyMs: Math.round(performance.now() - startedMs) };
      }
      const certResolved = await resolveActiveCertificateForSigningServerOnly({
        organizationId: job.organizationId,
        issuerId: issuerRow.id,
        expectedCnpj: issuerRow.cnpj,
      });

      const cancelRes = await adapter.cancel({
        doc: adapterDoc,
        cert: certResolved.parsed,
        reason: docRow.cancellationReason ?? "Cancelamento solicitado pelo emissor.",
      });
      const latencyMs = Math.round(performance.now() - startedMs);

      await db.transaction(async (tx) => {
        if (cancelRes.kind === "cancelled") {
          await persistArtifactTx({
            tx,
            organizationId: job.organizationId,
            locationId: job.locationId,
            fiscalDocumentId: docRow.id,
            artifact: {
              artifactKind: "cancel_xml",
              contentType: "application/xml",
              filename: `cancelamento-${docRow.documentType}-${docRow.documentNumber ?? "0"}.xml`,
              content: Buffer.from(cancelRes.cancelXml, "utf8"),
            },
            isSimulation: docRow.isSimulation,
          });

          await tx
            .update(fiscalDocuments)
            .set({
              officialStatus: "cancelled",
              processingStatus: "completed",
              cancelledAt: cancelRes.cancelledAt,
              cancellationProtocol: cancelRes.cancellationProtocol,
              version: docRow.version + 1,
              updatedAt: new Date(),
            })
            .where(eq(fiscalDocuments.id, docRow.id));

          await tx.insert(fiscalAttempts).values({
            organizationId: job.organizationId,
            fiscalDocumentId: docRow.id,
            fiscalJobId: job.id,
            attemptNumber: job.attempts,
            operation: "cancel",
            providerMode: docRow.providerMode,
            outcome: "cancelled",
            authorityCode: cancelRes.authorityCode,
            authorityMessage: cancelRes.authorityMessage,
            latencyMs,
          });

          await tx.insert(fiscalEvents).values({
            organizationId: job.organizationId,
            locationId: job.locationId,
            fiscalDocumentId: docRow.id,
            eventType: "cancelled",
            summary: `Cancelamento confirmado (protocolo ${cancelRes.cancellationProtocol}).`,
          });

          await emitFiscalNotificationsTx({
            tx,
            organizationId: job.organizationId,
            locationId: job.locationId,
            commandId: docRow.commandId,
            fiscalDocumentId: docRow.id,
            dedupeKey: `${docRow.id}:cancelled`,
            severity: "warning",
            title: `${docLabel} nº ${docRow.documentNumber ?? ""} cancelada`,
            message: `Cancelamento homologado (protocolo ${cancelRes.cancellationProtocol}). O histórico permanece consultável.`,
            actionHref: `${unitBase}/fiscal`,
            actionLabel: "Ver histórico fiscal",
            actorUserId: docRow.createdByUserId,
          });
        } else {
          // Cancelamento rejeitado: documento PERMANECE autorizado!
          await tx
            .update(fiscalDocuments)
            .set({
              officialStatus: "authorized",
              processingStatus: "completed",
              rejectionCode: cancelRes.authorityCode,
              rejectionMessage: cancelRes.authorityMessage,
              version: docRow.version + 1,
              updatedAt: new Date(),
            })
            .where(eq(fiscalDocuments.id, docRow.id));

          await tx.insert(fiscalAttempts).values({
            organizationId: job.organizationId,
            fiscalDocumentId: docRow.id,
            fiscalJobId: job.id,
            attemptNumber: job.attempts,
            operation: "cancel",
            providerMode: docRow.providerMode,
            outcome: "rejected",
            authorityCode: cancelRes.authorityCode,
            authorityMessage: cancelRes.authorityMessage,
            latencyMs,
          });

          await tx.insert(fiscalEvents).values({
            organizationId: job.organizationId,
            locationId: job.locationId,
            fiscalDocumentId: docRow.id,
            eventType: "cancel_rejected",
            summary: `Cancelamento rejeitado (${cancelRes.authorityCode}): ${cancelRes.authorityMessage}. Documento permanece autorizado.`,
          });
        }

        await tx
          .update(fiscalJobs)
          .set({
            status: "completed",
            finishedAt: new Date(),
            latencyMs,
            claimedBy: null,
            leaseExpiresAt: null,
            updatedAt: new Date(),
          })
          .where(eq(fiscalJobs.id, job.id));
      });

      return { outcome: cancelRes.kind, latencyMs };
    }

    // =======================================================================
    // JOB TYPE: RECONCILE (consulta obrigatória por chave/DPS antes de reenviar!)
    // =======================================================================
    if (job.jobType === "reconcile") {
      if (docRow.officialStatus === "authorized") {
        await db
          .update(fiscalJobs)
          .set({ status: "completed", finishedAt: new Date(), updatedAt: new Date() })
          .where(eq(fiscalJobs.id, job.id));
        return { outcome: "already_authorized", latencyMs: Math.round(performance.now() - startedMs) };
      }
      if (!docRow.accessKey) {
        // Nunca foi reservada chave -> pode reenfileirar emit normal
        await db
          .update(fiscalJobs)
          .set({ status: "completed", finishedAt: new Date(), updatedAt: new Date() })
          .where(eq(fiscalJobs.id, job.id));
        return { outcome: "no_key_to_reconcile", latencyMs: Math.round(performance.now() - startedMs) };
      }

      const queryRes = await adapter.queryByKey({
        doc: adapterDoc,
        accessKey: docRow.accessKey,
      });
      const latencyMs = Math.round(performance.now() - startedMs);

      if (queryRes.kind === "authorized") {
        // RECUPEROU AUTORIZAÇÃO PERDIDA sem retransmitir nem desperdiçar numeração!
        let pdfArt: FiscalGeneratedArtifact | null = null;
        let pdfFailed = false;
        try {
          if (fiscalSimulator.consumePdfFailure(docRow.id)) {
            throw new Error("PDF_SIMULATED_FAILURE");
          }
          pdfArt = await adapter.generatePdf({
            doc: adapterDoc,
            protocolNumber: queryRes.protocolNumber,
            verificationCode: queryRes.verificationCode,
            authorizedAt: queryRes.authorizedAt,
            accessKey: docRow.accessKey,
            qrCodeUrl: docRow.qrCodeUrl,
          });
        } catch {
          pdfFailed = true;
        }

        await db.transaction(async (tx) => {
          await persistArtifactTx({
            tx,
            organizationId: job.organizationId,
            locationId: job.locationId,
            fiscalDocumentId: docRow.id,
            artifact: {
              artifactKind: "authorized_xml",
              contentType: "application/xml",
              filename: `${docRow.documentType}-${docRow.documentNumber ?? "0"}-autorizado.xml`,
              content: Buffer.from(queryRes.authorizedXml, "utf8"),
            },
            isSimulation: docRow.isSimulation,
          });
          if (pdfArt) {
            await persistArtifactTx({
              tx,
              organizationId: job.organizationId,
              locationId: job.locationId,
              fiscalDocumentId: docRow.id,
              artifact: pdfArt,
              isSimulation: docRow.isSimulation,
            });
          }

          await tx
            .update(fiscalDocuments)
            .set({
              officialStatus: "authorized",
              processingStatus: "completed",
              protocolNumber: queryRes.protocolNumber,
              verificationCode: queryRes.verificationCode,
              authorizedAt: queryRes.authorizedAt,
              pdfStatus: pdfFailed ? "failed" : "ready",
              rejectionCode: null,
              rejectionMessage: null,
              version: docRow.version + 1,
              updatedAt: new Date(),
            })
            .where(eq(fiscalDocuments.id, docRow.id));

          await tx.insert(fiscalAttempts).values({
            organizationId: job.organizationId,
            fiscalDocumentId: docRow.id,
            fiscalJobId: job.id,
            attemptNumber: job.attempts,
            operation: "query",
            providerMode: docRow.providerMode,
            outcome: "authorized",
            authorityCode: queryRes.authorityCode,
            authorityMessage: queryRes.authorityMessage,
            responseHash: sha256Hex(queryRes.authorizedXml),
            latencyMs,
          });

          await tx.insert(fiscalEvents).values({
            organizationId: job.organizationId,
            locationId: job.locationId,
            fiscalDocumentId: docRow.id,
            eventType: "reconciled_authorized",
            summary: `Autorização recuperada via conciliação sem reenvio (protocolo ${queryRes.protocolNumber}).`,
          });

          await emitFiscalNotificationsTx({
            tx,
            organizationId: job.organizationId,
            locationId: job.locationId,
            commandId: docRow.commandId,
            fiscalDocumentId: docRow.id,
            dedupeKey: `${docRow.id}:authorized`,
            severity: "success",
            title: `${docLabel} nº ${docRow.documentNumber ?? ""} autorizada`,
            message: pdfFailed
              ? `Nota autorizada via conciliação (protocolo ${queryRes.protocolNumber}); PDF em processamento.`
              : `Nota autorizada via conciliação (protocolo ${queryRes.protocolNumber}).`,
            actionHref: `${unitBase}/fiscal`,
            actionLabel: "Ver nota",
            actorUserId: docRow.createdByUserId,
          });

          if (pdfFailed) {
            await tx
              .insert(fiscalJobs)
              .values({
                organizationId: job.organizationId,
                locationId: job.locationId,
                fiscalDocumentId: docRow.id,
                commandId: docRow.commandId,
                jobType: "regenerate_pdf",
                status: "queued",
                idempotencyKey: `job:${docRow.id}:pdf:v1`,
                attempts: 0,
                maxAttempts: 3,
                availableAt: new Date(),
              })
              .onConflictDoNothing();
          }

          await tx
            .update(fiscalJobs)
            .set({
              status: "completed",
              finishedAt: new Date(),
              latencyMs,
              claimedBy: null,
              leaseExpiresAt: null,
              updatedAt: new Date(),
            })
            .where(eq(fiscalJobs.id, job.id));

          await emitCommandPartialOrCompleteSummaryTx({
            tx,
            organizationId: job.organizationId,
            locationId: job.locationId,
            commandId: docRow.commandId,
            commandNumber: cmdNumber,
            unitBase,
            actorUserId: docRow.createdByUserId,
          });
        });

        metric("fiscal.job_processed", 1, {
          outcome: "reconciled_authorized",
          docType: docRow.documentType,
        });
        metric("fiscal.job_latency_ms", latencyMs, {
          docType: docRow.documentType,
        });
        return { outcome: "reconciled_authorized", latencyMs };
      }

      // Se autoridade não encontrou ou falhou tecnicamente -> backoff ou revisão manual
      await db.transaction(async (tx) => {
        await tx.insert(fiscalAttempts).values({
          organizationId: job.organizationId,
          fiscalDocumentId: docRow.id,
          fiscalJobId: job.id,
          attemptNumber: job.attempts,
          operation: "query",
          providerMode: docRow.providerMode,
          outcome: queryRes.kind,
          authorityCode: queryRes.authorityCode,
          authorityMessage: queryRes.authorityMessage,
          latencyMs,
        });

        const exhausted = job.attempts >= job.maxAttempts;
        await tx
          .update(fiscalDocuments)
          .set({
            processingStatus: exhausted ? "manual_review" : "reconciliation_required",
            rejectionCode: queryRes.authorityCode,
            rejectionMessage: queryRes.authorityMessage,
            updatedAt: new Date(),
          })
          .where(eq(fiscalDocuments.id, docRow.id));

        const backoffMs = Math.min(60_000, 1000 * 2 ** job.attempts);
        await tx
          .update(fiscalJobs)
          .set({
            status: exhausted ? "dead_letter" : "retry_scheduled",
            availableAt: new Date(Date.now() + backoffMs),
            claimedBy: null,
            leaseExpiresAt: null,
            lastErrorCode: queryRes.authorityCode,
            lastErrorMessage: queryRes.authorityMessage,
            updatedAt: new Date(),
          })
          .where(eq(fiscalJobs.id, job.id));
      });
      return { outcome: `reconcile_${queryRes.kind}`, latencyMs };
    }

    // =======================================================================
    // JOB TYPE: EMIT
    // =======================================================================
    if (docRow.officialStatus === "authorized" || docRow.officialStatus === "cancelled") {
      await db
        .update(fiscalJobs)
        .set({ status: "completed", finishedAt: new Date(), updatedAt: new Date() })
        .where(eq(fiscalJobs.id, job.id));
      return { outcome: "already_final", latencyMs: Math.round(performance.now() - startedMs) };
    }

    // Passo 1: Resolver certificado A1 no servidor
    const certResolved = await resolveActiveCertificateForSigningServerOnly({
      organizationId: job.organizationId,
      issuerId: issuerRow.id,
      expectedCnpj: issuerRow.cnpj,
    });

    // Passo 2: Pré-reservar numeração e persistir chave/XML assinado ANTES de chamar a autoridade!
    let reservedNumber = docRow.documentNumber;
    let reservedDpsNumber = docRow.dpsNumber;
    const series = docRow.series ?? "1";

    if (!reservedNumber || reservedNumber < 1) {
      await db.transaction(async (tx) => {
        reservedNumber = await allocateNextFiscalNumberTx({
          tx,
          organizationId: job.organizationId,
          issuerId: issuerRow.id,
          environment: docRow.environment,
          documentType: docRow.documentType,
          series,
        });
        reservedDpsNumber =
          docRow.documentType === "nfse" ? reservedNumber : null;

        await tx
          .update(fiscalDocuments)
          .set({
            certificateId: certResolved.certificateId,
            series,
            documentNumber: reservedNumber,
            dpsNumber: reservedDpsNumber,
            processingStatus: "processing",
            updatedAt: new Date(),
          })
          .where(eq(fiscalDocuments.id, docRow.id));
      });
    } else {
      await db
        .update(fiscalDocuments)
        .set({
          certificateId: certResolved.certificateId,
          processingStatus: "processing",
          updatedAt: new Date(),
        })
        .where(eq(fiscalDocuments.id, docRow.id));
    }

    adapterDoc.documentNumber = reservedNumber!;
    adapterDoc.dpsNumber = reservedDpsNumber;
    adapterDoc.series = series;

    // Passo 3: Montar XML, assinar com XMLDSig Enveloped e pré-persistir chave/XML antes de transmitir
    const prepared = await adapter.prepareAndSign({
      doc: adapterDoc,
      cert: certResolved.parsed,
    });

    await db.transaction(async (tx) => {
      await tx
        .update(fiscalDocuments)
        .set({
          accessKey: prepared.accessKey,
          qrCodeUrl: prepared.qrCodeUrl ?? docRow.qrCodeUrl,
          processingStatus: "awaiting_authority",
          updatedAt: new Date(),
        })
        .where(eq(fiscalDocuments.id, docRow.id));

      if (prepared.dpsXml) {
        await persistArtifactTx({
          tx,
          organizationId: job.organizationId,
          locationId: job.locationId,
          fiscalDocumentId: docRow.id,
          artifact: {
            artifactKind: "dps_xml",
            contentType: "application/xml",
            filename: `dps-${reservedNumber}.xml`,
            content: Buffer.from(prepared.dpsXml, "utf8"),
          },
          isSimulation: docRow.isSimulation,
        });
      }

      await persistArtifactTx({
        tx,
        organizationId: job.organizationId,
        locationId: job.locationId,
        fiscalDocumentId: docRow.id,
        artifact: {
          artifactKind: "signed_xml",
          contentType: "application/xml",
          filename: `${docRow.documentType}-${reservedNumber}-assinado.xml`,
          content: Buffer.from(prepared.signedXml, "utf8"),
        },
        isSimulation: docRow.isSimulation,
      });

      await tx.insert(fiscalEvents).values({
        organizationId: job.organizationId,
        locationId: job.locationId,
        fiscalDocumentId: docRow.id,
        eventType: "signed_and_reserved",
        summary: `Número ${reservedNumber} (série ${series}) reservado e XML assinado com certificado A1 pelo worker ${workerId}.`,
        metadata: { series, documentNumber: reservedNumber },
      });
    });

    adapterDoc.accessKey = prepared.accessKey;
    adapterDoc.qrCodeUrl = prepared.qrCodeUrl ?? null;

    // Passo 4: Transmissão (sempre simulada no ambiente de homologação/demo!)
    const transmitRes = await adapter.transmit({
      doc: adapterDoc,
      prepared,
    });
    const latencyMs = Math.round(performance.now() - startedMs);

    if (transmitRes.kind === "authorized") {
      // Gera PDF auxiliar; se falhar PDF após autorização, nota CONTINUA autorizada!
      let pdfArt: FiscalGeneratedArtifact | null = null;
      let pdfFailed = false;
      try {
        if (fiscalSimulator.consumePdfFailure(docRow.id)) {
          throw new Error("PDF_SIMULATED_FAILURE");
        }
        pdfArt = await adapter.generatePdf({
          doc: adapterDoc,
          protocolNumber: transmitRes.protocolNumber,
          verificationCode: transmitRes.verificationCode,
          authorizedAt: transmitRes.authorizedAt,
          accessKey: prepared.accessKey,
          qrCodeUrl: transmitRes.qrCodeUrl ?? prepared.qrCodeUrl ?? null,
        });
      } catch {
        pdfFailed = true;
      }

      await db.transaction(async (tx) => {
        await persistArtifactTx({
          tx,
          organizationId: job.organizationId,
          locationId: job.locationId,
          fiscalDocumentId: docRow.id,
          artifact: {
            artifactKind: "authorized_xml",
            contentType: "application/xml",
            filename: `${docRow.documentType}-${reservedNumber}-autorizado.xml`,
            content: Buffer.from(transmitRes.authorizedXml, "utf8"),
          },
          isSimulation: docRow.isSimulation,
        });
        if (pdfArt) {
          await persistArtifactTx({
            tx,
            organizationId: job.organizationId,
            locationId: job.locationId,
            fiscalDocumentId: docRow.id,
            artifact: pdfArt,
            isSimulation: docRow.isSimulation,
          });
        }

        await tx
          .update(fiscalDocuments)
          .set({
            officialStatus: "authorized",
            processingStatus: "completed",
            protocolNumber: transmitRes.protocolNumber,
            verificationCode: transmitRes.verificationCode,
            authorizedAt: transmitRes.authorizedAt,
            qrCodeUrl: transmitRes.qrCodeUrl ?? prepared.qrCodeUrl ?? docRow.qrCodeUrl,
            pdfStatus: pdfFailed ? "failed" : "ready",
            rejectionCode: null,
            rejectionMessage: null,
            version: docRow.version + 1,
            updatedAt: new Date(),
          })
          .where(eq(fiscalDocuments.id, docRow.id));

        await tx.insert(fiscalAttempts).values({
          organizationId: job.organizationId,
          fiscalDocumentId: docRow.id,
          fiscalJobId: job.id,
          attemptNumber: job.attempts,
          operation: "emit",
          providerMode: docRow.providerMode,
          outcome: "authorized",
          httpStatus: transmitRes.httpStatus,
          authorityCode: transmitRes.authorityCode,
          authorityMessage: transmitRes.authorityMessage,
          requestHash: prepared.requestHash,
          responseHash: sha256Hex(transmitRes.authorizedXml),
          latencyMs,
        });

        await tx.insert(fiscalEvents).values({
          organizationId: job.organizationId,
          locationId: job.locationId,
          fiscalDocumentId: docRow.id,
          eventType: "authorized",
          summary: `${docLabel} nº ${reservedNumber} autorizada (protocolo ${transmitRes.protocolNumber})${pdfFailed ? " — PDF em processamento" : ""}.`,
        });

        await emitFiscalNotificationsTx({
          tx,
          organizationId: job.organizationId,
          locationId: job.locationId,
          commandId: docRow.commandId,
          fiscalDocumentId: docRow.id,
          dedupeKey: `${docRow.id}:authorized`,
          severity: "success",
          title: `${docLabel} nº ${reservedNumber} autorizada`,
          message: pdfFailed
            ? `Nota autorizada na Comanda #${cmdNumber}; PDF auxiliar em reprocessamento.`
            : `Nota autorizada na Comanda #${cmdNumber} (protocolo ${transmitRes.protocolNumber}).`,
          actionHref: `${unitBase}/fiscal`,
          actionLabel: "Ver nota",
          actorUserId: docRow.createdByUserId,
        });

        if (pdfFailed) {
          await tx
            .insert(fiscalJobs)
            .values({
              organizationId: job.organizationId,
              locationId: job.locationId,
              fiscalDocumentId: docRow.id,
              commandId: docRow.commandId,
              jobType: "regenerate_pdf",
              status: "queued",
              idempotencyKey: `job:${docRow.id}:pdf:v1`,
              attempts: 0,
              maxAttempts: 3,
              availableAt: new Date(),
            })
            .onConflictDoNothing();
        }

        await tx
          .update(fiscalJobs)
          .set({
            status: "completed",
            finishedAt: new Date(),
            latencyMs,
            claimedBy: null,
            leaseExpiresAt: null,
            updatedAt: new Date(),
          })
          .where(eq(fiscalJobs.id, job.id));

        await emitCommandPartialOrCompleteSummaryTx({
          tx,
          organizationId: job.organizationId,
          locationId: job.locationId,
          commandId: docRow.commandId,
          commandNumber: cmdNumber,
          unitBase,
          actorUserId: docRow.createdByUserId,
        });
      });

      metric("fiscal.job_processed", 1, {
        outcome: "authorized",
        docType: docRow.documentType,
      });
      metric("fiscal.job_latency_ms", latencyMs, {
        docType: docRow.documentType,
      });
      return { outcome: "authorized", latencyMs };
    }

    // Rejeição funcional (NÃO entra em retry infinito!)
    if (
      transmitRes.kind === "rejected_fixable" ||
      transmitRes.kind === "rejected_final"
    ) {
      await db.transaction(async (tx) => {
        await tx
          .update(fiscalDocuments)
          .set({
            officialStatus: transmitRes.kind,
            processingStatus: "completed",
            rejectionCode: transmitRes.authorityCode,
            rejectionMessage: transmitRes.authorityMessage,
            version: docRow.version + 1,
            updatedAt: new Date(),
          })
          .where(eq(fiscalDocuments.id, docRow.id));

        await tx.insert(fiscalAttempts).values({
          organizationId: job.organizationId,
          fiscalDocumentId: docRow.id,
          fiscalJobId: job.id,
          attemptNumber: job.attempts,
          operation: "emit",
          providerMode: docRow.providerMode,
          outcome: transmitRes.kind,
          httpStatus: transmitRes.httpStatus,
          authorityCode: transmitRes.authorityCode,
          authorityMessage: transmitRes.authorityMessage,
          requestHash: prepared.requestHash,
          latencyMs,
        });

        await tx.insert(fiscalEvents).values({
          organizationId: job.organizationId,
          locationId: job.locationId,
          fiscalDocumentId: docRow.id,
          eventType: transmitRes.kind,
          summary: `Emissão rejeitada (${transmitRes.authorityCode}): ${transmitRes.authorityMessage}`,
        });

        await emitFiscalNotificationsTx({
          tx,
          organizationId: job.organizationId,
          locationId: job.locationId,
          commandId: docRow.commandId,
          fiscalDocumentId: docRow.id,
          dedupeKey: `${docRow.id}:rejected:v${docRow.version + 1}`,
          severity: "destructive",
          title: `Emissão rejeitada — ${docLabel} (Comanda #${cmdNumber})`,
          message: `${transmitRes.authorityCode}: ${transmitRes.authorityMessage}`,
          actionHref: `${unitBase}/fiscal`,
          actionLabel: "Ver pendências",
          actorUserId: docRow.createdByUserId,
        });

        await tx
          .update(fiscalJobs)
          .set({
            status: "completed",
            finishedAt: new Date(),
            latencyMs,
            claimedBy: null,
            leaseExpiresAt: null,
            lastErrorCode: transmitRes.authorityCode,
            lastErrorMessage: transmitRes.authorityMessage,
            updatedAt: new Date(),
          })
          .where(eq(fiscalJobs.id, job.id));

        await emitCommandPartialOrCompleteSummaryTx({
          tx,
          organizationId: job.organizationId,
          locationId: job.locationId,
          commandId: docRow.commandId,
          commandNumber: cmdNumber,
          unitBase,
          actorUserId: docRow.createdByUserId,
        });
      });

      metric("fiscal.job_processed", 1, {
        outcome: transmitRes.kind,
        docType: docRow.documentType,
      });
      return { outcome: transmitRes.kind, latencyMs };
    }

    // Resposta perdida após envio -> conciliação obrigatória por chave/DPS (NUNCA vira rejeição!)
    if (transmitRes.kind === "lost_response") {
      await db.transaction(async (tx) => {
        await tx
          .update(fiscalDocuments)
          .set({
            processingStatus: "reconciliation_required",
            rejectionCode: transmitRes.authorityCode,
            rejectionMessage: transmitRes.authorityMessage,
            updatedAt: new Date(),
          })
          .where(eq(fiscalDocuments.id, docRow.id));

        await tx.insert(fiscalAttempts).values({
          organizationId: job.organizationId,
          fiscalDocumentId: docRow.id,
          fiscalJobId: job.id,
          attemptNumber: job.attempts,
          operation: "emit",
          providerMode: docRow.providerMode,
          outcome: "lost_response",
          httpStatus: transmitRes.httpStatus,
          authorityCode: transmitRes.authorityCode,
          authorityMessage: transmitRes.authorityMessage,
          requestHash: prepared.requestHash,
          latencyMs,
        });

        await tx.insert(fiscalEvents).values({
          organizationId: job.organizationId,
          locationId: job.locationId,
          fiscalDocumentId: docRow.id,
          eventType: "reconciliation_required",
          summary:
            "Retorno perdido após envio; consulta de conciliação agendada antes de qualquer reenvio.",
        });

        await emitFiscalNotificationsTx({
          tx,
          organizationId: job.organizationId,
          locationId: job.locationId,
          commandId: docRow.commandId,
          fiscalDocumentId: docRow.id,
          dedupeKey: `${docRow.id}:reconcile_required`,
          severity: "warning",
          title: `${docLabel} aguardando conciliação`,
          message: `Comanda #${cmdNumber}: retorno da autoridade em análise. O sistema consultará antes de reenviar.`,
          actionHref: `${unitBase}/fiscal`,
          actionLabel: "Ver fila fiscal",
          actorUserId: docRow.createdByUserId,
        });

        await tx
          .update(fiscalJobs)
          .set({
            status: "completed",
            finishedAt: new Date(),
            latencyMs,
            claimedBy: null,
            leaseExpiresAt: null,
            lastErrorCode: transmitRes.authorityCode,
            lastErrorMessage: transmitRes.authorityMessage,
            updatedAt: new Date(),
          })
          .where(eq(fiscalJobs.id, job.id));

        await tx
          .insert(fiscalJobs)
          .values({
            organizationId: job.organizationId,
            locationId: job.locationId,
            fiscalDocumentId: docRow.id,
            commandId: docRow.commandId,
            jobType: "reconcile",
            status: "queued",
            idempotencyKey: `job:${docRow.id}:reconcile:${job.attempts}`,
            attempts: 0,
            maxAttempts: 5,
            availableAt: new Date(),
          })
          .onConflictDoNothing();
      });

      return { outcome: "reconciliation_enqueued", latencyMs };
    }

    // Timeout ou erro técnico temporário -> backoff exponencial até maxAttempts, depois revisão manual
    const exhausted = job.attempts >= job.maxAttempts;
    const backoffMs = Math.min(60_000, 1000 * 2 ** job.attempts);

    await db.transaction(async (tx) => {
      await tx.insert(fiscalAttempts).values({
        organizationId: job.organizationId,
        fiscalDocumentId: docRow.id,
        fiscalJobId: job.id,
        attemptNumber: job.attempts,
        operation: "emit",
        providerMode: docRow.providerMode,
        outcome: transmitRes.kind,
        httpStatus: transmitRes.httpStatus,
        authorityCode: transmitRes.authorityCode,
        authorityMessage: transmitRes.authorityMessage,
        requestHash: prepared.requestHash,
        latencyMs,
      });

      await tx
        .update(fiscalDocuments)
        .set({
          processingStatus: exhausted ? "manual_review" : "retry_scheduled",
          rejectionCode: transmitRes.authorityCode,
          rejectionMessage: transmitRes.authorityMessage,
          updatedAt: new Date(),
        })
        .where(eq(fiscalDocuments.id, docRow.id));

      await tx
        .update(fiscalJobs)
        .set({
          status: exhausted ? "dead_letter" : "retry_scheduled",
          availableAt: new Date(Date.now() + backoffMs),
          claimedBy: null,
          leaseExpiresAt: null,
          lastErrorCode: transmitRes.authorityCode,
          lastErrorMessage: transmitRes.authorityMessage,
          updatedAt: new Date(),
        })
        .where(eq(fiscalJobs.id, job.id));

      if (exhausted) {
        await tx.insert(fiscalEvents).values({
          organizationId: job.organizationId,
          locationId: job.locationId,
          fiscalDocumentId: docRow.id,
          eventType: "moved_to_manual_review",
          summary: `Limite de ${job.maxAttempts} tentativas técnicas atingido; encaminhado para revisão manual.`,
        });
        await emitFiscalNotificationsTx({
          tx,
          organizationId: job.organizationId,
          locationId: job.locationId,
          commandId: docRow.commandId,
          fiscalDocumentId: docRow.id,
          dedupeKey: `${docRow.id}:manual_review`,
          severity: "warning",
          title: `${docLabel} requer revisão manual`,
          message: `Comanda #${cmdNumber}: instabilidade técnica persistente após ${job.maxAttempts} tentativas.`,
          actionHref: `${unitBase}/fiscal`,
          actionLabel: "Revisar pendência",
          actorUserId: docRow.createdByUserId,
        });
      }
    });

    metric("fiscal.job_processed", 1, {
      outcome: exhausted ? "manual_review" : "retry_scheduled",
      docType: docRow.documentType,
    });
    return {
      outcome: exhausted ? "manual_review" : "retry_scheduled",
      latencyMs,
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - startedMs);
    const errMsg =
      err instanceof Error ? err.message.slice(0, 240) : "Erro interno no worker fiscal.";
    const exhausted = job.attempts >= job.maxAttempts;
    const backoffMs = Math.min(60_000, 1000 * 2 ** job.attempts);

    await db.transaction(async (tx) => {
      await tx
        .update(fiscalDocuments)
        .set({
          processingStatus: exhausted ? "manual_review" : "retry_scheduled",
          rejectionCode: "WORKER_ERROR",
          rejectionMessage: errMsg,
          updatedAt: new Date(),
        })
        .where(eq(fiscalDocuments.id, job.fiscalDocumentId));
      await tx
        .update(fiscalJobs)
        .set({
          status: exhausted ? "dead_letter" : "retry_scheduled",
          availableAt: new Date(Date.now() + backoffMs),
          claimedBy: null,
          leaseExpiresAt: null,
          lastErrorCode: "WORKER_ERROR",
          lastErrorMessage: errMsg,
          updatedAt: new Date(),
        })
        .where(eq(fiscalJobs.id, job.id));
    });
    return { outcome: "worker_error", latencyMs };
  }
}

/**
 * Varredura durável da fila fiscal (reutilizada por despacho imediato pós-commit,
 * cron protegido de reconciliação e testes determinísticos).
 */
export async function processPendingFiscalJobsBatch(params: {
  workerId: string;
  maxJobs?: number;
  leaseSeconds?: number;
  organizationId?: string;
  fiscalDocumentId?: string;
}): Promise<{ processed: number; outcomes: string[] }> {
  const maxJobs = params.maxJobs ?? 10;
  const outcomes: string[] = [];

  for (let i = 0; i < maxJobs; i++) {
    const claimed = await claimNextFiscalJob({
      workerId: params.workerId,
      leaseSeconds: params.leaseSeconds,
      organizationId: params.organizationId,
      fiscalDocumentId: params.fiscalDocumentId,
    });
    if (!claimed) break;
    const res = await executeClaimedFiscalJob(claimed, params.workerId);
    outcomes.push(res.outcome);
  }

  return { processed: outcomes.length, outcomes };
}

/**
 * Disparo best-effort imediatamente após o commit do checkout (fora da transação).
 * Se falhar ou for interrompido, a fila durável no PostgreSQL garante a recuperação.
 */
export function dispatchFiscalJobsBestEffort(params: {
  organizationId: string;
  commandId: string;
}): void {
  if (process.env.FISCAL_DISABLE_AUTO_DISPATCH === "true") {
    return;
  }
  const workerId = `inline-dispatch-${params.commandId.slice(0, 8)}`;
  void processPendingFiscalJobsBatch({
    workerId,
    maxJobs: 6,
    organizationId: params.organizationId,
  }).catch(() => {
    // Nunca propaga erro de background; a varredura durável/cron recupera jobs pendentes.
  });
}

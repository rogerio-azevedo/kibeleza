import crypto from "node:crypto";
import type { FiscalDocumentType } from "@/db/schema/fiscal";
import type {
  FiscalCancelOutcome,
  FiscalQueryOutcome,
  FiscalTransmitOutcome,
} from "./adapter-contract";

export type SimulatorBehavior =
  | { type: "authorize" }
  | { type: "reject_fixable"; code?: string; message?: string }
  | { type: "reject_final"; code?: string; message?: string }
  | { type: "timeout"; code?: string; message?: string }
  | { type: "technical_error"; code?: string; message?: string }
  | { type: "lost_response_after_auth" }
  | { type: "pdf_fail_once" }
  | { type: "cancel_reject"; code?: string; message?: string };

type AuthorizedAuthorityEntry = {
  accessKey: string;
  documentType: FiscalDocumentType;
  protocolNumber: string;
  verificationCode: string;
  authorizedAt: Date;
  authorizedXml: string;
  cancelled: boolean;
};

/**
 * Simulador determinístico em memória para testes de integração e demo local.
 * Simula autoridade fiscal (SEFIN Nacional / SEFAZ) sem jamais efetuar transmissão real.
 * Mantém registro interno por chave/DPS para provar reconciliação de resposta perdida.
 */
class DeterministicFiscalSimulator {
  private readonly authorityRecords = new Map<string, AuthorizedAuthorityEntry>();
  private readonly queuedByDocType = new Map<
    FiscalDocumentType,
    SimulatorBehavior[]
  >();
  private readonly queuedByCommandId = new Map<string, SimulatorBehavior[]>();
  private readonly queuedByDocumentId = new Map<string, SimulatorBehavior[]>();
  private readonly pdfFailOnceDocIds = new Set<string>();
  private readonly cancelRejectDocIds = new Map<
    string,
    { code: string; message: string }
  >();

  reset(): void {
    this.authorityRecords.clear();
    this.queuedByDocType.clear();
    this.queuedByCommandId.clear();
    this.queuedByDocumentId.clear();
    this.pdfFailOnceDocIds.clear();
    this.cancelRejectDocIds.clear();
  }

  enqueueForDocumentType(
    docType: FiscalDocumentType,
    behavior: SimulatorBehavior,
  ): void {
    const arr = this.queuedByDocType.get(docType) ?? [];
    arr.push(behavior);
    this.queuedByDocType.set(docType, arr);
  }

  enqueueForCommand(commandId: string, behavior: SimulatorBehavior): void {
    const arr = this.queuedByCommandId.get(commandId) ?? [];
    arr.push(behavior);
    this.queuedByCommandId.set(commandId, arr);
  }

  enqueueForDocument(documentId: string, behavior: SimulatorBehavior): void {
    const arr = this.queuedByDocumentId.get(documentId) ?? [];
    arr.push(behavior);
    this.queuedByDocumentId.set(documentId, arr);
  }

  programPdfFailOnce(documentId: string): void {
    this.pdfFailOnceDocIds.add(documentId);
  }

  programCancelReject(
    documentId: string,
    code = "501",
    message = "Prazo regulamentar de cancelamento expirado (simulação).",
  ): void {
    this.cancelRejectDocIds.set(documentId, { code, message });
  }

  consumePdfFailure(documentId: string): boolean {
    if (this.pdfFailOnceDocIds.has(documentId)) {
      this.pdfFailOnceDocIds.delete(documentId);
      return true;
    }
    return false;
  }

  private popBehavior(params: {
    documentId: string;
    commandId: string;
    documentType: FiscalDocumentType;
  }): SimulatorBehavior {
    const byDoc = this.queuedByDocumentId.get(params.documentId);
    if (byDoc && byDoc.length > 0) return byDoc.shift()!;

    const byCmd = this.queuedByCommandId.get(params.commandId);
    if (byCmd && byCmd.length > 0) return byCmd.shift()!;

    const byType = this.queuedByDocType.get(params.documentType);
    if (byType && byType.length > 0) return byType.shift()!;

    return { type: "authorize" };
  }

  simulateTransmit(params: {
    documentId: string;
    commandId: string;
    documentType: FiscalDocumentType;
    accessKey: string;
    signedXml: string;
    qrCodeUrl?: string | null;
    wrapAuthorizedXml: (meta: {
      protocolNumber: string;
      verificationCode: string;
      authorizedAt: Date;
    }) => string;
  }): FiscalTransmitOutcome {
    const behavior = this.popBehavior(params);

    if (behavior.type === "pdf_fail_once") {
      this.pdfFailOnceDocIds.add(params.documentId);
    }

    if (behavior.type === "reject_fixable") {
      return {
        kind: "rejected_fixable",
        authorityCode: behavior.code ?? "E0160",
        authorityMessage:
          behavior.message ??
          "Classificação fiscal ou dados do destinatário inválidos (erro corrigível na simulação).",
        httpStatus: 422,
      };
    }

    if (behavior.type === "reject_final") {
      return {
        kind: "rejected_final",
        authorityCode: behavior.code ?? "204",
        authorityMessage:
          behavior.message ??
          "Rejeição definitiva registrada pela autoridade simulada.",
        httpStatus: 422,
      };
    }

    if (behavior.type === "timeout") {
      return {
        kind: "timeout",
        authorityCode: behavior.code ?? "ETIMEDOUT",
        authorityMessage:
          behavior.message ??
          "Tempo esgotado na comunicação com o webservice fiscal (simulação).",
        httpStatus: 504,
      };
    }

    if (behavior.type === "technical_error") {
      return {
        kind: "technical_error",
        authorityCode: behavior.code ?? "503",
        authorityMessage:
          behavior.message ??
          "Serviço fiscal temporariamente indisponível (simulação).",
        httpStatus: 503,
      };
    }

    const authorizedAt = new Date();
    const hashSeed = crypto
      .createHash("sha256")
      .update(`${params.accessKey}:${params.documentType}`)
      .digest("hex");
    const protocolNumber = `151${hashSeed.replace(/[a-f]/g, (c) => String(parseInt(c, 16) % 10)).slice(0, 12)}`;
    const verificationCode = hashSeed.slice(0, 8).toUpperCase();
    const authorizedXml = params.wrapAuthorizedXml({
      protocolNumber,
      verificationCode,
      authorizedAt,
    });

    this.authorityRecords.set(params.accessKey, {
      accessKey: params.accessKey,
      documentType: params.documentType,
      protocolNumber,
      verificationCode,
      authorizedAt,
      authorizedXml,
      cancelled: false,
    });

    if (behavior.type === "lost_response_after_auth") {
      // Autoridade AUTORIZOU e gravou o documento, mas a resposta se perdeu no meio do caminho!
      return {
        kind: "lost_response",
        authorityCode: "ECONNRESET",
        authorityMessage:
          "Conexão interrompida após envio — conciliação obrigatória por chave/DPS antes de qualquer reenvio.",
        httpStatus: 502,
      };
    }

    return {
      kind: "authorized",
      protocolNumber,
      verificationCode,
      authorizedAt,
      authorizedXml,
      authorityCode: "100",
      authorityMessage: "Autorizado o uso do documento fiscal (SIMULAÇÃO HOMOLOGAÇÃO).",
      httpStatus: 200,
      qrCodeUrl: params.qrCodeUrl ?? null,
    };
  }

  simulateQuery(accessKey: string): FiscalQueryOutcome {
    const record = this.authorityRecords.get(accessKey);
    if (!record) {
      return {
        kind: "not_found",
        authorityCode: "217",
        authorityMessage: "Documento não consta na base da autoridade simulada.",
      };
    }
    return {
      kind: "authorized",
      protocolNumber: record.protocolNumber,
      verificationCode: record.verificationCode,
      authorizedAt: record.authorizedAt,
      authorizedXml: record.authorizedXml,
      authorityCode: "100",
      authorityMessage:
        "Autorização confirmada via consulta de conciliação (SIMULAÇÃO).",
    };
  }

  simulateCancel(params: {
    documentId: string;
    accessKey: string;
    reason: string;
    wrapCancelXml: (meta: {
      cancellationProtocol: string;
      cancelledAt: Date;
    }) => string;
  }): FiscalCancelOutcome {
    const programmedReject = this.cancelRejectDocIds.get(params.documentId);
    if (programmedReject) {
      this.cancelRejectDocIds.delete(params.documentId);
      return {
        kind: "rejected",
        authorityCode: programmedReject.code,
        authorityMessage: programmedReject.message,
      };
    }

    const record = this.authorityRecords.get(params.accessKey);
    const cancelledAt = new Date();
    const cancellationProtocol = `135${crypto.randomInt(100_000_000_000, 999_999_999_999)}`;
    if (record) {
      record.cancelled = true;
    }

    return {
      kind: "cancelled",
      cancellationProtocol,
      cancelledAt,
      cancelXml: params.wrapCancelXml({ cancellationProtocol, cancelledAt }),
      authorityCode: "135",
      authorityMessage: "Evento de cancelamento homologado (SIMULAÇÃO).",
    };
  }
}

export const fiscalSimulator = new DeterministicFiscalSimulator();

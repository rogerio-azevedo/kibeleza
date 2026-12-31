import "server-only";
import type {
  FiscalCancelOutcome,
  FiscalDocumentAdapter,
  FiscalDocumentRecordForAdapter,
  FiscalGeneratedArtifact,
  FiscalPreparedPayload,
  FiscalQueryOutcome,
  FiscalTransmitOutcome,
} from "../adapter-contract";
import { sha256Hex } from "../crypto";
import { fiscalSimulator } from "../simulator";
import { signFiscalXml } from "../xml-signer";
import { generateDanfsePdf } from "./nfse-danfse-pdf";
import {
  buildNfseAuthorizedXml,
  buildNfseCancelRequestXml,
  buildNfseDpsXml,
  validateNfseSnapshot,
} from "./nfse-xml";

/**
 * Adaptador especialista de NFS-e Padrão Nacional (04G.3):
 * - Prepara DPS versionada (NT004 / NT009 com IBS/CBS) em centavos inteiros.
 * - Assina `infDPS` e eventos de cancelamento (`infPedReg`) via XMLDSig Enveloped A1.
 * - Em homologação/demo opera sobre o simulador determinístico SEFIN Nacional.
 * - Bloqueia transmissão real em produção salvo opt-in explícito após homologação.
 * - Gera DANFSe A4 real em PDF (`pdf-lib` + QR Code) com marca d'água de simulação/homologação.
 */
export const nfseNationalAdapter: FiscalDocumentAdapter = {
  documentType: "nfse",

  async prepareAndSign({ doc, cert }): Promise<FiscalPreparedPayload> {
    const check = validateNfseSnapshot(doc);
    if (!check.valid) {
      // Ainda retorna payload rastreável; a validação será refletida na etapa de transmissão como rejected_fixable
      const fallbackKey = doc.accessKey ?? `INVALID-${doc.id}`;
      return {
        accessKey: fallbackKey,
        dpsNumber: doc.dpsNumber ?? doc.documentNumber,
        documentNumber: doc.documentNumber,
        series: doc.series,
        signedXml: `<ValidationFailed code="${check.code}">${check.message}</ValidationFailed>`,
        dpsXml: undefined,
        qrCodeUrl: null,
        requestHash: sha256Hex(`${check.code}:${check.message}`),
      };
    }

    const built = buildNfseDpsXml({ doc });
    const signedXml = signFiscalXml({
      xml: built.dpsXml,
      referenceTag: "infDPS",
      certPem: cert.certPem,
      keyPem: cert.keyPem,
    });

    return {
      accessKey: built.accessKey,
      dpsNumber: doc.dpsNumber ?? doc.documentNumber,
      documentNumber: doc.documentNumber,
      series: doc.series,
      signedXml,
      dpsXml: built.dpsXml,
      qrCodeUrl: built.qrCodeUrl,
      requestHash: sha256Hex(signedXml),
    };
  },

  async transmit({ doc, prepared }): Promise<FiscalTransmitOutcome> {
    const check = validateNfseSnapshot(doc);
    if (!check.valid) {
      return {
        kind: "rejected_fixable",
        authorityCode: check.code,
        authorityMessage: check.message,
        httpStatus: 422,
      };
    }

    if (!doc.isSimulation) {
      if (process.env.FISCAL_ALLOW_LIVE_PRODUCTION_TRANSMISSION !== "true") {
        return {
          kind: "technical_error",
          authorityCode: "LIVE_TRANSMISSION_BLOCKED",
          authorityMessage:
            "Transmissão real para SEFIN Nacional bloqueada até conclusão do gate de homologação e liberação explícita.",
          httpStatus: 403,
        };
      }
      return {
        kind: "technical_error",
        authorityCode: "SEFIN_LIVE_NOT_CONFIGURED",
        authorityMessage:
          "Transporte mTLS de produção SEFIN Nacional requer credenciamento municipal e endpoint oficial homologado.",
        httpStatus: 501,
      };
    }

    const schemaVersion: "1.00" | "1.01" =
      doc.layoutVersion === "nt004" ? "1.00" : "1.01";

    return fiscalSimulator.simulateTransmit({
      documentId: doc.id,
      commandId: doc.commandId,
      documentType: "nfse",
      accessKey: prepared.accessKey,
      signedXml: prepared.signedXml,
      qrCodeUrl: prepared.qrCodeUrl,
      wrapAuthorizedXml: ({ protocolNumber, verificationCode, authorizedAt }) =>
        buildNfseAuthorizedXml({
          doc,
          signedDpsXml: prepared.signedXml,
          accessKey: prepared.accessKey,
          protocolNumber,
          verificationCode,
          authorizedAt,
          schemaVersion,
        }),
    });
  },

  async queryByKey({ accessKey }): Promise<FiscalQueryOutcome> {
    return fiscalSimulator.simulateQuery(accessKey);
  },

  async cancel({ doc, cert, reason }): Promise<FiscalCancelOutcome> {
    const accessKey = doc.accessKey ?? doc.id;
    const rawEventXml = buildNfseCancelRequestXml({
      doc,
      accessKey,
      reason,
    });
    const signedCancelReqXml = signFiscalXml({
      xml: rawEventXml,
      referenceTag: "infPedReg",
      certPem: cert.certPem,
      keyPem: cert.keyPem,
    });

    return fiscalSimulator.simulateCancel({
      documentId: doc.id,
      accessKey,
      reason,
      wrapCancelXml: ({ cancellationProtocol, cancelledAt }) => {
        const stripped = signedCancelReqXml.replace(/^<\?xml[^>]*\?>\s*/i, "");
        return `<?xml version="1.0" encoding="UTF-8"?><evento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.00"><infEvento Id="EVT${accessKey}101101"><verAplic>SEFIN-NACIONAL-SIM</verAplic><ambGer>${doc.environment === "producao" ? "1" : "2"}</ambGer><nProt>${cancellationProtocol}</nProt><dhProc>${cancelledAt.toISOString()}</dhProc>${stripped}</infEvento></evento>`;
      },
    });
  },

  async generatePdf({
    doc,
    protocolNumber,
    verificationCode,
    authorizedAt,
    accessKey,
    qrCodeUrl,
  }): Promise<FiscalGeneratedArtifact> {
    const content = await generateDanfsePdf({
      doc: doc as FiscalDocumentRecordForAdapter,
      protocolNumber,
      verificationCode,
      authorizedAt,
      accessKey,
      qrCodeUrl: qrCodeUrl ?? doc.qrCodeUrl,
    });
    return {
      artifactKind: "danfse_pdf",
      contentType: "application/pdf",
      filename: `danfse-nfse-${doc.documentNumber}.pdf`,
      content,
    };
  },
};

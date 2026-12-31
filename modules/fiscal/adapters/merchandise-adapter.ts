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
import { generateDanfe55Pdf, generateDanfeNfce65Pdf } from "./nfe-danfe-pdf";
import {
  buildNfe55Xml,
  buildNfeCancelEventXml,
  buildNfeProcXml,
  buildNfce65Xml,
  injectInfNFeSuplBeforeSignature,
  validateMerchandiseSnapshot,
} from "./nfe-xml";

function createMerchandiseAdapter(
  documentType: "nfe_55" | "nfce_65",
): FiscalDocumentAdapter {
  const isNfce = documentType === "nfce_65";

  return {
    documentType,

    async prepareAndSign({ doc, cert }): Promise<FiscalPreparedPayload> {
      const check = validateMerchandiseSnapshot(doc);
      if (!check.valid) {
        return {
          accessKey: doc.accessKey ?? `INVALID-${doc.id}`,
          dpsNumber: null,
          documentNumber: doc.documentNumber,
          series: doc.series,
          signedXml: `<ValidationFailed code="${check.code}">${check.message}</ValidationFailed>`,
          qrCodeUrl: null,
          requestHash: sha256Hex(`${check.code}:${check.message}`),
        };
      }

      const built = isNfce ? buildNfce65Xml({ doc }) : buildNfe55Xml({ doc });

      // Assina `infNFe` via XMLDSig Enveloped A1
      let signedXml = signFiscalXml({
        xml: built.unsignedNfeXml,
        referenceTag: "infNFe",
        certPem: cert.certPem,
        keyPem: cert.keyPem,
      });

      // Para NFC-e 65: insere `<infNFeSupl>` com QR Code v2 + `<urlChave>` antes de `<Signature>` (schema SEFAZ 4.00)
      if (isNfce && built.infNFeSuplXml) {
        signedXml = injectInfNFeSuplBeforeSignature(
          signedXml,
          built.infNFeSuplXml,
        );
      }

      return {
        accessKey: built.accessKeyInfo.accessKey,
        dpsNumber: null,
        documentNumber: doc.documentNumber,
        series: built.accessKeyInfo.series,
        signedXml,
        qrCodeUrl: built.qrCodeUrl,
        requestHash: sha256Hex(signedXml),
      };
    },

    async transmit({ doc, prepared }): Promise<FiscalTransmitOutcome> {
      const check = validateMerchandiseSnapshot(doc);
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
              "Transmissão real para SEFAZ bloqueada até conclusão da homologação técnica, credenciamento estadual e aprovação contábil.",
            httpStatus: 403,
          };
        }
        return {
          kind: "technical_error",
          authorityCode: "SEFAZ_LIVE_NOT_CONFIGURED",
          authorityMessage:
            "Transporte SOAP mTLS de produção SEFAZ requer credenciamento e certificação de contingência homologados.",
          httpStatus: 501,
        };
      }

      return fiscalSimulator.simulateTransmit({
        documentId: doc.id,
        commandId: doc.commandId,
        documentType,
        accessKey: prepared.accessKey,
        signedXml: prepared.signedXml,
        qrCodeUrl: prepared.qrCodeUrl,
        wrapAuthorizedXml: ({ protocolNumber, authorizedAt }) =>
          buildNfeProcXml({
            doc,
            signedNfeXml: prepared.signedXml,
            accessKey: prepared.accessKey,
            protocolNumber,
            authorizedAt,
          }),
      });
    },

    async queryByKey({ accessKey }): Promise<FiscalQueryOutcome> {
      return fiscalSimulator.simulateQuery(accessKey);
    },

    async cancel({ doc, cert, reason }): Promise<FiscalCancelOutcome> {
      const accessKey = doc.accessKey ?? doc.id;
      const rawEvent = buildNfeCancelEventXml({
        doc,
        accessKey,
        protocolNumber: doc.protocolNumber ?? "000000000000000",
        reason,
      });
      const signedEvent = signFiscalXml({
        xml: rawEvent,
        referenceTag: "infEvento",
        certPem: cert.certPem,
        keyPem: cert.keyPem,
      });

      return fiscalSimulator.simulateCancel({
        documentId: doc.id,
        accessKey,
        reason,
        wrapCancelXml: ({ cancellationProtocol, cancelledAt }) => {
          const stripped = signedEvent.replace(/^<\?xml[^>]*\?>\s*/i, "");
          return `<?xml version="1.0" encoding="UTF-8"?><procEventoNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">${stripped}<retEvento versao="1.00"><infEvento><tpAmb>${doc.environment === "producao" ? "1" : "2"}</tpAmb><cStat>135</cStat><xMotivo>Evento registrado e vinculado a ${isNfce ? "NFC-e" : "NF-e"} (SIMULACAO)</xMotivo><chNFe>${accessKey}</chNFe><tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento><dhRegEvento>${cancelledAt.toISOString()}</dhRegEvento><nProt>${cancellationProtocol}</nProt></infEvento></retEvento></procEventoNFe>`;
        },
      });
    },

    async generatePdf({
      doc,
      protocolNumber,
      authorizedAt,
      accessKey,
      qrCodeUrl,
    }): Promise<FiscalGeneratedArtifact> {
      if (isNfce) {
        const effectiveQr =
          qrCodeUrl ??
          doc.qrCodeUrl ??
          `https://homologacao.sefaz.mt.gov.br/nfce/consultanfce?p=${accessKey}|2|2|1|SIMULACAO`;
        const content = await generateDanfeNfce65Pdf({
          doc: doc as FiscalDocumentRecordForAdapter,
          protocolNumber,
          authorizedAt,
          accessKey,
          qrCodeUrl: effectiveQr,
        });
        return {
          artifactKind: "danfe_nfce_65_pdf",
          contentType: "application/pdf",
          filename: `danfe-nfce65-${doc.documentNumber}.pdf`,
          content,
        };
      }

      const content = await generateDanfe55Pdf({
        doc: doc as FiscalDocumentRecordForAdapter,
        protocolNumber,
        authorizedAt,
        accessKey,
      });
      return {
        artifactKind: "danfe_55_pdf",
        contentType: "application/pdf",
        filename: `danfe-nfe55-${doc.documentNumber}.pdf`,
        content,
      };
    },
  };
}

export const nfe55Adapter = createMerchandiseAdapter("nfe_55");
export const nfce65Adapter = createMerchandiseAdapter("nfce_65");

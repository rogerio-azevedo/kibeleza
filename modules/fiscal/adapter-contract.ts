import type {
  FiscalArtifactKind,
  FiscalDocumentType,
  FiscalEnvironment,
} from "@/db/schema/fiscal";
import type { ParsedA1Certificate } from "./certificate-parser";

export type FiscalPreparedPayload = {
  accessKey: string;
  dpsNumber: number | null;
  documentNumber: number;
  series: string;
  signedXml: string;
  dpsXml?: string;
  qrCodeUrl?: string | null;
  requestHash: string;
};

export type FiscalGeneratedArtifact = {
  artifactKind: FiscalArtifactKind;
  contentType: string;
  filename: string;
  content: Buffer;
};

export type FiscalTransmitOutcome =
  | {
      kind: "authorized";
      protocolNumber: string;
      verificationCode: string;
      authorizedAt: Date;
      authorizedXml: string;
      authorityCode: string;
      authorityMessage: string;
      httpStatus: number;
      qrCodeUrl?: string | null;
    }
  | {
      kind: "rejected_fixable" | "rejected_final";
      authorityCode: string;
      authorityMessage: string;
      httpStatus: number;
    }
  | {
      kind: "lost_response";
      authorityCode: string;
      authorityMessage: string;
      httpStatus: number;
    }
  | {
      kind: "timeout" | "technical_error";
      authorityCode: string;
      authorityMessage: string;
      httpStatus: number;
    };

export type FiscalQueryOutcome =
  | {
      kind: "authorized";
      protocolNumber: string;
      verificationCode: string;
      authorizedAt: Date;
      authorizedXml: string;
      authorityCode: string;
      authorityMessage: string;
    }
  | {
      kind: "not_found";
      authorityCode: string;
      authorityMessage: string;
    }
  | {
      kind: "rejected";
      authorityCode: string;
      authorityMessage: string;
    }
  | {
      kind: "technical_error";
      authorityCode: string;
      authorityMessage: string;
    };

export type FiscalCancelOutcome =
  | {
      kind: "cancelled";
      cancellationProtocol: string;
      cancelledAt: Date;
      cancelXml: string;
      authorityCode: string;
      authorityMessage: string;
    }
  | {
      kind: "rejected";
      authorityCode: string;
      authorityMessage: string;
    }
  | {
      kind: "technical_error";
      authorityCode: string;
      authorityMessage: string;
    };

export type FiscalDocumentRecordForAdapter = {
  id: string;
  organizationId: string;
  locationId: string;
  commandId: string;
  documentType: FiscalDocumentType;
  environment: FiscalEnvironment;
  layoutVersion: string;
  series: string;
  documentNumber: number;
  dpsNumber: number | null;
  accessKey: string | null;
  protocolNumber: string | null;
  verificationCode: string | null;
  grossCents: number;
  discountCents: number;
  netCents: number;
  taxTotalCents: number;
  issuerSnapshot: Record<string, unknown>;
  recipientSnapshot: Record<string, unknown>;
  paymentsSnapshot: Array<Record<string, unknown>>;
  taxSummarySnapshot: Record<string, unknown>;
  commandSnapshot: Record<string, unknown>;
  qrCodeUrl: string | null;
  isSimulation: boolean;
  nfceCscId?: string | null;
  nfceCscToken?: string | null;
  items: Array<{
    lineNumber: number;
    itemKind: "service" | "product";
    description: string;
    quantityMilli: number;
    unit: string;
    unitPriceCents: number;
    grossCents: number;
    itemDiscountCents: number;
    globalDiscountShareCents: number;
    netCents: number;
    fiscalClassificationSnapshot: Record<string, unknown>;
  }>;
};

export interface FiscalDocumentAdapter {
  readonly documentType: FiscalDocumentType;
  prepareAndSign(params: {
    doc: FiscalDocumentRecordForAdapter;
    cert: ParsedA1Certificate;
  }): Promise<FiscalPreparedPayload>;
  transmit(params: {
    doc: FiscalDocumentRecordForAdapter;
    prepared: FiscalPreparedPayload;
  }): Promise<FiscalTransmitOutcome>;
  queryByKey(params: {
    doc: FiscalDocumentRecordForAdapter;
    accessKey: string;
  }): Promise<FiscalQueryOutcome>;
  cancel(params: {
    doc: FiscalDocumentRecordForAdapter;
    cert: ParsedA1Certificate;
    reason: string;
  }): Promise<FiscalCancelOutcome>;
  generatePdf(params: {
    doc: FiscalDocumentRecordForAdapter;
    protocolNumber: string;
    verificationCode: string | null;
    authorizedAt: Date;
    accessKey: string;
    qrCodeUrl?: string | null;
  }): Promise<FiscalGeneratedArtifact>;
}

const adapterRegistry = new Map<FiscalDocumentType, FiscalDocumentAdapter>();

export function registerFiscalAdapter(adapter: FiscalDocumentAdapter): void {
  adapterRegistry.set(adapter.documentType, adapter);
}

export function getRegisteredFiscalAdapter(
  documentType: FiscalDocumentType,
): FiscalDocumentAdapter | null {
  return adapterRegistry.get(documentType) ?? null;
}

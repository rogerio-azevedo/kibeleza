import type {
  CommandFinancialStatus,
  CommandKind,
  CommandStatus,
} from "@/db/schema/commands";
import type { CommissionEntryStatus } from "@/db/schema/commissions";
import type {
  LegacyBatchKind,
  LegacyDataset,
  LegacyFiscalDocumentKind,
  LegacyFiscalDocumentStatus,
  LegacySourceFileMetadata,
} from "@/db/schema/migration";
import type { PaymentMethodType } from "@/db/schema/payments";
import type { PersonAddress, PersonContactStatus } from "@/db/schema/people";
import type { ProductUnit } from "@/modules/inventory/units";

export const MIGRATION_05B_PARSER_VERSION = "05b-v1";
export const MIGRATION_05B_SOURCE_SYSTEM = "appbeleza" as const;
export const DEFAULT_05B_TIMEZONE = "America/Cuiaba";
export const BULK_INSERT_CHUNK_SIZE = 250;

export const LEGACY_PAYMENT_METHOD_SLUGS = {
  cash: "legacy-pm:cash",
  pix: "legacy-pm:pix",
  debit_card: "legacy-pm:debit_card",
  credit_card: "legacy-pm:credit_card",
  professional_discount: "legacy-pm:desconto_comissao",
  other: "legacy-pm:other",
} as const;

export type LegacyPaymentMethodKey = keyof typeof LEGACY_PAYMENT_METHOD_SLUGS;

export type BasePaymentMethodSpec = {
  legacyKey: LegacyPaymentMethodKey;
  legacyId: string;
  name: string;
  methodType: PaymentMethodType;
  destinationLabel: string;
  acceptsCardBrand: boolean;
  maxInstallments: number;
  status: "active" | "inactive";
  sortOrder: number;
};

export const BASE_PAYMENT_METHOD_SPECS: readonly BasePaymentMethodSpec[] = [
  {
    legacyKey: "cash",
    legacyId: LEGACY_PAYMENT_METHOD_SLUGS.cash,
    name: "Dinheiro",
    methodType: "cash",
    destinationLabel: "Caixa da unidade",
    acceptsCardBrand: false,
    maxInstallments: 1,
    status: "active",
    sortOrder: 10,
  },
  {
    legacyKey: "pix",
    legacyId: LEGACY_PAYMENT_METHOD_SLUGS.pix,
    name: "PIX",
    methodType: "pix",
    destinationLabel: "Conta bancária",
    acceptsCardBrand: false,
    maxInstallments: 1,
    status: "active",
    sortOrder: 20,
  },
  {
    legacyKey: "debit_card",
    legacyId: LEGACY_PAYMENT_METHOD_SLUGS.debit_card,
    name: "Cartão de Débito",
    methodType: "debit_card",
    destinationLabel: "Adquirente cartão",
    acceptsCardBrand: true,
    maxInstallments: 1,
    status: "active",
    sortOrder: 30,
  },
  {
    legacyKey: "credit_card",
    legacyId: LEGACY_PAYMENT_METHOD_SLUGS.credit_card,
    name: "Cartão de Crédito",
    methodType: "credit_card",
    destinationLabel: "Adquirente cartão",
    acceptsCardBrand: true,
    maxInstallments: 12,
    status: "active",
    sortOrder: 40,
  },
  {
    legacyKey: "professional_discount",
    legacyId: LEGACY_PAYMENT_METHOD_SLUGS.professional_discount,
    name: "Desconto Comissão (Legado)",
    methodType: "other",
    destinationLabel: "Compensação de comissão",
    acceptsCardBrand: false,
    maxInstallments: 1,
    status: "inactive",
    sortOrder: 90,
  },
  {
    legacyKey: "other",
    legacyId: LEGACY_PAYMENT_METHOD_SLUGS.other,
    name: "Outros (Legado)",
    methodType: "other",
    destinationLabel: "Outros recebimentos legados",
    acceptsCardBrand: false,
    maxInstallments: 1,
    status: "inactive",
    sortOrder: 95,
  },
];

// ============================================================================
// ONDA 1 — 05A RODADA 2 (Removidos + Serviços Removidos + Produtos + Meios Pag)
// ============================================================================

export type Round2InputPaths = {
  customersRemovedJsonPath?: string | null;
  professionalsRemovedJsonPath?: string | null;
  productsCatalogJsonPath?: string | null;
  productsStockXlsxPath?: string | null;
  comandasRootDir?: string | null;
  months?: string[] | null;
  timezone?: string;
};

export type NormalizedRemovedCustomerR2 = {
  legacyId: string;
  rowNumber: number;
  rowFingerprint: string;
  fullName: string;
  fullNameNormalized: string;
  phoneRaw: string | null;
  phoneE164: string | null;
  contactStatus: PersonContactStatus;
  email: string | null;
  cpf: string | null;
  birthDate: string | null;
  address: PersonAddress | null;
  registeredAtUtc: string | null;
  legacyMetadata: Record<string, unknown>;
};

export type NormalizedRemovedProfessionalR2 = {
  legacyId: string;
  rowNumber: number;
  rowFingerprint: string;
  fullName: string;
  fullNameNormalized: string;
  displayName: string;
  phoneRaw: string | null;
  phoneE164: string | null;
  contactStatus: PersonContactStatus;
  email: string | null;
  cpf: string | null;
  legacyMetadata: Record<string, unknown>;
};

export type NormalizedProductR2 = {
  legacyId: string;
  sourceDataset: "products_catalog" | "products_removed_from_history";
  rowNumber: number;
  rowFingerprint: string;
  name: string;
  nameNormalized: string;
  brand: string | null;
  priceCents: number;
  professionalPriceCents: number | null;
  commissionBps: number | null;
  stockUnit: ProductUnit;
  consumptionUnit: ProductUnit;
  status: "active" | "inactive";
  legacyStockRaw: string | null;
  legacyMinQtyRaw: string | null;
  hasFractionalLegacyUnit: boolean;
  legacyMetadata: Record<string, unknown>;
};

export type NormalizedRemovedServiceR2 = {
  legacyId: string;
  rowNumber: number;
  rowFingerprint: string;
  name: string;
  nameNormalized: string;
  priceCents: number;
  durationMinutes: number;
  occurrencesCount: number;
  legacyMetadata: Record<string, unknown>;
};

export type Round2AggregatedSummary = {
  parserVersion: string;
  manifestChecksum: string;
  sourceFilesCount: number;
  customersRemovedCount: number;
  customersRemovedPendingPhoneCount: number;
  professionalsRemovedCount: number;
  professionalsRemovedPendingPhoneCount: number;
  productsOfficialCount: number;
  productsRemovedFromHistoryCount: number;
  productsWithFractionalLegacyStockCount: number;
  servicesRemovedFromHistoryCount: number;
  basePaymentMethodsCount: number;
  warnings: string[];
};

export type AnalyzedRound2Plan = {
  batchKind: Extract<LegacyBatchKind, "base_05a_r2">;
  parserVersion: string;
  manifestChecksum: string;
  sourceFiles: LegacySourceFileMetadata[];
  customersRemoved: NormalizedRemovedCustomerR2[];
  professionalsRemoved: NormalizedRemovedProfessionalR2[];
  products: NormalizedProductR2[];
  servicesRemoved: NormalizedRemovedServiceR2[];
  paymentMethods: readonly BasePaymentMethodSpec[];
  summary: Round2AggregatedSummary;
};

// ============================================================================
// ONDA 3 — 05B HISTÓRICO INTEGRAL DE COMANDAS
// ============================================================================

export type History05BOptions = {
  comandasRootDir: string;
  months?: string[] | null;
  timezone?: string;
  /** Por padrão false: importa apenas Fechada e Cancelada (Abertas ficam para revisão 05C). */
  includeOpen?: boolean;
  /** Por padrão false: não importa tentativas fiscais Negada em legacy_fiscal_documents. */
  includeDeniedFiscal?: boolean;
  /** Por padrão false: se true, tenta reconstruir itens de Fechada com Itens:null via Comissões. */
  fallbackNullClosedFromCommissions?: boolean;
};

export type NormalizedLegacyCommandItem = {
  legacyItemId: string;
  legacyCommandCode: string;
  itemType: "service" | "product";
  legacyServiceOrProductId: string;
  legacyProfessionalId: string | null;
  legacyCustomerId: string | null;
  legacyAppointmentId: string | null;
  descriptionSnapshot: string;
  professionalNameSnapshot: string | null;
  quantity: number;
  catalogUnitPriceCents: number | null;
  unitPriceCents: number;
  grossAmountCents: number;
  discountCents: number;
  discountReason: string | null;
  netAmountCents: number;
  isCourtesy: boolean;
  hasPackageFlag: boolean;
  occurredAtUtc: string | null;
  rowFingerprint: string;
  legacyMetadata: Record<string, unknown>;
};

export type NormalizedLegacyCommand = {
  monthKey: string;
  legacyCommandCode: string;
  legacyExternalCode: string | null;
  commandKind: CommandKind;
  legacyCustomerId: string | null;
  legacyConsumerProfessionalId: string | null;
  status: CommandStatus;
  financialStatus: CommandFinancialStatus;
  originType: "appointment" | "walk_in";
  openedAtUtc: string;
  closedAtUtc: string | null;
  cancelledAtUtc: string | null;
  cancellationReason: string | null;
  headerValorCents: number;
  headerValorPagoCents: number | null;
  headerTipoPagamento: string | null;
  headerCashDateIso: string | null;
  subtotalServicesCents: number;
  subtotalProductsCents: number;
  subtotalTipsCents: number;
  itemDiscountsCents: number;
  globalDiscountCents: number;
  globalDiscountReason: string | null;
  globalSurchargeCents: number;
  globalSurchargeReason: string | null;
  grossSubtotalCents: number;
  totalDiscountCents: number;
  netTotalCents: number;
  notes: string | null;
  hadNullItemsPayload: boolean;
  reconstructedFromCommissions: boolean;
  items: NormalizedLegacyCommandItem[];
  rowFingerprint: string;
  legacyMetadata: Record<string, unknown>;
};

export type NormalizedLegacyPayment = {
  legacyPaymentKey: string;
  legacyCommandCode: string;
  source: "analitico_pagamentos" | "command_header_summary";
  paymentMethodKey: LegacyPaymentMethodKey;
  methodLabelRaw: string;
  cardBrand: string | null;
  appliedAmountCents: number;
  feeAmountCents: number;
  netAmountCents: number;
  feeBpsSnapshot: number;
  movementDateIso: string;
  rowFingerprint: string;
  legacyMetadata: Record<string, unknown>;
};

export type NormalizedLegacyCommission = {
  legacyCommissionKey: string;
  legacyCommandCode: string;
  matchedLegacyItemId: string | null;
  matchMode: "exact_item" | "relaxed_item" | "unmatched_no_item";
  professionalNameRaw: string;
  itemNameRaw: string;
  occurredDateIso: string;
  closedAtUtc: string;
  itemValueCents: number;
  commissionCents: number;
  rateBpsSnapshot: number;
  legacyPaidFlag: boolean;
  targetStatus: Extract<
    CommissionEntryStatus,
    "settled" | "legacy_pending_reconciliation"
  >;
  paymentLabelRaw: string;
  rowFingerprint: string;
  legacyMetadata: Record<string, unknown>;
};

export type NormalizedLegacyFiscalDoc = {
  legacyDocumentKey: string;
  legacyDocumentNumber: string | null;
  legacyCommandCode: string | null;
  legacyItemLabel: string | null;
  documentKind: LegacyFiscalDocumentKind;
  legacyStatus: LegacyFiscalDocumentStatus;
  amountCents: number;
  issuedAtUtc: string | null;
  cancelledAtUtc: string | null;
  cancellationReason: string | null;
  monthKey: string;
  rowFingerprint: string;
  legacyMetadata: Record<string, unknown>;
};

export type MonthAggregatedReport05B = {
  monthKey: string;
  customerCommandsTotal: number;
  customerCommandsIncluded: number;
  customerCommandsExcludedOpen: number;
  customerClosedCount: number;
  customerCancelledCount: number;
  customerOpenCount: number;
  customerClosedNetTotalCents: number;
  professionalCommandsTotal: number;
  professionalCommandsIncluded: number;
  professionalCommandsExcludedOpen: number;
  professionalClosedCount: number;
  professionalCancelledCount: number;
  professionalOpenCount: number;
  professionalClosedNetTotalCents: number;
  itemsIncludedCount: number;
  paymentsCount: number;
  paymentsGrossTotalCents: number;
  paymentsFeeTotalCents: number;
  commissionsCount: number;
  commissionsPaidFlagTrueCount: number;
  commissionsPaidFlagFalseCount: number;
  commissionsTotalCents: number;
  fiscalAuthorizedCount: number;
  fiscalCancelledCount: number;
  fiscalCancellationDeniedCount: number;
  fiscalPendingCount: number;
  fiscalDeniedCount: number;
  closedNullItemsCount: number;
  headerGtItemsCount: number;
  headerLtItemsCount: number;
};

export type History05BAggregatedSummary = {
  parserVersion: string;
  manifestChecksum: string;
  monthsProcessed: string[];
  includeOpen: boolean;
  includeDeniedFiscal: boolean;
  fallbackNullClosedFromCommissions: boolean;
  sourceFilesCount: number;
  totals: {
    commandsTotalInFiles: number;
    commandsIncluded: number;
    commandsExcludedOpen: number;
    customerCommandsIncluded: number;
    customerClosedIncluded: number;
    customerCancelledIncluded: number;
    customerOpenIncluded: number;
    customerWalkInWithoutClientCount: number;
    customerClosedNetTotalCents: number;
    professionalCommandsIncluded: number;
    professionalClosedIncluded: number;
    professionalCancelledIncluded: number;
    professionalOpenIncluded: number;
    professionalClosedNetTotalCents: number;
    itemsIncluded: number;
    serviceItemsIncluded: number;
    productItemsIncluded: number;
    paymentsIncluded: number;
    paymentsFromAnaliticoCount: number;
    paymentsFromHeaderFallbackCount: number;
    paymentsSplitCommandCount: number;
    paymentsCrossMonthMatchedCount: number;
    paymentsOrphanCount: number;
    paymentsGrossTotalCents: number;
    paymentsFeeTotalCents: number;
    commissionsIncluded: number;
    commissionsMatchedToItemCount: number;
    commissionsWithoutCommandIdCount: number;
    commissionsOrphanCommandCount: number;
    commissionsSettledLegacyPaidCount: number;
    commissionsPendingReconciliationCount: number;
    commissionsTotalCents: number;
    commissionsPaidTotalCents: number;
    commissionsPendingReconciliationTotalCents: number;
    fiscalDocumentsIncluded: number;
    fiscalAuthorizedCount: number;
    fiscalCancelledCount: number;
    fiscalCancellationDeniedCount: number;
    fiscalPendingCount: number;
    fiscalDeniedSkippedCount: number;
    fiscalLinkedToCommandCount: number;
    fiscalPackageWithoutCommandCount: number;
    fiscalOrphanCommandCount: number;
    closedNullItemsCount: number;
    closedReconstructedFromCommissionsCount: number;
    headerGtItemsCount: number;
    headerLtItemsCount: number;
    duplicateCommandIdsSkipped: number;
    duplicateItemIdsSkipped: number;
  };
  distinctEntityIdsReferenced: {
    customerIds: number;
    consumerProfessionalIds: number;
    itemProfessionalIds: number;
    serviceIds: number;
    productIds: number;
    appointmentIds: number;
  };
  byMonth: MonthAggregatedReport05B[];
  warnings: string[];
};

export type Analyzed05BPlan = {
  batchKind: Extract<LegacyBatchKind, "history_05b" | "delta_05c">;
  parserVersion: string;
  manifestChecksum: string;
  sourceFiles: LegacySourceFileMetadata[];
  commands: NormalizedLegacyCommand[];
  payments: NormalizedLegacyPayment[];
  commissions: NormalizedLegacyCommission[];
  fiscalDocuments: NormalizedLegacyFiscalDoc[];
  summary: History05BAggregatedSummary;
};

export type ApplyRound2Result = {
  batchId: string;
  status: "applied";
  deduplicated: boolean;
  created: {
    customersRemoved: number;
    professionalsRemoved: number;
    servicesRemoved: number;
    products: number;
    paymentMethods: number;
    mappings: number;
  };
  reusedExisting: {
    customers: number;
    professionals: number;
    services: number;
    products: number;
    paymentMethods: number;
  };
  skippedConflicts: {
    cpfClearedOnRemovedCustomer: number;
    cpfClearedOnRemovedProfessional: number;
  };
  summary: Round2AggregatedSummary;
};

export type ApplyHistory05BResult = {
  batchId: string;
  status: "applied";
  deduplicated: boolean;
  missingPrerequisites: {
    missingCustomerIds: number;
    missingConsumerProfessionalIds: number;
    missingItemProfessionalIds: number;
    missingServiceIds: number;
    missingProductIds: number;
    missingPaymentMethodKeys: string[];
  };
  created: {
    commands: number;
    commandItems: number;
    commandPayments: number;
    commissionEntries: number;
    stagedUnmatchedCommissions: number;
    legacyFiscalDocuments: number;
    mappings: number;
  };
  skippedExisting: {
    commands: number;
    commandItems: number;
    commandPayments: number;
    commissionEntries: number;
    legacyFiscalDocuments: number;
  };
  commandNumberRange: {
    first: number | null;
    last: number | null;
  };
  summary: History05BAggregatedSummary;
};

export type Rollback05BResult = {
  batchId: string;
  batchKind: LegacyBatchKind;
  status: "rolled_back";
  deleted: {
    legacyFiscalDocuments: number;
    commissionEntries: number;
    commandPayments: number;
    commandItems: number;
    commands: number;
    products: number;
    services: number;
    paymentMethods: number;
    professionalProfiles: number;
    staffLocationLinks: number;
    staffMembers: number;
    customerProfiles: number;
    persons: number;
  };
  preservedInUse: {
    persons: number;
    services: number;
    products: number;
    paymentMethods: number;
    commands: number;
  };
  mappingsRolledBack: number;
};

export type PromoteLegacyCommissionsResult = {
  cutoffDateIso: string;
  promotedToSettledCount: number;
  promotedToDueCount: number;
  promotedToDueTotalCents: number;
  professionalConsumptionPostCutoffCount: number;
  professionalConsumptionPostCutoffCents: number;
};

export type ExistingTenantIdsFor05B = {
  customerByLegacyId: Map<string, string>;
  professionalByLegacyId: Map<string, string>;
  serviceByLegacyId: Map<string, string>;
  productByLegacyId: Map<string, string>;
  paymentMethodByKey: Map<LegacyPaymentMethodKey, string>;
};

export type LegacyDataset05B = LegacyDataset;

import type {
  AppointmentStatus,
  BookingSource,
  LegacyAppointmentExceptionFlag,
} from "@/db/schema/appointments";
import type {
  LegacyBatchKind,
  LegacySourceFileMetadata,
} from "@/db/schema/migration";
import type { PaymentMethodType } from "@/db/schema/payments";

export const MIGRATION_05C_PARSER_VERSION = "05c-v2";
export const MIGRATION_05C_SOURCE_SYSTEM = "appbeleza" as const;
export const DEFAULT_05C_TIMEZONE = "America/Cuiaba";
export const DEFAULT_PROPOSAL_EFFECTIVE_FROM = "2027-01-04";
export const BULK_INSERT_CHUNK_SIZE_05C = 250;

/**
 * Mesmas chaves canônicas usadas na 05B para garantir interoperabilidade idempotente
 * entre os lotes 05B (histórico) e 05C (virada operacional), sem acoplar código.
 * O sexto tipo histórico (`legacy-pm:other`) é listado apenas para detecção/exclusão —
 * a 05C NUNCA cria ou ativa o sexto tipo no checkout vivo.
 */
export const CANONICAL_PAYMENT_METHOD_SLUGS_05C = {
  cash: "legacy-pm:cash",
  pix: "legacy-pm:pix",
  debit_card: "legacy-pm:debit_card",
  credit_card: "legacy-pm:credit_card",
  professional_discount: "legacy-pm:desconto_comissao",
} as const;

export type OfficialPaymentTypeKey05C =
  keyof typeof CANONICAL_PAYMENT_METHOD_SLUGS_05C;

export const HISTORICAL_EXCLUDED_PAYMENT_SLUG_05C = "legacy-pm:other";

export type NormalizedPaymentType05C = {
  canonicalKey: OfficialPaymentTypeKey05C;
  canonicalLegacyId: string;
  sourceOfficialId: string | null;
  rowNumber: number;
  name: string;
  methodType: PaymentMethodType;
  destinationLabel: string;
  requiresOpenCashSession: boolean;
  acceptsCardBrand: boolean;
  allowedBrands: string[];
  maxInstallments: number;
  defaultSettlementDays: number;
  defaultFeeBps: number;
  status: "active" | "inactive";
  sortOrder: number;
  feesAndTermsConfirmed: boolean;
  rowFingerprint: string;
  legacyMetadata: Record<string, unknown>;
};

export type NormalizedScheduleInterval05C = {
  legacyScheduleKey: string;
  legacyProfessionalId: string;
  weekday: number; // 0=Domingo .. 6=Sábado
  startMinute: number;
  endMinute: number;
  sourceEntryIndex: number;
  rowFingerprint: string;
  legacyMetadata: Record<string, unknown>;
};

export type NormalizedProfessionalScheduleGroup05C = {
  legacyProfessionalId: string;
  hasSchedule: boolean;
  rawDayEntriesCount: number;
  intervals: NormalizedScheduleInterval05C[];
  legacyMetadata: Record<string, unknown>;
};

export type NormalizedProfessionalServiceLink05C = {
  legacyLinkKey: string;
  legacyProfessionalId: string;
  legacyServiceId: string;
  rowNumber: number;
  customDurationMinutes: number | null;
  customPriceCents: number | null;
  commissionOverrideBps: number | null;
  commissionOverrideWasBlank: boolean;
  commissionOverrideIs100Percent: boolean;
  status: "active" | "inactive";
  rowFingerprint: string;
  legacyMetadata: Record<string, unknown>;
};

export type CommissionProposalDisposition05C =
  | "proposal_inactive_rule"
  | "staged_100_percent_review"
  | "staged_blank_unconfigured";

export type NormalizedCommissionProposal05C = {
  legacyRuleKey: string;
  scopeType: "service_default" | "professional_service";
  legacyServiceId: string;
  legacyProfessionalId: string | null;
  rateBps: number | null;
  disposition: CommissionProposalDisposition05C;
  reasonCodes: string[];
  effectiveFrom: string;
  notes: string;
  rowFingerprint: string;
  legacyMetadata: Record<string, unknown>;
};

export type NormalizedAgendaAppointment05C = {
  legacyAppointmentId: string;
  rowNumber: number;
  legacyCustomerId: string;
  legacyProfessionalId: string;
  legacyServiceId: string;
  serviceNameFromSource: string | null;
  priceCentsFromSource: number | null;
  dateIso: string;
  weekday: number;
  startMinute: number;
  endMinute: number;
  durationMinutes: number;
  rawDurationMinutes: number;
  startsAtUtc: string;
  endsAtUtc: string;
  timezone: string;
  sourceOffsetRaw: string | null;
  wallClockOffsetAdjusted: boolean;
  status: AppointmentStatus;
  legacyStatusRaw: string | null;
  confirmedFlagFromSource: boolean;
  confirmedPromoted: boolean;
  bookingSource: BookingSource;
  notes: string | null;
  legacyCommandCode: string | null;
  legacyCommandItemId: string | null;
  legacyPackageRef: string | null;
  hasLegacyPackage: boolean;
  isSqueezeIn: boolean;
  exceptionFlags: LegacyAppointmentExceptionFlag[];
  overlappingPeerLegacyIds: string[];
  provenServiceLink: boolean | null;
  rowFingerprint: string;
  legacyMetadata: Record<string, unknown>;
};

export type NormalizedAgendaBlock05C = {
  legacyExceptionId: string;
  rowNumber: number;
  legacyProfessionalId: string;
  exceptionDate: string;
  weekday: number;
  kind: "block" | "day_off";
  startMinute: number | null;
  endMinute: number | null;
  reason: string | null;
  sourceOffsetRaw: string | null;
  wallClockOffsetAdjusted: boolean;
  rowFingerprint: string;
  legacyMetadata: Record<string, unknown>;
};

export type NormalizedLocationOperatingHour05C = {
  legacyKey: string;
  weekday: number;
  startMinute: number;
  endMinute: number;
  rowFingerprint: string;
};

export type PreflightReferenceMetrics05C = {
  rowsCount?: number | null;
  totalUniqueRecords?: number | null;
  appointmentsCount?: number | null;
  blocksCount?: number | null;
  distinctCustomerIdsCount?: number | null;
  distinctProfessionalIdsCount?: number | null;
  distinctServiceIdsCount?: number | null;
  associatedCommandsCount?: number | null;
  appointmentsOutsideWeeklyScheduleCount?: number | null;
  overlappingPairsCount?: number | null;
  overlappingRecordsCount?: number | null;
  unprovenServiceLinkCount?: number | null;
};

export type PreflightParityCheck05C = {
  metric: string;
  expected: number;
  actual: number;
  matched: boolean;
};

export type Preview05CAggregatedSummary = {
  parserVersion: string;
  batchKind: Extract<LegacyBatchKind, "operational_05c" | "delta_05c">;
  manifestChecksum: string;
  timezone: string;
  proposalEffectiveFrom: string;
  sourceFilesCount: number;
  sourceFiles: LegacySourceFileMetadata[];
  paymentTypes: {
    provided: boolean;
    totalInFile: number;
    officialCount: number;
    matchedCanonicalKeys: OfficialPaymentTypeKey05C[];
    withUnconfirmedFeesOrTermsCount: number;
    excludedHistoricalOtherCount: number;
  };
  schedules: {
    provided: boolean;
    totalProfessionalsInFile: number;
    professionalsWithSchedulesCount: number;
    professionalsEmptyCount: number;
    totalScheduleEntries: number;
    totalNormalizedIntervals: number;
    intervalsByWeekday: Record<string, number>;
    derivedLocationOperatingHoursCount: number;
    invalidEntriesCount: number;
    missingProfessionalIdsCount: number;
  };
  habilitacoes: {
    provided: boolean;
    totalProfessionalsInFile: number;
    totalLinks: number;
    distinctProfessionalsCount: number;
    distinctServicesCount: number;
    explicitCommissionOverridesCount: number;
    blankCommissionOverridesCount: number;
    override100PercentReviewCount: number;
    invalidLinksCount: number;
    missingProfessionalIdsCount: number;
    missingServiceIdsCount: number;
  };
  commissionProposals: {
    baseServicesEvaluated: number;
    baseRateCounts: Record<string, number>;
    baseProposalsInactiveCount: number;
    base100PercentHeldForReviewCount: number;
    baseBlankUnconfiguredCount: number;
    baseZeroExplicitCount: number;
    overrideProposalsInactiveCount: number;
    override100PercentHeldForReviewCount: number;
    activeCommissionRulesCreated: 0;
    pastCommissionsRecalculated: 0;
  };
  agenda: {
    provided: boolean;
    targetDates: string[];
    totalUniqueRecords: number;
    appointmentsCount: number;
    blocksCount: number;
    distinctCustomerIdsCount: number;
    distinctProfessionalIdsCount: number;
    distinctServiceIdsCount: number;
    associatedCommandsCount: number;
    associatedCommandItemsCount: number;
    associatedPackageRecordsCount: number;
    statusBreakdown: Record<AppointmentStatus, number>;
    confirmedPromotedCount: number;
    wallClockOffsetAdjustedCount: number;
    appointmentsWithNotesCount: number;
    appointmentsOutsideWeeklyScheduleCount: number;
    overlappingPairsCount: number;
    overlappingRecordsCount: number;
    appointmentsOverlappingBlockCount: number;
    squeezeInMarkedCount: number;
    unprovenServiceLinkCount: number;
    duplicateLegacyIdsSkipped: number;
    invalidRecordsCount: number;
    missingCustomerIdsCount: number;
    missingProfessionalIdsCount: number;
    missingServiceIdsCount: number;
  };
  preflightReferenceComparison: {
    provided: boolean;
    matchesAllExpected: boolean;
    checks: PreflightParityCheck05C[];
  };
  safetyInvariants: {
    activatesProfessionalBookings: boolean;
    activatesInternalServices: false;
    createsAuthUsersOrInvitations: false;
    createsCommandsOrBilling: false;
    createsPaymentsOrLedger: false;
    createsStockMovements: false;
    createsFiscalDocumentsOrJobs: false;
    sendsCustomerNotifications: false;
    recalculatesPastCommissions: false;
    weakensLiveBookingValidation: false;
  };
  warnings: string[];
  blockingErrors: string[];
};

export type Analyzed05CPlan = {
  batchKind: Extract<LegacyBatchKind, "operational_05c" | "delta_05c">;
  parserVersion: string;
  manifestChecksum: string;
  timezone: string;
  proposalEffectiveFrom: string;
  sourceFiles: LegacySourceFileMetadata[];
  paymentTypes: NormalizedPaymentType05C[];
  scheduleGroups: NormalizedProfessionalScheduleGroup05C[];
  scheduleIntervals: NormalizedScheduleInterval05C[];
  derivedLocationOperatingHours: NormalizedLocationOperatingHour05C[];
  professionalServiceLinks: NormalizedProfessionalServiceLink05C[];
  commissionProposals: NormalizedCommissionProposal05C[];
  appointments: NormalizedAgendaAppointment05C[];
  blocks: NormalizedAgendaBlock05C[];
  summary: Preview05CAggregatedSummary;
};

export type BaseServiceCommissionSource05C = {
  legacyServiceId: string;
  commissionBps: number | null;
  commissionWasEmpty: boolean;
};

export type InputPaths05C = {
  paymentTypesJsonPath?: string | null;
  schedulesJsonPath?: string | null;
  habilitacoesJsonPath?: string | null;
  agendaJsonPath?: string | null;
  preflightReferenceJsonPath?: string | null;
  servicesCommissionsJsonPath?: string | null;
  timezone?: string;
  proposalEffectiveFrom?: string;
  batchKind?: Extract<LegacyBatchKind, "operational_05c" | "delta_05c">;
  /**
   * Quando preenchido (modo DB conectado), fornece IDs já mapeados de 05A/05B
   * e comissões base de serviços registradas em 05A para reconciliação e propostas.
   */
  knownCustomerLegacyIds?: ReadonlySet<string> | null;
  knownProfessionalLegacyIds?: ReadonlySet<string> | null;
  knownServiceLegacyIds?: ReadonlySet<string> | null;
  existingWeeklyIntervalsByProfWeekday?: ReadonlyMap<
    string,
    Array<{ startMinute: number; endMinute: number }>
  > | null;
  existingServiceLinksByPair?: ReadonlySet<string> | null;
  baseServiceCommissionsFromDb?: readonly BaseServiceCommissionSource05C[] | null;
};

export type Apply05COptions = {
  actorUserId?: string | null;
  /**
   * Quando true E a unidade ainda não possui `location_operating_hours`, deriva
   * as faixas comerciais da união das jornadas importadas para permitir visualização
   * fiel na agenda descartável de homologação. Nunca sobrescreve horários existentes.
   */
  deriveLocationOperatingHoursIfEmpty?: boolean;
  /**
   * Quando true (padrão), se um `command_item` histórico de 05B já existir no banco
   * com o mesmo `legacyCommandItemId` e `appointment_id IS NULL`, vincula apenas o ponteiro
   * sem alterar valores, pagamentos, comissões, estoque ou fiscal.
   */
  reconcileExistingCommandItemLinks?: boolean;
  /**
   * Allowlist opcional e explícita de `legacyProfessionalId` aprovados pelo operador
   * para testes locais de agendamento. Padrão vazio: NUNCA ativa `acceptsBookings`.
   */
  enableBookingsForLegacyProfessionalIds?: readonly string[];
  /** Hook exclusivo de testes para validar atomicidade transacional em falha parcial. */
  _testInjectFailureAfterStep?:
    | "payment_methods"
    | "schedules"
    | "professional_services"
    | "commission_proposals"
    | "blocks"
    | "appointments";
};

export type Apply05CResult = {
  batchId: string;
  batchKind: Extract<LegacyBatchKind, "operational_05c" | "delta_05c">;
  status: "applied";
  deduplicated: boolean;
  manifestChecksum: string;
  created: {
    paymentMethods: number;
    locationOperatingHours: number;
    professionalWeeklySchedules: number;
    professionalServices: number;
    commissionRuleProposalsInactive: number;
    scheduleExceptions: number;
    appointments: number;
    stagingRecords: number;
    mappings: number;
  };
  reusedExisting: {
    paymentMethods: number;
    locationOperatingHours: number;
    professionalWeeklySchedules: number;
    professionalServices: number;
    commissionRuleProposals: number;
    scheduleExceptions: number;
    appointments: number;
  };
  reconciledExistingCommandItems: number;
  enabledBookingsCount: number;
  summary: Preview05CAggregatedSummary;
};

export type Rollback05CResult = {
  batchId: string;
  batchKind: LegacyBatchKind;
  status: "rolled_back";
  deleted: {
    appointments: number;
    scheduleExceptions: number;
    commissionRuleProposals: number;
    professionalServices: number;
    professionalWeeklySchedules: number;
    locationOperatingHours: number;
    paymentMethods: number;
  };
  preservedInUse: {
    appointments: number;
    commissionRuleProposals: number;
    paymentMethods: number;
  };
  unlinkedCommandItems: number;
  restoredBookingsFlags: number;
  mappingsRolledBack: number;
};

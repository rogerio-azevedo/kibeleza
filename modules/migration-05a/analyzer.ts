import {
  LEGACY_BATCH_KINDS,
  type LegacyBatchKind,
  type LegacyConflictCandidate,
  type LegacyDataset,
  type LegacyEntityType,
  type LegacySourceFileMetadata,
  type LegacyStagingClassification,
} from "@/db/schema/migration";
import type {
  PersonAddress,
  PersonContactStatus,
  PersonPendingReasonCode,
  PersonStatus,
} from "@/db/schema/people";
import { extractDigits, normalizeSearchText } from "@/lib/br-format";
import {
  DATASET_PRIMARY_ENTITY,
  DEFAULT_LEGACY_TIMEZONE,
  MIGRATION_05A_PARSER_VERSION,
  MIGRATION_05A_SOURCE_SYSTEM,
  REASON_CODES,
  type ReasonCode,
} from "./constants";
import type { LoadedPendingsManifest } from "./pendings-manifest";
import {
  computeCanonicalFingerprint,
  normalizeLegacyAcquisitionOrigin,
  normalizeLegacyAddress,
  normalizeLegacyBirthDate,
  normalizeLegacyBooleanFlag,
  normalizeLegacyCommissionBps,
  normalizeLegacyCpf,
  normalizeLegacyDurationMinutes,
  normalizeLegacyEmail,
  normalizeLegacyInteger,
  normalizeLegacyMoneyCents,
  normalizeLegacyPhone,
  normalizeLegacyTimestamp,
  normalizeOfficialLegacyId,
  parseLegacyCalendarDate,
} from "./normalizers";
import {
  computeManifestChecksum,
  findUnmappedColumns,
  pickCellByAliases,
  type LoadedSourceTable,
} from "./reader";

// ============================================================
// Aliases de colunas documentados do AppBeleza (Plano 05A)
// ============================================================

const CUSTOMER_ACTIVE_ID_ALIASES = ["Codigo", "Cli_Codigo", "Pes_Codigo", "id"];
const CUSTOMER_REMOVED_ID_ALIASES = ["Pes_Codigo", "Codigo", "id"];
const PROFESSIONAL_ID_ALIASES = ["Pes_Codigo", "Pro_Codigo", "Codigo", "id"];
const SERVICE_ID_ALIASES = ["Ser_Codigo", "Codigo", "id"];
const PACKAGE_ID_ALIASES = ["Codigo", "Pac_Codigo", "id"];
const COMBO_ID_ALIASES = ["CBo_Codigo", "Codigo", "id"];
const PACKAGE_SALE_ID_ALIASES = ["PPa_Codigo", "Codigo", "id"];

const NAME_ALIASES = [
  "Nome Completo",
  "Nome",
  "Pes_Nome",
  "Cliente",
  "Profissional",
];
const DISPLAY_NAME_ALIASES = [
  "Apelido",
  "Pes_Apelido",
  "Nome Exibicao",
  "Nome Curto",
];
const DDI_ALIASES = ["DDI", "Pes_DDI", "CodigoPais"];
const PHONE_ALIASES = [
  "Celular",
  "Pes_Celular",
  "Telefone",
  "Fone",
  "WhatsApp",
  "Tel",
];
const SECONDARY_PHONE_ALIASES = [
  "Telefone Secundario",
  "Telefone 2",
  "Telefone2",
  "Fone 2",
  "Fone2",
  "Outro Telefone",
  "Pes_Telefone",
  "Tel 2",
];
const CPF_ALIASES = ["CPF", "Pes_CPF", "Documento", "CpfCnpj"];
const EMAIL_ALIASES = ["E-mail", "Email", "Pes_Email"];
const BIRTH_DATE_ALIASES = [
  "Nascimento",
  "Data de Nascimento",
  "DataNascimento",
  "Aniversario",
  "Pes_DataNascimento",
];
const ACQUISITION_ORIGIN_ALIASES = [
  "ComoSoube",
  "Como Soube",
  "Origem",
  "Pes_ComoSoube",
];
const NOTES_ALIASES = ["Obs", "Observacoes", "Observacao", "Pes_Obs"];
const REGISTERED_AT_ALIASES = [
  "Cadastro",
  "Data de Cadastro",
  "DataCadastro",
  "Pes_DataCadastro",
  "CriadoEm",
];
const LAST_VISIT_ALIASES = [
  "Ultima Visita",
  "Ultimo Atendimento",
  "UltimaVisita",
  "Pes_UltimaVisita",
];
const POINTS_ALIASES = ["Pontos", "Pes_Pontos", "Fidelidade"];
const LOGIN_ALIASES = ["Login", "Usuario", "Pes_Login"];

const CEP_ALIASES = ["CEP", "Pes_CEP"];
const STREET_ALIASES = ["Endereco", "Logradouro", "Rua", "Pes_Endereco"];
const NUMBER_ALIASES = ["Numero", "Num", "Pes_Numero"];
const COMPLEMENT_ALIASES = ["Complemento", "Pes_Complemento"];
const NEIGHBORHOOD_ALIASES = ["Bairro", "Pes_Bairro"];
const CITY_ALIASES = ["Cidade", "Municipio", "Pes_Cidade"];
const STATE_ALIASES = ["UF", "Estado", "Pes_UF"];

const MANAGER_FLAG_ALIASES = ["Gestor", "Pes_Gestor", "EhGestor"];
const DISP_FLAG_ALIASES = ["Disp", "Disponivel", "Pes_Disp"];

const SERVICE_NAME_ALIASES = [
  "Descricao",
  "Ser_Descricao",
  "Nome",
  "Servico",
  "Ser_Nome",
];
const SERVICE_PRICE_ALIASES = ["Valor", "Ser_Valor", "Preco", "Ser_Preco"];
const SERVICE_DURATION_ALIASES = [
  "Tempo",
  "Ser_Tempo",
  "Duracao",
  "Ser_Duracao",
  "Minutos",
];
const SERVICE_COMMISSION_ALIASES = [
  "Comissao",
  "Ser_Comissao",
  "PercentualComissao",
];
const SERVICE_CATEGORY_NAME_ALIASES = [
  "Categoria",
  "TCa_Descricao",
  "CategoriaDescricao",
];
const SERVICE_CATEGORY_CODE_ALIASES = ["TCa_Codigo", "CategoriaCodigo"];
const SERVICE_AVAILABILITY_ALIASES = ["Disponivel", "Agendavel"];
const SERVICE_PRESENTATION_FLAG_ALIASES = [
  "Ser_Dis_Apresentacao",
  "Apresentacao",
];

const PACKAGE_NAME_ALIASES = ["Descricao", "Pac_Descricao", "Nome", "Pacote"];
const PACKAGE_PRICE_ALIASES = ["Valor", "Pac_Valor", "Preco"];
const PACKAGE_STATUS_ALIASES = ["Status", "Ativo", "Pac_Status"];

const COMBO_NAME_ALIASES = ["Descricao", "CBo_Descricao", "Nome", "Combo"];
const COMBO_PRICE_ALIASES = ["Valor", "CBo_Valor", "Preco"];
const COMBO_DURATION_ALIASES = ["Duracao", "Tempo", "CBo_Tempo", "DuracaoTotal"];
const COMBO_FLAG_ALIASES = ["Ativo", "Disponivel", "CBo_Ativo", "Sinalizadores"];

const SALE_CUSTOMER_ID_ALIASES = [
  "Pes_Codigo",
  "ClienteCodigo",
  "Cli_Codigo",
  "CodigoCliente",
  "cliente_id",
  "pes_id",
];
const SALE_PACKAGE_ID_ALIASES = [
  "Pac_Codigo",
  "PacoteCodigo",
  "CodigoPacote",
  "pacote_id",
];
const SALE_CONTRACTED_SESSIONS_ALIASES = [
  "Sessoes",
  "QtdSessoes",
  "SessoesContratadas",
  "sessoes_contratadas",
  "Quantidade",
  "TotalSessoes",
  "total_sessoes",
  "PPa_QtdSessoes",
  "PPa_Quantidade",
  "Contratadas",
];
const SALE_USED_SESSIONS_ALIASES = [
  "Usadas",
  "QtdUsadas",
  "SessoesUsadas",
  "sessoes_usadas",
  "Utilizadas",
  "PPa_QtdUsadas",
  "PPa_Usadas",
];
const SALE_REMAINING_SESSIONS_ALIASES = [
  "Restantes",
  "QtdRestantes",
  "SessoesRestantes",
  "sessoes_restantes",
  "SaldoSessoes",
  "saldo_sessoes",
  "PPa_QtdRestantes",
  "PPa_Restantes",
];
const SALE_CREDIT_ALIASES = [
  "Credito",
  "SaldoCredito",
  "saldo_credito",
  "ValorCredito",
  "valor_credito",
  "Saldo",
  "CreditoOriginal",
  "credito_original",
  "PPa_ValorCredito",
  "PPa_Credito",
  "PPa_Saldo",
];
const SALE_VALUE_ALIASES = [
  "ValorVenda",
  "valor_venda",
  "Valor",
  "TotalVenda",
  "total_venda",
  "ValorTotal",
  "PPa_Valor",
  "PPa_ValorVenda",
];
const SALE_EXPIRY_ALIASES = [
  "Validade",
  "DataValidade",
  "data_validade",
  "Vencimento",
  "PPa_Validade",
  "PPa_DataValidade",
];
const SALE_DATE_ALIASES = ["DataVenda", "Data", "Cadastro", "PPa_Data"];

// ============================================================
// Tipos de entrada e saída do analisador
// ============================================================

export type DatasetSourcePair = {
  primary: LoadedSourceTable;
  idComplement?: LoadedSourceTable | null;
  capturedAt?: string | null;
};

export type ExistingTenantSnapshot = {
  mappingsByEntityAndLegacyId: Map<
    string,
    {
      mappingId: string;
      entityType: LegacyEntityType;
      legacyId: string;
      idKind: "official_id" | "provisional_row";
      targetEntityId: string | null;
      rowFingerprint: string;
      resolutionStatus: string;
    }
  >;
  hasAnyMappingsByDataset: Set<LegacyDataset>;
  personsByCpf: Map<
    string,
    {
      personId: string;
      customerProfileId: string | null;
      staffMemberId: string | null;
      professionalProfileId: string | null;
      status: PersonStatus;
    }
  >;
  personsByPhone: Map<
    string,
    Array<{
      personId: string;
      fullNameNormalized: string;
      customerProfileId: string | null;
      staffMemberId: string | null;
      status: PersonStatus;
    }>
  >;
  personsByEmail: Map<
    string,
    Array<{
      personId: string;
      fullNameNormalized: string;
      customerProfileId: string | null;
      staffMemberId: string | null;
      status: PersonStatus;
    }>
  >;
  personsByName: Map<
    string,
    Array<{
      personId: string;
      phoneE164: string | null;
      customerProfileId: string | null;
      staffMemberId: string | null;
      status: PersonStatus;
    }>
  >;
  servicesByNameNormalized: Map<
    string,
    {
      serviceId: string;
      priceCents: number | null;
      durationMinutes: number;
      status: PersonStatus;
    }
  >;
  baselineCounts?: {
    persons: number;
    customers: number;
    staff: number;
    professionals: number;
    services: number;
    activeMappings: number;
  };
};

export function createEmptyTenantSnapshot(): ExistingTenantSnapshot {
  return {
    mappingsByEntityAndLegacyId: new Map(),
    hasAnyMappingsByDataset: new Set(),
    personsByCpf: new Map(),
    personsByPhone: new Map(),
    personsByEmail: new Map(),
    personsByName: new Map(),
    servicesByNameNormalized: new Map(),
    baselineCounts: {
      persons: 0,
      customers: 0,
      staff: 0,
      professionals: 0,
      services: 0,
      activeMappings: 0,
    },
  };
}

export type PlannedRegistrationPending = {
  reasonCode: PersonPendingReasonCode;
  description: string;
  source: "opt_in_flag" | "pendings_manifest";
};

export type NormalizedCustomerPayload = {
  kind: "customer";
  targetStatus: PersonStatus;
  fullName: string;
  fullNameNormalized: string;
  contactStatus: PersonContactStatus;
  phoneRaw: string | null;
  phoneE164: string | null;
  phoneDdi: string | null;
  secondaryPhoneRaw: string | null;
  secondaryPhoneE164: string | null;
  email: string | null;
  cpf: string | null;
  birthDate: string | null;
  acquisitionOrigin: string | null;
  referralNote: string | null;
  notes: string | null;
  address: PersonAddress | null;
  legacyRegisteredAtUtc: string | null;
  legacyRegisteredAtDateIso: string | null;
  legacyLastVisitDateIso: string | null;
  legacyPoints: number | null;
  hadLegacyLogin: boolean;
  autoPendings: PlannedRegistrationPending[];
};

export type NormalizedProfessionalPayload = {
  kind: "professional";
  targetStatus: PersonStatus;
  fullName: string;
  fullNameNormalized: string;
  displayName: string;
  phoneRaw: string | null;
  phoneE164: string | null;
  phoneDdi: string | null;
  email: string | null;
  cpf: string | null;
  legacyIsManagerFlag: boolean;
  legacyDispRaw: string | null;
  acceptsBookings: false;
  matchedPersonId: string | null;
  matchedBatchCustomerLegacyId: string | null;
  autoPendings: PlannedRegistrationPending[];
};

export type NormalizedServicePayload = {
  kind: "service";
  targetStatus: PersonStatus;
  name: string;
  nameNormalized: string;
  priceCents: number | null;
  durationMinutes: number | null;
  commissionBps: number | null;
  commissionWasEmpty: boolean;
  legacyCategoryCode: string | null;
  legacyCategoryName: string | null;
  legacyAvailabilityRaw: string | null;
  legacyPresentationFlag: string | null;
  bookable: false;
  suggestedReturnDays: null;
};

export type NormalizedPackageCatalogPayload = {
  kind: "package_definition";
  name: string;
  nameNormalized: string;
  priceCents: number | null;
  legacyStatusRaw: string | null;
};

export type NormalizedComboCatalogPayload = {
  kind: "combo_definition";
  name: string;
  nameNormalized: string;
  priceCents: number | null;
  durationMinutes: number | null;
  legacyFlagsRaw: string | null;
};

export type NormalizedPackageSalePayload = {
  kind: "package_sale";
  customerLegacyId: string | null;
  packageLegacyId: string | null;
  customerResolved: boolean;
  packageResolved: boolean;
  contractedSessions: number | null;
  usedSessions: number | null;
  remainingSessions: number | null;
  originalCreditCents: number | null;
  reportedSaleValueCents: number | null;
  expiryDateIso: string | null;
  expiryYear: number | null;
  expiryAnomalous: boolean;
  saleDateIso: string | null;
};

export type NormalizedRowPayload =
  | NormalizedCustomerPayload
  | NormalizedProfessionalPayload
  | NormalizedServicePayload
  | NormalizedPackageCatalogPayload
  | NormalizedComboCatalogPayload
  | NormalizedPackageSalePayload;

export type StagedRowPlan = {
  dataset: LegacyDataset;
  entityType: LegacyEntityType;
  rowNumber: number;
  sourceSheet: string;
  legacyId: string | null;
  idKind: "official_id" | "provisional_row";
  sourceIdField: string | null;
  rowFingerprint: string;
  classification: LegacyStagingClassification;
  reasonCodes: ReasonCode[];
  unmappedFields: string[];
  normalizedPayload: NormalizedRowPayload;
  conflictCandidates: LegacyConflictCandidate[];
  existingTargetEntityId: string | null;
};

export type DatasetAggregatedCounts = {
  dataset: LegacyDataset;
  totalRows: number;
  withOfficialIdCount: number;
  provisionalIdCount: number;
  idReconciliation?: {
    matchedUnambiguous: number;
    matchedMultiTupleDistinctIds: number;
    unmatchedPrimary: number;
    unmatchedIdRows: number;
  } | null;
  classifications: Record<LegacyStagingClassification, number>;
  reasonCodeCounts: Record<string, number>;
  unmappedColumns: string[];
  formulaCellsCount: number;
};

/**
 * Relatório estritamente agregado (ZERO PII: sem nomes, CPFs, telefones, e-mails ou observações).
 * Seguro para logs, CLI stdout, JSON de prévia, resumo de lote e auditoria.
 */
export type AggregatedPreviewReport = {
  parserVersion: string;
  sourceSystem: typeof MIGRATION_05A_SOURCE_SYSTEM;
  batchKind: LegacyBatchKind;
  manifestChecksum: string;
  timezone: string;
  totalRowsAllDatasets: number;
  baseCoreRowsTotal: number;
  complementaryCatalogRowsTotal: number;
  sourceFiles: LegacySourceFileMetadata[];
  byDataset: Partial<Record<LegacyDataset, DatasetAggregatedCounts>>;
  totalsByClassification: Record<LegacyStagingClassification, number>;
  reasonCodeHistogram: Record<string, number>;
  qualityMetrics: {
    customers: {
      activeRows: number;
      removedRows: number;
      totalRows: number;
      distinctOfficialIds: number;
      missingCpfCount: number;
      invalidCpfCount: number;
      missingEmailCount: number;
      invalidEmailCount: number;
      shortPhoneCount: number;
      invalidPhoneCount: number;
      ddiDistribution: Record<string, number>;
      withBirthDateCount: number;
      withLastVisitCount: number;
      duplicateTupleDistinctIdCount: number;
      sharedPhoneFamilyCandidateCount: number;
      homonymCandidateCount: number;
      removedOverlapActiveCount: number;
      removedActiveCpfConflictCount: number;
      registeredAtMinDateIso: string | null;
      registeredAtMaxDateIso: string | null;
    };
    professionals: {
      activeRows: number;
      removedRows: number;
      totalRows: number;
      distinctOfficialIds: number;
      legacyManagerFlagCount: number;
      activeManagerFlagCount: number;
      emptyDispCount: number;
      matchedExistingCustomerByCpfCount: number;
      candidateCustomerReviewCount: number;
    };
    services: {
      totalRows: number;
      distinctOfficialIds: number;
      distinctNamesCount: number;
      missingCategoryCount: number;
      missingAvailabilityCount: number;
      presentationFlagDistribution: Record<string, number>;
      durationMinMinutes: number | null;
      durationMaxMinutes: number | null;
      outOfRangeDurationCount: number;
      priceMinCents: number | null;
      priceMaxCents: number | null;
      commissionDistribution: {
        bps6000: number;
        bps5000: number;
        bps10000: number;
        empty: number;
        other: number;
        invalid: number;
      };
    };
    packagesPreview: {
      packagesCatalogCount: number;
      combosCatalogCount: number;
      packageSalesCount: number;
      salesLinkedToCustomerCount: number;
      salesLinkedToPackageCount: number;
      orphanCustomerSalesCount: number;
      orphanPackageSalesCount: number;
      totalContractedSessions: number;
      totalUsedSessions: number;
      totalRemainingSessions: number;
      salesWithRemainingSessionsCount: number;
      sessionCountMismatchCount: number;
      totalOriginalCreditCents: number;
      totalReportedSaleValueCents: number;
      anomalousExpiryCount: number;
      anomalousExpiryYears: number[];
      nonProportionalCreditCount: number;
    };
  };
  importReadiness: {
    importableBaseRows: number;
    blockedOrReviewRows: number;
    invalidRows: number;
    stagedPreviewOnlyRows: number;
  };
  pendingsSummary: {
    allowIncompleteLegacyPhone: boolean;
    allowSeparateProfessionalContact: boolean;
    incompleteLegacyPhoneCount: number;
    separateProfessionalContactCount: number;
    manifestFilename: string | null;
    manifestSha256: string | null;
    manifestEntriesTotal: number;
    manifestMatchedCount: number;
    manifestUnmatchedCount: number;
    totalPendingsToOpen: number;
    byReasonCode: Record<string, number>;
  };
  gapsAndBlockers: string[];
};

export type AnalyzedMigrationPlan = {
  batchKind: LegacyBatchKind;
  manifestChecksum: string;
  sourceFiles: LegacySourceFileMetadata[];
  rows: StagedRowPlan[];
  report: AggregatedPreviewReport;
};

// ============================================================
// Reconciliação determinística XLSX + JSON de IDs (05A §6)
// ============================================================

function buildCustomerTupleKey(cells: Record<string, string>): string {
  const name = normalizeSearchText(pickCellByAliases(cells, NAME_ALIASES).value);
  const cpf = extractDigits(pickCellByAliases(cells, CPF_ALIASES).value);
  const ddi = pickCellByAliases(cells, DDI_ALIASES).value;
  const rawPhone = pickCellByAliases(cells, PHONE_ALIASES).value;
  const normPhone = normalizeLegacyPhone(ddi, rawPhone);
  const phone =
    normPhone.kind === "valid" ? normPhone.e164 : extractDigits(rawPhone);
  const email = pickCellByAliases(cells, EMAIL_ALIASES).value.trim().toLowerCase();
  return `${name}|${cpf}|${phone}|${email}`;
}

function buildProfessionalTupleKey(cells: Record<string, string>): string {
  const name = normalizeSearchText(pickCellByAliases(cells, NAME_ALIASES).value);
  const nick = normalizeSearchText(
    pickCellByAliases(cells, DISPLAY_NAME_ALIASES).value,
  );
  const ddi = pickCellByAliases(cells, DDI_ALIASES).value;
  const rawPhone = pickCellByAliases(cells, PHONE_ALIASES).value;
  const normPhone = normalizeLegacyPhone(ddi, rawPhone);
  const phone =
    normPhone.kind === "valid" ? normPhone.e164 : extractDigits(rawPhone);
  const email = pickCellByAliases(cells, EMAIL_ALIASES).value.trim().toLowerCase();
  return `${name}|${nick}|${phone}|${email}`;
}

function buildServiceTupleKey(cells: Record<string, string>): string {
  const name = normalizeSearchText(
    pickCellByAliases(cells, SERVICE_NAME_ALIASES).value,
  );
  const price = normalizeLegacyMoneyCents(
    pickCellByAliases(cells, SERVICE_PRICE_ALIASES).value,
  );
  const dur = normalizeLegacyDurationMinutes(
    pickCellByAliases(cells, SERVICE_DURATION_ALIASES).value,
  );
  const comm = normalizeLegacyCommissionBps(
    pickCellByAliases(cells, SERVICE_COMMISSION_ALIASES).value,
  );
  return `${name}|${price.cents ?? ""}|${dur.minutes ?? ""}|${comm.bps ?? ""}`;
}

function reconcileWithIdComplement(
  dataset: LegacyDataset,
  primary: LoadedSourceTable,
  idComplement: LoadedSourceTable,
  idAliases: readonly string[],
): {
  resolvedIdByRowNumber: Map<
    number,
    { legacyId: string; idField: string; complementCells: Record<string, string> }
  >;
  stats: {
    matchedUnambiguous: number;
    matchedMultiTupleDistinctIds: number;
    unmatchedPrimary: number;
    unmatchedIdRows: number;
  };
} {
  const keyFn =
    dataset === "customers_active" || dataset === "customers_removed"
      ? buildCustomerTupleKey
      : dataset === "professionals_active" ||
          dataset === "professionals_removed"
        ? buildProfessionalTupleKey
        : buildServiceTupleKey;

  const idQueuesByTuple = new Map<
    string,
    Array<{
      legacyId: string;
      idField: string;
      complementCells: Record<string, string>;
    }>
  >();

  for (const row of idComplement.rows) {
    const picked = pickCellByAliases(row.cells, idAliases);
    const id = normalizeOfficialLegacyId(picked.value);
    if (!id) continue;
    const tuple = keyFn(row.cells);
    const list = idQueuesByTuple.get(tuple) ?? [];
    list.push({
      legacyId: id,
      idField: picked.matchedKey ?? idAliases[0]!,
      complementCells: row.cells,
    });
    idQueuesByTuple.set(tuple, list);
  }

  // Conta tamanho inicial de cada fila para distinguir inequívocos vs tuplas repetidas
  const initialCountByTuple = new Map<string, number>();
  for (const [k, v] of idQueuesByTuple.entries()) {
    initialCountByTuple.set(k, v.length);
  }

  const resolvedIdByRowNumber = new Map<
    number,
    { legacyId: string; idField: string; complementCells: Record<string, string> }
  >();
  let matchedUnambiguous = 0;
  let matchedMultiTupleDistinctIds = 0;
  let unmatchedPrimary = 0;

  for (const row of primary.rows) {
    const tuple = keyFn(row.cells);
    const queue = idQueuesByTuple.get(tuple);
    if (queue && queue.length > 0) {
      const assigned = queue.shift()!;
      resolvedIdByRowNumber.set(row.rowNumber, assigned);
      if ((initialCountByTuple.get(tuple) ?? 1) === 1) {
        matchedUnambiguous += 1;
      } else {
        matchedMultiTupleDistinctIds += 1;
      }
    } else {
      unmatchedPrimary += 1;
    }
  }

  let unmatchedIdRows = 0;
  for (const queue of idQueuesByTuple.values()) {
    unmatchedIdRows += queue.length;
  }

  return {
    resolvedIdByRowNumber,
    stats: {
      matchedUnambiguous,
      matchedMultiTupleDistinctIds,
      unmatchedPrimary,
      unmatchedIdRows,
    },
  };
}

function createEmptyClassificationRecord(): Record<
  LegacyStagingClassification,
  number
> {
  return {
    valid_new: 0,
    linkable_existing: 0,
    proposed_update: 0,
    duplicate_tuple_distinct_id: 0,
    duplicate_in_batch: 0,
    conflict_requires_review: 0,
    invalid_data: 0,
    unimportable: 0,
    staged_preview_only: 0,
  };
}

function addReason(reasons: ReasonCode[], code: ReasonCode): void {
  if (!reasons.includes(code)) {
    reasons.push(code);
  }
}

// ============================================================
// Analisador principal determinístico (ZERO escrita em banco)
// ============================================================

export function analyzeMigrationSources(params: {
  sources: Partial<Record<LegacyDataset, DatasetSourcePair>>;
  existingTenant?: ExistingTenantSnapshot;
  timezone?: string;
  referenceDate?: Date;
  holdRemoved?: boolean;
  allowIncompleteLegacyPhone?: boolean;
  allowSeparateProfessionalContact?: boolean;
  pendingsManifest?: LoadedPendingsManifest | null;
}): AnalyzedMigrationPlan {
  const timezone = params.timezone ?? DEFAULT_LEGACY_TIMEZONE;
  const referenceDate = params.referenceDate ?? new Date();
  const existing = params.existingTenant ?? createEmptyTenantSnapshot();
  const holdRemoved = Boolean(params.holdRemoved);
  const allowIncompleteLegacyPhone = Boolean(params.allowIncompleteLegacyPhone);
  const allowSeparateProfessionalContact = Boolean(
    params.allowSeparateProfessionalContact,
  );
  const pendingsManifest = params.pendingsManifest ?? null;

  const presentDatasets = (
    Object.keys(params.sources) as LegacyDataset[]
  ).filter((d) => params.sources[d] !== undefined);

  const singleDataset = presentDatasets.length === 1 ? presentDatasets[0]! : null;
  const batchKind: LegacyBatchKind =
    singleDataset &&
    (LEGACY_BATCH_KINDS as readonly string[]).includes(singleDataset)
      ? (singleDataset as LegacyBatchKind)
      : "base_05a";

  const sourceFiles: LegacySourceFileMetadata[] = [];
  for (const dataset of presentDatasets) {
    const pair = params.sources[dataset]!;
    sourceFiles.push({
      dataset,
      filename: pair.primary.filename,
      format: pair.primary.format,
      sha256: pair.primary.sha256,
      byteSize: pair.primary.byteSize,
      rowCount: pair.primary.rows.length,
      idFileFilename: pair.idComplement?.filename ?? null,
      idFileSha256: pair.idComplement?.sha256 ?? null,
      capturedAt: pair.capturedAt ?? null,
    });
  }

  const baseManifestChecksum = computeManifestChecksum(
    sourceFiles.map((f) => ({
      dataset: f.dataset,
      sha256: f.sha256,
      idFileSha256: f.idFileSha256,
    })),
    batchKind,
  );
  const manifestChecksum =
    allowIncompleteLegacyPhone ||
    allowSeparateProfessionalContact ||
    holdRemoved ||
    pendingsManifest
      ? computeCanonicalFingerprint({
          baseManifestChecksum,
          holdRemoved,
          allowIncompleteLegacyPhone,
          allowSeparateProfessionalContact,
          pendingsManifestSha256: pendingsManifest?.sha256 ?? null,
        })
      : baseManifestChecksum;

  const matchedManifestEntryKeys = new Set<string>();
  let incompleteLegacyPhoneCount = 0;
  let separateProfessionalContactCount = 0;

  const collectManifestPendings = (
    dataset: LegacyDataset,
    legacyId: string | null,
    reasons: ReasonCode[],
  ): PlannedRegistrationPending[] => {
    if (!pendingsManifest || !legacyId) return [];
    const hits = pendingsManifest.byDatasetAndLegacyId.get(
      `${dataset}:${legacyId}`,
    );
    if (!hits || hits.length === 0) return [];
    addReason(reasons, REASON_CODES.PENDING_MANIFEST_ATTACHED);
    return hits.map((h) => {
      matchedManifestEntryKeys.add(`${h.dataset}:${h.legacyId}:${h.reasonCode}`);
      return {
        reasonCode: h.reasonCode,
        description: h.description,
        source: "pendings_manifest" as const,
      };
    });
  };

  const allPlans: StagedRowPlan[] = [];
  const byDataset: Partial<Record<LegacyDataset, DatasetAggregatedCounts>> = {};

  // Métricas agregadas sem PII
  const customerMetrics = {
    activeRows: 0,
    removedRows: 0,
    totalRows: 0,
    distinctOfficialIds: 0,
    missingCpfCount: 0,
    invalidCpfCount: 0,
    missingEmailCount: 0,
    invalidEmailCount: 0,
    shortPhoneCount: 0,
    invalidPhoneCount: 0,
    ddiDistribution: {} as Record<string, number>,
    withBirthDateCount: 0,
    withLastVisitCount: 0,
    duplicateTupleDistinctIdCount: 0,
    sharedPhoneFamilyCandidateCount: 0,
    homonymCandidateCount: 0,
    removedOverlapActiveCount: 0,
    removedActiveCpfConflictCount: 0,
    registeredAtMinDateIso: null as string | null,
    registeredAtMaxDateIso: null as string | null,
  };

  const professionalMetrics = {
    activeRows: 0,
    removedRows: 0,
    totalRows: 0,
    distinctOfficialIds: 0,
    legacyManagerFlagCount: 0,
    activeManagerFlagCount: 0,
    emptyDispCount: 0,
    matchedExistingCustomerByCpfCount: 0,
    candidateCustomerReviewCount: 0,
  };

  const serviceMetrics = {
    totalRows: 0,
    distinctOfficialIds: 0,
    distinctNamesCount: 0,
    missingCategoryCount: 0,
    missingAvailabilityCount: 0,
    presentationFlagDistribution: {} as Record<string, number>,
    durationMinMinutes: null as number | null,
    durationMaxMinutes: null as number | null,
    outOfRangeDurationCount: 0,
    priceMinCents: null as number | null,
    priceMaxCents: null as number | null,
    commissionDistribution: {
      bps6000: 0,
      bps5000: 0,
      bps10000: 0,
      empty: 0,
      other: 0,
      invalid: 0,
    },
  };

  const packagesMetrics = {
    packagesCatalogCount: 0,
    combosCatalogCount: 0,
    packageSalesCount: 0,
    salesLinkedToCustomerCount: 0,
    salesLinkedToPackageCount: 0,
    orphanCustomerSalesCount: 0,
    orphanPackageSalesCount: 0,
    totalContractedSessions: 0,
    totalUsedSessions: 0,
    totalRemainingSessions: 0,
    salesWithRemainingSessionsCount: 0,
    sessionCountMismatchCount: 0,
    totalOriginalCreditCents: 0,
    totalReportedSaleValueCents: 0,
    anomalousExpiryCount: 0,
    anomalousExpiryYears: [] as number[],
    nonProportionalCreditCount: 0,
  };

  // Índices intra-lote para reconciliação de clientes, profissionais, serviços e pacotes
  const customerOfficialIds = new Set<string>();
  const customerByCpfInBatch = new Map<
    string,
    { dataset: LegacyDataset; rowNumber: number; legacyId: string | null }
  >();
  const activeCustomersByTuple = new Map<
    string,
    Array<{ rowNumber: number; legacyId: string | null }>
  >();
  const removedCustomersByTuple = new Map<
    string,
    Array<{ rowNumber: number; legacyId: string | null }>
  >();
  const activeCustomersByCpf = new Map<
    string,
    { rowNumber: number; legacyId: string | null }
  >();
  const activeCustomersByPhone = new Map<
    string,
    Array<{ rowNumber: number; legacyId: string | null; nameNormalized: string }>
  >();
  const activeCustomersByName = new Map<
    string,
    Array<{ rowNumber: number; legacyId: string | null; phoneE164: string | null }>
  >();
  const customersByPhoneAll = new Map<
    string,
    Array<{
      dataset: LegacyDataset;
      rowNumber: number;
      legacyId: string | null;
      nameNormalized: string;
    }>
  >();
  const customersByNameAll = new Map<
    string,
    Array<{
      dataset: LegacyDataset;
      rowNumber: number;
      legacyId: string | null;
      phoneE164: string | null;
    }>
  >();

  // ----------------------------------------------------------------
  // 1) CLIENTES (ativos primeiro, depois removidos)
  // ----------------------------------------------------------------
  const customerKnownColumns = [
    ...CUSTOMER_ACTIVE_ID_ALIASES,
    ...CUSTOMER_REMOVED_ID_ALIASES,
    ...NAME_ALIASES,
    ...DDI_ALIASES,
    ...PHONE_ALIASES,
    ...SECONDARY_PHONE_ALIASES,
    ...CPF_ALIASES,
    ...EMAIL_ALIASES,
    ...BIRTH_DATE_ALIASES,
    ...ACQUISITION_ORIGIN_ALIASES,
    ...NOTES_ALIASES,
    ...REGISTERED_AT_ALIASES,
    ...LAST_VISIT_ALIASES,
    ...POINTS_ALIASES,
    ...CEP_ALIASES,
    ...STREET_ALIASES,
    ...NUMBER_ALIASES,
    ...COMPLEMENT_ALIASES,
    ...NEIGHBORHOOD_ALIASES,
    ...CITY_ALIASES,
    ...STATE_ALIASES,
  ];

  const customerPlans: StagedRowPlan[] = [];

  for (const dataset of ["customers_active", "customers_removed"] as const) {
    const pair = params.sources[dataset];
    if (!pair) continue;

    const isRemoved = dataset === "customers_removed";
    const idAliases = isRemoved
      ? CUSTOMER_REMOVED_ID_ALIASES
      : CUSTOMER_ACTIVE_ID_ALIASES;

    const idReconciliation = pair.idComplement
      ? reconcileWithIdComplement(
          dataset,
          pair.primary,
          pair.idComplement,
          idAliases,
        )
      : null;

    const unmappedColumns = findUnmappedColumns(
      pair.primary.headers,
      customerKnownColumns,
    );

    const dsCounts: DatasetAggregatedCounts = {
      dataset,
      totalRows: pair.primary.rows.length,
      withOfficialIdCount: 0,
      provisionalIdCount: 0,
      idReconciliation: idReconciliation?.stats ?? null,
      classifications: createEmptyClassificationRecord(),
      reasonCodeCounts: {},
      unmappedColumns,
      formulaCellsCount: pair.primary.formulaCellsCount,
    };

    if (isRemoved) {
      customerMetrics.removedRows += pair.primary.rows.length;
    } else {
      customerMetrics.activeRows += pair.primary.rows.length;
    }
    customerMetrics.totalRows += pair.primary.rows.length;

    for (const row of pair.primary.rows) {
      const reasons: ReasonCode[] = [];
      const candidates: LegacyConflictCandidate[] = [];

      if (row.hadFormulaCell) {
        addReason(reasons, REASON_CODES.FORMULA_CELL_TREATED_AS_DATA);
      }

      // ID oficial: do próprio arquivo ou da reconciliação complementar
      const directIdPick = pickCellByAliases(row.cells, idAliases);
      const directId = normalizeOfficialLegacyId(directIdPick.value);
      const reconciledId = idReconciliation?.resolvedIdByRowNumber.get(
        row.rowNumber,
      );
      const legacyId = directId ?? reconciledId?.legacyId ?? null;
      const sourceIdField = directId
        ? directIdPick.matchedKey
        : (reconciledId?.idField ?? null);

      if (legacyId) {
        dsCounts.withOfficialIdCount += 1;
      } else {
        dsCounts.provisionalIdCount += 1;
        addReason(reasons, REASON_CODES.MISSING_LEGACY_ID_PROVISIONAL);
        if (pair.idComplement) {
          addReason(reasons, REASON_CODES.UNMATCHED_ID_RECONCILIATION);
        }
      }

      const fullName = pickCellByAliases(row.cells, NAME_ALIASES).value.trim();
      const fullNameNormalized = normalizeSearchText(fullName);
      if (fullName.length < 2) {
        addReason(reasons, REASON_CODES.MISSING_FULL_NAME);
      }

      const ddiRaw = pickCellByAliases(row.cells, DDI_ALIASES).value;
      const phoneRawCell = pickCellByAliases(row.cells, PHONE_ALIASES).value;
      const phone = normalizeLegacyPhone(ddiRaw, phoneRawCell);
      if (phone.kind === "valid") {
        customerMetrics.ddiDistribution[phone.ddi] =
          (customerMetrics.ddiDistribution[phone.ddi] ?? 0) + 1;
      } else if (phone.kind === "empty") {
        addReason(reasons, REASON_CODES.INVALID_PHONE_MISSING);
        customerMetrics.invalidPhoneCount += 1;
      } else if (phone.kind === "too_short") {
        addReason(reasons, REASON_CODES.INVALID_PHONE_TOO_SHORT);
        customerMetrics.shortPhoneCount += 1;
        customerMetrics.ddiDistribution[phone.ddi] =
          (customerMetrics.ddiDistribution[phone.ddi] ?? 0) + 1;
      } else {
        addReason(reasons, REASON_CODES.INVALID_PHONE_FORMAT);
        customerMetrics.invalidPhoneCount += 1;
      }

      const secPhoneCell = pickCellByAliases(
        row.cells,
        SECONDARY_PHONE_ALIASES,
      ).value;
      const secPhone = normalizeLegacyPhone(ddiRaw, secPhoneCell);
      if (secPhone.kind === "too_short" || secPhone.kind === "invalid") {
        addReason(reasons, REASON_CODES.INVALID_SECONDARY_PHONE);
      }

      const cpf = normalizeLegacyCpf(
        pickCellByAliases(row.cells, CPF_ALIASES).value,
      );
      if (cpf.kind === "empty") {
        customerMetrics.missingCpfCount += 1;
      } else if (cpf.kind === "invalid") {
        customerMetrics.invalidCpfCount += 1;
        addReason(reasons, REASON_CODES.INVALID_CPF);
      }

      const email = normalizeLegacyEmail(
        pickCellByAliases(row.cells, EMAIL_ALIASES).value,
      );
      if (email.kind === "empty") {
        customerMetrics.missingEmailCount += 1;
      } else if (email.kind === "invalid") {
        customerMetrics.invalidEmailCount += 1;
        addReason(reasons, REASON_CODES.INVALID_EMAIL);
      }

      const birth = normalizeLegacyBirthDate(
        pickCellByAliases(row.cells, BIRTH_DATE_ALIASES).value,
        referenceDate,
      );
      if (birth.kind === "valid") {
        customerMetrics.withBirthDateCount += 1;
      } else if (birth.kind === "invalid") {
        addReason(reasons, REASON_CODES.INVALID_BIRTH_DATE);
      }

      const addressResult = normalizeLegacyAddress({
        cep: pickCellByAliases(row.cells, CEP_ALIASES).value,
        street: pickCellByAliases(row.cells, STREET_ALIASES).value,
        number: pickCellByAliases(row.cells, NUMBER_ALIASES).value,
        complement: pickCellByAliases(row.cells, COMPLEMENT_ALIASES).value,
        neighborhood: pickCellByAliases(row.cells, NEIGHBORHOOD_ALIASES).value,
        city: pickCellByAliases(row.cells, CITY_ALIASES).value,
        state: pickCellByAliases(row.cells, STATE_ALIASES).value,
      });
      if (addressResult.invalidCep) {
        addReason(reasons, REASON_CODES.INVALID_ADDRESS_CEP);
      }
      if (addressResult.invalidState) {
        addReason(reasons, REASON_CODES.INVALID_ADDRESS_STATE);
      }

      const originResult = normalizeLegacyAcquisitionOrigin(
        pickCellByAliases(row.cells, ACQUISITION_ORIGIN_ALIASES).value,
      );
      const notesRaw = pickCellByAliases(row.cells, NOTES_ALIASES).value.trim();
      const notes = notesRaw ? notesRaw.slice(0, 1000) : null;

      const regAt = normalizeLegacyTimestamp(
        pickCellByAliases(row.cells, REGISTERED_AT_ALIASES).value,
        timezone,
      );
      if (regAt.kind === "invalid") {
        addReason(reasons, REASON_CODES.INVALID_REGISTERED_AT);
      } else if (regAt.kind === "valid" && !isRemoved) {
        if (
          !customerMetrics.registeredAtMinDateIso ||
          regAt.dateIso < customerMetrics.registeredAtMinDateIso
        ) {
          customerMetrics.registeredAtMinDateIso = regAt.dateIso;
        }
        if (
          !customerMetrics.registeredAtMaxDateIso ||
          regAt.dateIso > customerMetrics.registeredAtMaxDateIso
        ) {
          customerMetrics.registeredAtMaxDateIso = regAt.dateIso;
        }
      }

      const lastVisit = parseLegacyCalendarDate(
        pickCellByAliases(row.cells, LAST_VISIT_ALIASES).value,
      );
      if (lastVisit.kind === "valid") {
        customerMetrics.withLastVisitCount += 1;
      }

      const pointsVal = normalizeLegacyInteger(
        pickCellByAliases(row.cells, POINTS_ALIASES).value,
      );
      if (pointsVal !== null && pointsVal !== 0) {
        addReason(reasons, REASON_CODES.LEGACY_POINTS_METADATA_ONLY);
      }

      const hadLegacyLogin =
        pickCellByAliases(row.cells, LOGIN_ALIASES).value.trim().length > 0;
      if (hadLegacyLogin) {
        addReason(reasons, REASON_CODES.LEGACY_LOGIN_IGNORED_NO_AUTH);
      }

      if (isRemoved) {
        addReason(reasons, REASON_CODES.REMOVED_CUSTOMER_PRESERVED_INACTIVE);
        if (holdRemoved) {
          addReason(reasons, REASON_CODES.REMOVED_HELD_FOR_LATER_DECISION);
        }
      }

      const isIncompletePhoneOptIn =
        allowIncompleteLegacyPhone && phone.kind !== "valid";
      const customerAutoPendings: PlannedRegistrationPending[] = [];

      if (isIncompletePhoneOptIn) {
        addReason(reasons, REASON_CODES.LEGACY_PHONE_PENDING_CORRECTION);
        incompleteLegacyPhoneCount += 1;
        customerAutoPendings.push({
          reasonCode: "missing_valid_phone",
          description:
            phone.kind === "too_short"
              ? `Celular legado incompleto (${phone.digitsLength} dígitos) não importado; informar celular válido com DDD.`
              : "Celular legado ausente ou inválido não importado; informar celular válido com DDD.",
          source: "opt_in_flag",
        });
      }

      for (const mp of collectManifestPendings(dataset, legacyId, reasons)) {
        if (!customerAutoPendings.some((p) => p.reasonCode === mp.reasonCode)) {
          customerAutoPendings.push(mp);
        }
      }

      const normalizedPayload: NormalizedCustomerPayload = {
        kind: "customer",
        targetStatus: isRemoved ? "inactive" : "active",
        fullName,
        fullNameNormalized,
        contactStatus: isIncompletePhoneOptIn ? "pending_phone" : "valid",
        phoneRaw: phone.kind === "valid" ? phone.formatted : null,
        phoneE164: phone.kind === "valid" ? phone.e164 : null,
        phoneDdi:
          phone.kind === "valid" || phone.kind === "too_short"
            ? phone.ddi
            : null,
        secondaryPhoneRaw:
          secPhone.kind === "valid" ? secPhone.formatted : null,
        secondaryPhoneE164: secPhone.kind === "valid" ? secPhone.e164 : null,
        email: email.kind === "valid" ? email.email : null,
        cpf: cpf.kind === "valid" ? cpf.cpf : null,
        birthDate: birth.kind === "valid" ? birth.isoDate : null,
        acquisitionOrigin: originResult.origin,
        referralNote: originResult.rawFallbackNote,
        notes,
        address: addressResult.address,
        legacyRegisteredAtUtc: regAt.kind === "valid" ? regAt.utcIso : null,
        legacyRegisteredAtDateIso: regAt.kind === "valid" ? regAt.dateIso : null,
        legacyLastVisitDateIso:
          lastVisit.kind === "valid" ? lastVisit.isoDate : null,
        legacyPoints: pointsVal,
        hadLegacyLogin,
        autoPendings: customerAutoPendings,
      };

      const rowFingerprint = computeCanonicalFingerprint({
        dataset,
        legacyId,
        fullName: normalizedPayload.fullName,
        contactStatus: normalizedPayload.contactStatus,
        phoneE164: normalizedPayload.phoneE164,
        secondaryPhoneE164: normalizedPayload.secondaryPhoneE164,
        email: normalizedPayload.email,
        cpf: normalizedPayload.cpf,
        birthDate: normalizedPayload.birthDate,
        acquisitionOrigin: normalizedPayload.acquisitionOrigin,
        referralNote: normalizedPayload.referralNote,
        notes: normalizedPayload.notes,
        address: normalizedPayload.address,
        targetStatus: normalizedPayload.targetStatus,
      });

      // Classificação determinística sem descarte silencioso
      let classification: LegacyStagingClassification = "valid_new";
      let existingTargetEntityId: string | null = null;

      const hasHardDataError =
        fullName.length < 2 ||
        (phone.kind !== "valid" && !isIncompletePhoneOptIn) ||
        secPhone.kind === "too_short" ||
        secPhone.kind === "invalid" ||
        cpf.kind === "invalid" ||
        email.kind === "invalid" ||
        birth.kind === "invalid" ||
        addressResult.invalidCep ||
        addressResult.invalidState;

      // 1) Checagem de ID legado duplicado no mesmo lote
      let duplicateIdInBatch = false;
      if (legacyId) {
        if (customerOfficialIds.has(legacyId)) {
          duplicateIdInBatch = true;
          addReason(reasons, REASON_CODES.DUPLICATE_LEGACY_ID_IN_BATCH);
        } else {
          customerOfficialIds.add(legacyId);
        }
      }

      // 2) Checagem de mapeamento já existente no banco (idempotência e delta)
      const existingMapping = legacyId
        ? existing.mappingsByEntityAndLegacyId.get(
            `customer_profile:${legacyId}`,
          )
        : undefined;

      if (duplicateIdInBatch) {
        classification = "duplicate_in_batch";
      } else if (hasHardDataError) {
        classification = "invalid_data";
      } else if (isRemoved && holdRemoved) {
        classification = "conflict_requires_review";
      } else if (existingMapping && existingMapping.targetEntityId) {
        existingTargetEntityId = existingMapping.targetEntityId;
        if (existingMapping.rowFingerprint === rowFingerprint) {
          classification = "linkable_existing";
          addReason(reasons, REASON_CODES.EXISTING_MAPPING_UNCHANGED);
        } else {
          classification = "proposed_update";
          addReason(
            reasons,
            REASON_CODES.EXISTING_MAPPING_CHANGED_PROPOSED_UPDATE,
          );
        }
      } else if (!legacyId && existing.hasAnyMappingsByDataset.has(dataset)) {
        classification = "conflict_requires_review";
        addReason(reasons, REASON_CODES.EXPORT_WITHOUT_ID_REQUIRES_REVIEW);
      } else {
        // 3) Checagem de CPF duplicado (banco ou lote)
        if (normalizedPayload.cpf) {
          const dbByCpf = existing.personsByCpf.get(normalizedPayload.cpf);
          if (dbByCpf) {
            classification = "conflict_requires_review";
            addReason(reasons, REASON_CODES.CPF_CONFLICT_WITH_EXISTING);
            candidates.push({
              candidateType: "existing_db",
              targetEntityId: dbByCpf.customerProfileId ?? dbByCpf.personId,
              matchKinds: ["cpf"],
            });
          } else {
            const batchByCpf = customerByCpfInBatch.get(normalizedPayload.cpf);
            if (batchByCpf) {
              classification = "conflict_requires_review";
              if (isRemoved && batchByCpf.dataset === "customers_active") {
                addReason(
                  reasons,
                  REASON_CODES.CONFLICT_REMOVED_ACTIVE_CPF_OVERLAP,
                );
                customerMetrics.removedActiveCpfConflictCount += 1;
                customerMetrics.removedOverlapActiveCount += 1;
              } else {
                addReason(reasons, REASON_CODES.DUPLICATE_CPF_IN_BATCH);
              }
              candidates.push({
                candidateType: "same_batch",
                otherDataset: batchByCpf.dataset,
                otherRowNumber: batchByCpf.rowNumber,
                otherLegacyId: batchByCpf.legacyId,
                matchKinds: ["cpf"],
              });
            }
          }
        }
      }

      // 4) Detecção de sobreposição removido vs ativo (sem CPF conflitante)
      if (isRemoved && classification !== "conflict_requires_review") {
        const matchKinds: string[] = [];
        let matchedActiveRef: { rowNumber: number; legacyId: string | null } | null =
          null;
        if (
          normalizedPayload.cpf &&
          activeCustomersByCpf.has(normalizedPayload.cpf)
        ) {
          matchKinds.push("cpf");
          matchedActiveRef = activeCustomersByCpf.get(normalizedPayload.cpf)!;
        }
        if (
          normalizedPayload.phoneE164 &&
          activeCustomersByPhone.has(normalizedPayload.phoneE164)
        ) {
          matchKinds.push("phone");
          matchedActiveRef =
            matchedActiveRef ??
            activeCustomersByPhone.get(normalizedPayload.phoneE164)![0]!;
        }
        if (
          fullNameNormalized &&
          activeCustomersByName.has(fullNameNormalized)
        ) {
          matchKinds.push("name");
          matchedActiveRef =
            matchedActiveRef ??
            activeCustomersByName.get(fullNameNormalized)![0]!;
        }
        if (matchKinds.length > 0 && matchedActiveRef) {
          addReason(reasons, REASON_CODES.REMOVED_CANDIDATE_OVERLAP_WITH_ACTIVE);
          customerMetrics.removedOverlapActiveCount += 1;
          candidates.push({
            candidateType: "same_batch",
            otherDataset: "customers_active",
            otherRowNumber: matchedActiveRef.rowNumber,
            otherLegacyId: matchedActiveRef.legacyId,
            matchKinds,
          });
        }
      }

      // 5) Registra tuplas/índices para detecção de tupla repetida com IDs distintos,
      //    telefone compartilhado (família) e homônimos (segunda passada)
      const tupleKey = `${fullNameNormalized}|${normalizedPayload.cpf ?? ""}|${normalizedPayload.phoneE164 ?? ""}|${normalizedPayload.email ?? ""}`;
      if (isRemoved) {
        const list = removedCustomersByTuple.get(tupleKey) ?? [];
        list.push({ rowNumber: row.rowNumber, legacyId });
        removedCustomersByTuple.set(tupleKey, list);
      } else {
        const list = activeCustomersByTuple.get(tupleKey) ?? [];
        list.push({ rowNumber: row.rowNumber, legacyId });
        activeCustomersByTuple.set(tupleKey, list);

        if (normalizedPayload.cpf && !activeCustomersByCpf.has(normalizedPayload.cpf)) {
          activeCustomersByCpf.set(normalizedPayload.cpf, {
            rowNumber: row.rowNumber,
            legacyId,
          });
        }
        if (normalizedPayload.phoneE164) {
          const pList =
            activeCustomersByPhone.get(normalizedPayload.phoneE164) ?? [];
          pList.push({
            rowNumber: row.rowNumber,
            legacyId,
            nameNormalized: fullNameNormalized,
          });
          activeCustomersByPhone.set(normalizedPayload.phoneE164, pList);
        }
        if (fullNameNormalized) {
          const nList = activeCustomersByName.get(fullNameNormalized) ?? [];
          nList.push({
            rowNumber: row.rowNumber,
            legacyId,
            phoneE164: normalizedPayload.phoneE164,
          });
          activeCustomersByName.set(fullNameNormalized, nList);
        }
      }

      if (
        normalizedPayload.cpf &&
        !customerByCpfInBatch.has(normalizedPayload.cpf)
      ) {
        customerByCpfInBatch.set(normalizedPayload.cpf, {
          dataset,
          rowNumber: row.rowNumber,
          legacyId,
        });
      }
      if (normalizedPayload.phoneE164) {
        const pList = customersByPhoneAll.get(normalizedPayload.phoneE164) ?? [];
        pList.push({
          dataset,
          rowNumber: row.rowNumber,
          legacyId,
          nameNormalized: fullNameNormalized,
        });
        customersByPhoneAll.set(normalizedPayload.phoneE164, pList);
      }
      if (fullNameNormalized) {
        const nList = customersByNameAll.get(fullNameNormalized) ?? [];
        nList.push({
          dataset,
          rowNumber: row.rowNumber,
          legacyId,
          phoneE164: normalizedPayload.phoneE164,
        });
        customersByNameAll.set(fullNameNormalized, nList);
      }

      const plan: StagedRowPlan = {
        dataset,
        entityType: DATASET_PRIMARY_ENTITY[dataset],
        rowNumber: row.rowNumber,
        sourceSheet: pair.primary.sheetName,
        legacyId,
        idKind: legacyId ? "official_id" : "provisional_row",
        sourceIdField,
        rowFingerprint,
        classification,
        reasonCodes: reasons,
        unmappedFields: unmappedColumns,
        normalizedPayload,
        conflictCandidates: candidates,
        existingTargetEntityId,
      };

      customerPlans.push(plan);
    }

    byDataset[dataset] = dsCounts;
  }

  // Segunda passada em clientes: sinalizar tuplas compartilhadas com IDs distintos,
  // telefones de família e homônimos sem jamais mesclar automaticamente.
  for (const plan of customerPlans) {
    const p = plan.normalizedPayload as NormalizedCustomerPayload;
    const tupleKey = `${p.fullNameNormalized}|${p.cpf ?? ""}|${p.phoneE164 ?? ""}|${p.email ?? ""}`;
    const tupleGroup =
      plan.dataset === "customers_removed"
        ? removedCustomersByTuple.get(tupleKey)
        : activeCustomersByTuple.get(tupleKey);

    if (tupleGroup && tupleGroup.length > 1) {
      const othersWithDistinctId = tupleGroup.filter(
        (other) =>
          other.rowNumber !== plan.rowNumber &&
          other.legacyId !== null &&
          plan.legacyId !== null &&
          other.legacyId !== plan.legacyId,
      );
      if (othersWithDistinctId.length > 0) {
        addReason(plan.reasonCodes, REASON_CODES.SHARED_TUPLE_DISTINCT_LEGACY_ID);
        customerMetrics.duplicateTupleDistinctIdCount += 1;
        if (plan.classification === "valid_new") {
          plan.classification = "duplicate_tuple_distinct_id";
        }
        for (const other of othersWithDistinctId.slice(0, 3)) {
          plan.conflictCandidates.push({
            candidateType: "same_batch",
            otherDataset: plan.dataset,
            otherRowNumber: other.rowNumber,
            otherLegacyId: other.legacyId,
            matchKinds: ["tuple_distinct_id"],
          });
        }
      }
    }

    // Telefone compartilhado por nomes diferentes (família)
    if (p.phoneE164) {
      const samePhone = customersByPhoneAll.get(p.phoneE164) ?? [];
      const diffNamePeers = samePhone.filter(
        (o) =>
          !(o.dataset === plan.dataset && o.rowNumber === plan.rowNumber) &&
          o.nameNormalized !== p.fullNameNormalized,
      );
      if (diffNamePeers.length > 0) {
        addReason(plan.reasonCodes, REASON_CODES.SHARED_PHONE_FAMILY_CANDIDATE);
        customerMetrics.sharedPhoneFamilyCandidateCount += 1;
      }
    }

    // Homônimos (mesmo nome normalizado com telefones distintos)
    if (p.fullNameNormalized) {
      const sameName = customersByNameAll.get(p.fullNameNormalized) ?? [];
      const diffPhonePeers = sameName.filter(
        (o) =>
          !(o.dataset === plan.dataset && o.rowNumber === plan.rowNumber) &&
          o.phoneE164 !== null &&
          p.phoneE164 !== null &&
          o.phoneE164 !== p.phoneE164,
      );
      if (diffPhonePeers.length > 0) {
        addReason(plan.reasonCodes, REASON_CODES.HOMONYM_CANDIDATE);
        customerMetrics.homonymCandidateCount += 1;
      }
    }

    allPlans.push(plan);
  }

  customerMetrics.distinctOfficialIds = customerOfficialIds.size;

  // ----------------------------------------------------------------
  // 2) PROFISSIONAIS E EQUIPE (ativos e removidos) — 05A.3
  // ----------------------------------------------------------------
  const professionalKnownColumns = [
    ...PROFESSIONAL_ID_ALIASES,
    ...NAME_ALIASES,
    ...DISPLAY_NAME_ALIASES,
    ...DDI_ALIASES,
    ...PHONE_ALIASES,
    ...CPF_ALIASES,
    ...EMAIL_ALIASES,
    ...MANAGER_FLAG_ALIASES,
    ...DISP_FLAG_ALIASES,
  ];
  const professionalOfficialIds = new Set<string>();
  const professionalByCpfInBatch = new Map<
    string,
    { dataset: LegacyDataset; rowNumber: number; legacyId: string | null }
  >();

  for (const dataset of [
    "professionals_active",
    "professionals_removed",
  ] as const) {
    const pair = params.sources[dataset];
    if (!pair) continue;

    const isRemoved = dataset === "professionals_removed";
    const idReconciliation = pair.idComplement
      ? reconcileWithIdComplement(
          dataset,
          pair.primary,
          pair.idComplement,
          PROFESSIONAL_ID_ALIASES,
        )
      : null;

    const unmappedColumns = findUnmappedColumns(
      pair.primary.headers,
      professionalKnownColumns,
    );

    const dsCounts: DatasetAggregatedCounts = {
      dataset,
      totalRows: pair.primary.rows.length,
      withOfficialIdCount: 0,
      provisionalIdCount: 0,
      idReconciliation: idReconciliation?.stats ?? null,
      classifications: createEmptyClassificationRecord(),
      reasonCodeCounts: {},
      unmappedColumns,
      formulaCellsCount: pair.primary.formulaCellsCount,
    };

    if (isRemoved) {
      professionalMetrics.removedRows += pair.primary.rows.length;
    } else {
      professionalMetrics.activeRows += pair.primary.rows.length;
    }
    professionalMetrics.totalRows += pair.primary.rows.length;

    for (const row of pair.primary.rows) {
      const reasons: ReasonCode[] = [];
      const candidates: LegacyConflictCandidate[] = [];

      if (row.hadFormulaCell) {
        addReason(reasons, REASON_CODES.FORMULA_CELL_TREATED_AS_DATA);
      }

      const directIdPick = pickCellByAliases(row.cells, PROFESSIONAL_ID_ALIASES);
      const directId = normalizeOfficialLegacyId(directIdPick.value);
      const reconciledId = idReconciliation?.resolvedIdByRowNumber.get(
        row.rowNumber,
      );
      const legacyId = directId ?? reconciledId?.legacyId ?? null;
      const sourceIdField = directId
        ? directIdPick.matchedKey
        : (reconciledId?.idField ?? null);

      if (legacyId) {
        dsCounts.withOfficialIdCount += 1;
      } else {
        dsCounts.provisionalIdCount += 1;
        addReason(reasons, REASON_CODES.MISSING_LEGACY_ID_PROVISIONAL);
        if (pair.idComplement) {
          addReason(reasons, REASON_CODES.UNMATCHED_ID_RECONCILIATION);
        }
      }

      const fullName = pickCellByAliases(row.cells, NAME_ALIASES).value.trim();
      const fullNameNormalized = normalizeSearchText(fullName);
      if (fullName.length < 2) {
        addReason(reasons, REASON_CODES.MISSING_FULL_NAME);
      }

      const nickRaw = pickCellByAliases(
        row.cells,
        DISPLAY_NAME_ALIASES,
      ).value.trim();
      const displayName = (nickRaw || fullName.split(/\s+/)[0] || fullName).slice(
        0,
        80,
      );

      const ddiRaw = pickCellByAliases(row.cells, DDI_ALIASES).value;
      const phoneRawCell = pickCellByAliases(row.cells, PHONE_ALIASES).value;
      const phone = normalizeLegacyPhone(ddiRaw, phoneRawCell);
      if (phone.kind === "empty") {
        addReason(reasons, REASON_CODES.INVALID_PHONE_MISSING);
      } else if (phone.kind === "too_short") {
        addReason(reasons, REASON_CODES.INVALID_PHONE_TOO_SHORT);
      } else if (phone.kind === "invalid") {
        addReason(reasons, REASON_CODES.INVALID_PHONE_FORMAT);
      }

      const cpf = normalizeLegacyCpf(
        pickCellByAliases(row.cells, CPF_ALIASES).value,
      );
      if (cpf.kind === "invalid") {
        addReason(reasons, REASON_CODES.INVALID_CPF);
      }

      const email = normalizeLegacyEmail(
        pickCellByAliases(row.cells, EMAIL_ALIASES).value,
      );
      if (email.kind === "invalid") {
        addReason(reasons, REASON_CODES.INVALID_EMAIL);
      }

      const isManager =
        normalizeLegacyBooleanFlag(
          pickCellByAliases(row.cells, MANAGER_FLAG_ALIASES).value,
        ) === true;
      if (isManager) {
        professionalMetrics.legacyManagerFlagCount += 1;
        if (!isRemoved) {
          professionalMetrics.activeManagerFlagCount += 1;
        }
        addReason(reasons, REASON_CODES.LEGACY_MANAGER_FLAG_NOT_GRANTED);
      }

      const dispRaw = pickCellByAliases(row.cells, DISP_FLAG_ALIASES).value.trim();
      if (!dispRaw) {
        professionalMetrics.emptyDispCount += 1;
        addReason(reasons, REASON_CODES.DISP_EMPTY_NOT_INFERRED);
      }

      addReason(reasons, REASON_CODES.SCHEDULE_AND_SERVICES_PENDING_CONFIRMATION);
      if (isRemoved) {
        addReason(reasons, REASON_CODES.REMOVED_PROFESSIONAL_PRESERVED_INACTIVE);
        if (holdRemoved) {
          addReason(reasons, REASON_CODES.REMOVED_HELD_FOR_LATER_DECISION);
        }
      }

      let matchedPersonId: string | null = null;
      let matchedBatchCustomerLegacyId: string | null = null;
      let classification: LegacyStagingClassification = "valid_new";
      let existingTargetEntityId: string | null = null;

      let duplicateIdInBatch = false;
      if (legacyId) {
        if (professionalOfficialIds.has(legacyId)) {
          duplicateIdInBatch = true;
          addReason(reasons, REASON_CODES.DUPLICATE_LEGACY_ID_IN_BATCH);
        } else {
          professionalOfficialIds.add(legacyId);
        }
      }

      const hasHardDataError =
        fullName.length < 2 ||
        phone.kind !== "valid" ||
        cpf.kind === "invalid" ||
        email.kind === "invalid";

      const existingMapping = legacyId
        ? existing.mappingsByEntityAndLegacyId.get(
            `professional_profile:${legacyId}`,
          )
        : undefined;

      const profAutoPendings: PlannedRegistrationPending[] =
        collectManifestPendings(dataset, legacyId, reasons);

      const normalizedPayload: NormalizedProfessionalPayload = {
        kind: "professional",
        targetStatus: isRemoved ? "inactive" : "active",
        fullName,
        fullNameNormalized,
        displayName,
        phoneRaw: phone.kind === "valid" ? phone.formatted : null,
        phoneE164: phone.kind === "valid" ? phone.e164 : null,
        phoneDdi: phone.kind === "valid" ? phone.ddi : null,
        email: email.kind === "valid" ? email.email : null,
        cpf: cpf.kind === "valid" ? cpf.cpf : null,
        legacyIsManagerFlag: isManager,
        legacyDispRaw: dispRaw || null,
        acceptsBookings: false,
        matchedPersonId,
        matchedBatchCustomerLegacyId,
        autoPendings: profAutoPendings,
      };

      const rowFingerprint = computeCanonicalFingerprint({
        dataset,
        legacyId,
        fullName: normalizedPayload.fullName,
        displayName: normalizedPayload.displayName,
        phoneE164: normalizedPayload.phoneE164,
        email: normalizedPayload.email,
        cpf: normalizedPayload.cpf,
        legacyIsManagerFlag: normalizedPayload.legacyIsManagerFlag,
        targetStatus: normalizedPayload.targetStatus,
      });

      if (duplicateIdInBatch) {
        classification = "duplicate_in_batch";
      } else if (hasHardDataError) {
        classification = "invalid_data";
      } else if (isRemoved && holdRemoved) {
        classification = "conflict_requires_review";
      } else if (existingMapping && existingMapping.targetEntityId) {
        existingTargetEntityId = existingMapping.targetEntityId;
        if (existingMapping.rowFingerprint === rowFingerprint) {
          classification = "linkable_existing";
          addReason(reasons, REASON_CODES.EXISTING_MAPPING_UNCHANGED);
        } else {
          classification = "proposed_update";
          addReason(
            reasons,
            REASON_CODES.EXISTING_MAPPING_CHANGED_PROPOSED_UPDATE,
          );
        }
      } else if (!legacyId && existing.hasAnyMappingsByDataset.has(dataset)) {
        classification = "conflict_requires_review";
        addReason(reasons, REASON_CODES.EXPORT_WITHOUT_ID_REQUIRES_REVIEW);
      } else {
        // Verifica se a pessoa já existe (por ID oficial de person ou CPF validado, NUNCA por nome)
        const existingPersonMap = legacyId
          ? existing.mappingsByEntityAndLegacyId.get(`person:${legacyId}`)
          : undefined;
        if (existingPersonMap?.targetEntityId) {
          matchedPersonId = existingPersonMap.targetEntityId;
          normalizedPayload.matchedPersonId = matchedPersonId;
          classification = "linkable_existing";
          addReason(reasons, REASON_CODES.PERSON_MATCH_BY_OFFICIAL_ID);
        } else if (normalizedPayload.cpf) {
          const profBatchCpf = professionalByCpfInBatch.get(
            normalizedPayload.cpf,
          );
          if (profBatchCpf) {
            classification = "conflict_requires_review";
            addReason(reasons, REASON_CODES.DUPLICATE_CPF_IN_BATCH);
            candidates.push({
              candidateType: "same_batch",
              otherDataset: profBatchCpf.dataset,
              otherRowNumber: profBatchCpf.rowNumber,
              otherLegacyId: profBatchCpf.legacyId,
              matchKinds: ["cpf"],
            });
          } else {
            const dbPerson = existing.personsByCpf.get(normalizedPayload.cpf);
            if (dbPerson) {
              if (dbPerson.professionalProfileId) {
                classification = "conflict_requires_review";
                addReason(reasons, REASON_CODES.CPF_CONFLICT_WITH_EXISTING);
                candidates.push({
                  candidateType: "existing_db",
                  targetEntityId: dbPerson.professionalProfileId,
                  matchKinds: ["cpf"],
                });
              } else {
                matchedPersonId = dbPerson.personId;
                normalizedPayload.matchedPersonId = matchedPersonId;
                classification = "linkable_existing";
                addReason(reasons, REASON_CODES.PERSON_MATCH_BY_VALID_CPF);
                professionalMetrics.matchedExistingCustomerByCpfCount += 1;
              }
            } else {
              const custBatchCpf = customerByCpfInBatch.get(
                normalizedPayload.cpf,
              );
              if (custBatchCpf) {
                matchedBatchCustomerLegacyId = custBatchCpf.legacyId;
                normalizedPayload.matchedBatchCustomerLegacyId =
                  matchedBatchCustomerLegacyId;
                classification = "linkable_existing";
                addReason(reasons, REASON_CODES.PERSON_MATCH_BY_VALID_CPF);
                professionalMetrics.matchedExistingCustomerByCpfCount += 1;
                candidates.push({
                  candidateType: "same_batch",
                  otherDataset: custBatchCpf.dataset,
                  otherRowNumber: custBatchCpf.rowNumber,
                  otherLegacyId: custBatchCpf.legacyId,
                  matchKinds: ["cpf"],
                });
              }
            }
          }
        } else {
          // Sem CPF: verifica se há cliente candidato com mesmo telefone/e-mail/nome -> revisão!
          const dbPhoneHits = normalizedPayload.phoneE164
            ? existing.personsByPhone.get(normalizedPayload.phoneE164) ?? []
            : [];
          const batchPhoneHits = normalizedPayload.phoneE164
            ? customersByPhoneAll.get(normalizedPayload.phoneE164) ?? []
            : [];
          const dbEmailHits = normalizedPayload.email
            ? existing.personsByEmail.get(normalizedPayload.email) ?? []
            : [];

          if (
            dbPhoneHits.length > 0 ||
            batchPhoneHits.length > 0 ||
            dbEmailHits.length > 0
          ) {
            if (allowSeparateProfessionalContact) {
              // Opt-in explícito: preserva identidade separada sem mesclar, sem login/convite/papel,
              // sinalizando pendência auditável de revisão cadastral.
              classification = "valid_new";
              addReason(
                reasons,
                REASON_CODES.SEPARATE_IDENTITY_CONTACT_OVERLAP_FLAGGED,
              );
              separateProfessionalContactCount += 1;
              if (
                !profAutoPendings.some(
                  (p) => p.reasonCode === "shared_contact_separate_identity",
                )
              ) {
                profAutoPendings.push({
                  reasonCode: "shared_contact_separate_identity",
                  description:
                    "Profissional preservado com identidade separada de cliente que possui o mesmo contato no legado; revisar vínculo sem mescla automática.",
                  source: "opt_in_flag",
                });
              }
            } else {
              classification = "conflict_requires_review";
              addReason(
                reasons,
                REASON_CODES.CANDIDATE_EXISTING_CUSTOMER_NEEDS_REVIEW,
              );
              professionalMetrics.candidateCustomerReviewCount += 1;
            }
            for (const hit of dbPhoneHits.slice(0, 2)) {
              candidates.push({
                candidateType: "existing_db",
                targetEntityId: hit.personId,
                matchKinds:
                  hit.fullNameNormalized === fullNameNormalized
                    ? ["phone", "name"]
                    : ["phone"],
              });
            }
            for (const hit of dbEmailHits.slice(0, 2)) {
              candidates.push({
                candidateType: "existing_db",
                targetEntityId: hit.personId,
                matchKinds: ["email"],
              });
            }
            for (const hit of batchPhoneHits.slice(0, 2)) {
              candidates.push({
                candidateType: "same_batch",
                otherDataset: hit.dataset,
                otherRowNumber: hit.rowNumber,
                otherLegacyId: hit.legacyId,
                matchKinds:
                  hit.nameNormalized === fullNameNormalized
                    ? ["phone", "name"]
                    : ["phone"],
              });
            }
          }
        }
      }

      if (
        normalizedPayload.cpf &&
        !professionalByCpfInBatch.has(normalizedPayload.cpf)
      ) {
        professionalByCpfInBatch.set(normalizedPayload.cpf, {
          dataset,
          rowNumber: row.rowNumber,
          legacyId,
        });
      }

      allPlans.push({
        dataset,
        entityType: DATASET_PRIMARY_ENTITY[dataset],
        rowNumber: row.rowNumber,
        sourceSheet: pair.primary.sheetName,
        legacyId,
        idKind: legacyId ? "official_id" : "provisional_row",
        sourceIdField,
        rowFingerprint,
        classification,
        reasonCodes: reasons,
        unmappedFields: unmappedColumns,
        normalizedPayload,
        conflictCandidates: candidates,
        existingTargetEntityId,
      });
    }

    byDataset[dataset] = dsCounts;
  }

  professionalMetrics.distinctOfficialIds = professionalOfficialIds.size;

  // ----------------------------------------------------------------
  // 3) SERVIÇOS E CATÁLOGO — 05A.4
  // ----------------------------------------------------------------
  const serviceKnownColumns = [
    ...SERVICE_ID_ALIASES,
    ...SERVICE_NAME_ALIASES,
    ...SERVICE_PRICE_ALIASES,
    ...SERVICE_DURATION_ALIASES,
    ...SERVICE_COMMISSION_ALIASES,
    ...SERVICE_CATEGORY_NAME_ALIASES,
    ...SERVICE_CATEGORY_CODE_ALIASES,
    ...SERVICE_AVAILABILITY_ALIASES,
    ...SERVICE_PRESENTATION_FLAG_ALIASES,
  ];
  const serviceOfficialIds = new Set<string>();
  const serviceNamesSeen = new Map<
    string,
    { rowNumber: number; legacyId: string | null }
  >();

  if (params.sources.services) {
    const dataset = "services" as const;
    const pair = params.sources.services;
    const idReconciliation = pair.idComplement
      ? reconcileWithIdComplement(
          dataset,
          pair.primary,
          pair.idComplement,
          SERVICE_ID_ALIASES,
        )
      : null;
    const unmappedColumns = findUnmappedColumns(
      pair.primary.headers,
      serviceKnownColumns,
    );

    const dsCounts: DatasetAggregatedCounts = {
      dataset,
      totalRows: pair.primary.rows.length,
      withOfficialIdCount: 0,
      provisionalIdCount: 0,
      idReconciliation: idReconciliation?.stats ?? null,
      classifications: createEmptyClassificationRecord(),
      reasonCodeCounts: {},
      unmappedColumns,
      formulaCellsCount: pair.primary.formulaCellsCount,
    };

    serviceMetrics.totalRows = pair.primary.rows.length;

    for (const row of pair.primary.rows) {
      const reasons: ReasonCode[] = [];
      const candidates: LegacyConflictCandidate[] = [];

      if (row.hadFormulaCell) {
        addReason(reasons, REASON_CODES.FORMULA_CELL_TREATED_AS_DATA);
      }

      const directIdPick = pickCellByAliases(row.cells, SERVICE_ID_ALIASES);
      const directId = normalizeOfficialLegacyId(directIdPick.value);
      const reconciledId = idReconciliation?.resolvedIdByRowNumber.get(
        row.rowNumber,
      );
      const legacyId = directId ?? reconciledId?.legacyId ?? null;
      const sourceIdField = directId
        ? directIdPick.matchedKey
        : (reconciledId?.idField ?? null);

      if (legacyId) {
        dsCounts.withOfficialIdCount += 1;
      } else {
        dsCounts.provisionalIdCount += 1;
        addReason(reasons, REASON_CODES.MISSING_LEGACY_ID_PROVISIONAL);
        if (pair.idComplement) {
          addReason(reasons, REASON_CODES.UNMATCHED_ID_RECONCILIATION);
        }
      }

      const name = pickCellByAliases(row.cells, SERVICE_NAME_ALIASES).value.trim();
      const nameNormalized = normalizeSearchText(name);
      if (name.length < 2) {
        addReason(reasons, REASON_CODES.MISSING_SERVICE_NAME);
      }

      const price = normalizeLegacyMoneyCents(
        pickCellByAliases(row.cells, SERVICE_PRICE_ALIASES).value,
      );
      if (price.kind === "invalid") {
        addReason(reasons, REASON_CODES.INVALID_PRICE_FORMAT);
      } else if (price.kind === "valid") {
        serviceMetrics.priceMinCents =
          serviceMetrics.priceMinCents === null
            ? price.cents
            : Math.min(serviceMetrics.priceMinCents, price.cents);
        serviceMetrics.priceMaxCents =
          serviceMetrics.priceMaxCents === null
            ? price.cents
            : Math.max(serviceMetrics.priceMaxCents, price.cents);
      }

      const duration = normalizeLegacyDurationMinutes(
        pickCellByAliases(row.cells, SERVICE_DURATION_ALIASES).value,
      );
      if (duration.kind === "empty" || duration.kind === "invalid") {
        addReason(reasons, REASON_CODES.INVALID_DURATION_FORMAT);
      } else if (duration.kind === "out_of_range") {
        serviceMetrics.outOfRangeDurationCount += 1;
        addReason(reasons, REASON_CODES.INVALID_DURATION_OUT_OF_RANGE);
      } else {
        serviceMetrics.durationMinMinutes =
          serviceMetrics.durationMinMinutes === null
            ? duration.minutes
            : Math.min(serviceMetrics.durationMinMinutes, duration.minutes);
        serviceMetrics.durationMaxMinutes =
          serviceMetrics.durationMaxMinutes === null
            ? duration.minutes
            : Math.max(serviceMetrics.durationMaxMinutes, duration.minutes);
      }

      const commission = normalizeLegacyCommissionBps(
        pickCellByAliases(row.cells, SERVICE_COMMISSION_ALIASES).value,
      );
      if (commission.kind === "empty") {
        serviceMetrics.commissionDistribution.empty += 1;
        addReason(reasons, REASON_CODES.COMMISSION_EMPTY_UNCONFIGURED);
      } else if (commission.kind === "invalid") {
        serviceMetrics.commissionDistribution.invalid += 1;
        addReason(reasons, REASON_CODES.INVALID_COMMISSION_FORMAT);
      } else {
        if (commission.bps === 6000) {
          serviceMetrics.commissionDistribution.bps6000 += 1;
        } else if (commission.bps === 5000) {
          serviceMetrics.commissionDistribution.bps5000 += 1;
        } else if (commission.bps === 10000) {
          serviceMetrics.commissionDistribution.bps10000 += 1;
          addReason(reasons, REASON_CODES.COMMISSION_100_REQUIRES_REVIEW);
        } else {
          serviceMetrics.commissionDistribution.other += 1;
        }
        addReason(reasons, REASON_CODES.COMMISSION_RULE_DEFERRED_PENDING_POLICY);
      }

      const mergedServiceCells = reconciledId
        ? { ...reconciledId.complementCells, ...row.cells }
        : row.cells;

      const catName = pickCellByAliases(
        mergedServiceCells,
        SERVICE_CATEGORY_NAME_ALIASES,
      ).value.trim();
      const catCode = pickCellByAliases(
        mergedServiceCells,
        SERVICE_CATEGORY_CODE_ALIASES,
      ).value.trim();
      if (!catName && !catCode) {
        serviceMetrics.missingCategoryCount += 1;
        addReason(reasons, REASON_CODES.MISSING_CATEGORY_PENDING);
      }

      const availRaw = pickCellByAliases(
        mergedServiceCells,
        SERVICE_AVAILABILITY_ALIASES,
      ).value.trim();
      if (!availRaw) {
        serviceMetrics.missingAvailabilityCount += 1;
      }

      const presFlag = pickCellByAliases(
        mergedServiceCells,
        SERVICE_PRESENTATION_FLAG_ALIASES,
      ).value.trim();
      if (presFlag !== "") {
        serviceMetrics.presentationFlagDistribution[presFlag] =
          (serviceMetrics.presentationFlagDistribution[presFlag] ?? 0) + 1;
      }

      // Nunca publicar como agendável por inferência (05A.4)
      addReason(reasons, REASON_CODES.BOOKABLE_PENDING_CONFIRMATION);

      const normalizedPayload: NormalizedServicePayload = {
        kind: "service",
        targetStatus: "active",
        name: name.slice(0, 100),
        nameNormalized,
        priceCents: price.kind === "valid" ? price.cents : null,
        durationMinutes: duration.kind === "valid" ? duration.minutes : null,
        commissionBps: commission.kind === "valid" ? commission.bps : null,
        commissionWasEmpty: commission.kind === "empty",
        legacyCategoryCode: catCode || null,
        legacyCategoryName: catName || null,
        legacyAvailabilityRaw: availRaw || null,
        legacyPresentationFlag: presFlag || null,
        bookable: false,
        suggestedReturnDays: null,
      };

      const rowFingerprint = computeCanonicalFingerprint({
        dataset,
        legacyId,
        name: normalizedPayload.name,
        priceCents: normalizedPayload.priceCents,
        durationMinutes: normalizedPayload.durationMinutes,
        commissionBps: normalizedPayload.commissionBps,
        legacyCategoryCode: normalizedPayload.legacyCategoryCode,
        legacyCategoryName: normalizedPayload.legacyCategoryName,
        legacyPresentationFlag: normalizedPayload.legacyPresentationFlag,
      });

      let duplicateIdInBatch = false;
      if (legacyId) {
        if (serviceOfficialIds.has(legacyId)) {
          duplicateIdInBatch = true;
          addReason(reasons, REASON_CODES.DUPLICATE_LEGACY_ID_IN_BATCH);
        } else {
          serviceOfficialIds.add(legacyId);
        }
      }

      const hasHardDataError =
        name.length < 2 ||
        price.kind === "invalid" ||
        duration.kind !== "valid" ||
        commission.kind === "invalid";

      const existingMapping = legacyId
        ? existing.mappingsByEntityAndLegacyId.get(`service:${legacyId}`)
        : undefined;

      let classification: LegacyStagingClassification = "valid_new";
      let existingTargetEntityId: string | null = null;

      if (duplicateIdInBatch) {
        classification = "duplicate_in_batch";
      } else if (hasHardDataError) {
        classification = "invalid_data";
      } else if (existingMapping && existingMapping.targetEntityId) {
        existingTargetEntityId = existingMapping.targetEntityId;
        if (existingMapping.rowFingerprint === rowFingerprint) {
          classification = "linkable_existing";
          addReason(reasons, REASON_CODES.EXISTING_MAPPING_UNCHANGED);
        } else {
          classification = "proposed_update";
          addReason(
            reasons,
            REASON_CODES.EXISTING_MAPPING_CHANGED_PROPOSED_UPDATE,
          );
        }
      } else if (!legacyId && existing.hasAnyMappingsByDataset.has(dataset)) {
        classification = "conflict_requires_review";
        addReason(reasons, REASON_CODES.EXPORT_WITHOUT_ID_REQUIRES_REVIEW);
      } else {
        const existingByName = existing.servicesByNameNormalized.get(
          nameNormalized,
        );
        if (existingByName) {
          classification = "conflict_requires_review";
          addReason(reasons, REASON_CODES.SERVICE_NAME_CONFLICT_WITH_EXISTING);
          candidates.push({
            candidateType: "existing_db",
            targetEntityId: existingByName.serviceId,
            matchKinds: ["service_name"],
          });
        } else if (serviceNamesSeen.has(nameNormalized)) {
          const prev = serviceNamesSeen.get(nameNormalized)!;
          classification = "conflict_requires_review";
          addReason(reasons, REASON_CODES.SERVICE_DUPLICATE_NAME_IN_BATCH);
          candidates.push({
            candidateType: "same_batch",
            otherDataset: dataset,
            otherRowNumber: prev.rowNumber,
            otherLegacyId: prev.legacyId,
            matchKinds: ["service_name"],
          });
        }
      }

      if (nameNormalized && !serviceNamesSeen.has(nameNormalized)) {
        serviceNamesSeen.set(nameNormalized, {
          rowNumber: row.rowNumber,
          legacyId,
        });
      }

      allPlans.push({
        dataset,
        entityType: DATASET_PRIMARY_ENTITY[dataset],
        rowNumber: row.rowNumber,
        sourceSheet: pair.primary.sheetName,
        legacyId,
        idKind: legacyId ? "official_id" : "provisional_row",
        sourceIdField,
        rowFingerprint,
        classification,
        reasonCodes: reasons,
        unmappedFields: unmappedColumns,
        normalizedPayload,
        conflictCandidates: candidates,
        existingTargetEntityId,
      });
    }

    serviceMetrics.distinctOfficialIds = serviceOfficialIds.size;
    serviceMetrics.distinctNamesCount = serviceNamesSeen.size;
    byDataset[dataset] = dsCounts;
  }

  // ----------------------------------------------------------------
  // 4) PRÉVIA DE PACOTES, COMBOS E VENDAS DE PACOTES (staging ONLY!)
  // ----------------------------------------------------------------
  const packageCatalogIds = new Set<string>();
  const comboCatalogIds = new Set<string>();
  const packageSaleIds = new Set<string>();

  // 4a) Catálogo de pacotes
  if (params.sources.packages_catalog) {
    const dataset = "packages_catalog" as const;
    const pair = params.sources.packages_catalog;
    const knownCols = [
      ...PACKAGE_ID_ALIASES,
      ...PACKAGE_NAME_ALIASES,
      ...PACKAGE_PRICE_ALIASES,
      ...PACKAGE_STATUS_ALIASES,
    ];
    const unmappedColumns = findUnmappedColumns(pair.primary.headers, knownCols);
    const dsCounts: DatasetAggregatedCounts = {
      dataset,
      totalRows: pair.primary.rows.length,
      withOfficialIdCount: 0,
      provisionalIdCount: 0,
      idReconciliation: null,
      classifications: createEmptyClassificationRecord(),
      reasonCodeCounts: {},
      unmappedColumns,
      formulaCellsCount: pair.primary.formulaCellsCount,
    };
    packagesMetrics.packagesCatalogCount = pair.primary.rows.length;

    for (const row of pair.primary.rows) {
      const reasons: ReasonCode[] = [REASON_CODES.PACKAGE_COMPOSITION_PENDING];
      const idPick = pickCellByAliases(row.cells, PACKAGE_ID_ALIASES);
      const legacyId = normalizeOfficialLegacyId(idPick.value);
      if (legacyId) {
        dsCounts.withOfficialIdCount += 1;
        if (packageCatalogIds.has(legacyId)) {
          addReason(reasons, REASON_CODES.DUPLICATE_LEGACY_ID_IN_BATCH);
        } else {
          packageCatalogIds.add(legacyId);
        }
      } else {
        dsCounts.provisionalIdCount += 1;
        addReason(reasons, REASON_CODES.MISSING_LEGACY_ID_PROVISIONAL);
      }

      const name = pickCellByAliases(row.cells, PACKAGE_NAME_ALIASES).value.trim();
      const price = normalizeLegacyMoneyCents(
        pickCellByAliases(row.cells, PACKAGE_PRICE_ALIASES).value,
      );
      if (price.kind === "invalid") {
        addReason(reasons, REASON_CODES.INVALID_PRICE_FORMAT);
      }
      const statusRaw = pickCellByAliases(
        row.cells,
        PACKAGE_STATUS_ALIASES,
      ).value.trim();

      const normalizedPayload: NormalizedPackageCatalogPayload = {
        kind: "package_definition",
        name,
        nameNormalized: normalizeSearchText(name),
        priceCents: price.kind === "valid" ? price.cents : null,
        legacyStatusRaw: statusRaw || null,
      };

      const classification: LegacyStagingClassification =
        reasons.includes(REASON_CODES.DUPLICATE_LEGACY_ID_IN_BATCH)
          ? "duplicate_in_batch"
          : price.kind === "invalid" || name.length < 1
            ? "invalid_data"
            : "staged_preview_only";

      allPlans.push({
        dataset,
        entityType: "package_definition",
        rowNumber: row.rowNumber,
        sourceSheet: pair.primary.sheetName,
        legacyId,
        idKind: legacyId ? "official_id" : "provisional_row",
        sourceIdField: legacyId ? idPick.matchedKey : null,
        rowFingerprint: computeCanonicalFingerprint({
          dataset,
          legacyId,
          ...normalizedPayload,
        }),
        classification,
        reasonCodes: reasons,
        unmappedFields: unmappedColumns,
        normalizedPayload,
        conflictCandidates: [],
        existingTargetEntityId: null,
      });
    }

    byDataset[dataset] = dsCounts;
  }

  // 4b) Catálogo de combos
  if (params.sources.combos_catalog) {
    const dataset = "combos_catalog" as const;
    const pair = params.sources.combos_catalog;
    const knownCols = [
      ...COMBO_ID_ALIASES,
      ...COMBO_NAME_ALIASES,
      ...COMBO_PRICE_ALIASES,
      ...COMBO_DURATION_ALIASES,
      ...COMBO_FLAG_ALIASES,
    ];
    const unmappedColumns = findUnmappedColumns(pair.primary.headers, knownCols);
    const dsCounts: DatasetAggregatedCounts = {
      dataset,
      totalRows: pair.primary.rows.length,
      withOfficialIdCount: 0,
      provisionalIdCount: 0,
      idReconciliation: null,
      classifications: createEmptyClassificationRecord(),
      reasonCodeCounts: {},
      unmappedColumns,
      formulaCellsCount: pair.primary.formulaCellsCount,
    };
    packagesMetrics.combosCatalogCount = pair.primary.rows.length;

    for (const row of pair.primary.rows) {
      const reasons: ReasonCode[] = [REASON_CODES.COMBO_COMPOSITION_PENDING];
      const idPick = pickCellByAliases(row.cells, COMBO_ID_ALIASES);
      const legacyId = normalizeOfficialLegacyId(idPick.value);
      if (legacyId) {
        dsCounts.withOfficialIdCount += 1;
        if (comboCatalogIds.has(legacyId)) {
          addReason(reasons, REASON_CODES.DUPLICATE_LEGACY_ID_IN_BATCH);
        } else {
          comboCatalogIds.add(legacyId);
        }
      } else {
        dsCounts.provisionalIdCount += 1;
        addReason(reasons, REASON_CODES.MISSING_LEGACY_ID_PROVISIONAL);
      }

      const name = pickCellByAliases(row.cells, COMBO_NAME_ALIASES).value.trim();
      const price = normalizeLegacyMoneyCents(
        pickCellByAliases(row.cells, COMBO_PRICE_ALIASES).value,
      );
      if (price.kind === "invalid") {
        addReason(reasons, REASON_CODES.INVALID_PRICE_FORMAT);
      }
      const dur = normalizeLegacyDurationMinutes(
        pickCellByAliases(row.cells, COMBO_DURATION_ALIASES).value,
      );
      const flagsRaw = pickCellByAliases(row.cells, COMBO_FLAG_ALIASES).value.trim();

      const normalizedPayload: NormalizedComboCatalogPayload = {
        kind: "combo_definition",
        name,
        nameNormalized: normalizeSearchText(name),
        priceCents: price.kind === "valid" ? price.cents : null,
        durationMinutes:
          dur.kind === "valid" || dur.kind === "out_of_range"
            ? dur.minutes
            : null,
        legacyFlagsRaw: flagsRaw || null,
      };

      const classification: LegacyStagingClassification =
        reasons.includes(REASON_CODES.DUPLICATE_LEGACY_ID_IN_BATCH)
          ? "duplicate_in_batch"
          : price.kind === "invalid" || name.length < 1
            ? "invalid_data"
            : "staged_preview_only";

      allPlans.push({
        dataset,
        entityType: "combo_definition",
        rowNumber: row.rowNumber,
        sourceSheet: pair.primary.sheetName,
        legacyId,
        idKind: legacyId ? "official_id" : "provisional_row",
        sourceIdField: legacyId ? idPick.matchedKey : null,
        rowFingerprint: computeCanonicalFingerprint({
          dataset,
          legacyId,
          ...normalizedPayload,
        }),
        classification,
        reasonCodes: reasons,
        unmappedFields: unmappedColumns,
        normalizedPayload,
        conflictCandidates: [],
        existingTargetEntityId: null,
      });
    }

    byDataset[dataset] = dsCounts;
  }

  // 4c) Vendas de pacotes e saldo de abertura (ZERO receita/pagamento/crédito automático)
  if (params.sources.package_sales) {
    const dataset = "package_sales" as const;
    const pair = params.sources.package_sales;
    const knownCols = [
      ...PACKAGE_SALE_ID_ALIASES,
      ...SALE_CUSTOMER_ID_ALIASES,
      ...SALE_PACKAGE_ID_ALIASES,
      ...SALE_CONTRACTED_SESSIONS_ALIASES,
      ...SALE_USED_SESSIONS_ALIASES,
      ...SALE_REMAINING_SESSIONS_ALIASES,
      ...SALE_CREDIT_ALIASES,
      ...SALE_VALUE_ALIASES,
      ...SALE_EXPIRY_ALIASES,
      ...SALE_DATE_ALIASES,
    ];
    const unmappedColumns = findUnmappedColumns(pair.primary.headers, knownCols);
    const dsCounts: DatasetAggregatedCounts = {
      dataset,
      totalRows: pair.primary.rows.length,
      withOfficialIdCount: 0,
      provisionalIdCount: 0,
      idReconciliation: null,
      classifications: createEmptyClassificationRecord(),
      reasonCodeCounts: {},
      unmappedColumns,
      formulaCellsCount: pair.primary.formulaCellsCount,
    };
    packagesMetrics.packageSalesCount = pair.primary.rows.length;

    const anomalousYearsSet = new Set<number>();

    for (const row of pair.primary.rows) {
      const reasons: ReasonCode[] = [
        REASON_CODES.PACKAGE_SALE_PREVIEW_ONLY_NO_FINANCIAL_POSTING,
        REASON_CODES.PACKAGE_USAGE_HISTORY_PENDING,
      ];

      const idPick = pickCellByAliases(row.cells, PACKAGE_SALE_ID_ALIASES);
      const legacyId = normalizeOfficialLegacyId(idPick.value);
      if (legacyId) {
        dsCounts.withOfficialIdCount += 1;
        if (packageSaleIds.has(legacyId)) {
          addReason(reasons, REASON_CODES.DUPLICATE_LEGACY_ID_IN_BATCH);
        } else {
          packageSaleIds.add(legacyId);
        }
      } else {
        dsCounts.provisionalIdCount += 1;
        addReason(reasons, REASON_CODES.MISSING_LEGACY_ID_PROVISIONAL);
      }

      const customerLegacyId = normalizeOfficialLegacyId(
        pickCellByAliases(row.cells, SALE_CUSTOMER_ID_ALIASES).value,
      );
      const packageLegacyId = normalizeOfficialLegacyId(
        pickCellByAliases(row.cells, SALE_PACKAGE_ID_ALIASES).value,
      );

      const customerResolved =
        customerLegacyId !== null &&
        (customerOfficialIds.has(customerLegacyId) ||
          existing.mappingsByEntityAndLegacyId.has(
            `customer_profile:${customerLegacyId}`,
          ));
      const packageResolved =
        packageLegacyId !== null &&
        (packageCatalogIds.has(packageLegacyId) ||
          existing.mappingsByEntityAndLegacyId.has(
            `package_definition:${packageLegacyId}`,
          ));

      if (customerResolved) {
        packagesMetrics.salesLinkedToCustomerCount += 1;
      } else {
        packagesMetrics.orphanCustomerSalesCount += 1;
        addReason(reasons, REASON_CODES.ORPHAN_CUSTOMER_LEGACY_ID);
      }

      if (packageResolved) {
        packagesMetrics.salesLinkedToPackageCount += 1;
      } else {
        packagesMetrics.orphanPackageSalesCount += 1;
        addReason(reasons, REASON_CODES.ORPHAN_PACKAGE_LEGACY_ID);
      }

      const contracted = normalizeLegacyInteger(
        pickCellByAliases(row.cells, SALE_CONTRACTED_SESSIONS_ALIASES).value,
      );
      const used = normalizeLegacyInteger(
        pickCellByAliases(row.cells, SALE_USED_SESSIONS_ALIASES).value,
      );
      const remainingRaw = normalizeLegacyInteger(
        pickCellByAliases(row.cells, SALE_REMAINING_SESSIONS_ALIASES).value,
      );
      const remaining =
        remainingRaw !== null
          ? remainingRaw
          : contracted !== null && used !== null
            ? contracted - used
            : null;

      let sessionMismatch = false;
      if (
        contracted === null ||
        used === null ||
        remaining === null ||
        contracted < 0 ||
        used < 0 ||
        remaining < 0 ||
        contracted - used !== remaining
      ) {
        sessionMismatch = true;
        packagesMetrics.sessionCountMismatchCount += 1;
        addReason(reasons, REASON_CODES.SESSION_COUNT_MISMATCH);
      } else {
        packagesMetrics.totalContractedSessions += contracted;
        packagesMetrics.totalUsedSessions += used;
        packagesMetrics.totalRemainingSessions += remaining;
        if (remaining > 0) {
          packagesMetrics.salesWithRemainingSessionsCount += 1;
        }
      }

      const credit = normalizeLegacyMoneyCents(
        pickCellByAliases(row.cells, SALE_CREDIT_ALIASES).value,
      );
      const saleValue = normalizeLegacyMoneyCents(
        pickCellByAliases(row.cells, SALE_VALUE_ALIASES).value,
      );

      if (credit.kind === "invalid" || saleValue.kind === "invalid") {
        addReason(reasons, REASON_CODES.INVALID_PRICE_FORMAT);
      } else {
        const creditCents = credit.cents ?? 0;
        const saleValueCents = saleValue.cents ?? 0;
        packagesMetrics.totalOriginalCreditCents += creditCents;
        packagesMetrics.totalReportedSaleValueCents += saleValueCents;

        // Verifica se crédito original difere do preço médio proporcional (preservar sem recalcular!)
        if (
          !sessionMismatch &&
          contracted !== null &&
          contracted > 0 &&
          remaining !== null &&
          saleValueCents > 0
        ) {
          const expectedProportional = Math.round(
            (saleValueCents * remaining) / contracted,
          );
          if (Math.abs(creditCents - expectedProportional) > 100) {
            packagesMetrics.nonProportionalCreditCount += 1;
            addReason(
              reasons,
              REASON_CODES.ORIGINAL_CREDIT_PRESERVED_NON_PROPORTIONAL,
            );
          }
        }
      }

      const expiry = parseLegacyCalendarDate(
        pickCellByAliases(row.cells, SALE_EXPIRY_ALIASES).value,
      );
      let expiryAnomalous = false;
      if (expiry.kind === "invalid") {
        addReason(reasons, REASON_CODES.INVALID_EXPIRY_DATE);
      } else if (expiry.kind === "valid") {
        if (expiry.year > 2050 || expiry.year < 2020) {
          expiryAnomalous = true;
          packagesMetrics.anomalousExpiryCount += 1;
          anomalousYearsSet.add(expiry.year);
          addReason(reasons, REASON_CODES.ANOMALOUS_EXPIRY_DATE_REQUIRES_REVIEW);
        }
      }

      const saleDate = parseLegacyCalendarDate(
        pickCellByAliases(row.cells, SALE_DATE_ALIASES).value,
      );

      const normalizedPayload: NormalizedPackageSalePayload = {
        kind: "package_sale",
        customerLegacyId,
        packageLegacyId,
        customerResolved,
        packageResolved,
        contractedSessions: contracted,
        usedSessions: used,
        remainingSessions: remaining,
        originalCreditCents: credit.kind === "valid" ? credit.cents : null,
        reportedSaleValueCents:
          saleValue.kind === "valid" ? saleValue.cents : null,
        expiryDateIso: expiry.kind === "valid" ? expiry.isoDate : null,
        expiryYear: expiry.kind === "valid" ? expiry.year : null,
        expiryAnomalous,
        saleDateIso: saleDate.kind === "valid" ? saleDate.isoDate : null,
      };

      const hasConflict =
        !customerResolved || !packageResolved || sessionMismatch || expiryAnomalous;
      const classification: LegacyStagingClassification =
        reasons.includes(REASON_CODES.DUPLICATE_LEGACY_ID_IN_BATCH)
          ? "duplicate_in_batch"
          : credit.kind === "invalid" ||
              saleValue.kind === "invalid" ||
              expiry.kind === "invalid"
            ? "invalid_data"
            : hasConflict
              ? "conflict_requires_review"
              : "staged_preview_only";

      allPlans.push({
        dataset,
        entityType: "package_sale",
        rowNumber: row.rowNumber,
        sourceSheet: pair.primary.sheetName,
        legacyId,
        idKind: legacyId ? "official_id" : "provisional_row",
        sourceIdField: legacyId ? idPick.matchedKey : null,
        rowFingerprint: computeCanonicalFingerprint({
          dataset,
          legacyId,
          ...normalizedPayload,
        }),
        classification,
        reasonCodes: reasons,
        unmappedFields: unmappedColumns,
        normalizedPayload,
        conflictCandidates: [],
        existingTargetEntityId: null,
      });
    }

    packagesMetrics.anomalousExpiryYears = Array.from(anomalousYearsSet).sort(
      (a, b) => a - b,
    );
    byDataset[dataset] = dsCounts;
  }

  // ----------------------------------------------------------------
  // 5) Consolidação estritamente agregada (contagem exata, zero descarte)
  // ----------------------------------------------------------------
  const totalsByClassification = createEmptyClassificationRecord();
  const reasonCodeHistogram: Record<string, number> = {};

  for (const plan of allPlans) {
    totalsByClassification[plan.classification] += 1;
    const ds = byDataset[plan.dataset];
    if (ds) {
      ds.classifications[plan.classification] += 1;
    }
    for (const code of plan.reasonCodes) {
      reasonCodeHistogram[code] = (reasonCodeHistogram[code] ?? 0) + 1;
      if (ds) {
        ds.reasonCodeCounts[code] = (ds.reasonCodeCounts[code] ?? 0) + 1;
      }
    }
  }

  const baseCoreDatasets: ReadonlySet<LegacyDataset> = new Set([
    "customers_active",
    "customers_removed",
    "professionals_active",
    "professionals_removed",
    "services",
  ]);
  let baseCoreRowsTotal = 0;
  let complementaryCatalogRowsTotal = 0;
  let importableBaseRows = 0;
  let blockedOrReviewRows = 0;
  let invalidRows = 0;
  let stagedPreviewOnlyRows = 0;

  for (const plan of allPlans) {
    if (baseCoreDatasets.has(plan.dataset)) {
      baseCoreRowsTotal += 1;
      if (
        plan.classification === "valid_new" ||
        plan.classification === "linkable_existing" ||
        plan.classification === "duplicate_tuple_distinct_id"
      ) {
        importableBaseRows += 1;
      } else if (plan.classification === "invalid_data" || plan.classification === "unimportable") {
        invalidRows += 1;
      } else {
        blockedOrReviewRows += 1;
      }
    } else {
      complementaryCatalogRowsTotal += 1;
      if (plan.classification === "staged_preview_only") {
        stagedPreviewOnlyRows += 1;
      } else if (plan.classification === "invalid_data") {
        invalidRows += 1;
      } else {
        blockedOrReviewRows += 1;
      }
    }
  }

  // Contabilização agregada de pendências a abrir (ZERO PII)
  const pendingsByReasonCode: Record<string, number> = {};
  let totalPendingsToOpen = 0;
  for (const plan of allPlans) {
    if (
      plan.normalizedPayload.kind === "customer" ||
      plan.normalizedPayload.kind === "professional"
    ) {
      for (const pending of plan.normalizedPayload.autoPendings) {
        totalPendingsToOpen += 1;
        pendingsByReasonCode[pending.reasonCode] =
          (pendingsByReasonCode[pending.reasonCode] ?? 0) + 1;
      }
    }
  }

  const manifestEntriesTotal = pendingsManifest?.entries.length ?? 0;
  const manifestMatchedCount = matchedManifestEntryKeys.size;
  const manifestUnmatchedCount = Math.max(
    0,
    manifestEntriesTotal - manifestMatchedCount,
  );

  // Lista objetiva de lacunas e bloqueadores para revisão humana
  const gapsAndBlockers: string[] = [];
  if (
    (customerMetrics.shortPhoneCount > 0 ||
      customerMetrics.invalidPhoneCount > 0) &&
    !allowIncompleteLegacyPhone
  ) {
    gapsAndBlockers.push(
      `Clientes com telefone curto/inválido retidos em staging (${customerMetrics.shortPhoneCount} curtos, ${customerMetrics.invalidPhoneCount} inválidos) — nunca inventar DDD ou número.`,
    );
  }
  if (incompleteLegacyPhoneCount > 0) {
    gapsAndBlockers.push(
      `Clientes legados sem celular válido marcados em estado explícito pending_phone (${incompleteLegacyPhoneCount}) com etiqueta 'Corrigir cadastro' e bloqueio de contato automático até correção.`,
    );
  }
  if (separateProfessionalContactCount > 0) {
    gapsAndBlockers.push(
      `Profissionais com contato compartilhado com cliente preservados em identidade separada (${separateProfessionalContactCount}) com pendência de revisão e sem concessão automática de acesso/papéis.`,
    );
  }
  if (manifestUnmatchedCount > 0) {
    gapsAndBlockers.push(
      `Manifesto de pendências contém ${manifestUnmatchedCount} entrada(s) não localizada(s) nos datasets fornecidos.`,
    );
  }
  if (customerMetrics.invalidCpfCount > 0) {
    gapsAndBlockers.push(
      `Clientes com CPF inválido retidos para revisão (${customerMetrics.invalidCpfCount}).`,
    );
  }
  if (customerMetrics.duplicateTupleDistinctIdCount > 0) {
    gapsAndBlockers.push(
      `Registros de clientes com tupla repetida e IDs legados distintos preservados separadamente (${customerMetrics.duplicateTupleDistinctIdCount}) — revisão manual antes de eventual fusão.`,
    );
  }
  if (customerMetrics.removedActiveCpfConflictCount > 0) {
    gapsAndBlockers.push(
      `Conflitos de CPF entre cliente removido e ativo (${customerMetrics.removedActiveCpfConflictCount}) retidos para decisão explícita.`,
    );
  }
  if (professionalMetrics.legacyManagerFlagCount > 0) {
    gapsAndBlockers.push(
      `Profissionais marcados como Gestor no legado (${professionalMetrics.legacyManagerFlagCount}) preservados sem concessão automática de role, login ou convite.`,
    );
  }
  if (professionalMetrics.totalRows > 0) {
    gapsAndBlockers.push(
      "Profissionais importados ficam com acceptsBookings=false, sem vínculos profissional-serviço e sem grade semanal até confirmação da gestão.",
    );
  }
  if (serviceMetrics.missingCategoryCount > 0) {
    gapsAndBlockers.push(
      `Serviços sem categoria no legado (${serviceMetrics.missingCategoryCount}/${serviceMetrics.totalRows}) mantidos sem categoria inventada e com bookable=false.`,
    );
  }
  if (serviceMetrics.commissionDistribution.bps10000 > 0) {
    gapsAndBlockers.push(
      `Serviços com comissão 100% (${serviceMetrics.commissionDistribution.bps10000}) exigem revisão explícita antes de ativar regra de comissão.`,
    );
  }
  if (serviceMetrics.commissionDistribution.empty > 0) {
    gapsAndBlockers.push(
      `Serviços com comissão vazia (${serviceMetrics.commissionDistribution.empty}) permanecem não configurados (não são convertidos em 0%).`,
    );
  }
  if (packagesMetrics.packagesCatalogCount > 0 || packagesMetrics.combosCatalogCount > 0) {
    gapsAndBlockers.push(
      `Pacotes (${packagesMetrics.packagesCatalogCount}) e combos (${packagesMetrics.combosCatalogCount}) mantidos apenas em prévia/staging: faltam serviços componentes e quantidades.`,
    );
  }
  if (packagesMetrics.packageSalesCount > 0) {
    gapsAndBlockers.push(
      `Vendas de pacotes (${packagesMetrics.packageSalesCount}, ${packagesMetrics.totalRemainingSessions} sessões restantes) em prévia sem lançamento financeiro/crédito automático; faltam histórico detalhado de uso e composição.`,
    );
  }
  if (packagesMetrics.anomalousExpiryCount > 0) {
    gapsAndBlockers.push(
      `Validades anômalas em vendas de pacotes (${packagesMetrics.anomalousExpiryCount}, anos: ${packagesMetrics.anomalousExpiryYears.join(", ")}) preservadas para revisão humana.`,
    );
  }

  const report: AggregatedPreviewReport = {
    parserVersion: MIGRATION_05A_PARSER_VERSION,
    sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
    batchKind,
    manifestChecksum,
    timezone,
    totalRowsAllDatasets: allPlans.length,
    baseCoreRowsTotal,
    complementaryCatalogRowsTotal,
    sourceFiles,
    byDataset,
    totalsByClassification,
    reasonCodeHistogram,
    qualityMetrics: {
      customers: customerMetrics,
      professionals: professionalMetrics,
      services: serviceMetrics,
      packagesPreview: packagesMetrics,
    },
    importReadiness: {
      importableBaseRows,
      blockedOrReviewRows,
      invalidRows,
      stagedPreviewOnlyRows,
    },
    pendingsSummary: {
      allowIncompleteLegacyPhone,
      allowSeparateProfessionalContact,
      incompleteLegacyPhoneCount,
      separateProfessionalContactCount,
      manifestFilename: pendingsManifest?.filename ?? null,
      manifestSha256: pendingsManifest?.sha256 ?? null,
      manifestEntriesTotal,
      manifestMatchedCount,
      manifestUnmatchedCount,
      totalPendingsToOpen,
      byReasonCode: pendingsByReasonCode,
    },
    gapsAndBlockers,
  };

  return {
    batchKind,
    manifestChecksum,
    sourceFiles,
    rows: allPlans,
    report,
  };
}

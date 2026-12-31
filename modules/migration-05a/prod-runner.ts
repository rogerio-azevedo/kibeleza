import crypto from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { z } from "zod";
import * as schema from "@/db/schema";
import {
  legacyMigrationBatches,
  locations,
  organizations,
  type LegacyDataset,
} from "@/db/schema";
import { isLocalDatabaseUrl } from "@/lib/db-url";
import { DomainError } from "@/lib/errors";
import {
  analyzeMigrationSources,
  type AggregatedPreviewReport,
  type AnalyzedMigrationPlan,
  type DatasetSourcePair,
  type NormalizedProfessionalPayload,
} from "./analyzer";
import {
  DEFAULT_LEGACY_TIMEZONE,
  DEMO_ORGANIZATION_SLUGS,
  MIGRATION_05A_PARSER_VERSION,
  MIGRATION_05A_SOURCE_SYSTEM,
} from "./constants";
import {
  executeApplyForScope,
  executeRollbackForScope,
  loadExistingTenantSnapshot,
  type ApplyMigrationResultDTO,
  type MigrationExecutionPath,
  type MigrationScope,
  type RollbackMigrationResultDTO,
} from "./engine-db";
import {
  loadPendingsManifestFromDisk,
  type LoadedPendingsManifest,
} from "./pendings-manifest";
import { loadSourceFileFromDisk } from "./reader";

const PROD_APPROVAL_SCHEMA_VERSION = "05a-prod-approval-v1" as const;
const MAX_APPROVAL_AGE_MS = 24 * 60 * 60 * 1000; // 24 horas
const MAX_BACKUP_AGE_MS = 24 * 60 * 60 * 1000; // 24 horas
const MAX_FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000; // 5 minutos
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ProdCliMode =
  | "preflight"
  | "production_apply"
  | "production_rollback";

export type ParsedProdCliArgs = {
  help: boolean;
  mode: ProdCliMode;
  orgSlug: string;
  locationSlug: string;
  expectedOrgId: string;
  expectedLocationId: string;
  expectedDbHost: string;
  expectedDbName: string;
  expectedNeonProjectId: string | null;
  timezone: string;
  json: boolean;
  outputApprovalPath: string | null;
  outputReportPath: string | null;
  approvalFilePath: string | null;
  expectedTargetFingerprint: string | null;
  expectedManifestChecksum: string | null;
  expectedPreviewChecksum: string | null;
  backupRef: string | null;
  backupVerifiedAt: string | null;
  backupFilePath: string | null;
  backupSha256: string | null;
  confirmProductionWrite: boolean;
  confirmProductionRollback: boolean;
  holdRemoved: boolean;
  allowIncompleteLegacyPhone: boolean;
  allowSeparateProfessionalContact: boolean;
  pendingsManifestPath: string | null;
  rollbackBatchId: string | null;
  rollbackReason: string | null;
  files: Partial<Record<LegacyDataset, { primary: string; ids?: string }>>;
};

export type VerifiedProdTargetInfo = {
  dbHost: string;
  dbName: string;
  neonProjectId: string | null;
  neonBranchId: string | null;
  organizationId: string;
  organizationSlug: string;
  locationId: string;
  locationSlug: string;
  locationTimezone: string;
  targetFingerprint: string;
  migrationsAppliedCount: number;
};

export type ProductionReadinessCheck = {
  readyForProductionApply: boolean;
  isIdempotentRetry: boolean;
  alreadyAppliedBatchId: string | null;
  blockingReasons: string[];
  expectedOperations: {
    customersToCreate: number;
    professionalsToCreate: number;
    servicesToCreate: number;
    pendingsToOpen: number;
  };
};

export const prodApprovalArtifactSchema = z.object({
  schemaVersion: z.literal(PROD_APPROVAL_SCHEMA_VERSION),
  parserVersion: z.string().min(1),
  sourceSystem: z.literal(MIGRATION_05A_SOURCE_SYSTEM),
  approvalId: z.string().uuid(),
  generatedAtUtc: z.string().datetime(),
  target: z.object({
    dbHost: z.string().min(1),
    dbName: z.string().min(1),
    neonProjectId: z.string().nullable(),
    neonBranchId: z.string().nullable(),
    organizationId: z.string().uuid(),
    organizationSlug: z.string().min(1),
    locationId: z.string().uuid(),
    locationSlug: z.string().min(1),
    targetFingerprint: z.string().regex(SHA256_HEX_RE),
  }),
  batchKind: z.string().min(1),
  manifestChecksum: z.string().regex(SHA256_HEX_RE),
  pendingsManifestSha256: z.string().regex(SHA256_HEX_RE).nullable(),
  previewChecksum: z.string().regex(SHA256_HEX_RE),
  options: z.object({
    holdRemoved: z.boolean(),
    allowIncompleteLegacyPhone: z.boolean(),
    allowSeparateProfessionalContact: z.boolean(),
  }),
  readyForProductionApply: z.boolean(),
  isIdempotentRetry: z.boolean(),
  alreadyAppliedBatchId: z.string().uuid().nullable(),
  blockingReasons: z.array(z.string()),
  expectedOperations: z.object({
    customersToCreate: z.number().int().min(0),
    professionalsToCreate: z.number().int().min(0),
    servicesToCreate: z.number().int().min(0),
    pendingsToOpen: z.number().int().min(0),
  }),
  baselineCounts: z.object({
    persons: z.number().int().min(0),
    customers: z.number().int().min(0),
    staff: z.number().int().min(0),
    professionals: z.number().int().min(0),
    services: z.number().int().min(0),
    activeMappings: z.number().int().min(0),
  }),
  totalsByClassification: z.record(z.string(), z.number().int().min(0)),
  pendingsSummary: z.object({
    totalPendingsToOpen: z.number().int().min(0),
    incompleteLegacyPhoneCount: z.number().int().min(0),
    separateProfessionalContactCount: z.number().int().min(0),
    manifestMatchedCount: z.number().int().min(0),
    manifestUnmatchedCount: z.number().int().min(0),
    byReasonCode: z.record(z.string(), z.number().int().min(0)),
  }),
});

export type ProdApprovalArtifact = z.infer<typeof prodApprovalArtifactSchema>;

export type ProdCliExecutionOutput = {
  mode: ProdCliMode;
  wroteToDatabase: boolean;
  target: VerifiedProdTargetInfo;
  readiness?: ProductionReadinessCheck;
  approval?: ProdApprovalArtifact;
  report?: AggregatedPreviewReport;
  batchId?: string;
  alreadyApplied?: boolean;
  executionPath?: MigrationExecutionPath;
  executionCounts?: ApplyMigrationResultDTO["executionCounts"];
  backupReceipt?: {
    backupRef: string;
    backupVerifiedAt: string;
    backupSha256: string | null;
  };
  rollback?: RollbackMigrationResultDTO;
};

/**
 * Opções internas EXCLUSIVAS para testes automatizados em PG local descartável.
 * NUNCA expostas como flags de CLI.
 */
export type ProdCliInternalTestOptions = {
  _testOnlyAllowLocalNonTls?: boolean;
  _testNow?: Date;
  _testDisableBulkFastPath?: boolean;
  _testInjectFailureAfterDataset?: LegacyDataset;
  _testInjectFailureInBulkAfterTable?:
    | "persons"
    | "customer_profiles"
    | "services"
    | "legacy_entity_mappings";
};

export const PROD_CLI_USAGE_TEXT = `
Ki Beleza — Executor Operacional Seguro de Migração 05A para Produção
Modo padrão: preflight somente leitura (ZERO escrita em banco; saída 100% agregada, sem PII).
A CLI local (npm run migrate:05a) permanece estritamente travada em localhost/127.0.0.1.

MODO 1 — PREFLIGHT SOMENTE LEITURA (padrão; gera artefato de aprovação sem PII):
  DATABASE_URL="<url com sslmode=verify-full>" \\
  npm run migrate:05a:prod -- \\
    --org <slug> --location <slug> \\
    --expected-org-id <uuid> --expected-location-id <uuid> \\
    --expected-db-host <host> --expected-db-name <db> \\
    [--expected-neon-project-id <id>] \\
    --customers-active <path> [--customers-active-ids <path>] \\
    --professionals-active <path> [--professionals-active-ids <path>] \\
    --services <path> [--services-ids <path>] \\
    [--allow-incomplete-legacy-phone] \\
    [--allow-separate-professional-contact] \\
    [--pendings-manifest <path>] \\
    [--output-approval <path.json>] \\
    [--output-report <path.json>] [--json]

MODO 2 — APLICAÇÃO REAL EM PRODUÇÃO (exige aprovação + backup verificado + hashes + trava explícita):
  DATABASE_URL="<url com sslmode=verify-full>" \\
  npm run migrate:05a:prod -- \\
    --execute-production-apply \\
    --confirm-production-write \\
    --org <slug> --location <slug> \\
    --expected-org-id <uuid> --expected-location-id <uuid> \\
    --expected-db-host <host> --expected-db-name <db> \\
    [--expected-neon-project-id <id>] \\
    --approval-file <path.json> \\
    --expected-target-fingerprint <sha256> \\
    --expected-manifest-checksum <sha256> \\
    --expected-preview-checksum <sha256> \\
    --backup-ref <id-snapshot-ou-dump> \\
    --backup-verified-at <iso8601-utc> \\
    [--backup-file <arquivo.dump> --backup-sha256 <sha256>] \\
    [mesmos arquivos e flags opt-in do preflight]

MODO 3 — ROLLBACK CIRÚRGICO AUDITÁVEL EM PRODUÇÃO:
  DATABASE_URL="<url com sslmode=verify-full>" \\
  npm run migrate:05a:prod -- \\
    --execute-production-rollback \\
    --confirm-production-rollback \\
    --org <slug> --location <slug> \\
    --expected-org-id <uuid> --expected-location-id <uuid> \\
    --expected-db-host <host> --expected-db-name <db> \\
    --expected-target-fingerprint <sha256> \\
    --batch-id <uuid> \\
    --reason "<motivo detalhado (mín. 10 caracteres)>"

REGRAS FAIL-CLOSED:
  - DATABASE_URL deve vir exclusivamente do ambiente (nunca aceita --database-url na linha de comando).
  - TLS obrigatório com sslmode=verify-full e verificação estrita de certificado (rejectUnauthorized=true).
  - Recusa slugs de demonstração (escovato-demo, atelie-brisa-demo, salao-demo).
  - Bloqueia se houver qualquer linha inválida, conflito, duplicata no lote, ID provisório,
    update não aprovado, link não aprovado, entrada não casada no manifesto ou divergência entre preflight e lock.
`.trim();

function requireNextValue(
  argv: readonly string[],
  index: number,
  flag: string,
): string {
  const val = argv[index + 1];
  if (!val || val.startsWith("--")) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `A flag ${flag} exige um valor logo após ela.`,
    );
  }
  return val;
}

function sha256Canonical(obj: unknown): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(obj))
    .digest("hex");
}

function assertValidUuid(value: string, label: string): string {
  const trimmed = value.trim().toLowerCase();
  if (!UUID_RE.test(trimmed)) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `${label} deve ser um UUID válido.`,
    );
  }
  return trimmed;
}

function assertValidSha256(value: string, label: string): string {
  const trimmed = value.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(trimmed)) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `${label} deve ser um hash SHA-256 hexadecimal válido (64 caracteres).`,
    );
  }
  return trimmed;
}

export function parseProdCliArgs(argv: readonly string[]): ParsedProdCliArgs {
  const args: ParsedProdCliArgs = {
    help: false,
    mode: "preflight",
    orgSlug: "",
    locationSlug: "",
    expectedOrgId: "",
    expectedLocationId: "",
    expectedDbHost: "",
    expectedDbName: "",
    expectedNeonProjectId: null,
    timezone: DEFAULT_LEGACY_TIMEZONE,
    json: false,
    outputApprovalPath: null,
    outputReportPath: null,
    approvalFilePath: null,
    expectedTargetFingerprint: null,
    expectedManifestChecksum: null,
    expectedPreviewChecksum: null,
    backupRef: null,
    backupVerifiedAt: null,
    backupFilePath: null,
    backupSha256: null,
    confirmProductionWrite: false,
    confirmProductionRollback: false,
    holdRemoved: false,
    allowIncompleteLegacyPhone: false,
    allowSeparateProfessionalContact: false,
    pendingsManifestPath: null,
    rollbackBatchId: null,
    rollbackReason: null,
    files: {},
  };

  let wantApply = false;
  let wantRollback = false;

  const setPrimary = (dataset: LegacyDataset, filePath: string) => {
    args.files[dataset] = { ...args.files[dataset], primary: filePath };
  };
  const setIds = (dataset: LegacyDataset, filePath: string) => {
    args.files[dataset] = {
      primary: args.files[dataset]?.primary ?? "",
      ids: filePath,
    };
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    switch (token) {
      case "--help":
      case "-h":
        args.help = true;
        return args;
      case "--database-url":
        throw new DomainError(
          "VALIDATION_ERROR",
          "Por segurança, --database-url não é aceita na linha de comando em produção. Defina DATABASE_URL exclusivamente no ambiente local.",
        );
      case "--approve-updates":
      case "--allow-demo-org":
        throw new DomainError(
          "VALIDATION_ERROR",
          `A flag ${token} é proibida no executor de produção 05A.`,
        );
      case "--org":
        args.orgSlug = requireNextValue(argv, i, token).trim().toLowerCase();
        i += 1;
        break;
      case "--location":
        args.locationSlug = requireNextValue(argv, i, token).trim().toLowerCase();
        i += 1;
        break;
      case "--expected-org-id":
        args.expectedOrgId = assertValidUuid(
          requireNextValue(argv, i, token),
          "--expected-org-id",
        );
        i += 1;
        break;
      case "--expected-location-id":
        args.expectedLocationId = assertValidUuid(
          requireNextValue(argv, i, token),
          "--expected-location-id",
        );
        i += 1;
        break;
      case "--expected-db-host":
        args.expectedDbHost = requireNextValue(argv, i, token)
          .trim()
          .toLowerCase();
        i += 1;
        break;
      case "--expected-db-name":
        args.expectedDbName = requireNextValue(argv, i, token).trim();
        i += 1;
        break;
      case "--expected-neon-project-id":
        args.expectedNeonProjectId = requireNextValue(argv, i, token).trim();
        i += 1;
        break;
      case "--timezone":
        args.timezone = requireNextValue(argv, i, token).trim();
        i += 1;
        break;
      case "--json":
        args.json = true;
        break;
      case "--output-approval":
        args.outputApprovalPath = requireNextValue(argv, i, token);
        i += 1;
        break;
      case "--output-report":
        args.outputReportPath = requireNextValue(argv, i, token);
        i += 1;
        break;
      case "--approval-file":
        args.approvalFilePath = requireNextValue(argv, i, token);
        i += 1;
        break;
      case "--expected-target-fingerprint":
        args.expectedTargetFingerprint = assertValidSha256(
          requireNextValue(argv, i, token),
          "--expected-target-fingerprint",
        );
        i += 1;
        break;
      case "--expected-manifest-checksum":
        args.expectedManifestChecksum = assertValidSha256(
          requireNextValue(argv, i, token),
          "--expected-manifest-checksum",
        );
        i += 1;
        break;
      case "--expected-preview-checksum":
        args.expectedPreviewChecksum = assertValidSha256(
          requireNextValue(argv, i, token),
          "--expected-preview-checksum",
        );
        i += 1;
        break;
      case "--backup-ref":
        args.backupRef = requireNextValue(argv, i, token).trim();
        i += 1;
        break;
      case "--backup-verified-at":
        args.backupVerifiedAt = requireNextValue(argv, i, token).trim();
        i += 1;
        break;
      case "--backup-file":
        args.backupFilePath = requireNextValue(argv, i, token);
        i += 1;
        break;
      case "--backup-sha256":
        args.backupSha256 = assertValidSha256(
          requireNextValue(argv, i, token),
          "--backup-sha256",
        );
        i += 1;
        break;
      case "--execute-production-apply":
        wantApply = true;
        break;
      case "--confirm-production-write":
        args.confirmProductionWrite = true;
        break;
      case "--execute-production-rollback":
        wantRollback = true;
        break;
      case "--confirm-production-rollback":
        args.confirmProductionRollback = true;
        break;
      case "--batch-id":
        args.rollbackBatchId = assertValidUuid(
          requireNextValue(argv, i, token),
          "--batch-id",
        );
        i += 1;
        break;
      case "--reason":
        args.rollbackReason = requireNextValue(argv, i, token).trim();
        i += 1;
        break;
      case "--hold-removed":
        args.holdRemoved = true;
        break;
      case "--allow-incomplete-legacy-phone":
        args.allowIncompleteLegacyPhone = true;
        break;
      case "--allow-separate-professional-contact":
        args.allowSeparateProfessionalContact = true;
        break;
      case "--pendings-manifest":
        args.pendingsManifestPath = requireNextValue(argv, i, token);
        i += 1;
        break;
      case "--customers-active":
        setPrimary("customers_active", requireNextValue(argv, i, token));
        i += 1;
        break;
      case "--customers-active-ids":
        setIds("customers_active", requireNextValue(argv, i, token));
        i += 1;
        break;
      case "--customers-removed":
        setPrimary("customers_removed", requireNextValue(argv, i, token));
        i += 1;
        break;
      case "--customers-removed-ids":
        setIds("customers_removed", requireNextValue(argv, i, token));
        i += 1;
        break;
      case "--professionals-active":
        setPrimary("professionals_active", requireNextValue(argv, i, token));
        i += 1;
        break;
      case "--professionals-active-ids":
        setIds("professionals_active", requireNextValue(argv, i, token));
        i += 1;
        break;
      case "--professionals-removed":
        setPrimary("professionals_removed", requireNextValue(argv, i, token));
        i += 1;
        break;
      case "--professionals-removed-ids":
        setIds("professionals_removed", requireNextValue(argv, i, token));
        i += 1;
        break;
      case "--services":
        setPrimary("services", requireNextValue(argv, i, token));
        i += 1;
        break;
      case "--services-ids":
        setIds("services", requireNextValue(argv, i, token));
        i += 1;
        break;
      default:
        throw new DomainError(
          "VALIDATION_ERROR",
          `Argumento não reconhecido no executor de produção 05A: ${token}`,
        );
    }
  }

  if (wantApply && wantRollback) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Escolha apenas um modo por execução: preflight (padrão), --execute-production-apply ou --execute-production-rollback.",
    );
  }

  if (wantApply) {
    args.mode = "production_apply";
  } else if (wantRollback) {
    args.mode = "production_rollback";
  } else {
    args.mode = "preflight";
  }

  if (
    !args.orgSlug ||
    !args.locationSlug ||
    !args.expectedOrgId ||
    !args.expectedLocationId
  ) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Escopo explícito obrigatório: informe --org, --location, --expected-org-id e --expected-location-id.",
    );
  }

  if (DEMO_ORGANIZATION_SLUGS.has(args.orgSlug)) {
    throw new DomainError(
      "CONFLICT",
      "O executor de produção 05A recusa organizações de demonstração.",
    );
  }

  if (!args.expectedDbHost || !args.expectedDbName) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Identificação explícita do banco alvo obrigatória: informe --expected-db-host e --expected-db-name.",
    );
  }

  if (args.mode === "production_apply") {
    if (!args.confirmProductionWrite) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Aplicação real bloqueada: informe --confirm-production-write além de --execute-production-apply.",
      );
    }
    if (
      !args.approvalFilePath ||
      !args.expectedTargetFingerprint ||
      !args.expectedManifestChecksum ||
      !args.expectedPreviewChecksum
    ) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Aplicação real exige --approval-file, --expected-target-fingerprint, --expected-manifest-checksum e --expected-preview-checksum.",
      );
    }
    if (!args.backupRef || args.backupRef.length < 8 || !args.backupVerifiedAt) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Aplicação real exige evidência verificável de backup: --backup-ref (mín. 8 caracteres) e --backup-verified-at (ISO-8601 UTC).",
      );
    }
    if (args.backupFilePath && !args.backupSha256) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Quando --backup-file for informado, --backup-sha256 é obrigatório para conferência criptográfica do arquivo.",
      );
    }
  }

  if (args.mode === "production_rollback") {
    if (!args.confirmProductionRollback) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Rollback em produção bloqueado: informe --confirm-production-rollback.",
      );
    }
    if (
      !args.rollbackBatchId ||
      !args.expectedTargetFingerprint ||
      !args.rollbackReason ||
      args.rollbackReason.length < 10
    ) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Rollback em produção exige --batch-id, --expected-target-fingerprint e --reason com pelo menos 10 caracteres.",
      );
    }
  } else {
    const fileEntries = Object.entries(args.files);
    if (fileEntries.length === 0) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Informe ao menos um dataset base de entrada (--customers-active, --professionals-active, --services).",
      );
    }
    for (const [dataset, entry] of fileEntries) {
      if (!entry?.primary) {
        throw new DomainError(
          "VALIDATION_ERROR",
          `Arquivo complementar de IDs informado para ${dataset} sem o arquivo primário correspondente.`,
        );
      }
    }
  }

  return args;
}

/**
 * Valida a URL de produção com verificação estrita de TLS (sslmode=verify-full +
 * rejectUnauthorized=true) e confirmação explícita de hostname e nome do banco.
 * Nunca inclui credenciais nas mensagens de erro.
 */
export function parseAndAssertVerifiedProdDatabaseUrl(params: {
  databaseUrl: string;
  expectedDbHost: string;
  expectedDbName: string;
  internalTestOptions?: ProdCliInternalTestOptions;
}): {
  connectionString: string;
  dbHost: string;
  dbName: string;
  sslConfig: false | { rejectUnauthorized: true; servername: string };
} {
  const raw = params.databaseUrl.trim();
  if (!raw) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "DATABASE_URL não configurada no ambiente para o executor de produção 05A.",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new DomainError(
      "VALIDATION_ERROR",
      "DATABASE_URL inválida no ambiente (não foi possível analisar a URL sem expor credenciais).",
    );
  }

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new DomainError(
      "VALIDATION_ERROR",
      "DATABASE_URL deve usar protocolo postgresql:// ou postgres://.",
    );
  }

  const dbHost = parsed.hostname.toLowerCase();
  const dbName = parsed.pathname.replace(/^\/+/, "");

  if (!dbHost || !dbName) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "DATABASE_URL deve conter hostname e nome do banco de dados explícitos.",
    );
  }

  if (dbHost !== params.expectedDbHost.trim().toLowerCase()) {
    throw new DomainError(
      "CONFLICT",
      `Bloqueado: host da DATABASE_URL (${dbHost}) diverge de --expected-db-host (${params.expectedDbHost}).`,
    );
  }

  if (dbName !== params.expectedDbName.trim()) {
    throw new DomainError(
      "CONFLICT",
      `Bloqueado: banco da DATABASE_URL (${dbName}) diverge de --expected-db-name (${params.expectedDbName}).`,
    );
  }

  const localUrl = isLocalDatabaseUrl(raw);
  if (localUrl) {
    if (!params.internalTestOptions?._testOnlyAllowLocalNonTls) {
      throw new DomainError(
        "CONFLICT",
        "Bloqueado: o executor de produção 05A recusa PostgreSQL local (localhost/127.0.0.1). Para ensaios locais use npm run migrate:05a.",
      );
    }
    return {
      connectionString: raw,
      dbHost,
      dbName,
      sslConfig: false,
    };
  }

  const sslmode = (parsed.searchParams.get("sslmode") ?? "")
    .trim()
    .toLowerCase();
  if (sslmode !== "verify-full") {
    throw new DomainError(
      "CONFLICT",
      `Bloqueado por segurança TLS: produção exige sslmode=verify-full na DATABASE_URL (encontrado: "${sslmode || "ausente"}").`,
    );
  }

  return {
    connectionString: raw,
    dbHost,
    dbName,
    sslConfig: {
      rejectUnauthorized: true,
      servername: dbHost,
    },
  };
}

export function computeTargetFingerprint(params: {
  dbHost: string;
  dbName: string;
  neonProjectId: string | null;
  organizationId: string;
  organizationSlug: string;
  locationId: string;
  locationSlug: string;
}): string {
  return sha256Canonical({
    dbHost: params.dbHost.toLowerCase(),
    dbName: params.dbName,
    neonProjectId: params.neonProjectId,
    organizationId: params.organizationId.toLowerCase(),
    organizationSlug: params.organizationSlug.toLowerCase(),
    locationId: params.locationId.toLowerCase(),
    locationSlug: params.locationSlug.toLowerCase(),
  });
}

export function evaluateProductionReadiness(
  plan: AnalyzedMigrationPlan,
  alreadyAppliedBatchId: string | null,
): ProductionReadinessCheck {
  const blockingReasons: string[] = [];
  const t = plan.report.totalsByClassification;

  const customersToCreate = plan.rows.filter(
    (r) =>
      (r.dataset === "customers_active" || r.dataset === "customers_removed") &&
      (r.classification === "valid_new" ||
        r.classification === "duplicate_tuple_distinct_id"),
  ).length;
  const professionalsToCreate = plan.rows.filter(
    (r) =>
      (r.dataset === "professionals_active" ||
        r.dataset === "professionals_removed") &&
      r.classification === "valid_new",
  ).length;
  const servicesToCreate = plan.rows.filter(
    (r) => r.dataset === "services" && r.classification === "valid_new",
  ).length;
  const pendingsToOpen = plan.report.pendingsSummary.totalPendingsToOpen;

  if (plan.rows.length === 0) {
    blockingReasons.push("Nenhuma linha de entrada carregada para o lote.");
  }

  if (t.staged_preview_only > 0) {
    blockingReasons.push(
      `Datasets somente de prévia (pacotes/combos/vendas) não são permitidos na execução de produção (${t.staged_preview_only} linha(s)).`,
    );
  }

  let totalProvisionalIds = 0;
  for (const ds of Object.values(plan.report.byDataset)) {
    if (ds) totalProvisionalIds += ds.provisionalIdCount;
  }
  if (totalProvisionalIds > 0) {
    blockingReasons.push(
      `Foram detectados ${totalProvisionalIds} registro(s) sem ID oficial conciliado (provisional_row). Produção exige 100% de IDs oficiais.`,
    );
  }

  if (plan.report.pendingsSummary.manifestUnmatchedCount > 0) {
    blockingReasons.push(
      `O manifesto de pendências contém ${plan.report.pendingsSummary.manifestUnmatchedCount} entrada(s) que não correspondem a nenhum ID legado nos arquivos do lote.`,
    );
  }

  if (alreadyAppliedBatchId) {
    return {
      readyForProductionApply: blockingReasons.length === 0,
      isIdempotentRetry: true,
      alreadyAppliedBatchId,
      blockingReasons,
      expectedOperations: {
        customersToCreate: 0,
        professionalsToCreate: 0,
        servicesToCreate: 0,
        pendingsToOpen: 0,
      },
    };
  }

  if (t.invalid_data > 0 || t.unimportable > 0) {
    blockingReasons.push(
      `Existem registros inválidos ou não importáveis (${t.invalid_data} invalid_data, ${t.unimportable} unimportable).`,
    );
  }
  if (t.conflict_requires_review > 0 || t.duplicate_in_batch > 0) {
    blockingReasons.push(
      `Existem conflitos ou duplicidades no lote (${t.conflict_requires_review} conflict_requires_review, ${t.duplicate_in_batch} duplicate_in_batch).`,
    );
  }
  if (t.proposed_update > 0) {
    blockingReasons.push(
      `Updates automáticos estão bloqueados em produção (${t.proposed_update} registro(s) em proposed_update).`,
    );
  }
  if (t.linkable_existing > 0) {
    blockingReasons.push(
      `Vínculos automáticos com registros já existentes estão bloqueados sem aprovação (${t.linkable_existing} registro(s) em linkable_existing).`,
    );
  }

  // Garante zero mesclas silenciosas de identidade em profissionais
  const silentMergedProfessionals = plan.rows.filter(
    (r) =>
      r.normalizedPayload.kind === "professional" &&
      ((r.normalizedPayload as NormalizedProfessionalPayload).matchedPersonId !==
        null ||
        (r.normalizedPayload as NormalizedProfessionalPayload)
          .matchedBatchCustomerLegacyId !== null),
  ).length;
  if (silentMergedProfessionals > 0) {
    blockingReasons.push(
      `Foram detectadas ${silentMergedProfessionals} mescla(s) automática(s) entre profissional e cliente; produção exige identidades explícitas sem fusão silenciosa.`,
    );
  }

  return {
    readyForProductionApply: blockingReasons.length === 0,
    isIdempotentRetry: false,
    alreadyAppliedBatchId: null,
    blockingReasons,
    expectedOperations: {
      customersToCreate,
      professionalsToCreate,
      servicesToCreate,
      pendingsToOpen,
    },
  };
}

export function computePreviewChecksum(params: {
  targetFingerprint: string;
  plan: AnalyzedMigrationPlan;
  readiness: ProductionReadinessCheck;
  baselineCounts: {
    persons: number;
    customers: number;
    staff: number;
    professionals: number;
    services: number;
    activeMappings: number;
  };
  options: {
    holdRemoved: boolean;
    allowIncompleteLegacyPhone: boolean;
    allowSeparateProfessionalContact: boolean;
  };
}): string {
  return sha256Canonical({
    schemaVersion: PROD_APPROVAL_SCHEMA_VERSION,
    targetFingerprint: params.targetFingerprint,
    batchKind: params.plan.batchKind,
    manifestChecksum: params.plan.manifestChecksum,
    pendingsManifestSha256: params.plan.report.pendingsSummary.manifestSha256,
    baselineCounts: params.baselineCounts,
    options: params.options,
    totalsByClassification: params.plan.report.totalsByClassification,
    pendingsSummary: {
      totalPendingsToOpen: params.plan.report.pendingsSummary.totalPendingsToOpen,
      incompleteLegacyPhoneCount:
        params.plan.report.pendingsSummary.incompleteLegacyPhoneCount,
      separateProfessionalContactCount:
        params.plan.report.pendingsSummary.separateProfessionalContactCount,
      manifestMatchedCount:
        params.plan.report.pendingsSummary.manifestMatchedCount,
      manifestUnmatchedCount:
        params.plan.report.pendingsSummary.manifestUnmatchedCount,
      byReasonCode: params.plan.report.pendingsSummary.byReasonCode,
    },
    expectedOperations: params.readiness.expectedOperations,
    isIdempotentRetry: params.readiness.isIdempotentRetry,
  });
}

async function verifyTargetAndSchema(params: {
  pool: Pool;
  db: ReturnType<typeof drizzle<typeof schema>>;
  args: ParsedProdCliArgs;
  dbHost: string;
  dbName: string;
}): Promise<{ target: VerifiedProdTargetInfo; scope: MigrationScope }> {
  const { pool, db, args } = params;

  const dbCheck = await pool.query<{
    current_db: string;
    neon_project_id: string | null;
    neon_branch_id: string | null;
    batches_tbl: string | null;
    mappings_tbl: string | null;
    pendings_tbl: string | null;
    contact_status_col: string | null;
    migrations_cnt: number;
  }>(`
    SELECT
      current_database() AS current_db,
      current_setting('neon.project_id', true) AS neon_project_id,
      current_setting('neon.branch_id', true) AS neon_branch_id,
      to_regclass('public.legacy_migration_batches')::text AS batches_tbl,
      to_regclass('public.legacy_entity_mappings')::text AS mappings_tbl,
      to_regclass('public.person_registration_pendings')::text AS pendings_tbl,
      (
        SELECT column_name::text
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'persons'
          AND column_name = 'contact_status'
      ) AS contact_status_col,
      (
        CASE
          WHEN to_regclass('drizzle.__drizzle_migrations') IS NOT NULL
          THEN (SELECT count(*)::int FROM drizzle.__drizzle_migrations)
          ELSE 0
        END
      ) AS migrations_cnt
  `);

  const info = dbCheck.rows[0];
  if (!info || info.current_db !== params.dbName) {
    throw new DomainError(
      "CONFLICT",
      `Banco conectado (${info?.current_db ?? "desconhecido"}) diverge de --expected-db-name (${params.dbName}).`,
    );
  }

  if (
    args.expectedNeonProjectId &&
    info.neon_project_id !== args.expectedNeonProjectId
  ) {
    throw new DomainError(
      "CONFLICT",
      `Projeto Neon conectado (${info.neon_project_id ?? "ausente"}) diverge de --expected-neon-project-id (${args.expectedNeonProjectId}).`,
    );
  }

  if (
    !info.batches_tbl ||
    !info.mappings_tbl ||
    !info.pendings_tbl ||
    !info.contact_status_col
  ) {
    throw new DomainError(
      "CONFLICT",
      "Esquema do banco alvo incompleto: migrations 0016 e 0017 precisam estar aplicadas antes do preflight/importação 05A.",
    );
  }

  const [org] = await db
    .select({
      id: organizations.id,
      slug: organizations.slug,
      status: organizations.status,
    })
    .from(organizations)
    .where(eq(organizations.slug, args.orgSlug))
    .limit(1);

  if (!org) {
    throw new DomainError(
      "NOT_FOUND",
      `Organização "${args.orgSlug}" não encontrada no banco alvo.`,
    );
  }
  if (org.id.toLowerCase() !== args.expectedOrgId.toLowerCase()) {
    throw new DomainError(
      "CONFLICT",
      `ID da organização "${args.orgSlug}" (${org.id}) diverge de --expected-org-id (${args.expectedOrgId}).`,
    );
  }
  if (org.status !== "active") {
    throw new DomainError(
      "CONFLICT",
      `Organização "${args.orgSlug}" não está ativa (status: ${org.status}).`,
    );
  }

  const [loc] = await db
    .select({
      id: locations.id,
      slug: locations.slug,
      timezone: locations.timezone,
      status: locations.status,
    })
    .from(locations)
    .where(
      and(
        eq(locations.organizationId, org.id),
        eq(locations.slug, args.locationSlug),
      ),
    )
    .limit(1);

  if (!loc) {
    throw new DomainError(
      "NOT_FOUND",
      `Unidade "${args.locationSlug}" não encontrada na organização "${args.orgSlug}".`,
    );
  }
  if (loc.id.toLowerCase() !== args.expectedLocationId.toLowerCase()) {
    throw new DomainError(
      "CONFLICT",
      `ID da unidade "${args.locationSlug}" (${loc.id}) diverge de --expected-location-id (${args.expectedLocationId}).`,
    );
  }
  if (loc.status !== "active") {
    throw new DomainError(
      "CONFLICT",
      `Unidade "${args.locationSlug}" não está ativa (status: ${loc.status}).`,
    );
  }

  const targetFingerprint = computeTargetFingerprint({
    dbHost: params.dbHost,
    dbName: params.dbName,
    neonProjectId: info.neon_project_id,
    organizationId: org.id,
    organizationSlug: org.slug,
    locationId: loc.id,
    locationSlug: loc.slug,
  });

  return {
    target: {
      dbHost: params.dbHost,
      dbName: params.dbName,
      neonProjectId: info.neon_project_id,
      neonBranchId: info.neon_branch_id,
      organizationId: org.id,
      organizationSlug: org.slug,
      locationId: loc.id,
      locationSlug: loc.slug,
      locationTimezone: loc.timezone || args.timezone,
      targetFingerprint,
      migrationsAppliedCount: info.migrations_cnt,
    },
    scope: {
      organizationId: org.id,
      organizationSlug: org.slug,
      locationId: loc.id,
      locationSlug: loc.slug,
      locationTimezone: loc.timezone || args.timezone,
      actorUserId: null,
    },
  };
}

async function verifyBackupEvidence(params: {
  backupRef: string;
  backupVerifiedAt: string;
  backupFilePath: string | null;
  backupSha256: string | null;
  now: Date;
}): Promise<{
  backupRef: string;
  backupVerifiedAt: string;
  backupSha256: string | null;
}> {
  const verifiedDate = new Date(params.backupVerifiedAt);
  if (Number.isNaN(verifiedDate.getTime())) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "--backup-verified-at deve ser um timestamp ISO-8601 válido (ex.: 2026-12-31T06:00:53Z).",
    );
  }

  const ageMs = params.now.getTime() - verifiedDate.getTime();
  if (ageMs < -MAX_FUTURE_CLOCK_SKEW_MS) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "--backup-verified-at não pode estar no futuro.",
    );
  }
  if (ageMs > MAX_BACKUP_AGE_MS) {
    throw new DomainError(
      "CONFLICT",
      "Backup expirado: --backup-verified-at tem mais de 24 horas. Gere e verifique um backup recente antes da aplicação real.",
    );
  }

  let verifiedSha256 = params.backupSha256;
  if (params.backupFilePath) {
    const fileStat = await stat(params.backupFilePath).catch(() => null);
    if (!fileStat || !fileStat.isFile() || fileStat.size <= 0) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Arquivo de backup informado em --backup-file não existe ou está vazio.",
      );
    }
    const content = await readFile(params.backupFilePath);
    const actualSha = crypto.createHash("sha256").update(content).digest("hex");
    if (
      !params.backupSha256 ||
      actualSha.toLowerCase() !== params.backupSha256.toLowerCase()
    ) {
      throw new DomainError(
        "CONFLICT",
        "Integridade do backup falhou: SHA-256 calculado de --backup-file diverge de --backup-sha256.",
      );
    }
    verifiedSha256 = actualSha;
  }

  return {
    backupRef: params.backupRef,
    backupVerifiedAt: verifiedDate.toISOString(),
    backupSha256: verifiedSha256,
  };
}

async function loadAndVerifyApprovalFile(params: {
  approvalFilePath: string;
  target: VerifiedProdTargetInfo;
  expectedTargetFingerprint: string;
  expectedManifestChecksum: string;
  expectedPreviewChecksum: string;
  options: {
    holdRemoved: boolean;
    allowIncompleteLegacyPhone: boolean;
    allowSeparateProfessionalContact: boolean;
  };
  now: Date;
}): Promise<ProdApprovalArtifact> {
  const raw = await readFile(params.approvalFilePath, "utf8");
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Arquivo --approval-file não contém JSON válido.",
    );
  }

  const parsed = prodApprovalArtifactSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `Artefato de aprovação inválido: ${parsed.error.issues[0]?.message ?? "formato inesperado."}`,
    );
  }

  const approval = parsed.data;
  if (!approval.readyForProductionApply) {
    throw new DomainError(
      "CONFLICT",
      `Artefato de aprovação não está liberado para produção (bloqueios: ${approval.blockingReasons.join("; ")}).`,
    );
  }

  const genDate = new Date(approval.generatedAtUtc);
  const ageMs = params.now.getTime() - genDate.getTime();
  if (ageMs < -MAX_FUTURE_CLOCK_SKEW_MS || ageMs > MAX_APPROVAL_AGE_MS) {
    throw new DomainError(
      "CONFLICT",
      "Artefato de aprovação expirado (>24h) ou com data inválida. Execute novo preflight antes de aplicar.",
    );
  }

  if (
    approval.target.targetFingerprint !== params.target.targetFingerprint ||
    params.expectedTargetFingerprint !== params.target.targetFingerprint
  ) {
    throw new DomainError(
      "CONFLICT",
      "Target fingerprint diverge entre o banco conectado, --expected-target-fingerprint e --approval-file.",
    );
  }

  if (approval.manifestChecksum !== params.expectedManifestChecksum) {
    throw new DomainError(
      "CONFLICT",
      "manifestChecksum em --approval-file diverge de --expected-manifest-checksum.",
    );
  }

  if (approval.previewChecksum !== params.expectedPreviewChecksum) {
    throw new DomainError(
      "CONFLICT",
      "previewChecksum em --approval-file diverge de --expected-preview-checksum.",
    );
  }

  if (
    approval.options.holdRemoved !== params.options.holdRemoved ||
    approval.options.allowIncompleteLegacyPhone !==
      params.options.allowIncompleteLegacyPhone ||
    approval.options.allowSeparateProfessionalContact !==
      params.options.allowSeparateProfessionalContact
  ) {
    throw new DomainError(
      "CONFLICT",
      "As flags opt-in da execução divergem das flags aprovadas em --approval-file.",
    );
  }

  return approval;
}

async function loadInputSources(
  files: ParsedProdCliArgs["files"],
): Promise<Partial<Record<LegacyDataset, DatasetSourcePair>>> {
  const sources: Partial<Record<LegacyDataset, DatasetSourcePair>> = {};
  for (const [dataset, entry] of Object.entries(files) as Array<
    [LegacyDataset, { primary: string; ids?: string }]
  >) {
    const primary = await loadSourceFileFromDisk({
      dataset,
      filePath: entry.primary,
    });
    const idComplement = entry.ids
      ? await loadSourceFileFromDisk({
          dataset,
          filePath: entry.ids,
        })
      : null;
    sources[dataset] = { primary, idComplement };
  }
  return sources;
}

export function formatProdReportHuman(output: ProdCliExecutionOutput): string {
  const lines: string[] = [
    "================================================================",
    "Ki Beleza — Executor Operacional Seguro 05A (Produção)",
    "================================================================",
    `Modo: ${output.mode} | Gravou em banco: ${output.wroteToDatabase ? "SIM" : "NÃO (somente leitura)"}`,
    `Banco alvo: ${output.target.dbHost}/${output.target.dbName}${
      output.target.neonProjectId
        ? ` (Neon ${output.target.neonProjectId})`
        : ""
    }`,
    `Tenant: ${output.target.organizationSlug} (${output.target.organizationId})`,
    `Unidade: ${output.target.locationSlug} (${output.target.locationId})`,
    `Target fingerprint: ${output.target.targetFingerprint}`,
  ];

  if (output.approval) {
    lines.push(
      `Approval ID: ${output.approval.approvalId}`,
      `Manifest checksum: ${output.approval.manifestChecksum}`,
      `Preview checksum:  ${output.approval.previewChecksum}`,
      `Pronto para produção: ${output.approval.readyForProductionApply ? "SIM (GO)" : "NÃO (NO-GO)"}`,
    );
    if (output.approval.isIdempotentRetry) {
      lines.push(
        `Reexecução idempotente detectada do lote já aplicado: ${output.approval.alreadyAppliedBatchId}`,
      );
    }
    if (output.approval.blockingReasons.length > 0) {
      lines.push("Motivos de bloqueio:");
      for (const reason of output.approval.blockingReasons) {
        lines.push(`  - ${reason}`);
      }
    }
  }

  if (output.report) {
    lines.push(
      `Total analisado: ${output.report.totalRowsAllDatasets} linhas | Pendências a abrir: ${output.report.pendingsSummary.totalPendingsToOpen}`,
    );
  }

  if (output.executionCounts) {
    const c = output.executionCounts;
    lines.push(
      `Lote aplicado: ${output.batchId ?? "-"} | Idempotente: ${output.alreadyApplied ? "SIM" : "NÃO"}${output.executionPath ? ` | Caminho: ${output.executionPath}` : ""}`,
      `Criados: clientes=${c.customersCreated}, profissionais=${c.professionalsCreated}, serviços=${c.servicesCreated}, pendências=${c.pendingsOpened}`,
    );
  }

  if (output.backupReceipt) {
    lines.push(
      `Backup verificado: ref=${output.backupReceipt.backupRef} em ${output.backupReceipt.backupVerifiedAt}`,
    );
  }

  if (output.rollback) {
    const rb = output.rollback;
    lines.push(
      `Rollback concluído: lote=${rb.batchId} | deletados: clientes=${rb.deletedCounts.customerProfiles}, prof=${rb.deletedCounts.professionalProfiles}, serv=${rb.deletedCounts.services}, pend=${rb.deletedCounts.registrationPendings} | preservados em uso: clientes=${rb.preservedInUseCounts.customerProfiles}`,
    );
  }

  lines.push(
    "----------------------------------------------------------------",
    "Saída 100% agregada (zero PII, zero segredos).",
  );
  return lines.join("\n");
}

export async function runMigration05AProdCli(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
  internalTestOptions?: ProdCliInternalTestOptions,
): Promise<{
  exitCode: number;
  stdout: string;
  output?: ProdCliExecutionOutput;
}> {
  const args = parseProdCliArgs(argv);
  if (args.help) {
    return { exitCode: 0, stdout: PROD_CLI_USAGE_TEXT };
  }

  const now = internalTestOptions?._testNow ?? new Date();
  const verifiedUrl = parseAndAssertVerifiedProdDatabaseUrl({
    databaseUrl: env.DATABASE_URL ?? "",
    expectedDbHost: args.expectedDbHost,
    expectedDbName: args.expectedDbName,
    internalTestOptions,
  });

  const pool = new Pool({
    connectionString: verifiedUrl.connectionString,
    max: 1,
    ssl: verifiedUrl.sslConfig,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    connectionTimeoutMillis: 30_000,
  });
  const db = drizzle(pool, { schema });

  try {
    const { target, scope } = await verifyTargetAndSchema({
      pool,
      db,
      args,
      dbHost: verifiedUrl.dbHost,
      dbName: verifiedUrl.dbName,
    });

    const optFlags = {
      holdRemoved: args.holdRemoved,
      allowIncompleteLegacyPhone: args.allowIncompleteLegacyPhone,
      allowSeparateProfessionalContact: args.allowSeparateProfessionalContact,
    };

    if (args.mode === "production_rollback") {
      if (args.expectedTargetFingerprint !== target.targetFingerprint) {
        throw new DomainError(
          "CONFLICT",
          "Target fingerprint diverge do banco/tenant conectado; rollback abortado.",
        );
      }

      const rollback = await executeRollbackForScope(db, {
        scope,
        batchId: args.rollbackBatchId!,
        reason: args.rollbackReason!,
        extraAuditMetadata: {
          executionChannel: "cli_prod_05a",
          targetFingerprint: target.targetFingerprint,
          neonProjectId: target.neonProjectId,
        },
      });

      const output: ProdCliExecutionOutput = {
        mode: "production_rollback",
        wroteToDatabase: true,
        target,
        batchId: rollback.batchId,
        rollback,
      };
      return {
        exitCode: 0,
        stdout: args.json
          ? JSON.stringify(output, null, 2)
          : formatProdReportHuman(output),
        output,
      };
    }

    const sources = await loadInputSources(args.files);
    const pendingsManifest: LoadedPendingsManifest | null =
      args.pendingsManifestPath
        ? await loadPendingsManifestFromDisk(args.pendingsManifestPath)
        : null;

    if (args.mode === "preflight") {
      // Transação explicitamente READ ONLY: impossibilita qualquer escrita acidental
      const preflightData = await db.transaction(async (tx) => {
        await tx.execute(sql`SET TRANSACTION READ ONLY`);
        const snapshot = await loadExistingTenantSnapshot(
          tx,
          scope.organizationId,
        );
        const plan = analyzeMigrationSources({
          sources,
          existingTenant: snapshot,
          timezone: scope.locationTimezone,
          referenceDate: now,
          holdRemoved: optFlags.holdRemoved,
          allowIncompleteLegacyPhone: optFlags.allowIncompleteLegacyPhone,
          allowSeparateProfessionalContact:
            optFlags.allowSeparateProfessionalContact,
          pendingsManifest,
        });

        const [alreadyApplied] = await tx
          .select({ id: legacyMigrationBatches.id })
          .from(legacyMigrationBatches)
          .where(
            and(
              eq(legacyMigrationBatches.organizationId, scope.organizationId),
              eq(
                legacyMigrationBatches.sourceSystem,
                MIGRATION_05A_SOURCE_SYSTEM,
              ),
              eq(legacyMigrationBatches.batchKind, plan.batchKind),
              eq(legacyMigrationBatches.manifestChecksum, plan.manifestChecksum),
              eq(legacyMigrationBatches.status, "applied"),
            ),
          )
          .limit(1);

        return {
          plan,
          snapshot,
          alreadyAppliedBatchId: alreadyApplied?.id ?? null,
        };
      });

      const baselineCounts = preflightData.snapshot.baselineCounts ?? {
        persons: 0,
        customers: 0,
        staff: 0,
        professionals: 0,
        services: 0,
        activeMappings: 0,
      };
      const readiness = evaluateProductionReadiness(
        preflightData.plan,
        preflightData.alreadyAppliedBatchId,
      );
      const previewChecksum = computePreviewChecksum({
        targetFingerprint: target.targetFingerprint,
        plan: preflightData.plan,
        readiness,
        baselineCounts,
        options: optFlags,
      });

      const approval: ProdApprovalArtifact = {
        schemaVersion: PROD_APPROVAL_SCHEMA_VERSION,
        parserVersion: MIGRATION_05A_PARSER_VERSION,
        sourceSystem: MIGRATION_05A_SOURCE_SYSTEM,
        approvalId: crypto.randomUUID(),
        generatedAtUtc: now.toISOString(),
        target: {
          dbHost: target.dbHost,
          dbName: target.dbName,
          neonProjectId: target.neonProjectId,
          neonBranchId: target.neonBranchId,
          organizationId: target.organizationId,
          organizationSlug: target.organizationSlug,
          locationId: target.locationId,
          locationSlug: target.locationSlug,
          targetFingerprint: target.targetFingerprint,
        },
        batchKind: preflightData.plan.batchKind,
        manifestChecksum: preflightData.plan.manifestChecksum,
        pendingsManifestSha256:
          preflightData.plan.report.pendingsSummary.manifestSha256,
        previewChecksum,
        options: optFlags,
        readyForProductionApply: readiness.readyForProductionApply,
        isIdempotentRetry: readiness.isIdempotentRetry,
        alreadyAppliedBatchId: readiness.alreadyAppliedBatchId,
        blockingReasons: readiness.blockingReasons,
        expectedOperations: readiness.expectedOperations,
        baselineCounts,
        totalsByClassification: preflightData.plan.report.totalsByClassification,
        pendingsSummary: {
          totalPendingsToOpen:
            preflightData.plan.report.pendingsSummary.totalPendingsToOpen,
          incompleteLegacyPhoneCount:
            preflightData.plan.report.pendingsSummary
              .incompleteLegacyPhoneCount,
          separateProfessionalContactCount:
            preflightData.plan.report.pendingsSummary
              .separateProfessionalContactCount,
          manifestMatchedCount:
            preflightData.plan.report.pendingsSummary.manifestMatchedCount,
          manifestUnmatchedCount:
            preflightData.plan.report.pendingsSummary.manifestUnmatchedCount,
          byReasonCode: preflightData.plan.report.pendingsSummary.byReasonCode,
        },
      };

      if (args.outputApprovalPath) {
        await mkdir(path.dirname(path.resolve(args.outputApprovalPath)), {
          recursive: true,
        });
        await writeFile(
          args.outputApprovalPath,
          `${JSON.stringify(approval, null, 2)}\n`,
          { encoding: "utf8", mode: 0o600 },
        );
      }

      const output: ProdCliExecutionOutput = {
        mode: "preflight",
        wroteToDatabase: false,
        target,
        readiness,
        approval,
        report: preflightData.plan.report,
      };

      if (args.outputReportPath) {
        await mkdir(path.dirname(path.resolve(args.outputReportPath)), {
          recursive: true,
        });
        await writeFile(
          args.outputReportPath,
          `${JSON.stringify(output, null, 2)}\n`,
          { encoding: "utf8", mode: 0o600 },
        );
      }

      return {
        exitCode: readiness.readyForProductionApply ? 0 : 2,
        stdout: args.json
          ? JSON.stringify(output, null, 2)
          : formatProdReportHuman(output),
        output,
      };
    }

    // MODO 2: production_apply (todas as travas verificadas fora E dentro do advisory lock!)
    const backupReceipt = await verifyBackupEvidence({
      backupRef: args.backupRef!,
      backupVerifiedAt: args.backupVerifiedAt!,
      backupFilePath: args.backupFilePath,
      backupSha256: args.backupSha256,
      now,
    });

    const approval = await loadAndVerifyApprovalFile({
      approvalFilePath: args.approvalFilePath!,
      target,
      expectedTargetFingerprint: args.expectedTargetFingerprint!,
      expectedManifestChecksum: args.expectedManifestChecksum!,
      expectedPreviewChecksum: args.expectedPreviewChecksum!,
      options: optFlags,
      now,
    });

    const applied = await executeApplyForScope(db, {
      scope,
      sources,
      referenceDate: now,
      options: {
        approveUpdates: false, // Estritamente proibido em produção
        allowDemoOrganization: false,
        holdRemoved: optFlags.holdRemoved,
        allowIncompleteLegacyPhone: optFlags.allowIncompleteLegacyPhone,
        allowSeparateProfessionalContact:
          optFlags.allowSeparateProfessionalContact,
        pendingsManifest,
        recordIdempotentRetryAudit: true,
        extraOptionsSnapshot: {
          executionChannel: "cli_prod_05a",
          approvalId: approval.approvalId,
          targetFingerprint: target.targetFingerprint,
          previewChecksum: approval.previewChecksum,
          backupRef: backupReceipt.backupRef,
          backupVerifiedAt: backupReceipt.backupVerifiedAt,
          backupSha256: backupReceipt.backupSha256,
        },
        extraAuditMetadata: {
          executionChannel: "cli_prod_05a",
          approvalId: approval.approvalId,
          targetFingerprint: target.targetFingerprint,
          previewChecksum: approval.previewChecksum,
          backupRef: backupReceipt.backupRef,
          backupVerifiedAt: backupReceipt.backupVerifiedAt,
        },
        disableBulkFastPath: internalTestOptions?._testDisableBulkFastPath,
        _testInjectFailureAfterDataset:
          internalTestOptions?._testInjectFailureAfterDataset,
        _testInjectFailureInBulkAfterTable:
          internalTestOptions?._testInjectFailureInBulkAfterTable,
        validatePlanInsideLock: (
          livePlan,
          alreadyAppliedBatchId,
          liveSnapshot,
        ) => {
          if (livePlan.manifestChecksum !== approval.manifestChecksum) {
            throw new DomainError(
              "CONFLICT",
              "Abortado dentro do lock: manifestChecksum dos arquivos alterou após o preflight aprovado.",
            );
          }

          // Reexecução idempotente exata do mesmo manifestChecksum já aplicado
          if (alreadyAppliedBatchId) {
            return;
          }

          const liveBaselineCounts = liveSnapshot.baselineCounts ?? {
            persons: 0,
            customers: 0,
            staff: 0,
            professionals: 0,
            services: 0,
            activeMappings: 0,
          };

          const liveReadiness = evaluateProductionReadiness(livePlan, null);
          if (!liveReadiness.readyForProductionApply) {
            throw new DomainError(
              "CONFLICT",
              `Abortado dentro do lock: lote não atende os gates de produção (${liveReadiness.blockingReasons.join("; ")}).`,
            );
          }

          const livePreviewChecksum = computePreviewChecksum({
            targetFingerprint: target.targetFingerprint,
            plan: livePlan,
            readiness: liveReadiness,
            baselineCounts: liveBaselineCounts,
            options: optFlags,
          });
          if (livePreviewChecksum !== approval.previewChecksum) {
            throw new DomainError(
              "CONFLICT",
              "Abortado dentro do lock: estado do banco ou contagens divergem do previewChecksum aprovado no preflight.",
            );
          }
        },
      },
    });

    const output: ProdCliExecutionOutput = {
      mode: "production_apply",
      wroteToDatabase: !applied.alreadyApplied,
      target,
      approval,
      report: applied.report,
      batchId: applied.batchId,
      alreadyApplied: applied.alreadyApplied,
      executionPath: applied.executionPath,
      executionCounts: applied.executionCounts,
      backupReceipt,
    };

    if (args.outputReportPath) {
      await mkdir(path.dirname(path.resolve(args.outputReportPath)), {
        recursive: true,
      });
      await writeFile(
        args.outputReportPath,
        `${JSON.stringify(output, null, 2)}\n`,
        { encoding: "utf8", mode: 0o600 },
      );
    }

    return {
      exitCode: 0,
      stdout: args.json
        ? JSON.stringify(output, null, 2)
        : formatProdReportHuman(output),
      output,
    };
  } finally {
    await pool.end();
  }
}

import { assertNoOperationalCutoverOverlap } from "./cutover-guard";
import crypto from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { and, desc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { z } from "zod";
import * as schema from "@/db/schema";
import {
  commandItems,
  commands,
  commissionEntries,
  customerProfiles,
  fiscalDocuments,
  fiscalJobs,
  ledgerEntries,
  legacyEntityMappings,
  legacyFiscalDocuments,
  legacyMigrationBatches,
  locationCommandCounters,
  locations,
  organizations,
  receivables,
  stockMovements,
} from "@/db/schema";
import { isLocalDatabaseUrl } from "@/lib/db-url";
import { DomainError } from "@/lib/errors";
import { DEMO_ORGANIZATION_SLUGS } from "@/modules/migration-05a/constants";
import {
  executeApplyHistory05B,
  executeApplyRound2,
  executeRollback05B,
  loadBaselineCountsFor05B,
  loadExistingTenantIdsFor05B,
  type BaselineCounts05B,
  type DbOrTx05B,
} from "./engine-db";
import { analyzeHistory05BFromDisk } from "./parser-05b";
import { analyzeRound2FromDisk } from "./parser-r2";
import {
  DEFAULT_05B_TIMEZONE,
  MIGRATION_05B_PARSER_VERSION,
  MIGRATION_05B_SOURCE_SYSTEM,
  type Analyzed05BPlan,
  type AnalyzedRound2Plan,
  type ApplyHistory05BResult,
  type ApplyRound2Result,
  type ExistingTenantIdsFor05B,
  type History05BAggregatedSummary,
  type LegacyPaymentMethodKey,
  type Rollback05BResult,
  type Round2AggregatedSummary,
} from "./types";

export const PROD_05B_APPROVAL_SCHEMA_VERSION = "05b-prod-approval-v1" as const;
const MAX_APPROVAL_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_BACKUP_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Prod05BMode =
  | "preflight"
  | "production_apply"
  | "reconcile"
  | "production_rollback";

export type Prod05BWave = "r2" | "05b";

export type ParsedProd05BCliArgs = {
  help: boolean;
  mode: Prod05BMode;
  wave: Prod05BWave | null;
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
  expectZeroNewPeople: boolean;
  customersRemovedPath: string | null;
  professionalsRemovedPath: string | null;
  productsCatalogPath: string | null;
  productsStockXlsxPath: string | null;
  comandasRootDir: string | null;
  months: string[] | null;
  batchId: string | null;
  rollbackReason: string | null;
};

export type VerifiedProd05BTargetInfo = {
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

export type ExpectedOperationsR2 = {
  customersRemovedToCreate: number;
  customersRemovedToReuse: number;
  professionalsRemovedToCreate: number;
  professionalsRemovedToReuse: number;
  servicesRemovedToCreate: number;
  servicesToReuse: number;
  productsOfficialToCreate: number;
  productsRemovedToCreate: number;
  productsToReuse: number;
  paymentMethodsToCreate: number;
  paymentMethodsToReuse: number;
};

export type ExpectedOperations05B = {
  commandsToCreate: number;
  commandsCustomerToCreate: number;
  commandsProfessionalConsumptionToCreate: number;
  commandsExcludedOpen: number;
  commandsAlreadyExisting: number;
  commandItemsToCreate: number;
  commandPaymentsToCreate: number;
  commissionEntriesSettledToCreate: number;
  commissionEntriesPendingReconciliationToCreate: number;
  commissionEntriesStagedUnmatched: number;
  legacyFiscalDocumentsToCreate: number;
  commissionsDueCentsExpected: number;
  missingPrerequisites: {
    missingCustomerIds: number;
    missingConsumerProfessionalIds: number;
    missingItemProfessionalIds: number;
    missingServiceIds: number;
    missingProductIds: number;
    missingPaymentMethodKeys: string[];
  };
};

const baselineCountsSchema = z.object({
  persons: z.number().int().min(0),
  customersActive: z.number().int().min(0),
  customersInactive: z.number().int().min(0),
  professionalsActive: z.number().int().min(0),
  professionalsInactive: z.number().int().min(0),
  servicesActive: z.number().int().min(0),
  servicesInactive: z.number().int().min(0),
  productsActive: z.number().int().min(0),
  productsInactive: z.number().int().min(0),
  paymentMethods: z.number().int().min(0),
  commandsCustomer: z.number().int().min(0),
  commandsProfessionalConsumption: z.number().int().min(0),
  commandItems: z.number().int().min(0),
  commandPayments: z.number().int().min(0),
  commissionEntriesSettled: z.number().int().min(0),
  commissionEntriesPendingReconciliation: z.number().int().min(0),
  commissionEntriesDueCentsSum: z.number().int().min(0),
  legacyFiscalDocuments: z.number().int().min(0),
  activeMappings: z.number().int().min(0),
  fiscalDocuments: z.number().int().min(0),
  fiscalJobs: z.number().int().min(0),
  stockMovements: z.number().int().min(0),
  cashSessions: z.number().int().min(0),
  ledgerEntries: z.number().int().min(0),
  receivables: z.number().int().min(0),
  commissionPayouts: z.number().int().min(0),
  invitations: z.number().int().min(0),
});

const expectedOpsR2Schema = z.object({
  customersRemovedToCreate: z.number().int().min(0),
  customersRemovedToReuse: z.number().int().min(0),
  professionalsRemovedToCreate: z.number().int().min(0),
  professionalsRemovedToReuse: z.number().int().min(0),
  servicesRemovedToCreate: z.number().int().min(0),
  servicesToReuse: z.number().int().min(0),
  productsOfficialToCreate: z.number().int().min(0),
  productsRemovedToCreate: z.number().int().min(0),
  productsToReuse: z.number().int().min(0),
  paymentMethodsToCreate: z.number().int().min(0),
  paymentMethodsToReuse: z.number().int().min(0),
});

const expectedOps05BSchema = z.object({
  commandsToCreate: z.number().int().min(0),
  commandsCustomerToCreate: z.number().int().min(0),
  commandsProfessionalConsumptionToCreate: z.number().int().min(0),
  commandsExcludedOpen: z.number().int().min(0),
  commandsAlreadyExisting: z.number().int().min(0),
  commandItemsToCreate: z.number().int().min(0),
  commandPaymentsToCreate: z.number().int().min(0),
  commissionEntriesSettledToCreate: z.number().int().min(0),
  commissionEntriesPendingReconciliationToCreate: z.number().int().min(0),
  commissionEntriesStagedUnmatched: z.number().int().min(0),
  legacyFiscalDocumentsToCreate: z.number().int().min(0),
  commissionsDueCentsExpected: z.number().int().min(0),
  missingPrerequisites: z.object({
    missingCustomerIds: z.number().int().min(0),
    missingConsumerProfessionalIds: z.number().int().min(0),
    missingItemProfessionalIds: z.number().int().min(0),
    missingServiceIds: z.number().int().min(0),
    missingProductIds: z.number().int().min(0),
    missingPaymentMethodKeys: z.array(z.string()),
  }),
});

export const prod05BApprovalArtifactSchema = z.object({
  schemaVersion: z.literal(PROD_05B_APPROVAL_SCHEMA_VERSION),
  parserVersion: z.string().min(1),
  sourceSystem: z.literal(MIGRATION_05B_SOURCE_SYSTEM),
  approvalId: z.string().uuid(),
  generatedAtUtc: z.string().datetime(),
  wave: z.enum(["r2", "05b"]),
  batchKind: z.enum(["base_05a_r2", "history_05b"]),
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
  manifestChecksum: z.string().regex(SHA256_HEX_RE),
  previewChecksum: z.string().regex(SHA256_HEX_RE),
  options: z.object({
    expectZeroNewPeople: z.boolean(),
    includeOpen: z.literal(false),
    includeDeniedFiscal: z.literal(false),
    months: z.array(z.string()).nullable(),
  }),
  readyForProductionApply: z.boolean(),
  isIdempotentRetry: z.boolean(),
  alreadyAppliedBatchId: z.string().uuid().nullable(),
  blockingReasons: z.array(z.string()),
  baselineCounts: baselineCountsSchema,
  expectedOperationsR2: expectedOpsR2Schema.nullable(),
  expectedOperations05B: expectedOps05BSchema.nullable(),
  reconciliationSnapshot: z
    .object({
      customerClosedNetTotalCents: z.number().int().min(0),
      professionalClosedNetTotalCents: z.number().int().min(0),
      paymentsGrossTotalCents: z.number().int().min(0),
      commissionsTotalCents: z.number().int().min(0),
      commissionsPaidTotalCents: z.number().int().min(0),
      commissionsPendingReconciliationTotalCents: z.number().int().min(0),
      commissionsDueCentsExpected: z.literal(0),
    })
    .nullable(),
});

export type Prod05BApprovalArtifact = z.infer<
  typeof prod05BApprovalArtifactSchema
>;

export type Prod05BReconcileReport = {
  ok: boolean;
  anomalies: string[];
  counts: BaselineCounts05B;
  invariants: {
    legacyPendingWithNonZeroDueOrPayout: number;
    legacyCommissionsWithDueCents: number;
    legacyOpenCommandsCount: number;
    proConsumptionWithCustomerCount: number;
    fiscalDocsLinkedToLegacyCommands: number;
    fiscalJobsLinkedToLegacyCommands: number;
    ledgerEntriesLinkedToLegacyCommands: number;
    receivablesLinkedToLegacyCommands: number;
    stockMovementsLinkedToLegacyCommands: number;
    commandCounterLastNumber: number;
    maxCommandNumber: number;
    commandCounterConsistent: boolean;
  };
  appliedBatches: Array<{
    batchId: string;
    batchKind: string;
    status: string;
    manifestChecksum: string;
    appliedAt: string | null;
  }>;
  verifiedBatchMatch: boolean | null;
};

export type Prod05BCliExecutionOutput = {
  mode: Prod05BMode;
  wave: Prod05BWave | null;
  wroteToDatabase: boolean;
  target: VerifiedProd05BTargetInfo;
  approval?: Prod05BApprovalArtifact;
  round2Summary?: Round2AggregatedSummary;
  round2Result?: ApplyRound2Result;
  historySummary?: History05BAggregatedSummary;
  historyResult?: ApplyHistory05BResult;
  postApplyCounts?: BaselineCounts05B;
  backupReceipt?: {
    backupRef: string;
    backupVerifiedAt: string;
    backupSha256: string | null;
  };
  reconcile?: Prod05BReconcileReport;
  rollback?: Rollback05BResult;
};

/**
 * Opções internas EXCLUSIVAS para testes automatizados em PG local descartável.
 * NUNCA expostas como flags de CLI.
 */
export type Prod05BInternalTestOptions = {
  _testOnlyAllowLocalNonTls?: boolean;
  _testNow?: Date;
  _testInjectFailureAfterTableR2?: "products" | "services";
  _testInjectFailureAfterTable05B?: "commands" | "command_items";
};

export const PROD_05B_CLI_USAGE_TEXT = `
Ki Beleza — Executor Operacional Seguro 05B (Produção — Fail-Closed)
Modo padrão: preflight somente leitura (ZERO escrita; saída 100% agregada, sem PII).
A CLI local (npm run migrate:05b) permanece travada em localhost/127.0.0.1.

MODO 1 — PREFLIGHT SOMENTE LEITURA (--wave r2 | --wave 05b):
  DATABASE_URL="<endpoint_direto_com_sslmode_verify_full>" \\
  npm run migrate:05b:prod -- \\
    --wave r2|05b \\
    --org <slug> --location <slug> \\
    --expected-org-id <uuid> --expected-location-id <uuid> \\
    --expected-db-host <host> --expected-db-name <db> \\
    [--expected-neon-project-id <id>] \\
    [--expect-zero-new-people] \\
    [--customers-removed <path> --professionals-removed <path>] \\
    [--products-catalog <path> --products-stock <path>] \\
    --comandas-dir <dir> \\
    [--output-approval <path.json>] [--output-report <path.json>] [--json]

MODO 2 — APLICAÇÃO REAL EM PRODUÇÃO (aprovação + backup verificado + hashes + lock TOCTOU):
  DATABASE_URL="<endpoint_direto_com_sslmode_verify_full>" \\
  npm run migrate:05b:prod -- \\
    --wave r2|05b \\
    --execute-production-apply --confirm-production-write \\
    --org <slug> --location <slug> \\
    --expected-org-id <uuid> --expected-location-id <uuid> \\
    --expected-db-host <host> --expected-db-name <db> \\
    [--expected-neon-project-id <id>] \\
    --approval-file <path.json> \\
    --expected-target-fingerprint <sha256> \\
    --expected-manifest-checksum <sha256> \\
    --expected-preview-checksum <sha256> \\
    --backup-ref <ref> --backup-verified-at <iso8601-utc> \\
    [--backup-file <arquivo.dump> --backup-sha256 <sha256>] \\
    [mesmos arquivos e opções do preflight]

MODO 3 — RECONCILIAÇÃO SOMENTE LEITURA:
  DATABASE_URL="<endpoint_direto_com_sslmode_verify_full>" \\
  npm run migrate:05b:prod -- \\
    --reconcile \\
    --org <slug> --location <slug> \\
    --expected-org-id <uuid> --expected-location-id <uuid> \\
    --expected-db-host <host> --expected-db-name <db> \\
    [--expected-neon-project-id <id>] \\
    [--batch-id <uuid>] [--approval-file <path.json>] [--json]

MODO 4 — ROLLBACK CIRÚRGICO AUDITÁVEL:
  DATABASE_URL="<endpoint_direto_com_sslmode_verify_full>" \\
  npm run migrate:05b:prod -- \\
    --execute-production-rollback --confirm-production-rollback \\
    --org <slug> --location <slug> \\
    --expected-org-id <uuid> --expected-location-id <uuid> \\
    --expected-db-host <host> --expected-db-name <db> \\
    --expected-target-fingerprint <sha256> \\
    --batch-id <uuid> --reason "<motivo detalhado (mín. 10 caracteres)>"

REGRAS FAIL-CLOSED:
  - DATABASE_URL somente via ambiente (--database-url proibida).
  - TLS obrigatório com sslmode=verify-full + rejectUnauthorized=true + verificação de host.
  - Exige migração 0018 aplicada no banco alvo.
  - 38 comandas abertas permanecem fora (--include-open proibida em produção).
  - Comissões Pago=0 entram como legacy_pending_reconciliation com due_cents=0 (promoção não exposta).
  - Zero NF emitida/enfileirada, zero caixa, zero estoque, zero convites.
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
  return crypto.createHash("sha256").update(JSON.stringify(obj)).digest("hex");
}

function assertValidUuid(value: string, label: string): string {
  const trimmed = value.trim().toLowerCase();
  if (!UUID_RE.test(trimmed)) {
    throw new DomainError("VALIDATION_ERROR", `${label} deve ser um UUID válido.`);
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

export function parseProd05BCliArgs(
  argv: readonly string[],
): ParsedProd05BCliArgs {
  const args: ParsedProd05BCliArgs = {
    help: false,
    mode: "preflight",
    wave: null,
    orgSlug: "",
    locationSlug: "",
    expectedOrgId: "",
    expectedLocationId: "",
    expectedDbHost: "",
    expectedDbName: "",
    expectedNeonProjectId: null,
    timezone: DEFAULT_05B_TIMEZONE,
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
    expectZeroNewPeople: false,
    customersRemovedPath: null,
    professionalsRemovedPath: null,
    productsCatalogPath: null,
    productsStockXlsxPath: null,
    comandasRootDir: null,
    months: null,
    batchId: null,
    rollbackReason: null,
  };

  let wantApply = false;
  let wantRollback = false;
  let wantReconcile = false;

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
      case "--allow-demo-org":
      case "--include-open":
      case "--include-denied-fiscal":
      case "--approve-updates":
      case "--promote-commissions":
      case "--cutoff-date":
        throw new DomainError(
          "VALIDATION_ERROR",
          `A flag ${token} é proibida no executor de produção 05B (comandas abertas ficam fora, NFs negadas ficam fora e comissões Pago=0 não são quitadas automaticamente).`,
        );
      case "--wave": {
        const val = requireNextValue(argv, i, token).trim().toLowerCase();
        if (val !== "r2" && val !== "05b") {
          throw new DomainError(
            "VALIDATION_ERROR",
            `Valor inválido para --wave: "${val}". Use "r2" ou "05b".`,
          );
        }
        args.wave = val;
        i += 1;
        break;
      }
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
      case "--reconcile":
        wantReconcile = true;
        break;
      case "--expect-zero-new-people":
        args.expectZeroNewPeople = true;
        break;
      case "--customers-removed":
        args.customersRemovedPath = requireNextValue(argv, i, token);
        i += 1;
        break;
      case "--professionals-removed":
        args.professionalsRemovedPath = requireNextValue(argv, i, token);
        i += 1;
        break;
      case "--products-catalog":
        args.productsCatalogPath = requireNextValue(argv, i, token);
        i += 1;
        break;
      case "--products-stock":
        args.productsStockXlsxPath = requireNextValue(argv, i, token);
        i += 1;
        break;
      case "--comandas-dir":
        args.comandasRootDir = requireNextValue(argv, i, token);
        i += 1;
        break;
      case "--months":
        args.months = requireNextValue(argv, i, token)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        i += 1;
        break;
      case "--batch-id":
        args.batchId = assertValidUuid(
          requireNextValue(argv, i, token),
          "--batch-id",
        );
        i += 1;
        break;
      case "--reason":
        args.rollbackReason = requireNextValue(argv, i, token).trim();
        i += 1;
        break;
      default:
        throw new DomainError(
          "VALIDATION_ERROR",
          `Argumento não reconhecido no executor de produção 05B: ${token}`,
        );
    }
  }

  const modeFlagsCount = [wantApply, wantRollback, wantReconcile].filter(
    Boolean,
  ).length;
  if (modeFlagsCount > 1) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Escolha apenas um modo por execução: preflight (padrão), --execute-production-apply, --reconcile ou --execute-production-rollback.",
    );
  }

  if (wantApply) {
    args.mode = "production_apply";
  } else if (wantRollback) {
    args.mode = "production_rollback";
  } else if (wantReconcile) {
    args.mode = "reconcile";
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
      "O executor de produção 05B recusa organizações de demonstração.",
    );
  }

  if (!args.expectedDbHost || !args.expectedDbName) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Identificação explícita do banco alvo obrigatória: informe --expected-db-host e --expected-db-name.",
    );
  }

  if (args.mode === "preflight" || args.mode === "production_apply") {
    if (!args.wave) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Informe explicitamente a onda com --wave r2 ou --wave 05b.",
      );
    }
    if (args.wave === "05b" && !args.comandasRootDir) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "A onda 05b exige --comandas-dir <diretorio>.",
      );
    }
    if (
      args.wave === "r2" &&
      !args.productsCatalogPath &&
      !args.comandasRootDir &&
      !args.customersRemovedPath &&
      !args.professionalsRemovedPath
    ) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "A onda r2 exige ao menos uma fonte de entrada (--products-catalog, --comandas-dir, --customers-removed ou --professionals-removed).",
      );
    }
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
      !args.batchId ||
      !args.expectedTargetFingerprint ||
      !args.rollbackReason ||
      args.rollbackReason.length < 10
    ) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Rollback em produção exige --batch-id, --expected-target-fingerprint e --reason com pelo menos 10 caracteres.",
      );
    }
  }

  return args;
}

/**
 * Valida a URL de produção com TLS verificado (`sslmode=verify-full` + `rejectUnauthorized: true`)
 * e confirmação explícita de hostname e nome do banco, sem vazar credenciais.
 */
export function parseAndAssertVerifiedProd05BDatabaseUrl(params: {
  databaseUrl: string;
  expectedDbHost: string;
  expectedDbName: string;
  internalTestOptions?: Prod05BInternalTestOptions;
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
      "DATABASE_URL não configurada no ambiente para o executor de produção 05B.",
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

  if (isLocalDatabaseUrl(raw)) {
    if (!params.internalTestOptions?._testOnlyAllowLocalNonTls) {
      throw new DomainError(
        "CONFLICT",
        "Bloqueado: o executor de produção 05B recusa PostgreSQL local (localhost/127.0.0.1). Para ensaios locais use npm run migrate:05b.",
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

export function compute05BTargetFingerprint(params: {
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

async function verifyTargetAnd0018Schema(params: {
  pool: Pool;
  db: ReturnType<typeof drizzle<typeof schema>>;
  args: ParsedProd05BCliArgs;
  dbHost: string;
  dbName: string;
}): Promise<VerifiedProd05BTargetInfo> {
  const { pool, db, args } = params;

  const dbCheck = await pool.query<{
    current_db: string;
    neon_project_id: string | null;
    neon_branch_id: string | null;
    batches_tbl: string | null;
    mappings_tbl: string | null;
    legacy_fiscal_tbl: string | null;
    cmd_kind_col: string | null;
    cmd_legacy_col: string | null;
    cmd_surcharge_col: string | null;
    comm_legacy_paid_col: string | null;
    migrations_cnt: number;
  }>(`
    SELECT
      current_database() AS current_db,
      current_setting('neon.project_id', true) AS neon_project_id,
      current_setting('neon.branch_id', true) AS neon_branch_id,
      to_regclass('public.legacy_migration_batches')::text AS batches_tbl,
      to_regclass('public.legacy_entity_mappings')::text AS mappings_tbl,
      to_regclass('public.legacy_fiscal_documents')::text AS legacy_fiscal_tbl,
      (
        SELECT column_name::text
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'commands'
          AND column_name = 'command_kind'
      ) AS cmd_kind_col,
      (
        SELECT column_name::text
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'commands'
          AND column_name = 'is_legacy_import'
      ) AS cmd_legacy_col,
      (
        SELECT column_name::text
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'commands'
          AND column_name = 'global_surcharge_cents'
      ) AS cmd_surcharge_col,
      (
        SELECT column_name::text
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'commission_entries'
          AND column_name = 'legacy_paid_flag'
      ) AS comm_legacy_paid_col,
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
    !info.legacy_fiscal_tbl ||
    !info.cmd_kind_col ||
    !info.cmd_legacy_col ||
    !info.cmd_surcharge_col ||
    !info.comm_legacy_paid_col
  ) {
    throw new DomainError(
      "CONFLICT",
      "Esquema do banco alvo incompleto: a migração 0018 (migracao_historico_comandas_05b) precisa estar aplicada antes do preflight/execução 05B.",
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

  const targetFingerprint = compute05BTargetFingerprint({
    dbHost: params.dbHost,
    dbName: params.dbName,
    neonProjectId: info.neon_project_id,
    organizationId: org.id,
    organizationSlug: org.slug,
    locationId: loc.id,
    locationSlug: loc.slug,
  });

  return {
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
      "--backup-verified-at deve ser um timestamp ISO-8601 válido (ex.: 2026-12-31T08:00:00Z).",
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

async function loadAndVerifyApproval05BFile(params: {
  approvalFilePath: string;
  wave: Prod05BWave;
  target: VerifiedProd05BTargetInfo;
  expectedTargetFingerprint: string;
  expectedManifestChecksum: string;
  expectedPreviewChecksum: string;
  options: {
    expectZeroNewPeople: boolean;
    months: string[] | null;
  };
  now: Date;
}): Promise<Prod05BApprovalArtifact> {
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

  const parsed = prod05BApprovalArtifactSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `Artefato de aprovação 05B inválido: ${parsed.error.issues[0]?.message ?? "formato inesperado."}`,
    );
  }

  const approval = parsed.data;
  if (!approval.readyForProductionApply) {
    throw new DomainError(
      "CONFLICT",
      `Artefato de aprovação 05B não está liberado para produção (bloqueios: ${approval.blockingReasons.join("; ")}).`,
    );
  }

  if (approval.wave !== params.wave) {
    throw new DomainError(
      "CONFLICT",
      `Onda em --approval-file (${approval.wave}) diverge de --wave (${params.wave}).`,
    );
  }

  const genDate = new Date(approval.generatedAtUtc);
  const ageMs = params.now.getTime() - genDate.getTime();
  if (ageMs < -MAX_FUTURE_CLOCK_SKEW_MS || ageMs > MAX_APPROVAL_AGE_MS) {
    throw new DomainError(
      "CONFLICT",
      "Artefato de aprovação 05B expirado (>24h) ou com data inválida. Execute novo preflight antes de aplicar.",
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

  const monthsEqual =
    JSON.stringify(approval.options.months) ===
    JSON.stringify(params.options.months);
  if (
    approval.options.expectZeroNewPeople !== params.options.expectZeroNewPeople ||
    !monthsEqual
  ) {
    throw new DomainError(
      "CONFLICT",
      "As opções da execução (--expect-zero-new-people / --months) divergem do artefato aprovado.",
    );
  }

  return approval;
}

async function computeExpectedOperationsR2(params: {
  tx: DbOrTx05B;
  organizationId: string;
  plan: AnalyzedRound2Plan;
  loaded: ExistingTenantIdsFor05B;
}): Promise<ExpectedOperationsR2> {
  const { tx, organizationId, plan, loaded } = params;

  const extCustRows = await tx
    .select({ legacyExternalId: customerProfiles.legacyExternalId })
    .from(customerProfiles)
    .where(
      and(
        eq(customerProfiles.organizationId, organizationId),
        isNotNull(customerProfiles.legacyExternalId),
      ),
    );
  const existingExtIds = new Set(
    extCustRows
      .map((r) => r.legacyExternalId)
      .filter((v): v is string => Boolean(v)),
  );

  let customersRemovedToCreate = 0;
  let customersRemovedToReuse = 0;
  for (const c of plan.customersRemoved) {
    if (
      loaded.customerByLegacyId.has(c.legacyId) ||
      existingExtIds.has(c.legacyId)
    ) {
      customersRemovedToReuse += 1;
    } else {
      customersRemovedToCreate += 1;
    }
  }

  let professionalsRemovedToCreate = 0;
  let professionalsRemovedToReuse = 0;
  for (const p of plan.professionalsRemoved) {
    if (loaded.professionalByLegacyId.has(p.legacyId)) {
      professionalsRemovedToReuse += 1;
    } else {
      professionalsRemovedToCreate += 1;
    }
  }

  let servicesRemovedToCreate = 0;
  let servicesToReuse = 0;
  for (const s of plan.servicesRemoved) {
    if (loaded.serviceByLegacyId.has(s.legacyId)) servicesToReuse += 1;
    else servicesRemovedToCreate += 1;
  }

  let productsOfficialToCreate = 0;
  let productsRemovedToCreate = 0;
  let productsToReuse = 0;
  for (const prod of plan.products) {
    if (loaded.productByLegacyId.has(prod.legacyId)) {
      productsToReuse += 1;
    } else if (prod.sourceDataset === "products_catalog") {
      productsOfficialToCreate += 1;
    } else {
      productsRemovedToCreate += 1;
    }
  }

  let paymentMethodsToCreate = 0;
  let paymentMethodsToReuse = 0;
  for (const spec of plan.paymentMethods) {
    if (loaded.paymentMethodByKey.has(spec.legacyKey)) {
      paymentMethodsToReuse += 1;
    } else {
      paymentMethodsToCreate += 1;
    }
  }

  return {
    customersRemovedToCreate,
    customersRemovedToReuse,
    professionalsRemovedToCreate,
    professionalsRemovedToReuse,
    servicesRemovedToCreate,
    servicesToReuse,
    productsOfficialToCreate,
    productsRemovedToCreate,
    productsToReuse,
    paymentMethodsToCreate,
    paymentMethodsToReuse,
  };
}

async function computeExpectedOperations05B(params: {
  tx: DbOrTx05B;
  organizationId: string;
  plan: Analyzed05BPlan;
  loaded: ExistingTenantIdsFor05B;
}): Promise<ExpectedOperations05B> {
  const { tx, organizationId, plan, loaded } = params;
  await assertNoOperationalCutoverOverlap(tx,organizationId,plan);

  const existingCmdRows = await tx
    .select({ legacyCommandCode: commands.legacyCommandCode })
    .from(commands)
    .where(
      and(
        eq(commands.organizationId, organizationId),
        isNotNull(commands.legacyCommandCode),
      ),
    );
  const existingCmdCodes = new Set(
    existingCmdRows
      .map((r) => r.legacyCommandCode)
      .filter((v): v is string => Boolean(v)),
  );

  const existingMappings = await tx
    .select({
      entityType: legacyEntityMappings.entityType,
      legacyId: legacyEntityMappings.legacyId,
    })
    .from(legacyEntityMappings)
    .where(
      and(
        eq(legacyEntityMappings.organizationId, organizationId),
        eq(legacyEntityMappings.sourceSystem, MIGRATION_05B_SOURCE_SYSTEM),
        ne(legacyEntityMappings.resolutionStatus, "rolled_back"),
        inArray(legacyEntityMappings.entityType, [
          "command_item",
          "command_payment",
          "commission_entry",
          "legacy_fiscal_document",
        ]),
      ),
    );

  const existingItemIds = new Set<string>();
  const existingPayKeys = new Set<string>();
  const existingCommKeys = new Set<string>();
  const existingFiscalKeys = new Set<string>();
  for (const m of existingMappings) {
    if (m.entityType === "command_item") existingItemIds.add(m.legacyId);
    else if (m.entityType === "command_payment") existingPayKeys.add(m.legacyId);
    else if (m.entityType === "commission_entry") existingCommKeys.add(m.legacyId);
    else if (m.entityType === "legacy_fiscal_document") {
      existingFiscalKeys.add(m.legacyId);
    }
  }

  const existingFiscalRows = await tx
    .select({ legacyDocumentKey: legacyFiscalDocuments.legacyDocumentKey })
    .from(legacyFiscalDocuments)
    .where(
      and(
        eq(legacyFiscalDocuments.organizationId, organizationId),
        eq(legacyFiscalDocuments.sourceSystem, MIGRATION_05B_SOURCE_SYSTEM),
      ),
    );
  for (const r of existingFiscalRows) {
    existingFiscalKeys.add(r.legacyDocumentKey);
  }

  const missingCustomerIds = new Set<string>();
  const missingConsumerProfIds = new Set<string>();
  const missingItemProfIds = new Set<string>();
  const missingServiceIds = new Set<string>();
  const missingProductIds = new Set<string>();
  const missingPaymentMethodKeys = new Set<LegacyPaymentMethodKey>();

  const newCommands = plan.commands.filter(
    (c) => !existingCmdCodes.has(c.legacyCommandCode),
  );
  const includedCodes = new Set(plan.commands.map((c) => c.legacyCommandCode));
  const plannedNewItemIds = new Set<string>();

  let commandsCustomerToCreate = 0;
  let commandsProfessionalConsumptionToCreate = 0;
  let commandItemsToCreate = 0;

  for (const c of newCommands) {
    if (c.commandKind === "customer") {
      commandsCustomerToCreate += 1;
      if (c.legacyCustomerId && !loaded.customerByLegacyId.has(c.legacyCustomerId)) {
        missingCustomerIds.add(c.legacyCustomerId);
      }
    } else {
      commandsProfessionalConsumptionToCreate += 1;
      if (
        !c.legacyConsumerProfessionalId ||
        !loaded.professionalByLegacyId.has(c.legacyConsumerProfessionalId)
      ) {
        missingConsumerProfIds.add(c.legacyConsumerProfessionalId ?? "empty");
      }
    }

    for (const it of c.items) {
      if (!existingItemIds.has(it.legacyItemId)) {
        commandItemsToCreate += 1;
        plannedNewItemIds.add(it.legacyItemId);
      }
      if (it.itemType === "service") {
        if (!loaded.serviceByLegacyId.has(it.legacyServiceOrProductId)) {
          missingServiceIds.add(it.legacyServiceOrProductId);
        }
        if (
          !it.legacyProfessionalId ||
          !loaded.professionalByLegacyId.has(it.legacyProfessionalId)
        ) {
          missingItemProfIds.add(it.legacyProfessionalId ?? "empty");
        }
      } else {
        if (!loaded.productByLegacyId.has(it.legacyServiceOrProductId)) {
          missingProductIds.add(it.legacyServiceOrProductId);
        }
        if (
          it.legacyProfessionalId &&
          !loaded.professionalByLegacyId.has(it.legacyProfessionalId)
        ) {
          missingItemProfIds.add(it.legacyProfessionalId);
        }
      }
    }
  }

  let commandPaymentsToCreate = 0;
  for (const pay of plan.payments) {
    if (
      !includedCodes.has(pay.legacyCommandCode) &&
      !existingCmdCodes.has(pay.legacyCommandCode)
    ) {
      continue;
    }
    if (!loaded.paymentMethodByKey.has(pay.paymentMethodKey)) {
      missingPaymentMethodKeys.add(pay.paymentMethodKey);
    }
    if (!existingPayKeys.has(pay.legacyPaymentKey)) {
      commandPaymentsToCreate += 1;
    }
  }

  let commissionEntriesSettledToCreate = 0;
  let commissionEntriesPendingReconciliationToCreate = 0;
  let commissionEntriesStagedUnmatched = 0;
  const usedItems = new Set<string>();

  for (const comm of plan.commissions) {
    if (existingCommKeys.has(comm.legacyCommissionKey)) continue;
    if (
      !includedCodes.has(comm.legacyCommandCode) &&
      !existingCmdCodes.has(comm.legacyCommandCode)
    ) {
      continue;
    }
    const itemId = comm.matchedLegacyItemId;
    const itemExists =
      itemId !== null &&
      (plannedNewItemIds.has(itemId) || existingItemIds.has(itemId));
    if (!itemId || !itemExists || usedItems.has(itemId)) {
      commissionEntriesStagedUnmatched += 1;
      continue;
    }
    usedItems.add(itemId);
    if (comm.targetStatus === "settled") {
      commissionEntriesSettledToCreate += 1;
    } else {
      commissionEntriesPendingReconciliationToCreate += 1;
    }
  }

  let legacyFiscalDocumentsToCreate = 0;
  for (const fdoc of plan.fiscalDocuments) {
    if (!existingFiscalKeys.has(fdoc.legacyDocumentKey)) {
      legacyFiscalDocumentsToCreate += 1;
    }
  }

  return {
    commandsToCreate: newCommands.length,
    commandsCustomerToCreate,
    commandsProfessionalConsumptionToCreate,
    commandsExcludedOpen: plan.summary.totals.commandsExcludedOpen,
    commandsAlreadyExisting: plan.commands.length - newCommands.length,
    commandItemsToCreate,
    commandPaymentsToCreate,
    commissionEntriesSettledToCreate,
    commissionEntriesPendingReconciliationToCreate,
    commissionEntriesStagedUnmatched,
    legacyFiscalDocumentsToCreate,
    commissionsDueCentsExpected: 0,
    missingPrerequisites: {
      missingCustomerIds: missingCustomerIds.size,
      missingConsumerProfessionalIds: missingConsumerProfIds.size,
      missingItemProfessionalIds: missingItemProfIds.size,
      missingServiceIds: missingServiceIds.size,
      missingProductIds: missingProductIds.size,
      missingPaymentMethodKeys: [...missingPaymentMethodKeys].sort(),
    },
  };
}

function evaluateReadinessR2(params: {
  expectedOps: ExpectedOperationsR2;
  expectZeroNewPeople: boolean;
  alreadyAppliedBatchId: string | null;
}): {
  readyForProductionApply: boolean;
  isIdempotentRetry: boolean;
  blockingReasons: string[];
} {
  const blockingReasons: string[] = [];
  if (params.alreadyAppliedBatchId) {
    return {
      readyForProductionApply: true,
      isIdempotentRetry: true,
      blockingReasons,
    };
  }
  if (
    params.expectZeroNewPeople &&
    (params.expectedOps.customersRemovedToCreate > 0 ||
      params.expectedOps.professionalsRemovedToCreate > 0)
  ) {
    blockingReasons.push(
      `--expect-zero-new-people ativo, porém R2 criaria novas pessoas inativas (clientes=${params.expectedOps.customersRemovedToCreate}, profissionais=${params.expectedOps.professionalsRemovedToCreate}). Confirme se as 52 pessoas inativas da 05A já estão mapeadas.`,
    );
  }
  return {
    readyForProductionApply: blockingReasons.length === 0,
    isIdempotentRetry: false,
    blockingReasons,
  };
}

function evaluateReadiness05B(params: {
  plan: Analyzed05BPlan;
  expectedOps: ExpectedOperations05B;
  alreadyAppliedBatchId: string | null;
}): {
  readyForProductionApply: boolean;
  isIdempotentRetry: boolean;
  blockingReasons: string[];
} {
  const blockingReasons: string[] = [];
  const t = params.plan.summary.totals;
  const m = params.expectedOps.missingPrerequisites;

  if (params.plan.summary.includeOpen) {
    blockingReasons.push(
      "Importação de comandas com status Aberta é proibida em produção 05B.",
    );
  }
  if (t.customerOpenIncluded > 0 || t.professionalOpenIncluded > 0) {
    blockingReasons.push(
      `Comandas abertas detectadas no lote (${t.customerOpenIncluded + t.professionalOpenIncluded}).`,
    );
  }
  if (params.alreadyAppliedBatchId) {
    return {
      readyForProductionApply: blockingReasons.length === 0,
      isIdempotentRetry: true,
      blockingReasons,
    };
  }
  if (params.plan.commands.length === 0) {
    blockingReasons.push("Nenhuma comanda histórica encontrada para importação.");
  }
  if (
    m.missingCustomerIds > 0 ||
    m.missingConsumerProfessionalIds > 0 ||
    m.missingItemProfessionalIds > 0 ||
    m.missingServiceIds > 0 ||
    m.missingProductIds > 0 ||
    m.missingPaymentMethodKeys.length > 0
  ) {
    blockingReasons.push(
      `Pré-requisitos ausentes no banco alvo (execute 05A + 05A-R2 antes): ` +
        `clientes=${m.missingCustomerIds}, prof_consumo=${m.missingConsumerProfessionalIds}, ` +
        `prof_itens=${m.missingItemProfessionalIds}, servicos=${m.missingServiceIds}, ` +
        `produtos=${m.missingProductIds}, meios_pag=[${m.missingPaymentMethodKeys.join(",")}].`,
    );
  }
  if (t.paymentsOrphanCount > 0) {
    blockingReasons.push(
      `Existem ${t.paymentsOrphanCount} pagamento(s) órfão(s) sem comanda correspondente.`,
    );
  }
  if (t.commissionsOrphanCommandCount > 0) {
    blockingReasons.push(
      `Existem ${t.commissionsOrphanCommandCount} comissão(ões) órfã(s) sem comanda correspondente.`,
    );
  }
  if (t.fiscalOrphanCommandCount > 0) {
    blockingReasons.push(
      `Existem ${t.fiscalOrphanCommandCount} documento(s) fiscal(is) legado(s) órfão(s) sem comanda correspondente.`,
    );
  }
  if (params.expectedOps.commissionsDueCentsExpected !== 0) {
    blockingReasons.push(
      "Saldo devido de comissões legadas deve ser estritamente zero na importação 05B.",
    );
  }

  return {
    readyForProductionApply: blockingReasons.length === 0,
    isIdempotentRetry: false,
    blockingReasons,
  };
}

function computePreviewChecksum05B(params: {
  targetFingerprint: string;
  wave: Prod05BWave;
  batchKind: "base_05a_r2" | "history_05b";
  manifestChecksum: string;
  baselineCounts: BaselineCounts05B;
  expectedOperationsR2: ExpectedOperationsR2 | null;
  expectedOperations05B: ExpectedOperations05B | null;
  reconciliationSnapshot: Prod05BApprovalArtifact["reconciliationSnapshot"];
  options: Prod05BApprovalArtifact["options"];
  isIdempotentRetry: boolean;
}): string {
  return sha256Canonical({
    schemaVersion: PROD_05B_APPROVAL_SCHEMA_VERSION,
    targetFingerprint: params.targetFingerprint,
    wave: params.wave,
    batchKind: params.batchKind,
    manifestChecksum: params.manifestChecksum,
    baselineCounts: params.baselineCounts,
    expectedOperationsR2: params.expectedOperationsR2,
    expectedOperations05B: params.expectedOperations05B,
    reconciliationSnapshot: params.reconciliationSnapshot,
    options: params.options,
    isIdempotentRetry: params.isIdempotentRetry,
  });
}

function assertZeroOperationalSideEffects(
  pre: BaselineCounts05B,
  post: BaselineCounts05B,
  waveLabel: string,
): void {
  const checks: Array<[keyof BaselineCounts05B, string]> = [
    ["fiscalDocuments", "fiscal_documents"],
    ["fiscalJobs", "fiscal_jobs"],
    ["stockMovements", "stock_movements"],
    ["cashSessions", "cash_sessions"],
    ["ledgerEntries", "ledger_entries"],
    ["receivables", "receivables"],
    ["commissionPayouts", "commission_payouts"],
    ["invitations", "invitations"],
    ["commissionEntriesDueCentsSum", "commission_entries.due_cents"],
  ];

  const violations: string[] = [];
  for (const [key, label] of checks) {
    if (post[key] !== pre[key]) {
      violations.push(`${label}: antes=${pre[key]}, depois=${post[key]}`);
    }
  }
  if (violations.length > 0) {
    throw new DomainError(
      "CONFLICT",
      `Abortado na reconciliação pós-escrita (${waveLabel}): efeito colateral inesperado detectado (${violations.join("; ")}). Transação revertida.`,
    );
  }
}

async function runReadOnlyReconcile(params: {
  db: ReturnType<typeof drizzle<typeof schema>>;
  target: VerifiedProd05BTargetInfo;
  batchId: string | null;
  approvalFilePath: string | null;
}): Promise<Prod05BReconcileReport> {
  const { db, target } = params;
  let approval: Prod05BApprovalArtifact | null = null;
  if (params.approvalFilePath) {
    const raw = await readFile(params.approvalFilePath, "utf8");
    const parsed = prod05BApprovalArtifactSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Arquivo --approval-file inválido para reconciliação.",
      );
    }
    approval = parsed.data;
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`SET TRANSACTION READ ONLY`);
    const counts = await loadBaselineCountsFor05B(
      tx,
      target.organizationId,
      target.locationId,
    );

    const countOne = async (q: Promise<Array<{ cnt: number }>>) => {
      const [row] = await q;
      return Number(row?.cnt ?? 0);
    };

    const legacyPendingWithNonZeroDueOrPayout = await countOne(
      tx
        .select({ cnt: sql<number>`count(*)::int` })
        .from(commissionEntries)
        .where(
          and(
            eq(commissionEntries.organizationId, target.organizationId),
            eq(commissionEntries.locationId, target.locationId),
            eq(commissionEntries.status, "legacy_pending_reconciliation"),
            sql`(${commissionEntries.dueCents} <> 0 OR ${commissionEntries.forecastCents} <> 0 OR ${commissionEntries.payoutId} IS NOT NULL)`,
          ),
        ),
    );

    const legacyCommissionsWithDueCents = await countOne(
      tx
        .select({ cnt: sql<number>`count(*)::int` })
        .from(commissionEntries)
        .where(
          and(
            eq(commissionEntries.organizationId, target.organizationId),
            eq(commissionEntries.locationId, target.locationId),
            eq(commissionEntries.isLegacyImport, true),
            sql`${commissionEntries.dueCents} <> 0`,
          ),
        ),
    );

    const legacyOpenCommandsCount = await countOne(
      tx
        .select({ cnt: sql<number>`count(*)::int` })
        .from(commands)
        .where(
          and(
            eq(commands.organizationId, target.organizationId),
            eq(commands.locationId, target.locationId),
            eq(commands.isLegacyImport, true),
            eq(commands.status, "open"),
          ),
        ),
    );

    const proConsumptionWithCustomerCount = await countOne(
      tx
        .select({ cnt: sql<number>`count(*)::int` })
        .from(commands)
        .where(
          and(
            eq(commands.organizationId, target.organizationId),
            eq(commands.locationId, target.locationId),
            eq(commands.commandKind, "professional_consumption"),
            isNotNull(commands.customerProfileId),
          ),
        ),
    );

    const fiscalDocsLinkedToLegacyCommands = await countOne(
      tx
        .select({ cnt: sql<number>`count(*)::int` })
        .from(fiscalDocuments)
        .innerJoin(
          commands,
          and(
            eq(commands.organizationId, fiscalDocuments.organizationId),
            eq(commands.id, fiscalDocuments.commandId),
          ),
        )
        .where(
          and(
            eq(fiscalDocuments.organizationId, target.organizationId),
            eq(commands.isLegacyImport, true),
          ),
        ),
    );

    const fiscalJobsLinkedToLegacyCommands = await countOne(
      tx
        .select({ cnt: sql<number>`count(*)::int` })
        .from(fiscalJobs)
        .innerJoin(
          commands,
          and(
            eq(commands.organizationId, fiscalJobs.organizationId),
            eq(commands.id, fiscalJobs.commandId),
          ),
        )
        .where(
          and(
            eq(fiscalJobs.organizationId, target.organizationId),
            eq(commands.isLegacyImport, true),
          ),
        ),
    );

    const ledgerEntriesLinkedToLegacyCommands = await countOne(
      tx
        .select({ cnt: sql<number>`count(*)::int` })
        .from(ledgerEntries)
        .innerJoin(
          commands,
          and(
            eq(commands.organizationId, ledgerEntries.organizationId),
            eq(commands.id, ledgerEntries.commandId),
          ),
        )
        .where(
          and(
            eq(ledgerEntries.organizationId, target.organizationId),
            eq(commands.isLegacyImport, true),
          ),
        ),
    );

    const receivablesLinkedToLegacyCommands = await countOne(
      tx
        .select({ cnt: sql<number>`count(*)::int` })
        .from(receivables)
        .innerJoin(
          commands,
          and(
            eq(commands.organizationId, receivables.organizationId),
            eq(commands.id, receivables.commandId),
          ),
        )
        .where(
          and(
            eq(receivables.organizationId, target.organizationId),
            eq(commands.isLegacyImport, true),
          ),
        ),
    );

    const stockMovementsLinkedToLegacyCommands = await countOne(
      tx
        .select({ cnt: sql<number>`count(*)::int` })
        .from(stockMovements)
        .innerJoin(
          commandItems,
          and(
            eq(commandItems.organizationId, stockMovements.organizationId),
            eq(commandItems.id, stockMovements.commandItemId),
          ),
        )
        .innerJoin(
          commands,
          and(
            eq(commands.organizationId, commandItems.organizationId),
            eq(commands.id, commandItems.commandId),
          ),
        )
        .where(
          and(
            eq(stockMovements.organizationId, target.organizationId),
            eq(commands.isLegacyImport, true),
          ),
        ),
    );

    const [counterRow] = await tx
      .select({ lastNumber: locationCommandCounters.lastNumber })
      .from(locationCommandCounters)
      .where(
        and(
          eq(locationCommandCounters.organizationId, target.organizationId),
          eq(locationCommandCounters.locationId, target.locationId),
        ),
      )
      .limit(1);

    const [maxCmdRow] = await tx
      .select({
        maxNum: sql<number>`coalesce(max(${commands.commandNumber}), 0)::int`,
      })
      .from(commands)
      .where(
        and(
          eq(commands.organizationId, target.organizationId),
          eq(commands.locationId, target.locationId),
        ),
      );

    const commandCounterLastNumber = counterRow?.lastNumber ?? 0;
    const maxCommandNumber = maxCmdRow?.maxNum ?? 0;
    const commandCounterConsistent =
      commandCounterLastNumber >= maxCommandNumber;

    const batchRows = await tx
      .select({
        id: legacyMigrationBatches.id,
        batchKind: legacyMigrationBatches.batchKind,
        status: legacyMigrationBatches.status,
        manifestChecksum: legacyMigrationBatches.manifestChecksum,
        appliedAt: legacyMigrationBatches.appliedAt,
      })
      .from(legacyMigrationBatches)
      .where(
        and(
          eq(legacyMigrationBatches.organizationId, target.organizationId),
          eq(legacyMigrationBatches.locationId, target.locationId),
          inArray(legacyMigrationBatches.batchKind, ["base_05a_r2", "history_05b"]),
        ),
      )
      .orderBy(desc(legacyMigrationBatches.createdAt));

    const appliedBatches = batchRows.map((b) => ({
      batchId: b.id,
      batchKind: b.batchKind,
      status: b.status,
      manifestChecksum: b.manifestChecksum,
      appliedAt: b.appliedAt ? b.appliedAt.toISOString() : null,
    }));

    const anomalies: string[] = [];
    if (legacyPendingWithNonZeroDueOrPayout > 0) {
      anomalies.push(
        `${legacyPendingWithNonZeroDueOrPayout} comissão(ões) em legacy_pending_reconciliation com saldo/payout não nulo.`,
      );
    }
    if (legacyOpenCommandsCount > 0) {
      anomalies.push(
        `${legacyOpenCommandsCount} comanda(s) legada(s) com status 'open' encontrada(s) no banco.`,
      );
    }
    if (proConsumptionWithCustomerCount > 0) {
      anomalies.push(
        `${proConsumptionWithCustomerCount} comanda(s) de consumo de profissional vinculada(s) a cliente.`,
      );
    }
    if (fiscalDocsLinkedToLegacyCommands > 0 || fiscalJobsLinkedToLegacyCommands > 0) {
      anomalies.push(
        `Documentos/jobs fiscais operacionais vinculados a comandas legadas (docs=${fiscalDocsLinkedToLegacyCommands}, jobs=${fiscalJobsLinkedToLegacyCommands}).`,
      );
    }
    if (
      ledgerEntriesLinkedToLegacyCommands > 0 ||
      receivablesLinkedToLegacyCommands > 0 ||
      stockMovementsLinkedToLegacyCommands > 0
    ) {
      anomalies.push(
        `Movimentações financeiras/estoque vinculadas a comandas legadas (ledger=${ledgerEntriesLinkedToLegacyCommands}, receivables=${receivablesLinkedToLegacyCommands}, stock=${stockMovementsLinkedToLegacyCommands}).`,
      );
    }
    if (!commandCounterConsistent) {
      anomalies.push(
        `Contador de comandas inconsistente: last_number=${commandCounterLastNumber} < max=${maxCommandNumber}.`,
      );
    }

    let verifiedBatchMatch: boolean | null = null;
    if (params.batchId) {
      const found = appliedBatches.find(
        (b) => b.batchId === params.batchId && b.status === "applied",
      );
      verifiedBatchMatch = Boolean(found);
      if (!found) {
        anomalies.push(
          `Lote ${params.batchId} não encontrado em estado 'applied' neste tenant.`,
        );
      }
    }
    if (approval) {
      const found = appliedBatches.find(
        (b) =>
          b.batchKind === approval.batchKind &&
          b.manifestChecksum === approval.manifestChecksum &&
          b.status === "applied",
      );
      verifiedBatchMatch =
        verifiedBatchMatch === null ? Boolean(found) : verifiedBatchMatch && Boolean(found);
      if (!found) {
        anomalies.push(
          `Manifesto ${approval.manifestChecksum} (${approval.batchKind}) do arquivo de aprovação não encontrado em estado 'applied'.`,
        );
      }
    }

    return {
      ok: anomalies.length === 0,
      anomalies,
      counts,
      invariants: {
        legacyPendingWithNonZeroDueOrPayout,
        legacyCommissionsWithDueCents,
        legacyOpenCommandsCount,
        proConsumptionWithCustomerCount,
        fiscalDocsLinkedToLegacyCommands,
        fiscalJobsLinkedToLegacyCommands,
        ledgerEntriesLinkedToLegacyCommands,
        receivablesLinkedToLegacyCommands,
        stockMovementsLinkedToLegacyCommands,
        commandCounterLastNumber,
        maxCommandNumber,
        commandCounterConsistent,
      },
      appliedBatches,
      verifiedBatchMatch,
    };
  });
}

export function formatProd05BReportHuman(
  output: Prod05BCliExecutionOutput,
): string {
  const lines: string[] = [
    "================================================================",
    "Ki Beleza — Executor Operacional Seguro 05B (Produção)",
    "================================================================",
    `Modo: ${output.mode}${output.wave ? ` | Onda: ${output.wave}` : ""} | Gravou em banco: ${output.wroteToDatabase ? "SIM" : "NÃO (somente leitura)"}`,
    `Banco alvo: ${output.target.dbHost}/${output.target.dbName}${output.target.neonProjectId ? ` (Neon ${output.target.neonProjectId})` : ""}`,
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
    if (output.approval.expectedOperationsR2) {
      const r2 = output.approval.expectedOperationsR2;
      lines.push(
        `R2 previsto: clientes_criar=${r2.customersRemovedToCreate} (reuso=${r2.customersRemovedToReuse}), ` +
          `prof_criar=${r2.professionalsRemovedToCreate} (reuso=${r2.professionalsRemovedToReuse}), ` +
          `servicos_rem=${r2.servicesRemovedToCreate}, produtos=${r2.productsOfficialToCreate + r2.productsRemovedToCreate} (reuso=${r2.productsToReuse}), ` +
          `meios_pag=${r2.paymentMethodsToCreate} (reuso=${r2.paymentMethodsToReuse})`,
      );
    }
    if (output.approval.expectedOperations05B) {
      const h = output.approval.expectedOperations05B;
      lines.push(
        `05B previsto: comandas=${h.commandsToCreate} (clientes=${h.commandsCustomerToCreate}, consumo_prof=${h.commandsProfessionalConsumptionToCreate}, abertas_excluidas=${h.commandsExcludedOpen}), ` +
          `itens=${h.commandItemsToCreate}, pagamentos=${h.commandPaymentsToCreate}, ` +
          `comissoes_settled=${h.commissionEntriesSettledToCreate}, comissoes_reconcil=${h.commissionEntriesPendingReconciliationToCreate} (due=0), ` +
          `staging_sem_item=${h.commissionEntriesStagedUnmatched}, fiscal_legado=${h.legacyFiscalDocumentsToCreate}`,
      );
    }
    if (output.approval.blockingReasons.length > 0) {
      lines.push("Motivos de bloqueio:");
      for (const reason of output.approval.blockingReasons) {
        lines.push(`  - ${reason}`);
      }
    }
  }

  if (output.round2Result) {
    const r = output.round2Result;
    lines.push(
      `R2 aplicado: lote=${r.batchId} | Idempotente=${r.deduplicated ? "SIM" : "NÃO"}`,
      `Criados: clientes_rem=${r.created.customersRemoved}, prof_rem=${r.created.professionalsRemoved}, servicos_rem=${r.created.servicesRemoved}, produtos=${r.created.products}, meios_pag=${r.created.paymentMethods}`,
      `Reutilizados: clientes=${r.reusedExisting.customers}, prof=${r.reusedExisting.professionals}, servicos=${r.reusedExisting.services}, produtos=${r.reusedExisting.products}, meios_pag=${r.reusedExisting.paymentMethods}`,
    );
  }

  if (output.historyResult) {
    const h = output.historyResult;
    lines.push(
      `05B aplicado: lote=${h.batchId} | Idempotente=${h.deduplicated ? "SIM" : "NÃO"}`,
      `Criados: comandas=${h.created.commands}, itens=${h.created.commandItems}, pagamentos=${h.created.commandPayments}, comissoes=${h.created.commissionEntries}, staging=${h.created.stagedUnmatchedCommissions}, fiscal_legado=${h.created.legacyFiscalDocuments}`,
    );
  }

  if (output.backupReceipt) {
    lines.push(
      `Backup verificado: ref=${output.backupReceipt.backupRef} em ${output.backupReceipt.backupVerifiedAt}`,
    );
  }

  if (output.reconcile) {
    lines.push(
      `Reconciliação: ${output.reconcile.ok ? "OK (0 anomalias)" : `FALHA (${output.reconcile.anomalies.length} anomalia(s))`}`,
    );
    for (const a of output.reconcile.anomalies) {
      lines.push(`  - ${a}`);
    }
  }

  if (output.rollback) {
    const rb = output.rollback;
    lines.push(
      `Rollback concluído: lote=${rb.batchId} (${rb.batchKind}) | deletados: comandas=${rb.deleted.commands}, itens=${rb.deleted.commandItems}, pags=${rb.deleted.commandPayments}, comissoes=${rb.deleted.commissionEntries}, fiscal=${rb.deleted.legacyFiscalDocuments}, prod=${rb.deleted.products}, serv=${rb.deleted.services}, pessoas=${rb.deleted.persons} | mapeamentos=${rb.mappingsRolledBack}`,
    );
  }

  lines.push(
    "----------------------------------------------------------------",
    "Saída 100% agregada (zero PII, zero segredos).",
  );
  return lines.join("\n");
}

async function writeSecureJsonFile(filePath: string, data: unknown) {
  await mkdir(path.dirname(path.resolve(filePath)), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
}

export async function runMigration05BProdCli(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
  internalTestOptions?: Prod05BInternalTestOptions,
): Promise<{
  exitCode: number;
  stdout: string;
  output?: Prod05BCliExecutionOutput;
}> {
  const args = parseProd05BCliArgs(argv);
  if (args.help) {
    return { exitCode: 0, stdout: PROD_05B_CLI_USAGE_TEXT };
  }

  const now = internalTestOptions?._testNow ?? new Date();
  const verifiedUrl = parseAndAssertVerifiedProd05BDatabaseUrl({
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
    const target = await verifyTargetAnd0018Schema({
      pool,
      db,
      args,
      dbHost: verifiedUrl.dbHost,
      dbName: verifiedUrl.dbName,
    });

    // =========================================================================
    // MODO 3: RECONCILE (somente leitura)
    // =========================================================================
    if (args.mode === "reconcile") {
      const reconcile = await runReadOnlyReconcile({
        db,
        target,
        batchId: args.batchId,
        approvalFilePath: args.approvalFilePath,
      });

      const output: Prod05BCliExecutionOutput = {
        mode: "reconcile",
        wave: args.wave,
        wroteToDatabase: false,
        target,
        reconcile,
      };
      if (args.outputReportPath) {
        await writeSecureJsonFile(args.outputReportPath, output);
      }
      return {
        exitCode: reconcile.ok ? 0 : 2,
        stdout: args.json
          ? JSON.stringify(output, null, 2)
          : formatProd05BReportHuman(output),
        output,
      };
    }

    // =========================================================================
    // MODO 4: PRODUCTION ROLLBACK (cirúrgico e auditável)
    // =========================================================================
    if (args.mode === "production_rollback") {
      if (args.expectedTargetFingerprint !== target.targetFingerprint) {
        throw new DomainError(
          "CONFLICT",
          "Target fingerprint diverge do banco/tenant conectado; rollback abortado.",
        );
      }

      const rollback = await executeRollback05B({
        db,
        organizationId: target.organizationId,
        locationId: target.locationId,
        batchId: args.batchId!,
        reason: args.rollbackReason!,
        recordAudit: true,
        extraAuditMetadata: {
          executionChannel: "cli_prod_05b",
          targetFingerprint: target.targetFingerprint,
          neonProjectId: target.neonProjectId,
        },
      });

      const postApplyCounts = await db.transaction(async (tx) => {
        await tx.execute(sql`SET TRANSACTION READ ONLY`);
        return loadBaselineCountsFor05B(
          tx,
          target.organizationId,
          target.locationId,
        );
      });

      const output: Prod05BCliExecutionOutput = {
        mode: "production_rollback",
        wave: null,
        wroteToDatabase: true,
        target,
        rollback,
        postApplyCounts,
      };
      if (args.outputReportPath) {
        await writeSecureJsonFile(args.outputReportPath, output);
      }
      return {
        exitCode: 0,
        stdout: args.json
          ? JSON.stringify(output, null, 2)
          : formatProd05BReportHuman(output),
        output,
      };
    }

    const wave = args.wave!;
    const optionsSnapshot: Prod05BApprovalArtifact["options"] = {
      expectZeroNewPeople: args.expectZeroNewPeople,
      includeOpen: false,
      includeDeniedFiscal: false,
      months: args.months,
    };

    // =========================================================================
    // MODO 1: PREFLIGHT SOMENTE LEITURA (transação SET TRANSACTION READ ONLY)
    // =========================================================================
    if (args.mode === "preflight") {
      if (wave === "r2") {
        const snapshot = await db.transaction(async (tx) => {
          await tx.execute(sql`SET TRANSACTION READ ONLY`);
          const loaded = await loadExistingTenantIdsFor05B({
            db: tx,
            organizationId: target.organizationId,
            locationId: target.locationId,
          });
          const baselineCounts = await loadBaselineCountsFor05B(
            tx,
            target.organizationId,
            target.locationId,
          );
          const plan = await analyzeRound2FromDisk({
            customersRemovedJsonPath: args.customersRemovedPath,
            professionalsRemovedJsonPath: args.professionalsRemovedPath,
            productsCatalogJsonPath: args.productsCatalogPath,
            productsStockXlsxPath: args.productsStockXlsxPath,
            comandasRootDir: args.comandasRootDir,
            months: args.months,
            timezone: target.locationTimezone,
            existingServiceLegacyIds: new Set(loaded.serviceByLegacyId.keys()),
            existingProductLegacyIds: new Set(loaded.productByLegacyId.keys()),
          });

          const [alreadyApplied] = await tx
            .select({ id: legacyMigrationBatches.id })
            .from(legacyMigrationBatches)
            .where(
              and(
                eq(legacyMigrationBatches.organizationId, target.organizationId),
                eq(legacyMigrationBatches.sourceSystem, MIGRATION_05B_SOURCE_SYSTEM),
                eq(legacyMigrationBatches.batchKind, "base_05a_r2"),
                eq(legacyMigrationBatches.manifestChecksum, plan.manifestChecksum),
                eq(legacyMigrationBatches.status, "applied"),
              ),
            )
            .limit(1);

          const expectedOps = await computeExpectedOperationsR2({
            tx,
            organizationId: target.organizationId,
            plan,
            loaded,
          });

          return {
            plan,
            baselineCounts,
            expectedOps,
            alreadyAppliedBatchId: alreadyApplied?.id ?? null,
          };
        });

        const readiness = evaluateReadinessR2({
          expectedOps: snapshot.expectedOps,
          expectZeroNewPeople: args.expectZeroNewPeople,
          alreadyAppliedBatchId: snapshot.alreadyAppliedBatchId,
        });

        const previewChecksum = computePreviewChecksum05B({
          targetFingerprint: target.targetFingerprint,
          wave: "r2",
          batchKind: "base_05a_r2",
          manifestChecksum: snapshot.plan.manifestChecksum,
          baselineCounts: snapshot.baselineCounts,
          expectedOperationsR2: snapshot.expectedOps,
          expectedOperations05B: null,
          reconciliationSnapshot: null,
          options: optionsSnapshot,
          isIdempotentRetry: readiness.isIdempotentRetry,
        });

        const approval: Prod05BApprovalArtifact = {
          schemaVersion: PROD_05B_APPROVAL_SCHEMA_VERSION,
          parserVersion: MIGRATION_05B_PARSER_VERSION,
          sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
          approvalId: crypto.randomUUID(),
          generatedAtUtc: now.toISOString(),
          wave: "r2",
          batchKind: "base_05a_r2",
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
          manifestChecksum: snapshot.plan.manifestChecksum,
          previewChecksum,
          options: optionsSnapshot,
          readyForProductionApply: readiness.readyForProductionApply,
          isIdempotentRetry: readiness.isIdempotentRetry,
          alreadyAppliedBatchId: snapshot.alreadyAppliedBatchId,
          blockingReasons: readiness.blockingReasons,
          baselineCounts: snapshot.baselineCounts,
          expectedOperationsR2: snapshot.expectedOps,
          expectedOperations05B: null,
          reconciliationSnapshot: null,
        };

        if (args.outputApprovalPath) {
          await writeSecureJsonFile(args.outputApprovalPath, approval);
        }

        const output: Prod05BCliExecutionOutput = {
          mode: "preflight",
          wave: "r2",
          wroteToDatabase: false,
          target,
          approval,
          round2Summary: snapshot.plan.summary,
        };
        if (args.outputReportPath) {
          await writeSecureJsonFile(args.outputReportPath, output);
        }

        return {
          exitCode: readiness.readyForProductionApply ? 0 : 2,
          stdout: args.json
            ? JSON.stringify(output, null, 2)
            : formatProd05BReportHuman(output),
          output,
        };
      }

      // Preflight --wave 05b
      const plan = await analyzeHistory05BFromDisk({
        comandasRootDir: args.comandasRootDir!,
        months: args.months,
        timezone: target.locationTimezone,
        includeOpen: false,
        includeDeniedFiscal: false,
      });

      const snapshot = await db.transaction(async (tx) => {
        await tx.execute(sql`SET TRANSACTION READ ONLY`);
        const loaded = await loadExistingTenantIdsFor05B({
          db: tx,
          organizationId: target.organizationId,
          locationId: target.locationId,
        });
        const baselineCounts = await loadBaselineCountsFor05B(
          tx,
          target.organizationId,
          target.locationId,
        );
        const [alreadyApplied] = await tx
          .select({ id: legacyMigrationBatches.id })
          .from(legacyMigrationBatches)
          .where(
            and(
              eq(legacyMigrationBatches.organizationId, target.organizationId),
              eq(legacyMigrationBatches.sourceSystem, MIGRATION_05B_SOURCE_SYSTEM),
              eq(legacyMigrationBatches.batchKind, "history_05b"),
              eq(legacyMigrationBatches.manifestChecksum, plan.manifestChecksum),
              eq(legacyMigrationBatches.status, "applied"),
            ),
          )
          .limit(1);

        const expectedOps = await computeExpectedOperations05B({
          tx,
          organizationId: target.organizationId,
          plan,
          loaded,
        });

        return {
          baselineCounts,
          expectedOps,
          alreadyAppliedBatchId: alreadyApplied?.id ?? null,
        };
      });

      const readiness = evaluateReadiness05B({
        plan,
        expectedOps: snapshot.expectedOps,
        alreadyAppliedBatchId: snapshot.alreadyAppliedBatchId,
      });

      const reconciliationSnapshot = {
        customerClosedNetTotalCents:
          plan.summary.totals.customerClosedNetTotalCents,
        professionalClosedNetTotalCents:
          plan.summary.totals.professionalClosedNetTotalCents,
        paymentsGrossTotalCents: plan.summary.totals.paymentsGrossTotalCents,
        commissionsTotalCents: plan.summary.totals.commissionsTotalCents,
        commissionsPaidTotalCents:
          plan.summary.totals.commissionsPaidTotalCents,
        commissionsPendingReconciliationTotalCents:
          plan.summary.totals.commissionsPendingReconciliationTotalCents,
        commissionsDueCentsExpected: 0 as const,
      };

      const previewChecksum = computePreviewChecksum05B({
        targetFingerprint: target.targetFingerprint,
        wave: "05b",
        batchKind: "history_05b",
        manifestChecksum: plan.manifestChecksum,
        baselineCounts: snapshot.baselineCounts,
        expectedOperationsR2: null,
        expectedOperations05B: snapshot.expectedOps,
        reconciliationSnapshot,
        options: optionsSnapshot,
        isIdempotentRetry: readiness.isIdempotentRetry,
      });

      const approval: Prod05BApprovalArtifact = {
        schemaVersion: PROD_05B_APPROVAL_SCHEMA_VERSION,
        parserVersion: MIGRATION_05B_PARSER_VERSION,
        sourceSystem: MIGRATION_05B_SOURCE_SYSTEM,
        approvalId: crypto.randomUUID(),
        generatedAtUtc: now.toISOString(),
        wave: "05b",
        batchKind: "history_05b",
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
        manifestChecksum: plan.manifestChecksum,
        previewChecksum,
        options: optionsSnapshot,
        readyForProductionApply: readiness.readyForProductionApply,
        isIdempotentRetry: readiness.isIdempotentRetry,
        alreadyAppliedBatchId: snapshot.alreadyAppliedBatchId,
        blockingReasons: readiness.blockingReasons,
        baselineCounts: snapshot.baselineCounts,
        expectedOperationsR2: null,
        expectedOperations05B: snapshot.expectedOps,
        reconciliationSnapshot,
      };

      if (args.outputApprovalPath) {
        await writeSecureJsonFile(args.outputApprovalPath, approval);
      }

      const output: Prod05BCliExecutionOutput = {
        mode: "preflight",
        wave: "05b",
        wroteToDatabase: false,
        target,
        approval,
        historySummary: plan.summary,
      };
      if (args.outputReportPath) {
        await writeSecureJsonFile(args.outputReportPath, output);
      }

      return {
        exitCode: readiness.readyForProductionApply ? 0 : 2,
        stdout: args.json
          ? JSON.stringify(output, null, 2)
          : formatProd05BReportHuman(output),
        output,
      };
    }

    // =========================================================================
    // MODO 2: PRODUCTION APPLY (backup + aprovação + lock TOCTOU + pós-reconciliação)
    // =========================================================================
    const backupReceipt = await verifyBackupEvidence({
      backupRef: args.backupRef!,
      backupVerifiedAt: args.backupVerifiedAt!,
      backupFilePath: args.backupFilePath,
      backupSha256: args.backupSha256,
      now,
    });

    const approval = await loadAndVerifyApproval05BFile({
      approvalFilePath: args.approvalFilePath!,
      wave,
      target,
      expectedTargetFingerprint: args.expectedTargetFingerprint!,
      expectedManifestChecksum: args.expectedManifestChecksum!,
      expectedPreviewChecksum: args.expectedPreviewChecksum!,
      options: {
        expectZeroNewPeople: args.expectZeroNewPeople,
        months: args.months,
      },
      now,
    });

    const auditMetaBase = {
      executionChannel: "cli_prod_05b",
      approvalId: approval.approvalId,
      targetFingerprint: target.targetFingerprint,
      previewChecksum: approval.previewChecksum,
      backupRef: backupReceipt.backupRef,
      backupVerifiedAt: backupReceipt.backupVerifiedAt,
      backupSha256: backupReceipt.backupSha256,
    };

    if (wave === "r2") {
      // Pré-carrega IDs existentes para montar o plano R2 (e revalida tudo dentro do lock!)
      const preLoadedIds = await loadExistingTenantIdsFor05B({
        db,
        organizationId: target.organizationId,
        locationId: target.locationId,
      });
      const plan = await analyzeRound2FromDisk({
        customersRemovedJsonPath: args.customersRemovedPath,
        professionalsRemovedJsonPath: args.professionalsRemovedPath,
        productsCatalogJsonPath: args.productsCatalogPath,
        productsStockXlsxPath: args.productsStockXlsxPath,
        comandasRootDir: args.comandasRootDir,
        months: args.months,
        timezone: target.locationTimezone,
        existingServiceLegacyIds: new Set(preLoadedIds.serviceByLegacyId.keys()),
        existingProductLegacyIds: new Set(preLoadedIds.productByLegacyId.keys()),
      });

      let capturedPostCounts: BaselineCounts05B | undefined;

      const r2Result = await executeApplyRound2({
        db,
        organizationId: target.organizationId,
        locationId: target.locationId,
        plan,
        hooks: {
          recordAudit: true,
          extraOptionsSnapshot: auditMetaBase,
          extraAuditMetadata: auditMetaBase,
          _testInjectFailureAfterTable:
            internalTestOptions?._testInjectFailureAfterTableR2,
          validateInsideLock: async ({
            tx,
            loaded,
            baselineCounts,
            alreadyAppliedBatchId,
          }) => {
            if (plan.manifestChecksum !== approval.manifestChecksum) {
              throw new DomainError(
                "CONFLICT",
                "Abortado dentro do lock: manifestChecksum R2 divergiu após o preflight aprovado.",
              );
            }
            if (alreadyAppliedBatchId) {
              return;
            }
            const liveExpectedOps = await computeExpectedOperationsR2({
              tx,
              organizationId: target.organizationId,
              plan,
              loaded,
            });
            const liveReadiness = evaluateReadinessR2({
              expectedOps: liveExpectedOps,
              expectZeroNewPeople: args.expectZeroNewPeople,
              alreadyAppliedBatchId: null,
            });
            if (!liveReadiness.readyForProductionApply) {
              throw new DomainError(
                "CONFLICT",
                `Abortado dentro do lock R2: ${liveReadiness.blockingReasons.join("; ")}`,
              );
            }
            const livePreviewChecksum = computePreviewChecksum05B({
              targetFingerprint: target.targetFingerprint,
              wave: "r2",
              batchKind: "base_05a_r2",
              manifestChecksum: plan.manifestChecksum,
              baselineCounts,
              expectedOperationsR2: liveExpectedOps,
              expectedOperations05B: null,
              reconciliationSnapshot: null,
              options: optionsSnapshot,
              isIdempotentRetry: false,
            });
            if (livePreviewChecksum !== approval.previewChecksum) {
              throw new DomainError(
                "CONFLICT",
                "Abortado dentro do lock (TOCTOU): estado do banco ou contagens R2 divergem do previewChecksum aprovado no preflight.",
              );
            }
          },
          verifyPostWriteInsideTx: ({ preCounts, postCounts, created }) => {
            assertZeroOperationalSideEffects(preCounts, postCounts, "05A-R2");
            if (
              postCounts.customersActive !== preCounts.customersActive ||
              postCounts.professionalsActive !== preCounts.professionalsActive ||
              postCounts.servicesActive !== preCounts.servicesActive
            ) {
              throw new DomainError(
                "CONFLICT",
                "Abortado na reconciliação pós-escrita R2: cadastros ativos foram alterados inesperadamente.",
              );
            }
            if (
              postCounts.customersInactive - preCounts.customersInactive !==
                created.customersRemoved ||
              postCounts.professionalsInactive - preCounts.professionalsInactive !==
                created.professionalsRemoved ||
              postCounts.servicesInactive - preCounts.servicesInactive !==
                created.servicesRemoved ||
              postCounts.productsActive +
                postCounts.productsInactive -
                (preCounts.productsActive + preCounts.productsInactive) !==
                created.products ||
              postCounts.paymentMethods - preCounts.paymentMethods !==
                created.paymentMethods
            ) {
              throw new DomainError(
                "CONFLICT",
                "Abortado na reconciliação pós-escrita R2: divergência entre contagens criadas e estado persistido.",
              );
            }
            capturedPostCounts = postCounts;
          },
        },
      });

      if (!capturedPostCounts) {
        capturedPostCounts = await db.transaction(async (tx) => {
          await tx.execute(sql`SET TRANSACTION READ ONLY`);
          return loadBaselineCountsFor05B(
            tx,
            target.organizationId,
            target.locationId,
          );
        });
      }

      const output: Prod05BCliExecutionOutput = {
        mode: "production_apply",
        wave: "r2",
        wroteToDatabase: !r2Result.deduplicated,
        target,
        approval,
        round2Summary: plan.summary,
        round2Result: r2Result,
        postApplyCounts: capturedPostCounts,
        backupReceipt,
      };
      if (args.outputReportPath) {
        await writeSecureJsonFile(args.outputReportPath, output);
      }

      return {
        exitCode: 0,
        stdout: args.json
          ? JSON.stringify(output, null, 2)
          : formatProd05BReportHuman(output),
        output,
      };
    }

    // Apply --wave 05b
    const plan = await analyzeHistory05BFromDisk({
      comandasRootDir: args.comandasRootDir!,
      months: args.months,
      timezone: target.locationTimezone,
      includeOpen: false,
      includeDeniedFiscal: false,
    });

    const reconciliationSnapshot = {
      customerClosedNetTotalCents:
        plan.summary.totals.customerClosedNetTotalCents,
      professionalClosedNetTotalCents:
        plan.summary.totals.professionalClosedNetTotalCents,
      paymentsGrossTotalCents: plan.summary.totals.paymentsGrossTotalCents,
      commissionsTotalCents: plan.summary.totals.commissionsTotalCents,
      commissionsPaidTotalCents: plan.summary.totals.commissionsPaidTotalCents,
      commissionsPendingReconciliationTotalCents:
        plan.summary.totals.commissionsPendingReconciliationTotalCents,
      commissionsDueCentsExpected: 0 as const,
    };

    let capturedPostCounts: BaselineCounts05B | undefined;

    const historyResult = await executeApplyHistory05B({
      db,
      organizationId: target.organizationId,
      locationId: target.locationId,
      plan,
      hooks: {
        recordAudit: true,
        extraOptionsSnapshot: auditMetaBase,
        extraAuditMetadata: auditMetaBase,
        _testInjectFailureAfterTable:
          internalTestOptions?._testInjectFailureAfterTable05B,
        validateInsideLock: async ({
          tx,
          loaded,
          baselineCounts,
          alreadyAppliedBatchId,
        }) => {
          if (plan.manifestChecksum !== approval.manifestChecksum) {
            throw new DomainError(
              "CONFLICT",
              "Abortado dentro do lock: manifestChecksum 05B divergiu após o preflight aprovado.",
            );
          }
          if (alreadyAppliedBatchId) {
            return;
          }
          const liveExpectedOps = await computeExpectedOperations05B({
            tx,
            organizationId: target.organizationId,
            plan,
            loaded,
          });
          const liveReadiness = evaluateReadiness05B({
            plan,
            expectedOps: liveExpectedOps,
            alreadyAppliedBatchId: null,
          });
          if (!liveReadiness.readyForProductionApply) {
            throw new DomainError(
              "CONFLICT",
              `Abortado dentro do lock 05B: ${liveReadiness.blockingReasons.join("; ")}`,
            );
          }
          const livePreviewChecksum = computePreviewChecksum05B({
            targetFingerprint: target.targetFingerprint,
            wave: "05b",
            batchKind: "history_05b",
            manifestChecksum: plan.manifestChecksum,
            baselineCounts,
            expectedOperationsR2: null,
            expectedOperations05B: liveExpectedOps,
            reconciliationSnapshot,
            options: optionsSnapshot,
            isIdempotentRetry: false,
          });
          if (livePreviewChecksum !== approval.previewChecksum) {
            throw new DomainError(
              "CONFLICT",
              "Abortado dentro do lock (TOCTOU): estado do banco ou contagens 05B divergem do previewChecksum aprovado no preflight.",
            );
          }
        },
        verifyPostWriteInsideTx: ({ preCounts, postCounts, created }) => {
          assertZeroOperationalSideEffects(preCounts, postCounts, "05B");
          const createdCommandsDelta =
            postCounts.commandsCustomer +
            postCounts.commandsProfessionalConsumption -
            (preCounts.commandsCustomer +
              preCounts.commandsProfessionalConsumption);
          const createdCommissionsDelta =
            postCounts.commissionEntriesSettled +
            postCounts.commissionEntriesPendingReconciliation -
            (preCounts.commissionEntriesSettled +
              preCounts.commissionEntriesPendingReconciliation);

          if (
            createdCommandsDelta !== created.commands ||
            postCounts.commandItems - preCounts.commandItems !==
              created.commandItems ||
            postCounts.commandPayments - preCounts.commandPayments !==
              created.commandPayments ||
            createdCommissionsDelta !== created.commissionEntries ||
            postCounts.legacyFiscalDocuments - preCounts.legacyFiscalDocuments !==
              created.legacyFiscalDocuments
          ) {
            throw new DomainError(
              "CONFLICT",
              "Abortado na reconciliação pós-escrita 05B: divergência entre contagens criadas e estado persistido.",
            );
          }
          capturedPostCounts = postCounts;
        },
      },
    });

    if (!capturedPostCounts) {
      capturedPostCounts = await db.transaction(async (tx) => {
        await tx.execute(sql`SET TRANSACTION READ ONLY`);
        return loadBaselineCountsFor05B(
          tx,
          target.organizationId,
          target.locationId,
        );
      });
    }

    const output: Prod05BCliExecutionOutput = {
      mode: "production_apply",
      wave: "05b",
      wroteToDatabase: !historyResult.deduplicated,
      target,
      approval,
      historySummary: plan.summary,
      historyResult,
      postApplyCounts: capturedPostCounts,
      backupReceipt,
    };
    if (args.outputReportPath) {
      await writeSecureJsonFile(args.outputReportPath, output);
    }

    return {
      exitCode: 0,
      stdout: args.json
        ? JSON.stringify(output, null, 2)
        : formatProd05BReportHuman(output),
      output,
    };
  } finally {
    await pool.end();
  }
}

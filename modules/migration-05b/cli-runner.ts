import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "@/db/schema";
import { assertIsolatedLocalDatabase } from "@/lib/db-url";
import { DomainError } from "@/lib/errors";
import {
  executeApplyHistory05B,
  executeApplyRound2,
  executeRollback05B,
  loadExistingTenantIdsFor05B,
  promoteLegacyCommissionsByCutoff,
  resolveTenantScopeFor05B,
} from "./engine-db";
import { analyzeHistory05BFromDisk } from "./parser-05b";
import { analyzeRound2FromDisk } from "./parser-r2";
import {
  DEFAULT_05B_TIMEZONE,
  type ApplyHistory05BResult,
  type ApplyRound2Result,
  type History05BAggregatedSummary,
  type PromoteLegacyCommissionsResult,
  type Rollback05BResult,
  type Round2AggregatedSummary,
} from "./types";

export type Cli05BMode =
  | "dry-run-r2"
  | "apply-r2"
  | "dry-run-05b"
  | "apply-05b"
  | "rollback"
  | "promote-commissions";

export type ParsedCli05BArgs = {
  help: boolean;
  mode: Cli05BMode;
  offline: boolean;
  orgSlug: string;
  locationSlug: string;
  timezone: string;
  databaseUrl: string;
  confirmLocalWrite: boolean;
  allowDemoOrg: boolean;
  outputReportPath: string | null;
  customersRemovedPath: string | null;
  professionalsRemovedPath: string | null;
  productsCatalogPath: string | null;
  productsStockXlsxPath: string | null;
  comandasRootDir: string | null;
  months: string[] | null;
  includeOpen: boolean;
  includeDeniedFiscal: boolean;
  rollbackBatchId: string | null;
  rollbackReason: string | null;
  cutoffDateIso: string | null;
};

export type Cli05BExecutionOutput = {
  mode: Cli05BMode;
  offline: boolean;
  wroteToDatabase: boolean;
  organizationSlug: string;
  locationSlug: string;
  round2Summary?: Round2AggregatedSummary;
  round2Result?: ApplyRound2Result;
  historySummary?: History05BAggregatedSummary;
  historyResult?: ApplyHistory05BResult;
  rollbackResult?: Rollback05BResult;
  promoteResult?: PromoteLegacyCommissionsResult;
};

export const CLI_05B_USAGE_TEXT = `
Ki Beleza — CLI Local de Migração 05A-R2 & 05B (AppBeleza)
Saída 100% agregada em JSON (ZERO PII). Escrita restrita a PostgreSQL local descartável.

MODOS (--mode):
  dry-run-r2            (padrão se omitido sem --comandas-dir exclusivo) Analisa 05A-R2 sem gravar
  apply-r2              Aplica 05A-R2 em PG local (exige --confirm-local-write)
  dry-run-05b           Analisa histórico 05B sem gravar
  apply-05b             Aplica histórico 05B em PG local (exige --confirm-local-write)
  rollback              Rollback cirúrgico de um lote 05A-R2 ou 05B (exige --batch-id, --reason, --confirm-local-write)
  promote-commissions   Promove comissões legacy_pending_reconciliation por data de corte (exige --cutoff-date, --confirm-local-write)

EXEMPLOS:
  npm run migrate:05b -- --mode dry-run-05b --offline --org escovato-ensaio --location matriz --comandas-dir ./data/Comandas
  npm run migrate:05b -- --mode apply-r2 --confirm-local-write --org escovato-ensaio --location matriz \\
    --customers-removed ... --professionals-removed ... --products-catalog ... --products-stock ... --comandas-dir ./data/Comandas
  npm run migrate:05b -- --mode apply-05b --confirm-local-write --org escovato-ensaio --location matriz --comandas-dir ./data/Comandas
`.trim();

function requireValue(argv: readonly string[], idx: number, flag: string): string {
  const val = argv[idx + 1];
  if (!val || val.startsWith("--")) {
    throw new DomainError("VALIDATION_ERROR", `A opção ${flag} exige um valor.`);
  }
  return val;
}

const VALID_MODES = new Set<Cli05BMode>([
  "dry-run-r2",
  "apply-r2",
  "dry-run-05b",
  "apply-05b",
  "rollback",
  "promote-commissions",
]);

export function parseCli05BArgs(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): ParsedCli05BArgs {
  const args: ParsedCli05BArgs = {
    help: false,
    mode: "dry-run-05b",
    offline: false,
    orgSlug: "",
    locationSlug: "",
    timezone: DEFAULT_05B_TIMEZONE,
    databaseUrl: env.DATABASE_URL ?? "",
    confirmLocalWrite: false,
    allowDemoOrg: false,
    outputReportPath: null,
    customersRemovedPath: null,
    professionalsRemovedPath: null,
    productsCatalogPath: null,
    productsStockXlsxPath: null,
    comandasRootDir: null,
    months: null,
    includeOpen: false,
    includeDeniedFiscal: false,
    rollbackBatchId: null,
    rollbackReason: null,
    cutoffDateIso: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    switch (token) {
      case "--help":
      case "-h":
        args.help = true;
        return args;
      case "--mode": {
        const val = requireValue(argv, i, token) as Cli05BMode;
        if (!VALID_MODES.has(val)) {
          throw new DomainError("VALIDATION_ERROR", `Modo inválido: ${val}`);
        }
        args.mode = val;
        i += 1;
        break;
      }
      case "--offline":
        args.offline = true;
        break;
      case "--org":
        args.orgSlug = requireValue(argv, i, token).trim().toLowerCase();
        i += 1;
        break;
      case "--location":
        args.locationSlug = requireValue(argv, i, token).trim().toLowerCase();
        i += 1;
        break;
      case "--timezone":
        args.timezone = requireValue(argv, i, token).trim();
        i += 1;
        break;
      case "--database-url":
        args.databaseUrl = requireValue(argv, i, token).trim();
        i += 1;
        break;
      case "--confirm-local-write":
        args.confirmLocalWrite = true;
        break;
      case "--allow-demo-org":
        args.allowDemoOrg = true;
        break;
      case "--output-report":
        args.outputReportPath = requireValue(argv, i, token);
        i += 1;
        break;
      case "--customers-removed":
        args.customersRemovedPath = requireValue(argv, i, token);
        i += 1;
        break;
      case "--professionals-removed":
        args.professionalsRemovedPath = requireValue(argv, i, token);
        i += 1;
        break;
      case "--products-catalog":
        args.productsCatalogPath = requireValue(argv, i, token);
        i += 1;
        break;
      case "--products-stock":
        args.productsStockXlsxPath = requireValue(argv, i, token);
        i += 1;
        break;
      case "--comandas-dir":
        args.comandasRootDir = requireValue(argv, i, token);
        i += 1;
        break;
      case "--months":
        args.months = requireValue(argv, i, token)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        i += 1;
        break;
      case "--include-open":
        args.includeOpen = true;
        break;
      case "--include-denied-fiscal":
        args.includeDeniedFiscal = true;
        break;
      case "--batch-id":
        args.rollbackBatchId = requireValue(argv, i, token).trim();
        i += 1;
        break;
      case "--reason":
        args.rollbackReason = requireValue(argv, i, token).trim();
        i += 1;
        break;
      case "--cutoff-date":
        args.cutoffDateIso = requireValue(argv, i, token).trim();
        i += 1;
        break;
      default:
        throw new DomainError(
          "VALIDATION_ERROR",
          `Argumento não reconhecido na CLI 05B: ${token}`,
        );
    }
  }

  if (!args.orgSlug || !args.locationSlug) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Informe --org <slug> e --location <slug>.",
    );
  }

  const isWriteMode =
    args.mode === "apply-r2" ||
    args.mode === "apply-05b" ||
    args.mode === "rollback" ||
    args.mode === "promote-commissions";

  if (isWriteMode && !args.confirmLocalWrite) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `O modo ${args.mode} escreve no banco local e exige --confirm-local-write.`,
    );
  }

  if (isWriteMode && args.offline) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `O modo ${args.mode} não pode ser usado com --offline.`,
    );
  }

  if (
    (args.mode === "dry-run-05b" || args.mode === "apply-05b") &&
    !args.comandasRootDir
  ) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `O modo ${args.mode} exige --comandas-dir <diretorio>.`,
    );
  }

  if (args.mode === "rollback") {
    if (!args.rollbackBatchId || !args.rollbackReason) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "O modo rollback exige --batch-id <uuid> e --reason <motivo>.",
      );
    }
  }

  if (args.mode === "promote-commissions" && !args.cutoffDateIso) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "O modo promote-commissions exige --cutoff-date <YYYY-MM-DD>.",
    );
  }

  return args;
}

export async function runMigration05BCli(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): Promise<{ exitCode: number; stdout: string; output?: Cli05BExecutionOutput }> {
  const args = parseCli05BArgs(argv, env);
  if (args.help) {
    return { exitCode: 0, stdout: CLI_05B_USAGE_TEXT };
  }

  if (args.offline) {
    let output: Cli05BExecutionOutput;
    if (args.mode === "dry-run-r2") {
      const plan = await analyzeRound2FromDisk({
        customersRemovedJsonPath: args.customersRemovedPath,
        professionalsRemovedJsonPath: args.professionalsRemovedPath,
        productsCatalogJsonPath: args.productsCatalogPath,
        productsStockXlsxPath: args.productsStockXlsxPath,
        comandasRootDir: args.comandasRootDir,
        months: args.months,
        timezone: args.timezone,
      });
      output = {
        mode: args.mode,
        offline: true,
        wroteToDatabase: false,
        organizationSlug: args.orgSlug,
        locationSlug: args.locationSlug,
        round2Summary: plan.summary,
      };
    } else {
      const plan = await analyzeHistory05BFromDisk({
        comandasRootDir: args.comandasRootDir!,
        months: args.months,
        timezone: args.timezone,
        includeOpen: args.includeOpen,
        includeDeniedFiscal: args.includeDeniedFiscal,
      });
      output = {
        mode: args.mode,
        offline: true,
        wroteToDatabase: false,
        organizationSlug: args.orgSlug,
        locationSlug: args.locationSlug,
        historySummary: plan.summary,
      };
    }

    if (args.outputReportPath) {
      await mkdir(path.dirname(args.outputReportPath), { recursive: true });
      await writeFile(
        args.outputReportPath,
        JSON.stringify(output, null, 2),
        "utf8",
      );
    }

    return {
      exitCode: 0,
      stdout: JSON.stringify(output, null, 2),
      output,
    };
  }

  // Travamento obrigatório: CLI local 05B recusa qualquer banco remoto / produção
  assertIsolatedLocalDatabase(args.databaseUrl, "CLI local de migração 05B");

  const pool = new Pool({ connectionString: args.databaseUrl });
  try {
    const db = drizzle(pool, { schema });
    const scope = await resolveTenantScopeFor05B({
      db,
      orgSlug: args.orgSlug,
      locationSlug: args.locationSlug,
      allowDemoOrg: args.allowDemoOrg,
    });

    let output: Cli05BExecutionOutput;

    if (args.mode === "dry-run-r2" || args.mode === "apply-r2") {
      const existing = await loadExistingTenantIdsFor05B({
        db,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
      });
      const plan = await analyzeRound2FromDisk({
        customersRemovedJsonPath: args.customersRemovedPath,
        professionalsRemovedJsonPath: args.professionalsRemovedPath,
        productsCatalogJsonPath: args.productsCatalogPath,
        productsStockXlsxPath: args.productsStockXlsxPath,
        comandasRootDir: args.comandasRootDir,
        months: args.months,
        timezone: args.timezone || scope.timezone,
        existingServiceLegacyIds: new Set(existing.serviceByLegacyId.keys()),
        existingProductLegacyIds: new Set(existing.productByLegacyId.keys()),
      });

      if (args.mode === "dry-run-r2") {
        output = {
          mode: args.mode,
          offline: false,
          wroteToDatabase: false,
          organizationSlug: scope.organizationSlug,
          locationSlug: scope.locationSlug,
          round2Summary: plan.summary,
        };
      } else {
        const res = await executeApplyRound2({
          db,
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          plan,
        });
        output = {
          mode: args.mode,
          offline: false,
          wroteToDatabase: !res.deduplicated,
          organizationSlug: scope.organizationSlug,
          locationSlug: scope.locationSlug,
          round2Result: res,
        };
      }
    } else if (args.mode === "dry-run-05b" || args.mode === "apply-05b") {
      const plan = await analyzeHistory05BFromDisk({
        comandasRootDir: args.comandasRootDir!,
        months: args.months,
        timezone: args.timezone || scope.timezone,
        includeOpen: args.includeOpen,
        includeDeniedFiscal: args.includeDeniedFiscal,
      });

      if (args.mode === "dry-run-05b") {
        output = {
          mode: args.mode,
          offline: false,
          wroteToDatabase: false,
          organizationSlug: scope.organizationSlug,
          locationSlug: scope.locationSlug,
          historySummary: plan.summary,
        };
      } else {
        const res = await executeApplyHistory05B({
          db,
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          plan,
        });
        output = {
          mode: args.mode,
          offline: false,
          wroteToDatabase: !res.deduplicated,
          organizationSlug: scope.organizationSlug,
          locationSlug: scope.locationSlug,
          historyResult: res,
        };
      }
    } else if (args.mode === "rollback") {
      const res = await executeRollback05B({
        db,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        batchId: args.rollbackBatchId!,
        reason: args.rollbackReason!,
      });
      output = {
        mode: args.mode,
        offline: false,
        wroteToDatabase: true,
        organizationSlug: scope.organizationSlug,
        locationSlug: scope.locationSlug,
        rollbackResult: res,
      };
    } else {
      const res = await promoteLegacyCommissionsByCutoff({
        db,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
        cutoffDateIso: args.cutoffDateIso!,
      });
      output = {
        mode: args.mode,
        offline: false,
        wroteToDatabase: true,
        organizationSlug: scope.organizationSlug,
        locationSlug: scope.locationSlug,
        promoteResult: res,
      };
    }

    if (args.outputReportPath) {
      await mkdir(path.dirname(args.outputReportPath), { recursive: true });
      await writeFile(
        args.outputReportPath,
        JSON.stringify(output, null, 2),
        "utf8",
      );
    }

    return {
      exitCode: 0,
      stdout: JSON.stringify(output, null, 2),
      output,
    };
  } finally {
    await pool.end();
  }
}

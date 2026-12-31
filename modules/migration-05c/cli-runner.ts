import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "@/db/schema";
import { assertIsolatedLocalDatabase } from "@/lib/db-url";
import { DomainError } from "@/lib/errors";
import {
  executeApply05C,
  executeRollback05C,
  loadExistingTenantStateFor05C,
  resolveTenantScopeFor05C,
} from "./engine-db";
import { analyzeCutover05CFromDisk } from "./parser";
import {
  DEFAULT_05C_TIMEZONE,
  DEFAULT_PROPOSAL_EFFECTIVE_FROM,
  type Apply05CResult,
  type Preview05CAggregatedSummary,
  type Rollback05CResult,
} from "./types";

export type Cli05CMode = "dry-run" | "apply" | "rollback";

export type ParsedCli05CArgs = {
  help: boolean;
  mode: Cli05CMode;
  offline: boolean;
  orgSlug: string;
  locationSlug: string;
  timezone: string;
  proposalEffectiveFrom: string;
  batchKind: "operational_05c" | "delta_05c";
  databaseUrl: string;
  confirmLocalWrite: boolean;
  allowDemoOrg: boolean;
  deriveLocationHoursIfEmpty: boolean;
  reconcileExistingCommandItemLinks: boolean;
  enableBookingsForLegacyIds: string[];
  outputReportPath: string | null;
  paymentTypesPath: string | null;
  schedulesPath: string | null;
  habilitacoesPath: string | null;
  agendaPath: string | null;
  preflightReferencePath: string | null;
  servicesCommissionsPath: string | null;
  rollbackBatchId: string | null;
  rollbackReason: string | null;
};

export type Cli05CExecutionOutput = {
  mode: Cli05CMode;
  offline: boolean;
  wroteToDatabase: boolean;
  organizationSlug: string;
  locationSlug: string;
  dbStateHints?: {
    existingLocationOperatingHoursCount: number;
    recommendDeriveLocationHoursIfEmpty: boolean;
  };
  previewSummary?: Preview05CAggregatedSummary;
  applyResult?: Apply05CResult;
  rollbackResult?: Rollback05CResult;
};

export const CLI_05C_USAGE_TEXT = `
Ki Beleza — CLI Local de Virada Operacional 05C (AppBeleza)
Saída 100% agregada em JSON (ZERO PII). Escrita estritamente bloqueada para banco remoto/produção.

MODOS (--mode):
  dry-run   (padrão) Analisa e valida os arquivos 05C sem gravar no banco (offline ou contra PG local)
  apply     Aplica 05C em transação idempotente em PG local descartável (exige --confirm-local-write)
  rollback  Reverte cirurgicamente um lote 05C (exige --batch-id, --reason e --confirm-local-write)

ARQUIVOS DE ENTRADA:
  --payment-types <arquivo.json>        5 tipos oficiais de pagamento (tipos_pagamento_2026-12-31.json)
  --schedules <arquivo.json>            Jornadas semanais dos profissionais (jornadas_profissionais_2026-12-31.json)
  --habilitacoes <arquivo.json>         Vínculos profissional × serviço e overrides (habilitacoes_profissionais_2026-12-31.json)
  --agenda <arquivo.json>               Agenda operacional e bloqueios (agenda_2026-12-31_operacional.json)
  --preflight-ref <arquivo.json>        Referência de preflight para paridade (agenda_2026-12-31_preflight_05c.json)
  --services-commissions <arquivo.json> Opcional (modo offline): comissões base de serviços para prévia de propostas

OPÇÕES:
  --org <slug>                          Slug da organização alvo (obrigatório)
  --location <slug>                     Slug da unidade alvo (obrigatório)
  --timezone <IANA>                     Fuso horário de parede (padrão: America/Cuiaba)
  --proposal-effective-from <YYYY-MM-DD> Vigência proposta para regras inativas (padrão: 2027-01-04)
  --batch-kind operational_05c|delta_05c Tipo de lote (padrão: operational_05c)
  --derive-location-hours-if-empty      Se a unidade não tiver horário comercial, deriva da união das jornadas
  --no-reconcile-command-items          Não vincula ponteiro appointment_id em command_items pré-existentes
  --enable-bookings-for-legacy-ids <ids> Allowlist explícita (opcional, padrão vazio = NUNCA ativa agenda)
  --offline                             Executa dry-run puro sem conectar ao PostgreSQL
  --database-url <url>                  URL PostgreSQL local (padrão: env DATABASE_URL)
  --confirm-local-write                 Obrigatório para --mode apply e --mode rollback
  --allow-demo-org                      Permite uso em orgs de demonstração (somente ensaio local)
  --output-report <arquivo.json>        Salva relatório agregado JSON (zero PII) em disco
  --batch-id <uuid>                     UUID do lote para --mode rollback
  --reason <motivo>                     Motivo auditável para --mode rollback

EXEMPLOS:
  npm run migrate:05c -- --mode dry-run --offline --org escovato --location matriz \\
    --payment-types data/staging/tipos_pagamento_2026-12-31.json \\
    --schedules data/staging/jornadas_profissionais_2026-12-31.json \\
    --habilitacoes data/staging/habilitacoes_profissionais_2026-12-31.json \\
    --agenda data/staging/agenda_2026-12-31_operacional.json \\
    --preflight-ref data/staging/agenda_2026-12-31_preflight_05c.json

  DATABASE_URL="postgresql://postgres@127.0.0.1:55499/kibeleza_ensaio_05c" \\
  npm run migrate:05c -- --mode apply --confirm-local-write --derive-location-hours-if-empty \\
    --org escovato-ensaio --location matriz \\
    --payment-types data/staging/tipos_pagamento_2026-12-31.json \\
    --schedules data/staging/jornadas_profissionais_2026-12-31.json \\
    --habilitacoes data/staging/habilitacoes_profissionais_2026-12-31.json \\
    --agenda data/staging/agenda_2026-12-31_operacional.json \\
    --preflight-ref data/staging/agenda_2026-12-31_preflight_05c.json
`.trim();

function requireValue(argv: readonly string[], idx: number, flag: string): string {
  const val = argv[idx + 1];
  if (!val || val.startsWith("--")) {
    throw new DomainError("VALIDATION_ERROR", `A opção ${flag} exige um valor.`);
  }
  return val;
}

const VALID_MODES = new Set<Cli05CMode>(["dry-run", "apply", "rollback"]);

export function parseCli05CArgs(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): ParsedCli05CArgs {
  const args: ParsedCli05CArgs = {
    help: false,
    mode: "dry-run",
    offline: false,
    orgSlug: "",
    locationSlug: "",
    timezone: DEFAULT_05C_TIMEZONE,
    proposalEffectiveFrom: DEFAULT_PROPOSAL_EFFECTIVE_FROM,
    batchKind: "operational_05c",
    databaseUrl: env.DATABASE_URL ?? "",
    confirmLocalWrite: false,
    allowDemoOrg: false,
    deriveLocationHoursIfEmpty: false,
    reconcileExistingCommandItemLinks: true,
    enableBookingsForLegacyIds: [],
    outputReportPath: null,
    paymentTypesPath: null,
    schedulesPath: null,
    habilitacoesPath: null,
    agendaPath: null,
    preflightReferencePath: null,
    servicesCommissionsPath: null,
    rollbackBatchId: null,
    rollbackReason: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    switch (token) {
      case "--help":
      case "-h":
        args.help = true;
        return args;
      case "--mode": {
        const val = requireValue(argv, i, token) as Cli05CMode;
        if (!VALID_MODES.has(val)) {
          throw new DomainError("VALIDATION_ERROR", `Modo 05C inválido: ${val}`);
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
      case "--proposal-effective-from":
        args.proposalEffectiveFrom = requireValue(argv, i, token).trim();
        i += 1;
        break;
      case "--batch-kind": {
        const val = requireValue(argv, i, token).trim();
        if (val !== "operational_05c" && val !== "delta_05c") {
          throw new DomainError(
            "VALIDATION_ERROR",
            `--batch-kind inválido: ${val}. Use operational_05c ou delta_05c.`,
          );
        }
        args.batchKind = val;
        i += 1;
        break;
      }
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
      case "--derive-location-hours-if-empty":
        args.deriveLocationHoursIfEmpty = true;
        break;
      case "--no-reconcile-command-items":
        args.reconcileExistingCommandItemLinks = false;
        break;
      case "--enable-bookings-for-legacy-ids":
        args.enableBookingsForLegacyIds = requireValue(argv, i, token)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        i += 1;
        break;
      case "--output-report":
        args.outputReportPath = requireValue(argv, i, token);
        i += 1;
        break;
      case "--payment-types":
        args.paymentTypesPath = requireValue(argv, i, token);
        i += 1;
        break;
      case "--schedules":
        args.schedulesPath = requireValue(argv, i, token);
        i += 1;
        break;
      case "--habilitacoes":
        args.habilitacoesPath = requireValue(argv, i, token);
        i += 1;
        break;
      case "--agenda":
        args.agendaPath = requireValue(argv, i, token);
        i += 1;
        break;
      case "--preflight-ref":
        args.preflightReferencePath = requireValue(argv, i, token);
        i += 1;
        break;
      case "--services-commissions":
        args.servicesCommissionsPath = requireValue(argv, i, token);
        i += 1;
        break;
      case "--batch-id":
        args.rollbackBatchId = requireValue(argv, i, token).trim();
        i += 1;
        break;
      case "--reason":
        args.rollbackReason = requireValue(argv, i, token).trim();
        i += 1;
        break;
      default:
        throw new DomainError(
          "VALIDATION_ERROR",
          `Argumento não reconhecido na CLI 05C: ${token}`,
        );
    }
  }

  if (!args.orgSlug || !args.locationSlug) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Informe --org <slug> e --location <slug>.",
    );
  }

  const isWriteMode = args.mode === "apply" || args.mode === "rollback";
  if (isWriteMode && !args.confirmLocalWrite) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `O modo ${args.mode} escreve no banco local e exige --confirm-local-write.`,
    );
  }
  if (isWriteMode && args.offline) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `O modo ${args.mode} não pode ser combinado com --offline.`,
    );
  }

  if (args.mode === "rollback") {
    if (!args.rollbackBatchId || !args.rollbackReason) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "O modo rollback exige --batch-id <uuid> e --reason <motivo>.",
      );
    }
  } else {
    const hasAnyInput = Boolean(
      args.paymentTypesPath ||
        args.schedulesPath ||
        args.habilitacoesPath ||
        args.agendaPath ||
        args.servicesCommissionsPath,
    );
    if (!hasAnyInput) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Informe ao menos um arquivo de entrada 05C (--payment-types, --schedules, --habilitacoes, --agenda ou --services-commissions).",
      );
    }
  }

  return args;
}

export async function runMigration05CCli(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): Promise<{ exitCode: number; stdout: string; output?: Cli05CExecutionOutput }> {
  const args = parseCli05CArgs(argv, env);
  if (args.help) {
    return { exitCode: 0, stdout: CLI_05C_USAGE_TEXT };
  }

  if (args.offline) {
    const plan = await analyzeCutover05CFromDisk({
      paymentTypesJsonPath: args.paymentTypesPath,
      schedulesJsonPath: args.schedulesPath,
      habilitacoesJsonPath: args.habilitacoesPath,
      agendaJsonPath: args.agendaPath,
      preflightReferenceJsonPath: args.preflightReferencePath,
      servicesCommissionsJsonPath: args.servicesCommissionsPath,
      timezone: args.timezone,
      proposalEffectiveFrom: args.proposalEffectiveFrom,
      batchKind: args.batchKind,
    });

    const output: Cli05CExecutionOutput = {
      mode: args.mode,
      offline: true,
      wroteToDatabase: false,
      organizationSlug: args.orgSlug,
      locationSlug: args.locationSlug,
      previewSummary: plan.summary,
    };

    if (args.outputReportPath) {
      await mkdir(path.dirname(args.outputReportPath), { recursive: true });
      await writeFile(
        args.outputReportPath,
        JSON.stringify(output, null, 2),
        "utf8",
      );
    }

    return {
      exitCode: (output.previewSummary?.blockingErrors.length ?? 0) > 0 ? 2 : 0,
      stdout: JSON.stringify(output, null, 2),
      output,
    };
  }

  // Travamento obrigatório: CLI local 05C recusa qualquer banco remoto / produção
  assertIsolatedLocalDatabase(args.databaseUrl, "CLI local de migração 05C");

  const pool = new Pool({ connectionString: args.databaseUrl, ssl: false });
  try {
    const db = drizzle(pool, { schema });
    const scope = await resolveTenantScopeFor05C({
      db,
      orgSlug: args.orgSlug,
      locationSlug: args.locationSlug,
      allowDemoOrg: args.allowDemoOrg,
    });

    let output: Cli05CExecutionOutput;

    if (args.mode === "rollback") {
      const res = await executeRollback05C({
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
      const existing = await loadExistingTenantStateFor05C({
        db,
        organizationId: scope.organizationId,
        locationId: scope.locationId,
      });

      const plan = await analyzeCutover05CFromDisk({
        paymentTypesJsonPath: args.paymentTypesPath,
        schedulesJsonPath: args.schedulesPath,
        habilitacoesJsonPath: args.habilitacoesPath,
        agendaJsonPath: args.agendaPath,
        preflightReferenceJsonPath: args.preflightReferencePath,
        servicesCommissionsJsonPath: args.servicesCommissionsPath,
        timezone: args.timezone || scope.timezone,
        proposalEffectiveFrom: args.proposalEffectiveFrom,
        batchKind: args.batchKind,
        knownCustomerLegacyIds: new Set(existing.customerByLegacyId.keys()),
        knownProfessionalLegacyIds: new Set(
          existing.professionalByLegacyId.keys(),
        ),
        knownServiceLegacyIds: new Set(existing.serviceByLegacyId.keys()),
        existingWeeklyIntervalsByProfWeekday:
          existing.existingWeeklyIntervalsByProfWeekday,
        existingServiceLinksByPair: existing.existingServiceLinksByPair,
        baseServiceCommissionsFromDb:
          args.servicesCommissionsPath
            ? null
            : existing.baseServiceCommissionsFrom05A,
      });

      const dbStateHints = {
        existingLocationOperatingHoursCount:
          existing.existingLocationOperatingHoursCount,
        recommendDeriveLocationHoursIfEmpty:
          existing.existingLocationOperatingHoursCount === 0 &&
          plan.derivedLocationOperatingHours.length > 0 &&
          !args.deriveLocationHoursIfEmpty,
      };

      if (args.mode === "dry-run") {
        output = {
          mode: args.mode,
          offline: false,
          wroteToDatabase: false,
          organizationSlug: scope.organizationSlug,
          locationSlug: scope.locationSlug,
          dbStateHints,
          previewSummary: plan.summary,
        };
      } else {
        const res = await executeApply05C({
          db,
          organizationId: scope.organizationId,
          locationId: scope.locationId,
          plan,
          options: {
            deriveLocationOperatingHoursIfEmpty: args.deriveLocationHoursIfEmpty,
            reconcileExistingCommandItemLinks:
              args.reconcileExistingCommandItemLinks,
            enableBookingsForLegacyProfessionalIds:
              args.enableBookingsForLegacyIds,
          },
        });
        output = {
          mode: args.mode,
          offline: false,
          wroteToDatabase: !res.deduplicated,
          organizationSlug: scope.organizationSlug,
          locationSlug: scope.locationSlug,
          dbStateHints,
          applyResult: res,
        };
      }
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
      exitCode: (output.previewSummary?.blockingErrors.length ?? 0) > 0 ? 2 : 0,
      stdout: JSON.stringify(output, null, 2),
      output,
    };
  } finally {
    await pool.end();
  }
}

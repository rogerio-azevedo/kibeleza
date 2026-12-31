import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "@/db/schema";
import type { LegacyDataset } from "@/db/schema/migration";
import { assertIsolatedLocalDatabase } from "@/lib/db-url";
import { DomainError } from "@/lib/errors";
import { formatCurrencyCentsPtBr } from "@/lib/money";
import {
  analyzeMigrationSources,
  type AggregatedPreviewReport,
  type AnalyzedMigrationPlan,
  type DatasetSourcePair,
} from "./analyzer";
import { DEFAULT_LEGACY_TIMEZONE } from "./constants";
import {
  executeApplyForScope,
  executePreviewForScope,
  executeRollbackForScope,
  executeStageForScope,
  resolveTenantScopeForLocalCli,
  type ApplyMigrationResultDTO,
  type RollbackMigrationResultDTO,
} from "./engine-db";
import { loadPendingsManifestFromDisk } from "./pendings-manifest";
import { loadSourceFileFromDisk } from "./reader";
import {
  exportLocalDecisionReviewFiles,
  type LocalReviewExportSummary,
} from "./review-exporter";

export type CliMode = "dry_run" | "stage" | "apply" | "rollback";

export type ParsedCliArgs = {
  help: boolean;
  mode: CliMode;
  offline: boolean;
  orgSlug: string;
  locationSlug: string;
  timezone: string;
  databaseUrl: string;
  json: boolean;
  outputReportPath: string | null;
  exportReviewDir: string | null;
  holdRemoved: boolean;
  allowIncompleteLegacyPhone: boolean;
  allowSeparateProfessionalContact: boolean;
  pendingsManifestPath: string | null;
  confirmLocalWrite: boolean;
  allowDemoOrg: boolean;
  approveUpdates: boolean;
  rollbackBatchId: string | null;
  rollbackReason: string | null;
  files: Partial<Record<LegacyDataset, { primary: string; ids?: string }>>;
};

export type CliExecutionOutput = {
  mode: CliMode;
  offline: boolean;
  organizationSlug: string;
  locationSlug: string;
  wroteToDatabase: boolean;
  report?: AggregatedPreviewReport;
  reviewExport?: LocalReviewExportSummary;
  batchId?: string;
  alreadyApplied?: boolean;
  executionCounts?: ApplyMigrationResultDTO["executionCounts"];
  rollback?: RollbackMigrationResultDTO;
};

export const CLI_USAGE_TEXT = `
Ki Beleza — CLI Local de Migração 05A (AppBeleza)
Modo padrão: dry-run (ZERO escrita em banco; saída exclusivamente agregada, sem PII).

USO:
  npm run migrate:05a -- --org <slug> --location <slug> [--offline] [arquivos...]

OBRIGATÓRIOS:
  --org <slug>                   Slug da organização alvo (ex.: escovato)
  --location <slug>              Slug da unidade alvo (ex.: matriz)

MODOS DE EXECUÇÃO:
  (padrão)                       dry-run sem gravação (lê banco local se não passar --offline)
  --offline                      dry-run 100% offline sem conexão com banco de dados
  --stage --confirm-local-write  grava apenas staging/lote no PG local descartável (zero writes operacionais)
  --apply --confirm-local-write  aplica base 05A em transação no PG local descartável (recusa URL remota/prod)
  --rollback <batchId> --reason "<motivo>" --confirm-local-write
                                 reverte apenas registros criados pelo lote (preserva entidades em uso)

ARQUIVOS DE ENTRADA (.xlsx ou .json):
  --customers-active <path>          [--customers-active-ids <path>]
  --customers-removed <path>         [--customers-removed-ids <path>]
  --professionals-active <path>      [--professionals-active-ids <path>]
  --professionals-removed <path>     [--professionals-removed-ids <path>]
  --services <path>                  [--services-ids <path>]
  --packages-catalog <path>          (prévia em staging — não cria serviços/créditos)
  --combos-catalog <path>            (prévia em staging — não cria serviços/créditos)
  --package-sales <path>             (prévia em staging — não cria receita/pagamento/crédito)

OPÇÕES ADICIONAIS:
  --timezone <iana>              Fuso horário do legado (padrão: America/Cuiaba)
  --database-url <url>           Sobrescreve DATABASE_URL (somente localhost/127.0.0.1)
  --json                         Imprime relatório estritamente agregado em JSON (zero PII)
  --output-report <path>         Salva relatório agregado JSON em arquivo local
  --export-review-dir <dir>      Salva CSVs privados locais (ex.: data/reports/revisao_05a) com itens para decisão humana (zero PII no stdout)
  --hold-removed                 Segura clientes/profissionais removidos para decisão posterior (não importa)
  --allow-incomplete-legacy-phone
                                 [OPT-IN] Permite clientes legados sem celular válido em estado explícito pending_phone (telefone nulo + etiqueta Corrigir cadastro; nunca inventa telefone)
  --allow-separate-professional-contact
                                 [OPT-IN] Preserva profissional em identidade separada quando contato coincide com cliente (sem login/convite/papel/mescla + etiqueta Corrigir cadastro)
  --pendings-manifest <path>     [OPT-IN] Manifesto JSON local de pendências por dataset + ID legado + motivo (anexa etiqueta Corrigir cadastro de forma auditável)
  --approve-updates              Permite atualizar registros já mapeados cujo conteúdo mudou
  --allow-demo-org               Permite inspecionar/executar em slug demo local (bloqueado por padrão)
  --help, -h                     Exibe esta ajuda
`.trim();

function requireNextValue(argv: readonly string[], index: number, flag: string): string {
  const val = argv[index + 1];
  if (!val || val.startsWith("--")) {
    throw new DomainError("VALIDATION_ERROR", `A opção ${flag} exige um valor.`);
  }
  return val;
}

export function parseCliArgs(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): ParsedCliArgs {
  let help = false;
  let mode: CliMode = "dry_run";
  let offline = false;
  let orgSlug = "";
  let locationSlug = "";
  let timezone = DEFAULT_LEGACY_TIMEZONE;
  let databaseUrl = env.DATABASE_URL ?? "";
  let json = false;
  let outputReportPath: string | null = null;
  let exportReviewDir: string | null = null;
  let holdRemoved = false;
  let allowIncompleteLegacyPhone = false;
  let allowSeparateProfessionalContact = false;
  let pendingsManifestPath: string | null = null;
  let confirmLocalWrite = false;
  let allowDemoOrg = false;
  let approveUpdates = false;
  let rollbackBatchId: string | null = null;
  let rollbackReason: string | null = null;

  const files: ParsedCliArgs["files"] = {};

  const setPrimary = (ds: LegacyDataset, filePath: string) => {
    files[ds] = { ...(files[ds] ?? { primary: filePath }), primary: filePath };
  };
  const setIds = (ds: LegacyDataset, filePath: string) => {
    const existing = files[ds];
    if (existing) {
      existing.ids = filePath;
    } else {
      files[ds] = { primary: "", ids: filePath };
    }
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    switch (arg) {
      case "--help":
      case "-h":
        help = true;
        break;
      case "--offline":
        offline = true;
        break;
      case "--dry-run":
        mode = "dry_run";
        break;
      case "--stage":
        mode = "stage";
        break;
      case "--apply":
        mode = "apply";
        break;
      case "--rollback":
        mode = "rollback";
        rollbackBatchId = requireNextValue(argv, i, arg);
        i += 1;
        break;
      case "--reason":
        rollbackReason = requireNextValue(argv, i, arg);
        i += 1;
        break;
      case "--org":
        orgSlug = requireNextValue(argv, i, arg).trim();
        i += 1;
        break;
      case "--location":
        locationSlug = requireNextValue(argv, i, arg).trim();
        i += 1;
        break;
      case "--timezone":
        timezone = requireNextValue(argv, i, arg).trim();
        i += 1;
        break;
      case "--database-url":
        databaseUrl = requireNextValue(argv, i, arg).trim();
        i += 1;
        break;
      case "--json":
        json = true;
        break;
      case "--output-report":
        outputReportPath = requireNextValue(argv, i, arg).trim();
        i += 1;
        break;
      case "--export-review-dir":
        exportReviewDir = requireNextValue(argv, i, arg).trim();
        i += 1;
        break;
      case "--hold-removed":
        holdRemoved = true;
        break;
      case "--allow-incomplete-legacy-phone":
        allowIncompleteLegacyPhone = true;
        break;
      case "--allow-separate-professional-contact":
        allowSeparateProfessionalContact = true;
        break;
      case "--pendings-manifest":
        pendingsManifestPath = requireNextValue(argv, i, arg).trim();
        i += 1;
        break;
      case "--confirm-local-write":
        confirmLocalWrite = true;
        break;
      case "--allow-demo-org":
        allowDemoOrg = true;
        break;
      case "--approve-updates":
        approveUpdates = true;
        break;
      case "--customers-active":
        setPrimary("customers_active", requireNextValue(argv, i, arg));
        i += 1;
        break;
      case "--customers-active-ids":
        setIds("customers_active", requireNextValue(argv, i, arg));
        i += 1;
        break;
      case "--customers-removed":
        setPrimary("customers_removed", requireNextValue(argv, i, arg));
        i += 1;
        break;
      case "--customers-removed-ids":
        setIds("customers_removed", requireNextValue(argv, i, arg));
        i += 1;
        break;
      case "--professionals-active":
        setPrimary("professionals_active", requireNextValue(argv, i, arg));
        i += 1;
        break;
      case "--professionals-active-ids":
        setIds("professionals_active", requireNextValue(argv, i, arg));
        i += 1;
        break;
      case "--professionals-removed":
        setPrimary("professionals_removed", requireNextValue(argv, i, arg));
        i += 1;
        break;
      case "--professionals-removed-ids":
        setIds("professionals_removed", requireNextValue(argv, i, arg));
        i += 1;
        break;
      case "--services":
        setPrimary("services", requireNextValue(argv, i, arg));
        i += 1;
        break;
      case "--services-ids":
        setIds("services", requireNextValue(argv, i, arg));
        i += 1;
        break;
      case "--packages-catalog":
        setPrimary("packages_catalog", requireNextValue(argv, i, arg));
        i += 1;
        break;
      case "--combos-catalog":
        setPrimary("combos_catalog", requireNextValue(argv, i, arg));
        i += 1;
        break;
      case "--package-sales":
        setPrimary("package_sales", requireNextValue(argv, i, arg));
        i += 1;
        break;
      default:
        throw new DomainError("VALIDATION_ERROR", `Opção desconhecida: ${arg}`);
    }
  }

  if (help) {
    return {
      help: true,
      mode,
      offline,
      orgSlug,
      locationSlug,
      timezone,
      databaseUrl,
      json,
      outputReportPath,
      exportReviewDir,
      holdRemoved,
      allowIncompleteLegacyPhone,
      allowSeparateProfessionalContact,
      pendingsManifestPath,
      confirmLocalWrite,
      allowDemoOrg,
      approveUpdates,
      rollbackBatchId,
      rollbackReason,
      files,
    };
  }

  if (!orgSlug || !locationSlug) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Seleção explícita do tenant é obrigatória: informe --org <slug> e --location <slug>.",
    );
  }

  if (offline && mode !== "dry_run") {
    throw new DomainError(
      "VALIDATION_ERROR",
      "O modo --offline só pode ser usado com dry-run (sem escrita).",
    );
  }

  if (mode !== "dry_run" && !confirmLocalWrite) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `O modo --${mode} exige confirmação explícita --confirm-local-write (dry-run é o padrão sem gravação).`,
    );
  }

  if (mode === "rollback") {
    if (!rollbackBatchId || !rollbackReason || rollbackReason.trim().length < 3) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "O modo --rollback exige <batchId> e --reason \"<motivo>\" (mínimo 3 caracteres).",
      );
    }
  } else {
    const fileEntries = Object.entries(files);
    if (fileEntries.length === 0) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Informe ao menos um arquivo de entrada (--customers-active, --services, etc.).",
      );
    }
    for (const [ds, entry] of fileEntries) {
      if (!entry.primary) {
        throw new DomainError(
          "VALIDATION_ERROR",
          `Arquivo complementar de IDs informado para ${ds} sem o arquivo primário correspondente.`,
        );
      }
    }
  }

  return {
    help: false,
    mode,
    offline,
    orgSlug,
    locationSlug,
    timezone,
    databaseUrl,
    json,
    outputReportPath,
    exportReviewDir,
    holdRemoved,
    allowIncompleteLegacyPhone,
    allowSeparateProfessionalContact,
    pendingsManifestPath,
    confirmLocalWrite,
    allowDemoOrg,
    approveUpdates,
    rollbackBatchId,
    rollbackReason,
    files,
  };
}

/**
 * Formata o relatório estritamente agregado em texto legível (ZERO PII).
 */
export function formatAggregatedReportHuman(output: CliExecutionOutput): string {
  const lines: string[] = [];
  lines.push("==================================================================");
  lines.push("Ki Beleza — Relatório Agregado de Migração 05A (ZERO PII)");
  lines.push("==================================================================");
  lines.push(
    `Tenant alvo:       ${output.organizationSlug} / ${output.locationSlug}`,
  );
  lines.push(
    `Modo:              ${output.mode}${output.offline ? " (offline / sem conexão DB)" : ""}`,
  );
  lines.push(
    `Escrita em banco:  ${output.wroteToDatabase ? "SIM (ambiente local)" : "NÃO (somente leitura / dry-run)"}`,
  );

  if (output.batchId) {
    lines.push(`Lote ID:           ${output.batchId}`);
  }
  if (output.alreadyApplied) {
    lines.push("Idempotência:      Lote com mesmo checksum já aplicado (0 duplicações).");
  }

  if (output.rollback) {
    lines.push("");
    lines.push("--- Rollback Cirúrgico ---");
    lines.push(`Status:            ${output.rollback.status}`);
    lines.push(
      `Removidos:         clientes=${output.rollback.deletedCounts.customerProfiles}, profissionais=${output.rollback.deletedCounts.professionalProfiles}, equipe=${output.rollback.deletedCounts.staffMembers}, serviços=${output.rollback.deletedCounts.services}, regras=${output.rollback.deletedCounts.commissionRules}, pessoas=${output.rollback.deletedCounts.persons}, pendências=${output.rollback.deletedCounts.registrationPendings}`,
    );
    lines.push(
      `Preservados (uso): clientes=${output.rollback.preservedInUseCounts.customerProfiles}, profissionais=${output.rollback.preservedInUseCounts.professionalProfiles}, serviços=${output.rollback.preservedInUseCounts.services}, regras=${output.rollback.preservedInUseCounts.commissionRules}, pessoas=${output.rollback.preservedInUseCounts.persons}`,
    );
    lines.push(`Mapeamentos rev.:  ${output.rollback.mappingsRolledBack}`);
    return lines.join("\n");
  }

  const r = output.report;
  if (!r) return lines.join("\n");

  lines.push(`Parser / Origem:   ${r.parserVersion} / ${r.sourceSystem}`);
  lines.push(`Checksum lote:     ${r.manifestChecksum}`);
  lines.push(`Timezone:          ${r.timezone}`);
  lines.push(
    `Linhas totais:     ${r.totalRowsAllDatasets} (base 05A: ${r.baseCoreRowsTotal} | catálogos/vendas complementares: ${r.complementaryCatalogRowsTotal})`,
  );
  lines.push("");

  lines.push("--- Arquivos Lidos (Manifesto) ---");
  for (const f of r.sourceFiles) {
    lines.push(
      `  • ${f.dataset}: ${f.filename} (${f.format}, ${f.rowCount} linhas, sha256=${f.sha256.slice(0, 12)}...)${f.idFileFilename ? ` + IDs: ${f.idFileFilename}` : ""}`,
    );
  }

  lines.push("");
  lines.push("--- Resumo por Classificação ---");
  for (const [cls, count] of Object.entries(r.totalsByClassification)) {
    if (count > 0) {
      lines.push(`  • ${cls}: ${count}`);
    }
  }

  lines.push("");
  lines.push("--- Prontidão de Importação ---");
  lines.push(`  • Base importável diretamente:    ${r.importReadiness.importableBaseRows}`);
  lines.push(`  • Retidos para revisão/conflito:  ${r.importReadiness.blockedOrReviewRows}`);
  lines.push(`  • Dados inválidos (sem inventar): ${r.importReadiness.invalidRows}`);
  lines.push(`  • Somente prévia em staging:      ${r.importReadiness.stagedPreviewOnlyRows}`);

  if (r.qualityMetrics.customers.totalRows > 0) {
    const c = r.qualityMetrics.customers;
    lines.push("");
    lines.push("--- Qualidade: Clientes ---");
    lines.push(
      `  • Total: ${c.totalRows} (ativos=${c.activeRows}, removidos=${c.removedRows}, IDs oficiais distintos=${c.distinctOfficialIds})`,
    );
    lines.push(
      `  • CPF: ausentes=${c.missingCpfCount}, inválidos=${c.invalidCpfCount} | E-mail: ausentes=${c.missingEmailCount}, inválidos=${c.invalidEmailCount}`,
    );
    lines.push(
      `  • Telefone: curtos(<10d)=${c.shortPhoneCount}, outros inválidos=${c.invalidPhoneCount} | DDIs=${JSON.stringify(c.ddiDistribution)}`,
    );
    lines.push(
      `  • Tupla repetida c/ IDs distintos=${c.duplicateTupleDistinctIdCount} | Telefone família=${c.sharedPhoneFamilyCandidateCount} | Homônimos=${c.homonymCandidateCount}`,
    );
    lines.push(
      `  • Sobreposição removido×ativo=${c.removedOverlapActiveCount} (conflito CPF=${c.removedActiveCpfConflictCount})`,
    );
    if (c.registeredAtMinDateIso || c.registeredAtMaxDateIso) {
      lines.push(
        `  • Faixa de cadastro ativo: ${c.registeredAtMinDateIso ?? "?"} .. ${c.registeredAtMaxDateIso ?? "?"}`,
      );
    }
  }

  if (r.qualityMetrics.professionals.totalRows > 0) {
    const p = r.qualityMetrics.professionals;
    lines.push("");
    lines.push("--- Qualidade: Profissionais ---");
    lines.push(
      `  • Total: ${p.totalRows} (ativos=${p.activeRows}, removidos=${p.removedRows}, IDs distintos=${p.distinctOfficialIds})`,
    );
    lines.push(
      `  • Marcador Gestor legado: ${p.legacyManagerFlagCount} (ativos=${p.activeManagerFlagCount}) — NENHUM papel/login concedido`,
    );
    lines.push(
      `  • Disp vazio=${p.emptyDispCount} | Vínculo cliente por CPF=${p.matchedExistingCustomerByCpfCount} | Candidatos p/ revisão=${p.candidateCustomerReviewCount}`,
    );
  }

  if (r.qualityMetrics.services.totalRows > 0) {
    const s = r.qualityMetrics.services;
    lines.push("");
    lines.push("--- Qualidade: Serviços ---");
    lines.push(
      `  • Total: ${s.totalRows} (IDs distintos=${s.distinctOfficialIds}, nomes distintos=${s.distinctNamesCount})`,
    );
    lines.push(
      `  • Sem categoria=${s.missingCategoryCount} | Sem disponibilidade=${s.missingAvailabilityCount} | Apresentação=${JSON.stringify(s.presentationFlagDistribution)}`,
    );
    lines.push(
      `  • Duração: ${s.durationMinMinutes ?? "?"}–${s.durationMaxMinutes ?? "?"} min (fora de 5–600: ${s.outOfRangeDurationCount})`,
    );
    lines.push(
      `  • Comissão: 60%=${s.commissionDistribution.bps6000}, 50%=${s.commissionDistribution.bps5000}, 100%=${s.commissionDistribution.bps10000}, vazias=${s.commissionDistribution.empty}, outras=${s.commissionDistribution.other}, inválidas=${s.commissionDistribution.invalid}`,
    );
  }

  const pk = r.qualityMetrics.packagesPreview;
  if (
    pk.packagesCatalogCount > 0 ||
    pk.combosCatalogCount > 0 ||
    pk.packageSalesCount > 0
  ) {
    lines.push("");
    lines.push("--- Prévia Staging: Pacotes, Combos e Vendas (ZERO receita/crédito automático) ---");
    lines.push(
      `  • Catálogo: ${pk.packagesCatalogCount} pacotes, ${pk.combosCatalogCount} combos (composição pendente)`,
    );
    lines.push(
      `  • Vendas: ${pk.packageSalesCount} (vínculo cliente=${pk.salesLinkedToCustomerCount}, vínculo pacote=${pk.salesLinkedToPackageCount}, órfãos cliente=${pk.orphanCustomerSalesCount}, órfãos pacote=${pk.orphanPackageSalesCount})`,
    );
    lines.push(
      `  • Sessões: contratadas=${pk.totalContractedSessions}, usadas=${pk.totalUsedSessions}, restantes=${pk.totalRemainingSessions} em ${pk.salesWithRemainingSessionsCount} vendas (divergências=${pk.sessionCountMismatchCount})`,
    );
    lines.push(
      `  • Valores preservados: crédito original=${formatCurrencyCentsPtBr(pk.totalOriginalCreditCents)}, vendas informadas=${formatCurrencyCentsPtBr(pk.totalReportedSaleValueCents)} (não proporcionais=${pk.nonProportionalCreditCount})`,
    );
    if (pk.anomalousExpiryCount > 0) {
      lines.push(
        `  • Validades anômalas p/ revisão: ${pk.anomalousExpiryCount} (anos: ${pk.anomalousExpiryYears.join(", ")})`,
      );
    }
  }

  if (
    r.pendingsSummary.totalPendingsToOpen > 0 ||
    r.pendingsSummary.manifestEntriesTotal > 0 ||
    r.pendingsSummary.allowIncompleteLegacyPhone ||
    r.pendingsSummary.allowSeparateProfessionalContact
  ) {
    const ps = r.pendingsSummary;
    lines.push("");
    lines.push("--- Pendências Cadastrais Explicitadas (ZERO PII) ---");
    lines.push(
      `  • Opt-ins ativos: allowIncompleteLegacyPhone=${ps.allowIncompleteLegacyPhone}, allowSeparateProfessionalContact=${ps.allowSeparateProfessionalContact}`,
    );
    lines.push(
      `  • Total pendências a abrir: ${ps.totalPendingsToOpen} (celulares pendentes=${ps.incompleteLegacyPhoneCount}, prof. contato separado=${ps.separateProfessionalContactCount})`,
    );
    if (ps.manifestFilename) {
      lines.push(
        `  • Manifesto local: ${ps.manifestFilename} (entradas=${ps.manifestEntriesTotal}, vinculadas=${ps.manifestMatchedCount}, não localizadas=${ps.manifestUnmatchedCount})`,
      );
    }
    if (Object.keys(ps.byReasonCode).length > 0) {
      lines.push(`  • Por motivo: ${JSON.stringify(ps.byReasonCode)}`);
    }
  }

  if (output.executionCounts) {
    const e = output.executionCounts;
    lines.push("");
    lines.push("--- Execução Aplicada (Banco Local) ---");
    lines.push(
      `  • Clientes: criados=${e.customersCreated}, atualizados=${e.customersUpdated}, vinculados=${e.customersLinked}`,
    );
    lines.push(
      `  • Profissionais: criados=${e.professionalsCreated}, atualizados=${e.professionalsUpdated}, vinculados=${e.professionalsLinked}`,
    );
    lines.push(
      `  • Serviços: criados=${e.servicesCreated}, atualizados=${e.servicesUpdated}, regras comissão=${e.commissionRulesCreated}`,
    );
    lines.push(
      `  • Pendências abertas=${e.pendingsOpened}, staging preview-only=${e.stagedPreviewOnly}, inalterados=${e.skippedUnchanged}, revisão=${e.skippedReview}, inválidos=${e.skippedInvalid}`,
    );
  }

  if (Object.keys(r.reasonCodeHistogram).length > 0) {
    lines.push("");
    lines.push("--- Histograma de Códigos de Motivo ---");
    for (const [code, count] of Object.entries(r.reasonCodeHistogram).sort(
      (a, b) => b[1] - a[1],
    )) {
      lines.push(`  • ${code}: ${count}`);
    }
  }

  if (output.reviewExport) {
    lines.push("");
    lines.push("--- Planilhas Locais Separadas para Decisão (pasta privada local, ZERO PII no terminal) ---");
    for (const f of output.reviewExport.filesWritten) {
      lines.push(`  • ${f.filename}: ${f.rowCount} linha(s) — ${f.purpose}`);
    }
  }

  if (r.gapsAndBlockers.length > 0) {
    lines.push("");
    lines.push("--- Lacunas e Bloqueadores Identificados ---");
    for (const gap of r.gapsAndBlockers) {
      lines.push(`  ! ${gap}`);
    }
  }

  return lines.join("\n");
}

async function loadAllSourcesFromArgs(
  parsed: ParsedCliArgs,
): Promise<Partial<Record<LegacyDataset, DatasetSourcePair>>> {
  const sources: Partial<Record<LegacyDataset, DatasetSourcePair>> = {};
  for (const [dsKey, entry] of Object.entries(parsed.files)) {
    const dataset = dsKey as LegacyDataset;
    if (!entry) continue;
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

export async function runMigration05ACli(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): Promise<{ exitCode: number; stdout: string; output?: CliExecutionOutput }> {
  const parsed = parseCliArgs(argv, env);

  if (parsed.help) {
    return { exitCode: 0, stdout: CLI_USAGE_TEXT };
  }

  const pendingsManifest = parsed.pendingsManifestPath
    ? await loadPendingsManifestFromDisk(parsed.pendingsManifestPath)
    : null;

  let output: CliExecutionOutput;
  let analyzedPlanForReview: AnalyzedMigrationPlan | null = null;

  if (parsed.offline) {
    const sources = await loadAllSourcesFromArgs(parsed);
    const analyzed = analyzeMigrationSources({
      sources,
      timezone: parsed.timezone,
      holdRemoved: parsed.holdRemoved,
      allowIncompleteLegacyPhone: parsed.allowIncompleteLegacyPhone,
      allowSeparateProfessionalContact: parsed.allowSeparateProfessionalContact,
      pendingsManifest,
    });
    analyzedPlanForReview = analyzed;
    output = {
      mode: "dry_run",
      offline: true,
      organizationSlug: parsed.orgSlug,
      locationSlug: parsed.locationSlug,
      wroteToDatabase: false,
      report: analyzed.report,
    };
  } else {
    // Bloqueio estrito contra banco remoto/produção nesta etapa 05A
    assertIsolatedLocalDatabase(parsed.databaseUrl, "migrate:05a");

    const pool = new Pool({
      connectionString: parsed.databaseUrl,
      max: 2,
      ssl: false,
    });
    const db = drizzle(pool, { schema });

    try {
      const scope = await resolveTenantScopeForLocalCli(db, {
        organizationSlug: parsed.orgSlug,
        locationSlug: parsed.locationSlug,
        allowDemoOrganization:
          parsed.allowDemoOrg || parsed.mode === "dry_run",
      });

      if (parsed.mode === "rollback") {
        const rollback = await executeRollbackForScope(db, {
          scope,
          batchId: parsed.rollbackBatchId!,
          reason: parsed.rollbackReason!,
        });
        output = {
          mode: "rollback",
          offline: false,
          organizationSlug: parsed.orgSlug,
          locationSlug: parsed.locationSlug,
          wroteToDatabase: true,
          batchId: rollback.batchId,
          rollback,
        };
      } else {
        const sources = await loadAllSourcesFromArgs(parsed);
        if (parsed.mode === "dry_run") {
          const analyzed = await executePreviewForScope(db, {
            scope,
            sources,
            holdRemoved: parsed.holdRemoved,
            allowIncompleteLegacyPhone: parsed.allowIncompleteLegacyPhone,
            allowSeparateProfessionalContact:
              parsed.allowSeparateProfessionalContact,
            pendingsManifest,
          });
          analyzedPlanForReview = analyzed;
          output = {
            mode: "dry_run",
            offline: false,
            organizationSlug: parsed.orgSlug,
            locationSlug: parsed.locationSlug,
            wroteToDatabase: false,
            report: analyzed.report,
          };
        } else if (parsed.mode === "stage") {
          const staged = await executeStageForScope(db, {
            scope,
            sources,
            holdRemoved: parsed.holdRemoved,
            allowIncompleteLegacyPhone: parsed.allowIncompleteLegacyPhone,
            allowSeparateProfessionalContact:
              parsed.allowSeparateProfessionalContact,
            pendingsManifest,
          });
          analyzedPlanForReview = staged.plan;
          output = {
            mode: "stage",
            offline: false,
            organizationSlug: parsed.orgSlug,
            locationSlug: parsed.locationSlug,
            wroteToDatabase: true,
            batchId: staged.batchId,
            report: staged.plan.report,
          };
        } else {
          const applied = await executeApplyForScope(db, {
            scope,
            sources,
            options: {
              approveUpdates: parsed.approveUpdates,
              allowDemoOrganization: parsed.allowDemoOrg,
              holdRemoved: parsed.holdRemoved,
              allowIncompleteLegacyPhone: parsed.allowIncompleteLegacyPhone,
              allowSeparateProfessionalContact:
                parsed.allowSeparateProfessionalContact,
              pendingsManifest,
            },
          });
          output = {
            mode: "apply",
            offline: false,
            organizationSlug: parsed.orgSlug,
            locationSlug: parsed.locationSlug,
            wroteToDatabase: !applied.alreadyApplied,
            batchId: applied.batchId,
            alreadyApplied: applied.alreadyApplied,
            report: applied.report,
            executionCounts: applied.executionCounts,
          };
        }
      }
    } finally {
      await pool.end();
    }
  }

  if (parsed.exportReviewDir && analyzedPlanForReview) {
    output.reviewExport = await exportLocalDecisionReviewFiles({
      plan: analyzedPlanForReview,
      outputDir: parsed.exportReviewDir,
    });
  }

  if (parsed.outputReportPath) {
    const resolved = path.resolve(parsed.outputReportPath);
    await mkdir(path.dirname(resolved), { recursive: true });
    await writeFile(resolved, `${JSON.stringify(output, null, 2)}\n`, "utf8");
  }

  const stdout = parsed.json
    ? JSON.stringify(output, null, 2)
    : formatAggregatedReportHuman(output);

  return { exitCode: 0, stdout, output };
}

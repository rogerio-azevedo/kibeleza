import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { formatBpsPercentPtBr, formatCurrencyCentsPtBr } from "@/lib/money";
import type {
  AnalyzedMigrationPlan,
  NormalizedCustomerPayload,
  NormalizedProfessionalPayload,
  NormalizedServicePayload,
  StagedRowPlan,
} from "./analyzer";
import { REASON_CODES } from "./constants";

const REASON_LABELS_PT_BR: Record<string, string> = {
  [REASON_CODES.INVALID_PHONE_MISSING]: "Celular em branco",
  [REASON_CODES.INVALID_PHONE_TOO_SHORT]: "Celular curto (sem DDD ou incompleto)",
  [REASON_CODES.INVALID_PHONE_FORMAT]: "Celular em formato inválido",
  [REASON_CODES.INVALID_SECONDARY_PHONE]: "Telefone secundário inválido",
  [REASON_CODES.INVALID_CPF]: "CPF inválido",
  [REASON_CODES.INVALID_EMAIL]: "E-mail inválido",
  [REASON_CODES.INVALID_BIRTH_DATE]: "Data de nascimento inválida",
  [REASON_CODES.INVALID_ADDRESS_CEP]: "CEP inválido",
  [REASON_CODES.INVALID_ADDRESS_STATE]: "UF inválida",
  [REASON_CODES.DUPLICATE_CPF_IN_BATCH]: "CPF repetido na planilha",
  [REASON_CODES.CPF_CONFLICT_WITH_EXISTING]: "CPF já cadastrado no sistema",
  [REASON_CODES.SHARED_TUPLE_DISTINCT_LEGACY_ID]:
    "Cadastro duplicado com IDs diferentes no AppBeleza",
  [REASON_CODES.CONFLICT_REMOVED_ACTIVE_CPF_OVERLAP]:
    "Mesmo CPF em cliente ativo e removido",
  [REASON_CODES.REMOVED_HELD_FOR_LATER_DECISION]:
    "Removido segurado para decisão posterior",
  [REASON_CODES.LEGACY_MANAGER_FLAG_NOT_GRANTED]:
    "Marcado como Gestor no AppBeleza (confirmar se terá acesso)",
  [REASON_CODES.CANDIDATE_EXISTING_CUSTOMER_NEEDS_REVIEW]:
    "Mesmo contato de um cliente (confirmar se é a mesma pessoa)",
  [REASON_CODES.COMMISSION_100_REQUIRES_REVIEW]:
    "Comissão em 100% (confirmar se está correta)",
  [REASON_CODES.COMMISSION_EMPTY_UNCONFIGURED]:
    "Comissão em branco (fica sem regra até definir)",
  [REASON_CODES.INVALID_PRICE_FORMAT]: "Preço em formato inválido",
  [REASON_CODES.INVALID_DURATION_FORMAT]: "Duração em formato inválido",
  [REASON_CODES.INVALID_DURATION_OUT_OF_RANGE]:
    "Duração fora da faixa permitida (5 a 600 min)",
  [REASON_CODES.INVALID_COMMISSION_FORMAT]: "Comissão em formato inválido",
  [REASON_CODES.SERVICE_NAME_CONFLICT_WITH_EXISTING]:
    "Serviço com mesmo nome já existe no sistema",
  [REASON_CODES.SERVICE_DUPLICATE_NAME_IN_BATCH]:
    "Nome de serviço repetido na planilha",
};

function labelReason(code: string): string {
  return REASON_LABELS_PT_BR[code] ?? code;
}

/**
 * Escapa célula CSV (separador `;` padrão Excel pt-BR) com neutralização contra
 * CSV/Excel Formula Injection (`=`, `+`, `-`, `@`, `\t`, `\r`).
 */
export function escapeExcelCsvCell(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return "";
  let text = String(raw).replace(/\r?\n/g, " ").trim();
  if (/^[=+\-@\t]/.test(text)) {
    text = `'${text}`;
  }
  if (text.includes(";") || text.includes('"')) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function buildCsvWithBom(
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>,
): string {
  const lines = [
    headers.map(escapeExcelCsvCell).join(";"),
    ...rows.map((r) => r.map(escapeExcelCsvCell).join(";")),
  ];
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export type LocalReviewExportSummary = {
  outputDirectory: string;
  filesWritten: Array<{
    filename: string;
    rowCount: number;
    purpose: string;
  }>;
  counts: {
    customersNeedingDecision: number;
    customersInvalidPhoneOrCpf: number;
    customersDuplicateTupleDistinctId: number;
    customersOtherConflicts: number;
    professionalsForReview: number;
    servicesForReview: number;
  };
};

function customerNeedsDecision(plan: StagedRowPlan): boolean {
  if (
    plan.dataset !== "customers_active" &&
    plan.dataset !== "customers_removed"
  ) {
    return false;
  }
  return (
    plan.classification === "invalid_data" ||
    plan.classification === "unimportable" ||
    plan.classification === "duplicate_tuple_distinct_id" ||
    plan.classification === "duplicate_in_batch" ||
    plan.classification === "conflict_requires_review" ||
    plan.classification === "proposed_update"
  );
}

function professionalNeedsReview(plan: StagedRowPlan): boolean {
  if (
    plan.dataset !== "professionals_active" &&
    plan.dataset !== "professionals_removed"
  ) {
    return false;
  }
  return (
    plan.classification === "invalid_data" ||
    plan.classification === "conflict_requires_review" ||
    plan.classification === "duplicate_in_batch" ||
    plan.reasonCodes.includes(REASON_CODES.LEGACY_MANAGER_FLAG_NOT_GRANTED)
  );
}

function serviceNeedsReview(plan: StagedRowPlan): boolean {
  if (plan.dataset !== "services") return false;
  return (
    plan.classification === "invalid_data" ||
    plan.classification === "conflict_requires_review" ||
    plan.classification === "duplicate_in_batch" ||
    plan.reasonCodes.includes(REASON_CODES.COMMISSION_100_REQUIRES_REVIEW) ||
    plan.reasonCodes.includes(REASON_CODES.COMMISSION_EMPTY_UNCONFIGURED)
  );
}

/**
 * Exporta EXCLUSIVAMENTE para pasta local privada (ex.: `data/reports/revisao_05a/`)
 * planilhas CSV prontas para Excel com os itens que exigem decisão do proprietário.
 * Retorna APENAS contagens agregadas (ZERO PII no retorno/stdout).
 */
export async function exportLocalDecisionReviewFiles(params: {
  plan: AnalyzedMigrationPlan;
  outputDir: string;
}): Promise<LocalReviewExportSummary> {
  const resolvedDir = path.resolve(params.outputDir);
  await mkdir(resolvedDir, { recursive: true });

  const customerRows: Array<Array<string | number | null>> = [];
  let customersInvalidPhoneOrCpf = 0;
  let customersDuplicateTupleDistinctId = 0;
  let customersOtherConflicts = 0;

  const professionalRows: Array<Array<string | number | null>> = [];
  const serviceRows: Array<Array<string | number | null>> = [];

  for (const plan of params.plan.rows) {
    if (customerNeedsDecision(plan)) {
      const p = plan.normalizedPayload as NormalizedCustomerPayload;
      const isInvalid =
        plan.classification === "invalid_data" ||
        plan.classification === "unimportable";
      const isDupTuple = plan.classification === "duplicate_tuple_distinct_id";
      if (isInvalid) customersInvalidPhoneOrCpf += 1;
      else if (isDupTuple) customersDuplicateTupleDistinctId += 1;
      else customersOtherConflicts += 1;

      const categoria = isInvalid
        ? "Dado inválido / incompleto"
        : isDupTuple
          ? "Cadastro duplicado (IDs diferentes)"
          : "Conflito / revisão";

      const motivos = plan.reasonCodes
        .filter(
          (c) =>
            c !== REASON_CODES.LEGACY_LOGIN_IGNORED_NO_AUTH &&
            c !== REASON_CODES.LEGACY_POINTS_METADATA_ONLY &&
            c !== REASON_CODES.REMOVED_CUSTOMER_PRESERVED_INACTIVE,
        )
        .map(labelReason)
        .join(" | ");

      customerRows.push([
        plan.dataset === "customers_active" ? "Ativo" : "Removido",
        plan.rowNumber,
        plan.legacyId ?? "(sem ID)",
        categoria,
        p.fullName,
        p.phoneDdi ?? "",
        p.phoneRaw ?? "(telefone inválido ou ausente)",
        p.cpf ?? "",
        p.email ?? "",
        motivos || plan.classification,
        "", // Coluna em branco para decisão de Rogério (ex.: Corrigir / Manter separado / Unir ao ID X / Ignorar)
      ]);
    } else if (professionalNeedsReview(plan)) {
      const p = plan.normalizedPayload as NormalizedProfessionalPayload;
      const motivos = plan.reasonCodes
        .filter(
          (c) =>
            c !== REASON_CODES.DISP_EMPTY_NOT_INFERRED &&
            c !== REASON_CODES.SCHEDULE_AND_SERVICES_PENDING_CONFIRMATION &&
            c !== REASON_CODES.REMOVED_PROFESSIONAL_PRESERVED_INACTIVE,
        )
        .map(labelReason)
        .join(" | ");

      professionalRows.push([
        plan.dataset === "professionals_active" ? "Ativo" : "Removido",
        plan.rowNumber,
        plan.legacyId ?? "(sem ID)",
        p.fullName,
        p.displayName,
        p.phoneRaw ?? "(telefone inválido ou ausente)",
        p.email ?? "",
        p.legacyIsManagerFlag ? "Sim" : "Não",
        motivos || plan.classification,
        "", // Decisão de Rogério
      ]);
    } else if (serviceNeedsReview(plan)) {
      const p = plan.normalizedPayload as NormalizedServicePayload;
      const motivos = plan.reasonCodes
        .filter(
          (c) =>
            c !== REASON_CODES.MISSING_CATEGORY_PENDING &&
            c !== REASON_CODES.BOOKABLE_PENDING_CONFIRMATION &&
            c !== REASON_CODES.COMMISSION_RULE_DEFERRED_PENDING_POLICY,
        )
        .map(labelReason)
        .join(" | ");

      serviceRows.push([
        plan.rowNumber,
        plan.legacyId ?? "(sem ID)",
        p.name,
        p.priceCents !== null ? formatCurrencyCentsPtBr(p.priceCents) : "",
        p.durationMinutes !== null ? `${p.durationMinutes} min` : "(inválida)",
        p.commissionBps !== null
          ? formatBpsPercentPtBr(p.commissionBps)
          : "(em branco)",
        motivos || plan.classification,
        "", // Decisão de Rogério (ex.: Confirmar % / Ajustar para X% / Manter sem comissão)
      ]);
    }
  }

  const filesWritten: LocalReviewExportSummary["filesWritten"] = [];

  const custFile = "clientes_decisao_pendente.csv";
  await writeFile(
    path.join(resolvedDir, custFile),
    buildCsvWithBom(
      [
        "Origem",
        "Linha",
        "ID_Legado",
        "Grupo",
        "Nome",
        "DDI",
        "Celular_Normalizado",
        "CPF_Valido",
        "Email",
        "Motivo",
        "Decisao_Rogerio",
      ],
      customerRows,
    ),
    "utf8",
  );
  filesWritten.push({
    filename: custFile,
    rowCount: customerRows.length,
    purpose:
      "Clientes com telefone curto/inválido, CPF inválido, duplicidade com IDs distintos ou conflitos",
  });

  const profFile = "profissionais_revisao.csv";
  await writeFile(
    path.join(resolvedDir, profFile),
    buildCsvWithBom(
      [
        "Origem",
        "Linha",
        "ID_Legado",
        "Nome",
        "Apelido",
        "Celular_Normalizado",
        "Email",
        "Marcador_Gestor_Legado",
        "Motivo",
        "Decisao_Rogerio",
      ],
      professionalRows,
    ),
    "utf8",
  );
  filesWritten.push({
    filename: profFile,
    rowCount: professionalRows.length,
    purpose:
      "Profissionais com marcador Gestor, contato coincidente com cliente ou dados inválidos",
  });

  const svcFile = "servicos_comissao_revisao.csv";
  await writeFile(
    path.join(resolvedDir, svcFile),
    buildCsvWithBom(
      [
        "Linha",
        "ID_Legado",
        "Servico",
        "Valor",
        "Duracao",
        "Comissao_Legado",
        "Motivo",
        "Decisao_Rogerio",
      ],
      serviceRows,
    ),
    "utf8",
  );
  filesWritten.push({
    filename: svcFile,
    rowCount: serviceRows.length,
    purpose:
      "Serviços com comissão 100%, comissão em branco ou duração/preço/nome para revisão",
  });

  const summary: LocalReviewExportSummary = {
    outputDirectory: path.basename(resolvedDir),
    filesWritten,
    counts: {
      customersNeedingDecision: customerRows.length,
      customersInvalidPhoneOrCpf,
      customersDuplicateTupleDistinctId,
      customersOtherConflicts,
      professionalsForReview: professionalRows.length,
      servicesForReview: serviceRows.length,
    },
  };

  await writeFile(
    path.join(resolvedDir, "resumo_revisao_agregado.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
    "utf8",
  );

  return summary;
}

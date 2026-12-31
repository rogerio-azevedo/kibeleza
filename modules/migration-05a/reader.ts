import crypto from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { LegacyDataset } from "@/db/schema/migration";
import { DomainError } from "@/lib/errors";
import {
  isForbiddenLegacyColumn,
  MAX_ROWS_PER_DATASET,
  MAX_SOURCE_FILE_BYTES,
  normalizeColumnKey,
} from "./constants";
import { parseXlsxBuffer, type ParsedTableResult, type RawTableRow } from "./xlsx-reader";

export type LoadedSourceTable = {
  dataset: LegacyDataset;
  filename: string;
  format: "xlsx" | "json";
  sha256: string;
  byteSize: number;
  sheetName: string;
  headers: string[];
  rows: RawTableRow[];
  formulaCellsCount: number;
};

function coerceCellToString(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

function stripHtmlFromText(raw: string): string {
  if (!raw.includes("<")) return raw;
  return raw.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function sanitizeCellMap(
  record: Record<string, unknown>,
): { cells: Record<string, string>; headers: string[] } {
  const cells: Record<string, string> = {};
  const headers: string[] = [];

  for (const [key, rawVal] of Object.entries(record)) {
    const trimmedKey = key.trim();
    if (!trimmedKey) continue;
    headers.push(trimmedKey);
    if (isForbiddenLegacyColumn(trimmedKey)) {
      // Marca presença da coluna sem preservar segredo/login/HTML/foto
      cells[trimmedKey] = rawVal !== null && rawVal !== undefined && String(rawVal).trim() !== ""
        ? "[REDACTED_LEGACY_FIELD]"
        : "";
      continue;
    }
    const str = coerceCellToString(rawVal);
    cells[trimmedKey] = stripHtmlFromText(str);
  }

  return { cells, headers };
}

/**
 * Interpreta arquivos JSON nos formatos suportados:
 * 1) Array direto de objetos: `[{...}, ...]`
 * 2) Envelope com lista: `{ data: [...] }`, `{ rows: [...] }`, `{ items: [...] }`, `{ registros: [...] }`, `{ records: [...] }`
 * 3) Staging célula-como-texto: `{ headers: string[], rows: string[][] }` ou `{ sheets: [{ name, headers, rows }] }`
 */
export function parseJsonTableBuffer(buffer: Buffer): ParsedTableResult {
  if (buffer.length > MAX_SOURCE_FILE_BYTES) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `Arquivo JSON excede o limite máximo permitido (${Math.floor(MAX_SOURCE_FILE_BYTES / (1024 * 1024))} MB).`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(buffer.toString("utf8"));
  } catch {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Arquivo JSON malformado e não pôde ser lido.",
    );
  }

  let sheetName = "json";
  let rawHeaders: string[] | null = null;
  let rawItems: unknown[] | null = null;

  if (Array.isArray(parsed)) {
    rawItems = parsed;
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.sheets) && obj.sheets.length > 0) {
      const firstSheet = obj.sheets[0] as Record<string, unknown>;
      sheetName =
        typeof firstSheet.name === "string" && firstSheet.name.trim()
          ? firstSheet.name.trim()
          : "sheet1";
      if (Array.isArray(firstSheet.headers)) {
        rawHeaders = firstSheet.headers.map((h) => coerceCellToString(h).trim());
      } else if (Array.isArray(firstSheet.columns)) {
        rawHeaders = firstSheet.columns.map((h) => coerceCellToString(h).trim());
      }
      if (Array.isArray(firstSheet.rows)) {
        rawItems = firstSheet.rows;
      } else if (Array.isArray(firstSheet.data)) {
        rawItems = firstSheet.data;
      }
    } else {
      if (Array.isArray(obj.headers)) {
        rawHeaders = obj.headers.map((h) => coerceCellToString(h).trim());
      } else if (Array.isArray(obj.columns)) {
        rawHeaders = obj.columns.map((h) => coerceCellToString(h).trim());
      }
      for (const candidateKey of [
        "data",
        "rows",
        "items",
        "registros",
        "records",
        "linhas",
        "entries",
      ]) {
        if (Array.isArray(obj[candidateKey])) {
          rawItems = obj[candidateKey] as unknown[];
          sheetName = candidateKey;
          break;
        }
      }
    }
  }

  if (!rawItems) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Estrutura JSON não reconhecida: esperado array de linhas ou objeto com data/rows/records/sheets.",
    );
  }

  if (rawItems.length > MAX_ROWS_PER_DATASET) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `Arquivo JSON excede o limite de ${MAX_ROWS_PER_DATASET} linhas por lote.`,
    );
  }

  const headerSet = new Set<string>(rawHeaders ?? []);
  const rows: RawTableRow[] = [];

  for (let i = 0; i < rawItems.length; i++) {
    const item = rawItems[i];
    if (Array.isArray(item)) {
      if (!rawHeaders || rawHeaders.length === 0) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "JSON em formato tabular (array de arrays) exige cabeçalhos explícitos em `headers` ou `columns`.",
        );
      }
      const record: Record<string, unknown> = {};
      for (let col = 0; col < rawHeaders.length; col++) {
        record[rawHeaders[col]!] = item[col] ?? "";
      }
      const { cells } = sanitizeCellMap(record);
      const hasAny = Object.values(cells).some((v) => v.trim().length > 0);
      if (!hasAny) continue;
      rows.push({
        rowNumber: rows.length + 1,
        cells,
        hadFormulaCell: false,
      });
    } else if (item && typeof item === "object") {
      const { cells, headers } = sanitizeCellMap(
        item as Record<string, unknown>,
      );
      for (const h of headers) headerSet.add(h);
      const hasAny = Object.values(cells).some((v) => v.trim().length > 0);
      if (!hasAny) continue;
      rows.push({
        rowNumber: rows.length + 1,
        cells,
        hadFormulaCell: false,
      });
    }
  }

  return {
    sheetName,
    headers: Array.from(headerSet),
    rows,
    formulaCellsCount: 0,
  };
}

export function loadSourceBuffer(params: {
  dataset: LegacyDataset;
  filename: string;
  buffer: Buffer;
  format?: "xlsx" | "json";
  expectedSheetName?: string;
}): LoadedSourceTable {
  const ext = path.extname(params.filename).toLowerCase();
  const format: "xlsx" | "json" =
    params.format ?? (ext === ".xlsx" ? "xlsx" : ext === ".json" ? "json" : (() => {
      throw new DomainError(
        "VALIDATION_ERROR",
        `Formato de arquivo não suportado (${ext || "desconhecido"}). Use .xlsx ou .json.`,
      );
    })());

  if (ext === ".xlsm" || ext === ".xlsb" || ext === ".xls") {
    throw new DomainError(
      "VALIDATION_ERROR",
      `Extensão ${ext} não permitida por segurança/compatibilidade. Exporte como .xlsx ou .json.`,
    );
  }

  if (params.buffer.length > MAX_SOURCE_FILE_BYTES) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `Arquivo excede o limite de ${Math.floor(MAX_SOURCE_FILE_BYTES / (1024 * 1024))} MB.`,
    );
  }

  const sha256 = crypto
    .createHash("sha256")
    .update(params.buffer)
    .digest("hex");

  const parsed =
    format === "xlsx"
      ? parseXlsxBuffer(params.buffer, {
          expectedSheetName: params.expectedSheetName,
        })
      : parseJsonTableBuffer(params.buffer);

  // Redige campos proibidos também no XLSX
  const sanitizedRows: RawTableRow[] = parsed.rows.map((row) => {
    const cleanCells: Record<string, string> = {};
    for (const [k, v] of Object.entries(row.cells)) {
      if (isForbiddenLegacyColumn(k)) {
        cleanCells[k] = v.trim() !== "" ? "[REDACTED_LEGACY_FIELD]" : "";
      } else {
        cleanCells[k] = stripHtmlFromText(v);
      }
    }
    return {
      rowNumber: row.rowNumber,
      cells: cleanCells,
      hadFormulaCell: row.hadFormulaCell,
    };
  });

  return {
    dataset: params.dataset,
    filename: path.basename(params.filename),
    format,
    sha256,
    byteSize: params.buffer.length,
    sheetName: parsed.sheetName,
    headers: parsed.headers,
    rows: sanitizedRows,
    formulaCellsCount: parsed.formulaCellsCount,
  };
}

export async function loadSourceFileFromDisk(params: {
  dataset: LegacyDataset;
  filePath: string;
  expectedSheetName?: string;
}): Promise<LoadedSourceTable> {
  const fileStat = await stat(params.filePath);
  if (!fileStat.isFile()) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "O caminho informado não é um arquivo regular.",
    );
  }
  if (fileStat.size > MAX_SOURCE_FILE_BYTES) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `Arquivo excede o limite de ${Math.floor(MAX_SOURCE_FILE_BYTES / (1024 * 1024))} MB.`,
    );
  }
  const buffer = await readFile(params.filePath);
  return loadSourceBuffer({
    dataset: params.dataset,
    filename: path.basename(params.filePath),
    buffer,
    expectedSheetName: params.expectedSheetName,
  });
}

/**
 * Busca valor de célula por lista ordenada de aliases de coluna (insensível a acentos,
 * caixa e pontuação). Retorna o primeiro valor encontrado e o nome real da coluna.
 */
export function pickCellByAliases(
  cells: Record<string, string>,
  aliases: readonly string[],
): { value: string; matchedKey: string | null } {
  const normalizedEntries = new Map<string, { rawKey: string; value: string }>();
  for (const [rawKey, value] of Object.entries(cells)) {
    const norm = normalizeColumnKey(rawKey);
    if (!normalizedEntries.has(norm)) {
      normalizedEntries.set(norm, { rawKey, value });
    }
  }

  for (const alias of aliases) {
    const normAlias = normalizeColumnKey(alias);
    const hit = normalizedEntries.get(normAlias);
    if (hit !== undefined) {
      return { value: hit.value, matchedKey: hit.rawKey };
    }
  }

  return { value: "", matchedKey: null };
}

export function findUnmappedColumns(
  headers: readonly string[],
  knownColumnAliases: readonly string[],
): string[] {
  const known = new Set(knownColumnAliases.map((a) => normalizeColumnKey(a)));
  const unmapped: string[] = [];
  for (const header of headers) {
    const norm = normalizeColumnKey(header);
    if (!known.has(norm)) {
      unmapped.push(header);
    }
  }
  return unmapped;
}

export function computeManifestChecksum(
  sources: ReadonlyArray<{
    dataset: LegacyDataset;
    sha256: string;
    idFileSha256?: string | null;
  }>,
  batchKind: string,
): string {
  const canonical = [...sources]
    .sort((a, b) => a.dataset.localeCompare(b.dataset))
    .map((s) => `${s.dataset}:${s.sha256}:${s.idFileSha256 ?? ""}`)
    .join("|");
  return crypto
    .createHash("sha256")
    .update(`${batchKind}|${canonical}`)
    .digest("hex");
}

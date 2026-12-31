import zlib from "node:zlib";
import {
  DOMParser,
  type Document as XmlDocument,
  type Element as XmlElement,
} from "@xmldom/xmldom";
import { DomainError } from "@/lib/errors";
import {
  MAX_ROWS_PER_DATASET,
  MAX_SOURCE_FILE_BYTES,
  MAX_XLSX_ENTRIES,
  MAX_XLSX_UNCOMPRESSED_BYTES,
} from "./constants";

export type RawTableRow = {
  rowNumber: number;
  cells: Record<string, string>;
  hadFormulaCell: boolean;
};

export type ParsedTableResult = {
  sheetName: string;
  headers: string[];
  rows: RawTableRow[];
  formulaCellsCount: number;
};

type ZipEntryInfo = {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
};

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LFH_SIGNATURE = 0x04034b50;

const BUILTIN_DATE_FORMAT_IDS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47,
]);

function assertSafeZipEntryName(name: string): void {
  const normalized = name.replace(/\\/g, "/");
  if (
    normalized.startsWith("/") ||
    normalized.includes("../") ||
    normalized === ".." ||
    normalized.includes("\0")
  ) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Arquivo XLSX rejeitado por caminho interno inválido no container ZIP.",
    );
  }
}

function parseZipEntries(buffer: Buffer): Map<string, Buffer> {
  if (buffer.length > MAX_SOURCE_FILE_BYTES) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `Arquivo excede o limite máximo permitido (${Math.floor(MAX_SOURCE_FILE_BYTES / (1024 * 1024))} MB).`,
    );
  }

  // Localiza End of Central Directory (EOCD) nos últimos 65.557 bytes
  const minSearchStart = Math.max(0, buffer.length - 65_557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minSearchStart; i--) {
    if (buffer.readUInt32LE(i) === EOCD_SIGNATURE) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset === -1) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Arquivo XLSX inválido: cabeçalho ZIP não encontrado.",
    );
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries > MAX_XLSX_ENTRIES) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Arquivo XLSX rejeitado por exceder o limite de entradas internas.",
    );
  }

  if (centralDirOffset + centralDirSize > buffer.length) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Arquivo XLSX corrompido: diretório central fora dos limites.",
    );
  }

  const entries: ZipEntryInfo[] = [];
  let cursor = centralDirOffset;
  let declaredTotalUncompressed = 0;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== CD_SIGNATURE) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Arquivo XLSX corrompido ao ler diretório central ZIP.",
      );
    }

    const compressionMethod = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const fileNameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + fileNameLen;
    if (nameEnd > buffer.length) {
      throw new DomainError("VALIDATION_ERROR", "Entrada ZIP truncada.");
    }

    const name = buffer.subarray(nameStart, nameEnd).toString("utf8");
    assertSafeZipEntryName(name);

    const lower = name.toLowerCase();
    if (
      lower.includes("vbaproject.bin") ||
      lower.endsWith(".bin") && lower.includes("macro") ||
      lower.startsWith("xl/macrosheets/")
    ) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Planilha com macros (.xlsm/vbaProject) é proibida e foi rejeitada por segurança.",
      );
    }

    declaredTotalUncompressed += uncompressedSize;
    if (declaredTotalUncompressed > MAX_XLSX_UNCOMPRESSED_BYTES) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Arquivo XLSX rejeitado por exceder o limite de conteúdo descomprimido.",
      );
    }

    entries.push({
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });

    cursor = nameEnd + extraLen + commentLen;
  }

  const files = new Map<string, Buffer>();
  let actualTotalUncompressed = 0;

  for (const entry of entries) {
    if (entry.name.endsWith("/")) continue;

    const lfh = entry.localHeaderOffset;
    if (lfh + 30 > buffer.length || buffer.readUInt32LE(lfh) !== LFH_SIGNATURE) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Arquivo XLSX corrompido ao ler cabeçalho local ZIP.",
      );
    }

    const localNameLen = buffer.readUInt16LE(lfh + 26);
    const localExtraLen = buffer.readUInt16LE(lfh + 28);
    const dataStart = lfh + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + entry.compressedSize;

    if (dataEnd > buffer.length) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Arquivo XLSX truncado ao extrair entrada interna.",
      );
    }

    const compressedSlice = buffer.subarray(dataStart, dataEnd);
    let content: Buffer;

    if (entry.compressionMethod === 0) {
      content = Buffer.from(compressedSlice);
    } else if (entry.compressionMethod === 8) {
      content = zlib.inflateRawSync(compressedSlice, {
        maxOutputLength: MAX_XLSX_UNCOMPRESSED_BYTES,
      });
    } else {
      throw new DomainError(
        "VALIDATION_ERROR",
        `Método de compressão ZIP não suportado (${entry.compressionMethod}).`,
      );
    }

    actualTotalUncompressed += content.length;
    if (actualTotalUncompressed > MAX_XLSX_UNCOMPRESSED_BYTES) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Arquivo XLSX rejeitado: limite de memória descomprimida excedido.",
      );
    }

    files.set(entry.name.replace(/^\/+/, ""), content);
  }

  return files;
}

function parseSafeXml(xmlBuffer: Buffer): XmlDocument {
  const xmlText = xmlBuffer.toString("utf8");
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xmlText)) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "XML interno do XLSX contém declaração DOCTYPE/ENTITY proibida.",
    );
  }
  const parser = new DOMParser({
    onError: () => {},
  });
  return parser.parseFromString(xmlText, "application/xml");
}

function getElementsByLocalName(
  parent: XmlDocument | XmlElement,
  localName: string,
): XmlElement[] {
  const all = parent.getElementsByTagName("*");
  const result: XmlElement[] = [];
  for (let i = 0; i < all.length; i++) {
    const el = all.item(i);
    if (!el) continue;
    const ln = el.localName || el.nodeName.replace(/^.*:/, "");
    if (ln === localName) {
      result.push(el);
    }
  }
  return result;
}

function getDirectChildrenByLocalName(
  parent: XmlElement,
  localName: string,
): XmlElement[] {
  const result: XmlElement[] = [];
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 1) {
      const el = node as XmlElement;
      const ln = el.localName || el.nodeName.replace(/^.*:/, "");
      if (ln === localName) {
        result.push(el);
      }
    }
  }
  return result;
}

function parseSharedStrings(files: Map<string, Buffer>): string[] {
  const buf = files.get("xl/sharedStrings.xml");
  if (!buf) return [];

  const doc = parseSafeXml(buf);
  const siNodes = getElementsByLocalName(doc, "si");
  return siNodes.map((si) => {
    const tNodes = getElementsByLocalName(si, "t");
    return tNodes.map((t) => t.textContent ?? "").join("");
  });
}

function isCustomDateFormatCode(formatCode: string): boolean {
  // Remove literais entre aspas e colchetes de cor/locale
  const stripped = formatCode
    .replace(/"[^"]*"/g, "")
    .replace(/\[[^\]]*\]/g, "")
    .toLowerCase();
  return /[ymd]/.test(stripped) && !/#/.test(stripped);
}

function parseDateStyleIndexes(files: Map<string, Buffer>): {
  dateStyleIndexes: Set<number>;
  dateTimeStyleIndexes: Set<number>;
} {
  const dateStyleIndexes = new Set<number>();
  const dateTimeStyleIndexes = new Set<number>();

  const buf = files.get("xl/styles.xml");
  if (!buf) return { dateStyleIndexes, dateTimeStyleIndexes };

  const doc = parseSafeXml(buf);
  const customFmtMap = new Map<number, string>();
  for (const numFmt of getElementsByLocalName(doc, "numFmt")) {
    const id = Number(numFmt.getAttribute("numFmtId"));
    const code = numFmt.getAttribute("formatCode") ?? "";
    if (Number.isInteger(id)) {
      customFmtMap.set(id, code);
    }
  }

  const cellXfsList = getElementsByLocalName(doc, "cellXfs");
  const cellXfs = cellXfsList[0];
  if (!cellXfs) return { dateStyleIndexes, dateTimeStyleIndexes };

  const xfs = getDirectChildrenByLocalName(cellXfs, "xf");
  xfs.forEach((xf, idx) => {
    const numFmtId = Number(xf.getAttribute("numFmtId") ?? "-1");
    if (BUILTIN_DATE_FORMAT_IDS.has(numFmtId)) {
      dateStyleIndexes.add(idx);
      if (numFmtId === 22) {
        dateTimeStyleIndexes.add(idx);
      }
      return;
    }
    const customCode = customFmtMap.get(numFmtId);
    if (customCode && isCustomDateFormatCode(customCode)) {
      dateStyleIndexes.add(idx);
      if (/[hs]/i.test(customCode.replace(/"[^"]*"/g, ""))) {
        dateTimeStyleIndexes.add(idx);
      }
    }
  });

  return { dateStyleIndexes, dateTimeStyleIndexes };
}

function excelSerialToPtBrString(serial: number, includeTime: boolean): string {
  // Excel usa epoch 1899-12-30 (considerando o bug histórico do dia 29/02/1900)
  const totalSeconds = Math.round(serial * 86_400);
  const epochMs = Date.UTC(1899, 11, 30, 0, 0, 0);
  const dt = new Date(epochMs + totalSeconds * 1000);
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const yyyy = String(dt.getUTCFullYear()).padStart(4, "0");

  if (!includeTime && Math.abs(serial - Math.trunc(serial)) < 1e-6) {
    return `${dd}/${mm}/${yyyy}`;
  }

  const hh = String(dt.getUTCHours()).padStart(2, "0");
  const min = String(dt.getUTCMinutes()).padStart(2, "0");
  return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
}

function columnLettersToIndex(letters: string): number {
  let index = 0;
  for (let i = 0; i < letters.length; i++) {
    index = index * 26 + (letters.charCodeAt(i) - 64);
  }
  return index - 1;
}

function resolveFirstWorksheet(
  files: Map<string, Buffer>,
  expectedSheetName?: string,
): { sheetName: string; sheetPath: string } {
  const wbBuf = files.get("xl/workbook.xml");
  if (!wbBuf) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Arquivo XLSX inválido: xl/workbook.xml ausente.",
    );
  }

  const wbDoc = parseSafeXml(wbBuf);
  const relMap = new Map<string, string>();
  const relsBuf = files.get("xl/_rels/workbook.xml.rels");
  if (relsBuf) {
    const relsDoc = parseSafeXml(relsBuf);
    for (const rel of getElementsByLocalName(relsDoc, "Relationship")) {
      const id = rel.getAttribute("Id") ?? "";
      const target = rel.getAttribute("Target") ?? "";
      if (id && target) {
        const cleaned = target.replace(/^\/+/, "");
        relMap.set(id, cleaned.startsWith("xl/") ? cleaned : `xl/${cleaned}`);
      }
    }
  }

  const sheets = getElementsByLocalName(wbDoc, "sheet");
  if (sheets.length === 0) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Arquivo XLSX não contém nenhuma planilha.",
    );
  }

  let selected = sheets[0]!;
  if (expectedSheetName) {
    const found = sheets.find(
      (s) =>
        (s.getAttribute("name") ?? "").trim().toLowerCase() ===
        expectedSheetName.trim().toLowerCase(),
    );
    if (!found) {
      throw new DomainError(
        "VALIDATION_ERROR",
        `Planilha esperada "${expectedSheetName}" não encontrada no arquivo XLSX.`,
      );
    }
    selected = found;
  }

  const sheetName = selected.getAttribute("name") ?? "Planilha1";
  const rId =
    selected.getAttribute("r:id") ??
    selected.getAttributeNS(
      "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
      "id",
    ) ??
    "";

  const sheetPath = relMap.get(rId) ?? "xl/worksheets/sheet1.xml";
  if (!files.has(sheetPath)) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Conteúdo XML da planilha não encontrado no arquivo XLSX.",
    );
  }

  return { sheetName, sheetPath };
}

/**
 * Lê arquivo `.xlsx` (OOXML) localmente com proteção contra macros, XXE, path traversal
 * e ZIP bombs. Todas as células e fórmulas são tratadas estritamente como dados textuais.
 */
export function parseXlsxBuffer(
  buffer: Buffer,
  options?: { expectedSheetName?: string },
): ParsedTableResult {
  const files = parseZipEntries(buffer);

  // Verifica Content_Types para bloquear workbooks macro-enabled
  const contentTypesBuf = files.get("[Content_Types].xml");
  if (contentTypesBuf) {
    const ctText = contentTypesBuf.toString("utf8");
    if (/macroEnabled|vbaProject/i.test(ctText)) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Planilha habilitada para macros foi rejeitada por segurança.",
      );
    }
  }

  const sharedStrings = parseSharedStrings(files);
  const { dateStyleIndexes, dateTimeStyleIndexes } = parseDateStyleIndexes(files);
  const { sheetName, sheetPath } = resolveFirstWorksheet(
    files,
    options?.expectedSheetName,
  );

  const sheetDoc = parseSafeXml(files.get(sheetPath)!);
  const rowNodes = getElementsByLocalName(sheetDoc, "row");

  if (rowNodes.length === 0) {
    return {
      sheetName,
      headers: [],
      rows: [],
      formulaCellsCount: 0,
    };
  }

  if (rowNodes.length - 1 > MAX_ROWS_PER_DATASET) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `Planilha excede o limite de ${MAX_ROWS_PER_DATASET} linhas por lote.`,
    );
  }

  const parsedMatrix: Array<{
    excelRowNum: number;
    values: Map<number, string>;
    hadFormula: boolean;
  }> = [];
  let formulaCellsCount = 0;

  for (let rIdx = 0; rIdx < rowNodes.length; rIdx++) {
    const rowEl = rowNodes[rIdx]!;
    const excelRowNum = Number(rowEl.getAttribute("r") ?? rIdx + 1);
    const cellNodes = getDirectChildrenByLocalName(rowEl, "c");
    const values = new Map<number, string>();
    let hadFormula = false;

    for (let cIdx = 0; cIdx < cellNodes.length; cIdx++) {
      const cellEl = cellNodes[cIdx]!;
      const ref = cellEl.getAttribute("r") ?? "";
      const lettersMatch = /^([A-Z]+)\d+$/i.exec(ref);
      const colIndex = lettersMatch
        ? columnLettersToIndex(lettersMatch[1]!.toUpperCase())
        : cIdx;

      const cellType = cellEl.getAttribute("t") ?? "";
      const styleIdx = Number(cellEl.getAttribute("s") ?? "-1");

      const fNodes = getDirectChildrenByLocalName(cellEl, "f");
      if (fNodes.length > 0) {
        hadFormula = true;
        formulaCellsCount += 1;
      }

      let textValue = "";
      if (cellType === "s") {
        const vNode = getDirectChildrenByLocalName(cellEl, "v")[0];
        const ssIndex = Number(vNode?.textContent ?? "-1");
        textValue =
          Number.isInteger(ssIndex) && ssIndex >= 0 && ssIndex < sharedStrings.length
            ? sharedStrings[ssIndex]!
            : "";
      } else if (cellType === "inlineStr") {
        const isNode = getDirectChildrenByLocalName(cellEl, "is")[0];
        if (isNode) {
          const tNodes = getElementsByLocalName(isNode, "t");
          textValue = tNodes.map((t) => t.textContent ?? "").join("");
        }
      } else if (cellType === "b") {
        const vNode = getDirectChildrenByLocalName(cellEl, "v")[0];
        textValue = vNode?.textContent === "1" ? "true" : "false";
      } else if (cellType === "e") {
        // Erro de fórmula no Excel (#REF!, #DIV/0!, etc.) mantido como texto
        const vNode = getDirectChildrenByLocalName(cellEl, "v")[0];
        textValue = vNode?.textContent ?? "";
      } else {
        const vNode = getDirectChildrenByLocalName(cellEl, "v")[0];
        const rawV = vNode?.textContent ?? "";
        if (
          rawV !== "" &&
          cellType !== "str" &&
          Number.isInteger(styleIdx) &&
          dateStyleIndexes.has(styleIdx) &&
          /^\d+(?:\.\d+)?$/.test(rawV)
        ) {
          const serial = Number(rawV);
          if (Number.isFinite(serial) && serial > 0 && serial < 200_000) {
            textValue = excelSerialToPtBrString(
              serial,
              dateTimeStyleIndexes.has(styleIdx),
            );
          } else {
            textValue = rawV;
          }
        } else {
          textValue = rawV;
        }
      }

      values.set(colIndex, textValue);
    }

    parsedMatrix.push({ excelRowNum, values, hadFormula });
  }

  // Encontra primeira linha não vazia como cabeçalho
  const headerEntryIndex = parsedMatrix.findIndex((row) =>
    Array.from(row.values.values()).some((val) => val.trim().length > 0),
  );
  if (headerEntryIndex === -1) {
    return {
      sheetName,
      headers: [],
      rows: [],
      formulaCellsCount,
    };
  }

  const headerRow = parsedMatrix[headerEntryIndex]!;
  const maxColIndex = Math.max(
    ...Array.from(headerRow.values.keys()),
    0,
  );
  const headers: string[] = [];
  const headerCounts = new Map<string, number>();

  for (let col = 0; col <= maxColIndex; col++) {
    const rawHeader = (headerRow.values.get(col) ?? "").trim();
    const baseHeader = rawHeader || `col_${col + 1}`;
    const prevCount = headerCounts.get(baseHeader) ?? 0;
    headerCounts.set(baseHeader, prevCount + 1);
    headers.push(prevCount === 0 ? baseHeader : `${baseHeader}_${prevCount + 1}`);
  }

  const rows: RawTableRow[] = [];
  let dataRowNumber = 0;

  for (let i = headerEntryIndex + 1; i < parsedMatrix.length; i++) {
    const entry = parsedMatrix[i]!;
    const cells: Record<string, string> = {};
    let hasNonEmptyCell = false;

    for (let col = 0; col < headers.length; col++) {
      const value = entry.values.get(col) ?? "";
      if (value.trim().length > 0) {
        hasNonEmptyCell = true;
      }
      cells[headers[col]!] = value;
    }

    // Ignora linhas completamente em branco no rodapé da planilha
    if (!hasNonEmptyCell) continue;

    dataRowNumber += 1;
    rows.push({
      rowNumber: dataRowNumber,
      cells,
      hadFormulaCell: entry.hadFormula,
    });
  }

  return {
    sheetName,
    headers,
    rows,
    formulaCellsCount,
  };
}

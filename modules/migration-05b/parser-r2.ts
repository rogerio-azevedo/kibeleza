import crypto from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { LegacySourceFileMetadata } from "@/db/schema/migration";
import { normalizeSearchText } from "@/lib/br-format";
import { DomainError } from "@/lib/errors";
import type { ProductUnit } from "@/modules/inventory/units";
import {
  computeCanonicalFingerprint,
  normalizeLegacyCommissionBps,
  normalizeLegacyCpf,
  normalizeLegacyEmail,
  normalizeLegacyMoneyCents,
  normalizeLegacyPhone,
  normalizeLegacyTimestamp,
  normalizeOfficialLegacyId,
} from "@/modules/migration-05a/normalizers";
import { parseXlsxBuffer } from "@/modules/migration-05a/xlsx-reader";
import {
  BASE_PAYMENT_METHOD_SPECS,
  DEFAULT_05B_TIMEZONE,
  MIGRATION_05B_PARSER_VERSION,
  type AnalyzedRound2Plan,
  type NormalizedProductR2,
  type NormalizedRemovedCustomerR2,
  type NormalizedRemovedProfessionalR2,
  type NormalizedRemovedServiceR2,
  type Round2InputPaths,
} from "./types";

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function asString(val: unknown): string {
  if (val === null || val === undefined) return "";
  return String(val).trim();
}

function pickField(row: Record<string, unknown>, keys: readonly string[]): string {
  for (const k of keys) {
    if (Object.prototype.hasOwnProperty.call(row, k)) {
      const s = asString(row[k]);
      if (s !== "") return s;
    }
  }
  return "";
}

function extractRecordsArray(parsed: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(parsed)) {
    return parsed.filter(
      (x): x is Record<string, unknown> =>
        typeof x === "object" && x !== null && !Array.isArray(x),
    );
  }
  if (typeof parsed === "object" && parsed !== null) {
    const obj = parsed as Record<string, unknown>;
    for (const key of ["records", "rows", "items", "data", "comandas"]) {
      if (Array.isArray(obj[key])) {
        return (obj[key] as unknown[]).filter(
          (x): x is Record<string, unknown> =>
            typeof x === "object" && x !== null && !Array.isArray(x),
        );
      }
    }
  }
  throw new DomainError(
    "VALIDATION_ERROR",
    "Formato JSON não reconhecido para importação 05A-R2.",
  );
}

function normalizeProductUnit(raw: string): ProductUnit {
  const clean = normalizeSearchText(raw);
  if (clean === "fr" || clean === "frasco") return "fr";
  if (clean === "cx" || clean === "caixa") return "cx";
  if (clean === "ml") return "ml";
  if (clean === "l" || clean === "litro") return "l";
  if (clean === "g" || clean === "gr" || clean === "grama") return "g";
  if (clean === "kg" || clean === "quilo") return "kg";
  return "un";
}

function parseMoneyZeroDefault(raw: string): number {
  const res = normalizeLegacyMoneyCents(raw);
  if (res.kind === "valid") return res.cents;
  return 0;
}

function parseRemovedCustomers(
  rows: Array<Record<string, unknown>>,
  timezone: string,
): NormalizedRemovedCustomerR2[] {
  const out: NormalizedRemovedCustomerR2[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const legacyId = normalizeOfficialLegacyId(
      pickField(row, ["legacyPersonId", "Pes_Codigo", "Codigo", "id"]),
    );
    if (!legacyId) {
      throw new DomainError(
        "VALIDATION_ERROR",
        `Cliente removido na linha ${i + 1} sem identificador legado oficial.`,
      );
    }
    if (seen.has(legacyId)) continue;
    seen.add(legacyId);

    const rawName = pickField(row, ["name", "Nome", "Nome Completo", "Pes_Nome"]);
    const fullName = rawName || `Cliente legado ${legacyId}`;
    const ddi = pickField(row, ["ddi", "DDI"]) || "55";
    const cell = pickField(row, ["cell", "Celular", "Telefone"]);
    const phoneRes = normalizeLegacyPhone(ddi, cell);
    const emailRes = normalizeLegacyEmail(pickField(row, ["email", "Email", "E-mail"]));
    const cpfRes = normalizeLegacyCpf(pickField(row, ["cpf", "CPF"]));
    const regRes = normalizeLegacyTimestamp(
      pickField(row, ["registeredAt", "Cadastro", "DataCadastro"]),
      timezone,
    );

    const normalized: NormalizedRemovedCustomerR2 = {
      legacyId,
      rowNumber: i + 1,
      rowFingerprint: computeCanonicalFingerprint({
        dataset: "customers_removed",
        legacyId,
        fullNameNormalized: normalizeSearchText(fullName),
        phoneE164: phoneRes.kind === "valid" ? phoneRes.e164 : null,
        cpf: cpfRes.kind === "valid" ? cpfRes.cpf : null,
      }),
      fullName,
      fullNameNormalized: normalizeSearchText(fullName),
      phoneRaw: phoneRes.kind === "valid" ? phoneRes.formatted : null,
      phoneE164: phoneRes.kind === "valid" ? phoneRes.e164 : null,
      contactStatus: phoneRes.kind === "valid" ? "valid" : "pending_phone",
      email: emailRes.kind === "valid" ? emailRes.email : null,
      cpf: cpfRes.kind === "valid" ? cpfRes.cpf : null,
      birthDate: null,
      address: null,
      registeredAtUtc: regRes.kind === "valid" ? regRes.utcIso : null,
      legacyMetadata: {
        sourceStatus: pickField(row, ["sourceStatus"]) || "removed",
        phoneKind: phoneRes.kind,
        hadInvalidCpf: cpfRes.kind === "invalid",
        hadInvalidEmail: emailRes.kind === "invalid",
      },
    };
    out.push(normalized);
  }
  return out;
}

function parseRemovedProfessionals(
  rows: Array<Record<string, unknown>>,
): NormalizedRemovedProfessionalR2[] {
  const out: NormalizedRemovedProfessionalR2[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const legacyId = normalizeOfficialLegacyId(
      pickField(row, ["legacyPersonId", "Pes_Codigo", "Codigo", "id"]),
    );
    if (!legacyId) {
      throw new DomainError(
        "VALIDATION_ERROR",
        `Profissional removido na linha ${i + 1} sem identificador legado oficial.`,
      );
    }
    if (seen.has(legacyId)) continue;
    seen.add(legacyId);

    const rawName = pickField(row, ["name", "Nome", "Pes_Nome"]);
    const fullName = rawName || `Profissional legado ${legacyId}`;
    const alias = pickField(row, ["alias", "Apelido"]);
    const displayName = alias || fullName;
    const ddi = pickField(row, ["ddi", "DDI"]) || "55";
    const cell = pickField(row, ["cell", "Celular", "Telefone"]);
    const phoneRes = normalizeLegacyPhone(ddi, cell);
    const emailRes = normalizeLegacyEmail(pickField(row, ["email", "Email", "E-mail"]));
    const cpfRes = normalizeLegacyCpf(pickField(row, ["cpf", "CPF"]));

    out.push({
      legacyId,
      rowNumber: i + 1,
      rowFingerprint: computeCanonicalFingerprint({
        dataset: "professionals_removed",
        legacyId,
        fullNameNormalized: normalizeSearchText(fullName),
        displayNameNormalized: normalizeSearchText(displayName),
      }),
      fullName,
      fullNameNormalized: normalizeSearchText(fullName),
      displayName,
      phoneRaw: phoneRes.kind === "valid" ? phoneRes.formatted : null,
      phoneE164: phoneRes.kind === "valid" ? phoneRes.e164 : null,
      contactStatus: phoneRes.kind === "valid" ? "valid" : "pending_phone",
      email: emailRes.kind === "valid" ? emailRes.email : null,
      cpf: cpfRes.kind === "valid" ? cpfRes.cpf : null,
      legacyMetadata: {
        sourceStatus: pickField(row, ["sourceStatus"]) || "removed",
        legacyManagerFlag: pickField(row, ["legacyManagerFlag", "Gestor"]) || null,
        phoneKind: phoneRes.kind,
      },
    });
  }
  return out;
}

function parseOfficialProducts(
  jsonRows: Array<Record<string, unknown>>,
  xlsxRows: Array<Record<string, string>>,
): NormalizedProductR2[] {
  const xlsxByCode = new Map<string, Record<string, string>>();
  for (const r of xlsxRows) {
    const code = normalizeOfficialLegacyId(
      r["Código"] ?? r["Codigo"] ?? r["codigo"] ?? "",
    );
    if (code) xlsxByCode.set(code, r);
  }

  const out: NormalizedProductR2[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < jsonRows.length; i++) {
    const row = jsonRows[i]!;
    const legacyId = normalizeOfficialLegacyId(
      pickField(row, ["Codigo", "Pro_Codigo", "legacyProductId", "id"]),
    );
    if (!legacyId || seen.has(legacyId)) continue;
    seen.add(legacyId);

    const x = xlsxByCode.get(legacyId);
    const name =
      pickField(row, ["Descricao", "Descrição", "name"]) ||
      (x ? (x["Descrição"] ?? x["Descricao"] ?? "").trim() : "") ||
      `Produto legado ${legacyId}`;
    const brand =
      pickField(row, ["Marca", "brand"]) ||
      (x ? (x["Marca"] ?? "").trim() : "") ||
      null;
    const priceCents = parseMoneyZeroDefault(
      pickField(row, ["Valor", "price"]) ||
        (x ? (x["Valor (R$ )"] ?? x["Valor"] ?? "") : ""),
    );
    const profPriceRaw = x ? (x["Valor Profissional"] ?? "").trim() : "";
    const profPriceRes = normalizeLegacyMoneyCents(profPriceRaw);
    const commRes = normalizeLegacyCommissionBps(
      pickField(row, ["Comissao", "Comissão"]) ||
        (x ? (x["Comissão"] ?? x["Comissao"] ?? "") : ""),
    );
    const saldoRaw = pickField(row, ["Saldo"]) || (x ? (x["Qtde"] ?? "").trim() : "") || null;
    const minQtyRaw = pickField(row, ["QtdMinima"]) || null;
    const hasFractionalLegacyUnit = Boolean(
      saldoRaw && !/^-?\d+(?:[.,]\d+)?$/.test(saldoRaw.trim()),
    );

    out.push({
      legacyId,
      sourceDataset: "products_catalog",
      rowNumber: i + 1,
      rowFingerprint: computeCanonicalFingerprint({
        dataset: "products_catalog",
        legacyId,
        nameNormalized: normalizeSearchText(name),
        priceCents,
      }),
      name,
      nameNormalized: normalizeSearchText(name),
      brand,
      priceCents,
      professionalPriceCents:
        profPriceRes.kind === "valid" ? profPriceRes.cents : null,
      commissionBps: commRes.kind === "valid" ? commRes.bps : null,
      stockUnit: "un",
      consumptionUnit: "un",
      status: "active",
      legacyStockRaw: saldoRaw,
      legacyMinQtyRaw: minQtyRaw,
      hasFractionalLegacyUnit,
      legacyMetadata: {
        legacyStockRaw: saldoRaw,
        legacyMinQtyRaw: minQtyRaw,
        hasFractionalLegacyUnit,
        professionalPriceCents:
          profPriceRes.kind === "valid" ? profPriceRes.cents : null,
        legacyCommissionBps: commRes.kind === "valid" ? commRes.bps : null,
        legacySupplierCode: pickField(row, ["ForCodigo"]) || null,
      },
    });
  }

  return out;
}

/**
 * Descobre serviços removidos (TipoItem='1') e produtos removidos (TipoItem='0') a partir
 * dos JSONs históricos em `data/Comandas/YYYY/MM-YYYY/`, considerando apenas os IDs que não
 * estão presentes no conjunto de IDs conhecidos (`knownServiceIds`, `knownProductIds`).
 */
export async function discoverHistoricalMissingCatalogItems(params: {
  comandasRootDir: string;
  months?: string[] | null;
  knownServiceIds: ReadonlySet<string>;
  knownProductIds: ReadonlySet<string>;
}): Promise<{
  servicesRemoved: NormalizedRemovedServiceR2[];
  productsRemoved: NormalizedProductR2[];
  sourceFiles: LegacySourceFileMetadata[];
}> {
  const monthDirs = await discoverMonthlyFolders(
    params.comandasRootDir,
    params.months ?? null,
  );

  const svcMap = new Map<
    string,
    { name: string; priceCents: number; count: number; firstMonth: string }
  >();
  const prodMap = new Map<
    string,
    {
      name: string;
      priceCents: number;
      unit: ProductUnit;
      count: number;
      firstMonth: string;
    }
  >();
  const sourceFiles: LegacySourceFileMetadata[] = [];

  for (const { monthKey, dirPath } of monthDirs) {
    const entries = await readdir(dirPath);
    for (const fileName of entries.sort()) {
      if (!fileName.toLowerCase().endsWith(".json")) continue;
      const fullPath = path.join(dirPath, fileName);
      const buf = await readFile(fullPath);
      const obj = JSON.parse(buf.toString("utf8")) as {
        comandas?: Array<{
          Itens?: Array<Record<string, unknown>> | null;
        }>;
      };
      const cmds = Array.isArray(obj.comandas) ? obj.comandas : [];
      sourceFiles.push({
        dataset: fileName.toLowerCase().includes("profissionais")
          ? "commands_professionals"
          : "commands_customers",
        filename: `${monthKey}/${fileName}`,
        format: "json",
        sha256: sha256Buffer(buf),
        byteSize: buf.length,
        rowCount: cmds.length,
      });

      for (const cmd of cmds) {
        if (!Array.isArray(cmd.Itens)) continue;
        for (const it of cmd.Itens) {
          const tipo = asString(it.TipoItem);
          const id = normalizeOfficialLegacyId(asString(it.CodSerPro));
          if (!id) continue;
          const desc = asString(it.Item);
          const priceCents = parseMoneyZeroDefault(
            asString(it.ValorOriginal) || asString(it.ValorUn) || asString(it.Valor),
          );

          if (tipo === "1" && !params.knownServiceIds.has(id)) {
            const cur = svcMap.get(id);
            if (!cur) {
              svcMap.set(id, {
                name: desc || `Serviço legado ${id}`,
                priceCents,
                count: 1,
                firstMonth: monthKey,
              });
            } else {
              cur.count += 1;
              if (priceCents > 0 && cur.priceCents === 0) cur.priceCents = priceCents;
            }
          } else if (tipo === "0" && !params.knownProductIds.has(id)) {
            const cur = prodMap.get(id);
            const unit = normalizeProductUnit(asString(it.TipoUnidade));
            if (!cur) {
              prodMap.set(id, {
                name: desc || `Produto legado ${id}`,
                priceCents,
                unit,
                count: 1,
                firstMonth: monthKey,
              });
            } else {
              cur.count += 1;
              if (priceCents > 0 && cur.priceCents === 0) cur.priceCents = priceCents;
            }
          }
        }
      }
    }
  }

  const servicesRemoved: NormalizedRemovedServiceR2[] = [];
  let svcRow = 0;
  for (const [legacyId, info] of [...svcMap.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    svcRow += 1;
    servicesRemoved.push({
      legacyId,
      rowNumber: svcRow,
      rowFingerprint: computeCanonicalFingerprint({
        dataset: "services_removed_from_history",
        legacyId,
        nameNormalized: normalizeSearchText(info.name),
        priceCents: info.priceCents,
      }),
      name: info.name,
      nameNormalized: normalizeSearchText(info.name),
      priceCents: info.priceCents,
      durationMinutes: 30,
      occurrencesCount: info.count,
      legacyMetadata: {
        derivedFromHistory: true,
        firstSeenMonth: info.firstMonth,
        occurrencesCount: info.count,
        durationDefaultedLegacy: true,
      },
    });
  }

  const productsRemoved: NormalizedProductR2[] = [];
  let prodRow = 0;
  for (const [legacyId, info] of [...prodMap.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    prodRow += 1;
    productsRemoved.push({
      legacyId,
      sourceDataset: "products_removed_from_history",
      rowNumber: prodRow,
      rowFingerprint: computeCanonicalFingerprint({
        dataset: "products_removed_from_history",
        legacyId,
        nameNormalized: normalizeSearchText(info.name),
        priceCents: info.priceCents,
      }),
      name: info.name,
      nameNormalized: normalizeSearchText(info.name),
      brand: null,
      priceCents: info.priceCents,
      professionalPriceCents: null,
      commissionBps: null,
      stockUnit: info.unit,
      consumptionUnit: info.unit,
      status: "inactive",
      legacyStockRaw: null,
      legacyMinQtyRaw: null,
      hasFractionalLegacyUnit: false,
      legacyMetadata: {
        derivedFromHistory: true,
        firstSeenMonth: info.firstMonth,
        occurrencesCount: info.count,
      },
    });
  }

  return { servicesRemoved, productsRemoved, sourceFiles };
}

export async function discoverMonthlyFolders(
  comandasRootDir: string,
  onlyMonths?: string[] | null,
): Promise<Array<{ monthKey: string; year: string; month: string; dirPath: string }>> {
  const filterSet =
    onlyMonths && onlyMonths.length > 0 ? new Set(onlyMonths) : null;
  const found: Array<{
    monthKey: string;
    year: string;
    month: string;
    dirPath: string;
  }> = [];

  const topEntries = await readdir(comandasRootDir, { withFileTypes: true });
  for (const entry of topEntries) {
    if (!entry.isDirectory()) continue;
    if (/^\d{4}$/.test(entry.name)) {
      const yearDir = path.join(comandasRootDir, entry.name);
      const subEntries = await readdir(yearDir, { withFileTypes: true });
      for (const sub of subEntries) {
        if (!sub.isDirectory()) continue;
        const m = /^(\d{2})-(\d{4})$/.exec(sub.name);
        if (!m) continue;
        const monthKey = `${m[1]}-${m[2]}`;
        if (filterSet && !filterSet.has(monthKey)) continue;
        found.push({
          monthKey,
          year: m[2]!,
          month: m[1]!,
          dirPath: path.join(yearDir, sub.name),
        });
      }
    } else {
      const m = /^(\d{2})-(\d{4})$/.exec(entry.name);
      if (!m) continue;
      const monthKey = `${m[1]}-${m[2]}`;
      if (filterSet && !filterSet.has(monthKey)) continue;
      found.push({
        monthKey,
        year: m[2]!,
        month: m[1]!,
        dirPath: path.join(comandasRootDir, entry.name),
      });
    }
  }

  found.sort((a, b) =>
    `${a.year}-${a.month}`.localeCompare(`${b.year}-${b.month}`),
  );
  return found;
}

export async function analyzeRound2FromDisk(
  input: Round2InputPaths & {
    existingServiceLegacyIds?: ReadonlySet<string>;
    existingProductLegacyIds?: ReadonlySet<string>;
  },
): Promise<AnalyzedRound2Plan> {
  const timezone = input.timezone ?? DEFAULT_05B_TIMEZONE;
  const sourceFiles: LegacySourceFileMetadata[] = [];
  const warnings: string[] = [];

  let customersRemoved: NormalizedRemovedCustomerR2[] = [];
  if (input.customersRemovedJsonPath) {
    const buf = await readFile(input.customersRemovedJsonPath);
    const rows = extractRecordsArray(JSON.parse(buf.toString("utf8")));
    customersRemoved = parseRemovedCustomers(rows, timezone);
    sourceFiles.push({
      dataset: "customers_removed",
      filename: path.basename(input.customersRemovedJsonPath),
      format: "json",
      sha256: sha256Buffer(buf),
      byteSize: buf.length,
      rowCount: rows.length,
    });
  }

  let professionalsRemoved: NormalizedRemovedProfessionalR2[] = [];
  if (input.professionalsRemovedJsonPath) {
    const buf = await readFile(input.professionalsRemovedJsonPath);
    const rows = extractRecordsArray(JSON.parse(buf.toString("utf8")));
    professionalsRemoved = parseRemovedProfessionals(rows);
    sourceFiles.push({
      dataset: "professionals_removed",
      filename: path.basename(input.professionalsRemovedJsonPath),
      format: "json",
      sha256: sha256Buffer(buf),
      byteSize: buf.length,
      rowCount: rows.length,
    });
  }

  let officialProducts: NormalizedProductR2[] = [];
  if (input.productsCatalogJsonPath) {
    const jsonBuf = await readFile(input.productsCatalogJsonPath);
    const jsonRows = extractRecordsArray(JSON.parse(jsonBuf.toString("utf8")));
    let xlsxRows: Array<Record<string, string>> = [];
    let xlsxMeta: { filename: string; sha256: string } | null = null;
    if (input.productsStockXlsxPath) {
      const xlsxBuf = await readFile(input.productsStockXlsxPath);
      const parsedXlsx = parseXlsxBuffer(xlsxBuf);
      xlsxRows = parsedXlsx.rows.map((r) => r.cells);
      xlsxMeta = {
        filename: path.basename(input.productsStockXlsxPath),
        sha256: sha256Buffer(xlsxBuf),
      };
    }
    officialProducts = parseOfficialProducts(jsonRows, xlsxRows);
    sourceFiles.push({
      dataset: "products_catalog",
      filename: path.basename(input.productsCatalogJsonPath),
      format: "json",
      sha256: sha256Buffer(jsonBuf),
      byteSize: jsonBuf.length,
      rowCount: jsonRows.length,
      idFileFilename: xlsxMeta?.filename ?? null,
      idFileSha256: xlsxMeta?.sha256 ?? null,
    });
  }

  const knownServices = new Set<string>(input.existingServiceLegacyIds ?? []);
  const knownProducts = new Set<string>([
    ...(input.existingProductLegacyIds ?? []),
    ...officialProducts.map((p) => p.legacyId),
  ]);

  let servicesRemoved: NormalizedRemovedServiceR2[] = [];
  let productsRemoved: NormalizedProductR2[] = [];
  if (input.comandasRootDir) {
    const hist = await discoverHistoricalMissingCatalogItems({
      comandasRootDir: input.comandasRootDir,
      months: input.months,
      knownServiceIds: knownServices,
      knownProductIds: knownProducts,
    });
    servicesRemoved = hist.servicesRemoved;
    productsRemoved = hist.productsRemoved;
    sourceFiles.push(...hist.sourceFiles);
  }

  const products = [...officialProducts, ...productsRemoved];
  const fractionalCount = officialProducts.filter(
    (p) => p.hasFractionalLegacyUnit,
  ).length;
  if (fractionalCount > 0) {
    warnings.push(
      `${fractionalCount} produto(s) possuem saldo legado em formato fracionado (ex.: 'N.N d'); unidade padronizada como 'un' no catálogo e saldo inicial preservado apenas em metadados para conferência na 05C.`,
    );
  }
  if (productsRemoved.length > 0) {
    warnings.push(
      `${productsRemoved.length} produto(s) vendidos no histórico não constam no catálogo ativo oficial e serão criados como inativos a partir do histórico.`,
    );
  }

  const manifestChecksum = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        parserVersion: MIGRATION_05B_PARSER_VERSION,
        batchKind: "base_05a_r2",
        files: sourceFiles
          .map((f) => ({
            dataset: f.dataset,
            filename: f.filename,
            sha256: f.sha256,
            idFileSha256: f.idFileSha256 ?? null,
          }))
          .sort((a, b) => a.filename.localeCompare(b.filename)),
      }),
    )
    .digest("hex");

  const summary = {
    parserVersion: MIGRATION_05B_PARSER_VERSION,
    manifestChecksum,
    sourceFilesCount: sourceFiles.length,
    customersRemovedCount: customersRemoved.length,
    customersRemovedPendingPhoneCount: customersRemoved.filter(
      (c) => c.contactStatus === "pending_phone",
    ).length,
    professionalsRemovedCount: professionalsRemoved.length,
    professionalsRemovedPendingPhoneCount: professionalsRemoved.filter(
      (p) => p.contactStatus === "pending_phone",
    ).length,
    productsOfficialCount: officialProducts.length,
    productsRemovedFromHistoryCount: productsRemoved.length,
    productsWithFractionalLegacyStockCount: fractionalCount,
    servicesRemovedFromHistoryCount: servicesRemoved.length,
    basePaymentMethodsCount: BASE_PAYMENT_METHOD_SPECS.length,
    warnings,
  };

  return {
    batchKind: "base_05a_r2",
    parserVersion: MIGRATION_05B_PARSER_VERSION,
    manifestChecksum,
    sourceFiles,
    customersRemoved,
    professionalsRemoved,
    products,
    servicesRemoved,
    paymentMethods: BASE_PAYMENT_METHOD_SPECS,
    summary,
  };
}

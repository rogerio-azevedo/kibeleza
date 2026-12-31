import crypto from "node:crypto";
import type { FiscalEnvironment } from "@/db/schema/fiscal";
import { getUfFiscalMeta } from "../catalogs";
import { formatIsoWithUfOffset } from "./nfse-xml";

const FORBIDDEN_CNF = new Set([
  "00000000",
  "11111111",
  "22222222",
  "33333333",
  "44444444",
  "55555555",
  "66666666",
  "77777777",
  "88888888",
  "99999999",
  "12345678",
  "23456789",
  "34567890",
  "45678901",
  "56789012",
  "67890123",
  "78901234",
  "89012345",
  "90123456",
  "01234567",
  "98765432",
  "87654321",
]);

/**
 * Calcula o dígito verificador Módulo 11 (pesos 2..9 da direita para esquerda)
 * exigido pela chave de acesso de 44 dígitos da NF-e (55) e NFC-e (65).
 */
export function computeMod11CheckDigit(key43: string): string {
  if (!/^\d{43}$/.test(key43)) {
    throw new Error("Base da chave de acesso deve conter exatamente 43 dígitos.");
  }
  let sum = 0;
  let weight = 2;
  for (let i = key43.length - 1; i >= 0; i--) {
    sum += Number(key43[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const mod = sum % 11;
  const dv = mod === 0 || mod === 1 ? 0 : 11 - mod;
  return String(dv);
}

/**
 * Gera código numérico cNF determinístico de 8 dígitos evitando sequências proibidas pela SEFAZ.
 */
export function generateSafeCnf(seed: string): string {
  let attempt = 0;
  while (attempt < 10) {
    const hex = crypto
      .createHash("sha256")
      .update(`${seed}:${attempt}`)
      .digest("hex");
    const num = (parseInt(hex.slice(0, 8), 16) % 89_999_999) + 10_000_000;
    const candidate = String(num).padStart(8, "0");
    if (!FORBIDDEN_CNF.has(candidate)) {
      return candidate;
    }
    attempt += 1;
  }
  return "47291836";
}

export type BuiltAccessKey = {
  accessKey: string;
  cUF: string;
  aamm: string;
  model: "55" | "65";
  series: string;
  documentNumber: number;
  tpEmis: "1";
  cNF: string;
  cDV: string;
};

/**
 * Constrói chave de acesso de 44 dígitos para NF-e (modelo 55) ou NFC-e (modelo 65).
 * Estrutura oficial MOC SEFAZ:
 * cUF(2) + AAMM(4) + CNPJ(14) + mod(2) + serie(3) + nNF(9) + tpEmis(1) + cNF(8) + cDV(1)
 */
export function buildNfeAccessKey(params: {
  uf: string;
  issuedAt: Date;
  issuerCnpj: string;
  model: "55" | "65";
  series: string | number;
  documentNumber: number;
  cnfSeed: string;
}): BuiltAccessKey {
  const meta = getUfFiscalMeta(params.uf);
  const cUF = meta.cUF.padStart(2, "0").slice(0, 2);
  const localIso = formatIsoWithUfOffset(params.issuedAt, params.uf);
  const aamm = `${localIso.slice(2, 4)}${localIso.slice(5, 7)}`;

  const cnpjDigits = params.issuerCnpj
    .replace(/[^0-9A-Za-z]/g, "")
    .toUpperCase()
    .replace(/[A-Z]/g, (ch) => String(ch.charCodeAt(0) % 10))
    .padStart(14, "0")
    .slice(0, 14);

  const seriesDigits = String(params.series).replace(/\D/g, "") || "1";
  const serie3 = seriesDigits.padStart(3, "0").slice(-3);
  const nNF9 = String(Math.max(1, Math.trunc(params.documentNumber))).padStart(9, "0");
  const tpEmis = "1" as const;
  const cNF = generateSafeCnf(params.cnfSeed);

  const key43 = `${cUF}${aamm}${cnpjDigits}${params.model}${serie3}${nNF9}${tpEmis}${cNF}`;
  const cDV = computeMod11CheckDigit(key43);
  const accessKey = `${key43}${cDV}`;

  return {
    accessKey,
    cUF,
    aamm,
    model: params.model,
    series: String(Number(serie3)),
    documentNumber: Math.trunc(params.documentNumber),
    tpEmis,
    cNF,
    cDV,
  };
}

export function validateNfeAccessKey(accessKey: string): boolean {
  if (!/^\d{44}$/.test(accessKey)) return false;
  return computeMod11CheckDigit(accessKey.slice(0, 43)) === accessKey[43];
}

export function formatAccessKeyGroups(accessKey: string): string {
  return accessKey.replace(/(.{4})/g, "$1 ").trim();
}

/**
 * Monta URL oficial de QR Code v2 da NFC-e (modelo 65, emissão online tpEmis=1)
 * conforme Manual de Especificações Técnicas do DANFE NFC-e e QR Code v5.0:
 * `p = chNFe|2|tpAmb|cIdTokenSemZeros|cHashQRCode`
 * onde `cHashQRCode = SHA-1(chNFe|2|tpAmb|cIdTokenSemZeros + CSC).toUpperCase()`.
 */
export function buildNfceQrCodeV2(params: {
  accessKey: string;
  environment: FiscalEnvironment;
  uf: string;
  cscId: string;
  cscToken: string;
}): { qrCodeUrl: string; urlChave: string; hashSha1: string } {
  const meta = getUfFiscalMeta(params.uf);
  const tpAmb = params.environment === "producao" ? "1" : "2";
  const cIdToken = String(Number(params.cscId.replace(/\D/g, "") || "1"));
  const payload = `${params.accessKey}|2|${tpAmb}|${cIdToken}`;
  const hashSha1 = crypto
    .createHash("sha1")
    .update(`${payload}${params.cscToken}`, "utf8")
    .digest("hex")
    .toUpperCase();

  const qrBase =
    params.environment === "producao"
      ? meta.nfceQrBaseUrlProd
      : meta.nfceQrBaseUrlHomolog;
  const urlChave =
    params.environment === "producao"
      ? meta.nfceConsultationUrlProd
      : meta.nfceConsultationUrlHomolog;

  const sep = qrBase.includes("?") ? "&" : "?";
  const qrCodeUrl = `${qrBase}${sep}p=${payload}|${hashSha1}`;
  return { qrCodeUrl, urlChave, hashSha1 };
}

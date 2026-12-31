import crypto from "node:crypto";
import forge from "node-forge";

// OIDs ICP-Brasil (DOC-ICP-04) codificados em ASN.1 DER (referência adaptada do Facila)
const ICP_BRASIL_CNPJ_OID_DER = Buffer.from([0x60, 0x4c, 0x01, 0x03, 0x03]);
const ICP_BRASIL_CPF_OID_DER = Buffer.from([0x60, 0x4c, 0x01, 0x03, 0x01]);
const CNPJ_RAW_REGEX = /^[0-9A-Z]{12}[0-9]{2}$/;
const STRING_TAGS = new Set([0x04, 0x0c, 0x13, 0x16, 0x1a]);

export function normalizeCnpj(value: string): string {
  return value.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
}

export function isValidCnpjShape(value: string): boolean {
  return CNPJ_RAW_REGEX.test(normalizeCnpj(value));
}

export function formatCnpjDisplay(value: string): string {
  const n = normalizeCnpj(value);
  if (n.length !== 14) return value;
  return `${n.slice(0, 2)}.${n.slice(2, 5)}.${n.slice(5, 8)}/${n.slice(8, 12)}-${n.slice(12, 14)}`;
}

export function maskCnpj(value: string): string {
  const n = normalizeCnpj(value);
  if (n.length !== 14) return "***";
  return `${n.slice(0, 2)}.***.***/${n.slice(8, 12)}-${n.slice(12, 14)}`;
}

export function maskCertificateSubject(subjectCn: string): string {
  const trimmed = subjectCn.trim();
  const colonIdx = trimmed.lastIndexOf(":");
  if (colonIdx > 0) {
    const namePart = trimmed.slice(0, colonIdx).trim();
    const docPart = trimmed.slice(colonIdx + 1).trim();
    if (isValidCnpjShape(docPart)) {
      return `${namePart} (${maskCnpj(docPart)})`;
    }
  }
  return trimmed.slice(0, 80);
}

type Asn1Element = {
  tag: number;
  constructed: boolean;
  contentStart: number;
  contentEnd: number;
  nextOffset: number;
};

function readAsn1Element(
  buffer: Buffer,
  offset: number,
  limit: number,
): Asn1Element | null {
  if (offset >= limit) return null;
  const tag = buffer[offset]!;
  if ((tag & 0x1f) === 0x1f) return null;
  const constructed = (tag & 0x20) !== 0;
  if (offset + 1 >= limit) return null;
  const firstLenByte = buffer[offset + 1]!;
  let contentLength = 0;
  let lengthBytes = 1;
  if ((firstLenByte & 0x80) === 0) {
    contentLength = firstLenByte;
  } else {
    const numOctets = firstLenByte & 0x7f;
    if (numOctets === 0 || numOctets > 4 || offset + 2 + numOctets > limit) {
      return null;
    }
    for (let i = 0; i < numOctets; i++) {
      contentLength = (contentLength << 8) | buffer[offset + 2 + i]!;
    }
    lengthBytes = 1 + numOctets;
  }
  const contentStart = offset + 1 + lengthBytes;
  const contentEnd = contentStart + contentLength;
  if (contentEnd > limit || contentLength < 0) return null;
  return { tag, constructed, contentStart, contentEnd, nextOffset: contentEnd };
}

function readChildren(buffer: Buffer, start: number, end: number): Asn1Element[] {
  const children: Asn1Element[] = [];
  let cursor = start;
  while (cursor < end) {
    const el = readAsn1Element(buffer, cursor, end);
    if (!el || el.nextOffset <= cursor) break;
    children.push(el);
    cursor = el.nextOffset;
  }
  return children;
}

function extractFirstStringValue(
  buffer: Buffer,
  element: Asn1Element,
): string | null {
  if (!element.constructed && STRING_TAGS.has(element.tag)) {
    return buffer
      .subarray(element.contentStart, element.contentEnd)
      .toString("utf8")
      .trim();
  }
  if (element.constructed) {
    for (const child of readChildren(
      buffer,
      element.contentStart,
      element.contentEnd,
    )) {
      const found = extractFirstStringValue(buffer, child);
      if (found) return found;
    }
  }
  return null;
}

function scanDerForIcpIds(
  buffer: Buffer,
  start: number,
  end: number,
  result: { cnpj: string | null; isCpf: boolean },
  depth = 0,
): void {
  if (depth > 16 || start >= end) return;
  const children = readChildren(buffer, start, end);
  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    if (child.tag === 0x06 && !child.constructed) {
      const oidBytes = buffer.subarray(child.contentStart, child.contentEnd);
      if (oidBytes.equals(ICP_BRASIL_CNPJ_OID_DER)) {
        const val = children[i + 1]
          ? extractFirstStringValue(buffer, children[i + 1]!)
          : null;
        if (val && isValidCnpjShape(val)) {
          result.cnpj = normalizeCnpj(val);
        }
      } else if (oidBytes.equals(ICP_BRASIL_CPF_OID_DER)) {
        result.isCpf = true;
      }
    }
    if (child.constructed) {
      scanDerForIcpIds(
        buffer,
        child.contentStart,
        child.contentEnd,
        result,
        depth + 1,
      );
    }
    if (
      child.tag === 0x04 &&
      !child.constructed &&
      child.contentEnd - child.contentStart > 4 &&
      buffer[child.contentStart] === 0x30
    ) {
      const inner = readAsn1Element(buffer, child.contentStart, child.contentEnd);
      if (inner && inner.nextOffset === child.contentEnd) {
        scanDerForIcpIds(
          buffer,
          child.contentStart,
          child.contentEnd,
          result,
          depth + 1,
        );
      }
    }
  }
}

export function extractCnpjFromCn(subjectCn: string | null | undefined): string | null {
  if (!subjectCn) return null;
  const colon = subjectCn.match(/:([0-9A-Za-z]{12}[0-9]{2})(?:\b|$)/);
  if (colon?.[1] && isValidCnpjShape(colon[1])) {
    return normalizeCnpj(colon[1]);
  }
  const formatted = subjectCn.match(
    /\b([0-9A-Za-z]{2}\.[0-9A-Za-z]{3}\.[0-9A-Za-z]{3}\/[0-9A-Za-z]{4}-[0-9]{2})\b/,
  );
  if (formatted?.[1] && isValidCnpjShape(formatted[1])) {
    return normalizeCnpj(formatted[1]);
  }
  const digits = subjectCn.match(/(?:^|[^0-9])(\d{14})(?:$|[^0-9])/);
  if (digits?.[1]) return digits[1];
  return null;
}

export type ParsedA1Certificate = {
  certPem: string;
  keyPem: string;
  sha256Fingerprint: string;
  serialNumber: string;
  subjectCn: string;
  subjectCnMasked: string;
  issuerAuthority: string;
  holderCnpj: string;
  validFrom: Date;
  validUntil: Date;
  isSynthetic: boolean;
};

export type CertificateExpiryStatus = "valid" | "expiring_soon" | "expired";

export function resolveCertificateExpiryStatus(
  validUntil: Date,
  now: Date = new Date(),
  expiringSoonDays = 30,
): CertificateExpiryStatus {
  const diffMs = validUntil.getTime() - now.getTime();
  if (diffMs < 0) return "expired";
  if (diffMs < expiringSoonDays * 24 * 60 * 60 * 1000) return "expiring_soon";
  return "valid";
}

/**
 * Faz o parse real de um arquivo PKCS#12 (.pfx/.p12) A1 com `node-forge` e valida:
 * 1) Senha correta e presença de par certificado + chave privada;
 * 2) Janela de validade (não expirado nem futuro);
 * 3) Titularidade compatível com o CNPJ do emissor (rejeita e-CPF e CNPJ divergente).
 */
export function parseAndValidateA1Pfx(params: {
  pfxBuffer: Buffer;
  password: string;
  expectedIssuerCnpj: string;
  now?: Date;
}): { ok: true; data: ParsedA1Certificate } | { ok: false; code: string; error: string } {
  const now = params.now ?? new Date();
  const expectedCnpj = normalizeCnpj(params.expectedIssuerCnpj);

  let p12: forge.pkcs12.Pkcs12Pfx;
  try {
    const derBinary = params.pfxBuffer.toString("binary");
    const asn1 = forge.asn1.fromDer(derBinary);
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, params.password);
  } catch {
    return {
      ok: false,
      code: "INVALID_PASSWORD_OR_PFX",
      error:
        "Não foi possível abrir o certificado A1. Verifique se o arquivo PFX/P12 é válido e se a senha informada está correta.",
    };
  }

  const certBags =
    p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ??
    [];
  const keyBags = [
    ...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[
      forge.pki.oids.pkcs8ShroudedKeyBag
    ] ?? []),
    ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[
      forge.pki.oids.keyBag
    ] ?? []),
  ];

  const cert = certBags.find((b) => b.cert)?.cert;
  const key = keyBags.find((b) => b.key)?.key;

  if (!cert || !key) {
    return {
      ok: false,
      code: "MISSING_CERT_OR_KEY",
      error:
        "O arquivo PFX/P12 não contém certificado X.509 e chave privada compatíveis (padrão A1).",
    };
  }

  const validFrom = cert.validity.notBefore;
  const validUntil = cert.validity.notAfter;
  if (validUntil.getTime() < now.getTime()) {
    return {
      ok: false,
      code: "CERTIFICATE_EXPIRED",
      error: `Certificado digital expirado em ${validUntil.toISOString().slice(0, 10)}. Renove o certificado A1 antes de enviar.`,
    };
  }
  if (validFrom.getTime() > now.getTime() + 5 * 60 * 1000) {
    return {
      ok: false,
      code: "CERTIFICATE_NOT_YET_VALID",
      error: `Certificado digital ainda não está vigente (início em ${validFrom.toISOString().slice(0, 10)}).`,
    };
  }

  const cnAttr = cert.subject.getField("CN");
  const ouAttr = cert.subject.getField("OU");
  const issuerCnAttr = cert.issuer.getField("CN");
  const subjectCn = String(cnAttr?.value ?? "").trim();
  const subjectOu = String(ouAttr?.value ?? "").trim();
  const issuerAuthority = String(issuerCnAttr?.value ?? "Autoridade desconhecida").trim();

  const certPem = forge.pki.certificateToPem(cert);
  const keyPem = forge.pki.privateKeyToPem(key);

  const certDerBytes = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes();
  const certDerBuf = Buffer.from(certDerBytes, "binary");
  const sha256Fingerprint = crypto
    .createHash("sha256")
    .update(certDerBuf)
    .digest("hex");

  const scan = { cnpj: null as string | null, isCpf: false };
  scanDerForIcpIds(certDerBuf, 0, certDerBuf.length, scan);
  const holderCnpj = scan.cnpj ?? extractCnpjFromCn(subjectCn);

  if (!holderCnpj) {
    return {
      ok: false,
      code: scan.isCpf ? "CPF_CERTIFICATE_NOT_ALLOWED" : "MISSING_HOLDER_CNPJ",
      error: scan.isCpf
        ? "Certificado e-CPF não é aceito para emissão de pessoa jurídica. Utilize um certificado e-CNPJ A1 do estabelecimento."
        : "Não foi possível identificar o CNPJ titular no certificado digital enviado.",
    };
  }

  if (holderCnpj !== expectedCnpj) {
    return {
      ok: false,
      code: "HOLDER_CNPJ_MISMATCH",
      error: `Titularidade incompatível: o certificado pertence ao CNPJ ${maskCnpj(holderCnpj)} e não corresponde ao emissor cadastrado (${maskCnpj(expectedCnpj)}).`,
    };
  }

  const isSynthetic =
    subjectOu.includes("SIMULACAO-KIBELEZA") ||
    issuerAuthority.includes("KIBELEZA-SYNTHETIC-CA");

  return {
    ok: true,
    data: {
      certPem,
      keyPem,
      sha256Fingerprint,
      serialNumber: cert.serialNumber || "00",
      subjectCn,
      subjectCnMasked: maskCertificateSubject(subjectCn),
      issuerAuthority,
      holderCnpj,
      validFrom,
      validUntil,
      isSynthetic,
    },
  };
}

/**
 * Gera um certificado A1 PKCS#12 (.pfx) 100% sintético e autoassinado
 * exclusivo para testes automatizados e homologação simulada local.
 * NUNCA possui validade fiscal perante ICP-Brasil ou SEFAZ/SEFIN.
 */
export function generateSyntheticA1Pfx(params: {
  cnpj: string;
  legalName: string;
  password: string;
  validDays?: number;
  expiredDaysAgo?: number;
  keySize?: 1024 | 2048;
}): { pfxBuffer: Buffer; certPem: string; keyPem: string } {
  const cleanCnpj = normalizeCnpj(params.cnpj);
  // 1024 bits por padrão em geração sintética rápida de teste; 2048 suportado sob demanda
  const keys = forge.pki.rsa.generateKeyPair(params.keySize ?? 1024);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = crypto.randomBytes(8).toString("hex");

  const now = Date.now();
  if (params.expiredDaysAgo && params.expiredDaysAgo > 0) {
    cert.validity.notBefore = new Date(
      now - (params.expiredDaysAgo + 365) * 86_400_000,
    );
    cert.validity.notAfter = new Date(
      now - params.expiredDaysAgo * 86_400_000,
    );
  } else {
    cert.validity.notBefore = new Date(now - 86_400_000);
    cert.validity.notAfter = new Date(
      now + (params.validDays ?? 365) * 86_400_000,
    );
  }

  const cnValue = `${params.legalName.trim().toUpperCase().slice(0, 42)}:${cleanCnpj}`;
  cert.setSubject([
    { name: "commonName", value: cnValue },
    { name: "organizationName", value: params.legalName.trim().slice(0, 60) },
    {
      name: "organizationalUnitName",
      value: "SIMULACAO-KIBELEZA-SEM-VALOR-FISCAL",
    },
    { name: "countryName", value: "BR" },
  ]);
  cert.setIssuer([
    { name: "commonName", value: "AC KIBELEZA-SYNTHETIC-CA (SIMULACAO)" },
    { name: "countryName", value: "BR" },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());

  const p12Asn1 = forge.pkcs12.toPkcs12Asn1(
    keys.privateKey,
    [cert],
    params.password,
    { algorithm: "3des" },
  );
  const derBytes = forge.asn1.toDer(p12Asn1).getBytes();

  return {
    pfxBuffer: Buffer.from(derBytes, "binary"),
    certPem: forge.pki.certificateToPem(cert),
    keyPem: forge.pki.privateKeyToPem(keys.privateKey),
  };
}

import "server-only";
import crypto from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const KEY_LENGTH = 32;

const LOCAL_EPHEMERAL_DEV_SEED =
  "kibeleza-local-isolated-dev-test-only-never-production-2026";

function deriveLocalOnlyDevKey(): Buffer {
  return crypto
    .createHash("sha256")
    .update(LOCAL_EPHEMERAL_DEV_SEED, "utf8")
    .digest();
}

function parseKeyBase64(raw: string, label: string): Buffer {
  const buf = Buffer.from(raw.trim(), "base64");
  if (buf.length !== KEY_LENGTH) {
    throw new Error(
      `${label} inválida: esperado exatamente ${KEY_LENGTH} bytes em base64 (recebido ${buf.length}). Gere com: openssl rand -base64 32`,
    );
  }
  return buf;
}

export function getActiveFiscalKey(): { version: string; key: Buffer } {
  const raw = process.env.FISCAL_ENCRYPTION_KEY?.trim();
  const version = (process.env.FISCAL_ENCRYPTION_KEY_VERSION?.trim() || "v1").slice(
    0,
    32,
  );

  if (!raw) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "FISCAL_ENCRYPTION_KEY é obrigatória em produção (sem fallback permitido). Configure uma chave de 32 bytes em base64.",
      );
    }
    return { version: "local-dev-v1", key: deriveLocalOnlyDevKey() };
  }

  return {
    version,
    key: parseKeyBase64(raw, "FISCAL_ENCRYPTION_KEY"),
  };
}

function resolveKeyByVersion(requestedVersion: string): Buffer {
  const active = getActiveFiscalKey();
  if (requestedVersion === active.version) {
    return active.key;
  }

  // Suporte a rotação de chave via mapa JSON FISCAL_ENCRYPTION_PREVIOUS_KEYS={"v1":"<base64>"}
  const prevJson = process.env.FISCAL_ENCRYPTION_PREVIOUS_KEYS?.trim();
  if (prevJson) {
    let parsed: Record<string, string>;
    try {
      parsed = JSON.parse(prevJson) as Record<string, string>;
    } catch {
      throw new Error(
        "FISCAL_ENCRYPTION_PREVIOUS_KEYS deve ser um JSON válido { versao: base64 }.",
      );
    }
    const candidate = parsed[requestedVersion];
    if (candidate) {
      return parseKeyBase64(
        candidate,
        `FISCAL_ENCRYPTION_PREVIOUS_KEYS[${requestedVersion}]`,
      );
    }
  }

  if (
    requestedVersion === "local-dev-v1" &&
    process.env.NODE_ENV !== "production"
  ) {
    return deriveLocalOnlyDevKey();
  }

  throw new Error(
    `Versão de chave criptográfica fiscal desconhecida: "${requestedVersion}".`,
  );
}

/**
 * Criptografa segredo textual (senha A1, CSC NFC-e) com AES-256-GCM autenticado
 * e prefixo de versão de chave para suportar rotação transparente.
 */
export function encryptFiscalSecret(plaintext: string): {
  ciphertext: string;
  keyVersion: string;
} {
  const { version, key } = getActiveFiscalKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  const ciphertext = [
    version,
    iv.toString("hex"),
    tag.toString("hex"),
    encrypted.toString("hex"),
  ].join(":");
  return { ciphertext, keyVersion: version };
}

export function decryptFiscalSecret(payload: string): string {
  const parts = payload.split(":");
  if (parts.length !== 4) {
    throw new Error("Payload criptografado fiscal inválido.");
  }
  const [version, ivHex, tagHex, dataHex] = parts;
  if (!version || !ivHex || !tagHex || !dataHex) {
    throw new Error("Payload criptografado fiscal malformado.");
  }
  const key = resolveKeyByVersion(version);
  const decipher = crypto.createDecipheriv(
    ALGORITHM,
    key,
    Buffer.from(ivHex, "hex"),
  );
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, "hex")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

/**
 * Criptografa buffer binário (arquivo PFX/P12 A1) com AES-256-GCM autenticado.
 * Retorna base64 do envelope `[iv(12) || authTag(16) || ciphertext]` + `keyVersion`.
 */
export function encryptFiscalBuffer(buffer: Buffer): {
  ciphertextBase64: string;
  keyVersion: string;
} {
  const { version, key } = getActiveFiscalKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertextBase64: Buffer.concat([iv, tag, encrypted]).toString("base64"),
    keyVersion: version,
  };
}

export function decryptFiscalBuffer(
  ciphertextBase64: string,
  keyVersion: string,
): Buffer {
  const raw = Buffer.from(ciphertextBase64, "base64");
  if (raw.length < IV_LENGTH + AUTH_TAG_LENGTH) {
    throw new Error("Buffer criptografado fiscal inválido.");
  }
  const key = resolveKeyByVersion(keyVersion);
  const iv = raw.subarray(0, IV_LENGTH);
  const tag = raw.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
  const encrypted = raw.subarray(IV_LENGTH + AUTH_TAG_LENGTH);
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}

export function sha256Hex(data: Buffer | string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

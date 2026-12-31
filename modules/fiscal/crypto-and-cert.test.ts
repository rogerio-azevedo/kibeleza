import crypto from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  generateSyntheticA1Pfx,
  maskCertificateSubject,
  parseAndValidateA1Pfx,
} from "./certificate-parser";
import {
  decryptFiscalBuffer,
  decryptFiscalSecret,
  encryptFiscalBuffer,
  encryptFiscalSecret,
} from "./crypto";

describe("Criptografia AES-256-GCM com rotação de chave e validação PKCS#12 A1 (04G.1)", () => {
  const origEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...origEnv };
  });

  it("criptografa/descriptografa segredos e buffers PFX e suporta rotação de chave sem invalidar artefatos antigos", () => {
    const keyV1 = crypto.randomBytes(32).toString("base64");
    const keyV2 = crypto.randomBytes(32).toString("base64");

    process.env.FISCAL_ENCRYPTION_KEY = keyV1;
    process.env.FISCAL_ENCRYPTION_KEY_VERSION = "v1";
    delete process.env.FISCAL_ENCRYPTION_PREVIOUS_KEYS;

    const encSecretV1 = encryptFiscalSecret("SenhaSuperSecreta#2026");
    expect(encSecretV1.keyVersion).toBe("v1");
    expect(encSecretV1.ciphertext).not.toContain("SenhaSuperSecreta");

    const samplePfx = Buffer.from("synthetic-pfx-binary-payload-for-crypto-test");
    const encBufV1 = encryptFiscalBuffer(samplePfx);
    expect(encBufV1.keyVersion).toBe("v1");

    // Rotaciona para v2 mantendo v1 em FISCAL_ENCRYPTION_PREVIOUS_KEYS
    process.env.FISCAL_ENCRYPTION_KEY = keyV2;
    process.env.FISCAL_ENCRYPTION_KEY_VERSION = "v2";
    process.env.FISCAL_ENCRYPTION_PREVIOUS_KEYS = JSON.stringify({ v1: keyV1 });

    // Segredo antigo (v1) continua legível após rotação
    expect(decryptFiscalSecret(encSecretV1.ciphertext)).toBe(
      "SenhaSuperSecreta#2026",
    );
    expect(
      decryptFiscalBuffer(encBufV1.ciphertextBase64, encBufV1.keyVersion).equals(
        samplePfx,
      ),
    ).toBe(true);

    // Novo segredo nasce em v2
    const encSecretV2 = encryptFiscalSecret("NovaSenha#2027");
    expect(encSecretV2.keyVersion).toBe("v2");
    expect(decryptFiscalSecret(encSecretV2.ciphertext)).toBe("NovaSenha#2027");
  });

  it("bloqueia ausência de FISCAL_ENCRYPTION_KEY em produção (sem fallback inseguro)", () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    delete process.env.FISCAL_ENCRYPTION_KEY;
    expect(() => encryptFiscalSecret("teste")).toThrow(/FISCAL_ENCRYPTION_KEY/);
  });

  it("valida certificado A1 sintético, rejeita senha errada, expirado e titularidade divergente", () => {
    const validCnpj = "12345678000195";
    const otherCnpj = "98765432000199";

    const synth = generateSyntheticA1Pfx({
      cnpj: validCnpj,
      legalName: "ESCOVATO DEMO LTDA",
      password: "cert-pass-2026",
      validDays: 180,
    });

    // Válido
    const ok = parseAndValidateA1Pfx({
      pfxBuffer: synth.pfxBuffer,
      password: "cert-pass-2026",
      expectedIssuerCnpj: validCnpj,
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.data.holderCnpj).toBe(validCnpj);
      expect(ok.data.isSynthetic).toBe(true);
      expect(ok.data.subjectCnMasked).not.toContain("12345678");
    }

    // Senha incorreta
    const badPass = parseAndValidateA1Pfx({
      pfxBuffer: synth.pfxBuffer,
      password: "senha-errada",
      expectedIssuerCnpj: validCnpj,
    });
    expect(badPass.ok).toBe(false);
    if (!badPass.ok) expect(badPass.code).toBe("INVALID_PASSWORD_OR_PFX");

    // CNPJ incompatível
    const wrongHolder = parseAndValidateA1Pfx({
      pfxBuffer: synth.pfxBuffer,
      password: "cert-pass-2026",
      expectedIssuerCnpj: otherCnpj,
    });
    expect(wrongHolder.ok).toBe(false);
    if (!wrongHolder.ok) expect(wrongHolder.code).toBe("HOLDER_CNPJ_MISMATCH");

    // Expirado
    const expired = generateSyntheticA1Pfx({
      cnpj: validCnpj,
      legalName: "ESCOVATO EXPIRED LTDA",
      password: "cert-pass-2026",
      expiredDaysAgo: 10,
    });
    const expCheck = parseAndValidateA1Pfx({
      pfxBuffer: expired.pfxBuffer,
      password: "cert-pass-2026",
      expectedIssuerCnpj: validCnpj,
    });
    expect(expCheck.ok).toBe(false);
    if (!expCheck.ok) expect(expCheck.code).toBe("CERTIFICATE_EXPIRED");

    expect(maskCertificateSubject("SALAO EXEMPLO:12345678000195")).toContain(
      "12.***.***/0001-95",
    );
  });
});

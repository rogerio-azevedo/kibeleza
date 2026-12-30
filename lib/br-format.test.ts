import { describe, expect, it } from "vitest";
import {
  formatBirthDatePtBr,
  formatCpfForDisplay,
  normalizeAndValidateCpf,
  normalizeCep,
  normalizePhoneNumber,
  normalizeSearchText,
} from "./br-format";

describe("Normalização e validação brasileira (telefone, CPF, CEP, busca)", () => {
  it("normaliza telefones brasileiros em E.164 e formato legível", () => {
    expect(normalizePhoneNumber("(65) 99988-7766")).toEqual({
      e164: "+5565999887766",
      formatted: "(65) 99988-7766",
    });
    expect(normalizePhoneNumber("65999887766")).toEqual({
      e164: "+5565999887766",
      formatted: "(65) 99988-7766",
    });
    expect(normalizePhoneNumber("+55 65 3622-1100")).toEqual({
      e164: "+556536221100",
      formatted: "(65) 3622-1100",
    });
    expect(normalizePhoneNumber("065999887766")).toEqual({
      e164: "+5565999887766",
      formatted: "(65) 99988-7766",
    });
    expect(normalizePhoneNumber("+14155552671")).toEqual({
      e164: "+14155552671",
      formatted: "+14155552671",
    });
  });

  it("rejeita telefones inválidos", () => {
    expect(normalizePhoneNumber("12345")).toBeNull();
    expect(normalizePhoneNumber("(00) 99988-7766")).toBeNull();
    expect(normalizePhoneNumber("")).toBeNull();
  });

  it("valida CPF preservando zeros à esquerda e rejeita inválidos", () => {
    // CPF sintético matematicamente válido começando com zero (012.345.678-90 não é válido; calculado abaixo: 014.789.632-08)
    // Vamos gerar/usar 2 CPFs sintéticos válidos conhecidos matematicamente:
    // 52998224725 e 00000000191 (começa com zeros!)
    expect(normalizeAndValidateCpf("000.000.001-91")).toBe("00000000191");
    expect(formatCpfForDisplay("00000000191")).toBe("000.000.001-91");
    expect(normalizeAndValidateCpf("529.982.247-25")).toBe("52998224725");

    expect(normalizeAndValidateCpf("111.111.111-11")).toBeNull();
    expect(normalizeAndValidateCpf("529.982.247-26")).toBeNull();
    expect(normalizeAndValidateCpf("12345")).toBeNull();
  });

  it("normaliza CEP, data de nascimento e texto de busca sem acentos", () => {
    expect(normalizeCep("78005000")).toBe("78005-000");
    expect(normalizeCep("78005-000")).toBe("78005-000");
    expect(normalizeCep("123")).toBeNull();
    expect(formatBirthDatePtBr("1992-07-15")).toBe("15/07/1992");
    expect(normalizeSearchText("  Maria   José  Assunção ")).toBe(
      "maria jose assuncao",
    );
  });
});

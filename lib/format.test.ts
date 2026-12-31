import { describe, expect, it } from "vitest";
import {
  formatDatePtBr,
  formatDateShortPtBr,
  maskEmail,
  normalizeEmail,
} from "./format";

describe("lib/format", () => {
  it("formata data curta e média no fuso padrão pt-BR", () => {
    const iso = "2026-12-31T15:30:00.000Z";
    expect(formatDateShortPtBr(iso)).toBe("31/12/2026");
    expect(formatDatePtBr(iso)).toMatch(/31.*dez.*2026/i);
  });

  it("normaliza e mascara e-mails sem expor o endereço completo", () => {
    expect(normalizeEmail("  Maria@Exemplo.COM  ")).toBe("maria@exemplo.com");
    expect(maskEmail("maria@exemplo.com")).toBe("ma***@exemplo.com");
  });
});


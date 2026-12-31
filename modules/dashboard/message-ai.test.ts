import { describe, expect, it } from "vitest";
import {
  buildContextualFallbackTemplate,
  buildWhatsAppLink,
  buildZeroPiiGeminiPrompt,
} from "./message-ai";

describe("Gerador de mensagens personalizadas (Zero-PII + WhatsApp)", () => {
  it("monta prompt para Gemini estritamente sem PII usando placeholders {{CLIENTE}} e {{SALAO}}", () => {
    const prompt = buildZeroPiiGeminiPrompt({
      occasion: "birthday",
      tone: "miss_you",
      serviceName: "Retoque de raiz",
      daysSinceLastVisit: 75,
      daysOverdue: null,
      suggestedReturnDays: null,
      totalVisits: 3,
      variation: 0,
    });

    expect(prompt).toContain("{{CLIENTE}}");
    expect(prompt).toContain("{{SALAO}}");
    expect(prompt).toContain("75 dias");
    expect(prompt).toContain("Retoque de raiz");
    // Nenhum número de telefone, CPF, e-mail ou nome próprio real deve constar no prompt
    expect(prompt).not.toMatch(/\+55|\(\d{2}\)|\d{3}\.\d{3}\.\d{3}-\d{2}|@/);
  });

  it("gera fallback emocional de saudade para aniversariante ausente há bastante tempo e varia textos", () => {
    const msg0 = buildContextualFallbackTemplate({
      occasion: "birthday",
      tone: "miss_you",
      serviceName: "Retoque de raiz",
      daysSinceLastVisit: 75,
      daysOverdue: null,
      totalVisits: 1,
      variation: 0,
    });
    const msg1 = buildContextualFallbackTemplate({
      occasion: "birthday",
      tone: "miss_you",
      serviceName: "Retoque de raiz",
      daysSinceLastVisit: 75,
      daysOverdue: null,
      totalVisits: 1,
      variation: 1,
    });

    expect(msg0).toContain("{{CLIENTE}}");
    expect(msg0).toContain("{{SALAO}}");
    expect(msg0.toLowerCase()).toMatch(/falta|saudade/);
    expect(msg1).not.toBe(msg0);
  });

  it("gera link wa.me válido com telefone normalizado e texto codificado em UTF-8", () => {
    const url = buildWhatsAppLink(
      "+5565990000105",
      "Oi, Eduarda! Parabéns pelo seu dia!",
    );
    expect(url).toBe(
      "https://wa.me/5565990000105?text=Oi%2C%20Eduarda!%20Parab%C3%A9ns%20pelo%20seu%20dia!",
    );
  });
});

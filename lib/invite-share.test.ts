import { describe, expect, it } from "vitest";
import { BRAND } from "./brand";
import {
  buildInviteShareMessage,
  buildInviteUrl,
  buildWhatsAppShareUrl,
} from "./invite-share";

describe("Utilitários de compartilhamento de convite (link + WhatsApp)", () => {
  it("monta a URL completa do convite sem barras duplicadas", () => {
    expect(
      buildInviteUrl("/convite/token-abc", "https://kibeleza.vercel.app/"),
    ).toBe("https://kibeleza.vercel.app/convite/token-abc");
    expect(
      buildInviteUrl("convite/token-abc", "http://localhost:3000"),
    ).toBe("http://localhost:3000/convite/token-abc");
  });

  it("gera mensagem em pt-BR com marca centralizada, contexto e link de uso único", () => {
    const message = buildInviteShareMessage({
      organizationName: "Salão Escovato",
      locationName: "Matriz",
      roleName: "Proprietário",
      inviteUrl: "https://kibeleza.vercel.app/convite/token-xyz",
    });

    expect(message).toContain(BRAND.name);
    expect(message).toContain("Salão: Salão Escovato");
    expect(message).toContain("Unidade: Matriz");
    expect(message).toContain("Perfil: Proprietário");
    expect(message).toContain(
      "https://kibeleza.vercel.app/convite/token-xyz",
    );
  });

  it("gera URL oficial do WhatsApp com a mensagem corretamente codificada", () => {
    const message = buildInviteShareMessage({
      organizationName: "Salão Escovato",
      roleName: "Proprietário",
      inviteUrl: "https://kibeleza.vercel.app/convite/token-xyz",
    });

    const waUrl = buildWhatsAppShareUrl(message);
    expect(waUrl.startsWith("https://wa.me/?text=")).toBe(true);
    const decoded = decodeURIComponent(waUrl.replace("https://wa.me/?text=", ""));
    expect(decoded).toBe(message);
  });
});

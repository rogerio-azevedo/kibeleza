import { describe, expect, it } from "vitest";
import type { AgendaBookableServiceDTO } from "@/modules/appointments/schemas";
import { selectBookingExecutor } from "./booking-service-selection";

function svc(ids: string[]): AgendaBookableServiceDTO {
  return {
    id: "service", name: "Hidratação", categoryName: "Cabelo", durationMinutes: 45,
    priceCents: 9000,
    enabledProfessionals: ids.map(professionalProfileId => ({
      professionalProfileId, displayName: professionalProfileId,
      effectiveDurationMinutes: 55, effectivePriceCents: 9500,
    })),
  };
}

describe("executor após selecionar serviço explicitamente", () => {
  it("preserva o profissional do horário clicado se habilitado", () => {
    expect(selectBookingExecutor(svc(["a","b"]), "b", "")).toBe("b");
  });
  it("não muda o executor silenciosamente se o novo serviço for incompatível", () => {
    expect(selectBookingExecutor(svc(["b"]), "a", "")).toBe("");
  });
  it("seleciona automaticamente apenas o único habilitado de um formulário sem preferência", () => {
    expect(selectBookingExecutor(svc(["b"]), "", "")).toBe("b");
    expect(selectBookingExecutor(svc(["a","b"]), "", "")).toBe("");
    expect(selectBookingExecutor(svc([]), "", "")).toBe("");
  });
  it("exclui o consumidor profissional do conjunto de executores (04JK)", () => {
    expect(selectBookingExecutor(svc(["a","b"]), "a", "a")).toBe("");
    expect(selectBookingExecutor(svc(["a","b"]), "", "a")).toBe("b");
    expect(selectBookingExecutor(svc(["a"]), "", "a")).toBe("");
  });
});

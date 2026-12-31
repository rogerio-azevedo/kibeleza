import { describe, expect, it } from "vitest";
import { matchesComboboxOption } from "./searchable-combobox";

describe("Busca de opções do Design System", () => {
  const service = { value: "svc1", label: "Hidratação Profunda", detail: "60 min · R$ 100,00" };
  const product = { value: "prod1", label: "Óleo Reparador", searchText: "SKU-ABC 1234567890" };

  it("encontra por nome independentemente de maiúsculas, acentos e espaços", () => {
    expect(matchesComboboxOption(service, "HIDRATACAO")).toBe(true);
    expect(matchesComboboxOption(service, "  profunda  hidrataçao ")).toBe(true);
    expect(matchesComboboxOption(service, "")).toBe(true);
    expect(matchesComboboxOption(service, "outro")).toBe(false);
  });

  it("encontra SKU e código de barras sem usar um ID interno como nome", () => {
    expect(matchesComboboxOption(product, "oleo SKU-abc")).toBe(true);
    expect(matchesComboboxOption(product, "123456")).toBe(true);
    expect(matchesComboboxOption(product, "prod1")).toBe(false);
  });
});

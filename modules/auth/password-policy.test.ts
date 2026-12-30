import { describe, expect, it } from "vitest";
import { passwordPolicySchema } from "./schemas";
import { bootstrapSuperadminInputSchema } from "@/modules/platform/schemas";

describe("Política de senha", () => {
  it("aceita oito caracteres com letra e número, inclusive no bootstrap", () => {
    expect(passwordPolicySchema.safeParse("Abcdef12").success).toBe(true);
    expect(bootstrapSuperadminInputSchema.safeParse({name: "Teste", email: "test@example.invalid", password: "Abcdef12"}).success).toBe(true);
  });
  it("rejeita sete caracteres e mantém a exigência de letra e número", () => {
    for (const password of ["Abcde12", "abcdefgh", "12345678"]) {
      expect(passwordPolicySchema.safeParse(password).success).toBe(false);
    }
  });
});

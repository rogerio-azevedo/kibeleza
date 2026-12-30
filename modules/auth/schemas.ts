import { z } from "zod";
import { normalizeEmail } from "@/lib/format";

export const canonicalEmailSchema = z
  .string()
  .trim()
  .min(1, "Informe o e-mail.")
  .max(254, "E-mail muito longo.")
  .transform((val) => normalizeEmail(val))
  .pipe(z.string().email("Informe um e-mail válido."));

export const passwordPolicySchema = z
  .string()
  .min(10, "A senha deve ter pelo menos 10 caracteres.")
  .max(128, "A senha deve ter no máximo 128 caracteres.")
  .refine((val) => /[A-Za-z]/.test(val), {
    message: "A senha deve conter ao menos uma letra.",
  })
  .refine((val) => /\d/.test(val), {
    message: "A senha deve conter ao menos um número.",
  });

export const loginInputSchema = z.object({
  email: canonicalEmailSchema,
  password: z
    .string()
    .min(1, "Informe a senha.")
    .max(128, "Senha inválida."),
});

export const requestPasswordResetInputSchema = z.object({
  email: canonicalEmailSchema,
});

export const confirmPasswordResetInputSchema = z.object({
  token: z.string().trim().min(10, "Link de redefinição inválido."),
  newPassword: passwordPolicySchema,
});

export type LoginInput = z.infer<typeof loginInputSchema>;
export type RequestPasswordResetInput = z.infer<
  typeof requestPasswordResetInputSchema
>;
export type ConfirmPasswordResetInput = z.infer<
  typeof confirmPasswordResetInputSchema
>;

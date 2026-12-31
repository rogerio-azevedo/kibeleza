import { z } from "zod";
import {
  canonicalEmailSchema,
  passwordPolicySchema,
} from "@/modules/auth/schemas";
import { ROLE_CODES } from "@/modules/authorization/permissions";

export const createLocationInvitationSchema = z.object({
  email: canonicalEmailSchema,
  roleCode: z.enum(ROLE_CODES, {
    message: "Papel inválido para o convite.",
  }),
  professionalId: z.string().uuid("Profissional inválido.").optional(),
  expiresInHours: z.coerce
    .number()
    .int()
    .min(1, "Validade mínima de 1 hora.")
    .max(168, "Validade máxima de 7 dias.")
    .default(72),
}).superRefine((input, ctx) => {
  if (input.roleCode === "profissional" && !input.professionalId) {
    ctx.addIssue({ code: "custom", path: ["professionalId"], message: "Selecione o profissional que receberá o acesso." });
  }
  if (input.roleCode !== "profissional" && input.professionalId) {
    ctx.addIssue({ code: "custom", path: ["professionalId"], message: "A associação profissional é exclusiva do papel Profissional." });
  }
});

export const acceptInvitationExistingAccountSchema = z.object({
  mode: z.literal("existing_account"),
});

export const acceptInvitationNewAccountSchema = z.object({
  mode: z.literal("new_account"),
  name: z
    .string()
    .trim()
    .min(2, "Informe seu nome completo.")
    .max(120, "Nome muito longo."),
  password: passwordPolicySchema,
});

export const acceptInvitationBodySchema = z.discriminatedUnion("mode", [
  acceptInvitationExistingAccountSchema,
  acceptInvitationNewAccountSchema,
]);

export type CreateLocationInvitationInput = z.infer<
  typeof createLocationInvitationSchema
>;
export type AcceptInvitationBody = z.infer<typeof acceptInvitationBodySchema>;

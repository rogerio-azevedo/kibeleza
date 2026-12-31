import { z } from "zod";
import {
  PERSON_PENDING_REASON_CODES,
  PERSON_PENDING_SCOPES,
  PERSON_PENDING_STATUSES,
  type PersonPendingReasonCode,
  type PersonPendingScope,
  type PersonPendingStatus,
} from "@/db/schema/people";

export const PERSON_PENDING_FILTERS = ["all", "pending", "ok"] as const;
export type PersonPendingFilter = (typeof PERSON_PENDING_FILTERS)[number];

export const PERSON_PENDING_REASON_LABELS: Record<
  PersonPendingReasonCode,
  string
> = {
  missing_valid_phone: "Celular ausente ou inválido",
  duplicate_cpf_cleared: "CPF duplicado removido",
  invalid_cpf_cleared: "CPF inválido removido",
  invalid_email_cleared: "E-mail inválido removido",
  invalid_birth_date_cleared: "Data de nascimento inválida",
  invalid_secondary_phone_cleared: "Telefone secundário inválido",
  invalid_address_cleared: "Endereço/CEP inválido",
  shared_contact_separate_identity: "Contato compartilhado com cliente",
  duplicate_tuple_distinct_id: "Cadastro parecido com outro ID legado",
  legacy_manager_review: "Revisar marcador de Gestor do legado",
  other_legacy_review: "Revisão cadastral da migração",
};

export const PERSON_PENDING_REASON_GUIDANCE: Record<
  PersonPendingReasonCode,
  string
> = {
  missing_valid_phone:
    "Informe um celular válido com DDD no formulário e salve o cadastro para concluir a correção e liberar contatos.",
  duplicate_cpf_cleared:
    "Confirme o CPF verdadeiro com a pessoa e salve no campo CPF do formulário (ou registre justificativa após conferir que não há CPF).",
  invalid_cpf_cleared:
    "Informe um CPF válido no campo CPF do formulário e salve, ou confirme após conferir com a pessoa.",
  invalid_email_cleared:
    "Informe um e-mail válido no formulário e salve, ou confirme após conferir com a pessoa.",
  invalid_birth_date_cleared:
    "Informe a data de nascimento correta no formulário e salve, ou confirme após revisão.",
  invalid_secondary_phone_cleared:
    "Informe um telefone secundário válido no formulário ou confirme que não será utilizado.",
  invalid_address_cleared:
    "Revise CEP e UF no endereço do formulário e salve, ou confirme após conferência.",
  shared_contact_separate_identity:
    "Este profissional foi importado como identidade separada de um cliente com o mesmo contato. Revise o cadastro e confirme quando estiver conferido.",
  duplicate_tuple_distinct_id:
    "Havia outro cadastro legado com dados parecidos e ID distinto. Confira a titularidade antes de marcar como resolvido.",
  legacy_manager_review:
    "No sistema anterior havia indicação de Gestor. Nenhum acesso foi concedido automaticamente; decida na tela de Acessos se enviará convite.",
  other_legacy_review:
    "Confira os dados cadastrais informados e registre a conclusão da revisão.",
};

export type PersonRegistrationPendingDTO = {
  id: string;
  entityScope: PersonPendingScope;
  reasonCode: PersonPendingReasonCode;
  reasonLabel: string;
  guidance: string;
  sourceDataset: string | null;
  legacyId: string | null;
  description: string;
  status: PersonPendingStatus;
  requiresPhoneFixBeforeResolve: boolean;
  resolutionNotes: string | null;
  resolvedByName: string | null;
  createdAt: string;
  resolvedAt: string | null;
};

export const resolvePersonPendingInputSchema = z.object({
  pendingId: z.string().uuid("Pendência inválida."),
  resolutionNotes: z
    .string()
    .trim()
    .min(
      5,
      "Informe uma justificativa clara (mínimo 5 caracteres) para registrar a resolução.",
    )
    .max(300, "Informe no máximo 300 caracteres na justificativa."),
});

export {
  PERSON_PENDING_REASON_CODES,
  PERSON_PENDING_SCOPES,
  PERSON_PENDING_STATUSES,
};

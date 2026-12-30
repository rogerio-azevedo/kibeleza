"use client";

import { ChevronDown } from "lucide-react";
import { useId } from "react";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import {
  ACQUISITION_ORIGINS,
  ACQUISITION_ORIGIN_LABELS,
  BR_UF_CODES,
} from "@/modules/customers/schemas";

export type CustomerFormValues = {
  fullName: string;
  phone: string;
  secondaryPhone: string;
  email: string;
  cpf: string;
  birthDate: string;
  acquisitionOrigin: string;
  referralNote: string;
  notes: string;
  addressCep: string;
  addressStreet: string;
  addressNumber: string;
  addressComplement: string;
  addressNeighborhood: string;
  addressCity: string;
  addressState: string;
  consentWhatsappTransactional: string;
  consentWhatsappMarketing: string;
  consentEmailMarketing: string;
};

export const EMPTY_CUSTOMER_FORM_VALUES: CustomerFormValues = {
  fullName: "",
  phone: "",
  secondaryPhone: "",
  email: "",
  cpf: "",
  birthDate: "",
  acquisitionOrigin: "",
  referralNote: "",
  notes: "",
  addressCep: "",
  addressStreet: "",
  addressNumber: "",
  addressComplement: "",
  addressNeighborhood: "",
  addressCity: "",
  addressState: "",
  consentWhatsappTransactional: "",
  consentWhatsappMarketing: "",
  consentEmailMarketing: "",
};

const selectClassName =
  "flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:border-primary disabled:cursor-not-allowed disabled:opacity-60";

const textareaClassName =
  "flex min-h-24 w-full rounded-[10px] border border-input bg-card px-3.5 py-2.5 text-base md:text-sm text-foreground placeholder:text-muted-foreground/80 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:border-primary disabled:cursor-not-allowed disabled:opacity-60 resize-y";

export function CustomerFormFields({
  values,
  onChange,
  disabled = false,
  defaultExpanded = false,
  showInitialConsents = false,
}: {
  values: CustomerFormValues;
  onChange: (patch: Partial<CustomerFormValues>) => void;
  disabled?: boolean;
  defaultExpanded?: boolean;
  showInitialConsents?: boolean;
}) {
  const fullNameId = useId();
  const phoneId = useId();
  const secondaryPhoneId = useId();
  const emailId = useId();
  const cpfId = useId();
  const birthDateId = useId();
  const originId = useId();
  const referralNoteId = useId();
  const notesId = useId();
  const cepId = useId();
  const streetId = useId();
  const numberId = useId();
  const complementId = useId();
  const neighborhoodId = useId();
  const cityId = useId();
  const stateId = useId();
  const consentWaTxId = useId();
  const consentWaMktId = useId();
  const consentEmailMktId = useId();

  const hasAddressFilled = Boolean(
    values.addressCep ||
      values.addressStreet ||
      values.addressNumber ||
      values.addressComplement ||
      values.addressNeighborhood ||
      values.addressCity ||
      values.addressState,
  );

  return (
    <div className="space-y-4">
      {/* Dados essenciais — sempre abertos para cadastro rápido de balcão */}
      <div className="space-y-3.5">
        <Field label="Nome completo" htmlFor={fullNameId} required>
          <Input
            id={fullNameId}
            name="fullName"
            type="text"
            autoComplete="name"
            placeholder="Ex.: Camila Ferreira"
            required
            disabled={disabled}
            value={values.fullName}
            onChange={(e) => onChange({ fullName: e.target.value })}
          />
        </Field>

        <Field
          label="Celular / WhatsApp"
          htmlFor={phoneId}
          hint="Com DDD (ex.: (65) 99999-1234) ou código internacional (+55...)."
          required
        >
          <Input
            id={phoneId}
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="(65) 99999-1234"
            required
            disabled={disabled}
            value={values.phone}
            onChange={(e) => onChange({ phone: e.target.value })}
          />
        </Field>
      </div>

      {/* Dados complementares opcionais */}
      <details
        open={defaultExpanded}
        className="group rounded-[10px] border border-border bg-muted/35 px-3.5 py-3"
      >
        <summary className="flex min-h-9 cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium text-foreground select-none">
          <span>Contato, documentos e observações (opcional)</span>
          <ChevronDown
            className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
            aria-hidden="true"
          />
        </summary>

        <div className="mt-3.5 space-y-3.5 border-t border-border/80 pt-3.5">
          <div className="grid gap-3.5 sm:grid-cols-2">
            <Field label="E-mail" htmlFor={emailId}>
              <Input
                id={emailId}
                name="email"
                type="email"
                autoComplete="email"
                placeholder="cliente@exemplo.com"
                disabled={disabled}
                value={values.email}
                onChange={(e) => onChange({ email: e.target.value })}
              />
            </Field>

            <Field label="Telefone secundário" htmlFor={secondaryPhoneId}>
              <Input
                id={secondaryPhoneId}
                name="secondaryPhone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                placeholder="(65) 3000-0000"
                disabled={disabled}
                value={values.secondaryPhone}
                onChange={(e) => onChange({ secondaryPhone: e.target.value })}
              />
            </Field>
          </div>

          <div className="grid gap-3.5 sm:grid-cols-2">
            <Field
              label="CPF"
              htmlFor={cpfId}
              hint="Opcional. Zeros à esquerda preservados."
            >
              <Input
                id={cpfId}
                name="cpf"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                placeholder="000.000.000-00"
                disabled={disabled}
                value={values.cpf}
                onChange={(e) => onChange({ cpf: e.target.value })}
              />
            </Field>

            <Field label="Data de nascimento" htmlFor={birthDateId}>
              <Input
                id={birthDateId}
                name="birthDate"
                type="date"
                autoComplete="off"
                disabled={disabled}
                value={values.birthDate}
                onChange={(e) => onChange({ birthDate: e.target.value })}
              />
            </Field>
          </div>

          <div className="grid gap-3.5 sm:grid-cols-2">
            <Field label="Como conheceu o salão" htmlFor={originId}>
              <select
                id={originId}
                name="acquisitionOrigin"
                autoComplete="off"
                disabled={disabled}
                value={values.acquisitionOrigin}
                onChange={(e) =>
                  onChange({ acquisitionOrigin: e.target.value })
                }
                className={selectClassName}
              >
                <option value="">Não informado</option>
                {ACQUISITION_ORIGINS.map((origin) => (
                  <option key={origin} value={origin}>
                    {ACQUISITION_ORIGIN_LABELS[origin]}
                  </option>
                ))}
              </select>
            </Field>

            <Field
              label="Detalhe da origem ou indicação"
              htmlFor={referralNoteId}
            >
              <Input
                id={referralNoteId}
                name="referralNote"
                type="text"
                autoComplete="off"
                placeholder="Ex.: Indicado por Ana Paula"
                disabled={disabled}
                value={values.referralNote}
                onChange={(e) => onChange({ referralNote: e.target.value })}
              />
            </Field>
          </div>

          <Field
            label="Observações gerais da recepção"
            htmlFor={notesId}
            hint="Use para preferências de atendimento ou recados gerais. Evite dados clínicos sensíveis."
          >
            <textarea
              id={notesId}
              name="notes"
              autoComplete="off"
              rows={3}
              placeholder="Ex.: Prefere horário no período da manhã."
              disabled={disabled}
              value={values.notes}
              onChange={(e) => onChange({ notes: e.target.value })}
              className={textareaClassName}
            />
          </Field>
        </div>
      </details>

      {/* Endereço opcional */}
      <details
        open={defaultExpanded && hasAddressFilled}
        className="group rounded-[10px] border border-border bg-muted/35 px-3.5 py-3"
      >
        <summary className="flex min-h-9 cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium text-foreground select-none">
          <span>Endereço (opcional)</span>
          <ChevronDown
            className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
            aria-hidden="true"
          />
        </summary>

        <div className="mt-3.5 space-y-3.5 border-t border-border/80 pt-3.5">
          <div className="grid gap-3.5 sm:grid-cols-3">
            <Field label="CEP" htmlFor={cepId}>
              <Input
                id={cepId}
                name="addressCep"
                type="text"
                inputMode="numeric"
                autoComplete="postal-code"
                placeholder="78000-000"
                disabled={disabled}
                value={values.addressCep}
                onChange={(e) => onChange({ addressCep: e.target.value })}
              />
            </Field>

            <Field
              label="Logradouro"
              htmlFor={streetId}
              className="sm:col-span-2"
            >
              <Input
                id={streetId}
                name="addressStreet"
                type="text"
                autoComplete="street-address"
                placeholder="Rua, avenida..."
                disabled={disabled}
                value={values.addressStreet}
                onChange={(e) => onChange({ addressStreet: e.target.value })}
              />
            </Field>
          </div>

          <div className="grid gap-3.5 sm:grid-cols-3">
            <Field label="Número" htmlFor={numberId}>
              <Input
                id={numberId}
                name="addressNumber"
                type="text"
                autoComplete="off"
                placeholder="123"
                disabled={disabled}
                value={values.addressNumber}
                onChange={(e) => onChange({ addressNumber: e.target.value })}
              />
            </Field>

            <Field
              label="Complemento"
              htmlFor={complementId}
              className="sm:col-span-2"
            >
              <Input
                id={complementId}
                name="addressComplement"
                type="text"
                autoComplete="off"
                placeholder="Apto, bloco, sala..."
                disabled={disabled}
                value={values.addressComplement}
                onChange={(e) =>
                  onChange({ addressComplement: e.target.value })
                }
              />
            </Field>
          </div>

          <div className="grid gap-3.5 sm:grid-cols-3">
            <Field label="Bairro" htmlFor={neighborhoodId}>
              <Input
                id={neighborhoodId}
                name="addressNeighborhood"
                type="text"
                autoComplete="off"
                placeholder="Centro"
                disabled={disabled}
                value={values.addressNeighborhood}
                onChange={(e) =>
                  onChange({ addressNeighborhood: e.target.value })
                }
              />
            </Field>

            <Field label="Cidade" htmlFor={cityId}>
              <Input
                id={cityId}
                name="addressCity"
                type="text"
                autoComplete="address-level2"
                placeholder="Cuiabá"
                disabled={disabled}
                value={values.addressCity}
                onChange={(e) => onChange({ addressCity: e.target.value })}
              />
            </Field>

            <Field label="UF" htmlFor={stateId}>
              <select
                id={stateId}
                name="addressState"
                autoComplete="address-level1"
                disabled={disabled}
                value={values.addressState}
                onChange={(e) => onChange({ addressState: e.target.value })}
                className={cn(selectClassName)}
              >
                <option value="">--</option>
                {BR_UF_CODES.map((uf) => (
                  <option key={uf} value={uf}>
                    {uf}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </div>
      </details>

      {/* Consentimentos iniciais opcionais (apenas na criação rápida) */}
      {showInitialConsents ? (
        <details className="group rounded-[10px] border border-border bg-muted/35 px-3.5 py-3">
          <summary className="flex min-h-9 cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium text-foreground select-none">
            <span>Preferências de comunicação (opcional)</span>
            <ChevronDown
              className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
              aria-hidden="true"
            />
          </summary>

          <div className="mt-3.5 space-y-3 border-t border-border/80 pt-3.5">
            <p className="text-xs text-muted-foreground leading-relaxed">
              Registre apenas o que o cliente confirmou na recepção. O histórico
              fica salvo na ficha e pode ser alterado a qualquer momento.
            </p>

            <Field
              label="WhatsApp — avisos e lembretes de agendamento"
              htmlFor={consentWaTxId}
            >
              <select
                id={consentWaTxId}
                name="consentWhatsappTransactional"
                autoComplete="off"
                disabled={disabled}
                value={values.consentWhatsappTransactional}
                onChange={(e) =>
                  onChange({ consentWhatsappTransactional: e.target.value })
                }
                className={selectClassName}
              >
                <option value="">Não registrado agora</option>
                <option value="granted">Autorizado pelo cliente</option>
                <option value="revoked">Recusado (opt-out)</option>
              </select>
            </Field>

            <Field
              label="WhatsApp — novidades e campanhas promocionais"
              htmlFor={consentWaMktId}
            >
              <select
                id={consentWaMktId}
                name="consentWhatsappMarketing"
                autoComplete="off"
                disabled={disabled}
                value={values.consentWhatsappMarketing}
                onChange={(e) =>
                  onChange({ consentWhatsappMarketing: e.target.value })
                }
                className={selectClassName}
              >
                <option value="">Não registrado agora</option>
                <option value="granted">Autorizado pelo cliente</option>
                <option value="revoked">Recusado (opt-out)</option>
              </select>
            </Field>

            <Field
              label="E-mail — novidades e campanhas promocionais"
              htmlFor={consentEmailMktId}
            >
              <select
                id={consentEmailMktId}
                name="consentEmailMarketing"
                autoComplete="off"
                disabled={disabled}
                value={values.consentEmailMarketing}
                onChange={(e) =>
                  onChange({ consentEmailMarketing: e.target.value })
                }
                className={selectClassName}
              >
                <option value="">Não registrado agora</option>
                <option value="granted">Autorizado pelo cliente</option>
                <option value="revoked">Recusado (opt-out)</option>
              </select>
            </Field>
          </div>
        </details>
      ) : null}
    </div>
  );
}

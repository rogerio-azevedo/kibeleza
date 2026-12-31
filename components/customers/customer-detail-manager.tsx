"use client";

import {
  Archive,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Clock,
  MapPin,
  MessageSquare,
  Phone,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ShieldOff,
  UserCheck,
  UserX,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useId, useState, useTransition } from "react";
import {
  recordCustomerConsentAction,
  resolveCustomerPendingAction,
  setCustomerStatusAction,
  updateCustomerAction,
  type UpdateCustomerActionState,
} from "@/app/actions/customers";
import {
  PendingCorrectionBadge,
  RegistrationPendingsPanel,
} from "@/components/people/registration-pendings-panel";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import type {
  ConsentChannel,
  ConsentPurpose,
  ConsentStatus,
} from "@/db/schema/people";
import { formatDatePtBr, formatDateTimePtBr } from "@/lib/format";
import { formatCurrencyCentsPtBr } from "@/lib/money";
import {
  formatMinutesToHHMM,
  formatPriceCentsPtBr,
} from "@/lib/time-slots";
import {
  APPOINTMENT_STATUS_LABELS,
  BOOKING_SOURCE_LABELS,
  type CustomerAppointmentHistoryItemDTO,
} from "@/modules/appointments/schemas";
import {
  COMMAND_STATUS_LABELS,
  type CommandSummaryDTO,
} from "@/modules/commands/schemas";
import {
  CONSENT_CHANNEL_LABELS,
  CONSENT_COLLECTION_SOURCES,
  CONSENT_COLLECTION_SOURCE_LABELS,
  CONSENT_PURPOSE_LABELS,
  CONSENT_STATUS_LABELS,
  type ConsentCollectionSource,
  type CustomerDetailDTO,
} from "@/modules/customers/schemas";
import {
  CustomerFormFields,
  type CustomerFormValues,
} from "./customer-form-fields";

const initialUpdateState: UpdateCustomerActionState = { ok: false };

function toFormValues(customer: CustomerDetailDTO): CustomerFormValues {
  return {
    fullName: customer.fullName,
    phone:
      customer.contactStatus === "valid" && customer.phoneE164
        ? customer.phoneDisplay
        : "",
    secondaryPhone: customer.secondaryPhoneDisplay ?? "",
    email: customer.email ?? "",
    cpf: customer.cpfDisplay ?? "",
    birthDate: customer.birthDate ?? "",
    acquisitionOrigin: customer.acquisitionOrigin ?? "",
    referralNote: customer.referralNote ?? "",
    notes: customer.notes ?? "",
    addressCep: customer.address?.cep ?? "",
    addressStreet: customer.address?.street ?? "",
    addressNumber: customer.address?.number ?? "",
    addressComplement: customer.address?.complement ?? "",
    addressNeighborhood: customer.address?.neighborhood ?? "",
    addressCity: customer.address?.city ?? "",
    addressState: customer.address?.state ?? "",
    consentWhatsappTransactional: "",
    consentWhatsappMarketing: "",
    consentEmailMarketing: "",
  };
}

const KEY_CONSENT_PAIRS: Array<{
  channel: ConsentChannel;
  purpose: ConsentPurpose;
  title: string;
  description: string;
}> = [
  {
    channel: "whatsapp",
    purpose: "transactional",
    title: "WhatsApp · Lembretes de agenda",
    description: "Confirmações, horários e avisos de atendimento",
  },
  {
    channel: "whatsapp",
    purpose: "marketing",
    title: "WhatsApp · Promoções e novidades",
    description: "Campanhas, ofertas e mensagens promocionais",
  },
  {
    channel: "email",
    purpose: "marketing",
    title: "E-mail · Promoções e novidades",
    description: "Campanhas, ofertas e comunicados por e-mail",
  },
  {
    channel: "sms",
    purpose: "transactional",
    title: "SMS · Lembretes de agenda",
    description: "Avisos e lembretes de horário por SMS",
  },
];

function pickNewestCustomer(
  ...candidates: Array<CustomerDetailDTO | null | undefined>
): CustomerDetailDTO {
  let best = candidates[0]!;
  for (const candidate of candidates.slice(1)) {
    if (!candidate) continue;
    if (
      candidate.version > best.version ||
      (candidate.version === best.version &&
        (candidate.resolvedPendings.length > best.resolvedPendings.length ||
          candidate.consentHistory.length > best.consentHistory.length ||
          (candidate.resolvedPendings.length === best.resolvedPendings.length &&
            candidate.consentHistory.length === best.consentHistory.length &&
            candidate.updatedAt >= best.updatedAt)))
    ) {
      best = candidate;
    }
  }
  return best;
}

function CustomerDetailInner({
  organizationSlug,
  locationSlug,
  canManage,
  customer,
  appointmentHistory,
  commandHistory,
  onReloadFresh,
}: {
  organizationSlug: string;
  locationSlug: string;
  canManage: boolean;
  customer: CustomerDetailDTO;
  appointmentHistory: CustomerAppointmentHistoryItemDTO[];
  commandHistory: CommandSummaryDTO[];
  onReloadFresh: (fresh: CustomerDetailDTO) => void;
}) {
  const router = useRouter();
  const consentSourceId = useId();
  const unitBase = `/app/o/${organizationSlug}/u/${locationSlug}`;

  const [values, setValues] = useState<CustomerFormValues>(() =>
    toFormValues(customer),
  );
  const [overrideCustomer, setOverrideCustomer] =
    useState<CustomerDetailDTO | null>(null);
  const [confirmStatusOpen, setConfirmStatusOpen] = useState(false);
  const [collectionSource, setCollectionSource] =
    useState<ConsentCollectionSource>("ficha_cliente");
  const [sideFeedback, setSideFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [statusPending, startStatusTransition] = useTransition();
  const [consentPendingKey, setConsentPendingKey] = useState<string | null>(
    null,
  );
  const [reloadingConflict, setReloadingConflict] = useState(false);

  const boundUpdateAction = updateCustomerAction.bind(
    null,
    organizationSlug,
    locationSlug,
    customer.id,
  );
  const [updateState, updateFormAction, updatePending] = useActionState(
    boundUpdateAction,
    initialUpdateState,
  );

  const activeCustomer = pickNewestCustomer(
    customer,
    overrideCustomer,
    updateState.customer,
  );
  const hasPhoneContactBlocked =
    activeCustomer.contactStatus !== "valid" || !activeCustomer.phoneE164;

  async function handleResolvePending(params: {
    pendingId: string;
    resolutionNotes: string;
  }) {
    const result = await resolveCustomerPendingAction({
      organizationSlug,
      locationSlug,
      customerId: activeCustomer.id,
      pendingId: params.pendingId,
      resolutionNotes: params.resolutionNotes,
    });
    if (result.ok && result.customer) {
      setOverrideCustomer(result.customer);
      router.refresh();
    }
    return { ok: result.ok, error: result.error };
  }

  async function handleReloadAfterConflict() {
    setReloadingConflict(true);
    try {
      const response = await fetch(
        `/api/organizations/${encodeURIComponent(organizationSlug)}/locations/${encodeURIComponent(locationSlug)}/customers/${encodeURIComponent(customer.id)}`,
        { cache: "no-store" },
      );
      if (response.ok) {
        const fresh = (await response.json()) as CustomerDetailDTO;
        onReloadFresh(fresh);
        router.refresh();
        return;
      }
      router.refresh();
    } finally {
      setReloadingConflict(false);
    }
  }

  function handleConfirmStatusChange() {
    const nextStatus =
      activeCustomer.status === "active" ? "inactive" : "active";
    setSideFeedback(null);

    startStatusTransition(async () => {
      const result = await setCustomerStatusAction({
        organizationSlug,
        locationSlug,
        customerId: activeCustomer.id,
        status: nextStatus,
        expectedVersion: activeCustomer.version,
      });

      if (!result.ok) {
        setSideFeedback({
          type: "error",
          message:
            result.error ?? "Não foi possível alterar a situação do cliente.",
        });
      } else {
        if (result.customer) {
          setOverrideCustomer(result.customer);
        }
        setSideFeedback({
          type: "success",
          message:
            nextStatus === "inactive"
              ? "Cliente inativado com histórico preservado."
              : "Cliente reativado na base do salão.",
        });
        router.refresh();
      }
      setConfirmStatusOpen(false);
    });
  }

  async function handleRecordConsent(
    channel: ConsentChannel,
    purpose: ConsentPurpose,
    status: ConsentStatus,
  ) {
    const key = `${channel}:${purpose}:${status}`;
    setConsentPendingKey(key);
    setSideFeedback(null);

    const result = await recordCustomerConsentAction({
      organizationSlug,
      locationSlug,
      customerId: activeCustomer.id,
      channel,
      purpose,
      status,
      collectionSource,
    });

    setConsentPendingKey(null);

    if (!result.ok) {
      setSideFeedback({
        type: "error",
        message: result.error ?? "Não foi possível registrar o consentimento.",
      });
      return;
    }

    if (result.customer) {
      setOverrideCustomer(result.customer);
    }
    setSideFeedback({
      type: "success",
      message: `${CONSENT_CHANNEL_LABELS[channel]} (${CONSENT_PURPOSE_LABELS[purpose]}): ${CONSENT_STATUS_LABELS[status]}.`,
    });
    router.refresh();
  }

  return (
    <div className="space-y-6">
      {/* Voltar e cabeçalho */}
      <div className="space-y-3">
        <Link
          href={`${unitBase}/clientes`}
          className="inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Voltar para clientes
        </Link>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground break-words">
                {activeCustomer.fullName}
              </h1>
              {activeCustomer.hasPendingCorrection ? (
                <PendingCorrectionBadge
                  count={activeCustomer.openPendingsCount}
                />
              ) : null}
              {activeCustomer.status === "active" ? (
                <Badge variant="success">
                  <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                  Ativo
                </Badge>
              ) : (
                <Badge variant="outline">
                  <Archive className="h-3 w-3" aria-hidden="true" />
                  Inativo
                </Badge>
              )}
              <Badge variant="secondary">
                {activeCustomer.hasLinkedUserAccount ? (
                  <>
                    <UserCheck className="h-3 w-3" aria-hidden="true" />
                    Conta de acesso vinculada
                  </>
                ) : (
                  <>
                    <UserX className="h-3 w-3" aria-hidden="true" />
                    Sem conta de login
                  </>
                )}
              </Badge>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span
                className={
                  hasPhoneContactBlocked
                    ? "inline-flex items-center gap-1.5 font-medium text-[#9A3E00]"
                    : "inline-flex items-center gap-1.5 font-medium text-foreground/90"
                }
              >
                <Phone
                  className={
                    hasPhoneContactBlocked
                      ? "h-3.5 w-3.5 text-[#D97724]"
                      : "h-3.5 w-3.5 text-primary"
                  }
                  aria-hidden="true"
                />
                {activeCustomer.phoneDisplay}
              </span>
              {activeCustomer.originLocationName ? (
                <span className="inline-flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                  Cadastrado em {activeCustomer.originLocationName}
                </span>
              ) : null}
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                Cadastro em {formatDatePtBr(activeCustomer.createdAt)} · Versão{" "}
                {activeCustomer.version}
              </span>
            </div>
          </div>
        </div>
      </div>

      {sideFeedback ? (
        <Alert
          variant={sideFeedback.type === "success" ? "success" : "destructive"}
        >
          {sideFeedback.message}
        </Alert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Coluna principal: pendências explícitas + ficha editável */}
        <div className="lg:col-span-2 space-y-6">
          <RegistrationPendingsPanel
            openPendings={activeCustomer.openPendings}
            resolvedPendings={activeCustomer.resolvedPendings}
            canManage={canManage}
            onResolvePending={handleResolvePending}
          />

          <Card>
            <CardHeader>
              <CardTitle>Dados cadastrais</CardTitle>
              <CardDescription>
                {canManage
                  ? "Atualize telefone, documentos, endereço ou observações da recepção. As alterações valem para todas as unidades do salão."
                  : "Seu perfil possui permissão somente de visualização para esta ficha."}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {updateState.error ? (
                <Alert
                  variant={updateState.conflict ? "warning" : "destructive"}
                  title={
                    updateState.conflict
                      ? "Cadastro alterado simultaneamente"
                      : undefined
                  }
                >
                  <div className="space-y-2">
                    <p>{updateState.error}</p>
                    {updateState.conflict ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={reloadingConflict}
                        onClick={handleReloadAfterConflict}
                      >
                        <RefreshCw
                          className="h-3.5 w-3.5"
                          aria-hidden="true"
                        />
                        {reloadingConflict
                          ? "Recarregando..."
                          : "Recarregar dados atuais"}
                      </Button>
                    ) : null}
                  </div>
                </Alert>
              ) : null}

              {updateState.ok ? (
                <Alert variant="success">
                  Dados cadastrais atualizados com sucesso.
                </Alert>
              ) : null}

              <form action={updateFormAction} className="space-y-5" noValidate>
                <input
                  type="hidden"
                  name="expectedVersion"
                  value={activeCustomer.version}
                />

                <CustomerFormFields
                  values={values}
                  onChange={(patch) =>
                    setValues((prev) => ({ ...prev, ...patch }))
                  }
                  disabled={!canManage || updatePending}
                  defaultExpanded
                />

                {canManage ? (
                  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
                    <Link
                      href={`${unitBase}/clientes`}
                      className={buttonVariants({
                        variant: "outline",
                        size: "md",
                      })}
                    >
                      Cancelar
                    </Link>
                    <Button
                      type="submit"
                      variant="primary"
                      size="md"
                      disabled={updatePending}
                    >
                      {updatePending
                        ? "Salvando alterações..."
                        : "Salvar alterações"}
                    </Button>
                  </div>
                ) : null}
              </form>
            </CardContent>
          </Card>
        </div>

        {/* Coluna lateral: situação, consentimentos LGPD e histórico */}
        <div className="space-y-6">
          {/* Situação do cadastro */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Situação do cadastro</CardTitle>
              <CardDescription>
                {activeCustomer.status === "active"
                  ? "Cliente ativo e disponível para atendimento nas unidades do salão."
                  : `Cadastro inativado${
                      activeCustomer.inactivatedAt
                        ? ` em ${formatDateTimePtBr(activeCustomer.inactivatedAt)}`
                        : ""
                    }. Todo o histórico permanece preservado.`}
              </CardDescription>
            </CardHeader>
            {canManage ? (
              <CardContent>
                <Button
                  variant={
                    activeCustomer.status === "active" ? "outline" : "primary"
                  }
                  size="md"
                  className="w-full"
                  disabled={statusPending}
                  onClick={() => setConfirmStatusOpen(true)}
                >
                  {activeCustomer.status === "active" ? (
                    <>
                      <Archive className="h-4 w-4" aria-hidden="true" />
                      Inativar cliente
                    </>
                  ) : (
                    <>
                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                      Reativar cliente
                    </>
                  )}
                </Button>
              </CardContent>
            ) : null}
          </Card>

          {/* Consentimentos de comunicação (LGPD) */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <MessageSquare
                  className="h-4 w-4 text-primary"
                  aria-hidden="true"
                />
                Comunicação e opt-out
              </CardTitle>
              <CardDescription>
                Cada autorização ou recusa gera um novo registro rastreável com
                data e origem da coleta.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {hasPhoneContactBlocked ? (
                <Alert
                  variant="warning"
                  title="Contato automático bloqueado"
                >
                  Este cadastro ainda está sem celular válido. Autorizações de
                  WhatsApp e SMS ficam bloqueadas até que um celular válido seja
                  salvo nos dados cadastrais.
                </Alert>
              ) : null}

              {canManage ? (
                <div className="space-y-1.5">
                  <label
                    htmlFor={consentSourceId}
                    className="block text-xs font-medium text-muted-foreground"
                  >
                    Origem do registro
                  </label>
                  <select
                    id={consentSourceId}
                    autoComplete="off"
                    value={collectionSource}
                    onChange={(e) =>
                      setCollectionSource(
                        e.target.value as ConsentCollectionSource,
                      )
                    }
                    className="flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {CONSENT_COLLECTION_SOURCES.map((source) => (
                      <option key={source} value={source}>
                        {CONSENT_COLLECTION_SOURCE_LABELS[source]}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              <div className="space-y-3">
                {KEY_CONSENT_PAIRS.map((pair) => {
                  const effective = activeCustomer.effectiveConsents.find(
                    (entry) =>
                      entry.channel === pair.channel &&
                      entry.purpose === pair.purpose,
                  );
                  const currentStatus = effective?.status ?? null;
                  const grantKey = `${pair.channel}:${pair.purpose}:granted`;
                  const revokeKey = `${pair.channel}:${pair.purpose}:revoked`;

                  return (
                    <div
                      key={`${pair.channel}:${pair.purpose}`}
                      className="rounded-[10px] border border-border bg-muted/35 p-3 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-foreground">
                            {pair.title}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {pair.description}
                          </p>
                        </div>

                        {currentStatus === "granted" ? (
                          <Badge variant="success">
                            <ShieldCheck
                              className="h-3 w-3"
                              aria-hidden="true"
                            />
                            Autorizado
                          </Badge>
                        ) : currentStatus === "revoked" ? (
                          <Badge variant="destructive">
                            <ShieldOff
                              className="h-3 w-3"
                              aria-hidden="true"
                            />
                            Recusado
                          </Badge>
                        ) : (
                          <Badge variant="outline">Não registrado</Badge>
                        )}
                      </div>

                      {canManage ? (
                        <div className="flex flex-wrap gap-2">
                          <Button
                            variant={
                              currentStatus === "granted"
                                ? "secondary"
                                : "outline"
                            }
                            size="sm"
                            disabled={
                              consentPendingKey !== null ||
                              (hasPhoneContactBlocked &&
                                (pair.channel === "whatsapp" ||
                                  pair.channel === "sms"))
                            }
                            onClick={() =>
                              handleRecordConsent(
                                pair.channel,
                                pair.purpose,
                                "granted",
                              )
                            }
                          >
                            {consentPendingKey === grantKey
                              ? "Salvando..."
                              : "Autorizar"}
                          </Button>
                          <Button
                            variant={
                              currentStatus === "revoked"
                                ? "destructive"
                                : "outline"
                            }
                            size="sm"
                            disabled={consentPendingKey !== null}
                            onClick={() =>
                              handleRecordConsent(
                                pair.channel,
                                pair.purpose,
                                "revoked",
                              )
                            }
                          >
                            {consentPendingKey === revokeKey
                              ? "Salvando..."
                              : "Registrar recusa"}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              {/* Histórico append-only */}
              <div className="border-t border-border pt-3 space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Histórico registrado ({activeCustomer.consentHistory.length})
                </p>

                {activeCustomer.consentHistory.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Nenhuma manifestação de comunicação registrada até o
                    momento.
                  </p>
                ) : (
                  <ul className="space-y-2 max-h-60 overflow-y-auto pr-1">
                    {activeCustomer.consentHistory.map((item) => (
                      <li
                        key={item.id}
                        className="rounded-[8px] border border-border/80 bg-background px-2.5 py-2 text-xs space-y-0.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <span className="font-medium text-foreground">
                            {CONSENT_CHANNEL_LABELS[item.channel]} ·{" "}
                            {CONSENT_STATUS_LABELS[item.status]}
                          </span>
                          <span className="text-[11px] text-muted-foreground">
                            {formatDateTimePtBr(item.recordedAt)}
                          </span>
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          {CONSENT_PURPOSE_LABELS[item.purpose]}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          Origem:{" "}
                          {CONSENT_COLLECTION_SOURCE_LABELS[
                            item.collectionSource as ConsentCollectionSource
                          ] ?? item.collectionSource}
                          {item.recordedByName
                            ? ` · por ${item.recordedByName}`
                            : ""}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </CardContent>
          </Card>

          {/* Histórico real de comandas (04A) */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <ReceiptText
                  className="h-4 w-4 text-primary"
                  aria-hidden="true"
                />
                Histórico de comandas ({commandHistory.length})
              </CardTitle>
              <CardDescription>
                Comandas registradas para este cliente no salão.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {commandHistory.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  Nenhuma comanda registrada para este cliente ainda.
                </p>
              ) : (
                <ul className="space-y-2 max-h-60 overflow-y-auto pr-1">
                  {commandHistory.map((cmd) => (
                    <li
                      key={cmd.id}
                      className="rounded-[8px] border border-border bg-muted/35 p-2.5 text-xs space-y-1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <Link
                          href={`${unitBase}/comandas/${cmd.id}`}
                          className="font-semibold text-primary hover:underline"
                        >
                          Comanda #{cmd.commandNumber}
                        </Link>
                        <Badge
                          variant={
                            cmd.status === "closed"
                              ? "success"
                              : cmd.status === "cancelled"
                                ? "destructive"
                                : cmd.status === "ready_for_payment"
                                  ? "warning"
                                  : "info"
                          }
                        >
                          {COMMAND_STATUS_LABELS[cmd.status]}
                        </Badge>
                      </div>
                      <p className="text-muted-foreground">
                        {formatDateTimePtBr(cmd.openedAt)} · {cmd.locationName} ·{" "}
                        <strong className="text-foreground">
                          {formatCurrencyCentsPtBr(cmd.netTotalCents)}
                        </strong>
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          {/* Histórico real de agendamentos e atendimentos */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <CalendarClock
                  className="h-4 w-4 text-primary"
                  aria-hidden="true"
                />
                Histórico de atendimentos ({appointmentHistory.length})
              </CardTitle>
              <CardDescription>
                Agendamentos deste cliente no salão, com snapshot de serviço,
                duração e preço preservados.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {appointmentHistory.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  Nenhum agendamento registrado para este cliente até o momento.
                </p>
              ) : (
                <ul className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                  {appointmentHistory.map((item) => (
                    <li
                      key={item.id}
                      className="rounded-[8px] border border-border bg-muted/35 p-2.5 text-xs space-y-1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="font-semibold text-foreground">
                          {item.serviceNameSnapshot}
                        </span>
                        <div className="flex flex-wrap items-center gap-1">
                          {item.isSqueezeIn ? (
                            <Badge variant="warning">Encaixe</Badge>
                          ) : null}
                          {item.bookingSource === "professional" ? (
                            <Badge variant="info">
                              {BOOKING_SOURCE_LABELS[item.bookingSource]}
                            </Badge>
                          ) : null}
                          <Badge
                            variant={
                              item.status === "completed" ||
                              item.status === "confirmed"
                                ? "success"
                                : item.status === "cancelled" ||
                                    item.status === "no_show"
                                  ? "destructive"
                                  : "info"
                            }
                          >
                            {APPOINTMENT_STATUS_LABELS[item.status]}
                          </Badge>
                        </div>
                      </div>
                      <p className="text-muted-foreground">
                        {item.dateIso.split("-").reverse().join("/")} ·{" "}
                        {formatMinutesToHHMM(item.startMinute)}–
                        {formatMinutesToHHMM(item.endMinute)} (
                        {item.durationMinutesSnapshot} min)
                      </p>
                      <p className="text-muted-foreground">
                        {item.professionalDisplayName} · {item.locationName} ·{" "}
                        {formatPriceCentsPtBr(item.priceCentsSnapshot)}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <ConfirmDialog
        open={confirmStatusOpen}
        onOpenChange={setConfirmStatusOpen}
        title={
          activeCustomer.status === "active"
            ? "Inativar cadastro do cliente?"
            : "Reativar cadastro do cliente?"
        }
        description={
          activeCustomer.status === "active"
            ? `O cadastro de ${activeCustomer.fullName} será marcado como inativo. Nenhuma informação ou registro de consentimento será apagado.`
            : `${activeCustomer.fullName} voltará a aparecer como cliente ativo nas unidades do salão.`
        }
        confirmLabel={
          activeCustomer.status === "active"
            ? "Inativar cliente"
            : "Reativar cliente"
        }
        destructive={activeCustomer.status === "active"}
        pending={statusPending}
        onConfirm={handleConfirmStatusChange}
      />
    </div>
  );
}

export function CustomerDetailManager({
  organizationSlug,
  locationSlug,
  canManage,
  customer,
  appointmentHistory = [],
  commandHistory = [],
}: {
  organizationSlug: string;
  locationSlug: string;
  canManage: boolean;
  customer: CustomerDetailDTO;
  appointmentHistory?: CustomerAppointmentHistoryItemDTO[];
  commandHistory?: CommandSummaryDTO[];
}) {
  const [reloadState, setReloadState] = useState<{
    nonce: number;
    snapshot: CustomerDetailDTO | null;
  }>({ nonce: 0, snapshot: null });

  const baseCustomer =
    reloadState.snapshot && reloadState.snapshot.id === customer.id
      ? pickNewestCustomer(customer, reloadState.snapshot)
      : customer;

  return (
    <CustomerDetailInner
      key={`${customer.id}:${reloadState.nonce}`}
      organizationSlug={organizationSlug}
      locationSlug={locationSlug}
      canManage={canManage}
      customer={baseCustomer}
      appointmentHistory={appointmentHistory}
      commandHistory={commandHistory}
      onReloadFresh={(fresh) =>
        setReloadState((prev) => ({
          nonce: prev.nonce + 1,
          snapshot: fresh,
        }))
      }
    />
  );
}

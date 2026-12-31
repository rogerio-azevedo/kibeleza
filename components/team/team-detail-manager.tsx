"use client";

import {
  Archive,
  ArrowLeft,
  CheckCircle2,
  MailPlus,
  Phone,
  RotateCcw,
  Scissors,
  UserCheck,
  UserX,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useId, useState, useTransition } from "react";
import {
  resolveTeamPendingAction,
  setTeamMemberStatusAction,
  updateTeamMemberAction,
  type UpdateTeamMemberActionState,
} from "@/app/actions/team";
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
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  PROFESSIONAL_COLOR_TOKENS,
  type ProfessionalColorToken,
} from "@/db/schema/team";
import { formatDatePtBr } from "@/lib/format";
import {
  PROFESSIONAL_COLOR_LABELS,
  type TeamMemberDetailDTO,
} from "@/modules/team/schemas";

const initialUpdateState: UpdateTeamMemberActionState = { ok: false };

const selectClassName =
  "flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function pickNewestMember(
  ...candidates: Array<TeamMemberDetailDTO | null | undefined>
): TeamMemberDetailDTO {
  let best = candidates[0]!;
  for (const candidate of candidates.slice(1)) {
    if (!candidate) continue;
    if (
      candidate.version > best.version ||
      (candidate.version === best.version &&
        (candidate.resolvedPendings.length > best.resolvedPendings.length ||
          (candidate.resolvedPendings.length === best.resolvedPendings.length &&
            candidate.updatedAt >= best.updatedAt)))
    ) {
      best = candidate;
    }
  }
  return best;
}

export function TeamDetailManager({
  organizationSlug,
  locationSlug,
  canManage,
  canInviteAccess,
  member,
}: {
  organizationSlug: string;
  locationSlug: string;
  canManage: boolean;
  canInviteAccess: boolean;
  member: TeamMemberDetailDTO;
}) {
  const router = useRouter();
  const unitBase = `/app/o/${organizationSlug}/u/${locationSlug}`;

  const fullNameId = useId();
  const phoneId = useId();
  const emailId = useId();
  const cpfId = useId();
  const jobTitleId = useId();
  const notesId = useId();
  const isProfId = useId();
  const displayNameId = useId();
  const specialtyId = useId();
  const colorId = useId();
  const acceptsBookingsId = useId();

  const [overrideMember, setOverrideMember] =
    useState<TeamMemberDetailDTO | null>(null);
  const boundUpdate = updateTeamMemberAction.bind(
    null,
    organizationSlug,
    locationSlug,
    member.id,
  );
  const [updateState, updateFormAction, updatePending] = useActionState(
    boundUpdate,
    initialUpdateState,
  );

  const active = pickNewestMember(member, overrideMember, updateState.member);

  const [fullName, setFullName] = useState(active.fullName);
  const [phone, setPhone] = useState(
    active.contactStatus === "valid" && active.phoneE164
      ? active.phoneDisplay
      : "",
  );
  const [email, setEmail] = useState(active.email ?? "");
  const [cpf, setCpf] = useState(active.cpfDisplay ?? "");
  const [jobTitle, setJobTitle] = useState(active.jobTitle ?? "");
  const [notes, setNotes] = useState(active.notes ?? "");
  const [selectedLocIds, setSelectedLocIds] = useState<string[]>(
    active.locations.map((l) => l.locationId),
  );
  const [isProfessional, setIsProfessional] = useState(
    Boolean(active.professional && active.professional.status === "active"),
  );
  const [displayName, setDisplayName] = useState(
    active.professional?.displayName ?? active.fullName,
  );
  const [specialty, setSpecialty] = useState(
    active.professional?.specialty ?? "",
  );
  const [colorToken, setColorToken] = useState<ProfessionalColorToken>(
    active.professional?.colorToken ?? "terracotta",
  );
  const [acceptsBookings, setAcceptsBookings] = useState(
    active.professional?.acceptsBookings ?? true,
  );

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sideFeedback, setSideFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [statusPending, startStatusTransition] = useTransition();

  function toggleLocation(locId: string) {
    setSelectedLocIds((prev) =>
      prev.includes(locId)
        ? prev.length > 1
          ? prev.filter((id) => id !== locId)
          : prev
        : [...prev, locId],
    );
  }

  async function handleResolvePending(params: {
    pendingId: string;
    resolutionNotes: string;
  }) {
    const res = await resolveTeamPendingAction({
      organizationSlug,
      locationSlug,
      staffId: active.id,
      pendingId: params.pendingId,
      resolutionNotes: params.resolutionNotes,
    });
    if (res.ok && res.member) {
      setOverrideMember(res.member);
      router.refresh();
    }
    return { ok: res.ok, error: res.error };
  }

  function handleConfirmStatus() {
    const nextStatus = active.status === "active" ? "inactive" : "active";
    setSideFeedback(null);
    startStatusTransition(async () => {
      const res = await setTeamMemberStatusAction({
        organizationSlug,
        locationSlug,
        staffId: active.id,
        status: nextStatus,
        expectedVersion: active.version,
      });
      if (!res.ok) {
        setSideFeedback({
          type: "error",
          message: res.error ?? "Não foi possível alterar a situação.",
        });
      } else {
        if (res.member) setOverrideMember(res.member);
        setSideFeedback({
          type: "success",
          message:
            nextStatus === "inactive"
              ? "Membro inativado com histórico preservado."
              : "Membro reativado na equipe.",
        });
        router.refresh();
      }
      setConfirmOpen(false);
    });
  }

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <Link
          href={`${unitBase}/equipe`}
          className="inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Voltar para equipe
        </Link>

        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
            {active.fullName}
          </h1>
          {active.hasPendingCorrection ? (
            <PendingCorrectionBadge count={active.openPendingsCount} />
          ) : null}
          {active.status === "active" ? (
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
          {active.professional && active.professional.status === "active" ? (
            <Badge variant="accent">
              <Scissors className="h-3 w-3" aria-hidden="true" />
              Profissional na agenda
            </Badge>
          ) : null}
          {active.hasLinkedUserAccount ? (
            <Badge variant="info">
              <UserCheck className="h-3 w-3" aria-hidden="true" />
              Com login vinculado
            </Badge>
          ) : (
            <Badge variant="secondary">
              <UserX className="h-3 w-3" aria-hidden="true" />
              Sem conta de login
            </Badge>
          )}
        </div>

        <p className="text-xs text-muted-foreground flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1 text-foreground/90 font-medium">
            <Phone className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
            {active.phoneDisplay}
          </span>
          <span>Cadastro em {formatDatePtBr(active.createdAt)}</span>
          <span>Versão {active.version}</span>
        </p>
      </div>

      {sideFeedback ? (
        <Alert
          variant={sideFeedback.type === "success" ? "success" : "destructive"}
        >
          {sideFeedback.message}
        </Alert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2 space-y-6">
          <RegistrationPendingsPanel
            openPendings={active.openPendings}
            resolvedPendings={active.resolvedPendings}
            canManage={canManage}
            onResolvePending={handleResolvePending}
          />

          <Card>
            <CardHeader>
              <CardTitle>Dados da equipe e perfil profissional</CardTitle>
              <CardDescription>
                Alterações de nome e contato atualizam a identidade única da
                pessoa neste salão sem duplicar registros.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {updateState.error ? (
                <Alert
                  variant={updateState.conflict ? "warning" : "destructive"}
                >
                  {updateState.error}
                </Alert>
              ) : null}
              {updateState.ok ? (
                <Alert variant="success">
                  Dados da equipe atualizados com sucesso.
                </Alert>
              ) : null}

              <form action={updateFormAction} className="space-y-4" noValidate>
                <input
                  type="hidden"
                  name="expectedVersion"
                  value={active.version}
                />

                <div className="grid gap-3.5 sm:grid-cols-2">
                  <Field label="Nome completo" htmlFor={fullNameId} required>
                    <Input
                      id={fullNameId}
                      name="fullName"
                      type="text"
                      autoComplete="name"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      disabled={!canManage || updatePending}
                      required
                    />
                  </Field>

                  <Field label="Celular / WhatsApp" htmlFor={phoneId} required>
                    <Input
                      id={phoneId}
                      name="phone"
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      disabled={!canManage || updatePending}
                      required
                    />
                  </Field>
                </div>

                <div className="grid gap-3.5 sm:grid-cols-3">
                  <Field label="E-mail" htmlFor={emailId}>
                    <Input
                      id={emailId}
                      name="email"
                      type="email"
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      disabled={!canManage || updatePending}
                    />
                  </Field>

                  <Field label="CPF (opcional)" htmlFor={cpfId}>
                    <Input
                      id={cpfId}
                      name="cpf"
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      value={cpf}
                      onChange={(e) => setCpf(e.target.value)}
                      disabled={!canManage || updatePending}
                    />
                  </Field>

                  <Field label="Função / cargo" htmlFor={jobTitleId}>
                    <Input
                      id={jobTitleId}
                      name="jobTitle"
                      type="text"
                      autoComplete="off"
                      value={jobTitle}
                      onChange={(e) => setJobTitle(e.target.value)}
                      disabled={!canManage || updatePending}
                    />
                  </Field>
                </div>

                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium text-foreground">
                    Unidades onde atua
                  </legend>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {active.organizationLocations.map((loc) => (
                      <label
                        key={loc.locationId}
                        className="flex min-h-10 items-center gap-2.5 rounded-[10px] border border-border bg-muted/35 px-3 py-2 text-sm text-foreground cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          name="locationIds"
                          value={loc.locationId}
                          checked={selectedLocIds.includes(loc.locationId)}
                          onChange={() => toggleLocation(loc.locationId)}
                          disabled={!canManage || updatePending}
                          className="h-4 w-4 accent-primary"
                        />
                        <span>{loc.locationName}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>

                <div className="rounded-[10px] border border-border bg-muted/35 p-4 space-y-3">
                  <label
                    htmlFor={isProfId}
                    className="flex items-start gap-2.5 cursor-pointer"
                  >
                    <input
                      id={isProfId}
                      type="checkbox"
                      checked={isProfessional}
                      onChange={(e) => setIsProfessional(e.target.checked)}
                      disabled={!canManage || updatePending}
                      className="mt-0.5 h-4 w-4 accent-primary"
                    />
                    <span className="space-y-0.5">
                      <span className="block text-sm font-medium text-foreground">
                        Atende clientes na agenda como profissional
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        Quando habilitado, aparece como profissional elegível
                        nas unidades marcadas acima (sem exigir conta de login).
                      </span>
                    </span>
                  </label>
                  <input
                    type="hidden"
                    name="isProfessional"
                    value={isProfessional ? "true" : "false"}
                  />

                  {isProfessional ? (
                    <div className="space-y-3 border-t border-border/80 pt-3">
                      <div className="grid gap-3.5 sm:grid-cols-2">
                        <Field
                          label="Nome de exibição na agenda"
                          htmlFor={displayNameId}
                        >
                          <Input
                            id={displayNameId}
                            name="displayName"
                            type="text"
                            autoComplete="off"
                            value={displayName}
                            onChange={(e) => setDisplayName(e.target.value)}
                            disabled={!canManage || updatePending}
                          />
                        </Field>
                        <Field label="Especialidade" htmlFor={specialtyId}>
                          <Input
                            id={specialtyId}
                            name="specialty"
                            type="text"
                            autoComplete="off"
                            value={specialty}
                            onChange={(e) => setSpecialty(e.target.value)}
                            disabled={!canManage || updatePending}
                          />
                        </Field>
                      </div>

                      <div className="grid gap-3.5 sm:grid-cols-2 items-end">
                        <Field label="Cor na agenda" htmlFor={colorId}>
                          <select
                            id={colorId}
                            name="colorToken"
                            autoComplete="off"
                            value={colorToken}
                            onChange={(e) =>
                              setColorToken(
                                e.target.value as ProfessionalColorToken,
                              )
                            }
                            disabled={!canManage || updatePending}
                            className={selectClassName}
                          >
                            {PROFESSIONAL_COLOR_TOKENS.map((token) => (
                              <option key={token} value={token}>
                                {PROFESSIONAL_COLOR_LABELS[token]}
                              </option>
                            ))}
                          </select>
                        </Field>

                        <label
                          htmlFor={acceptsBookingsId}
                          className="flex min-h-11 items-center gap-2 rounded-[10px] border border-border bg-card px-3 text-xs text-foreground cursor-pointer"
                        >
                          <input
                            id={acceptsBookingsId}
                            type="checkbox"
                            checked={acceptsBookings}
                            onChange={(e) =>
                              setAcceptsBookings(e.target.checked)
                            }
                            disabled={!canManage || updatePending}
                            className="h-4 w-4 accent-primary"
                          />
                          <span>Aceita novos agendamentos</span>
                        </label>
                        <input
                          type="hidden"
                          name="acceptsBookings"
                          value={acceptsBookings ? "true" : "false"}
                        />
                      </div>
                    </div>
                  ) : null}
                </div>

                <Field label="Observações operacionais" htmlFor={notesId}>
                  <textarea
                    id={notesId}
                    name="notes"
                    rows={3}
                    autoComplete="off"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    disabled={!canManage || updatePending}
                    className="flex min-h-20 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </Field>

                {canManage ? (
                  <div className="flex justify-end gap-2 border-t border-border pt-4">
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={updatePending}
                    >
                      {updatePending ? "Salvando..." : "Salvar alterações"}
                    </Button>
                  </div>
                ) : null}
              </form>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Situação na equipe</CardTitle>
              <CardDescription>
                {active.status === "active"
                  ? "Ativo na equipe operacional do salão."
                  : "Inativo na equipe. Histórico e eventual ficha de cliente permanecem preservados."}
              </CardDescription>
            </CardHeader>
            {canManage ? (
              <CardContent>
                <Button
                  variant={active.status === "active" ? "outline" : "primary"}
                  className="w-full"
                  disabled={statusPending}
                  onClick={() => setConfirmOpen(true)}
                >
                  {active.status === "active" ? (
                    <>
                      <Archive className="h-4 w-4" aria-hidden="true" />
                      Inativar membro
                    </>
                  ) : (
                    <>
                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                      Reativar membro
                    </>
                  )}
                </Button>
              </CardContent>
            ) : null}
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                Acesso ao sistema (opcional)
              </CardTitle>
              <CardDescription>
                O acesso ao Ki Beleza é separado do cadastro operacional e
                concedido apenas por convite controlado.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {canInviteAccess ? (
                <Link
                  href={`${unitBase}/acessos`}
                  className={buttonVariants({
                    variant: "outline",
                    size: "sm",
                    className: "w-full",
                  })}
                >
                  <MailPlus className="h-4 w-4" aria-hidden="true" />
                  Gerenciar convites e acessos
                </Link>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Convites e permissões de login são gerenciados por quem tem
                  permissão em Acessos e convites.
                </p>
              )}

              {active.customerProfileId ? (
                <Link
                  href={`${unitBase}/clientes/${active.customerProfileId}`}
                  className={buttonVariants({
                    variant: "secondary",
                    size: "sm",
                    className: "w-full",
                  })}
                >
                  Abrir ficha como cliente
                </Link>
              ) : null}
            </CardContent>
          </Card>
        </div>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={
          active.status === "active"
            ? "Inativar membro da equipe?"
            : "Reativar membro da equipe?"
        }
        description={
          active.status === "active"
            ? `${active.fullName} deixará de aparecer como ativo(a) na equipe e na agenda. Nenhum dado histórico será apagado.`
            : `${active.fullName} voltará a ficar ativo(a) na equipe.`
        }
        confirmLabel={
          active.status === "active" ? "Inativar membro" : "Reativar membro"
        }
        destructive={active.status === "active"}
        pending={statusPending}
        onConfirm={handleConfirmStatus}
      />
    </div>
  );
}

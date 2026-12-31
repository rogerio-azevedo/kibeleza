"use client";

import {
  CheckCircle2,
  Clock,
  MailPlus,
  Plus,
  ShieldCheck,
  ShieldOff,
  UserX,
  X,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useId, useState, useTransition } from "react";
import {
  createInvitationAction,
  changeProfessionalAccountLinkAction,
  regenerateLocationInviteLinkAction,
  revokeInvitationAction,
  revokeMembershipAction,
  type CreateInvitationActionState,
} from "@/app/actions/access";
import {
  assignAccessProfileAction,
  revokeAccessProfileAction,
} from "@/app/actions/access-profiles";
import {
  InviteShareButtons,
  PendingInviteQuickShare,
} from "@/components/invitations/invite-share-actions";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import { formatDateTimePtBr } from "@/lib/format";
import {
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  type RoleCode,
} from "@/modules/authorization/permissions";
import type { InvitationDTO } from "@/modules/invitations/service";
import type { ProfessionalAccountOptions, ProfessionalAccountLinkInput } from "@/modules/memberships/professional-account-link";
import type { LocationMembershipDTO } from "@/modules/memberships/service";

const initialInviteState: CreateInvitationActionState = { ok: false };

const invitationStatusMeta: Record<
  InvitationDTO["status"],
  {
    label: string;
    variant: "info" | "success" | "destructive" | "warning";
    Icon: typeof Clock;
  }
> = {
  pending: { label: "Pendente", variant: "info", Icon: Clock },
  accepted: { label: "Aceito", variant: "success", Icon: CheckCircle2 },
  revoked: { label: "Revogado", variant: "destructive", Icon: XCircle },
  expired: { label: "Expirado", variant: "warning", Icon: Clock },
};

export function UnitAccessManager({
  actorUserId,
  organizationName,
  organizationSlug,
  locationSlug,
  locationName,
  locationTimezone,
  memberships,
  invitations,
  activeCustomProfiles = [],
  canManageAccessProfiles = false,
  professionalAccounts = null,
  canManageMemberships,
  canManageInvitations,
  delegableRoles,
}: {
  actorUserId: string;
  organizationName: string;
  organizationSlug: string;
  locationSlug: string;
  locationName: string;
  locationTimezone: string;
  memberships: LocationMembershipDTO[];
  invitations: InvitationDTO[];
  activeCustomProfiles?: Array<{ id: string; name: string }>;
  canManageAccessProfiles?: boolean;
  professionalAccounts?: ProfessionalAccountOptions | null;
  canManageMemberships: boolean;
  canManageInvitations: boolean;
  delegableRoles: RoleCode[];
}) {
  const router = useRouter();
  const emailId = useId();
  const roleId = useId();
  const expiryId = useId();
  const professionalId = useId();
  const [inviteRole, setInviteRole] = useState<RoleCode | undefined>(delegableRoles[0]);
  const [inviteProfessionalId, setInviteProfessionalId] = useState("");
  const inviteProfessional = professionalAccounts?.candidates.find(p => p.id === inviteProfessionalId);
  const revokeSessionsId = useId();

  const [inviteSheetOpen, setInviteSheetOpen] = useState(false);
  const [cachedInviteLinks, setCachedInviteLinks] = useState<
    Record<string, string>
  >({});
  const [feedback, setFeedback] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  const [memberToRevoke, setMemberToRevoke] =
    useState<LocationMembershipDTO | null>(null);
  const [revokeSessionsToo, setRevokeSessionsToo] = useState(true);

  const [inviteToRevoke, setInviteToRevoke] = useState<InvitationDTO | null>(
    null,
  );
  const [selectedProfileByMember, setSelectedProfileByMember] = useState<
    Record<string, string>
  >({});
  const [isMutating, startTransition] = useTransition();
  const [selectedProfessionalByMember, setSelectedProfessionalByMember] = useState<Record<string, string>>({});
  const [professionalConfirmation, setProfessionalConfirmation] = useState<{
    input: ProfessionalAccountLinkInput; accountName: string; accountEmail: string; professionalName: string;
  } | null>(null);

  function confirmProfessionalAccountLink() {
    if (!professionalConfirmation) return;
    const input = professionalConfirmation.input;
    startTransition(async () => {
      const result = await changeProfessionalAccountLinkAction({ organizationSlug, locationSlug, input });
      setProfessionalConfirmation(null);
      if (result.ok) {
        setSelectedProfessionalByMember(prev => ({ ...prev, [input.membershipId]: "" }));
        setFeedback({ kind: "success", text: input.operation === "link"
          ? "Conta profissional vinculada. O acesso próprio está disponível nas unidades autorizadas."
          : `Conta desvinculada. Histórico preservado; ${result.sessionsRevoked} sessão(ões) encerrada(s).` });
        router.refresh();
      } else setFeedback({ kind: "error", text: result.error });
    });
  }


  function handleAssignProfile(membershipId: string) {
    const profileId = selectedProfileByMember[membershipId];
    if (!profileId) return;
    startTransition(async () => {
      const res = await assignAccessProfileAction({
        organizationSlug,
        locationSlug,
        membershipId,
        profileId,
      });
      if (res.ok) {
        setSelectedProfileByMember((prev) => ({ ...prev, [membershipId]: "" }));
        setFeedback({
          kind: "success",
          text: "Perfil de acesso atribuído ao vínculo na unidade.",
        });
        router.refresh();
      } else {
        setFeedback({
          kind: "error",
          text: res.error ?? "Não foi possível atribuir o perfil.",
        });
      }
    });
  }

  function handleRevokeProfile(membershipId: string, profileId: string) {
    startTransition(async () => {
      const res = await revokeAccessProfileAction({
        organizationSlug,
        locationSlug,
        membershipId,
        profileId,
      });
      if (res.ok) {
        setFeedback({
          kind: "success",
          text: "Perfil de acesso revogado com efeito imediato.",
        });
        router.refresh();
      } else {
        setFeedback({
          kind: "error",
          text: res.error ?? "Não foi possível revogar o perfil.",
        });
      }
    });
  }

  const boundCreateInvite = createInvitationAction.bind(
    null,
    organizationSlug,
    locationSlug,
  );
  const [inviteState, inviteFormAction, invitePending] = useActionState(
    boundCreateInvite,
    initialInviteState,
  );

  function confirmRevokeMember() {
    if (!memberToRevoke) return;
    startTransition(async () => {
      const result = await revokeMembershipAction({
        organizationSlug,
        locationSlug,
        membershipId: memberToRevoke.membershipId,
        revokeSessions: revokeSessionsToo,
      });
      setMemberToRevoke(null);
      if (result.ok) {
        setFeedback({
          kind: "success",
          text:
            result.sessionsRevoked > 0
              ? `Vínculo revogado e ${result.sessionsRevoked} sessão(ões) ativa(s) encerrada(s).`
              : "Vínculo revogado com efeito imediato na próxima requisição.",
        });
        router.refresh();
      } else {
        setFeedback({ kind: "error", text: result.error });
      }
    });
  }

  function confirmRevokeInvite() {
    if (!inviteToRevoke) return;
    startTransition(async () => {
      const result = await revokeInvitationAction({
        organizationSlug,
        locationSlug,
        invitationId: inviteToRevoke.id,
      });
      setInviteToRevoke(null);
      if (result.ok) {
        setFeedback({
          kind: "success",
          text: "Convite revogado. O link anterior não poderá mais ser utilizado.",
        });
        router.refresh();
      } else {
        setFeedback({ kind: "error", text: result.error });
      }
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Acessos e convites
          </h1>
          <p className="text-sm text-muted-foreground">
            Vínculos operacionais e convites ativos na unidade{" "}
            <strong className="font-medium text-foreground">
              {locationName}
            </strong>
            .
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canManageAccessProfiles ? (
            <Link
              href={`/app/o/${organizationSlug}/perfis-acesso`}
              className="inline-flex min-h-11 items-center gap-2 rounded-[10px] border border-border bg-card px-3.5 text-sm font-medium text-foreground hover:bg-muted"
            >
              <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
              Perfis do salão
            </Link>
          ) : null}

          {canManageInvitations && delegableRoles.length > 0 ? (
            <Button
              variant="primary"
              onClick={() => {
                setFeedback(null);
                setInviteRole(delegableRoles[0]);
                setInviteProfessionalId("");
                setInviteSheetOpen(true);
              }}
            >
              <MailPlus className="h-4 w-4" aria-hidden="true" />
              Novo convite
            </Button>
          ) : null}
        </div>
      </div>

      {feedback ? (
        <Alert
          variant={feedback.kind === "success" ? "success" : "destructive"}
        >
          {feedback.text}
        </Alert>
      ) : null}

      {/* Vínculos da unidade */}
      <Card>
        <CardHeader>
          <CardTitle>Vínculos na unidade ({memberships.length})</CardTitle>
          <CardDescription>
            Cada pessoa possui uma conta única e vínculos explícitos por unidade.
            A revogação tem efeito imediato na próxima requisição.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {memberships.length === 0 ? (
            <EmptyState
              icon={<UserX className="h-5 w-5" aria-hidden="true" />}
              title="Nenhum vínculo registrado"
              description="Quando operadores forem vinculados a esta unidade, eles aparecerão aqui."
            />
          ) : (
            <div className="divide-y divide-border">
              {memberships.map((member) => {
                const linkedProfessional = professionalAccounts?.linked.find(p => p.membershipId === member.membershipId);
                const selectedProfessional = professionalAccounts?.candidates.find(p => p.id === selectedProfessionalByMember[member.membershipId]);
                const mayLink = professionalAccounts && member.membershipStatus === "active" && member.accountStatus === "active" &&
                  member.roles.length === 1 && member.roles[0].code === "profissional" && member.customProfiles.length === 0 &&
                  member.userId !== actorUserId;
                return (
                <div
                  key={member.membershipId}
                  className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-semibold text-foreground">
                        {member.userName}
                      </p>
                      {member.membershipStatus === "active" ? (
                        <Badge variant="success">
                          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                          Ativo
                        </Badge>
                      ) : (
                        <Badge variant="destructive">
                          <XCircle className="h-3 w-3" aria-hidden="true" />
                          Revogado
                        </Badge>
                      )}
                      {member.roles.map((r) => (
                        <Badge key={r.code} variant="accent">
                          {r.name}
                        </Badge>
                      ))}
                      {member.customProfiles.map((cp) => (
                        <Badge
                          key={cp.assignmentId}
                          variant={
                            cp.profileStatus === "active"
                              ? "secondary"
                              : "warning"
                          }
                          className="gap-1"
                        >
                          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                          <span>
                            {cp.profileName}
                            {cp.profileStatus === "inactive"
                              ? " (desativado)"
                              : ""}
                          </span>
                          {canManageAccessProfiles &&
                          member.membershipStatus === "active" ? (
                            <button
                              type="button"
                              aria-label={`Remover perfil ${cp.profileName} de ${member.userName}`}
                              disabled={isMutating}
                              onClick={() =>
                                handleRevokeProfile(
                                  member.membershipId,
                                  cp.profileId,
                                )
                              }
                              className="ml-0.5 rounded-full p-0.5 hover:bg-foreground/10 cursor-pointer"
                            >
                              <X className="h-3 w-3" aria-hidden="true" />
                            </button>
                          ) : null}
                        </Badge>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground break-all">
                      {member.userEmail}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Vinculado em{" "}
                      {formatDateTimePtBr(member.createdAt, locationTimezone)}
                      {member.revokedAt
                        ? ` · Revogado em ${formatDateTimePtBr(member.revokedAt, locationTimezone)}`
                        : ""}
                    </p>
                    {linkedProfessional && member.userId !== actorUserId ? (
                      <div className="flex flex-wrap items-center gap-2 pt-1.5">
                        <Badge variant="success">Profissional: {linkedProfessional.name}</Badge>
                        <Button variant="outline" size="sm" disabled={isMutating}
                          onClick={() => setProfessionalConfirmation({
                            input: { operation: "unlink", membershipId: member.membershipId, personId: linkedProfessional.personId },
                            accountName: member.userName, accountEmail: member.userEmail, professionalName: linkedProfessional.name,
                          })}>Desvincular profissional</Button>
                      </div>
                    ) : mayLink ? (
                      <div className="flex flex-wrap items-center gap-2 pt-1.5">
                        <Badge variant="warning">Sem profissional vinculado</Badge>
                        <select
                          aria-label={`Profissional para ${member.userName}`}
                          className="min-h-10 max-w-full rounded-[8px] border border-input bg-card px-2.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          value={selectedProfessional?.id ?? ""}
                          onChange={e => setSelectedProfessionalByMember(prev => ({ ...prev, [member.membershipId]: e.target.value }))}
                          disabled={isMutating || !professionalAccounts?.candidates.length}>
                          <option value="">{professionalAccounts?.candidates.length ? "Selecionar profissional..." : "Nenhum profissional disponível"}</option>
                          {professionalAccounts?.candidates.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                        </select>
                        <Button variant="outline" size="sm" disabled={isMutating || !selectedProfessional}
                          onClick={() => selectedProfessional && setProfessionalConfirmation({
                            input: { operation: "link", membershipId: member.membershipId, professionalId: selectedProfessional.id },
                            accountName: member.userName, accountEmail: member.userEmail, professionalName: selectedProfessional.name,
                          })}>Vincular profissional</Button>
                      </div>
                    ) : null}
                    {canManageAccessProfiles &&
                    member.membershipStatus === "active" &&
                    member.userId !== actorUserId &&
                    !member.roles.some((r) => r.code === "proprietario") &&
                    activeCustomProfiles.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-2 pt-1.5">
                        <select
                          aria-label={`Atribuir perfil personalizado para ${member.userName}`}
                          value={
                            selectedProfileByMember[member.membershipId] ?? ""
                          }
                          onChange={(e) =>
                            setSelectedProfileByMember((prev) => ({
                              ...prev,
                              [member.membershipId]: e.target.value,
                            }))
                          }
                          disabled={isMutating}
                          className="min-h-9 rounded-[8px] border border-input bg-card px-2.5 py-1 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <option value="">Adicionar perfil personalizado...</option>
                          {activeCustomProfiles
                            .filter(
                              (p) =>
                                !member.customProfiles.some(
                                  (cp) => cp.profileId === p.id,
                                ),
                            )
                            .map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                        </select>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={
                            isMutating ||
                            !selectedProfileByMember[member.membershipId]
                          }
                          onClick={() =>
                            handleAssignProfile(member.membershipId)
                          }
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          Atribuir
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  {canManageMemberships && member.canRevoke ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="text-destructive border-destructive-border hover:bg-destructive-surface self-start sm:self-center"
                      onClick={() => {
                        setRevokeSessionsToo(true);
                        setMemberToRevoke(member);
                      }}
                    >
                      <ShieldOff className="h-3.5 w-3.5" aria-hidden="true" />
                      Revogar acesso
                    </Button>
                  ) : null}
                </div>
              ); })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Convites da unidade */}
      <Card>
        <CardHeader>
          <CardTitle>Convites desta unidade ({invitations.length})</CardTitle>
          <CardDescription>
            Convites são de uso único, possuem prazo de validade e só concedem
            papéis dentro do limite de delegação de quem emite.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {invitations.length === 0 ? (
            <EmptyState
              icon={<MailPlus className="h-5 w-5" aria-hidden="true" />}
              title="Nenhum convite emitido"
              description="Emita um convite controlado para adicionar operadores a esta unidade."
              action={
                canManageInvitations && delegableRoles.length > 0 ? (
                  <Button
                    variant="secondary"
                    onClick={() => setInviteSheetOpen(true)}
                  >
                    <MailPlus className="h-4 w-4" aria-hidden="true" />
                    Criar primeiro convite
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="divide-y divide-border">
              {invitations.map((inv) => {
                const statusInfo = invitationStatusMeta[inv.status];
                const StatusIcon = statusInfo.Icon;
                return (
                  <div
                    key={inv.id}
                    className="space-y-3 py-4 first:pt-0 last:pb-0"
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-medium text-foreground break-all">
                            {inv.email}
                          </p>
                          <Badge variant={statusInfo.variant}>
                            <StatusIcon className="h-3 w-3" aria-hidden="true" />
                            {statusInfo.label}
                          </Badge>
                          <Badge variant="outline">{inv.roleName}</Badge>
                          {inv.professionalName ? <Badge variant="secondary">Profissional: {inv.professionalName}</Badge>
                            : inv.roleCode === "profissional" ? <Badge variant="warning">Convite antigo, sem associação</Badge> : null}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Criado em{" "}
                          {formatDateTimePtBr(inv.createdAt, locationTimezone)}{" "}
                          · Válido até{" "}
                          {formatDateTimePtBr(inv.expiresAt, locationTimezone)}
                        </p>
                      </div>

                      {canManageInvitations && inv.status === "pending" ? (
                        <Button
                          variant="outline"
                          size="sm"
                          className="text-destructive border-destructive-border hover:bg-destructive-surface self-start sm:self-center"
                          onClick={() => setInviteToRevoke(inv)}
                        >
                          Revogar convite
                        </Button>
                      ) : null}
                    </div>

                    {canManageInvitations &&
                    inv.status === "pending" &&
                    delegableRoles.includes(inv.roleCode) && (inv.roleCode !== "profissional" || inv.professionalId !== null) ? (
                      <PendingInviteQuickShare
                        organizationName={organizationName}
                        locationName={locationName}
                        roleName={inv.roleName}
                        cachedInvitePath={cachedInviteLinks[inv.id] ?? null}
                        onGenerateLink={async () => {
                          const res = await regenerateLocationInviteLinkAction({
                            organizationSlug,
                            locationSlug,
                            invitationId: inv.id,
                          });
                          if (res.ok) {
                            setCachedInviteLinks((prev) => ({
                              ...prev,
                              [res.invitationId]: res.invitePath,
                            }));
                          }
                          return res;
                        }}
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Sheet de criação de convite */}
      <Sheet
        open={inviteSheetOpen}
        onOpenChange={setInviteSheetOpen}
        side="right"
        title="Novo convite de acesso"
        description={`O convite valerá exclusivamente para a unidade ${locationName}.`}
      >
        <div className="space-y-5">
          {inviteState.error ? (
            <Alert variant="destructive" title="Não foi possível emitir">
              {inviteState.error}
            </Alert>
          ) : null}

          {inviteState.ok && inviteState.invitePath ? (
            <Alert variant="success" title="Convite emitido com sucesso">
              <div className="space-y-3">
                <p>
                  Convite gerado para{" "}
                  <strong>{inviteState.invitedEmail}</strong> como{" "}
                  <strong>{inviteState.roleName}</strong>{inviteState.professionalName ? <> para <strong>{inviteState.professionalName}</strong>. O vínculo será automático após o aceite</> : null}. Envie pelo WhatsApp
                  ou copie o link abaixo — ele só é exibido uma vez.
                </p>
                <InviteShareButtons
                  invitePath={inviteState.invitePath}
                  organizationName={organizationName}
                  locationName={locationName}
                  roleName={inviteState.roleName ?? "Operador"}
                />
              </div>
            </Alert>
          ) : null}

          <form action={inviteFormAction} className="space-y-4" noValidate>
            <Field
              label="E-mail da pessoa convidada"
              htmlFor={emailId}
              hint="Se já existir conta com este e-mail, o vínculo será adicionado sem duplicar login."
              required
            >
              <Input
                id={emailId}
                name="email"
                type="email"
                autoComplete="email"
                inputMode="email"
                placeholder="operador@salao.com.br"
                required
                disabled={invitePending}
              />
            </Field>

            <Field
              label="Papel nesta unidade"
              htmlFor={roleId}
              hint="São listados apenas os papéis que seu perfil pode delegar."
              required
            >
              <select
                id={roleId}
                name="roleCode"
                value={inviteRole ?? ""}
                onChange={e => {setInviteRole(e.target.value as RoleCode);setInviteProfessionalId("");}}
                disabled={invitePending}
                className="flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {delegableRoles.map((role) => (
                  <option key={role} value={role}>
                    {ROLE_LABELS[role]}
                  </option>
                ))}
              </select>
            </Field>

            {inviteRole === "profissional" ? (
              <Field label="Profissional" htmlFor={professionalId}
                hint={professionalAccounts?.candidates.length ? "O vínculo será feito automaticamente após o aceite. Apenas profissionais ativos e sem login ou convite pendente aparecem." : "Nenhum profissional ativo e sem conta ou convite pendente está disponível nesta unidade."}
                required>
                <select id={professionalId} name="professionalId"
                  value={inviteProfessional?.id ?? ""}
                  onChange={e => setInviteProfessionalId(e.target.value)}
                  disabled={invitePending || !professionalAccounts?.candidates.length}
                  required
                  className="flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <option value="">Selecionar profissional...</option>
                  {professionalAccounts?.candidates.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </Field>
            ) : !professionalAccounts ? <p className="text-xs text-muted-foreground">Convites de profissionais são emitidos pelo proprietário do salão.</p> : null}

            <div className="rounded-[10px] border border-border bg-muted/60 p-3 space-y-1.5 text-xs text-muted-foreground">
              <p className="font-medium text-foreground">
                Resumo dos papéis delegáveis
              </p>
              {delegableRoles.map((role) => (
                <p key={role}>
                  <strong className="text-foreground">
                    {ROLE_LABELS[role]}:
                  </strong>{" "}
                  {ROLE_DESCRIPTIONS[role]}
                </p>
              ))}
            </div>

            <Field
              label="Validade (em horas)"
              htmlFor={expiryId}
              hint="Entre 1 e 168 horas (padrão: 72 horas)."
              required
            >
              <Input
                id={expiryId}
                name="expiresInHours"
                type="number"
                autoComplete="off"
                min={1}
                max={168}
                defaultValue={72}
                required
                disabled={invitePending}
              />
            </Field>

            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="w-full"
              disabled={invitePending || !inviteRole || (inviteRole === "profissional" && !inviteProfessional)}
            >
              <MailPlus className="h-4 w-4" aria-hidden="true" />
              {invitePending ? "Gerando convite..." : "Emitir convite"}
            </Button>
          </form>
        </div>
      </Sheet>

      {/* Confirmação destrutiva de revogação de vínculo */}
      <ConfirmDialog
        open={professionalConfirmation !== null}
        onOpenChange={open => { if (!open && !isMutating) setProfessionalConfirmation(null); }}
        title={professionalConfirmation?.input.operation === "unlink" ? "Desvincular profissional?" : "Vincular conta profissional?"}
        description={professionalConfirmation?.input.operation === "unlink"
          ? `Desvincular ${professionalConfirmation.professionalName} da conta ${professionalConfirmation.accountName} (${professionalConfirmation.accountEmail}) em todo o salão? O histórico e os cadastros serão preservados. Todas as sessões da conta serão encerradas, inclusive em outras empresas.`
          : `Vincular ${professionalConfirmation?.accountName ?? ""} (${professionalConfirmation?.accountEmail ?? ""}) a ${professionalConfirmation?.professionalName ?? ""}? A conta poderá consultar a agenda e comissões próprias desse profissional nas unidades já autorizadas, sem alterar o e-mail cadastral.`}
        confirmLabel={professionalConfirmation?.input.operation === "unlink" ? "Desvincular" : "Confirmar vínculo"}
        destructive={professionalConfirmation?.input.operation === "unlink"}
        pending={isMutating}
        onConfirm={confirmProfessionalAccountLink}
      />
      <ConfirmDialog
        open={memberToRevoke !== null}
        onOpenChange={(open) => {
          if (!open) setMemberToRevoke(null);
        }}
        title="Revogar vínculo na unidade"
        description={
          memberToRevoke
            ? `Tem certeza de que deseja revogar o acesso de ${memberToRevoke.userName} (${memberToRevoke.userEmail}) na unidade ${locationName}? O bloqueio entra em vigor na próxima requisição.`
            : ""
        }
        confirmLabel="Revogar vínculo"
        destructive
        pending={isMutating}
        onConfirm={confirmRevokeMember}
      >
        <label
          htmlFor={revokeSessionsId}
          className="flex items-start gap-2.5 rounded-[10px] border border-border bg-muted/60 p-3 text-xs text-foreground cursor-pointer"
        >
          <input
            id={revokeSessionsId}
            type="checkbox"
            checked={revokeSessionsToo}
            onChange={(e) => setRevokeSessionsToo(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-primary"
          />
          <span>
            Encerrar também todas as sessões ativas desta conta (recomendado em
            casos de desligamento).
          </span>
        </label>
      </ConfirmDialog>

      {/* Confirmação destrutiva de revogação de convite */}
      <ConfirmDialog
        open={inviteToRevoke !== null}
        onOpenChange={(open) => {
          if (!open) setInviteToRevoke(null);
        }}
        title="Revogar convite pendente"
        description={
          inviteToRevoke
            ? `Deseja revogar o convite enviado para ${inviteToRevoke.email}? O link deixará de funcionar imediatamente.`
            : ""
        }
        confirmLabel="Revogar convite"
        destructive
        pending={isMutating}
        onConfirm={confirmRevokeInvite}
      />
    </div>
  );
}

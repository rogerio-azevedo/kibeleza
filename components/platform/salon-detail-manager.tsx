"use client";

import {
  Activity,
  ArrowLeft,
  CheckCircle2,
  Clock,
  MailPlus,
  MapPin,
  PauseCircle,
  PlayCircle,
  UserCheck,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useId, useState, useTransition } from "react";
import {
  regenerateOwnerInviteLinkAction,
  reissueOwnerInvitationAction,
  revokeOwnerInvitationAction,
  updateSalonStatusAction,
  type ReissueOwnerInviteActionState,
} from "@/app/actions/platform";
import {
  InviteShareButtons,
  PendingInviteQuickShare,
} from "@/components/invitations/invite-share-actions";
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
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import { formatDateTimePtBr } from "@/lib/format";
import type {
  PlatformOwnerInvitationDTO,
  PlatformSalonDetailDTO,
} from "@/modules/platform/service";

const initialReissueState: ReissueOwnerInviteActionState = { ok: false };

const inviteStatusMeta: Record<
  PlatformOwnerInvitationDTO["status"],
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

const auditActionLabels: Record<string, string> = {
  "platform.organization.provisioned": "Salão provisionado pela plataforma",
  "platform.organization.status_changed": "Situação da empresa alterada",
  "platform.owner_invitation.reissued": "Convite de proprietário emitido/reenviado",
  "platform.owner_invitation.revoked": "Convite de proprietário revogado",
  "invitation.accepted": "Convite aceito",
  "location.created": "Nova unidade criada na empresa",
  "bootstrap.completed": "Bootstrap inicial concluído",
};

export function SalonDetailManager({
  salon,
}: {
  salon: PlatformSalonDetailDTO;
}) {
  const router = useRouter();
  const emailId = useId();
  const unitSelectId = useId();
  const expiryId = useId();

  const [statusDialogOpen, setStatusDialogOpen] = useState(false);
  const [inviteSheetOpen, setInviteSheetOpen] = useState(false);
  const [inviteToRevoke, setInviteToRevoke] =
    useState<PlatformOwnerInvitationDTO | null>(null);
  const [cachedInviteLinks, setCachedInviteLinks] = useState<
    Record<string, string>
  >({});
  const [feedback, setFeedback] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);
  const [isMutating, startTransition] = useTransition();

  const boundReissue = reissueOwnerInvitationAction.bind(null, salon.id);
  const [reissueState, reissueAction, reissuePending] = useActionState(
    boundReissue,
    initialReissueState,
  );

  const isSuspended = salon.status === "suspended";
  const nextStatus = isSuspended ? "active" : "suspended";

  function handleConfirmStatusChange() {
    startTransition(async () => {
      const result = await updateSalonStatusAction({
        organizationId: salon.id,
        status: nextStatus,
      });
      setStatusDialogOpen(false);
      if (result.ok) {
        setFeedback({
          kind: "success",
          text:
            result.status === "suspended"
              ? "Salão suspenso. Operações desta empresa foram bloqueadas imediatamente sem apagar dados nem bloquear contas em outros salões."
              : "Salão reativado. Os operadores vinculados voltaram a ter acesso conforme suas permissões.",
        });
        router.refresh();
      } else {
        setFeedback({ kind: "error", text: result.error });
      }
    });
  }

  function handleConfirmRevokeInvite() {
    if (!inviteToRevoke) return;
    startTransition(async () => {
      const result = await revokeOwnerInvitationAction({
        organizationId: salon.id,
        invitationId: inviteToRevoke.id,
      });
      setInviteToRevoke(null);
      if (result.ok) {
        setFeedback({
          kind: "success",
          text: "Convite de proprietário revogado. O link anterior deixou de funcionar.",
        });
        router.refresh();
      } else {
        setFeedback({ kind: "error", text: result.error });
      }
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/admin"
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Voltar para salões
        </Link>

        <div className="flex flex-wrap items-center gap-2">
          {!isSuspended ? (
            <Button
              variant="primary"
              size="sm"
              onClick={() => setInviteSheetOpen(true)}
            >
              <MailPlus className="h-4 w-4" aria-hidden="true" />
              Emitir / reenviar convite de proprietário
            </Button>
          ) : null}

          <Button
            variant={isSuspended ? "secondary" : "outline"}
            size="sm"
            className={
              isSuspended
                ? undefined
                : "text-destructive border-destructive-border hover:bg-destructive-surface"
            }
            onClick={() => setStatusDialogOpen(true)}
          >
            {isSuspended ? (
              <>
                <PlayCircle className="h-4 w-4" aria-hidden="true" />
                Reativar salão
              </>
            ) : (
              <>
                <PauseCircle className="h-4 w-4" aria-hidden="true" />
                Suspender salão
              </>
            )}
          </Button>
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
            {salon.name}
          </h1>
          <Badge variant={isSuspended ? "warning" : "success"}>
            {isSuspended ? (
              <>
                <PauseCircle className="h-3 w-3" aria-hidden="true" />
                Suspenso
              </>
            ) : (
              <>
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                Ativo
              </>
            )}
          </Badge>
          <Badge variant="outline" className="font-mono">
            /{salon.slug}
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          Cadastrado em {formatDateTimePtBr(salon.createdAt)}
          {salon.suspendedAt
            ? ` · Suspenso em ${formatDateTimePtBr(salon.suspendedAt)}`
            : ""}
          . Governança restrita a metadados da empresa e convites de
          proprietário.
        </p>
      </div>

      {feedback ? (
        <Alert
          variant={feedback.kind === "success" ? "success" : "destructive"}
        >
          {feedback.text}
        </Alert>
      ) : null}

      {/* Unidades cadastradas (somente metadados) */}
      <Card>
        <CardHeader>
          <CardTitle>Unidades registradas ({salon.units.length})</CardTitle>
          <CardDescription>
            Apenas metadados estruturais. A gestão operacional da equipe e das
            unidades pertence ao proprietário do salão.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 sm:grid-cols-2">
            {salon.units.map((unit) => (
              <div
                key={unit.id}
                className="rounded-[10px] border border-border bg-muted/50 p-3.5 space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                    <MapPin
                      className="h-4 w-4 text-primary shrink-0"
                      aria-hidden="true"
                    />
                    <span>{unit.name}</span>
                  </p>
                  <Badge
                    variant={unit.status === "active" ? "success" : "secondary"}
                  >
                    {unit.status === "active" ? "Ativa" : "Inativa"}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  Slug: <span className="font-mono">{unit.slug}</span> ·{" "}
                  {unit.timezone}
                </p>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Proprietários ativos */}
      <Card>
        <CardHeader>
          <CardTitle>
            Proprietários ativos ({salon.activeOwners.length})
          </CardTitle>
          <CardDescription>
            Contas que aceitaram convite organizacional de proprietário neste
            salão.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {salon.activeOwners.length === 0 ? (
            <EmptyState
              icon={<UserCheck className="h-5 w-5" aria-hidden="true" />}
              title="Nenhum proprietário aceitou o convite ainda"
              description="Assim que o proprietário convidado concluir o aceite, o vínculo organizacional aparecerá aqui."
            />
          ) : (
            <div className="divide-y divide-border">
              {salon.activeOwners.map((owner) => (
                <div
                  key={owner.membershipId}
                  className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-foreground">
                      {owner.name}
                    </p>
                    <p className="text-xs text-muted-foreground break-all">
                      {owner.email}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="accent">Proprietário</Badge>
                    <span className="text-xs text-muted-foreground">
                      Desde {formatDateTimePtBr(owner.createdAt)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Convites de proprietário */}
      <Card>
        <CardHeader>
          <CardTitle>
            Convites de proprietário ({salon.ownerInvitations.length})
          </CardTitle>
          <CardDescription>
            Convites de uso único com validade controlada. Aceitar um convite de
            proprietário nunca concede acesso global à plataforma.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {salon.ownerInvitations.length === 0 ? (
            <EmptyState
              icon={<MailPlus className="h-5 w-5" aria-hidden="true" />}
              title="Nenhum convite de proprietário emitido"
              description="Emita um convite controlado para conceder a propriedade deste salão."
            />
          ) : (
            <div className="divide-y divide-border">
              {salon.ownerInvitations.map((inv) => {
                const meta = inviteStatusMeta[inv.status];
                const Icon = meta.Icon;
                return (
                  <div
                    key={inv.id}
                    className="space-y-3 py-3.5 first:pt-0 last:pb-0"
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-medium text-foreground break-all">
                            {inv.email}
                          </p>
                          <Badge variant={meta.variant}>
                            <Icon className="h-3 w-3" aria-hidden="true" />
                            {meta.label}
                          </Badge>
                          {inv.initialLocationName ? (
                            <Badge variant="outline">
                              Unidade inicial: {inv.initialLocationName}
                            </Badge>
                          ) : null}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Emitido em {formatDateTimePtBr(inv.createdAt)} ·
                          Válido até {formatDateTimePtBr(inv.expiresAt)}
                        </p>
                      </div>

                      {inv.status === "pending" ? (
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

                    {inv.status === "pending" && !isSuspended ? (
                      <PendingInviteQuickShare
                        organizationName={salon.name}
                        locationName={
                          inv.initialLocationName ?? salon.units[0]?.name
                        }
                        roleName="Proprietário"
                        cachedInvitePath={cachedInviteLinks[inv.id] ?? null}
                        onGenerateLink={async () => {
                          const res = await regenerateOwnerInviteLinkAction({
                            organizationId: salon.id,
                            email: inv.email,
                            initialLocationId: inv.initialLocationId,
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

      {/* Trilha de auditoria da empresa */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Activity className="h-4 w-4 text-primary" aria-hidden="true" />
            Eventos recentes de governança ({salon.recentAuditEvents.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          {salon.recentAuditEvents.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              Sem eventos registrados até o momento.
            </p>
          ) : (
            <div className="divide-y divide-border">
              {salon.recentAuditEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="flex flex-col gap-1 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                >
                  <span className="text-sm text-foreground">
                    {auditActionLabels[ev.action] ?? ev.action}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {formatDateTimePtBr(ev.createdAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Sheet de reemissão/novo convite de proprietário */}
      <Sheet
        open={inviteSheetOpen}
        onOpenChange={(open) => {
          setInviteSheetOpen(open);
          if (!open && reissueState.ok) {
            router.refresh();
          }
        }}
        side="right"
        title="Convite de proprietário"
        description={`Emite ou substitui convite pendente de proprietário para ${salon.name}.`}
      >
        <div className="space-y-4">
          {reissueState.error ? (
            <Alert variant="destructive">{reissueState.error}</Alert>
          ) : null}

          {reissueState.ok && reissueState.invitePath ? (
            <Alert variant="success" title="Novo convite emitido">
              <div className="space-y-3">
                <p>
                  Link único gerado para{" "}
                  <strong>{reissueState.invitedEmail}</strong>. Convites
                  pendentes anteriores para o mesmo e-mail foram revogados.
                </p>
                <InviteShareButtons
                  invitePath={reissueState.invitePath}
                  organizationName={salon.name}
                  locationName={salon.units[0]?.name}
                  roleName="Proprietário"
                />
              </div>
            </Alert>
          ) : null}

          <form action={reissueAction} className="space-y-4" noValidate>
            <Field label="E-mail do proprietário" htmlFor={emailId} required>
              <Input
                id={emailId}
                name="email"
                type="email"
                autoComplete="email"
                inputMode="email"
                defaultValue={salon.ownerInvitations[0]?.email ?? ""}
                required
                disabled={reissuePending}
              />
            </Field>

            {salon.units.length > 0 ? (
              <Field
                label="Unidade inicial vinculada"
                htmlFor={unitSelectId}
                hint="Ao aceitar, o proprietário recebe acesso organizacional e à unidade selecionada."
              >
                <select
                  id={unitSelectId}
                  name="initialLocationId"
                  defaultValue={salon.units[0]?.id ?? ""}
                  disabled={reissuePending}
                  className="flex min-h-11 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {salon.units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.slug})
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}

            <Field label="Validade (horas)" htmlFor={expiryId} required>
              <Input
                id={expiryId}
                name="expiresInHours"
                type="number"
                autoComplete="off"
                min={1}
                max={168}
                defaultValue={72}
                required
                disabled={reissuePending}
              />
            </Field>

            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="w-full"
              disabled={reissuePending}
            >
              <MailPlus className="h-4 w-4" aria-hidden="true" />
              {reissuePending ? "Emitindo convite..." : "Emitir convite único"}
            </Button>
          </form>
        </div>
      </Sheet>

      {/* Diálogo de suspensão/reativação */}
      <ConfirmDialog
        open={statusDialogOpen}
        onOpenChange={setStatusDialogOpen}
        title={isSuspended ? "Reativar salão" : "Suspender salão"}
        description={
          isSuspended
            ? `Deseja reativar ${salon.name}? Os vínculos ativos desta empresa voltarão a operar imediatamente.`
            : `Deseja suspender ${salon.name}? Todos os acessos operacionais desta empresa serão bloqueados na próxima requisição, sem apagar dados e sem bloquear contas que operem outros salões ativos.`
        }
        confirmLabel={isSuspended ? "Confirmar reativação" : "Confirmar suspensão"}
        destructive={!isSuspended}
        pending={isMutating}
        onConfirm={handleConfirmStatusChange}
      />

      {/* Diálogo de revogação de convite */}
      <ConfirmDialog
        open={inviteToRevoke !== null}
        onOpenChange={(open) => {
          if (!open) setInviteToRevoke(null);
        }}
        title="Revogar convite de proprietário"
        description={
          inviteToRevoke
            ? `Deseja revogar o convite enviado para ${inviteToRevoke.email}? O link deixará de funcionar imediatamente.`
            : ""
        }
        confirmLabel="Revogar convite"
        destructive
        pending={isMutating}
        onConfirm={handleConfirmRevokeInvite}
      />
    </div>
  );
}

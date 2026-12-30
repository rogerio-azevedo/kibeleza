"use client";

import {
  Archive,
  CheckCircle2,
  Lock,
  Pencil,
  Plus,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionState, useId, useState, useTransition } from "react";
import {
  createAccessProfileAction,
  setAccessProfileStatusAction,
  updateAccessProfileAction,
  type AccessProfileMutationState,
} from "@/app/actions/access-profiles";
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
import type {
  OrganizationAccessProfilesDTO,
  TenantAccessProfileDTO,
} from "@/modules/access-profiles/schemas";
import {
  CUSTOM_PROFILE_PERMISSION_GROUPS,
  type PermissionCode,
} from "@/modules/authorization/permissions";

const initialMutationState: AccessProfileMutationState = { ok: false };

function ProfileFormBody({
  organizationSlug,
  editing,
  onSaved,
}: {
  organizationSlug: string;
  editing: TenantAccessProfileDTO | null;
  onSaved: () => void;
}) {
  const nameId = useId();
  const descId = useId();
  const [name, setName] = useState(editing?.name ?? "");
  const [description, setDescription] = useState(editing?.description ?? "");
  const [selectedPerms, setSelectedPerms] = useState<PermissionCode[]>(
    editing
      ? editing.permissions.filter(
          (p) => p !== "operations:view" && p !== "profile:view_own",
        )
      : ["clients:view"],
  );

  const actionFn = editing
    ? updateAccessProfileAction.bind(null, organizationSlug, editing.id)
    : createAccessProfileAction.bind(null, organizationSlug);

  const [state, formAction, pending] = useActionState(
    actionFn,
    initialMutationState,
  );

  function togglePerm(code: PermissionCode) {
    setSelectedPerms((prev) =>
      prev.includes(code) ? prev.filter((p) => p !== code) : [...prev, code],
    );
  }

  return (
    <form action={formAction} className="space-y-4" noValidate>
      {editing ? (
        <input type="hidden" name="expectedVersion" value={editing.version} />
      ) : null}

      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}

      {state.ok ? (
        <Alert variant="success" title="Perfil salvo com sucesso">
          <div className="space-y-2">
            <p>
              As permissões deste perfil passam a valer imediatamente no
              servidor para os vínculos atribuídos.
            </p>
            <Button variant="primary" size="sm" onClick={onSaved}>
              Concluir
            </Button>
          </div>
        </Alert>
      ) : null}

      <Field
        label="Nome do perfil"
        htmlFor={nameId}
        hint="Não pode usar nomes reservados do sistema (ex.: Proprietário, Gestor)."
        required
      >
        <Input
          id={nameId}
          name="name"
          type="text"
          autoComplete="off"
          placeholder="Ex.: Apoio de Recepção"
          value={name}
          onChange={(e) => setName(e.target.value)}
          disabled={pending}
          required
        />
      </Field>

      <Field label="Descrição" htmlFor={descId} required>
        <Input
          id={descId}
          name="description"
          type="text"
          autoComplete="off"
          placeholder="Ex.: Consulta fichas de clientes e equipe sem editar acessos."
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          disabled={pending}
          required
        />
      </Field>

      <div className="space-y-3">
        <p className="text-sm font-medium text-foreground">
          Permissões incluídas (princípio de menor privilégio)
        </p>
        <p className="text-xs text-muted-foreground">
          Perfis personalizados operam na unidade e nunca concedem gestão da
          organização, delegação de acessos ou acesso a remuneração.
        </p>

        {CUSTOM_PROFILE_PERMISSION_GROUPS.map((group) => (
          <div
            key={group.id}
            className="rounded-[10px] border border-border bg-muted/35 p-3 space-y-2"
          >
            <div>
              <p className="text-xs font-semibold text-foreground">
                {group.label}
              </p>
              <p className="text-xs text-muted-foreground">
                {group.description}
              </p>
            </div>
            <div className="space-y-1.5 pt-1">
              {group.permissions.map((perm) => (
                <label
                  key={perm.code}
                  className="flex items-start gap-2.5 rounded-[8px] border border-border/70 bg-card px-2.5 py-2 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    name="permissions"
                    value={perm.code}
                    checked={selectedPerms.includes(perm.code)}
                    onChange={() => togglePerm(perm.code)}
                    disabled={pending}
                    className="mt-0.5 h-4 w-4 accent-primary"
                  />
                  <span className="space-y-0.5">
                    <span className="block text-xs font-medium text-foreground">
                      {perm.label}
                    </span>
                    <span className="block text-[11px] text-muted-foreground">
                      {perm.description}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>

      <Button
        type="submit"
        variant="primary"
        size="lg"
        className="w-full"
        disabled={pending}
      >
        {pending
          ? "Salvando perfil..."
          : editing
            ? "Salvar alterações"
            : "Criar perfil de acesso"}
      </Button>
    </form>
  );
}

export function AccessProfilesManager({
  data,
}: {
  data: OrganizationAccessProfilesDTO;
}) {
  const router = useRouter();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<TenantAccessProfileDTO | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [statusTarget, setStatusTarget] =
    useState<TenantAccessProfileDTO | null>(null);
  const [revokeExisting, setRevokeExisting] = useState(true);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [pendingStatus, startTransition] = useTransition();

  const permLabelMap = new Map<PermissionCode, string>();
  for (const group of CUSTOM_PROFILE_PERMISSION_GROUPS) {
    for (const p of group.permissions) {
      permLabelMap.set(p.code, p.label);
    }
  }

  function handleConfirmStatus() {
    if (!statusTarget) return;
    const nextStatus = statusTarget.status === "active" ? "inactive" : "active";
    setFeedback(null);
    startTransition(async () => {
      const res = await setAccessProfileStatusAction({
        organizationSlug: data.organizationSlug,
        profileId: statusTarget.id,
        status: nextStatus,
        expectedVersion: statusTarget.version,
        revokeExistingAssignments:
          nextStatus === "inactive" ? revokeExisting : false,
      });
      if (!res.ok) {
        setFeedback({
          type: "error",
          message: res.error ?? "Não foi possível alterar a situação.",
        });
      } else {
        setFeedback({
          type: "success",
          message:
            nextStatus === "inactive"
              ? revokeExisting
                ? `Perfil "${statusTarget.name}" desativado e ${res.revokedAssignmentsCount ?? 0} atribuição(ões) ativa(s) revogada(s) imediatamente.`
                : `Perfil "${statusTarget.name}" desativado para novas atribuições. Atribuições anteriores permanecem marcadas para revisão.`
              : `Perfil "${statusTarget.name}" reativado.`,
        });
        router.refresh();
      }
      setStatusTarget(null);
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
            Perfis de acesso do salão
          </h1>
          <p className="text-sm text-muted-foreground leading-relaxed">
            Crie perfis personalizáveis exclusivos de{" "}
            <strong className="font-medium text-foreground">
              {data.organizationName}
            </strong>{" "}
            e atribua-os nas unidades em <em>Acessos e convites</em>. Todas as
            permissões são validadas no servidor.
          </p>
        </div>

        <Button
          variant="primary"
          onClick={() => {
            setEditing(null);
            setFormKey((k) => k + 1);
            setSheetOpen(true);
          }}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Novo perfil personalizado
        </Button>
      </div>

      {feedback ? (
        <Alert
          variant={feedback.type === "success" ? "success" : "destructive"}
        >
          {feedback.message}
        </Alert>
      ) : null}

      {/* Perfis personalizáveis do salão */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          Perfis personalizados ({data.customProfiles.length})
        </h2>

        {data.customProfiles.length === 0 ? (
          <EmptyState
            icon={<ShieldCheck className="h-5 w-5" aria-hidden="true" />}
            title="Nenhum perfil personalizado criado"
            description="Crie perfis sob medida com o conjunto mínimo de permissões necessárias para funções específicas do seu salão."
            action={
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setEditing(null);
                  setFormKey((k) => k + 1);
                  setSheetOpen(true);
                }}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Criar primeiro perfil
              </Button>
            }
          />
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {data.customProfiles.map((profile) => (
              <Card key={profile.id} className="flex flex-col justify-between">
                <CardHeader className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="text-base">{profile.name}</CardTitle>
                    {profile.status === "active" ? (
                      <Badge variant="success">
                        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                        Ativo
                      </Badge>
                    ) : (
                      <Badge variant="outline">
                        <Archive className="h-3 w-3" aria-hidden="true" />
                        Desativado
                      </Badge>
                    )}
                  </div>
                  <CardDescription>{profile.description}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex flex-wrap gap-1.5">
                    {profile.permissions
                      .filter(
                        (p) =>
                          p !== "operations:view" && p !== "profile:view_own",
                      )
                      .map((perm) => (
                        <Badge key={perm} variant="secondary">
                          {permLabelMap.get(perm) ?? perm}
                        </Badge>
                      ))}
                  </div>

                  <p className="text-xs text-muted-foreground">
                    {profile.activeAssignmentsCount} vínculo(s) ativo(s) usando
                    este perfil · Versão {profile.version}
                  </p>

                  <div className="flex flex-wrap gap-2 pt-1">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setEditing(profile);
                        setFormKey((k) => k + 1);
                        setSheetOpen(true);
                      }}
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      Editar
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setRevokeExisting(true);
                        setStatusTarget(profile);
                      }}
                    >
                      {profile.status === "active" ? (
                        <>
                          <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                          Desativar
                        </>
                      ) : (
                        <>
                          <RotateCcw
                            className="h-3.5 w-3.5"
                            aria-hidden="true"
                          />
                          Reativar
                        </>
                      )}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </section>

      {/* Papéis reservados do sistema (somente leitura) */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          Papéis padrão reservados do sistema (protegidos)
        </h2>

        <div className="grid gap-3 md:grid-cols-2">
          {data.reservedRoles.map((role) => (
            <Card key={role.code} className="bg-muted/30">
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-sm">{role.name}</CardTitle>
                  <Badge variant="outline">
                    <Lock className="h-3 w-3" aria-hidden="true" />
                    Reservado
                  </Badge>
                </div>
                <CardDescription className="text-xs">
                  {role.description}
                </CardDescription>
              </CardHeader>
            </Card>
          ))}
        </div>
      </section>

      <Sheet
        open={sheetOpen}
        onOpenChange={(open) => {
          setSheetOpen(open);
          if (!open) router.refresh();
        }}
        side="right"
        size="md"
        title={
          editing ? `Editar perfil: ${editing.name}` : "Novo perfil de acesso"
        }
        description="Defina o conjunto exato de permissões operacionais permitidas neste salão."
      >
        <ProfileFormBody
          key={formKey}
          organizationSlug={data.organizationSlug}
          editing={editing}
          onSaved={() => {
            setSheetOpen(false);
            router.refresh();
          }}
        />
      </Sheet>

      <ConfirmDialog
        open={statusTarget !== null}
        onOpenChange={(open) => {
          if (!open) setStatusTarget(null);
        }}
        title={
          statusTarget?.status === "active"
            ? `Desativar perfil "${statusTarget.name}"?`
            : `Reativar perfil "${statusTarget?.name ?? ""}"?`
        }
        description={
          statusTarget?.status === "active"
            ? "Perfis desativados não aceitam novas atribuições e preservam todo o histórico de auditoria. Escolha abaixo o efeito sobre os vínculos atuais:"
            : "O perfil voltará a ficar disponível para novas atribuições nas unidades do salão."
        }
        confirmLabel={
          statusTarget?.status === "active"
            ? "Confirmar desativação"
            : "Reativar perfil"
        }
        destructive={statusTarget?.status === "active"}
        pending={pendingStatus}
        onConfirm={handleConfirmStatus}
      >
        {statusTarget?.status === "active" ? (
          <div className="space-y-2 text-xs">
            <label className="flex items-start gap-2.5 rounded-[10px] border border-border bg-muted/45 p-3 cursor-pointer">
              <input
                type="radio"
                name="deactivateMode"
                checked={revokeExisting}
                onChange={() => setRevokeExisting(true)}
                className="mt-0.5 h-4 w-4 accent-primary"
              />
              <span>
                <strong className="block text-foreground">
                  Desativar e revogar atribuições ativas agora (recomendado)
                </strong>
                Remove imediatamente as permissões deste perfil de todos os{" "}
                {statusTarget.activeAssignmentsCount} vínculo(s) ativo(s).
              </span>
            </label>
            <label className="flex items-start gap-2.5 rounded-[10px] border border-border bg-muted/45 p-3 cursor-pointer">
              <input
                type="radio"
                name="deactivateMode"
                checked={!revokeExisting}
                onChange={() => setRevokeExisting(false)}
                className="mt-0.5 h-4 w-4 accent-primary"
              />
              <span>
                <strong className="block text-foreground">
                  Bloquear apenas novas atribuições
                </strong>
                Vínculos atuais continuam visíveis com alerta &ldquo;desativado&rdquo; até
                revogação manual em Acessos.
              </span>
            </label>
          </div>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}

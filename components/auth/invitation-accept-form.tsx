"use client";

import { CheckCircle2, LogOut, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useActionState, useId, useTransition } from "react";
import {
  acceptInvitationAction,
  type AcceptInvitationActionState,
} from "@/app/actions/access";
import { logoutAction } from "@/app/actions/auth";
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
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { BRAND } from "@/lib/brand";
import { formatDateTimePtBr } from "@/lib/format";
import type { InvitationInspectionDTO } from "@/modules/invitations/service";

const initialState: AcceptInvitationActionState = { ok: false };

export function InvitationAcceptForm({
  token,
  inspection,
  currentUserEmail,
}: {
  token: string;
  inspection: Extract<InvitationInspectionDTO, { valid: true }>;
  currentUserEmail: string | null;
}) {
  const nameId = useId();
  const passwordId = useId();
  const confirmId = useId();
  const [isLoggingOut, startLogoutTransition] = useTransition();

  const boundAction = acceptInvitationAction.bind(null, token);
  const [state, formAction, pending] = useActionState(
    boundAction,
    initialState,
  );

  function handleSignOutToSwitch() {
    startLogoutTransition(async () => {
      await logoutAction();
      // Recarga completa limpa sessão anterior antes de entrar com a conta convidada.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.href = `/entrar?retorno=${encodeURIComponent(`/convite/${token}`)}`;
    });
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2 pb-1">
          <Badge variant="accent">{inspection.roleName}</Badge>
          <Badge variant="outline">{inspection.organizationName}</Badge>
          {inspection.locationName ? (
            <Badge variant="secondary">{inspection.locationName}</Badge>
          ) : null}
        </div>
        <CardTitle className="text-2xl">Convite de acesso</CardTitle>
        <CardDescription>
          Você recebeu um convite para atuar em{" "}
          <strong className="font-medium text-foreground">
            {inspection.organizationName}
            {inspection.locationName ? ` — ${inspection.locationName}` : ""}
          </strong>{" "}
          como{" "}
          <strong className="font-medium text-foreground">
            {inspection.roleName}
          </strong>
          . Destinatário: {inspection.maskedEmail}. Válido até{" "}
          {formatDateTimePtBr(inspection.expiresAt)}.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {state.error ? (
          <Alert variant="destructive" title="Não foi possível aceitar">
            {state.error}
          </Alert>
        ) : null}

        {state.ok && state.destinationPath ? (
          <div className="space-y-4">
            <Alert variant="success" title="Vínculo ativado com sucesso">
              {state.createdNewAccount
                ? "Sua conta foi criada e vinculada à unidade. Entre agora com seu e-mail e a senha definida."
                : "Seu vínculo foi ativado na sua conta existente."}
            </Alert>
            <Link
              href={state.createdNewAccount ? "/entrar" : state.destinationPath}
              className={buttonVariants({
                variant: "primary",
                size: "lg",
                className: "w-full",
              })}
            >
              {state.createdNewAccount
                ? "Ir para o login"
                : "Acessar unidade"}
            </Link>
          </div>
        ) : inspection.signedInWrongEmail ? (
          <div className="space-y-4">
            <Alert variant="warning" title="Outra conta conectada">
              Você está conectado como{" "}
              <strong className="font-medium">{currentUserEmail}</strong>, mas
              este convite foi emitido para {inspection.maskedEmail}. Saia da
              sessão atual para aceitar com a conta convidada.
            </Alert>
            <Button
              variant="outline"
              size="lg"
              className="w-full"
              disabled={isLoggingOut}
              onClick={handleSignOutToSwitch}
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              {isLoggingOut ? "Saindo..." : "Sair e trocar de conta"}
            </Button>
          </div>
        ) : inspection.accountExists ? (
          inspection.signedInMatchesEmail ? (
            <form action={formAction} className="space-y-4">
              <input type="hidden" name="mode" value="existing_account" />
              <Alert variant="info" title="Conta já existente">
                O vínculo será adicionado à sua conta atual ({currentUserEmail}),
                sem criar novo login nem alterar sua senha.
              </Alert>
              <Button
                type="submit"
                variant="primary"
                size="lg"
                className="w-full"
                disabled={pending}
              >
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                {pending ? "Ativando vínculo..." : "Aceitar convite nesta conta"}
              </Button>
            </form>
          ) : (
            <div className="space-y-4">
              <Alert variant="info" title={`Você já possui conta no ${BRAND.name}`}>
                Entre com sua conta existente ({inspection.maskedEmail}) para
                confirmar este vínculo sem duplicar seu cadastro.
              </Alert>
              <Link
                href={`/entrar?retorno=${encodeURIComponent(`/convite/${token}`)}`}
                className={buttonVariants({
                  variant: "primary",
                  size: "lg",
                  className: "w-full",
                })}
              >
                Entrar para aceitar convite
              </Link>
            </div>
          )
        ) : (
          <form action={formAction} className="space-y-4" noValidate>
            <input type="hidden" name="mode" value="new_account" />
            <Field label="Seu nome completo" htmlFor={nameId} required>
              <Input
                id={nameId}
                name="name"
                type="text"
                autoComplete="name"
                placeholder="Ex.: Mariana Silva"
                required
                disabled={pending}
              />
            </Field>
            <Field
              label="Crie uma senha"
              htmlFor={passwordId}
              hint="Mínimo de 10 caracteres com ao menos uma letra e um número."
              required
            >
              <Input
                id={passwordId}
                name="password"
                type="password"
                autoComplete="new-password"
                required
                minLength={10}
                disabled={pending}
              />
            </Field>
            <Field
              label="Confirme a senha"
              htmlFor={confirmId}
              required
            >
              <Input
                id={confirmId}
                name="confirmPassword"
                type="password"
                autoComplete="new-password"
                required
                minLength={10}
                disabled={pending}
              />
            </Field>
            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="w-full"
              disabled={pending}
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              {pending ? "Ativando acesso..." : "Criar acesso e aceitar convite"}
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

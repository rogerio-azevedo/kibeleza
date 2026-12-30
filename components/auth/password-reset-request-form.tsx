"use client";

import { ArrowLeft, MailCheck } from "lucide-react";
import Link from "next/link";
import { useActionState, useId } from "react";
import {
  requestPasswordResetAction,
  type PasswordResetRequestState,
} from "@/app/actions/auth";
import { Alert } from "@/components/ui/alert";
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

const initialState: PasswordResetRequestState = { ok: false };

export function PasswordResetRequestForm({
  deliveryConfigured,
}: {
  deliveryConfigured: boolean;
}) {
  const emailId = useId();
  const [state, formAction, pending] = useActionState(
    requestPasswordResetAction,
    initialState,
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-2xl">Recuperar senha</CardTitle>
        <CardDescription>
          Informe o e-mail cadastrado para receber o link de redefinição.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!deliveryConfigured ? (
          <Alert variant="warning" title="Envio de e-mail ainda não configurado">
            O provedor real de e-mail transacional não está ativo neste
            ambiente. Se precisar recuperar o acesso, fale com o responsável
            pela organização.
          </Alert>
        ) : null}

        {state.error ? (
          <Alert variant="destructive" title="Atenção">
            {state.error}
          </Alert>
        ) : null}

        {state.ok && state.message ? (
          <Alert variant="success" title="Solicitação registrada">
            <div className="space-y-2">
              <p>{state.message}</p>
              <p className="text-xs text-muted-foreground">
                Por segurança, a resposta é a mesma independentemente de o e-mail
                possuir conta ativa.
              </p>
            </div>
          </Alert>
        ) : (
          <form action={formAction} className="space-y-4" noValidate>
            <Field label="E-mail da conta" htmlFor={emailId} required>
              <Input
                id={emailId}
                name="email"
                type="email"
                autoComplete="email"
                inputMode="email"
                placeholder="nome@salao.com.br"
                required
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
              <MailCheck className="h-4 w-4" aria-hidden="true" />
              {pending ? "Enviando solicitação..." : "Enviar instruções"}
            </Button>
          </form>
        )}

        <div className="pt-2">
          <Link
            href="/entrar"
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Voltar para o login
          </Link>
        </div>
      </CardContent>
    </Card>
  );
}

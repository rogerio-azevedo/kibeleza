"use client";

import { ArrowLeft, KeyRound } from "lucide-react";
import Link from "next/link";
import { useActionState, useId } from "react";
import {
  confirmPasswordResetAction,
  type PasswordResetConfirmState,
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

const initialState: PasswordResetConfirmState = { ok: false };

export function PasswordResetConfirmForm({ token }: { token: string | null }) {
  const passwordId = useId();
  const confirmId = useId();
  const [state, formAction, pending] = useActionState(
    confirmPasswordResetAction,
    initialState,
  );

  if (!token) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-2xl">Link de redefinição inválido</CardTitle>
          <CardDescription>
            O endereço acessado não contém um código válido de redefinição de
            senha.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Alert variant="destructive">
            Solicite um novo link na tela de recuperação de senha.
          </Alert>
          <div className="flex flex-wrap gap-2">
            <Link
              href="/recuperar-senha"
              className={buttonVariants({ variant: "primary" })}
            >
              Solicitar novo link
            </Link>
            <Link
              href="/entrar"
              className={buttonVariants({ variant: "outline" })}
            >
              Voltar para o login
            </Link>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-2xl">Definir nova senha</CardTitle>
        <CardDescription>
          Escolha uma senha com pelo menos 10 caracteres, incluindo letras e
          números.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {state.error ? (
          <Alert variant="destructive" title="Não foi possível redefinir">
            {state.error}
          </Alert>
        ) : null}

        {state.ok && state.message ? (
          <div className="space-y-4">
            <Alert variant="success" title="Senha atualizada">
              {state.message}
            </Alert>
            <Link
              href="/entrar"
              className={buttonVariants({
                variant: "primary",
                size: "lg",
                className: "w-full",
              })}
            >
              Entrar com a nova senha
            </Link>
          </div>
        ) : (
          <form action={formAction} className="space-y-4" noValidate>
            <input type="hidden" name="token" value={token} />
            <Field
              label="Nova senha"
              htmlFor={passwordId}
              hint="Mínimo de 10 caracteres com ao menos uma letra e um número."
              required
            >
              <Input
                id={passwordId}
                name="newPassword"
                type="password"
                autoComplete="new-password"
                required
                minLength={10}
                disabled={pending}
              />
            </Field>
            <Field
              label="Confirmar nova senha"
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
              <KeyRound className="h-4 w-4" aria-hidden="true" />
              {pending ? "Salvando nova senha..." : "Salvar nova senha"}
            </Button>
          </form>
        )}

        <div className="pt-1">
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

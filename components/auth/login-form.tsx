"use client";

import { ArrowRight, Eye, EyeOff, Lock } from "lucide-react";
import Link from "next/link";
import { useActionState, useEffect, useId, useState } from "react";
import { loginAction, type LoginActionState } from "@/app/actions/auth";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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

const initialState: LoginActionState = { ok: false };

export function LoginForm({ returnPath }: { returnPath?: string }) {
  const emailId = useId();
  const passwordId = useId();
  // React resets uncontrolled fields after a form action, including failed logins.
  // Keep only the email in component state; the password remains uncontrolled.
  const [email, setEmail] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [state, formAction, pending] = useActionState(
    loginAction,
    initialState,
  );

  useEffect(() => {
    if (state.ok && state.redirectTo) {
      window.location.href = state.redirectTo;
    }
  }, [state]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-2xl">Entrar no {BRAND.name}</CardTitle>
        <CardDescription>
          Acesse com o e-mail e a senha vinculados à sua conta operacional.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {state.error ? (
          <Alert variant="destructive" title="Não foi possível entrar">
            {state.error}
          </Alert>
        ) : null}

        <form
          action={formAction}
          onSubmit={(event) => {
            // Password managers can autofill without firing onChange.
            const emailInput = event.currentTarget.elements.namedItem("email");
            if (emailInput instanceof HTMLInputElement) {
              setEmail(emailInput.value);
            }
            setShowPassword(false);
          }}
          className="space-y-4"
          noValidate
        >
          {returnPath ? (
            <input type="hidden" name="retorno" value={returnPath} />
          ) : null}

          <Field label="E-mail" htmlFor={emailId} required>
            <Input
              id={emailId}
              name="email"
              type="email"
              autoComplete="email"
              inputMode="email"
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="nome@salao.com.br"
              required
              disabled={pending}
              aria-invalid={Boolean(state.error)}
            />
          </Field>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={passwordId}
                className="block text-sm font-medium text-foreground"
              >
                Senha
                <span className="ml-1 text-destructive" aria-hidden="true">
                  *
                </span>
              </label>
              <Link
                href="/recuperar-senha"
                className="text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
              >
                Esqueci minha senha
              </Link>
            </div>
            <div className="relative">
              <Input
                id={passwordId}
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="Digite sua senha"
                className="pr-12"
                required
                disabled={pending}
                aria-invalid={Boolean(state.error)}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="absolute inset-y-0 right-0 h-full w-11 text-muted-foreground hover:text-foreground"
                aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
                aria-controls={passwordId}
                disabled={pending}
                onClick={() => setShowPassword((visible) => !visible)}
              >
                {showPassword ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
              </Button>
            </div>
          </div>

          <Button
            type="submit"
            variant="primary"
            size="lg"
            className="w-full"
            disabled={pending}
          >
            {pending ? (
              "Verificando acesso..."
            ) : (
              <>
                Entrar
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </>
            )}
          </Button>
        </form>

        <div className="flex items-start gap-2.5 rounded-[10px] border border-border bg-muted/70 p-3 text-xs text-muted-foreground leading-relaxed">
          <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
          <p>
            O acesso ao {BRAND.name} é concedido somente por convite da gestão da
            sua unidade. Não há cadastro público aberto.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

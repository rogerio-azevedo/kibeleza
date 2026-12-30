"use client";

import { ArrowRight, MapPinPlus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useId, useState } from "react";
import {
  createLocationAction,
  type CreateLocationActionState,
} from "@/app/actions/locations";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";

const initialState: CreateLocationActionState = { ok: false };

function toSlug(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function CreateUnitSheet({
  organizationSlug,
  organizationName,
}: {
  organizationSlug: string;
  organizationName: string;
}) {
  const router = useRouter();
  const nameId = useId();
  const slugId = useId();
  const tzId = useId();

  const [open, setOpen] = useState(false);
  const [slugTouched, setSlugTouched] = useState(false);
  const [slugValue, setSlugValue] = useState("");

  const boundAction = createLocationAction.bind(null, organizationSlug);
  const [state, formAction, pending] = useActionState(
    boundAction,
    initialState,
  );

  return (
    <>
      <Button variant="primary" size="sm" onClick={() => setOpen(true)}>
        <MapPinPlus className="h-4 w-4" aria-hidden="true" />
        Nova unidade
      </Button>

      <Sheet
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen && state.ok) {
            router.refresh();
          }
        }}
        side="right"
        title="Nova unidade"
        description={`Adicione uma unidade física vinculada exclusivamente a ${organizationName}.`}
      >
        <div className="space-y-4">
          {state.error ? (
            <Alert variant="destructive">{state.error}</Alert>
          ) : null}

          {state.ok && state.href ? (
            <Alert variant="success" title="Unidade criada com sucesso">
              <div className="space-y-2.5">
                <p>
                  A unidade <strong>{state.locationName}</strong> foi criada e
                  vinculada à sua conta de proprietário.
                </p>
                <Link
                  href={state.href}
                  className={buttonVariants({ variant: "primary", size: "sm" })}
                >
                  <span>Abrir unidade</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </div>
            </Alert>
          ) : null}

          <form action={formAction} className="space-y-4" noValidate>
            <Field label="Nome da unidade" htmlFor={nameId} required>
              <Input
                id={nameId}
                name="name"
                type="text"
                autoComplete="off"
                placeholder="Ex.: Unidade Goiabeiras"
                required
                disabled={pending}
                onChange={(e) => {
                  if (!slugTouched) {
                    setSlugValue(toSlug(e.target.value));
                  }
                }}
              />
            </Field>

            <Field
              label="Identificador da unidade (slug)"
              htmlFor={slugId}
              hint="Letras minúsculas, números e hífen."
              required
            >
              <Input
                id={slugId}
                name="slug"
                type="text"
                autoComplete="off"
                value={slugValue}
                onChange={(e) => {
                  setSlugTouched(true);
                  setSlugValue(e.target.value.toLowerCase());
                }}
                placeholder="goiabeiras"
                required
                disabled={pending}
              />
            </Field>

            <Field label="Fuso horário" htmlFor={tzId} required>
              <Input
                id={tzId}
                name="timezone"
                type="text"
                autoComplete="off"
                defaultValue="America/Cuiaba"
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
              {pending ? "Criando unidade..." : "Criar unidade"}
            </Button>
          </form>
        </div>
      </Sheet>
    </>
  );
}

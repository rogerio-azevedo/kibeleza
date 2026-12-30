import { ShieldAlert } from "lucide-react";
import Link from "next/link";
import { BrandMark } from "./brand-mark";
import { buttonVariants } from "./button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./card";

export function AccessDeniedView({
  title = "Acesso não autorizado",
  description = "Sua conta não possui permissão ativa para acessar este contexto ou recurso. Caso precise de acesso, solicite liberação ao responsável pela unidade.",
  primaryHref = "/app",
  primaryLabel = "Voltar aos meus contextos",
}: {
  title?: string;
  description?: string;
  primaryHref?: string;
  primaryLabel?: string;
}) {
  return (
    <div className="min-h-screen bg-background px-4 py-10 sm:px-6 flex flex-col items-center justify-center">
      <div className="w-full max-w-lg space-y-6">
        <div className="flex justify-center">
          <BrandMark />
        </div>
        <Card>
          <CardHeader className="items-center text-center">
            <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-full border border-destructive-border bg-destructive-surface text-destructive">
              <ShieldAlert className="h-6 w-6" aria-hidden="true" />
            </div>
            <CardTitle className="text-xl">{title}</CardTitle>
            <CardDescription className="max-w-md">{description}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 sm:flex-row sm:justify-center">
            <Link
              href={primaryHref}
              className={buttonVariants({ variant: "primary" })}
            >
              {primaryLabel}
            </Link>
            <Link
              href="/app/conta"
              className={buttonVariants({ variant: "outline" })}
            >
              Minha conta e sessões
            </Link>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

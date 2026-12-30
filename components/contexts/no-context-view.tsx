import { Building2, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { LogoutButton } from "@/components/shell/logout-button";
import { Alert } from "@/components/ui/alert";
import { BrandMark } from "@/components/ui/brand-mark";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { BRAND } from "@/lib/brand";

export function NoContextView({
  user,
}: {
  user: { name: string; email: string };
}) {
  return (
    <div className="min-h-screen bg-background px-4 py-8 sm:px-6 flex flex-col items-center justify-center">
      <div className="w-full max-w-xl space-y-6">
        <div className="flex items-center justify-between gap-4">
          <BrandMark />
          <LogoutButton variant="outline" size="sm" label="Sair" />
        </div>

        <Card>
          <CardHeader>
            <div className="mb-2 flex h-11 w-11 items-center justify-center rounded-full border border-warning-border bg-warning-surface text-warning">
              <Building2 className="h-5 w-5" aria-hidden="true" />
            </div>
            <CardTitle className="text-2xl">
              Nenhum vínculo operacional ativo
            </CardTitle>
            <CardDescription>
              Sua conta{" "}
              <strong className="font-medium text-foreground">
                {user.name}
              </strong>{" "}
              ({user.email}) está autenticada, mas ainda não está vinculada a
              nenhuma organização ou unidade ativa do {BRAND.name}.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Alert variant="info" title="Como obter acesso">
              Peça ao proprietário ou gestor da sua unidade para enviar um
              convite para o e-mail cadastrado nesta conta. Assim que o convite
              for aceito, a unidade aparecerá automaticamente aqui.
            </Alert>

            <div className="flex flex-col gap-2.5 sm:flex-row">
              <Link
                href="/app"
                className={buttonVariants({ variant: "primary" })}
              >
                Atualizar vínculos
              </Link>
              <Link
                href="/app/conta"
                className={buttonVariants({ variant: "outline" })}
              >
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                Minha conta e sessões
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

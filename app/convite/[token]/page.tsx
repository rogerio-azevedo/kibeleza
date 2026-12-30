import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AuthSplitShell } from "@/components/auth/auth-split-shell";
import { InvitationAcceptForm } from "@/components/auth/invitation-accept-form";
import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getServerSession } from "@/modules/auth/session";
import { inspectInvitationByToken } from "@/modules/invitations/service";

export const metadata: Metadata = {
  title: "Aceitar convite",
};

async function InvitationResolver({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const sessionActor = await getServerSession();
  const inspection = await inspectInvitationByToken(token, sessionActor);

  if (!inspection.valid) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-2xl">Convite indisponível</CardTitle>
          <CardDescription>
            Não foi possível validar o link de convite informado.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Alert variant="destructive">{inspection.message}</Alert>
          <Link
            href="/entrar"
            className={buttonVariants({
              variant: "primary",
              className: "w-full",
            })}
          >
            Ir para o login
          </Link>
        </CardContent>
      </Card>
    );
  }

  return (
    <InvitationAcceptForm
      token={token}
      inspection={inspection}
      currentUserEmail={sessionActor?.email ?? null}
    />
  );
}

export default function InvitePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  return (
    <AuthSplitShell>
      <Suspense fallback={<Skeleton className="h-96 w-full" />}>
        <InvitationResolver params={params} />
      </Suspense>
    </AuthSplitShell>
  );
}

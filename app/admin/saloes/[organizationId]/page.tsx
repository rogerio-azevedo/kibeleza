import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { SalonDetailManager } from "@/components/platform/salon-detail-manager";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { isDomainError } from "@/lib/errors";
import { getServerSession } from "@/modules/auth/session";
import { checkPlatformSuperadmin } from "@/modules/platform/authz";
import { getPlatformSalonDetail } from "@/modules/platform/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Detalhes do salão",
};

async function SalonDetailContent({
  params,
}: {
  params: Promise<{ organizationId: string }>;
}) {
  const { organizationId } = await params;
  const actor = await getServerSession();
  if (!actor) {
    redirect(
      `/entrar?retorno=${encodeURIComponent(`/admin/saloes/${organizationId}`)}`,
    );
  }

  const adminScope = await checkPlatformSuperadmin({
    userId: actor.userId,
    auditDenied: true,
    targetPath: `/admin/saloes/${organizationId}`,
  });

  if (!adminScope) {
    return <AccessDeniedView title="Acesso restrito à plataforma" />;
  }

  let salon = null;
  try {
    salon = await getPlatformSalonDetail(actor, organizationId);
  } catch (error) {
    if (!isDomainError(error) || error.code !== "NOT_FOUND") {
      throw error;
    }
  }

  if (!salon) {
    return (
      <div className="space-y-4">
        <Alert variant="destructive" title="Salão não encontrado">
          O salão solicitado não existe ou o identificador informado é inválido.
        </Alert>
        <Link href="/admin" className={buttonVariants({ variant: "outline" })}>
          Voltar para salões cadastrados
        </Link>
      </div>
    );
  }

  return <SalonDetailManager salon={salon} />;
}

export default function PlatformSalonDetailPage({
  params,
}: {
  params: Promise<{ organizationId: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-9 w-56" />
          <Skeleton className="h-44 w-full" />
          <Skeleton className="h-44 w-full" />
        </div>
      }
    >
      <SalonDetailContent params={params} />
    </Suspense>
  );
}

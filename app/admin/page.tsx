import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { SalonsDirectory } from "@/components/platform/salons-directory";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { getServerSession } from "@/modules/auth/session";
import { checkPlatformSuperadmin } from "@/modules/platform/authz";
import { listPlatformSalons } from "@/modules/platform/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Administração da plataforma",
};

async function AdminSalonsContent() {
  const actor = await getServerSession();
  if (!actor) {
    redirect("/entrar?retorno=/admin");
  }

  const adminScope = await checkPlatformSuperadmin({
    userId: actor.userId,
    auditDenied: true,
    targetPath: "/admin",
  });

  if (!adminScope) {
    return <AccessDeniedView title="Acesso restrito à plataforma" />;
  }

  const salons = await listPlatformSalons(actor);
  return <SalonsDirectory salons={salons} />;
}

export default function PlatformAdminPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-44 w-full" />
        </div>
      }
    >
      <AdminSalonsContent />
    </Suspense>
  );
}

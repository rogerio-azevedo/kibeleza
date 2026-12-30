import { redirect } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { PlatformAdminShell } from "@/components/platform/platform-shell";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { AppShellSkeleton } from "@/components/ui/loading-skeletons";
import { getServerSession } from "@/modules/auth/session";
import { listAuthorizedContextsForUser } from "@/modules/contexts/service";
import { checkPlatformSuperadmin } from "@/modules/platform/authz";

export const instant = false;

async function PlatformAdminGuard({ children }: { children: ReactNode }) {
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
    return (
      <AccessDeniedView
        title="Acesso restrito à plataforma"
        description="Esta área é exclusiva para a administração global da plataforma. Papéis de proprietário ou gestor operam apenas dentro de seus salões autorizados."
        primaryHref="/app"
        primaryLabel="Voltar aos meus contextos"
      />
    );
  }

  const contexts = await listAuthorizedContextsForUser(actor.userId);
  const hasTenantContexts =
    contexts.locations.length > 0 || contexts.organizations.length > 0;

  return (
    <PlatformAdminShell
      user={{ name: actor.name, email: actor.email }}
      hasTenantContexts={hasTenantContexts}
    >
      {children}
    </PlatformAdminShell>
  );
}

export default function PlatformAdminLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <Suspense fallback={<AppShellSkeleton />}>
      <PlatformAdminGuard>{children}</PlatformAdminGuard>
    </Suspense>
  );
}

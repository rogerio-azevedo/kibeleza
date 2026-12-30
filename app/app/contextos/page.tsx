import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { ContextSelectorView } from "@/components/contexts/context-selector";
import { NoContextView } from "@/components/contexts/no-context-view";
import { PageShellSkeleton } from "@/components/ui/loading-skeletons";
import { getServerSession } from "@/modules/auth/session";
import { listAuthorizedContextsForUser } from "@/modules/contexts/service";

export const metadata: Metadata = {
  title: "Selecionar contexto",
};

async function ContextsContent() {
  const actor = await getServerSession();
  if (!actor) {
    redirect("/entrar?retorno=/app/contextos");
  }

  const contexts = await listAuthorizedContextsForUser(actor.userId);

  if (contexts.resolution.kind === "none") {
    return <NoContextView user={{ name: actor.name, email: actor.email }} />;
  }

  return (
    <ContextSelectorView
      user={{ name: actor.name, email: actor.email }}
      contexts={contexts}
    />
  );
}

export default function ContextsPage() {
  return (
    <Suspense fallback={<PageShellSkeleton />}>
      <ContextsContent />
    </Suspense>
  );
}

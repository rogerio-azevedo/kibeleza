import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { NoContextView } from "@/components/contexts/no-context-view";
import { PageShellSkeleton } from "@/components/ui/loading-skeletons";
import { getServerSession } from "@/modules/auth/session";
import { listAuthorizedContextsForUser } from "@/modules/contexts/service";

export const metadata: Metadata = {
  title: "Meus contextos",
};

async function AppContextEntry() {
  const actor = await getServerSession();
  if (!actor) {
    redirect("/entrar");
  }

  const contexts = await listAuthorizedContextsForUser(actor.userId);

  if (contexts.resolution.kind === "none") {
    return <NoContextView user={{ name: actor.name, email: actor.email }} />;
  }

  redirect(contexts.resolution.href);
}

export default function AppEntryPage() {
  return (
    <Suspense fallback={<PageShellSkeleton />}>
      <AppContextEntry />
    </Suspense>
  );
}

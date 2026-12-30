import { redirect } from "next/navigation";
import { Suspense } from "react";
import { PageShellSkeleton } from "@/components/ui/loading-skeletons";
import { getServerSession } from "@/modules/auth/session";

async function RootSessionRedirect() {
  const actor = await getServerSession();
  if (!actor) {
    redirect("/entrar");
  }
  redirect("/app");
  return null;
}

export default function HomePage() {
  return (
    <Suspense fallback={<PageShellSkeleton />}>
      <RootSessionRedirect />
    </Suspense>
  );
}

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AuthSplitShell } from "@/components/auth/auth-split-shell";
import { LoginForm } from "@/components/auth/login-form";
import { Skeleton } from "@/components/ui/skeleton";
import { getServerSession } from "@/modules/auth/session";

export const metadata: Metadata = {
  title: "Entrar",
};

async function LoginGate({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const actor = await getServerSession();
  if (actor) {
    redirect("/app");
  }

  const params = await searchParams;
  const rawReturn =
    typeof params.retorno === "string" ? params.retorno : undefined;

  return <LoginForm returnPath={rawReturn} />;
}

export default function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <AuthSplitShell>
      <Suspense fallback={<Skeleton className="h-96 w-full" />}>
        <LoginGate searchParams={searchParams} />
      </Suspense>
    </AuthSplitShell>
  );
}

import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthSplitShell } from "@/components/auth/auth-split-shell";
import { PasswordResetConfirmForm } from "@/components/auth/password-reset-confirm-form";
import { Skeleton } from "@/components/ui/skeleton";

export const metadata: Metadata = {
  title: "Redefinir senha",
};

async function ResetTokenGate({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const token =
    typeof params.token === "string" && params.token.trim().length > 0
      ? params.token.trim()
      : null;

  return <PasswordResetConfirmForm token={token} />;
}

export default function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <AuthSplitShell>
      <Suspense fallback={<Skeleton className="h-80 w-full" />}>
        <ResetTokenGate searchParams={searchParams} />
      </Suspense>
    </AuthSplitShell>
  );
}

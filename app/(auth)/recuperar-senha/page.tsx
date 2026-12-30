import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { AuthSplitShell } from "@/components/auth/auth-split-shell";
import { PasswordResetRequestForm } from "@/components/auth/password-reset-request-form";
import { Skeleton } from "@/components/ui/skeleton";
import { getEmailDeliveryMode } from "@/modules/auth/email-delivery";

export const metadata: Metadata = {
  title: "Recuperar senha",
};

async function RecoveryGate() {
  await connection();
  const mode = getEmailDeliveryMode();
  return <PasswordResetRequestForm deliveryConfigured={mode !== "disabled"} />;
}

export default function RecoverPasswordPage() {
  return (
    <AuthSplitShell>
      <Suspense fallback={<Skeleton className="h-80 w-full" />}>
        <RecoveryGate />
      </Suspense>
    </AuthSplitShell>
  );
}

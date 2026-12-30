"use client";

import { LogOut } from "lucide-react";
import { useTransition } from "react";
import { logoutAction } from "@/app/actions/auth";
import { Button, type ButtonProps } from "@/components/ui/button";

export function LogoutButton({
  variant = "outline",
  size = "sm",
  label = "Sair",
  className,
}: {
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  label?: string;
  className?: string;
}) {
  const [pending, startTransition] = useTransition();

  function handleLogout() {
    startTransition(async () => {
      await logoutAction();
      // Recarga completa limpa qualquer estado de cliente preservado por Activity (Next.js 16 preserving-ui-state).
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.href = "/entrar";
    });
  }

  return (
    <Button
      variant={variant}
      size={size}
      className={className}
      disabled={pending}
      onClick={handleLogout}
    >
      <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{pending ? "Saindo..." : label}</span>
    </Button>
  );
}

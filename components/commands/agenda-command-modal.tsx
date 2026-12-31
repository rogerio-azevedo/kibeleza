"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { Sheet } from "@/components/ui/sheet";

export function AgendaCommandModal({ returnHref, children }: { returnHref: string; children: ReactNode }) {
  const router = useRouter();
  return (
    <Sheet open notifyOnUnmount={false} onOpenChange={(open) => {
      if (!open) router.replace(returnHref, { scroll: false });
    }} side="center" size="xl" title="Comanda do atendimento">
      {children}
    </Sheet>
  );
}

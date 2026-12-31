"use client";

import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { Button } from "./button";

export function Sheet({
  open,
  onOpenChange,
  side = "right",
  notifyOnUnmount = true,
  size = "sm",
  title,
  description,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  side?: "left" | "right" | "center";
  notifyOnUnmount?: boolean;
  size?: "sm" | "md" | "lg" | "xl";
  title: string;
  description?: string;
  children: ReactNode;
}) {
  const onOpenChangeRef = useRef(onOpenChange);
  useLayoutEffect(() => {
    onOpenChangeRef.current = onOpenChange;
  });

  useLayoutEffect(() => {
    return () => {
      if (notifyOnUnmount) onOpenChangeRef.current(false);
    };
  }, [notifyOnUnmount]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-foreground/40 backdrop-blur-[1px] transition-opacity" />
        <Dialog.Popup
          className={cn(
            "fixed z-50 flex flex-col border-border bg-card text-foreground shadow-xl outline-none",
            side === "center"
              ? cn("inset-0 w-full h-dvh sm:inset-auto sm:top-1/2 sm:left-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 sm:h-auto sm:max-h-[92dvh] sm:rounded-[10px] sm:border", size === "xl" ? "sm:w-[min(96vw,76rem)]" : "sm:w-[min(94vw,56rem)]")
              : cn("inset-y-0", size === "md" ? "w-[min(94vw,30rem)]" : "w-[min(92vw,24rem)]", side === "right" ? "right-0 border-l" : "left-0 border-r"),
          )}
        >
          <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
            <div className="min-w-0 space-y-1">
              <Dialog.Title className="text-base font-semibold text-foreground">
                {title}
              </Dialog.Title>
              {description ? (
                <Dialog.Description className="text-xs text-muted-foreground leading-relaxed">
                  {description}
                </Dialog.Description>
              ) : null}
            </div>
            <Dialog.Close
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={side === "center" ? "Fechar janela" : "Fechar painel"}
                  className="-mr-2 -mt-1 shrink-0"
                />
              }
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Dialog.Close>
          </div>
          <div className={cn("flex-1 min-h-0 overflow-y-auto", side === "center" ? "px-3 py-3 sm:px-4" : "px-5 py-4")}>{children}</div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

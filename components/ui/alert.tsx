import { AlertCircle, AlertTriangle, CheckCircle2, Info } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export type AlertVariant = "info" | "success" | "warning" | "destructive";

const variantStyles: Record<
  AlertVariant,
  { container: string; iconColor: string; Icon: typeof Info }
> = {
  info: {
    container: "border-info-border bg-info-surface text-foreground",
    iconColor: "text-info",
    Icon: Info,
  },
  success: {
    container: "border-success-border bg-success-surface text-foreground",
    iconColor: "text-success",
    Icon: CheckCircle2,
  },
  warning: {
    container: "border-warning-border bg-warning-surface text-foreground",
    iconColor: "text-warning",
    Icon: AlertTriangle,
  },
  destructive: {
    container: "border-destructive-border bg-destructive-surface text-foreground",
    iconColor: "text-destructive",
    Icon: AlertCircle,
  },
};

export function Alert({
  variant = "info",
  title,
  children,
  className,
}: {
  variant?: AlertVariant;
  title?: string;
  children: ReactNode;
  className?: string;
}) {
  const { container, iconColor, Icon } = variantStyles[variant];
  const role =
    variant === "destructive" || variant === "warning" ? "alert" : "status";

  return (
    <div
      role={role}
      className={cn(
        "flex items-start gap-3 rounded-[10px] border p-3.5 text-sm leading-relaxed",
        container,
        className,
      )}
    >
      <Icon
        aria-hidden="true"
        className={cn("mt-0.5 h-4 w-4 shrink-0", iconColor)}
      />
      <div className="min-w-0 flex-1 space-y-1">
        {title ? <p className="font-semibold text-foreground">{title}</p> : null}
        <div className="text-foreground/90">{children}</div>
      </div>
    </div>
  );
}

import { BRAND } from "@/lib/brand";
import { cn } from "@/lib/cn";

export function BrandMark({
  compact = false,
  subtitle = BRAND.tagline,
  className,
}: {
  compact?: boolean;
  subtitle?: string;
  className?: string;
}) {
  return (
    <div className={cn("inline-flex items-center gap-2.5 min-w-0", className)}>
      <span
        aria-hidden="true"
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-primary text-primary-foreground shadow-xs"
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            d="M12 3.5C7.30558 3.5 3.5 7.30558 3.5 12C3.5 16.6944 7.30558 20.5 12 20.5C14.35 20.5 16.47 19.55 18.01 18.01"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path
            d="M15.2 15.2L20.2 20.2"
            stroke="#D9B69A"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <circle cx="12" cy="12" r="3" fill="#D9B69A" />
        </svg>
      </span>
      {!compact && (
        <span className="flex flex-col leading-tight min-w-0">
          <span className="text-base font-semibold tracking-tight text-foreground truncate">
            {BRAND.name}
          </span>
          <span className="text-xs text-muted-foreground truncate">
            {subtitle}
          </span>
        </span>
      )}
    </div>
  );
}

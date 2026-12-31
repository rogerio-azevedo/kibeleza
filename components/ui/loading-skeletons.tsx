import { Skeleton } from "./skeleton";

export function PageShellSkeleton() {
  return (
    <div
      className="min-h-screen bg-background p-6 flex flex-col items-center justify-center"
      aria-busy="true"
      aria-label="Carregando ambiente"
    >
      <div className="w-full max-w-md space-y-4">
        <Skeleton className="h-9 w-40 mx-auto" />
        <Skeleton className="h-56 w-full" />
      </div>
    </div>
  );
}

export function AppShellSkeleton() {
  return (
    <div
      className="min-h-screen bg-background flex"
      aria-busy="true"
      aria-label="Carregando área autenticada"
    >
      <div className="hidden lg:flex w-64 shrink-0 border-r border-border bg-card p-5 flex-col gap-4">
        <Skeleton className="h-10 w-40" />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-3/4" />
      </div>
      <div className="flex-1 flex flex-col min-w-0">
        <div className="h-16 border-b border-border bg-card px-4 sm:px-6 flex items-center justify-between gap-4">
          <Skeleton className="h-7 w-48" />
          <Skeleton className="h-9 w-28" />
        </div>
        <div className="mx-auto p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl w-full">
          <Skeleton className="h-8 w-64" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Skeleton className="h-36 w-full" />
            <Skeleton className="h-36 w-full" />
          </div>
          <Skeleton className="h-48 w-full" />
        </div>
      </div>
    </div>
  );
}

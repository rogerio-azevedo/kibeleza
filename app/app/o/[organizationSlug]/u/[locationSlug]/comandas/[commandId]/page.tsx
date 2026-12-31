import type { Metadata } from "next";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { CommandDetailContent } from "@/components/commands/command-detail-content";

export const instant = false;
export const metadata: Metadata = { title: "Detalhes da comanda" };

export default function UnitCommandDetailPage({
  params,
}: {
  params: Promise<{
    organizationSlug: string;
    locationSlug: string;
    commandId: string;
  }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-44" />
          <Skeleton className="h-12 w-72" />
          <div className="grid gap-6 lg:grid-cols-3">
            <Skeleton className="h-96 lg:col-span-2" />
            <Skeleton className="h-80" />
          </div>
        </div>
      }
    >
      <CommandDetailContent params={params} />
    </Suspense>
  );
}

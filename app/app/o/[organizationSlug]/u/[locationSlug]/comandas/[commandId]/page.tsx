import { ArrowLeft, ReceiptText } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { CommandDetailManager } from "@/components/commands/command-detail-manager";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { isDomainError } from "@/lib/errors";
import { getTodayIsoInTimeZone } from "@/lib/time-slots";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import type { CommandDetailDTO } from "@/modules/commands/schemas";
import { getCommandDetail, listProducts } from "@/modules/commands/service";
import { getCommandFiscalStatus } from "@/modules/fiscal/operations-service";
import { getCommandInventoryContext } from "@/modules/inventory/service";
import {
  getCommandPaymentsSummary,
  listPaymentMethods,
} from "@/modules/payments/service";
import { listLocationServicesCatalog } from "@/modules/services/service";
import { listEligibleProfessionalsForLocation } from "@/modules/team/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Detalhes da comanda",
};

async function CommandDetailContent({
  params,
}: {
  params: Promise<{
    organizationSlug: string;
    locationSlug: string;
    commandId: string;
  }>;
}) {
  const { organizationSlug, locationSlug, commandId } = await params;
  const actor = await getServerSession();
  if (!actor) {
    redirect(
      `/entrar?retorno=${encodeURIComponent(
        `/app/o/${organizationSlug}/u/${locationSlug}/comandas/${commandId}`,
      )}`,
    );
  }

  const scope = await checkLocationAccess({
    userId: actor.userId,
    organizationSlug,
    locationSlug,
    requiredPermission: "commands:view",
  });

  if (!scope) {
    return (
      <AccessDeniedView
        title="Acesso negado à comanda"
        description="Seu perfil nesta unidade não possui permissão para visualizar ou editar comandas."
      />
    );
  }

  let command: CommandDetailDTO | null = null;
  try {
    command = await getCommandDetail({
      actor,
      organizationSlug,
      locationSlug,
      commandId,
    });
  } catch (error) {
    if (!isDomainError(error) || error.code !== "NOT_FOUND") {
      throw error;
    }
  }

  if (!command) {
    return (
      <div className="space-y-4">
        <Link
          href={`/app/o/${scope.organizationSlug}/u/${scope.locationSlug}/comandas`}
          className="inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Voltar para comandas
        </Link>
        <EmptyState
          icon={<ReceiptText className="h-5 w-5" aria-hidden="true" />}
          title="Comanda não encontrada nesta unidade"
          description="A comanda solicitada não existe ou pertence a outra unidade/salão."
          action={
            <Link
              href={`/app/o/${scope.organizationSlug}/u/${scope.locationSlug}/comandas`}
              className={buttonVariants({ variant: "primary", size: "sm" })}
            >
              Ver comandas
            </Link>
          }
        />
      </div>
    );
  }

  const [
    servicesCatalog,
    products,
    professionals,
    paymentsSummary,
    paymentMethods,
    inventoryContext,
    fiscalStatus,
  ] = await Promise.all([
    scope.permissions.includes("services:view")
      ? listLocationServicesCatalog({
          actor,
          organizationSlug,
          locationSlug,
          includeInactive: false,
        })
      : Promise.resolve({
          categories: [],
          services: [],
          professionalLinks: [],
        }),
    listProducts({
      actor,
      organizationSlug,
      locationSlug,
      includeInactive: false,
    }),
    listEligibleProfessionalsForLocation({
      organizationId: scope.organizationId,
      locationId: scope.locationId,
    }),
    getCommandPaymentsSummary({
      actor,
      organizationSlug,
      locationSlug,
      commandId: command.id,
    }),
    listPaymentMethods({
      actor,
      organizationSlug,
      locationSlug,
      includeInactive: false,
    }),
    getCommandInventoryContext({
      actor,
      organizationSlug,
      locationSlug,
      commandId: command.id,
    }),
    getCommandFiscalStatus({
      actor,
      organizationSlug,
      locationSlug,
      commandId: command.id,
    }),
  ]);

  return (
    <CommandDetailManager
      organizationSlug={scope.organizationSlug}
      locationSlug={scope.locationSlug}
      todayIso={getTodayIsoInTimeZone(scope.locationTimezone)}
      initialCommand={command}
      initialPaymentsSummary={paymentsSummary}
      paymentMethods={paymentMethods}
      servicesCatalog={servicesCatalog}
      products={products}
      professionals={professionals}
      inventoryContext={inventoryContext}
      fiscalStatus={fiscalStatus}
    />
  );
}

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

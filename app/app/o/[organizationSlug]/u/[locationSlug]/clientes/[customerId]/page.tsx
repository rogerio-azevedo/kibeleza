import { ArrowLeft, ContactRound } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { CustomerPackageBalances } from "@/components/packages/customer-package-balances";
import { PersonCommercialConditionCard } from "@/components/commercial-conditions/person-commercial-condition-card";
import { getPersonCommercialCondition } from "@/modules/commercial-conditions/service";
import { listCustomerPackageBalances } from "@/modules/package-balances/service";
import { CustomerDetailManager } from "@/components/customers/customer-detail-manager";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { isDomainError } from "@/lib/errors";
import { listCustomerAppointments } from "@/modules/appointments/service";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import { listCustomerCommands } from "@/modules/commands/service";
import type { CustomerDetailDTO } from "@/modules/customers/schemas";
import { getCustomerDetail } from "@/modules/customers/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Ficha do cliente",
};

async function CustomerDetailPageContent({
  params,
}: {
  params: Promise<{
    organizationSlug: string;
    locationSlug: string;
    customerId: string;
  }>;
}) {
  const { organizationSlug, locationSlug, customerId } = await params;

  const actor = await getServerSession();
  if (!actor) {
    redirect(
      `/entrar?retorno=${encodeURIComponent(
        `/app/o/${organizationSlug}/u/${locationSlug}/clientes/${customerId}`,
      )}`,
    );
  }

  const scope = await checkLocationAccess({
    userId: actor.userId,
    organizationSlug,
    locationSlug,
    requiredPermission: "clients:view",
  });

  if (!scope) {
    return (
      <AccessDeniedView
        title="Acesso negado à ficha do cliente"
        description="Seu perfil nesta unidade não possui permissão para consultar ou alterar cadastros de clientes."
      />
    );
  }

  let customer: CustomerDetailDTO | null = null;
  try {
    customer = await getCustomerDetail({
      actor,
      organizationSlug,
      locationSlug,
      customerId,
    });
  } catch (error) {
    if (!isDomainError(error) || error.code !== "NOT_FOUND") {
      throw error;
    }
  }

  if (!customer) {
    return (
      <div className="space-y-4">
        <Link
          href={`/app/o/${scope.organizationSlug}/u/${scope.locationSlug}/clientes`}
          className="inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Voltar para clientes
        </Link>
        <EmptyState
          icon={<ContactRound className="h-5 w-5" aria-hidden="true" />}
          title="Cliente não encontrado neste salão"
          description="O cadastro solicitado não existe ou não pertence a este salão."
          action={
            <Link
              href={`/app/o/${scope.organizationSlug}/u/${scope.locationSlug}/clientes`}
              className={buttonVariants({ variant: "primary", size: "sm" })}
            >
              Ver lista de clientes
            </Link>
          }
        />
      </div>
    );
  }

  const [appointmentHistory, commandHistory, packageBalances, commercialCondition] = await Promise.all([
    listCustomerAppointments({
      actor,
      organizationSlug,
      locationSlug,
      customerProfileId: customer.id,
    }),
    listCustomerCommands({
      actor,
      organizationSlug,
      locationSlug,
      customerProfileId: customer.id,
    }),
    listCustomerPackageBalances({actor,organizationSlug,locationSlug,customerProfileId:customer.id}),
    getPersonCommercialCondition({
      actor,
      organizationSlug,
      locationSlug,
      personId: customer.personId,
    }),
  ]);

  return (
    <div className="space-y-6">
    <CustomerDetailManager
      organizationSlug={scope.organizationSlug}
      locationSlug={scope.locationSlug}
      canManage={scope.permissions.includes("clients:manage")}
      customer={customer}
      appointmentHistory={appointmentHistory}
      commandHistory={commandHistory}
    />
    <PersonCommercialConditionCard
      organizationSlug={scope.organizationSlug}
      locationSlug={scope.locationSlug}
      subjectKind="customer"
      initialCondition={commercialCondition}
    />
    <CustomerPackageBalances balances={packageBalances}/>
    </div>
  );
}

export default function UnitCustomerDetailPage({
  params,
}: {
  params: Promise<{
    organizationSlug: string;
    locationSlug: string;
    customerId: string;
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
            <Skeleton className="h-96" />
          </div>
        </div>
      }
    >
      <CustomerDetailPageContent params={params} />
    </Suspense>
  );
}

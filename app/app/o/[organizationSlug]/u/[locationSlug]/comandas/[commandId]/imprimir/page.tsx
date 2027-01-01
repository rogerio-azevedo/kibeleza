import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { CommandPrintButton } from "@/components/commands/command-print-button";
import { AccessDeniedView } from "@/components/ui/access-denied";
import { Skeleton } from "@/components/ui/skeleton";
import { isDomainError } from "@/lib/errors";
import { formatDateTimePtBr } from "@/lib/format";
import { formatBpsPercentPtBr, formatCurrencyCentsPtBr } from "@/lib/money";
import { getServerSession } from "@/modules/auth/session";
import { checkLocationAccess } from "@/modules/authorization/service";
import {
  COMMAND_ITEM_TYPE_LABELS,
  COMMAND_DISPLAY_STATUS_LABELS,
  getCommandDisplayStatus,
  type CommandDetailDTO,
} from "@/modules/commands/schemas";
import { getCommandDetail } from "@/modules/commands/service";
import { COMMAND_PAYMENT_STATUS_LABELS } from "@/modules/payments/schemas";
import { getCommandPaymentsSummary } from "@/modules/payments/service";

export const instant = false;

export const metadata: Metadata = {
  title: "Conferência interna da comanda",
};

async function CommandPrintContent({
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
        `/app/o/${organizationSlug}/u/${locationSlug}/comandas/${commandId}/imprimir`,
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
        title="Acesso negado"
        description="Você não tem permissão para imprimir esta comanda."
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
      <AccessDeniedView
        title="Comanda não encontrada"
        description="A comanda solicitada não existe nesta unidade."
      />
    );
  }

  const paymentsSummary = await getCommandPaymentsSummary({
    actor,
    organizationSlug,
    locationSlug,
    commandId: command.id,
  });
  const activePayments = paymentsSummary.payments.filter(
    (p) => p.status === "staged" || p.status === "confirmed",
  );

  const backHref = `/app/o/${scope.organizationSlug}/u/${scope.locationSlug}/comandas/${command.id}`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <Link
          href={backHref}
          className="inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Voltar para a comanda
        </Link>
        <CommandPrintButton />
      </div>

      <article className="mx-auto max-w-2xl rounded-[10px] border border-border bg-card p-6 text-foreground shadow-2xs print:max-w-none print:border-0 print:p-0 print:shadow-none space-y-5">
        <header className="border-b border-border pb-4 space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Documento interno de conferência — sem valor fiscal
          </p>
          <h1 className="text-xl font-semibold">
            {command.organizationName} · {command.locationName}
          </h1>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm pt-1">
            <span>
              <strong>Comanda #{command.commandNumber}</strong> · Situação:{" "}
              {COMMAND_DISPLAY_STATUS_LABELS[getCommandDisplayStatus(command)]}
            </span>
            <span className="text-xs text-muted-foreground">
              Aberta em{" "}
              {formatDateTimePtBr(command.openedAt, command.locationTimezone)}
            </span>
          </div>
          <p className="text-sm">
            Cliente: <strong>{command.customerName}</strong>
            {command.customerPhoneDisplay
              ? ` · ${command.customerPhoneDisplay}`
              : ""}
          </p>
          {command.attendantName ? (
            <p className="text-xs text-muted-foreground">
              Atendente: {command.attendantName}
            </p>
          ) : null}
        </header>

        <section className="space-y-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Itens registrados
          </h2>
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted-foreground">
                <th className="py-2 pr-2 font-medium">Item</th>
                <th className="py-2 px-2 font-medium">Profissional</th>
                <th className="py-2 px-2 text-right font-medium">Qtd</th>
                <th className="py-2 px-2 text-right font-medium">Unit.</th>
                <th className="py-2 pl-2 text-right font-medium">Líquido</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70">
              {command.items.map((item) => (
                <tr key={item.id}>
                  <td className="py-2 pr-2">
                    <span className="font-medium">
                      {item.descriptionSnapshot}
                    </span>
                    <span className="block text-[11px] text-muted-foreground">
                      {COMMAND_ITEM_TYPE_LABELS[item.itemType]}
                      {item.discountCents > 0
                        ? ` · Desc. ${formatCurrencyCentsPtBr(item.discountCents)}`
                        : ""}
                      {item.itemType === "service" && !item.servicePerformed
                        ? " · Pendente de realização"
                        : ""}
                    </span>
                  </td>
                  <td className="py-2 px-2 text-xs text-muted-foreground">
                    {item.professionalNameSnapshot ?? "—"}
                  </td>
                  <td className="py-2 px-2 text-right">{item.quantity}</td>
                  <td className="py-2 px-2 text-right">
                    {formatCurrencyCentsPtBr(item.unitPriceCents)}
                  </td>
                  <td className="py-2 pl-2 text-right font-medium">
                    {formatCurrencyCentsPtBr(item.netAmountCents)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="border-t border-border pt-4 space-y-1.5 text-sm">
          <div className="flex justify-between">
            <span className="text-muted-foreground">Subtotal serviços</span>
            <span>{formatCurrencyCentsPtBr(command.subtotalServicesCents)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Subtotal produtos</span>
            <span>{formatCurrencyCentsPtBr(command.subtotalProductsCents)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Gorjetas</span>
            <span>{formatCurrencyCentsPtBr(command.subtotalTipsCents)}</span>
          </div>
          {command.totalDiscountCents > 0 ? (
            <div className="flex justify-between">
              <span className="text-muted-foreground">Total de descontos</span>
              <span>
                − {formatCurrencyCentsPtBr(command.totalDiscountCents)}
              </span>
            </div>
          ) : null}
          <div className="flex justify-between border-t border-border pt-2 text-base font-bold">
            <span>Total líquido</span>
            <span>{formatCurrencyCentsPtBr(command.netTotalCents)}</span>
          </div>
        </section>

        {activePayments.length > 0 ? (
          <section className="border-t border-border pt-4 space-y-2 text-sm">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Pagamentos discriminados (conferência interna)
            </h2>
            <div className="space-y-1.5 text-xs">
              {activePayments.map((pay) => (
                <div
                  key={pay.id}
                  className="flex items-start justify-between gap-2 border-b border-border/50 pb-1.5"
                >
                  <div>
                    <p className="font-medium text-foreground">
                      {pay.methodNameSnapshot}
                      {pay.cardBrand ? ` · ${pay.cardBrand}` : ""}
                      {pay.installmentsCount > 1
                        ? ` · ${pay.installmentsCount}x`
                        : ""}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {COMMAND_PAYMENT_STATUS_LABELS[pay.status]} · Destino:{" "}
                      {pay.destinationLabelSnapshot}
                      {pay.feeBpsSnapshot > 0
                        ? ` · Taxa ${formatBpsPercentPtBr(pay.feeBpsSnapshot)} (${formatCurrencyCentsPtBr(pay.feeAmountCents)})`
                        : ""}
                      {pay.changeCents > 0
                        ? ` · Recebido ${formatCurrencyCentsPtBr(pay.tenderedAmountCents)} · Troco ${formatCurrencyCentsPtBr(pay.changeCents)}`
                        : ""}
                      {pay.dueDate
                        ? ` · Vencimento ${pay.dueDate.split("-").reverse().join("/")}`
                        : ""}
                    </p>
                  </div>
                  <span className="font-semibold text-foreground shrink-0">
                    {formatCurrencyCentsPtBr(pay.appliedAmountCents)}
                  </span>
                </div>
              ))}
              <div className="flex justify-between pt-1">
                <span className="text-muted-foreground">Total lançado</span>
                <span className="font-semibold">
                  {formatCurrencyCentsPtBr(paymentsSummary.totalAppliedCents)}
                </span>
              </div>
              {paymentsSummary.remainingCents > 0 ? (
                <div className="flex justify-between text-warning font-semibold">
                  <span>Saldo restante</span>
                  <span>
                    {formatCurrencyCentsPtBr(paymentsSummary.remainingCents)}
                  </span>
                </div>
              ) : null}
            </div>
          </section>
        ) : null}

        <footer className="border-t border-border pt-3 text-[11px] text-muted-foreground">
          Recibo interno de conferência operacional — não substitui documento
          fiscal (NFC-e / NFS-e).
        </footer>
      </article>
    </div>
  );
}

export default function UnitCommandPrintPage({
  params,
}: {
  params: Promise<{
    organizationSlug: string;
    locationSlug: string;
    commandId: string;
  }>;
}) {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <CommandPrintContent params={params} />
    </Suspense>
  );
}

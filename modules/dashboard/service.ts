import "server-only";
import { resolveActiveOwnProfessional } from "@/modules/professional-portal/service";
import { and, asc, desc, eq, gte, inArray, lt, ne } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb } from "@/db";
import {
  appointments,
  cashSessions,
  commandItems,
  commands,
  commissionEntries,
  customerProfiles,
  persons,
  professionalProfiles,
  receivables,
  services,
  tipPayoutEntries,
} from "@/db/schema";
import { PENDING_PHONE_DISPLAY } from "@/lib/br-format";
import {
  addDaysToIsoDate,
  getTodayIsoInTimeZone,
  zonedDateMinuteToUtc,
} from "@/lib/time-slots";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { requireLocationAccess } from "@/modules/authorization/service";
import type {
  BirthdayCustomerDTO,
  CompletedWithoutCommandDTO,
  DashboardViewMode,
  ExecutiveCommissionsPulseDTO,
  ExecutiveFinancePulseDTO,
  InactiveCustomerDTO,
  NewCustomerBriefDTO,
  OverdueServiceReturnDTO,
  OwnProfessionalPulseDTO,
  PreviousDayOpenCommandDTO,
  TodayAppointmentBriefDTO,
  UnitHomeDashboardDTO,
} from "./schemas";

function isoDateDiffDays(laterIso: string, earlierIso: string): number {
  const [y1, m1, d1] = laterIso.split("-").map(Number);
  const [y2, m2, d2] = earlierIso.split("-").map(Number);
  const t1 = Date.UTC(y1!, m1! - 1, d1!);
  const t2 = Date.UTC(y2!, m2! - 1, d2!);
  return Math.floor((t1 - t2) / 86_400_000);
}

function formatUtcToTimeInTz(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("pt-BR", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
  } catch {
    return date.toISOString().slice(11, 16);
  }
}

function toIsoDateInTz(date: Date, timeZone: string): string {
  return getTodayIsoInTimeZone(timeZone, date);
}

function computeDaysUntilBirthday(
  birthDateIso: string,
  todayIso: string,
): number | null {
  const parts = birthDateIso.split("-");
  if (parts.length !== 3) return null;
  const bMonth = Number(parts[1]);
  const bDay = Number(parts[2]);
  if (!Number.isInteger(bMonth) || !Number.isInteger(bDay)) return null;

  const [tYear, tMonth, tDay] = todayIso.split("-").map(Number);
  const todayUtc = Date.UTC(tYear!, tMonth! - 1, tDay!);

  // Trata 29/02 em anos não bissextos como 28/02 para não perder o parabéns
  const makeTarget = (year: number) => {
    const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const day = bMonth === 2 && bDay === 29 && !isLeap ? 28 : bDay;
    return Date.UTC(year, bMonth - 1, day);
  };

  let target = makeTarget(tYear!);
  if (target < todayUtc) {
    target = makeTarget(tYear! + 1);
  }
  return Math.round((target - todayUtc) / 86_400_000);
}

export async function getUnitHomeDashboard(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
}): Promise<UnitHomeDashboardDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "operations:view",
  });

  const perms = new Set(scope.permissions);
  const canSchedule = perms.has("schedule:manage");
  const canViewSchedule = perms.has("schedule:view");
  const canViewOwnSchedule = perms.has("schedule:view_own");
  const canManageCommands = perms.has("commands:manage");
  const canViewCommands = perms.has("commands:view");
  const canViewClients = perms.has("clients:view");
  const canOperateCash = perms.has("cash:operate") || perms.has("cash:manage");
  const canViewFinance = perms.has("finance:view");
  const canViewAllCommissions = perms.has("commissions:view_all");
  const canViewOwnCommissions = perms.has("commissions:view_own");
  const canManageServices = perms.has("services:manage");

  const viewMode: DashboardViewMode =
    canViewFinance || canViewAllCommissions
      ? "management"
      : canViewSchedule || canViewClients || canViewCommands
        ? "reception"
        : "professional";

  const tz = scope.locationTimezone;
  const now = new Date();
  const todayIso = getTodayIsoInTimeZone(tz, now);
  const startOfTodayUtc = zonedDateMinuteToUtc(todayIso, 0, tz);
  const startOfTomorrowUtc = zonedDateMinuteToUtc(
    addDaysToIsoDate(todayIso, 1),
    0,
    tz,
  );
  const monthStartIso = `${todayIso.slice(0, 7)}-01`;
  const startOfMonthUtc = zonedDateMinuteToUtc(monthStartIso, 0, tz);
  const thirtyDaysAgoUtc = zonedDateMinuteToUtc(
    addDaysToIsoDate(todayIso, -30),
    0,
    tz,
  );
  const tenDaysAgoIso = addDaysToIsoDate(todayIso, -10);
  const next7DaysIso = addDaysToIsoDate(todayIso, 7);
  const aiSuggestionsConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());

  const db = getDb();

  // =========================================================================
  // MODO PROFISSIONAL (estritamente isolado ao próprio dia e próprias comissões)
  // =========================================================================
  if (viewMode === "professional") {
    const ownProf = await resolveActiveOwnProfessional({organizationId:scope.organizationId, locationId:scope.locationId,userId:params.actor.userId,db});

    let todayAppts: TodayAppointmentBriefDTO[] = [];
    let ownCommDue: number | null = null;
    let ownCommForecast: number | null = null;
    let ownTipsDue: number | null = null;

    if (ownProf && canViewOwnSchedule) {
      const consumerProf = alias(professionalProfiles, "consumer_prof");
      const rows = await db
        .select({
          id: appointments.id,
          appointmentKind: appointments.appointmentKind,
          customerProfileId: appointments.customerProfileId,
          customerName: persons.fullName,
          consumerProfName: consumerProf.displayName,
          customerPhone: persons.phoneRaw,
          serviceName: appointments.serviceNameSnapshot,
          startsAt: appointments.startsAt,
          status: appointments.status,
        })
        .from(appointments)
        .leftJoin(
          customerProfiles,
          and(
            eq(customerProfiles.organizationId, appointments.organizationId),
            eq(customerProfiles.id, appointments.customerProfileId),
          ),
        )
        .leftJoin(
          persons,
          and(
            eq(persons.organizationId, customerProfiles.organizationId),
            eq(persons.id, customerProfiles.personId),
          ),
        )
        .leftJoin(
          consumerProf,
          and(
            eq(consumerProf.organizationId, appointments.organizationId),
            eq(consumerProf.id, appointments.consumerProfessionalProfileId),
          ),
        )
        .where(
          and(
            eq(appointments.organizationId, scope.organizationId),
            eq(appointments.locationId, scope.locationId),
            eq(appointments.professionalProfileId, ownProf.id),
            gte(appointments.startsAt, startOfTodayUtc),
            lt(appointments.startsAt, startOfTomorrowUtc),
            inArray(appointments.status, [
              "scheduled",
              "confirmed",
              "completed",
            ]),
          ),
        )
        .orderBy(asc(appointments.startsAt));

      todayAppts = rows.map((r) => ({
        appointmentId: r.id,
        customerProfileId: r.customerProfileId ?? "",
        customerName:
          r.appointmentKind === "professional_consumption"
            ? `${r.consumerProfName ?? "Profissional"} (Consumo prof.)`
            : (r.customerName ?? "Cliente"),
        customerPhone:
          r.appointmentKind === "customer" && canViewClients
            ? (r.customerPhone ?? PENDING_PHONE_DISPLAY)
            : "",
        serviceName: r.serviceName,
        professionalName: ownProf.displayName,
        startTimeLabel: formatUtcToTimeInTz(r.startsAt, tz),
        status: r.status as "scheduled" | "confirmed" | "completed",
        hasOpenCommand: false,
      }));
    }

    if (ownProf && canViewOwnCommissions) {
      const [commRows, tipRows] = await Promise.all([
        db
          .select({
            status: commissionEntries.status,
            dueCents: commissionEntries.dueCents,
            forecastCents: commissionEntries.forecastCents,
            payoutId: commissionEntries.payoutId,
          })
          .from(commissionEntries)
          .where(
            and(
              eq(commissionEntries.organizationId, scope.organizationId),
              eq(commissionEntries.locationId, scope.locationId),
              eq(commissionEntries.professionalProfileId, ownProf.id),
            ),
          ),
        db
          .select({
            amountCents: tipPayoutEntries.amountCents,
            status: tipPayoutEntries.status,
            entryKind: tipPayoutEntries.entryKind,
            payoutId: tipPayoutEntries.payoutId,
          })
          .from(tipPayoutEntries)
          .where(
            and(
              eq(tipPayoutEntries.organizationId, scope.organizationId),
              eq(tipPayoutEntries.locationId, scope.locationId),
              eq(tipPayoutEntries.professionalProfileId, ownProf.id),
            ),
          ),
      ]);

      ownCommDue = 0;
      ownCommForecast = 0;
      for (const c of commRows) {
        if (
          c.status !== "settled" &&
          c.status !== "reversed" &&
          c.status !== "legacy_pending_reconciliation"
        ) {
          ownCommForecast += c.forecastCents;
          if (c.payoutId === null) ownCommDue += c.dueCents;
        }
      }
      ownTipsDue = 0;
      for (const t of tipRows) {
        if (
          t.entryKind === "original" &&
          t.status === "due" &&
          t.payoutId === null
        ) {
          ownTipsDue += t.amountCents;
        }
      }
    }

    const profDay: OwnProfessionalPulseDTO = {
      professionalProfileId: ownProf?.id ?? null,
      displayName: ownProf?.displayName ?? null,
      todayAppointments: todayAppts,
      ownCommissionsDueCents: ownCommDue,
      ownCommissionsForecastCents: ownCommForecast,
      ownTipsDueCents: ownTipsDue,
    };

    return {
      viewMode: "professional",
      todayIso,
      locationName: scope.locationName,
      organizationName: scope.organizationName,
      locationTimezone: tz,
      aiSuggestionsConfigured: false,
      capabilities: {
        canSchedule,
        canManageCommands,
        canViewClients,
        canOperateCash,
        canViewFinance,
        canViewAllCommissions,
        canViewOwnCommissions,
        canManageServices,
      },
      alerts: {
        previousDayOpenCommands: [],
        completedTodayWithoutCommand: [],
        todayPendingConfirmationsCount: todayAppts.filter(
          (a) => a.status === "scheduled",
        ).length,
        cashSession: { checked: false, isOpen: false, openedAtIso: null },
      },
      pulse: {
        appointmentsTodayTotal: todayAppts.length,
        appointmentsTodayConfirmed: todayAppts.filter(
          (a) => a.status === "confirmed",
        ).length,
        appointmentsTodayPending: todayAppts.filter(
          (a) => a.status === "scheduled",
        ).length,
        appointmentsTodayCompleted: todayAppts.filter(
          (a) => a.status === "completed",
        ).length,
        openCommandsTodayCount: 0,
        openCommandsTodayTotalCents: 0,
        totalActiveCustomersCount: 0,
        newCustomersLast10DaysCount: 0,
        opportunitiesTodayCount: 0,
        potentialReturnRevenueCents: 0,
      },
      todaySchedule: todayAppts,
      birthdaysToday: [],
      birthdaysNext7Days: [],
      overdueReturns: [],
      overdueReturnsTotalCount: 0,
      hasServicesWithReturnConfigured: false,
      reactivation: {
        days30Count: 0,
        days60Count: 0,
        days90PlusCount: 0,
        days30: [],
        days60: [],
        days90Plus: [],
      },
      newCustomersLast10Days: [],
      executiveFinance: null,
      executiveCommissions: null,
      professionalDay: profDay,
    };
  }

  // =========================================================================
  // MODO RECEPÇÃO / GESTÃO ("ALÔ, TEM DINHEIRO AQUI!")
  // =========================================================================
  const dashConsumerProf = alias(professionalProfiles, "dash_consumer_prof");
  const [
    openCommandsRows,
    todayApptsRows,
    linkedTodayApptRows,
    activeCashRow,
    activeCustomersRows,
    servicesWithReturnRows,
    historicalCompletedAppts,
    historicalClosedServiceItems,
    upcomingApptsRows,
  ] = await Promise.all([
    // 1) Comandas abertas/prontas nesta unidade (para alertar dias anteriores + pulso de hoje)
    canViewCommands
      ? db
          .select({
            id: commands.id,
            commandNumber: commands.commandNumber,
            customerProfileId: commands.customerProfileId,
            customerName: persons.fullName,
            openedAt: commands.openedAt,
            status: commands.status,
            netTotalCents: commands.netTotalCents,
          })
          .from(commands)
          .innerJoin(
            customerProfiles,
            and(
              eq(customerProfiles.organizationId, commands.organizationId),
              eq(customerProfiles.id, commands.customerProfileId),
            ),
          )
          .innerJoin(
            persons,
            and(
              eq(persons.organizationId, customerProfiles.organizationId),
              eq(persons.id, customerProfiles.personId),
            ),
          )
          .where(
            and(
              eq(commands.organizationId, scope.organizationId),
              eq(commands.locationId, scope.locationId),
              eq(commands.commandKind, "customer"),
              inArray(commands.status, ["open", "ready_for_payment"]),
            ),
          )
          .orderBy(asc(commands.openedAt))
      : Promise.resolve([]),

    // 2) Agenda de hoje nesta unidade
    canViewSchedule
      ? db
          .select({
            id: appointments.id,
            appointmentKind: appointments.appointmentKind,
            customerProfileId: appointments.customerProfileId,
            customerName: persons.fullName,
            consumerProfName: dashConsumerProf.displayName,
            customerPhone: persons.phoneRaw,
            serviceName: appointments.serviceNameSnapshot,
            professionalName: professionalProfiles.displayName,
            startsAt: appointments.startsAt,
            status: appointments.status,
            priceCents: appointments.priceCentsSnapshot,
          })
          .from(appointments)
          .leftJoin(
            customerProfiles,
            and(
              eq(customerProfiles.organizationId, appointments.organizationId),
              eq(customerProfiles.id, appointments.customerProfileId),
            ),
          )
          .leftJoin(
            persons,
            and(
              eq(persons.organizationId, customerProfiles.organizationId),
              eq(persons.id, customerProfiles.personId),
            ),
          )
          .leftJoin(
            dashConsumerProf,
            and(
              eq(dashConsumerProf.organizationId, appointments.organizationId),
              eq(dashConsumerProf.id, appointments.consumerProfessionalProfileId),
            ),
          )
          .innerJoin(
            professionalProfiles,
            and(
              eq(
                professionalProfiles.organizationId,
                appointments.organizationId,
              ),
              eq(professionalProfiles.id, appointments.professionalProfileId),
            ),
          )
          .where(
            and(
              eq(appointments.organizationId, scope.organizationId),
              eq(appointments.locationId, scope.locationId),
              gte(appointments.startsAt, startOfTodayUtc),
              lt(appointments.startsAt, startOfTomorrowUtc),
              inArray(appointments.status, [
                "scheduled",
                "confirmed",
                "completed",
              ]),
            ),
          )
          .orderBy(asc(appointments.startsAt))
      : Promise.resolve([]),

    // 3) Agendamentos já vinculados a alguma comanda ativa (para detectar concluídos sem comanda)
    canViewCommands && canViewSchedule
      ? db
          .select({ appointmentId: commandItems.appointmentId })
          .from(commandItems)
          .where(
            and(
              eq(commandItems.organizationId, scope.organizationId),
              eq(commandItems.locationId, scope.locationId),
              eq(commandItems.appointmentLinkActive, true),
            ),
          )
      : Promise.resolve([]),

    // 4) Status do turno de caixa aberto hoje nesta unidade
    canOperateCash || canViewFinance
      ? db
          .select({
            id: cashSessions.id,
            openedAt: cashSessions.openedAt,
          })
          .from(cashSessions)
          .where(
            and(
              eq(cashSessions.organizationId, scope.organizationId),
              eq(cashSessions.locationId, scope.locationId),
              eq(cashSessions.status, "open"),
            ),
          )
          .limit(1)
      : Promise.resolve([]),

    // 5) Base ativa de clientes do salão (aniversariantes, novos 10d, total e reativação)
    canViewClients
      ? db
          .select({
            customerProfileId: customerProfiles.id,
            fullName: persons.fullName,
            phoneRaw: persons.phoneRaw,
            phoneE164: persons.phoneE164,
            contactStatus: persons.contactStatus,
            birthDate: persons.birthDate,
            acquisitionOrigin: customerProfiles.acquisitionOrigin,
            createdAt: customerProfiles.createdAt,
          })
          .from(customerProfiles)
          .innerJoin(
            persons,
            and(
              eq(persons.organizationId, customerProfiles.organizationId),
              eq(persons.id, customerProfiles.personId),
            ),
          )
          .where(
            and(
              eq(customerProfiles.organizationId, scope.organizationId),
              eq(customerProfiles.status, "active"),
              eq(persons.status, "active"),
            ),
          )
      : Promise.resolve([]),

    // 6) Serviços ativos com sugestão de retorno configurada
    canViewClients
      ? db
          .select({
            id: services.id,
            name: services.name,
            priceCents: services.priceCents,
            suggestedReturnDays: services.suggestedReturnDays,
          })
          .from(services)
          .where(
            and(
              eq(services.organizationId, scope.organizationId),
              eq(services.status, "active"),
            ),
          )
      : Promise.resolve([]),

    // 7) Histórico de agendamentos concluídos da organização (para último retorno & manutenção)
    canViewClients
      ? db
          .select({
            customerProfileId: appointments.customerProfileId,
            serviceId: appointments.serviceId,
            serviceName: appointments.serviceNameSnapshot,
            professionalName: professionalProfiles.displayName,
            startsAt: appointments.startsAt,
          })
          .from(appointments)
          .leftJoin(
            professionalProfiles,
            and(
              eq(
                professionalProfiles.organizationId,
                appointments.organizationId,
              ),
              eq(professionalProfiles.id, appointments.professionalProfileId),
            ),
          )
          .where(
            and(
              eq(appointments.organizationId, scope.organizationId),
              eq(appointments.appointmentKind, "customer"),
              eq(appointments.status, "completed"),
            ),
          )
          .orderBy(desc(appointments.startsAt))
          .limit(3000)
      : Promise.resolve([]),

    // 8) Histórico de serviços realizados em comandas encerradas (não estornadas)
    canViewClients
      ? db
          .select({
            customerProfileId: commands.customerProfileId,
            serviceId: commandItems.serviceId,
            serviceName: commandItems.descriptionSnapshot,
            professionalName: commandItems.professionalNameSnapshot,
            closedAt: commands.closedAt,
          })
          .from(commandItems)
          .innerJoin(
            commands,
            and(
              eq(commands.organizationId, commandItems.organizationId),
              eq(commands.id, commandItems.commandId),
            ),
          )
          .where(
            and(
              eq(commandItems.organizationId, scope.organizationId),
              eq(commandItems.itemType, "service"),
              eq(commandItems.status, "active"),
              eq(commandItems.servicePerformed, true),
              eq(commands.commandKind, "customer"),
              eq(commands.status, "closed"),
              ne(commands.financialStatus, "refunded"),
            ),
          )
          .orderBy(desc(commands.closedAt))
          .limit(3000)
      : Promise.resolve([]),

    // 9) Agendamentos futuros (hoje em diante) para NÃO cobrar retorno de quem já agendou!
    canViewClients
      ? db
          .select({
            customerProfileId: appointments.customerProfileId,
            serviceId: appointments.serviceId,
          })
          .from(appointments)
          .where(
            and(
              eq(appointments.organizationId, scope.organizationId),
              eq(appointments.appointmentKind, "customer"),
              gte(appointments.startsAt, startOfTodayUtc),
              inArray(appointments.status, ["scheduled", "confirmed"]),
            ),
          )
      : Promise.resolve([]),
  ]);

  // Processa alertas de comandas de dias anteriores e hoje
  const previousDayOpenCommands: PreviousDayOpenCommandDTO[] = [];
  let openCommandsTodayCount = 0;
  let openCommandsTodayTotalCents = 0;

  for (const c of openCommandsRows) {
    if (!c.customerProfileId) continue;
    const openedDateIso = toIsoDateInTz(c.openedAt, tz);
    if (c.openedAt < startOfTodayUtc) {
      if (c.openedAt >= thirtyDaysAgoUtc) {
        previousDayOpenCommands.push({
          commandId: c.id,
          commandNumber: c.commandNumber,
          customerProfileId: c.customerProfileId,
          customerName: c.customerName,
          openedDateIso,
          daysOpen: Math.max(1, isoDateDiffDays(todayIso, openedDateIso)),
          status: c.status as "open" | "ready_for_payment",
          netTotalCents: c.netTotalCents,
        });
      }
    } else {
      openCommandsTodayCount += 1;
      openCommandsTodayTotalCents += c.netTotalCents;
    }
  }

  // Processa agenda de hoje + atendimentos concluídos ainda sem comanda
  const linkedApptSet = new Set<string>(
    linkedTodayApptRows
      .map((r) => r.appointmentId)
      .filter((id): id is string => Boolean(id)),
  );

  const completedTodayWithoutCommand: CompletedWithoutCommandDTO[] = [];
  const todaySchedule: TodayAppointmentBriefDTO[] = [];
  let appointmentsTodayConfirmed = 0;
  let appointmentsTodayPending = 0;
  let appointmentsTodayCompleted = 0;

  for (const a of todayApptsRows) {
    const hasCmd = linkedApptSet.has(a.id);
    const resolvedName =
      a.appointmentKind === "professional_consumption"
        ? `${a.consumerProfName ?? "Profissional"} (Consumo prof.)`
        : (a.customerName ?? "Cliente");
    if (a.status === "confirmed") appointmentsTodayConfirmed += 1;
    else if (a.status === "scheduled") appointmentsTodayPending += 1;
    else if (a.status === "completed") {
      appointmentsTodayCompleted += 1;
      if (!hasCmd && a.customerProfileId) {
        completedTodayWithoutCommand.push({
          appointmentId: a.id,
          customerProfileId: a.customerProfileId,
          customerName: resolvedName,
          serviceName: a.serviceName,
          professionalName: a.professionalName,
          startTimeLabel: formatUtcToTimeInTz(a.startsAt, tz),
          priceCents: a.priceCents,
        });
      }
    }

    todaySchedule.push({
      appointmentId: a.id,
      customerProfileId: a.customerProfileId ?? "",
      customerName: resolvedName,
      customerPhone:
        a.appointmentKind === "customer"
          ? (a.customerPhone ?? PENDING_PHONE_DISPLAY)
          : "",
      serviceName: a.serviceName,
      professionalName: a.professionalName,
      startTimeLabel: formatUtcToTimeInTz(a.startsAt, tz),
      status: a.status as "scheduled" | "confirmed" | "completed",
      hasOpenCommand: hasCmd,
    });
  }

  // Índices de visitas por cliente e por (cliente + serviço)
  const upcomingCustomerSet = new Set<string>();
  const upcomingCustomerServiceSet = new Set<string>();
  for (const u of upcomingApptsRows) {
    if (!u.customerProfileId) continue;
    upcomingCustomerSet.add(u.customerProfileId);
    upcomingCustomerServiceSet.add(`${u.customerProfileId}:${u.serviceId}`);
  }

  const lastVisitByCustomer = new Map<
    string,
    { dateIso: string; serviceName: string | null }
  >();
  const visitDatesByCustomer = new Map<string, Set<string>>();
  const lastVisitByCustomerService = new Map<
    string,
    { dateIso: string; professionalName: string | null }
  >();

  const registerVisit = (
    customerProfileId: string,
    serviceId: string | null,
    serviceName: string | null,
    professionalName: string | null,
    dateIso: string,
  ) => {
    let dateSet = visitDatesByCustomer.get(customerProfileId);
    if (!dateSet) {
      dateSet = new Set<string>();
      visitDatesByCustomer.set(customerProfileId, dateSet);
    }
    dateSet.add(dateIso);

    const prev = lastVisitByCustomer.get(customerProfileId);
    if (!prev || dateIso > prev.dateIso) {
      lastVisitByCustomer.set(customerProfileId, { dateIso, serviceName });
    }
    if (serviceId) {
      const key = `${customerProfileId}:${serviceId}`;
      const prevSvc = lastVisitByCustomerService.get(key);
      if (!prevSvc || dateIso > prevSvc.dateIso) {
        lastVisitByCustomerService.set(key, { dateIso, professionalName });
      }
    }
  };

  for (const h of historicalCompletedAppts) {
    if (!h.customerProfileId) continue;
    registerVisit(
      h.customerProfileId,
      h.serviceId,
      h.serviceName,
      h.professionalName ?? null,
      toIsoDateInTz(h.startsAt, tz),
    );
  }
  for (const h of historicalClosedServiceItems) {
    if (!h.closedAt || !h.customerProfileId) continue;
    registerVisit(
      h.customerProfileId,
      h.serviceId,
      h.serviceName,
      h.professionalName ?? null,
      toIsoDateInTz(h.closedAt, tz),
    );
  }

  // Aniversariantes, Novos clientes (10 dias) e Reativação (30 / 60 / 90+ dias)
  const customerById = new Map(
    activeCustomersRows.map((c) => [c.customerProfileId, c]),
  );

  const birthdaysToday: BirthdayCustomerDTO[] = [];
  const birthdaysNext7Days: BirthdayCustomerDTO[] = [];
  const newCustomersLast10Days: NewCustomerBriefDTO[] = [];
  const days30All: InactiveCustomerDTO[] = [];
  const days60All: InactiveCustomerDTO[] = [];
  const days90PlusAll: InactiveCustomerDTO[] = [];

  for (const c of activeCustomersRows) {
    // Impede contato automático / sugestões de WhatsApp enquanto o celular estiver pendente de correção
    if (c.contactStatus !== "valid" || !c.phoneE164 || !c.phoneRaw) {
      continue;
    }

    const lastVisit = lastVisitByCustomer.get(c.customerProfileId);
    const totalVisits = visitDatesByCustomer.get(c.customerProfileId)?.size ?? 0;
    const daysSinceLastVisit = lastVisit
      ? Math.max(0, isoDateDiffDays(todayIso, lastVisit.dateIso))
      : null;

    // Aniversariantes
    if (c.birthDate) {
      const daysUntil = computeDaysUntilBirthday(c.birthDate, todayIso);
      if (daysUntil !== null && daysUntil >= 0 && daysUntil <= 7) {
        const [, mm, dd] = c.birthDate.split("-");
        const dto: BirthdayCustomerDTO = {
          customerProfileId: c.customerProfileId,
          fullName: c.fullName,
          phoneDisplay: c.phoneRaw,
          phoneE164: c.phoneE164,
          dayMonthLabel: `${dd}/${mm}`,
          daysUntil,
          lastVisitDateIso: lastVisit?.dateIso ?? null,
          daysSinceLastVisit,
          totalVisits,
          lastServiceName: lastVisit?.serviceName ?? null,
        };
        if (daysUntil === 0) birthdaysToday.push(dto);
        else birthdaysNext7Days.push(dto);
      }
    }

    // Novos clientes nos últimos 10 dias
    const createdIso = toIsoDateInTz(c.createdAt, tz);
    if (createdIso >= tenDaysAgoIso) {
      newCustomersLast10Days.push({
        customerProfileId: c.customerProfileId,
        fullName: c.fullName,
        phoneDisplay: c.phoneRaw,
        phoneE164: c.phoneE164,
        createdDateIso: createdIso,
        daysAgo: Math.max(0, isoDateDiffDays(todayIso, createdIso)),
        acquisitionOrigin: c.acquisitionOrigin ?? null,
        totalVisits,
        lastServiceName: lastVisit?.serviceName ?? null,
      });
    }

    // Radar de reativação (exclui clientes que já têm agendamento futuro!)
    if (lastVisit && !upcomingCustomerSet.has(c.customerProfileId)) {
      const daysSince = isoDateDiffDays(todayIso, lastVisit.dateIso);
      if (daysSince >= 30) {
        const row: InactiveCustomerDTO = {
          customerProfileId: c.customerProfileId,
          fullName: c.fullName,
          phoneDisplay: c.phoneRaw,
          phoneE164: c.phoneE164,
          lastVisitDateIso: lastVisit.dateIso,
          daysSince,
          lastServiceName: lastVisit.serviceName,
          totalVisits,
        };
        if (daysSince < 60) days30All.push(row);
        else if (daysSince < 90) days60All.push(row);
        else days90PlusAll.push(row);
      }
    }
  }

  birthdaysToday.sort((a, b) => a.fullName.localeCompare(b.fullName, "pt-BR"));
  birthdaysNext7Days.sort(
    (a, b) =>
      a.daysUntil - b.daysUntil ||
      a.fullName.localeCompare(b.fullName, "pt-BR"),
  );
  newCustomersLast10Days.sort(
    (a, b) =>
      a.daysAgo - b.daysAgo || a.fullName.localeCompare(b.fullName, "pt-BR"),
  );
  days30All.sort((a, b) => b.daysSince - a.daysSince);
  days60All.sort((a, b) => b.daysSince - a.daysSince);
  days90PlusAll.sort((a, b) => b.daysSince - a.daysSince);

  // Retornos / manutenções vencidas por serviço (`suggestedReturnDays`)
  const configuredServices = servicesWithReturnRows.filter(
    (s) => s.suggestedReturnDays !== null && s.suggestedReturnDays >= 1,
  );
  const serviceMap = new Map(configuredServices.map((s) => [s.id, s]));

  const overdueReturnsAll: OverdueServiceReturnDTO[] = [];
  for (const [key, visit] of lastVisitByCustomerService.entries()) {
    const [customerProfileId, serviceId] = key.split(":");
    if (!customerProfileId || !serviceId) continue;
    const svc = serviceMap.get(serviceId);
    if (!svc || svc.suggestedReturnDays === null) continue;
    const customer = customerById.get(customerProfileId);
    if (
      !customer ||
      customer.contactStatus !== "valid" ||
      !customer.phoneE164 ||
      !customer.phoneRaw
    ) {
      continue;
    }
    // Se já tem agendamento futuro para este serviço, não incomoda!
    if (upcomingCustomerServiceSet.has(key)) continue;

    const daysSince = isoDateDiffDays(todayIso, visit.dateIso);
    const daysOverdue = daysSince - svc.suggestedReturnDays;
    // Mostra vencendo nos próximos 2 dias ou já vencidos (até 180 dias para manter relevância comercial)
    if (daysOverdue >= -2 && daysSince <= 180) {
      overdueReturnsAll.push({
        customerProfileId,
        customerName: customer.fullName,
        phoneDisplay: customer.phoneRaw,
        phoneE164: customer.phoneE164,
        serviceId: svc.id,
        serviceName: svc.name,
        suggestedReturnDays: svc.suggestedReturnDays,
        lastVisitDateIso: visit.dateIso,
        daysSince,
        daysOverdue,
        estimatedPriceCents: svc.priceCents,
        lastProfessionalName: visit.professionalName,
        totalVisits: visitDatesByCustomer.get(customerProfileId)?.size ?? 1,
      });
    }
  }

  // Prioriza quem venceu mais recentemente (ou vence hoje) — maior taxa de conversão!
  overdueReturnsAll.sort((a, b) => {
    const aIsDue = a.daysOverdue >= 0 ? 0 : 1;
    const bIsDue = b.daysOverdue >= 0 ? 0 : 1;
    if (aIsDue !== bIsDue) return aIsDue - bIsDue;
    return Math.abs(a.daysOverdue) - Math.abs(b.daysOverdue);
  });

  const potentialReturnRevenueCents = overdueReturnsAll.reduce(
    (acc, item) => acc + (item.estimatedPriceCents ?? 0),
    0,
  );

  // =========================================================================
  // FAIXA EXECUTIVA (ESTRITAMENTE BLOQUEADA PARA RECEPÇÃO!)
  // =========================================================================
  let executiveFinance: ExecutiveFinancePulseDTO | null = null;
  if (canViewFinance) {
    const [monthClosedCmds, openRecs] = await Promise.all([
      db
        .select({
          closedAt: commands.closedAt,
          netTotalCents: commands.netTotalCents,
          subtotalTipsCents: commands.subtotalTipsCents,
        })
        .from(commands)
        .where(
          and(
            eq(commands.organizationId, scope.organizationId),
            eq(commands.locationId, scope.locationId),
            eq(commands.commandKind, "customer"),
            eq(commands.status, "closed"),
            ne(commands.financialStatus, "refunded"),
            gte(commands.closedAt, startOfMonthUtc),
          ),
        ),
      db
        .select({
          netCents: receivables.netCents,
          settledCents: receivables.settledCents,
          dueDate: receivables.dueDate,
        })
        .from(receivables)
        .where(
          and(
            eq(receivables.organizationId, scope.organizationId),
            eq(receivables.locationId, scope.locationId),
            inArray(receivables.status, ["open", "partially_settled"]),
          ),
        ),
    ]);

    let todayNetSalesCents = 0;
    let monthNetSalesCents = 0;
    for (const c of monthClosedCmds) {
      const sales = Math.max(0, c.netTotalCents - c.subtotalTipsCents);
      monthNetSalesCents += sales;
      if (c.closedAt && c.closedAt >= startOfTodayUtc) {
        todayNetSalesCents += sales;
      }
    }

    let openReceivablesNetCents = 0;
    let receivablesDueNext7DaysCents = 0;
    for (const r of openRecs) {
      const open = Math.max(0, r.netCents - r.settledCents);
      openReceivablesNetCents += open;
      if (r.dueDate <= next7DaysIso) {
        receivablesDueNext7DaysCents += open;
      }
    }

    executiveFinance = {
      todayNetSalesCents,
      monthNetSalesCents,
      openReceivablesNetCents,
      receivablesDueNext7DaysCents,
    };
  }

  let executiveCommissions: ExecutiveCommissionsPulseDTO | null = null;
  if (canViewAllCommissions) {
    const [commRows, tipRows] = await Promise.all([
      db
        .select({
          status: commissionEntries.status,
          dueCents: commissionEntries.dueCents,
          forecastCents: commissionEntries.forecastCents,
          payoutId: commissionEntries.payoutId,
        })
        .from(commissionEntries)
        .where(
          and(
            eq(commissionEntries.organizationId, scope.organizationId),
            eq(commissionEntries.locationId, scope.locationId),
            inArray(commissionEntries.status, ["forecast", "due", "adjusted"]),
          ),
        ),
      db
        .select({
          amountCents: tipPayoutEntries.amountCents,
        })
        .from(tipPayoutEntries)
        .where(
          and(
            eq(tipPayoutEntries.organizationId, scope.organizationId),
            eq(tipPayoutEntries.locationId, scope.locationId),
            eq(tipPayoutEntries.entryKind, "original"),
            eq(tipPayoutEntries.status, "due"),
          ),
        ),
    ]);

    let commissionsDuePendingCents = 0;
    let commissionsForecastCents = 0;
    for (const c of commRows) {
      commissionsForecastCents += c.forecastCents;
      if (c.payoutId === null) {
        commissionsDuePendingCents += c.dueCents;
      }
    }
    const tipsDuePendingCents = tipRows.reduce(
      (acc, t) => acc + Math.max(0, t.amountCents),
      0,
    );

    executiveCommissions = {
      commissionsDuePendingCents,
      commissionsForecastCents,
      tipsDuePendingCents,
    };
  }

  return {
    viewMode,
    todayIso,
    locationName: scope.locationName,
    organizationName: scope.organizationName,
    locationTimezone: tz,
    aiSuggestionsConfigured,
    capabilities: {
      canSchedule,
      canManageCommands,
      canViewClients,
      canOperateCash,
      canViewFinance,
      canViewAllCommissions,
      canViewOwnCommissions,
      canManageServices,
    },
    alerts: {
      previousDayOpenCommands,
      completedTodayWithoutCommand,
      todayPendingConfirmationsCount: appointmentsTodayPending,
      cashSession: {
        checked: canOperateCash || canViewFinance,
        isOpen: activeCashRow.length > 0,
        openedAtIso: activeCashRow[0]?.openedAt.toISOString() ?? null,
      },
    },
    pulse: {
      appointmentsTodayTotal: todaySchedule.length,
      appointmentsTodayConfirmed,
      appointmentsTodayPending,
      appointmentsTodayCompleted,
      openCommandsTodayCount,
      openCommandsTodayTotalCents,
      totalActiveCustomersCount: activeCustomersRows.length,
      newCustomersLast10DaysCount: newCustomersLast10Days.length,
      opportunitiesTodayCount:
        birthdaysToday.length + overdueReturnsAll.length,
      potentialReturnRevenueCents,
    },
    todaySchedule: todaySchedule.slice(0, 12),
    birthdaysToday,
    birthdaysNext7Days: birthdaysNext7Days.slice(0, 15),
    overdueReturns: overdueReturnsAll.slice(0, 25),
    overdueReturnsTotalCount: overdueReturnsAll.length,
    hasServicesWithReturnConfigured: configuredServices.length > 0,
    reactivation: {
      days30Count: days30All.length,
      days60Count: days60All.length,
      days90PlusCount: days90PlusAll.length,
      days30: days30All.slice(0, 25),
      days60: days60All.slice(0, 25),
      days90Plus: days90PlusAll.slice(0, 25),
    },
    newCustomersLast10Days: newCustomersLast10Days.slice(0, 20),
    executiveFinance,
    executiveCommissions,
    professionalDay: null,
  };
}

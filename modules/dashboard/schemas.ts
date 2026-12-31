export type DashboardViewMode = "management" | "reception" | "professional";

export type MessageOccasion =
  | "birthday"
  | "overdue_return"
  | "reactivation"
  | "welcome";

export type MessageTone = "warm" | "miss_you" | "special_invite" | "direct";

export type PreviousDayOpenCommandDTO = {
  commandId: string;
  commandNumber: number;
  customerProfileId: string;
  customerName: string;
  openedDateIso: string;
  daysOpen: number;
  status: "open" | "ready_for_payment";
  netTotalCents: number;
};

export type CompletedWithoutCommandDTO = {
  appointmentId: string;
  customerProfileId: string;
  customerName: string;
  serviceName: string;
  professionalName: string;
  startTimeLabel: string;
  priceCents: number | null;
};

export type TodayAppointmentBriefDTO = {
  appointmentId: string;
  customerProfileId: string;
  customerName: string;
  customerPhone: string;
  serviceName: string;
  professionalName: string;
  startTimeLabel: string;
  status: "scheduled" | "confirmed" | "completed";
  hasOpenCommand: boolean;
};

export type BirthdayCustomerDTO = {
  customerProfileId: string;
  fullName: string;
  phoneDisplay: string;
  phoneE164: string;
  dayMonthLabel: string;
  daysUntil: number;
  lastVisitDateIso: string | null;
  daysSinceLastVisit: number | null;
  totalVisits: number;
  lastServiceName: string | null;
};

export type OverdueServiceReturnDTO = {
  customerProfileId: string;
  customerName: string;
  phoneDisplay: string;
  phoneE164: string;
  serviceId: string;
  serviceName: string;
  suggestedReturnDays: number;
  lastVisitDateIso: string;
  daysSince: number;
  daysOverdue: number; // <0 vence em breve, 0 vence hoje, >0 vencido há X dias
  estimatedPriceCents: number | null;
  lastProfessionalName: string | null;
  totalVisits: number;
};

export type InactiveCustomerDTO = {
  customerProfileId: string;
  fullName: string;
  phoneDisplay: string;
  phoneE164: string;
  lastVisitDateIso: string;
  daysSince: number;
  lastServiceName: string | null;
  totalVisits: number;
};

export type NewCustomerBriefDTO = {
  customerProfileId: string;
  fullName: string;
  phoneDisplay: string;
  phoneE164: string;
  createdDateIso: string;
  daysAgo: number;
  acquisitionOrigin: string | null;
  totalVisits: number;
  lastServiceName: string | null;
};

export type ExecutiveFinancePulseDTO = {
  todayNetSalesCents: number;
  monthNetSalesCents: number;
  openReceivablesNetCents: number;
  receivablesDueNext7DaysCents: number;
};

export type ExecutiveCommissionsPulseDTO = {
  commissionsDuePendingCents: number;
  commissionsForecastCents: number;
  tipsDuePendingCents: number;
};

export type OwnProfessionalPulseDTO = {
  professionalProfileId: string | null;
  displayName: string | null;
  todayAppointments: TodayAppointmentBriefDTO[];
  ownCommissionsDueCents: number | null;
  ownCommissionsForecastCents: number | null;
  ownTipsDueCents: number | null;
};

export type UnitHomeDashboardDTO = {
  viewMode: DashboardViewMode;
  todayIso: string;
  locationName: string;
  organizationName: string;
  locationTimezone: string;
  aiSuggestionsConfigured: boolean;
  capabilities: {
    canSchedule: boolean;
    canManageCommands: boolean;
    canViewClients: boolean;
    canOperateCash: boolean;
    canViewFinance: boolean;
    canViewAllCommissions: boolean;
    canViewOwnCommissions: boolean;
    canManageServices: boolean;
  };
  alerts: {
    previousDayOpenCommands: PreviousDayOpenCommandDTO[];
    completedTodayWithoutCommand: CompletedWithoutCommandDTO[];
    todayPendingConfirmationsCount: number;
    cashSession: {
      checked: boolean;
      isOpen: boolean;
      openedAtIso: string | null;
    };
  };
  pulse: {
    appointmentsTodayTotal: number;
    appointmentsTodayConfirmed: number;
    appointmentsTodayPending: number;
    appointmentsTodayCompleted: number;
    openCommandsTodayCount: number;
    openCommandsTodayTotalCents: number;
    totalActiveCustomersCount: number;
    newCustomersLast10DaysCount: number;
    opportunitiesTodayCount: number;
    potentialReturnRevenueCents: number;
  };
  todaySchedule: TodayAppointmentBriefDTO[];
  birthdaysToday: BirthdayCustomerDTO[];
  birthdaysNext7Days: BirthdayCustomerDTO[];
  overdueReturns: OverdueServiceReturnDTO[];
  overdueReturnsTotalCount: number;
  hasServicesWithReturnConfigured: boolean;
  reactivation: {
    days30Count: number;
    days60Count: number;
    days90PlusCount: number;
    days30: InactiveCustomerDTO[];
    days60: InactiveCustomerDTO[];
    days90Plus: InactiveCustomerDTO[];
  };
  newCustomersLast10Days: NewCustomerBriefDTO[];
  executiveFinance: ExecutiveFinancePulseDTO | null;
  executiveCommissions: ExecutiveCommissionsPulseDTO | null;
  professionalDay: OwnProfessionalPulseDTO | null;
};

export type GeneratedCustomerMessageDTO = {
  message: string;
  source: "gemini" | "contextual_fallback";
  model: string | null;
  whatsappUrl: string;
};

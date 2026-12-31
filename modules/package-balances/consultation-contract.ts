import { isValidIsoDateString } from "@/lib/time-slots";

export type PackageConsultationBalance = {
  id: string;
  description: string;
  totalSessions: number;
  usedSessions: number;
  remainingSessions: number;
  expiryDate: string | null;
  expiryStatus: "not_reported" | "reported" | "review_required";
};
export type PackageBalanceStatus = "exhausted" | "expired" | "expiry_unconfirmed" | "balance_recorded";
export function getPackageBalanceStatus(balance: PackageConsultationBalance, dateIso: string): PackageBalanceStatus {
  if (balance.remainingSessions <= 0) return "exhausted";
  if (balance.expiryStatus !== "reported" || !balance.expiryDate || !isValidIsoDateString(balance.expiryDate)) return "expiry_unconfirmed";
  return balance.expiryDate < dateIso ? "expired" : "balance_recorded";
}
export const PACKAGE_BALANCE_STATUS_LABELS: Record<PackageBalanceStatus, string> = {
  exhausted: "Sem sessões",
  expired: "Vencido",
  expiry_unconfirmed: "Validade a conferir",
  balance_recorded: "Saldo registrado",
};
export function formatPackageExpiry(balance: PackageConsultationBalance) {
  return balance.expiryDate && isValidIsoDateString(balance.expiryDate) ? balance.expiryDate.split("-").reverse().join("/") : "Não informada";
}
export type AppointmentPackagePreview = {
  appointmentId: string;
  serviceName: string;
  hasLegacyReference: boolean;
  status: "consultation_only";
  consideredDate: string;
  balances: Array<PackageConsultationBalance & { balanceStatus: PackageBalanceStatus }>;
  totalBalances: number;
  truncated: boolean;
};

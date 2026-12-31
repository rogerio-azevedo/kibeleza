export const DEFAULT_LOCALE = "pt-BR";
export const DEFAULT_TIMEZONE = "America/Cuiaba";

export function formatDateTimePtBr(
  value: Date | string,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  const date = typeof value === "string" ? new Date(value) : value;
  return new Intl.DateTimeFormat(DEFAULT_LOCALE, {
    dateStyle: "short",
    timeStyle: "short",
    timeZone,
  }).format(date);
}

export function formatDatePtBr(
  value: Date | string,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  const date = typeof value === "string" ? new Date(value) : value;
  return new Intl.DateTimeFormat(DEFAULT_LOCALE, {
    dateStyle: "medium",
    timeZone,
  }).format(date);
}

export function formatDateShortPtBr(
  value: Date | string,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  const date = typeof value === "string" ? new Date(value) : value;
  return new Intl.DateTimeFormat(DEFAULT_LOCALE, {
    dateStyle: "short",
    timeZone,
  }).format(date);
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function maskEmail(email: string): string {
  const normalized = normalizeEmail(email);
  const [local, domain] = normalized.split("@");
  if (!local || !domain) return "***";
  if (local.length <= 2) return `${local[0] ?? "*"}***@${domain}`;
  return `${local.slice(0, 2)}***@${domain}`;
}

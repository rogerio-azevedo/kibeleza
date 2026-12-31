import { getTodayIsoInTimeZone, isValidIsoDateString } from "@/lib/time-slots";

export type CommandPeriodMode = "month" | "custom" | "all";
export type CommandPeriod =
  | { mode: "month" | "custom"; from: string; to: string }
  | { mode: "all"; from: null; to: null };

export function validCommandDateRange(from: string, to: string): boolean {
  return isValidIsoDateString(from) && isValidIsoDateString(to) && from <= to;
}

/** Limites do mês no calendário local (sem depender do fuso do navegador). */
export function currentCommandMonth(timeZone: string, now = new Date()): CommandPeriod & { mode: "month" } {
  const [year, month] = getTodayIsoInTimeZone(timeZone, now).split("-").map(Number);
  const end = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const y = String(year).padStart(4, "0");
  const m = String(month).padStart(2, "0");
  return {
    mode: "month",
    from: `${y}-${m}-01`,
    to: `${y}-${m}-${String(end).padStart(2, "0")}`,
  };
}

export function resolveCommandPeriod(
  query: Record<string, string | string[] | undefined>,
  timeZone: string,
  now = new Date(),
): { period: CommandPeriod; currentMonth: ReturnType<typeof currentCommandMonth>; error?: string } {
  const currentMonth = currentCommandMonth(timeZone, now);
  if (query.periodo === "todos") {
    return { period: { mode: "all", from: null, to: null }, currentMonth };
  }
  if (query.periodo === "personalizado" || (query.periodo === undefined && query.data !== undefined)) {
    // Links antigos com filtro de um dia continuam funcionando.
    const from = query.periodo === "personalizado" ? query.inicio : query.data;
    const to = query.periodo === "personalizado" ? query.fim : query.data;
    if (typeof from === "string" && typeof to === "string" && validCommandDateRange(from, to)) {
      return { period: { mode: "custom", from, to }, currentMonth };
    }
    return {
      period: currentMonth,
      currentMonth,
      error: "Período inválido. Mostrando o mês atual; informe uma data inicial e final válidas.",
    };
  }
  // Não ampliar para todo o histórico em caso de parâmetro ausente ou inválido.
  return { period: currentMonth, currentMonth };
}

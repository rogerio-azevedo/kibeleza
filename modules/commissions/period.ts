import { getTodayIsoInTimeZone, isValidIsoDateString } from "@/lib/time-slots";

export type CommissionReportPeriod = "current" | "previous" | "custom";
export type CommissionDateRange = { startDate: string; endDate: string };

/** Quinzenas de calendário da unidade, não blocos móveis de 15 dias. */
export function commissionFortnights(timeZone: string, now = new Date()): { current: CommissionDateRange; previous: CommissionDateRange } {
  const [year, month, day] = getTodayIsoInTimeZone(timeZone, now).split("-").map(Number);
  const range = (y: number, m: number, second: boolean): CommissionDateRange => {
    const lastDay = new Date(Date.UTC(y,m,0)).getUTCDate();
    const prefix = `${String(y).padStart(4,"0")}-${String(m).padStart(2,"0")}`;
    return { startDate: `${prefix}-${second ? "16" : "01"}`, endDate: `${prefix}-${second ? lastDay : "15"}` };
  };
  const second = day >= 16;
  return {
    current: range(year,month,second),
    previous: second ? range(year,month,false) : range(month === 1 ? year-1 : year,month===1?12:month-1,true),
  };
}

export function resolveCommissionReportPeriod(params: { period?: string; startDate?: string; endDate?: string; timeZone: string; now?: Date }) {
  const options=commissionFortnights(params.timeZone,params.now);
  const period:CommissionReportPeriod = params.period==="previous" ? "previous" : params.period==="current" ? "current" :
    params.period==="custom" || (params.period===undefined && (params.startDate!==undefined || params.endDate!==undefined)) ? "custom" : "current";
  if(period==="custom"){
    // Links antigos startDate/endDate (sem preset) continuam aceitos; o
    // personalizado explícito exige duas datas e nunca amplia silenciosamente.
    const startDate=params.startDate ?? (params.period===undefined?options.current.startDate:"");
    const endDate=params.endDate ?? (params.period===undefined?options.current.endDate:"");
    if(typeof startDate==="string"&&typeof endDate==="string"&&isValidIsoDateString(startDate)&&isValidIsoDateString(endDate)&&startDate<=endDate){
      return {period, range:{startDate,endDate},options,warning:null};
    }
    return {period:"current" as const,range:options.current,options,warning:"Período inválido. Exibindo a quinzena atual."};
  }
  return {period,range:options[period],options,warning:null};
}

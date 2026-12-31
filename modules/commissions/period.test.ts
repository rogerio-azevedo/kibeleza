import { describe,it,expect } from "vitest";
import { commissionFortnights, resolveCommissionReportPeriod } from "./period";
const tz="America/Cuiaba";
describe("Quinzenas da unidade",()=>{
  it("troca de 01–15 para 16–último dia somente à meia-noite em Cuiabá",()=>{
    expect(commissionFortnights(tz,new Date("2026-12-16T03:59:59.999Z")).current).toEqual({startDate:"2026-12-01",endDate:"2026-12-15"});
    expect(commissionFortnights(tz,new Date("2026-12-16T04:00:00.000Z"))).toEqual({
      current:{startDate:"2026-12-16",endDate:"2026-12-31"},
      previous:{startDate:"2026-12-01",endDate:"2026-12-15"},
    });
  });
  it("respeita meses de 28, 29, 30 e 31 dias",()=>{
    for(const [date,end] of [["2027-02-16","2027-02-28"],["2028-02-16","2028-02-29"],["2027-04-16","2027-04-30"],["2027-05-16","2027-05-31"]]){
      expect(commissionFortnights(tz,new Date(date+"T12:00:00Z")).current).toEqual({startDate:date,endDate:end});
    }
  });
  it("vira o mês e o ano no fuso local e calcula anterior real",()=>{
    expect(commissionFortnights(tz,new Date("2027-01-01T03:59:59.999Z")).current.endDate).toBe("2026-12-31");
    expect(commissionFortnights(tz,new Date("2027-01-01T04:00:00Z"))).toEqual({
      current:{startDate:"2027-01-01",endDate:"2027-01-15"},
      previous:{startDate:"2026-12-16",endDate:"2026-12-31"},
    });
    expect(commissionFortnights(tz,new Date("2028-03-01T04:00:00Z")).previous).toEqual({startDate:"2028-02-16",endDate:"2028-02-29"});
  });
  it("defaults, quinzena anterior, customizado e URLs antigas não se confundem",()=>{
    const now=new Date("2026-12-31T12:00:00Z");
    expect(resolveCommissionReportPeriod({timeZone:tz,now}).range).toEqual({startDate:"2026-12-16",endDate:"2026-12-31"});
    expect(resolveCommissionReportPeriod({timeZone:tz,now,period:"previous"}).range).toEqual({startDate:"2026-12-01",endDate:"2026-12-15"});
    expect(resolveCommissionReportPeriod({timeZone:tz,now,startDate:"2026-12-01",endDate:"2026-12-31"}).period).toBe("custom");
    const invalid=resolveCommissionReportPeriod({timeZone:tz,now,period:"custom",startDate:"2026-12-31",endDate:"2026-12-01"});
    expect(invalid).toMatchObject({period:"current",range:{startDate:"2026-12-16",endDate:"2026-12-31"},warning:expect.any(String)});
  });
});

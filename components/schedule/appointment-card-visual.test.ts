import { describe, expect, it } from "vitest";
import { getAppointmentCardVisual, CONFIRMATION_PILL_CLASS, agendaLegendSwatch, appointmentVisualLabel } from "./appointment-card-visual";

describe("cores semânticas da agenda", () => {
  it("reserva verde ao concluído com comanda encerrada e quitada visível", () => {
    expect(getAppointmentCardVisual("completed", "reception", {status:"closed",financialStatus:"settled"})).toMatchObject({
      kind:"completed_closed", cardClass:expect.stringContaining("bg-success-surface"), pillClass:expect.stringContaining("bg-success"),
    });
    for (const command of [null,undefined,{status:"open" as const},{status:"ready_for_payment" as const},{status:"cancelled" as const},{status:"closed" as const},{status:"closed" as const,financialStatus:"pending" as const},{status:"closed" as const,financialStatus:"partially_settled" as const},{status:"closed" as const,financialStatus:"refunded" as const}]) {
      const realized = getAppointmentCardVisual("completed","reception",command);
      expect(realized).toMatchObject({
        kind:"completed_unverified",cardClass:expect.stringContaining("bg-warning-surface"),
      });
      expect(appointmentVisualLabel(realized,"Concluído")).toBe("Realizado · quitação não confirmada");
      expect(appointmentVisualLabel(realized,"Concluído",true)).toBe("Realizado");
    }
  });
  it("não transforma o confirmado/aberto em sucesso mesmo se existe comanda encerrada", () => {
    const scheduled=getAppointmentCardVisual("scheduled","reception",{status:"closed",financialStatus:"settled"});
    const confirmed=getAppointmentCardVisual("confirmed","reception",{status:"closed",financialStatus:"settled"});
    expect(scheduled.kind).toBe("scheduled");
    expect(confirmed.kind).toBe("confirmed");
    expect(scheduled.cardClass).not.toEqual(confirmed.cardClass);
    expect(confirmed.pillClass).toBe(CONFIRMATION_PILL_CLASS);
    for(const visual of [scheduled,confirmed]) expect(visual.cardClass).not.toMatch(/success|#E5F4EC|#C8E9D7/);
  });
  it("preserva azul da origem profissional e check sem verde", () => {
    for(const status of ["scheduled","confirmed"] as const) {
      expect(getAppointmentCardVisual(status,"professional")).toMatchObject({kind:"professional",isProfessionalHighlight:true,cardClass:expect.stringContaining("#E3F0FC")});
    }
    expect(getAppointmentCardVisual("completed","professional",{status:"closed",financialStatus:"settled"}).isProfessionalHighlight).toBe(false);
    expect(CONFIRMATION_PILL_CLASS).not.toMatch(/success|#145339/);
  });
  it("distingue ausência e cancelamento vermelhos e legenda usa as mesmas classes", () => {
    const absence=getAppointmentCardVisual("no_show","reception");
    const cancelled=getAppointmentCardVisual("cancelled","reception");
    expect(absence.pillClass).toContain("destructive");
    expect(cancelled.pillClass).toContain("destructive");
    expect(cancelled.cardClass).toContain("border-dashed");
    expect(cancelled.textClass).toContain("line-through");
    expect(agendaLegendSwatch("cancelled")).toBe(cancelled.cardClass);
    expect(agendaLegendSwatch("completed_closed")).toBe(getAppointmentCardVisual("completed","reception",{status:"closed",financialStatus:"settled"}).cardClass);
  });
});
